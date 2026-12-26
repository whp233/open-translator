import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppServer } from '../src/server.js';
import { encodePngRgb } from '../src/ocr/png.js';
import { OCR_TIMEOUT_MS } from '../src/ocr/deepseek-ocr.js';

const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

function makeCropPng(width, height, { blank = false } = {}) {
  const rgb = new Uint8Array(width * height * 3).fill(255);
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

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

async function postJson(url, body, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

function ocrResponse(text, { finishReason = 'stop', pageCount = 1 } = {}) {
  return {
    id: 'ocr-mock',
    object: 'ocr.result',
    created: 1,
    purpose: 'text_recognition',
    page_count: pageCount,
    pages: [{ index: 0, text, finish_reason: finishReason }],
    usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
  };
}

function createMockWorker({ spec }) {
  const calls = [];
  const server = createServer(async (req, res) => {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    calls.push(body);
    const boxes = body.boxes || [];
    const crops = [];
    boxes.forEach((box, i) => {
      const parts = spec(i, box, boxes.length);
      for (const part of parts) {
        crops.push({
          index: i,
          sub: part.sub || 0,
          width: part.width,
          height: part.height,
          dataUrl: `data:image/png;base64,${makeCropPng(part.width, part.height, { blank: Boolean(part.blank) }).toString('base64')}`,
        });
      }
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ crops }));
  });
  return { server, calls };
}

function createMockCloud({ responder }) {
  const calls = [];
  const server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const latin = raw.toString('latin1');
    const filename = /filename="([^"]+)"/.exec(latin)?.[1] || '';
    const purpose = /name="purpose"\r\n\r\n([^\r]+)/.exec(latin)?.[1] || '';
    const call = { filename, purpose, bytes: raw.length };
    calls.push(call);
    let payload;
    try {
      payload = responder(call, calls.length);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: String(err.message || err) } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  });
  return { server, calls };
}

function makeBoxes(n) {
  return Array.from({ length: n }, (_, i) => ({
    id: `b${i + 1}`,
    order: i + 1,
    x: 0.1 + (i % 2) * 0.4,
    y: 0.08 + Math.floor(i / 2) * 0.2,
    w: 0.3,
    h: 0.15,
    preset: 'dialogue',
    writingMode: 'vertical',
    sfxMode: 'translate',
    status: 'pending',
    fontSize: 24,
    strokeWidth: 3,
    originalText: '',
    translatedText: '',
  }));
}

async function setupPage(base, boxes) {
  const created = await postJson(`${base}/api/projects`, { name: 'OCR 批量测试' });
  const projectId = created.data.project.id;
  const uploaded = await postJson(`${base}/api/projects/${projectId}/pages`, {
    filename: 'p1.png',
    dataUrl: TINY_PNG,
    width: 1000,
    height: 1500,
  });
  const pageId = uploaded.data.page.id;
  const full = await fetch(`${base}/api/projects/${projectId}`).then((r) => r.json());
  full.project.pages[0].boxes = boxes;
  await fetch(`${base}/api/projects/${projectId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(full.project),
  });
  return { projectId, pageId };
}

async function fetchPage(base, projectId, pageId) {
  const full = await fetch(`${base}/api/projects/${projectId}`).then((r) => r.json());
  return full.project.pages.find((p) => p.id === pageId);
}

test('OCR 超时预算大于官方 180 秒总时长上限', () => {
  assert.ok(OCR_TIMEOUT_MS > 180000);
});

test('OCR 批量拼版端到端：4/6/8 个气泡各只调用云端 1 次（1 个计费页），按段落顺序回填', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ot-ocr-batch-'));
  const app = createAppServer({ projectsDir: dir });
  const base = await listen(app);
  let batchTexts = [];
  const worker = createMockWorker({ spec: () => [{ width: 360, height: 260 }] });
  const workerUrl = await listen(worker.server);
  const cloud = createMockCloud({
    responder: (call) => {
      if (call.filename.startsWith('bubbles_batch_')) {
        return ocrResponse(batchTexts.shift() || '');
      }
      throw new Error(`不应发出的单泡请求: ${call.filename}`);
    },
  });
  const cloudUrl = await listen(cloud.server);

  try {
    for (const n of [4, 6, 8]) {
      const boxes = makeBoxes(n);
      batchTexts = [boxes.map((_, i) => `セリフ${i + 1}`).join('\n\n')];
      const { projectId, pageId } = await setupPage(base, boxes);
      const callsBefore = cloud.calls.length;
      const res = await postJson(
        `${base}/api/ocr-bubbles`,
        { projectId, pageId, boxes, batch: true, baseUrl: cloudUrl, workerUrl, workerToken: '' },
        { 'X-DeepSeek-Key': 'sk-test' },
      );
      assert.equal(res.status, 200, JSON.stringify(res.data));
      assert.equal(res.data.stats.batches, 1, `${n} 泡应只发 1 张拼版`);
      assert.equal(res.data.stats.cloudRequests, 1, `${n} 泡应只调用云端 1 次`);
      assert.equal(res.data.stats.billedPages, 1, `${n} 泡应只计费 1 页`);
      assert.equal(res.data.stats.fallbackParts, 0);
      assert.equal(res.data.updated, n);
      assert.deepEqual(
        res.data.page.boxes.map((b) => b.originalText),
        boxes.map((_, i) => `セリフ${i + 1}`),
      );
      assert.equal(cloud.calls.length - callsBefore, 1);
      assert.equal(cloud.calls.at(-1).filename, 'bubbles_batch_1.png');
      assert.equal(cloud.calls.at(-1).purpose, 'text_recognition');
    }
  } finally {
    app.close();
    worker.server.close();
    cloud.server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('OCR 批量拼版：段落数对不上格数时不猜测归属，整张退回逐泡且文本不错位', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ot-ocr-fallback-'));
  const app = createAppServer({ projectsDir: dir });
  const base = await listen(app);
  const boxes = makeBoxes(4);
  let batchTexts = ['セリフ1'];
  const worker = createMockWorker({ spec: () => [{ width: 360, height: 260 }] });
  const workerUrl = await listen(worker.server);
  const cloud = createMockCloud({
    responder: (call) => {
      if (call.filename.startsWith('bubbles_batch_')) {
        return ocrResponse(batchTexts.shift() || '');
      }
      const num = Number((/bubble_(\d+)/.exec(call.filename) || [])[1] || 1);
      return ocrResponse(`リカバリ${num}`);
    },
  });
  const cloudUrl = await listen(cloud.server);

  try {
    const { projectId, pageId } = await setupPage(base, boxes);
    const res = await postJson(
      `${base}/api/ocr-bubbles`,
      { projectId, pageId, boxes, batch: true, baseUrl: cloudUrl, workerUrl, workerToken: '' },
      { 'X-DeepSeek-Key': 'sk-test' },
    );
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.stats.batches, 1);
    assert.equal(res.data.stats.fallbackParts, 4, '4 个框都应退回逐泡');
    assert.equal(res.data.stats.cloudRequests, 5);
    assert.equal(res.data.stats.billedPages, 5);
    assert.deepEqual(
      res.data.page.boxes.map((b) => b.originalText),
      ['リカバリ1', 'リカバリ2', 'リカバリ3', 'リカバリ4'],
    );
    assert.deepEqual(
      cloud.calls.map((c) => c.filename),
      ['bubbles_batch_1.png', 'bubble_1.png', 'bubble_2.png', 'bubble_3.png', 'bubble_4.png'],
    );
  } finally {
    app.close();
    worker.server.close();
    cloud.server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('OCR 批量拼版：输出被截断（finish_reason=length）时全部补识以保证准确率', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ot-ocr-trunc-'));
  const app = createAppServer({ projectsDir: dir });
  const base = await listen(app);
  const boxes = makeBoxes(3);
  const worker = createMockWorker({ spec: () => [{ width: 360, height: 260 }] });
  const workerUrl = await listen(worker.server);
  const cloud = createMockCloud({
    responder: (call) => {
      if (call.filename.startsWith('bubbles_batch_')) {
        return ocrResponse('途中', { finishReason: 'length' });
      }
      const num = Number((/bubble_(\d+)/.exec(call.filename) || [])[1] || 1);
      return ocrResponse(`完全${num}`);
    },
  });
  const cloudUrl = await listen(cloud.server);
  try {
    const { projectId, pageId } = await setupPage(base, boxes);
    const res = await postJson(
      `${base}/api/ocr-bubbles`,
      { projectId, pageId, boxes, batch: true, baseUrl: cloudUrl, workerUrl, workerToken: '' },
      { 'X-DeepSeek-Key': 'sk-test' },
    );
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.stats.batches, 1);
    assert.equal(res.data.stats.fallbackParts, 3);
    assert.equal(res.data.stats.cloudRequests, 4);
    assert.deepEqual(
      res.data.page.boxes.map((b) => b.originalText),
      ['完全1', '完全2', '完全3'],
    );
  } finally {
    app.close();
    worker.server.close();
    cloud.server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('OCR 批量拼版：空白裁块直接跳过；有拆块的框不拼版，逐块识别后按 sub 顺序拼回', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ot-ocr-blank-'));
  const app = createAppServer({ projectsDir: dir });
  const base = await listen(app);
  const worker = createMockWorker({
    spec: (i) => {
      if (i === 1) return [{ width: 360, height: 260, blank: true }];
      if (i === 0) return [{ sub: 0, width: 300, height: 220 }, { sub: 1, width: 300, height: 220 }];
      return [{ width: 300, height: 220 }];
    },
  });
  const workerUrl = await listen(worker.server);
  let batchTexts = ['ボックス3'];
  const cloud = createMockCloud({
    responder: (call) => {
      if (call.filename.startsWith('bubbles_batch_')) return ocrResponse(batchTexts.shift() || '');
      const sub = Number((/bubble_\d+_(\d+)/.exec(call.filename) || [])[1] || 0);
      return ocrResponse(sub ? '分割B' : '分割A');
    },
  });
  const cloudUrl = await listen(cloud.server);
  try {
    // 3 个框：box1 两块（有拆块 → 不拼版，逐块识别）、box2 空白跳过、box3 单块（进拼版）
    const boxes = makeBoxes(3);
    const { projectId, pageId } = await setupPage(base, boxes);
    const res = await postJson(
      `${base}/api/ocr-bubbles`,
      { projectId, pageId, boxes, batch: true, baseUrl: cloudUrl, workerUrl, workerToken: '' },
      { 'X-DeepSeek-Key': 'sk-test' },
    );
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.stats.batches, 1, '只有 box3 进拼版');
    assert.equal(res.data.stats.skippedBlank, 1);
    assert.equal(res.data.stats.fallbackParts, 2, 'box1 的两块逐块识别');
    assert.equal(res.data.stats.cloudRequests, 3, '1 张拼版 + 2 次单块');
    assert.equal(res.data.stats.billedPages, 3);
    assert.deepEqual(
      res.data.page.boxes.map((b) => b.originalText),
      ['分割A\n分割B', '', 'ボックス3'],
    );
    const box2Result = res.data.results.find((r) => r.id === 'b2');
    assert.equal(box2Result.via, 'blank');
    assert.deepEqual(
      cloud.calls.map((c) => c.filename).sort(),
      ['bubble_1.png', 'bubble_1_1.png', 'bubbles_batch_1.png'],
    );
  } finally {
    app.close();
    worker.server.close();
    cloud.server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('OCR 批量拼版：裁图不变时命中缓存 0 次调用，force 单框重识绕过缓存', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ot-ocr-cache-'));
  const app = createAppServer({ projectsDir: dir });
  const base = await listen(app);
  const worker = createMockWorker({ spec: () => [{ width: 360, height: 260 }] });
  const workerUrl = await listen(worker.server);
  let batchTexts = [];
  const cloud = createMockCloud({
    responder: (call) => {
      if (call.filename.startsWith('bubbles_batch_')) return ocrResponse(batchTexts.shift() || '');
      return ocrResponse('予備');
    },
  });
  const cloudUrl = await listen(cloud.server);
  try {
    const boxes = makeBoxes(4);
    batchTexts = [['セリフ1', 'セリフ2', 'セリフ3', 'セリフ4'].join('\n\n')];
    const { projectId, pageId } = await setupPage(base, boxes);
    const headers = { 'X-DeepSeek-Key': 'sk-test' };
    const first = await postJson(
      `${base}/api/ocr-bubbles`,
      { projectId, pageId, boxes, batch: true, baseUrl: cloudUrl, workerUrl, workerToken: '' },
      headers,
    );
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.equal(first.data.stats.cloudRequests, 1);
    const callsAfterFirst = cloud.calls.length;

    const saved = await fetchPage(base, projectId, pageId);
    assert.ok(saved.ocrCache && Object.keys(saved.ocrCache.boxes).length === 4);

    // 第二次：boxes 与原文均未变化 → 全部命中缓存
    const second = await postJson(
      `${base}/api/ocr-bubbles`,
      { projectId, pageId, boxes: saved.boxes, batch: true, baseUrl: cloudUrl, workerUrl, workerToken: '' },
      headers,
    );
    assert.equal(second.status, 200, JSON.stringify(second.data));
    assert.equal(second.data.stats.cached, 4);
    assert.equal(second.data.stats.cloudRequests, 0);
    assert.equal(second.data.stats.billedPages, 0);
    assert.equal(cloud.calls.length, callsAfterFirst);
    assert.deepEqual(second.data.page.boxes.map((b) => b.originalText), ['セリフ1', 'セリフ2', 'セリフ3', 'セリフ4']);

    // 单框强制重识：只发 1 格拼版（1 次调用），其余框保持不变
    batchTexts = ['再識別1'];
    const forced = await postJson(
      `${base}/api/ocr-bubbles`,
      { projectId, pageId, boxes: saved.boxes, boxIds: ['b1'], force: true, batch: true, baseUrl: cloudUrl, workerUrl, workerToken: '' },
      headers,
    );
    assert.equal(forced.status, 200, JSON.stringify(forced.data));
    assert.equal(forced.data.stats.cached, 0);
    assert.equal(forced.data.stats.cloudRequests, 1);
    assert.deepEqual(
      forced.data.page.boxes.map((b) => b.originalText),
      ['再識別1', 'セリフ2', 'セリフ3', 'セリフ4'],
    );

    // 手动改过原文的框不命中缓存；未改动的另外 3 框命中缓存
    const edited = await fetchPage(base, projectId, pageId);
    edited.boxes[0].originalText = '手動編集';
    batchTexts = ['セリフ1'];
    const afterEdit = await postJson(
      `${base}/api/ocr-bubbles`,
      { projectId, pageId, boxes: edited.boxes, batch: true, baseUrl: cloudUrl, workerUrl, workerToken: '' },
      headers,
    );
    assert.equal(afterEdit.status, 200, JSON.stringify(afterEdit.data));
    assert.equal(afterEdit.data.stats.cached, 3);
    assert.equal(afterEdit.data.stats.cloudRequests, 1);
    assert.deepEqual(
      afterEdit.data.page.boxes.map((b) => b.originalText),
      ['セリフ1', 'セリフ2', 'セリフ3', 'セリフ4'],
    );
  } finally {
    app.close();
    worker.server.close();
    cloud.server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('OCR 默认不拼版：未显式开启 batch 时逐块单独识别（保准确率）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ot-ocr-nobatch-'));
  const app = createAppServer({ projectsDir: dir });
  const base = await listen(app);
  const worker = createMockWorker({ spec: () => [{ width: 360, height: 260 }] });
  const workerUrl = await listen(worker.server);
  const cloud = createMockCloud({
    responder: (call) => {
      if (call.filename.startsWith('bubbles_batch_')) throw new Error('默认不应发起拼版请求');
      const num = Number((/bubble_(\d+)/.exec(call.filename) || [])[1] || 1);
      return ocrResponse(`直识${num}`);
    },
  });
  const cloudUrl = await listen(cloud.server);
  try {
    const boxes = makeBoxes(3);
    const { projectId, pageId } = await setupPage(base, boxes);
    const res = await postJson(
      `${base}/api/ocr-bubbles`,
      { projectId, pageId, boxes, baseUrl: cloudUrl, workerUrl, workerToken: '' },
      { 'X-DeepSeek-Key': 'sk-test' },
    );
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.stats.batches, 0);
    assert.equal(res.data.stats.billedPages, 3);
    assert.equal(res.data.stats.cloudRequests, 3);
    assert.deepEqual(res.data.page.boxes.map((b) => b.originalText), ['直识1', '直识2', '直识3']);
  } finally {
    app.close();
    worker.server.close();
    cloud.server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

async function runSingleCropGuardTest({ width, height, responder }) {
  const dir = await mkdtemp(join(tmpdir(), 'ot-ocr-guard-'));
  const app = createAppServer({ projectsDir: dir });
  const base = await listen(app);
  const boxes = makeBoxes(1);
  const worker = createMockWorker({ spec: () => [{ width, height }] });
  const workerUrl = await listen(worker.server);
  const cloud = createMockCloud({ responder });
  const cloudUrl = await listen(cloud.server);
  try {
    const { projectId, pageId } = await setupPage(base, boxes);
    const res = await postJson(
      `${base}/api/ocr-bubbles`,
      { projectId, pageId, boxes, baseUrl: cloudUrl, workerUrl, workerToken: '' },
      { 'X-DeepSeek-Key': 'sk-test' },
    );
    assert.equal(res.status, 200, JSON.stringify(res.data));
    return { res, cloudCalls: cloud.calls.slice() };
  } finally {
    app.close();
    worker.server.close();
    cloud.server.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test('单框截断保护：rich/text 都因 finish_reason=length 判空后，自动用首选 purpose 再补 1 次', async () => {
  const seen = new Map();
  const { res, cloudCalls } = await runSingleCropGuardTest({
    width: 300, height: 700, // 窄长裁块 → 首选 rich
    responder: (call) => {
      const key = call.filename + '|' + call.purpose;
      const n = (seen.get(key) || 0) + 1;
      seen.set(key, n);
      if (call.purpose === 'rich_layout_recognition') {
        return n === 1 ? ocrResponse('あ', { finishReason: 'length' }) : ocrResponse('正常台词');
      }
      return ocrResponse('い', { finishReason: 'length' });
    },
  });
  assert.equal(res.data.stats.guardRetries, 1, '截断判空后应恰好补 1 次');
  assert.equal(res.data.stats.cloudRequests, 3);
  assert.equal(res.data.stats.billedPages, 3);
  assert.equal(res.data.page.boxes[0].originalText, '正常台词');
  assert.deepEqual(
    cloudCalls.map((c) => c.purpose),
    ['rich_layout_recognition', 'text_recognition', 'rich_layout_recognition'],
  );
});

test('单框截断保护：重试仍被截断时不再循环，只多花 1 次调用', async () => {
  const { res, cloudCalls } = await runSingleCropGuardTest({
    width: 300, height: 700,
    responder: () => ocrResponse('あ', { finishReason: 'length' }),
  });
  assert.equal(res.data.stats.guardRetries, 1);
  assert.equal(res.data.stats.cloudRequests, 3, 'rich + text + 1 次重试，到此为止');
  assert.equal(res.data.page.boxes[0].originalText, '');
  assert.equal(cloudCalls.length, 3);
});

test('单框普通空返回（非截断/复读）不自动重试，交给人工补识', async () => {
  const { res, cloudCalls } = await runSingleCropGuardTest({
    width: 300, height: 700,
    responder: () => ocrResponse('', { finishReason: 'stop' }),
  });
  assert.equal(res.data.stats.guardRetries, 0);
  assert.equal(res.data.stats.cloudRequests, 2, '只试 rich + text，不额外重试');
  assert.equal(res.data.page.boxes[0].originalText, '');
  assert.deepEqual(cloudCalls.map((c) => c.purpose), ['rich_layout_recognition', 'text_recognition']);
});

test('OCR 本地裁图：浏览器随请求上传 cropTargets 时不再调用视觉节点 /crops（兼容手机节点）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ot-ocr-client-crop-'));
  const app = createAppServer({ projectsDir: dir });
  const base = await listen(app);
  const boxes = makeBoxes(2);
  const worker = createMockWorker({ spec: () => [{ width: 120, height: 120 }] });
  const workerUrl = await listen(worker.server);
  const cloud = createMockCloud({
    responder: (call) => {
      const num = Number((/bubble_(\d+)/.exec(call.filename) || [])[1] || 1);
      return ocrResponse(`本地裁图${num}`);
    },
  });
  const cloudUrl = await listen(cloud.server);
  try {
    const { projectId, pageId } = await setupPage(base, boxes);
    const cropPng = makeCropPng(160, 160);
    const cropTargets = boxes.map((b) => ({
      boxId: b.id,
      parts: [{ sub: 0, width: 160, height: 160, dataUrl: `data:image/png;base64,${cropPng.toString('base64')}` }],
    }));
    const res = await postJson(
      `${base}/api/ocr-bubbles`,
      { projectId, pageId, boxes, baseUrl: cloudUrl, workerUrl, workerToken: '', cropTargets },
      { 'X-DeepSeek-Key': 'sk-test' },
    );
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.cropSource, 'client');
    assert.equal(worker.calls.length, 0, '不应再调用视觉节点 /crops');
    assert.equal(res.data.updated, 2);
    assert.deepEqual(res.data.page.boxes.map((b) => b.originalText), ['本地裁图1', '本地裁图2']);
  } finally {
    app.close();
    worker.server.close();
    cloud.server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
