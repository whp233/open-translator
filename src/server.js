import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeOcr } from './ocr/provider.js';
import { guessMimeType, runDeepSeekOcr } from './ocr/deepseek-ocr.js';
import { runBubbleOcr } from './ocr/bubble-ocr.js';
import { parseCollageOcrText } from './ocr/collage.js';
import { translateMangaBoxes, extractWorkGlossary, listAvailableModels } from './translate/deepseek-chat.js';
import { findPunctuationMismatches, buildPunctuationFixHint, pickBetterPunctuation } from './translate/punct-loop.js';
import { hostname, networkInterfaces } from 'node:os';
import { checkWorkerHealth, cropWithWorker, detectWithWorker, inpaintWithWorker, segmentWithWorker } from './worker/vision-client.js';
import { applyRegionsToBoxes } from './regions.js';
import { ProjectStore } from './storage/project-store.js';
import { hashText, contextSignature, lookupCache, mergeCache } from './storage/model-cache.js';
import { createPhonePairing, renderQrSvg } from './phone-pairing.js';
import { createPairChannel } from './phone-channel.js';
import { createModelLibrary } from './phone-models.js';
import { createRemoteOpsStore, handleRemoteOpsRequest } from './remote-ops.js';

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
};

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

export function createAppServer({
  projectsDir = join(ROOT_DIR, 'projects'),
  dataDir = process.env.OT_DATA_DIR || join(ROOT_DIR, 'data'),
  modelsDir = process.env.OT_MODELS_DIR || join(ROOT_DIR, 'worker', 'models'),
} = {}) {
  const store = new ProjectStore(projectsDir);
  const pairing = createPhonePairing({ dataFile: join(dataDir, 'phone-node.json') });
  const models = createModelLibrary({ modelsDir });
  let phoneChannel = null;

  // 遥看 / 监控（外部补丁 v4）：旁路状态机，只观察不决策，绝不参与主流程。
  const opsStore = createRemoteOpsStore();

  /**
   * 上报一个阶段。没有活动任务、或该页不在任务里时静默忽略——
   * 遥看是旁路，任何情况下都不能让业务请求失败。
   */
  function reportOpsStep(stage, { pageId, ok = true, durationMs = 0, error = null } = {}) {
    if (!pageId) return;
    try {
      opsStore.recordStep({ pageId, stage, ok, durationMs, error });
    } catch {
      // 没有活动任务 / 页面不在任务中：忽略
    }
  }

  /** 刷新启动遥看四格：视觉节点、手机节点、模型就绪情况 */
  async function refreshOpsStartup() {
    try {
      const modelsList = await models.manifest();
      const ctd = modelsList.find((m) => String(m.name).includes('comictextdetector'));
      const lama = modelsList.find((m) => String(m.name).includes('lama'));
      const node = pairing.getNode();
      let workerOk = false;
      let workerDetail = '离线';
      let latencyMs = null;
      try {
        const t0 = Date.now();
        await checkWorkerHealth(process.env.WORKER_URL || 'http://127.0.0.1:8765', String(process.env.WORKER_TOKEN || ''));
        workerOk = true;
        workerDetail = '已连接';
        latencyMs = Date.now() - t0;
      } catch {
        workerOk = false;
      }
      opsStore.updateStartup({
        workerNode: { ok: workerOk, latencyMs, detail: workerDetail },
        phoneNode: { ok: Boolean(node), mode: 'lan', detail: node ? (node.device || node.ip) : '未配对' },
        models: { ctd: Boolean(ctd?.exists), lama: Boolean(lama?.exists) },
      });
    } catch {
      // 状态刷新失败不影响服务
    }
  }

  const opsRefreshTimer = setInterval(() => { refreshOpsStartup(); }, 15000);
  opsRefreshTimer.unref?.();
  refreshOpsStartup();

  async function closePhoneChannel(reason = 'closed') {
    const ch = phoneChannel;
    phoneChannel = null;
    if (ch) await ch.close(reason);
    pairing.cancelOffer();
  }

  async function startPhoneChannel() {
    await closePhoneChannel('restart');
    const ch = createPairChannel({
      pairing,
      models,
      preferredPort: Number(process.env.OT_PAIR_PORT) || 8766,
      onClosed: () => {
        if (phoneChannel === ch) phoneChannel = null;
        pairing.cancelOffer();
      },
    });
    phoneChannel = ch;
    try {
      return await ch.start();
    } catch (err) {
      if (phoneChannel === ch) phoneChannel = null;
      throw err;
    }
  }

  const appServer = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      const path = url.pathname;
      const method = req.method || 'GET';

      // 遥看控制台（/api/ops/*）：命中即处理，与主流程完全解耦
      if (await handleRemoteOpsRequest(req, res, opsStore, url)) return;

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
        try {
          const info = await checkWorkerHealth(workerUrl, String(workerToken));
          return sendJson(res, 200, { ...info, online: true });
        } catch (err) {
          // 节点离线是常态，不应让浏览器控制台出现 500 报错
          return sendJson(res, 200, { online: false, error: err.message || '视觉节点不可用' });
        }
      }

      if (method === 'POST' && path === '/api/worker/detect') {
        const opsT0 = Date.now();
        const body = await readJsonBody(req);
        const workerUrl = body.workerUrl || process.env.WORKER_URL || 'http://127.0.0.1:8765';
        const workerToken = body.workerToken || req.headers['x-worker-token'] || process.env.WORKER_TOKEN || '';
        const project = await store.getProject(body.projectId);
        const page = project.pages.find((p) => p.id === body.pageId);
        if (!page) return sendJson(res, 404, { error: '页面不存在' });

        const imgBuf = await store.readProjectFile(body.projectId, 'raw', page.rawFile);
        const mime = guessMimeType(page.rawFile);
        const imageBase64 = `data:${mime};base64,${imgBuf.toString('base64')}`;

        const detected = await detectWithWorker({
          workerUrl,
          workerToken,
          imageBase64,
          confThreshold: body.confThreshold ?? 0.38,
          maskDilate: body.maskDilate ?? 3,
          denoiseScreentone: body.denoiseScreentone ?? false,
        });

        let maskFile = page.maskFile;
        if (detected.maskDataUrl) {
          const savedMask = await store.saveLayerPng(body.projectId, page.id, 'mask', detected.maskDataUrl);
          maskFile = savedMask.maskFile;
        }
        const rawDetectedBoxes = Array.isArray(detected.boxes) ? detected.boxes : [];

        // 区域化（region）：切框后立刻按气泡轮廓生成 shape/src/scope，排版 v2 直接可用。
        // 纯本地 CV、失败不阻塞切框（旧框自动降级为矩形 v1 路径）。
        let detectedBoxes = rawDetectedBoxes;
        let segmentation = null;
        let regionsFile = page.regionsFile || null;
        if (rawDetectedBoxes.length > 0) {
          try {
            const seg = await segmentWithWorker({
              workerUrl,
              workerToken,
              imageBase64,
              maskBase64: detected.maskDataUrl || '',
              boxes: rawDetectedBoxes,
            });
            const merged = applyRegionsToBoxes(rawDetectedBoxes, seg.regions || []);
            detectedBoxes = merged.boxes;
            segmentation = { stats: seg.stats, splits: merged.splits };
            if (seg.labelMapDataUrl) {
              const savedRegions = await store.saveLayerPng(body.projectId, page.id, 'regions', seg.labelMapDataUrl);
              regionsFile = savedRegions.regionsFile;
            }
          } catch (segErr) {
            console.warn('[segment] 区域分割失败，退回矩形框:', segErr.message);
          }
        }
        // P0 数据丢失保护：CTD 返回 0 框时保留原有气泡与译文（常见于封面/纯拟声页）
        const preserved = detectedBoxes.length === 0 && (page.boxes || []).length > 0;
        const savedProj = await store.updateProject(body.projectId, (proj) => {
          const p = proj.pages.find((item) => item.id === body.pageId);
          if (p) {
            if (!preserved) {
              p.boxes = detectedBoxes;
              p.ocrCache = null;
              // 无对白页标记：检测到 0 框且本页原本也没有框 → 标为「无对白页」，批量流程跳过不阻塞；
              // 之后重跑切框检测到框、或用户手动画框，会自动退出该状态。
              p.noText = detectedBoxes.length === 0;
            }
            if (maskFile) p.maskFile = maskFile;
            if (regionsFile) p.regionsFile = regionsFile;
          }
        });
        const updatedPage = savedProj.pages.find((item) => item.id === body.pageId);
        reportOpsStep('detect', { pageId: body.pageId, durationMs: Date.now() - opsT0 });
        return sendJson(res, 200, { ...detected, boxes: updatedPage?.boxes || detectedBoxes, segmentation, preserved, page: updatedPage });
      }

      // 2.1 气泡区域（region）分割：把矩形框升级为「形状 + 文字块 + 框内外分类」
      if (method === 'POST' && path === '/api/worker/segment') {
        const body = await readJsonBody(req);
        const workerUrl = body.workerUrl || process.env.WORKER_URL || 'http://127.0.0.1:8765';
        const workerToken = body.workerToken || req.headers['x-worker-token'] || process.env.WORKER_TOKEN || '';
        const project = await store.getProject(body.projectId);
        const page = project.pages.find((p) => p.id === body.pageId);
        if (!page) return sendJson(res, 404, { error: '页面不存在' });
        const boxes = Array.isArray(body.boxes) && body.boxes.length ? body.boxes : (page.boxes || []);
        if (!boxes.length) return sendJson(res, 400, { error: '本页还没有气泡框，请先切框或手动画框' });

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

        const seg = await segmentWithWorker({ workerUrl, workerToken, imageBase64, maskBase64, boxes });
        let regionsFile = page.regionsFile || null;
        if (seg.labelMapDataUrl) {
          const saved = await store.saveLayerPng(body.projectId, page.id, 'regions', seg.labelMapDataUrl);
          regionsFile = saved.regionsFile;
        }
        const merged = applyRegionsToBoxes(boxes, seg.regions || []);
        const savedProj = await store.updateProject(body.projectId, (proj) => {
          const p = proj.pages.find((item) => item.id === body.pageId);
          if (p) {
            p.boxes = merged.boxes;
            if (regionsFile) p.regionsFile = regionsFile;
          }
        });
        const updatedPage = savedProj.pages.find((item) => item.id === body.pageId);
        return sendJson(res, 200, {
          ...seg,
          boxes: updatedPage?.boxes || merged.boxes,
          splits: merged.splits,
          page: updatedPage,
        });
      }

      if (method === 'POST' && path === '/api/worker/inpaint') {
        const opsT0 = Date.now();
        const body = await readJsonBody(req);
        const workerUrl = body.workerUrl || process.env.WORKER_URL || 'http://127.0.0.1:8765';
        const workerToken = body.workerToken || req.headers['x-worker-token'] || process.env.WORKER_TOKEN || '';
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

        const result = await inpaintWithWorker({
          workerUrl,
          workerToken,
          imageBase64,
          maskBase64,
          boxes: boxesToInpaint,
          padPx: body.padPx ?? 96,
          dilatePx: body.dilatePx ?? 2,
        });
        reportOpsStep('inpaint', { pageId: body.pageId, durationMs: Date.now() - opsT0 });

        // 局部单框修补时把补丁直接返回给前端叠加到现有 autoCanvas，避免覆盖整页已有修补
        if (targetIds) {
          return sendJson(res, 200, { ...result, partial: true });
        }

        const savedAuto = await store.saveLayerPng(body.projectId, page.id, 'auto', result.inpaintDataUrl);
        return sendJson(res, 200, { ...result, autoInpaintFile: savedAuto.autoInpaintFile });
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

      // 6c. 恢复页面存档：撤回整页后一键还原气泡 / 原文 / 译文 / 图层（0 次模型调用）
      const restoreMatch = path.match(/^\/api\/projects\/([^/]+)\/pages\/([^/]+)\/restore$/);
      if (restoreMatch && method === 'POST') {
        const projectId = decodeURIComponent(restoreMatch[1]);
        const pageId = decodeURIComponent(restoreMatch[2]);
        const body = await readJsonBody(req);
        const { page, restoredFrom, layers } = await store.restorePage(projectId, pageId, body.archiveId || null);
        return sendJson(res, 200, { page, restoredFrom, layers });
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

      // 7b. 手机算力节点：扫码配对 + 模型分发（单节点、懒人接入）
      if (method === 'POST' && path === '/api/phone/pair/start') {
        const port = await startPhoneChannel();
        const offer = pairing.createOffer({ port, serverName: hostname() });
        const modelsList = await models.manifest();
        return sendJson(res, 200, {
          ok: true,
          port,
          ips: offer.ips,
          serverName: offer.serverName,
          expiresAt: offer.expiresAt,
          qrPayload: offer.qrPayload,
          qrSvg: renderQrSvg(offer.qrPayload),
          models: modelsList,
        });
      }
      if (method === 'POST' && path === '/api/phone/pair/cancel') {
        await closePhoneChannel('cancelled');
        return sendJson(res, 200, { ok: true });
      }
      if (method === 'GET' && path === '/api/phone/status') {
        const offer = pairing.currentOffer();
        const node = pairing.getNode();
        const modelsList = await models.manifest();
        const chInfo = phoneChannel ? phoneChannel.info() : null;
        return sendJson(res, 200, {
          paired: Boolean(node),
          node,
          channel: chInfo && chInfo.active
            ? { active: true, port: chInfo.port, expiresAt: offer?.expiresAt || null, claimed: Boolean(chInfo.claimedAt) }
            : { active: false },
          offer: offer && pairing.offerValid()
            ? { ips: offer.ips, port: offer.port, serverName: offer.serverName, expiresAt: offer.expiresAt }
            : null,
          models: modelsList,
        });
      }
      if (method === 'POST' && path === '/api/phone/forget') {
        await closePhoneChannel('forget');
        pairing.forget();
        return sendJson(res, 200, { ok: true });
      }
      if (method === 'POST' && path === '/api/models/ensure') {
        const body = await readJsonBody(req);
        const modelsList = await models.ensure(Array.isArray(body.names) ? body.names : null);
        return sendJson(res, 200, { ok: true, models: modelsList });
      }

      // 8. 整页云端 OCR（保留兼容）
      if (method === 'POST' && path === '/api/ocr') {
        const opsT0 = Date.now();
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
        page.ocrCache = null;
        await store.saveProject(project);
        reportOpsStep('ocr', { pageId: body.pageId, durationMs: Date.now() - opsT0 });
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

        const mapped = parseCollageOcrText(ocrRes.rawText, body.boxIds || [], { boxOrders: body.boxOrders });
        return sendJson(res, 200, {
          rawText: ocrRes.rawText,
          items: mapped,
          usage: ocrRes.usage,
        });
      }

      // 9b. 批量拼版 OCR（支持最新 boxes 同步 + 指定 boxIds 单框重识，归属零歧义）
      if (method === 'POST' && path === '/api/ocr-bubbles') {
        const body = await readJsonBody(req);
        const apiKey = req.headers['x-deepseek-key'] || process.env.DEEPSEEK_API_KEY || '';
        const baseUrl = body.baseUrl || process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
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

        // 手机算力节点不暴露 /crops（ADR-16：切块由电脑本机做）。
        // 优先使用浏览器 Canvas 本地裁好的裁图（body.cropTargets）；缺省时回退视觉节点 /crops（PC Python worker 兼容路径）。
        const clientCrops = new Map();
        for (const t of Array.isArray(body.cropTargets) ? body.cropTargets : []) {
          if (!t || t.boxId == null || !Array.isArray(t.parts)) continue;
          const parts = t.parts
            .filter((p) => p && typeof p.dataUrl === 'string' && p.dataUrl.startsWith('data:image/'))
            .map((p) => ({
              sub: Number(p.sub) || 0,
              width: Number(p.width) || 0,
              height: Number(p.height) || 0,
              dataUrl: p.dataUrl,
            }))
            .sort((a, b) => a.sub - b.sub);
          clientCrops.set(String(t.boxId), parts);
        }
        const useClientCrops = targetIndices.every((i) => clientCrops.has(String(boxes[i].id)));
        let targets;
        const cropSource = useClientCrops ? 'client' : 'worker';
        if (useClientCrops) {
          targets = targetIndices.map((boxIndex) => ({
            boxIndex,
            boxId: String(boxes[boxIndex].id),
            parts: clientCrops.get(String(boxes[boxIndex].id)),
          }));
        } else {
          const workerUrl = (body.workerUrl || process.env.WORKER_URL || 'http://127.0.0.1:8765').replace(/\/$/, '');
          const workerToken = body.workerToken || req.headers['x-worker-token'] || process.env.WORKER_TOKEN || '';
          const imgBuffer = await store.readProjectFile(body.projectId, 'raw', page.rawFile);
          const mime = guessMimeType(page.rawFile || page.originalFilename || 'x.jpg');
          const { crops } = await cropWithWorker({
            workerUrl,
            workerToken,
            imageBase64: `data:${mime};base64,${imgBuffer.toString('base64')}`,
            boxes: targetIndices.map((i) => ({ x: boxes[i].x, y: boxes[i].y, w: boxes[i].w, h: boxes[i].h })),
          });
          targets = targetIndices.map((boxIndex, pos) => ({
            boxIndex,
            boxId: String(boxes[boxIndex].id),
            parts: (crops || [])
              .filter((c) => c.index === pos && c.dataUrl)
              .sort((a, b) => (a.sub || 0) - (b.sub || 0)),
          }));
        }

        // 批量拼版 OCR：同页裁图裁到文字后单列拼成少数几张页（每张计 1 个成功页），
        // 段落数 == 格数才按顺序回填，否则整张退回逐泡，不猜归属、不改变“逐泡归属”语义。
        const ocrOutcome = await runBubbleOcr({
          boxes,
          targets,
          cache: page.ocrCache || null,
          apiKey,
          baseUrl,
          force: Boolean(body.force),
          allowBatch: body.batch === true,
        });
        const { results, stats, usage } = ocrOutcome;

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

        const validIds = new Set(updatedBoxes.map((b) => String(b.id)));
        const savedCacheBoxes = {};
        for (const [id, entry] of Object.entries(ocrOutcome.cache?.boxes || {})) {
          if (validIds.has(String(id))) savedCacheBoxes[id] = entry;
        }
        const nextOcrCache = Object.keys(savedCacheBoxes).length
          ? { version: 1, boxes: savedCacheBoxes }
          : null;

        const savedProj = await store.updateProject(body.projectId, (proj) => {
          const p = proj.pages.find((item) => item.id === body.pageId);
          if (p) {
            p.boxes = updatedBoxes;
            p.ocrRawText = ocrRawText;
            if (nextOcrCache) p.ocrCache = nextOcrCache;
            else delete p.ocrCache;
          }
        });
        const savedPage = savedProj.pages.find((item) => item.id === body.pageId);
        return sendJson(res, 200, {
          filled,
          updated: updatedCount,
          total: targetIndices.length,
          results: targetIndices.map((idx) => ({ id: updatedBoxes[idx].id, order: updatedBoxes[idx].order, ...(results[idx] || {}) })),
          page: savedPage,
          usage,
          stats,
          cropSource,
        });
      }

      // 10. 整页 / 单框带上下文与术语表 AI 初翻
      if (method === 'POST' && path === '/api/translate') {
        const opsT0 = Date.now();
        const body = await readJsonBody(req);
        const apiKey = req.headers['x-deepseek-key'] || process.env.DEEPSEEK_API_KEY || '';
        const baseUrl = body.baseUrl || process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
        const model = body.model || process.env.DEEPSEEK_CHAT_MODEL || 'deepseek-chat';

        // 撤回后复用：按「原文 + 上下文指纹」查本页的翻译缓存。
        // 命中缓存的框直接沿用旧译文，只有未命中的框才进模型 —— 撤回整页后重跑不重复计费。
        let page = null;
        let cache = null;
        if (body.projectId && body.pageId) {
          try {
            const project = await store.getProject(body.projectId);
            page = project.pages.find((p) => p.id === body.pageId) || null;
            cache = page?.translationCache || null;
          } catch {
            // 缓存不可用不影响翻译主流程
          }
        }
        const ctxSig = contextSignature({
          glossary: body.glossary || [],
          workContext: body.workContext || '',
          stylePrompt: body.stylePrompt || '',
          projectName: body.projectName || '',
        });
        const targetIdSet = Array.isArray(body.targetIds) && body.targetIds.length
          ? new Set(body.targetIds.map(String))
          : null;
        const requested = (body.boxes || []).filter((b) => !targetIdSet || targetIdSet.has(String(b.id)));
        const cached = [];
        const missing = [];
        // force：显式重翻时绕过翻译缓存（与 OCR 的 force 语义一致）
        const forceTranslate = Boolean(body.force);
        for (const b of requested) {
          const hash = hashText(`${b.originalText || ''}\u0001${ctxSig}`);
          const entry = forceTranslate ? null : lookupCache(cache, { boxId: b.id, hash });
          if (entry && entry.hash === hash && entry.text) {
            cached.push({ box: b, entry, hash });
          } else {
            missing.push(b);
          }
        }

        let modelResult = { translations: [], usage: null };
        const punctStats = { checked: 0, mismatched: 0, retried: 0, fixed: 0 };
        if (missing.length) {
          const allPageBoxes = Array.isArray(body.boxes) ? body.boxes : missing;
          const isPartial = missing.length < allPageBoxes.length;
          modelResult = await translateMangaBoxes({
            boxes: isPartial ? allPageBoxes : missing,
            targetIds: isPartial ? missing.map((b) => b.id) : null,
            prevContext: body.prevContext || [],
            glossary: body.glossary || [],
            workContext: body.workContext || '',
            projectName: body.projectName || '',
            stylePrompt: body.stylePrompt || '',
            apiKey,
            baseUrl,
            model,
          });
          // 标点闭环（ADR-21，现为可选的严格标点模式）：默认翻译允许按中文习惯润色标点，
          // 不再自动按原文标点重译；仅当调用方显式传 fixPunctuation: true 时才启用。
          const firstPass = modelResult.translations || [];
          const mismatches = findPunctuationMismatches(missing, firstPass);
          punctStats.checked = firstPass.length;
          punctStats.mismatched = mismatches.length;
          const retryEnabled = body.fixPunctuation === true && process.env.OT_PUNCT_RETRY !== '0';
          if (mismatches.length && retryEnabled) {
            punctStats.retried = mismatches.length;
            try {
              const mismatchIds = new Set(mismatches.map((m) => String(m.id)));
              const fixBoxes = missing.filter((b) => mismatchIds.has(String(b.id)));
              const retryResult = await translateMangaBoxes({
                boxes: fixBoxes,
                targetIds: null,
                prevContext: body.prevContext || [],
                glossary: body.glossary || [],
                workContext: body.workContext || '',
                projectName: body.projectName || '',
                stylePrompt: body.stylePrompt || '',
                fixHint: buildPunctuationFixHint(mismatches),
                apiKey,
                baseUrl,
                model,
              });
              const retryById = new Map((retryResult.translations || []).map((t) => [String(t.id), t]));
              modelResult.translations = firstPass.map((t) => {
                const next = retryById.get(String(t.id));
                if (!next) return t;
                const box = missing.find((b) => String(b.id) === String(t.id));
                const picked = pickBetterPunctuation(box?.originalText || '', t.text, next.text);
                if (picked.improved) punctStats.fixed++;
                return { ...t, text: picked.text, note: t.note || '' };
              });
            } catch (err) {
              // 第二轮失败不影响第一轮已得到的译文
              punctStats.retryError = String(err?.message || err).slice(0, 200);
            }
          }
        }

        const byId = new Map((modelResult.translations || []).map((t) => [String(t.id), t]));
        const translations = [];
        const cacheEntries = {};
        for (const c of cached) {
          translations.push({ id: String(c.box.id), text: c.entry.text, note: c.entry.note || '' });
        }
        for (const b of missing) {
          const hit = byId.get(String(b.id));
          if (!hit || !hit.text) continue;
          translations.push({ id: String(b.id), text: hit.text, note: hit.note || '' });
          cacheEntries[String(b.id)] = {
            hash: hashText(`${b.originalText || ''}\u0001${ctxSig}`),
            text: hit.text,
            note: hit.note || '',
            updatedAt: new Date().toISOString(),
          };
        }

        if (page && Object.keys(cacheEntries).length) {
          const nextCache = mergeCache(cache, cacheEntries);
          await store.updateProject(body.projectId, (proj) => {
            const p = proj.pages.find((item) => item.id === body.pageId);
            if (p) p.translationCache = nextCache;
          });
        }

        reportOpsStep('translate', { pageId: body.pageId, durationMs: Date.now() - opsT0 });
        return sendJson(res, 200, {
          translations,
          usage: modelResult.usage || null,
          stats: {
            requested: requested.length,
            cached: cached.length,
            modelCalls: missing.length,
            punctuationChecked: punctStats.checked,
            punctuationMismatched: punctStats.mismatched,
            punctuationRetried: punctStats.retried,
            punctuationFixed: punctStats.fixed,
            ...(punctStats.retryError ? { punctuationRetryError: punctStats.retryError } : {}),
          },
        });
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
  appServer.on('close', () => {
    clearInterval(opsRefreshTimer);
    if (phoneChannel) phoneChannel.close('server-close').catch(() => {});
    phoneChannel = null;
  });
  return appServer;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3210);
  const host = process.env.HOST || '127.0.0.1';
  const server = createAppServer(process.env.OT_PROJECTS_DIR ? { projectsDir: process.env.OT_PROJECTS_DIR } : undefined);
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
