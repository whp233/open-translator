import { decodePng, encodePngRgb } from './png.js';

/**
 * OCR 批量拼版（本机无损处理 + 云端少调用）：
 *  - 每个气泡裁图先裁到“文字墨迹包围盒”并补白边（实测：整张气泡裁图会被 OCR 当成插画跳过，
 *    裁到只剩文字后才会被当成文本块识别）；
 *  - 同一气泡被 worker 拆开的子块在白底上横向并回一格，保持“一框一格”；
 *  - 各格按原像素尺寸排到同一张白底图，绝不缩小；超出预算自动拆成多张 → 每张只计 1 个成功识别页；
 *  - 默认预算参考整页扫描图大小（约 2MP、长边 2000）：不高于模型处理单页的常见输入规模。
 */
export const DEFAULT_BATCH_LIMITS = Object.freeze({
  maxWidth: 1600,
  maxHeight: 3200,
  maxPixels: 2_000_000,
  maxCells: 12,
  gap: 24,
  margin: 24,
});

export function decodeCropDataUrl(dataUrl) {
  const match = String(dataUrl || '').match(/^data:image\/png;base64,(.+)$/);
  if (!match) throw new Error('裁图不是 PNG Data URL');
  return decodePng(Buffer.from(match[1], 'base64'));
}

/**
 * 保守空白判定：只看裁图中央 60% 区域，若几乎没有任何深色像素才视为空白框。
 * 用于跳过明显的空框/纯装饰框，绝不在有墨迹（含浅色文字、网点底纹）时跳过。
 */
export function isEffectivelyBlank(img, { darkLuma = 200, minDarkPixels = 3, insetRatio = 0.2 } = {}) {
  const { width, height, rgba } = img;
  const insetX = Math.floor(width * insetRatio);
  const insetY = Math.floor(height * insetRatio);
  const x0 = Math.max(0, insetX);
  const x1 = Math.min(width, width - insetX);
  const y0 = Math.max(0, insetY);
  const y1 = Math.min(height, height - insetY);
  if (x1 <= x0 || y1 <= y0) return false;
  let dark = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;
      const l = rgba[i] * 0.299 + rgba[i + 1] * 0.587 + rgba[i + 2] * 0.114;
      if (l < darkLuma) {
        dark++;
        if (dark >= minDarkPixels) return false;
      }
    }
  }
  return true;
}

/**
 * 裁到文字区域：在裁图内缩 16% 的范围内找深色墨迹包围盒（躲开贴边的气泡描边/背景网点），
 * 再留出外扩 + 纯白边距。返回新的 RGBA 图；扫描范围内没墨迹时返回 null。
 * 注意：只裁不做二值化——实测二值化会丢字，保留原灰度抗锯齿文字识别最准。
 */
export function tightTextCrop(img, { insetRatio = 0.16, pad = 18, darkLuma = 150, growRatio = 0.12 } = {}) {
  const { width, height, rgba } = img;
  const insetX = Math.floor(width * insetRatio);
  const insetY = Math.floor(height * insetRatio);
  const x0 = Math.max(0, Math.min(insetX, width - 1));
  const x1 = Math.max(x0 + 1, Math.min(width, width - insetX));
  const y0 = Math.max(0, Math.min(insetY, height - 1));
  const y1 = Math.max(y0 + 1, Math.min(height, height - insetY));
  let bx0 = width;
  let by0 = height;
  let bx1 = -1;
  let by1 = -1;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;
      const l = rgba[i] * 0.299 + rgba[i + 1] * 0.587 + rgba[i + 2] * 0.114;
      if (l < darkLuma) {
        if (x < bx0) bx0 = x;
        if (x > bx1) bx1 = x;
        if (y < by0) by0 = y;
        if (y > by1) by1 = y;
      }
    }
  }
  if (bx1 < 0) return null;
  const grow = Math.max(pad, Math.round(Math.min(bx1 - bx0 + 1, by1 - by0 + 1) * growRatio));
  const cx0 = Math.max(0, bx0 - grow);
  const cy0 = Math.max(0, by0 - grow);
  const cx1 = Math.min(width - 1, bx1 + grow);
  const cy1 = Math.min(height - 1, by1 + grow);
  const w = cx1 - cx0 + 1;
  const h = cy1 - cy0 + 1;
  if (w >= width && h >= height) return { width, height, rgba: new Uint8Array(rgba) };
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = ((cy0 + y) * width + (cx0 + x)) * 4;
      const d = (y * w + x) * 4;
      out[d] = rgba[s];
      out[d + 1] = rgba[s + 1];
      out[d + 2] = rgba[s + 2];
      out[d + 3] = 255;
    }
  }
  return { width: w, height: h, rgba: out };
}

/**
 * 把同一个框被拆开的多个子块在白底上横向并回一格（保留原像素，不缩放）。
 */
export function mergeCropParts(imgs, gap = 16) {
  const list = (imgs || []).filter(Boolean);
  if (!list.length) return null;
  if (list.length === 1) return list[0];
  const width = list.reduce((sum, im) => sum + im.width, 0) + gap * (list.length - 1);
  const height = Math.max(...list.map((im) => im.height));
  const rgba = new Uint8Array(width * height * 4).fill(255);
  let offsetX = 0;
  for (const im of list) {
    for (let y = 0; y < im.height; y++) {
      for (let x = 0; x < im.width; x++) {
        const s = (y * im.width + x) * 4;
        const d = (y * width + x + offsetX) * 4;
        rgba[d] = im.rgba[s];
        rgba[d + 1] = im.rgba[s + 1];
        rgba[d + 2] = im.rgba[s + 2];
        rgba[d + 3] = 255;
      }
    }
    offsetX += im.width + gap;
  }
  return { width, height, rgba };
}

/**
 * 解析 text_recognition 返回的纯文本：实测多格拼版会按格顺序输出，格与格之间用空行分段。
 * 只按空行切段，不猜测段内行合并（换行由 cleanOcrText 统一处理）。
 */
export function splitOcrParagraphs(rawText) {
  return String(rawText || '')
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n[ \t]*\n+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * 把同一个框被“行拆”的多个子块在白底上纵向叠回一格（保持上→下原始顺序，原像素不缩放）。
 */
export function stackCropParts(imgs, gap = 16) {
  const list = (imgs || []).filter(Boolean);
  if (!list.length) return null;
  if (list.length === 1) return list[0];
  const width = Math.max(...list.map((im) => im.width));
  const height = list.reduce((sum, im) => sum + im.height, 0) + gap * (list.length - 1);
  const rgba = new Uint8Array(width * height * 4).fill(255);
  let offsetY = 0;
  for (const im of list) {
    for (let y = 0; y < im.height; y++) {
      for (let x = 0; x < im.width; x++) {
        const s = (y * im.width + x) * 4;
        const d = ((offsetY + y) * width + x) * 4;
        rgba[d] = im.rgba[s];
        rgba[d + 1] = im.rgba[s + 1];
        rgba[d + 2] = im.rgba[s + 2];
        rgba[d + 3] = 255;
      }
    }
    offsetY += im.height + gap;
  }
  return { width, height, rgba };
}

/**
 * 竖排文字被逐字换行输出（"マ\nド\nロ…"）时，把连续的单字行合并回一行，供“按行分段”使用。
 * 空行保留为分隔，不跨空行合并。
 */
export function foldSingleCharLines(rawText) {
  const lines = String(rawText || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let run = null;
  for (const line of lines) {
    const t = line.trim();
    if (!t) {
      if (out.length && out[out.length - 1] !== '') out.push('');
      run = null;
      continue;
    }
    if ([...t].length === 1) {
      if (run !== null) out[run] += t;
      else {
        out.push(t);
        run = out.length - 1;
      }
      continue;
    }
    out.push(t);
    run = null;
  }
  return out.join('\n').trim();
}

/**
 * 把拼版返回的纯文本切成“每格一段”。真机实测输出分段有两种形态：
 *  - 格间空行（优先）：按空行切，段数 == 格数才接受；
 *  - 格间无空行、格内竖排逐字成行（次选）：合并连续单字行后按行切，行数 == 格数才接受。
 * 都对不上返回 null，由调用方整张退回逐泡——绝不按残缺结果猜归属。
 */
export function splitOcrSegments(rawText, cellCount) {
  const paras = splitOcrParagraphs(rawText);
  if (paras.length === cellCount) return { segments: paras, mode: 'paragraph' };
  if (cellCount > 1) {
    const lines = foldSingleCharLines(rawText).split('\n').map((s) => s.trim()).filter(Boolean);
    if (lines.length === cellCount) return { segments: lines, mode: 'line' };
  }
  return { segments: null, mode: 'mismatch' };
}


/**
 * 单列顺序拼版（保留给定顺序，不做重排）：
 * 一格一行从上到下排列。实测多列网格会让模型按自己的版面阅读顺序输出（SFX 位置一乱就把文字回填错框），
 * 单列时“放置顺序 = 从上到下顺序”，顺序回填才可靠。
 * parts: [{ width, height, ... }]，返回 [{ width, height, cells: [{ partIndex, x, y, w, h }] }]。
 * 单个裁图超出预算时也不缩小，独占一张页。
 */
export function planOcrBatches(parts, opts = {}) {
  const lim = { ...DEFAULT_BATCH_LIMITS, ...opts };
  const sheets = [];
  let cells = [];
  let width = 0;
  let height = 0;

  const finalize = () => {
    if (!cells.length) return;
    sheets.push({
      width: width + lim.margin * 2,
      height: height + lim.margin * 2,
      cells,
    });
    cells = [];
    width = 0;
    height = 0;
  };

  (parts || []).forEach((part, partIndex) => {
    const w = part.width;
    const h = part.height;
    const candW = Math.max(width, w);
    const candH = height ? height + lim.gap + h : h;
    const candSheetW = candW + lim.margin * 2;
    const candSheetH = candH + lim.margin * 2;
    const ok = cells.length + 1 <= lim.maxCells
      && candSheetW <= lim.maxWidth
      && candSheetH <= lim.maxHeight
      && candSheetW * candSheetH <= lim.maxPixels;
    if (!ok && cells.length) finalize();
    const y = lim.margin + (cells.length ? height + lim.gap : 0);
    cells.push({ partIndex, x: lim.margin, y, w, h });
    width = Math.max(width, w);
    height = height ? height + lim.gap + h : h;
    const sheetW = width + lim.margin * 2;
    const sheetH = height + lim.margin * 2;
    const aloneOk = cells.length <= lim.maxCells
      && sheetW <= lim.maxWidth
      && sheetH <= lim.maxHeight
      && sheetW * sheetH <= lim.maxPixels;
    if (!aloneOk) finalize();
  });
  finalize();
  return sheets;
}

/**
 * 按 cells 布局把已解码的裁图（RGBA）无损贴到白底 RGB 画布并编码 PNG。
 * decodedByPartIndex: Map<partIndex, { width, height, rgba }>
 */
export function composeBatchSheet(sheet, decodedByPartIndex) {
  const { width, height, cells } = sheet;
  const rgb = new Uint8Array(width * height * 3).fill(255);
  for (const cell of cells) {
    const img = decodedByPartIndex.get(cell.partIndex);
    if (!img) throw new Error('缺少裁图像素，无法拼版');
    const copyW = Math.min(img.width, cell.w);
    const copyH = Math.min(img.height, cell.h);
    for (let y = 0; y < copyH; y++) {
      let src = y * img.width * 4;
      let dst = ((cell.y + y) * width + cell.x) * 3;
      for (let x = 0; x < copyW; x++) {
        rgb[dst] = img.rgba[src];
        rgb[dst + 1] = img.rgba[src + 1];
        rgb[dst + 2] = img.rgba[src + 2];
        src += 4;
        dst += 3;
      }
    }
  }
  return encodePngRgb(width, height, rgb);
}
