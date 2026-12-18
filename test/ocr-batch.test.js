import test from 'node:test';
import assert from 'node:assert/strict';
import { encodePngRgb, decodePng } from '../src/ocr/png.js';
import {
  DEFAULT_BATCH_LIMITS,
  isEffectivelyBlank,
  planOcrBatches,
  composeBatchSheet,
  tightTextCrop,
  mergeCropParts,
  stackCropParts,
  splitOcrParagraphs,
  foldSingleCharLines,
  splitOcrSegments,
} from '../src/ocr/batch.js';
import { hashCropParts } from '../src/ocr/bubble-ocr.js';

function solidRgb(width, height, [r, g, b]) {
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    rgb[i * 3] = r; rgb[i * 3 + 1] = g; rgb[i * 3 + 2] = b;
  }
  return rgb;
}

function cropPng(width, height, { blank = false } = {}) {
  const rgb = solidRgb(width, height, [255, 255, 255]);
  if (!blank) {
    const rw = Math.max(8, Math.floor(width * 0.2));
    const rh = Math.max(8, Math.floor(height * 0.2));
    const x0 = Math.floor((width - rw) / 2);
    const y0 = Math.floor((height - rh) / 2);
    for (let y = y0; y < y0 + rh; y++) {
      for (let x = x0; x < x0 + rw; x++) {
        const i = (y * width + x) * 3;
        rgb[i] = 10; rgb[i + 1] = 10; rgb[i + 2] = 10;
      }
    }
  }
  return encodePngRgb(width, height, rgb);
}

test('PNG 编码/解码往返保持尺寸与像素', () => {
  const rgb = solidRgb(7, 5, [255, 255, 255]);
  const i = (2 * 7 + 3) * 3;
  rgb[i] = 12; rgb[i + 1] = 34; rgb[i + 2] = 56;
  const decoded = decodePng(encodePngRgb(7, 5, rgb));
  assert.equal(decoded.width, 7);
  assert.equal(decoded.height, 5);
  const o = (2 * 7 + 3) * 4;
  assert.deepEqual([...decoded.rgba.slice(o, o + 4)], [12, 34, 56, 255]);
});

test('isEffectivelyBlank 只跳过中央无墨迹的裁图', () => {
  const white = decodePng(cropPng(200, 200, { blank: true }));
  assert.equal(isEffectivelyBlank(white), true);
  const ink = decodePng(cropPng(200, 200));
  assert.equal(isEffectivelyBlank(ink), false);
  // 只有边缘黑框、中央空白 → 仍判为空白（气泡边框不算文字）
  const border = solidRgb(200, 200, [255, 255, 255]);
  for (let x = 0; x < 200; x++) {
    for (const y of [0, 1, 2, 197, 198, 199]) {
      const i = (y * 200 + x) * 3; border[i] = border[i + 1] = border[i + 2] = 0;
    }
  }
  assert.equal(isEffectivelyBlank(decodePng(encodePngRgb(200, 200, border))), true);
});

test('planOcrBatches：4/6/8 个常规气泡各拼成 1 张，超大框自动拆页且不缩小', () => {
  for (const n of [4, 6, 8]) {
    const parts = Array.from({ length: n }, () => ({ width: 400, height: 300 }));
    const sheets = planOcrBatches(parts);
    assert.equal(sheets.length, 1, `${n} 个 400x300 裁图应为 1 张拼版`);
    assert.equal(sheets[0].cells.length, n);
    for (const cell of sheets[0].cells) {
      assert.equal(cell.w, 400);
      assert.equal(cell.h, 300);
    }
    assert.ok(sheets[0].width <= DEFAULT_BATCH_LIMITS.maxWidth);
    assert.ok(sheets[0].height <= DEFAULT_BATCH_LIMITS.maxHeight);
    assert.ok(sheets[0].width * sheets[0].height <= DEFAULT_BATCH_LIMITS.maxPixels);
  }

  const huge = Array.from({ length: 8 }, () => ({ width: 800, height: 800 }));
  const hugeSheets = planOcrBatches(huge);
  assert.equal(hugeSheets.length, 4, '8 个 800x800 裁图应按 2 个/张拆成 4 张');
  assert.ok(hugeSheets.every((s) => s.cells.every((c) => c.w === 800 && c.h === 800)));

  const many = Array.from({ length: 13 }, () => ({ width: 100, height: 100 }));
  const manySheets = planOcrBatches(many);
  assert.equal(manySheets.length, 2, '超过 maxCells=12 应拆成两张');
  assert.deepEqual(manySheets.map((s) => s.cells.length), [12, 1]);

  const oversized = planOcrBatches([{ width: 1700, height: 300 }, { width: 100, height: 100 }]);
  assert.equal(oversized.length, 2);
  assert.equal(oversized[0].cells[0].w, 1700, '超预算单框不缩小，独占一张');
});

test('composeBatchSheet 按布局无损贴图，白底、位置正确', () => {
  const p1 = { width: 10, height: 8 };
  const p2 = { width: 12, height: 6 };
  const sheets = planOcrBatches([p1, p2], { maxWidth: 100, maxHeight: 100, margin: 4, gap: 4 });
  assert.equal(sheets.length, 1);
  const rgba1 = new Uint8Array(10 * 8 * 4).fill(255);
  const rgba2 = new Uint8Array(12 * 6 * 4).fill(255);
  // 给第一张左上角涂红，第二张左上角涂蓝
  rgba1.set([255, 0, 0, 255], 0);
  rgba2.set([0, 0, 255, 255], 0);
  const decoded = new Map([[0, { width: 10, height: 8, rgba: rgba1 }], [1, { width: 12, height: 6, rgba: rgba2 }]]);
  const sheet = sheets[0];
  const out = decodePng(composeBatchSheet(sheet, decoded));
  assert.equal(out.width, sheet.width);
  assert.equal(out.height, sheet.height);
  const at = (x, y) => {
    const i = (y * out.width + x) * 4;
    return [...out.rgba.slice(i, i + 3)];
  };
  const c0 = sheet.cells[0];
  const c1 = sheet.cells[1];
  assert.deepEqual(at(c0.x, c0.y), [255, 0, 0]);
  assert.deepEqual(at(c1.x, c1.y), [0, 0, 255]);
  assert.deepEqual(at(0, 0), [255, 255, 255], '页边距保持纯白');
});

test('tightTextCrop 裁到中央文字包围盒并留白，纯空白返回 null', () => {
  // 中央 20% 黑块 + 四边贴框黑线（模拟气泡描边）；裁剪结果应只保留中央文字块附近
  const rgb = solidRgb(300, 300, [255, 255, 255]);
  const set = (x, y, v) => { const i = (y * 300 + x) * 3; rgb[i] = rgb[i + 1] = rgb[i + 2] = v; };
  for (let x = 0; x < 300; x++) { set(x, 0, 0); set(x, 299, 0); }
  for (let y = 0; y < 300; y++) { set(0, y, 0); set(299, y, 0); }
  for (let y = 120; y < 180; y++) for (let x = 120; x < 180; x++) set(x, y, 10);
  const img = decodePng(encodePngRgb(300, 300, rgb));
  const tight = tightTextCrop(img);
  assert.ok(tight);
  assert.ok(tight.width < 160, `裁后宽度应明显小于原图，实际 ${tight.width}`);
  assert.ok(tight.height < 160);
  // 中央黑块必须完整保留（不能被裁掉字）
  const at = (x, y) => tight.rgba[(y * tight.width + x) * 4];
  // 找到裁后图最暗的像素，确认仍有墨迹
  let minLuma = 255;
  for (let i = 0; i < tight.rgba.length; i += 4) minLuma = Math.min(minLuma, tight.rgba[i]);
  assert.ok(minLuma < 30, '裁后应保留原始文字墨迹');
  assert.equal(at(0, 0) >= 0, true);
  assert.equal(tightTextCrop(decodePng(cropPng(300, 300, { blank: true }))), null);
});

test('mergeCropParts 横向并回同框拆块，保留原像素；splitOcrParagraphs 只按空行分段', () => {
  const a = { width: 4, height: 3, rgba: new Uint8Array(4 * 3 * 4).fill(200) };
  const b = { width: 5, height: 2, rgba: new Uint8Array(5 * 2 * 4).fill(100) };
  const merged = mergeCropParts([a, b], 2);
  assert.equal(merged.width, 4 + 2 + 5);
  assert.equal(merged.height, 3);
  assert.equal(merged.rgba[0], 200);
  assert.equal(merged.rgba[(4 + 2) * 4], 100);
  assert.equal(merged.rgba[(1 * merged.width + 4) * 4], 255, '块间间隙为白底');

  assert.deepEqual(splitOcrParagraphs('セリフ1\n\nセリフ2\n\n\nセリフ3\n'), ['セリフ1', 'セリフ2', 'セリフ3']);
  assert.deepEqual(splitOcrParagraphs('一行目\n二行目'), ['一行目\n二行目'], '段落内换行不拆开');
  assert.deepEqual(splitOcrParagraphs('  \n '), []);
});

test('hashCropParts 对裁图内容变化敏感', () => {
  const a = [{ sub: 0, dataUrl: 'data:image/png;base64,AAA' }];
  const b = [{ sub: 0, dataUrl: 'data:image/png;base64,BBB' }];
  const c = [{ sub: 0, dataUrl: 'data:image/png;base64,AAA' }, { sub: 1, dataUrl: 'data:image/png;base64,CCC' }];
  assert.equal(hashCropParts(a), hashCropParts([{ sub: 0, dataUrl: 'data:image/png;base64,AAA' }]));
  assert.notEqual(hashCropParts(a), hashCropParts(b));
  assert.notEqual(hashCropParts(a), hashCropParts(c));
});

test('stackCropParts 纵向叠回、foldSingleCharLines 合并逐字行、splitOcrSegments 两种分段', () => {
  const a = { width: 4, height: 2, rgba: new Uint8Array(4 * 2 * 4).fill(210) };
  const b = { width: 3, height: 3, rgba: new Uint8Array(3 * 3 * 4).fill(90) };
  const stacked = stackCropParts([a, b], 2);
  assert.equal(stacked.width, 4);
  assert.equal(stacked.height, 2 + 2 + 3);
  assert.equal(stacked.rgba[0], 210);
  assert.equal(stacked.rgba[(4 * 4) * 4], 90, '第二块从 y=4 开始');

  assert.equal(foldSingleCharLines('あ\nい\nう\n\nか\nき'), 'あいう\n\nかき');
  assert.deepEqual(
    splitOcrSegments('一行目\n一行目\n\n二行目', 2),
    { segments: ['一行目\n一行目', '二行目'], mode: 'paragraph' },
  );
  // 无空行但可按折叠后的逐字行数对上格数（3 格 ↔ あいう / かき / くけ）
  assert.deepEqual(
    splitOcrSegments('あ\nい\nう\nかき\nく\nけ', 3),
    { segments: ['あいう', 'かき', 'くけ'], mode: 'line' },
  );
  assert.equal(splitOcrSegments('あ\nい\nう', 2).segments, null);
});
