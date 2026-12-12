import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readdir, stat as fsStat } from 'node:fs/promises';
import { existsSync, readFileSync, createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeOcr } from './ocr/provider.js';
import { guessMimeType, runDeepSeekOcr, ocrSingleImage } from './ocr/deepseek-ocr.js';
import { parseCollageOcrText } from './ocr/collage.js';
import { translateMangaBoxes, extractWorkGlossary, listAvailableModels } from './translate/deepseek-chat.js';
import { networkInterfaces } from 'node:os';
import { checkWorkerHealth, cropWithWorker, detectWithWorker, inpaintWithWorker } from './worker/vision-client.js';
import { createWorkerScheduler } from './worker/scheduler.js';
import { ProjectStore } from './storage/project-store.js';
import { createPairingManager, renderQrSvg } from './pairing.js';
import { createLanGateway } from './lan-gateway.js';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const ROOT_DIR = resolve(__dirname, '..');
const WEB_DIR = join(ROOT_DIR, 'web');

function loadDotEnv(envPath) {
  if (!existsSync(envPath)) return;
  const lines = readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

loadDotEnv(join(ROOT_DIR, '.env'));

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

// 单张裁切图的两路识别结果怎么选：越完整、越不碎、越少重复行越好。
// 用于「窄高/宽扁泡」的并行双读择优（延迟按快的一路算，精度取更高的那路）。
function scoreOcrText(text) {
  const t = String(text || '').trim();
  const lines = t.split('\n').map((s) => s.trim()).filter(Boolean);
  if (!lines.length) return { total: 0, len: 0, frag: 1, repeat: 0, lines: 0 };
  const shortLines = lines.filter((s) => [...s].length <= 2).length;
  const frag = shortLines / lines.length;
  const repeat = 1 - new Set(lines).size / lines.length;
  const len = [...t].length;
  const total = len * (1 - frag * 0.8) * (1 - repeat * 0.7);
  return { total: Number(total.toFixed(2)), len, frag: Number(frag.toFixed(2)), repeat: Number(repeat.toFixed(2)), lines: lines.length };
}

function looksFragmented(t) {
  const lns = String(t || '').split('\n').map((s) => s.trim()).filter(Boolean);
  if (lns.length < 4) return false;
  return lns.filter((s) => [...s].length <= 2).length / lns.length >= 0.4;
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 60 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error('请求体过大，超过 60MB 上限');
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

export function createAppServer({ projectsDir = join(ROOT_DIR, 'projects'), pairingManager, schedulerOptions = {} } = {}) {
  const store = new ProjectStore(projectsDir);

  // 手机节点配对：注册表持久化到 data/，独立局域网网关按需拉起（0.0.0.0:3211+）
  const pairing = pairingManager || createPairingManager({ dataFile: join(ROOT_DIR, 'data', 'pairing-nodes.json') });
  // 算力调度：队列 / 故障转移 / 按实测耗时选路 / 指标落盘（node 侧唯一入口）
  const scheduler = createWorkerScheduler({
    pairing,
    projectsDir,
    statsFile: join(ROOT_DIR, 'data', 'worker-stats.json'),
    ...schedulerOptions,
  });
  const MODELS_DIR = join(ROOT_DIR, 'worker', 'models');
  const manifestCache = new Map();

  async function sha256File(filePath) {
    const h = createHash('sha256');
    for await (const chunk of createReadStream(filePath)) h.update(chunk);
    return h.digest('hex');
  }

  async function modelsManifest() {
    let names = [];
    try {
      names = (await readdir(MODELS_DIR)).filter((n) => n.endsWith('.onnx'));
    } catch {
      return [];
    }
    const out = [];
    for (const name of names) {
      const st = await fsStat(join(MODELS_DIR, name));
      let cached = manifestCache.get(name);
      if (!cached || cached.mtimeMs !== st.mtimeMs || cached.size !== st.size) {
        cached = {
          mtimeMs: st.mtimeMs,
          size: st.size,
          entry: {
            name,
            size: st.size,
            sha256: await sha256File(join(MODELS_DIR, name)),
            url: `models/${name}`,
          },
        };
        manifestCache.set(name, cached);
      }
      out.push(cached.entry);
    }
    return out;
  }

  let lanServer = null;
  let lanPort = 0;

  async function ensureLanListener() {
    if (lanServer?.listening) return lanPort;
    const basePort = Number(process.env.OT_LAN_PORT || 3211);
    for (let port = basePort; port < basePort + 10; port++) {
      const srv = createLanGateway({ manager: pairing, modelsDir: MODELS_DIR, manifestLoader: modelsManifest });
      const ok = await new Promise((resolve) => {
        srv.once('error', () => resolve(false));
        srv.listen(port, '0.0.0.0', () => resolve(true));
      });
      if (ok) {
        lanServer = srv;
        lanPort = port;
        console.log(`Open Translator 手机配对通道: http://0.0.0.0:${port} （仅配对/模型下载，不含工程数据）`);
        return port;
      }
    }
    throw new Error(`${basePort}-${basePort + 9} 端口均被占用，无法开启手机配对通道`);
  }

  function isLoopback(remote) {
    const r = String(remote || '');
    return r === '127.0.0.1' || r === '::1' || r === '::ffff:127.0.0.1';
  }

  const httpServer = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      const path = url.pathname;
      const method = req.method || 'GET';

      // 1. 健康检查
      if (method === 'GET' && path === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          hasEnvKey: Boolean(process.env.DEEPSEEK_API_KEY),
          defaultBaseUrl: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com',
          defaultChatModel: process.env.DEEPSEEK_CHAT_MODEL || 'deepseek-chat',
          defaultWorkerUrl: process.env.WORKER_URL || 'http://127.0.0.1:8765',
        });
      }

      // 2. 手机视觉算力节点代理：健康检查 / CTD 检测 / LaMa 局部修补
      if (method === 'GET' && path === '/api/worker/health') {
        const workerUrl = url.searchParams.get('url') || process.env.WORKER_URL || 'http://127.0.0.1:8765';
        const workerToken = req.headers['x-worker-token'] || url.searchParams.get('token') || process.env.WORKER_TOKEN || '';
        const info = await checkWorkerHealth(workerUrl, String(workerToken));
        return sendJson(res, 200, info);
      }

      if (method === 'POST' && path === '/api/worker/detect') {
        const body = await readJsonBody(req);
        const preferUrl = body.workerUrl || '';
        const preferToken = body.workerToken || req.headers['x-worker-token'] || '';
        const project = await store.getProject(body.projectId);
        const page = project.pages.find((p) => p.id === body.pageId);
        if (!page) return sendJson(res, 404, { error: '页面不存在' });

        const imgBuf = await store.readProjectFile(body.projectId, 'raw', page.rawFile);
        const mime = guessMimeType(page.rawFile);
        const imageBase64 = `data:${mime};base64,${imgBuf.toString('base64')}`;

        // 主节点失败会自动换节点重跑（其他手机节点 → 本机 PC），不再让前端干等报错。
        const { result: detected, meta } = await scheduler.run({
          task: 'detect',
          projectId: body.projectId,
          pageId: page.id,
          preferUrl,
          preferToken,
          bytes: imgBuf.length,
          exec: (cand) => detectWithWorker({
            workerUrl: cand.url,
            workerToken: cand.token,
            imageBase64,
            confThreshold: body.confThreshold ?? 0.38,
            maskDilate: body.maskDilate ?? 3,
            denoiseScreentone: body.denoiseScreentone ?? false,
          }),
        });

        let maskFile = page.maskFile;
        if (detected.maskDataUrl) {
          const savedMask = await store.saveLayerPng(body.projectId, page.id, 'mask', detected.maskDataUrl);
          maskFile = savedMask.maskFile;
        }
        const savedProj = await store.updateProject(body.projectId, (proj) => {
          const p = proj.pages.find((item) => item.id === body.pageId);
          if (p) {
            p.boxes = detected.boxes || [];
            if (maskFile) p.maskFile = maskFile;
          }
        });
        const updatedPage = savedProj.pages.find((item) => item.id === body.pageId);
        return sendJson(res, 200, {
          ...detected,
          page: updatedPage,
          servedBy: meta.servedBy,
          failover: meta.attempts,
          queueMs: meta.queueMs,
          computeMs: meta.computeMs,
        });
      }

      if (method === 'POST' && path === '/api/worker/inpaint') {
        const body = await readJsonBody(req);
        const preferUrl = body.workerUrl || '';
        const preferToken = body.workerToken || req.headers['x-worker-token'] || '';
        const project = await store.getProject(body.projectId);
        const page = project.pages.find((p) => p.id === body.pageId);
        if (!page) return sendJson(res, 404, { error: '页面不存在' });

        const imgBuf = await store.readProjectFile(body.projectId, 'raw', page.rawFile);
        const mime = guessMimeType(page.rawFile);
        const imageBase64 = `data:${mime};base64,${imgBuf.toString('base64')}`;

        let maskBase64 = '';
        if (page.maskFile) {
          try {
            const maskBuf = await store.readProjectFile(body.projectId, 'mask', page.maskFile);
            maskBase64 = `data:image/png;base64,${maskBuf.toString('base64')}`;
          } catch {
            maskBase64 = '';
          }
        }

        const allBoxes = Array.isArray(body.boxes) ? body.boxes : (page.boxes || []);
        const targetIds = Array.isArray(body.targetIds) && body.targetIds.length ? new Set(body.targetIds.map(String)) : null;
        const boxesToInpaint = targetIds ? allBoxes.filter((b) => targetIds.has(String(b.id))) : allBoxes;

        const { result, meta } = await scheduler.run({
          task: 'inpaint',
          projectId: body.projectId,
          pageId: page.id,
          preferUrl,
          preferToken,
          bytes: imgBuf.length,
          exec: (cand) => inpaintWithWorker({
            workerUrl: cand.url,
            workerToken: cand.token,
            imageBase64,
            maskBase64,
            boxes: boxesToInpaint,
            padPx: body.padPx ?? 96,
            dilatePx: body.dilatePx ?? 2,
          }),
        });
        const served = { servedBy: meta.servedBy, failover: meta.attempts, queueMs: meta.queueMs, computeMs: meta.computeMs };

        // 局部单框修补时把补丁直接返回给前端叠加到现有 autoCanvas，避免覆盖整页已有修补
        if (targetIds) {
          return sendJson(res, 200, { ...result, ...served, partial: true });
        }

        const savedAuto = await store.saveLayerPng(body.projectId, page.id, 'auto', result.inpaintDataUrl);
        return sendJson(res, 200, { ...result, ...served, autoInpaintFile: savedAuto.autoInpaintFile });
      }

      // 2b. 手机节点扫码配对（仅本机浏览器；手机侧走独立局域网网关 /pair/claim）
      if (method === 'GET' && path === '/api/pair/offer') {
        if (!isLoopback(req.socket.remoteAddress)) {
          return sendJson(res, 403, { error: '配对二维码仅允许本机浏览器生成' });
        }
        let port;
        try {
          port = await ensureLanListener();
        } catch (err) {
          return sendJson(res, 500, { error: err.message });
        }
        const offer = pairing.createOffer({ port });
        const noLan = offer.ips.length === 0;
        return sendJson(res, 200, {
          ok: true,
          ips: offer.ips,
          port,
          serverName: offer.serverName,
          expiresAt: offer.expiresAt,
          noLan,
          hint: noLan ? '未检测到局域网 IPv4：请确认电脑已连 Wi-Fi/网线后重试' : '',
          qrSvg: renderQrSvg(offer.qrPayload),
        });
      }

      // 2c. 已配对手机节点列表（服务端实时探活合并 /health；token 仅回给本机前端用于一键填入）
      if (method === 'GET' && path === '/api/nodes') {
        if (!isLoopback(req.socket.remoteAddress)) {
          return sendJson(res, 403, { error: '仅允许本机访问节点列表' });
        }
        const nodes = await Promise.all(pairing.listNodes().map(async (n) => {
          const base = {
            id: n.id,
            ip: n.ip,
            port: n.port,
            device: n.device,
            version: n.version,
            caps: n.caps,
            pairedAt: n.pairedAt,
            token: n.token,
            workerUrl: `http://${n.ip}:${n.port}`,
          };
          try {
            const info = await checkWorkerHealth(base.workerUrl, n.token, 2500);
            return {
              ...base,
              online: true,
              authOk: info.authOk !== false,
              platform: info.platform,
              machine: info.machine,
              models: info.models,
              lowMemMode: info.lowMemMode,
              roundTripMs: info.roundTripMs,
            };
          } catch {
            return { ...base, online: false };
          }
        }));
        return sendJson(res, 200, { nodes });
      }

      // 2c-2. 算力调度视图：候选排序 + 实测耗时（节点面板 / 设置页共用，仅本机）
      if (method === 'GET' && (path === '/api/worker/plan' || path === '/api/worker/stats')) {
        if (!isLoopback(req.socket.remoteAddress)) {
          return sendJson(res, 403, { error: '仅允许本机查看算力调度状态' });
        }
        const task = String(url.searchParams.get('task') || 'detect');
        const prefer = url.searchParams.get('prefer') || '';
        return sendJson(res, 200, {
          task,
          plan: await scheduler.scoreboard(task, { preferUrl: prefer }),
          stats: scheduler.snapshot(),
        });
      }

      const nodeDelMatch = path.match(/^\/api\/nodes\/([^/]+)$/);
      if (nodeDelMatch && method === 'DELETE') {
        if (!isLoopback(req.socket.remoteAddress)) {
          return sendJson(res, 403, { error: '仅允许本机移除节点' });
        }
        const ok = pairing.removeNode(decodeURIComponent(nodeDelMatch[1]));
        return sendJson(res, ok ? 200 : 404, { ok });
      }

      // 3. 工程列表 / 创建
      if (method === 'GET' && path === '/api/projects') {
        const projects = await store.listProjects();
        return sendJson(res, 200, { projects });
      }
      if (method === 'POST' && path === '/api/projects') {
        const body = await readJsonBody(req);
        const project = await store.createProject(body.name);
        return sendJson(res, 201, { project });
      }

      // 4. 单个工程读取、保存、重命名、删除
      const projMatch = path.match(/^\/api\/projects\/([^/]+)$/);
      if (projMatch) {
        const projectId = decodeURIComponent(projMatch[1]);
        if (method === 'GET') {
          const project = await store.getProject(projectId);
          return sendJson(res, 200, { project });
        }
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          const saved = await store.saveProject({ ...body, id: projectId });
          return sendJson(res, 200, { project: saved });
        }
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          const saved = await store.renameProject(projectId, body.name);
          return sendJson(res, 200, { project: saved });
        }
        if (method === 'DELETE') {
          const deleted = await store.deleteProject(projectId);
          return sendJson(res, 200, deleted);
        }
      }

      // 5. 上传页面图源 / 页面排序 / 删除页面
      const pagesOrderMatch = path.match(/^\/api\/projects\/([^/]+)\/pages\/order$/);
      if (pagesOrderMatch && method === 'PUT') {
        const projectId = decodeURIComponent(pagesOrderMatch[1]);
        const body = await readJsonBody(req);
        const project = await store.reorderPages(projectId, body.pageIds || []);
        return sendJson(res, 200, { project });
      }

      const pagesMatch = path.match(/^\/api\/projects\/([^/]+)\/pages$/);
      if (pagesMatch && method === 'POST') {
        const projectId = decodeURIComponent(pagesMatch[1]);
        const body = await readJsonBody(req);
        const page = await store.addPageFromDataUrl(projectId, body);
        return sendJson(res, 201, { page });
      }

      const pageItemMatch = path.match(/^\/api\/projects\/([^/]+)\/pages\/([^/]+)$/);
      if (pageItemMatch && method === 'DELETE') {
        const projectId = decodeURIComponent(pageItemMatch[1]);
        const pageId = decodeURIComponent(pageItemMatch[2]);
        const result = await store.deletePage(projectId, pageId);
        return sendJson(res, 200, result);
      }

      // 6. 保存图层 PNG（manual paint / auto inpaint / mask）
      const layerMatch = path.match(/^\/api\/projects\/([^/]+)\/pages\/([^/]+)\/(paint|auto-inpaint|mask)$/);
      if (layerMatch && method === 'PUT') {
        const projectId = decodeURIComponent(layerMatch[1]);
        const pageId = decodeURIComponent(layerMatch[2]);
        const layerType = layerMatch[3] === 'auto-inpaint' ? 'auto' : layerMatch[3];
        const body = await readJsonBody(req);
        const result = await store.saveLayerPng(projectId, pageId, layerType, body.dataUrl);
        return sendJson(res, 200, result);
      }

      // 6b. 重置页面（撤回本页全部工作：清空切框/译文/修补层，图层文件归档到 .trash/）
      const resetMatch = path.match(/^\/api\/projects\/([^/]+)\/pages\/([^/]+)\/reset$/);
      if (resetMatch && method === 'POST') {
        const projectId = decodeURIComponent(resetMatch[1]);
        const pageId = decodeURIComponent(resetMatch[2]);
        const { page, archived } = await store.resetPage(projectId, pageId);
        return sendJson(res, 200, { page, archived });
      }

      // 7. 访问工程内图片文件
      const fileMatch = path.match(/^\/api\/projects\/([^/]+)\/files\/(raw|auto|paint|mask)\/([^/]+)$/);
      if (fileMatch && method === 'GET') {
        const projectId = decodeURIComponent(fileMatch[1]);
        const folder = fileMatch[2];
        const filename = decodeURIComponent(fileMatch[3]);
        const buf = await store.readProjectFile(projectId, folder, filename);
        res.writeHead(200, {
          'Content-Type': guessMimeType(filename),
          'Cache-Control': 'no-cache',
        });
        return res.end(buf);
      }

      // 8. 整页云端 OCR（保留兼容）
      if (method === 'POST' && path === '/api/ocr') {
        const body = await readJsonBody(req);
        const apiKey = req.headers['x-deepseek-key'] || process.env.DEEPSEEK_API_KEY || '';
        const baseUrl = body.baseUrl || process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
        const project = await store.getProject(body.projectId);
        const page = project.pages.find((p) => p.id === body.pageId);
        if (!page) return sendJson(res, 404, { error: '页面不存在' });

        const imgBuffer = await store.readProjectFile(body.projectId, 'raw', page.rawFile);
        const ocrResult = await executeOcr(body.provider || 'deepseek', {
          buffer: imgBuffer,
          filename: page.originalFilename || page.rawFile,
          apiKey,
          baseUrl,
          purpose: body.purpose || 'rich_layout_recognition',
          imgWidth: page.width || 0,
          imgHeight: page.height || 0,
        });

        page.ocrRawText = ocrResult.rawText;
        page.boxes = ocrResult.boxes;
        await store.saveProject(project);
        return sendJson(res, 200, { ...ocrResult, page });
      }

      // 9. 编号气泡拼图 OCR（根治整页单框退化与复读循环）
      if (method === 'POST' && path === '/api/ocr-collage') {
        const body = await readJsonBody(req);
        const apiKey = req.headers['x-deepseek-key'] || process.env.DEEPSEEK_API_KEY || '';
        const baseUrl = body.baseUrl || process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
        const match = String(body.collageDataUrl || '').match(/^data:image\/png;base64,(.+)$/);
        if (!match) return sendJson(res, 400, { error: '拼图必须为 PNG Data URL' });

        const buffer = Buffer.from(match[1], 'base64');
        const ocrRes = await runDeepSeekOcr({
          buffer,
          filename: 'bubbles_collage.png',
          apiKey,
          baseUrl,
          purpose: 'text_recognition',
        });

        const mapped = parseCollageOcrText(ocrRes.rawText, body.boxIds || []);
        return sendJson(res, 200, {
          rawText: ocrRes.rawText,
          items: mapped,
          usage: ocrRes.usage,
        });
      }

      // 9b. 逐泡 OCR（支持客户端最新 boxes 同步 + 指定 boxIds 单框重识，归属零歧义）
      if (method === 'POST' && path === '/api/ocr-bubbles') {
        const body = await readJsonBody(req);
        const apiKey = req.headers['x-deepseek-key'] || process.env.DEEPSEEK_API_KEY || '';
        const baseUrl = body.baseUrl || process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
        // crops 默认钉死 PC 本机 worker：手机 0.3.0 的 Kotlin /crops 未校准，换节点等于换输入图，
        // 实测会直接拉低 OCR 精度。只有 OT_CROPS_ROUTE=auto 时才恢复「客户端指定主节点 + 调度选路」。
        const cropsAuto = String(process.env.OT_CROPS_ROUTE || '').trim().toLowerCase() === 'auto';
        const localWorkerUrl = scheduler.snapshot().localWorkerUrl || process.env.WORKER_URL || 'http://127.0.0.1:8765';
        const preferUrl = cropsAuto ? (body.workerUrl || '') : localWorkerUrl;
        const preferToken = cropsAuto ? (body.workerToken || req.headers['x-worker-token'] || '') : '';

        const project = await store.getProject(body.projectId);
        const page = project.pages.find((p) => p.id === body.pageId);
        if (!page) return sendJson(res, 404, { error: '页面不存在' });
        const boxes = Array.isArray(body.boxes) ? body.boxes : (page.boxes || []);
        if (!boxes.length) return sendJson(res, 400, { error: '本页没有气泡框，请先本地切框或手动画框' });

        const targetSet = Array.isArray(body.boxIds) && body.boxIds.length ? new Set(body.boxIds.map(String)) : null;
        const targetIndices = [];
        boxes.forEach((b, i) => {
          if (!targetSet || targetSet.has(String(b.id))) targetIndices.push(i);
        });
        if (!targetIndices.length) return sendJson(res, 400, { error: '未找到要识别的目标气泡' });

        const imgBuffer = await store.readProjectFile(body.projectId, 'raw', page.rawFile);
        const mime = guessMimeType(page.rawFile || page.originalFilename || 'x.jpg');
        const cropOutcome = await scheduler.run({
          task: 'crops',
          projectId: body.projectId,
          pageId: page.id,
          preferUrl,
          preferToken,
          bytes: imgBuffer.length,
          exec: (cand) => cropWithWorker({
            workerUrl: cand.url,
            workerToken: cand.token,
            imageBase64: `data:${mime};base64,${imgBuffer.toString('base64')}`,
            boxes: targetIndices.map((i) => ({ x: boxes[i].x, y: boxes[i].y, w: boxes[i].w, h: boxes[i].h })),
          }),
        });
        const crops = cropOutcome.result.crops || [];

        // 逐泡 OCR：双向容错（rich <-> text 互为兜底，防止单模式碎片化或空返回）。
        // 并发：DeepSeek 官方是账套级并发限制（deepseek-flash 2500 / deepseek-v4-pro 500），
        // 原来固定 3 是我们自己设的瓶颈。默认按「一页一轮」发，上限 6，OT_OCR_CONCURRENCY 可覆盖。
        const results = new Array(boxes.length).fill(null);
        let nextPtr = 0;
        const totalUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
        async function poolWorker() {
          while (nextPtr < targetIndices.length) {
            const cropIdx = nextPtr++;
            const idx = targetIndices[cropIdx];
            const parts = crops
              .filter((c) => c.index === cropIdx && c.dataUrl)
              .sort((a, b) => (a.sub || 0) - (b.sub || 0));
            if (!parts.length) { results[idx] = { text: '', via: 'skip' }; continue; }
            try {
              const texts = [];
              let via = 'text';
              for (const crop of parts) {
                const buf = Buffer.from(crop.dataUrl.split(',')[1], 'base64');
                const cw = Math.max(1, (crop.width || 0) - 48);
                const ch = Math.max(1, (crop.height || 0) - 48);
                const widePart = crop.width > 0 && crop.height > 0 && cw / ch > 1.15;
                const narrowPart = crop.width > 0 && crop.height > 0 && ch / cw >= 2.2;
                let out;
                if (widePart || narrowPart) {
                  // 窄高/宽扁泡是最容易碎的一类：两路**并发**读（rich + text），按质量分择优。
                  // 以前是「先 rich，碎了再补 text」串行兜底，等于最坏情况付两倍延迟。
                  const filename = `bubble_${idx + 1}.png`;
                  const [richOut, textOut] = await Promise.all([
                    ocrSingleImage({ buffer: buf, filename, apiKey, baseUrl, purpose: 'rich_layout_recognition' })
                      .catch((err) => ({ text: '', usage: null, error: String(err.message || err) })),
                    ocrSingleImage({ buffer: buf, filename, apiKey, baseUrl, purpose: 'text_recognition' })
                      .catch((err) => ({ text: '', usage: null, error: String(err.message || err) })),
                  ]);
                  for (const cand of [richOut, textOut]) {
                    if (cand && cand.usage) {
                      totalUsage.prompt_tokens += cand.usage.prompt_tokens || 0;
                      totalUsage.completion_tokens += cand.usage.completion_tokens || 0;
                      totalUsage.total_tokens += cand.usage.total_tokens || 0;
                    }
                  }
                  const richScore = scoreOcrText(richOut.text);
                  const textScore = scoreOcrText(textOut.text);
                  if (richScore.total >= textScore.total && richScore.total > 0) {
                    out = richOut;
                    via = 'rich';
                  } else if (textScore.total > 0) {
                    out = textOut;
                    via = 'text';
                  } else {
                    // 两路都空：如果其中一路是报错，别静默吞掉——让上层把它标成 error，
                    // 前端「重识」才有意义；两路都成功但空，就如实标 dual_empty。
                    const errMsg = [richOut.error, textOut.error].filter(Boolean).join('; ');
                    if (errMsg) throw new Error(`OCR 两路都失败：${errMsg}`);
                    out = { text: '', usage: null };
                    via = 'dual_empty';
                  }
                } else {
                  out = await ocrSingleImage({ buffer: buf, filename: `bubble_${idx + 1}.png`, apiKey, baseUrl, purpose: 'text_recognition' });
                  if (!out.text || looksFragmented(out.text) || [...out.text.trim()].length <= 1) {
                    const rich = await ocrSingleImage({ buffer: buf, filename: `bubble_${idx + 1}.png`, apiKey, baseUrl, purpose: 'rich_layout_recognition' });
                    if (rich.text && !looksFragmented(rich.text) && [...rich.text.trim()].length >= [...(out.text || '').trim()].length) {
                      out = rich;
                      via = out.text ? 'rich_refrag' : 'rich';
                    }
                  }
                }
                if (out.usage) {
                  totalUsage.prompt_tokens += out.usage.prompt_tokens || 0;
                  totalUsage.completion_tokens += out.usage.completion_tokens || 0;
                  totalUsage.total_tokens += out.usage.total_tokens || 0;
                }
                if (out.text) texts.push(out.text);
              }
              results[idx] = { text: texts.join('\n'), via };
            } catch (err) {
              results[idx] = { text: '', via: 'error', error: String(err.message || err) };
            }
          }
        }
        const ocrConcurrency = Math.max(1, Math.min(
          Number(process.env.OT_OCR_CONCURRENCY) || 4,
          6,
          targetIndices.length || 1,
        ));
        await Promise.all(Array.from({ length: ocrConcurrency }, () => poolWorker()));

        let filled = 0;
        let updatedCount = 0;
        const updatedBoxes = boxes.map((b) => ({ ...b }));
        for (const idx of targetIndices) {
          const r = results[idx];
          if (r && r.text) {
            if (!(updatedBoxes[idx].originalText || '').trim()) filled++;
            updatedBoxes[idx].originalText = r.text;
            updatedCount++;
          }
        }

        const rawParts = updatedBoxes.map((b, idx) => {
          const r = results[idx];
          if (b.originalText) return `=== BUBBLE ${b.order || idx + 1} ===\n${b.originalText}`;
          return `=== BUBBLE ${b.order || idx + 1} ===\n(未识别: ${r?.error || r?.via || 'empty'})`;
        });
        const ocrRawText = rawParts.join('\n\n');

        const savedProj = await store.updateProject(body.projectId, (proj) => {
          const p = proj.pages.find((item) => item.id === body.pageId);
          if (p) {
            p.boxes = updatedBoxes;
            p.ocrRawText = ocrRawText;
          }
        });
        const savedPage = savedProj.pages.find((item) => item.id === body.pageId);
        return sendJson(res, 200, {
          filled,
          updated: updatedCount,
          total: targetIndices.length,
          results: targetIndices.map((idx) => ({ id: updatedBoxes[idx].id, order: updatedBoxes[idx].order, ...(results[idx] || {}) })),
          page: savedPage,
          usage: totalUsage.total_tokens ? totalUsage : null,
          servedBy: cropOutcome.meta.servedBy,
          cropsRoute: cropsAuto ? 'auto' : 'pc',
          failover: cropOutcome.meta.attempts,
        });
      }

      // 10. 整页 / 单框带上下文与术语表 AI 初翻
      if (method === 'POST' && path === '/api/translate') {
        const body = await readJsonBody(req);
        const apiKey = req.headers['x-deepseek-key'] || process.env.DEEPSEEK_API_KEY || '';
        const baseUrl = body.baseUrl || process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
        const model = body.model || process.env.DEEPSEEK_CHAT_MODEL || 'deepseek-chat';
        const result = await translateMangaBoxes({
          boxes: body.boxes,
          targetIds: body.targetIds || null,
          prevContext: body.prevContext || [],
          glossary: body.glossary || [],
          workContext: body.workContext || '',
          projectName: body.projectName || '',
          stylePrompt: body.stylePrompt || '',
          apiKey,
          baseUrl,
          model,
        });
        return sendJson(res, 200, result);
      }

      // 10b. 根据作品背景与工程名自动调用世界知识提取术语表
      if (method === 'POST' && path === '/api/extract-glossary') {
        const body = await readJsonBody(req);
        const apiKey = req.headers['x-deepseek-key'] || process.env.DEEPSEEK_API_KEY || '';
        const baseUrl = body.baseUrl || process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
        const model = body.model || process.env.DEEPSEEK_CHAT_MODEL || 'deepseek-chat';
        const result = await extractWorkGlossary({
          workContext: body.workContext || '',
          projectName: body.projectName || '',
          sampleTexts: body.sampleTexts || [],
          apiKey,
          baseUrl,
          model,
        });
        return sendJson(res, 200, result);
      }

      // 10c. 获取可用模型列表
      if (method === 'GET' && path === '/api/models') {
        const apiKey = req.headers['x-deepseek-key'] || process.env.DEEPSEEK_API_KEY || '';
        const baseUrl = url.searchParams.get('baseUrl') || process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
        const result = await listAvailableModels({ apiKey, baseUrl });
        return sendJson(res, 200, result);
      }

      // 11. 静态前端资源
      if (method === 'GET') {
        const relPath = path === '/' ? 'index.html' : path.replace(/^\/+/, '');
        const fullPath = resolve(WEB_DIR, relPath);
        const relCheck = relative(WEB_DIR, fullPath);
        if (relCheck.startsWith('..') || isAbsolute(relCheck)) {
          return sendJson(res, 403, { error: 'Forbidden' });
        }
        const content = await readFile(fullPath);
        const mime = STATIC_MIME[extname(fullPath)] || 'application/octet-stream';
        res.writeHead(200, {
          'Content-Type': mime,
          'Cache-Control': 'no-store',
        });
        return res.end(content);
      }

      return sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      const status = /ENOENT|找不到|不存在/.test(err.message) ? 404 : 500;
      return sendJson(res, status, { error: err.message || 'Internal Server Error' });
    }
  });

  // 手机配对局域网网关是独立监听器，主服务 close() 不会带上它——测试与优雅退出需要显式关。
  httpServer.closePhoneGateway = () => new Promise((resolve) => {
    if (!lanServer) return resolve();
    const srv = lanServer;
    lanServer = null;
    srv.close(() => resolve());
  });
  return httpServer;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3210);
  const host = process.env.HOST || '127.0.0.1';
  const server = createAppServer();
  server.listen(port, host, () => {
    console.log(`Open Translator 已启动: http://${host}:${port}`);
    if (host === '0.0.0.0' || host === '::') {
      const nets = networkInterfaces();
      for (const addrs of Object.values(nets)) {
        for (const addr of addrs || []) {
          if (addr.family === 'IPv4' && !addr.internal) {
            console.log(`Open Translator 局域网访问地址: http://${addr.address}:${port}`);
          }
        }
      }
    }
  });
}
