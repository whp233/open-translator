import test from 'node:test';
import assert from 'node:assert/strict';
import { punctuationDiff, punctuationInventory, describePunctuationDiff, foldPunct } from '../src/translate/punct-lint.js';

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
