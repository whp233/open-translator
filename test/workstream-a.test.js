import test from 'node:test';
import assert from 'node:assert/strict';

import { HistoryManager } from '../web/js/history.js';
import {
  autoFitBoxFont,
  drawGeometricVerticalPunct,
  computeExpandedTextBox,
  planVerticalGlyph,
  drawTypesetText,
} from '../web/js/typeset.js';
import {
  encodePackBits,
  decodePackBits,
  buildLayeredPsd,
  parsePsdSummary,
} from '../web/js/psd-export.js';

test('HistoryManager.undoBox：优先撤回指定气泡最新一次改动（而非最旧一次）', () => {
  const h = new HistoryManager(20);
  h.setPage('p1');
  const applied = [];

  h.push({
    type: 'boxes',
    label: '首次修改',
    scope: { type: 'box', boxId: 'b1' },
    before: [{ id: 'b1', translatedText: 'A' }],
    after: [{ id: 'b1', translatedText: 'B' }],
  });
  h.push({
    type: 'boxes',
    label: '第二次修改',
    scope: { type: 'box', boxId: 'b1' },
    before: [{ id: 'b1', translatedText: 'B' }],
    after: [{ id: 'b1', translatedText: 'C' }],
  });

  assert.equal(h.peekUndo().label, '第二次修改');
  const popped = h.undoBox('b1', (entry, dir) => applied.push({ label: entry.label, dir }));
  assert.equal(popped.label, '第二次修改');
  assert.deepEqual(applied, [{ label: '第二次修改', dir: 'undo' }]);
  assert.equal(h.peekUndo().label, '首次修改');
  assert.equal(h.peekRedo().label, '第二次修改');
});

test('HistoryManager.undoBox：整页记录包含多框改动时也取最新记录并保持它页隔离', () => {
  const h = new HistoryManager(20);
  h.setPage('p1');
  h.push({
    type: 'boxes',
    label: '页内改动1',
    before: [{ id: 'b1', translatedText: '旧1' }, { id: 'b2', translatedText: '不变' }],
    after: [{ id: 'b1', translatedText: '新1' }, { id: 'b2', translatedText: '不变' }],
  });
  h.push({
    type: 'boxes',
    label: '页内改动2',
    before: [{ id: 'b1', translatedText: '新1' }, { id: 'b2', translatedText: '不变' }],
    after: [{ id: 'b1', translatedText: '最新' }, { id: 'b2', translatedText: '不变' }],
  });

  // 切换到 p2 不影响 p1 历史
  h.setPage('p2');
  assert.equal(h.canUndo(), false);
  h.setPage('p1');
  assert.equal(h.canUndo(), true);

  let reverted = null;
  h.undoBox('b1', (entry) => {
    reverted = entry.boxDiff.b1.before.translatedText;
  });
  assert.equal(reverted, '新1');
});

test('autoFitBoxFont：title/sfx/shout 与大号气泡不再被硬卡在 30px 上限', () => {
  const titleBox = {
    id: 't1',
    preset: 'title',
    writingMode: 'horizontal',
    x: 0.1,
    y: 0.1,
    w: 0.7,
    h: 0.25,
    translatedText: '标题',
  };
  autoFitBoxFont(titleBox, 1000, 1400);
  assert.ok(titleBox.fontSize > 45, `title fontSize should exceed 45px, got ${titleBox.fontSize}`);

  const shoutBox = {
    id: 's1',
    preset: 'shout',
    writingMode: 'vertical',
    x: 0.1,
    y: 0.1,
    w: 0.35,
    h: 0.35,
    translatedText: '啊！',
  };
  autoFitBoxFont(shoutBox, 1000, 1400);
  assert.ok(shoutBox.fontSize > 40, `shout fontSize should exceed 40px, got ${shoutBox.fontSize}`);

  const largeDialogue = {
    id: 'd1',
    preset: 'dialogue',
    writingMode: 'vertical',
    x: 0.1,
    y: 0.1,
    w: 0.3,
    h: 0.3,
    translatedText: '你好！',
  };
  autoFitBoxFont(largeDialogue, 1000, 1400);
  assert.ok(largeDialogue.fontSize > 30, `large dialogue fontSize should exceed 30px, got ${largeDialogue.fontSize}`);
});

test('drawGeometricVerticalPunct：为缺失竖排字形的常用标点提供矢量绘制回退', () => {
  const makeMockCtx = () => {
    const ops = [];
    return {
      ops,
      save: () => ops.push('save'),
      restore: () => ops.push('restore'),
      beginPath: () => ops.push('beginPath'),
      arc: (...args) => ops.push(['arc', ...args]),
      moveTo: (...args) => ops.push(['moveTo', ...args]),
      quadraticCurveTo: (...args) => ops.push(['q', ...args]),
      fill: () => ops.push('fill'),
      stroke: () => ops.push('stroke'),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 0,
      lineCap: '',
    };
  };

  for (const ch of ['…', '‥', '：', '；', '。', '、', '，']) {
    const ctx = makeMockCtx();
    const ok = drawGeometricVerticalPunct(ctx, ch, 24, { fillColor: '#111', strokeColor: '#fff', strokeWidth: 2 });
    assert.equal(ok, true, `${ch} should be handled`);
    assert.ok(ctx.ops.length > 0, `${ch} should emit canvas drawing ops`);
  }
  const ctx = makeMockCtx();
  assert.equal(drawGeometricVerticalPunct(ctx, 'A', 24), false);
});

test('computeExpandedTextBox：无像素数据时回退常规安全框，白底像素时安全外扩', () => {
  const W = 200;
  const H = 200;
  const box = { id: 'b1', writingMode: 'vertical', x: 0.3, y: 0.3, w: 0.2, h: 0.2 };
  const fallback = computeExpandedTextBox(box, null, W, H);
  assert.ok(fallback.usableW > 0 && fallback.usableH > 0);

  const data = new Uint8ClampedArray(W * H * 4);
  data.fill(255); // 纯白背景
  const expanded = computeExpandedTextBox(box, { data }, W, H, []);
  assert.ok(expanded.usableW >= fallback.usableW);
  assert.ok(expanded.usableH >= fallback.usableH);
});

test('PSD PackBits RLE 编解码往返无损', () => {
  const samples = [
    new Uint8Array([]),
    new Uint8Array([42]),
    new Uint8Array(64).fill(255),
    Uint8Array.from([1, 2, 3, 4, 5, 5, 5, 5, 5, 5, 9, 10, 11, 200, 200, 200, 200, 0]),
  ];
  for (const s of samples) {
    const enc = encodePackBits(s);
    const dec = decodePackBits(enc, 0, enc.length, s.length);
    assert.deepEqual(dec, s);
  }
});

test('buildLayeredPsd & parsePsdSummary：生成合法分层 PSD，保留中文图层名与透明包围盒裁切', () => {
  const W = 8;
  const H = 6;
  const makeSolid = (r, g, b, a = 255) => {
    const arr = new Uint8Array(W * H * 4);
    for (let i = 0; i < W * H; i++) {
      arr[i * 4] = r;
      arr[i * 4 + 1] = g;
      arr[i * 4 + 2] = b;
      arr[i * 4 + 3] = a;
    }
    return arr;
  };
  const textLayer = new Uint8Array(W * H * 4); // 仅在 (2..4, 1..3) 有像素
  for (let y = 1; y < 3; y++) {
    for (let x = 2; x < 5; x++) {
      const i = (y * W + x) * 4;
      textLayer[i] = 10;
      textLayer[i + 1] = 10;
      textLayer[i + 2] = 10;
      textLayer[i + 3] = 255;
    }
  }

  const psd = buildLayeredPsd({
    width: W,
    height: H,
    layers: [
      { name: '原图', rgba: makeSolid(240, 240, 240, 255), trim: false },
      { name: '修图底图', rgba: makeSolid(255, 255, 255, 255), visible: true, opacity: 255, trim: false },
      { name: '嵌字·对白1', rgba: textLayer, visible: true, opacity: 220, trim: true },
    ],
  });

  const info = parsePsdSummary(psd);
  assert.equal(info.signature, '8BPS');
  assert.equal(info.version, 1);
  assert.equal(info.width, W);
  assert.equal(info.height, H);
  assert.equal(info.channels, 3);
  assert.equal(info.depth, 8);
  assert.equal(info.colorMode, 3);
  assert.equal(info.compositeCompression, 1);
  assert.equal(info.layerCount, 3);
  assert.equal(info.layers[0].name, '原图');
  assert.equal(info.layers[1].name, '修图底图');
  assert.equal(info.layers[2].name, '嵌字·对白1');
  assert.equal(info.layers[2].opacity, 220);
  assert.equal(info.layers[2].visible, true);
  assert.equal(info.layers[2].top, 1);
  assert.equal(info.layers[2].left, 2);
  assert.equal(info.layers[2].bottom, 3);
  assert.equal(info.layers[2].right, 5);
  assert.equal(info.layers[2].blendSig, '8BIM');
  assert.equal(info.layers[2].blendKey, 'norm');

  assert.throws(() => buildLayeredPsd({ width: 4, height: 4, layers: [] }));
});

/* ------------------------------------------------------------------
 * 评审补充用例：几何竖排标点回退的「不丢字 / 不越格」回归护栏
 * （外部补丁只测了 drawGeometricVerticalPunct 本身，没测它被嵌进
 *   绘制循环后会不会把同段其余文字吃掉或推出字格）
 * ------------------------------------------------------------------ */

/** 记录全部绘制调用的假画布上下文 */
function makeDrawCtx() {
  const ops = [];
  const filled = [];
  return {
    ops,
    filled,
    font: '',
    textAlign: '',
    textBaseline: '',
    lineJoin: '',
    lineCap: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    save: () => ops.push({ type: 'save' }),
    restore: () => ops.push({ type: 'restore' }),
    translate: (x, y) => ops.push({ type: 'translate', args: [x, y] }),
    rotate: (a) => ops.push({ type: 'rotate', args: [a] }),
    beginPath: () => ops.push({ type: 'beginPath' }),
    rect: (...a) => ops.push({ type: 'rect', args: a }),
    clip: () => ops.push({ type: 'clip' }),
    arc: (...a) => ops.push({ type: 'arc', args: a }),
    moveTo: (...a) => ops.push({ type: 'moveTo', args: a }),
    quadraticCurveTo: (...a) => ops.push({ type: 'quadraticCurveTo', args: a }),
    fill: () => ops.push({ type: 'fill' }),
    stroke: () => ops.push({ type: 'stroke' }),
    fillText: (t, x, y) => filled.push({ text: t, x, y }),
    strokeText: (t, x, y) => filled.push({ text: t, x, y, stroke: true }),
    measureText: (t) => ({ width: String(t).length * 12 }),
  };
}

/** 椭圆气泡剖面（与 segment.py 输出同构的采样数组） */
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

test('几何竖排标点回退：矩形排版下同段其余文字照常绘制（几何分支不能提前 return 吞字）', () => {
  const ctx = makeDrawCtx();
  const box = {
    id: 'b1',
    x: 0.1,
    y: 0.1,
    w: 0.3,
    h: 0.3,
    writingMode: 'vertical',
    preset: 'dialogue',
    fontSize: 22,
    translatedText: '你好…世界',
  };
  drawTypesetText(ctx, box, 1000, 1400, 1);
  const painted = ctx.filled.map((f) => f.text).join('');
  assert.ok(!painted.includes('…'), '省略号应由几何图元绘制，不该再走 fillText');
  assert.ok(painted.includes('你'), '几何回退不能吞掉同段前面的文字');
  assert.ok(painted.includes('好'));
  assert.ok(painted.includes('世'));
  assert.ok(painted.includes('界'));
  assert.ok(
    ctx.ops.filter((o) => o.type === 'arc').length >= 3,
    '竖排省略号应画出 3 个圆点',
  );
});

test('几何竖排标点回退：形状排版下同样不丢字', () => {
  const ctx = makeDrawCtx();
  const box = {
    id: 'b2',
    x: 0.1,
    y: 0.1,
    w: 0.12,
    h: 0.173,
    writingMode: 'vertical',
    preset: 'dialogue',
    fontSize: 22,
    translatedText: '你好…世界',
    shape: { kind: 'bubble', profile: ovalProfile(120, 260) },
  };
  drawTypesetText(ctx, box, 1000, 1400, 1);
  const painted = ctx.filled.map((f) => f.text).join('');
  assert.ok(!painted.includes('…'));
  assert.ok(painted.includes('你'), '形状排版也不能因为几何回退丢字');
  assert.ok(painted.includes('界'));
});

test('几何竖排标点回退：几何图元不越出字格（不被原字墨迹位移推出格外）', () => {
  const fs = 24;
  const ctx = makeDrawCtx();
  const ok = drawGeometricVerticalPunct(ctx, '。', fs, { fillColor: '#111' });
  assert.equal(ok, true);
  const arcs = ctx.ops.filter((o) => o.type === 'arc');
  assert.ok(arcs.length >= 1, '句号应画出圆弧');
  for (const arc of arcs) {
    const [cx, cy, rad] = arc.args;
    assert.ok(Math.abs(cx) + rad <= fs / 2 + 0.001, `圆心横坐标 ${cx} 越出字格`);
    assert.ok(Math.abs(cy) + rad <= fs / 2 + 0.001, `圆心纵坐标 ${cy} 越出字格`);
  }
});

test('planVerticalGlyph：字体缺竖排呈现形时给几何回退标记，且不把豆腐块字符塞进 display', () => {
  // Node 环境没有 canvas，缺字判定恒为真，等价于「字体没有该竖排呈现形」
  const plan = planVerticalGlyph({ text: '…', kind: 'char' }, { fontSize: 22 });
  assert.equal(plan.geometricFallback, '…');
  assert.equal(plan.display, '…', 'display 必须仍是原字符，不能是缺字占位');
});

test('buildLayeredPsd：中文图层名同时写 ASCII 回退名与 luni UTF-16BE 附加块', () => {
  const W = 8;
  const H = 6;
  const solid = new Uint8Array(W * H * 4).fill(255);
  const psd = buildLayeredPsd({
    width: W,
    height: H,
    layers: [
      { name: '原图', rgba: solid, trim: false },
      { name: '嵌字·对白1', rgba: solid, trim: false },
    ],
  });
  const info = parsePsdSummary(psd);
  assert.equal(info.layers[0].unicodeName, '原图');
  assert.equal(info.layers[0].name, '原图', '解析时优先采用 Unicode 图层名');
  assert.equal(info.layers[0].asciiName, '__', '非 ASCII 字符在 ASCII 回退名里替成下划线');
  assert.equal(info.layers[1].unicodeName, '嵌字·对白1');
  assert.equal(info.layers[1].asciiName, '_____1');
});
