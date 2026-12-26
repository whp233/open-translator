#!/usr/bin/env node
/**
 * agent-node — 手机执行节点 · 电脑端 broker + CLI（零依赖，Node >= 18）
 *
 * 架构：手机 App 作为「反连线节点」主动长轮询电脑 broker（0.0.0.0:8770）。
 *   PC broker  <-- 长轮询/结果回传 -->  手机 App（前台服务，执行 sh / js / bench / fetch / 文件互传）
 * 这样手机换 IP、Wi-Fi 抖动都只是重连，电脑不需要知道手机地址；配对只需扫一次二维码。
 *
 * 子命令：serve start stop status pair exec tool push pull jobs log cancel init install-autostart help
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import qrcode from './vendor/qrcode-generator.js';

const VERSION = '0.1.0';
const SELF = fileURLToPath(import.meta.url);
const HOME = process.env.AGENT_NODE_HOME ? path.resolve(process.env.AGENT_NODE_HOME) : path.join(os.homedir(), '.agent-node');
const CONFIG_PATH = path.join(HOME, 'config.json');
const JOBS_DIR = path.join(HOME, 'jobs');
const ART_DIR = path.join(HOME, 'artifacts');
const BLOB_DIR = path.join(HOME, 'blobs');
const PID_PATH = path.join(HOME, 'broker.pid');
const LOG_PATH = path.join(HOME, 'broker.log');
const DEFAULT_PORT = 8770;
const NODE_ONLINE_WINDOW_MS = Number(process.env.AGENT_NODE_OFFLINE_MS) || 12000; // 长轮询返回后 12s 内没续上就视为离线
const RESULT_TEXT_CAP = 400000;      // 单个任务 stdout/stderr 上限（字符）

const TERMINAL = new Set(['done', 'failed', 'canceled']);

// ───────────────────────────── 通用小工具 ─────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const short = (s, n = 160) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };

function ensureDirs() {
  for (const d of [HOME, JOBS_DIR, ART_DIR, BLOB_DIR]) fs.mkdirSync(d, { recursive: true });
}

function logBroker(msg) {
  try { ensureDirs(); fs.appendFileSync(LOG_PATH, '[' + nowIso() + '] ' + msg + '\n'); } catch { /* ignore */ }
}

function safeName(name) {
  const base = path.basename(String(name || 'file')).replace(/[^A-Za-z0-9._\-\u4e00-\u9fff]/g, '_');
  return base && base !== '.' && base !== '..' ? base.slice(0, 120) : 'file';
}

function sha256Hex(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function randomId(n = 12) { return crypto.randomBytes(n).toString('hex'); }

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) return null;
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { return null; }
}

function loadOrInitConfig() {
  ensureDirs();
  let cfg = loadConfig();
  if (cfg && cfg.token) return cfg;
  cfg = { token: randomId(24), port: DEFAULT_PORT, name: os.hostname(), createdAt: nowIso() };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2));
  return cfg;
}

function tokenEquals(a, b) {
  const x = Buffer.from(String(a || '')); const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function readBody(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req, limit) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw new Error('invalid json body'); }
}

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-store' });
  res.end(body);
}

function runInfo(node) {
  if (!node) return { online: false, node: null };
  const online = !!node.pollActive || (Date.now() - (node.lastPollAt || 0)) < NODE_ONLINE_WINDOW_MS;
  const info = node.info || {};
  return {
    online,
    node: {
      id: node.id, online,
      name: info.device || '未知设备',
      android: info.android || null,
      cores: info.cores || null,
      memMb: info.memMb || null,
      appVersion: info.appVersion || null,
      caps: info.caps || [],
      battery: info.battery == null ? null : info.battery,
      charging: info.charging == null ? null : info.charging,
      tempC: info.tempC == null ? null : info.tempC,
      addr: node.addr || null,
      lastSeenAt: node.lastPollAt || null,
      connectedAt: node.connectedAt || null,
    },
  };
}

// ───────────────────────────── Broker ─────────────────────────────

function createBroker(cfg) {
  const state = {
    startedAt: Date.now(),
    nodes: new Map(),      // nodeId -> { id, info, lastPollAt, pollActive, addr, connectedAt }
    jobs: new Map(),       // jobId -> job
    waiters: new Map(),    // jobId -> Set<fn>
    pollWaiters: new Map(),// nodeId -> { res, timer }
  };

  // 启动时从磁盘恢复最近任务
  try {
    for (const f of fs.readdirSync(JOBS_DIR).filter((f) => f.endsWith('.json')).sort().slice(-200)) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(JOBS_DIR, f), 'utf8'));
        if (!TERMINAL.has(j.status)) { j.status = 'failed'; j.ok = false; j.error = j.error || 'broker_restarted'; j.finishedAt = j.finishedAt || Date.now(); }
        state.jobs.set(j.id, j);
      } catch { /* skip broken */ }
    }
  } catch { /* ignore */ }

  const persist = (job) => {
    try { fs.writeFileSync(path.join(JOBS_DIR, job.id + '.json'), JSON.stringify(job)); } catch { /* ignore */ }
  };
  const appendLog = (job, line) => {
    try { fs.appendFileSync(path.join(JOBS_DIR, job.id + '.log'), line + '\n'); } catch { /* ignore */ }
  };
  const jobSummary = (j) => ({
    id: j.id, tool: j.tool, status: j.status, ok: j.ok, exitCode: j.exitCode,
    createdAt: j.createdAt, startedAt: j.startedAt, finishedAt: j.finishedAt,
    durationMs: j.durationMs, error: j.error || null,
    preview: j.tool === 'sh' ? short(j.args && j.args.cmd || '', 120) : short(JSON.stringify(j.args || {}), 120),
  });
  const jobPublic = (j) => ({ ...j, log: j.log || [] });
  const addLog = (job, type, data) => {
    const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const line = t + ' [' + type + '] ' + short(data, 500);
    job.log = job.log || [];
    job.log.push(line);
    if (job.log.length > 400) job.log.splice(0, job.log.length - 400);
    appendLog(job, line);
  };

  function touchNode(nodeId, req, info) {
    let n = state.nodes.get(nodeId);
    if (!n) {
      n = { id: nodeId, info: info || null, lastPollAt: 0, pollActive: false, connectedAt: Date.now(), addr: null, fingerprint: null };
      state.nodes.set(nodeId, n);
    }
    if (info) {
      n.info = Object.assign({}, n.info || {}, info);
      const fp = JSON.stringify([info.device, info.appVersion, info.android]);
      if (n.fingerprint !== fp) { n.fingerprint = fp; logBroker('node hello ' + nodeId + ' ' + (info.device || '') + ' v' + (info.appVersion || '?')); }
    }
    n.addr = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    return n;
  }

  function nodeOnline() {
    for (const n of state.nodes.values()) {
      if (n.pollActive || Date.now() - n.lastPollAt < NODE_ONLINE_WINDOW_MS) return n;
    }
    return null;
  }

  function pickQueuedJob(nodeId) {
    let best = null;
    for (const j of state.jobs.values()) {
      if (j.status !== 'queued') continue;
      if (j.nodeId && j.nodeId !== nodeId) continue;
      if (!best || j.createdAt < best.createdAt) best = j;
    }
    return best;
  }

  function markDispatched(job, nodeId) {
    job.status = 'running'; job.startedAt = Date.now(); job.nodeId = nodeId; job.lastEventAt = Date.now();
    addLog(job, 'broker', 'dispatched -> ' + nodeId); persist(job);
  }

  function deliverPending(nodeId) {
    const w = state.pollWaiters.get(nodeId);
    if (!w) return;
    const job = pickQueuedJob(nodeId);
    if (!job) return;
    state.pollWaiters.delete(nodeId);
    clearTimeout(w.timer);
    const n = state.nodes.get(nodeId);
    if (n) { n.pollActive = false; n.lastPollAt = Date.now(); }
    markDispatched(job, nodeId);
    sendJson(w.res, 200, { job: { id: job.id, tool: job.tool, args: job.args, timeoutSec: job.timeoutSec, createdAt: job.createdAt } });
  }

  function enqueueJob(opts) {
    const t = Math.max(1, Math.min(Number(opts.timeoutSec) || 120, 1800));
    const id = 'j' + Date.now().toString(36) + randomId(2);
    const job = { id, tool: String(opts.tool), args: opts.args || {}, timeoutSec: t, status: 'queued', createdAt: Date.now(), startedAt: null, finishedAt: null, ok: null, exitCode: null, stdout: '', stderr: '', error: null, artifacts: [], durationMs: null, nodeId: opts.nodeId || null, cancelRequested: false, lastEventAt: null, log: [] };
    state.jobs.set(id, job); persist(job);
    const n = nodeOnline();
    if (n) deliverPending(n.id);
    return job;
  }

  function resolveJob(job) {
    const set = state.waiters.get(job.id);
    if (!set) return;
    state.waiters.delete(job.id);
    for (const fn of set) { try { fn(job); } catch { /* ignore */ } }
  }

  function waitForJob(id, waitMs) {
    const job = state.jobs.get(id);
    if (!job) return Promise.resolve(null);
    if (TERMINAL.has(job.status)) return Promise.resolve(job);
    return new Promise((resolve) => {
      const set = state.waiters.get(id) || new Set();
      let done = false;
      let timer = null;
      const finish = (j) => { if (done) return; done = true; clearTimeout(timer); resolve(j); };
      timer = setTimeout(() => { set.delete(finish); finish(state.jobs.get(id)); }, waitMs);
      set.add(finish); state.waiters.set(id, set);
    });
  }

  // 看门狗：节点失联 / 任务超时
  const watchdog = setInterval(() => {
    const now = Date.now();
    for (const n of state.nodes.values()) {
      if (n.pollActive && now - n.lastPollAt > 45000) n.pollActive = false;
    }
    for (const j of state.jobs.values()) {
      if (j.status !== 'running') continue;
      const silent = now - (j.lastEventAt || j.startedAt || j.createdAt);
      if (silent > (j.timeoutSec + 30) * 1000) {
        j.status = 'failed'; j.ok = false; j.error = j.error || 'node_timeout'; j.finishedAt = now;
        j.durationMs = now - (j.startedAt || j.createdAt);
        addLog(j, 'broker', 'timeout: 节点长时间无回传，任务标记失败'); persist(j); resolveJob(j);
      }
    }
  }, 5000);
  if (watchdog.unref) watchdog.unref();

  const routes = {
    'GET /v1/health': async (req, res) => {
      let latest = null;
      for (const n of state.nodes.values()) if (!latest || (n.lastPollAt || 0) > (latest.lastPollAt || 0)) latest = n;
      sendJson(res, 200, Object.assign({ ok: true, service: 'agent-node-broker', version: VERSION, uptimeMs: Date.now() - state.startedAt }, runInfo(nodeOnline() || latest)));
    },
    'POST /v1/hello': async (req, res, url, body) => {
      const nodeId = String(body.nodeId || url.searchParams.get('nodeId') || '').slice(0, 80);
      if (!nodeId) return sendJson(res, 400, { ok: false, error: 'nodeId required' });
      const info = body.info || {};
      const n = touchNode(nodeId, req, info);
      n.lastPollAt = Date.now();
      logBroker('hello ' + nodeId + ' ' + (info.device || '') + ' v' + (info.appVersion || '') + ' battery=' + (info.battery == null ? '?' : info.battery));
      sendJson(res, 200, { ok: true, serverTime: Date.now(), serverName: cfg.name, config: { maxJobSeconds: 1800 } });
    },
    'GET /v1/poll': async (req, res, url) => {
      const nodeId = String(url.searchParams.get('nodeId') || '').slice(0, 80);
      if (!nodeId) return sendJson(res, 400, { ok: false, error: 'nodeId required' });
      const wait = Math.max(1, Math.min(Number(url.searchParams.get('wait')) || 25, 30)) * 1000;
      const n = touchNode(nodeId, req);
      n.pollActive = true; n.lastPollAt = Date.now();
      const old = state.pollWaiters.get(nodeId);
      if (old) { clearTimeout(old.timer); try { sendJson(old.res, 200, { job: null }); } catch { /* ignore */ } }
      const job = pickQueuedJob(nodeId);
      if (job) {
        n.pollActive = false;
        markDispatched(job, nodeId);
        return sendJson(res, 200, { job: { id: job.id, tool: job.tool, args: job.args, timeoutSec: job.timeoutSec, createdAt: job.createdAt } });
      }
      const timer = setTimeout(() => {
        state.pollWaiters.delete(nodeId);
        n.pollActive = false; n.lastPollAt = Date.now();
        if (!res.writableEnded) sendJson(res, 200, { job: null });
      }, wait);
      state.pollWaiters.set(nodeId, { res, timer });
      res.on('close', () => {
        const cur = state.pollWaiters.get(nodeId);
        if (cur && cur.res === res) { clearTimeout(timer); state.pollWaiters.delete(nodeId); n.pollActive = false; }
      });
    },
    'POST /v1/event': async (req, res, url, body) => {
      const job = state.jobs.get(body.jobId);
      if (!job) return sendJson(res, 404, { ok: false, error: 'job not found' });
      const type = String(body.type || 'log');
      const data = String(body.data == null ? '' : body.data);
      job.lastEventAt = Date.now();
      if (type === 'stdout') { job.stdout = (job.stdout + data).slice(-RESULT_TEXT_CAP); }
      else if (type === 'stderr') { job.stderr = (job.stderr + data).slice(-RESULT_TEXT_CAP); }
      else if (type === 'start') { job.startedAt = job.startedAt || Date.now(); }
      if (type !== 'stdout' || job.log.length < 400) addLog(job, type, data);
      sendJson(res, 200, { ok: true, cancel: !!job.cancelRequested });
    },
    'POST /v1/result': async (req, res, url, body) => {
      const job = state.jobs.get(body.jobId);
      if (!job) return sendJson(res, 404, { ok: false, error: 'job not found' });
      const now = Date.now();
      job.ok = body.ok !== false;
      job.exitCode = body.exitCode == null ? null : body.exitCode;
      if (typeof body.stdout === 'string' && body.stdout.length) job.stdout = body.stdout.slice(-RESULT_TEXT_CAP);
      if (typeof body.stderr === 'string' && body.stderr.length) job.stderr = body.stderr.slice(-RESULT_TEXT_CAP);
      job.error = body.error || null;
      job.artifacts = Array.isArray(body.artifacts) ? body.artifacts : [];
      job.resultMeta = body.meta || null;
      job.durationMs = body.durationMs == null ? (now - (job.startedAt || job.createdAt)) : body.durationMs;
      job.status = job.ok ? 'done' : 'failed';
      job.finishedAt = now; job.lastEventAt = now;
      addLog(job, 'broker', 'result ok=' + job.ok + ' exit=' + job.exitCode + ' ' + job.durationMs + 'ms' + (job.error ? ' error=' + job.error : ''));
      persist(job); resolveJob(job);
      sendJson(res, 200, { ok: true });
    },
    'GET /v1/job-cancel': async (req, res, url) => {
      const job = state.jobs.get(url.searchParams.get('jobId'));
      sendJson(res, 200, { cancel: !!(job && job.cancelRequested) });
    },
    'POST /v1/blob': async (req, res, url) => {
      const buf = await readBody(req, 512 * 1024 * 1024);
      ensureDirs();
      const id = randomId(8);
      fs.writeFileSync(path.join(BLOB_DIR, id), buf);
      sendJson(res, 201, { ok: true, blobId: id, name: safeName(url.searchParams.get('name')), size: buf.length, sha256: sha256Hex(buf) });
    },
    'GET /v1/blob': async (req, res, url) => {
      const id = String(url.searchParams.get('id') || '').replace(/[^a-f0-9]/g, '');
      const file = path.join(BLOB_DIR, id);
      if (!id || !fs.existsSync(file)) return sendJson(res, 404, { ok: false, error: 'blob not found' });
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': fs.statSync(file).size });
      fs.createReadStream(file).pipe(res);
    },
    'PUT /v1/artifact': async (req, res, url) => {
      const jobId = String(url.searchParams.get('jobId') || '').replace(/[^a-z0-9_]/gi, '');
      const name = safeName(url.searchParams.get('name'));
      const job = state.jobs.get(jobId);
      if (!job) { await readBody(req, 1); return sendJson(res, 404, { ok: false, error: 'job not found' }); }
      const dir = path.join(ART_DIR, jobId); fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, name);
      const hash = crypto.createHash('sha256'); let size = 0;
      await new Promise((resolve, reject) => {
        const ws = fs.createWriteStream(file);
        req.on('data', (c) => { size += c.length; hash.update(c); });
        req.pipe(ws); ws.on('finish', resolve); ws.on('error', reject); req.on('error', reject);
      });
      sendJson(res, 201, { ok: true, name, size, sha256: hash.digest('hex') });
    },
    'GET /v1/artifact': async (req, res, url) => {
      const jobId = String(url.searchParams.get('jobId') || '').replace(/[^a-z0-9_]/gi, '');
      const name = safeName(url.searchParams.get('name'));
      const file = path.join(ART_DIR, jobId, name);
      if (!fs.existsSync(file)) return sendJson(res, 404, { ok: false, error: 'artifact not found' });
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': fs.statSync(file).size });
      fs.createReadStream(file).pipe(res);
    },
    'POST /v1/jobs': async (req, res, url, body) => {
      if (!body.tool) return sendJson(res, 400, { ok: false, error: 'tool required' });
      const job = enqueueJob(body);
      sendJson(res, 201, { ok: true, jobId: job.id });
    },
    'GET /v1/jobs': async (req, res, url) => {
      const limit = Math.min(Number(url.searchParams.get('limit')) || 20, 100);
      const list = [...state.jobs.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, limit).map(jobSummary);
      sendJson(res, 200, { ok: true, jobs: list });
    },
    'POST /v1/jobs/cancel': async (req, res, url, body) => {
      const job = state.jobs.get(body.jobId || url.searchParams.get('id'));
      if (!job) return sendJson(res, 404, { ok: false, error: 'job not found' });
      job.cancelRequested = true;
      if (job.status === 'queued') { job.status = 'canceled'; job.ok = false; job.error = 'canceled'; job.finishedAt = Date.now(); persist(job); resolveJob(job); }
      if (job.status === 'running') { addLog(job, 'broker', 'cancel requested'); }
      sendJson(res, 200, { ok: true });
    },
    'GET /v1/node': async (req, res) => {
      let latest = null;
      for (const n of state.nodes.values()) if (!latest || (n.lastPollAt || 0) > (latest.lastPollAt || 0)) latest = n;
      const all = [...state.jobs.values()];
      sendJson(res, 200, Object.assign({ ok: true, serverName: cfg.name, port: cfg.port }, runInfo(nodeOnline() || latest), {
        jobs: { total: all.length, queued: all.filter((j) => j.status === 'queued').length, running: all.filter((j) => j.status === 'running').length },
      }));
    },
  };

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname.replace(/\/+$/, '') || '/';
    res.setHeader('access-control-allow-origin', '*');
    if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PUT,OPTIONS' }); return res.end(); }
    if (p === '/v1/health' && req.method === 'GET') return routes['GET /v1/health'](req, res, url);
    if (!p.startsWith('/v1/')) return sendJson(res, 404, { ok: false, error: 'not found' });
    if (!tokenEquals(req.headers['x-node-token'], cfg.token)) return sendJson(res, 401, { ok: false, error: 'bad token' });

    let body = {};
    if (req.method === 'POST' && !['/v1/blob', '/v1/artifact'].includes(p)) {
      try { body = await readJsonBody(req, 4 * 1024 * 1024); } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
    }

    if (req.method === 'GET' && p.startsWith('/v1/jobs/')) {
      const rest = p.slice('/v1/jobs/'.length).split('/');
      const id = rest[0];
      if (rest[1] === 'log') {
        const job = state.jobs.get(id); if (!job) return sendJson(res, 404, { ok: false, error: 'job not found' });
        return sendJson(res, 200, { ok: true, jobId: id, log: job.log || [] });
      }
      const job = state.jobs.get(id);
      if (!job) return sendJson(res, 404, { ok: false, error: 'job not found' });
      const wait = Math.min(Number(url.searchParams.get('wait')) || 0, 25) * 1000;
      const j = wait > 0 && !TERMINAL.has(job.status) ? await waitForJob(id, wait) : job;
      return sendJson(res, 200, { ok: true, job: j ? jobPublic(j) : null });
    }
    const fn = routes[req.method + ' ' + p];
    if (!fn) return sendJson(res, 404, { ok: false, error: 'not found' });
    try { return await fn(req, res, url, body); }
    catch (e) { logBroker('handler error: ' + (e && e.stack || e)); if (!res.writableEnded) sendJson(res, 500, { ok: false, error: String(e && e.message || e) }); }
  }

  const server = http.createServer((req, res) => { handle(req, res).catch((e) => { logBroker('fatal handler: ' + e.stack); try { sendJson(res, 500, { ok: false, error: String(e) }); } catch { /* ignore */ } }); });
  server.keepAliveTimeout = 65000;
  server.requestTimeout = 0;
  server.headersTimeout = 65000;

  return { server, state, enqueueJob };
}

function startBroker() {
  const cfg = loadOrInitConfig();
  const { server } = createBroker(cfg);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(cfg.port, '0.0.0.0', () => {
      ensureDirs();
      try { fs.writeFileSync(PID_PATH, String(process.pid)); } catch { /* ignore */ }
      logBroker('broker listening :' + cfg.port + ' pid=' + process.pid);
      resolve({ server, cfg });
    });
  });
}

// ───────────────────────────── CLI HTTP 客户端 ─────────────────────────────

function apiRequest(cfg, method, apiPath, opts = {}) {
  const timeoutMs = opts.timeoutMs || 5000;
  return new Promise((resolve, reject) => {
    const data = opts.body == null ? null : (Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(JSON.stringify(opts.body)));
    const headers = Object.assign({ 'x-node-token': cfg.token }, data ? { 'content-type': 'application/json', 'content-length': data.length } : {}, opts.headers || {});
    const req = http.request({ host: '127.0.0.1', port: cfg.port, path: apiPath, method, timeout: timeoutMs, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (opts.binary) return resolve({ status: res.statusCode, buf });
        let json = null;
        try { json = JSON.parse(buf.toString('utf8')); } catch { /* ignore */ }
        if (res.statusCode >= 400) { const err = new Error((json && json.error) || 'HTTP ' + res.statusCode); err.status = res.statusCode; err.body = json; return reject(err); }
        resolve(opts.raw ? buf : json);
      });
    });
    req.on('timeout', () => { req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })); });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function pingBroker(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/v1/health', timeout: 500 }, (res) => {
      let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => { try { resolve(JSON.parse(s).service === 'agent-node-broker'); } catch { resolve(false); } });
    });
    req.on('error', () => resolve(false)); req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

async function ensureBroker(opts = {}) {
  const cfg = loadOrInitConfig();
  if (await pingBroker(cfg.port)) return cfg;
  if (!opts.quiet) process.stderr.write('· 启动 broker ...\n');
  const child = spawn(process.execPath, [SELF, '__serve'], { detached: true, stdio: 'ignore', windowsHide: true, env: process.env });
  child.unref();
  for (let i = 0; i < 50; i++) { await sleep(120); if (await pingBroker(cfg.port)) return cfg; }
  throw new Error('broker 启动失败（端口 ' + cfg.port + ' 可能被占用；日志 ' + LOG_PATH + '）');
}

async function waitPhone(cfg, seconds) {
  const deadline = Date.now() + (seconds || 3) * 1000;
  for (;;) {
    const n = await apiRequest(cfg, 'GET', '/v1/node').catch(() => null);
    if (n && n.online) return n;
    if (Date.now() >= deadline) return n;
    await sleep(250);
  }
}

async function waitJob(cfg, id, opts = {}) {
  const deadline = Date.now() + (opts.timeoutMs || 600000);
  let printed = 0;
  for (;;) {
    let r;
    try { r = await apiRequest(cfg, 'GET', '/v1/jobs/' + id + '?wait=20', { timeoutMs: 30000 }); }
    catch (e) { if (e.code === 'ETIMEDOUT') continue; throw e; }
    const job = r.job;
    if (opts.follow && Array.isArray(job.log)) {
      for (; printed < job.log.length; printed++) process.stderr.write('  ' + job.log[printed] + '\n');
    }
    if (TERMINAL.has(job.status)) return job;
    if (Date.now() > deadline) { await apiRequest(cfg, 'POST', '/v1/jobs/cancel', { body: { jobId: id } }).catch(() => null); throw new Error('等待任务结果超时'); }
  }
}

function envelope(job) {
  return { ok: job.status === 'done' && job.ok !== false, status: job.status, jobId: job.id, tool: job.tool, exitCode: job.exitCode == null ? null : job.exitCode, stdout: job.stdout || '', stderr: job.stderr || '', error: job.error || null, durationMs: job.durationMs == null ? null : job.durationMs, artifacts: job.artifacts || [] };
}

// ───────────────────────────── 命令实现 ─────────────────────────────

function lanIps() {
  const out = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      let score = 0;
      if (/^192\.168\./.test(a.address)) score += 30;
      else if (/^10\./.test(a.address)) score += 20;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(a.address)) score += 15;
      if (a.address.startsWith('169.254.')) score -= 50;
      if (/docker|vEthernet|VirtualBox|VMware|WSL|Tailscale|utun|tun|ZeroTier|Loopback/i.test(name)) score -= 40;
      out.push({ address: a.address, name, score });
    }
  }
  const seen = new Map();
  for (const x of out.sort((a, b) => b.score - a.score)) if (!seen.has(x.address)) seen.set(x.address, x);
  return [...seen.values()].map((x) => x.address);
}

function renderTerminalQr(text) {
  const qr = qrcode(0, 'M'); qr.addData(text); qr.make();
  const n = qr.getModuleCount(); const pad = 2;
  const dark = '\x1b[40m    \x1b[0m', light = '\x1b[47m    \x1b[0m';
  const lines = [];
  for (let r = -pad; r < n + pad; r++) {
    let line = '';
    for (let c = -pad; c < n + pad; c++) {
      const inside = r >= 0 && r < n && c >= 0 && c < n;
      line += inside && qr.isDark(r, c) ? dark : light;
    }
    lines.push(line);
  }
  return lines.join('\n');
}

const VALUE_FLAGS = new Set(['timeout', 'cwd', 'wait-phone', 'arg', 'limit', 'tool', 'url', 'save', 'code', 'seconds', 'stdin']);

function parseArgs(argv) {
  const flags = {}; const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { pos.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (k.includes('=')) { const parts = k.split('='); const kk = parts.shift(); (flags[kk] = flags[kk] || []).push(parts.join('=')); }
      else if (VALUE_FLAGS.has(k) && i + 1 < argv.length) { (flags[k] = flags[k] || []).push(argv[++i]); }
      else flags[k] = true;
    } else pos.push(a);
  }
  return { flags, pos };
}
const flagVal = (flags, k, d) => (Array.isArray(flags[k]) ? flags[k][flags[k].length - 1] : d);

const HELP = [
  'agent-node ' + VERSION + ' — 手机执行节点 · 电脑端',
  '',
  '  手机装「Agent 节点」App（扫码配对，前台保活），电脑跑本命令做 broker + CLI。',
  '  Agent 通过 agent-node exec/tool/push/pull 把任务下发给手机并拿回结果。',
  '',
  '基础',
  '  agent-node init                 初始化配置（自动生成令牌）',
  '  agent-node pair                 显示配对二维码（终端扫）→ 手机 App 扫码即连',
  '  agent-node status [--json]      看 broker 与手机节点状态（离线/在线、电量、能力）',
  '  agent-node serve | start | stop | restart   前台 / 后台运行 broker',
  '',
  '在手机上执行（同步等待结果；手机离线退出码 3）',
  '  agent-node exec "<sh 命令>" [--timeout 120] [--cwd 子目录] [--follow] [--json]',
  '  agent-node tool <sysinfo|bench|fetch|js> [--arg k=v ...] [--json]',
  '  agent-node push <本地文件> [远端文件名]     上传文件到手机工作区',
  '  agent-node pull <远端路径> [本地保存路径]   下载手机工作区文件',
  '  agent-node jobs [--limit 10]                最近任务',
  '  agent-node log <jobId>                      任务日志',
  '  agent-node cancel <jobId>                   取消任务',
  '',
  '常驻',
  '  agent-node install-autostart    登录时自启 broker（Windows 计划任务）',
  '',
  '示例',
  '  agent-node exec "sha256sum big.bin"',
  '  agent-node tool sysinfo --json',
  "  agent-node tool js --arg code='print(1+2)'",
  '  agent-node tool fetch --arg url=https://example.com --arg save=page.html',
  '',
].join('\n');

async function main() {
  const argv = process.argv.slice(2);
  const { flags, pos } = parseArgs(argv);
  const cmd = pos[0];

  if (!cmd || cmd === 'help' || flags.help) { process.stdout.write(HELP); return 0; }
  if (cmd === 'init') {
    const cfg = loadOrInitConfig();
    process.stdout.write('config: ' + CONFIG_PATH + '\nport: ' + cfg.port + '\nname: ' + cfg.name + '\ntoken: ' + cfg.token.slice(0, 6) + '…（完整令牌见配置文件）\n');
    return 0;
  }

  if (cmd === '__serve' || cmd === 'serve') {
    const { server, cfg } = await startBroker();
    process.stdout.write('agent-node broker listening on 0.0.0.0:' + cfg.port + ' (pid ' + process.pid + ')\n');
    const shutdown = () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 500).unref(); };
    process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
    return new Promise(() => {});
  }
  if (cmd === 'start') {
    const cfg = loadOrInitConfig();
    if (await pingBroker(cfg.port)) { process.stdout.write('broker 已在运行 :' + cfg.port + '\n'); return 0; }
    const c = spawn(process.execPath, [SELF, '__serve'], { detached: true, stdio: 'ignore', windowsHide: true, env: process.env }); c.unref();
    for (let i = 0; i < 40; i++) { await sleep(120); if (await pingBroker(cfg.port)) { process.stdout.write('broker 已启动 :' + cfg.port + '\n'); return 0; } }
    process.stderr.write('broker 启动失败\n'); return 1;
  }
  if (cmd === 'stop') {
    let stopped = false;
    try { const pid = Number(fs.readFileSync(PID_PATH, 'utf8')); process.kill(pid); stopped = true; } catch { /* ignore */ }
    process.stdout.write(stopped ? 'broker 已停止\n' : 'broker 未在运行（或无法读取 pid）\n');
    return 0;
  }
  if (cmd === 'restart') {
    try { const pid = Number(fs.readFileSync(PID_PATH, 'utf8')); process.kill(pid); } catch { /* ignore */ }
    await sleep(400);
    const cfg = loadOrInitConfig();
    const c = spawn(process.execPath, [SELF, '__serve'], { detached: true, stdio: 'ignore', windowsHide: true, env: process.env }); c.unref();
    for (let i = 0; i < 40; i++) { await sleep(120); if (await pingBroker(cfg.port)) { process.stdout.write('broker 已重启 :' + cfg.port + '\n'); return 0; } }
    process.stderr.write('restart 失败\n'); return 1;
  }

  if (cmd === 'install-autostart') {
    loadOrInitConfig();
    if (process.platform === 'win32') {
      const tr = '"' + process.execPath + '" "' + SELF + '" __serve';
      const r = spawn('schtasks', ['/create', '/tn', 'AgentNodeBroker', '/tr', tr, '/sc', 'onlogon', '/f'], { stdio: 'inherit' });
      const code = await new Promise((res) => r.on('close', res));
      process.stdout.write(code === 0 ? '已安装：登录 Windows 时自动启动 broker\n' : 'schtasks 失败（权限不足？试试管理员终端）\n');
      return code === 0 ? 0 : 1;
    }
    process.stdout.write('非 Windows：请把下面这行加到开机脚本 / systemd user unit：\n  ' + process.execPath + ' ' + SELF + ' __serve\n');
    return 0;
  }

  if (cmd === 'pair') {
    const cfg = await ensureBroker({ quiet: true });
    const ips = lanIps();
    const payload = { v: 1, t: 'agent-node', name: cfg.name, ips, port: cfg.port, token: cfg.token };
    const text = JSON.stringify(payload);
    if (flags.json) { process.stdout.write(text + '\n'); return 0; }
    process.stdout.write('\n  用手机「Agent 节点」App 扫下面的二维码（电脑与手机同一 Wi-Fi）：\n\n');
    process.stdout.write(renderTerminalQr(text) + '\n');
    process.stdout.write('  电脑: ' + cfg.name + '   地址: ' + (ips.length ? ips.join(', ') : '未发现局域网 IP') + '   端口: ' + cfg.port + '\n');
    process.stdout.write('  （扫不上？把终端窗口拉大一点；或检查手机与电脑是否在同一 Wi-Fi、Windows 防火墙是否放行 Node.js）\n\n');
    return 0;
  }

  const cfg = await ensureBroker({ quiet: true });

  if (cmd === 'status') {
    const n = await apiRequest(cfg, 'GET', '/v1/node');
    if (flags.json) { process.stdout.write(JSON.stringify(Object.assign({ broker: { port: cfg.port, name: cfg.name, home: HOME } }, n), null, 2) + '\n'); return 0; }
    const node = n.node;
    process.stdout.write('broker   :' + cfg.port + '  ' + cfg.name + '\n');
    if (!node) { process.stdout.write('node     ○ OFFLINE  还没有手机配对 → 运行 agent-node pair 让手机扫码\n'); return 0; }
    process.stdout.write('node     ' + (n.online ? '● ONLINE ' : '○ OFFLINE') + '  ' + node.name + (node.android ? ' · Android ' + node.android : '') + (node.cores ? ' · ' + node.cores + ' 核' : '') + '\n');
    process.stdout.write('         电量 ' + (node.battery == null ? '?' : node.battery) + '%' + (node.charging ? ' ⚡充电中' : '') + (node.tempC == null ? '' : ' · ' + node.tempC + '°C') + (node.memMb ? ' · 内存 ' + Math.round(node.memMb / 1024) + 'GB' : '') + '\n');
    process.stdout.write('         能力 ' + ((node.caps || []).join(' ') || '-') + '   App v' + (node.appVersion || '?') + '\n');
    process.stdout.write('         最后联系 ' + (node.lastSeenAt ? new Date(node.lastSeenAt).toLocaleTimeString('zh-CN', { hour12: false }) : '—') + (node.online ? '' : '（离线：确认手机 App 在运行、同一 Wi-Fi）') + '\n');
    process.stdout.write('         任务 累计 ' + n.jobs.total + ' · 排队 ' + n.jobs.queued + ' · 运行中 ' + n.jobs.running + '\n');
    return 0;
  }

  if (cmd === 'exec' || cmd === 'tool') {
    let tool; let args; const timeoutSec = Number(flagVal(flags, 'timeout', 120));
    if (cmd === 'exec') {
      tool = 'sh'; args = { cmd: pos.slice(1).join(' ') };
      if (flagVal(flags, 'cwd')) args.cwd = flagVal(flags, 'cwd');
      if (!args.cmd) { process.stderr.write('用法：agent-node exec "<命令>"\n'); return 2; }
    } else {
      tool = pos[1];
      if (!tool) { process.stderr.write('用法：agent-node tool <sysinfo|bench|fetch|js> [--arg k=v]\n'); return 2; }
      args = {};
      const kvList = Array.isArray(flags.arg) ? flags.arg : (flags.arg ? [flags.arg] : []);
      for (const kv of kvList) { const i = kv.indexOf('='); if (i > 0) args[kv.slice(0, i)] = kv.slice(i + 1); }
      for (const k of ['url', 'save', 'code', 'seconds', 'stdin']) if (typeof flags[k] === 'string') args[k] = flags[k];
    }
    const n = await waitPhone(cfg, Number(flagVal(flags, 'wait-phone', 3)));
    if (!n || !n.online) {
      const msg = { ok: false, error: 'phone_offline', hint: '手机节点离线：确认手机「Agent 节点」App 正在运行、与电脑同一 Wi-Fi；不要重复重试，改为本地执行', lastSeenAt: n && n.node ? n.node.lastSeenAt : null };
      if (flags.json) process.stdout.write(JSON.stringify(msg) + '\n'); else process.stderr.write('✗ 手机节点离线：确认手机「Agent 节点」App 在运行、与电脑同一 Wi-Fi；不要反复重试，改本地执行\n');
      return 3;
    }
    const enq = await apiRequest(cfg, 'POST', '/v1/jobs', { body: { tool, args, timeoutSec } });
    if (!flags.json) process.stderr.write('→ 已下发 ' + enq.jobId + ' 到手机…\n');
    const job = await waitJob(cfg, enq.jobId, { follow: !!flags.follow, timeoutMs: (timeoutSec + 60) * 1000 });
    if (flags.json) { process.stdout.write(JSON.stringify(envelope(job), null, 2) + '\n'); }
    else {
      if (job.stdout) process.stdout.write(job.stdout);
      if (job.stderr) process.stderr.write(job.stderr);
      if (job.error) process.stderr.write('\n✗ ' + job.error + '\n');
      process.stderr.write('· ' + job.status + ' ' + (job.durationMs == null ? '?' : job.durationMs) + 'ms exit=' + (job.exitCode == null ? '-' : job.exitCode) + '\n');
    }
    if (job.status === 'done' && (job.exitCode === 0 || job.exitCode == null)) return 0;
    return job.exitCode && job.exitCode > 0 && job.exitCode < 126 ? job.exitCode : 1;
  }

  if (cmd === 'push') {
    const local = pos[1]; if (!local) { process.stderr.write('用法：agent-node push <本地文件> [远端文件名]\n'); return 2; }
    const buf = fs.readFileSync(local);
    const dest = pos[2] || path.basename(local);
    const n = await waitPhone(cfg, Number(flagVal(flags, 'wait-phone', 3)));
    if (!n || !n.online) { process.stderr.write('✗ 手机节点离线\n'); return 3; }
    const blob = await apiRequest(cfg, 'POST', '/v1/blob?name=' + encodeURIComponent(path.basename(local)), { body: buf, timeoutMs: 120000, headers: { 'content-type': 'application/octet-stream' } });
    const enq = await apiRequest(cfg, 'POST', '/v1/jobs', { body: { tool: 'put', args: { blobId: blob.blobId, dest }, timeoutSec: 300 } });
    const job = await waitJob(cfg, enq.jobId, { follow: !!flags.follow, timeoutMs: 360000 });
    if (flags.json) { process.stdout.write(JSON.stringify(envelope(job), null, 2) + '\n'); return job.status === 'done' ? 0 : 1; }
    if (job.status === 'done') { process.stdout.write('✓ 已上传 ' + buf.length + ' 字节 → 手机 ' + dest + '  (' + job.durationMs + 'ms)\n'); return 0; }
    process.stderr.write('✗ 上传失败：' + (job.error || job.stderr) + '\n'); return 1;
  }

  if (cmd === 'pull') {
    const remote = pos[1]; if (!remote) { process.stderr.write('用法：agent-node pull <远端路径> [本地保存路径]\n'); return 2; }
    const n = await waitPhone(cfg, Number(flagVal(flags, 'wait-phone', 3)));
    if (!n || !n.online) { process.stderr.write('✗ 手机节点离线\n'); return 3; }
    const enq = await apiRequest(cfg, 'POST', '/v1/jobs', { body: { tool: 'get', args: { path: remote }, timeoutSec: 600 } });
    const job = await waitJob(cfg, enq.jobId, { follow: !!flags.follow, timeoutMs: 660000 });
    if (job.status !== 'done') { process.stderr.write('✗ 下载失败：' + (job.error || job.stderr) + '\n'); return 1; }
    const art = (job.artifacts || [])[0];
    if (!art) { process.stderr.write('✗ 手机没有回传文件\n'); return 1; }
    const dest = pos[2] || art.name;
    const r = await apiRequest(cfg, 'GET', '/v1/artifact?jobId=' + encodeURIComponent(enq.jobId) + '&name=' + encodeURIComponent(art.name), { binary: true, timeoutMs: 120000 });
    fs.mkdirSync(path.dirname(path.resolve(dest)), { recursive: true });
    fs.writeFileSync(dest, r.buf);
    const digest = sha256Hex(r.buf);
    if (art.sha256 && digest !== art.sha256) { process.stderr.write('✗ sha256 不匹配，文件可能损坏\n'); return 1; }
    if (flags.json) { process.stdout.write(JSON.stringify({ ok: true, path: path.resolve(dest), bytes: r.buf.length, sha256: digest, jobId: enq.jobId }, null, 2) + '\n'); return 0; }
    process.stdout.write('✓ 已保存 ' + path.resolve(dest) + '（' + r.buf.length + ' 字节，sha256 ' + digest.slice(0, 12) + '…）\n');
    return 0;
  }

  if (cmd === 'jobs') {
    const r = await apiRequest(cfg, 'GET', '/v1/jobs?limit=' + Number(flagVal(flags, 'limit', 10)));
    if (flags.json) { process.stdout.write(JSON.stringify(r, null, 2) + '\n'); return 0; }
    for (const j of r.jobs) {
      const icon = j.status === 'done' ? '✓' : j.status === 'failed' ? '✗' : j.status === 'canceled' ? '⊘' : '…';
      process.stdout.write(icon + ' ' + j.id + '  ' + j.tool.padEnd(7) + ' ' + String(j.durationMs == null ? '-' : j.durationMs).padStart(6) + 'ms  ' + j.preview + '\n');
    }
    return 0;
  }

  if (cmd === 'log') {
    const id = pos[1]; if (!id) { process.stderr.write('用法：agent-node log <jobId>\n'); return 2; }
    const r = await apiRequest(cfg, 'GET', '/v1/jobs/' + id + '/log');
    if (flags.json) { process.stdout.write(JSON.stringify(r, null, 2) + '\n'); return 0; }
    for (const l of r.log) process.stdout.write(l + '\n');
    return 0;
  }

  if (cmd === 'cancel') {
    const id = pos[1]; if (!id) { process.stderr.write('用法：agent-node cancel <jobId>\n'); return 2; }
    await apiRequest(cfg, 'POST', '/v1/jobs/cancel', { body: { jobId: id } });
    process.stdout.write('已请求取消 ' + id + '\n');
    return 0;
  }

  process.stderr.write('未知命令：' + cmd + '\n\n' + HELP);
  return 2;
}

main().then((code) => { process.exitCode = code; }).catch((e) => { process.stderr.write('✗ ' + (e && e.message || e) + '\n'); process.exitCode = 1; });
