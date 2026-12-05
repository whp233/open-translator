/**
 * 解析「编号气泡拼图（Contact Sheet）」的 OCR 文本。
 * 拼图上的每个气泡上方都印有清晰标签 `[[1]]` / `[#1]` / `#1`，
 * 此解析器将纯文本切分并精准映射回对应的气泡 boxId，同时清洗残留标记。
 */
export function parseCollageOcrText(rawText, boxIds = []) {
  const cleaned = String(rawText || '')
    .replace(/<[｜|]ref[｜|]>[\s\S]*?<[｜|]\/ref[｜|]>\s*<[｜|]box[｜|]>[\s\S]*?<[｜|]\/box[｜|]>/g, '\n')
    .replace(/\r\n/g, '\n')
    .trim();

  if (!cleaned || boxIds.length === 0) return [];

  // 优先按显式编号标记切分：支持 [#1], [1], #1, 【#1】, 1) 等格式
  const markerRegex = /(?:^|\n)\s*(?:[\[【]\s*#?(\d{1,3})\s*[\]】]|#\s*(\d{1,3})\b)\s*[:：]?\s*/g;
  const hits = [];
  let m;
  while ((m = markerRegex.exec(cleaned)) !== null) {
    const num = Number(m[1] || m[2]);
    if (num >= 1 && num <= boxIds.length) {
      hits.push({ num, start: m.index, contentStart: markerRegex.lastIndex });
    }
  }

  const byOrder = new Map();
  if (hits.length > 0) {
    for (let i = 0; i < hits.length; i++) {
      const cur = hits[i];
      const end = i + 1 < hits.length ? hits[i + 1].start : cleaned.length;
      const body = cleaned.slice(cur.contentStart, end).trim();
      if (!byOrder.has(cur.num) || body.length > byOrder.get(cur.num).length) {
        byOrder.set(cur.num, body);
      }
    }
  } else {
    // 若 OCR 漏掉了编号标签，按空行分段顺序兜底映射
    const paras = cleaned
      .split(/\n{2,}/)
      .map((s) => s.trim())
      .filter(Boolean);
    paras.forEach((p, idx) => {
      if (idx < boxIds.length) byOrder.set(idx + 1, p);
    });
  }

  return boxIds.map((id, idx) => ({
    id,
    order: idx + 1,
    text: byOrder.get(idx + 1) || '',
  }));
}
