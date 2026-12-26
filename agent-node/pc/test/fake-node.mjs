#!/usr/bin/env node
// 假手机节点：按 agent-node v1 协议「反连」电脑 broker，用于 PC 侧端到端测试。
// 真实手机端见 agent-node/app（Kotlin）。这里用本机 /bin/sh 代替手机工具执行。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

export function startFakeNode({ port, token, nodeId = 'fake-phone-1', workspace, onJob }) {
  const base = 'http://127.0.0.1:' + port;
  const H = { 'x-node-token': token };
  const HJ = { ...H, 'content-type': 'application/json' };
  fs.mkdirSync(workspace, { recursive: true });
  let stopped = false;
  let abort = new AbortController();

  async function jpost(p, body) {
    const r = await fetch(base + p, { method: 'POST', headers: HJ, body: JSON.stringify(body), signal: abort.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + p + ' ' + (await r.text()).slice(0, 200));
    return r.json();
  }

  function abs(rel) {
    const p = path.resolve(workspace, rel || '.');
    if (!p.startsWith(path.resolve(workspace))) throw new Error('path escapes workspace');
    return p;
  }

  async function run(job) {
    const t0 = Date.now();
    const { id, tool, args = {}, timeoutSec = 60 } = job;
    if (onJob) onJob(job);
    await jpost('/v1/event', { jobId: id, type: 'start', data: tool });
    const result = { jobId: id, ok: true, exitCode: 0, stdout: '', stderr: '', error: null, artifacts: [], durationMs: 0 };
    try {
      if (tool === 'sh') {
        const cwd = abs(args.cwd || '.');
        const p = spawn('/bin/sh', ['-c', args.cmd || ''], { cwd, env: { ...process.env, HOME: workspace } });
        let out = ''; let err = ''; let last = 0; let canceled = false;
        const onData = (chunk, kind) => {
          const s = chunk.toString('utf8');
          if (kind === 'out') out += s; else err += s;
          if (out.length < 200000) {
            const now = Date.now();
            if (now - last > 80) { last = now; jpost('/v1/event', { jobId: id, type: kind === 'out' ? 'stdout' : 'stderr', data: s }).catch(() => {}); }
          }
        };
        p.stdout.on('data', (c) => onData(c, 'out'));
        p.stderr.on('data', (c) => onData(c, 'err'));
        const killAt = setTimeout(() => { canceled = true; p.kill('SIGKILL'); }, (timeoutSec + 0.5) * 1000);
        const cancelTimer = setInterval(async () => {
          try { const r = await (await fetch(base + '/v1/job-cancel?jobId=' + id, { headers: H, signal: abort.signal })).json(); if (r.cancel) { canceled = true; p.kill('SIGKILL'); } } catch { /* ignore */ }
        }, 300);
        const code = await new Promise((res) => p.on('close', (c, sig) => res(c == null ? (sig ? 137 : 1) : c)));
        clearTimeout(killAt); clearInterval(cancelTimer);
        result.exitCode = code; result.stdout = out; result.stderr = err;
        result.ok = code === 0;
        if (canceled && code !== 0) { result.ok = false; result.error = 'canceled'; }
      } else if (tool === 'sysinfo') {
        result.stdout = JSON.stringify({ device: 'Fake Phone', android: '16', cores: 8, memMb: 12288, uptimeMs: 1000 }, null, 2);
      } else if (tool === 'bench') {
        result.stdout = JSON.stringify({ sha256Mbps: 800, loopMops: 900, seconds: Number(args.seconds || 2) }, null, 2);
      } else if (tool === 'js') {
        result.stdout = JSON.stringify({ result: 'fake-js-ok' });
      } else if (tool === 'fetch') {
        result.stdout = JSON.stringify({ status: 200, bytes: 5, body: 'hello' });
      } else if (tool === 'put') {
        const r = await fetch(base + '/v1/blob?id=' + encodeURIComponent(args.blobId), { headers: H, signal: abort.signal });
        if (!r.ok) throw new Error('blob download ' + r.status);
        const buf = Buffer.from(await r.arrayBuffer());
        const dest = abs(args.dest || 'upload.bin');
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, buf);
        result.stdout = JSON.stringify({ path: args.dest, bytes: buf.length, sha256: sha256(buf) });
      } else if (tool === 'get') {
        const file = abs(args.path || '');
        if (!fs.existsSync(file)) throw new Error('file not found: ' + args.path);
        const buf = fs.readFileSync(file);
        const name = path.basename(file);
        const up = await fetch(base + '/v1/artifact?jobId=' + encodeURIComponent(id) + '&name=' + encodeURIComponent(name), { method: 'PUT', headers: { ...H, 'content-type': 'application/octet-stream' }, body: buf, signal: abort.signal });
        if (!up.ok) throw new Error('artifact upload ' + up.status);
        const meta = { name, size: buf.length, sha256: sha256(buf) };
        result.artifacts = [meta];
        result.stdout = JSON.stringify(meta);
      } else {
        result.ok = false; result.exitCode = 127; result.error = 'unknown tool: ' + tool;
      }
    } catch (e) {
      result.ok = false; result.exitCode = result.exitCode || 1; result.error = result.error || String(e && e.message || e);
    }
    result.durationMs = Date.now() - t0;
    await jpost('/v1/result', result).catch(() => {});
  }

  (async () => {
    let backoff = 300;
    while (!stopped) {
      try {
        await jpost('/v1/hello', { nodeId, info: { device: 'Fake Phone', android: '16', cores: 8, memMb: 12288, appVersion: '0.1.0', caps: ['sh', 'sysinfo', 'bench', 'js', 'fetch', 'put', 'get'], battery: 88, charging: true, tempC: 33.5 } });
        while (!stopped) {
          const r = await fetch(base + '/v1/poll?nodeId=' + nodeId + '&wait=4', { headers: H, signal: abort.signal });
          if (!r.ok) throw new Error('poll HTTP ' + r.status);
          const d = await r.json();
          backoff = 300;
          if (d.job) await run(d.job);
        }
      } catch (e) {
        if (stopped) break;
        await new Promise((r) => setTimeout(r, backoff));
        backoff = Math.min(backoff * 2, 2000);
      }
    }
  })();

  return {
    nodeId,
    stop() { stopped = true; abort.abort(); },
  };
}
