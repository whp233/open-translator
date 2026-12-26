import test from 'node:test';
import assert from 'node:assert/strict';

import { tokenizeText, computeSafeTextBox, drawTypesetText } from '../web/js/typeset.js';
import { mapTranslationsById, translateMangaBoxes } from '../src/translate/deepseek-chat.js';
import { parseCollageOcrText } from '../src/ocr/collage.js';
import { estimateSafeExpandedRect } from '../web/js/white-bubble.js';
import { parseLayoutIntent } from '../web/js/llm-layout-director.js';

test('tokenizeText：全角与半角双感叹/问号作为成对纵排 token', () => {
  const tokens = tokenizeText('真的吗！？别走！！');
  const pairs = tokens.filter((t) => t.kind === 'pair').map((t) => t.text);
  assert.deepEqual(pairs, ['！？', '！！']);
});

test('computeSafeTextBox：竖排/横排返回合理的内边距范围', () => {
  const v = computeSafeTextBox(200, 240, 'vertical');
  assert.ok(v.padX >= 6 && v.padX <= 24);
  assert.ok(v.padY >= 6 && v.padY <= 24);
  assert.equal(v.usableW, 200 - v.padX);
  assert.equal(v.usableH, 240 - v.padY);

  const tiny = computeSafeTextBox(30, 30, 'horizontal');
  assert.ok(tiny.padX >= 6 && tiny.padY >= 6);
  assert.ok(tiny.usableW > 0 && tiny.usableH > 0);
});

test('drawTypesetText：绘制时启用 Canvas clip 防止文字溢出到邻框', () => {
  let clipCalls = 0;
  let rectCalls = 0;
  const noop = () => {};
  const fakeCtx = {
    save: noop,
    restore: noop,
    beginPath: noop,
    rect: () => { rectCalls++; },
    clip: () => { clipCalls++; },
    translate: noop,
    rotate: noop,
    scale: noop,
    strokeText: noop,
    fillText: noop,
    measureText: (s) => ({ width: s.length * 10 }),
    set font(_) {},
    set fillStyle(_) {},
    set strokeStyle(_) {},
    set lineWidth(_) {},
    set lineJoin(_) {},
    set textAlign(_) {},
    set textBaseline(_) {},
  };
  const box = {
    id: 'b1', x: 0.1, y: 0.1, w: 0.2, h: 0.3,
    writingMode: 'vertical', preset: 'dialogue',
    translatedText: '这是一句用来验证裁剪边界的测试对白。',
  };
  drawTypesetText(fakeCtx, box, 1000, 1000, 1);
  assert.ok(clipCalls >= 1, '应调用 ctx.clip()');
  assert.ok(rectCalls >= 1, '应调用 ctx.rect() 定义裁剪区域');
});

test('mapTranslationsById：严格按 ID 对齐，拒绝缺项/重复/未知 ID 引起的串框', () => {
  const activeBoxes = [
    { id: 'b1', text: 'こんにちは' },
    { id: 'b2', text: 'ありがとう' },
    { id: 'b3', text: 'さようなら' },
  ];
  // 模拟 LLM 漏掉 b2 并调换 b3 与 b1 顺序，额外返回未知 ID b99 和重复 b1
  const raw = [
    { id: 'b3', text: '再见' },
    { id: 'b1', text: '你好' },
    { id: 'b99', text: '多余项' },
    { id: 'b1', text: '重复的你好' },
  ];
  const out = mapTranslationsById(activeBoxes, raw, { layoutDirector: false });
  assert.equal(out.mapped.length, 3);
  assert.equal(out.mapped.find((x) => x.id === 'b1').text, '你好');
  assert.equal(out.mapped.find((x) => x.id === 'b2').text, '');
  assert.equal(out.mapped.find((x) => x.id === 'b3').text, '再见');
  assert.equal(out.alignment.mode, 'strict_id');
  assert.equal(out.alignment.matched, 2);
  assert.deepEqual(out.alignment.unmatchedIds, ['b2']);
  assert.deepEqual(out.alignment.duplicateIds, ['b1']);
  assert.equal(out.alignment.invalidCount, 1);
});

test('mapTranslationsById：空 text 条目不计入 matched 且列入 unmatchedIds', () => {
  const boxes = [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }];
  const out = mapTranslationsById(boxes, [
    { id: 'b1', text: '你好' },
    { id: 'b2', text: '   ' },
    { id: 'b3', text: '再见' },
  ]);
  assert.equal(out.alignment.matched, 2);
  assert.deepEqual(out.alignment.unmatchedIds, ['b2']);
  assert.equal(out.alignment.invalidCount, 1);
  assert.equal(out.mapped.find((x) => x.id === 'b2').text, '');
});

test('translateMangaBoxes：无有效原文提前返回也携带 alignment', async () => {
  const out = await translateMangaBoxes({ boxes: [], apiKey: 'sk-test' });
  assert.deepEqual(out.alignment, {
    mode: 'strict_id', total: 0, matched: 0, unmatchedIds: [], duplicateIds: [], invalidCount: 0,
  });
});

test('parseCollageOcrText：支持显式 boxOrders 映射且严格校验无编号段落数', () => {
  const rawOrdered = '=== BUBBLE 5 ===\nこんにちは\n=== BUBBLE 8 ===\nありがとう';
  const mapped = parseCollageOcrText(rawOrdered, ['id-a', 'id-b'], { boxOrders: [5, 8] });
  assert.equal(mapped.find((x) => x.id === 'id-a')?.text, 'こんにちは');
  assert.equal(mapped.find((x) => x.id === 'id-b')?.text, 'ありがとう');

  // 自定义编号也支持 HTML 表格结构
  const htmlTable = '<table><tr><td> [#5] </td><td> [#8] </td></tr><tr><td>子供を保護した</td><td>不安で眠れない？</td></tr></table>';
  const tableMapped = parseCollageOcrText(htmlTable, ['id-a', 'id-b'], { boxOrders: [5, 8] });
  assert.deepEqual(tableMapped.map((x) => [x.order, x.text]), [[5, '子供を保護した'], [8, '不安で眠れない？']]);

  // 表格无法解析时不得退化为剥标签后的粘连文本，全部留空避免串框
  const brokenTable = '<table><tr><td>[#5]</td><td>[#8]</td></tr></table>';
  const brokenMapped = parseCollageOcrText(brokenTable, ['id-a', 'id-b'], { boxOrders: [5, 8] });
  assert.deepEqual(brokenMapped.map((x) => x.text), ['', '']);

  // 无编号段落数量不匹配时禁止按位置错位回填
  const mismatch = '第一段\n\n第二段';
  const res = parseCollageOcrText(mismatch, ['id-a', 'id-b', 'id-c']);
  assert.deepEqual(res.map((x) => x.text), ['', '', '']);
});

test('estimateSafeExpandedRect：在纯白区域内安全外扩并在黑边/邻框前停止', () => {
  const W = 200;
  const H = 200;
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 255; data[i + 1] = 255; data[i + 2] = 255; data[i + 3] = 255;
  }
  for (let y = 0; y < H; y++) {
    for (let x = 35; x <= 40; x++) {
      const idx = (y * W + x) * 4;
      data[idx] = 0; data[idx + 1] = 0; data[idx + 2] = 0;
    }
  }
  const box = { id: 'b1', x: 0.25, y: 0.25, w: 0.25, h: 0.25 }; // [50..100, 50..100]
  const neighbor = { id: 'b2', x: 0.56, y: 0.25, w: 0.2, h: 0.25 }; // x 从 112 开始
  const expanded = estimateSafeExpandedRect(box, data, W, H, [neighbor], { maxExpandPx: 30, stepPx: 2 });
  assert.ok(expanded.w > box.w, '纯白侧应安全外扩宽度');
  assert.ok(expanded.h > box.h, '纯白上下侧应安全外扩高度');
  assert.ok(expanded.x * W > 40, '左侧不应越过黑边');
  assert.ok((expanded.x + expanded.w) * W <= neighbor.x * W, '右侧不应侵入邻框');
});

test('parseLayoutIntent：校验 writingMode 与 repairStrategy，非法值安全回退为 null', () => {
  const ok = parseLayoutIntent({
    role: 'shout',
    scaleBias: 1.15,
    writingMode: 'horizontal',
    repairStrategy: 'fill',
  }, '别走啊！');
  assert.equal(ok.writingMode, 'horizontal');
  assert.equal(ok.repairStrategy, 'fill');
  assert.equal(ok.role, 'shout');

  const bad = parseLayoutIntent({
    writingMode: 'diagonal',
    repairStrategy: 'magic',
  }, '别走啊！');
  assert.equal(bad.writingMode, null);
  assert.equal(bad.repairStrategy, null);
});
