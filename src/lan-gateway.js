import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * 局域网配对网关：独立 HTTP 服务，绑 0.0.0.0 的独立端口（默认 3211）。
 * 只对手机暴露三件事，绝不转发主服务任何工程/设置能力：
 * - POST /pair/claim      扫码配对 + 节点注册（凭二维码里的 secret）
 * - GET  /models/manifest 模型清单（凭配对时下发的 X-LAN-Token）
 * - GET  /models/<name>   模型文件流式下载（凭 X-LAN-Token，文件名白名单校验）
 */
export function createLanGateway({ manager, modelsDir, manifestLoader }) {
  function send(res, status, data) {
    const body = JSON.stringify(data);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    });
    res.end(body);
  }

  function readJson(req, maxBytes = 256 * 1024) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          reject(new Error('请求体过大'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        try {
          resolve(raw ? JSON.parse(raw) : {});
        } catch (err) {
          reject(new Error(`JSON 解析失败: ${err.message}`));
        }
      });
      req.on('error', reject);
    });
  }

  return createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'lan'}`);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    try {
      // 手机扫码后的注册入口：无 Token，凭二维码 secret（10 分钟一次性邀请）
      if (req.method === 'POST' && path === '/pair/claim') {
        const body = await readJson(req);
        const result = manager.claim(body.secret, body.node || {});
        return send(res, 200, result);
      }

      const auth = manager.nodeByLanToken(req.headers['x-lan-token'] || url.searchParams.get('token'));
      if (!auth) {
        return send(res, 401, { error: '未授权：需要配对时下发的局域网令牌 (X-LAN-Token)' });
      }

      if (req.method === 'GET' && path === '/models/manifest') {
        const models = await manifestLoader();
        return send(res, 200, { models });
      }

      const mMatch = path.match(/^\/models\/([^/]+)$/);
      if (req.method === 'GET' && mMatch) {
        const name = decodeURIComponent(mMatch[1]);
        const manifest = await manifestLoader();
        // 白名单：只允许清单里登记过的模型文件，杜绝路径穿越
        const entry = manifest.find((m) => m.name === name);
        if (!entry) return send(res, 404, { error: `模型不存在: ${name}` });
        const filePath = join(modelsDir, name);
        let st;
        try {
          st = await stat(filePath);
        } catch {
          return send(res, 404, { error: `模型文件缺失: ${name}` });
        }
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': st.size,
          'X-Sha256': entry.sha256,
          'X-Model-Size': String(st.size),
          'Cache-Control': 'no-store',
        });
        const stream = createReadStream(filePath);
        res.on('close', () => stream.destroy());
        stream.on('error', () => res.destroy());
        return stream.pipe(res);
      }

      return send(res, 404, { error: 'Not Found' });
    } catch (err) {
      return send(res, 400, { error: err.message || 'Bad Request' });
    }
  });
}
