import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

// 任务 → 节点能力标识。手机节点在 /health 里上报 caps（health/crops/detect/inpaint），
// 只有真的带了模型才会开放对应能力，这里据此过滤候选节点。
const TASK_CAPS = {
  detect: 'detect',
  inpaint: 'inpaint',
  crops: 'crops',
};

// 没有任何实测数据时的先验耗时（ms），只用来排序，不参与展示。
const PRIOR_MS = {
  detect: 9000,
  inpaint: 20000,
  crops: 3000,
};

const DEFAULT_TIMEOUT_MS = {
  detect: 90000,
  inpaint: 180000,
  crops: 60000,
};

const SAMPLE_WINDOW = 20;
const EWMA_ALPHA = 0.4;

export class SchedulerError extends Error {
  constructor(message, { status = 503, attempts = [] } = {}) {
    super(message);
    this.name = 'SchedulerError';
    this.status = status;
    this.attempts = attempts;
  }
}

function normalizeUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function brief(cand) {
  return { key: cand.key, label: cand.label, kind: cand.kind, url: cand.url };
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))));
  return sorted[idx];
}

/**
 * PC 端算力调度：任务排队 + 故障转移 + 按实测耗时选路 + 指标落盘。
 *
 * 浏览器仍然把「首选节点地址」传上来（用户在设置里设的主节点），
 * 调度器在此基础上做三件以前没有的事：
 *   1. 每个节点一条串行通道（Worker 本身就是单模型串行推理），队列可见、可排队计数；
 *   2. 首选节点连不上/超时/报错时自动换下一个候选（其他手机节点 → 本机 PC worker），
 *      并把「切过几次、为什么切」写进返回体，前端能如实告诉用户是谁算的；
 *   3. 每次推理的真实耗时写进 projects/<id>/metrics.jsonl，并回填节点评分，
 *      让「大图留 PC、小图切手机」这类判断有数据而不是猜。
 */
export function createWorkerScheduler({
  pairing = null,
  projectsDir = null,
  statsFile = null,
  localWorkerUrl = process.env.WORKER_URL || 'http://127.0.0.1:8765',
  localWorkerToken = process.env.WORKER_TOKEN || '',
  maxQueue = 4,
  downCooldownMs = 30000,
  now = () => Date.now(),
} = {}) {
  const stats = new Map();
  const lanes = new Map();
  const downUntil = new Map();
  let loaded = null;
  let saveTimer = null;
  let saveChain = Promise.resolve();

  function laneFor(key) {
    let lane = lanes.get(key);
    if (!lane) {
      lane = { busy: false, waiting: [], activeJobs: 0 };
      lanes.set(key, lane);
    }
    return lane;
  }

  function acquire(lane) {
    const t0 = now();
    return new Promise((resolve, reject) => {
      if (!lane.busy) {
        lane.busy = true;
        lane.activeJobs += 1;
        resolve(0);
        return;
      }
      if (lane.waiting.length >= maxQueue) {
        const err = new SchedulerError(`节点排队已满（${maxQueue} 个任务在等）`, { status: 429 });
        reject(err);
        return;
      }
      lane.waiting.push({ t0, resolve: () => { lane.activeJobs += 1; resolve(now() - t0); }, reject });
    });
  }

  function release(lane) {
    lane.activeJobs = Math.max(0, lane.activeJobs - 1);
    const next = lane.waiting.shift();
    if (next) {
      next.resolve();
      return;
    }
    lane.busy = false;
  }

  function queueDepth(key) {
    const lane = lanes.get(key);
    if (!lane) return 0;
    return lane.waiting.length + (lane.busy ? 1 : 0);
  }

  function pairingNodes() {
    if (!pairing || typeof pairing.listNodes !== 'function') return [];
    try {
      return pairing.listNodes() || [];
    } catch {
      return [];
    }
  }

  function capOk(caps, task) {
    const need = TASK_CAPS[task];
    if (!need) return true;
    if (!Array.isArray(caps) || !caps.length) return false;
    return caps.includes(need);
  }

  function describeCandidate({ url, token = '', caps = null, label = '', kind = '' }) {
    const key = normalizeUrl(url);
    if (!key) return null;
    const phone = pairingNodes().find((n) => normalizeUrl(`http://${n.ip}:${n.port}`) === key);
    const isLocal = key === normalizeUrl(localWorkerUrl);
    return {
      key,
      url: key,
      token: token || (phone ? phone.token : '') || (isLocal ? localWorkerToken : ''),
      kind: kind || (phone ? 'phone' : isLocal ? 'pc' : 'custom'),
      label: label || (phone ? (phone.device || phone.id || key) : isLocal ? 'PC 本机 worker' : key),
      caps: caps || (phone ? phone.caps : isLocal ? Object.values(TASK_CAPS) : null),
    };
  }

  function scoreOf(task, key) {
    const s = stats.get(key)?.[task];
    if (!s || !s.runs) return PRIOR_MS[task] ?? 10000;
    if (Number.isFinite(s.p50) && s.runs >= 2) return s.p50;
    return Number.isFinite(s.ewma) ? s.ewma : PRIOR_MS[task] ?? 10000;
  }

  function buildCandidates({ task, preferUrl = '', preferToken = '', nodes = null }) {
    const wanted = Array.isArray(nodes) ? nodes : pairingNodes();
    const list = [];
    const seen = new Set();
    const push = (cand) => {
      if (!cand || seen.has(cand.key)) return;
      seen.add(cand.key);
      list.push(cand);
    };

    // 用户显式指定的主节点永远排第一：即使 /health 没报这个能力也先试，
    // 失败再按故障转移往下走（这样老版本 App 报 501 时表现与以前一致）。
    if (preferUrl) {
      const pinned = describeCandidate({ url: preferUrl, token: preferToken });
      if (pinned) push({ ...pinned, pinned: true });
    }

    const phones = wanted
      .filter((n) => capOk(n.caps, task))
      .map((n) => describeCandidate({ url: `http://${n.ip}:${n.port}`, token: n.token, caps: n.caps, label: n.device || n.id }))
      .filter(Boolean)
      .sort((a, b) => scoreOf(task, a.key) - scoreOf(task, b.key));
    phones.forEach(push);

    push(describeCandidate({ url: localWorkerUrl, token: localWorkerToken, kind: 'pc', label: 'PC 本机 worker' }));
    return list.filter((c) => c.pinned || capOk(c.caps, task) || c.kind === 'pc');
  }

  async function scoreboard(task, { preferUrl = '', preferToken = '' } = {}) {
    await ensureLoaded();
    return buildCandidates({ task, preferUrl, preferToken }).map((c) => {
      const downAt = downUntil.get(c.key) || 0;
      const s = stats.get(c.key)?.[task] || null;
      return {
        ...brief(c),
        scoreMs: Math.round(scoreOf(task, c.key)),
        queue: queueDepth(c.key),
        down: downAt > now(),
        downForMs: downAt > now() ? downAt - now() : 0,
        stats: s ? { runs: s.runs, ok: s.ok, fail: s.fail, p50: s.p50, p95: s.p95, lastMs: s.lastMs, lastError: s.lastError, lastAt: s.lastAt } : null,
      };
    });
  }

  function ensureLoaded() {
    if (!loaded) {
      loaded = (async () => {
        if (!statsFile) return;
        try {
          const raw = await readFile(statsFile, 'utf8');
          const parsed = JSON.parse(raw);
          for (const [key, tasks] of Object.entries(parsed?.nodes || {})) {
            stats.set(key, tasks);
          }
        } catch {
          // 首次运行没有评分文件是正常情况
        }
      })();
    }
    return loaded;
  }

  function persist() {
    if (!statsFile) return Promise.resolve();
    const payload = { updatedAt: new Date(now()).toISOString(), nodes: Object.fromEntries(stats) };
    saveChain = saveChain
      .catch(() => {})
      .then(async () => {
        try {
          await mkdir(dirname(statsFile), { recursive: true });
          await writeFile(statsFile, JSON.stringify(payload, null, 2));
        } catch {
          // 评分只是加速项，写不进去不影响本次推理
        }
      });
    return saveChain;
  }

  async function appendMetrics(line) {
    if (!projectsDir || !line.projectId) return;
    try {
      const dir = join(projectsDir, line.projectId);
      const file = join(dir, 'metrics.jsonl');
      await mkdir(dir, { recursive: true });
      await appendFile(file, JSON.stringify(line) + '\n');
    } catch {
      // 工程目录不可写时静默跳过，不能让统计拖垮推理
    }
  }

  function updateStats({ task, key, ok, computeMs, error }) {
    let nodeStats = stats.get(key);
    if (!nodeStats) {
      nodeStats = {};
      stats.set(key, nodeStats);
    }
    let s = nodeStats[task];
    if (!s) {
      s = { runs: 0, ok: 0, fail: 0, samples: [], ewma: null, p50: null, p95: null, lastMs: null, lastAt: null, lastError: '' };
      nodeStats[task] = s;
    }
    s.runs += 1;
    if (ok) {
      s.ok += 1;
      s.lastMs = Math.round(computeMs);
      s.ewma = s.ewma == null ? Math.round(computeMs) : Math.round(s.ewma * (1 - EWMA_ALPHA) + computeMs * EWMA_ALPHA);
      s.samples.push(Math.round(computeMs));
      if (s.samples.length > SAMPLE_WINDOW) s.samples.splice(0, s.samples.length - SAMPLE_WINDOW);
      const sorted = [...s.samples].sort((a, b) => a - b);
      s.p50 = percentile(sorted, 50);
      s.p95 = percentile(sorted, 95);
      s.lastError = '';
    } else {
      s.fail += 1;
      s.lastError = String(error || '').slice(0, 200);
    }
    s.lastAt = new Date(now()).toISOString();
    return s;
  }

  async function record({ task, projectId, pageId, cand, ok, queueMs, computeMs, bytes = 0, error = '', extra = {} }) {
    updateStats({ task, key: cand.key, ok, computeMs, error });
    await appendMetrics({
      ts: new Date(now()).toISOString(),
      projectId: projectId || '',
      pageId: pageId || '',
      task,
      node: { key: cand.key, url: cand.url, label: cand.label, kind: cand.kind },
      ok,
      queueMs: Math.round(queueMs || 0),
      computeMs: Math.round(computeMs || 0),
      bytes,
      error: ok ? '' : String(error || '').slice(0, 200),
      ...extra,
    });
    await persist();
  }

  function withTimeout(promise, ms, label) {
    if (!ms || ms <= 0) return promise;
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`节点 ${label} 超时（${Math.round(ms / 1000)}s）`)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }

  async function run({ task, projectId = '', pageId = '', preferUrl = '', preferToken = '', nodes = null, exec, timeoutMs = 0, bytes = 0, extra = {} }) {
    if (typeof exec !== 'function') throw new Error('run() 需要 exec(candidate) 回调');
    await ensureLoaded();

    const candidates = buildCandidates({ task, preferUrl, preferToken, nodes });
    if (!candidates.length) throw new SchedulerError('没有可用的视觉节点：请先启动本机 worker 或配对手机', { status: 503 });

    const healthy = candidates.filter((c) => (downUntil.get(c.key) || 0) <= now());
    const cooling = candidates.filter((c) => (downUntil.get(c.key) || 0) > now());
    const ordered = [...healthy, ...cooling];
    const attempts = [];

    for (const cand of ordered) {
      const lane = laneFor(cand.key);
      let queueMs = 0;
      try {
        queueMs = await acquire(lane);
      } catch (err) {
        attempts.push({ ...brief(cand), error: err.message, stage: 'queue' });
        continue;
      }

      const t0 = now();
      try {
        const result = await withTimeout(exec(cand), timeoutMs || DEFAULT_TIMEOUT_MS[task] || 120000, cand.label);
        const computeMs = now() - t0;
        release(lane);
        downUntil.delete(cand.key);
        await record({ task, projectId, pageId, cand, ok: true, queueMs, computeMs, bytes, extra });
        return {
          result,
          meta: {
            servedBy: brief(cand),
            attempts,
            queueMs: Math.round(queueMs),
            computeMs: Math.round(computeMs),
            degraded: attempts.length > 0,
          },
        };
      } catch (err) {
        const computeMs = now() - t0;
        release(lane);
        downUntil.set(cand.key, now() + downCooldownMs);
        const message = String(err?.message || err);
        await record({ task, projectId, pageId, cand, ok: false, queueMs, computeMs, bytes, error: message, extra });
        attempts.push({ ...brief(cand), error: message, stage: 'exec', computeMs: Math.round(computeMs) });
      }
    }

    const detail = attempts.map((a) => `${a.label}: ${a.error}`).join('；');
    // 全是排队拒绝时给 429：调用方该退避或减并发，而不是以为节点坏了。
    const allQueueRejected = attempts.length > 0 && attempts.every((a) => a.stage === 'queue');
    throw new SchedulerError(`所有视觉节点都失败 → ${detail}`, { status: allQueueRejected ? 429 : 503, attempts });
  }

  return {
    run,
    scoreboard,
    snapshot: () => ({
      nodes: Object.fromEntries(
        [...stats.entries()].map(([key, tasks]) => [key, {
          detect: tasks.detect || null,
          inpaint: tasks.inpaint || null,
          crops: tasks.crops || null,
          queue: queueDepth(key),
          down: (downUntil.get(key) || 0) > now(),
        }]),
      ),
      localWorkerUrl: normalizeUrl(localWorkerUrl),
      maxQueue,
    }),
    flush: async () => {
      await saveChain.catch(() => {});
      return true;
    },
    reset: () => {
      stats.clear();
      lanes.clear();
      downUntil.clear();
      loaded = Promise.resolve();
    },
  };
}
