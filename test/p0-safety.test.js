import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createAppServer } from '../src/server.js';

test('P0: CTD 返回 0 框时保留原气泡与译文，不覆盖磁盘数据', async () => {
  const projectsDir = await mkdtemp(join(tmpdir(), 'ot-p0-'));
  const fakeWorker = createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/detect') {
      for await (const _ of req);
      const body = JSON.stringify({ engine: 'fake-ctd', boxes: [], elapsedMs: 1 });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(body);
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => fakeWorker.listen(0, '127.0.0.1', r));
  const workerUrl = `http://127.0.0.1:${fakeWorker.address().port}`;

  const server = createAppServer({ projectsDir });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const created = await fetch(`${base}/api/projects`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'P0 保护测试' }),
    }).then((r) => r.json());
    const projectId = created.project.id;
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
    const uploaded = await fetch(`${base}/api/projects/${projectId}/pages`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'cover.png', dataUrl: tinyPng, width: 800, height: 1200 }),
    }).then((r) => r.json());

    const proj = await fetch(`${base}/api/projects/${projectId}`).then((r) => r.json());
    proj.project.pages[0].boxes = [{
      id: 'b_1', order: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.2,
      originalText: 'テスト', translatedText: '测试译文', status: 'proofread',
    }];
    await fetch(`${base}/api/projects/${projectId}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(proj.project),
    });

    const detect = await fetch(`${base}/api/worker/detect`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, pageId: uploaded.page.id, workerUrl }),
    }).then((r) => r.json());
    assert.equal(detect.preserved, true);
    assert.equal(detect.boxes.length, 1);
    assert.equal(detect.boxes[0].translatedText, '测试译文');

    const after = await fetch(`${base}/api/projects/${projectId}`).then((r) => r.json());
    assert.equal(after.project.pages[0].boxes.length, 1);
    assert.equal(after.project.pages[0].boxes[0].translatedText, '测试译文');
  } finally {
    server.close();
    fakeWorker.close();
    await rm(projectsDir, { recursive: true, force: true });
  }
});

test('无对白页：空页检测 0 框写入 noText；之后检测到框自动取消标记', async () => {
  const projectsDir = await mkdtemp(join(tmpdir(), 'ot-p0-notext-'));
  let responseBoxes = [];
  const fakeWorker = createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/detect') {
      for await (const _ of req);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ engine: 'fake-ctd', boxes: responseBoxes, elapsedMs: 1 }));
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => fakeWorker.listen(0, '127.0.0.1', r));
  const workerUrl = `http://127.0.0.1:${fakeWorker.address().port}`;
  const server = createAppServer({ projectsDir });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const created = await fetch(`${base}/api/projects`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '无对白页测试' }),
    }).then((r) => r.json());
    const projectId = created.project.id;
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
    const uploaded = await fetch(`${base}/api/projects/${projectId}/pages`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'blank.png', dataUrl: tinyPng, width: 800, height: 1200 }),
    }).then((r) => r.json());
    assert.equal(uploaded.page.noText, false);

    const detectBlank = await fetch(`${base}/api/worker/detect`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, pageId: uploaded.page.id, workerUrl }),
    }).then((r) => r.json());
    assert.equal(detectBlank.preserved, false);
    assert.equal(detectBlank.page.noText, true);
    const afterBlank = await fetch(`${base}/api/projects/${projectId}`).then((r) => r.json());
    assert.equal(afterBlank.project.pages[0].noText, true);
    assert.equal(afterBlank.project.pages[0].boxes.length, 0);

    responseBoxes = [{
      id: 'b_1', order: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.2,
      originalText: 'セリフ', translatedText: '', status: 'pending',
    }];
    const detectText = await fetch(`${base}/api/worker/detect`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, pageId: uploaded.page.id, workerUrl }),
    }).then((r) => r.json());
    assert.equal(detectText.page.noText, false);
    assert.equal(detectText.boxes.length, 1);
    const afterText = await fetch(`${base}/api/projects/${projectId}`).then((r) => r.json());
    assert.equal(afterText.project.pages[0].noText, false);
    assert.equal(afterText.project.pages[0].boxes.length, 1);
  } finally {
    server.close();
    fakeWorker.close();
    await rm(projectsDir, { recursive: true, force: true });
  }
});
