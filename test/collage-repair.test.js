import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { repairCollageBoxes } from '../web/js/collage-parse.js';
import { parseCollageOcrText } from '../src/ocr/collage.js';

test('parseCollageOcrText：空气泡后紧跟编号不被吞掉，不把 === BUBBLE n === 并入正文', () => {
  const raw = '=== BUBBLE 1 ===\n\n=== BUBBLE 2 ===\n\nもしもし？\n\n=== BUBBLE 3 ===\n\nうんうんえ？';
  const out = parseCollageOcrText(raw, ['b1', 'b2', 'b3']);
  assert.deepEqual(out.map((r) => r.text), ['', 'もしもし？', 'うんうんえ？']);
  assert.ok(out.every((r) => !/BUBBLE/.test(r.text)));
});

test('parseCollageOcrText：模型漏掉首个编号时，首个标记前的正文归第一个气泡', () => {
  const raw = 'お互いに好きな匂いを交換し合うなんて\n\nBUBBLE 2\n\nBUBBLE 3\n\n千夏千夏!!';
  const out = parseCollageOcrText(raw, ['b1', 'b2', 'b3']);
  assert.deepEqual(out.map((r) => r.text), ['お互いに好きな匂いを交換し合うなんて', '', '千夏千夏!!']);
});

test('parseCollageOcrText：只有编号没有正文时全部为空串', () => {
  const raw = '=== BUBBLE 1 ===\n\n=== BUBBLE 2 ===\n\n=== BUBBLE 3 ===';
  const out = parseCollageOcrText(raw, ['b1', 'b2', 'b3']);
  assert.deepEqual(out.map((r) => r.text), ['', '', '']);
});

test('repairCollageBoxes：串框的标记与译文搬回真正的气泡，原污染框清空退回待翻', () => {
  const page = {
    ocrRawText: '=== BUBBLE 1 ===\n\n=== BUBBLE 2 ===\n\nもしもし？\n\n=== BUBBLE 3 ===\n\nうんうん',
    boxes: [
      { id: 'b1', order: 1, originalText: '=== BUBBLE 2 ===\n\nもしもし？', translatedText: '喂？', status: 'draft' },
      { id: 'b2', order: 2, originalText: '', translatedText: '', status: 'pending' },
      { id: 'b3', order: 3, originalText: 'うんうん', translatedText: '嗯嗯', status: 'draft' },
    ],
  };
  assert.ok(repairCollageBoxes(page) > 0);
  assert.deepEqual(page.boxes[0], { id: 'b1', order: 1, originalText: '', translatedText: '', status: 'pending' });
  assert.deepEqual(page.boxes[1], { id: 'b2', order: 2, originalText: 'もしもし？', translatedText: '喂？', status: 'draft' });
  assert.deepEqual(page.boxes[2], { id: 'b3', order: 3, originalText: 'うんうん', translatedText: '嗯嗯', status: 'draft' });
});

test('repairCollageBoxes：只有标记垃圾（=== BUBBLE n ===）的框清空且不搬译文', () => {
  const page = {
    ocrRawText: '=== BUBBLE 1 ===\n\n=== BUBBLE 2 ===',
    boxes: [
      { id: 'b1', order: 1, originalText: '=== BUBBLE 2 ===', translatedText: '=== BUBBLE 2 ===', status: 'draft' },
      { id: 'b2', order: 2, originalText: '', translatedText: '', status: 'pending' },
    ],
  };
  assert.ok(repairCollageBoxes(page) > 0);
  assert.equal(page.boxes[0].originalText, '');
  assert.equal(page.boxes[0].translatedText, '');
  assert.equal(page.boxes[0].status, 'pending');
  assert.equal(page.boxes[1].translatedText, '');
});

test('repairCollageBoxes：干净页面不改动', () => {
  const page = {
    ocrRawText: '=== BUBBLE 1 ===\n\nこんにちは',
    boxes: [{ id: 'b1', order: 1, originalText: 'こんにちは', translatedText: '你好', status: 'draft' }],
  };
  assert.equal(repairCollageBoxes(page), 0);
});

test('repairCollageBoxes：真实工程快照（若存在）修复后不再含 BUBBLE 标记串框', () => {
  const file = new URL('../projects/proj_my4ccq1n_960f1e/project.json', import.meta.url);
  let project;
  try {
    project = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return; // 工程数据不入库，缺失时跳过
  }
  for (const pg of project.pages) {
    repairCollageBoxes(pg);
    for (const b of pg.boxes || []) {
      assert.doesNotMatch(String(b.originalText || ''), /^\s*=*\s*BUBBLE\s*#?\d+/i, pg.originalFilename);
      assert.doesNotMatch(String(b.translatedText || ''), /^\s*=*\s*BUBBLE\s*#?\d+/i, pg.originalFilename);
    }
  }
});
