import {
  state, currentPage, currentBox, stageStatus, STAGE_KEYS,
  saveSettingsToStorage, loadTheme, applyTheme, history, cloneBoxes, cloneBox, isSfxKept,
} from './js/state.js';
import { api, escapeHtml, loadImage, readFileAsDataUrl } from './js/api.js';
import { pageReviewInfo, reviewBoxIds, pruneInvalidCandidateBoxes, nextQueuePageId } from './js/page-status.js';
import { STAGE_LABELS, planBatchExecution } from './js/batch-plan.js';
import { resolvePreviewMode, stepPreviewIndex, computePreviewStageMetrics } from './js/preview-mode.js';
import { hydrateIcons } from './js/icons.js';
import { PRESETS, autoFitBoxFont, drawTypesetText } from './js/typeset.js';
import { buildBubbleCollage } from './js/collage.js';
import { buildOcrCropTargets } from './js/ocr-crops.js';
import { repairCollageBoxes } from './js/collage-parse.js';
import { buildZipBlob, canvasToPngBytes } from './js/zip.js';
import { initCanvasEngine, autoCtx, paintCtx, maskCtx } from './js/canvas-engine.js';
import { routeAndFillBubbles, boxRectPx } from './js/white-bubble.js';
import { boxesInRegion, revertBoxesForRegion, boxPixelRects, imageDataHasPixels } from './js/region-undo.js';
import {
  showToast, showModalConfirm, showModalInput,
  renderPageList, renderBoxList, updateBoxSummary, syncTypesetInspector, renderGlossary, syncToolSelectionUI, formatBoxPreview,
} from './js/ui.js';

const els = {
  projectSelect: document.getElementById('projectSelect'),
  newProjectBtn: document.getElementById('newProjectBtn'),
  renameProjectBtn: document.getElementById('renameProjectBtn'),
  deleteProjectBtn: document.getElementById('deleteProjectBtn'),
  exportScriptBtn: document.getElementById('exportScriptBtn'),
  importScriptBtn: document.getElementById('importScriptBtn'),
  scriptImportInput: document.getElementById('scriptImportInput'),
  imageUploadInput: document.getElementById('imageUploadInput'),

  pipeline: document.getElementById('pipeline'),
  stagePageTitle: document.getElementById('stagePageTitle'),
  detectWorkerBtn: document.getElementById('detectWorkerBtn'),
  collageOcrBtn: document.getElementById('collageOcrBtn'),
  inpaintWorkerBtn: document.getElementById('inpaintWorkerBtn'),
  translatePageBtn: document.getElementById('translatePageBtn'),
  runAllBtn: document.getElementById('runAllBtn'),
  runBatchAllBtn: document.getElementById('runBatchAllBtn'),
  openPreviewBtn: document.getElementById('openPreviewBtn'),
  batchDialog: document.getElementById('batchDialog'),
  closeBatchBtn: document.getElementById('closeBatchBtn'),
  cancelBatchBtn: document.getElementById('cancelBatchBtn'),
  confirmBatchBtn: document.getElementById('confirmBatchBtn'),
  batchStageChecks: document.getElementById('batchStageChecks'),
  batchScopeGroup: document.getElementById('batchScopeGroup'),
  batchAutoDeps: document.getElementById('batchAutoDeps'),
  batchForceRerun: document.getElementById('batchForceRerun'),
  batchSummaryText: document.getElementById('batchSummaryText'),
  batchWarnings: document.getElementById('batchWarnings'),
  batchPagePreview: document.getElementById('batchPagePreview'),
  batchErrorChip: document.getElementById('batchErrorChip'),
  batchErrorCount: document.getElementById('batchErrorCount'),
  batchErrorPanel: document.getElementById('batchErrorPanel'),
  mangaPreviewOverlay: document.getElementById('mangaPreviewOverlay'),
  previewPageTitle: document.getElementById('previewPageTitle'),
  previewPageCounter: document.getElementById('previewPageCounter'),
  previewModePhoneBtn: document.getElementById('previewModePhoneBtn'),
  previewModeWebBtn: document.getElementById('previewModeWebBtn'),
  previewFitWidthBtn: document.getElementById('previewFitWidthBtn'),
  previewFitHeightBtn: document.getElementById('previewFitHeightBtn'),
  previewPrevBtn: document.getElementById('previewPrevBtn'),
  previewNextBtn: document.getElementById('previewNextBtn'),
  previewCloseBtn: document.getElementById('previewCloseBtn'),
  previewScrollArea: document.getElementById('previewScrollArea'),
  previewFrame: document.getElementById('previewFrame'),
  previewCanvas: document.getElementById('previewCanvas'),
  detectParamsBtn: document.getElementById('detectParamsBtn'),
  segmentBtn: document.getElementById('segmentBtn'),
  fullPageOcrBtn: document.getElementById('fullPageOcrBtn'),

  exportPngBtn: document.getElementById('exportPngBtn'),
  exportAllZipBtn: document.getElementById('exportAllZipBtn'),
  workerBadge: document.getElementById('workerBadge'),
  saveProjectBtn: document.getElementById('saveProjectBtn'),
  themeBtn: document.getElementById('themeBtn'),
  helpBtn: document.getElementById('helpBtn'),
  settingsBtn: document.getElementById('settingsBtn'),

  toolGrid: document.getElementById('toolGrid'),
  undoBtn: document.getElementById('undoBtn'),
  redoBtn: document.getElementById('redoBtn'),
  compareRawBtn: document.getElementById('compareRawBtn'),

  selOcrBtn: document.getElementById('selOcrBtn'),
  selInpaintBtn: document.getElementById('selInpaintBtn'),
  selTranslateBtn: document.getElementById('selTranslateBtn'),
  selSmartCleanBtn: document.getElementById('selSmartCleanBtn'),
  selDelBtn: document.getElementById('selDelBtn'),

  brushSizeInput: document.getElementById('brushSizeInput'),
  brushSizeVal: document.getElementById('brushSizeVal'),
  brushColorInput: document.getElementById('brushColorInput'),
  autoFillBtn: document.getElementById('autoFillBtn'),
  pickCloneBtn: document.getElementById('pickCloneBtn'),

  zoomOutBtn: document.getElementById('zoomOutBtn'),
  zoomLabel: document.getElementById('zoomLabel'),
  zoomInBtn: document.getElementById('zoomInBtn'),
  zoomFitBtn: document.getElementById('zoomFitBtn'),
  zoomWebBtn: document.getElementById('zoomWebBtn'),

  toggleAuto: document.getElementById('toggleAuto'),
  togglePaint: document.getElementById('togglePaint'),
  toggleMask: document.getElementById('toggleMask'),
  toggleTypeset: document.getElementById('toggleTypeset'),
  toggleBoxes: document.getElementById('toggleBoxes'),

  canvasViewport: document.getElementById('canvasViewport'),
  canvasTransform: document.getElementById('canvasTransform'),
  compositeCanvas: document.getElementById('compositeCanvas'),
  overlayCanvas: document.getElementById('overlayCanvas'),
  emptyHint: document.getElementById('emptyHint'),
  canvasHud: document.getElementById('canvasHud'),
  hudDim: document.getElementById('hudDim'),
  hudCoord: document.getElementById('hudCoord'),
  rawPeekPill: document.getElementById('rawPeekPill'),

  boxSummary: document.getElementById('boxSummary'),
  acceptPageBtn: document.getElementById('acceptPageBtn'),
  sortBoxesBtn: document.getElementById('sortBoxesBtn'),
  autoFitFontsBtn: document.getElementById('autoFitFontsBtn'),
  reOcrEmptyBtn: document.getElementById('reOcrEmptyBtn'),
  resetPageBtn: document.getElementById('resetPageBtn'),
  restorePageBtn: document.getElementById('restorePageBtn'),
  statusFilterGroup: document.getElementById('statusFilterGroup'),
  boxList: document.getElementById('boxList'),

  typesetEmpty: document.getElementById('typesetEmpty'),
  typesetForm: document.getElementById('typesetForm'),
  tsBoxTitle: document.getElementById('tsBoxTitle'),
  tsApplyAllBtn: document.getElementById('tsApplyAllBtn'),
  tsPresetGrid: document.getElementById('tsPresetGrid'),
  tsStyleGrid: document.getElementById('tsStyleGrid'),
  tsEmphasisText: document.getElementById('tsEmphasisText'),
  tsTextDepth: document.getElementById('tsTextDepth'),
  tsWritingMode: document.getElementById('tsWritingMode'),
  tsSfxMode: document.getElementById('tsSfxMode'),
  tsFontFamily: document.getElementById('tsFontFamily'),
  tsFontSize: document.getElementById('tsFontSize'),
  tsFontSizeVal: document.getElementById('tsFontSizeVal'),
  tsStrokeWidth: document.getElementById('tsStrokeWidth'),
  tsStrokeWidthVal: document.getElementById('tsStrokeWidthVal'),
  tsFillColor: document.getElementById('tsFillColor'),
  tsStrokeColor: document.getElementById('tsStrokeColor'),
  tsRotation: document.getElementById('tsRotation'),
  tsRotationVal: document.getElementById('tsRotationVal'),
  tsLineHeight: document.getElementById('tsLineHeight'),
  tsLineHeightVal: document.getElementById('tsLineHeightVal'),

  workContextInput: document.getElementById('workContextInput'),
  extractGlossBtn: document.getElementById('extractGlossBtn'),
  stylePromptInput: document.getElementById('stylePromptInput'),
  sfxModeSelect: document.getElementById('sfxModeSelect'),
  glossSource: document.getElementById('glossSource'),
  glossTarget: document.getElementById('glossTarget'),
  glossNote: document.getElementById('glossNote'),
  addGlossBtn: document.getElementById('addGlossBtn'),
  glossaryList: document.getElementById('glossaryList'),

  pageList: document.getElementById('pageList'),
  pageQueueFilter: document.getElementById('pageQueueFilter'),
  reviewPageCount: document.getElementById('reviewPageCount'),
  pageCount: document.getElementById('pageCount'),
  statusText: document.getElementById('statusText'),

  settingsDialog: document.getElementById('settingsDialog'),
  uiStyleSelect: document.getElementById('uiStyleSelect'),
  closeSettingsBtn: document.getElementById('closeSettingsBtn'),
  saveSettingsBtn: document.getElementById('saveSettingsBtn'),
  batchOcrInput: document.getElementById('batchOcrInput'),
  apiKeyInput: document.getElementById('apiKeyInput'),
  baseUrlInput: document.getElementById('baseUrlInput'),
  chatModelInput: document.getElementById('chatModelInput'),
  fetchModelsBtn: document.getElementById('fetchModelsBtn'),
  modelSelect: document.getElementById('modelSelect'),
  workerUrlInput: document.getElementById('workerUrlInput'),
  workerTokenInput: document.getElementById('workerTokenInput'),
  inpaintWorkerUrlInput: document.getElementById('inpaintWorkerUrlInput'),
  inpaintModeSelect: document.getElementById('inpaintModeSelect'),
  presetLocalWorkerBtn: document.getElementById('presetLocalWorkerBtn'),
  testWorkerBtn: document.getElementById('testWorkerBtn'),
  workerStatusBox: document.getElementById('workerStatusBox'),
  envKeyHint: document.getElementById('envKeyHint'),
  rawOcrOutput: document.getElementById('rawOcrOutput'),

  detectParamsDialog: document.getElementById('detectParamsDialog'),
  closeDetectParamsBtn: document.getElementById('closeDetectParamsBtn'),
  saveDetectParamsBtn: document.getElementById('saveDetectParamsBtn'),
  detectConfInput: document.getElementById('detectConfInput'),
  detectConfVal: document.getElementById('detectConfVal'),
  detectDilateInput: document.getElementById('detectDilateInput'),
  detectDilateVal: document.getElementById('detectDilateVal'),
  detectDenoiseInput: document.getElementById('detectDenoiseInput'),

  helpDialog: document.getElementById('helpDialog'),
  closeHelpBtn: document.getElementById('closeHelpBtn'),

  phonePairBtn: document.getElementById('phonePairBtn'),
  phoneCheckBtn: document.getElementById('phoneCheckBtn'),
  phoneForgetBtn: document.getElementById('phoneForgetBtn'),
  phoneNodeStatus: document.getElementById('phoneNodeStatus'),
  phonePairDialog: document.getElementById('phonePairDialog'),
  closePhonePairBtn: document.getElementById('closePhonePairBtn'),
  phonePairQr: document.getElementById('phonePairQr'),
  phonePairStatus: document.getElementById('phonePairStatus'),
  phoneModelsHint: document.getElementById('phoneModelsHint'),
  phoneModelsPrepareBtn: document.getElementById('phoneModelsPrepareBtn'),
  phonePairRefreshBtn: document.getElementById('phonePairRefreshBtn'),
  phonePairCancelBtn: document.getElementById('phonePairCancelBtn'),
};

// 界面风格：studio（新版）| classic（经典 Editorial 纸感）
const UI_STYLE_KEY = 'open_translator_ui_style_v1';
const UI_STYLE = document.documentElement.dataset.uiStyle === 'classic' ? 'classic' : 'studio';
(function guardUiStyleRoute() {
  let saved = null;
  try { saved = localStorage.getItem(UI_STYLE_KEY); } catch { /* ignore */ }
  if (UI_STYLE === 'classic') {
    if (saved === 'studio') location.replace('/');
    else if (!saved) { try { localStorage.setItem(UI_STYLE_KEY, 'classic'); } catch { /* ignore */ } }
  } else if (saved === 'classic') {
    location.replace('/classic.html');
  }
})();

let runningBatch = false;
let busyStage = null; // 'detect' | 'ocr' | 'inpaint' | 'translate' | null
let lastStageError = ''; // 最近一次阶段失败的说明（批量处理用来记录失败原因）

function setStatus(msg) {
  els.statusText.textContent = msg;
  els.statusText.dataset.tone = /失败|错误|不可用/.test(msg) ? 'error' : '';
}

function setSaveState(s) {
  els.saveProjectBtn.dataset.state = s;
  els.saveProjectBtn.querySelector('.label').textContent = {
    saved: '已保存',
    dirty: '未保存',
    saving: '保存中…',
    error: '保存失败',
  }[s];
}

function markDirty() {
  if (!state.project) return;
  const ver = ++state.editVer;
  state.dirtyProject = true;
  setSaveState('dirty');
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(async () => {
    setSaveState('saving');
    try {
      await saveProjectNow({ silent: true });
      if (ver === state.editVer) state.dirtyProject = false;
      else setSaveState('dirty');
    } catch {
      setSaveState('error');
    }
  }, 900);
}

async function flushDirtyLayers() {
  const page = currentPage();
  if (!page || !state.project) return;
  if (state.dirtyPaint) {
    const res = await api(`/api/projects/${state.project.id}/pages/${page.id}/paint`, {
      method: 'PUT',
      body: JSON.stringify({ dataUrl: state.paintCanvas.toDataURL('image/png') }),
    });
    page.paintFile = res.paintFile;
    state.dirtyPaint = false;
  }
  if (state.dirtyAuto) {
    const res = await api(`/api/projects/${state.project.id}/pages/${page.id}/auto-inpaint`, {
      method: 'PUT',
      body: JSON.stringify({ dataUrl: state.autoCanvas.toDataURL('image/png') }),
    });
    page.autoInpaintFile = res.autoInpaintFile;
    state.dirtyAuto = false;
  }
}

let saveInFlight = null;
async function saveProjectNow({ silent = false } = {}) {
  if (!state.project) return;
  if (saveInFlight) {
    await saveInFlight.catch(() => {});
  }
  clearTimeout(state.saveTimer);
  const saveVer = state.editVer;
  const projectSnapshot = state.project;
  projectSnapshot.workContext = els.workContextInput.value.trim();
  projectSnapshot.stylePrompt = els.stylePromptInput.value;
  const run = (async () => {
    await flushDirtyLayers();
    await api(`/api/projects/${projectSnapshot.id}`, {
      method: 'PUT',
      body: JSON.stringify(projectSnapshot),
    });
    if (saveVer === state.editVer) {
      state.dirtyProject = false;
      setSaveState('saved');
    } else {
      state.dirtyProject = true;
      setSaveState('dirty');
    }
    if (!silent) setStatus('工程与修补层已保存');
  })();
  saveInFlight = run;
  try {
    await run;
  } finally {
    if (saveInFlight === run) saveInFlight = null;
  }
}

function renderBatchErrors() {
  const pages = state.project?.pages || [];
  const errPages = pages
    .map((page, index) => ({ page, index }))
    .filter(({ page }) => page.batchError && page.batchError.message);
  if (els.batchErrorCount) els.batchErrorCount.textContent = String(errPages.length);
  els.batchErrorChip?.classList.toggle('hidden', errPages.length === 0);
  if (!els.batchErrorPanel) return;
  if (!errPages.length) {
    els.batchErrorPanel.classList.add('hidden');
    els.batchErrorPanel.innerHTML = '';
    if (state.pageQueueFilter === 'error') {
      state.pageQueueFilter = 'all';
      els.pageQueueFilter?.querySelectorAll('[data-page-filter]').forEach((c) => c.classList.toggle('active', c.dataset.pageFilter === 'all'));
    }
    return;
  }
  els.batchErrorPanel.classList.remove('hidden');
  els.batchErrorPanel.innerHTML = `<div class="batch-error-head"><span>批量错误 ${errPages.length} 页（已跳过继续）</span><button type="button" class="batch-error-clear" data-clear-batch-errors title="清除错误提示">清除</button></div>`
    + errPages.map(({ page, index }) => {
      const e = page.batchError || {};
      const stageLabel = e.stageLabel || STAGE_LABELS[e.stage] || '处理';
      return `<button type="button" class="batch-error-item" data-error-page="${escapeHtml(page.id)}" title="点击跳转到该页查看"><b>P${index + 1}</b> ${escapeHtml(page.originalFilename || '')} · ${escapeHtml(stageLabel)}：${escapeHtml(e.message || '失败')}</button>`;
    }).join('');
}

function clearPageError(page, stage = null) {
  if (!page?.batchError) return;
  if (stage && page.batchError.stage !== stage) return;
  delete page.batchError;
  renderBatchErrors();
}

function renderPipeline() {
  renderBatchErrors();
  const page = currentPage();
  const st = stageStatus(page);
  const next = STAGE_KEYS.find((k) => !st[k].done);
  els.pipeline.classList.toggle('no-page', !page);
  if (els.stagePageTitle) {
    const pages = state.project?.pages || [];
    const idx = pages.findIndex((p) => p.id === page?.id);
    els.stagePageTitle.textContent = page ? `P${idx + 1} · ${page.originalFilename}` : '未选择页面';
  }

  STAGE_KEYS.forEach((k) => {
    const li = els.pipeline.querySelector(`[data-stage="${k}"]`);
    const btn = li.querySelector('button');
    li.classList.toggle('done', st[k].done);
    li.classList.toggle('next', !!page && k === next && !busyStage);
    li.classList.toggle('running', busyStage === k);
    btn.disabled = !page || Boolean(busyStage) || runningBatch;
    li.querySelector('small').textContent = st[k].meta;
  });

  const allDone = !!page && !next;
  els.runAllBtn.disabled = !page || allDone || Boolean(busyStage) || runningBatch;
  els.runAllBtn.textContent = runningBatch ? '批量处理中…' : allDone ? (st.noText ? '本页无对白' : '本页已完成') : next && next !== 'detect' ? '继续处理' : '处理本页';
}

function switchTab(tabName) {
  document.querySelectorAll('.tab-btn').forEach((b) => {
    const active = b.dataset.tab === tabName;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.tab-pane').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });
}

function selectTool(toolName) {
  state.tool = toolName;
  state.clonePicking = false;
  syncToolSelectionUI(els);
  canvas.requestOverlay();
  if (toolName === 'clone' && !state.cloneSource) {
    setStatus('仿制图章：按住 Alt+点击（或点上方「设取样点」）吸取干净网点');
  }
  if (toolName === 'region-undo') {
    setStatus('智能框选撤回：在画布上拖框选住要撤回的气泡区域，只还原区域内对象的翻译 / 修图 / 排版，区域外成果保持不变');
  }
}

const canvas = initCanvasEngine(
  {
    viewport: els.canvasViewport,
    transformEl: els.canvasTransform,
    compositeCanvas: els.compositeCanvas,
    overlayCanvas: els.overlayCanvas,
    hudDim: els.hudDim,
    hudCoord: els.hudCoord,
    rawPeekPill: els.rawPeekPill,
  },
  {
    onZoomChange(z) {
      els.zoomLabel.textContent = `${Math.round(z * 100)}%`;
    },
    onBoxSelected(boxId, opts = {}) {
      els.boxList.querySelectorAll('.box-card').forEach((c) => c.classList.toggle('active', c.dataset.boxId === boxId));
      syncTypesetInspector(els);
      syncToolSelectionUI(els);
      if (opts.scrollCard && boxId) {
        els.boxList.querySelector(`[data-box-id="${boxId}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    },
    onBoxDoubleClick(boxId) {
      state.selectedBoxId = boxId;
      switchTab('translate');
      const card = els.boxList.querySelector(`[data-box-id="${boxId}"]`);
      card?.querySelector('textarea.dst')?.focus();
    },
    onBoxesChanged() {
      renderBoxList(els);
      renderPageList(els);
      renderPipeline();
      syncTypesetInspector(els);
      syncToolSelectionUI(els);
    },
    onColorPicked(hex) {
      els.brushColorInput.value = hex;
      document.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('active', s.dataset.color === hex));
      setStatus(`已吸取颜色 ${hex}`);
    },
    onCloneSampled(pt) {
      setStatus(`图章取样点已设在 (${Math.round(pt.px)}, ${Math.round(pt.py)})，可直接涂抹修补`);
    },
    onRegionUndoSelect(region) {
      applyRegionUndo(region);
    },
    onRegionUndoCancel() {
      setStatus('框选区域太小已取消：请拖出一个覆盖目标气泡的选框');
    },
    onMutate() {
      renderPipeline();
      markDirty();
    },
  }
);

history.onChange = () => {
  els.undoBtn.disabled = !history.canUndo();
  els.redoBtn.disabled = !history.canRedo();
};

async function refreshWorkerHealth(quiet = true, override = null) {
  const cfg = override || state.settings;
  try {
    const headers = cfg.workerToken ? { 'x-worker-token': cfg.workerToken } : undefined;
    const info = await api(`/api/worker/health?url=${encodeURIComponent(cfg.workerUrl || 'http://127.0.0.1:8765')}`, { headers });
    if (info.online === false) throw new Error(info.error || '视觉节点离线');
    const ctd = info.models?.ctd ? 'CTD' : 'OpenCV';
    const lama = info.models?.lama ? 'LaMa' : 'Telea';
    const backend = info.executionProvider || (info.onnxruntime ? 'CPUExecutionProvider' : 'OpenCV fallback');
    const runtime = info.onnxruntime ? `ORT ${info.onnxruntime}` : '无 ONNX Runtime';
    const memoryMode = info.lowMemMode ? '低内存模式' : '常规内存';
    const rtt = Number.isFinite(info.roundTripMs) ? `延迟 ${info.roundTripMs}ms` : '';
    const authHint = info.authRequired ? (cfg.workerToken ? '已配对' : '需填写配对码') : '免密';
    els.workerBadge.dataset.online = 'true';
    els.workerBadge.querySelector('.label').textContent = `${ctd}+${lama}`;
    els.workerStatusBox.textContent = `连接成功 (${info.machine || info.platform || 'unknown'}) | ${runtime} | ${backend} | ${memoryMode} | ${authHint}${rtt ? ' | ' + rtt : ''} | CTD: ${info.models?.ctd ? '已就绪' : 'OpenCV兜底'} | LaMa: ${info.models?.lama ? info.models.lamaFile : 'Telea兜底'}`;
    return info;
  } catch (err) {
    els.workerBadge.dataset.online = 'false';
    els.workerBadge.querySelector('.label').textContent = '节点离线';
    if (!quiet) els.workerStatusBox.textContent = `连接失败: ${err.message}`;
    return null;
  }
}

let phonePollTimer = null;
let phonePairStartedAt = 0;

/** 手机算力（懒人接入）：状态行与模型清单渲染 */
async function refreshPhoneNodeStatus() {
  if (!els.phoneNodeStatus) return null;
  try {
    const st = await api('/api/phone/status');
    if (st.paired && st.node) {
      els.phoneNodeStatus.textContent = `已配对手机：${st.node.device || '手机'} · http://${st.node.ip}:${st.node.port}（节点版本 ${st.node.version || '未知'}）`;
      if (els.phoneForgetBtn) els.phoneForgetBtn.disabled = false;
    } else {
      els.phoneNodeStatus.textContent = '未配对手机：点「连接手机」显示二维码，用手机 App 扫码即可自动配置地址与模型。';
      if (els.phoneForgetBtn) els.phoneForgetBtn.disabled = true;
    }
    return st;
  } catch (err) {
    els.phoneNodeStatus.textContent = `手机配对状态获取失败：${err.message}`;
    return null;
  }
}

function renderPhoneModels(models) {
  if (!els.phoneModelsHint) return;
  const parts = (models || []).map((m) => `${m.label} ${m.exists ? '已就绪' : (m.downloading ? `下载中 ${m.total ? Math.floor((m.received / m.total) * 100) + '%' : '…'}` : '缺失')}`);
  els.phoneModelsHint.textContent = `模型状态：${parts.join(' · ') || '无'}`;
  if (els.phoneModelsPrepareBtn) {
    const missing = (models || []).some((m) => !m.exists && !m.downloading);
    els.phoneModelsPrepareBtn.classList.toggle('hidden', !missing);
  }
}

function stopPhonePolling() {
  if (phonePollTimer) { clearInterval(phonePollTimer); phonePollTimer = null; }
}

function startPhonePolling() {
  stopPhonePolling();
  phonePollTimer = setInterval(async () => {
    let st;
    try { st = await api('/api/phone/status'); } catch { return; }
    renderPhoneModels(st.models);
    if (st.paired && st.node && Number(st.node.pairedAt || 0) >= phonePairStartedAt - 3000) {
      stopPhonePolling();
      // 配对成功：自动填入节点地址与令牌（之后切框/修图自动走手机）
      state.settings.workerUrl = `http://${st.node.ip}:${st.node.port}`;
      state.settings.inpaintWorkerUrl = '';
      state.settings.workerToken = st.node.token || '';
      saveSettingsToStorage(state.settings);
      els.workerUrlInput.value = state.settings.workerUrl;
      els.inpaintWorkerUrlInput.value = '';
      els.workerTokenInput.value = state.settings.workerToken;
      els.phonePairStatus.textContent = `已连接手机：${st.node.device || '手机'}（${st.node.ip}:${st.node.port}），地址与令牌已自动填好，之后切框/修图自动走手机算力。`;
      showToast(`手机已连接：${st.node.device || st.node.ip}`, 'success');
      refreshPhoneNodeStatus();
      refreshWorkerHealth(false);
      setTimeout(() => { if (els.phonePairDialog?.open) els.phonePairDialog.close(); }, 900);
    } else if (st.offer && Number(st.offer.expiresAt || 0) > 0 && Number(st.offer.expiresAt) < Date.now()) {
      els.phonePairStatus.textContent = '二维码已过期，请点「重新生成二维码」。';
    }
  }, 1500);
}

async function startPhonePairing() {
  stopPhonePolling();
  phonePairStartedAt = Date.now();
  els.phonePairQr.innerHTML = '';
  delete els.phonePairQr.dataset.payload;
  els.phonePairStatus.textContent = '正在生成配对二维码…';
  try {
    const res = await api('/api/phone/pair/start', { method: 'POST', body: JSON.stringify({}) });
    els.phonePairQr.innerHTML = res.qrSvg;
    els.phonePairQr.dataset.payload = res.qrPayload;
    renderPhoneModels(res.models);
    els.phonePairStatus.textContent = `请用手机 App 扫码（电脑地址 ${(res.ips || []).join(' / ')}，端口 ${res.port}，二维码 10 分钟内有效）`;
    startPhonePolling();
  } catch (err) {
    els.phonePairStatus.textContent = `生成配对二维码失败：${err.message}`;
  }
}

async function closePhonePairDialog() {
  stopPhonePolling();
  try { await api('/api/phone/pair/cancel', { method: 'POST', body: JSON.stringify({}) }); } catch { /* ignore */ }
  if (els.phonePairDialog?.open) els.phonePairDialog.close();
}

async function openPhonePairDialog() {
  if (!els.phonePairDialog) return;
  if (!els.phonePairDialog.open) els.phonePairDialog.showModal();
  await startPhonePairing();
}

async function refreshProjects(selectId = null) {
  const { projects } = await api('/api/projects');
  state.projects = projects;
  if (projects.length === 0) {
    const { project } = await api('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ name: '默认漫画工程' }),
    });
    state.projects = [{ id: project.id, name: project.name, pageCount: 0 }];
    selectId = project.id;
  }
  els.projectSelect.innerHTML = state.projects
    .map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`)
    .join('');
  const targetId = selectId && state.projects.some((p) => p.id === selectId) ? selectId : (state.project?.id && state.projects.some((p) => p.id === state.project.id) ? state.project.id : state.projects[0].id);
  els.projectSelect.value = targetId;
  await loadProject(targetId);
}

async function loadProject(projectId) {
  if (state.project && (state.dirtyProject || state.dirtyPaint || state.dirtyAuto)) {
    await saveProjectNow({ silent: true }).catch(() => {});
  }
  history.clear();
  const { project } = await api(`/api/projects/${projectId}`);
  let repairedOcrPages = 0;
  for (const pg of project.pages || []) {
    if (repairCollageBoxes(pg) > 0) repairedOcrPages++;
  }
  state.project = project;
  state.selectedBoxId = null;
  els.workContextInput.value = project.workContext || '';
  els.stylePromptInput.value = project.stylePrompt || '';
  els.sfxModeSelect.value = project.sfxMode || 'translate';
  renderGlossary(els);

  if (project.pages.length > 0) {
    const keepPage = project.pages.find((p) => p.id === state.pageId)?.id || project.pages[0].id;
    await selectPage(keepPage, { skipFlush: true, resetZoom: true });
  } else {
    state.pageId = null;
    state.rawImg = null;
    els.canvasTransform.classList.add('hidden');
    els.canvasHud.classList.add('hidden');
    els.emptyHint.classList.remove('hidden');
    renderPageList(els);
    renderBoxList(els);
    syncTypesetInspector(els);
    renderPipeline();
    els.rawOcrOutput.textContent = '（尚未导入图源）';
  }
  if (repairedOcrPages > 0) {
    try { await saveProjectNow({ silent: true }); } catch { /* ignore */ }
    renderPageList(els);
    renderBatchErrors();
    showToast(`已自动修复 ${repairedOcrPages} 页识字编号错位（原文与译文已归位，可继续处理）`, 'info', 5200);
  }
}

async function selectPage(pageId, { skipFlush = false, resetZoom = false } = {}) {
  if (!skipFlush && (state.dirtyProject || state.dirtyPaint || state.dirtyAuto)) {
    try {
      await saveProjectNow({ silent: true });
    } catch (err) {
      setSaveState('error');
      showToast(`切换页面前保存失败，已留在当前页以免丢失改动：${err.message || err}`, 'error', 4200);
      return;
    }
  }
  // 历史按页分组：切页不丢上一页的撤回记录（撤回后可直接复用 OCR / 译文）
  history.setPage(pageId);
  state.pageId = pageId;
  state.selectedBoxId = null;
  state.cloneSource = null;
  state.dirtyPaint = false;
  state.dirtyAuto = false;
  renderPageList(els);
  renderPipeline();

  const page = currentPage();
  if (!page) return;

  setStatus(`加载页面: ${page.originalFilename}...`);
  await canvas.loadPageImages(page, { resetZoom });
  els.emptyHint.classList.add('hidden');
  els.canvasTransform.classList.remove('hidden');
  els.canvasHud.classList.remove('hidden');
  els.rawOcrOutput.textContent = page.ocrRawText || '（本页尚未执行 OCR）';

  renderBoxList(els);
  syncTypesetInspector(els);
  syncToolSelectionUI(els);
  if (page.boxes?.length) selectBoxById(page.boxes[0].id, { scroll: false });
  renderPipeline();
  setStatus(`已加载 ${page.originalFilename} (${state.rawImg.naturalWidth}×${state.rawImg.naturalHeight})`);
}

// -------------------- 4 大流程核心动作 --------------------
async function runDetectStage(page = currentPage(), { askOverwrite = true } = {}) {
  if (!page) { lastStageError = '未选择页面'; showToast('请先导入并选中一页漫画', 'error'); return false; }
  if (askOverwrite && page.boxes.some((b) => (b.translatedText || '').trim())) {
    const ok = await showModalConfirm({
      title: '重新切框确认',
      message: '重新切框将替换本页现有的气泡框与译文内容（若未检测到气泡，会自动保留原框与译文），确定继续吗？',
      confirmText: '重新切框',
      danger: true,
    });
    if (!ok) { lastStageError = '已取消重新切框'; return false; }
  }

  const beforeBoxes = cloneBoxes(page.boxes);
  busyStage = 'detect';
  renderPipeline();
  setStatus('正在调用 CTD 检测气泡与文字掩码...');
  try {
    const res = await api('/api/worker/detect', {
      method: 'POST',
      body: JSON.stringify({
        projectId: state.project.id,
        pageId: page.id,
        workerUrl: state.settings.workerUrl,
        workerToken: state.settings.workerToken || '',
        confThreshold: Number(state.settings.detectConf ?? 0.38),
        maskDilate: Number(state.settings.detectDilate ?? 3),
        denoiseScreentone: Boolean(state.settings.detectDenoise),
      }),
    });
    const detectedBoxes = res.page?.boxes || res.boxes || [];
    // P0 数据丢失保护：检测 0 框时保留原框与译文，并确保磁盘状态没有被空框覆盖
    const preserved = Boolean(res.preserved) || (detectedBoxes.length === 0 && page.boxes.length > 0);
    if (!preserved) page.boxes = detectedBoxes;
    if (typeof res.page?.noText === 'boolean') page.noText = res.page.noText;
    page.maskFile = res.page?.maskFile || page.maskFile;
    if (page.id === state.pageId) {
      if (!preserved) {
        history.push({ type: 'boxes', before: beforeBoxes, after: cloneBoxes(page.boxes), label: 'CTD 切框' });
      }
      maskCtx.clearRect(0, 0, state.maskCanvas.width, state.maskCanvas.height);
      await canvas.loadLayerIfExists(page.maskFile, 'mask', maskCtx);
      canvas.requestComposite();
      renderBoxList(els);
    }
    if (preserved) {
      await saveProjectNow({ silent: true });
      showToast('CTD 未检测到气泡，已保留本页原有气泡与译文', 'info', 4500);
      setStatus('切框完成：未检测到新气泡，已保留原有框');
    } else if (page.noText) {
      showToast('本页未检测到对白气泡，已标为「无对白页」：批量处理会跳过，导出保留原图', 'info', 5000);
      setStatus('切框完成：未检测到对白气泡，已标记为无对白页（可手动画框或重跑切框恢复）');
    } else {
      const rttText = Number.isFinite(res.roundTripMs) ? ` / 含传输 ${res.roundTripMs}ms` : '';
      setStatus(`切框完成 (${res.engine}, 推理 ${res.elapsedMs || 0}ms${rttText})：检测到 ${page.boxes.length} 个气泡`);
    }
    renderPageList(els);
    clearPageError(page, 'detect');
    return true;
  } catch (err) {
    lastStageError = err.message || '切框请求失败';
    showToast(`切框失败: ${err.message}`, 'error');
    setStatus(`切框失败: ${err.message}`);
    return false;
  } finally {
    busyStage = null;
    renderPipeline();
  }
}

async function runSegmentStage(page = currentPage()) {
  if (!page) { showToast('请先导入并选中一页漫画', 'error'); return false; }
  if (!page.boxes?.length) { showToast('请先切框或手动画框', 'error'); return false; }
  const beforeBoxes = cloneBoxes(page.boxes);
  busyStage = 'detect';
  renderPipeline();
  setStatus('正在按气泡轮廓识别文字区域（形状 + 文字块）...');
  try {
    const res = await api('/api/worker/segment', {
      method: 'POST',
      body: JSON.stringify({
        projectId: state.project.id,
        pageId: page.id,
        workerUrl: state.settings.workerUrl,
        workerToken: state.settings.workerToken || '',
      }),
    });
    if (Array.isArray(res.page?.boxes)) page.boxes = res.page.boxes;
    if (res.page?.regionsFile) page.regionsFile = res.page.regionsFile;
    const W = state.rawImg?.naturalWidth || page.width || 0;
    const H = state.rawImg?.naturalHeight || page.height || 0;
    for (const box of page.boxes) autoFitBoxFont(box, W, H);
    history.push({ type: 'boxes', before: beforeBoxes, after: cloneBoxes(page.boxes), label: '重识气泡区域' });
    canvas.requestComposite();
    renderBoxList(els);
    renderPipeline();
    await saveProjectNow({ silent: true });
    const st = res.stats || {};
    const splitCount = Object.keys(res.splits || {}).length;
    const shapeCount = page.boxes.filter((b) => b.shape?.profile).length;
    showToast(`气泡区域识别完成：${st.regions ?? page.boxes.length} 个区域（${shapeCount} 个带形状${splitCount ? `，拆分了 ${splitCount} 个并框` : ''}）`, 'info', 4200);
    setStatus(`区域识别完成：${st.regions ?? page.boxes.length} 个区域 / ${st.bubbles ?? 0} 气泡 / ${st.noBubble ?? 0} 无气泡${splitCount ? ` / 拆分 ${splitCount} 框（已标记需复核）` : ''}`);
    return true;
  } catch (err) {
    showToast(`区域识别失败: ${err.message}`, 'error');
    setStatus(`区域识别失败: ${err.message}`);
    return false;
  } finally {
    busyStage = null;
    renderPipeline();
  }
}

async function runOcrStage(page = currentPage(), { targetBoxIds = null, force = false } = {}) {
  if (!page || !page.boxes.length) {
    lastStageError = page ? '本页没有气泡框' : '未选择页面';
    showToast('请先切框或手动画框', 'error');
    return false;
  }
  const beforeBoxes = cloneBoxes(page.boxes);
  busyStage = 'ocr';
  renderPipeline();
  setStatus(targetBoxIds ? '正在重识选中气泡...' : '正在准备气泡裁图并批量拼版识别...');
  try {
    try {
      // 裁图在电脑浏览器本地完成：手机算力节点只提供 /detect /inpaint，不提供 /crops（ADR-16）。
      setStatus('正在本地裁切气泡图片...');
      const cropTargets = buildOcrCropTargets(state.rawImg, page.boxes, targetBoxIds, { split: true });
      setStatus(targetBoxIds ? '正在重识选中气泡...' : '正在准备气泡裁图并批量拼版识别...');
      const res = await api('/api/ocr-bubbles', {
        method: 'POST',
        body: JSON.stringify({
          projectId: state.project.id,
          pageId: page.id,
          boxes: page.boxes,
          boxIds: targetBoxIds || undefined,
          force: force || undefined,
          batch: Boolean(state.settings.batchOcr),
          baseUrl: state.settings.baseUrl,
          workerUrl: state.settings.workerUrl,
          workerToken: state.settings.workerToken || '',
          cropTargets,
        }),
      });
      // 核心修复：务必将服务端识别回填的 boxes 同步回前端内存对象！
      if (Array.isArray(res.page?.boxes)) {
        page.boxes = res.page.boxes;
      }
      // 白泡 CV 补检候选：OCR 验证为空/噪声的候选框在这里剪掉（CTD 框与人工框不动）
      if (!targetBoxIds) {
        const pruned = pruneInvalidCandidateBoxes(page.boxes);
        if (pruned.dropped.length) {
          page.boxes = pruned.boxes;
          await saveProjectNow({ silent: true });
          showToast(`已剔除 ${pruned.dropped.length} 个未读出文字的候选框（白泡补检）`, 'info', 4000);
        }
      }
      page.ocrRawText = res.page?.ocrRawText || '';
      page.ocrCache = res.page?.ocrCache || null;
      if (page.id === state.pageId) {
        history.push({
          type: 'boxes',
          before: beforeBoxes,
          after: cloneBoxes(page.boxes),
          label: targetBoxIds ? '单框重识' : 'OCR 识字',
          scope: targetBoxIds && targetBoxIds.length === 1
            ? { type: 'box', boxId: String(targetBoxIds[0]) }
            : undefined,
        });
        els.rawOcrOutput.textContent = page.ocrRawText || '（空返回）';
        renderBoxList(els);
        syncTypesetInspector(els);
      }
      renderPageList(els);
      const s = res.stats || {};
      const statParts = [];
      if (s.batches || s.cloudRequests) {
        statParts.push(`云端 ${s.billedPages ?? 0} 页 / ${s.cloudRequests ?? 0} 次`);
        if (s.cached) statParts.push(`缓存命中 ${s.cached}`);
        if (s.skippedBlank) statParts.push(`空白跳过 ${s.skippedBlank}`);
        if (s.fallbackParts) statParts.push(`单泡补识 ${s.fallbackParts} 块`);
        if (s.guardRetries) statParts.push(`截断重试 ${s.guardRetries} 块`);
      }
      const errItems = (res.results || []).filter((r) => r.via === 'error' || r.error);
      const emptyLeft = (res.results || []).filter((r) => !r.text).length;
      if (errItems.length) {
        showToast(`有 ${errItems.length} 个气泡 OCR 失败：${errItems[0].error || '未知错误'}`, 'error', 5000);
      } else if (emptyLeft > 0) {
        showToast(`识字完成 ${res.updated}/${res.total}（${emptyLeft} 个未检出文字，可调框后单点「重识」）`, 'info', 4500);
      }
      setStatus(`识字完成：更新 ${res.updated}/${res.total} 个气泡原文${statParts.length ? `（${statParts.join('，')}）` : ''}`);
      clearPageError(page, 'ocr');
      return true;
    } catch (bubbleErr) {
      // 只有视觉节点不可达才回退拼图；云端 Key/计费等错误直接暴露，避免二次调用云端
      const workerDown = /无法连接视觉节点|连接视觉节点超时/.test(String(bubbleErr.message || ''));
      if (targetBoxIds || !workerDown) throw bubbleErr;
      setStatus(`视觉节点离线 (${bubbleErr.message})，回退编号拼图模式...`);
    }

    // 视觉节点离线兜底拼图 OCR
    const collage = buildBubbleCollage(state.rawImg, page.boxes);
    const res = await api('/api/ocr-collage', {
      method: 'POST',
      body: JSON.stringify({
        collageDataUrl: collage.dataUrl,
        boxIds: collage.boxIds,
        boxOrders: collage.boxOrders,
        baseUrl: state.settings.baseUrl,
      }),
    });
    const map = new Map((res.items || []).map((it) => [it.id, it.text]));
    let filled = 0;
    for (const b of page.boxes) {
      const txt = map.get(b.id);
      if (txt) { b.originalText = txt; filled++; }
    }
    page.ocrRawText = res.rawText || '';
    page.ocrCache = null;
    if (page.id === state.pageId) {
      history.push({ type: 'boxes', before: beforeBoxes, after: cloneBoxes(page.boxes), label: '拼图 OCR' });
      els.rawOcrOutput.textContent = page.ocrRawText || '（空返回）';
      renderBoxList(els);
    }
    await saveProjectNow({ silent: true });
    renderPageList(els);
    setStatus(`拼图 OCR 完成：已回填 ${filled}/${page.boxes.length} 个气泡原文`);
    clearPageError(page, 'ocr');
    return true;
  } catch (err) {
    lastStageError = err.message || 'OCR 请求失败';
    showToast(`OCR 失败: ${err.message}`, 'error');
    setStatus(`OCR 失败: ${err.message}`);
    return false;
  } finally {
    busyStage = null;
    renderPipeline();
  }
}

async function runInpaintStage(page = currentPage(), { targetIds = null } = {}) {
  if (!page) { showToast('请先导入并选中一页漫画', 'error'); return false; }
  // 自动修复模式：full = 全自动修复（所有框走完整修复流程，质量优先）；fast = 白泡浏览器直填（省一次节点往返）
  const inpaintMode = state.settings.inpaintMode === 'fast' ? 'fast' : 'full';
  const fullAuto = inpaintMode !== 'fast';
  if (!targetIds && !page.boxes.length) {
    lastStageError = '本页没有气泡框';
    showToast('本页还没有气泡框，请先切框或手动画框', 'info');
    return false;
  }
  busyStage = 'inpaint';
  renderPipeline();
  setStatus(targetIds ? '正在对选中气泡执行局部修补...' : fullAuto ? '正在执行全自动修复（完整流程：气泡区域裁剪 + 字形掩码 + LaMa 模型修补 + 残字自检）...' : '正在执行分级修图（浏览器纯白直填 + 复杂网点模型修补）...');
  // 零传输第一层（仅快速模式）：浏览器侧分类 + 纯白气泡直填（ADR-01/05），只把非白框送视觉节点
  let localRoute = null;
  let localAutoCanvas = null;
  let remainingBoxes = page.boxes;
  let flatCount = 0;
  let textureCount = 0;
  let sfxCount = 0;
  try {
    if (!targetIds && !fullAuto && page.id === state.pageId && state.rawImg) {
      const W = state.rawImg.naturalWidth, H = state.rawImg.naturalHeight;
      const off = document.createElement('canvas');
      off.width = W; off.height = H;
      const octx = off.getContext('2d', { willReadFrequently: true });
      octx.drawImage(state.rawImg, 0, 0, W, H);
      const imgData = octx.getImageData(0, 0, W, H);
      localRoute = routeAndFillBubbles(imgData, W, H, page.boxes, { projectSfxMode: state.project?.sfxMode || 'translate' });
      flatCount = localRoute.stats.flatCount;
      textureCount = localRoute.stats.textureCount;
      sfxCount = localRoute.stats.sfxCount;

      if (flatCount > 0) {
        octx.putImageData(imgData, 0, 0);
        localAutoCanvas = document.createElement('canvas');
        localAutoCanvas.width = W; localAutoCanvas.height = H;
        const lctx = localAutoCanvas.getContext('2d');
        for (const f of localRoute.flat) {
          const box = page.boxes.find((b) => b.id === f.id);
          if (!box) continue;
          const r = boxRectPx(box, W, H);
          const sx = Math.max(0, r.x - 2), sy = Math.max(0, r.y - 2);
          const sw = Math.min(W - sx, r.w + 4), sh = Math.min(H - sy, r.h + 4);
          lctx.drawImage(off, sx, sy, sw, sh, sx, sy, sw, sh);
          autoCtx.drawImage(off, sx, sy, sw, sh, sx, sy, sw, sh);
        }
        state.dirtyAuto = true;
        canvas.requestComposite();
      }
      const flatIds = new Set(localRoute.flat.map((f) => f.id));
      remainingBoxes = page.boxes.filter((b) => !flatIds.has(b.id));
    }

    // 全页都是纯白气泡：0 次模型调用，直接落盘
    if (!targetIds && localRoute && remainingBoxes.length === 0) {
      await flushDirtyLayers();
      await saveProjectNow({ silent: true });
      renderPageList(els);
      setStatus(`零传输修图完成：浏览器直填 ${flatCount} 个白泡（0 次模型调用，拟声框 ${sfxCount} 个保留/待遮字）`);
      showToast(`零传输直填 ${flatCount} 个白泡，未调用视觉模型`, 'success');
      clearPageError(page, 'inpaint');
      return true;
    }

    const res = await api('/api/worker/inpaint', {
      method: 'POST',
      body: JSON.stringify({
        projectId: state.project.id,
        pageId: page.id,
        workerUrl: state.settings.inpaintWorkerUrl || state.settings.workerUrl,
        workerToken: state.settings.workerToken || '',
        boxes: remainingBoxes,
        targetIds: targetIds || undefined,
      }),
    });

    if (res.partial && res.inpaintDataUrl && page.id === state.pageId) {
      const patchImg = await loadImage(res.inpaintDataUrl);
      const W = state.autoCanvas.width, H = state.autoCanvas.height;
      for (const bid of targetIds) {
        const box = page.boxes.find((b) => b.id === bid);
        if (!box) continue;
        const bx = Math.max(0, Math.floor(box.x * W) - 6);
        const by = Math.max(0, Math.floor(box.y * H) - 6);
        const bw = Math.min(W - bx, Math.ceil(box.w * W) + 12);
        const bh = Math.min(H - by, Math.ceil(box.h * H) + 12);
        // P0 内存保护：只备份补丁矩形，不再为单框修补复制整页 ImageData
        const before = autoCtx.getImageData(bx, by, bw, bh);
        autoCtx.drawImage(patchImg, bx, by, bw, bh, bx, by, bw, bh);
        const after = autoCtx.getImageData(bx, by, bw, bh);
        history.push({ type: 'layer', layer: 'auto', rect: { x: bx, y: by, w: bw, h: bh }, before, after, label: '单框 AI 修补' });
      }
      const doneIds = new Set((targetIds || []).map(String));
      for (const b of page.boxes) {
        if (doneIds.has(String(b.id))) delete b.needsInpaint;
      }
      state.dirtyAuto = true;
      canvas.requestComposite();
      markDirty();
      setStatus('选中气泡局部修补完成');
      clearPageError(page, 'inpaint');
      return true;
    }

    if (res.autoInpaintFile) {
      page.autoInpaintFile = res.autoInpaintFile;
      // 整页重修完成：清掉「框选撤回」留下的对象待重修标记
      let hadPending = false;
      for (const b of page.boxes) {
        if (b.needsInpaint) {
          delete b.needsInpaint;
          hadPending = true;
        }
      }
      if (hadPending) markDirty();
    }
    if (page.id === state.pageId) {
      autoCtx.clearRect(0, 0, state.autoCanvas.width, state.autoCanvas.height);
      await canvas.loadLayerIfExists(page.autoInpaintFile, 'auto', autoCtx);
      if (localAutoCanvas && flatCount > 0) {
        // 将浏览器直填的白泡补回模型修补层上方（模型只处理了非白框）
        autoCtx.drawImage(localAutoCanvas, 0, 0);
        state.dirtyAuto = true;
        canvas.requestComposite();
        await flushDirtyLayers().catch(() => {});
        await saveProjectNow({ silent: true }).catch(() => {});
      } else {
        state.dirtyAuto = false;
        canvas.requestComposite();
      }
    }
    renderPageList(els);
    const s = res.stats || {};
    const rttText = Number.isFinite(res.roundTripMs) ? ` / 含传输 ${res.roundTripMs}ms` : '';
    const localText = localRoute ? `零传输直填 ${flatCount} 框 + 模型修补 ${textureCount + sfxCount} 框 / ` : (fullAuto ? '全自动完整流程 / ' : '');
    const modelTag = s.modelName && s.modelName !== 'none' ? `（${s.modelName}）` : '';
    const heavyTag = s.heavyInkFlat ? `，重墨平涂 ${s.heavyInkFlat}` : '';
    setStatus(`修图完成 (${localText}推理 ${s.elapsedMs || 0}ms${rttText})：无损填白 ${s.solidFilled || 0}，LaMa ${s.lamaInpainted || 0}${modelTag}，残字补修 ${s.residualRepaired || 0}，裁形 ${s.shapeClipped || 0} 框，兜底 ${s.fallbackInpainted || 0}${heavyTag}`);
    clearPageError(page, 'inpaint');
    return true;
  } catch (err) {
    // 视觉节点离线时保留浏览器已完成的纯白直填，避免整页白做
    if (!targetIds && localRoute && flatCount > 0) {
      try {
        await flushDirtyLayers();
        await saveProjectNow({ silent: true });
        renderPageList(els);
      } catch {}
      canvas.requestComposite();
      setStatus(`白泡零传输直填 ${flatCount} 框已完成；纹理/拟声框 ${textureCount + sfxCount} 个需视觉节点（${err.message}）`);
      showToast(`视觉节点不可用：已完成白泡直填 ${flatCount} 框，非白框未修`, 'error', 5000);
      return true;
    }
    lastStageError = err.message || '修图请求失败';
    showToast(`修图失败: ${err.message}`, 'error');
    setStatus(`修图失败: ${err.message}`);
    return false;
  } finally {
    busyStage = null;
    renderPipeline();
  }
}

function collectPrevPagesContext(page) {
  const pages = state.project?.pages || [];
  const idx = pages.findIndex((p) => p.id === page.id);
  if (idx <= 0) return [];
  const slice = pages.slice(Math.max(0, idx - 2), idx);
  return slice.map((p, i) => ({
    pageNumber: idx - slice.length + i + 1,
    lines: (p.boxes || [])
      .filter((b) => (b.translatedText || '').trim())
      .map((b) => `#${b.order} ${(b.translatedText || '').trim()}`),
  })).filter((p) => p.lines.length > 0);
}

async function runTranslateStage(page = currentPage(), { targetIds = null } = {}) {
  if (!page || !page.boxes.length) { lastStageError = page ? '当前页没有气泡框' : '未选择页面'; showToast('当前页没有气泡框', 'error'); return false; }
  const translatable = page.boxes.filter((b) => !isSfxKept(b) && (b.originalText || '').trim());
  if (!translatable.length) {
    lastStageError = '没有可翻译的原文（请先识字或关闭「拟声不译」）';
    showToast('没有可翻译的原文（请先识字或关闭「拟声不译」）', 'error');
    return false;
  }
  const beforeBoxes = cloneBoxes(page.boxes);
  busyStage = 'translate';
  renderPipeline();
  setStatus(targetIds ? '正在重翻选中气泡...' : '正在结合前页上下文与术语表 AI 初翻...');
  try {
    const res = await api('/api/translate', {
      method: 'POST',
      body: JSON.stringify({
        boxes: translatable,
        targetIds: targetIds || undefined,
        // 用户显式点「重翻此框」时必须绕过翻译缓存：原文与上下文指纹都没变时缓存必然命中，
        // 结果是 0 次模型调用、译文原样返回，等于没翻。整页重跑仍然走缓存复用（ADR-20）。
        force: targetIds && targetIds.length ? true : undefined,
        // 传页标识：服务端按「原文 + 上下文指纹」复用本页既有译文，撤回后重跑不再重复调用模型
        projectId: state.project?.id,
        pageId: page.id,
        prevContext: collectPrevPagesContext(page),
        glossary: state.project.glossary || [],
        workContext: els.workContextInput.value.trim(),
        projectName: state.project.name || '',
        stylePrompt: els.stylePromptInput.value || '',
        baseUrl: state.settings.baseUrl,
        model: state.settings.chatModel,
      }),
    });
    const map = new Map((res.translations || []).map((t) => [t.id, t]));
    for (const box of page.boxes) {
      const hit = map.get(box.id);
      if (hit && hit.text) {
        box.translatedText = hit.text;
        box.note = hit.note || '';
        if (box.status === 'pending') box.status = 'draft';
        autoFitBoxFont(box, page.width || state.rawImg?.naturalWidth || 0, page.height || state.rawImg?.naturalHeight || 0);
      }
    }
    if (page.id === state.pageId) {
      history.push({
        type: 'boxes',
        before: beforeBoxes,
        after: cloneBoxes(page.boxes),
        label: targetIds ? '单框重翻' : 'AI 初翻',
        scope: targetIds && targetIds.length === 1
          ? { type: 'box', boxId: String(targetIds[0]) }
          : undefined,
      });
      renderBoxList(els);
      syncTypesetInspector(els);
      canvas.requestComposite();
    }
    await saveProjectNow({ silent: true });
    renderPageList(els);
    const cachedCount = Number(res.stats?.cached || 0);
    setStatus(`初翻完成，已更新 ${(res.translations || []).length} 条台词并自动适配字号${cachedCount ? `（其中 ${cachedCount} 条复用缓存，0 次模型调用）` : ''}`);
    clearPageError(page, 'translate');
    return true;
  } catch (err) {
    lastStageError = err.message || '初翻请求失败';
    showToast(`初翻失败: ${err.message}`, 'error');
    setStatus(`初翻失败: ${err.message}`);
    return false;
  } finally {
    busyStage = null;
    renderPipeline();
  }
}

async function runPagePipeline(page = currentPage()) {
  if (!page) return false;
  const st = stageStatus(page);
  if (!st.detect.done) {
    if (!(await runDetectStage(page, { askOverwrite: false }))) return false;
  }
  if (!stageStatus(page).ocr.done) {
    if (!(await runOcrStage(page))) return false;
  }
  if (!stageStatus(page).inpaint.done) {
    if (!(await runInpaintStage(page))) return false;
  }
  if (!stageStatus(page).translate.done) {
    if (!(await runTranslateStage(page))) return false;
  }
  clearPageError(page);
  return true;
}

const batchSelectedIds = new Set();
const previewState = { open: false, mode: 'web', fit: 'width' };

function readBatchConfig() {
  const selectedStages = Array.from(els.batchStageChecks?.querySelectorAll('input[type="checkbox"]:checked') || []).map((i) => i.value);
  const scopeInput = els.batchScopeGroup?.querySelector('input[name="batchScope"]:checked');
  const scope = scopeInput ? scopeInput.value : 'incomplete';
  return {
    pages: state.project?.pages || [],
    selectedStages,
    scope,
    selectedPageIds: Array.from(batchSelectedIds),
    autoIncludeDeps: Boolean(els.batchAutoDeps?.checked),
    forceRerun: Boolean(els.batchForceRerun?.checked),
    projectSfxMode: state.project?.sfxMode || 'translate',
  };
}

function renderBatchPreview() {
  if (!els.batchDialog) return;
  const cfg = readBatchConfig();
  const plan = planBatchExecution(cfg);
  const s = plan.summary;
  if (els.batchSummaryText) {
    els.batchSummaryText.textContent = `可执行 ${s.runnablePages} 页 · 跳过 ${s.skippedPages} 页${s.noTextSkipped ? `（无对白 ${s.noTextSkipped}）` : ''}${s.blockedPages ? ` · 阻断 ${s.blockedPages} 页` : ''} · 共 ${s.totalStageRuns} 步`;
  }
  if (els.batchWarnings) {
    if (s.warnings.length) {
      els.batchWarnings.classList.remove('hidden');
      els.batchWarnings.innerHTML = s.warnings.map((w) => `<div>• ${escapeHtml(w)}</div>`).join('');
    } else {
      els.batchWarnings.classList.add('hidden');
      els.batchWarnings.innerHTML = '';
    }
  }
  if (els.confirmBatchBtn) {
    els.confirmBatchBtn.disabled = s.runnablePages === 0 || runningBatch;
  }
  if (!els.batchPagePreview) return;

  const listPages = cfg.scope === 'selected'
    ? cfg.pages.map((p, i) => plan.items.find((it) => it.pageId === p.id) || {
        pageId: p.id, index: i, filename: p.originalFilename || `P${i + 1}`,
        status: 'skip', reason: '未勾选', stagesToRun: [], autoAddedStages: [],
      })
    : plan.items;

  if (!listPages.length) {
    els.batchPagePreview.innerHTML = '<div class="batch-page-row"><span class="batch-page-name">当前范围下没有页面</span></div>';
    return;
  }
  els.batchPagePreview.innerHTML = listPages.map((it) => {
    const checked = batchSelectedIds.has(String(it.pageId)) ? 'checked' : '';
    const cb = cfg.scope === 'selected'
      ? `<input type="checkbox" data-batch-page="${escapeHtml(it.pageId)}" ${checked}>`
      : '';
    const label = it.status === 'run'
      ? `将跑：${it.stagesToRun.map((k) => STAGE_LABELS[k]).join(' → ')}${it.autoAddedStages.length ? '（含补齐）' : ''}`
      : escapeHtml(it.reason || '跳过');
    return `<div class="batch-page-row">
      <label class="batch-page-left">${cb}<span class="batch-page-name">P${it.index + 1} · ${escapeHtml(it.filename)}</span></label>
      <span class="batch-page-meta ${it.status}">${label}</span>
    </div>`;
  }).join('');
}

function openBatchDialog() {
  const pages = state.project?.pages || [];
  if (!pages.length || runningBatch) {
    showToast('工程里还没有可处理的页面', 'info');
    return;
  }
  if (!batchSelectedIds.size && state.pageId) {
    batchSelectedIds.add(String(state.pageId));
  }
  renderBatchPreview();
  if (els.batchDialog && !els.batchDialog.open) els.batchDialog.showModal();
}

async function runStageByKey(page, stageKey, { forceRerun = false } = {}) {
  lastStageError = '';
  try {
    let ok = true;
    if (stageKey === 'detect') ok = await runDetectStage(page, { askOverwrite: false });
    else if (stageKey === 'ocr') ok = await runOcrStage(page, { force: forceRerun });
    else if (stageKey === 'inpaint') ok = await runInpaintStage(page);
    else if (stageKey === 'translate') ok = await runTranslateStage(page);
    if (!ok && !lastStageError) lastStageError = `${STAGE_LABELS[stageKey] || stageKey}未完成`;
    return Boolean(ok);
  } catch (err) {
    lastStageError = err?.message || String(err) || '未知错误';
    return false;
  }
}

async function executeBatchPlan(plan) {
  const runnable = plan.items.filter((it) => it.status === 'run');
  if (!runnable.length || runningBatch) return;
  runningBatch = true;
  renderPipeline();
  let doneCount = 0;
  const failed = [];
  try {
    for (let i = 0; i < runnable.length; i++) {
      const it = runnable[i];
      const p = (state.project?.pages || []).find((pg) => pg.id === it.pageId);
      if (!p) continue;
      const stepLabels = it.stagesToRun.map((k) => STAGE_LABELS[k]).join(' → ');
      let failedStage = null;
      try {
        await selectPage(p.id);
        showToast(`批量处理 (${i + 1}/${runnable.length})：${p.originalFilename}（${stepLabels}）`, 'info', 2400);
        for (const stageKey of it.stagesToRun) {
          const ok = await runStageByKey(p, stageKey, { forceRerun: plan.forceRerun });
          if (!ok) {
            failedStage = {
              stage: stageKey,
              stageLabel: STAGE_LABELS[stageKey] || stageKey,
              message: lastStageError || `${STAGE_LABELS[stageKey] || stageKey}未成功`,
            };
            break;
          }
        }
      } catch (err) {
        failedStage = { stage: 'page', stageLabel: '加载/执行', message: err?.message || String(err) || '未知错误' };
      }
      const pages = state.project?.pages || [];
      const pageIndex = pages.findIndex((pg) => pg.id === p.id);
      if (failedStage) {
        // 本页失败：记录到该页（持久化并显示在队列「错误」里），跳过本页剩余步骤，直接继续下一页
        p.batchError = { ...failedStage, at: Date.now() };
        failed.push({ pageId: p.id, index: pageIndex + 1, filename: p.originalFilename, ...failedStage });
        renderBatchErrors();
        renderPageList(els);
        showToast(`P${pageIndex + 1} ${p.originalFilename}「${failedStage.stageLabel}」失败，已跳过并继续下一页：${failedStage.message}`, 'error', 5200);
      } else {
        delete p.batchError;
        doneCount++;
        renderBatchErrors();
        renderPageList(els);
      }
      try { await saveProjectNow({ silent: true }); } catch { /* 保存失败不打断批量 */ }
    }
    if (failed.length) {
      const names = failed.slice(0, 3).map((f) => `P${f.index}·${f.stageLabel}`).join('、') + (failed.length > 3 ? ` 等 ${failed.length} 页` : '');
      showToast(`批量处理结束：成功 ${doneCount}/${runnable.length} 页，失败 ${failed.length} 页（${names}），可点队列上方「错误」查看原因`, 'error', 7000);
      setStatus(`批量处理结束：成功 ${doneCount}/${runnable.length} 页，失败 ${failed.length} 页（已跳过失败页继续）`);
    } else if (doneCount > 0) {
      showToast(`批量处理完成 ${doneCount}/${runnable.length} 页`, 'success');
      setStatus(`批量处理完成：${doneCount}/${runnable.length} 页`);
    }
  } finally {
    runningBatch = false;
    renderPipeline();
  }
}

async function runBatchAllPages() {
  openBatchDialog();
}

function renderPreviewPage() {
  if (!previewState.open || !els.mangaPreviewOverlay) return;
  const pages = state.project?.pages || [];
  const idx = pages.findIndex((p) => p.id === state.pageId);
  const page = idx >= 0 ? pages[idx] : null;
  if (els.previewPageTitle) els.previewPageTitle.textContent = page ? page.originalFilename : '未选择页面';
  if (els.previewPageCounter) els.previewPageCounter.textContent = pages.length ? `${idx + 1} / ${pages.length}` : '0 / 0';
  els.previewModePhoneBtn?.classList.toggle('active', previewState.mode === 'phone');
  els.previewModeWebBtn?.classList.toggle('active', previewState.mode === 'web');
  els.previewFitWidthBtn?.classList.toggle('active', previewState.fit === 'width');
  els.previewFitHeightBtn?.classList.toggle('active', previewState.fit === 'height');
  if (els.previewScrollArea) els.previewScrollArea.dataset.mode = previewState.mode;
  if (els.previewFrame) els.previewFrame.dataset.mode = previewState.mode;
  if (!page || !state.rawImg || !els.previewCanvas) return;

  canvas.renderCompositeNow(els.previewCanvas, true);
  const metrics = computePreviewStageMetrics({
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    imageWidth: els.previewCanvas.width || state.rawImg.naturalWidth,
    imageHeight: els.previewCanvas.height || state.rawImg.naturalHeight,
    mode: previewState.mode,
    fit: previewState.fit,
  });
  if (els.previewFrame) {
    els.previewFrame.style.width = `${metrics.displayWidth}px`;
    els.previewFrame.style.maxWidth = '100%';
  }
}

function openPreviewMode() {
  if (!currentPage()) {
    showToast('请先选择或上传页面', 'info');
    return;
  }
  previewState.open = true;
  els.mangaPreviewOverlay?.classList.remove('hidden');
  if (els.previewScrollArea) els.previewScrollArea.scrollTop = 0;
  renderPreviewPage();
}

function closePreviewMode() {
  previewState.open = false;
  els.mangaPreviewOverlay?.classList.add('hidden');
}

async function stepPreviewPage(delta) {
  const pages = state.project?.pages || [];
  if (!pages.length) return;
  const idx = pages.findIndex((p) => p.id === state.pageId);
  const next = stepPreviewIndex(idx, delta, pages.length);
  if (next >= 0 && next < pages.length) {
    await selectPage(pages[next].id);
    if (els.previewScrollArea) els.previewScrollArea.scrollTop = 0;
    renderPreviewPage();
  }
}

async function exportAllPagesZip() {
  const pages = state.project?.pages || [];
  if (!pages.length) return showToast('工程里还没有页面', 'error');
  await saveProjectNow({ silent: true });
  setStatus(`正在打包导出全部 ${pages.length} 页...`);
  const entries = [];
  const savedPageId = state.pageId;
  try {
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      if (p.id !== state.pageId) {
        await selectPage(p.id, { skipFlush: true });
      }
      const outCanvas = canvas.renderCompositeNow(document.createElement('canvas'), true);
      const bytes = await canvasToPngBytes(outCanvas);
      const baseName = p.originalFilename.replace(/\.[^.]+$/, '');
      entries.push({ name: `${String(i + 1).padStart(2, '0')}_${baseName}.png`, bytes });
    }
    const zipBlob = buildZipBlob(entries);
    const url = URL.createObjectURL(zipBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(state.project.name || 'manga').replace(/[\\/:*?"<>|]/g, '_')}_translated.zip`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`已导出 ${entries.length} 页成品 ZIP`, 'success');
    setStatus(`批量导出完成：${entries.length} 页`);
  } finally {
    if (savedPageId && savedPageId !== state.pageId) {
      await selectPage(savedPageId, { skipFlush: true });
    }
  }
}

function deleteSelectedBox() {
  const page = currentPage();
  if (!page || !state.selectedBoxId) return;
  const beforeBoxes = cloneBoxes(page.boxes);
  const removed = page.boxes.find((b) => b.id === state.selectedBoxId);
  page.boxes = page.boxes.filter((b) => b.id !== state.selectedBoxId);
  page.boxes.forEach((b, i) => { b.order = i + 1; });
  history.push({
    type: 'boxes',
    before: beforeBoxes,
    after: cloneBoxes(page.boxes),
    label: '删除气泡',
    scope: { type: 'box', boxId: removed?.id || state.selectedBoxId },
  });
  state.selectedBoxId = null;
  canvas.requestComposite();
  renderBoxList(els);
  renderPageList(els);
  renderPipeline();
  syncTypesetInspector(els);
  syncToolSelectionUI(els);
  markDirty();
}

// -------------------- 复核体验（M2）：问题框导航 / 键盘判定 / 批量接受 --------------------

/** 选中某个气泡并同步画布与列表；当前状态筛选隐藏它时自动切回「全部」。 */
function selectBoxById(boxId, { center = false, scroll = true } = {}) {
  const page = currentPage();
  if (!page) return null;
  const box = page.boxes.find((b) => b.id === boxId);
  if (!box) return null;
  state.selectedBoxId = box.id;
  if (state.statusFilter !== 'all' && (box.status || 'pending') !== state.statusFilter) {
    state.statusFilter = 'all';
    els.statusFilterGroup.querySelectorAll('[data-filter]').forEach((c) => c.classList.toggle('active', c.dataset.filter === 'all'));
    renderBoxList(els);
  }
  els.boxList.querySelectorAll('.box-card').forEach((c) => c.classList.toggle('active', c.dataset.boxId === box.id));
  syncTypesetInspector(els);
  syncToolSelectionUI(els);
  canvas.requestOverlay();
  if (center) canvas.centerOnBox(box);
  if (scroll) els.boxList.querySelector(`[data-box-id="${box.id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  return box;
}

/** 单框撤回：只回滚该气泡最近一次改动，不影响同页其它气泡（不用整页 Ctrl+Z）。 */
function undoBoxById(boxId) {
  const page = currentPage();
  if (!page) return false;
  const entry = history.lastEntryForBox(boxId);
  if (!entry) {
    showToast('这个框没有可撤回的操作', 'info', 2200);
    return false;
  }
  const applied = history.undoBox(boxId, (e, dir, opts) => canvas.applyHistoryEntry(e, dir, opts));
  if (!applied) {
    showToast('没有可撤回的操作', 'info', 2200);
    return false;
  }
  state.selectedBoxId = boxId;
  renderBoxList(els);
  renderPipeline();
  renderPageList(els);
  syncTypesetInspector(els);
  canvas.requestComposite();
  markDirty();
  const box = page.boxes.find((b) => b.id === boxId);
  showToast(`已撤回${box ? ` #${box.order}` : ''} 的「${entry.label || '操作'}」`, 'success', 2600);
  return true;
}

/**
 * 智能框选撤回：鼠标框选一片区域后，识别区域内的汉化对象（气泡框），
 * 只回滚这些对象自己的翻译 / 嵌字 / 修图成果，保留选区外（以及未被命中对象）的成果。
 * 对象本身（框位、OCR 原文）保留，方便重新翻译或单独重跑修图；整次操作可 Ctrl+Z 恢复。
 */
function applyRegionUndo(region) {
  const page = currentPage();
  if (!page || !state.rawImg) return false;
  const targets = boxesInRegion(page.boxes, region);
  if (!targets.length) {
    showToast('框选区域内没有识别到气泡对象（请框住要撤回的气泡）', 'info', 2600);
    return false;
  }
  const beforeBoxes = cloneBoxes(page.boxes);
  const targetIds = targets.map((b) => String(b.id));
  const reverted = revertBoxesForRegion(page.boxes, targetIds);
  page.boxes = reverted.boxes;

  const W = state.rawImg.naturalWidth;
  const H = state.rawImg.naturalHeight;
  const rects = boxPixelRects(targets, W, H, 2);
  const entries = [];
  let clearedBoxes = 0;
  for (let i = 0; i < targets.length; i++) {
    const r = rects[i];
    if (!r) continue;
    const autoBefore = autoCtx.getImageData(r.x, r.y, r.w, r.h);
    const paintBefore = paintCtx.getImageData(r.x, r.y, r.w, r.h);
    autoCtx.clearRect(r.x, r.y, r.w, r.h);
    paintCtx.clearRect(r.x, r.y, r.w, r.h);
    const autoAfter = autoCtx.getImageData(r.x, r.y, r.w, r.h);
    const paintAfter = paintCtx.getImageData(r.x, r.y, r.w, r.h);
    let cleared = false;
    if (imageDataHasPixels(autoBefore)) {
      entries.push({ type: 'layer', layer: 'auto', rect: r, before: autoBefore, after: autoAfter, label: '框选撤回修图' });
      cleared = true;
    }
    if (imageDataHasPixels(paintBefore)) {
      entries.push({ type: 'layer', layer: 'paint', rect: r, before: paintBefore, after: paintAfter, label: '框选撤回修图' });
      cleared = true;
    }
    if (cleared) {
      clearedBoxes++;
      // 记录在对象上（随 boxes 历史快照一起撤销/重做），下次「处理本页」会重跑修图
      const nb = page.boxes.find((b) => String(b.id) === String(targets[i].id));
      if (nb) nb.needsInpaint = true;
    }
  }
  if (!reverted.changedIds.length && !clearedBoxes) {
    page.boxes = beforeBoxes;
    showToast('框选区域内的对象没有可撤回的汉化成果', 'info', 2400);
    return false;
  }
  if (clearedBoxes) {
    state.dirtyAuto = true;
    state.dirtyPaint = true;
  }
  entries.push({ type: 'boxes', before: beforeBoxes, after: cloneBoxes(page.boxes), label: '框选撤回' });
  history.pushBatch(entries, '框选撤回');

  renderBoxList(els);
  renderPipeline();
  renderPageList(els);
  syncTypesetInspector(els);
  syncToolSelectionUI(els);
  canvas.requestComposite();
  canvas.flashRegionUndo(targetIds, region);
  markDirty();
  const nums = targets.map((b) => `#${b.order}`).join('、');
  showToast(`已撤回 ${targets.length} 个对象（${nums}）的汉化成果：译文/嵌字已清除，修图已还原；Ctrl+Z 可恢复`, 'success', 4200);
  setStatus(`智能框选撤回：已还原 ${targets.length} 个对象（${nums}）的翻译 / 修复 / 排版；选区外成果保持不变`);
  return true;
}

/** 批量改气泡校对状态（写入撤销快照）；返回实际改动数量。 */
function applyBoxesStatus(page, ids, status, label) {
  const idSet = new Set(ids);
  const targets = (page?.boxes || []).filter((b) => idSet.has(b.id) && (b.status || 'pending') !== status);
  if (!targets.length) return 0;
  const beforeBoxes = cloneBoxes(page.boxes);
  for (const b of targets) b.status = status;
  history.push({ type: 'boxes', before: beforeBoxes, after: cloneBoxes(page.boxes), label });
  renderBoxList(els);
  renderPipeline();
  renderPageList(els);
  canvas.requestOverlay();
  markDirty();
  return targets.length;
}

/** 键盘复核：把当前选中（或第一个待复核）气泡标为指定状态，并跳到下一个待复核气泡。 */
function reviewMarkCurrent(status) {
  const page = currentPage();
  if (!page?.boxes?.length) return;
  const sfxMode = state.project?.sfxMode || 'translate';
  let box = state.selectedBoxId ? page.boxes.find((b) => b.id === state.selectedBoxId) : null;
  if (!box) {
    const info = pageReviewInfo(page, sfxMode);
    if (!info.firstIssueId) {
      showToast('本页没有待复核的气泡', 'success', 2200);
      return;
    }
    box = selectBoxById(info.firstIssueId, { center: true });
  }
  if (!box) return;
  if (status === 'proofread' && !(box.translatedText || '').trim()) {
    showToast('此框还没有译文：先补译文，或按 Q 标为「存疑」', 'error', 2600);
    return;
  }
  applyBoxesStatus(page, [box.id], status, status === 'proofread' ? '标记已校' : '标记存疑');
  const ids = reviewBoxIds(page, sfxMode);
  if (!ids.length) {
    showToast('本页复核完成', 'success', 2200);
    return;
  }
  const boxes = page.boxes;
  const fromIdx = boxes.findIndex((b) => b.id === box.id);
  let nextId = null;
  for (let i = 1; i <= boxes.length; i++) {
    const cand = boxes[(fromIdx + i + boxes.length) % boxes.length];
    if (ids.includes(cand.id)) { nextId = cand.id; break; }
  }
  if (!nextId) nextId = ids[0];
  if (nextId !== box.id) selectBoxById(nextId, { center: true });
}

/**
 * 接受本页：所有已有译文、非拟声保留、尚未已校的气泡 → 已校；
 * 接受成功后按当前队列筛选（全部 / 待复核 / 错误）自动跳到下一页。
 */
async function acceptPageTranslations() {
  const page = currentPage();
  if (!page?.boxes?.length) {
    showToast('本页还没有气泡框', 'error');
    return;
  }
  const sfxMode = state.project?.sfxMode || 'translate';
  const ids = page.boxes
    .filter((b) => !isSfxKept(b) && (b.translatedText || '').trim() && (b.status || 'pending') !== 'proofread')
    .map((b) => b.id);
  const n = applyBoxesStatus(page, ids, 'proofread', '接受本页译文');
  if (!n) {
    showToast('本页没有待接受的气泡（需要已有译文）', 'info', 2600);
    return;
  }
  const remain = (state.project?.pages || []).filter((p) => pageReviewInfo(p, sfxMode).total > 0).length;
  showToast(`已接受本页 ${n} 个气泡为「已校」${remain ? `，队列还有 ${remain} 页待复核` : '，全部页面已复核'}`, 'success', 3600);
  const nextId = nextQueuePageId(state.project?.pages || [], page.id, {
    filter: state.pageQueueFilter,
    projectSfxMode: sfxMode,
  });
  if (!nextId) return;
  try {
    await selectPage(nextId);
    if (state.pageQueueFilter === 'review') focusFirstIssueBox(currentPage());
  } catch (err) {
    showToast(`跳到下一页失败: ${err.message}`, 'error');
  }
}

/** 键盘 J / K：按阅读顺序切换上一框 / 下一框。 */
function stepSelectedBox(delta) {
  const page = currentPage();
  const boxes = page?.boxes || [];
  if (!boxes.length) return;
  const idx = boxes.findIndex((b) => b.id === state.selectedBoxId);
  const next = idx < 0 ? (delta > 0 ? 0 : boxes.length - 1) : (idx + delta + boxes.length) % boxes.length;
  selectBoxById(boxes[next].id, { center: true });
}

/** 待复核筛选下从队列点进页面：自动定位到第一个问题框（优先存疑）。 */
function focusFirstIssueBox(page) {
  if (!page) return;
  const info = pageReviewInfo(page, state.project?.sfxMode || 'translate');
  const target = info.firstIssueId || page.boxes?.[0]?.id;
  if (target) selectBoxById(target, { center: true });
}

// -------------------- Event Binding --------------------
function bindEvents() {
  // Tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Theme
  els.themeBtn.addEventListener('click', () => {
    const cur = loadTheme();
    const isLight = cur === 'light' || (cur === 'auto' && window.matchMedia('(prefers-color-scheme: light)').matches);
    const next = isLight ? 'dark' : 'light';
    applyTheme(next);
    showToast(`已切换为${next === 'light' ? '浅色' : '深色'}工作台主题`);
  });

  // Project Management
  els.projectSelect.addEventListener('change', () => loadProject(els.projectSelect.value));
  els.newProjectBtn.addEventListener('click', async () => {
    const name = await showModalInput({
      title: '新建漫画工程',
      message: '建议填入作品名称与话数（例：明日方舟 泥岩本 第1话），AI 会据此提取官方译名。',
      defaultValue: `漫画工程 ${new Date().toLocaleDateString()}`,
      placeholder: '输入工程名称',
    });
    if (!name) return;
    const { project } = await api('/api/projects', { method: 'POST', body: JSON.stringify({ name }) });
    await refreshProjects(project.id);
    showToast(`已新建工程「${project.name}」`, 'success');
  });

  els.renameProjectBtn.addEventListener('click', async () => {
    if (!state.project) return;
    const name = await showModalInput({
      title: '重命名当前工程',
      defaultValue: state.project.name,
    });
    if (!name || name === state.project.name) return;
    await api(`/api/projects/${state.project.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    });
    await refreshProjects(state.project.id);
    showToast('工程名称已更新', 'success');
  });

  els.deleteProjectBtn.addEventListener('click', async () => {
    if (!state.project) return;
    const ok = await showModalConfirm({
      title: '删除当前工程',
      message: `确定永久删除工程「${state.project.name}」及其全部页面与修补层？此操作不可撤销。`,
      confirmText: '永久删除',
      danger: true,
    });
    if (!ok) return;
    await api(`/api/projects/${state.project.id}`, { method: 'DELETE' });
    state.project = null;
    state.pageId = null;
    await refreshProjects();
    showToast('工程已删除');
  });

  els.exportScriptBtn.addEventListener('click', () => {
    if (!state.project) return;
    const payload = {
      projectName: state.project.name,
      workContext: state.project.workContext || '',
      glossary: state.project.glossary || [],
      pages: state.project.pages.map((p, idx) => ({
        index: idx + 1,
        filename: p.originalFilename,
        boxes: (p.boxes || []).map((b) => ({
          id: b.id,
          order: b.order,
          status: b.status,
          originalText: b.originalText || '',
          translatedText: b.translatedText || '',
          note: b.note || '',
        })),
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(state.project.name || 'script').replace(/[\\/:*?"<>|]/g, '_')}_script.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出台本 JSON', 'success');
  });

  els.importScriptBtn.addEventListener('click', () => els.scriptImportInput.click());
  els.scriptImportInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !state.project) return;
    try {
      const data = JSON.parse(await file.text());
      let applied = 0;
      for (const sp of data.pages || []) {
        const target = state.project.pages.find((p) => p.originalFilename === sp.filename) || state.project.pages[(sp.index || 1) - 1];
        if (!target) continue;
        const byId = new Map((sp.boxes || []).map((b) => [b.id, b]));
        for (const box of target.boxes || []) {
          const hit = byId.get(box.id) || (sp.boxes || []).find((x) => x.order === box.order);
          if (hit) {
            if (hit.originalText !== undefined) box.originalText = hit.originalText;
            if (hit.translatedText !== undefined) box.translatedText = hit.translatedText;
            if (hit.status) box.status = hit.status;
            if (hit.note !== undefined) box.note = hit.note;
            applied++;
          }
        }
      }
      await saveProjectNow({ silent: true });
      renderBoxList(els);
      renderPageList(els);
      canvas.requestComposite();
      showToast(`已从台本回填 ${applied} 条气泡`, 'success');
    } catch (err) {
      showToast(`台本导入失败: ${err.message}`, 'error');
    }
  });

  // Import Images & Drag/Drop
  els.imageUploadInput.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || [])
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    e.target.value = '';
    if (!files.length || !state.project) return;
    setStatus(`正在导入 ${files.length} 张图源...`);
    let lastPageId = null;
    for (const file of files) {
      const dataUrl = await readFileAsDataUrl(file);
      const img = await loadImage(dataUrl);
      const { page } = await api(`/api/projects/${state.project.id}/pages`, {
        method: 'POST',
        body: JSON.stringify({ filename: file.name, dataUrl, width: img.naturalWidth, height: img.naturalHeight }),
      });
      state.project.pages.push(page);
      lastPageId = page.id;
    }
    renderPageList(els);
    if (lastPageId) await selectPage(lastPageId);
    showToast(`已导入 ${files.length} 页漫画`, 'success');
  });

  ['dragenter', 'dragover'].forEach((t) => els.canvasViewport.addEventListener(t, (e) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault();
      els.canvasViewport.classList.add('dragging');
    }
  }));
  ['dragleave', 'drop'].forEach((t) => els.canvasViewport.addEventListener(t, () => els.canvasViewport.classList.remove('dragging')));
  els.canvasViewport.addEventListener('drop', (e) => {
    const files = Array.from(e.dataTransfer?.files || [])
      .filter((f) => f.type.startsWith('image/'))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (!files.length) return;
    e.preventDefault();
    const dt = new DataTransfer();
    files.forEach((f) => dt.items.add(f));
    els.imageUploadInput.files = dt.files;
    els.imageUploadInput.dispatchEvent(new Event('change'));
  });

  // Page Strip Click & Delete
  els.pageList.addEventListener('click', async (e) => {
    const delBtn = e.target.closest('[data-del-page]');
    if (delBtn) {
      e.stopPropagation();
      const pid = delBtn.dataset.delPage;
      const p = state.project?.pages.find((x) => x.id === pid);
      if (!p) return;
      const ok = await showModalConfirm({
        title: '移除页面',
        message: `确定移除「${p.originalFilename}」吗？文件将归档到工程 .trash/ 目录。`,
        confirmText: '移除页面',
        danger: true,
      });
      if (!ok) return;
      const res = await api(`/api/projects/${state.project.id}/pages/${pid}`, { method: 'DELETE' });
      state.project = res.project;
      if (state.pageId === pid) {
        const nextPage = state.project.pages[0]?.id || null;
        if (nextPage) await selectPage(nextPage, { skipFlush: true });
        else await loadProject(state.project.id);
      } else {
        renderPageList(els);
      }
      showToast('页面已归档移除');
      return;
    }
    const chip = e.target.closest('[data-page-id]');
    if (chip) {
      if (chip.dataset.pageId !== state.pageId) await selectPage(chip.dataset.pageId);
      if (state.pageQueueFilter === 'review') focusFirstIssueBox(currentPage());
    }
  });

  // Pipeline buttons
  els.detectWorkerBtn.addEventListener('click', () => runDetectStage());
  els.collageOcrBtn.addEventListener('click', () => runOcrStage());
  els.inpaintWorkerBtn.addEventListener('click', () => runInpaintStage());
  els.translatePageBtn.addEventListener('click', () => runTranslateStage());
  els.runAllBtn.addEventListener('click', () => runPagePipeline());
  els.runBatchAllBtn.addEventListener('click', () => {
    document.getElementById('batchPop').open = false;
    openBatchDialog();
  });
  els.closeBatchBtn?.addEventListener('click', () => els.batchDialog?.close());
  els.cancelBatchBtn?.addEventListener('click', () => els.batchDialog?.close());
  els.batchStageChecks?.addEventListener('change', renderBatchPreview);
  els.batchAutoDeps?.addEventListener('change', renderBatchPreview);
  els.batchForceRerun?.addEventListener('change', renderBatchPreview);
  els.batchScopeGroup?.addEventListener('change', (e) => {
    if (e.target?.value === 'completed' && els.batchForceRerun) {
      els.batchForceRerun.checked = true;
    }
    renderBatchPreview();
  });
  els.batchPagePreview?.addEventListener('change', (e) => {
    const pid = e.target?.dataset?.batchPage;
    if (!pid) return;
    if (e.target.checked) batchSelectedIds.add(String(pid));
    else batchSelectedIds.delete(String(pid));
    renderBatchPreview();
  });
  els.confirmBatchBtn?.addEventListener('click', async () => {
    const plan = planBatchExecution(readBatchConfig());
    els.batchDialog?.close();
    await executeBatchPlan(plan);
  });

  els.openPreviewBtn?.addEventListener('click', () => openPreviewMode());
  els.previewCloseBtn?.addEventListener('click', () => closePreviewMode());
  els.previewPrevBtn?.addEventListener('click', () => stepPreviewPage(-1));
  els.previewNextBtn?.addEventListener('click', () => stepPreviewPage(1));
  els.previewModePhoneBtn?.addEventListener('click', () => {
    previewState.mode = resolvePreviewMode('phone');
    renderPreviewPage();
  });
  els.previewModeWebBtn?.addEventListener('click', () => {
    previewState.mode = resolvePreviewMode('web');
    renderPreviewPage();
  });
  els.previewFitWidthBtn?.addEventListener('click', () => {
    previewState.fit = 'width';
    renderPreviewPage();
  });
  els.previewFitHeightBtn?.addEventListener('click', () => {
    previewState.fit = 'height';
    renderPreviewPage();
  });
  window.addEventListener('resize', () => {
    if (previewState.open) renderPreviewPage();
  });

  els.fullPageOcrBtn.addEventListener('click', async () => {
    document.getElementById('batchPop').open = false;
    const page = currentPage();
    if (!page) return showToast('请先导入并选中一页漫画', 'error');
    const beforeBoxes = cloneBoxes(page.boxes);
    busyStage = 'ocr';
    renderPipeline();
    setStatus('正在执行兜底整页云端 OCR...');
    try {
      const res = await api('/api/ocr', {
        method: 'POST',
        body: JSON.stringify({
          projectId: state.project.id,
          pageId: page.id,
          purpose: 'rich_layout_recognition',
          baseUrl: state.settings.baseUrl,
        }),
      });
      page.boxes = res.boxes || [];
      page.ocrRawText = res.rawText || '';
      history.push({ type: 'boxes', before: beforeBoxes, after: cloneBoxes(page.boxes), label: '整页 OCR' });
      els.rawOcrOutput.textContent = page.ocrRawText || '（空返回）';
      renderPageList(els);
      renderBoxList(els);
      syncTypesetInspector(els);
      canvas.requestComposite();
      setStatus(`整页 OCR 完成：识别到 ${page.boxes.length} 个框`);
    } catch (err) {
      showToast(`整页 OCR 失败: ${err.message}`, 'error');
    } finally {
      busyStage = null;
      renderPipeline();
    }
  });

  // Export
  els.exportPngBtn.addEventListener('click', () => {
    document.getElementById('exportPop').open = false;
    const page = currentPage();
    if (!page || !state.rawImg) return showToast('请先打开一页漫画', 'error');
    const outCanvas = canvas.renderCompositeNow(document.createElement('canvas'), true);
    const link = document.createElement('a');
    link.download = `translated_${page.originalFilename.replace(/\.[^.]+$/, '')}.png`;
    link.href = outCanvas.toDataURL('image/png');
    link.click();
    showToast('已按原图分辨率导出 PNG', 'success');
  });
  els.exportAllZipBtn.addEventListener('click', () => {
    document.getElementById('exportPop').open = false;
    exportAllPagesZip();
  });

  // Tool Rail & Contextual Optbar
  els.toolGrid.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tool]');
    if (btn) selectTool(btn.dataset.tool);
  });
  els.undoBtn.addEventListener('click', () => history.undo((entry, dir) => canvas.applyHistoryEntry(entry, dir)));
  els.redoBtn.addEventListener('click', () => history.redo((entry, dir) => canvas.applyHistoryEntry(entry, dir)));
  els.compareRawBtn.addEventListener('click', () => {
    const next = !state.comparingRaw;
    els.compareRawBtn.classList.toggle('compare-on', next);
    canvas.setComparingRaw(next);
  });

  // Select Quick Actions
  els.selOcrBtn.addEventListener('click', () => {
    if (state.selectedBoxId) runOcrStage(currentPage(), { targetBoxIds: [state.selectedBoxId], force: true });
  });
  els.selInpaintBtn.addEventListener('click', () => {
    if (state.selectedBoxId) runInpaintStage(currentPage(), { targetIds: [state.selectedBoxId] });
  });
  els.selTranslateBtn.addEventListener('click', () => {
    if (state.selectedBoxId) runTranslateStage(currentPage(), { targetIds: [state.selectedBoxId] });
  });
  els.selSmartCleanBtn.addEventListener('click', () => {
    const box = currentBox();
    if (box) {
      const n = canvas.smartCleanBoxes([box]);
      if (n) showToast('已完成当前气泡安全填白', 'success');
    }
  });
  els.selDelBtn.addEventListener('click', deleteSelectedBox);

  // Brush / Clone / Eraser Controls
  els.brushSizeInput.addEventListener('input', () => {
    state.brushSize = Number(els.brushSizeInput.value);
    els.brushSizeVal.textContent = String(state.brushSize);
    canvas.requestOverlay();
  });
  els.brushColorInput.addEventListener('input', () => {
    state.brushColor = els.brushColorInput.value;
    document.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('active', s.dataset.color === state.brushColor));
  });
  document.querySelectorAll('.swatch').forEach((s) => {
    s.addEventListener('click', () => {
      state.brushColor = s.dataset.color;
      els.brushColorInput.value = s.dataset.color;
      document.querySelectorAll('.swatch').forEach((x) => x.classList.toggle('active', x === s));
    });
  });
  els.autoFillBtn.addEventListener('click', () => {
    const page = currentPage();
    if (!page?.boxes.length) return showToast('本页还没有气泡框', 'error');
    const n = canvas.smartCleanBoxes(page.boxes);
    showToast(`已对 ${n} 个气泡执行安全填白（保留黑色边框）`, 'success');
  });
  els.pickCloneBtn.addEventListener('click', () => {
    selectTool('clone');
    state.clonePicking = true;
    setStatus('请在画布干净的网点或背景处点击一下作为取样点');
  });
  document.querySelectorAll('[data-clone-src]').forEach((b) => {
    b.addEventListener('click', () => {
      state.cloneSrcMode = b.dataset.cloneSrc;
      syncToolSelectionUI(els);
    });
  });
  document.querySelectorAll('[data-erase-target]').forEach((b) => {
    b.addEventListener('click', () => {
      state.eraseTarget = b.dataset.eraseTarget;
      syncToolSelectionUI(els);
      setStatus(state.eraseTarget === 'auto' ? '橡皮：擦除 AI 修补层，露出原图' : '橡皮：擦除人工精修层');
    });
  });

  // Zoom & Layers
  els.zoomInBtn.addEventListener('click', () => canvas.setZoomAtCenter(state.zoom * 1.2));
  els.zoomOutBtn.addEventListener('click', () => canvas.setZoomAtCenter(state.zoom / 1.2));
  els.zoomLabel.addEventListener('click', () => canvas.setZoomAtCenter(1));
  els.zoomFitBtn.addEventListener('click', () => canvas.fitZoom());
  els.zoomWebBtn.addEventListener('click', () => canvas.webReadingZoom());

  els.toggleAuto.addEventListener('change', () => { state.layers.auto = els.toggleAuto.checked; canvas.requestComposite(); });
  els.togglePaint.addEventListener('change', () => { state.layers.paint = els.togglePaint.checked; canvas.requestComposite(); });
  els.toggleMask.addEventListener('change', () => { state.layers.mask = els.toggleMask.checked; canvas.requestComposite(); });
  els.toggleTypeset.addEventListener('change', () => { state.layers.typeset = els.toggleTypeset.checked; canvas.requestComposite(); });
  els.toggleBoxes.addEventListener('change', () => { state.layers.boxes = els.toggleBoxes.checked; canvas.requestOverlay(); });

  // Box List Panel
  els.statusFilterGroup.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-filter]');
    if (!chip) return;
    state.statusFilter = chip.dataset.filter;
    els.statusFilterGroup.querySelectorAll('[data-filter]').forEach((c) => c.classList.toggle('active', c === chip));
    renderBoxList(els);
  });

  // M2 复核：待复核队列筛选 + 接受本页
  els.pageQueueFilter.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-page-filter]');
    if (!chip) return;
    const f = chip.dataset.pageFilter;
    state.pageQueueFilter = f === 'review' || f === 'error' ? f : 'all';
    els.pageQueueFilter.querySelectorAll('[data-page-filter]').forEach((c) => c.classList.toggle('active', c === chip));
    renderPageList(els);
  });
  els.batchErrorPanel?.addEventListener('click', async (e) => {
    const clearBtn = e.target.closest('[data-clear-batch-errors]');
    if (clearBtn) {
      for (const p of state.project?.pages || []) delete p.batchError;
      renderBatchErrors();
      renderPageList(els);
      try { await saveProjectNow({ silent: true }); } catch { /* ignore */ }
      return;
    }
    const item = e.target.closest('[data-error-page]');
    if (!item) return;
    const pid = item.dataset.errorPage;
    if (pid && pid !== state.pageId) await selectPage(pid);
    const page = currentPage();
    if (page?.batchError) {
      const idx = (state.project?.pages || []).findIndex((x) => x.id === page.id);
      showToast(`P${idx + 1} · ${page.originalFilename}「${page.batchError.stageLabel || '处理'}」：${page.batchError.message}`, 'error', 6000);
    }
  });
  els.acceptPageBtn.addEventListener('click', acceptPageTranslations);

  els.sortBoxesBtn.addEventListener('click', () => {
    const page = currentPage();
    if (!page?.boxes.length) return;
    const beforeBoxes = cloneBoxes(page.boxes);
    page.boxes.sort((a, b) => {
      const bandA = Math.floor((a.y + a.h * 0.35) / 0.22);
      const bandB = Math.floor((b.y + b.h * 0.35) / 0.22);
      if (bandA !== bandB) return bandA - bandB;
      return (b.x + b.w) - (a.x + a.w);
    });
    page.boxes.forEach((b, i) => { b.order = i + 1; });
    history.push({ type: 'boxes', before: beforeBoxes, after: cloneBoxes(page.boxes), label: '重排序号' });
    renderBoxList(els);
    syncTypesetInspector(els);
    canvas.requestOverlay();
    markDirty();
  });

  els.autoFitFontsBtn.addEventListener('click', () => {
    const page = currentPage();
    if (!page || !state.rawImg) return;
    const beforeBoxes = cloneBoxes(page.boxes);
    for (const box of page.boxes) autoFitBoxFont(box, state.rawImg.naturalWidth, state.rawImg.naturalHeight);
    history.push({ type: 'boxes', before: beforeBoxes, after: cloneBoxes(page.boxes), label: '适配字号' });
    renderBoxList(els);
    syncTypesetInspector(els);
    canvas.requestComposite();
    markDirty();
    showToast('已按气泡面积自动适配字号', 'success');
  });

  els.reOcrEmptyBtn.addEventListener('click', () => {
    document.getElementById('pageMorePop').open = false;
    const page = currentPage();
    if (!page) return;
    const emptyIds = page.boxes.filter((b) => !(b.originalText || '').trim()).map((b) => b.id);
    if (!emptyIds.length) return showToast('本页所有气泡均已有原文', 'success');
    runOcrStage(page, { targetBoxIds: emptyIds });
  });

  els.resetPageBtn.addEventListener('click', async () => {
    document.getElementById('pageMorePop').open = false;
    const page = currentPage();
    if (!page) return;
    const idx = state.project.pages.findIndex((p) => p.id === page.id) + 1;
    const ok = await showModalConfirm({
      title: `重置 P${idx}`,
      message: `确定清空 P${idx}（${page.originalFilename}）的全部切框、译文与修补层？\n原图保留，已清除的图层会归档到工程 .trash/ 目录。`,
      confirmText: '确认重置',
      danger: true,
    });
    if (!ok) return;
    try {
      const { archived } = await api(`/api/projects/${state.project.id}/pages/${page.id}/reset`, {
        method: 'POST',
        body: '{}',
      });
      state.dirtyPaint = false;
      state.dirtyAuto = false;
      state.dirtyProject = false;
      await loadProject(state.project.id);
      await selectPage(page.id, { skipFlush: true });
      showToast(`P${idx} 已重置${archived.length ? `，已归档 ${archived.length} 个图层` : ''}；本页已存档，可用「恢复本页」一键还原`, 'success', 5200);
    } catch (err) {
      showToast(`重置失败: ${err.message}`, 'error');
    }
  });

  // 恢复本页：把撤回前的气泡 / 原文 / 译文 / 修补层原样放回（0 次模型调用）
  els.restorePageBtn?.addEventListener('click', async () => {
    const page = currentPage();
    if (!page) return;
    const archive = Array.isArray(page.archive) ? page.archive : [];
    if (!archive.length) {
      showToast('本页没有可恢复的存档（重置本页后才会生成）', 'info', 3000);
      return;
    }
    const snap = archive[0];
    const idx = state.project.pages.findIndex((p) => p.id === page.id) + 1;
    const ok = await showModalConfirm({
      title: `恢复 P${idx}`,
      message: `恢复本页撤回前的气泡、原文、译文与修补层？（存档时间 ${String(snap.at || '').replace('T', ' ').slice(0, 16)}）\n全程使用本地存档，不会调用模型。`,
      confirmText: '恢复',
    });
    if (!ok) return;
    try {
      const res = await api(`/api/projects/${state.project.id}/pages/${page.id}/restore`, {
        method: 'POST',
        body: JSON.stringify({ archiveId: snap.id }),
      });
      state.dirtyPaint = false;
      state.dirtyAuto = false;
      state.dirtyProject = false;
      await loadProject(state.project.id);
      await selectPage(page.id, { skipFlush: true });
      const n = res.page?.boxes?.length || 0;
      showToast(`已恢复 P${idx}：${n} 个气泡（复用已识别的原文与译文，0 次模型调用）`, 'success', 4600);
    } catch (err) {
      showToast(`恢复失败: ${err.message}`, 'error');
    }
  });

  els.boxList.addEventListener('click', (e) => {
    const card = e.target.closest('[data-box-id]');
    if (!card) return;
    const boxId = card.dataset.boxId;
    const action = e.target.closest('[data-action]')?.dataset.action;

    if (action === 'delete') {
      state.selectedBoxId = boxId;
      deleteSelectedBox();
      return;
    }
    if (action === 'undo-box') {
      undoBoxById(boxId);
      return;
    }
    if (action === 'reocr') {
      runOcrStage(currentPage(), { targetBoxIds: [boxId], force: true });
      return;
    }
    if (action === 'retrans') {
      runTranslateStage(currentPage(), { targetIds: [boxId] });
      return;
    }
    if (action === 'open-typeset') {
      state.selectedBoxId = boxId;
      switchTab('typeset');
    }
    if (state.selectedBoxId !== boxId || action === 'focus-box') {
      state.selectedBoxId = boxId;
      els.boxList.querySelectorAll('.box-card').forEach((c) => c.classList.toggle('active', c.dataset.boxId === boxId));
      syncTypesetInspector(els);
      syncToolSelectionUI(els);
      canvas.requestOverlay();
      if (action === 'focus-box') {
        const box = currentBox();
        if (box) canvas.centerOnBox(box);
      }
    }
  });

  // Incremental input updates (no DOM destruction during typing!)
  els.boxList.addEventListener('input', (e) => {
    const card = e.target.closest('[data-box-id]');
    const field = e.target.dataset.field;
    if (!card || !field) return;
    const box = currentPage()?.boxes.find((b) => b.id === card.dataset.boxId);
    if (!box) return;
    box[field] = e.target.value;
    const previewEl = card.querySelector('.box-preview');
    if (previewEl) previewEl.textContent = formatBoxPreview(box);
    if (field === 'status') {
      card.dataset.status = box.status;
      canvas.requestOverlay();
      renderPageList(els);
    } else if (field === 'translatedText') {
      if (box.status === 'pending' && box.translatedText.trim()) {
        box.status = 'draft';
        card.dataset.status = 'draft';
        const sel = card.querySelector('select[data-field="status"]');
        if (sel) sel.value = 'draft';
        renderPageList(els);
      }
      canvas.requestComposite();
    }
    updateBoxSummary(els);
    renderPipeline();
    markDirty();
  });

  // 单框编辑：focusin 时留一份「编辑前快照」，change（失焦提交）时写成可单框撤回的记录
  let boxEditSnapshot = null;
  els.boxList.addEventListener('focusin', (e) => {
    const card = e.target.closest('[data-box-id]');
    if (!card) return;
    const box = currentPage()?.boxes.find((b) => b.id === card.dataset.boxId);
    if (!box) return;
    boxEditSnapshot = { boxId: box.id, field: e.target.dataset.field, before: cloneBox(box) };
  });
  els.boxList.addEventListener('change', (e) => {
    const card = e.target.closest('[data-box-id]');
    const field = e.target.dataset.field;
    if (!card || !field) return;
    const page = currentPage();
    const box = page?.boxes.find((b) => b.id === card.dataset.boxId);
    if (!box || !boxEditSnapshot || boxEditSnapshot.boxId !== box.id) return;
    const before = boxEditSnapshot.before;
    boxEditSnapshot = null;
    if (!before || JSON.stringify(before) === JSON.stringify(box)) return;
    history.push({
      type: 'boxes',
      before: [before],
      after: [cloneBox(box)],
      label: field === 'status' ? '修改校对状态' : field === 'translatedText' ? '编辑译文' : '编辑原文',
      scope: { type: 'box', boxId: box.id },
    });
    renderBoxList(els);
    renderPipeline();
  });

  // Ctrl+Enter in translation textarea -> Proofread & Jump to Next Bubble
  els.boxList.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && (e.target.classList.contains('dst') || e.target.classList.contains('src'))) {
      e.preventDefault();
      e.target.blur();
      setStatus('已退出编辑：J/K 切换气泡，A 接受并跳下一框，Q 标存疑，Shift+A 接受本页并跳下一页');
      return;
    }
    if (!(e.ctrlKey || e.metaKey) || e.key !== 'Enter') return;
    const card = e.target.closest('[data-box-id]');
    if (!card || !e.target.classList.contains('dst')) return;
    e.preventDefault();
    const page = currentPage();
    if (!page) return;
    const idx = page.boxes.findIndex((b) => b.id === card.dataset.boxId);
    if (idx < 0) return;
    page.boxes[idx].status = 'proofread';
    card.dataset.status = 'proofread';
    const sel = card.querySelector('select[data-field="status"]');
    if (sel) sel.value = 'proofread';
    markDirty();
    renderPipeline();
    renderPageList(els);

    const nextBox = page.boxes[idx + 1] || page.boxes[0];
    if (nextBox) {
      state.selectedBoxId = nextBox.id;
      els.boxList.querySelectorAll('.box-card').forEach((c) => c.classList.toggle('active', c.dataset.boxId === nextBox.id));
      syncTypesetInspector(els);
      canvas.centerOnBox(nextBox);
      const nextCard = els.boxList.querySelector(`[data-box-id="${nextBox.id}"]`);
      nextCard?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      nextCard?.querySelector('textarea.dst')?.focus();
    }
  });

  // Typeset Inspector Controls
  els.tsPresetGrid.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-preset]');
    const box = currentBox();
    if (!btn || !box) return;
    const p = PRESETS[btn.dataset.preset];
    if (!p) return;
    box.preset = btn.dataset.preset;
    box.fontFamily = p.fontFamily;
    box.fillColor = p.fillColor;
    box.strokeColor = p.strokeColor;
    box.strokeWidth = p.strokeWidth;
    box.lineHeight = p.lineHeight;
    box.textStyle = p.textStyle || 'solid';
    syncTypesetInspector(els);
    renderBoxList(els);
    canvas.requestComposite();
    markDirty();
  });

  const bindTsField = (el, field, isNum = false, afterFn = null) => {
    el.addEventListener('input', () => {
      const box = currentBox();
      if (!box) return;
      box[field] = isNum ? Number(el.value) : el.value;
      afterFn?.(box);
      canvas.requestComposite();
      renderPipeline();
      markDirty();
    });
  };
  bindTsField(els.tsWritingMode, 'writingMode', false, () => renderBoxList(els));
  bindTsField(els.tsSfxMode, 'sfxMode');
  bindTsField(els.tsFontFamily, 'fontFamily');
  bindTsField(els.tsFontSize, 'fontSize', true, (b) => {
    els.tsFontSizeVal.textContent = String(b.fontSize);
    const chip = els.boxList.querySelector(`[data-box-id="${b.id}"] .box-meta-chip`);
    if (chip) chip.textContent = `${b.writingMode === 'horizontal' ? '横排' : '竖排'} · ${b.fontSize}px`;
  });
  bindTsField(els.tsStrokeWidth, 'strokeWidth', true, (b) => { els.tsStrokeWidthVal.textContent = String(b.strokeWidth); });
  bindTsField(els.tsFillColor, 'fillColor');
  bindTsField(els.tsStrokeColor, 'strokeColor');
  bindTsField(els.tsRotation, 'rotation', true, (b) => { els.tsRotationVal.textContent = `${b.rotation}°`; });
  bindTsField(els.tsLineHeight, 'lineHeight', true, (b) => { els.tsLineHeightVal.textContent = Number(b.lineHeight).toFixed(2); });
  bindTsField(els.tsEmphasisText, 'emphasisText', false, () => renderBoxList(els));
  bindTsField(els.tsTextDepth, 'textDepth', true, () => renderBoxList(els));

  // 字形风格：实心 / 空心 / 空心+实心混排
  els.tsStyleGrid?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-textstyle]');
    const box = currentBox();
    const page = currentPage();
    if (!btn || !box || !page) return;
    const beforeBoxes = cloneBoxes(page.boxes);
    box.textStyle = btn.dataset.textstyle;
    history.push({
      type: 'boxes',
      before: beforeBoxes,
      after: cloneBoxes(page.boxes),
      label: '切换字形风格',
      scope: { type: 'box', boxId: box.id },
    });
    syncTypesetInspector(els);
    renderBoxList(els);
    canvas.requestComposite();
    markDirty();
  });

  els.tsApplyAllBtn.addEventListener('click', () => {
    const page = currentPage();
    const cur = currentBox();
    if (!page || !cur) return;
    const beforeBoxes = cloneBoxes(page.boxes);
    for (const b of page.boxes) {
      if (b.id === cur.id) continue;
      b.preset = cur.preset;
      b.fontFamily = cur.fontFamily;
      b.fontSize = cur.fontSize;
      b.strokeWidth = cur.strokeWidth;
      b.fillColor = cur.fillColor;
      b.strokeColor = cur.strokeColor;
      b.lineHeight = cur.lineHeight;
    }
    history.push({ type: 'boxes', before: beforeBoxes, after: cloneBoxes(page.boxes), label: '批量同步样式' });
    renderBoxList(els);
    canvas.requestComposite();
    markDirty();
    showToast('已将当前气泡排版样式应用到本页所有气泡', 'success');
  });

  // Glossary & Work Context
  [els.workContextInput, els.stylePromptInput].forEach((i) => i.addEventListener('input', markDirty));
  els.sfxModeSelect.addEventListener('change', () => {
    if (!state.project) return;
    state.project.sfxMode = els.sfxModeSelect.value;
    canvas.requestComposite();
    renderPipeline();
    markDirty();
  });

  els.addGlossBtn.addEventListener('click', () => {
    const source = els.glossSource.value.trim();
    const target = els.glossTarget.value.trim();
    const note = els.glossNote.value.trim();
    if (!source || !target || !state.project) return;
    state.project.glossary.push({ source, target, note });
    els.glossSource.value = '';
    els.glossTarget.value = '';
    els.glossNote.value = '';
    renderGlossary(els);
    markDirty();
  });

  els.glossaryList.addEventListener('click', (e) => {
    const idx = e.target.dataset.glossIdx;
    if (idx === undefined || !state.project) return;
    state.project.glossary.splice(Number(idx), 1);
    renderGlossary(els);
    markDirty();
  });

  els.extractGlossBtn.addEventListener('click', async () => {
    if (!state.project) return;
    els.extractGlossBtn.disabled = true;
    setStatus('正在调用模型世界知识提取官方术语表...');
    try {
      const sampleTexts = (currentPage()?.boxes || []).map((b) => b.originalText).filter(Boolean);
      const res = await api('/api/extract-glossary', {
        method: 'POST',
        body: JSON.stringify({
          workContext: els.workContextInput.value.trim(),
          projectName: state.project.name || '',
          sampleTexts,
          baseUrl: state.settings.baseUrl,
          model: state.settings.chatModel,
        }),
      });
      if (res.detectedWork && !els.workContextInput.value.trim()) {
        els.workContextInput.value = res.detectedWork;
      }
      const existing = new Set((state.project.glossary || []).map((g) => g.source));
      let added = 0;
      for (const item of res.glossary || []) {
        if (!existing.has(item.source)) {
          state.project.glossary.push(item);
          existing.add(item.source);
          added++;
        }
      }
      renderGlossary(els);
      await saveProjectNow({ silent: true });
      showToast(`识别作品：${res.detectedWork || '已匹配'}，新增 ${added} 条术语`, 'success');
    } catch (err) {
      showToast(`术语提取失败: ${err.message}`, 'error');
    } finally {
      els.extractGlossBtn.disabled = false;
    }
  });

  // Save & Dialogs
  els.saveProjectBtn.addEventListener('click', () => saveProjectNow());
  els.workerBadge.addEventListener('click', () => refreshWorkerHealth(false));
  els.presetLocalWorkerBtn.addEventListener('click', () => {
    els.workerUrlInput.value = 'http://127.0.0.1:8765';
    els.workerStatusBox.textContent = '已填入本机/USB 地址，点击「测试连接并测速」验证。';
  });
  els.testWorkerBtn.addEventListener('click', async () => {
    // 测试连接只读表单值，不污染已保存的节点配置（只有点「保存设置」才落盘）
    const probe = {
      workerUrl: els.workerUrlInput.value.trim() || 'http://127.0.0.1:8765',
      workerToken: els.workerTokenInput.value.trim(),
      inpaintWorkerUrl: els.inpaintWorkerUrlInput.value.trim(),
    };
    els.workerStatusBox.textContent = '正在检测视觉节点...';
    await refreshWorkerHealth(false, probe);
  });

  els.phonePairBtn?.addEventListener('click', openPhonePairDialog);
  els.phonePairRefreshBtn?.addEventListener('click', () => startPhonePairing());
  els.closePhonePairBtn?.addEventListener('click', closePhonePairDialog);
  els.phonePairCancelBtn?.addEventListener('click', closePhonePairDialog);
  els.phonePairDialog?.addEventListener('cancel', (e) => { e.preventDefault(); closePhonePairDialog(); });
  els.phoneCheckBtn?.addEventListener('click', async () => {
    els.workerStatusBox.textContent = '正在检测手机/视觉节点…';
    await refreshWorkerHealth(false);
  });
  els.phoneForgetBtn?.addEventListener('click', async () => {
    const ok = await showModalConfirm({ title: '忘记此手机', message: '将清除电脑端已配对的手机节点记录（不影响手机端），确定吗？', confirmText: '忘记', danger: true });
    if (!ok) return;
    try {
      await api('/api/phone/forget', { method: 'POST', body: JSON.stringify({}) });
      showToast('已清除手机配对记录', 'info');
      refreshPhoneNodeStatus();
    } catch (err) {
      showToast(`清除失败: ${err.message}`, 'error');
    }
  });
  els.phoneModelsPrepareBtn?.addEventListener('click', async () => {
    try {
      const res = await api('/api/models/ensure', { method: 'POST', body: JSON.stringify({}) });
      renderPhoneModels(res.models);
      showToast('已开始下载缺失模型，下载完成后再让手机继续配对', 'info', 4200);
      const timer = setInterval(async () => {
        try {
          const st = await api('/api/phone/status');
          renderPhoneModels(st.models);
          if (!st.models.some((m) => m.downloading)) clearInterval(timer);
        } catch { clearInterval(timer); }
      }, 1500);
    } catch (err) {
      showToast(`下载模型失败: ${err.message}`, 'error');
    }
  });

  els.settingsBtn.addEventListener('click', () => { els.settingsDialog.showModal(); refreshPhoneNodeStatus(); });
  els.closeSettingsBtn.addEventListener('click', () => els.settingsDialog.close());
  els.fetchModelsBtn.addEventListener('click', async () => {
    const baseUrl = els.baseUrlInput.value.trim() || 'https://api.deepseek.com';
    const customKey = els.apiKeyInput.value.trim();
    els.fetchModelsBtn.disabled = true;
    const prevLabel = els.fetchModelsBtn.textContent;
    els.fetchModelsBtn.textContent = '获取中…';
    try {
      const headers = customKey ? { 'X-DeepSeek-Key': customKey } : {};
      const res = await api(`/api/models?baseUrl=${encodeURIComponent(baseUrl)}`, { headers });
      const models = res.models || [];
      if (!models.length) {
        showToast('接口未返回可用模型', 'error');
        return;
      }
      const cur = els.chatModelInput.value.trim();
      els.modelSelect.innerHTML = models.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('');
      if (models.includes(cur)) {
        els.modelSelect.value = cur;
      } else {
        els.modelSelect.selectedIndex = 0;
        els.chatModelInput.value = models[0];
      }
      els.modelSelect.classList.remove('hidden');
      showToast(`已获取 ${models.length} 个模型`, 'success');
    } catch (err) {
      showToast(`获取模型失败: ${err.message}`, 'error');
    } finally {
      els.fetchModelsBtn.disabled = false;
      els.fetchModelsBtn.textContent = prevLabel;
    }
  });
  els.modelSelect.addEventListener('change', () => {
    if (els.modelSelect.value) els.chatModelInput.value = els.modelSelect.value;
  });
  els.saveSettingsBtn.addEventListener('click', () => {
    state.settings = {
      ...state.settings,
      apiKey: els.apiKeyInput.value.trim(),
      baseUrl: els.baseUrlInput.value.trim() || 'https://api.deepseek.com',
      chatModel: els.chatModelInput.value.trim() || 'deepseek-chat',
      workerUrl: els.workerUrlInput.value.trim() || 'http://127.0.0.1:8765',
      inpaintWorkerUrl: els.inpaintWorkerUrlInput.value.trim(),
      inpaintMode: els.inpaintModeSelect?.value === 'fast' ? 'fast' : 'full',
      workerToken: els.workerTokenInput.value.trim(),
      batchOcr: els.batchOcrInput.checked,
    };
    saveSettingsToStorage(state.settings);
    els.settingsDialog.close();
    const nextStyle = els.uiStyleSelect?.value || UI_STYLE;
    if (nextStyle !== UI_STYLE) {
      try { localStorage.setItem(UI_STYLE_KEY, nextStyle); } catch { /* ignore */ }
      location.href = nextStyle === 'classic' ? '/classic.html' : '/';
      return;
    }
    if (state.settings.apiKey) document.getElementById('apiHintBtn')?.classList.add('hidden');
    refreshWorkerHealth(true);
    showToast('设置已保存到本地浏览器', 'success');
  });

  els.segmentBtn?.addEventListener('click', () => runSegmentStage());
  els.detectParamsBtn.addEventListener('click', () => {
    document.getElementById('batchPop').open = false;
    els.detectConfInput.value = String(state.settings.detectConf ?? 0.38);
    els.detectConfVal.textContent = els.detectConfInput.value;
    els.detectDilateInput.value = String(state.settings.detectDilate ?? 3);
    els.detectDilateVal.textContent = `${els.detectDilateInput.value}px`;
    els.detectDenoiseInput.checked = Boolean(state.settings.detectDenoise);
    els.detectParamsDialog.showModal();
  });
  els.detectConfInput.addEventListener('input', () => { els.detectConfVal.textContent = els.detectConfInput.value; });
  els.detectDilateInput.addEventListener('input', () => { els.detectDilateVal.textContent = `${els.detectDilateInput.value}px`; });
  els.closeDetectParamsBtn.addEventListener('click', () => els.detectParamsDialog.close());
  els.saveDetectParamsBtn.addEventListener('click', () => {
    state.settings.detectConf = Number(els.detectConfInput.value);
    state.settings.detectDilate = Number(els.detectDilateInput.value);
    state.settings.detectDenoise = els.detectDenoiseInput.checked;
    saveSettingsToStorage(state.settings);
    els.detectParamsDialog.close();
    showToast('切框参数已保存', 'success');
  });

  els.helpBtn.addEventListener('click', () => els.helpDialog.showModal());
  els.closeHelpBtn.addEventListener('click', () => els.helpDialog.close());

  [els.settingsDialog, els.detectParamsDialog, els.helpDialog].forEach((dlg) => {
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  });

  document.addEventListener('click', (e) => {
    document.querySelectorAll('details.pop[open]').forEach((d) => {
      if (!d.contains(e.target)) d.open = false;
    });
  });

  // Global Keyboard Shortcuts
  const TOOL_KEYS = { v: 'select', h: 'hand', r: 'draw', b: 'brush', s: 'clone', e: 'eraser', u: 'region-undo' };
  const inInput = () => ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
  // 真正会接收字符输入的控件（文本框 / 多行文本 / 可编辑区域）；滑杆、颜色、下拉、按钮等不算
  const isTextEntry = () => {
    const el = document.activeElement;
    if (!el) return false;
    if (el.isContentEditable) return true;
    if (el.tagName === 'TEXTAREA') return true;
    if (el.tagName === 'INPUT') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      return ['text', 'search', 'email', 'url', 'password', 'tel'].includes(t);
    }
    return false;
  };
  const anyDialogOpen = () => els.settingsDialog.open || els.detectParamsDialog.open || els.helpDialog.open || els.batchDialog?.open || document.getElementById('modalDialog').open;

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveProjectNow();
      return;
    }
    if (previewState.open) {
      if (e.key === 'Escape' || e.key.toLowerCase() === 'p') { e.preventDefault(); closePreviewMode(); return; }
      if (e.key === 'ArrowLeft' || e.key.toLowerCase() === 'k') { e.preventDefault(); stepPreviewPage(-1); return; }
      if (e.key === 'ArrowRight' || e.key.toLowerCase() === 'j') { e.preventDefault(); stepPreviewPage(1); return; }
      return;
    }
    if (anyDialogOpen()) return;

    // Shift+A（接受本页并跳下一页）跨「翻校 / 排版」两个页签生效：焦点停在排版面板的滑杆 / 下拉 / 颜色等非文本控件上时也能触发；文本输入框内仍正常输入大写 A
    if (!e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && e.shiftKey && e.key.toLowerCase() === 'a' && !isTextEntry()) {
      e.preventDefault();
      acceptPageTranslations();
      return;
    }

    if (!inInput()) {
      if (e.code === 'Space') {
        e.preventDefault();
        canvas.setSpacePanning(true);
        return;
      }
      if (e.key === '\\') {
        e.preventDefault();
        const next = !state.comparingRaw;
        els.compareRawBtn.classList.toggle('compare-on', next);
        canvas.setComparingRaw(next);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) history.redo((entry, dir) => canvas.applyHistoryEntry(entry, dir));
        else history.undo((entry, dir) => canvas.applyHistoryEntry(entry, dir));
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        history.redo((entry, dir) => canvas.applyHistoryEntry(entry, dir));
        return;
      }
      if (e.altKey && e.key.toLowerCase() === 'z') {
        // Alt+Z：只撤回当前选中气泡的一次改动，不动同页其它气泡
        e.preventDefault();
        if (!state.selectedBoxId) {
          showToast('请先选中一个气泡', 'info', 2000);
          return;
        }
        undoBoxById(state.selectedBoxId);
        return;
      }
      if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        const pages = state.project?.pages || [];
        const idx = pages.findIndex((p) => p.id === state.pageId);
        const next = idx + (e.key === 'ArrowRight' ? 1 : -1);
        if (next >= 0 && next < pages.length) selectPage(pages[next].id);
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (TOOL_KEYS[k]) {
          selectTool(TOOL_KEYS[k]);
          return;
        }
        if (k === '[' || k === ']') {
          const next = Math.max(4, Math.min(96, state.brushSize + (k === ']' ? 4 : -4)));
          state.brushSize = next;
          els.brushSizeInput.value = String(next);
          els.brushSizeVal.textContent = String(next);
          canvas.requestOverlay();
          return;
        }
        if (k === 'j' || k === 'k') { e.preventDefault(); stepSelectedBox(k === 'j' ? 1 : -1); return; }
        if (k === 'p') { e.preventDefault(); openPreviewMode(); return; }
        if (k === 'f') {
          e.preventDefault();
          const page = currentPage();
          const targetId = state.selectedBoxId || page?.boxes?.[0]?.id;
          if (targetId) selectBoxById(targetId, { center: true });
          return;
        }
        if (k === 'q') { e.preventDefault(); reviewMarkCurrent('question'); return; }
        if (k === 'a') {
          e.preventDefault();
          reviewMarkCurrent('proofread');
          return;
        }
        if (k === '0') { canvas.fitZoom(); return; }
        if (k === '1') { canvas.setZoomAtCenter(1); return; }
        if (k === '=' || k === '+') { canvas.setZoomAtCenter(state.zoom * 1.15); return; }
        if (k === '-') { canvas.setZoomAtCenter(state.zoom / 1.15); return; }
        if (k === '?') { els.helpDialog.showModal(); return; }
        if (e.key === 'Escape') {
          state.selectedBoxId = null;
          canvas.requestOverlay();
          renderBoxList(els);
          syncTypesetInspector(els);
          syncToolSelectionUI(els);
          return;
        }
        if ((e.key === 'Delete' || e.key === 'Backspace') && state.selectedBoxId) {
          e.preventDefault();
          deleteSelectedBox();
          return;
        }
      }
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') canvas.setSpacePanning(false);
  });

  window.addEventListener('beforeunload', (e) => {
    if (state.dirtyProject || state.dirtyPaint || state.dirtyAuto) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  window.addEventListener('resize', () => {
    if (state.rawImg) canvas.fitZoom();
  });
}

async function init() {
  applyTheme(loadTheme());
  hydrateIcons();
  syncToolSelectionUI(els);

  els.apiKeyInput.value = state.settings.apiKey;
  els.baseUrlInput.value = state.settings.baseUrl;
  els.chatModelInput.value = state.settings.chatModel;
  els.workerUrlInput.value = state.settings.workerUrl;
  els.inpaintWorkerUrlInput.value = state.settings.inpaintWorkerUrl || '';
  if (els.inpaintModeSelect) els.inpaintModeSelect.value = state.settings.inpaintMode === 'fast' ? 'fast' : 'full';
  els.workerTokenInput.value = state.settings.workerToken || '';
  els.batchOcrInput.checked = Boolean(state.settings.batchOcr);
  if (els.uiStyleSelect) els.uiStyleSelect.value = UI_STYLE;

  const health = await api('/api/health');
  els.envKeyHint.textContent = health.hasEnvKey
    ? '服务端 .env 已检测到 DEEPSEEK_API_KEY（此处可留空）。'
    : '服务端未配置 .env 密钥，请在此填入 DeepSeek API Key。';

  bindEvents();
  await Promise.all([refreshProjects(), refreshWorkerHealth(true), refreshPhoneNodeStatus()]);
  const apiHintBtn = document.getElementById('apiHintBtn');
  const needsKey = !health.hasEnvKey && !state.settings.apiKey;
  apiHintBtn?.classList.toggle('hidden', !needsKey);
  apiHintBtn?.addEventListener('click', () => els.settingsDialog.showModal());
  if (needsKey) {
    // 不自动弹设置挡住工作区：用顶部胶囊 + 轻提示引导
    showToast('尚未配置 DeepSeek API Key：点击顶部「配置 API Key」前往设置', 'info', 5200);
  }
}

init().catch((err) => {
  setStatus(`初始化失败: ${err.message}`);
  showToast(`初始化失败: ${err.message}`, 'error');
});
