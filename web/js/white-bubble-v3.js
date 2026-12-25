/**
 * 白泡背景四路材质路由 + 掩码收敛安全直填（v3）
 *
 * 来源：外部补丁 open-translator-patch-v3.zip（Gemini 产出，2026-12-25）。
 * 本仓库接入状态见 docs/PATCH_REVIEW_V3_2026-12-25.md。
 *
 * 与本仓库现有 web/js/white-bubble.js（v1，框内 88% 椭圆采样）的关系：
 *   - v1 与 v3 是**两套判据**，不是同一条判据的新旧版本，输出结构也不同。
 *     v1：{ type: 'flat'|'texture', whiteRatio, darkRatio, bgLuma, total }
 *     v3：{ route: 'flat_white'|'flat_dark'|'texture_manga'|'complex_redraw', bgLuma, ringStd, edgeRatio, bg }
 *   - 生产路径仍用 v1（web/app.js 的 fast 分支、scripts/m0-browser-run.mjs 的基线口径）。
 *     本模块暂未接入生产路径，理由见评审文档。
 *
 * 接入前置条件（本模块自带，缺一不可）：
 *   1. **per-box 文字掩码**：maskGuidedFillBox 需要与页面同尺寸的 textMask
 *      （非零=文字像素）。本仓库前端只有页面级掩码图层（page.maskFile），
 *      按框裁切即可构造；掩码缺失时外环采样会退化为 valid:false → 一律 texture_manga。
 *   2. **真实页面尺寸**：boxRectPx(box, W, H) 的 W/H 取自实际渲染画布，
 *      不能从 project.json 的 page.width/height 取（老工程里这两个字段是 0）。
 *
 * 已知局限（7 页真实基准 68 框实测，见评审文档）：
 *   - 框过紧时（文字掩码几乎占满框）外环无采样点 → valid:false → 不填；
 *     真实碎片框「一」「奶」正落在此情形。
 *   - 判据比 worker 端 _classify_bg 更严：复杂背景框占比高（17/68 complex_redraw）。
 */

/**
 * 四路背景材质路由 + 掩码收敛安全直填（v3）
 *
 * 新增「纯黑 / 深底纯色直填」（flat_dark），专门消灭截图 1 右下角
 * 黑底反白字被通用 LaMa 扩散成「白灰鬼影」的问题：
 *  1) flat_white     -> 外环纯白低方差：掩码膨胀 2px + 1px 羽化纯色填白
 *  2) flat_dark      -> 外环纯黑/深色低方差：掩码膨胀 4px（覆盖白色外描边）+ 深色中位直填
 *  3) texture_manga  -> 规则网点/淡渐变：转交 Manga-LaMa / Anime-LaMa
 *  4) complex_redraw -> 高方差复杂背景/跨人物线条：建议走高阶局部重绘后端
 */

const DEFAULTS = {
  whiteMinLuma: 242,
  darkMaxLuma: 48,
  maxRingStd: 6.5,
  maxRingEdgeRatio: 0.015,
  complexStdThreshold: 36,
  complexEdgeThreshold: 0.14,
  edgeGradientCut: 18,
  maskDilateWhitePx: 2,
  maskDilateDarkPx: 4, // 深底反白字需额外盖住亮色外描边，杜绝残边鬼影
  ringInnerPx: 5,
  ringOuterPx: 11,
  featherPx: 1,
  insetRatio: 0.84,
  sampleStep: 1,
};

export function boxRectPx(box, W, H) {
  const x = Math.max(0, Math.round(box.x * W));
  const y = Math.max(0, Math.round(box.y * H));
  return {
    x, y,
    w: Math.max(1, Math.min(W - x, Math.round(box.w * W))),
    h: Math.max(1, Math.min(H - y, Math.round(box.h * H))),
  };
}

function lumaAt(data, idx) {
  return data[idx] * 0.299 + data[idx + 1] * 0.587 + data[idx + 2] * 0.114;
}

function median(arr, fallback) {
  if (!arr.length) return fallback;
  const s = arr.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function dilateMask(mask, W, H, rect, radius) {
  const out = new Uint8Array(rect.w * rect.h);
  const r2 = radius * radius;
  for (let ry = 0; ry < rect.h; ry++) {
    for (let rx = 0; rx < rect.w; rx++) {
      if (!mask[(rect.y + ry) * W + (rect.x + rx)]) continue;
      for (let dy = -radius; dy <= radius; dy++) {
        const ny = ry + dy;
        if (ny < 0 || ny >= rect.h) continue;
        for (let dx = -radius; dx <= radius; dx++) {
          if (dx * dx + dy * dy > r2) continue;
          const nx = rx + dx;
          if (nx < 0 || nx >= rect.w) continue;
          out[ny * rect.w + nx] = 1;
        }
      }
    }
  }
  return out;
}

export function analyzeRingBackground(data, W, H, box, opts = {}) {
  const cfg = { ...DEFAULTS, ...opts };
  const rect = boxRectPx(box, W, H);
  const textMask = cfg.textMask;
  const samplesL = [], rs = [], gs = [], bs = [];
  let edges = 0, total = 0;

  if (textMask) {
    const inner = dilateMask(textMask, W, H, rect, cfg.ringInnerPx);
    const outer = dilateMask(textMask, W, H, rect, cfg.ringOuterPx);
    for (let ry = 1; ry < rect.h - 1; ry += cfg.sampleStep) {
      for (let rx = 1; rx < rect.w - 1; rx += cfg.sampleStep) {
        const k = ry * rect.w + rx;
        if (!outer[k] || inner[k]) continue;
        const i = ((rect.y + ry) * W + (rect.x + rx)) * 4;
        const l = lumaAt(data, i);
        const gx = Math.abs(lumaAt(data, i + 4) - lumaAt(data, i - 4));
        const gy = Math.abs(lumaAt(data, i + W * 4) - lumaAt(data, i - W * 4));
        total++;
        samplesL.push(l); rs.push(data[i]); gs.push(data[i + 1]); bs.push(data[i + 2]);
        if (gx + gy >= cfg.edgeGradientCut) edges++;
      }
    }
  } else {
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    const rxO = (rect.w / 2) * cfg.insetRatio;
    const ryO = (rect.h / 2) * cfg.insetRatio;
    const rxI = rxO * 0.72;
    const ryI = ryO * 0.72;
    for (let y = Math.max(1, Math.floor(cy - ryO)); y < Math.min(H - 1, Math.ceil(cy + ryO)); y += 2) {
      for (let x = Math.max(1, Math.floor(cx - rxO)); x < Math.min(W - 1, Math.ceil(cx + rxO)); x += 2) {
        const dO = ((x - cx) / rxO) ** 2 + ((y - cy) / ryO) ** 2;
        const dI = ((x - cx) / rxI) ** 2 + ((y - cy) / ryI) ** 2;
        if (dO > 1 || dI < 1) continue;
        const i = (y * W + x) * 4;
        const l = lumaAt(data, i);
        const gx = Math.abs(lumaAt(data, i + 4) - lumaAt(data, i - 4));
        const gy = Math.abs(lumaAt(data, i + W * 4) - lumaAt(data, i - W * 4));
        total++;
        samplesL.push(l); rs.push(data[i]); gs.push(data[i + 1]); bs.push(data[i + 2]);
        if (gx + gy >= cfg.edgeGradientCut) edges++;
      }
    }
  }

  if (!total) return { valid: false, total: 0, bgLuma: 0, std: 999, edgeRatio: 1, bg: [255, 255, 255] };
  const mean = samplesL.reduce((s, v) => s + v, 0) / total;
  const std = Math.sqrt(samplesL.reduce((s, v) => s + (v - mean) ** 2, 0) / total);
  const bgR = median(rs, 255), bgG = median(gs, 255), bgB = median(bs, 255);
  const bgLuma = bgR * 0.299 + bgG * 0.587 + bgB * 0.114;
  return { valid: true, total, bgLuma, std, edgeRatio: edges / total, bg: [bgR, bgG, bgB] };
}

/** 四路材质分类 */
export function classifyBackground(data, W, H, box, opts = {}) {
  const cfg = { ...DEFAULTS, ...opts };
  const ring = analyzeRingBackground(data, W, H, box, cfg);
  if (!ring.valid) {
    return { route: 'texture_manga', bgLuma: 0, ringStd: 999, edgeRatio: 1, bg: [255, 255, 255], recommendedTextColor: 'dark' };
  }

  const isUniform = ring.std <= cfg.maxRingStd && ring.edgeRatio <= (ring.bgLuma <= cfg.darkMaxLuma ? 0.06 : cfg.maxRingEdgeRatio);
  let route = 'texture_manga';
  if (isUniform && ring.bgLuma >= cfg.whiteMinLuma) route = 'flat_white';
  else if (isUniform && ring.bgLuma <= cfg.darkMaxLuma) route = 'flat_dark';
  else if (ring.std >= cfg.complexStdThreshold || ring.edgeRatio >= cfg.complexEdgeThreshold) route = 'complex_redraw';

  return {
    route,
    bgLuma: Math.round(ring.bgLuma),
    ringStd: Number(ring.std.toFixed(2)),
    edgeRatio: Number(ring.edgeRatio.toFixed(4)),
    bg: ring.bg,
    recommendedTextColor: ring.bgLuma < 96 ? 'light' : 'dark',
  };
}

/** 掩码收敛安全直填（支持 flat_white 与 flat_dark） */
export function maskGuidedFillBox(imageData, W, H, box, textMask, opts = {}) {
  const cfg = { ...DEFAULTS, ...opts, textMask };
  const cls = classifyBackground(imageData.data, W, H, box, cfg);
  if (cls.route !== 'flat_white' && cls.route !== 'flat_dark') {
    return { changed: 0, skipped: true, route: cls.route, cls };
  }
  if (!textMask) {
    return { changed: 0, skipped: true, route: cls.route, cls };
  }
  const dilatePx = cls.route === 'flat_dark' ? cfg.maskDilateDarkPx : cfg.maskDilateWhitePx;
  const rect = boxRectPx(box, W, H);
  const core = dilateMask(textMask, W, H, rect, Math.max(0, dilatePx - cfg.featherPx));
  const full = dilateMask(textMask, W, H, rect, dilatePx);
  const [bgR, bgG, bgB] = cls.bg;
  let changed = 0;

  for (let ry = 0; ry < rect.h; ry++) {
    for (let rx = 0; rx < rect.w; rx++) {
      const k = ry * rect.w + rx;
      if (!full[k]) continue;
      const i = ((rect.y + ry) * W + (rect.x + rx)) * 4;
      const a = core[k] ? 1.0 : 0.7;
      imageData.data[i] = Math.round(imageData.data[i] * (1 - a) + bgR * a);
      imageData.data[i + 1] = Math.round(imageData.data[i + 1] * (1 - a) + bgG * a);
      imageData.data[i + 2] = Math.round(imageData.data[i + 2] * (1 - a) + bgB * a);
      imageData.data[i + 3] = 255;
      changed++;
    }
  }
  return { changed, skipped: false, route: cls.route, cls };
}

export { DEFAULTS as WHITE_BUBBLE_V3_DEFAULTS };
