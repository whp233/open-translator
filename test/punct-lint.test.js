import test from 'node:test';
import assert from 'node:assert/strict';
import { punctuationDiff, punctuationInventory, describePunctuationDiff, foldPunct, countLongMarks } from '../src/translate/punct-lint.js';

test('标点清单：全半角折叠、省略号按 3/6 点归一', () => {
  assert.deepEqual(punctuationInventory('何してるの!?走って!!'), { '！': 3, '？': 1 });
  assert.deepEqual(punctuationInventory('本当に……そうか…'), { '…': 3 });
  assert.deepEqual(punctuationInventory('...'), { '…': 1 });
  assert.equal(foldPunct('!?'), '！？');
});

test('标点 diff：一致 / 多出逗号 / 少感叹号', () => {
  assert.equal(punctuationDiff('何してるの!?走って!!', '你在干什么!?快跑!!').ok, true);
  const d1 = punctuationDiff('いや全然知らないけど', '不，完全不知道');
  assert.equal(d1.ok, false);
  assert.deepEqual(d1.extra, { '，': 1 });
  const d2 = punctuationDiff('カフトムジだー!!', '是独角仙');
  assert.deepEqual(d2.missing, { '！': 2 });
  assert.match(describePunctuationDiff(d1), /多了「，」×1/);
  assert.match(describePunctuationDiff(d2), /少了「！」×2/);
});

test('标点 diff：破折号形状不同视为不一致', () => {
  const d = punctuationDiff('やるわぁ――!!!', '我要扒下来——！！！');
  assert.equal(d.ok, false);
  assert.ok(d.missing['―'] === 2 && d.extra['—'] === 2);
});

test('标点 diff：拖长音「ー」允许译文用破折号表达（词内长音符不算）', () => {
  // 拖长音 → 破折号是等价翻译，不判为多标点
  assert.equal(punctuationDiff('わーい\nスイカだー！', '哇—是西瓜—！').ok, true);
  // 拖长音也可以不译出破折号
  assert.equal(punctuationDiff('面白ーい♡', '好有趣♡').ok, true);
  // 片假名词内部的长音符属于词法，不产生拖长音额度
  assert.equal(punctuationInventory('コーヒー')['—'], undefined);
  // 但原文本身就是破折号时，形状仍要严格一致（额度不来自破折号）
  const d = punctuationDiff('わーい――!!!', '哇———！！');
  assert.equal(d.ok, false);
});
