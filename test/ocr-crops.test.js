import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCropRect,
  computeCropScale,
  splitCropColumns,
  unsharpCrop,
  padCropWhite,
  CROP_WHITE_PAD,
} from '../web/js/ocr-crops.js';

function makeCrop(width, height, fill = 255) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = fill; data[i + 1] = fill; data[i + 2] = fill; data[i + 3] = 255;
  }
  return { data, width, height };
}

function paintInkColumn(crop, x0, x1) {
  for (let y = 0; y < crop.height; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * crop.width + x) * 4;
      crop.data[i] = 0; crop.data[i + 1] = 0; crop.data[i + 2] = 0; crop.data[i + 3] = 255;
    }
  }
}

test('本地裁图：归一化框转像素矩形，外扩 4–10px 并夹在页面内', () => {
  assert.deepEqual(computeCropRect({ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, 1000, 1000), { x: 90, y: 90, w: 220, h: 220 });
  assert.deepEqual(computeCropRect({ x: 0, y: 0, w: 1, h: 1 }, 1000, 1000), { x: 0, y: 0, w: 1000, h: 1000 });
  const tiny = computeCropRect({ x: 0.5, y: 0.5, w: 0.001, h: 0.001 }, 1000, 1000);
  assert.equal(tiny.w, 9);
  assert.equal(tiny.h, 9);
});

test('本地裁图：短边放大不超过 3 倍，长边封顶 840px', () => {
  assert.equal(computeCropScale(70, 100), 2);
  assert.equal(computeCropScale(20, 500), 1.68); // 先按短边放大 3 倍，再被长边 840 封顶
  assert.equal(computeCropScale(1000, 300), 0.84);
  assert.equal(computeCropScale(300, 400), 1);
});

test('本地裁图：多列竖排按空白带拆成两块，右列在前（日漫阅读顺序）', () => {
  const crop = makeCrop(120, 160);
  paintInkColumn(crop, 8, 33);
  paintInkColumn(crop, 86, 112);
  const parts = splitCropColumns(crop);
  assert.equal(parts.length, 2);
  assert.deepEqual(parts.map((p) => p.width), [34, 33]);
  const firstLeftPixel = (parts[0].data[0] + parts[0].data[1] + parts[0].data[2]) / 3;
  const secondLeftPixel = (parts[1].data[0] + parts[1].data[1] + parts[1].data[2]) / 3;
  assert.equal(firstLeftPixel, 0, '右侧列先读，切块左边紧贴墨迹');
  assert.equal(secondLeftPixel, 255, '左侧列切块开头是留白');
});

test('本地裁图：单列气泡不拆块', () => {
  const crop = makeCrop(100, 160);
  paintInkColumn(crop, 20, 80);
  const parts = splitCropColumns(crop);
  assert.equal(parts.length, 1);
  assert.equal(parts[0].width, 100);
});

test('本地裁图：锐化保持纯色背景不变，四周补 24px 白边', () => {
  const flat = makeCrop(10, 10, 128);
  const sharp = unsharpCrop(flat);
  for (let i = 0; i < sharp.data.length; i += 4) {
    assert.ok(Math.abs(sharp.data[i] - 128) <= 1);
  }
  const src = makeCrop(2, 2, 200);
  src.data[0] = 10; src.data[1] = 20; src.data[2] = 30;
  const padded = padCropWhite(src);
  assert.equal(padded.width, 2 + CROP_WHITE_PAD * 2);
  assert.equal(padded.height, 2 + CROP_WHITE_PAD * 2);
  const corner = 0;
  assert.deepEqual([padded.data[corner], padded.data[corner + 1], padded.data[corner + 2], padded.data[corner + 3]], [255, 255, 255, 255]);
  const center = ((CROP_WHITE_PAD) * padded.width + CROP_WHITE_PAD) * 4;
  assert.deepEqual([padded.data[center], padded.data[center + 1], padded.data[center + 2]], [10, 20, 30]);
});
