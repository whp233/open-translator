/**
 * Open Translator · 启动遥看 / 实时监控 / 自动汉化 零依赖控制模块
 * 仅依赖 Node 内置模块，可直接挂载到 src/server.js（仍只绑 127.0.0.1:3210）。
 * 不接触 DeepSeek Key、不改变手机端三端点契约（/health /detect /inpaint）。
 */

export const PIPELINE_STAGES = Object.freeze([
  'detect',
  'ocr',
  'translate',
  'inpaint',
  'typeset',
  'audit',
]);

const MAX_LOGS = 200;

function nowIso() {
  return new Date().toISOString();
}

export function createRemoteOpsStore({ maxLogs = MAX_LOGS } = {}) {
  const listeners = new Set();
  const state = {
    startedAt: nowIso(),
    startup: {
      pcServer: { ok: true, detail: '127.0.0.1:3210' },
      workerNode: { ok: false, latencyMs: null, detail: '未检测' },
      phoneNode: { ok: false, mode: 'lan', detail: '未配对' },
      models: { ctd: false, lama: false, ready: false },
    },
    job: null,
    logs: [],
  };

  function emit(event, payload) {
    for (const fn of listeners) {
      try {
        fn(event, payload);
      } catch {
        // ignore closed SSE listener errors
      }
    }
  }

  function pushLog(level, scope, message, meta = null) {
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      ts: nowIso(),
      level, // info | ok | warn | err
      scope,
      message,
      ...(meta ? { meta } : {}),
    };
    state.logs.unshift(entry);
    if (state.logs.length > maxLogs) state.logs.length = maxLogs;
    emit('log', entry);
    return entry;
  }

  function updateStartup(patch = {}) {
    if (patch.pcServer) Object.assign(state.startup.pcServer, patch.pcServer);
    if (patch.workerNode) Object.assign(state.startup.workerNode, patch.workerNode);
    if (patch.phoneNode) Object.assign(state.startup.phoneNode, patch.phoneNode);
    if (patch.models) {
      Object.assign(state.startup.models, patch.models);
      state.startup.models.ready = Boolean(
        state.startup.models.ctd && state.startup.models.lama
      );
    }
    const snap = getSnapshot();
    emit('startup', snap.startup);
    return snap.startup;
  }

  function isReadyForAuto() {
    const { pcServer, models, workerNode, phoneNode } = state.startup;
    const computeReady = Boolean(workerNode.ok || phoneNode.ok);
    return {
      ready: Boolean(pcServer.ok && models.ready && computeReady),
      missing: [
        !pcServer.ok && 'pcServer',
        !models.ctd && 'model:ctd',
        !models.lama && 'model:lama',
        !computeReady && 'computeNode',
      ].filter(Boolean),
    };
  }

  function startJob({ projectId, pages = [], options = {} } = {}) {
    if (!projectId || !Array.isArray(pages) || pages.length === 0) {
      throw new Error('startJob 需要有效的 projectId 和非空 pages 数组');
    }
    if (state.job && (state.job.status === 'running' || state.job.status === 'paused')) {
      throw new Error(`已有任务处于 ${state.job.status} 状态，请先取消或等待完成`);
    }
    const job = {
      id: `job_${Date.now().toString(36)}`,
      projectId,
      status: 'running', // running | paused | completed | cancelled | failed
      createdAt: nowIso(),
      updatedAt: nowIso(),
      options: {
        qualityFirstInpaint: options.qualityFirstInpaint !== false,
        useLlmLayoutDirector: options.useLlmLayoutDirector !== false,
        skipUnchanged: options.skipUnchanged !== false,
        maxRetries: Number.isInteger(options.maxRetries) ? options.maxRetries : 1,
      },
      pages: pages.map((pageId) => ({
        pageId,
        status: 'pending', // pending | running | done | failed | skipped
        currentStage: null,
        stageMs: {},
        retries: 0,
        error: null,
      })),
      summary: {
        totalPages: pages.length,
        donePages: 0,
        failedPages: 0,
        skippedPages: 0,
        headBanFixed: 0,
        darkBgFilled: 0,
      },
    };
    state.job = job;
    pushLog('info', 'auto', `启动自动汉化 ${job.id}（共 ${pages.length} 页）`);
    emit('job', job);
    return job;
  }

  function assertActiveJob() {
    if (!state.job) throw new Error('当前没有活动中的自动汉化任务');
    return state.job;
  }

  function pauseJob() {
    const job = assertActiveJob();
    if (job.status !== 'running') return job;
    job.status = 'paused';
    job.updatedAt = nowIso();
    pushLog('warn', 'auto', `任务 ${job.id} 已暂停`);
    emit('job', job);
    return job;
  }

  function resumeJob() {
    const job = assertActiveJob();
    if (job.status !== 'paused') return job;
    job.status = 'running';
    job.updatedAt = nowIso();
    pushLog('info', 'auto', `任务 ${job.id} 已恢复`);
    emit('job', job);
    return job;
  }

  function cancelJob() {
    const job = assertActiveJob();
    if (job.status === 'completed' || job.status === 'cancelled') return job;
    job.status = 'cancelled';
    job.updatedAt = nowIso();
    for (const p of job.pages) {
      if (p.status === 'pending' || p.status === 'running') p.status = 'skipped';
    }
    recalcSummary(job);
    pushLog('warn', 'auto', `任务 ${job.id} 已取消`);
    emit('job', job);
    return job;
  }

  function recalcSummary(job) {
    let done = 0;
    let failed = 0;
    let skipped = 0;
    for (const p of job.pages) {
      if (p.status === 'done') done += 1;
      else if (p.status === 'failed') failed += 1;
      else if (p.status === 'skipped') skipped += 1;
    }
    job.summary.donePages = done;
    job.summary.failedPages = failed;
    job.summary.skippedPages = skipped;
  }

  function recordStep({ pageId, stage, ok = true, durationMs = 0, error = null, metrics = null }) {
    const job = assertActiveJob();
    if (!PIPELINE_STAGES.includes(stage)) {
      throw new Error(`未知阶段: ${stage}`);
    }
    const page = job.pages.find((p) => p.pageId === pageId);
    if (!page) throw new Error(`任务中找不到页面: ${pageId}`);

    page.currentStage = stage;
    page.stageMs[stage] = Math.max(0, Math.round(durationMs));
    job.updatedAt = nowIso();

    if (!ok) {
      if (page.retries < job.options.maxRetries) {
        page.retries += 1;
        page.status = 'running';
        page.error = error || `${stage} 失败，准备重试`;
        pushLog('warn', stage, `${pageId} 阶段失败，自动重试 #${page.retries}`, { error: page.error });
      } else {
        page.status = 'failed';
        page.error = error || `${stage} 失败`;
        pushLog('err', stage, `${pageId} 超过重试上限`, { error: page.error });
      }
    } else {
      page.error = null;
      if (metrics?.headBanFixed) job.summary.headBanFixed += metrics.headBanFixed;
      if (metrics?.darkBgFilled) job.summary.darkBgFilled += metrics.darkBgFilled;

      if (stage === 'audit') {
        page.status = 'done';
        pushLog('ok', 'audit', `${pageId} 自动汉化完成`);
      } else {
        page.status = 'running';
        pushLog('ok', stage, `${pageId} ${stage} (${page.stageMs[stage]}ms)`);
      }
    }

    recalcSummary(job);
    const allSettled = job.pages.every((p) =>
      p.status === 'done' || p.status === 'failed' || p.status === 'skipped'
    );
    if (allSettled && job.status === 'running') {
      job.status = job.summary.failedPages > 0 ? 'failed' : 'completed';
      pushLog(
        job.status === 'completed' ? 'ok' : 'warn',
        'auto',
        `任务 ${job.id} 结束：成功 ${job.summary.donePages} / 失败 ${job.summary.failedPages}`
      );
    }
    emit('job', job);
    return job;
  }

  function getSnapshot() {
    return {
      startedAt: state.startedAt,
      readiness: isReadyForAuto(),
      startup: structuredClone(state.startup),
      job: state.job ? structuredClone(state.job) : null,
      logs: state.logs.slice(0, 80),
      stages: PIPELINE_STAGES,
    };
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  return {
    pushLog,
    updateStartup,
    isReadyForAuto,
    startJob,
    pauseJob,
    resumeJob,
    cancelJob,
    recordStep,
    getSnapshot,
    subscribe,
  };
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) reject(new Error('payload too large'));
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error('invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * 可选挂载到 src/server.js 的路由分发器。
 * 返回 true 表示已处理该请求，false 表示交给原有路由。
 */
export async function handleRemoteOpsRequest(req, res, store, url) {
  const path = url.pathname;
  if (!path.startsWith('/api/ops/')) return false;

  try {
    if (req.method === 'GET' && path === '/api/ops/snapshot') {
      sendJson(res, 200, store.getSnapshot());
      return true;
    }

    if (req.method === 'GET' && path === '/api/ops/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(`event: snapshot\ndata: ${JSON.stringify(store.getSnapshot())}\n\n`);
      const unsub = store.subscribe((ev, payload) => {
        res.write(`event: ${ev}\ndata: ${JSON.stringify(payload)}\n\n`);
      });
      const hb = setInterval(() => {
        res.write(`: heartbeat ${Date.now()}\n\n`);
      }, 15000);
      req.on('close', () => {
        clearInterval(hb);
        unsub();
      });
      return true;
    }

    if (req.method === 'POST' && path === '/api/ops/job/start') {
      const body = await readBody(req);
      const job = store.startJob(body);
      sendJson(res, 200, { ok: true, job });
      return true;
    }

    if (req.method === 'POST' && path === '/api/ops/job/pause') {
      sendJson(res, 200, { ok: true, job: store.pauseJob() });
      return true;
    }

    if (req.method === 'POST' && path === '/api/ops/job/resume') {
      sendJson(res, 200, { ok: true, job: store.resumeJob() });
      return true;
    }

    if (req.method === 'POST' && path === '/api/ops/job/cancel') {
      sendJson(res, 200, { ok: true, job: store.cancelJob() });
      return true;
    }

    sendJson(res, 404, { ok: false, error: 'unknown ops endpoint' });
    return true;
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err.message });
    return true;
  }
}
