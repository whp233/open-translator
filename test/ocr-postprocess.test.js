import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isKanaOnlyLine,
  stripRubyReadingLines,
  stripStraySingleCharLines,
  dedupeAdjacentLines,
  cleanDialogueOcrText,
  stripKanaFromTranslation,
  hasKanaResidue,
} from '../src/ocr/postprocess.js';
import { cleanOcrText } from '../src/ocr/deepseek-ocr.js';

test('stripRubyReadingLines：去掉测试页 06 的振假名读音行，保留正文', () => {
  const b4 = 'こんちゅうせいめいほしちきゅう\n\n昆虫は生命の星地球の\n\nブラックボックスなんだ';
  const out = stripRubyReadingLines(b4);
  assert.ok(!out.includes('こんちゅうせいめい'));
  assert.ok(out.includes('昆虫は生命の星地球の'));
  const b7 = [
    'わたし いま せっとく',
    '私今説得されてる!?',
    'なっとく',
    '納得しなくちゃ',
    'いけないの!?',
    'つーか何なの',
    '森キングって',
  ].join('\n');
  const out7 = stripRubyReadingLines(b7);
  assert.ok(!out7.includes('わたし'), '带空格的读音行按 ruby 丢弃');
  assert.ok(out7.includes('なっとく'), '4 字短假名行不删（避免误删正常台词，残留由译文侧剥假名兜底）');
  assert.ok(out7.includes('納得しなくちゃ'));
  assert.ok(out7.includes('いけないの!?'), '带标点的假名短句必须保留');
  assert.ok(out7.includes('つーか何なの'));
});

test('stripRubyReadingLines：纯假名框 / 短假名句 / 无汉字行不受影响', () => {
  assert.equal(stripRubyReadingLines('うん\nそうだね'), 'うん\nそうだね');
  assert.equal(stripRubyReadingLines('そうなんだよね\nそうなんだよね'), 'そうなんだよね\nそうなんだよね');
  // 有汉字行但假名行很短（うん）→ 保留
  assert.equal(stripRubyReadingLines('本当に？\nうん'), '本当に？\nうん');
  // 若删完会没有汉字行则回退（防止把正文全是假名的框清空）
  assert.equal(stripRubyReadingLines('あなたのことが\nすきなんです'), 'あなたのことが\nすきなんです');
});

test('stripRubyReadingLines：以助词结尾的假名句是台词片段，不误删', () => {
  const t = 'みたいなやりとりを\nしてるというのに(？)\n私は自称カブトムシの変態に';
  const out = stripRubyReadingLines(t);
  assert.ok(out.includes('みたいなやりとりを'));
  const t2 = 'もうやめなさい!!\nこんなことしたって\n社会と現実からは\n逃げられないのよ!!';
  const out2 = stripRubyReadingLines(t2);
  assert.ok(out2.includes('こんなことしたって'), '含助词的假名句是台词，不误删');
});

test('stripStraySingleCharLines：去掉混入正文的孤立「一」「1」，整框单字不动', () => {
  const out = stripStraySingleCharLines('一\nまあ強いカブトムシは\n体が大きいものだからねえ');
  assert.ok(!out.startsWith('一'));
  assert.ok(out.includes('まあ強いカブトムシは'));
  assert.equal(stripStraySingleCharLines('一'), '一');
  assert.equal(stripStraySingleCharLines('一\n二'), '一\n二');
});

test('dedupeAdjacentLines：去复读行与空行', () => {
  assert.equal(dedupeAdjacentLines('未発見のものは\n\n未発見のものは\nその数倍に至り'), '未発見のものは\nその数倍に至り');
  assert.equal(dedupeAdjacentLines('A\nB\nA'), 'A\nB\nA');
  assert.equal(isKanaOnlyLine('わたし いま せっとく'), true);
  assert.equal(isKanaOnlyLine('納得しなくちゃ'), false);
  assert.equal(isKanaOnlyLine('いけないの!?'), false);
});

test('cleanOcrText 集成：第 6 页两处 ruby 污染与复读行被清理', () => {
  const b4 = cleanOcrText('こんちゅうせいめいほしちきゅう\n\n昆虫は生命の星地球の\n\nブラックボックスなんだ');
  assert.equal(b4, '昆虫は生命の星地球の\nブラックボックスなんだ');
  const b3 = cleanOcrText('その数約100万種\n未発見のものは\n未発見のものは\nその数倍に至り');
  assert.equal(b3, 'その数約100万種\n未発見のものは\nその数倍に至り');
});

test('stripKanaFromTranslation / hasKanaResidue', () => {
  assert.equal(
    stripKanaFromTranslation('こんちゅうせいめいほしちきゅう昆虫是生命之星地球的黑匣子'),
    '昆虫是生命之星地球的黑匣子',
  );
  assert.equal(
    stripKanaFromTranslation('わたし いま せっとく我现在被说服了！？なっとく必须得接受吗！？'),
    '我现在被说服了！？必须得接受吗！？',
  );
  assert.equal(hasKanaResidue('普通中文'), false);
  assert.equal(hasKanaResidue('残留かな'), true);
});
