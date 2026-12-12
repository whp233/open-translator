import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultBatchSelection, selectRange, summarizeSelection } from '../web/js/batch-select.js';

const box = (o = {}) => ({ id: 'b_1', x: 0, y: 0, w: 1, h: 1, originalText: 'テスト', translatedText: '测试', ...o });
const page = (id, o = {}) => ({ id, originalFilename: id + '.webp', boxes: [box()], autoInpaintFile: 'layers/' + id + '.png', ...o });

const done = page('p1');
const undone = page('p2', { boxes: [{ id: 'b_1', originalText: 'テスト', translatedText: '' }] });
const undone2 = page('p3', { autoInpaintFile: null });

test('默认勾选只选未完成页', () => {
  const sel = defaultBatchSelection([done, undone, undone2], null);
  assert.deepEqual([...sel].sort(), ['p2', 'p3']);
});

test('全部已完成时退回全选，避免空选', () => {
  const sel = defaultBatchSelection([done, page('p9')], null);
  assert.equal(sel.size, 2);
});

test('Shift 连选：包含两端，正向/反向都成立', () => {
  const pages = ['a', 'b', 'c', 'd'].map((id) => page(id));
  let sel = new Set(['a']);
  sel = selectRange(pages, sel, 0, 2, true);
  assert.deepEqual([...sel].sort(), ['a', 'b', 'c']);
  // 反向区间 + 取消勾选：4→2 全部取消，只剩区间外的 a
  const back = selectRange(pages, new Set(['a', 'b', 'c', 'd']), 3, 1, false);
  assert.deepEqual([...back].sort(), ['a']);
});

test('越界索引被夹紧，空列表安全', () => {
  assert.equal(selectRange([], new Set(), 0, 5, true).size, 0);
  const pages = [page('x'), page('y')];
  const sel = selectRange(pages, new Set(), -3, 99, true);
  assert.deepEqual([...sel].sort(), ['x', 'y']);
});

test('选中统计区分未完成数量', () => {
  const s = summarizeSelection([done, undone], new Set(['p1', 'p2']), null);
  assert.equal(s.count, 2);
  assert.equal(s.undone, 1);
  assert.equal(s.total, 2);
});
