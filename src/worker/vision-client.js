const DEFAULT_WORKER_URL = 'http://127.0.0.1:8765';

function normalizeUrl(url) {
  return String(url || DEFAULT_WORKER_URL).trim().replace(/\/$/, '');
}

async function callWorker(workerUrl, path, { method = 'GET', body = null, timeoutMs = 120000 } = {}) {
  const endpoint = `${normalizeUrl(workerUrl)}${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(endpoint, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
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
    return data;
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error(`连接视觉节点超时 (${endpoint})`);
    }
    throw new Error(`无法连接本地视觉节点 (${endpoint}): ${err.message}`);
  } finally {
    clearTimeout(timer);
  }
}

export async function checkWorkerHealth(workerUrl) {
  return callWorker(workerUrl, '/health', { method: 'GET', timeoutMs: 5000 });
}

export async function detectWithWorker({
  workerUrl,
  imageBase64,
  confThreshold = 0.38,
  maskDilate = 3,
  denoiseScreentone = false,
}) {
  return callWorker(workerUrl, '/detect', {
    method: 'POST',
    body: { imageBase64, confThreshold, maskDilate, denoiseScreentone },
    timeoutMs: 90000,
  });
}

export async function inpaintWithWorker({
  workerUrl,
  imageBase64,
  maskBase64 = '',
  boxes = [],
  padPx = 96,
  dilatePx = 2,
}) {
  return callWorker(workerUrl, '/inpaint', {
    method: 'POST',
    body: { imageBase64, maskBase64, boxes, padPx, dilatePx },
    timeoutMs: 180000,
  });
}
