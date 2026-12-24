import { basename } from 'node:path';
import { cleanDialogueOcrText } from './postprocess.js';

const DEFAULT_BASE_URL = 'https://api.deepseek.com';
// DeepSeek OCR 官方总时长上限 180 秒（含上传、识别与返回）。
// 客户端超时必须更长，避免服务端仍在识别计费时客户端提前断开丢掉结果。
export const OCR_TIMEOUT_MS = 200000;

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.tiff': 'image/tiff',
  '.tif': 'image/tiff',
  '.pdf': 'application/pdf',
};

export function guessMimeType(filename) {
  const lower = String(filename || '').toLowerCase();
  const dot = lower.lastIndexOf('.');
  const ext = dot >= 0 ? lower.slice(dot) : '';
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

function clamp01(val) {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(1, val));
}

function parseBoxCoordinates(rawCoords) {
  const trimmed = String(rawCoords || '').trim();
  const wrapped = trimmed.startsWith('[[') ? trimmed : `[[${trimmed}]]`;
  try {
    const parsed = JSON.parse(wrapped);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => Array.isArray(item) && item.length >= 4)
      .map((item) => item.slice(0, 4).map(Number))
      .filter((nums) => nums.every(Number.isFinite));
  } catch {
    const nums = trimmed.match(/-?\d+(?:\.\d+)?/g);
    if (!nums || nums.length < 4) return [];
    const boxes = [];
    for (let i = 0; i + 3 < nums.length; i += 4) {
      boxes.push([
        Number(nums[i]),
        Number(nums[i + 1]),
        Number(nums[i + 2]),
        Number(nums[i + 3]),
      ]);
    }
    return boxes;
  }
}

/**
 * 解析 DeepSeek OCR 原始文本中的 <｜ref｜>...<｜/ref｜><｜box｜>[[x1,y1,x2,y2]]<｜/box｜> 标记。
 * 注意：实测只有 purpose="rich_layout_recognition" 会返回带坐标的标记。
 */
export function parseDeepSeekOcrText(rawText, { imgWidth = 0, imgHeight = 0 } = {}) {
  const text = String(rawText || '');
  const tagRegex = /<[｜|]ref[｜|]>([\s\S]*?)<[｜|]\/ref[｜|]>\s*<[｜|]box[｜|]>\s*(\[[\s\S]*?\])\s*<[｜|]\/box[｜|]>/g;

  const matches = [];
  let match;
  while ((match = tagRegex.exec(text)) !== null) {
    matches.push({
      ref: match[1].trim(),
      boxRaw: match[2],
      start: match.index,
      end: tagRegex.lastIndex,
    });
  }

  const results = [];
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const nextStart = i + 1 < matches.length ? matches[i + 1].start : text.length;
    const trailing = text.slice(cur.end, nextStart).trim();

    const isStructuralTag = /^(text|title|sub_title|image|table|equation|caption|footnote|header|footer)$/i.test(cur.ref);
    const content = trailing || (isStructuralTag ? '' : cur.ref);
    const label = isStructuralTag ? cur.ref.toLowerCase() : 'text';

    if (label === 'image' && !content) continue;

    const coordList = parseBoxCoordinates(cur.boxRaw);
    for (const [x1, y1, x2, y2] of coordList) {
      const nx1 = clamp01(Math.min(x1, x2) / 1000);
      const ny1 = clamp01(Math.min(y1, y2) / 1000);
      const nx2 = clamp01(Math.max(x1, x2) / 1000);
      const ny2 = clamp01(Math.max(y1, y2) / 1000);
      const w = nx2 - nx1;
      const h = ny2 - ny1;
      if (w <= 0.002 || h <= 0.002) continue;

      const realW = imgWidth > 0 ? w * imgWidth : w;
      const realH = imgHeight > 0 ? h * imgHeight : h;
      const isVertical = realH >= realW * 0.85;

      results.push({
        id: `b_${results.length + 1}`,
        label,
        x: Number(nx1.toFixed(4)),
        y: Number(ny1.toFixed(4)),
        w: Number(w.toFixed(4)),
        h: Number(h.toFixed(4)),
        originalText: content,
        translatedText: '',
        note: '',
        status: 'pending',
        writingMode: isVertical ? 'vertical' : 'horizontal',
        fontSize: 22,
        strokeWidth: 3,
      });
    }
  }

  return sortMangaReadingOrder(results);
}

/**
 * 日漫阅读顺序排序：整体从上到下分带，同高度带内从右到左。
 */
export function sortMangaReadingOrder(boxes) {
  const sorted = [...boxes].sort((a, b) => {
    const bandA = Math.floor((a.y + a.h * 0.35) / 0.22);
    const bandB = Math.floor((b.y + b.h * 0.35) / 0.22);
    if (bandA !== bandB) return bandA - bandB;
    const rightA = a.x + a.w;
    const rightB = b.x + b.w;
    if (Math.abs(rightA - rightB) > 0.04) return rightB - rightA;
    return a.y - b.y;
  });

  return sorted.map((box, idx) => ({
    ...box,
    order: idx + 1,
    id: box.id || `b_${idx + 1}`,
  }));
}

export function normalizeUsage(usage) {
  if (!usage) return null;
  const prompt = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0;
  const completion = Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0;
  const total = Number(usage.total_tokens ?? (prompt + completion)) || 0;
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: total,
  };
}

function stripOcrMarkers(pageText) {
  return String(pageText)
    .replace(/<[｜|]ref[｜|]>/g, '')
    .replace(/<[｜|]\/ref[｜|]>/g, '')
    .replace(/<[｜|]box[｜|]>\s*[\s\S]*?<[｜|]\/box[｜|]>/g, '')
    .trim();
}

/**
 * OCR 原始文本清理：单图与拼版单格共用同一套规则，保证两条路径的输出口径一致。
 * 输入应已剥离 <｜ref｜>/<｜box｜> 标记（或为 parseDeepSeekOcrText 拼出的纯文本块）。
 */
export function cleanOcrText(input, purpose = 'text_recognition') {
  let clean = String(input || '').trim();
  // 图案/线条裁切易诱发 HTML 表格幻觉（<table>…None…</table>），整块剔除
  if (/<table[\s>]/i.test(clean)) {
    clean = clean
      .replace(/<table[\s\S]*?<\/table>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\bNone\b/gi, ' ')
      .replace(/[ \t]+/g, ' ')
      .trim();
  }
  // rich_layout 的结构标签（text/image/table 等）剥除后只剩标签词的，视为空
  if (purpose === 'rich_layout_recognition') {
    clean = clean
      .replace(/^(?:text|image|title|sub_title|table|equation|caption|footnote|header|footer)\b[ \t:：]*/gim, '')
      .replace(/\bimage\b/gi, ' ')
      .replace(/[ \t]+/g, ' ')
      .trim();
    if (/^(?:text|image|title|sub_title|table|equation|caption|footnote|header|footer)$/i.test(clean)) clean = '';
  }
  // 竖排文字逐字成行的 OCR 输出（"マ\nド\nロ…"）折叠回一行
  {
    const lines = clean.split('\n');
    const folded = [];
    for (const line of lines) {
      const t = line.trim();
      const prev = folded.length ? folded[folded.length - 1].trim() : '';
      if (t.length === 1 && prev.length === 1) {
        folded[folded.length - 1] = prev + t;
      } else if (t.length === 1 && prev.length === 0 && folded.length) {
        folded[folded.length - 1] = t;
      } else {
        folded.push(line);
      }
    }
    clean = folded.join('\n');
  }
  // 非中日英字符为主的行（高棉文/泰文/阿拉伯文等即为模型幻觉）剔除；保留日漫常见标点与符号（… — ♥ ♡ ♪ ★）
  clean = clean
    .split('\n')
    .filter((ln) => {
      const chars = [...ln.replace(/\s+/g, '')];
      if (!chars.length) return true;
      const normal = chars.filter((ch) => /[ -~\u2000-\u206F\u2190-\u21FF\u2500-\u26FF　-ヿ㐀-鿿＀-￯]/.test(ch)).length;
      return normal / chars.length >= 0.5;
    })
    .join('\n')
    .trim();
  // 复读退化保护：行数不少但几乎全是同一行（丼丼丼丼…）→ 纹理幻觉，判空
  {
    const lns = clean.split('\n').map((s) => s.trim()).filter(Boolean);
    if (lns.length >= 6 && new Set(lns).size / lns.length < 0.34) clean = '';
  }
  // 孤立的 1-3 位纯数字行（气泡边缘/纹理诱发的 "0"/"2" 垃圾行），有其他内容时剔除
  {
    const lns = clean.split('\n');
    if (lns.some((ln) => ln.trim() && !/^\d{1,3}$/.test(ln.trim()))) {
      clean = lns.filter((ln) => !/^\d{1,3}$/.test(ln.trim())).join('\n').trim();
    }
  }
  // 对话后处理（去振假名读音行 / 相邻复读行），见 src/ocr/postprocess.js
  clean = cleanDialogueOcrText(clean);
  return clean;
}

/**
 * 调用 DeepSeek OCR 的底层请求：同一张图/文件只发一个请求，遇到 429/5xx/网络错误最多重试 3 次。
 * 官方计费按成功识别的页数（page_count），识别失败或超时不收费。
 */
async function requestOcr({
  buffer,
  filename = 'page.png',
  apiKey,
  baseUrl = DEFAULT_BASE_URL,
  purpose = 'text_recognition',
  timeoutMs = OCR_TIMEOUT_MS,
}) {
  if (!apiKey) throw new Error('缺少 DEEPSEEK_API_KEY');
  if (!['text_recognition', 'rich_layout_recognition'].includes(purpose)) {
    throw new Error(`不支持的 purpose 参数: ${purpose}`);
  }
  const endpoint = `${baseUrl.replace(/\/$/, '')}/v1/tools/ocr`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res;
    let rawBody = '';
    for (let attempt = 0; attempt <= 2; attempt++) {
      const form = new FormData();
      form.append('purpose', purpose);
      form.append('file', new Blob([buffer], { type: guessMimeType(filename) }), basename(filename));
      try {
        res = await fetch(endpoint, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}` },
          body: form,
          signal: controller.signal,
        });
        rawBody = (await res.text()).trim();
        if (res.status === 429 || (res.status >= 500 && res.status <= 504)) {
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, (attempt + 1) * 900 + Math.random() * 400));
            continue;
          }
        }
        break;
      } catch (err) {
        // 只有连接尚未建立的错误才安全重试；上传后断连可能已被服务端识别并计费，
        // 盲目重试会重复计费，因此直接抛出由用户决定是否重试。
        const causeCode = err?.cause?.code || err?.code || '';
        const connectOnly = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(causeCode);
        if (attempt < 2 && err.name !== 'AbortError' && connectOnly) {
          await new Promise((r) => setTimeout(r, (attempt + 1) * 900));
          continue;
        }
        throw err;
      }
    }
    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      throw new Error(`OCR API 返回非 JSON (HTTP ${res.status}): ${rawBody.slice(0, 200)}`);
    }
    if (!res.ok || payload?.error) {
      const msg = payload?.error?.message || payload?.message || `HTTP ${res.status}`;
      const err = new Error(`OCR 请求失败: ${msg}`);
      err.status = res.status;
      err.code = payload?.error?.code;
      const permanentMsg = /password-protected|could not be parsed|format is not supported|image could not be decoded|more than 1000 pages|file is too large|OCR did not finish/i.test(msg);
      err.fatal = permanentMsg || ([400, 401, 402, 403, 404, 413].includes(res.status)) || /缺少 DEEPSEEK_API_KEY/.test(msg);
      throw err;
    }
    const pages = Array.isArray(payload.pages) ? payload.pages : [];
    const pageCount = Number(payload.page_count) || pages.length || 1;
    return {
      payload,
      pages,
      pageText: pages[0]?.text || '',
      pageCount,
      finishReason: pages[0]?.finish_reason || 'stop',
      usage: normalizeUsage(payload.usage),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 单张气泡裁切图的轻量 OCR：purpose=text_recognition 优先，返回空时由调用方补 rich。
 * 输出已剥除 <｜ref｜>/<｜box｜> 标记并完成幻觉清理，只剩纯文本。
 */
export async function ocrSingleImage({
  buffer,
  filename = 'crop.png',
  apiKey,
  baseUrl = DEFAULT_BASE_URL,
  purpose = 'text_recognition',
  timeoutMs = OCR_TIMEOUT_MS,
}) {
  if (!apiKey) throw new Error('缺少 DEEPSEEK_API_KEY');
  const r = await requestOcr({ buffer, filename, apiKey, baseUrl, purpose, timeoutMs });
  const pageText = r.pageText;
  let clean = '';
  // rich_layout 返回多个文本块（密排多列竖排、多气泡同框）时，按漫读顺序
  // （上→下分带、带内右→左）重排各块再拼接，避免逐行输出时列间交错混读
  if (purpose === 'rich_layout_recognition') {
    const blocks = parseDeepSeekOcrText(pageText).filter((b) => (b.originalText || '').trim());
    if (blocks.length >= 2) {
      clean = blocks.map((b) => b.originalText.trim()).join('\n');
    }
  }
  if (!clean) clean = stripOcrMarkers(pageText);
  let text = cleanOcrText(clean, purpose);
  // 实测真实漫画的单框 OCR 偶发复读失控（输出上万字，finish_reason=length）：
  // 截断或异常超长文本一律判空，让调用方的 text/rich 兜底重试，绝不把垃圾文本回填进气泡。
  const guardTripped = r.finishReason === 'length' || text.length > 4000;
  if (guardTripped) text = '';
  return {
    text,
    usage: r.usage,
    pageCount: r.pageCount,
    finishReason: r.finishReason,
    guardTripped,
  };
}

/**
 * 批量拼版页识别：一张拼版图 = 1 页计费。
 * 实测 rich_layout_recognition 对多格拼版与整页只返回 image 区域、拿不到文字与坐标；
 * text_recognition 在“每格裁到只剩文字”的拼版上会按格顺序输出纯文本（空行分格）。
 * 因此这里固定用 text_recognition，由调用方用“段落数 == 格数”校验后顺序回填。
 */
export async function ocrBatchSheet({
  buffer,
  filename = 'bubbles_batch.png',
  apiKey,
  baseUrl = DEFAULT_BASE_URL,
  timeoutMs = OCR_TIMEOUT_MS,
}) {
  if (!apiKey) throw new Error('缺少 DEEPSEEK_API_KEY');
  const r = await requestOcr({ buffer, filename, apiKey, baseUrl, purpose: 'text_recognition', timeoutMs });
  return {
    rawText: r.pageText,
    finishReason: r.finishReason,
    pageCount: r.pageCount,
    usage: r.usage,
  };
}

/**
 * 调用 DeepSeek 官方 OCR API: POST /v1/tools/ocr
 */
export async function runDeepSeekOcr({
  buffer,
  filename = 'page.png',
  apiKey,
  baseUrl = DEFAULT_BASE_URL,
  purpose = 'rich_layout_recognition',
  imgWidth = 0,
  imgHeight = 0,
  timeoutMs = OCR_TIMEOUT_MS,
}) {
  if (!apiKey) {
    throw new Error('缺少 DEEPSEEK_API_KEY，请在 .env 或界面「设置」中填入 API Key。');
  }
  if (!['text_recognition', 'rich_layout_recognition'].includes(purpose)) {
    throw new Error(`不支持的 purpose 参数: ${purpose}`);
  }
  const r = await requestOcr({ buffer, filename, apiKey, baseUrl, purpose, timeoutMs });
  const pageText = r.pageText;
  const boxes = parseDeepSeekOcrText(pageText, { imgWidth, imgHeight });
  return {
    id: r.payload.id,
    purpose: r.payload.purpose || purpose,
    pageCount: r.pageCount,
    finishReason: r.finishReason,
    usage: r.usage,
    rawText: pageText,
    boxes,
  };
}
