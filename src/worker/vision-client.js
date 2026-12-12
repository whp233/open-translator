const DEFAULT_WORKER_URL = 'http://127.0.0.1:8765';

function normalizeUrl(url) {
  return String(url || DEFAULT_WORKER_URL).trim().replace(/\/$/, '');
}

async function callWorker(workerUrl, path, { method = 'GET', body = null, workerToken = '', timeoutMs = 120000 } = {}) {
  const endpoint = `${normalizeUrl(workerUrl)}${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const t0 = Date.now();

  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  const token = String(workerToken || '').trim();
  if (token) headers['X-Worker-Token'] = token;

  try {
    const res = await fetch(endpoint, {
      method,
      headers: Object.keys(headers).length ? headers : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`视觉节点返回非 JSON (HTTP ${res.status}): ${text.slice(0, 200)}`);
    }
    if (!res.ok || data.error) {
      throw new Error(data.error || `视觉节点错误 (HTTP ${res.status})`);
    }
    return { ...data, roundTripMs: Date.now() - t0 };
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error(`连接视觉节点超时 (${endpoint})`);
    }
    throw new Error(`无法连接视觉节点 (${endpoint}): ${err.message}`);
  } finally {
    clearTimeout(timer);
  }
}

export async function checkWorkerHealth(workerUrl, workerToken = '', timeoutMs = 5000) {
  return callWorker(workerUrl, '/health', { method: 'GET', workerToken, timeoutMs });
}

export async function detectWithWorker({
  workerUrl,
  workerToken = '',
  imageBase64,
  confThreshold = 0.38,
  maskDilate = 3,
  denoiseScreentone = false,
  timeoutMs = 90000,
}) {
  return callWorker(workerUrl, '/detect', {
    method: 'POST',
    workerToken,
    body: { imageBase64, confThreshold, maskDilate, denoiseScreentone },
    timeoutMs,
  });
}

export async function inpaintWithWorker({
  workerUrl,
  workerToken = '',
  imageBase64,
  maskBase64 = '',
  boxes = [],
  padPx = 96,
  dilatePx = 2,
  timeoutMs = 180000,
}) {
  return callWorker(workerUrl, '/inpaint', {
    method: 'POST',
    workerToken,
    body: { imageBase64, maskBase64, boxes, padPx, dilatePx },
    timeoutMs,
  });
}

export async function cropWithWorker({
  workerUrl,
  workerToken = '',
  imageBase64,
  boxes = [],
  padRatio = 0.05,
  timeoutMs = 60000,
}) {
  return callWorker(workerUrl, '/crops', {
    method: 'POST',
    workerToken,
    body: { imageBase64, boxes, padRatio },
    timeoutMs,
  });
}
