import test from 'node:test';
import assert from 'node:assert/strict';
import { HistoryManager, buildBoxDiff } from '../web/js/history.js';

const box = (id, text) => ({ id, order: 1, originalText: 'ja', translatedText: text, status: 'draft' });

test('buildBoxDiff：只记录真正变化的气泡，删除的框记为 after=null', () => {
  const before = [box('a', '甲'), box('b', '乙')];
  const after = [box('a', '甲改'), box('c', '丙')];
  const diff = buildBoxDiff(before, after);
  assert.deepEqual(Object.keys(diff).sort(), ['a', 'b', 'c']);
  assert.equal(diff.a.before.translatedText, '甲');
  assert.equal(diff.a.after.translatedText, '甲改');
  assert.equal(diff.b.after, null, '被删掉的框应记录 after=null');
  assert.equal(diff.c.before, null, '新增的框应记录 before=null');
});

test('历史按页分组：切页不丢上一页的撤回记录', () => {
  const h = new HistoryManager(10);
  h.setPage('p1');
  h.push({ type: 'boxes', before: [box('a', '甲')], after: [box('a', '乙')], label: '编辑译文' });
  assert.equal(h.canUndo(), true);
  h.setPage('p2');
  assert.equal(h.canUndo(), false, '另一页不应有可撤回的操作');
  h.setPage('p1');
  assert.equal(h.canUndo(), true, '切回本页应保留撤回记录');
});

test('单框撤回：只回滚该框自己的改动，同页其它框不动', () => {
  const h = new HistoryManager(10);
  const page = { boxes: [box('a', '甲'), box('b', '乙')] };
  h.setPage('p1');
  // 整页操作：同时改了两个框
  const before = page.boxes.map((b) => ({ ...b }));
  page.boxes[0].translatedText = '甲2';
  page.boxes[1].translatedText = '乙2';
  h.push({ type: 'boxes', before, after: page.boxes.map((b) => ({ ...b })), label: 'AI 初翻' });

  // 单框撤回 a
  const applied = [];
  const entry = h.undoBox('a', (e, dir, opts) => {
    applied.push({ dir, opts });
    const diff = e.boxDiff[opts.boxId];
    const idx = page.boxes.findIndex((b) => b.id === opts.boxId);
    page.boxes[idx] = diff.before;
  });
  assert.ok(entry, '应命中整页记录里的单框差异');
  assert.equal(page.boxes[0].translatedText, '甲', 'a 应被回滚');
  assert.equal(page.boxes[1].translatedText, '乙2', 'b 不应被回滚');
  assert.equal(applied[0].dir, 'undo');
  assert.equal(applied[0].opts.boxId, 'a');
});

test('单框撤回：框级记录整条出栈，可被重做', () => {
  const h = new HistoryManager(10);
  h.setPage('p1');
  const page = { boxes: [box('a', '甲')] };
  h.push({
    type: 'boxes',
    before: [box('a', '甲')],
    after: [box('a', '甲2')],
    label: '切换字形风格',
    scope: { type: 'box', boxId: 'a' },
  });
  const entry = h.undoBox('a', (e, dir, opts) => {
    const diff = e.boxDiff[opts.boxId];
    const idx = page.boxes.findIndex((b) => b.id === opts.boxId);
    page.boxes[idx] = dir === 'undo' ? diff.before : diff.after;
  });
  assert.equal(entry.label, '切换字形风格');
  assert.equal(page.boxes[0].translatedText, '甲');
  assert.equal(h.canUndo(), false, '框级记录被撤回后应出栈');
  assert.equal(h.canRedo(), true, '应进入重做栈');
});
test('复合历史（pushBatch）：撤销/重做按逆序与正序整批应用', () => {
  const h = new HistoryManager(10);
  h.setPage('p1');
  const calls = [];
  h.pushBatch([
    { type: 'layer', layer: 'auto', label: 'A' },
    { type: 'layer', layer: 'paint', label: 'B' },
    { type: 'boxes', before: [], after: [], label: 'C' },
  ], '框选撤回');
  assert.equal(h.canUndo(), true);
  h.undo((entry, dir) => {
    for (const child of [...entry.entries].reverse()) calls.push(`${dir}:${child.label}`);
  });
  assert.deepEqual(calls, ['undo:C', 'undo:B', 'undo:A']);
  assert.equal(h.canUndo(), false);
  assert.equal(h.canRedo(), true);
  calls.length = 0;
  h.redo((entry, dir) => {
    for (const child of entry.entries) calls.push(`${dir}:${child.label}`);
  });
  assert.deepEqual(calls, ['redo:A', 'redo:B', 'redo:C']);
  assert.equal(h.canRedo(), false);
});
