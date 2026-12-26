/**
 * OCR 气泡裁图（浏览器本地裁块，无 DOM 测试可只引用纯函数部分）。
 *
 * 背景：手机算力节点只暴露 /health /detect /inpaint，不提供 /crops（ADR-16）。
 * 识字阶段的裁块必须由电脑本机完成：工作台浏览器用 Canvas 裁图后随 /api/ocr-bubbles 上传。
 * 算法对齐 worker/server.py 的 VisionEngine.crops / _split_crop：
 *   框外扩 4–10px → 缩放到短边 ≥140 / 长边 ≤840 → 竖排列拆（右→左，最多 3 层）
 *   → 轻度锐化 → 四周补 24px 纯白边 → PNG Data URL。
 */

export const CROP_PAD_RATIO = 0.05;
export const CROP_MIN_SIDE = 140;
export const CROP_MAX_SIDE = 840;
export const CROP_WHITE_PAD = 24;

/** 归一化框 → 原图像素裁切矩形（与 Python 版一致的 4–10px 外扩和裁剪）。 */
export function computeCropRect(box, imgW, imgH, padRatio = CROP_PAD_RATIO) {
  const W = Math.max(0, Math.round(Number(imgW) || 0));
  const H = Math.max(0, Math.round(Number(imgH) || 0));
  const bx = Number(box?.x) || 0;
  const by = Number(box?.y) || 0;
  const bw = Number(box?.w) || 0;
  const bh = Number(box?.h) || 0;
  const bwPx = bw * W;
  const bhPx = bh * H;
  const padX = Math.max(4, Math.min(10, Math.round(bwPx * padRatio)));
  const padY = Math.max(4, Math.min(10, Math.round(bhPx * padRatio)));
  const x1 = Math.max(0, Math.round(bx * W) - padX);
  const y1 = Math.max(0, Math.round(by * H) - padY);
  const x2 = Math.min(W, Math.round((bx + bw) * W) + padX);
  const y2 = Math.min(H, Math.round((by + bh) * H) + padY);
  return { x: x1, y: y1, w: Math.max(0, x2 - x1), h: Math.max(0, y2 - y1) };
}

/** 裁图缩放倍率：短边不足时最多放大 3 倍，长边封顶 840px。 */
export function computeCropScale(w, h, minSide = CROP_MIN_SIDE, maxSide = CROP_MAX_SIDE) {
  let scale = 1;
  const curMin = Math.min(w, h);
  if (curMin < minSide) scale = Math.min(3, minSide / Math.max(1, curMin));
  const curMax = Math.max(w, h);
  if (curMax * scale > maxSide) scale = maxSide / Math.max(1, curMax);
  return scale;
}

function inkMask(rgba, width, height) {
  const ink = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < width * height; i++, p += 4) {
    const gray = rgba[p] * 0.299 + rgba[p + 1] * 0.587 + rgba[p + 2] * 0.114;
    if (gray < 140) ink[i] = 1;
  }
  return ink;
}

function sliceColumns(crop, x0, x1) {
  const { data, width, height } = crop;
  const w = x1 - x0;
  const out = new Uint8ClampedArray(w * height * 4);
  for (let y = 0; y < height; y++) {
    const src = (y * width + x0) * 4;
    out.set(data.subarray(src, src + w * 4), y * w * 4);
  }
  return { data: out, width: w, height };
}

/**
 * 按空白带做列拆（右→左，最多递归 3 层），对齐 worker/server.py 的 _split_crop：
 * 只做列拆、不做行拆（行拆会把竖排文字按字间隙切碎）。
 */
export function splitCropColumns(crop, depth = 0) {
  const { data, width: w, height: h } = crop;
  if (depth >= 3 || Math.min(h, w) < 24 || Math.max(h, w) < 80) return [crop];
  if (h < 120) return [crop]; // col_split_ok
  const ink = inkMask(data, w, h);
  const colInk = new Uint32Array(w);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (ink[row + x]) colInk[x]++;
    }
  }
  const lo = Math.floor(w * 0.15);
  const hi = Math.max(Math.floor(w * 0.85), lo + 1);
  const emptyThreshold = Math.max(1, Math.floor(h * 0.03));
  let bestLen = 0;
  let bestS = -1;
  let bestE = -1;
  let runS = -1;
  for (let i = lo; i < hi; i++) {
    if (colInk[i] <= emptyThreshold) {
      if (runS < 0) runS = i;
      const len = i - runS + 1;
      if (len > bestLen) {
        bestLen = len;
        bestS = runS;
        bestE = i + 1;
      }
    } else {
      runS = -1;
    }
  }
  if (bestLen < 10) return [crop];
  let leftInk = 0;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < bestS; x++) leftInk += ink[row + x];
  }
  let rightInk = 0;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = bestE; x < w; x++) rightInk += ink[row + x];
  }
  const leftArea = bestS * h;
  const rightArea = (w - bestE) * h;
  if (!leftArea || !rightArea) return [crop];
  if (leftInk / leftArea < 0.015 || rightInk / rightArea < 0.015) return [crop];
  const pieces = [
    sliceColumns(crop, bestE, w), // 右列先读
    sliceColumns(crop, 0, bestS),
  ];
  const out = [];
  for (const piece of pieces) out.push(...splitCropColumns(piece, depth + 1));
  return out;
}

const BLUR_KERNEL = [1, 4, 6, 4, 1]; // 二项式 5 抽头，σ=1.0

/** 轻度锐化：1.25*原图 − 0.25*高斯模糊（σ≈1.0），对齐 Python 的 GaussianBlur + addWeighted。 */
export function unsharpCrop(crop) {
  const { data, width: w, height: h } = crop;
  const tmp = new Float32Array(w * h * 3);
  const blur = new Float32Array(w * h * 3);
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let sum = 0;
        let wsum = 0;
        for (let k = -2; k <= 2; k++) {
          const xx = Math.min(w - 1, Math.max(0, x + k));
          const wt = BLUR_KERNEL[k + 2];
          sum += data[(row + xx) * 4 + c] * wt;
          wsum += wt;
        }
        tmp[(row + x) * 3 + c] = sum / wsum;
      }
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let sum = 0;
        let wsum = 0;
        for (let k = -2; k <= 2; k++) {
          const yy = Math.min(h - 1, Math.max(0, y + k));
          const wt = BLUR_KERNEL[k + 2];
          sum += tmp[(yy * w + x) * 3 + c] * wt;
          wsum += wt;
        }
        blur[(y * w + x) * 3 + c] = sum / wsum;
      }
    }
  }
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0, p = 0, q = 0; i < w * h; i++, p += 4, q += 3) {
    out[p] = 1.25 * data[p] - 0.25 * blur[q];
    out[p + 1] = 1.25 * data[p + 1] - 0.25 * blur[q + 1];
    out[p + 2] = 1.25 * data[p + 2] - 0.25 * blur[q + 2];
    out[p + 3] = data[p + 3];
  }
  return { data: out, width: w, height: h };
}

/** 四周补纯白留白（默认 24px），防止贴边文字触发 OCR 漏读/退化。 */
export function padCropWhite(crop, pad = CROP_WHITE_PAD) {
  const w = crop.width + pad * 2;
  const h = crop.height + pad * 2;
  const data = new Uint8ClampedArray(w * h * 4);
  data.fill(255);
  for (let y = 0; y < crop.height; y++) {
    const src = y * crop.width * 4;
    const dst = ((y + pad) * w + pad) * 4;
    data.set(crop.data.subarray(src, src + crop.width * 4), dst);
  }
  return { data, width: w, height: h };
}

function encodePngDataUrl(crop, doc) {
  const canvas = doc.createElement('canvas');
  canvas.width = crop.width;
  canvas.height = crop.height;
  const ctx = canvas.getContext('2d');
  const imageData = ctx.createImageData(crop.width, crop.height);
  imageData.data.set(crop.data);
  ctx.putImageData(imageData, 0, 0);
  return canvas.toDataURL('image/png');
}

function readScaledCrop(img, rect, doc) {
  const src = doc.createElement('canvas');
  src.width = rect.w;
  src.height = rect.h;
  const sctx = src.getContext('2d', { willReadFrequently: true });
  sctx.drawImage(img, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);
  const scale = computeCropScale(rect.w, rect.h);
  let target = src;
  if (Math.abs(scale - 1) > 0.05) {
    const nw = Math.max(8, Math.round(rect.w * scale));
    const nh = Math.max(8, Math.round(rect.h * scale));
    target = doc.createElement('canvas');
    target.width = nw;
    target.height = nh;
    const tctx = target.getContext('2d', { willReadFrequently: true });
    tctx.imageSmoothingEnabled = true;
    tctx.imageSmoothingQuality = 'high';
    tctx.drawImage(src, 0, 0, nw, nh);
  }
  const id = target.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, target.width, target.height);
  return { data: id.data, width: target.width, height: target.height };
}

/**
 * 为 OCR 生成浏览器本地裁图：返回 [{ boxId, parts: [{ sub, width, height, dataUrl }] }]。
 * targetBoxIds 为空时处理全部气泡框。
 */
export function buildOcrCropTargets(img, boxes, targetBoxIds = null, opts = {}) {
  const doc = opts.document || document;
  const W = Number(img?.naturalWidth || img?.width || 0);
  const H = Number(img?.naturalHeight || img?.height || 0);
  if (!img || !W || !H) throw new Error('页面原图尚未加载，无法在本地裁块');
  const targetSet = Array.isArray(targetBoxIds) && targetBoxIds.length ? new Set(targetBoxIds.map(String)) : null;
  const split = opts.split !== false;
  const padRatio = Number.isFinite(opts.padRatio) ? opts.padRatio : CROP_PAD_RATIO;
  const out = [];
  for (const box of boxes || []) {
    if (targetSet && !targetSet.has(String(box.id))) continue;
    const rect = computeCropRect(box, W, H, padRatio);
    if (rect.w < 8 || rect.h < 8) {
      out.push({ boxId: String(box.id), parts: [] });
      continue;
    }
    const base = readScaledCrop(img, rect, doc);
    const pieces = split ? splitCropColumns(base) : [base];
    const parts = pieces.map((piece, sub) => {
      const padded = padCropWhite(unsharpCrop(piece), CROP_WHITE_PAD);
      return {
        sub,
        width: padded.width,
        height: padded.height,
        dataUrl: encodePngDataUrl(padded, doc),
      };
    });
    out.push({ boxId: String(box.id), parts });
  }
  return out;
}
