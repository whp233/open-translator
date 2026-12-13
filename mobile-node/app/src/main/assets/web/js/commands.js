/**
 * 命令层：工作流动作与 UI 解耦（对应 docs/ENGINE_ARCHITECTURE.md 的 PhotoCraft 式思路）
 *
 * 每个命令只做「请求服务端 / 视觉节点 + 回填传入的 page 对象」，不碰 DOM、不弹窗、不写 history。
 * 网页按钮、批量流程与未来 CLI / JSON / Agent 通道复用同一套命令：
 *   detect -> ocr -> repair -> translate -> typeset -> proofread -> export
 *
 * 命令入参约定：
 *   { projectId, project, page, settings, ... }
 * settings 至少包含 { baseUrl, chatModel, workerUrl, workerToken, inpaintWorkerUrl, detectConf, detectDilate, detectDenoise }
 */

import { api } from './api.js';
import { buildBubbleCollage } from './collage.js';
import { isSfxKept, stageStatus } from './progress.js';

export class CommandError extends Error {
  constructor(message, { stage = '', cause = null } = {}) {
    super(message);
    this.name = 'CommandError';
    this.stage = stage;
    this.cause = cause;
  }
}

const workerAuth = (settings) => ({
  workerUrl: settings.workerUrl,
  workerToken: settings.workerToken || '',
});

/** 1. 切框：CTD 检测 + 文字像素掩码。0 框结果不覆盖已有气泡（避免误清译文）。 */
export async function detectPage({ projectId, page, settings }) {
  let res;
  try {
    res = await api('/api/worker/detect', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        pageId: page.id,
        ...workerAuth(settings),
        confThreshold: Number(settings.detectConf ?? 0.38),
        maskDilate: Number(settings.detectDilate ?? 3),
        denoiseScreentone: Boolean(settings.detectDenoise),
      }),
    });
  } catch (err) {
    throw new CommandError(`切框失败: ${err.message}`, { stage: 'detect', cause: err });
  }

  const nextBoxes = res.page?.boxes || res.boxes || [];
  const preserved = nextBoxes.length === 0 && (page.boxes || []).length > 0;
  if (!preserved) page.boxes = nextBoxes;
  if (res.page?.maskFile) page.maskFile = res.page.maskFile;
  return { res, boxes: page.boxes, preserved, maskFile: page.maskFile };
}

/**
 * 2. 识字：逐泡裁切 + 云端 OCR。
 * 视觉节点离线时自动回退到编号拼图 OCR（需要 rawImg 用于前端裁图）。
 */
export async function ocrPage({ projectId, page, settings, targetBoxIds = null, rawImg = null }) {
  if (!page?.boxes?.length) {
    throw new CommandError('请先切框或手动画框', { stage: 'ocr' });
  }

  let firstError = null;
  try {
    const res = await api('/api/ocr-bubbles', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        pageId: page.id,
        boxes: page.boxes,
        boxIds: targetBoxIds || undefined,
        baseUrl: settings.baseUrl,
        ...workerAuth(settings),
      }),
    });
    if (Array.isArray(res.page?.boxes)) page.boxes = res.page.boxes;
    page.ocrRawText = res.page?.ocrRawText || '';
    return { via: 'bubbles', res, filled: res.updated ?? 0, total: res.total ?? page.boxes.length };
  } catch (err) {
    firstError = err;
    if (targetBoxIds || !rawImg) {
      throw new CommandError(`识字失败: ${err.message}`, { stage: 'ocr', cause: err });
    }
  }

  try {
    const collage = buildBubbleCollage(rawImg, page.boxes);
    const res = await api('/api/ocr-collage', {
      method: 'POST',
      body: JSON.stringify({
        collageDataUrl: collage.dataUrl,
        boxIds: collage.boxIds,
        baseUrl: settings.baseUrl,
      }),
    });
    const map = new Map((res.items || []).map((it) => [it.id, it.text]));
    let filled = 0;
    for (const b of page.boxes) {
      const txt = map.get(b.id);
      if (txt) { b.originalText = txt; filled++; }
    }
    page.ocrRawText = res.rawText || '';
    return { via: 'collage', res, filled, total: page.boxes.length, fallbackReason: firstError?.message || '' };
  } catch (err) {
    throw new CommandError(`识字失败: ${err.message}（视觉节点回退也失败：${firstError?.message || '无'}）`, {
      stage: 'ocr',
      cause: err,
    });
  }
}

/** 3. 修图：分级填白 + LaMa 局部修补。targetIds 为单框局部修补时返回 partial 补丁。 */
export async function inpaintPage({ projectId, page, settings, targetIds = null }) {
  let res;
  try {
    res = await api('/api/worker/inpaint', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        pageId: page.id,
        workerUrl: settings.inpaintWorkerUrl || settings.workerUrl,
        workerToken: settings.workerToken || '',
        boxes: page.boxes,
        targetIds: targetIds || undefined,
      }),
    });
  } catch (err) {
    throw new CommandError(`修图失败: ${err.message}`, { stage: 'inpaint', cause: err });
  }
  if (!targetIds && res.autoInpaintFile) {
    page.autoInpaintFile = res.autoInpaintFile;
  }
  return { res, partial: Boolean(targetIds || res.partial) };
}

/** 4. 初翻：整页/指定气泡的 AI 翻译，回填 translatedText / note / 状态。 */
export async function translatePage({
  projectId, project = null, page, settings, targetIds = null,
  prevContext = [], glossary = [], workContext = '', projectName = '', stylePrompt = '',
}) {
  const translatable = (page?.boxes || []).filter((b) => !isSfxKept(b, project) && (b.originalText || '').trim());
  if (!translatable.length) {
    throw new CommandError('没有可翻译的原文（请先识字或关闭「拟声不译」）', { stage: 'translate' });
  }
  let res;
  try {
    res = await api('/api/translate', {
      method: 'POST',
      body: JSON.stringify({
        boxes: translatable,
        targetIds: targetIds || undefined,
        prevContext,
        glossary,
        workContext,
        projectName,
        stylePrompt,
        baseUrl: settings.baseUrl,
        model: settings.chatModel,
      }),
    });
  } catch (err) {
    throw new CommandError(`初翻失败: ${err.message}`, { stage: 'translate', cause: err });
  }
  const map = new Map((res.translations || []).map((t) => [t.id, t]));
  let updated = 0;
  for (const box of page.boxes) {
    const hit = map.get(box.id);
    if (hit && hit.text) {
      box.translatedText = hit.text;
      box.note = hit.note || '';
      if (box.status === 'pending') box.status = 'draft';
      updated++;
    }
  }
  return { res, updated };
}

/** 整页流程：按缺失阶段依次执行。onStage 用于 UI 进度反馈。 */
export async function processPage({
  projectId, project, page, settings, rawImg = null,
  prevContext = [], glossary = [], workContext = '', projectName = '', stylePrompt = '',
  onStage = null, shouldStop = null,
}) {
  if (!page) throw new CommandError('没有可处理的页面', { stage: '' });
  const steps = [];
  const outputs = {};
  const runIf = async (stage, fn) => {
    if (shouldStop?.()) throw new CommandError('已停止', { stage });
    if (stageStatus(page, project)[stage].done) return;
    onStage?.(stage);
    const result = await fn();
    outputs[stage] = result;
    steps.push({ stage, channel: result?.via || 'ok' });
  };

  await runIf('detect', () => detectPage({ projectId, page, settings }));
  await runIf('ocr', () => ocrPage({ projectId, page, settings, rawImg }));
  await runIf('inpaint', () => inpaintPage({ projectId, page, settings }));
  await runIf('translate', () => translatePage({
    projectId, project, page, settings, prevContext, glossary, workContext, projectName, stylePrompt,
  }));
  return { ok: true, steps, outputs };
}

export const COMMANDS = {
  'boxes.detect': detectPage,
  'ocr.run': ocrPage,
  'repair.apply': inpaintPage,
  'translation.apply': translatePage,
  'page.process': processPage,
};

export async function runCommand(name, params = {}) {
  const fn = COMMANDS[name];
  if (!fn) throw new CommandError(`未知命令: ${name}`);
  return fn(params);
}
