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
function tryParseHtmlTableCollage(text, validOrders) {
  if (!/<table\b/i.test(text)) return null;
  const orderSet = validOrders instanceof Set
    ? validOrders
    : new Set(Array.isArray(validOrders) ? validOrders : []);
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
        if (orderSet.has(num) && colIdx < dataRow.length) {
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
  const tableMap = tryParseHtmlTableCollage(raw, validOrders);
  if (tableMap) {
    return boxIds.map((id, idx) => ({
      id,
      order: orders[idx],
      text: tableMap.get(orders[idx]) || '',
    }));
  }
  // HTML 表格存在但无法可靠解析时直接留空，避免剥标签后单元格粘连导致串框
  if (/<table\b/i.test(raw)) {
    return boxIds.map((id, idx) => ({ id, order: orders[idx], text: '' }));
  }

  const cleaned = stripHtmlTags(raw);

  // 2. 按显式编号标记切分：支持 === BUBBLE 1 ===, BUBBLE 1, [#1], [1], #1, 【#1】
  const markerRegex = /(?:^|\n)\s*(?:={2,}\s*BUBBLE\s*#?(\d{1,3})\s*={2,}|BUBBLE\s*#?(\d{1,3})\b|[\[【]\s*#?(\d{1,3})\s*[\]】]|#\s*(\d{1,3})\b)\s*[:：]?\s*/gi;
  const hits = [];
  let m;
  while ((m = markerRegex.exec(cleaned)) !== null) {
    const num = Number(m[1] || m[2] || m[3] || m[4]);
    if (validOrders.has(num)) {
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
