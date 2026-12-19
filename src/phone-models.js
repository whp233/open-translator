import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const HF_BASE_DEFAULT = 'https://hf-mirror.com';

/** 手机节点所需模型清单（与 worker/download_models.py 保持同一来源与文件名） */
export const MODEL_SPECS = [
  {
    name: 'comictextdetector.pt.onnx',
    label: '气泡检测 CTD',
    approxMB: 90,
    path: 'mayocream/comic-text-detector-onnx/resolve/main/comic-text-detector.onnx',
  },
  {
    name: 'lama_large_512px.onnx',
    label: '修图 LaMa',
    approxMB: 200,
    path: 'Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx',
  },
];

/**
 * 电脑端模型库：列出 worker/models 里的 ONNX（大小、sha256），
 * 缺失时可从 hf-mirror 流式下载；供配对通道把模型分发给手机。
 */
export function createModelLibrary({ modelsDir, hfBase = process.env.HF_ENDPOINT || HF_BASE_DEFAULT, fetchImpl = fetch } = {}) {
  const shaCache = new Map(); // name -> { key, sha256 }
  const jobs = new Map(); // name -> { state, received, total, error }
  const base = String(hfBase || HF_BASE_DEFAULT).replace(/\/$/, '');

  function filePathOf(name) {
    return join(modelsDir, name);
  }

  async function hashOf(name) {
    const fp = filePathOf(name);
    if (!existsSync(fp)) return null;
    const st = statSync(fp);
    const key = `${st.size}:${st.mtimeMs}`;
    const hit = shaCache.get(name);
    if (hit && hit.key === key) return hit.sha256;
    const hash = createHash('sha256');
    await new Promise((resolve, reject) => {
      const rs = createReadStream(fp);
      rs.on('data', (chunk) => hash.update(chunk));
      rs.on('error', reject);
      rs.on('end', resolve);
    });
    const sha256 = hash.digest('hex');
    shaCache.set(name, { key, sha256 });
    return sha256;
  }

  async function describe(spec) {
    const fp = filePathOf(spec.name);
    const exists = existsSync(fp);
    const st = exists ? statSync(fp) : null;
    const job = jobs.get(spec.name);
    return {
      name: spec.name,
      label: spec.label,
      approxMB: spec.approxMB,
      exists: Boolean(exists && st && st.isFile()),
      size: st ? st.size : 0,
      sha256: exists ? await hashOf(spec.name) : null,
      url: `${base}/${spec.path}`,
      downloading: job?.state === 'downloading',
      received: job?.state === 'downloading' ? job.received : 0,
      total: job?.state === 'downloading' ? job.total : 0,
      error: job?.state === 'error' ? job.error : null,
    };
  }

  async function manifest() {
    return Promise.all(MODEL_SPECS.map((spec) => describe(spec)));
  }

  /** 解析模型文件（只允许清单内的名字；防路径穿越） */
  function resolve(name) {
    const spec = MODEL_SPECS.find((s) => s.name === name);
    if (!spec) return null;
    const fp = filePathOf(spec.name);
    if (!existsSync(fp)) return { spec, path: fp, exists: false, size: 0 };
    const st = statSync(fp);
    return { spec, path: fp, exists: true, size: st.size };
  }

  function startDownload(name) {
    const spec = MODEL_SPECS.find((s) => s.name === name);
    if (!spec) return;
    if (existsSync(filePathOf(name))) return;
    if (jobs.get(name)?.state === 'downloading') return;
    mkdirSync(modelsDir, { recursive: true });
    const job = { state: 'downloading', received: 0, total: 0, error: null };
    jobs.set(name, job);
    const url = `${base}/${spec.path}`;
    const tmp = filePathOf(name) + '.part';
    (async () => {
      try {
        const res = await fetchImpl(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, redirect: 'follow' });
        if (!res.ok || !res.body) throw new Error(`下载失败 HTTP ${res.status}`);
        job.total = Number(res.headers.get('content-length')) || 0;
        const counter = new Transform({
          transform(chunk, _enc, cb) {
            job.received += chunk.length;
            cb(null, chunk);
          },
        });
        await pipeline(Readable.fromWeb(res.body), counter, createWriteStream(tmp));
        renameSync(tmp, filePathOf(name));
        jobs.set(name, { state: 'done', received: job.received, total: job.total || job.received, error: null });
      } catch (err) {
        try { if (existsSync(tmp)) unlinkSync(tmp); } catch { /* ignore */ }
        jobs.set(name, { state: 'error', received: job.received, total: job.total, error: err.message || String(err) });
      }
    })();
  }

  /** 开始下载缺失模型（后台进行，进度通过 manifest 查询）；names 为空则检查全部 */
  async function ensure(names = null) {
    const targets = Array.isArray(names) && names.length ? names : MODEL_SPECS.map((s) => s.name);
    for (const name of targets) startDownload(name);
    return manifest();
  }

  return { manifest, resolve, ensure, list: () => MODEL_SPECS.map(({ name, label, approxMB }) => ({ name, label, approxMB })), modelsDir };
}
