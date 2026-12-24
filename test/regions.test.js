import test from 'node:test';
import assert from 'node:assert/strict';
import { applyRegionsToBoxes } from '../src/regions.js';

const region = (over = {}) => ({
  id: 'b_1',
  boxId: 'b_1',
  textOrder: 0,
  rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
  shape: { kind: 'bubble', profile: { step: 2, w: 10, h: 10, yTop: [0], yBot: [9] }, polygon: [], safeRect: { w: 10, h: 10 }, margin: 3 },
  scope: 'in',
  kind: 'speech',
  src: { glyphH: 18, cols: 3, dir: 'vertical', components: 9 },
  inkShare: 1,
  labelIndex: 1,
  ...over,
});

test('region 合并：单区域把 shape/src/scope 写回框并保留译文', () => {
  const boxes = [{ id: 'b_1', order: 1, x: 0.05, y: 0.05, w: 0.5, h: 0.5, originalText: 'おはよう', translatedText: '早上好', layout: { fontSize: 20 }, layoutOverflow: true }];
  const res = applyRegionsToBoxes(boxes, [region()]);
  assert.equal(res.boxes.length, 1);
  assert.deepEqual(res.splits, {});
  const b = res.boxes[0];
  assert.equal(b.id, 'b_1');
  assert.equal(b.translatedText, '早上好');
  assert.deepEqual(b.rect || { x: b.x, y: b.y, w: b.w, h: b.h }, { x: 0.1, y: 0.2, w: 0.3, h: 0.4 });
  assert.equal(b.shape.kind, 'bubble');
  assert.equal(b.src.glyphH, 18);
  assert.equal(b.scope, 'in');
  assert.equal(b.labelIndex, 1);
  assert.equal(b.layout, null);
  assert.equal(b.layoutOverflow, false);
  // 原框不被就地修改
  assert.equal(boxes[0].x, 0.05);
});

test('region 合并：一框两区域按列数切原文、按墨迹占比切译文并标记复核', () => {
  const boxes = [{ id: 'b_5', order: 5, x: 0, y: 0, w: 1, h: 1, originalText: '第一列\n第二列\n第三列', translatedText: '第一列译文第二列译文第三列译文' }];
  const rs = [
    region({ id: 'b_5_s1', boxId: 'b_5', textOrder: 0, src: { glyphH: 18, cols: 1 }, inkShare: 0.3, rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }),
    region({ id: 'b_5_s2', boxId: 'b_5', textOrder: 1, src: { glyphH: 18, cols: 2 }, inkShare: 0.7, rect: { x: 0.4, y: 0.1, w: 0.2, h: 0.2 } }),
  ];
  const res = applyRegionsToBoxes(boxes, rs);
  assert.equal(res.boxes.length, 2);
  assert.deepEqual(res.splits, { b_5: ['b_5_s1', 'b_5_s2'] });
  assert.equal(res.boxes[0].originalText, '第一列');
  assert.equal(res.boxes[1].originalText, '第二列\n第三列');
  assert.equal(res.boxes[0].translatedText.length + res.boxes[1].translatedText.length, 15);
  assert.equal(res.boxes[0].needsReview, true);
  assert.equal(res.boxes[0].splitFrom, 'b_5');
  assert.equal(res.boxes[1].id, 'b_5_s2');
});

test('region 合并：没有对应区域的框原样保留', () => {
  const boxes = [{ id: 'b_9', originalText: 'a', translatedText: 'b' }];
  const res = applyRegionsToBoxes(boxes, [region({ boxId: 'b_1', id: 'b_1' })]);
  assert.equal(res.boxes.length, 1);
  assert.equal(res.boxes[0], boxes[0]);
});