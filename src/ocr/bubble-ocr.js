import { createHash } from 'node:crypto';
import {
  DEFAULT_BATCH_LIMITS,
  decodeCropDataUrl,
  isEffectivelyBlank,
  planOcrBatches,
  composeBatchSheet,
  tightTextCrop,
  splitOcrSegments,
} from './batch.js';
import { cleanOcrText, ocrSingleImage, ocrBatchSheet } from './deepseek-ocr.js';

/**
 * 与旧逐泡路径保持一致的碎片化判定；用于单泡补识时 text <-> rich 双向兜底。
 */
export function looksFragmented(text) {
  const lns = String(text || '').split('\n').map((s) => s.trim()).filter(Boolean);
  if (lns.length < 4) return false;
  return lns.filter((s) => [...s].length <= 2).length / lns.length >= 0.4;
}

/** 缓存键：同一框的裁图内容完全一致才允许复用上一次 OCR 文本。 */
export function hashCropParts(parts) {
  const h = createHash('sha256');
  for (const part of parts) {
    h.update(String(part.sub ?? 0));
    h.update('\0');
    h.update(String(part.dataUrl || ''));
    h.update('\n');
  }
  return h.digest('hex');
}

function dataUrlToBuffer(dataUrl) {
  const idx = String(dataUrl || '').indexOf(',');
  if (idx < 0) return Buffer.alloc(0);
  return Buffer.from(String(dataUrl).slice(idx + 1), 'base64');
}

function addUsage(acc, usage) {
  if (!usage) return;
  acc.prompt_tokens += Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0;
  acc.completion_tokens += Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0;
  acc.total_tokens += Number(usage.total_tokens ?? 0) || 0;
}

/**
 * 单泡补识：沿用旧版几何判断 + text/rich 双向兜底。
 * 只在拼版段落数对不上（不猜测归属）、输出截断、个别裁图无法解码或单段为空时才会走到这里。
 */
async function ocrPartWithFallback({
  boxIndex,
  sub,
  width,
  height,
  dataUrl,
  apiKey,
  baseUrl,
  stats,
  totalUsage,
}) {
  const buffer = dataUrlToBuffer(dataUrl);
  if (!buffer.length) return { text: '', via: 'empty' };
  const filename = `bubble_${boxIndex + 1}${sub ? `_${sub}` : ''}.png`;
  let guardTripped = false;
  const callSingle = async (purpose) => {
    stats.cloudRequests++;
    const out = await ocrSingleImage({ buffer, filename, apiKey, baseUrl, purpose });
    stats.billedPages += Number(out.pageCount) || 0;
    addUsage(totalUsage, out.usage);
    if (out.guardTripped) guardTripped = true;
    return out;
  };

  const cw = Math.max(1, (width || 0) - 48);
  const ch = Math.max(1, (height || 0) - 48);
  const widePart = width > 0 && height > 0 && cw / ch > 1.15;
  const narrowPart = width > 0 && height > 0 && ch / cw >= 2.2;
  let out;
  let via = 'text';
  if (widePart || narrowPart) {
    out = await callSingle('rich_layout_recognition');
    if (!out.text || looksFragmented(out.text)) {
      const fb = await callSingle('text_recognition');
      if (fb.text && (!out.text || !looksFragmented(fb.text))) {
        out = fb;
        via = 'rich_fallback';
      }
    } else {
      via = 'rich';
    }
  } else {
    out = await callSingle('text_recognition');
    if (!out.text || looksFragmented(out.text) || [...out.text.trim()].length <= 1) {
      const rich = await callSingle('rich_layout_recognition');
      if (rich.text && !looksFragmented(rich.text) && [...rich.text.trim()].length >= [...(out.text || '').trim()].length) {
        out = rich;
        via = out.text ? 'rich_refrag' : 'rich';
      }
    }
  }
  if (!out?.text && guardTripped) {
    // 只有“截断/复读保护判空”（明确是模型单次异常，不是空白/模糊裁图）才自动再补 1 次首选 purpose；
    // 其余空结果不重试，交给「补全空白原文气泡 / 重识此框」人工触发，避免对真空白裁块反复计费。
    const preferred = widePart || narrowPart ? 'rich_layout_recognition' : 'text_recognition';
    stats.guardRetries++;
    const retry = await callSingle(preferred);
    if (retry.text) {
      out = retry;
      via = 'guard_retry';
    }
  }
  return { text: out?.text || '', via };
}

/**
 * 批量 OCR 主流程（依据 2026-12-18 真实 API 实测重设计）：
 *  0) 默认逐块单泡识别（allowBatch=false）；只有调用方显式开启 batch 且“一框一块”才走拼版：
 *     真实本子实测拼版段落在竖排/多块页面上不稳定（与单框识别相似度仅 0.41–1.00），故降级为实验性可选。
 *  1) 拼版时每个裁图先裁到文字墨迹包围盒（保留灰度，不二值化）；有拆块的框直接逐块 OCR；
 *  2) 按阅读顺序无损拼成少数几张白底页（每张计 1 个成功识别页），用 text_recognition 调用；
 *  3) 实测多格拼版按格顺序输出、空行分格：只有“段落数 == 本张格数”才按顺序回填，
 *     否则整张拼版退回逐泡补识——绝不按残缺顺序硬猜归属，保证不错位；
 *  4) 输出截断（finish_reason=length）、个别段落为空、裁图解码失败 → 只对受影响框逐泡补识；
 *     整批请求失败不做自动补识（避免客户端超时/断连后重复计费）；
 *  5) 裁图哈希一致且原文未被手动改动的框命中缓存，0 次云端调用；中央无墨迹的空白裁块直接跳过；
 *  6) 单块两种 purpose 都因“截断/复读保护”判空时，最多再用首选 purpose 补 1 次（+1 调用）；
 *     纯空白/模糊裁块的空结果不自动重试（不反复计费）。
 */
export async function runBubbleOcr({
  boxes,
  targets,
  cache = null,
  apiKey,
  baseUrl,
  force = false,
  allowBatch = false,
  limits = DEFAULT_BATCH_LIMITS,
}) {
  if (!apiKey) throw new Error('缺少 DEEPSEEK_API_KEY');
  const results = new Array(boxes.length).fill(null);
  const stats = {
    batches: 0,
    cloudRequests: 0,
    billedPages: 0,
    fallbackParts: 0,
    cached: 0,
    skippedBlank: 0,
    guardRetries: 0,
  };
  const totalUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  const oldCacheBoxes = cache && cache.boxes && typeof cache.boxes === 'object' ? cache.boxes : {};
  const nextCacheBoxes = { ...oldCacheBoxes };
  const states = [];
  const cells = [];

  for (const target of targets || []) {
    const idx = target.boxIndex;
    const box = boxes[idx];
    if (!box) continue;
    const parts = Array.isArray(target.parts) ? target.parts : [];
    if (!parts.length) {
      results[idx] = { text: '', via: 'skip' };
      continue;
    }
    const hash = hashCropParts(parts);
    const boxId = String(target.boxId ?? box.id);
    const currentText = String(box.originalText || '');
    // 缓存查表：先按框 ID 找，再按「裁图哈希」找。
    // 撤回整页后重新切框会产生新的框 ID，但裁图内容一致 —— 按哈希命中即可复用旧 OCR 文本，0 次云端调用。
    let cached = oldCacheBoxes[boxId];
    if (!cached) {
      for (const entry of Object.values(oldCacheBoxes)) {
        if (entry && entry.hash === hash && entry.text) { cached = entry; break; }
      }
    }
    // 原文为空说明是从「撤回 / 重置」恢复出来的，不是人工改写过的原文，可直接复用缓存
    const textUntouched = !currentText || currentText === cached?.text;
    if (!force && cached && cached.hash === hash && cached.text && textUntouched) {
      results[idx] = { text: cached.text, via: 'cache' };
      stats.cached++;
      continue;
    }

    const state = {
      boxIndex: idx,
      boxId,
      hash,
      partsBySub: new Map(),
      partTexts: new Map(),
      unresolved: new Map(),
      via: new Set(),
      error: null,
      cell: null,
    };
    const decoded = [];
    for (const part of parts) {
      const sub = Number(part.sub || 0);
      const meta = {
        sub,
        dataUrl: part.dataUrl,
        width: Number(part.width) || 0,
        height: Number(part.height) || 0,
      };
      state.partsBySub.set(sub, meta);
      let img = null;
      try {
        img = decodeCropDataUrl(meta.dataUrl);
      } catch {
        img = null;
      }
      if (!img) {
        state.unresolved.set(sub, { reason: 'decode_failed' });
        state.via.add('fallback');
        continue;
      }
      if (!meta.width) meta.width = img.width;
      if (!meta.height) meta.height = img.height;
      if (isEffectivelyBlank(img)) {
        state.partTexts.set(sub, '');
        stats.skippedBlank++;
        continue;
      }
      decoded.push({ sub, img });
    }
    states.push(state);
    if (!decoded.length) continue;
    if (state.unresolved.size) {
      // 有拆块解码失败：整个框不进拼版，解码成功的块也按原始字节逐块补识
      for (const item of decoded) state.unresolved.set(item.sub, { reason: 'decode_peer_failed' });
      continue;
    }
    // 真机实测：worker 拆块（列拆右→左、行拆上→下）后，多块的原始视觉顺序/间距无法从子块可靠复原，
    // 拼回一格再 OCR 会被模型漏读或串行。因此只有“一框一块”的页面才进拼版；
    // 有拆块的框直接逐块走单泡 OCR（与旧机制一致，归属零歧义）。
    if (!allowBatch || decoded.length > 1) {
      for (const item of decoded) state.unresolved.set(item.sub, { reason: allowBatch ? 'split_box' : 'batch_disabled' });
      state.via.add('fallback');
      continue;
    }
    const tight = tightTextCrop(decoded[0].img) || decoded[0].img;
    state.cell = {
      primarySub: decoded[0].sub,
      subs: [decoded[0].sub],
      img: tight,
    };
    cells.push({ state, img: tight });
  }

  const sheets = planOcrBatches(cells.map((c) => ({ width: c.img.width, height: c.img.height })), limits);
  const cellImgByIndex = new Map(cells.map((c, i) => [i, c.img]));

  if (sheets.length) {
    const batchResults = new Array(sheets.length).fill(null);
    let nextSheet = 0;
    async function batchWorker() {
      while (nextSheet < sheets.length) {
        const si = nextSheet++;
        const sheet = sheets[si];
        stats.batches++;
        stats.cloudRequests++;
        try {
          const png = composeBatchSheet(sheet, cellImgByIndex);
          const out = await ocrBatchSheet({
            buffer: png,
            filename: `bubbles_batch_${si + 1}.png`,
            apiKey,
            baseUrl,
          });
          stats.billedPages += Number(out.pageCount) || 0;
          addUsage(totalUsage, out.usage);
          batchResults[si] = { ok: true, sheet, out };
        } catch (err) {
          batchResults[si] = { ok: false, sheet, error: err };
        }
      }
    }
    const concurrency = Math.max(1, Math.min(2, sheets.length));
    await Promise.all(Array.from({ length: concurrency }, () => batchWorker()));

    for (const br of batchResults) {
      if (!br) continue;
      const { sheet } = br;
      const sheetCells = sheet.cells.map((cell) => cells[cell.partIndex]);
      if (!br.ok) {
        const err = br.error || new Error('拼版识别失败');
        if (err.fatal) throw err;
        // 整个拼版请求失败：不自动逐泡补识，避免客户端超时/断连后重复计费
        for (const { state } of sheetCells) {
          for (const sub of state.cell.subs) state.unresolved.set(sub, { reason: 'batch_error' });
          state.via.add('error');
          if (!state.error) state.error = String(err.message || err);
        }
        continue;
      }
      const out = br.out;
      const { segments } = out.finishReason === 'length'
        ? { segments: null }
        : splitOcrSegments(out.rawText, sheetCells.length);
      if (!segments) {
        // 分段数与格数对不上（漏格/并段/截断）：不猜测归属，整张拼版退回逐泡补识
        const reason = out.finishReason === 'length' ? 'batch_truncated' : 'batch_mismatch';
        for (const { state } of sheetCells) {
          for (const sub of state.cell.subs) state.unresolved.set(sub, { reason });
          state.via.add('fallback');
        }
        continue;
      }
      sheetCells.forEach(({ state }, i) => {
        const cleaned = cleanOcrText(segments[i], 'text_recognition');
        if (!cleaned) {
          for (const sub of state.cell.subs) state.unresolved.set(sub, { reason: 'batch_empty' });
          state.via.add('fallback');
          return;
        }
        state.partTexts.set(state.cell.primarySub, cleaned);
        state.via.add('batch');
      });
    }
  }

  // 局部补识：只补拼版未覆盖的裁块
  for (const state of states) {
    const subs = [...state.partsBySub.keys()].sort((a, b) => a - b);
    for (const sub of subs) {
      if (!state.unresolved.has(sub) || state.partTexts.has(sub)) continue;
      if (state.unresolved.get(sub).reason === 'batch_error') continue;
      const meta = state.partsBySub.get(sub);
      stats.fallbackParts++;
      state.via.add('fallback');
      try {
        const out = await ocrPartWithFallback({
          boxIndex: state.boxIndex,
          sub,
          width: meta.width,
          height: meta.height,
          dataUrl: meta.dataUrl,
          apiKey,
          baseUrl,
          stats,
          totalUsage,
        });
        state.partTexts.set(sub, out.text || '');
        if (out.via) state.via.add(out.via);
        state.unresolved.delete(sub);
      } catch (err) {
        if (err.fatal) throw err;
        state.error = state.error || String(err.message || err);
        state.via.add('error');
        break; // 后续裁块不再继续请求，避免故障时连续调用
      }
    }
  }

  // 汇总每个框（同框多拆块按 sub 顺序拼回；并回一格的框正文已写在 primarySub 上）
  for (const state of states) {
    const subs = [...state.partsBySub.keys()].sort((a, b) => a - b);
    const remainingUnresolved = subs.filter((sub) => state.unresolved.has(sub) && !state.partTexts.has(sub));
    if (remainingUnresolved.length || state.error) {
      results[state.boxIndex] = {
        text: '',
        via: 'error',
        error: state.error || `仍有 ${remainingUnresolved.length} 块未识别`,
      };
      delete nextCacheBoxes[state.boxId];
      continue;
    }
    const texts = [];
    for (const sub of subs) {
      const t = String(state.partTexts.get(sub) || '').trim();
      if (t) texts.push(t);
    }
    const text = texts.join('\n');
    let via = 'batch';
    const fallbackVia = state.via.has('fallback') || state.via.has('text') || state.via.has('rich')
      || state.via.has('rich_fallback') || state.via.has('rich_refrag');
    if (fallbackVia) via = text ? 'batch_fallback' : 'empty';
    else if (!state.via.has('batch') && !text) via = 'blank';
    results[state.boxIndex] = { text, via };
    if (text) {
      nextCacheBoxes[state.boxId] = { hash: state.hash, text, updatedAt: new Date().toISOString() };
    } else {
      delete nextCacheBoxes[state.boxId];
    }
  }

  return {
    results,
    stats,
    usage: totalUsage.total_tokens ? totalUsage : null,
    cache: { version: 1, boxes: nextCacheBoxes },
  };
}
