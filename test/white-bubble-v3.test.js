import test from 'node:test';
import assert from 'node:assert/strict';
import {
  boxRectPx,
  analyzeRingBackground,
  classifyBackground,
  maskGuidedFillBox,
  WHITE_BUBBLE_V3_DEFAULTS,
} from '../web/js/white-bubble-v3.js';

/** 造一张纯色页 + 一个框 + 一块文字掩码 */
function makePage({ W = 120, H = 120, bg = 255, text = 255, box = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, textRect = [46, 46, 28, 28], noise = 0 }) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const px = i % W, py = Math.floor(i / W);
    let v = bg;
    if (noise && ((px + py) % 2 === 0)) v = noise > 0 ? 0 : 255;
    data[i * 4] = v; data[i * 4 + 1] = v; data[i * 4 + 2] = v; data[i * 4 + 3] = 255;
  }
  const mask = new Uint8Array(W * H);
  const [tx, ty, tw, th] = textRect;
  for (let y = ty; y < ty + th; y++) {
    for (let x = tx; x < tx + tw; x++) {
      mask[y * W + x] = 1;
      const i = (y * W + x) * 4;
      data[i] = text; data[i + 1] = text; data[i + 2] = text; data[i + 3] = 255;
    }
  }
  return { data, mask, W, H, box };
}

test('boxRectPx：归一化框转像素并夹在画布内', () => {
  const r = boxRectPx({ x: 0.25, y: 0.5, w: 0.5, h: 0.25 }, 100, 200);
  assert.deepEqual(r, { x: 25, y: 100, w: 50, h: 50 });
  const edge = boxRectPx({ x: 0.9, y: 0.9, w: 0.5, h: 0.5 }, 100, 100);
  assert.ok(edge.x + edge.w <= 100);
  assert.ok(edge.y + edge.h <= 100);
});

test('外环采样：纯白背景 + 文字掩码 → std 近 0、bgLuma 255', () => {
  const p = makePage({});
  const ring = analyzeRingBackground(p.data, p.W, p.H, p.box, { textMask: p.mask });
  assert.equal(ring.valid, true);
  assert.ok(ring.bgLuma >= 250, '背景亮度应为 255，实际 ' + ring.bgLuma);
  assert.ok(ring.std < 1, '纯色背景标准差应接近 0，实际 ' + ring.std);
});

test('四路路由：纯白 → flat_white；深底 → flat_dark', () => {
  const white = makePage({ bg: 255, text: 0 });
  const c1 = classifyBackground(white.data, white.W, white.H, white.box, { textMask: white.mask });
  assert.equal(c1.route, 'flat_white');
  assert.equal(c1.recommendedTextColor, 'dark');

  const dark = makePage({ bg: 16, text: 245 });
  const c2 = classifyBackground(dark.data, dark.W, dark.H, dark.box, { textMask: dark.mask });
  assert.equal(c2.route, 'flat_dark');
  assert.equal(c2.recommendedTextColor, 'light');
});

test('四路路由：高方差背景 → complex_redraw（不硬填）', () => {
  const p = makePage({ bg: 255, text: 0, noise: 1 });
  const c = classifyBackground(p.data, p.W, p.H, p.box, { textMask: p.mask });
  assert.equal(c.route, 'complex_redraw');
});

test('掩码收敛直填：flat_white 会改像素并填成背景白', () => {
  const p = makePage({ bg: 255, text: 0 });
  const before = p.data[(50 * p.W + 50) * 4];
  assert.equal(before, 0, '构造时应为黑字');
  const res = maskGuidedFillBox({ data: p.data }, p.W, p.H, p.box, p.mask);
  assert.equal(res.skipped, false);
  assert.equal(res.route, 'flat_white');
  assert.ok(res.changed > 0, '应改到像素');
  assert.equal(p.data[(50 * p.W + 50) * 4], 255, '文字像素应被填成背景白');
});

test('掩码收敛直填：complex_redraw 一律跳过，不碰像素', () => {
  const p = makePage({ bg: 255, text: 0, noise: 1 });
  const snapshot = p.data.slice();
  const res = maskGuidedFillBox({ data: p.data }, p.W, p.H, p.box, p.mask);
  assert.equal(res.skipped, true);
  assert.equal(res.changed, 0);
  assert.deepEqual(Array.from(p.data.slice(0, 64)), Array.from(snapshot.slice(0, 64)));
});

test('没有文字掩码时不做填充（无掩码可收敛）', () => {
  const p = makePage({});
  const res = maskGuidedFillBox({ data: p.data }, p.W, p.H, p.box, null);
  assert.equal(res.skipped, true);
  assert.equal(res.changed, 0);
});

test('文字掩码占满整框时外环无采样点 → 退化为 texture_manga（不填）', () => {
  const p = makePage({});
  // 掩码覆盖整个框：膨胀后没有「掩码外 6~11px」可采样 → valid:false
  const r = boxRectPx(p.box, p.W, p.H);
  const full = new Uint8Array(p.W * p.H);
  for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) full[y * p.W + x] = 1;
  const ring = analyzeRingBackground(p.data, p.W, p.H, p.box, { textMask: full });
  assert.equal(ring.valid, false);
  const res = maskGuidedFillBox({ data: p.data }, p.W, p.H, p.box, full);
  assert.equal(res.route, 'texture_manga');
  assert.equal(res.skipped, true);
});

test('v3 默认阈值与判据文档一致', () => {
  assert.equal(WHITE_BUBBLE_V3_DEFAULTS.whiteMinLuma, 242);
  assert.equal(WHITE_BUBBLE_V3_DEFAULTS.darkMaxLuma, 48);
  assert.equal(WHITE_BUBBLE_V3_DEFAULTS.maskDilateDarkPx, 4);
});
