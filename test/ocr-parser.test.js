import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDeepSeekOcrText, sortMangaReadingOrder } from '../src/ocr/deepseek-ocr.js';
import { createAppServer } from '../src/server.js';

test('parseDeepSeekOcrText 解析 <｜ref｜> 和 0-1000 归一化 <｜box｜> 并按日漫顺序排号', () => {
  const sample = [
    '<｜ref｜>text<｜/ref｜><｜box｜>[[120, 100, 260, 380]]<｜/box｜>左側セリフ',
    '<｜ref｜>text<｜/ref｜><｜box｜>[[720, 90, 880, 370]]<｜/box｜>右側セリフ',
    '<｜ref｜>下段の横書き<｜/ref｜><｜box｜>[[200, 720, 780, 820]]<｜/box｜>',
  ].join('\n');

  const boxes = parseDeepSeekOcrText(sample);
  assert.equal(boxes.length, 3);

  // 右上气泡应排在 #1，左上气泡排 #2，下段横排排 #3
  assert.equal(boxes[0].order, 1);
  assert.equal(boxes[0].originalText, '右側セリフ');
  assert.equal(boxes[0].writingMode, 'vertical');
  assert.equal(boxes[0].x, 0.72);
  assert.equal(boxes[0].y, 0.09);

  assert.equal(boxes[1].order, 2);
  assert.equal(boxes[1].originalText, '左側セリフ');

  assert.equal(boxes[2].order, 3);
  assert.equal(boxes[2].originalText, '下段の横書き');
  assert.equal(boxes[2].writingMode, 'horizontal');
});

test('sortMangaReadingOrder 支持多框同组坐标与右到左排序', () => {
  const raw = '<｜ref｜>text<｜/ref｜><｜box｜>[[100, 50, 200, 200], [700, 50, 800, 200]]<｜/box｜>テスト';
  const boxes = parseDeepSeekOcrText(raw);
  assert.equal(boxes.length, 2);
  const sorted = sortMangaReadingOrder(boxes);
  assert.equal(sorted[0].x, 0.7);
  assert.equal(sorted[1].x, 0.1);
});

test('HTTP Server 工程创建、上传页面与健康检查完整闭环', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'open-translator-test-'));
  const server = createAppServer({ projectsDir: dir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const health = await fetch(`${base}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);

    const created = await fetch(`${base}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '测试第 1 话' }),
    }).then((r) => r.json());
    assert.equal(created.project.name, '测试第 1 话');

    // 1x1 透明 PNG
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
    const uploaded = await fetch(`${base}/api/projects/${created.project.id}/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: '001.png', dataUrl: tinyPng, width: 800, height: 1200 }),
    }).then((r) => r.json());
    assert.equal(uploaded.page.originalFilename, '001.png');

    const fetched = await fetch(`${base}/api/projects/${created.project.id}`).then((r) => r.json());
    assert.equal(fetched.project.pages.length, 1);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
