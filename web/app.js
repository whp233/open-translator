import { PRESETS } from './js/constants.js';
import {
  apiRequest,
  loadSettings,
  saveSettings,
  loadImage,
  readFileAsDataUrl,
  escapeHtml,
} from './js/api.js';
import {
  renderCompositeCanvas,
  hitTestHandle,
  buildBubbleCollage,
  autoFillWhiteBubbles,
  autoFitBoxFonts,
  sortMangaBoxes,
  HistoryStack,
  cloneCanvasSnapshot,
} from './js/canvas-engine.js';
import {
  showToast,
  openModal,
  closeAllModals,
  updateSaveBadge,
  updatePipelineState,
  updateToolOptionsBar,
  renderPageList,
  renderBoxList,
  renderBoxInspector,
  renderGlossary,
} from './js/ui.js';

const state = {
  projects: [],
  project: null,
  pageId: null,
  selectedBoxId: null,
  hoveredBoxId: null,
  boxFilter: 'all',
  tool: 'select', // select | draw | brush | clone | eraser | erase_auto
  brushSize: 24,
  brushColor: '#ffffff',
  clonePicking: false,
  cloneSource: null,
  zoom: 1,
  compareOriginal: false,
  cursorCanvasPos: null,
  layers: { auto: true, paint: true, mask: false, typeset: true, boxes: true },
  rawImg: null,
  autoCanvas: document.createElement('canvas'),
  paintCanvas: document.createElement('canvas'),
  maskCanvas: document.createElement('canvas'),
  dirtyPaint: false,
  dirtyAuto: false,
  dirtyProject: false,
  drag: null,
  settings: loadSettings(),
};

const history = new HistoryStack();
let autoSaveTimer = null;

const autoCtx = state.autoCanvas.getContext('2d');
const paintCtx = state.paintCanvas.getContext('2d');
const maskCtx = state.maskCanvas.getContext('2d');

const els = {
  projectSelect: document.getElementById('projectSelect'),
  newProjectBtn: document.getElementById('newProjectBtn'),
  newProjectForm: document.getElementById('newProjectForm'),
  newProjectNameInput: document.getElementById('newProjectNameInput'),
  imageUploadInput: document.getElementById('imageUploadInput'),
  emptyUploadInput: document.getElementById('emptyUploadInput'),
  detectWorkerBtn: document.getElementById('detectWorkerBtn'),
  collageOcrBtn: document.getElementById('collageOcrBtn'),
  inpaintWorkerBtn: document.getElementById('inpaintWorkerBtn'),
  translatePageBtn: document.getElementById('translatePageBtn'),
  exportPngBtn: document.getElementById('exportPngBtn'),
  openSettingsBtn: document.getElementById('openSettingsBtn'),
  workerDot: document.getElementById('workerDot'),
  workerPillText: document.getElementById('workerPillText'),
  toolRail: document.getElementById('toolRail'),
  undoBtn: document.getElementById('undoBtn'),
  redoBtn: document.getElementById('redoBtn'),
  shortcutsBtn: document.getElementById('shortcutsBtn'),
  optSelectActions: document.getElementById('optSelectActions'),
  optBrushSizeGroup: document.getElementById('optBrushSizeGroup'),
  optBrushColorGroup: document.getElementById('optBrushColorGroup'),
  optCloneGroup: document.getElementById('optCloneGroup'),
  pickCloneBtn: document.getElementById('pickCloneBtn'),
  cloneCoordsBadge: document.getElementById('cloneCoordsBadge'),
  toolHintText: document.getElementById('toolHintText'),
  brushSizeInput: document.getElementById('brushSizeInput'),
  brushSizeVal: document.getElementById('brushSizeVal'),
  brushColorInput: document.getElementById('brushColorInput'),
  autoFillBtn: document.getElementById('autoFillBtn'),
  compareOrigBtn: document.getElementById('compareOrigBtn'),
  saveStatusBadge: document.getElementById('saveStatusBadge'),
  saveProjectBtn: document.getElementById('saveProjectBtn'),
  toggleAuto: document.getElementById('toggleAuto'),
  togglePaint: document.getElementById('togglePaint'),
  toggleMask: document.getElementById('toggleMask'),
  toggleTypeset: document.getElementById('toggleTypeset'),
  toggleBoxes: document.getElementById('toggleBoxes'),
  pageCount: document.getElementById('pageCount'),
  pageList: document.getElementById('pageList'),
  stageDropZone: document.getElementById('stageDropZone'),
  dropOverlay: document.getElementById('dropOverlay'),
  canvasViewport: document.getElementById('canvasViewport'),
  emptyHint: document.getElementById('emptyHint'),
  canvasStack: document.getElementById('canvasStack'),
  mainCanvas: document.getElementById('mainCanvas'),
  viewportHud: document.getElementById('viewportHud'),
  prevPageBtn: document.getElementById('prevPageBtn'),
  nextPageBtn: document.getElementById('nextPageBtn'),
  hudPageLabel: document.getElementById('hudPageLabel'),
  zoomOutBtn: document.getElementById('zoomOutBtn'),
  zoomInBtn: document.getElementById('zoomInBtn'),
  zoomFitBtn: document.getElementById('zoomFitBtn'),
  zoom100Btn: document.getElementById('zoom100Btn'),
  zoomLabel: document.getElementById('zoomLabel'),
  canvasDimsLabel: document.getElementById('canvasDimsLabel'),
  progressSummary: document.getElementById('progressSummary'),
  progressBarFill: document.getElementById('progressBarFill'),
  boxFilterPills: document.getElementById('boxFilterPills'),
  boxList: document.getElementById('boxList'),
  boxInspector: document.getElementById('boxInspector'),
  inspectorTitle: document.getElementById('inspectorTitle'),
  inspectorModeGroup: document.getElementById('inspectorModeGroup'),
  inspectorPresetGroup: document.getElementById('inspectorPresetGroup'),
  inspFontSize: document.getElementById('inspFontSize'),
  inspStrokeWidth: document.getElementById('inspStrokeWidth'),
  inspRotation: document.getElementById('inspRotation'),
  sortBoxesBtn: document.getElementById('sortBoxesBtn'),
  autoFitFontsBtn: document.getElementById('autoFitFontsBtn'),
  glossaryCount: document.getElementById('glossaryCount'),
  glossSource: document.getElementById('glossSource'),
  glossTarget: document.getElementById('glossTarget'),
  glossNote: document.getElementById('glossNote'),
  addGlossBtn: document.getElementById('addGlossBtn'),
  workContextInput: document.getElementById('workContextInput'),
  extractGlossBtn: document.getElementById('extractGlossBtn'),
  stylePromptInput: document.getElementById('stylePromptInput'),
  glossaryList: document.getElementById('glossaryList'),
  workerUrlInput: document.getElementById('workerUrlInput'),
  testWorkerBtn: document.getElementById('testWorkerBtn'),
  fullPageOcrBtn: document.getElementById('fullPageOcrBtn'),
  workerStatusBox: document.getElementById('workerStatusBox'),
  apiKeyInput: document.getElementById('apiKeyInput'),
  baseUrlInput: document.getElementById('baseUrlInput'),
  chatModelInput: document.getElementById('chatModelInput'),
  saveSettingsBtn: document.getElementById('saveSettingsBtn'),
  envKeyHint: document.getElementById('envKeyHint'),
  rawOcrOutput: document.getElementById('rawOcrOutput'),
};

const api = (path, options) => apiRequest(path, state.settings, options);

function currentPage() {
  if (!state.project || !state.pageId) return null;
  return state.project.pages.find((p) => p.id === state.pageId) || null;
}

function selectedBox() {
  const page = currentPage();
  if (!page || !state.selectedBoxId) return null;
  return (page.boxes || []).find((b) => b.id === state.selectedBoxId) || null;
}

function renderCanvas(exportMode = false) {
  return renderCompositeCanvas(state, els.mainCanvas, currentPage(), exportMode);
}

function updateUndoButtons() {
  els.undoBtn.disabled = !history.canUndo();
  els.redoBtn.disabled = !history.canRedo();
}

function captureSnapshot(type) {
  const page = currentPage();
  if (!page) return null;
  if (type === 'paint') return { type: 'paint', canvas: cloneCanvasSnapshot(state.paintCanvas) };
  if (type === 'auto') return { type: 'auto', canvas: cloneCanvasSnapshot(state.autoCanvas) };
  if (type === 'boxes') return { type: 'boxes', boxes: JSON.parse(JSON.stringify(page.boxes || [])) };
  return null;
}

function pushHistory(type) {
  const snap = captureSnapshot(type);
  if (snap) {
    history.push(snap);
    updateUndoButtons();
  }
}

async function applyHistoryEntry(entry) {
  const page = currentPage();
  if (!entry || !page) return;
  if (entry.type === 'paint') {
    paintCtx.clearRect(0, 0, state.paintCanvas.width, state.paintCanvas.height);
    paintCtx.drawImage(entry.canvas, 0, 0);
    state.dirtyPaint = true;
    scheduleAutoSave();
  } else if (entry.type === 'auto') {
    autoCtx.clearRect(0, 0, state.autoCanvas.width, state.autoCanvas.height);
    autoCtx.drawImage(entry.canvas, 0, 0);
    state.dirtyAuto = true;
    scheduleAutoSave();
  } else if (entry.type === 'boxes') {
    page.boxes = entry.boxes;
    if (!page.boxes.some((b) => b.id === state.selectedBoxId)) {
      state.selectedBoxId = null;
    }
    markProjectDirty();
    syncBoxesUI();
  }
  renderCanvas();
  updateUndoButtons();
}

function markProjectDirty() {
  state.dirtyProject = true;
  updateSaveBadge(els, 'dirty');
  scheduleAutoSave();
}

function scheduleAutoSave() {
  clearTimeout(autoSaveTimer);
  autoSaveTimer = setTimeout(() => {
    saveProjectNow(true).catch(() => {});
  }, 1200);
}

function syncBoxesUI() {
  const page = currentPage();
  renderBoxList(els, state, page);
  renderPageList(els, state);
  updatePipelineState(els, page);
}

function setTool(tool) {
  state.tool = tool;
  state.clonePicking = false;
  els.toolRail.querySelectorAll('[data-tool]').forEach((b) => {
    b.classList.toggle('active', b.dataset.tool === tool);
  });
  updateToolOptionsBar(els, state);
  updateCanvasCursor();
  renderCanvas();
}

function updateCanvasCursor(hoverCursor = null) {
  if (hoverCursor) {
    els.mainCanvas.style.cursor = hoverCursor;
    return;
  }
  if (state.tool === 'draw') els.mainCanvas.style.cursor = 'crosshair';
  else if (['brush', 'eraser', 'erase_auto', 'clone'].includes(state.tool)) els.mainCanvas.style.cursor = 'none';
  else els.mainCanvas.style.cursor = 'default';
}

function setZoom(nextZoom, anchorClientX = null, anchorClientY = null) {
  if (!state.rawImg) return;
  const oldZoom = state.zoom;
  const clamped = Math.max(0.2, Math.min(3.0, Number(nextZoom.toFixed(2))));
  if (clamped === oldZoom) return;

  const vp = els.canvasViewport;
  const rect = els.mainCanvas.getBoundingClientRect();
  let relX = 0.5;
  let relY = 0.5;
  if (anchorClientX !== null && rect.width > 0 && rect.height > 0) {
    relX = (anchorClientX - rect.left) / rect.width;
    relY = (anchorClientY - rect.top) / rect.height;
  }

  state.zoom = clamped;
  els.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
  renderCanvas();

  if (anchorClientX !== null) {
    const newRect = els.mainCanvas.getBoundingClientRect();
    const dx = relX * newRect.width - (anchorClientX - newRect.left);
    const dy = relY * newRect.height - (anchorClientY - newRect.top);
    vp.scrollLeft += dx;
    vp.scrollTop += dy;
  }
}

function fitZoom() {
  if (!state.rawImg) return;
  const availW = Math.max(320, els.canvasViewport.clientWidth - 64);
  const availH = Math.max(320, els.canvasViewport.clientHeight - 104);
  const ratio = Math.min(availW / state.rawImg.naturalWidth, availH / state.rawImg.naturalHeight, 1);
  state.zoom = Math.max(0.2, Math.min(2.5, Number(ratio.toFixed(2))));
  els.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
}

function updateHudPageInfo() {
  const pages = state.project?.pages || [];
  const idx = pages.findIndex((p) => p.id === state.pageId);
  els.hudPageLabel.textContent = idx >= 0 ? `P${idx + 1} / ${pages.length}` : '—';
  els.prevPageBtn.disabled = idx <= 0;
  els.nextPageBtn.disabled = idx < 0 || idx >= pages.length - 1;
  if (state.rawImg) {
    els.canvasDimsLabel.textContent = `${state.rawImg.naturalWidth}×${state.rawImg.naturalHeight}`;
  }
}

async function probeWorkerQuietly() {
  const url = state.settings.workerUrl || 'http://127.0.0.1:8765';
  try {
    const info = await api(`/api/worker/health?url=${encodeURIComponent(url)}`);
    const ctd = info.models?.ctd ? 'CTD ✓' : 'OpenCV兜底';
    const lama = info.models?.lama ? 'LaMa ✓' : 'Telea兜底';
    els.workerDot.className = 'conn-dot is-online';
    els.workerPillText.textContent = '视觉节点在线';
    els.workerStatusBox.textContent = `连接成功 (${info.machine || 'local'}) · ${ctd} · ${lama}`;
  } catch {
    els.workerDot.className = 'conn-dot is-offline';
    els.workerPillText.textContent = '节点未连接';
    els.workerStatusBox.textContent = `未检测到本地视觉节点 (${url})，请启动 worker/server.py 或使用云端兜底 OCR。`;
  }
}

async function init() {
  els.apiKeyInput.value = state.settings.apiKey;
  els.baseUrlInput.value = state.settings.baseUrl;
  els.chatModelInput.value = state.settings.chatModel;
  els.workerUrlInput.value = state.settings.workerUrl;
  updateToolOptionsBar(els, state);

  const health = await api('/api/health');
  els.envKeyHint.textContent = health.hasEnvKey
    ? '服务端 .env 已检测到 DEEPSEEK_API_KEY（此处留空即可使用）。'
    : '服务端未配置 .env 密钥，请在此填入 DeepSeek API Key。';

  await refreshProjects();
  bindEvents();
  probeWorkerQuietly();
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

  const targetId = selectId || state.project?.id || state.projects[0].id;
  els.projectSelect.value = targetId;
  await loadProject(targetId);
}

async function loadProject(projectId) {
  await saveProjectNow(true).catch(() => {});
  const { project } = await api(`/api/projects/${projectId}`);
  state.project = project;
  state.selectedBoxId = null;
  state.boxFilter = 'all';
  history.clear();
  updateUndoButtons();

  els.workContextInput.value = project.workContext || '';
  els.stylePromptInput.value = project.stylePrompt || '';
  renderGlossary(els, state);
  renderPageList(els, state);

  if (project.pages.length > 0) {
    await selectPage(project.pages[0].id);
  } else {
    state.pageId = null;
    state.rawImg = null;
    els.canvasStack.classList.add('hidden');
    els.viewportHud.classList.add('hidden');
    els.emptyHint.classList.remove('hidden');
    els.rawOcrOutput.textContent = '（尚未导入图源）';
    syncBoxesUI();
  }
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

async function selectPage(pageId) {
  await flushDirtyLayers();
  state.pageId = pageId;
  state.selectedBoxId = null;
  state.hoveredBoxId = null;
  state.cloneSource = null;
  history.clear();
  updateUndoButtons();
  updateToolOptionsBar(els, state);
  renderPageList(els, state);

  const page = currentPage();
  if (!page) return;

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

  await Promise.all([
    loadLayerIfExists(page.autoInpaintFile, 'auto', autoCtx),
    loadLayerIfExists(page.paintFile, 'paint', paintCtx),
    loadLayerIfExists(page.maskFile, 'mask', maskCtx),
  ]);

  els.emptyHint.classList.add('hidden');
  els.canvasStack.classList.remove('hidden');
  els.viewportHud.classList.remove('hidden');
  els.rawOcrOutput.textContent = page.ocrRawText || '（本页尚未执行 OCR）';

  fitZoom();
  updateHudPageInfo();
  renderCanvas();
  syncBoxesUI();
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

async function saveProjectNow(silent = false) {
  if (!state.project) return;
  if (silent && !state.dirtyProject && !state.dirtyPaint && !state.dirtyAuto) return;
  clearTimeout(autoSaveTimer);
  updateSaveBadge(els, 'saving');
  state.project.workContext = els.workContextInput.value.trim();
  state.project.stylePrompt = els.stylePromptInput.value;
  await flushDirtyLayers();
  await api(`/api/projects/${state.project.id}`, {
    method: 'PUT',
    body: JSON.stringify(state.project),
  });
  state.dirtyProject = false;
  updateSaveBadge(els, 'saved');
  if (!silent) showToast('工程与双修补层已保存', 'success', 2000);
}

async function importImageFiles(fileList) {
  const files = Array.from(fileList || []).filter((f) => f.type.startsWith('image/'));
  if (!files.length || !state.project) return;
  showToast(`正在导入 ${files.length} 张漫画图源…`, 'info', 2200);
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
  renderPageList(els, state);
  if (lastPageId) await selectPage(lastPageId);
  showToast(`成功导入 ${files.length} 页图源`, 'success');
}

function getCanvasPoint(e) {
  const rect = els.mainCanvas.getBoundingClientRect();
  const cx = (e.clientX - rect.left) * (els.mainCanvas.width / rect.width);
  const cy = (e.clientY - rect.top) * (els.mainCanvas.height / rect.height);
  return {
    cx,
    cy,
    nx: cx / els.mainCanvas.width,
    ny: cy / els.mainCanvas.height,
    px: (cx / els.mainCanvas.width) * state.paintCanvas.width,
    py: (cy / els.mainCanvas.height) * state.paintCanvas.height,
  };
}

function stampClone(tx, ty, offsetX, offsetY) {
  const r = state.brushSize / 2;
  const sx = tx + offsetX;
  const sy = ty + offsetY;
  paintCtx.save();
  paintCtx.beginPath();
  paintCtx.arc(tx, ty, r, 0, Math.PI * 2);
  paintCtx.clip();
  paintCtx.drawImage(state.rawImg, sx - r, sy - r, r * 2, r * 2, tx - r, ty - r, r * 2, r * 2);
  paintCtx.restore();
  state.dirtyPaint = true;
  renderCanvas();
}

function strokeLayer(mode, x1, y1, x2, y2) {
  const targetCtx = mode === 'erase_auto' ? autoCtx : paintCtx;
  targetCtx.save();
  targetCtx.lineCap = 'round';
  targetCtx.lineJoin = 'round';
  targetCtx.lineWidth = state.brushSize;
  if (mode === 'eraser' || mode === 'erase_auto') {
    targetCtx.globalCompositeOperation = 'destination-out';
    targetCtx.strokeStyle = 'rgba(0,0,0,1)';
  } else {
    targetCtx.globalCompositeOperation = 'source-over';
    targetCtx.strokeStyle = state.brushColor;
  }
  targetCtx.beginPath();
  targetCtx.moveTo(x1, y1);
  targetCtx.lineTo(x2, y2);
  targetCtx.stroke();
  targetCtx.restore();

  if (mode === 'erase_auto') state.dirtyAuto = true;
  else state.dirtyPaint = true;
  renderCanvas();
}

function selectBoxById(boxId, scrollCard = true) {
  state.selectedBoxId = boxId;
  renderCanvas();
  renderBoxList(els, state, currentPage());
  if (scrollCard && boxId) {
    const cardEl = els.boxList.querySelector(`[data-box-id="${boxId}"]`);
    if (cardEl) cardEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

function setStepLoading(btn, loading) {
  btn.classList.toggle('is-loading', loading);
  btn.disabled = loading;
  if (!loading) updatePipelineState(els, currentPage());
}

function bindEvents() {
  // 工程切换与新建弹窗
  els.projectSelect.addEventListener('change', () => loadProject(els.projectSelect.value));
  els.newProjectBtn.addEventListener('click', () => {
    els.newProjectNameInput.value = `漫画工程 ${new Date().toLocaleDateString()}`;
    openModal('newProjectModal');
  });
  els.newProjectForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = els.newProjectNameInput.value.trim();
    if (!name) return;
    try {
      const { project } = await api('/api/projects', { method: 'POST', body: JSON.stringify({ name }) });
      closeAllModals();
      await refreshProjects(project.id);
      showToast(`已创建工程「${project.name}」`, 'success');
    } catch (err) {
      showToast(`创建失败: ${err.message}`, 'error');
    }
  });

  // 弹窗关闭
  document.querySelectorAll('.modal-close').forEach((btn) => btn.addEventListener('click', closeAllModals));
  document.querySelectorAll('.modal-backdrop').forEach((bd) => {
    bd.addEventListener('click', (e) => {
      if (e.target === bd) closeAllModals();
    });
  });
  els.openSettingsBtn.addEventListener('click', () => openModal('settingsModal'));
  els.shortcutsBtn.addEventListener('click', () => openModal('shortcutsModal'));

  // 导入图片（文件选择 + 拖拽上传）
  const onFilePick = async (e) => {
    await importImageFiles(e.target.files);
    e.target.value = '';
  };
  els.imageUploadInput.addEventListener('change', onFilePick);
  els.emptyUploadInput.addEventListener('change', onFilePick);

  let dragDepth = 0;
  els.stageDropZone.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepth++;
    els.dropOverlay.classList.remove('hidden');
  });
  els.stageDropZone.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
  });
  els.stageDropZone.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) els.dropOverlay.classList.add('hidden');
  });
  els.stageDropZone.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    els.dropOverlay.classList.add('hidden');
    await importImageFiles(e.dataTransfer?.files);
  });

  // 页面列表与翻页 HUD
  els.pageList.addEventListener('click', (e) => {
    const item = e.target.closest('[data-page-id]');
    if (item) selectPage(item.dataset.pageId);
  });
  const stepPage = (delta) => {
    const pages = state.project?.pages || [];
    const idx = pages.findIndex((p) => p.id === state.pageId);
    const next = idx + delta;
    if (next >= 0 && next < pages.length) selectPage(pages[next].id);
  };
  els.prevPageBtn.addEventListener('click', () => stepPage(-1));
  els.nextPageBtn.addEventListener('click', () => stepPage(1));

  // 左侧工具栏 + 撤销重做
  els.toolRail.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tool]');
    if (btn) setTool(btn.dataset.tool);
  });
  els.undoBtn.addEventListener('click', () => {
    const entry = history.popUndo(captureSnapshot);
    if (entry) applyHistoryEntry(entry);
  });
  els.redoBtn.addEventListener('click', () => {
    const entry = history.popRedo(captureSnapshot);
    if (entry) applyHistoryEntry(entry);
  });

  // 上下文工具选项栏
  els.pickCloneBtn.addEventListener('click', () => {
    state.tool = 'clone';
    state.clonePicking = true;
    updateToolOptionsBar(els, state);
    showToast('请在画布的干净网点/背景处点击吸取取样点', 'info', 2500);
  });
  els.brushSizeInput.addEventListener('input', () => {
    state.brushSize = Number(els.brushSizeInput.value);
    els.brushSizeVal.textContent = String(state.brushSize);
    renderCanvas();
  });
  els.brushColorInput.addEventListener('input', () => {
    state.brushColor = els.brushColorInput.value;
  });
  document.querySelectorAll('.swatch-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.brushColor = btn.dataset.color;
      els.brushColorInput.value = btn.dataset.color;
    });
  });

  // 按住对比原图
  const setCompare = (on) => {
    if (state.compareOriginal === on) return;
    state.compareOriginal = on;
    els.compareOrigBtn.classList.toggle('active', on);
    renderCanvas();
  };
  els.compareOrigBtn.addEventListener('pointerdown', () => setCompare(true));
  window.addEventListener('pointerup', () => setCompare(false));
  els.compareOrigBtn.addEventListener('pointerleave', () => setCompare(false));

  // 图层显隐
  els.toggleAuto.addEventListener('change', () => { state.layers.auto = els.toggleAuto.checked; renderCanvas(); });
  els.togglePaint.addEventListener('change', () => { state.layers.paint = els.togglePaint.checked; renderCanvas(); });
  els.toggleMask.addEventListener('change', () => { state.layers.mask = els.toggleMask.checked; renderCanvas(); });
  els.toggleTypeset.addEventListener('change', () => { state.layers.typeset = els.toggleTypeset.checked; renderCanvas(); });
  els.toggleBoxes.addEventListener('change', () => { state.layers.boxes = els.toggleBoxes.checked; renderCanvas(); });

  // 缩放 HUD
  els.zoomInBtn.addEventListener('click', () => setZoom(state.zoom + 0.15));
  els.zoomOutBtn.addEventListener('click', () => setZoom(state.zoom - 0.15));
  els.zoomFitBtn.addEventListener('click', () => { fitZoom(); renderCanvas(); });
  els.zoom100Btn.addEventListener('click', () => setZoom(1));

  // 右侧 Tabs
  document.querySelectorAll('.panel-tabs .tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.panel-tabs .tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('active', p.id === `tab-${btn.dataset.tab}`));
    });
  });

  // 气泡状态筛选
  els.boxFilterPills.addEventListener('click', (e) => {
    const pill = e.target.closest('[data-filter]');
    if (!pill) return;
    state.boxFilter = pill.dataset.filter;
    els.boxFilterPills.querySelectorAll('.filter-pill').forEach((p) => p.classList.toggle('active', p === pill));
    renderBoxList(els, state, currentPage());
  });

  // ==================== 5 步流水线操作 ====================
  // 1. 本地切框 CTD
  els.detectWorkerBtn.addEventListener('click', async () => {
    const page = currentPage();
    if (!page) return showToast('请先导入并选中一页漫画', 'warn');
    setStepLoading(els.detectWorkerBtn, true);
    showToast('正在调用视觉节点检测气泡与像素文字掩码…', 'info', 2500);
    try {
      pushHistory('boxes');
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
      state.selectedBoxId = page.boxes[0]?.id || null;
      renderCanvas();
      syncBoxesUI();
      showToast(`切框完成 (${res.engine}, ${res.elapsedMs}ms)：检测到 ${page.boxes.length} 个气泡`, 'success');
    } catch (err) {
      showToast(`本地切框失败: ${err.message}`, 'error', 4500);
    } finally {
      setStepLoading(els.detectWorkerBtn, false);
    }
  });

  // 2. 拼图 OCR
  els.collageOcrBtn.addEventListener('click', async () => {
    const page = currentPage();
    if (!page || !page.boxes.length) return showToast('请先执行「1. 切框 CTD」或手动画框', 'warn');
    setStepLoading(els.collageOcrBtn, true);
    showToast('正在生成编号气泡拼图并调用云端 OCR…', 'info', 2500);
    try {
      pushHistory('boxes');
      const collage = buildBubbleCollage(state.rawImg, page.boxes);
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
      syncBoxesUI();
      await saveProjectNow(true);
      showToast(`拼图 OCR 完成：已回填 ${filled}/${page.boxes.length} 个气泡原文`, 'success');
    } catch (err) {
      showToast(`拼图 OCR 失败: ${err.message}`, 'error', 4500);
    } finally {
      setStepLoading(els.collageOcrBtn, false);
    }
  });

  // 3. 本地修图 LaMa
  els.inpaintWorkerBtn.addEventListener('click', async () => {
    const page = currentPage();
    if (!page) return showToast('请先导入并选中一页漫画', 'warn');
    setStepLoading(els.inpaintWorkerBtn, true);
    showToast('正在执行分级修图（纯白填涂 + 局部 LaMa）…', 'info', 2500);
    try {
      pushHistory('auto');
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
      renderCanvas();
      updatePipelineState(els, page);
      const s = res.stats || {};
      showToast(
        `修图完成 (${s.elapsedMs || 0}ms)：纯色 ${s.solidFilled || 0}，LaMa ${s.lamaInpainted || 0}，兜底 ${s.fallbackInpainted || 0}`,
        'success'
      );
    } catch (err) {
      showToast(`本地修图失败: ${err.message}`, 'error', 4500);
    } finally {
      setStepLoading(els.inpaintWorkerBtn, false);
    }
  });

  // 4. AI 初翻
  els.translatePageBtn.addEventListener('click', async () => {
    const page = currentPage();
    if (!page || !page.boxes.length) return showToast('当前页没有可翻译的气泡框', 'warn');
    setStepLoading(els.translatePageBtn, true);
    showToast('正在结合上下文与术语表进行 AI 初翻…', 'info', 2500);
    try {
      pushHistory('boxes');
      const res = await api('/api/translate', {
        method: 'POST',
        body: JSON.stringify({
          boxes: page.boxes,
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
      renderCanvas();
      syncBoxesUI();
      await saveProjectNow(true);
      showToast(`整页初翻完成，共更新 ${res.translations.length} 条台词`, 'success');
    } catch (err) {
      showToast(`初翻失败: ${err.message}`, 'error', 4500);
    } finally {
      setStepLoading(els.translatePageBtn, false);
    }
  });

  // 5. 导出 PNG
  els.exportPngBtn.addEventListener('click', () => {
    const page = currentPage();
    if (!page || !state.rawImg) return;
    const outCanvas = renderCanvas(true);
    const link = document.createElement('a');
    link.download = `translated_${page.originalFilename.replace(/\.[^.]+$/, '')}.png`;
    link.href = outCanvas.toDataURL('image/png');
    link.click();
    showToast('已按原图分辨率导出成品 PNG', 'success');
  });

  // 兜底整页云端 OCR
  els.fullPageOcrBtn.addEventListener('click', async () => {
    const page = currentPage();
    if (!page) return showToast('请先导入并选中一页漫画', 'warn');
    els.fullPageOcrBtn.disabled = true;
    showToast('正在执行兜底整页云端 OCR…', 'info', 2500);
    try {
      pushHistory('boxes');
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
      renderCanvas();
      syncBoxesUI();
      closeAllModals();
      showToast(`整页 OCR 完成：识别到 ${res.boxes.length} 个气泡`, 'success');
    } catch (err) {
      showToast(`整页 OCR 失败: ${err.message}`, 'error', 4500);
    } finally {
      els.fullPageOcrBtn.disabled = false;
    }
  });

  // 辅助快捷操作
  els.autoFillBtn.addEventListener('click', () => {
    const page = currentPage();
    if (!page || !state.rawImg || !page.boxes?.length) return showToast('请先切框或手动画框', 'warn');
    pushHistory('paint');
    const count = autoFillWhiteBubbles(state.rawImg, page, paintCtx);
    state.dirtyPaint = true;
    renderCanvas();
    scheduleAutoSave();
    showToast(`已快捷填白 ${count} 个气泡（可 Ctrl+Z 撤销）`, 'success');
  });

  els.autoFitFontsBtn.addEventListener('click', () => {
    const page = currentPage();
    if (!page || !state.rawImg) return;
    pushHistory('boxes');
    const updated = autoFitBoxFonts(state.rawImg, page);
    renderCanvas();
    syncBoxesUI();
    markProjectDirty();
    showToast(`已为 ${updated} 个气泡自动估算适框字号`, 'success');
  });

  els.sortBoxesBtn.addEventListener('click', () => {
    const page = currentPage();
    if (!page || !page.boxes?.length) return;
    pushHistory('boxes');
    sortMangaBoxes(page);
    renderCanvas();
    syncBoxesUI();
    markProjectDirty();
    showToast('已按日漫右到左、上到下重新编号', 'success');
  });

  els.saveProjectBtn.addEventListener('click', () => saveProjectNow(false));

  // ==================== 气泡列表与底部检查器 ====================
  els.boxList.addEventListener('click', (e) => {
    const card = e.target.closest('[data-box-id]');
    if (!card) return;
    const boxId = card.dataset.boxId;
    const page = currentPage();
    if (!page) return;

    const actionEl = e.target.closest('[data-action]');
    if (actionEl) {
      const action = actionEl.dataset.action;
      if (action === 'delete') {
        pushHistory('boxes');
        page.boxes = page.boxes.filter((b) => b.id !== boxId);
        page.boxes.forEach((b, i) => { b.order = i + 1; });
        if (state.selectedBoxId === boxId) state.selectedBoxId = null;
        renderCanvas();
        syncBoxesUI();
        markProjectDirty();
        return;
      }
      if (action === 'toggle-proofread') {
        const box = page.boxes.find((b) => b.id === boxId);
        if (box) {
          box.status = box.status === 'proofread' ? 'draft' : 'proofread';
          renderCanvas();
          syncBoxesUI();
          markProjectDirty();
        }
        return;
      }
    }

    if (state.selectedBoxId !== boxId) {
      selectBoxById(boxId, false);
    }
  });

  els.boxList.addEventListener('input', (e) => {
    const card = e.target.closest('[data-box-id]');
    const field = e.target.dataset.field;
    if (!card || !field) return;
    const box = currentPage()?.boxes.find((b) => b.id === card.dataset.boxId);
    if (!box) return;
    box[field] = e.target.value;
    if (field === 'translatedText' && box.status === 'pending' && box.translatedText.trim()) {
      box.status = 'draft';
    }
    renderCanvas();
    renderPageList(els, state);
    updatePipelineState(els, currentPage());
    markProjectDirty();
  });

  // 选中气泡嵌字属性检查器
  els.inspectorPresetGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-preset]');
    const box = selectedBox();
    if (!btn || !box) return;
    box.preset = btn.dataset.preset;
    if (PRESETS[box.preset]) {
      box.strokeWidth = PRESETS[box.preset].strokeWidth;
    }
    renderBoxInspector(els, box);
    renderCanvas();
    markProjectDirty();
  });

  els.inspectorModeGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mode]');
    const box = selectedBox();
    if (!btn || !box) return;
    box.writingMode = btn.dataset.mode;
    renderBoxInspector(els, box);
    renderCanvas();
    markProjectDirty();
  });

  const bindInspNumber = (inputEl, field) => {
    inputEl.addEventListener('input', () => {
      const box = selectedBox();
      if (!box) return;
      box[field] = Number(inputEl.value);
      renderCanvas();
      markProjectDirty();
    });
  };
  bindInspNumber(els.inspFontSize, 'fontSize');
  bindInspNumber(els.inspStrokeWidth, 'strokeWidth');
  bindInspNumber(els.inspRotation, 'rotation');

  // ==================== 术语表 ====================
  els.workContextInput.addEventListener('input', markProjectDirty);
  els.stylePromptInput.addEventListener('input', markProjectDirty);

  els.addGlossBtn.addEventListener('click', () => {
    const source = els.glossSource.value.trim();
    const target = els.glossTarget.value.trim();
    const note = els.glossNote.value.trim();
    if (!source || !target || !state.project) return showToast('请填写原词与译名', 'warn');
    state.project.glossary.push({ source, target, note });
    els.glossSource.value = '';
    els.glossTarget.value = '';
    els.glossNote.value = '';
    renderGlossary(els, state);
    markProjectDirty();
  });

  els.glossaryList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-gloss-idx]');
    if (!btn || !state.project) return;
    state.project.glossary.splice(Number(btn.dataset.glossIdx), 1);
    renderGlossary(els, state);
    markProjectDirty();
  });

  els.extractGlossBtn.addEventListener('click', async () => {
    if (!state.project) return;
    els.extractGlossBtn.disabled = true;
    showToast('正在调用模型世界知识提取作品术语表…', 'info', 2500);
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
      renderGlossary(els, state);
      await saveProjectNow(true);
      showToast(`识别作品：${res.detectedWork || '已匹配'}，新增 ${added} 条术语`, 'success');
    } catch (err) {
      showToast(`术语提取失败: ${err.message}`, 'error', 4500);
    } finally {
      els.extractGlossBtn.disabled = false;
    }
  });

  // ==================== 设置弹窗 ====================
  els.testWorkerBtn.addEventListener('click', async () => {
    const url = els.workerUrlInput.value.trim() || 'http://127.0.0.1:8765';
    els.workerStatusBox.textContent = '正在检测视觉节点…';
    try {
      const info = await api(`/api/worker/health?url=${encodeURIComponent(url)}`);
      const ctd = info.models?.ctd ? '已加载' : '未下载(OpenCV兜底)';
      const lama = info.models?.lama ? `已加载 (${info.models.lamaFile})` : '未下载(Telea兜底)';
      els.workerStatusBox.textContent = `连接成功 (${info.machine}) | CTD: ${ctd} | LaMa: ${lama}`;
      els.workerDot.className = 'conn-dot is-online';
      els.workerPillText.textContent = '视觉节点在线';
      showToast('视觉节点连接成功', 'success');
    } catch (err) {
      els.workerStatusBox.textContent = `连接失败: ${err.message}`;
      els.workerDot.className = 'conn-dot is-offline';
      els.workerPillText.textContent = '节点未连接';
    }
  });

  els.saveSettingsBtn.addEventListener('click', () => {
    state.settings = {
      apiKey: els.apiKeyInput.value.trim(),
      baseUrl: els.baseUrlInput.value.trim() || 'https://api.deepseek.com',
      chatModel: els.chatModelInput.value.trim() || 'deepseek-chat',
      workerUrl: els.workerUrlInput.value.trim() || 'http://127.0.0.1:8765',
    };
    saveSettings(state.settings);
    closeAllModals();
    showToast('设置已保存到本地浏览器', 'success');
    probeWorkerQuietly();
  });

  // ==================== 画布 Pointer Events ====================
  let spaceDown = false;
  let panState = null;

  els.mainCanvas.addEventListener('pointerdown', (e) => {
    if (e.button === 1 || (e.button === 0 && spaceDown)) return;
    const page = currentPage();
    if (!page || !state.rawImg) return;
    els.mainCanvas.setPointerCapture(e.pointerId);
    const pt = getCanvasPoint(e);

    if (state.tool === 'clone') {
      if (e.altKey || state.clonePicking || !state.cloneSource) {
        state.cloneSource = { x: pt.px, y: pt.py };
        state.clonePicking = false;
        updateToolOptionsBar(els, state);
        renderCanvas();
        showToast(`图章取样点已设在 (${Math.round(pt.px)}, ${Math.round(pt.py)})`, 'info', 2000);
        return;
      }
      pushHistory('paint');
      state.drag = {
        type: 'clone',
        offsetX: state.cloneSource.x - pt.px,
        offsetY: state.cloneSource.y - pt.py,
      };
      stampClone(pt.px, pt.py, state.drag.offsetX, state.drag.offsetY);
      return;
    }

    if (state.tool === 'brush' || state.tool === 'eraser' || state.tool === 'erase_auto') {
      pushHistory(state.tool === 'erase_auto' ? 'auto' : 'paint');
      state.drag = { type: state.tool, lastX: pt.px, lastY: pt.py };
      strokeLayer(state.tool, pt.px, pt.py, pt.px, pt.py);
      return;
    }

    if (state.tool === 'draw') {
      pushHistory('boxes');
      const id = `b_${Date.now().toString(36)}`;
      const newBox = {
        id,
        order: page.boxes.length + 1,
        x: pt.nx,
        y: pt.ny,
        w: 0.01,
        h: 0.01,
        originalText: '',
        translatedText: '',
        status: 'pending',
        preset: 'dialogue',
        writingMode: 'vertical',
        fontSize: 22,
        strokeWidth: 3,
        rotation: 0,
      };
      page.boxes.push(newBox);
      state.selectedBoxId = id;
      state.drag = { type: 'draw', box: newBox, startX: pt.nx, startY: pt.ny };
      renderCanvas();
      return;
    }

    // select 模式：先检测当前选中框的 8 个缩放控点
    const sel = selectedBox();
    if (sel) {
      const hnd = hitTestHandle(pt.cx, pt.cy, sel, els.mainCanvas.width, els.mainCanvas.height);
      if (hnd) {
        pushHistory('boxes');
        state.drag = {
          type: 'resize',
          dir: hnd.dir,
          box: sel,
          orig: { x: sel.x, y: sel.y, w: sel.w, h: sel.h },
          startNx: pt.nx,
          startNy: pt.ny,
        };
        return;
      }
    }

    const boxes = page.boxes || [];
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i];
      if (pt.nx >= b.x && pt.nx <= b.x + b.w && pt.ny >= b.y && pt.ny <= b.y + b.h) {
        pushHistory('boxes');
        selectBoxById(b.id, true);
        state.drag = { type: 'move', box: b, offsetX: pt.nx - b.x, offsetY: pt.ny - b.y, moved: false };
        return;
      }
    }
    state.selectedBoxId = null;
    renderCanvas();
    renderBoxList(els, state, page);
  });

  els.mainCanvas.addEventListener('pointermove', (e) => {
    const pt = getCanvasPoint(e);
    state.cursorCanvasPos = { cx: pt.cx, cy: pt.cy };

    if (!state.drag) {
      if (['brush', 'eraser', 'erase_auto', 'clone'].includes(state.tool)) {
        renderCanvas();
        return;
      }
      if (state.tool === 'select') {
        const sel = selectedBox();
        if (sel) {
          const hnd = hitTestHandle(pt.cx, pt.cy, sel, els.mainCanvas.width, els.mainCanvas.height);
          if (hnd) {
            updateCanvasCursor(hnd.cursor);
            return;
          }
        }
        const boxes = currentPage()?.boxes || [];
        let hoverId = null;
        for (let i = boxes.length - 1; i >= 0; i--) {
          const b = boxes[i];
          if (pt.nx >= b.x && pt.nx <= b.x + b.w && pt.ny >= b.y && pt.ny <= b.y + b.h) {
            hoverId = b.id;
            break;
          }
        }
        updateCanvasCursor(hoverId ? 'move' : 'default');
        if (hoverId !== state.hoveredBoxId) {
          state.hoveredBoxId = hoverId;
          renderCanvas();
        }
      }
      return;
    }

    const d = state.drag;
    if (d.type === 'clone') {
      stampClone(pt.px, pt.py, d.offsetX, d.offsetY);
    } else if (d.type === 'brush' || d.type === 'eraser' || d.type === 'erase_auto') {
      strokeLayer(d.type, d.lastX, d.lastY, pt.px, pt.py);
      d.lastX = pt.px;
      d.lastY = pt.py;
    } else if (d.type === 'move') {
      d.moved = true;
      d.box.x = Math.max(0, Math.min(1 - d.box.w, pt.nx - d.offsetX));
      d.box.y = Math.max(0, Math.min(1 - d.box.h, pt.ny - d.offsetY));
      renderCanvas();
    } else if (d.type === 'resize') {
      const dx = pt.nx - d.startNx;
      const dy = pt.ny - d.startNy;
      const minSize = 0.015;
      let { x, y, w, h } = d.orig;
      if (d.dir.includes('e')) w = Math.max(minSize, Math.min(1 - x, w + dx));
      if (d.dir.includes('s')) h = Math.max(minSize, Math.min(1 - y, h + dy));
      if (d.dir.includes('w')) {
        const nx = Math.max(0, Math.min(x + w - minSize, x + dx));
        w = x + w - nx;
        x = nx;
      }
      if (d.dir.includes('n')) {
        const ny = Math.max(0, Math.min(y + h - minSize, y + dy));
        h = y + h - ny;
        y = ny;
      }
      d.box.x = x;
      d.box.y = y;
      d.box.w = w;
      d.box.h = h;
      renderCanvas();
    } else if (d.type === 'draw') {
      d.box.x = Math.min(d.startX, pt.nx);
      d.box.y = Math.min(d.startY, pt.ny);
      d.box.w = Math.max(0.01, Math.abs(pt.nx - d.startX));
      d.box.h = Math.max(0.01, Math.abs(pt.ny - d.startY));
      const realW = d.box.w * state.rawImg.naturalWidth;
      const realH = d.box.h * state.rawImg.naturalHeight;
      d.box.writingMode = realH >= realW * 0.85 ? 'vertical' : 'horizontal';
      renderCanvas();
    }
  });

  els.mainCanvas.addEventListener('pointerleave', () => {
    if (state.cursorCanvasPos) {
      state.cursorCanvasPos = null;
      if (['brush', 'eraser', 'erase_auto', 'clone'].includes(state.tool)) renderCanvas();
    }
  });

  els.mainCanvas.addEventListener('pointerup', async () => {
    if (!state.drag) return;
    const finished = state.drag;
    state.drag = null;
    if (finished.type === 'draw') {
      syncBoxesUI();
      markProjectDirty();
    } else if (finished.type === 'resize' || (finished.type === 'move' && finished.moved)) {
      markProjectDirty();
    }
    if (['brush', 'eraser', 'erase_auto', 'clone'].includes(finished.type)) {
      updateSaveBadge(els, 'dirty');
      scheduleAutoSave();
    }
  });

  // 滚轮缩放（以指针位置为中心）+ 空格/中键平移
  els.canvasViewport.addEventListener(
    'wheel',
    (e) => {
      if (!state.rawImg || (!e.ctrlKey && !e.metaKey)) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.12 : -0.12;
      setZoom(state.zoom + delta, e.clientX, e.clientY);
    },
    { passive: false }
  );

  els.canvasViewport.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button === 1 || (e.button === 0 && spaceDown)) {
        e.preventDefault();
        panState = {
          x: e.clientX,
          y: e.clientY,
          scrollLeft: els.canvasViewport.scrollLeft,
          scrollTop: els.canvasViewport.scrollTop,
        };
        els.canvasViewport.classList.add('panning');
      }
    },
    true
  );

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

  // ==================== 全局快捷键 ====================
  window.addEventListener('keydown', (e) => {
    const inInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
    const key = e.key.toLowerCase();

    if ((e.ctrlKey || e.metaKey) && key === 's') {
      e.preventDefault();
      saveProjectNow(false);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && key === '0') {
      e.preventDefault();
      fitZoom();
      renderCanvas();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !inInput && key === 'z') {
      e.preventDefault();
      const entry = e.shiftKey ? history.popRedo(captureSnapshot) : history.popUndo(captureSnapshot);
      if (entry) applyHistoryEntry(entry);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !inInput && key === 'y') {
      e.preventDefault();
      const entry = history.popRedo(captureSnapshot);
      if (entry) applyHistoryEntry(entry);
      return;
    }

    if (e.key === 'Escape') {
      const anyOpen = Array.from(document.querySelectorAll('.modal-backdrop')).some((m) => !m.classList.contains('hidden'));
      if (anyOpen) {
        closeAllModals();
        return;
      }
      if (!inInput) {
        state.selectedBoxId = null;
        renderCanvas();
        renderBoxList(els, state, currentPage());
      }
      return;
    }

    if (inInput) return;

    if (e.code === 'Space') {
      spaceDown = true;
      els.canvasViewport.classList.add('panning');
      e.preventDefault();
      return;
    }

    if (e.key === '\\') {
      setCompare(true);
      return;
    }

    if (e.key === '?' || (e.shiftKey && e.key === '/')) {
      openModal('shortcutsModal');
      return;
    }

    const toolShortcuts = { v: 'select', r: 'draw', b: 'brush', s: 'clone', e: 'eraser', a: 'erase_auto' };
    if (!e.ctrlKey && !e.metaKey && !e.altKey && toolShortcuts[key]) {
      setTool(toolShortcuts[key]);
      return;
    }

    if (e.key === '[' || e.key === ']') {
      const next = Math.max(6, Math.min(80, state.brushSize + (e.key === ']' ? 4 : -4)));
      state.brushSize = next;
      els.brushSizeInput.value = String(next);
      els.brushSizeVal.textContent = String(next);
      renderCanvas();
      return;
    }

    if (e.key === 'Tab') {
      const boxes = currentPage()?.boxes || [];
      if (!boxes.length) return;
      e.preventDefault();
      const curIdx = boxes.findIndex((b) => b.id === state.selectedBoxId);
      const nextIdx = e.shiftKey
        ? (curIdx <= 0 ? boxes.length - 1 : curIdx - 1)
        : (curIdx + 1) % boxes.length;
      selectBoxById(boxes[nextIdx].id, true);
      return;
    }

    if ((e.key === 'Delete' || e.key === 'Backspace') && state.selectedBoxId) {
      const page = currentPage();
      if (!page) return;
      pushHistory('boxes');
      page.boxes = page.boxes.filter((b) => b.id !== state.selectedBoxId);
      page.boxes.forEach((b, i) => { b.order = i + 1; });
      state.selectedBoxId = null;
      renderCanvas();
      syncBoxesUI();
      markProjectDirty();
      return;
    }

    if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      stepPage(e.key === 'ArrowRight' ? 1 : -1);
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      spaceDown = false;
      if (!panState) els.canvasViewport.classList.remove('panning');
    }
    if (e.key === '\\') {
      setCompare(false);
    }
  });
}

init().catch((err) => showToast(`初始化失败: ${err.message}`, 'error', 5000));
