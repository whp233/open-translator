import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HEAD_BAN,
  digitHorizontalScale,
  semanticTokenize,
  auditColumns,
  columnSpanInBubble,
  fitFontSizePerColumn,
  legacyLayoutColumns,
  smartLayoutColumns,
} from '../web/js/layout/shape-v2.js';
import { STRICT_HEAD_BAN } from '../web/js/typeset-rules.js';

test('规则去重：HEAD_BAN 与 typeset-rules 的 STRICT_HEAD_BAN 是同一套', () => {
  assert.equal(HEAD_BAN, STRICT_HEAD_BAN);
  assert.ok(HEAD_BAN.has('的'));
  assert.ok(HEAD_BAN.has('。'));
  assert.equal(digitHorizontalScale('24'), 0.72);
});

test('语义分词：数量词与拉丁词整体成 token', () => {
  const toks = semanticTokenize('大约100万种未发现的昆虫');
  const num = toks.find((t) => t.kind === 'num_unit');
  assert.ok(num, '应识别出数量词 token');
  assert.equal(num.text, '100万');
  const lat = semanticTokenize('这是ABC测试').find((t) => t.kind === 'latin_word');
  assert.equal(lat.text, 'ABC');
});

test('分词不会把「20倍」拆开', () => {
  const toks = semanticTokenize('战力20倍差距');
  assert.equal(toks.find((t) => t.kind === 'num_unit').text, '20倍');
});

test('列首禁则与数量词拆开审计能报出问题', () => {
  const bad = auditColumns(['这是他的', '的玩具']);
  assert.ok(bad.headBanViolations >= 1);
  const split = auditColumns(['大约100', '万种昆虫']);
  assert.ok(split.splitNumUnits >= 1);
  const ok = auditColumns(['大约100万', '种昆虫']);
  assert.equal(ok.headBanViolations, 0);
  assert.equal(ok.splitNumUnits, 0);
});

test('椭圆安全高度：越靠边越窄，边界外为 0', () => {
  const mid = columnSpanInBubble(200, 120, 0, 0.1);
  const edge = columnSpanInBubble(200, 120, 89, 0.1);
  assert.ok(mid > edge);
  assert.equal(columnSpanInBubble(200, 120, 100, 0.1), 0);
});

test('字号二分：结果落在区间内且文字块不超气泡宽度', () => {
  const lines = ['大约100万', '种未发现的', '昆虫'];
  const size = fitFontSizePerColumn({ lines, bubbleW: 200, bubbleH: 120 });
  assert.ok(size >= 14 && size <= 44);
  assert.ok(lines.length * size * 1.25 <= 200 * (1 - 0.2) + 1e-6);
});

test('smartLayoutColumns：优先采纳 LLM 预断行', () => {
  const r = smartLayoutColumns({
    text: '别开玩笑了',
    llmLines: ['别开', '玩笑', '了'],
    bubbleW: 160,
    bubbleH: 120,
  });
  assert.deepEqual(r.cols, ['别开', '玩笑', '了']);
});

test('smartLayoutColumns：无 LLM 断行时按语义分词断列，不把禁则放列首', () => {
  const r = smartLayoutColumns({
    text: '这是他的玩具不是我的',
    bubbleW: 220,
    bubbleH: 160,
  });
  assert.ok(r.cols.length >= 1);
  for (let i = 1; i < r.cols.length; i++) {
    assert.ok(!HEAD_BAN.has(r.cols[i][0]), '第' + i + '列以禁则字开头：' + r.cols[i]);
  }
});

test('smartLayoutColumns：scaleBias 影响字号', () => {
  const base = { text: '你在干什么', bubbleW: 180, bubbleH: 120 };
  const normal = smartLayoutColumns(base);
  const loud = smartLayoutColumns({ ...base, scaleBias: 1.15 });
  assert.ok(loud.fontSize >= normal.fontSize);
});

test('legacyLayoutColumns 保留旧行为，可作 A/B 基线', () => {
  const r = legacyLayoutColumns('大约100万种昆虫', 200, 120, 24);
  assert.ok(r.cols.length >= 1);
  assert.equal(r.fontSize, 24);
  assert.equal(r.cols.join('').length, '大约100万种昆虫'.length);
});
