import assert from 'node:assert/strict';
import { createRemoteOpsStore, PIPELINE_STAGES } from '../src/remote-ops.js';

const store = createRemoteOpsStore({ maxLogs: 5 });

// 1. 初始未就绪
let check = store.isReadyForAuto();
assert.equal(check.ready, false);
assert.ok(check.missing.includes('model:ctd'));
assert.ok(check.missing.includes('computeNode'));

// 2. 启动自检就绪
store.updateStartup({
  workerNode: { ok: false, detail: '离线' },
  phoneNode: { ok: true, mode: 'lan', detail: '192.168.1.42' },
  models: { ctd: true, lama: true },
});
check = store.isReadyForAuto();
assert.equal(check.ready, true);
assert.equal(check.missing.length, 0);

// 3. 启动自动汉化并测试重试 -> 完成
const job = store.startJob({
  projectId: 'proj_demo',
  pages: ['01.jpg', '02.jpg'],
  options: { maxRetries: 1 },
});
assert.equal(job.status, 'running');

// 第一页失败一次应触发重试，而非直接失败
store.recordStep({ pageId: '01.jpg', stage: 'inpaint', ok: false, error: 'timeout' });
assert.equal(store.getSnapshot().job.pages[0].retries, 1);
assert.equal(store.getSnapshot().job.pages[0].status, 'running');

for (const pageId of ['01.jpg', '02.jpg']) {
  for (const st of PIPELINE_STAGES) {
    store.recordStep({
      pageId,
      stage: st,
      ok: true,
      durationMs: 120,
      metrics: st === 'typeset' ? { headBanFixed: 1 } : null,
    });
  }
}

const doneSnap = store.getSnapshot();
assert.equal(doneSnap.job.status, 'completed');
assert.equal(doneSnap.job.summary.donePages, 2);
assert.equal(doneSnap.job.summary.headBanFixed, 2);
assert.ok(doneSnap.logs.length <= 5, 'log ring buffer must cap at maxLogs');

// 4. 暂停 / 恢复 / 取消
store.startJob({ projectId: 'proj_demo', pages: ['03.jpg'] });
store.pauseJob();
assert.equal(store.getSnapshot().job.status, 'paused');
store.resumeJob();
assert.equal(store.getSnapshot().job.status, 'running');
store.cancelJob();
assert.equal(store.getSnapshot().job.status, 'cancelled');
assert.equal(store.getSnapshot().job.summary.skippedPages, 1);

console.log('ALL REMOTE-OPS TESTS PASSED');
