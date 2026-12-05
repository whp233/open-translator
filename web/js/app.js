import {
  THEME_KEY,
  PRESETS,
  STATUS_META,
  STAGE_KEYS,
  state,
  autoCtx,
  paintCtx,
  maskCtx,
  currentPage,
  selectedBox,
  isSfxKept,
  stageStatus,
  escapeHtml,
  cloneBoxes,
  clearPageHistory,
  getHistoryCounts,
  pushHistoryEntry,
  snapshotCanvasCanvas,
  applyHistoryStep,
  saveSettingsToStorage,
} from './state.js';

import {
  hitTestHandle,
  getHandleCursor,
  renderCanvas,
  buildBubbleCollage,
  stampClone,
  strokeLayer,
  sampleCanvasColor,
  fillSingleBoxBackground,
} from './canvas.js';

const $ = (id) => document.getElementById(id);

const els = {
  projectSelect: $('projectSelect'),
  projectMenuPop: $('projectMenuPop'),
  newProjectBtn: $('newProjectBtn'),
  renameProjectBtn: $('renameProjectBtn'),
  workerPill: $('workerPill'),
  pipeline: $('pipeline'),
  detectWorkerBtn: $('detectWorkerBtn'),
  collageOcrBtn: $('collageOcrBtn'),
  inpaintWorkerBtn: $('inpaintWorkerBtn'),
  translatePageBtn: $('translatePageBtn'),
  runAllBtn: $('runAllBtn'),
  saveProjectBtn: $('saveProjectBtn'),
  themeToggleBtn: $('themeToggleBtn'),
  shortcutsBtn: $('shortcutsBtn'),
  settingsBtn: $('settingsBtn'),
  exportPngBtn: $('exportPngBtn'),

  toolGrid: $('toolGrid'),
  undoBtn: $('undoBtn'),
  redoBtn: $('redoBtn'),
  compareBtn: $('compareBtn'),
  compareBadge: $('compareBadge'),

  toolTitlePill: $('toolTitlePill'),
  selectIdleHint: $('selectIdleHint'),
  selectBoxActions: $('selectBoxActions'),
  selectedBoxTag: $('selectedBoxTag'),
  ocrSingleBoxBtn: $('ocrSingleBoxBtn'),
  fillSingleBoxBtn: $('fillSingleBoxBtn'),
  deleteSelectedBoxBtn: $('deleteSelectedBoxBtn'),
  drawWritingModeSelect: $('drawWritingModeSelect'),
  brushSizeInput: $('brushSizeInput'),
  brushSizeVal: $('brushSizeVal'),
  brushColorInput: $('brushColorInput'),
  autoFillBtn: $('autoFillBtn'),
  pickCloneBtn: $('pickCloneBtn'),
  cloneSourceLabel: $('cloneSourceLabel'),

  zoomOutBtn: $('zoomOutBtn'),
  zoomLabel: $('zoomLabel'),
  zoomInBtn: $('zoomInBtn'),
  zoomFitBtn: $('zoomFitBtn'),
  layersPop: $('layersPop'),
  toggleAuto: $('toggleAuto'),
  togglePaint: $('togglePaint'),
  toggleMask: $('toggleMask'),
  toggleTypeset: $('toggleTypeset'),
  toggleBoxes: $('toggleBoxes'),

  canvasViewport: $('canvasViewport'),
  emptyHint: $('emptyHint'),
  canvasStack: $('canvasStack'),
  mainCanvas: $('mainCanvas'),

  boxSummary: $('boxSummary'),
  sortBoxesBtn: $('sortBoxesBtn'),
  autoFitFontsBtn: $('autoFitFontsBtn'),
  moreActionsPop: $('moreActionsPop'),
  markAllProofBtn: $('markAllProofBtn'),
  fullPageOcrBtn: $('fullPageOcrBtn'),
  exportAllPngBtn: $('exportAllPngBtn'),
  resetPageBtn: $('resetPageBtn'),
  filterPills: $('filterPills'),
  boxList: $('boxList'),

  workContextInput: $('workContextInput'),
  extractGlossBtn: $('extractGlossBtn'),
  stylePromptInput: $('stylePromptInput'),
  sfxModeSelect: $('sfxModeSelect'),
  glossSource: $('glossSource'),
  glossTarget: $('glossTarget'),
  glossNote: $('glossNote'),
  addGlossBtn: $('addGlossBtn'),
  glossaryList: $('glossaryList'),

  imageUploadInput: $('imageUploadInput'),
  prevPageBtn: $('prevPageBtn'),
  nextPageBtn: $('nextPageBtn'),
  pageList: $('pageList'),
  pageCount: $('pageCount'),
  statusText: $('statusText'),
  toastStack: $('toastStack'),

  settingsDialog: $('settingsDialog'),
  closeSettingsBtn: $('closeSettingsBtn'),
  apiKeyInput: $('apiKeyInput'),
  baseUrlInput: $('baseUrlInput'),
  chatModelInput: $('chatModelInput'),
  envKeyHint: $('envKeyHint'),
  workerUrlInput: $('workerUrlInput'),
  testWorkerBtn: $('testWorkerBtn'),
  workerStatusBox: $('workerStatusBox'),
  rawOcrOutput: $('rawOcrOutput'),
  saveSettingsBtn: $('saveSettingsBtn'),

  projectDialog: $('projectDialog'),
  projectDialogTitle: $('projectDialogTitle'),
  projectForm: $('projectForm'),
  projectNameInput: $('projectNameInput'),
  closeProjectBtn: $('closeProjectBtn'),

  confirmDialog: $('confirmDialog'),
  confirmTitle: $('confirmTitle'),
  confirmBody: $('confirmBody'),
  confirmCancelBtn: $('confirmCancelBtn'),
  confirmOkBtn: $('confirmOkBtn'),

  shortcutsDialog: $('shortcutsDialog'),
  closeShortcutsBtn: $('closeShortcutsBtn'),
};

const TOOL_NAMES = {
  select: '选择工具',
  draw: '手动画框',
  hand: '抓手平移',
  brush: '精修笔刷',
  clone: '仿制图章',
  eyedropper: '吸管取色',
  eraser: '擦人工精修层',
  erase_auto: '擦 AI 修补层',
};

/* ---------- Theme ---------- */
function applySavedTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === 'light' || saved === 'dark') {
    document.documentElement.dataset.theme = saved;
  } else {
    delete document.documentElement.dataset.theme;
  }
}

function toggleTheme() {
  const prefersLight = window.matchMedia('(prefers-color-scheme: light)').matches;
  const current = document.documentElement.dataset.theme || (prefersLight ? 'light' : 'dark');
  const next = current === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem(THEME_KEY, next);
  toast(`已切换至${next === 'dark' ? '深色工作台' : '浅色纸面'}模式`, 'info');
}

/* ---------- Status & Toasts ---------- */
function setStatus(msg, tone = '') {
  els.statusText.textContent = msg;
  els.statusText.dataset.tone = tone || (/失败|错误|不可用/.test(msg) ? 'error' : '');
}

function toast(msg, tone = 'info', duration = 3200) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.dataset.tone = tone;
  el.innerHTML = `<span>${escapeHtml(msg)}</span><button type="button" class="ghost" aria-label="关闭通知">✕</button>`;
  const close = () => el.remove();
  el.querySelector('button').addEventListener('click', close);
  els.toastStack.appendChild(el);
  if (duration > 0) setTimeout(close, duration);
}

/* ---------- Modal Helpers ---------- */
function askConfirm({ title, body, okText = '确认', danger = false }) {
  return new Promise((resolve) => {
    els.confirmTitle.textContent = title;
    els.confirmBody.textContent = body;
    els.confirmOkBtn.textContent = okText;
    els.confirmOkBtn.className = danger ? 'danger' : 'primary';

    const cleanup = (val) => {
      els.confirmOkBtn.removeEventListener('click', onOk);
      els.confirmCancelBtn.removeEventListener('click', onCancel);
      els.confirmDialog.removeEventListener('cancel', onCancel);
      if (els.confirmDialog.open) els.confirmDialog.close();
      resolve(val);
    };
    const onOk = () => cleanup(true);
    const onCancel = () => cleanup(false);

    els.confirmOkBtn.addEventListener('click', onOk);
    els.confirmCancelBtn.addEventListener('click', onCancel);
    els.confirmDialog.addEventListener('cancel', onCancel);
    els.confirmDialog.showModal();
  });
}

let projectDialogMode = 'create';
function openProjectDialog(mode) {
  projectDialogMode = mode;
  els.projectDialogTitle.textContent = mode === 'rename' ? '重命名当前工程' : '新建漫画工程';
  els.projectNameInput.value = mode === 'rename'
    ? (state.project?.name || '')
    : `漫画工程 ${new Date().toLocaleDateString()}`;
  els.projectDialog.showModal();
  els.projectNameInput.select();
}

/* ---------- API ---------- */
async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (state.settings.apiKey) headers['X-DeepSeek-Key'] = state.settings.apiKey;
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
  return data;
}

/* ---------- Autosave ---------- */
let dirty = false;
let editVer = 0;
let saveTimer = null;

function setSaveState(s) {
  els.saveProjectBtn.dataset.state = s;
  els.saveProjectBtn.querySelector('.label').textContent = {
    saved: '已保存',
    dirty: '未保存',
    saving: '保存中…',
    error: '保存失败，重试',
  }[s];
}

function markDirty() {
  if (!state.project) return;
  const v = ++editVer;
  dirty = true;
  setSaveState('dirty');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    setSaveState('saving');
    try {
      await saveProjectNow(true);
      if (v === editVer) dirty = false;
      else setSaveState('dirty');
    } catch {
      setSaveState('error');
    }
  }, 1000);
}

window.addEventListener('beforeunload', (e) => {
  if (dirty) {
    e.preventDefault();
    e.returnValue = '';
  }
});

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

async function saveProjectNow(silent = false) {
  if (!state.project) return;
  clearTimeout(saveTimer);
  state.project.workContext = els.workContextInput.value.trim();
  state.project.stylePrompt = els.stylePromptInput.value;
  setSaveState('saving');
  await flushDirtyLayers();
  await api(`/api/projects/${state.project.id}`, {
    method: 'PUT',
    body: JSON.stringify(state.project),
  });
  dirty = false;
  setSaveState('saved');
  if (!silent) setStatus('工程与修补层已保存');
}

/* ---------- History UI & Actions ---------- */
function syncHistoryUI() {
  const { undo, redo } = getHistoryCounts();
  els.undoBtn.disabled = undo === 0;
  els.redoBtn.disabled = redo === 0;
  els.undoBtn.title = undo ? `撤销 (${undo}) Ctrl+Z` : '无可撤销操作 (Ctrl+Z)';
  els.redoBtn.title = redo ? `重做 (${redo}) Ctrl+Shift+Z` : '无可重做操作 (Ctrl+Shift+Z)';
}

function doUndo() {
  const entry = applyHistoryStep('undo');
  if (!entry) return;
  redraw();
  renderBoxList();
  renderPageList();
  syncHistoryUI();
  markDirty();
  setStatus(`已撤销：${entry.label || '上一步'}`);
}

function doRedo() {
  const entry = applyHistoryStep('redo');
  if (!entry) return;
  redraw();
  renderBoxList();
  renderPageList();
  syncHistoryUI();
  markDirty();
  setStatus(`已重做：${entry.label || '下一步'}`);
}

/* ---------- Canvas Redraw & Zoom ---------- */
function redraw() {
  renderCanvas(els.mainCanvas, false);
}

function fitZoom() {
  if (!state.rawImg) return;
  const availW = Math.max(260, els.canvasViewport.clientWidth - 56);
  const availH = Math.max(260, els.canvasViewport.clientHeight - 56);
  const ratio = Math.min(availW / state.rawImg.naturalWidth, availH / state.rawImg.naturalHeight, 1);
  state.zoom = Math.max(0.15, Math.min(5, Number(ratio.toFixed(2))));
  els.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
}

function zoomAt(targetZoom, clientX = null, clientY = null) {
  if (!state.rawImg) return;
  const nextZoom = Math.max(0.15, Math.min(5, Number(targetZoom.toFixed(2))));
  if (nextZoom === state.zoom) return;

  let anchor = null;
  if (clientX !== null && clientY !== null) {
    const rect = els.mainCanvas.getBoundingClientRect();
    const vpRect = els.canvasViewport.getBoundingClientRect();
    anchor = {
      relX: (clientX - rect.left) / state.zoom,
      relY: (clientY - rect.top) / state.zoom,
      viewX: clientX - vpRect.left,
      viewY: clientY - vpRect.top,
    };
  }

  state.zoom = nextZoom;
  els.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
  redraw();

  if (anchor) {
    els.canvasViewport.scrollLeft = els.canvasStack.offsetLeft + anchor.relX * state.zoom - anchor.viewX;
    els.canvasViewport.scrollTop = els.canvasStack.offsetTop + anchor.relY * state.zoom - anchor.viewY;
  }
}

/* ---------- Worker Health ---------- */
async function checkWorker(quiet = true) {
  const url = state.settings.workerUrl || 'http://127.0.0.1:8765';
  els.workerPill.dataset.state = 'checking';
  els.workerPill.querySelector('.worker-label').textContent = '检测节点…';
  try {
    const info = await api(`/api/worker/health?url=${encodeURIComponent(url)}`);
    state.workerOnline = true;
    els.workerPill.dataset.state = 'online';
    els.workerPill.querySelector('.worker-label').textContent = '视觉节点在线';
    const ctd = info.models?.ctd ? 'CTD ✓' : 'CTD 兜底';
    const lama = info.models?.lama ? 'LaMa ✓' : 'LaMa 兜底';
    els.workerStatusBox.textContent = `连接成功 (${info.machine}) | ${ctd} | ${lama}`;
    if (!quiet) toast(`视觉节点连接成功 (${info.machine})`, 'success');
    return true;
  } catch (err) {
    state.workerOnline = false;
    els.workerPill.dataset.state = 'offline';
    els.workerPill.querySelector('.worker-label').textContent = '节点离线';
    els.workerStatusBox.textContent = `未连接: ${err.message}（无本地节点时可手动画框 + 云端拼图 OCR）`;
    if (!quiet) toast(`视觉节点离线: ${err.message}`, 'warn');
    return false;
  }
}

/* ---------- Pipeline & Stage Execution ---------- */
function renderPipeline() {
  const page = currentPage();
  const st = stageStatus(page);
  const next = STAGE_KEYS.find((k) => !st[k].done);
  const busy = Boolean(state.busyStage);

  els.pipeline.classList.toggle('no-page', !page);
  for (const k of STAGE_KEYS) {
    const li = els.pipeline.querySelector(`[data-stage="${k}"]`);
    const btn = li.querySelector('button');
    li.classList.toggle('done', st[k].done);
    li.classList.toggle('next', !!page && k === next);
    li.classList.toggle('running', state.busyStage === k);
    li.querySelector('.step-meta').textContent = st[k].meta;
    btn.disabled = !page || busy;
  }

  const allDone = !!page && !next;
  els.runAllBtn.disabled = !page || allDone || busy || state.runningAll;
  els.runAllBtn.textContent = state.runningAll
    ? '处理中…'
    : allDone
      ? '本页已完成'
      : next && next !== 'detect'
        ? '继续处理'
        : '处理本页';
}

async function runDetectStage({ skipConfirm = false } = {}) {
  const page = currentPage();
  if (!page) return false;
  const hasTrans = (page.boxes || []).some((b) => (b.translatedText || '').trim());
  if (!skipConfirm && hasTrans) {
    const ok = await askConfirm({
      title: '重新切框确认',
      body: '重新切框将覆盖本页已有的气泡框与译文，是否继续？',
      okText: '重新切框',
      danger: true,
    });
    if (!ok) return false;
  }

  const boxesBefore = cloneBoxes(page.boxes);
  state.busyStage = 'detect';
  renderPipeline();
  setStatus('正在调用视觉节点检测气泡与文字像素掩码…');
  try {
    const res = await api('/api/worker/detect', {
      method: 'POST',
      body: JSON.stringify({
        projectId: state.project.id,
        pageId: page.id,
        workerUrl: state.settings.workerUrl,
      }),
    });
    page.boxes = res.boxes || [];
    page.maskFile = res.page?.maskFile || page.maskFile;
    maskCtx.clearRect(0, 0, state.maskCanvas.width, state.maskCanvas.height);
    await loadLayerIfExists(page.maskFile, 'mask', maskCtx);
    pushHistoryEntry(page.id, { label: '自动切框', boxesBefore, boxesAfter: cloneBoxes(page.boxes) });
    syncHistoryUI();
    renderPageList();
    redraw();
    renderBoxList();
    const msg = `切框完成 (${res.engine}, ${res.elapsedMs}ms)：检测到 ${page.boxes.length} 个气泡`;
    setStatus(msg);
    toast(msg, 'success');
    return page.boxes.length > 0;
  } catch (err) {
    setStatus(`本地切框失败: ${err.message}`, 'error');
    toast(`切框失败: ${err.message}`, 'error', 5000);
    return false;
  } finally {
    state.busyStage = null;
    renderPipeline();
  }
}

async function runOcrStage() {
  const page = currentPage();
  if (!page || !page.boxes.length) {
    toast('请先切框或按 R 手动画出气泡框', 'warn');
    return false;
  }

  const boxesBefore = cloneBoxes(page.boxes);
  state.busyStage = 'ocr';
  renderPipeline();
  setStatus('正在逐泡裁切并识别日文原文…');
  try {
    try {
      const res = await api('/api/ocr-bubbles', {
        method: 'POST',
        body: JSON.stringify({
          projectId: state.project.id,
          pageId: page.id,
          baseUrl: state.settings.baseUrl,
          workerUrl: state.settings.workerUrl,
        }),
      });
      // Sync returned boxes back cleanly
      if (res.page?.boxes) page.boxes = res.page.boxes;
      page.ocrRawText = res.page?.ocrRawText || '';
      els.rawOcrOutput.textContent = page.ocrRawText || '（空返回）';
      pushHistoryEntry(page.id, { label: '逐泡 OCR', boxesBefore, boxesAfter: cloneBoxes(page.boxes) });
      syncHistoryUI();
      renderBoxList();
      renderPageList();
      await saveProjectNow(true);
      const msg = `逐泡 OCR 完成：${res.filled}/${res.total} 个气泡识别成功`;
      setStatus(msg);
      toast(msg, 'success');
      return true;
    } catch (bubbleErr) {
      setStatus(`逐泡节点不可用，自动回退拼图 OCR…`);
      const collage = buildBubbleCollage(page.boxes);
      const res = await api('/api/ocr-collage', {
        method: 'POST',
        body: JSON.stringify({
          collageDataUrl: collage.dataUrl,
          boxIds: collage.boxIds,
          baseUrl: state.settings.baseUrl,
        }),
      });
      const map = new Map((res.items || []).map((it) => [it.id, it.text]));
      let filled = 0;
      for (const b of page.boxes) {
        const txt = map.get(b.id);
        if (txt) {
          b.originalText = txt;
          filled++;
        }
      }
      page.ocrRawText = res.rawText || '';
      els.rawOcrOutput.textContent = page.ocrRawText || '（空返回）';
      pushHistoryEntry(page.id, { label: '拼图 OCR', boxesBefore, boxesAfter: cloneBoxes(page.boxes) });
      syncHistoryUI();
      renderBoxList();
      renderPageList();
      await saveProjectNow(true);
      const msg = `拼图 OCR 完成：回填 ${filled}/${page.boxes.length} 个气泡`;
      setStatus(msg);
      toast(msg, 'success');
      return filled > 0;
    }
  } catch (err) {
    setStatus(`OCR 失败: ${err.message}`, 'error');
    toast(`OCR 失败: ${err.message}`, 'error', 5000);
    return false;
  } finally {
    state.busyStage = null;
    renderPipeline();
  }
}

async function runSingleBoxOcr(box) {
  const page = currentPage();
  if (!page || !box || !state.rawImg) return;
  const boxesBefore = cloneBoxes(page.boxes);
  els.ocrSingleBoxBtn.disabled = true;
  setStatus(`正在识别 #${box.order} 气泡…`);
  try {
    const collage = buildBubbleCollage([box]);
    const res = await api('/api/ocr-collage', {
      method: 'POST',
      body: JSON.stringify({
        collageDataUrl: collage.dataUrl,
        boxIds: collage.boxIds,
        baseUrl: state.settings.baseUrl,
      }),
    });
    const text = res.items?.[0]?.text || '';
    if (!text) {
      toast(`#${box.order} 未识别到文字`, 'warn');
      return;
    }
    box.originalText = text;
    pushHistoryEntry(page.id, { label: `单框识别 #${box.order}`, boxesBefore, boxesAfter: cloneBoxes(page.boxes) });
    syncHistoryUI();
    renderBoxList();
    renderPageList();
    markDirty();
    toast(`#${box.order} 识别成功`, 'success');
  } catch (err) {
    toast(`单框识别失败: ${err.message}`, 'error');
  } finally {
    els.ocrSingleBoxBtn.disabled = false;
  }
}

async function runInpaintStage() {
  const page = currentPage();
  if (!page) return false;
  const fullBefore = snapshotCanvasCanvas(state.autoCanvas);
  state.busyStage = 'inpaint';
  renderPipeline();
  setStatus('正在执行本地分级修图（纯白填白 + LaMa 局部修补）…');
  try {
    const res = await api('/api/worker/inpaint', {
      method: 'POST',
      body: JSON.stringify({
        projectId: state.project.id,
        pageId: page.id,
        workerUrl: state.settings.workerUrl,
        boxes: page.boxes,
      }),
    });
    page.autoInpaintFile = res.autoInpaintFile;
    autoCtx.clearRect(0, 0, state.autoCanvas.width, state.autoCanvas.height);
    await loadLayerIfExists(page.autoInpaintFile, 'auto', autoCtx);
    const fullAfter = snapshotCanvasCanvas(state.autoCanvas);
    pushHistoryEntry(page.id, { label: 'AI 修图', layer: 'auto', fullBefore, fullAfter });
    syncHistoryUI();
    redraw();
    renderPageList();
    const s = res.stats || {};
    const msg = `修图完成 (${s.elapsedMs || 0}ms)：纯色 ${s.solidFilled || 0} · LaMa ${s.lamaInpainted || 0}`;
    setStatus(msg);
    toast(msg, 'success');
    return true;
  } catch (err) {
    setStatus(`本地修图失败: ${err.message}`, 'error');
    toast(`修图失败: ${err.message}`, 'error', 5000);
    return false;
  } finally {
    state.busyStage = null;
    renderPipeline();
  }
}

async function runTranslateStage() {
  const page = currentPage();
  if (!page || !page.boxes.length) {
    toast('当前页没有可翻译的气泡', 'warn');
    return false;
  }
  const translatable = page.boxes.filter((b) => !isSfxKept(b) && (b.originalText || '').trim());
  if (!translatable.length) {
    toast('没有可翻译的原文（均为空或设为保留拟声词）', 'warn');
    return false;
  }

  const boxesBefore = cloneBoxes(page.boxes);
  state.busyStage = 'translate';
  renderPipeline();
  setStatus('正在结合作品世界观与术语表进行 AI 初翻…');
  try {
    const res = await api('/api/translate', {
      method: 'POST',
      body: JSON.stringify({
        boxes: translatable,
        glossary: state.project.glossary || [],
        workContext: els.workContextInput.value.trim(),
        projectName: state.project.name || '',
        stylePrompt: els.stylePromptInput.value || '',
        baseUrl: state.settings.baseUrl,
        model: state.settings.chatModel,
      }),
    });
    const map = new Map(res.translations.map((t) => [t.id, t]));
    for (const box of page.boxes) {
      const hit = map.get(box.id);
      if (hit && hit.text) {
        box.translatedText = hit.text;
        if (hit.note) box.note = hit.note;
        if (box.status === 'pending') box.status = 'draft';
      }
    }
    pushHistoryEntry(page.id, { label: 'AI 初翻', boxesBefore, boxesAfter: cloneBoxes(page.boxes) });
    syncHistoryUI();
    renderBoxList();
    redraw();
    renderPageList();
    await saveProjectNow(true);
    const msg = `整页初翻完成，更新 ${res.translations.length} 条台词`;
    setStatus(msg);
    toast(msg, 'success');
    return true;
  } catch (err) {
    setStatus(`初翻失败: ${err.message}`, 'error');
    toast(`初翻失败: ${err.message}`, 'error', 5000);
    return false;
  } finally {
    state.busyStage = null;
    renderPipeline();
  }
}

async function runAllPendingStages() {
  const page = currentPage();
  if (!page || state.runningAll || state.busyStage) return;
  state.runningAll = true;
  renderPipeline();
  const runners = {
    detect: () => runDetectStage({ skipConfirm: true }),
    ocr: runOcrStage,
    inpaint: runInpaintStage,
    translate: runTranslateStage,
  };
  try {
    for (const k of STAGE_KEYS) {
      if (state.pageId !== page.id) break;
      if (stageStatus(currentPage())[k].done) continue;
      const ok = await runners[k]();
      if (!ok) break;
    }
  } finally {
    state.runningAll = false;
    renderPipeline();
  }
}

/* ---------- Project & Page Loading ---------- */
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

  const targetId = selectId || state.project?.id || state.projects[0].id;
  els.projectSelect.value = targetId;
  await loadProject(targetId);
}

async function loadProject(projectId) {
  await flushDirtyLayers();
  const { project } = await api(`/api/projects/${projectId}`);
  state.project = project;
  els.workContextInput.value = project.workContext || '';
  els.stylePromptInput.value = project.stylePrompt || '';
  els.sfxModeSelect.value = project.sfxMode || 'translate';
  renderGlossary();
  renderPageList();

  if (project.pages.length > 0) {
    await selectPage(project.pages[0].id);
  } else {
    state.pageId = null;
    state.rawImg = null;
    state.selectedBoxId = null;
    els.canvasStack.classList.add('hidden');
    els.emptyHint.classList.remove('hidden');
    els.rawOcrOutput.textContent = '（尚未导入图源）';
    renderBoxList();
    renderPipeline();
    syncHistoryUI();
    syncToolUI();
  }
}

function renderPageList() {
  const pages = state.project?.pages || [];
  els.pageCount.textContent = String(pages.length);
  const curIdx = pages.findIndex((p) => p.id === state.pageId);
  els.prevPageBtn.disabled = curIdx <= 0;
  els.nextPageBtn.disabled = curIdx < 0 || curIdx >= pages.length - 1;

  els.pageList.innerHTML = pages
    .map((p, idx) => {
      const st = stageStatus(p);
      const dots = STAGE_KEYS.map((k) => `<i class="${st[k].done ? 'on' : ''}"></i>`).join('');
      const thumbUrl = `/api/projects/${state.project.id}/files/raw/${encodeURIComponent(p.rawFile)}`;
      return `<li class="page-item ${p.id === state.pageId ? 'active' : ''}" data-page-id="${p.id}" title="${escapeHtml(p.originalFilename)}">
        <img class="page-thumb" src="${thumbUrl}" alt="" loading="lazy" />
        <div class="page-meta">
          <div class="page-title-row"><b>P${idx + 1}</b><span class="name">${escapeHtml(p.originalFilename)}</span></div>
          <span class="dots">${dots}</span>
        </div>
        <button type="button" class="page-del" data-del-page="${p.id}" title="从工程中移除此页" aria-label="移除页面">✕</button>
      </li>`;
    })
    .join('');

  els.pageList.querySelector('.active')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  renderPipeline();
}

async function selectPage(pageId) {
  if (state.pageId && state.pageId !== pageId) {
    await flushDirtyLayers();
  }
  state.pageId = pageId;
  state.selectedBoxId = null;
  state.cloneSource = null;
  state.compareOriginal = false;
  els.compareBadge.classList.add('hidden');
  renderPageList();

  const page = currentPage();
  if (!page) return;

  setStatus(`正在加载 ${page.originalFilename}…`);
  const rawUrl = `/api/projects/${state.project.id}/files/raw/${encodeURIComponent(page.rawFile)}?t=${Date.now()}`;
  const img = await loadImage(rawUrl);
  state.rawImg = img;

  for (const [cv, c] of [
    [state.autoCanvas, autoCtx],
    [state.paintCanvas, paintCtx],
    [state.maskCanvas, maskCtx],
  ]) {
    cv.width = img.naturalWidth;
    cv.height = img.naturalHeight;
    c.clearRect(0, 0, cv.width, cv.height);
  }

  await loadLayerIfExists(page.autoInpaintFile, 'auto', autoCtx);
  await loadLayerIfExists(page.paintFile, 'paint', paintCtx);
  await loadLayerIfExists(page.maskFile, 'mask', maskCtx);

  els.emptyHint.classList.add('hidden');
  els.canvasStack.classList.remove('hidden');
  els.rawOcrOutput.textContent = page.ocrRawText || '（本页尚未执行 OCR）';

  fitZoom();
  redraw();
  renderBoxList();
  syncHistoryUI();
  syncToolUI();
  setStatus(`${page.originalFilename} · ${img.naturalWidth}×${img.naturalHeight}`);
}

async function loadLayerIfExists(filename, folder, targetCtx) {
  if (!filename || !state.project) return;
  try {
    const url = `/api/projects/${state.project.id}/files/${folder}/${encodeURIComponent(filename)}?t=${Date.now()}`;
    const img = await loadImage(url);
    targetCtx.drawImage(img, 0, 0);
  } catch {
    // 忽略尚未生成的图层
  }
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片加载失败'));
    img.src = src;
  });
}

/* ---------- Inspector Box List (Filter + In-Place Sync) ---------- */
function updateSummaryAndCounts() {
  const boxes = currentPage()?.boxes || [];
  const counts = { all: boxes.length, pending: 0, draft: 0, proofread: 0, question: 0 };
  for (const b of boxes) {
    const st = b.status || 'pending';
    if (counts[st] !== undefined) counts[st]++;
  }

  els.boxSummary.textContent = boxes.length
    ? `${boxes.length} 个气泡 · ${counts.proofread}/${boxes.length} 已校`
    : '暂无气泡';

  els.filterPills.querySelectorAll('.filter-pill').forEach((btn) => {
    const key = btn.dataset.filter;
    btn.classList.toggle('active', key === state.boxFilter);
    const badge = btn.querySelector('[data-count]');
    if (badge) badge.textContent = String(counts[key] ?? 0);
  });

  renderPipeline();
}

function renderBoxList() {
  const page = currentPage();
  const boxes = page?.boxes || [];
  updateSummaryAndCounts();

  if (!page) {
    els.boxList.innerHTML = '<div class="empty-list">导入或选择一页漫画后，气泡与译文将显示在这里。</div>';
    return;
  }

  if (boxes.length === 0) {
    els.boxList.innerHTML = '<div class="empty-list">本页还没有气泡。<br>点击顶部「处理本页」自动切框，或按 <kbd>R</kbd> 在画布手动画框。</div>';
    return;
  }

  const filtered = state.boxFilter === 'all'
    ? boxes
    : boxes.filter((b) => (b.status || 'pending') === state.boxFilter);

  if (filtered.length === 0) {
    els.boxList.innerHTML = `<div class="empty-list">当前筛选下没有气泡。<br><button type="button" class="mini-btn" id="clearFilterBtn">显示全部</button></div>`;
    $('clearFilterBtn')?.addEventListener('click', () => {
      state.boxFilter = 'all';
      renderBoxList();
    });
    return;
  }

  const opt = (v, cur, label) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${label}</option>`;
  els.boxList.innerHTML = filtered
    .map((b) => {
      const st = b.status || 'pending';
      const kept = isSfxKept(b);
      const isVert = b.writingMode !== 'horizontal';
      return `<article class="box-card ${b.id === state.selectedBoxId ? 'active' : ''}" data-box-id="${b.id}" data-status="${st}">
        <header class="box-head">
          <span class="box-num">#${b.order}</span>
          <select data-field="status" aria-label="校对状态">
            ${opt('pending', st, '待翻')}
            ${opt('draft', st, '初翻')}
            ${opt('proofread', st, '已校')}
            ${opt('question', st, '存疑')}
          </select>
          <select data-field="preset" aria-label="字体预设" title="字体预设">
            ${Object.entries(PRESETS).map(([k, v]) => opt(k, b.preset || 'dialogue', v.label)).join('')}
          </select>
          <span class="box-head-spacer"></span>
          ${kept ? '<span class="sfx-kept-tag" title="拟声词保留原图">保留原字</span>' : ''}
          <button type="button" class="ghost mini-btn danger" data-action="delete" title="删除该框 (Delete)">删</button>
        </header>

        <textarea class="src" rows="2" data-field="originalText" placeholder="日文原文（可手动输入或点单框识别）">${escapeHtml(b.originalText || '')}</textarea>
        <textarea class="dst" rows="2" data-field="translatedText" placeholder="中文译文（Ctrl+Enter 标为已校并跳下一框）">${escapeHtml(b.translatedText || '')}</textarea>
        ${b.note ? `<div class="box-note">校注：${escapeHtml(b.note)}</div>` : ''}

        <div class="box-quick-bar">
          <button type="button" class="mini-btn ${isVert ? 'active' : ''}" data-action="toggle-dir" title="切换竖排 / 横排">${isVert ? '竖排' : '横排'}</button>
          <div class="stepper" title="调整字号">
            <button type="button" data-action="font-dec" aria-label="减小字号">−</button>
            <span class="val" data-font-val>${b.fontSize || 22}px</span>
            <button type="button" data-action="font-inc" aria-label="增大字号">+</button>
          </div>
          <button type="button" class="mini-btn ${b.invertColors ? 'active' : ''}" data-action="toggle-invert" title="切换黑字白边 / 白字黑边（适合黑底气泡）">${b.invertColors ? '白字' : '黑字'}</button>
          <button type="button" class="mini-btn" data-action="ocr-one" title="仅对当前气泡执行 OCR">识别</button>
        </div>

        <details class="adv">
          <summary>更多排版与拟声设置</summary>
          <div class="adv-grid">
            <label>描边粗细
              <input type="number" min="0" max="12" value="${b.strokeWidth ?? 3}" data-field="strokeWidth" />
            </label>
            <label>旋转角度 °
              <input type="number" min="-45" max="45" value="${b.rotation || 0}" data-field="rotation" />
            </label>
            <label>拟声词处理
              <select data-field="sfxMode">
                ${opt('inherit', b.sfxMode || 'inherit', '跟随工程默认')}
                ${opt('translate', b.sfxMode, '翻译并嵌字')}
                ${opt('keep', b.sfxMode, '保留原图不译')}
              </select>
            </label>
            <label>字号直输
              <input type="number" min="10" max="72" value="${b.fontSize || 22}" data-field="fontSize" />
            </label>
          </div>
        </details>
      </article>`;
    })
    .join('');
}

function selectBox(boxId, { scrollCard = false, focusDst = false } = {}) {
  state.selectedBoxId = boxId;
  els.boxList.querySelectorAll('.box-card').forEach((c) => c.classList.toggle('active', c.dataset.boxId === boxId));
  redraw();
  syncToolUI();
  if (boxId && (scrollCard || focusDst)) {
    const card = els.boxList.querySelector(`[data-box-id="${boxId}"]`);
    if (card) {
      if (scrollCard) card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      if (focusDst) card.querySelector('.dst')?.focus();
    }
  }
}

function deleteBoxById(boxId) {
  const page = currentPage();
  if (!page) return;
  const target = page.boxes.find((b) => b.id === boxId);
  if (!target) return;
  const boxesBefore = cloneBoxes(page.boxes);
  page.boxes = page.boxes.filter((b) => b.id !== boxId);
  page.boxes.forEach((b, i) => { b.order = i + 1; });
  if (state.selectedBoxId === boxId) state.selectedBoxId = null;
  pushHistoryEntry(page.id, { label: `删除 #${target.order}`, boxesBefore, boxesAfter: cloneBoxes(page.boxes) });
  syncHistoryUI();
  redraw();
  renderBoxList();
  renderPageList();
  syncToolUI();
  markDirty();
}

/* ---------- Glossary ---------- */
function renderGlossary() {
  const list = state.project?.glossary || [];
  if (!list.length) {
    els.glossaryList.innerHTML = '<li class="empty-list" style="padding:18px 12px">暂无术语条目。可输入作品名点击「提取官方术语表」或手动添加。</li>';
    return;
  }
  els.glossaryList.innerHTML = list
    .map((g, idx) => `<li class="glossary-item">
      <span><strong>${escapeHtml(g.source)}</strong> → ${escapeHtml(g.target)}${g.note ? ` <small>(${escapeHtml(g.note)})</small>` : ''}</span>
      <button type="button" class="ghost mini-btn danger" data-gloss-idx="${idx}">删</button>
    </li>`)
    .join('');
}

/* ---------- Tool & Context Bar Sync ---------- */
function setTool(toolName) {
  state.tool = toolName;
  state.clonePicking = false;
  syncToolUI();
  redraw();
}

function syncToolUI() {
  document.body.dataset.tool = state.tool;
  els.toolTitlePill.textContent = TOOL_NAMES[state.tool] || state.tool;

  els.toolGrid.querySelectorAll('[data-tool]').forEach((b) => {
    const match = b.dataset.tool === state.tool || (b.dataset.tool === 'eraser' && state.tool === 'erase_auto');
    b.classList.toggle('active', match);
  });

  document.querySelectorAll('[data-for]').forEach((el) => {
    el.hidden = !el.dataset.for.split(' ').includes(state.tool);
  });

  if (state.tool === 'select') {
    const box = selectedBox();
    els.selectIdleHint.hidden = Boolean(box);
    els.selectBoxActions.hidden = !box;
    if (box) {
      els.selectedBoxTag.textContent = `#${box.order} · ${box.writingMode === 'horizontal' ? '横排' : '竖排'} · ${box.fontSize || 22}px`;
    }
  }

  document.querySelectorAll('[data-erase]').forEach((b) => {
    b.classList.toggle('active', b.dataset.erase === state.tool);
  });

  document.querySelectorAll('.swatch-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.color.toLowerCase() === state.brushColor.toLowerCase());
  });
  els.brushColorInput.value = state.brushColor;

  if (state.cloneSource) {
    els.cloneSourceLabel.textContent = `取样 (${Math.round(state.cloneSource.x)}, ${Math.round(state.cloneSource.y)})`;
  } else {
    els.cloneSourceLabel.textContent = '未取样 · Alt+点击画布取样';
  }

  updateCanvasCursor();
}

function updateCanvasCursor(hoverHandle = null) {
  if (state.tool === 'hand') {
    els.mainCanvas.style.cursor = 'grab';
  } else if (state.tool === 'select') {
    els.mainCanvas.style.cursor = hoverHandle ? getHandleCursor(hoverHandle) : 'default';
  } else if (['brush', 'clone', 'eraser', 'erase_auto'].includes(state.tool)) {
    els.mainCanvas.style.cursor = state.hoverPt ? 'none' : 'crosshair';
  } else {
    els.mainCanvas.style.cursor = 'crosshair';
  }
}

/* ---------- Export Helpers ---------- */
function downloadCanvasPng(canvas, filename) {
  const link = document.createElement('a');
  link.download = filename;
  link.href = canvas.toDataURL('image/png');
  link.click();
}

async function exportAllPagesPng() {
  if (!state.project?.pages?.length) return;
  await flushDirtyLayers();
  const pages = state.project.pages;
  toast(`开始批量导出 ${pages.length} 页 PNG…`, 'info');
  const origPageId = state.pageId;
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    if (state.pageId !== p.id) await selectPage(p.id);
    const out = renderCanvas(els.mainCanvas, true);
    if (out) {
      downloadCanvasPng(out, `translated_${p.originalFilename.replace(/\.[^.]+$/, '')}.png`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  if (origPageId && state.pageId !== origPageId) await selectPage(origPageId);
  toast(`已导出全部 ${pages.length} 页 PNG`, 'success');
}

/* ---------- Canvas Pointer Interaction ---------- */
function getCanvasPoint(e) {
  const rect = els.mainCanvas.getBoundingClientRect();
  const cx = (e.clientX - rect.left) * (els.mainCanvas.width / rect.width);
  const cy = (e.clientY - rect.top) * (els.mainCanvas.height / rect.height);
  return {
    cx,
    cy,
    nx: Math.max(0, Math.min(1, cx / els.mainCanvas.width)),
    ny: Math.max(0, Math.min(1, cy / els.mainCanvas.height)),
    px: (cx / els.mainCanvas.width) * state.paintCanvas.width,
    py: (cy / els.mainCanvas.height) * state.paintCanvas.height,
  };
}

function applyResizeDrag(d, pt) {
  const minSize = 0.015;
  let left = d.orig.x;
  let top = d.orig.y;
  let right = d.orig.x + d.orig.w;
  let bottom = d.orig.y + d.orig.h;

  if (d.handle.includes('w')) left = Math.min(right - minSize, Math.max(0, pt.nx));
  if (d.handle.includes('e')) right = Math.max(left + minSize, Math.min(1, pt.nx));
  if (d.handle.includes('n')) top = Math.min(bottom - minSize, Math.max(0, pt.ny));
  if (d.handle.includes('s')) bottom = Math.max(top + minSize, Math.min(1, pt.ny));

  d.box.x = left;
  d.box.y = top;
  d.box.w = right - left;
  d.box.h = bottom - top;
}

function expandStrokeRect(rect, px, py, pad) {
  const W = state.paintCanvas.width;
  const H = state.paintCanvas.height;
  const x1 = Math.max(0, Math.floor(px - pad));
  const y1 = Math.max(0, Math.floor(py - pad));
  const x2 = Math.min(W, Math.ceil(px + pad));
  const y2 = Math.min(H, Math.ceil(py + pad));
  if (!rect) return { x1, y1, x2, y2 };
  return {
    x1: Math.min(rect.x1, x1),
    y1: Math.min(rect.y1, y1),
    x2: Math.max(rect.x2, x2),
    y2: Math.max(rect.y2, y2),
  };
}

/* ---------- Events ---------- */
let spaceDown = false;
let panState = null;

function bindEvents() {
  els.themeToggleBtn.addEventListener('click', toggleTheme);
  els.workerPill.addEventListener('click', () => checkWorker(false));

  els.projectSelect.addEventListener('change', () => loadProject(els.projectSelect.value));
  els.newProjectBtn.addEventListener('click', () => {
    els.projectMenuPop.open = false;
    openProjectDialog('create');
  });
  els.renameProjectBtn.addEventListener('click', () => {
    els.projectMenuPop.open = false;
    if (state.project) openProjectDialog('rename');
  });
  els.closeProjectBtn.addEventListener('click', () => els.projectDialog.close());

  els.projectForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = els.projectNameInput.value.trim();
    if (!name) return;
    els.projectDialog.close();
    if (projectDialogMode === 'create') {
      const { project } = await api('/api/projects', { method: 'POST', body: JSON.stringify({ name }) });
      await refreshProjects(project.id);
      toast(`已创建工程「${name}」`, 'success');
    } else if (state.project) {
      state.project.name = name;
      await saveProjectNow(true);
      await refreshProjects(state.project.id);
      toast(`工程已重命名为「${name}」`, 'success');
    }
  });

  /* Import pages */
  els.imageUploadInput.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || [])
      .filter((f) => f.type.startsWith('image/'))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (!files.length || !state.project) return;
    setStatus(`正在导入 ${files.length} 张漫画页…`);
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
    e.target.value = '';
    renderPageList();
    if (lastPageId) await selectPage(lastPageId);
    toast(`已导入 ${files.length} 张漫画页`, 'success');
  });

  /* Dock page click & delete */
  els.pageList.addEventListener('click', async (e) => {
    const delBtn = e.target.closest('[data-del-page]');
    if (delBtn) {
      e.stopPropagation();
      const pid = delBtn.dataset.delPage;
      const idx = state.project.pages.findIndex((p) => p.id === pid);
      const target = state.project.pages[idx];
      if (!target) return;
      const ok = await askConfirm({
        title: `移除 P${idx + 1}`,
        body: `确定从工程中移除「${target.originalFilename}」吗？`,
        okText: '移除',
        danger: true,
      });
      if (!ok) return;
      state.project.pages.splice(idx, 1);
      clearPageHistory(pid);
      await saveProjectNow(true);
      renderPageList();
      if (state.pageId === pid) {
        if (state.project.pages.length) {
          const nextPage = state.project.pages[Math.min(idx, state.project.pages.length - 1)];
          await selectPage(nextPage.id);
        } else {
          await loadProject(state.project.id);
        }
      }
      toast(`已移除 P${idx + 1}`, 'info');
      return;
    }

    const item = e.target.closest('[data-page-id]');
    if (item && item.dataset.pageId !== state.pageId) {
      selectPage(item.dataset.pageId);
    }
  });

  els.prevPageBtn.addEventListener('click', () => {
    const pages = state.project?.pages || [];
    const idx = pages.findIndex((p) => p.id === state.pageId);
    if (idx > 0) selectPage(pages[idx - 1].id);
  });
  els.nextPageBtn.addEventListener('click', () => {
    const pages = state.project?.pages || [];
    const idx = pages.findIndex((p) => p.id === state.pageId);
    if (idx >= 0 && idx < pages.length - 1) selectPage(pages[idx + 1].id);
  });

  /* Pipeline Buttons */
  els.detectWorkerBtn.addEventListener('click', () => runDetectStage());
  els.collageOcrBtn.addEventListener('click', runOcrStage);
  els.inpaintWorkerBtn.addEventListener('click', runInpaintStage);
  els.translatePageBtn.addEventListener('click', runTranslateStage);
  els.runAllBtn.addEventListener('click', runAllPendingStages);
  els.saveProjectBtn.addEventListener('click', () => saveProjectNow(false).catch((err) => toast(err.message, 'error')));

  /* Tool Rail */
  els.toolGrid.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tool]');
    if (!btn) return;
    const t = btn.dataset.tool;
    setTool(t === 'eraser' ? state.eraserLayer : t);
  });

  els.undoBtn.addEventListener('click', doUndo);
  els.redoBtn.addEventListener('click', doRedo);

  /* Hold to compare original */
  const startCompare = () => {
    if (!state.rawImg) return;
    state.compareOriginal = true;
    els.compareBtn.classList.add('holding');
    els.compareBadge.classList.remove('hidden');
    redraw();
  };
  const stopCompare = () => {
    if (!state.compareOriginal) return;
    state.compareOriginal = false;
    els.compareBtn.classList.remove('holding');
    els.compareBadge.classList.add('hidden');
    redraw();
  };
  els.compareBtn.addEventListener('pointerdown', startCompare);
  window.addEventListener('pointerup', stopCompare);

  /* Context Bar Controls */
  els.drawWritingModeSelect.addEventListener('change', () => {
    state.drawWritingMode = els.drawWritingModeSelect.value;
  });

  els.brushSizeInput.addEventListener('input', () => {
    state.brushSize = Number(els.brushSizeInput.value);
    els.brushSizeVal.textContent = `${state.brushSize}px`;
    redraw();
  });

  els.brushColorInput.addEventListener('input', () => {
    state.brushColor = els.brushColorInput.value;
    syncToolUI();
  });

  document.querySelectorAll('.swatch-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.brushColor = btn.dataset.color;
      syncToolUI();
    });
  });

  els.pickCloneBtn.addEventListener('click', () => {
    setTool('clone');
    state.clonePicking = true;
    setStatus('请在画布干净网点/背景处点击设定取样点');
  });

  document.querySelectorAll('[data-erase]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.eraserLayer = btn.dataset.erase;
      setTool(state.eraserLayer);
      setStatus(state.eraserLayer === 'eraser' ? '橡皮：擦除人工精修层' : '橡皮：擦除 AI 修补层（还原原图）');
    });
  });

  els.ocrSingleBoxBtn.addEventListener('click', () => {
    const box = selectedBox();
    if (box) runSingleBoxOcr(box);
  });

  els.fillSingleBoxBtn.addEventListener('click', () => {
    const page = currentPage();
    const box = selectedBox();
    if (!page || !box) return;
    const snap = snapshotCanvasCanvas(state.paintCanvas);
    const rect = fillSingleBoxBackground(box);
    if (rect) {
      const beforeImg = snap.getContext('2d').getImageData(rect.x, rect.y, rect.w, rect.h);
      const afterImg = paintCtx.getImageData(rect.x, rect.y, rect.w, rect.h);
      pushHistoryEntry(page.id, { label: `单框填白 #${box.order}`, layer: 'paint', rect, beforeImg, afterImg });
      syncHistoryUI();
      redraw();
      markDirty();
      setStatus(`已填涂 #${box.order} 背景`);
    }
  });

  els.deleteSelectedBoxBtn.addEventListener('click', () => {
    if (state.selectedBoxId) deleteBoxById(state.selectedBoxId);
  });

  els.autoFillBtn.addEventListener('click', () => {
    const page = currentPage();
    if (!page || !state.rawImg || !page.boxes.length) return;
    const fullBefore = snapshotCanvasCanvas(state.paintCanvas);
    let count = 0;
    for (const box of page.boxes) {
      if (fillSingleBoxBackground(box)) count++;
    }
    const fullAfter = snapshotCanvasCanvas(state.paintCanvas);
    pushHistoryEntry(page.id, { label: '整页填涂纯白气泡', layer: 'paint', fullBefore, fullAfter });
    syncHistoryUI();
    redraw();
    markDirty();
    toast(`已快捷填涂 ${count} 个气泡`, 'success');
  });

  /* Zoom & Layers */
  els.zoomInBtn.addEventListener('click', () => zoomAt(state.zoom + 0.15));
  els.zoomOutBtn.addEventListener('click', () => zoomAt(state.zoom - 0.15));
  els.zoomLabel.addEventListener('click', () => zoomAt(1));
  els.zoomFitBtn.addEventListener('click', () => { fitZoom(); redraw(); });

  els.toggleAuto.addEventListener('change', () => { state.layers.auto = els.toggleAuto.checked; redraw(); });
  els.togglePaint.addEventListener('change', () => { state.layers.paint = els.togglePaint.checked; redraw(); });
  els.toggleMask.addEventListener('change', () => { state.layers.mask = els.toggleMask.checked; redraw(); });
  els.toggleTypeset.addEventListener('change', () => { state.layers.typeset = els.toggleTypeset.checked; redraw(); });
  els.toggleBoxes.addEventListener('change', () => { state.layers.boxes = els.toggleBoxes.checked; redraw(); });

  /* Export */
  els.exportPngBtn.addEventListener('click', () => {
    const page = currentPage();
    if (!page || !state.rawImg) return toast('请先选择一页漫画', 'warn');
    const outCanvas = renderCanvas(els.mainCanvas, true);
    downloadCanvasPng(outCanvas, `translated_${page.originalFilename.replace(/\.[^.]+$/, '')}.png`);
    toast('已按原图分辨率导出 PNG', 'success');
  });
  els.exportAllPngBtn.addEventListener('click', () => {
    els.moreActionsPop.open = false;
    exportAllPagesPng();
  });

  /* Inspector Tabs & Filters */
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      });
      document.querySelectorAll('.tab-pane').forEach((p) => {
        p.classList.toggle('active', p.id === `tab-${btn.dataset.tab}`);
      });
    });
  });

  els.filterPills.addEventListener('click', (e) => {
    const pill = e.target.closest('[data-filter]');
    if (!pill) return;
    state.boxFilter = pill.dataset.filter;
    renderBoxList();
  });

  els.sortBoxesBtn.addEventListener('click', () => {
    const page = currentPage();
    if (!page || !page.boxes.length) return;
    const boxesBefore = cloneBoxes(page.boxes);
    page.boxes.sort((a, b) => {
      const bandA = Math.floor((a.y + a.h * 0.35) / 0.22);
      const bandB = Math.floor((b.y + b.h * 0.35) / 0.22);
      if (bandA !== bandB) return bandA - bandB;
      return (b.x + b.w) - (a.x + a.w);
    });
    page.boxes.forEach((b, i) => { b.order = i + 1; });
    pushHistoryEntry(page.id, { label: '按日漫顺序重排', boxesBefore, boxesAfter: cloneBoxes(page.boxes) });
    syncHistoryUI();
    redraw();
    renderBoxList();
    markDirty();
    toast('已按日漫阅读顺序重排序号', 'success');
  });

  els.autoFitFontsBtn.addEventListener('click', () => {
    const page = currentPage();
    if (!page || !state.rawImg) return;
    const boxesBefore = cloneBoxes(page.boxes);
    const W = state.rawImg.naturalWidth;
    const H = state.rawImg.naturalHeight;
    for (const box of page.boxes || []) {
      const txt = (box.translatedText || '').trim();
      if (!txt) continue;
      const bw = box.w * W;
      const bh = box.h * H;
      const charCount = Math.max(1, txt.replace(/\s+/g, '').length);
      const ideal = Math.round(Math.sqrt((bw * bh * 0.68) / charCount));
      box.fontSize = Math.max(14, Math.min(48, ideal));
    }
    pushHistoryEntry(page.id, { label: '自动适配字号', boxesBefore, boxesAfter: cloneBoxes(page.boxes) });
    syncHistoryUI();
    renderBoxList();
    redraw();
    markDirty();
    toast('已按气泡面积重新适配字号', 'success');
  });

  els.markAllProofBtn.addEventListener('click', () => {
    els.moreActionsPop.open = false;
    const page = currentPage();
    if (!page || !page.boxes.length) return;
    const boxesBefore = cloneBoxes(page.boxes);
    let count = 0;
    for (const b of page.boxes) {
      if ((b.translatedText || '').trim() && b.status !== 'proofread') {
        b.status = 'proofread';
        count++;
      }
    }
    if (!count) return toast('没有需要标为已校的译文', 'info');
    pushHistoryEntry(page.id, { label: '全部标为已校', boxesBefore, boxesAfter: cloneBoxes(page.boxes) });
    syncHistoryUI();
    renderBoxList();
    redraw();
    markDirty();
    toast(`已将 ${count} 条气泡标为「已校」`, 'success');
  });

  els.fullPageOcrBtn.addEventListener('click', async () => {
    els.moreActionsPop.open = false;
    const page = currentPage();
    if (!page) return toast('请先导入并选中一页漫画', 'warn');
    const boxesBefore = cloneBoxes(page.boxes);
    els.fullPageOcrBtn.disabled = true;
    setStatus('正在执行整页云端 OCR（兜底）…');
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
      page.boxes = res.boxes;
      page.ocrRawText = res.rawText;
      els.rawOcrOutput.textContent = res.rawText || '（空返回）';
      pushHistoryEntry(page.id, { label: '整页云端 OCR', boxesBefore, boxesAfter: cloneBoxes(page.boxes) });
      syncHistoryUI();
      renderPageList();
      redraw();
      renderBoxList();
      toast(`整页 OCR 完成：识别到 ${res.boxes.length} 个气泡`, 'success');
    } catch (err) {
      toast(`整页 OCR 失败: ${err.message}`, 'error', 5000);
    } finally {
      els.fullPageOcrBtn.disabled = false;
    }
  });

  els.resetPageBtn.addEventListener('click', async () => {
    els.moreActionsPop.open = false;
    const page = currentPage();
    if (!page) return;
    const idx = state.project.pages.findIndex((p) => p.id === page.id) + 1;
    const ok = await askConfirm({
      title: `重置 P${idx}`,
      body: `确定重置 P${idx}（${page.originalFilename}）吗？\n\n将清空本页切框、译文与全部修补层，恢复到刚上传状态。\n被清除的图层会归档到工程 .trash/ 目录。`,
      okText: '确定重置',
      danger: true,
    });
    if (!ok) return;
    setStatus('正在重置本页…');
    try {
      const { archived } = await api(`/api/projects/${state.project.id}/pages/${page.id}/reset`, {
        method: 'POST',
        body: '{}',
      });
      state.dirtyPaint = false;
      state.dirtyAuto = false;
      clearPageHistory(page.id);
      await loadProject(state.project.id);
      await selectPage(page.id);
      toast(`P${idx} 已重置${archived.length ? `（归档 ${archived.length} 个图层）` : ''}`, 'info');
    } catch (err) {
      toast(`重置失败: ${err.message}`, 'error');
    }
  });

  /* Box List In-Place Events + Undo History */
  let pendingBoxEdit = null;
  const commitPendingBoxEdit = () => {
    if (!pendingBoxEdit) return;
    const page = currentPage();
    if (page && page.id === pendingBoxEdit.pageId) {
      const after = cloneBoxes(page.boxes);
      if (JSON.stringify(pendingBoxEdit.boxesBefore) !== JSON.stringify(after)) {
        const box = page.boxes.find((b) => b.id === pendingBoxEdit.boxId);
        pushHistoryEntry(page.id, {
          label: `编辑 #${box?.order ?? '?'}`,
          boxesBefore: pendingBoxEdit.boxesBefore,
          boxesAfter: after,
        });
        syncHistoryUI();
      }
    }
    pendingBoxEdit = null;
  };

  els.boxList.addEventListener('focusin', (e) => {
    const card = e.target.closest('[data-box-id]');
    if (!card || !e.target.dataset.field) return;
    const page = currentPage();
    if (!page) return;
    pendingBoxEdit = {
      pageId: page.id,
      boxId: card.dataset.boxId,
      boxesBefore: cloneBoxes(page.boxes),
    };
  });

  els.boxList.addEventListener('focusout', (e) => {
    if (e.target.dataset?.field) commitPendingBoxEdit();
  });

  els.boxList.addEventListener('click', (e) => {
    const card = e.target.closest('[data-box-id]');
    if (!card) return;
    const boxId = card.dataset.boxId;
    const page = currentPage();
    const box = page?.boxes.find((b) => b.id === boxId);
    if (!box) return;

    const actionEl = e.target.closest('[data-action]');
    if (actionEl) {
      const act = actionEl.dataset.action;
      if (act === 'delete') {
        deleteBoxById(boxId);
        return;
      }
      if (act === 'ocr-one') {
        runSingleBoxOcr(box);
        return;
      }
      if (act === 'toggle-dir') {
        const boxesBefore = cloneBoxes(page.boxes);
        box.writingMode = box.writingMode === 'horizontal' ? 'vertical' : 'horizontal';
        actionEl.textContent = box.writingMode === 'horizontal' ? '横排' : '竖排';
        actionEl.classList.toggle('active', box.writingMode !== 'horizontal');
        pushHistoryEntry(page.id, { label: `切换排版 #${box.order}`, boxesBefore, boxesAfter: cloneBoxes(page.boxes) });
        syncHistoryUI();
        redraw();
        syncToolUI();
        markDirty();
        return;
      }
      if (act === 'font-dec' || act === 'font-inc') {
        const boxesBefore = cloneBoxes(page.boxes);
        const next = Math.max(10, Math.min(72, (box.fontSize || 22) + (act === 'font-inc' ? 2 : -2)));
        if (next !== (box.fontSize || 22)) {
          box.fontSize = next;
          card.querySelector('[data-font-val]').textContent = `${next}px`;
          const numInput = card.querySelector('input[data-field="fontSize"]');
          if (numInput) numInput.value = String(next);
          pushHistoryEntry(page.id, { label: `调整字号 #${box.order}`, boxesBefore, boxesAfter: cloneBoxes(page.boxes) });
          syncHistoryUI();
          redraw();
          syncToolUI();
          markDirty();
        }
        return;
      }
      if (act === 'toggle-invert') {
        const boxesBefore = cloneBoxes(page.boxes);
        box.invertColors = !box.invertColors;
        actionEl.textContent = box.invertColors ? '白字' : '黑字';
        actionEl.classList.toggle('active', Boolean(box.invertColors));
        pushHistoryEntry(page.id, { label: `切换字色 #${box.order}`, boxesBefore, boxesAfter: cloneBoxes(page.boxes) });
        syncHistoryUI();
        redraw();
        markDirty();
        return;
      }
    }

    if (state.selectedBoxId !== boxId) {
      selectBox(boxId);
    }
  });

  els.boxList.addEventListener('change', (e) => {
    if (e.target.tagName === 'SELECT' && e.target.dataset.field) {
      commitPendingBoxEdit();
    }
  });

  els.boxList.addEventListener('input', (e) => {
    const card = e.target.closest('[data-box-id]');
    const field = e.target.dataset.field;
    if (!card || !field) return;
    const box = currentPage()?.boxes.find((b) => b.id === card.dataset.boxId);
    if (!box) return;

    box[field] = e.target.type === 'number' ? Number(e.target.value) : e.target.value;

    if (field === 'status') {
      card.dataset.status = box.status;
      updateSummaryAndCounts();
    } else if (field === 'preset' && PRESETS[box.preset]) {
      box.strokeWidth = PRESETS[box.preset].strokeWidth;
      const swInput = card.querySelector('input[data-field="strokeWidth"]');
      if (swInput) swInput.value = String(box.strokeWidth);
    } else if (field === 'fontSize') {
      const valEl = card.querySelector('[data-font-val]');
      if (valEl) valEl.textContent = `${box.fontSize || 22}px`;
    } else if (field === 'sfxMode') {
      renderBoxList();
    } else if (field === 'originalText' || field === 'translatedText') {
      updateSummaryAndCounts();
    }

    redraw();
    markDirty();
  });

  /* Ctrl+Enter in translation textarea -> mark proofread & jump to next box */
  els.boxList.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && e.target.classList.contains('dst')) {
      e.preventDefault();
      const card = e.target.closest('[data-box-id]');
      const page = currentPage();
      if (!card || !page) return;
      const idx = page.boxes.findIndex((b) => b.id === card.dataset.boxId);
      const box = page.boxes[idx];
      if (!box) return;
      box.status = 'proofread';
      card.dataset.status = 'proofread';
      const statusSel = card.querySelector('select[data-field="status"]');
      if (statusSel) statusSel.value = 'proofread';
      commitPendingBoxEdit();
      updateSummaryAndCounts();
      redraw();
      markDirty();

      const nextBox = page.boxes.slice(idx + 1).find((b) => b.status !== 'proofread') || page.boxes[idx + 1];
      if (nextBox) {
        selectBox(nextBox.id, { scrollCard: true, focusDst: true });
      } else {
        toast('本页最后一个气泡已校对完成', 'success');
      }
    }
  });

  /* Glossary & Style */
  els.workContextInput.addEventListener('input', markDirty);
  els.stylePromptInput.addEventListener('input', markDirty);
  els.sfxModeSelect.addEventListener('change', () => {
    if (!state.project) return;
    state.project.sfxMode = els.sfxModeSelect.value;
    redraw();
    renderBoxList();
    markDirty();
  });

  const addGlossaryItem = () => {
    const source = els.glossSource.value.trim();
    const target = els.glossTarget.value.trim();
    const note = els.glossNote.value.trim();
    if (!source || !target || !state.project) return;
    state.project.glossary.push({ source, target, note });
    els.glossSource.value = '';
    els.glossTarget.value = '';
    els.glossNote.value = '';
    renderGlossary();
    markDirty();
  };
  els.addGlossBtn.addEventListener('click', addGlossaryItem);
  [els.glossSource, els.glossTarget, els.glossNote].forEach((inp) => {
    inp.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        addGlossaryItem();
      }
    });
  });

  els.glossaryList.addEventListener('click', (e) => {
    const idx = e.target.dataset.glossIdx;
    if (idx === undefined || !state.project) return;
    state.project.glossary.splice(Number(idx), 1);
    renderGlossary();
    markDirty();
  });

  els.extractGlossBtn.addEventListener('click', async () => {
    if (!state.project) return;
    els.extractGlossBtn.disabled = true;
    setStatus('正在调用模型识别作品并提取官方术语表…');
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
      renderGlossary();
      await saveProjectNow(true);
      toast(`识别作品「${res.detectedWork || '已匹配'}」，新增 ${added} 条术语`, 'success');
    } catch (err) {
      toast(`术语提取失败: ${err.message}`, 'error');
    } finally {
      els.extractGlossBtn.disabled = false;
    }
  });

  /* Settings & Shortcuts Dialogs */
  els.settingsBtn.addEventListener('click', () => els.settingsDialog.showModal());
  els.closeSettingsBtn.addEventListener('click', () => els.settingsDialog.close());
  els.settingsDialog.addEventListener('click', (e) => {
    if (e.target === els.settingsDialog) els.settingsDialog.close();
  });

  els.testWorkerBtn.addEventListener('click', async () => {
    state.settings.workerUrl = els.workerUrlInput.value.trim() || 'http://127.0.0.1:8765';
    await checkWorker(false);
  });

  els.saveSettingsBtn.addEventListener('click', () => {
    state.settings = {
      apiKey: els.apiKeyInput.value.trim(),
      baseUrl: els.baseUrlInput.value.trim() || 'https://api.deepseek.com',
      chatModel: els.chatModelInput.value.trim() || 'deepseek-chat',
      workerUrl: els.workerUrlInput.value.trim() || 'http://127.0.0.1:8765',
    };
    saveSettingsToStorage(state.settings);
    els.settingsDialog.close();
    toast('设置已保存到本地浏览器', 'success');
    checkWorker(true);
  });

  els.shortcutsBtn.addEventListener('click', () => els.shortcutsDialog.showModal());
  els.closeShortcutsBtn.addEventListener('click', () => els.shortcutsDialog.close());
  els.shortcutsDialog.addEventListener('click', (e) => {
    if (e.target === els.shortcutsDialog) els.shortcutsDialog.close();
  });

  document.addEventListener('click', (e) => {
    document.querySelectorAll('details.pop[open]').forEach((d) => {
      if (!d.contains(e.target)) d.open = false;
    });
  });

  /* Canvas Pointer Events */
  els.mainCanvas.addEventListener('pointerdown', (e) => {
    const page = currentPage();
    if (!page || !state.rawImg) return;
    if (e.button === 1 || (e.button === 0 && (spaceDown || state.tool === 'hand'))) return;

    els.mainCanvas.setPointerCapture(e.pointerId);
    const pt = getCanvasPoint(e);

    if (state.tool === 'eyedropper') {
      const hex = sampleCanvasColor(pt.px, pt.py);
      state.brushColor = hex;
      toast(`已取色 ${hex}，已切换回精修笔刷`, 'info', 2000);
      setTool('brush');
      return;
    }

    if (state.tool === 'clone') {
      if (e.altKey || state.clonePicking || !state.cloneSource) {
        state.cloneSource = { x: pt.px, y: pt.py };
        state.clonePicking = false;
        syncToolUI();
        redraw();
        setStatus(`图章取样点已设在 (${Math.round(pt.px)}, ${Math.round(pt.py)})`);
        return;
      }
      const beforeCanvas = snapshotCanvasCanvas(state.paintCanvas);
      const offsetX = state.cloneSource.x - pt.px;
      const offsetY = state.cloneSource.y - pt.py;
      const rect = expandStrokeRect(null, pt.px, pt.py, state.brushSize / 2 + 4);
      state.drag = { type: 'clone', offsetX, offsetY, beforeCanvas, rect };
      stampClone(pt.px, pt.py, offsetX, offsetY);
      redraw();
      return;
    }

    if (state.tool === 'brush' || state.tool === 'eraser' || state.tool === 'erase_auto') {
      const targetCanvas = state.tool === 'erase_auto' ? state.autoCanvas : state.paintCanvas;
      const beforeCanvas = snapshotCanvasCanvas(targetCanvas);
      const rect = expandStrokeRect(null, pt.px, pt.py, state.brushSize / 2 + 4);
      state.drag = { type: state.tool, lastX: pt.px, lastY: pt.py, beforeCanvas, rect };
      strokeLayer(state.tool, pt.px, pt.py, pt.px, pt.py);
      redraw();
      return;
    }

    if (state.tool === 'draw') {
      const boxesBefore = cloneBoxes(page.boxes);
      const id = `b_${Date.now().toString(36)}`;
      const newBox = {
        id,
        order: page.boxes.length + 1,
        x: pt.nx,
        y: pt.ny,
        w: 0.001,
        h: 0.001,
        originalText: '',
        translatedText: '',
        status: 'pending',
        preset: 'dialogue',
        writingMode: state.drawWritingMode === 'horizontal' ? 'horizontal' : 'vertical',
        fontSize: 22,
        strokeWidth: 3,
        rotation: 0,
      };
      page.boxes.push(newBox);
      state.selectedBoxId = id;
      state.drag = { type: 'draw', box: newBox, startX: pt.nx, startY: pt.ny, boxesBefore };
      redraw();
      return;
    }

    // Select mode: 8-way handle test first on currently selected box
    const sel = selectedBox();
    if (sel) {
      const handle = hitTestHandle(sel, pt.cx, pt.cy, els.mainCanvas.width, els.mainCanvas.height, 10);
      if (handle) {
        state.drag = {
          type: 'resize',
          box: sel,
          handle,
          orig: { x: sel.x, y: sel.y, w: sel.w, h: sel.h },
          boxesBefore: cloneBoxes(page.boxes),
        };
        return;
      }
    }

    const boxes = page.boxes || [];
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i];
      if (pt.nx >= b.x && pt.nx <= b.x + b.w && pt.ny >= b.y && pt.ny <= b.y + b.h) {
        selectBox(b.id, { scrollCard: true });
        state.drag = {
          type: 'move',
          box: b,
          offsetX: pt.nx - b.x,
          offsetY: pt.ny - b.y,
          origX: b.x,
          origY: b.y,
          boxesBefore: cloneBoxes(page.boxes),
        };
        return;
      }
    }

    selectBox(null);
  });

  els.mainCanvas.addEventListener('pointermove', (e) => {
    if (!state.rawImg) return;
    const pt = getCanvasPoint(e);
    state.hoverPt = { cx: pt.cx, cy: pt.cy, px: pt.px, py: pt.py };

    if (!state.drag) {
      if (state.tool === 'select') {
        const sel = selectedBox();
        const handle = sel ? hitTestHandle(sel, pt.cx, pt.cy, els.mainCanvas.width, els.mainCanvas.height, 10) : null;
        updateCanvasCursor(handle);
      } else {
        updateCanvasCursor();
      }
      if (['brush', 'clone', 'eraser', 'erase_auto'].includes(state.tool)) {
        redraw();
      }
      return;
    }

    const d = state.drag;
    if (d.type === 'clone') {
      d.rect = expandStrokeRect(d.rect, pt.px, pt.py, state.brushSize / 2 + 4);
      stampClone(pt.px, pt.py, d.offsetX, d.offsetY);
      redraw();
    } else if (d.type === 'brush' || d.type === 'eraser' || d.type === 'erase_auto') {
      d.rect = expandStrokeRect(d.rect, pt.px, pt.py, state.brushSize / 2 + 4);
      strokeLayer(d.type, d.lastX, d.lastY, pt.px, pt.py);
      d.lastX = pt.px;
      d.lastY = pt.py;
      redraw();
    } else if (d.type === 'move') {
      d.box.x = Math.max(0, Math.min(1 - d.box.w, pt.nx - d.offsetX));
      d.box.y = Math.max(0, Math.min(1 - d.box.h, pt.ny - d.offsetY));
      redraw();
    } else if (d.type === 'resize') {
      applyResizeDrag(d, pt);
      redraw();
    } else if (d.type === 'draw') {
      d.box.x = Math.min(d.startX, pt.nx);
      d.box.y = Math.min(d.startY, pt.ny);
      d.box.w = Math.max(0.002, Math.abs(pt.nx - d.startX));
      d.box.h = Math.max(0.002, Math.abs(pt.ny - d.startY));
      if (state.drawWritingMode === 'auto') {
        const realW = d.box.w * state.rawImg.naturalWidth;
        const realH = d.box.h * state.rawImg.naturalHeight;
        d.box.writingMode = realH >= realW * 0.85 ? 'vertical' : 'horizontal';
      } else {
        d.box.writingMode = state.drawWritingMode;
      }
      redraw();
    }
  });

  els.mainCanvas.addEventListener('pointerleave', () => {
    state.hoverPt = null;
    if (['brush', 'clone', 'eraser', 'erase_auto'].includes(state.tool)) {
      redraw();
    }
  });

  els.mainCanvas.addEventListener('pointerup', async () => {
    if (!state.drag) return;
    const d = state.drag;
    state.drag = null;
    const page = currentPage();
    if (!page) return;

    if (d.type === 'draw') {
      const pxW = d.box.w * state.rawImg.naturalWidth;
      const pxH = d.box.h * state.rawImg.naturalHeight;
      if (pxW < 8 && pxH < 8) {
        page.boxes = page.boxes.filter((b) => b.id !== d.box.id);
        state.selectedBoxId = null;
        redraw();
        syncToolUI();
        return;
      }
      pushHistoryEntry(page.id, { label: `手动画框 #${d.box.order}`, boxesBefore: d.boxesBefore, boxesAfter: cloneBoxes(page.boxes) });
      syncHistoryUI();
      renderBoxList();
      renderPageList();
      syncToolUI();
      markDirty();
    } else if (d.type === 'move') {
      if (Math.abs(d.box.x - d.origX) > 0.0005 || Math.abs(d.box.y - d.origY) > 0.0005) {
        pushHistoryEntry(page.id, { label: `移动 #${d.box.order}`, boxesBefore: d.boxesBefore, boxesAfter: cloneBoxes(page.boxes) });
        syncHistoryUI();
        markDirty();
      }
    } else if (d.type === 'resize') {
      if (d.box.w !== d.orig.w || d.box.h !== d.orig.h || d.box.x !== d.orig.x || d.box.y !== d.orig.y) {
        pushHistoryEntry(page.id, { label: `缩放 #${d.box.order}`, boxesBefore: d.boxesBefore, boxesAfter: cloneBoxes(page.boxes) });
        syncHistoryUI();
        markDirty();
      }
    } else if (['brush', 'eraser', 'erase_auto', 'clone'].includes(d.type)) {
      const layer = d.type === 'erase_auto' ? 'auto' : 'paint';
      const targetCtx = layer === 'auto' ? autoCtx : paintCtx;
      const rw = Math.max(1, d.rect.x2 - d.rect.x1);
      const rh = Math.max(1, d.rect.y2 - d.rect.y1);
      const rect = { x: d.rect.x1, y: d.rect.y1, w: rw, h: rh };
      const beforeImg = d.beforeCanvas.getContext('2d').getImageData(rect.x, rect.y, rect.w, rect.h);
      const afterImg = targetCtx.getImageData(rect.x, rect.y, rect.w, rect.h);
      pushHistoryEntry(page.id, {
        label: TOOL_NAMES[d.type] || '修图笔触',
        layer,
        rect,
        beforeImg,
        afterImg,
      });
      syncHistoryUI();
      markDirty();
    }
  });

  /* Cursor-anchored Wheel Zoom & Pan */
  els.canvasViewport.addEventListener('wheel', (e) => {
    if (!state.rawImg || (!e.ctrlKey && !e.altKey)) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    zoomAt(state.zoom * factor, e.clientX, e.clientY);
  }, { passive: false });

  els.canvasViewport.addEventListener('pointerdown', (e) => {
    if (e.button === 1 || (e.button === 0 && (spaceDown || state.tool === 'hand'))) {
      e.preventDefault();
      panState = {
        x: e.clientX,
        y: e.clientY,
        scrollLeft: els.canvasViewport.scrollLeft,
        scrollTop: els.canvasViewport.scrollTop,
      };
      els.canvasViewport.classList.add('panning');
    }
  }, true);

  window.addEventListener('pointermove', (e) => {
    if (!panState) return;
    els.canvasViewport.scrollLeft = panState.scrollLeft - (e.clientX - panState.x);
    els.canvasViewport.scrollTop = panState.scrollTop - (e.clientY - panState.y);
  });

  window.addEventListener('pointerup', () => {
    if (!panState) return;
    panState = null;
    els.canvasViewport.classList.remove('panning');
  });

  /* Drag-and-Drop Image Import */
  ['dragenter', 'dragover'].forEach((t) => els.canvasViewport.addEventListener(t, (e) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault();
      els.canvasViewport.classList.add('dragging');
    }
  }));
  ['dragleave', 'drop'].forEach((t) => els.canvasViewport.addEventListener(t, () => {
    els.canvasViewport.classList.remove('dragging');
  }));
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

  /* Global Keyboard Shortcuts */
  const inInput = () => ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
  const TOOL_KEYS = { v: 'select', r: 'draw', h: 'hand', b: 'brush', s: 'clone', i: 'eyedropper', e: 'eraser' };

  window.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const modalOpen = els.settingsDialog.open || els.projectDialog.open || els.confirmDialog.open || els.shortcutsDialog.open;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveProjectNow(false).catch((err) => toast(err.message, 'error'));
      return;
    }

    if (modalOpen) return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !inInput()) {
      e.preventDefault();
      if (e.shiftKey) doRedo();
      else doUndo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !inInput()) {
      e.preventDefault();
      doRedo();
      return;
    }

    if (inInput()) return;

    if (e.code === 'Space') {
      spaceDown = true;
      els.canvasViewport.classList.add('panning');
      e.preventDefault();
      return;
    }

    if (e.key === '\\') {
      startCompare();
      return;
    }

    if (e.key === '?') {
      els.shortcutsDialog.showModal();
      return;
    }

    if (e.key === 'Escape') {
      selectBox(null);
      return;
    }

    if ((e.key === 'Delete' || e.key === 'Backspace') && state.selectedBoxId) {
      e.preventDefault();
      deleteBoxById(state.selectedBoxId);
      return;
    }

    if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      const pages = state.project?.pages || [];
      const idx = pages.findIndex((p) => p.id === state.pageId);
      const next = idx + (e.key === 'ArrowRight' ? 1 : -1);
      if (next >= 0 && next < pages.length) selectPage(pages[next].id);
      return;
    }

    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      const boxes = currentPage()?.boxes || [];
      if (!boxes.length) return;
      e.preventDefault();
      const idx = boxes.findIndex((b) => b.id === state.selectedBoxId);
      const nextIdx = idx < 0
        ? 0
        : (idx + (e.key === 'ArrowDown' ? 1 : -1) + boxes.length) % boxes.length;
      selectBox(boxes[nextIdx].id, { scrollCard: true });
      return;
    }

    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const k = e.key.toLowerCase();
    if (TOOL_KEYS[k]) {
      if (k === 'e' && (state.tool === 'eraser' || state.tool === 'erase_auto')) {
        state.eraserLayer = state.eraserLayer === 'eraser' ? 'erase_auto' : 'eraser';
        setTool(state.eraserLayer);
        setStatus(state.eraserLayer === 'eraser' ? '橡皮：擦除人工精修层' : '橡皮：擦除 AI 修补层');
      } else {
        setTool(TOOL_KEYS[k] === 'eraser' ? state.eraserLayer : TOOL_KEYS[k]);
      }
    } else if (k === '[' || k === ']') {
      const nextSize = Math.max(4, Math.min(96, state.brushSize + (k === ']' ? 4 : -4)));
      state.brushSize = nextSize;
      els.brushSizeInput.value = String(nextSize);
      els.brushSizeVal.textContent = `${nextSize}px`;
      redraw();
    } else if (k === '=' || k === '+') {
      zoomAt(state.zoom + 0.15);
    } else if (k === '-') {
      zoomAt(state.zoom - 0.15);
    } else if (k === '0') {
      fitZoom();
      redraw();
    } else if (k === '1') {
      zoomAt(1);
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      spaceDown = false;
      if (!panState) els.canvasViewport.classList.remove('panning');
    }
    if (e.key === '\\') {
      stopCompare();
    }
  });
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('文件读取失败'));
    reader.readAsDataURL(file);
  });
}

/* ---------- Bootstrap ---------- */
async function init() {
  applySavedTheme();
  els.apiKeyInput.value = state.settings.apiKey;
  els.baseUrlInput.value = state.settings.baseUrl;
  els.chatModelInput.value = state.settings.chatModel;
  els.workerUrlInput.value = state.settings.workerUrl;

  const health = await api('/api/health');
  els.envKeyHint.textContent = health.hasEnvKey
    ? '服务端 .env 已检测到 DEEPSEEK_API_KEY（此处留空即可）。'
    : '服务端未配置 .env 密钥，请在此填入 DeepSeek API Key。';

  await refreshProjects();
  bindEvents();
  syncToolUI();
  syncHistoryUI();
  checkWorker(true);

  if (!health.hasEnvKey && !state.settings.apiKey) {
    els.settingsDialog.showModal();
  }
}

init().catch((err) => {
  setStatus(`初始化失败: ${err.message}`, 'error');
  toast(`初始化失败: ${err.message}`, 'error', 6000);
});
