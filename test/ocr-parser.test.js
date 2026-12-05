import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDeepSeekOcrText, sortMangaReadingOrder } from '../src/ocr/deepseek-ocr.js';
import { parseCollageOcrText } from '../src/ocr/collage.js';
import { createAppServer } from '../src/server.js';

test('parseDeepSeekOcrText 解析 <｜ref｜> 和 0-1000 归一化 <｜box｜> 并按日漫顺序排号', () => {
  const sample = [
    '<｜ref｜>text<｜/ref｜><｜box｜>[[120, 100, 260, 380]]<｜/box｜>左側セリフ',
    '<｜ref｜>text<｜/ref｜><｜box｜>[[720, 90, 880, 370]]<｜/box｜>右側セリフ',
    '<｜ref｜>下段の横書き<｜/ref｜><｜box｜>[[200, 720, 780, 820]]<｜/box｜>',
  ].join('\n');

  const boxes = parseDeepSeekOcrText(sample);
  assert.equal(boxes.length, 3);
  assert.equal(boxes[0].order, 1);
  assert.equal(boxes[0].originalText, '右側セリフ');
  assert.equal(boxes[0].writingMode, 'vertical');
  assert.equal(boxes[1].order, 2);
  assert.equal(boxes[2].order, 3);
  assert.equal(boxes[2].writingMode, 'horizontal');
});

test('parseCollageOcrText 精准映射编号拼图 OCR 结果回气泡 ID', () => {
  const raw = `[#1]
えっ！？
どした！？

[#2]
これからフレンとコラボだよ！？

[#3]
いいよー♥
あがって♥`;

  const mapped = parseCollageOcrText(raw, ['b_1', 'b_2', 'b_3']);
  assert.equal(mapped.length, 3);
  assert.equal(mapped[0].id, 'b_1');
  assert.equal(mapped[0].text, 'えっ！？\nどした！？');
  assert.equal(mapped[1].text, 'これからフレンとコラボだよ！？');
  assert.equal(mapped[2].text, 'いいよー♥\nあがって♥');
});

test('sortMangaReadingOrder 支持多框同组坐标与右到左排序', () => {
  const raw = '<｜ref｜>text<｜/ref｜><｜box｜>[[100, 50, 200, 200], [700, 50, 800, 200]]<｜/box｜>テスト';
  const boxes = parseDeepSeekOcrText(raw);
  assert.equal(boxes.length, 2);
  const sorted = sortMangaReadingOrder(boxes);
  assert.equal(sorted[0].x, 0.7);
  assert.equal(sorted[1].x, 0.1);
});

test('HTTP Server 工程创建、上传页面与双修补层持久化闭环', async () => {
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

    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
    const uploaded = await fetch(`${base}/api/projects/${created.project.id}/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: '001.png', dataUrl: tinyPng, width: 800, height: 1200 }),
    }).then((r) => r.json());

    const autoSaved = await fetch(`${base}/api/projects/${created.project.id}/pages/${uploaded.page.id}/auto-inpaint`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataUrl: tinyPng }),
    }).then((r) => r.json());
    assert.ok(autoSaved.autoInpaintFile.endsWith('_auto.png'));

    const fetched = await fetch(`${base}/api/projects/${created.project.id}`).then((r) => r.json());
    assert.equal(fetched.project.pages[0].autoInpaintFile, autoSaved.autoInpaintFile);

    // 重置页面：清空工作状态 + 图层归档到 .trash/
    const saved = fetched.project;
    saved.pages[0].boxes = [{ id: 'b_1', x: 0.1, y: 0.1, w: 0.2, h: 0.2, originalText: 'テスト', translatedText: '测试' }];
    saved.pages[0].ocrRawText = 'テスト';
    await fetch(`${base}/api/projects/${created.project.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(saved),
    });

    const reset = await fetch(`${base}/api/projects/${created.project.id}/pages/${uploaded.page.id}/reset`, {
      method: 'POST',
    }).then((r) => r.json());
    assert.equal(reset.page.boxes.length, 0);
    assert.equal(reset.page.ocrRawText, '');
    assert.equal(reset.page.autoInpaintFile, null);
    assert.deepEqual(reset.archived, [autoSaved.autoInpaintFile]);

    // 图层文件应已从原目录移除，出现在 .trash/<pageId>_<ts>/ 下
    const oldFile = await fetch(`${base}/api/projects/${created.project.id}/files/auto/${autoSaved.autoInpaintFile}`);
    assert.equal(oldFile.status, 404);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('parseCollageOcrText 兼容 HTML <table> 误识别输出与 === BUBBLE N === 单列格式', () => {
  const htmlTable = '<table><tr><td> [#1] </td><td> [#2] </td><td> [#3] </td></tr><tr><td>子供を保護したマドロック小隊</td><td>不安で眠れない？</td><td>…わかった。今夜は私が傍にいよう。</td></tr></table>';
  const r1 = parseCollageOcrText(htmlTable, ['b_1', 'b_2', 'b_3']);
  assert.equal(r1[0].text, '子供を保護したマドロック小隊');
  assert.equal(r1[1].text, '不安で眠れない？');
  assert.equal(r1[2].text, '…わかった。今夜は私が傍にいよう。');

  const vertical = '=== BUBBLE 1 ===\n子供を保護した\n=== BUBBLE 2 ===\n不安で眠れない？\n=== BUBBLE 3 ===\n…わかった。';
  const r2 = parseCollageOcrText(vertical, ['b_1', 'b_2', 'b_3']);
  assert.equal(r2[0].text, '子供を保護した');
  assert.equal(r2[1].text, '不安で眠れない？');
  assert.equal(r2[2].text, '…わかった。');
});

test('HTTP Server 工程重命名、页面排序/删除、静态资源与并发锁', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'open-translator-v2-'));
  const server = createAppServer({ projectsDir: dir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

  try {
    const { project } = await fetch(`${base}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '初始工程' }),
    }).then((r) => r.json());

    const renamed = await fetch(`${base}/api/projects/${project.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '泥岩汉化测试' }),
    }).then((r) => r.json());
    assert.equal(renamed.project.name, '泥岩汉化测试');

    const p1 = (await fetch(`${base}/api/projects/${project.id}/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'p1.png', dataUrl: tinyPng, width: 100, height: 100 }),
    }).then((r) => r.json())).page;

    const p2 = (await fetch(`${base}/api/projects/${project.id}/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'p2.png', dataUrl: tinyPng, width: 100, height: 100 }),
    }).then((r) => r.json())).page;

    const reordered = await fetch(`${base}/api/projects/${project.id}/pages/order`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pageIds: [p2.id, p1.id] }),
    }).then((r) => r.json());
    assert.deepEqual(reordered.project.pages.map((p) => p.id), [p2.id, p1.id]);

    // 并发写入图层不应损坏或丢失彼此
    await Promise.all([
      fetch(`${base}/api/projects/${project.id}/pages/${p1.id}/paint`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataUrl: tinyPng }),
      }),
      fetch(`${base}/api/projects/${project.id}/pages/${p2.id}/auto-inpaint`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataUrl: tinyPng }),
      }),
    ]);

    const afterConcurrent = await fetch(`${base}/api/projects/${project.id}`).then((r) => r.json());
    const foundP1 = afterConcurrent.project.pages.find((p) => p.id === p1.id);
    const foundP2 = afterConcurrent.project.pages.find((p) => p.id === p2.id);
    assert.ok(foundP1.paintFile);
    assert.ok(foundP2.autoInpaintFile);

    const delRes = await fetch(`${base}/api/projects/${project.id}/pages/${p1.id}`, {
      method: 'DELETE',
    }).then((r) => r.json());
    assert.equal(delRes.project.pages.length, 1);
    assert.equal(delRes.project.pages[0].id, p2.id);

    // 静态模块加载与路径遍历拦截
    const jsRes = await fetch(`${base}/js/canvas-engine.js`);
    assert.equal(jsRes.status, 200);
    const traversal = await fetch(`${base}/../package.json`);
    assert.ok(traversal.status === 403 || traversal.status === 404);

    // /api/models 获取可用模型列表（模拟 OpenAI /v1/models 端点）
    const { createServer } = await import('node:http');
    const mockUpstream = createServer((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'deepseek-reasoner' }, { id: 'deepseek-chat' }] }));
        return;
      }
      res.writeHead(404);
      res.end('{}');
    });
    await new Promise((r) => mockUpstream.listen(0, '127.0.0.1', r));
    try {
      const mPort = mockUpstream.address().port;
      const modelsRes = await fetch(`${base}/api/models?baseUrl=${encodeURIComponent(`http://127.0.0.1:${mPort}`)}`, {
        headers: { 'X-DeepSeek-Key': 'sk-test' },
      }).then((r) => r.json());
      assert.deepEqual(modelsRes.models, ['deepseek-chat', 'deepseek-reasoner']);
    } finally {
      mockUpstream.close();
    }
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
