import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttpServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppServer } from '../src/server.js';

// 极小 PNG（1x1），只用于让页面有 raw 文件可裁
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

function sendJson(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

// 假视觉节点：冒充手机（caps 带 crops、0ms 更快，调度上更“香”）或 PC 本机 worker。
async function startFakeWorker({ name, delayMs = 0, caps = [] }) {
  const state = { hits: 0, cropsHits: 0, paths: [] };
  const srv = createHttpServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.url === '/health') {
      sendJson(res, 200, { ok: true, platform: 'fake', name, caps });
      return;
    }
    state.hits += 1;
    state.paths.push(req.url);
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    if (req.url === '/crops') {
      state.cropsHits += 1;
      sendJson(res, 200, { crops: [{ index: 0, sub: 0, dataUrl: TINY_PNG, width: 64, height: 64 }] });
      return;
    }
    sendJson(res, 404, { error: 'Not Found' });
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${srv.address().port}`,
    state,
    close: () => new Promise((resolve) => srv.close(resolve)),
  };
}

function fakePairing(nodes) {
  return { listNodes: () => nodes };
}

// 起服务（临时目录 + 随机端口），跑完统一回收，不碰 3210 / 8765 上的活服务
async function withApp(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'ot-crops-'));
  const phone = await startFakeWorker({ name: 'phone-0.3.0', delayMs: 0, caps: ['health', 'crops'] });
  const pc = await startFakeWorker({ name: 'pc-worker', delayMs: 25, caps: ['health', 'crops'] });
  const phoneNode = {
    id: 'dev-phone',
    ip: '127.0.0.1',
    port: Number(new URL(phone.url).port),
    token: 'PHONE_TOKEN',
    device: 'Phone 0.3.0',
    caps: ['health', 'crops'],
  };
  const server = createAppServer({
    projectsDir: dir,
    pairingManager: fakePairing([phoneNode]),
    schedulerOptions: { statsFile: join(dir, 'stats.json'), localWorkerUrl: pc.url },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn({ dir, base, phone, pc, phoneNode });
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
    await phone.close().catch(() => {});
    await pc.close().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
}

// 建工程 → 上传极小 png 页 → PUT 一个带 boxes 的 project（走真实存储路径，不靠请求体透传 boxes）
async function seedProject(base) {
  const created = await fetch(`${base}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '裁切路由' }),
  }).then((r) => r.json());
  const projectId = created.project.id;

  const uploaded = await fetch(`${base}/api/projects/${projectId}/pages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: '001.png', dataUrl: TINY_PNG, width: 64, height: 64 }),
  }).then((r) => r.json());

  const current = await fetch(`${base}/api/projects/${projectId}`).then((r) => r.json());
  const project = current.project;
  project.pages[0].boxes = [{ id: 'b_1', order: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.2, originalText: '' }];
  await fetch(`${base}/api/projects/${projectId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(project),
  }).then((r) => r.json());

  return { projectId, pageId: uploaded.page.id };
}

async function ocrBubbles(base, { projectId, pageId, workerUrl }) {
  const res = await fetch(`${base}/api/ocr-bubbles`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId, pageId, workerUrl }),
  });
  return { status: res.status, data: await res.json() };
}

test('crops 默认固定走 PC 本机 worker（客户端指定手机节点也不改道）', async () => {
  // 无 DEEPSEEK_API_KEY 时 OCR 阶段立即失败，但 crops 请求已经发过——用假节点命中数断言路由
  delete process.env.DEEPSEEK_API_KEY;
  const prevRoute = process.env.OT_CROPS_ROUTE;
  delete process.env.OT_CROPS_ROUTE;
  try {
    await withApp(async ({ base, phone, pc }) => {
      const ids = await seedProject(base);
      const { status, data } = await ocrBubbles(base, { ...ids, workerUrl: phone.url });
      assert.equal(status, 200, JSON.stringify(data));
      assert.equal(data.servedBy?.url, pc.url, `crops 应命中本机 PC，实际 ${data.servedBy?.url}`);
      assert.equal(pc.state.cropsHits, 1);
      assert.equal(phone.state.cropsHits, 0, '手机节点未校准的 /crops 不得被调用');
      assert.equal(data.cropsRoute, 'pc');
    });
  } finally {
    if (prevRoute === undefined) delete process.env.OT_CROPS_ROUTE;
    else process.env.OT_CROPS_ROUTE = prevRoute;
  }
});

test('OT_CROPS_ROUTE=auto 时恢复调度：允许命中手机节点', async () => {
  delete process.env.DEEPSEEK_API_KEY;
  const prevRoute = process.env.OT_CROPS_ROUTE;
  process.env.OT_CROPS_ROUTE = 'auto';
  try {
    await withApp(async ({ base, phone, pc }) => {
      const ids = await seedProject(base);
      const { status, data } = await ocrBubbles(base, { ...ids, workerUrl: phone.url });
      assert.equal(status, 200, JSON.stringify(data));
      assert.equal(data.servedBy?.url, phone.url, `auto 时应按调度命中手机，实际 ${data.servedBy?.url}`);
      assert.equal(phone.state.cropsHits, 1);
      assert.equal(pc.state.cropsHits, 0);
      assert.equal(data.cropsRoute, 'auto');
    });
  } finally {
    if (prevRoute === undefined) delete process.env.OT_CROPS_ROUTE;
    else process.env.OT_CROPS_ROUTE = prevRoute;
  }
});
