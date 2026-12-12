import {
  state, currentPage, currentBox, stageStatus, STAGE_KEYS,
  saveSettingsToStorage, loadTheme, applyTheme, history, cloneBoxes, isSfxKept,
} from './js/state.js';
import { isPageComplete, projectProgress, STAGE_LABELS } from './js/progress.js';
import { defaultBatchSelection, selectRange, summarizeSelection } from './js/batch-select.js';
import {
  detectPage, ocrPage, inpaintPage, translatePage, processPage,
  runCommand,
} from './js/commands.js';
import { api, escapeHtml, loadImage, readFileAsDataUrl } from './js/api.js';
import { hydrateIcons } from './js/icons.js';
import { PRESETS, autoFitBoxFont, FONT_FAMILY_OPTIONS, normalizeFontFamily } from './js/typeset.js';
import { buildBubbleCollage } from './js/collage.js';
import { buildZipBlob, canvasToPngBytes } from './js/zip.js';
import { initCanvasEngine, autoCtx, paintCtx, maskCtx } from './js/canvas-engine.js';
import {
  showToast, showModalConfirm, showModalInput,
  renderPageList, renderBoxList, updateBoxSummary, syncTypesetInspector, renderGlossary, syncToolSelectionUI,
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
  detectWorkerBtn: document.getElementById('detectWorkerBtn'),
  collageOcrBtn: document.getElementById('collageOcrBtn'),
  inpaintWorkerBtn: document.getElementById('inpaintWorkerBtn'),
  translatePageBtn: document.getElementById('translatePageBtn'),
  runAllBtn: document.getElementById('runAllBtn'),
  runBatchAllBtn: document.getElementById('runBatchAllBtn'),
  detectParamsBtn: document.getElementById('detectParamsBtn'),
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
  sortBoxesBtn: document.getElementById('sortBoxesBtn'),
  autoFitFontsBtn: document.getElementById('autoFitFontsBtn'),
  reOcrEmptyBtn: document.getElementById('reOcrEmptyBtn'),
  resetPageBtn: document.getElementById('resetPageBtn'),
  statusFilterGroup: document.getElementById('statusFilterGroup'),
  boxList: document.getElementById('boxList'),

  typesetEmpty: document.getElementById('typesetEmpty'),
  typesetForm: document.getElementById('typesetForm'),
  tsBoxTitle: document.getElementById('tsBoxTitle'),
  tsApplyAllBtn: document.getElementById('tsApplyAllBtn'),
  tsPresetGrid: document.getElementById('tsPresetGrid'),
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
  pageCount: document.getElementById('pageCount'),
  statusText: document.getElementById('statusText'),

  jobBar: document.getElementById('jobBar'),
  jobLabel: document.getElementById('jobLabel'),
  jobFill: document.getElementById('jobFill'),
  jobFailureCount: document.getElementById('jobFailureCount'),
  jobStopBtn: document.getElementById('jobStopBtn'),
  jobReviewBtn: document.getElementById('jobReviewBtn'),
  jobCloseBtn: document.getElementById('jobCloseBtn'),
  failuresDialog: document.getElementById('failuresDialog'),
  failuresList: document.getElementById('failuresList'),

  batchSelectDialog: document.getElementById('batchSelectDialog'),
  batchPageList: document.getElementById('batchPageList'),
  batchSelectCount: document.getElementById('batchSelectCount'),
  batchSelectStartBtn: document.getElementById('batchSelectStartBtn'),

  overviewBtn: document.getElementById('overviewBtn'),
  overviewDialog: document.getElementById('overviewDialog'),
  closeOverviewBtn: document.getElementById('closeOverviewBtn'),
  emptyOverviewBtn: document.getElementById('emptyOverviewBtn'),
  ovProjectName: document.getElementById('ovProjectName'),
  ovStats: document.getElementById('ovStats'),
  ovPercent: document.getElementById('ovPercent'),
  ovBar: document.getElementById('ovBar'),
  ovStages: document.getElementById('ovStages'),
  ovWorker: document.getElementById('ovWorker'),
  ovApi: document.getElementById('ovApi'),
  ovPages: document.getElementById('ovPages'),
  ovRecent: document.getElementById('ovRecent'),

  settingsDialog: document.getElementById('settingsDialog'),
  defaultFontFamilyInput: document.getElementById('defaultFontFamilyInput'),
  defaultFontSizeCapInput: document.getElementById('defaultFontSizeCapInput'),
  closeSettingsBtn: document.getElementById('closeSettingsBtn'),
  saveSettingsBtn: document.getElementById('saveSettingsBtn'),
  apiKeyInput: document.getElementById('apiKeyInput'),
  baseUrlInput: document.getElementById('baseUrlInput'),
  chatModelInput: document.getElementById('chatModelInput'),
  fetchModelsBtn: document.getElementById('fetchModelsBtn'),
  modelSelect: document.getElementById('modelSelect'),
  workerUrlInput: document.getElementById('workerUrlInput'),
  workerTokenInput: document.getElementById('workerTokenInput'),
  inpaintWorkerUrlInput: document.getElementById('inpaintWorkerUrlInput'),
  presetLocalWorkerBtn: document.getElementById('presetLocalWorkerBtn'),
  testWorkerBtn: document.getElementById('testWorkerBtn'),
  workerStatusBox: document.getElementById('workerStatusBox'),
  pairQrBtn: document.getElementById('pairQrBtn'),
  pairQrHint: document.getElementById('pairQrHint'),
  pairQrBox: document.getElementById('pairQrBox'),
  nodeList: document.getElementById('nodeList'),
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
};

let busyStage = null; // 'detect' | 'ocr' | 'inpaint' | 'translate' | null
const stateBatch = { stop: false };

/** 批量/导出任务状态（顶栏任务条 + 失败清单） */
const job = {
  running: false,
  stopped: false,
  kind: '', // 'batch' | 'export'
  total: 0,
  current: 0,
  label: '',
  failures: [],
};

const RECENT_KEY = 'open_translator_recent_v1';

function loadRecent() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function pushRecent(label, ok, detail = '') {
  try {
    const list = loadRecent();
    list.unshift({
      label,
      ok,
      detail,
      time: new Date().toLocaleString('zh-CN', { hour12: false }),
    });
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 12)));
  } catch {
    // localStorage 不可用时静默跳过
  }
}

function renderJobBar() {
  if (!els.jobBar) return;
  const active = job.running || job.failures.length > 0 || job.stopped;
  els.jobBar.classList.toggle('hidden', !active);
  if (!active) return;
  const pct = job.total ? Math.round((job.current / job.total) * 100) : 0;
  els.jobLabel.textContent = job.running
    ? `${job.kind === 'export' ? '导出中' : '批量处理'} ${job.current}/${job.total}${job.label ? `：${job.label}` : ''}`
    : `${job.stopped ? '已停止' : '已完成'} ${job.current}/${job.total}`;
  els.jobFill.style.width = `${pct}%`;
  els.jobFailureCount.textContent = job.failures.length ? `${job.failures.length} 页失败` : '';
  els.jobStopBtn.classList.toggle('hidden', !(job.running && job.kind === 'batch'));
  els.jobReviewBtn.classList.toggle('hidden', !job.failures.length);
  els.jobCloseBtn?.classList.toggle('hidden', job.running);
}

function showFailureList() {
  if (!job.failures.length) return;
  els.failuresList.innerHTML = job.failures
    .map((f) => `<li><button class="failure-page" data-fail-page="${f.pageId}">${escapeHtml(f.filename)}</button><span>${escapeHtml(f.error)}</span></li>`)
    .join('');
  els.failuresDialog.showModal();
}

function renderOverview() {
  if (!state.project || !els.overviewDialog) return;
  const project = state.project;
  const p = projectProgress(project);
  els.ovProjectName.textContent = project.name || '未命名工程';
  els.ovStats.textContent = `${p.total} 页 · 已完成 ${p.donePages} 页 · 待处理 ${p.pendingPages} 页`;
  els.ovPercent.textContent = `${p.percent}%`;
  els.ovBar.style.width = `${p.percent}%`;
  els.ovStages.innerHTML = STAGE_KEYS.map((k) => {
    const n = p.stages[k];
    const w = p.total ? Math.round((n / p.total) * 100) : 0;
    return `<div class="ov-stage"><span>${STAGE_LABELS[k]}</span><b>${n}/${p.total}</b><i><em style="width:${w}%"></em></i></div>`;
  }).join('');
  const online = els.workerBadge.dataset.online === 'true';
  els.ovWorker.textContent = online
    ? `视觉节点：${els.workerBadge.querySelector('.label')?.textContent || '在线'}`
    : '视觉节点：离线 / 未检测（点顶栏节点徽标刷新）';
  els.ovApi.textContent = state.settings.apiKey
    ? 'DeepSeek API：浏览器已填 Key'
    : 'DeepSeek API：使用服务端 .env 或尚未配置';
  els.ovPages.innerHTML = (project.pages || []).map((pg, i) => {
    const st = stageStatus(pg);
    const done = isPageComplete(pg, project);
    const dots = STAGE_KEYS.map((k) => `<i class="${st[k].done ? 'on' : ''}"></i>`).join('');
    const thumb = `/api/projects/${project.id}/files/raw/${encodeURIComponent(pg.rawFile)}`;
    return `<button class="ov-page ${done ? 'done' : ''} ${pg.id === state.pageId ? 'active' : ''}" data-ov-page="${pg.id}" title="${escapeHtml(pg.originalFilename)}">
      <img src="${thumb}" loading="lazy" alt="P${i + 1}" />
      <span class="ov-page-no">P${i + 1}</span><span class="dots">${dots}</span>
    </button>`;
  }).join('') || '<p class="empty-pane">工程里还没有页面，导入图源后会显示在这里。</p>';
  const recent = loadRecent();
  els.ovRecent.innerHTML = recent.length
    ? recent.map((r) => `<li><span>${escapeHtml(r.label)}</span><time>${escapeHtml(r.time)}</time><em data-tone="${r.ok ? 'ok' : 'bad'}">${r.ok ? '成功' : '失败'}</em></li>`).join('')
    : '<li class="empty-pane">暂无任务记录。执行「处理本页」或批量后会记录在这里。</li>';
}

function openOverview() {
  if (!els.overviewDialog) return;
  renderOverview();
  if (!els.overviewDialog.open) els.overviewDialog.showModal();
}

function setStatus(msg) {
  els.statusText.textContent = msg;
  els.statusText.dataset.tone = /失败|错误|不可用/.test(msg) ? 'error' : '';
}

// 算力调度结果：后端会回报「这一次是谁算的、排了多久、有没有换节点」。
// 不把这段信息藏起来——用户要能一眼看出手机节点到底有没有吃到活。
function servedSuffix(res) {
  const s = res && res.servedBy;
  if (!s) return '';
  const kindText = s.kind === 'phone' ? '手机节点 ' : s.kind === 'pc' ? 'PC 本机 ' : '';
  const name = s.label && s.label !== s.url ? s.label : s.url;
  const queue = Number(res.queueMs) > 0 ? `，排队 ${res.queueMs}ms` : '';
  const moved = Array.isArray(res.failover) && res.failover.length
    ? `，已从 ${res.failover.map((x) => x.label || x.url).join('、')} 自动切换`
    : '';
  return ` ｜ 算在 ${kindText}${name}${queue}${moved}`;
}

function notifyFailover(res) {
  if (!Array.isArray(res?.failover) || !res.failover.length) return;
  const to = res.servedBy?.label || res.servedBy?.url || '备用节点';
  const first = res.failover[0] || {};
  const why = first.error ? `（${String(first.error).slice(0, 70)}）` : '';
  showToast(`主节点没跑通${why}，已自动切到 ${to} 完成`, 'info', 5000);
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

async function saveProjectNow({ silent = false } = {}) {
  if (!state.project) return;
  clearTimeout(state.saveTimer);
  state.project.workContext = els.workContextInput.value.trim();
  state.project.stylePrompt = els.stylePromptInput.value;
  await flushDirtyLayers();
  await api(`/api/projects/${state.project.id}`, {
    method: 'PUT',
    body: JSON.stringify(state.project),
  });
  state.dirtyProject = false;
  setSaveState('saved');
  if (!silent) setStatus('工程与修补层已保存');
}

function renderPipeline() {
  const page = currentPage();
  const st = stageStatus(page);
  const next = STAGE_KEYS.find((k) => !st[k].done);
  els.pipeline.classList.toggle('no-page', !page);

  const batchRunning = job.running && job.kind === 'batch';
  STAGE_KEYS.forEach((k) => {
    const li = els.pipeline.querySelector(`[data-stage="${k}"]`);
    const btn = li.querySelector('button');
    li.classList.toggle('done', st[k].done);
    li.classList.toggle('next', !!page && k === next && !busyStage);
    li.classList.toggle('running', busyStage === k);
    btn.disabled = !page || Boolean(busyStage) || batchRunning;
    li.querySelector('small').textContent = st[k].meta;
  });

  const allDone = !!page && !next;
  els.runAllBtn.classList.toggle('danger', batchRunning);
  els.runAllBtn.disabled = batchRunning ? false : (!page || allDone || Boolean(busyStage) || job.running);
  els.runAllBtn.textContent = batchRunning
    ? '停止批量'
    : job.running && job.kind === 'export'
      ? '导出中…'
      : allDone ? '本页已完成' : next && next !== 'detect' ? '继续处理' : '处理本页';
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
  const workerUrl = override?.workerUrl ?? state.settings.workerUrl;
  const workerToken = override ? (override.workerToken || '') : (state.settings.workerToken || '');
  try {
    const headers = workerToken ? { 'x-worker-token': workerToken } : undefined;
    const info = await api(`/api/worker/health?url=${encodeURIComponent(workerUrl)}`, { headers });
    const ctd = info.models?.ctd ? 'CTD' : 'OpenCV';
    const lama = info.models?.lama ? 'LaMa' : 'Telea';
    const backend = info.executionProvider || (info.onnxruntime ? 'CPUExecutionProvider' : 'OpenCV fallback');
    const runtime = info.onnxruntime ? `ORT ${info.onnxruntime}` : '无 ONNX Runtime';
    const memoryMode = info.lowMemMode ? '低内存模式' : '常规内存';
    const rtt = Number.isFinite(info.roundTripMs) ? `延迟 ${info.roundTripMs}ms` : '';
    const authHint = !info.authRequired
      ? '免密'
      : info.authOk
        ? '已配对'
        : (workerToken ? '配对码无效' : '需填写配对码');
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
  state.project = project;
  state.selectedBoxId = null;
  els.workContextInput.value = project.workContext || '';
  els.stylePromptInput.value = project.stylePrompt || '';
  els.sfxModeSelect.value = project.sfxMode || 'translate';
  renderGlossary(els);

  if (project.pages.length > 0) {
    const keepPage = project.pages.find((p) => p.id === state.pageId)?.id || project.pages[0].id;
    await selectPage(keepPage, { skipFlush: true });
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
}

async function selectPage(pageId, { skipFlush = false } = {}) {
  if (!skipFlush && (state.dirtyProject || state.dirtyPaint || state.dirtyAuto)) {
    await saveProjectNow({ silent: true }).catch(() => {});
  }
  history.clear();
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
  await canvas.loadPageImages(page);
  els.emptyHint.classList.add('hidden');
  els.canvasTransform.classList.remove('hidden');
  els.canvasHud.classList.remove('hidden');
  els.rawOcrOutput.textContent = page.ocrRawText || '（本页尚未执行 OCR）';

  renderBoxList(els);
  syncTypesetInspector(els);
  syncToolSelectionUI(els);
  renderPipeline();
  setStatus(`已加载 ${page.originalFilename} (${state.rawImg.naturalWidth}×${state.rawImg.naturalHeight})`);
}

// -------------------- 4 大流程核心动作 --------------------
async function runDetectStage(page = currentPage(), { askOverwrite = true } = {}) {
  if (!page) { showToast('请先导入并选中一页漫画', 'error'); return false; }
  if (askOverwrite && page.boxes.some((b) => (b.translatedText || '').trim())) {
    const ok = await showModalConfirm({
      title: '重新切框确认',
      message: '重新切框将替换本页现有的气泡框与译文内容（若 CTD 未检测到气泡，会自动保留原框），确定继续吗？',
      confirmText: '重新切框',
      danger: true,
    });
    if (!ok) return false;
  }

  const beforeBoxes = cloneBoxes(page.boxes);
  busyStage = 'detect';
  renderPipeline();
  setStatus('正在调用 CTD 检测气泡与文字掩码...');
  try {
    const { res, preserved } = await detectPage({
      projectId: state.project.id,
      page,
      settings: state.settings,
    });

    // 检测 0 框时服务端已把空框写入磁盘；必须立即把前端原框写回，避免刷新后丢译文
    if (preserved) {
      await saveProjectNow({ silent: true });
      showToast('CTD 未检测到气泡，已保留本页原有气泡与译文', 'info', 4500);
      setStatus('切框完成：未检测到新气泡，已保留原有框');
    }

    if (page.id === state.pageId) {
      if (!preserved) {
        history.push({ type: 'boxes', before: beforeBoxes, after: cloneBoxes(page.boxes), label: 'CTD 切框' });
      }
      maskCtx.clearRect(0, 0, state.maskCanvas.width, state.maskCanvas.height);
      await canvas.loadLayerIfExists(page.maskFile, 'mask', maskCtx);
      canvas.requestComposite();
      renderBoxList(els);
    }
    renderPageList(els);
    if (!preserved) {
      const rttText = Number.isFinite(res.roundTripMs) ? ` / 含传输 ${res.roundTripMs}ms` : '';
      notifyFailover(res);
      setStatus(`切框完成 (${res.engine}, 推理 ${res.elapsedMs || 0}ms${rttText})：检测到 ${page.boxes.length} 个气泡${servedSuffix(res)}`);
    }
    return true;
  } catch (err) {
    showToast(`切框失败: ${err.message}`, 'error');
    setStatus(`切框失败: ${err.message}`);
    return false;
  } finally {
    busyStage = null;
    renderPipeline();
  }
}

async function runOcrStage(page = currentPage(), { targetBoxIds = null } = {}) {
  if (!page || !page.boxes.length) {
    showToast('请先切框或手动画框', 'error');
    return false;
  }
  const beforeBoxes = cloneBoxes(page.boxes);
  busyStage = 'ocr';
  renderPipeline();
  setStatus(targetBoxIds ? '正在重识选中气泡...' : '正在逐泡裁切加白边并调用云端 OCR...');
  try {
    const result = await ocrPage({
      projectId: state.project.id,
      page,
      settings: state.settings,
      targetBoxIds,
      rawImg: state.rawImg,
    });

    if (page.id === state.pageId) {
      history.push({
        type: 'boxes',
        before: beforeBoxes,
        after: cloneBoxes(page.boxes),
        label: result.via === 'collage' ? '拼图 OCR' : 'OCR 识字',
      });
      els.rawOcrOutput.textContent = page.ocrRawText || '（空返回）';
      renderBoxList(els);
      syncTypesetInspector(els);
    }
    // 服务端已保存逐泡结果；拼图回退是前端回填，必须显式保存
    await saveProjectNow({ silent: true });
    renderPageList(els);

    if (result.via === 'collage') {
      setStatus(`视觉节点离线${result.fallbackReason ? `（${result.fallbackReason}）` : ''}，已回退拼图 OCR：回填 ${result.filled}/${result.total} 个气泡原文`);
    } else {
      const emptyLeft = (result.res.results || []).filter((r) => !r.text).length;
      if (emptyLeft > 0) {
        showToast(`识字完成 ${result.filled}/${result.total}（${emptyLeft} 个未检出文字，可调框后单点「重识」）`, 'info', 4500);
      }
      setStatus(`逐泡 OCR 完成：更新 ${result.filled}/${result.total} 个气泡原文`);
    }
    return true;
  } catch (err) {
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
  busyStage = 'inpaint';
  renderPipeline();
  setStatus(targetIds ? '正在对选中气泡执行局部修补...' : '正在执行分级修图（纯色无损填白 + 复杂网点局部 LaMa）...');
  try {
    const { res } = await inpaintPage({
      projectId: state.project.id,
      page,
      settings: state.settings,
      targetIds,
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
        // 只备份补丁矩形，避免在 4GB 内存机器上复制整页 ImageData
        const before = autoCtx.getImageData(bx, by, bw, bh);
        autoCtx.drawImage(patchImg, bx, by, bw, bh, bx, by, bw, bh);
        const after = autoCtx.getImageData(bx, by, bw, bh);
        history.push({ type: 'layer', layer: 'auto', rect: { x: bx, y: by, w: bw, h: bh }, before, after, label: '单框 AI 修补' });
      }
      state.dirtyAuto = true;
      canvas.requestComposite();
      markDirty();
      setStatus('选中气泡局部修补完成');
      return true;
    }

    if (page.id === state.pageId) {
      autoCtx.clearRect(0, 0, state.autoCanvas.width, state.autoCanvas.height);
      await canvas.loadLayerIfExists(page.autoInpaintFile, 'auto', autoCtx);
      state.dirtyAuto = false;
      canvas.requestComposite();
    }
    renderPageList(els);
    const s = res.stats || {};
    const rttText = Number.isFinite(res.roundTripMs) ? ` / 含传输 ${res.roundTripMs}ms` : '';
    notifyFailover(res);
    setStatus(`修图完成 (推理 ${s.elapsedMs || 0}ms${rttText})：无损填白 ${s.solidFilled || 0}，LaMa ${s.lamaInpainted || 0}，兜底 ${s.fallbackInpainted || 0}${servedSuffix(res)}`);
    return true;
  } catch (err) {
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
  if (!page || !page.boxes.length) { showToast('当前页没有气泡框', 'error'); return false; }
  const project = state.project;
  const beforeBoxes = cloneBoxes(page.boxes);
  busyStage = 'translate';
  renderPipeline();
  setStatus(targetIds ? '正在重翻选中气泡...' : '正在结合前页上下文与术语表 AI 初翻...');
  try {
    const { res, updated } = await translatePage({
      projectId: project.id,
      project,
      page,
      settings: state.settings,
      targetIds,
      prevContext: collectPrevPagesContext(page),
      glossary: project.glossary || [],
      workContext: els.workContextInput.value.trim(),
      projectName: project.name || '',
      stylePrompt: els.stylePromptInput.value || '',
    });

    // 只对本次真正翻到的气泡自动适字号，避免覆盖用户手工调过的样式
    const translatedIds = new Set((res.translations || []).map((t) => t.id));
    const imgW = page.width || state.rawImg?.naturalWidth || 0;
    const imgH = page.height || state.rawImg?.naturalHeight || 0;
    for (const box of page.boxes) {
      if (translatedIds.has(box.id)) autoFitBoxFont(box, imgW, imgH, { fontSizeCap: state.settings.typesetFontSizeCap || 40 });
    }

    if (page.id === state.pageId) {
      history.push({ type: 'boxes', before: beforeBoxes, after: cloneBoxes(page.boxes), label: 'AI 初翻' });
      renderBoxList(els);
      syncTypesetInspector(els);
      canvas.requestComposite();
    }
    await saveProjectNow({ silent: true });
    renderPageList(els);
    // 模型拒绝时不再把「无法提供翻译」写进气泡：这里如实告诉用户，并给出可操作的重试建议
    if (res.refusal && res.refusal.count > 0) {
      showToast(`模型拒绝了 ${res.refusal.count} 条（已置空并写备注）。重试一次通常能过；持续拒绝可清空「作品背景」再试。`, 'error', 7000);
      setStatus(`初翻完成，但 ${res.refusal.count} 条被模型拒绝（已置空）：可重试或清空作品背景`);
      return true;
    }
    setStatus(`初翻完成，已更新 ${updated} 条台词并自动适配字号`);
    return true;
  } catch (err) {
    showToast(`初翻失败: ${err.message}`, 'error');
    setStatus(`初翻失败: ${err.message}`);
    return false;
  } finally {
    busyStage = null;
    renderPipeline();
  }
}

async function runPagePipeline(page = currentPage()) {
  if (!page) return { ok: false, error: '没有可处理的页面' };
  const project = state.project;
  try {
    const result = await processPage({
      projectId: project.id,
      project,
      page,
      settings: state.settings,
      rawImg: state.rawImg,
      prevContext: collectPrevPagesContext(page),
      glossary: project.glossary || [],
      workContext: els.workContextInput.value.trim(),
      projectName: project.name || '',
      stylePrompt: els.stylePromptInput.value || '',
      onStage: (stage) => {
        busyStage = stage;
        renderPipeline();
        setStatus(`处理中：${STAGE_LABELS[stage] || stage}...`);
      },
      shouldStop: () => stateBatch.stop,
    });

    // 初翻后只对本次翻到的框适配字号，避免覆盖用户手工调过的样式
    const translatedIds = new Set(((result.outputs?.translate?.res?.translations) || []).map((t) => t.id));
    const imgW = page.width || state.rawImg?.naturalWidth || 0;
    const imgH = page.height || state.rawImg?.naturalHeight || 0;
    for (const box of page.boxes) {
      if (translatedIds.has(box.id)) autoFitBoxFont(box, imgW, imgH, { fontSizeCap: state.settings.typesetFontSizeCap || 40 });
    }

    await saveProjectNow({ silent: true });
    renderBoxList(els);
    renderPageList(els);
    renderPipeline();
    pushRecent(`处理 ${page.originalFilename}`, true, result.steps.map((x) => x.stage).join(' → '));
    setStatus(`本页处理完成（${result.steps.length ? result.steps.map((x) => STAGE_LABELS[x.stage] || x.stage).join(' → ') : '无需处理'}）`);
    return { ok: true, result };
  } catch (err) {
    if (stateBatch.stop) {
      // 用户主动停止不算失败
      setStatus(`已停止：${page.originalFilename}`);
      return { ok: false, error: '已停止', stopped: true };
    }
    pushRecent(`处理 ${page.originalFilename}`, false, err.message);
    showToast(`处理失败: ${err.message}`, 'error');
    setStatus(`处理失败: ${err.message}`);
    return { ok: false, error: err.message };
  } finally {
    busyStage = null;
    renderPipeline();
  }
}

/**
 * 批量处理。
 * @param {Array|null} pagesOverride 传入则只处理这些页（定向批量）；不传 = 原行为（全部未完成页）。
 */
async function runBatchAllPages(pagesOverride = null) {
  const pages = state.project?.pages || [];
  if (!pages.length || job.running) return;
  const explicit = Array.isArray(pagesOverride) && pagesOverride.length > 0;
  const pool = explicit ? pagesOverride : pages;
  // 定向模式尊重用户勾选（哪怕已完成也跑一遍，交给 runPagePipeline 自行跳过已完成阶段）；
  // 全量模式保持“只挑未完成页”的老行为。
  const pending = explicit ? pool : pool.filter((p) => !isPageComplete(p, state.project));
  if (!pending.length) {
    showToast(explicit ? '所选页面都已完成，无需处理' : '全部页面均已处理完成', 'success');
    return;
  }

  await saveProjectNow({ silent: true }).catch(() => {});
  stateBatch.stop = false;
  job.running = true;
  job.stopped = false;
  job.kind = 'batch';
  job.total = pending.length;
  job.current = 0;
  job.label = '';
  job.failures = [];
  renderJobBar();
  renderPipeline();

  let doneCount = 0;
  try {
    for (let i = 0; i < pending.length; i++) {
      if (stateBatch.stop) { job.stopped = true; break; }
      const p = pending[i];
      job.current = i + 1;
      job.label = p.originalFilename;
      renderJobBar();
      await selectPage(p.id, { skipFlush: true });
      const r = await runPagePipeline(p);
      if (r.ok) doneCount++;
      else if (!r.stopped) job.failures.push({ pageId: p.id, filename: p.originalFilename, error: r.error || '未知错误' });
      renderJobBar();
    }
  } finally {
    job.running = false;
    renderJobBar();
    renderPipeline();
  }

  const failCount = job.failures.length;
  if (job.stopped) {
    showToast(`批量已停止：完成 ${doneCount}/${pending.length}${failCount ? `，失败 ${failCount}` : ''}`, 'info', 5000);
  } else if (failCount) {
    showToast(`批量结束：完成 ${doneCount}/${pending.length}，失败 ${failCount}（任务栏可查看失败页）`, 'error', 6000);
  } else {
    showToast(`批量处理完成 ${doneCount}/${pending.length} 页`, 'success');
  }
  setStatus(`批量处理${job.stopped ? '已停止' : '结束'}：完成 ${doneCount}/${pending.length}${failCount ? `，失败 ${failCount}` : ''}`);
}

// ── 定向批量：按页勾选（只处理勾选的页） ─────────────────────────────
let batchSelected = new Set();
let batchAnchorId = null;

function renderBatchSelect() {
  const pages = state.project?.pages || [];
  if (!els.batchPageList) return;
  els.batchPageList.innerHTML = pages.map((p, i) => {
    const done = isPageComplete(p, state.project);
    const checked = batchSelected.has(p.id) ? 'checked' : '';
    return `<li data-page-id="${escapeHtml(p.id)}" data-index="${i}" class="${done ? 'is-done' : ''}">
      <input type="checkbox" ${checked} aria-label="选择第 ${i + 1} 页">
      <span class="bp-name">${i + 1}. ${escapeHtml(p.originalFilename || p.id)}</span>
      <span class="bp-meta">${done ? '已完成' : '未完成'}</span>
    </li>`;
  }).join('');
  syncBatchSelectChecks();
}

function syncBatchSelectChecks() {
  const pages = state.project?.pages || [];
  els.batchPageList?.querySelectorAll('li[data-page-id]').forEach((li) => {
    const box = li.querySelector('input[type="checkbox"]');
    if (box) box.checked = batchSelected.has(li.dataset.pageId);
  });
  const sum = summarizeSelection(pages, batchSelected, state.project);
  if (els.batchSelectCount) {
    els.batchSelectCount.textContent = `已选 ${sum.count} / ${sum.total} 页（其中未完成 ${sum.undone} 页）`;
  }
  if (els.batchSelectStartBtn) {
    els.batchSelectStartBtn.textContent = sum.count ? `开始处理所选 ${sum.count} 页` : '开始处理所选页面';
    els.batchSelectStartBtn.disabled = sum.count === 0;
  }
}

function openBatchSelect() {
  const pages = state.project?.pages || [];
  if (!pages.length) {
    showToast('还没有页面，先导入图源', 'error');
    return;
  }
  batchSelected = defaultBatchSelection(pages, state.project);
  batchAnchorId = null;
  renderBatchSelect();
  if (els.batchSelectDialog && !els.batchSelectDialog.open) els.batchSelectDialog.showModal();
}

async function exportAllPagesZip() {
  const pages = state.project?.pages || [];
  if (!pages.length) return showToast('工程里还没有页面', 'error');
  await saveProjectNow({ silent: true });
  const savedPageId = state.pageId;
  const entries = [];

  job.running = true;
  job.stopped = false;
  job.kind = 'export';
  job.total = pages.length;
  job.current = 0;
  job.label = '';
  job.failures = [];
  renderJobBar();
  renderPipeline();

  try {
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      job.current = i + 1;
      job.label = p.originalFilename;
      renderJobBar();
      setStatus(`正在打包导出 ${i + 1}/${pages.length}：${p.originalFilename}`);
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
    pushRecent(`导出 ${entries.length} 页 ZIP`, true);
    showToast(`已导出 ${entries.length} 页成品 ZIP`, 'success');
    setStatus(`批量导出完成：${entries.length} 页`);
  } catch (err) {
    pushRecent('导出 ZIP', false, err.message);
    showToast(`批量导出失败: ${err.message}`, 'error');
    setStatus(`批量导出失败: ${err.message}`);
  } finally {
    job.running = false;
    renderJobBar();
    renderPipeline();
    if (savedPageId && savedPageId !== state.pageId) {
      await selectPage(savedPageId, { skipFlush: true });
    }
  }
}

function deleteSelectedBox() {
  const page = currentPage();
  if (!page || !state.selectedBoxId) return;
  const beforeBoxes = cloneBoxes(page.boxes);
  page.boxes = page.boxes.filter((b) => b.id !== state.selectedBoxId);
  page.boxes.forEach((b, i) => { b.order = i + 1; });
  history.push({ type: 'boxes', before: beforeBoxes, after: cloneBoxes(page.boxes), label: '删除气泡' });
  state.selectedBoxId = null;
  canvas.requestComposite();
  renderBoxList(els);
  renderPageList(els);
  renderPipeline();
  syncTypesetInspector(els);
  syncToolSelectionUI(els);
  markDirty();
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
    if (chip && chip.dataset.pageId !== state.pageId) {
      selectPage(chip.dataset.pageId);
    }
  });

  // Pipeline buttons
  els.detectWorkerBtn.addEventListener('click', () => runDetectStage());
  els.collageOcrBtn.addEventListener('click', () => runOcrStage());
  els.inpaintWorkerBtn.addEventListener('click', () => runInpaintStage());
  els.translatePageBtn.addEventListener('click', () => runTranslateStage());
  els.runAllBtn.addEventListener('click', () => {
    if (job.running && job.kind === 'batch') {
      stateBatch.stop = true;
      job.stopped = true;
      renderJobBar();
      showToast('将在当前页处理完成后停止批量', 'info');
      return;
    }
    if (job.running) return;
    runPagePipeline();
  });
  els.jobStopBtn?.addEventListener('click', () => {
    stateBatch.stop = true;
    job.stopped = true;
    renderJobBar();
    showToast('将在当前页处理完成后停止批量', 'info');
  });
  els.jobReviewBtn?.addEventListener('click', showFailureList);
  els.jobCloseBtn?.addEventListener('click', () => {
    if (job.running) return;
    job.failures = [];
    job.stopped = false;
    renderJobBar();
  });
  els.failuresList?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-fail-page]');
    if (!btn) return;
    els.failuresDialog.close();
    await selectPage(btn.dataset.failPage, { skipFlush: true });
  });
  els.overviewBtn?.addEventListener('click', openOverview);
  els.emptyOverviewBtn?.addEventListener('click', openOverview);
  els.closeOverviewBtn?.addEventListener('click', () => els.overviewDialog.close());
  els.ovPages?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-ov-page]');
    if (!btn) return;
    els.overviewDialog.close();
    await selectPage(btn.dataset.ovPage, { skipFlush: true });
  });
  document.getElementById('closeFailuresBtn')?.addEventListener('click', () => els.failuresDialog.close());
  els.runBatchAllBtn.addEventListener('click', () => {
    document.getElementById('batchPop').open = false;
    runBatchAllPages();
  });
  document.getElementById('runBatchSelectBtn')?.addEventListener('click', () => {
    document.getElementById('batchPop').open = false;
    openBatchSelect();
  });
  document.getElementById('batchSelectCloseBtn')?.addEventListener('click', () => els.batchSelectDialog?.close());
  document.getElementById('batchSelectAllBtn')?.addEventListener('click', () => {
    batchSelected = new Set((state.project?.pages || []).map((p) => p.id));
    syncBatchSelectChecks();
  });
  document.getElementById('batchSelectNoneBtn')?.addEventListener('click', () => {
    batchSelected = new Set();
    syncBatchSelectChecks();
  });
  document.getElementById('batchSelectPendingBtn')?.addEventListener('click', () => {
    batchSelected = defaultBatchSelection(state.project?.pages || [], state.project);
    syncBatchSelectChecks();
  });
  els.batchPageList?.addEventListener('click', (e) => {
    const li = e.target.closest('li[data-page-id]');
    if (!li) return;
    e.preventDefault();
    const pages = state.project?.pages || [];
    const idx = Number(li.dataset.index);
    const id = li.dataset.pageId;
    if (e.shiftKey && batchAnchorId) {
      const anchorIdx = pages.findIndex((p) => p.id === batchAnchorId);
      batchSelected = selectRange(pages, batchSelected, anchorIdx < 0 ? idx : anchorIdx, idx, !batchSelected.has(id));
    } else if (batchSelected.has(id)) {
      batchSelected.delete(id);
      batchAnchorId = id;
    } else {
      batchSelected.add(id);
      batchAnchorId = id;
    }
    syncBatchSelectChecks();
  });
  els.batchSelectStartBtn?.addEventListener('click', async () => {
    const pages = state.project?.pages || [];
    const chosen = pages.filter((p) => batchSelected.has(p.id));
    if (!chosen.length) {
      showToast('先勾选至少一页', 'error');
      return;
    }
    els.batchSelectDialog?.close();
    await runBatchAllPages(chosen);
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
    if (state.selectedBoxId) runOcrStage(currentPage(), { targetBoxIds: [state.selectedBoxId] });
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
    for (const box of page.boxes) autoFitBoxFont(box, state.rawImg.naturalWidth, state.rawImg.naturalHeight, { fontSizeCap: state.settings.typesetFontSizeCap || 40 });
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
      showToast(`P${idx} 已重置${archived.length ? `，已归档 ${archived.length} 个图层` : ''}`, 'success');
    } catch (err) {
      showToast(`重置失败: ${err.message}`, 'error');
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
    if (action === 'reocr') {
      runOcrStage(currentPage(), { targetBoxIds: [boxId] });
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
    if (field === 'status') {
      card.dataset.status = box.status;
      canvas.requestOverlay();
    } else if (field === 'translatedText') {
      if (box.status === 'pending' && box.translatedText.trim()) {
        box.status = 'draft';
        card.dataset.status = 'draft';
        const sel = card.querySelector('select[data-field="status"]');
        if (sel) sel.value = 'draft';
      }
      canvas.requestComposite();
    }
    updateBoxSummary(els);
    renderPipeline();
    markDirty();
  });

  // Ctrl+Enter in translation textarea -> Proofread & Jump to Next Bubble
  els.boxList.addEventListener('keydown', (e) => {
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
    // 只测试当前输入，不覆盖已保存设置；否则用户关掉弹窗后刷新会「莫名其妙」丢失/生效
    const workerUrl = els.workerUrlInput.value.trim() || 'http://127.0.0.1:8765';
    const workerToken = els.workerTokenInput.value.trim();
    els.workerStatusBox.textContent = '正在检测视觉节点（仅测试，不保存）...';
    const info = await refreshWorkerHealth(false, { workerUrl, workerToken });
    if (info) {
      els.workerStatusBox.textContent += ' ｜ 测试结果仅在当前会话显示，点「保存设置」才会持久化。';
    }
  });

  // ── 手机节点 · 扫码一键协同 ─────────────────────────────────────────
  let pairPollTimer = null;
  let pairCountdownTimer = null;
  let firstNodesPoll = true;
  let lastNodes = [];
  const knownNodeIds = new Set();

  // 实测耗时（p50）：调度器把每次推理写进 projects/<id>/metrics.jsonl 并回填评分，
  // 这里读同一份数据，让"手机到底快不快"有数字而不是感觉。
  let nodeStats = {};
  async function refreshNodeStats() {
    const merged = {};
    for (const task of ['detect', 'inpaint']) {
      try {
        const plan = await api(`/api/worker/plan?task=${task}`);
        for (const row of plan.plan || []) {
          merged[row.url] = merged[row.url] || {};
          merged[row.url][task] = row.stats ? { p50: row.stats.p50, runs: row.stats.runs, fail: row.stats.fail } : null;
        }
      } catch {
        // 老服务端没有这个接口时静默降级
      }
    }
    nodeStats = merged;
  }

  function statsText(url) {
    const s = nodeStats[url];
    if (!s) return '';
    const parts = [];
    for (const [task, label] of [['detect', '切框'], ['inpaint', '修图']]) {
      const row = s[task];
      if (row && row.p50) parts.push(`${label} p50 ${row.p50}ms`);
      else if (row && row.fail) parts.push(`${label} 失败${row.fail}次`);
    }
    return parts.length ? `实测 ${parts.join(' / ')}` : '实测 还没跑过';
  }

  async function refreshPhoneNodes() {
    try {
      const data = await api('/api/nodes');
      lastNodes = data.nodes || [];
      await refreshNodeStats();
      for (const n of lastNodes) {
        if (knownNodeIds.has(n.id)) continue;
        if (firstNodesPoll) { knownNodeIds.add(n.id); continue; }
        knownNodeIds.add(n.id);
        showToast(`手机节点已配对：${n.device}${n.online ? '' : '（尚未在线）'}`, 'success');
      }
      firstNodesPoll = false;
    } catch {
      lastNodes = [];
    }
    renderNodeList();
  }

  function renderNodeList() {
    if (!lastNodes.length) {
      els.nodeList.innerHTML = '<p class="node-empty">暂无已配对手机节点。点「生成配对二维码」，用手机 App 扫码即可加入。</p>';
      return;
    }
    els.nodeList.innerHTML = lastNodes.map((n) => {
      const canDetect = n.online && (n.caps || []).includes('detect');
      const dot = !n.online ? 'off' : (n.authOk === false ? 'warn' : 'ok');
      const stateText = !n.online
        ? '离线（手机 App 未运行或换了网络，重新扫码即可）'
        : (n.authOk === false ? '在线 · 配对码不符' : `在线 · ${n.roundTripMs}ms`);
      const models = n.models ? `CTD ${n.models.ctd ? '✓' : '✗'} · LaMa ${n.models.lama ? '✓' : '✗'}` : '';
      const caps = (n.caps || []).join(' / ') || 'health';
      return `
      <div class="node-card" data-id="${escapeHtml(n.id)}">
        <div class="node-line1">
          <span class="node-dot ${dot}"></span>
          <strong>${escapeHtml(n.device)}</strong>
          <span class="node-addr">${escapeHtml(n.workerUrl)}</span>
          ${n.version ? `<span class="node-ver">v${escapeHtml(n.version)}</span>` : ''}
          <span class="node-state">${escapeHtml(stateText)}</span>
        </div>
        <div class="node-line2">
          <span>${models ? models + ' · ' : ''}能力: ${escapeHtml(caps)}${statsText(n.workerUrl) ? ' · ' + escapeHtml(statsText(n.workerUrl)) : ''}${models && n.models && n.models.ctd && !canDetect ? ' · 模型已就绪，等待 App 启动推理服务' : ''}</span>
          <span class="node-actions">
            <button type="button" class="use-node-btn" ${canDetect ? '' : 'disabled'} title="${canDetect ? '把该节点填入主节点地址（还需点「保存设置」生效）' : 'App 升级到 M2（CTD 切框推理）后开放一键切换'}">设为主节点</button>
            <button type="button" class="remove-node-btn ghost">移除</button>
          </span>
        </div>
      </div>`;
    }).join('');
  }

  els.nodeList.addEventListener('click', async (e) => {
    const card = e.target.closest('.node-card');
    if (!card) return;
    const node = lastNodes.find((n) => n.id === card.dataset.id);
    if (!node) return;
    if (e.target.classList.contains('use-node-btn') && !e.target.disabled) {
      els.workerUrlInput.value = node.workerUrl;
      els.workerTokenInput.value = node.token || '';
      // 修图默认跟随主节点；若用户之前单独填过 PC 修图节点，这里一并切到手机，
      // 避免「设为主节点」后切框走手机、修图仍留在 PC 的假分流。
      if ((node.caps || []).includes('inpaint')) els.inpaintWorkerUrlInput.value = node.workerUrl;
      await refreshWorkerHealth(false, { workerUrl: node.workerUrl, workerToken: node.token || '' });
      showToast('已填入手机节点地址与配对码；点「保存设置」后生效。', 'success');
    }
    if (e.target.classList.contains('remove-node-btn')) {
      try {
        await api(`/api/nodes/${encodeURIComponent(node.id)}`, { method: 'DELETE' });
        knownNodeIds.delete(node.id);
        await refreshPhoneNodes();
        showToast(`已移除节点：${node.device}`, 'success');
      } catch (err) {
        showToast(`移除失败: ${err.message}`, 'error');
      }
    }
  });

  els.pairQrBtn.addEventListener('click', async () => {
    els.pairQrBtn.disabled = true;
    const prevLabel = els.pairQrBtn.textContent;
    els.pairQrBtn.textContent = '生成中…';
    try {
      const offer = await api('/api/pair/offer');
      if (offer.hint) showToast(offer.hint, 'error');
      els.pairQrBox.innerHTML = offer.qrSvg;
      els.pairQrBox.classList.remove('hidden');
      clearInterval(pairCountdownTimer);
      const tick = () => {
        const left = Math.max(0, offer.expiresAt - Date.now());
        if (left <= 0) {
          clearInterval(pairCountdownTimer);
          els.pairQrHint.textContent = '二维码已过期，请重新生成';
          return;
        }
        els.pairQrHint.textContent = `${Math.ceil(left / 60000)} 分钟内有效 · 手机 App「OT 计算节点」→ 扫码连接电脑`;
      };
      tick();
      pairCountdownTimer = setInterval(tick, 5000);
    } catch (err) {
      showToast(`生成配对二维码失败: ${err.message}`, 'error');
    } finally {
      els.pairQrBtn.disabled = false;
      els.pairQrBtn.textContent = prevLabel;
    }
  });

  const startNodePolling = () => {
    refreshPhoneNodes();
    if (!pairPollTimer) pairPollTimer = setInterval(refreshPhoneNodes, 4000);
  };
  const stopNodePolling = () => {
    clearInterval(pairPollTimer);
    pairPollTimer = null;
    clearInterval(pairCountdownTimer);
    pairCountdownTimer = null;
  };
  els.settingsDialog.addEventListener('close', stopNodePolling);

  const openSettings = () => {
    els.apiKeyInput.value = state.settings.apiKey || '';
    els.baseUrlInput.value = state.settings.baseUrl || 'https://api.deepseek.com';
    els.chatModelInput.value = state.settings.chatModel || 'deepseek-chat';
    els.workerUrlInput.value = state.settings.workerUrl || 'http://127.0.0.1:8765';
    els.inpaintWorkerUrlInput.value = state.settings.inpaintWorkerUrl || '';
    els.workerTokenInput.value = state.settings.workerToken || '';
    els.defaultFontFamilyInput.value = normalizeFontFamily(state.settings.typesetFontFamily);
    els.defaultFontSizeCapInput.value = String(state.settings.typesetFontSizeCap || 40);
    els.settingsDialog.showModal();
    startNodePolling();
  };
  els.settingsBtn.addEventListener('click', openSettings);

  // Tabs 键盘导航（←/→/Home/End）
  const tabNav = document.querySelector('.tabs');
  tabNav?.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const tabs = [...tabNav.querySelectorAll('.tab-btn')];
    const i = tabs.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    const next = e.key === 'ArrowLeft'
      ? (i - 1 + tabs.length) % tabs.length
      : e.key === 'ArrowRight'
        ? (i + 1) % tabs.length
        : e.key === 'Home' ? 0 : tabs.length - 1;
    tabs[next].focus();
    switchTab(tabs[next].dataset.tab);
  });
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
      workerToken: els.workerTokenInput.value.trim(),
      typesetFontFamily: normalizeFontFamily(els.defaultFontFamilyInput.value),
      typesetFontSizeCap: Math.min(96, Math.max(18, Number(els.defaultFontSizeCapInput.value) || 40)),
    };
    saveSettingsToStorage(state.settings);
    els.settingsDialog.close();
    refreshWorkerHealth(true);
    showToast('设置已保存到本地浏览器', 'success');
  });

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
  const TOOL_KEYS = { v: 'select', h: 'hand', r: 'draw', b: 'brush', s: 'clone', e: 'eraser' };
  const inInput = () => ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
  const anyDialogOpen = () => els.settingsDialog.open || els.detectParamsDialog.open || els.helpDialog.open || document.getElementById('modalDialog').open;

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveProjectNow();
      return;
    }
    if (anyDialogOpen()) return;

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
  els.workerTokenInput.value = state.settings.workerToken || '';

  const health = await api('/api/health');
  els.envKeyHint.textContent = health.hasEnvKey
    ? '服务端 .env 已检测到 DEEPSEEK_API_KEY（此处可留空）。'
    : '服务端未配置 .env 密钥，请在此填入 DeepSeek API Key。';

  bindEvents();
  window.OT = {
    version: '0.3.0-review',
    commands: { detect: detectPage, ocr: ocrPage, repair: inpaintPage, translate: translatePage, processPage },
    run: (name, params = {}) => runCommand(name, {
      settings: state.settings,
      projectId: state.project?.id,
      project: state.project,
      page: params.page || currentPage(),
      ...params,
    }),
    state,
  };
  renderJobBar();
  await Promise.all([refreshProjects(), refreshWorkerHealth(true)]);
  if (!health.hasEnvKey && !state.settings.apiKey) els.settingsDialog.showModal();
}

init().catch((err) => {
  setStatus(`初始化失败: ${err.message}`);
  showToast(`初始化失败: ${err.message}`, 'error');
});
