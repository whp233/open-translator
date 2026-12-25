import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AL_GROUP_DEFAULTS,
  JULY_PUNCT_MAP,
  normalizeJulyPunct,
  INDENT_80_CHARS,
  STRICT_HEAD_BAN,
  digitHorizontalScale,
  glyphAdvanceScale,
  lintColumnBreaks,
  chooseBalancedColumnCount,
} from '../web/js/typeset-rules.js';
import { layoutInShape } from '../web/js/layout/shape.js';

test('July 全角符号解码：命中即替换，普通文本不受影响', () => {
  const r = normalizeJulyPunct('４咒言boys５Ｅ');
  assert.equal(r.text, '“咒言boys”！！！');
  assert.equal(r.hits.length, 3);
  assert.equal(r.hits[0].kind, 'quote_open');
  // 普通文本（没有 July 编码）原样返回
  const plain = normalizeJulyPunct('周刊少年Jump，你好！');
  assert.equal(plain.text, '周刊少年Jump，你好！');
  assert.equal(plain.hits.length, 0);
  assert.ok(Object.keys(JULY_PUNCT_MAP).length >= 13);
});

test('数字纵中横缩放：1 位不缩，2/3/4 位逐级压窄', () => {
  assert.equal(digitHorizontalScale('7'), 1.0);
  assert.equal(digitHorizontalScale('24'), 0.72);
  assert.equal(digitHorizontalScale('123'), 0.56);
  assert.equal(digitHorizontalScale('2026'), 0.45);
});

test('字距系数：符号 80%、竖排英文 50%、其余 100%', () => {
  assert.equal(glyphAdvanceScale('「'), AL_GROUP_DEFAULTS.symbolIndentRatio);
  assert.ok(INDENT_80_CHARS.has('、'));
  assert.equal(glyphAdvanceScale('、'), 0.8);
  assert.equal(glyphAdvanceScale('A', true), 0.5);
  assert.equal(glyphAdvanceScale('A', false), 1.0);
  assert.equal(glyphAdvanceScale('中', true), 1.0);
});

test('列首禁则质检：的/地/得 落列首会被记为违规', () => {
  const cols = [['我', '的'], ['地', '球'], ['了', '好']];
  const issues = lintColumnBreaks(cols);
  assert.equal(issues.length, 2);
  assert.equal(issues[0].char, '地');
  assert.equal(issues[1].char, '了');
  assert.ok(STRICT_HEAD_BAN.has('的'));
  assert.deepEqual(lintColumnBreaks([['我'], ['好']]), []);
  // token 形态 {text} 也能识别
  assert.equal(lintColumnBreaks([[{ text: '我' }], [{ text: '的' }]]).length, 1);
});

test('平衡列数（矩形近似）：胖气泡应比瘦气泡分更多列', () => {
  const fat = chooseBalancedColumnCount({ bubbleW: 300, bubbleH: 120, charCount: 40, fontSize: 20 });
  const thin = chooseBalancedColumnCount({ bubbleW: 120, bubbleH: 300, charCount: 40, fontSize: 20 });
  assert.ok(fat > thin, `胖气泡列数(${fat}) 应多于瘦气泡(${thin})`);
});

/** 造一个矩形剖面：主轴长度 main，列轴宽度 perp */
function rectProfile(main, perp, step = 2) {
  const n = Math.floor(perp / step);
  return {
    step,
    w: perp,
    h: main,
    yTop: new Array(n).fill(0),
    yBot: new Array(n).fill(main),
  };
}

test('形状排版：宽而矮的气泡不再被压成单列（代价优先选列数）', () => {
  const fontSize = 20;
  const tokens = '这是一段需要分列排版的中文对白文字'.split('').map((ch) => ({ text: ch, kind: 'char', advance: fontSize * 1.05 }));
  const dpLayout = (toks, limit, maxLines) => {
    const perLine = Math.max(1, Math.floor(limit / (fontSize * 1.05)));
    const lines = [];
    for (let i = 0; i < toks.length; i += perLine) lines.push(toks.slice(i, i + perLine));
    return { lines: lines.slice(0, maxLines), cost: 0 };
  };
  // 宽（列轴 300px）而矮（主轴 100px）的气泡：单列装不下 16 个字 → 应该分多列
  const res = layoutInShape({
    tokens,
    vertical: true,
    fontSize,
    lineHeight: 1.2,
    profile: rectProfile(100, 300),
    dpLayout,
    maxCols: 16,
  });
  assert.ok(res.valid);
  assert.ok(res.n >= 2, `应至少分 2 列，实际 ${res.n}`);
});

test('形状排版：窄高气泡单列能装下时仍走单列（不为了摊开而摊开）', () => {
  const fontSize = 20;
  const tokens = '你好'.split('').map((ch) => ({ text: ch, kind: 'char', advance: fontSize * 1.05 }));
  const dpLayout = (toks, limit, maxLines) => ({ lines: [toks], cost: 0 });
  const res = layoutInShape({
    tokens,
    vertical: true,
    fontSize,
    lineHeight: 1.2,
    profile: rectProfile(400, 60),
    dpLayout,
    maxCols: 16,
  });
  assert.ok(res.valid);
  assert.equal(res.n, 1);
});
