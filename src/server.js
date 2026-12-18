import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeOcr } from './ocr/provider.js';
import { guessMimeType, runDeepSeekOcr, ocrSingleImage } from './ocr/deepseek-ocr.js';
import { parseCollageOcrText } from './ocr/collage.js';
import { translateMangaBoxes, extractWorkGlossary, listAvailableModels } from './translate/deepseek-chat.js';
import { networkInterfaces } from 'node:os';
import { checkWorkerHealth, cropWithWorker, detectWithWorker, inpaintWithWorker } from './worker/vision-client.js';
import { ProjectStore } from './storage/project-store.js';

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

export function createAppServer({ projectsDir = join(ROOT_DIR, 'projects') } = {}) {
  const store = new ProjectStore(projectsDir);

  return createServer(async (req, res) => {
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
        try {
          const info = await checkWorkerHealth(workerUrl, String(workerToken));
          return sendJson(res, 200, { ...info, online: true });
        } catch (err) {
          // 节点离线是常态，不应让浏览器控制台出现 500 报错
          return sendJson(res, 200, { online: false, error: err.message || '视觉节点不可用' });
        }
      }

      if (method === 'POST' && path === '/api/worker/detect') {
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
        const detectedBoxes = Array.isArray(detected.boxes) ? detected.boxes : [];
        // P0 数据丢失保护：CTD 返回 0 框时保留原有气泡与译文（常见于封面/纯拟声页）
        const preserved = detectedBoxes.length === 0 && (page.boxes || []).length > 0;
        const savedProj = await store.updateProject(body.projectId, (proj) => {
          const p = proj.pages.find((item) => item.id === body.pageId);
          if (p) {
            if (!preserved) p.boxes = detectedBoxes;
            if (maskFile) p.maskFile = maskFile;
          }
        });
        const updatedPage = savedProj.pages.find((item) => item.id === body.pageId);
        return sendJson(res, 200, { ...detected, boxes: updatedPage?.boxes || detectedBoxes, preserved, page: updatedPage });
      }

      if (method === 'POST' && path === '/api/worker/inpaint') {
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
        const workerUrl = (body.workerUrl || process.env.WORKER_URL || 'http://127.0.0.1:8765').replace(/\/$/, '');
        const workerToken = body.workerToken || req.headers['x-worker-token'] || process.env.WORKER_TOKEN || '';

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
        const { crops } = await cropWithWorker({
          workerUrl,
          workerToken,
          imageBase64: `data:${mime};base64,${imgBuffer.toString('base64')}`,
          boxes: targetIndices.map((i) => ({ x: boxes[i].x, y: boxes[i].y, w: boxes[i].w, h: boxes[i].h })),
        });

        // 并发 3 逐泡 OCR：双向容错（rich <-> text 互为兜底，防止单模式碎片化或空返回）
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
                  out = await ocrSingleImage({ buffer: buf, filename: `bubble_${idx + 1}.png`, apiKey, baseUrl, purpose: 'rich_layout_recognition' });
                  if (!out.text || looksFragmented(out.text)) {
                    const fb = await ocrSingleImage({ buffer: buf, filename: `bubble_${idx + 1}.png`, apiKey, baseUrl, purpose: 'text_recognition' });
                    if (fb.text && (!out.text || !looksFragmented(fb.text))) {
                      out = fb;
                      via = 'rich_fallback';
                    }
                  } else {
                    via = 'rich';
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
        await Promise.all([poolWorker(), poolWorker(), poolWorker()]);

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
