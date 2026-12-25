/**
 * 智能框选撤回：把「鼠标框选的一片区域」映射到汉化对象（气泡框），
 * 只回滚落在区域内的对象自己的翻译 / 嵌字 / 修图成果，不改动区域外或未被命中的对象。
 * 纯函数、无 DOM 依赖，供 web/app.js 与 node --test 共用。
 */

/** 框选区与气泡的重叠达到该比例即视为「涉及该对象」。 */
export const REGION_UNDO_MIN_OVERLAP = 0.35;

const clamp01 = (v) => {
  const n = Number.isFinite(Number(v)) ? Number(v) : 0;
  return Math.max(0, Math.min(1, n));
};

/** 把拖拽起止点（页面归一化坐标，可任意方向）规范成 {x,y,w,h}，并裁剪到页面内。 */
export function normalizeRegion(x1, y1, x2, y2) {
  const ax = clamp01(Math.min(Number(x1), Number(x2)));
  const ay = clamp01(Math.min(Number(y1), Number(y2)));
  const bx = clamp01(Math.max(Number(x1), Number(x2)));
  const by = clamp01(Math.max(Number(y1), Number(y2)));
  return {
    x: Number(ax.toFixed(5)),
    y: Number(ay.toFixed(5)),
    w: Number((bx - ax).toFixed(5)),
    h: Number((by - ay).toFixed(5)),
  };
}

/** 气泡框被选区覆盖的面积比例（0–1）。 */
export function regionOverlapRatio(box, region) {
  const bw = Math.max(0, Number(box?.w) || 0);
  const bh = Math.max(0, Number(box?.h) || 0);
  const area = bw * bh;
  if (area <= 0 || !region) return 0;
  const bx = Number(box.x) || 0;
  const by = Number(box.y) || 0;
  const ix1 = Math.max(bx, region.x);
  const iy1 = Math.max(by, region.y);
  const ix2 = Math.min(bx + bw, region.x + region.w);
  const iy2 = Math.min(by + bh, region.y + region.h);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  return (iw * ih) / area;
}

/** 气泡中心是否落在选区内。 */
export function boxCenterInRegion(box, region) {
  if (!box || !region) return false;
  const cx = (Number(box.x) || 0) + (Number(box.w) || 0) / 2;
  const cy = (Number(box.y) || 0) + (Number(box.h) || 0) / 2;
  return cx >= region.x && cx <= region.x + region.w && cy >= region.y && cy <= region.y + region.h;
}

/**
 * 识别选区涉及的汉化对象：中心在选区内，或框面积有 ≥ minOverlap 落在选区内。
 * 仅边缘擦到一点的气泡不算（避免误伤区域外对象）；结果按阅读顺序排序。
 */
export function boxesInRegion(boxes, region, { minOverlap = REGION_UNDO_MIN_OVERLAP } = {}) {
  if (!region) return [];
  const hit = (boxes || []).filter((b) => (
    regionOverlapRatio(b, region) >= minOverlap || boxCenterInRegion(b, region)
  ));
  return hit.sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
}

/**
 * 只还原指定对象自己的汉化产物：清空译文 / 备注，状态回到待处理；
 * 保留原框位置、字号等锚点信息与 OCR 原文（对象还在，方便重新翻译或单独重跑修图）。
 * 返回新数组（不改动入参）与真正发生变化的对象 id。
 */
export function revertBoxesForRegion(boxes, boxIds) {
  const idSet = new Set((boxIds || []).map(String));
  const changedIds = [];
  const out = (boxes || []).map((b) => {
    if (!idSet.has(String(b.id))) return b;
    const next = JSON.parse(JSON.stringify(b));
    const hadText = Boolean(String(next.translatedText || '').trim());
    const hadNote = Boolean(String(next.note || '').trim());
    const hadStatus = (next.status || 'pending') !== 'pending';
    next.translatedText = '';
    next.note = '';
    next.status = 'pending';
    if (hadText || hadNote || hadStatus) changedIds.push(String(next.id));
    return next;
  });
  return { boxes: out, changedIds };
}

/** 把若干气泡框换算成页面像素矩形（裁到画布范围内）。 */
export function boxPixelRects(boxes, W, H, padPx = 0) {
  const rects = [];
  const pad = Math.max(0, Number(padPx) || 0);
  for (const b of boxes || []) {
    const x = Math.max(0, Math.floor((Number(b.x) || 0) * W) - pad);
    const y = Math.max(0, Math.floor((Number(b.y) || 0) * H) - pad);
    const x2 = Math.min(W, Math.ceil(((Number(b.x) || 0) + (Number(b.w) || 0)) * W) + pad);
    const y2 = Math.min(H, Math.ceil(((Number(b.y) || 0) + (Number(b.h) || 0)) * H) + pad);
    if (x2 - x > 0 && y2 - y > 0) rects.push({ x, y, w: x2 - x, h: y2 - y });
  }
  return rects;
}

/** ImageData 上是否有任何不透明像素（用来判断该框是否真的被修过）。 */
export function imageDataHasPixels(imgData) {
  const data = imgData?.data;
  if (!data) return false;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] > 0) return true;
  }
  return false;
}
