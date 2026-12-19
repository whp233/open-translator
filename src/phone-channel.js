import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJson(req, maxBytes = 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error('请求体过大');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

function tokenEquals(a, b) {
  const ha = Buffer.from(String(a ?? ''), 'utf8');
  const hb = Buffer.from(String(b ?? ''), 'utf8');
  if (ha.length !== hb.length || ha.length === 0) return false;
  return timingSafeEqual(ha, hb);
}

/**
 * 临时配对/模型分发通道：只在用户点「连接手机」期间监听局域网，
 * 仅提供 4 个入口：POST /pair/claim、GET /models/manifest、GET /models/<name>、POST /pair/done。
 * 不暴露工程/OCR/翻译等任何主服务接口；配对完成或过期后自动关闭。
 */
export function createPairChannel({ pairing, models, preferredPort = 8766, onClosed = () => {} } = {}) {
  const MODEL_WINDOW_MS = 30 * 60 * 1000;
  let server = null;
  let port = 0;
  let timer = null;
  const waiters = [];
  const state = { active: false, modelToken: '', claimedAt: 0, done: false, closedReason: '' };

  function clearTimer() {
    if (timer) { clearTimeout(timer); timer = null; }
  }

  function arm(deadline) {
    clearTimer();
    const delay = Math.max(0, deadline - Date.now()) + 50;
    timer = setTimeout(() => { close('expired'); }, delay);
    timer.unref?.();
  }

  function settle() {
    state.modelToken = '';
    state.done = false;
    state.claimedAt = 0;
    onClosed(state.closedReason);
    const list = waiters.splice(0);
    list.forEach((fn) => fn());
  }

  function close(reason = 'closed') {
    clearTimer();
    if (!server) {
      if (state.active) { state.active = false; state.closedReason = reason; settle(); }
      return Promise.resolve();
    }
    const srv = server;
    server = null;
    state.active = false;
    state.closedReason = reason;
    return new Promise((resolve) => {
      srv.close(() => { settle(); resolve(); });
      srv.closeAllConnections?.();
    });
  }

  function waitForClose() {
    if (!state.active) return Promise.resolve();
    return new Promise((resolve) => waiters.push(resolve));
  }

  function authOk(req) {
    const provided = req.headers['x-model-token'];
    return Boolean(state.modelToken) && tokenEquals(provided, state.modelToken);
  }

  async function handle(req, res) {
    const url = new URL(req.url || '/', 'http://phone-channel');
    const path = url.pathname;
    const method = req.method || 'GET';
    try {
      if (method === 'GET' && path === '/pair/health') {
        return sendJson(res, 200, { ok: true, service: 'ot-pair' });
      }

      if (method === 'POST' && path === '/pair/claim') {
        const body = await readJson(req);
        if (!pairing.offerValid()) {
          return sendJson(res, 403, { error: '配对二维码已过期或已使用，请在电脑端重新生成' });
        }
        const offer = pairing.currentOffer();
        let node;
        try {
          node = pairing.claim(body.secret, body.node || {});
        } catch (err) {
          return sendJson(res, 403, { error: err.message || '配对失败' });
        }
        state.modelToken = randomBytes(16).toString('hex');
        state.claimedAt = Date.now();
        state.done = false;
        arm(state.claimedAt + MODEL_WINDOW_MS);
        const modelsList = await models.manifest();
        return sendJson(res, 200, {
          ok: true,
          serverName: offer?.serverName || '电脑',
          node,
          modelToken: state.modelToken,
          modelWindowMs: MODEL_WINDOW_MS,
          models: modelsList,
        });
      }

      if (path === '/models/manifest' || path.startsWith('/models/') || path === '/pair/done') {
        if (!authOk(req)) return sendJson(res, 401, { error: '模型令牌无效或尚未配对' });
      }

      if (method === 'GET' && path === '/models/manifest') {
        return sendJson(res, 200, { models: await models.manifest() });
      }

      if (method === 'GET' && path.startsWith('/models/')) {
        const name = decodeURIComponent(path.slice('/models/'.length));
        const found = models.resolve(name);
        if (!found) return sendJson(res, 404, { error: '未知模型' });
        if (!found.exists) return sendJson(res, 409, { error: `电脑端缺少模型 ${name}，请先在电脑端下载模型` });
        const st = statSync(found.path);
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': st.size,
          'Content-Disposition': `attachment; filename="${name}"`,
          'Cache-Control': 'no-store',
        });
        createReadStream(found.path).pipe(res);
        return;
      }

      if (method === 'POST' && path === '/pair/done') {
        state.done = true;
        sendJson(res, 200, { ok: true });
        const t = setTimeout(() => close('done'), 800);
        t.unref?.();
        return;
      }

      return sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      return sendJson(res, 500, { error: err.message || 'Internal Server Error' });
    }
  }

  function listenOn(p) {
    return new Promise((resolve, reject) => {
      const srv = createServer((req, res) => { handle(req, res); });
      srv.once('error', reject);
      srv.listen(p, '0.0.0.0', () => {
        srv.off('error', reject);
        resolve(srv);
      });
    });
  }

  async function start() {
    if (state.active && server) return port;
    state.active = true;
    state.closedReason = '';
    state.modelToken = '';
    state.done = false;
    state.claimedAt = 0;
    let srv;
    try {
      srv = await listenOn(Number(preferredPort) || 0);
    } catch (err) {
      if (err.code === 'EADDRINUSE' && preferredPort) {
        try { srv = await listenOn(0); } catch (err2) { state.active = false; throw err2; }
      } else {
        state.active = false;
        throw err;
      }
    }
    server = srv;
    port = srv.address().port;
    return port;
  }

  function info() {
    return {
      active: state.active,
      port: state.active ? port : 0,
      claimedAt: state.claimedAt,
      done: state.done,
      closedReason: state.closedReason,
      modelWindowMs: MODEL_WINDOW_MS,
    };
  }

  return { start, close, waitForClose, info, handle };
}
