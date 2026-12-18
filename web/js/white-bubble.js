/**
 * 浏览器端白气泡分类 + 纯白直填（零传输，ADR-01 / ADR-05 的首版实现）
 *
 * 判据（首版，需用真实样张校准，见 docs/M0_METRICS.md）：
 *  - 在框内 90% 椭圆区域采样
 *  - 近白像素（luma >= 225）占比 >= 0.72 且背景亮度中位 >= 225 → flat（白气泡）
 *  - 否则 → texture（交给 MI-GAN / LaMa 等模型，不在浏览器硬修）
 *  - 拟声框（preset=sfx 或 sfxMode=keep）→ 只遮字路由，不直填
 *
 * 直填只改框内 88% 椭圆内的深色墨迹像素，保留气泡黑边与白描边环。
 */

const DEFAULTS = {
  whiteLuma: 225,
  bgMinLuma: 225,
  whiteRatioMin: 0.72,
  darkLuma: 96,
  darkRatioMax: 0.30,
  insetRatio: 0.88,
  inkDelta: 22, // 相对背景：luma < bg - inkDelta 视为墨迹
  sampleStep: 2,
};

export function boxRectPx(box, W, H) {
  return {
    x: Math.max(0, Math.round(box.x * W)),
    y: Math.max(0, Math.round(box.y * H)),
    w: Math.max(1, Math.min(W - Math.round(box.x * W), Math.round(box.w * W))),
    h: Math.max(1, Math.min(H - Math.round(box.y * H), Math.round(box.h * H))),
  };
}

function lumaAt(data, idx) {
  return data[idx] * 0.299 + data[idx + 1] * 0.587 + data[idx + 2] * 0.114;
}

function isSfxBox(box, projectSfxMode = 'translate') {
  if (box?.preset === 'sfx') return true;
  const mode = box?.sfxMode || 'inherit';
  if (mode === 'keep') return true;
  if (mode === 'translate') return false;
  return projectSfxMode === 'keep';
}

/** 分析单个框：返回类型与亮度统计 */
export function analyzeBubble(data, W, H, box, opts = {}) {
  const cfg = { ...DEFAULTS, ...opts };
  const rect = boxRectPx(box, W, H);
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const rx = (rect.w / 2) * cfg.insetRatio;
  const ry = (rect.h / 2) * cfg.insetRatio;
  let total = 0;
  let white = 0;
  let dark = 0;
  const brightSamples = [];
  const step = Math.max(1, cfg.sampleStep);

  for (let y = Math.max(0, Math.floor(cy - ry)); y < Math.min(H, Math.ceil(cy + ry)); y += step) {
    const dy = (y + 0.5 - cy) / ry;
    for (let x = Math.max(0, Math.floor(cx - rx)); x < Math.min(W, Math.ceil(cx + rx)); x += step) {
      const dx = (x + 0.5 - cx) / rx;
      if (dx * dx + dy * dy > 1) continue;
      const l = lumaAt(data, (y * W + x) * 4);
      total++;
      if (l >= cfg.whiteLuma) {
        white++;
        brightSamples.push(l);
      } else if (l <= cfg.darkLuma) {
        dark++;
      }
    }
  }
  if (!total) {
    return { type: 'texture', whiteRatio: 0, darkRatio: 0, bgLuma: 0, total: 0 };
  }
  brightSamples.sort((a, b) => a - b);
  const bgLuma = brightSamples.length
    ? brightSamples[Math.floor(brightSamples.length / 2)]
    : 0;
  const whiteRatio = white / total;
  const darkRatio = dark / total;
  const flat = whiteRatio >= cfg.whiteRatioMin && bgLuma >= cfg.bgMinLuma && darkRatio <= cfg.darkRatioMax;
  return {
    type: flat ? 'flat' : 'texture',
    whiteRatio: Number(whiteRatio.toFixed(4)),
    darkRatio: Number(darkRatio.toFixed(4)),
    bgLuma: Math.round(bgLuma),
    total,
  };
}

/**
 * 纯白气泡直填：把框内 88% 椭圆中的墨迹像素替换为背景白色。
 * 直接修改传入的 ImageData（RGBA）。
 */
export function directFillFlatBox(imageData, W, H, box, opts = {}) {
  const cfg = { ...DEFAULTS, ...opts };
  const data = imageData.data;
  const rect = boxRectPx(box, W, H);
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const rx = (rect.w / 2) * cfg.insetRatio;
  const ry = (rect.h / 2) * cfg.insetRatio;

  // 背景色：椭圆内近白像素的 RGB 中位（模拟纸白，而非硬编码 255）
  const rs = [], gs = [], bs = [];
  const step = Math.max(1, cfg.sampleStep);
  for (let y = Math.max(0, Math.floor(cy - ry)); y < Math.min(H, Math.ceil(cy + ry)); y += step) {
    const dy = (y + 0.5 - cy) / ry;
    for (let x = Math.max(0, Math.floor(cx - rx)); x < Math.min(W, Math.ceil(cx + rx)); x += step) {
      const dx = (x + 0.5 - cx) / rx;
      if (dx * dx + dy * dy > 1) continue;
      const i = (y * W + x) * 4;
      if (lumaAt(data, i) >= cfg.whiteLuma) {
        rs.push(data[i]); gs.push(data[i + 1]); bs.push(data[i + 2]);
      }
    }
  }
  const med = (arr, fallback) => {
    if (!arr.length) return fallback;
    arr.sort((a, b) => a - b);
    return arr[Math.floor(arr.length / 2)];
  };
  const bgR = med(rs, 255), bgG = med(gs, 255), bgB = med(bs, 255);
  const bgLuma = bgR * 0.299 + bgG * 0.587 + bgB * 0.114;
  const cut = bgLuma - cfg.inkDelta;
  let changed = 0;

  for (let y = Math.max(0, Math.floor(cy - ry)); y < Math.min(H, Math.ceil(cy + ry)); y++) {
    const dy = (y + 0.5 - cy) / ry;
    for (let x = Math.max(0, Math.floor(cx - rx)); x < Math.min(W, Math.ceil(cx + rx)); x++) {
      const dx = (x + 0.5 - cx) / rx;
      if (dx * dx + dy * dy > 1) continue;
      const i = (y * W + x) * 4;
      if (lumaAt(data, i) < cut) {
        data[i] = bgR;
        data[i + 1] = bgG;
        data[i + 2] = bgB;
        data[i + 3] = 255;
        changed++;
      }
    }
  }
  return { changed, bg: [bgR, bgG, bgB], bgLuma: Math.round(bgLuma), type: 'flat' };
}

/**
 * 对一页的所有气泡做分类路由：flat 直接像素级填白，texture 留给模型，sfx 只遮字。
 * 返回路由结果（不负责传输/持久化）。
 */
export function routeAndFillBubbles(imageData, W, H, boxes, opts = {}) {
  const cfg = { ...DEFAULTS, ...opts };
  const projectSfxMode = cfg.projectSfxMode || 'translate';
  const flat = [];
  const texture = [];
  const sfx = [];
  let filledPixels = 0;
  for (const box of boxes || []) {
    if (isSfxBox(box, projectSfxMode)) {
      sfx.push({ id: box.id, order: box.order });
      continue;
    }
    const analysis = analyzeBubble(imageData.data, W, H, box, cfg);
    if (analysis.type === 'flat') {
      const res = directFillFlatBox(imageData, W, H, box, cfg);
      filledPixels += res.changed;
      flat.push({ id: box.id, order: box.order, changed: res.changed, analysis });
    } else {
      texture.push({ id: box.id, order: box.order, analysis });
    }
  }
  return {
    flat,
    texture,
    sfx,
    stats: {
      flatCount: flat.length,
      textureCount: texture.length,
      sfxCount: sfx.length,
      filledPixels,
    },
  };
}

export { DEFAULTS as WHITE_BUBBLE_DEFAULTS };
