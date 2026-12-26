import test from 'node:test';
import assert from 'node:assert/strict';
import {
  layoutMangaText, tokenizeText, canBreakBetween, autoFitBoxFont, computeSafeTextBox,
  LINE_START_FORBIDDEN, LINE_END_FORBIDDEN,
  classifyPunct, isPunctChar, PUNCT_CLASS, VERTICAL_FORMS,
  resolveBoxStyle, emphasisRanges, TEXT_STYLES,
} from '../web/js/typeset.js';

const FS = 22;
const CS = FS * 1.05;
const vertical = (text, cells) => layoutMangaText({ text, writingMode: 'vertical', fontSize: FS, maxAdvance: CS * cells });
const horizontal = (text, cells) => layoutMangaText({ text, writingMode: 'horizontal', fontSize: FS, maxAdvance: FS * cells });
const texts = (layout) => layout.lines.map((line) => line.map((t) => t.text).join(''));

test('分词：英文数字串与成对标点保持为整体', () => {
  const toks = tokenizeText('OK，2024年见！？');
  assert.deepEqual(toks.map((t) => t.text), ['OK', '，', '2024', '年', '见', '！？']);
  assert.equal(toks[0].kind, 'latin');
  assert.equal(toks[2].kind, 'latin');
  assert.equal(toks[5].kind, 'pair');
});

test('禁则：行首不落句读/闭括号，行尾不落开括号（竖排/横排）', () => {
  const samples = [
    '今天天气很好，我们一起去天台吧。',
    '「等一下！」她喊道，别走！',
    '真的吗！？太好了！！',
    '（注：明天休息）请见谅。',
    '他说：「放学后在天台等你哦，别迟到啦。」',
    '这是2024年的约定，OK？',
    '等等……你刚才说什么？',
    'A、B、C都是候选，选哪个？',
  ];
  for (const text of samples) {
    for (const layout of [vertical, horizontal]) {
      for (let cells = 3; cells <= 8; cells++) {
        const res = layout(text, cells);
        assert.equal(texts(res).join(''), text, `字符不应丢失: ${text}`);
        for (const line of texts(res)) {
          if (!line) continue;
          const chars = Array.from(line);
          assert.ok(!LINE_START_FORBIDDEN.has(chars[0]), `行首出现禁则字符 "${chars[0]}"：${text} -> ${line}`);
          assert.ok(!LINE_END_FORBIDDEN.has(chars[chars.length - 1]), `行尾出现禁则字符：${text} -> ${line}`);
        }
      }
    }
  }
});

test('canBreakBetween 拒绝行首句读与行尾开括号', () => {
  assert.equal(canBreakBetween({ text: '好' }, { text: '，' }), false);
  assert.equal(canBreakBetween({ text: '「' }, { text: '等' }), false);
  assert.equal(canBreakBetween({ text: '好' }, { text: '，' === '，' ? '我' : '我' }), true);
});

test('语义断句：优先在标点后断开，不把句子切成碎块', () => {
  const v = vertical('今天天气很好，我们一起去天台吧。', 7);
  assert.deepEqual(texts(v), ['今天天气很好，', '我们一起去', '天台吧。']);
  const h = horizontal('今天天气很好，我们一起去天台吧。', 7);
  assert.deepEqual(texts(h), ['今天天气很好，', '我们一起去', '天台吧。']);
});

test('词边界：不把「一起去」拆到两列（Intl.Segmenter 可用时）', () => {
  const v = vertical('我们一起去', 4);
  const lines = texts(v);
  assert.ok(lines.every((line) => !line.startsWith('起')), `不应把「一起去」拆开：${lines.join(' | ')}`);
  assert.ok(lines.join('') === '我们一起去');
});

test('数量词尽量不拆：2024 年留在同一列', () => {
  const v = vertical('2024年见！', 4);
  assert.ok(texts(v)[0].startsWith('2024年'), `2024年不应拆开：${texts(v).join(' | ')}`);
});

test('行/列均衡：没有孤字尾列', () => {
  const lines = texts(vertical('一二三四五六七八九十', 4));
  assert.equal(lines.join(''), '一二三四五六七八九十');
  assert.ok(lines.length >= 3);
  for (const line of lines) assert.ok(Array.from(line).length >= 2, `出现孤字列：${lines.join(' | ')}`);
  assert.ok(lines[lines.length - 1].length >= 2);
});

test('极端窄框：过度超长英文词可退化拆分且不丢字', () => {
  const res = vertical('Supercalifragilistic', 3);
  assert.equal(texts(res).join(''), 'Supercalifragilistic');
  assert.ok(res.lines.length >= 3);
});

test('强制换行：\\n 固定断列/断行', () => {
  const v = vertical('第一句\n第二句', 5);
  assert.deepEqual(texts(v), ['第一句', '第二句']);
  const h = horizontal('第一句\n第二句', 5);
  assert.deepEqual(texts(h), ['第一句', '第二句']);
});

test('竖排句读点占半格：行尾标点不再溢出到下一列', () => {
  const res = layoutMangaText({ text: '你们好，', writingMode: 'vertical', fontSize: FS, maxAdvance: CS * 3.6 });
  assert.deepEqual(texts(res), ['你们好，']);
  const last = res.lines[0][res.lines[0].length - 1];
  // 竖排句读点本身就是半格（詰め），不需要再额外挤压
  assert.equal(last.advance, CS * 0.5);
  const total = res.lines[0].reduce((sum, t) => sum + t.advance, 0);
  assert.ok(total <= CS * 3.6 + 1e-6);
  assert.ok(!texts(res)[0].startsWith('，'), '标点不应被挤到下一列开头');
});

test('竖排标点分表：句读半格、成对引号与括号整格', () => {
  const toks = vertical('好，「啊」', 6).lines.flat();
  const comma = toks.find((t) => t.text === '，');
  const openQuote = toks.find((t) => t.text === '「');
  const closeQuote = toks.find((t) => t.text === '」');
  assert.equal(comma.advance, CS * 0.5, '竖排句读点应占半格');
  assert.equal(openQuote.advance, CS, '成对引号在竖排仍占整格');
  assert.equal(closeQuote.advance, CS);
});

test('横排标点规则：连续标点挤压（后一个标点半格并压扁）', () => {
  const toks = horizontal('好。」', 6).lines.flat();
  const puncts = toks.filter((t) => t.text === '。' || t.text === '」');
  assert.equal(puncts.length, 2);
  assert.equal(puncts[0].advance, FS, '第一个标点保持整格');
  assert.equal(puncts[1].advance, FS * 0.5, '连续标点应挤压成半格');
  assert.equal(puncts[1].condensed, true);
});

test('标点分类与竖排呈现形映射', () => {
  assert.equal(classifyPunct('「'), PUNCT_CLASS.ROTATE);
  assert.equal(classifyPunct('『'), PUNCT_CLASS.ROTATE);
  assert.equal(classifyPunct('（'), PUNCT_CLASS.ROTATE);
  assert.equal(classifyPunct('“'), PUNCT_CLASS.ROTATE);
  assert.equal(classifyPunct('’'), PUNCT_CLASS.ROTATE);
  assert.equal(classifyPunct('。'), PUNCT_CLASS.CORNER);
  assert.equal(classifyPunct('、'), PUNCT_CLASS.CORNER);
  assert.equal(classifyPunct('，'), PUNCT_CLASS.CORNER);
  assert.equal(classifyPunct('！'), PUNCT_CLASS.UPRIGHT);
  assert.equal(classifyPunct('？'), PUNCT_CLASS.UPRIGHT);
  assert.equal(classifyPunct('!'), PUNCT_CLASS.UPRIGHT);
  assert.equal(classifyPunct('?'), PUNCT_CLASS.UPRIGHT);
  assert.equal(classifyPunct('好'), PUNCT_CLASS.NORMAL);
  assert.ok(isPunctChar('。'));
  assert.ok(!isPunctChar('好'));
  assert.equal(VERTICAL_FORMS['「'], '﹁');
  assert.equal(VERTICAL_FORMS['」'], '﹂');
  assert.equal(VERTICAL_FORMS['。'], '︒');
  assert.equal(VERTICAL_FORMS['、'], '︑');
  assert.equal(VERTICAL_FORMS['，'], '︐');
  assert.equal(VERTICAL_FORMS['（'], '︵');
  assert.equal(VERTICAL_FORMS['《'], '︽');
  assert.equal(VERTICAL_FORMS['》'], '︾');
  assert.equal(VERTICAL_FORMS['【'], '︻');
  assert.equal(VERTICAL_FORMS['】'], '︼');
  assert.equal(VERTICAL_FORMS['〔'], '︹');
  assert.equal(VERTICAL_FORMS['〕'], '︺');
  assert.equal(VERTICAL_FORMS['“'], '﹁');
  assert.equal(VERTICAL_FORMS['”'], '﹂');
  assert.equal(VERTICAL_FORMS['‘'], '﹃');
  assert.equal(VERTICAL_FORMS['’'], '﹄');
  assert.equal(VERTICAL_FORMS['～'], undefined);
});

test('字形风格：实心 / 空心 / 混排与强调片段', () => {
  assert.deepEqual(Object.keys(TEXT_STYLES).sort(), ['hollow', 'mixed', 'solid']);
  assert.equal(resolveBoxStyle({ preset: 'dialogue' }).textStyle, 'solid');
  const hollow = resolveBoxStyle({ preset: 'hollow' });
  assert.equal(hollow.textStyle, 'hollow');
  assert.equal(hollow.fillColor, '#ffffff');
  assert.equal(hollow.strokeColor, '#111111');
  const mixed = resolveBoxStyle({ preset: 'dialogue', textStyle: 'mixed', emphasisText: '别走' });
  assert.equal(mixed.textStyle, 'mixed');
  assert.equal(mixed.emphasisText, '别走');
  assert.deepEqual(emphasisRanges('别走了', '别走'), [{ start: 0, end: 2 }]);
  assert.deepEqual(emphasisRanges('别走了', ''), [{ start: 0, end: 1 }], '未指定强调片段时默认强调首字');
  assert.deepEqual(emphasisRanges('', '别走'), []);
});

test('autoFitBoxFont：新断行引擎下字号不溢出气泡可用区域', () => {
  const box = {
    x: 0.1, y: 0.1, w: 0.2, h: 0.16, writingMode: 'vertical', preset: 'dialogue',
    lineHeight: 1.2, fontSize: 22,
    translatedText: '这是一段比较长的竖排译文，需要缩小字号才能完整放进气泡里。',
  };
  autoFitBoxFont(box, 1000, 1500);
  assert.ok(box.fontSize >= 12 && box.fontSize <= 30);
  const bw = box.w * 1000;
  const bh = box.h * 1500;
  const safe = computeSafeTextBox(bw, bh, 'vertical');
  const st = { lineHeight: 1.2 };
  const layout = layoutMangaText({
    text: box.translatedText, writingMode: 'vertical', fontSize: box.fontSize, lineHeight: st.lineHeight,
    maxAdvance: Math.max(box.fontSize * 1.05, safe.usableH),
  });
  assert.ok(layout.lines.length * box.fontSize * st.lineHeight <= Math.max(box.fontSize, safe.usableW) + 1e-6);
});

/** 椭圆气泡剖面（与 segment.py 输出同构的采样数组），用于验证变容量列排版 */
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

test('autoFitBoxFont：椭圆气泡按变容量剖面取字号，少压 2px 以上且不溢出', () => {
  const box = {
    x: 0.1, y: 0.1, w: 0.12, h: 0.173, writingMode: 'vertical', preset: 'dialogue',
    lineHeight: 1.2, fontSize: 22,
    translatedText: '字'.repeat(34),
    src: { glyphH: 26 * 0.88, dir: 'vertical' },
    shape: { kind: 'bubble', profile: ovalProfile(120, 260) },
  };
  autoFitBoxFont(box, 1000, 1500);
  assert.equal(box.layoutOverflow, false);
  assert.ok(box.fontSize >= 20, `应变容量排版挽回字号，实际 ${box.fontSize}px`);
  assert.ok(box.layout && box.layout.overflow === false);
});

test('竖排落位计划：无画布环境时回退到旋转（不丢字）', async () => {
  const { planVerticalGlyph } = await import('../web/js/typeset.js');
  const plan = planVerticalGlyph({ text: '「', kind: 'char' }, { fontSize: 22 });
  assert.equal(plan.cls, PUNCT_CLASS.ROTATE);
  assert.ok(plan.display === '「' || plan.display === '﹁');
});
