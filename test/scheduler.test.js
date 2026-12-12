import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttpServer } from 'node:http';
import { mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkerScheduler, SchedulerError } from '../src/worker/scheduler.js';
import { createAppServer } from '../src/server.js';
import { createPairingManager } from '../src/pairing.js';

const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sendJson(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

// 假视觉节点：可控延迟 / 可控报错 / 可统计并发度
async function startFakeWorker({ delayMs = 0, failMessage = '', name = 'fake' } = {}) {
  const state = { hits: 0, concurrent: 0, maxConcurrent: 0, paths: [] };
  const srv = createHttpServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.url === '/health') {
      sendJson(res, 200, { ok: true, platform: 'fake', name });
      return;
    }
    state.hits += 1;
    state.paths.push(req.url);
    state.concurrent += 1;
    state.maxConcurrent = Math.max(state.maxConcurrent, state.concurrent);
    try {
      if (delayMs) await sleep(delayMs);
      if (failMessage) {
        sendJson(res, 500, { error: failMessage });
        return;
      }
      if (req.url === '/detect') {
        sendJson(res, 200, {
          engine: 'fake',
          elapsedMs: delayMs,
          width: 800,
          height: 1200,
          boxes: [{ id: 'b_1', order: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.2, confidence: 0.9, originalText: '', translatedText: '' }],
          maskDataUrl: TINY_PNG,
        });
        return;
      }
      if (req.url === '/inpaint') {
        sendJson(res, 200, { elapsedMs: delayMs, solidFilled: 1, lamaInpainted: 0, inpaintDataUrl: TINY_PNG });
        return;
      }
      if (req.url === '/crops') {
        sendJson(res, 200, { crops: [{ index: 0, sub: 0, dataUrl: TINY_PNG, width: 10, height: 10 }] });
        return;
      }
      sendJson(res, 404, { error: 'Not Found' });
    } finally {
      state.concurrent -= 1;
    }
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${srv.address().port}`;
  return {
    url,
    state,
    close: () => new Promise((resolve) => srv.close(resolve)),
  };
}

function fakePairing(nodes) {
  return { listNodes: () => nodes };
}

const phoneNode = (port, caps = ['health', 'detect', 'inpaint', 'crops']) => ({
  id: `dev-${port}`,
  ip: '127.0.0.1',
  port,
  token: 'TOKEN' + port,
  device: `Phone ${port}`,
  caps,
});

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'ot-sched-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('调度：主节点成功即用，metrics.jsonl 落盘真实耗时', () => withTempDir(async (dir) => {
  const phone = await startFakeWorker({ delayMs: 60 });
  const pc = await startFakeWorker({ delayMs: 5 });
  try {
    const scheduler = createWorkerScheduler({
      pairing: fakePairing([phoneNode(Number(new URL(phone.url).port))]),
      projectsDir: dir,
      statsFile: join(dir, 'stats.json'),
      localWorkerUrl: pc.url,
    });
    const exec = (cand) => fetch(`${cand.url}/detect`, { method: 'POST', body: '{}' })
      .then((r) => r.json())
      .then((j) => { if (j.error) throw new Error(j.error); return j; });

    const { result, meta } = await scheduler.run({
      task: 'detect',
      projectId: 'proj_metrics',
      pageId: 'p1',
      preferUrl: phone.url,
      preferToken: 'TOKEN1',
      exec,
    });

    assert.equal(result.engine, 'fake');
    assert.equal(meta.servedBy.url, phone.url);
    assert.equal(meta.attempts.length, 0);
    assert.ok(meta.computeMs >= 50, `computeMs 应接近假节点延迟，实际 ${meta.computeMs}`);
    assert.equal(pc.state.hits, 0, '主节点正常时不应动用 PC');

    const lines = (await readFile(join(dir, 'proj_metrics', 'metrics.jsonl'), 'utf8')).trim().split('\n');
    assert.equal(lines.length, 1);
    const row = JSON.parse(lines[0]);
    assert.equal(row.task, 'detect');
    assert.equal(row.projectId, 'proj_metrics');
    assert.equal(row.node.url, phone.url);
    assert.equal(row.ok, true);
    assert.ok(row.computeMs >= 50);

    const stats = JSON.parse(await readFile(join(dir, 'stats.json'), 'utf8'));
    assert.equal(stats.nodes[phone.url].detect.runs, 1);
    assert.equal(stats.nodes[phone.url].detect.ok, 1);
  } finally {
    await phone.close();
    await pc.close();
  }
}));

test('调度：主节点连不上自动切本机 PC，failover 记录原因', () => withTempDir(async (dir) => {
  const pc = await startFakeWorker({ delayMs: 5 });
  try {
    const scheduler = createWorkerScheduler({
      pairing: fakePairing([]),
      projectsDir: dir,
      statsFile: join(dir, 'stats.json'),
      localWorkerUrl: pc.url,
    });
    const { result, meta } = await scheduler.run({
      task: 'detect',
      projectId: 'proj_fo',
      preferUrl: 'http://127.0.0.1:1', // 必然拒绝连接
      exec: (cand) => fetch(`${cand.url}/detect`, { method: 'POST', body: '{}' }).then((r) => r.json()),
    });
    assert.equal(result.engine, 'fake');
    assert.equal(meta.servedBy.url, pc.url);
    assert.equal(meta.degraded, true);
    assert.equal(meta.attempts.length, 1);
    assert.match(meta.attempts[0].error, /无法连接视觉节点|ECONNREFUSED|fetch failed/i);
  } finally {
    await pc.close();
  }
}));

test('调度：同一节点串行排队，第二个任务带排队耗时', () => withTempDir(async (dir) => {
  const phone = await startFakeWorker({ delayMs: 80 });
  try {
    const scheduler = createWorkerScheduler({
      pairing: fakePairing([]),
      projectsDir: dir,
      statsFile: join(dir, 'stats.json'),
      localWorkerUrl: phone.url, // 只留同一节点，逼出排队
      maxQueue: 4,
    });
    const call = () => scheduler.run({
      task: 'inpaint',
      projectId: 'proj_queue',
      preferUrl: phone.url,
      exec: (cand) => fetch(`${cand.url}/inpaint`, { method: 'POST', body: '{}' }).then((r) => r.json()),
    });
    const t0 = Date.now();
    const both = await Promise.all([call(), call()]);
    const elapsed = Date.now() - t0;
    assert.equal(phone.state.maxConcurrent, 1, 'Worker 单模型串行：不得并发进同一节点');
    assert.ok(elapsed >= 150, `两单串行应 >= 2×80ms，实际 ${elapsed}`);
    const queued = both.map((o) => o.meta.queueMs).sort((a, b) => a - b);
    assert.equal(queued[0], 0);
    assert.ok(queued[1] >= 50, `第二个任务应有明显排队耗时，实际 ${queued[1]}`);
    assert.ok(both.some((o) => o.meta.queueMs >= 50));
  } finally {
    await phone.close();
  }
}));

test('调度：队列打满返回 429 而不是无限等待', () => withTempDir(async (dir) => {
  const phone = await startFakeWorker({ delayMs: 120 });
  try {
    const scheduler = createWorkerScheduler({
      pairing: fakePairing([]),
      projectsDir: dir,
      statsFile: join(dir, 'stats.json'),
      localWorkerUrl: phone.url,
      maxQueue: 1,
    });
    const call = () => scheduler.run({
      task: 'crops',
      projectId: 'proj_full',
      preferUrl: phone.url,
      exec: (cand) => fetch(`${cand.url}/crops`, { method: 'POST', body: '{}' }).then((r) => r.json()),
    });
    const first = call();
    const second = call();
    const third = call();
    const settled = await Promise.allSettled([first, second, third]);
    const rejected = settled.filter((s) => s.status === 'rejected');
    assert.ok(rejected.length >= 1, '排队上限 1 时第三个任务必须被拒绝');
    assert.match(rejected[0].reason.message, /排队已满/);
    assert.equal(rejected[0].reason.status, 429);
    // 被拒绝的任务不该把整批拖垮：至少两个成功
    assert.ok(settled.filter((s) => s.status === 'fulfilled').length >= 2);
  } finally {
    await phone.close();
  }
}));

test('选路：未指定主节点时按实测 p50 选更快的节点', () => withTempDir(async (dir) => {
  const fast = await startFakeWorker({ delayMs: 5 });
  const slow = await startFakeWorker({ delayMs: 5 });
  try {
    const fastPort = Number(new URL(fast.url).port);
    const slowPort = Number(new URL(slow.url).port);
    const seed = {
      nodes: {
        [fast.url]: { detect: { runs: 5, ok: 5, fail: 0, samples: [200, 210, 220], ewma: 210, p50: 210, p95: 220, lastMs: 210, lastAt: '2026-12-12T00:00:00.000Z', lastError: '' } },
        [slow.url]: { detect: { runs: 5, ok: 5, fail: 0, samples: [9000, 9100, 9200], ewma: 9100, p50: 9100, p95: 9200, lastMs: 9100, lastAt: '2026-12-12T00:00:00.000Z', lastError: '' } },
      },
    };
    await writeFile(join(dir, 'stats.json'), JSON.stringify(seed));

    const scheduler = createWorkerScheduler({
      pairing: fakePairing([phoneNode(slowPort), phoneNode(fastPort)]),
      projectsDir: dir,
      statsFile: join(dir, 'stats.json'),
      localWorkerUrl: 'http://127.0.0.1:1',
    });
    const plan = await scheduler.scoreboard('detect');
    assert.equal(plan[0].url, fast.url, '候选首位必须是最快的节点');
    assert.ok(plan[0].scoreMs < plan[1].scoreMs);

    const { meta } = await scheduler.run({
      task: 'detect',
      projectId: 'proj_pick',
      exec: (cand) => fetch(`${cand.url}/detect`, { method: 'POST', body: '{}' }).then((r) => r.json()),
    });
    assert.equal(meta.servedBy.url, fast.url);
    assert.equal(slow.state.hits, 0);
  } finally {
    await fast.close();
    await slow.close();
  }
}));

test('调度：失败节点进入冷却，短期内不再排前', () => withTempDir(async (dir) => {
  const bad = await startFakeWorker({ failMessage: 'CTD 模型未就绪' });
  const pc = await startFakeWorker({ delayMs: 5 });
  try {
    const scheduler = createWorkerScheduler({
      pairing: fakePairing([]),
      projectsDir: dir,
      statsFile: join(dir, 'stats.json'),
      localWorkerUrl: pc.url,
      downCooldownMs: 60000,
    });
    await scheduler.run({
      task: 'detect',
      projectId: 'proj_down',
      preferUrl: bad.url,
      exec: (cand) => fetch(`${cand.url}/detect`, { method: 'POST', body: '{}' })
        .then((r) => r.json())
        .then((j) => { if (j.error) throw new Error(j.error); return j; }),
    });
    const row = (await scheduler.scoreboard('detect', { preferUrl: bad.url })).find((c) => c.url === bad.url);
    assert.equal(row.down, true, '刚失败的节点应标记冷却');
    assert.ok(row.stats.fail >= 1);
    assert.match(row.stats.lastError, /CTD 模型未就绪/);
  } finally {
    await bad.close();
    await pc.close();
  }
}));

test('集成：/api/worker/detect 经调度器写入页面框并回报实算节点', () => withTempDir(async (dir) => {
  const phone = await startFakeWorker({ delayMs: 10 });
  const pc = await startFakeWorker({ delayMs: 10 });
  const server = createAppServer({
    projectsDir: dir,
    // 必须注入隔离的配对管理器：默认会读 data/pairing-nodes.json，
    // 里面是真实在用的手机节点，测试的「主节点挂掉」用例会真的打到那台设备上。
    pairingManager: createPairingManager({ dataFile: join(dir, 'pairing.json') }),
    schedulerOptions: { statsFile: join(dir, 'stats.json'), localWorkerUrl: pc.url },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const created = await fetch(`${base}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '调度集成' }),
    }).then((r) => r.json());
    const uploaded = await fetch(`${base}/api/projects/${created.project.id}/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: '001.png', dataUrl: TINY_PNG, width: 800, height: 1200 }),
    }).then((r) => r.json());

    const res = await fetch(`${base}/api/worker/detect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: created.project.id,
        pageId: uploaded.page.id,
        workerUrl: phone.url,
        workerToken: 'TOKEN1',
      }),
    });
    const data = await res.json();
    assert.equal(res.status, 200, JSON.stringify(data));
    assert.equal(data.servedBy.url, phone.url);
    assert.equal(data.page.boxes.length, 1);
    assert.equal(phone.state.hits, 1);

    const plan = await fetch(`${base}/api/worker/plan?task=detect&prefer=${encodeURIComponent(phone.url)}`).then((r) => r.json());
    assert.equal(plan.plan[0].url, phone.url);

    // 第二次：主节点挂掉，仍要拿到 200，且明确回报已切到 PC
    await phone.close();
    const res2 = await fetch(`${base}/api/worker/detect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: created.project.id, pageId: uploaded.page.id, workerUrl: phone.url }),
    });
    const data2 = await res2.json();
    assert.equal(res2.status, 200, JSON.stringify(data2));
    assert.equal(data2.servedBy.url, pc.url);
    assert.equal(data2.failover.length, 1);
  } finally {
    server.close();
    await phone.close().catch(() => {});
    await pc.close();
  }
}));
