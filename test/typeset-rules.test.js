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
import { layoutParagraphTokens, layoutParagraphTokensVariable } from '../web/js/typeset.js';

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

/** 造一个椭圆气泡剖面：width/height 为外接矩形像素尺寸 */
function ovalProfile(w, h, step = 2) {
  const cx = w / 2, cy = h / 2, rx = w / 2, ry = h / 2;
  const yTop = [], yBot = [], xLeft = [], xRight = [];
  for (let i = 0; i < Math.floor(w / step); i++) {
    const x = i * step + step / 2;
    const dx = Math.abs((x - cx) / rx);
    if (dx >= 0.985) { yTop.push(-1); yBot.push(-1); continue; }
    const half = ry * Math.sqrt(1 - dx * dx);
    yTop.push(cy - half); yBot.push(cy + half);
  }
  for (let i = 0; i < Math.floor(h / step); i++) {
    const y = i * step + step / 2;
    const dy = Math.abs((y - cy) / ry);
    if (dy >= 0.985) { xLeft.push(-1); xRight.push(-1); continue; }
    const half = rx * Math.sqrt(1 - dy * dy);
    xLeft.push(cx - half); xRight.push(cx + half);
  }
  return { step, w, h, yTop, yBot, xLeft, xRight };
}

test('变容量列排版：椭圆气泡侧列短、中间列长，各列吃满自己的剖面容量', () => {
  const fs = 20;
  const adv = fs * 1.05;
  const tokens = '字'.repeat(34).split('').map((ch) => ({ text: ch, kind: 'char', advance: adv }));
  const profile = ovalProfile(120, 260);
  // 旧的统一容量版本按最短侧列计算，20px 下装不下 34 字
  const legacy = layoutInShape({
    tokens, vertical: true, fontSize: fs, lineHeight: 1.2, profile, dpLayout: layoutParagraphTokens, maxCols: 16,
  });
  assert.equal(legacy.valid, false, '旧统一容量路径在椭圆气泡侧列较短时应装不下');

  const res = layoutInShape({
    tokens, vertical: true, fontSize: fs, lineHeight: 1.2, profile,
    dpLayout: layoutParagraphTokens, dpLayoutVar: layoutParagraphTokensVariable, maxCols: 16,
  });
  assert.ok(res.valid);
  assert.equal(res.cols.length, 4);
  assert.equal(res.cols.reduce((s, c) => s + c.tokens.length, 0), 34, '不能丢字');
  const caps = res.cols.map((c) => c.cap);
  assert.ok(Math.max(...caps) - Math.min(...caps) > 10, '各列容量应随椭圆剖面变化，而非统一取最短列');
  for (const c of res.cols) assert.ok(c.height <= c.cap + 1e-6, '每一列不得超出自身剖面容量');
});

test('变容量列排版：横排椭圆气泡同样按行容量排满且不溢出', () => {
  const fs = 22;
  const tokens = '字'.repeat(40).split('').map((ch) => ({ text: ch, kind: 'char', advance: fs }));
  const profile = ovalProfile(300, 140);
  const res = layoutInShape({
    tokens, vertical: false, fontSize: fs, lineHeight: 1.2, profile,
    dpLayout: layoutParagraphTokens, dpLayoutVar: layoutParagraphTokensVariable, maxCols: 16,
  });
  assert.ok(res.valid);
  assert.equal(res.cols.reduce((s, c) => s + c.tokens.length, 0), 40);
  for (const c of res.cols) assert.ok(c.height <= c.cap + 1e-6);
});
