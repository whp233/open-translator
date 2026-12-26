import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBoxInteriorMask, directFillFlatBox } from '../web/js/white-bubble.js';

/** 造一张纯白 RGBA 页，并把指定页坐标像素涂黑（模拟文字墨迹/气泡描边） */
function makeWhitePage(W, H, darkPoints = []) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    data[i * 4] = 255; data[i * 4 + 1] = 255; data[i * 4 + 2] = 255; data[i * 4 + 3] = 255;
  }
  for (const [x, y, v = 0] of darkPoints) {
    const i = (y * W + x) * 4;
    data[i] = v; data[i + 1] = v; data[i + 2] = v;
  }
  return data;
}
const px = (data, W, x, y) => data[(y * W + x) * 4];

const BOX = { id: 'b1', x: 0.2, y: 0.2, w: 0.6, h: 0.6 };
const SQUARE_POLY = [[0.25, 0.25], [0.75, 0.25], [0.75, 0.75], [0.25, 0.75]];

test('形状直填：矩形/异形气泡按真实多边形填满，角部文字不再漏填，轮廓外描边保持不动', () => {
  const box = { ...BOX, shape: { kind: 'bubble', polygon: SQUARE_POLY } };
  const mask = buildBoxInteriorMask(box, { x: 20, y: 20, w: 60, h: 60 }, { W: 100, H: 100 });
  assert.equal(mask.source, 'polygon');
  assert.equal(mask.mask[8 * 60 + 8], 1, '多边形内角部应属于可填充区');
  assert.equal(mask.mask[2 * 60 + 2], 0, '多边形外描边不属于可填充区');

  // 页坐标 (28,28)/(72,72)：多边形内角部，但都在旧版 88% 椭圆之外
  const data = makeWhitePage(100, 100, [[28, 28], [72, 72], [22, 22]]);
  const res = directFillFlatBox({ data }, 100, 100, box);
  assert.equal(res.source, 'polygon');
  assert.equal(res.changed, 2);
  assert.equal(px(data, 100, 28, 28), 255, '左上角部文字应被填白');
  assert.equal(px(data, 100, 72, 72), 255, '右下角部文字应被填白');
  assert.equal(px(data, 100, 22, 22), 0, '多边形外的描边/画面像素不得误擦');
});

test('形状直填：没有多边形时按 profile 剖面回退，只填剖面内部', () => {
  const profile = { step: 2, w: 60, h: 60, yTop: new Array(30).fill(5), yBot: new Array(30).fill(55) };
  const box = { ...BOX, shape: { kind: 'bubble', profile } };
  const data = makeWhitePage(100, 100, [[30, 30], [30, 22]]);
  const res = directFillFlatBox({ data }, 100, 100, box);
  assert.equal(res.source, 'profile');
  assert.equal(res.changed, 1);
  assert.equal(px(data, 100, 30, 30), 255, '剖面内部的文字应被填白');
  assert.equal(px(data, 100, 30, 22), 0, '剖面外的像素保持原样');
});

test('旧行为兼容：无形状信息的手动画框仍按 88% 椭圆回退', () => {
  const data = makeWhitePage(100, 100, [[28, 28], [50, 50]]);
  const res = directFillFlatBox({ data }, 100, 100, { ...BOX });
  assert.equal(res.source, 'ellipse');
  assert.equal(res.changed, 1);
  assert.equal(px(data, 100, 50, 50), 255, '椭圆中心文字被填白');
  assert.equal(px(data, 100, 28, 28), 0, '椭圆外角部保持原样（兼容旧行为）');
});

test('压在画面上的自由文字（kind=none）不采用多边形，避免误擦邻近线条', () => {
  const box = { ...BOX, shape: { kind: 'none', polygon: SQUARE_POLY } };
  const mask = buildBoxInteriorMask(box, { x: 20, y: 20, w: 60, h: 60 }, { W: 100, H: 100 });
  assert.equal(mask.source, 'ellipse');
  assert.equal(mask.mask[8 * 60 + 8], 0);
});
