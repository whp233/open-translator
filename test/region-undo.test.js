import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRegion,
  regionOverlapRatio,
  boxesInRegion,
  revertBoxesForRegion,
  boxPixelRects,
  imageDataHasPixels,
} from '../web/js/region-undo.js';

const box = (id, order, x, y, w, h, extra = {}) => ({
  id, order, x, y, w, h, originalText: 'あ', translatedText: '啊', status: 'proofread', ...extra,
});

test('normalizeRegion：任意拖拽方向都规范成正宽高，并裁剪到页面内', () => {
  const r = normalizeRegion(0.6, 0.8, 0.2, 0.3);
  assert.ok(Math.abs(r.x - 0.2) < 1e-9);
  assert.ok(Math.abs(r.y - 0.3) < 1e-9);
  assert.ok(Math.abs(r.w - 0.4) < 1e-9);
  assert.ok(Math.abs(r.h - 0.5) < 1e-9);
  const clamped = normalizeRegion(-0.5, -0.2, 1.4, 1.3);
  assert.deepEqual(clamped, { x: 0, y: 0, w: 1, h: 1 });
});

test('regionOverlapRatio：按气泡框面积计算被选区覆盖比例', () => {
  const b = box('a', 1, 0.1, 0.1, 0.2, 0.2);
  assert.ok(Math.abs(regionOverlapRatio(b, { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }) - 1) < 1e-9);
  assert.ok(Math.abs(regionOverlapRatio(b, { x: 0.1, y: 0.1, w: 0.1, h: 0.2 }) - 0.5) < 1e-9);
  assert.equal(regionOverlapRatio(b, { x: 0.5, y: 0.5, w: 0.1, h: 0.1 }), 0);
});

test('boxesInRegion：命中中心在选区内或重叠达阈值的气泡，忽略只擦到边缘的框', () => {
  const boxes = [
    box('far', 1, 0.7, 0.7, 0.2, 0.1),
    box('center', 3, 0.18, 0.18, 0.22, 0.22), // 中心 (0.29,0.29) 在选区内，但重叠比例 < 阈值
    box('half', 2, 0.05, 0.05, 0.2, 0.2), // 与选区 (0.1..0.3) 重叠约 56%
  ];
  const region = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 };
  const ids = boxesInRegion(boxes, region).map((b) => b.id);
  assert.deepEqual(ids, ['half', 'center'], '按 order 排序，命中重叠或中心框，忽略远处框');
  // 只擦到 2% 边缘的框不应命中
  const edge = box('edge', 1, 0.29, 0.29, 0.5, 0.5);
  assert.equal(boxesInRegion([edge], region).length, 0);
});

test('revertBoxesForRegion：只还原命中对象的译文/状态/备注，其它对象保持原样', () => {
  const boxes = [
    box('a', 1, 0, 0, 0.1, 0.1, { note: '存疑说明' }),
    box('b', 2, 0.2, 0.2, 0.1, 0.1),
  ];
  const snapshot = JSON.stringify(boxes);
  const { boxes: after, changedIds } = revertBoxesForRegion(boxes, ['a']);
  assert.equal(JSON.stringify(boxes), snapshot, '不得修改入参数组');
  assert.deepEqual(changedIds, ['a']);
  assert.equal(after[0].translatedText, '');
  assert.equal(after[0].note, '');
  assert.equal(after[0].status, 'pending');
  assert.equal(after[0].originalText, 'あ', '保留 OCR 原文与对象锚点');
  assert.equal(after[0].x, 0);
  assert.equal(after[1].translatedText, '啊', '未命中的对象完全不动');
  assert.equal(after[1].status, 'proofread');
});

test('revertBoxesForRegion：对象本来就没有译文/状态变化时 changedIds 为空', () => {
  const boxes = [box('a', 1, 0, 0, 0.1, 0.1, { translatedText: '', note: '', status: 'pending' })];
  const { changedIds } = revertBoxesForRegion(boxes, ['a']);
  assert.deepEqual(changedIds, []);
});

test('boxPixelRects：把归一化框换算为像素矩形并裁剪到画布内', () => {
  const rects = boxPixelRects([
    { x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
    { x: -0.02, y: 0.9, w: 0.1, h: 0.2 },
  ], 1000, 500, 2);
  // 边界向外取整，避免浮点误差漏掉 1px 修复边缘
  assert.deepEqual(rects[0], { x: 98, y: 98, w: 304, h: 205 });
  assert.deepEqual(rects[1], { x: 0, y: 448, w: 82, h: 52 });
});

test('imageDataHasPixels：只有全透明才算空', () => {
  assert.equal(imageDataHasPixels({ data: new Uint8ClampedArray([0, 0, 0, 0, 9, 9, 9, 0]) }), false);
  assert.equal(imageDataHasPixels({ data: new Uint8ClampedArray([0, 0, 0, 0, 9, 9, 9, 5]) }), true);
  assert.equal(imageDataHasPixels(null), false);
});
