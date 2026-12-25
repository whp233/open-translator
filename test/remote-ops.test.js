import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRemoteOpsStore, PIPELINE_STAGES, handleRemoteOpsRequest } from '../src/remote-ops.js';
import { createAppServer } from '../src/server.js';

test('遥看：初始未就绪，缺模型与算力节点时列出缺失项', () => {
  const store = createRemoteOpsStore();
  const check = store.isReadyForAuto();
  assert.equal(check.ready, false);
  assert.ok(check.missing.includes('model:ctd'));
  assert.ok(check.missing.includes('model:lama'));
  assert.ok(check.missing.includes('computeNode'));
});

test('遥看：启动状态更新后转为就绪，模型就绪由 ctd+lama 共同决定', () => {
  const store = createRemoteOpsStore();
  store.updateStartup({ phoneNode: { ok: true, mode: 'lan', detail: '192.168.1.42' } });
  assert.equal(store.isReadyForAuto().ready, false, '只配手机节点、没模型时仍不该就绪');
  store.updateStartup({ models: { ctd: true, lama: false } });
  assert.equal(store.isReadyForAuto().ready, false, '缺 LaMa 时不该就绪');
  store.updateStartup({ models: { ctd: true, lama: true } });
  const check = store.isReadyForAuto();
  assert.equal(check.ready, true);
  assert.equal(check.missing.length, 0);
});

test('遥看：startJob 校验入参，活动任务不允许并发', () => {
  const store = createRemoteOpsStore();
  assert.throws(() => store.startJob({ projectId: '', pages: [] }), /projectId/);
  assert.throws(() => store.startJob({ projectId: 'p', pages: [] }), /pages/);
  const job = store.startJob({ projectId: 'p', pages: ['a.jpg'] });
  assert.equal(job.status, 'running');
  assert.throws(() => store.startJob({ projectId: 'p', pages: ['b.jpg'] }), /已有任务/);
});

test('遥看：失败先重试，超过上限才判失败；全部走完即完成', () => {
  const store = createRemoteOpsStore();
  store.startJob({ projectId: 'p', pages: ['a.jpg'], options: { maxRetries: 1 } });
  store.recordStep({ pageId: 'a.jpg', stage: 'inpaint', ok: false, error: 'timeout' });
  let snap = store.getSnapshot();
  assert.equal(snap.job.pages[0].retries, 1);
  assert.equal(snap.job.pages[0].status, 'running', '还有重试额度时不应判失败');

  store.recordStep({ pageId: 'a.jpg', stage: 'inpaint', ok: false, error: 'timeout' });
  snap = store.getSnapshot();
  assert.equal(snap.job.pages[0].status, 'failed');
  assert.equal(snap.job.status, 'failed');
});

test('遥看：六阶段走完后任务完成，页状态为 done', () => {
  const store = createRemoteOpsStore();
  store.startJob({ projectId: 'p', pages: ['a.jpg'] });
  for (const stage of PIPELINE_STAGES) {
    store.recordStep({ pageId: 'a.jpg', stage, ok: true, durationMs: 42 });
  }
  const snap = store.getSnapshot();
  assert.equal(snap.job.status, 'completed');
  assert.equal(snap.job.pages[0].status, 'done');
  assert.equal(snap.job.pages[0].stageMs.inpaint, 42);
});

test('遥看：没有活动任务时 recordStep 抛错（调用方必须兜底）', () => {
  const store = createRemoteOpsStore();
  assert.throws(() => store.recordStep({ pageId: 'a.jpg', stage: 'ocr', ok: true }), /没有活动中的自动汉化任务/);
});

test('遥看：暂停 / 恢复 / 取消状态流转正确', () => {
  const store = createRemoteOpsStore();
  store.startJob({ projectId: 'p', pages: ['a.jpg'] });
  store.pauseJob();
  assert.equal(store.getSnapshot().job.status, 'paused');
  store.resumeJob();
  assert.equal(store.getSnapshot().job.status, 'running');
  store.cancelJob();
  const snap = store.getSnapshot();
  assert.equal(snap.job.status, 'cancelled');
  assert.equal(snap.job.pages[0].status, 'skipped');
});

test('遥看：日志环形缓冲有上限，乱序最新在前', () => {
  const store = createRemoteOpsStore({ maxLogs: 3 });
  store.pushLog('info', 'a', '第一条');
  store.pushLog('info', 'a', '第二条');
  store.pushLog('info', 'a', '第三条');
  store.pushLog('info', 'a', '第四条');
  const snap = store.getSnapshot();
  assert.ok(snap.logs.length <= 3);
  assert.equal(snap.logs[0].message, '第四条');
});

test('遥看：路由只处理 /api/ops/*，其余原样返回 false', async () => {
  const store = createRemoteOpsStore();
  const res = {
    writeHead() { return this; },
    end() { return this; },
    write() { return true; },
  };
  const handled = await handleRemoteOpsRequest({ method: 'GET' }, res, store, new URL('http://x/api/health'));
  assert.equal(handled, false, '非 ops 路径必须放行给主路由');
});

test('HTTP：/api/ops/snapshot 与任务端点可用，且不影响既有 /api/health', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'open-translator-ops-'));
  const server = createAppServer({ projectsDir: dir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    // 既有路由没有被 ops 钩子吞掉
    const health = await fetch(`${base}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);

    const snap = await fetch(`${base}/api/ops/snapshot`).then((r) => r.json());
    assert.equal(typeof snap.readiness.ready, 'boolean');
    assert.ok(Array.isArray(snap.stages));
    assert.ok(snap.stages.includes('inpaint'));

    const started = await fetch(`${base}/api/ops/job/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'proj_test', pages: ['p1'] }),
    }).then((r) => r.json());
    assert.equal(started.ok, true);
    assert.equal(started.job.status, 'running');

    const cancelled = await fetch(`${base}/api/ops/job/cancel`, { method: 'POST' }).then((r) => r.json());
    assert.equal(cancelled.job.status, 'cancelled');

    const unknown = await fetch(`${base}/api/ops/nope`, { method: 'POST' }).then((r) => r.json());
    assert.equal(unknown.ok, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
