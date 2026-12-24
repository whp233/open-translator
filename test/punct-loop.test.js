import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findPunctuationMismatches,
  buildPunctuationFixHint,
  punctuationErrorCount,
  pickBetterPunctuation,
} from '../src/translate/punct-loop.js';

test('findPunctuationMismatches：只挑出标点不一致的框', () => {
  const boxes = [
    { id: 'b1', order: 1, originalText: '本当!?', translatedText: '' },
    { id: 'b2', order: 2, originalText: '行くぞ。', translatedText: '' },
    { id: 'b3', order: 3, originalText: 'そうか…', translatedText: '' },
  ];
  const translations = [
    { id: 'b1', text: '真的吗！？' }, // 少了 ？ 多了 ！? 原文 !? → 译文 ！？ 数量一致（折叠后）→ ok
    { id: 'b2', text: '走吧' }, // 少了 。
    { id: 'b3', text: '是吗…' }, // ok
  ];
  const bad = findPunctuationMismatches(boxes, translations);
  assert.equal(bad.length, 1);
  assert.equal(bad[0].id, 'b2');
  assert.match(bad[0].description, /少了「。」/);
  const hint = buildPunctuationFixHint(bad);
  assert.match(hint, /只修正标点/);
  assert.match(hint, /id=b2/);
});

test('pickBetterPunctuation：只有错误数严格减少才采纳新译文', () => {
  const orig = '行くぞ。';
  const prev = '走吧';
  assert.equal(punctuationErrorCount({ ok: true }), 0);
  const better = pickBetterPunctuation(orig, prev, '走吧。');
  assert.deepEqual(better, { text: '走吧。', improved: true });
  const same = pickBetterPunctuation(orig, '走吧。', '走吗！');
  assert.deepEqual(same, { text: '走吧。', improved: false });
  const empty = pickBetterPunctuation(orig, prev, '');
  assert.deepEqual(empty, { text: '走吧', improved: false });
});
