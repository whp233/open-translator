/**
 * 编号气泡拼图（Contact Sheet）OCR 文本解析与错位修复（纯函数，Node 与浏览器共用）。
 * 浏览器端：web/js/collage.js 拼图 → /api/ocr-collage 解析 → 回填气泡；
 * 服务端：src/ocr/collage.js 重新导出本模块，server.js 与测试共用同一实现。
 */

function stripHtmlTags(str) {
  return String(str || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim();
}

/**
 * 兜底解析 DeepSeek OCR 把多列拼图误识别为 HTML <table> 的情况：
 * 例如 <tr><td>[#1]</td><td>[#2]</td></tr><tr><td>文本1</td><td>文本2</td></tr>
 */
function tryParseHtmlTableCollage(text, boxIds) {
  if (!/<table\b/i.test(text)) return null;
  const rows = [];
  const trRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let trMatch;
  while ((trMatch = trRegex.exec(text)) !== null) {
    const cells = [];
    const tdRegex = /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi;
    let tdMatch;
    while ((tdMatch = tdRegex.exec(trMatch[1])) !== null) {
      cells.push(stripHtmlTags(tdMatch[1]));
    }
    if (cells.length > 0) rows.push(cells);
  }
  if (rows.length < 2) return null;

  const byOrder = new Map();
  for (let r = 0; r < rows.length - 1; r++) {
    const headerRow = rows[r];
    const dataRow = rows[r + 1];
    let matchedInRow = 0;
    headerRow.forEach((cell, colIdx) => {
      const m = cell.match(/(?:BUBBLE\s*|#)(\d{1,3})/i);
      if (m) {
        const num = Number(m[1]);
        if (num >= 1 && num <= boxIds.length && colIdx < dataRow.length) {
          const val = dataRow[colIdx].trim();
          if (val) {
            byOrder.set(num, val);
            matchedInRow++;
          }
        }
      }
    });
    if (matchedInRow > 0) r++; // 跳过已配对的数据行
  }

  return byOrder.size > 0 ? byOrder : null;
}

// 行首编号标记（=== BUBBLE 1 === / BUBBLE 1 / [#1] / 【#1】 / #1）。
// 注意：标记前后的空白只能用水平空白 [ \t]，绝不能吞掉换行；
// 否则「空气泡后紧跟下一个编号」时，下一个编号前的换行会被上一个匹配吃掉，
// 该编号漏匹配并被并入上一个气泡正文（表现为原文里出现 "=== BUBBLE 2 ===" 且下一个气泡为空）。
const COLLAGE_MARKER_RE = /(?:^|\n)[ \t]*(?:={2,}[ \t]*BUBBLE[ \t]*#?(\d{1,3})[ \t]*={2,}|BUBBLE[ \t]*#?(\d{1,3})\b|[\[【][ \t]*#?(\d{1,3})[ \t]*[\]】]|#[ \t]*(\d{1,3})\b)[ \t]*[:：]?[ \t]*/gi;
const MARKER_BLEED_RE = /^[ \t]*(?:={2,}[ \t]*BUBBLE[ \t]*#?(\d{1,3})[ \t]*={2,}|BUBBLE[ \t]*#?(\d{1,3})\b)/i;
const MARKER_ONLY_RE = /^[ \t]*(?:={2,}[ \t]*BUBBLE[ \t]*#?(\d{1,3})[ \t]*={2,}|BUBBLE[ \t]*#?(\d{1,3})\b)[ \t]*$/i;

/** 文本是否只是一个编号标记（如 "=== BUBBLE 2 ==="）。 */
export function isCollageMarkerText(text) {
  return MARKER_ONLY_RE.test(String(text || '').trim());
}

/**
 * 解析「编号气泡拼图（Contact Sheet）」的 OCR 文本。
 * 支持：
 * 1) 推荐单列纵排格式 `=== BUBBLE 1 ===`
 * 2) `[#1]` / `#1` / `【#1】` 编号标记
 * 3) 兼容 DeepSeek OCR 偶尔输出的 HTML `<table>` 表格结构
 */
export function parseCollageOcrText(rawText, boxIds = [], opts = {}) {
  const raw = String(rawText || '')
    .replace(/<[｜|]ref[｜|]>[\s\S]*?<[｜|]\/ref[｜|]>\s*<[｜|]box[｜|]>[\s\S]*?<[｜|]\/box[｜|]>/g, '\n')
    .replace(/\r\n/g, '\n')
    .trim();

  if (!raw || boxIds.length === 0) return [];
  const orders = Array.isArray(opts.boxOrders) && opts.boxOrders.length === boxIds.length
    ? opts.boxOrders.map((n, i) => Number(n) || i + 1)
    : boxIds.map((_, i) => i + 1);
  const validOrders = new Set(orders);

  // 1. 先检查是否被 OCR 识别成了 HTML 表格
  const tableMap = tryParseHtmlTableCollage(raw, boxIds);
  if (tableMap) {
    return boxIds.map((id, idx) => ({
      id,
      order: orders[idx],
      text: tableMap.get(orders[idx]) || tableMap.get(idx + 1) || '',
    }));
  }

  const cleaned = stripHtmlTags(raw);

  // 2. 按显式编号标记切分：支持 === BUBBLE 1 ===, BUBBLE 1, [#1], [1], #1, 【#1】
  COLLAGE_MARKER_RE.lastIndex = 0;
  const hits = [];
  let m;
  while ((m = COLLAGE_MARKER_RE.exec(cleaned)) !== null) {
    const num = Number(m[1] || m[2] || m[3] || m[4]);
    if (validOrders.has(num)) {
      hits.push({ num, start: m.index, contentStart: COLLAGE_MARKER_RE.lastIndex });
    }
  }

  const byOrder = new Map();
  if (hits.length > 0) {
    // 模型偶尔漏掉第一个编号：首个标记之前的正文按第一个气泡处理
    const preamble = cleaned.slice(0, hits[0].start).trim();
    if (preamble && hits[0].num !== orders[0]) {
      byOrder.set(orders[0], preamble);
    }
    for (let i = 0; i < hits.length; i++) {
      const cur = hits[i];
      const end = i + 1 < hits.length ? hits[i + 1].start : cleaned.length;
      const body = cleaned.slice(cur.contentStart, end).trim();
      if (!byOrder.has(cur.num) || body.length > byOrder.get(cur.num).length) {
        byOrder.set(cur.num, body);
      }
    }
  } else {
    // 3. 严格兜底：只有无编号空行段数与气泡数完全相等时才按顺序映射，
    //    数量不一致时绝不猜测归属，防止串框错位。
    const paras = cleaned
      .split(/\n{2,}/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (paras.length === boxIds.length) {
      paras.forEach((p, idx) => {
        byOrder.set(orders[idx], p);
      });
    }
  }

  return boxIds.map((id, idx) => ({
    id,
    order: orders[idx],
    text: byOrder.get(orders[idx]) || '',
  }));
}

/**
 * 修复历史数据里的「编号串框」：旧解析器会把 "=== BUBBLE n ===" 标记与正文并进上一个气泡，
 * 导致真正的气泡为空。按 page.ocrRawText 重新解析编号并回填原文；
 * 若被污染气泡带有译文，且其标记编号指向另一气泡，则把译文一起搬回目标气泡。
 * 返回改动数量（0 表示无需修复）。
 */
export function repairCollageBoxes(page) {
  const boxes = Array.isArray(page?.boxes) ? page.boxes : [];
  if (!boxes.length) return 0;
  const hasBleed = boxes.some((b) => MARKER_BLEED_RE.test(String(b.originalText || '')) || isCollageMarkerText(b.translatedText));
  if (!hasBleed) return 0;

  const raw = String(page.ocrRawText || '');
  const boxOrders = boxes.map((b, i) => Number(b.order) || i + 1);
  const parsed = raw.trim()
    ? parseCollageOcrText(raw, boxes.map((b) => String(b.id)), { boxOrders })
    : boxes.map((b, i) => ({ id: String(b.id), order: boxOrders[i], text: '' }));
  const parsedByOrder = new Map(parsed.map((r) => [Number(r.order), String(r.text || '').trim()]));
  const cleanParsed = (order) => {
    const t = String(parsedByOrder.get(order) ?? '').trim();
    return /^\(未识别[:：]/.test(t) ? '' : t;
  };
  const before = boxes.map((b) => ({
    originalText: String(b.originalText || ''),
    translatedText: String(b.translatedText || ''),
    note: String(b.note || ''),
    status: b.status || 'pending',
  }));
  const boxByOrder = new Map(boxes.map((b, i) => [boxOrders[i], b]));
  let changes = 0;

  // 1) 译文回迁：被污染气泡已有译文，且标记编号指向另一个气泡 → 搬到那个气泡（目标无译文时）
  boxes.forEach((b, i) => {
    const old = before[i];
    const m = old.originalText.match(MARKER_BLEED_RE);
    if (!m) return;
    const srcOrder = Number(m[1] || m[2]);
    const ownOrder = boxOrders[i];
    if (srcOrder === ownOrder) return;
    const oldTrans = old.translatedText.trim();
    if (!oldTrans || isCollageMarkerText(oldTrans)) return;
    const target = boxByOrder.get(srcOrder);
    if (!target || String(target.translatedText || '').trim()) return;
    target.translatedText = old.translatedText;
    if (old.note.trim()) target.note = old.note;
    if (old.status && old.status !== 'pending') target.status = old.status;
    changes++;
  });

  // 2) 被污染气泡：按自身编号重建原文，清掉串入的译文/标记垃圾并退回待处理
  boxes.forEach((b, i) => {
    const old = before[i];
    if (MARKER_BLEED_RE.test(old.originalText)) {
      const ownOrder = boxOrders[i];
      const nextOrig = cleanParsed(ownOrder);
      if (String(b.originalText || '') !== nextOrig) { b.originalText = nextOrig; changes++; }
      if (String(b.translatedText || '') !== '') { b.translatedText = ''; changes++; }
      if (String(b.note || '') !== '') { b.note = ''; changes++; }
      if ((b.status || 'pending') !== 'pending') { b.status = 'pending'; changes++; }
    } else if (isCollageMarkerText(b.translatedText)) {
      b.translatedText = '';
      b.status = 'pending';
      changes++;
    }
  });

  // 3) 原本为空的气泡：用重新解析出的正文补回
  boxes.forEach((b, i) => {
    const old = before[i];
    if (MARKER_BLEED_RE.test(old.originalText)) return;
    const ownOrder = boxOrders[i];
    const parsedText = cleanParsed(ownOrder);
    if (!old.originalText.trim() && parsedText) {
      b.originalText = parsedText;
      changes++;
    }
  });

  return changes;
}
