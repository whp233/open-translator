const SETTINGS_KEY = 'open_translator_settings_v2';

const PRESETS = {
  dialogue: { font: '"Microsoft YaHei", "PingFang SC", sans-serif', weight: '600', fill: '#111111', stroke: '#ffffff', strokeWidth: 3 },
  thought: { font: '"SimSun", "Songti SC", "Noto Serif CJK SC", serif', weight: '400', fill: '#222222', stroke: '#ffffff', strokeWidth: 2 },
  shout: { font: '"Microsoft YaHei", "Heiti SC", sans-serif', weight: '900', fill: '#000000', stroke: '#ffffff', strokeWidth: 5 },
  sfx: { font: '"Microsoft YaHei", "Heiti SC", sans-serif', weight: '900', fill: '#111111', stroke: '#ffffff', strokeWidth: 6 },
};

const STATUS_COLOR = { pending: '#5d6578', draft: '#b9791a', proofread: '#1f8f5f', question: '#d64545', sel: '#4351d6' };

const state = {
  projects: [],
  project: null,
  pageId: null,
  selectedBoxId: null,
  tool: 'select', // select | draw | brush | clone | eraser | erase_auto
  brushSize: 24,
  brushColor: '#ffffff',
  clonePicking: false,
  cloneSource: null, // { x, y } in original image pixels
  zoom: 1,
  layers: { auto: true, paint: true, mask: false, typeset: true, boxes: true },
  rawImg: null,
  autoCanvas: document.createElement('canvas'),
  paintCanvas: document.createElement('canvas'),
  maskCanvas: document.createElement('canvas'),
  dirtyPaint: false,
  dirtyAuto: false,
  drag: null,
  settings: loadSettings(),
};

const els = {
  projectSelect: document.getElementById('projectSelect'),
  newProjectBtn: document.getElementById('newProjectBtn'),
  imageUploadInput: document.getElementById('imageUploadInput'),
  detectWorkerBtn: document.getElementById('detectWorkerBtn'),
  collageOcrBtn: document.getElementById('collageOcrBtn'),
  inpaintWorkerBtn: document.getElementById('inpaintWorkerBtn'),
  translatePageBtn: document.getElementById('translatePageBtn'),
  exportPngBtn: document.getElementById('exportPngBtn'),
  toolGrid: document.getElementById('toolGrid'),
  pickCloneBtn: document.getElementById('pickCloneBtn'),
  brushSizeInput: document.getElementById('brushSizeInput'),
  brushSizeVal: document.getElementById('brushSizeVal'),
  brushColorInput: document.getElementById('brushColorInput'),
  autoFillBtn: document.getElementById('autoFillBtn'),
  toggleAuto: document.getElementById('toggleAuto'),
  togglePaint: document.getElementById('togglePaint'),
  toggleMask: document.getElementById('toggleMask'),
  toggleTypeset: document.getElementById('toggleTypeset'),
  toggleBoxes: document.getElementById('toggleBoxes'),
  pageCount: document.getElementById('pageCount'),
  pageList: document.getElementById('pageList'),
  statusText: document.getElementById('statusText'),
  zoomOutBtn: document.getElementById('zoomOutBtn'),
  zoomInBtn: document.getElementById('zoomInBtn'),
  zoomFitBtn: document.getElementById('zoomFitBtn'),
  zoomLabel: document.getElementById('zoomLabel'),
  canvasViewport: document.getElementById('canvasViewport'),
  emptyHint: document.getElementById('emptyHint'),
  canvasStack: document.getElementById('canvasStack'),
  mainCanvas: document.getElementById('mainCanvas'),
  boxList: document.getElementById('boxList'),
  sortBoxesBtn: document.getElementById('sortBoxesBtn'),
  autoFitFontsBtn: document.getElementById('autoFitFontsBtn'),
  saveProjectBtn: document.getElementById('saveProjectBtn'),
  resetPageBtn: document.getElementById('resetPageBtn'),
  glossSource: document.getElementById('glossSource'),
  glossTarget: document.getElementById('glossTarget'),
  glossNote: document.getElementById('glossNote'),
  addGlossBtn: document.getElementById('addGlossBtn'),
  workContextInput: document.getElementById('workContextInput'),
  extractGlossBtn: document.getElementById('extractGlossBtn'),
  stylePromptInput: document.getElementById('stylePromptInput'),
  sfxModeSelect: document.getElementById('sfxModeSelect'),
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
  runAllBtn: document.getElementById('runAllBtn'),
  pipeline: document.getElementById('pipeline'),
  boxSummary: document.getElementById('boxSummary'),
  settingsBtn: document.getElementById('settingsBtn'),
  closeSettingsBtn: document.getElementById('closeSettingsBtn'),
  settingsDialog: document.getElementById('settingsDialog'),
};

const autoCtx = state.autoCanvas.getContext('2d');
const paintCtx = state.paintCanvas.getContext('2d');
const maskCtx = state.maskCanvas.getContext('2d');

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    return {
      apiKey: saved.apiKey || '',
      baseUrl: saved.baseUrl || 'https://api.deepseek.com',
      chatModel: saved.chatModel || 'deepseek-chat',
      workerUrl: saved.workerUrl || 'http://127.0.0.1:8765',
    };
  } catch {
    return {
      apiKey: '',
      baseUrl: 'https://api.deepseek.com',
      chatModel: 'deepseek-chat',
      workerUrl: 'http://127.0.0.1:8765',
    };
  }
}

function setStatus(msg) {
  els.statusText.textContent = msg;
  els.statusText.dataset.tone = /失败|错误|不可用/.test(msg) ? 'error' : '';
  renderPipeline();
}

function currentPage() {
  if (!state.project || !state.pageId) return null;
  return state.project.pages.find((p) => p.id === state.pageId) || null;
}

/**
 * 拟声词（SFX）保持原样不译的判定。
 * box.sfxMode: 'inherit' | 'translate' | 'keep'；project.sfxMode: 'translate' | 'keep'。
 * 不译的框：不参与 AI 初翻请求、不在嵌字层绘制译文（保留原图拟声字）。
 */
function isSfxKept(box) {
  const mode = box?.sfxMode || 'inherit';
  if (mode === 'keep') return true;
  if (mode === 'translate') return false;
  return (state.project?.sfxMode || 'translate') === 'keep';
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (state.settings.apiKey) {
    headers['X-DeepSeek-Key'] = state.settings.apiKey;
  }
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

async function init() {
  els.apiKeyInput.value = state.settings.apiKey;
  els.baseUrlInput.value = state.settings.baseUrl;
  els.chatModelInput.value = state.settings.chatModel;
  els.workerUrlInput.value = state.settings.workerUrl;

  const health = await api('/api/health');
  els.envKeyHint.textContent = health.hasEnvKey
    ? '服务端 .env 已检测到 DEEPSEEK_API_KEY（此处留空即可）。'
    : '服务端未配置 .env 密钥，请在此填入 DeepSeek API Key。';
  if (!health.hasEnvKey && !state.settings.apiKey) els.settingsDialog.showModal();

  await refreshProjects();
  bindEvents();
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
    els.canvasStack.classList.add('hidden');
    els.emptyHint.classList.remove('hidden');
    els.boxList.innerHTML = '';
    els.rawOcrOutput.textContent = '（尚未导入图源）';
  }
}

function renderPageList() {
  const pages = state.project?.pages || [];
  els.pageCount.textContent = String(pages.length);
  els.pageList.innerHTML = pages
    .map((p, idx) => {
      const st = stageStatus(p);
      const dots = STAGE_KEYS.map((k) => `<i class="${st[k].done ? 'on' : ''}"></i>`).join('');
      return `<li class="page-item ${p.id === state.pageId ? 'active' : ''}" data-page-id="${p.id}" title="${escapeHtml(p.originalFilename)}">
        <b>P${idx + 1}</b><span class="name">${escapeHtml(p.originalFilename)}</span><span class="dots">${dots}</span>
      </li>`;
    })
    .join('');
  els.pageList.querySelector('.active')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  renderPipeline();
}

async function selectPage(pageId) {
  await flushDirtyLayers();
  state.pageId = pageId;
  state.selectedBoxId = null;
  state.cloneSource = null;
  renderPageList();

  const page = currentPage();
  if (!page) return;

  setStatus(`加载页面: ${page.originalFilename}...`);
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
  renderCanvas();
  renderBoxList();
  setStatus(`已加载 ${page.originalFilename} (${img.naturalWidth}×${img.naturalHeight})`);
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

function fitZoom() {
  if (!state.rawImg) return;
  const availW = Math.max(300, els.canvasViewport.clientWidth - 48);
  const availH = Math.max(300, els.canvasViewport.clientHeight - 48);
  const ratio = Math.min(availW / state.rawImg.naturalWidth, availH / state.rawImg.naturalHeight, 1);
  state.zoom = Math.max(0.2, Math.min(2.5, Number(ratio.toFixed(2))));
  els.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
}

function renderCanvas(exportMode = false) {
  if (!state.rawImg) return;
  const img = state.rawImg;
  const scale = exportMode ? 1 : state.zoom;
  const w = Math.round(img.naturalWidth * scale);
  const h = Math.round(img.naturalHeight * scale);

  const targetCanvas = exportMode ? document.createElement('canvas') : els.mainCanvas;
  targetCanvas.width = w;
  targetCanvas.height = h;
  const c = targetCanvas.getContext('2d');

  // 1. 原图层
  c.drawImage(img, 0, 0, w, h);

  // 2. AI 自动修补层 (LaMa)
  if (exportMode || state.layers.auto) {
    c.drawImage(state.autoCanvas, 0, 0, w, h);
  }

  // 3. 人工精修层 (笔刷 / 仿制图章)
  if (exportMode || state.layers.paint) {
    c.drawImage(state.paintCanvas, 0, 0, w, h);
  }

  // 4. 文字像素掩码 (仅编辑视图)
  if (!exportMode && state.layers.mask) {
    c.drawImage(state.maskCanvas, 0, 0, w, h);
  }

  const page = currentPage();
  const boxes = page?.boxes || [];

  // 5. 嵌字渲染层
  if (exportMode || state.layers.typeset) {
    for (const box of boxes) {
      if (!box.translatedText || !box.translatedText.trim()) continue;
      if (isSfxKept(box)) continue; // 拟声「不译」→ 保留原图字
      drawTypesetText(c, box, w, h, scale);
    }
  }

  // 6. 气泡框与仿制图章取样点标记（仅编辑视图）
  if (!exportMode && state.layers.boxes) {
    for (const box of boxes) {
      const bx = box.x * w;
      const by = box.y * h;
      const bw = box.w * w;
      const bh = box.h * h;
      const selected = box.id === state.selectedBoxId;

      c.save();
      const col = selected ? STATUS_COLOR.sel : (STATUS_COLOR[box.status] || STATUS_COLOR.pending);
      c.strokeStyle = col;
      c.lineWidth = selected ? 2.5 : 1.5;
      c.strokeRect(bx, by, bw, bh);

      const tag = `#${box.order}`;
      c.fillStyle = col;
      c.fillRect(bx, Math.max(0, by - 18), 28, 18);
      c.fillStyle = '#fff';
      c.font = 'bold 12px sans-serif';
      c.fillText(tag, bx + 4, Math.max(13, by - 5));

      if (selected) {
        c.fillStyle = col;
        c.fillRect(bx + bw - 8, by + bh - 8, 12, 12);
      }
      c.restore();
    }
  }

  if (!exportMode && state.tool === 'clone' && state.cloneSource) {
    const sx = state.cloneSource.x * scale;
    const sy = state.cloneSource.y * scale;
    c.save();
    c.strokeStyle = '#ff6b6b';
    c.lineWidth = 2;
    c.beginPath();
    c.arc(sx, sy, 8, 0, Math.PI * 2);
    c.moveTo(sx - 12, sy);
    c.lineTo(sx + 12, sy);
    c.moveTo(sx, sy - 12);
    c.lineTo(sx, sy + 12);
    c.stroke();
    c.restore();
  }

  return targetCanvas;
}

/**
 * 将竖排文本拆分为渲染 token，自动识别纵中横（！？ / ?! / !! / ?? / 两位数字）
 */
function tokenizeVertical(text) {
  const tokens = [];
  const regex = /(！？|!\?|!!|\?\?|\d{2})|([\s\S])/g;
  let m;
  while ((m = regex.exec(text)) !== null) {
    if (m[1]) {
      tokens.push({ text: m[1], tcy: true });
    } else {
      tokens.push({ text: m[2], tcy: false });
    }
  }
  return tokens;
}

function drawTypesetText(c, box, canvasW, canvasH, scale) {
  const bx = box.x * canvasW;
  const by = box.y * canvasH;
  const bw = box.w * canvasW;
  const bh = box.h * canvasH;
  const text = box.translatedText.trim();
  const preset = PRESETS[box.preset] || PRESETS.dialogue;
  const fontSize = Math.max(10, Math.round((box.fontSize || 22) * scale));
  const strokeW = Math.max(0, (box.strokeWidth ?? preset.strokeWidth) * scale);
  const rotation = Number(box.rotation || 0) * (Math.PI / 180);

  c.save();
  c.translate(bx + bw / 2, by + bh / 2);
  if (rotation !== 0) c.rotate(rotation);
  c.font = `${preset.weight} ${fontSize}px ${preset.font}`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.lineJoin = 'round';
  c.fillStyle = preset.fill;
  c.strokeStyle = preset.stroke;
  c.lineWidth = strokeW;

  if (box.writingMode === 'vertical') {
    const lineStep = fontSize * 1.18;
    const charStep = fontSize * 1.06;
    const maxTokensPerCol = Math.max(1, Math.floor((bh - 8) / charStep));
    const cols = [];
    for (const para of text.split(/\n/)) {
      const toks = tokenizeVertical(para);
      for (let i = 0; i < toks.length; i += maxTokensPerCol) {
        cols.push(toks.slice(i, i + maxTokensPerCol));
      }
    }
    const totalW = cols.length * lineStep;
    const startX = totalW / 2 - lineStep / 2;

    cols.forEach((col, colIdx) => {
      const x = startX - colIdx * lineStep;
      const colH = col.length * charStep;
      const startY = -colH / 2 + charStep / 2;
      col.forEach((tok, rowIdx) => {
        const y = startY + rowIdx * charStep;
        c.save();
        c.translate(x, y);
        if (tok.tcy) {
          c.font = `${preset.weight} ${Math.round(fontSize * 0.78)}px ${preset.font}`;
        } else if (/[—…「」『』（）()~～－-]/.test(tok.text)) {
          c.rotate(Math.PI / 2);
        }
        if (strokeW > 0) c.strokeText(tok.text, 0, 0);
        c.fillText(tok.text, 0, 0);
        c.restore();
      });
    });
  } else {
    const lineStep = fontSize * 1.25;
    const maxW = Math.max(fontSize, bw - 8);
    const lines = [];
    for (const para of text.split(/\n/)) {
      let cur = '';
      for (const ch of Array.from(para)) {
        if (c.measureText(cur + ch).width > maxW && cur) {
          lines.push(cur);
          cur = ch;
        } else {
          cur += ch;
        }
      }
      if (cur) lines.push(cur);
    }
    const totalH = lines.length * lineStep;
    const startY = -totalH / 2 + lineStep / 2;
    lines.forEach((line, idx) => {
      const y = startY + idx * lineStep;
      if (strokeW > 0) c.strokeText(line, 0, y);
      c.fillText(line, 0, y);
    });
  }
  c.restore();
}

/**
 * 构建干净的白底「编号气泡拼图（Contact Sheet）」：
 * - 外扩 16% 留白防止切残符号/浊点
 * - 小气泡 (< 48px) 自动 2x 放大
 * - 每块上方印清晰 `[#N]` 编号，底色纯白，彻底消灭网点干扰与复读退化
 */
function buildBubbleCollage(boxes) {
  const img = state.rawImg;
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  const headerH = 38;
  const gapY = 36;
  const sidePad = 36;

  // 单列纵排 + 无边框线，防止 DeepSeek OCR 误识别成 HTML <table>
  const crops = boxes.map((box, idx) => {
    const padX = Math.max(16, Math.round(box.w * W * 0.16));
    const padY = Math.max(16, Math.round(box.h * H * 0.16));
    const sx = Math.max(0, Math.round(box.x * W) - padX);
    const sy = Math.max(0, Math.round(box.y * H) - padY);
    const ex = Math.min(W, Math.round((box.x + box.w) * W) + padX);
    const ey = Math.min(H, Math.round((box.y + box.h) * H) + padY);
    const sw = Math.max(8, ex - sx);
    const sh = Math.max(8, ey - sy);

    let scale = 1;
    if (Math.min(sw, sh) < 64) scale = 2;
    if (Math.max(sw, sh) * scale > 520) scale = 520 / Math.max(sw, sh);

    return {
      order: box.order || idx + 1,
      id: box.id,
      sx, sy, sw, sh,
      dw: Math.round(sw * scale),
      dh: Math.round(sh * scale),
    };
  });

  const maxW = Math.max(360, ...crops.map((c) => c.dw));
  const totalW = maxW + sidePad * 2;
  const totalH = crops.reduce((sum, c) => sum + headerH + c.dh + gapY, gapY);

  const canvas = document.createElement('canvas');
  canvas.width = totalW;
  canvas.height = totalH;
  const c = canvas.getContext('2d');
  c.fillStyle = '#ffffff';
  c.fillRect(0, 0, totalW, totalH);

  let curY = gapY;
  for (const item of crops) {
    c.fillStyle = '#111111';
    c.font = 'bold 24px monospace';
    c.textBaseline = 'top';
    c.fillText(`=== BUBBLE ${item.order} ===`, sidePad, curY);
    c.drawImage(img, item.sx, item.sy, item.sw, item.sh, sidePad, curY + headerH, item.dw, item.dh);
    curY += headerH + item.dh + gapY;
  }

  return {
    dataUrl: canvas.toDataURL('image/png'),
    boxIds: crops.map((c) => c.id),
  };
}

function autoFitBoxFonts() {
  const page = currentPage();
  if (!page || !state.rawImg) return;
  const W = state.rawImg.naturalWidth;
  const H = state.rawImg.naturalHeight;
  for (const box of page.boxes || []) {
    const txt = (box.translatedText || '').trim();
    if (!txt) continue;
    const bw = box.w * W;
    const bh = box.h * H;
    const charCount = Math.max(1, txt.replace(/\s+/g, '').length);
    const areaPerChar = (bw * bh * 0.68) / charCount;
    const ideal = Math.round(Math.sqrt(areaPerChar));
    box.fontSize = Math.max(14, Math.min(48, ideal));
  }
  renderBoxList();
  renderCanvas();
  setStatus('已按各气泡面积自动估算字号');
}

function renderBoxList() {
  const page = currentPage();
  const boxes = page?.boxes || [];
  const todo = boxes.filter((b) => (b.status || 'pending') === 'pending').length;
  const ask = boxes.filter((b) => b.status === 'question').length;
  els.boxSummary.textContent = boxes.length
    ? `${boxes.length} 个气泡${todo ? ` · ${todo} 待翻` : ''}${ask ? ` · ${ask} 存疑` : ''}`
    : '';
  renderPipeline();
  if (boxes.length === 0) {
    els.boxList.innerHTML = '<div class="empty">本页还没有气泡。点顶部「处理本页」自动切框，或按 R 在画布上手动画框。</div>';
    return;
  }
  const opt = (v, cur, label) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${label}</option>`;
  els.boxList.innerHTML = boxes
    .map((b) => {
      const st = b.status || 'pending';
      return `<div class="box-card ${b.id === state.selectedBoxId ? 'active' : ''}" data-box-id="${b.id}" data-status="${st}">
        <div class="box-head">
          <span class="box-num">#${b.order}</span>
          <select data-field="status" aria-label="状态">${opt('pending', st, '待翻')}${opt('draft', st, '初翻')}${opt('proofread', st, '已校')}${opt('question', st, '存疑')}</select>
          <select data-field="preset" aria-label="字体样式" title="字体样式预设">${['dialogue:对话', 'thought:独白', 'shout:爆发', 'sfx:拟声'].map((s) => opt(s.split(':')[0], b.preset || 'dialogue', s.split(':')[1])).join('')}</select>
          <button class="btn-del" data-action="delete" title="删除该框 (Delete)">删除</button>
        </div>
        <textarea class="src" rows="2" data-field="originalText" placeholder="日文原文">${escapeHtml(b.originalText || '')}</textarea>
        <textarea class="dst" rows="3" data-field="translatedText" placeholder="中文译文（竖排自动处理 ！？ 纵中横）">${escapeHtml(b.translatedText || '')}</textarea>
        <details class="adv"><summary>排版</summary>
          <div class="adv-grid">
            <label>方向<select data-field="writingMode">${opt('vertical', b.writingMode, '竖排')}${opt('horizontal', b.writingMode, '横排')}</select></label>
            <label>拟声词<select data-field="sfxMode">${opt('inherit', b.sfxMode || 'inherit', '跟随工程')}${opt('translate', b.sfxMode, '翻译')}${opt('keep', b.sfxMode, '不译')}</select></label>
            <label>字号<input type="number" min="10" max="72" value="${b.fontSize || 22}" data-field="fontSize" /></label>
            <label>描边<input type="number" min="0" max="12" value="${b.strokeWidth ?? 3}" data-field="strokeWidth" /></label>
            <label>旋转 °<input type="number" min="-45" max="45" value="${b.rotation || 0}" data-field="rotation" /></label>
          </div>
        </details>
      </div>`;
    })
    .join('');
}

function renderGlossary() {
  const list = state.project?.glossary || [];
  els.glossaryList.innerHTML = list
    .map(
      (g, idx) => `<li class="glossary-item">
        <span><strong>${escapeHtml(g.source)}</strong> → ${escapeHtml(g.target)}${g.note ? ` <small style="color:var(--muted)">(${escapeHtml(g.note)})</small>` : ''}</span>
        <button class="btn-del" data-gloss-idx="${idx}">删</button>
      </li>`
    )
    .join('');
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

async function saveProjectNow() {
  if (!state.project) return;
  state.project.workContext = els.workContextInput.value.trim();
  state.project.stylePrompt = els.stylePromptInput.value;
  await flushDirtyLayers();
  await api(`/api/projects/${state.project.id}`, {
    method: 'PUT',
    body: JSON.stringify(state.project),
  });
  setSaveState('saved');
  setStatus('工程与双修补层已保存');
}

function autoFillWhiteBubbles() {
  const page = currentPage();
  if (!page || !state.rawImg) return;
  const W = state.rawImg.naturalWidth;
  const H = state.rawImg.naturalHeight;
  const off = document.createElement('canvas');
  off.width = W;
  off.height = H;
  const octx = off.getContext('2d');
  octx.drawImage(state.rawImg, 0, 0);

  let count = 0;
  for (const box of page.boxes || []) {
    const x = Math.max(0, Math.round(box.x * W));
    const y = Math.max(0, Math.round(box.y * H));
    const w = Math.min(W - x, Math.round(box.w * W));
    const h = Math.min(H - y, Math.round(box.h * H));
    if (w < 4 || h < 4) continue;
    const sample = octx.getImageData(x, y, w, h).data;
    const rs = [], gs = [], bs = [];
    for (let px = 0; px < w; px += 2) {
      for (const py of [0, h - 1]) {
        const i = (py * w + px) * 4;
        rs.push(sample[i]); gs.push(sample[i + 1]); bs.push(sample[i + 2]);
      }
    }
    const med = (arr) => arr.sort((a, b) => a - b)[Math.floor(arr.length / 2)] ?? 255;
    paintCtx.fillStyle = `rgb(${med(rs)}, ${med(gs)}, ${med(bs)})`;
    paintCtx.fillRect(x, y, w, h);
    count++;
  }
  state.dirtyPaint = true;
  renderCanvas();
  setStatus(`已快捷填涂 ${count} 个气泡（复杂网点推荐用「3. 本地修图 (LaMa)」或仿制图章）`);
}

function getCanvasPoint(e) {
  const rect = els.mainCanvas.getBoundingClientRect();
  const cx = (e.clientX - rect.left) * (els.mainCanvas.width / rect.width);
  const cy = (e.clientY - rect.top) * (els.mainCanvas.height / rect.height);
  return {
    nx: cx / els.mainCanvas.width,
    ny: cy / els.mainCanvas.height,
    px: (cx / els.mainCanvas.width) * state.paintCanvas.width,
    py: (cy / els.mainCanvas.height) * state.paintCanvas.height,
  };
}

function bindEvents() {
  els.projectSelect.addEventListener('change', () => loadProject(els.projectSelect.value));
  els.newProjectBtn.addEventListener('click', async () => {
    const name = prompt('输入新漫画工程名称：', `漫画工程 ${new Date().toLocaleDateString()}`);
    if (!name) return;
    const { project } = await api('/api/projects', { method: 'POST', body: JSON.stringify({ name }) });
    await refreshProjects(project.id);
  });

  els.imageUploadInput.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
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
    e.target.value = '';
    renderPageList();
    if (lastPageId) await selectPage(lastPageId);
  });

  els.pageList.addEventListener('click', (e) => {
    const item = e.target.closest('[data-page-id]');
    if (item) selectPage(item.dataset.pageId);
  });

  els.toolGrid.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tool]');
    if (!btn) return;
    state.tool = btn.dataset.tool;
    state.clonePicking = false;
    els.toolGrid.querySelectorAll('.tool-btn').forEach((b) => b.classList.toggle('active', b === btn));
    if (state.tool === 'clone') {
      setStatus('仿制图章：按住 Alt+点击（或点左侧「设定取样点」）吸取周边网点，再涂抹修补');
    }
    renderCanvas();
  });

  els.pickCloneBtn.addEventListener('click', () => {
    state.tool = 'clone';
    state.clonePicking = true;
    els.toolGrid.querySelectorAll('.tool-btn').forEach((b) => b.classList.toggle('active', b.dataset.tool === 'clone'));
    setStatus('请在画布的干净网点/背景处点击一下作为取样点');
  });

  els.brushSizeInput.addEventListener('input', () => {
    state.brushSize = Number(els.brushSizeInput.value);
    els.brushSizeVal.textContent = String(state.brushSize);
  });
  els.brushColorInput.addEventListener('input', () => { state.brushColor = els.brushColorInput.value; });

  els.toggleAuto.addEventListener('change', () => { state.layers.auto = els.toggleAuto.checked; renderCanvas(); });
  els.togglePaint.addEventListener('change', () => { state.layers.paint = els.togglePaint.checked; renderCanvas(); });
  els.toggleMask.addEventListener('change', () => { state.layers.mask = els.toggleMask.checked; renderCanvas(); });
  els.toggleTypeset.addEventListener('change', () => { state.layers.typeset = els.toggleTypeset.checked; renderCanvas(); });
  els.toggleBoxes.addEventListener('change', () => { state.layers.boxes = els.toggleBoxes.checked; renderCanvas(); });

  els.zoomInBtn.addEventListener('click', () => { state.zoom = Math.min(2.5, Number((state.zoom + 0.15).toFixed(2))); els.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`; renderCanvas(); });
  els.zoomOutBtn.addEventListener('click', () => { state.zoom = Math.max(0.2, Number((state.zoom - 0.15).toFixed(2))); els.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`; renderCanvas(); });
  els.zoomFitBtn.addEventListener('click', () => { fitZoom(); renderCanvas(); });

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('active', p.id === `tab-${btn.dataset.tab}`));
    });
  });

  // 1. 手机 Termux CTD 切框 + 像素掩码
  els.detectWorkerBtn.addEventListener('click', async () => {
    const page = currentPage();
    if (!page) return setStatus('请先导入并选中一页漫画');
    els.detectWorkerBtn.disabled = true;
    setStatus('正在调用视觉节点检测气泡与像素文字掩码...');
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
      renderPageList();
      renderCanvas();
      renderBoxList();
      setStatus(`切框完成 (${res.engine}, ${res.elapsedMs}ms)：检测到 ${page.boxes.length} 个气泡`);
    } catch (err) {
      setStatus(`本地切框失败: ${err.message}`);
    } finally {
      els.detectWorkerBtn.disabled = false;
    }
  });

  // 2. 编号气泡拼图 OCR（根治整页退化与复读）
  els.collageOcrBtn.addEventListener('click', async () => {
    const page = currentPage();
    if (!page || !page.boxes.length) return setStatus('请先用「1. 本地切框」或「手动画框」框出气泡');
    els.collageOcrBtn.disabled = true;
    setStatus('正在逐泡裁切并调用云端 OCR（一个气泡一次请求，杜绝跨泡串扰）...');
    try {
      // 优先逐泡 OCR：归属零歧义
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
        let filled = 0;
        for (const b of page.boxes) if (b.originalText && b.originalText.trim()) filled++;
        page.ocrRawText = res.page?.ocrRawText || '';
        els.rawOcrOutput.textContent = page.ocrRawText || '（空返回）';
        renderBoxList();
        await saveProjectNow();
        setStatus(`逐泡 OCR 完成：${res.filled}/${res.total} 个气泡有原文（未识别的框多为图案误检，可直接删框）`);
        return;
      } catch (bubbleErr) {
        // 视觉节点不在线时回退拼图模式
        setStatus(`逐泡 OCR 不可用（${bubbleErr.message}），回退拼图模式...`);
      }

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
      renderBoxList();
      await saveProjectNow();
      setStatus(`拼图 OCR 完成：已回填 ${filled}/${page.boxes.length} 个气泡原文`);
    } catch (err) {
      setStatus(`OCR 失败: ${err.message}`);
    } finally {
      els.collageOcrBtn.disabled = false;
    }
  });

  // 3. 手机分级局部 LaMa 修图（写入独立的 AI 修补层）
  els.inpaintWorkerBtn.addEventListener('click', async () => {
    const page = currentPage();
    if (!page) return setStatus('请先导入并选中一页漫画');
    els.inpaintWorkerBtn.disabled = true;
    setStatus('正在调用视觉节点执行分级修图（纯白填涂 + 复杂背景局部 LaMa）...');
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
      renderCanvas();
      const s = res.stats || {};
      setStatus(`本地修图完成 (${s.elapsedMs || 0}ms)：纯色无损 ${s.solidFilled || 0}，LaMa ${s.lamaInpainted || 0}，兜底 ${s.fallbackInpainted || 0}`);
    } catch (err) {
      setStatus(`本地修图失败: ${err.message}`);
    } finally {
      els.inpaintWorkerBtn.disabled = false;
    }
  });

  // 4. 整页带术语表 AI 初翻
  els.translatePageBtn.addEventListener('click', async () => {
    const page = currentPage();
    if (!page || !page.boxes.length) return setStatus('当前页没有可翻译的气泡框');
    els.translatePageBtn.disabled = true;
    setStatus('正在结合上下文与术语表进行 AI 初翻...');
    try {
      // 拟声「不译」的框不进入初翻请求（工程级默认 + 逐框覆盖）
      const translatable = page.boxes.filter((b) => !isSfxKept(b) && (b.originalText || '').trim());
      if (!translatable.length) return setStatus('本页没有可翻译的气泡（均为拟声「不译」或原文为空）');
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
      renderBoxList();
      renderCanvas();
      await saveProjectNow();
      setStatus(`整页初翻完成，共更新 ${res.translations.length} 条台词`);
    } catch (err) {
      setStatus(`初翻失败: ${err.message}`);
    } finally {
      els.translatePageBtn.disabled = false;
    }
  });

  // 5. 导出成品 PNG
  els.exportPngBtn.addEventListener('click', () => {
    const page = currentPage();
    if (!page || !state.rawImg) return;
    const outCanvas = renderCanvas(true);
    const link = document.createElement('a');
    link.download = `translated_${page.originalFilename.replace(/\.[^.]+$/, '')}.png`;
    link.href = outCanvas.toDataURL('image/png');
    link.click();
    setStatus('已按原图分辨率导出成品 PNG');
  });

  // 兜底整页云端 OCR
  els.fullPageOcrBtn.addEventListener('click', async () => {
    const page = currentPage();
    if (!page) return setStatus('请先导入并选中一页漫画');
    els.fullPageOcrBtn.disabled = true;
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
      page.boxes = res.boxes;
      page.ocrRawText = res.rawText;
      els.rawOcrOutput.textContent = res.rawText || '（空返回）';
      renderPageList();
      renderCanvas();
      renderBoxList();
      setStatus(`整页 OCR 完成：识别到 ${res.boxes.length} 个框`);
    } catch (err) {
      setStatus(`整页 OCR 失败: ${err.message}`);
    } finally {
      els.fullPageOcrBtn.disabled = false;
    }
  });

  // 测试视觉节点连通性
  els.testWorkerBtn.addEventListener('click', async () => {
    const url = els.workerUrlInput.value.trim() || 'http://127.0.0.1:8765';
    els.workerStatusBox.textContent = '正在检测视觉节点...';
    try {
      const info = await api(`/api/worker/health?url=${encodeURIComponent(url)}`);
      const ctd = info.models?.ctd ? '已加载' : '未下载(OpenCV兜底)';
      const lama = info.models?.lama ? `已加载 (${info.models.lamaFile})` : '未下载(Telea兜底)';
      els.workerStatusBox.textContent = `连接成功 (${info.machine}) | CTD: ${ctd} | LaMa: ${lama}`;
    } catch (err) {
      els.workerStatusBox.textContent = `连接失败: ${err.message}`;
    }
  });

  els.autoFillBtn.addEventListener('click', autoFillWhiteBubbles);
  els.autoFitFontsBtn.addEventListener('click', autoFitBoxFonts);
  els.saveProjectBtn.addEventListener('click', saveProjectNow);

  // 拟声翻译：工程级默认
  els.sfxModeSelect.addEventListener('change', () => {
    if (!state.project) return;
    state.project.sfxMode = els.sfxModeSelect.value;
    renderCanvas();
  });

  // 重置本页：撤回本页全部工作（清空切框/译文/修补层），恢复到刚上传状态
  els.resetPageBtn.addEventListener('click', async () => {
    const page = currentPage();
    if (!page) return setStatus('请先导入并选中一页漫画');
    const idx = state.project.pages.findIndex((p) => p.id === page.id) + 1;
    const ok = confirm(
      `确定重置 P${idx}（${page.originalFilename}）吗？\n\n` +
      '将清空本页的切框、译文与全部修补层，恢复到刚上传的原始状态。\n' +
      '原图保留；被清除的图层文件会归档到工程 .trash/ 目录，可手工找回。'
    );
    if (!ok) return;
    els.resetPageBtn.disabled = true;
    setStatus('正在重置本页...');
    try {
      const { archived } = await api(
        `/api/projects/${state.project.id}/pages/${page.id}/reset`,
        { method: 'POST', body: '{}' }
      );
      // 丢弃内存中的笔刷/AI 修补层脏状态，避免 flushDirtyLayers 把旧图层写回刚重置的页
      state.dirtyPaint = false;
      state.dirtyAuto = false;
      await loadProject(state.project.id);
      await selectPage(page.id);
      const note = archived.length ? `，已归档 ${archived.length} 个图层` : '';
      setStatus(`P${idx} 已重置为原始状态${note}`);
    } catch (err) {
      setStatus(`重置失败: ${err.message}`);
    } finally {
      els.resetPageBtn.disabled = false;
    }
  });

  els.sortBoxesBtn.addEventListener('click', () => {
    const page = currentPage();
    if (!page) return;
    page.boxes.sort((a, b) => {
      const bandA = Math.floor((a.y + a.h * 0.35) / 0.22);
      const bandB = Math.floor((b.y + b.h * 0.35) / 0.22);
      if (bandA !== bandB) return bandA - bandB;
      return (b.x + b.w) - (a.x + a.w);
    });
    page.boxes.forEach((b, i) => { b.order = i + 1; });
    renderCanvas();
    renderBoxList();
  });

  els.boxList.addEventListener('click', (e) => {
    const card = e.target.closest('[data-box-id]');
    if (!card) return;
    const boxId = card.dataset.boxId;
    if (e.target.dataset.action === 'delete') {
      const page = currentPage();
      page.boxes = page.boxes.filter((b) => b.id !== boxId);
      page.boxes.forEach((b, i) => { b.order = i + 1; });
      if (state.selectedBoxId === boxId) state.selectedBoxId = null;
      renderCanvas();
      renderBoxList();
      renderPageList();
      return;
    }
    if (state.selectedBoxId !== boxId) {
      state.selectedBoxId = boxId;
      renderCanvas();
      els.boxList.querySelectorAll('.box-card').forEach((c) => c.classList.toggle('active', c.dataset.boxId === boxId));
    }
  });

  els.boxList.addEventListener('input', (e) => {
    const card = e.target.closest('[data-box-id]');
    const field = e.target.dataset.field;
    if (!card || !field) return;
    const box = currentPage()?.boxes.find((b) => b.id === card.dataset.boxId);
    if (!box) return;
    box[field] = e.target.type === 'number' ? Number(e.target.value) : e.target.value;
    if (field === 'preset' && PRESETS[box.preset]) {
      box.strokeWidth = PRESETS[box.preset].strokeWidth;
      renderBoxList();
    }
    renderCanvas();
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
    renderGlossary();
  });

  els.glossaryList.addEventListener('click', (e) => {
    const idx = e.target.dataset.glossIdx;
    if (idx === undefined || !state.project) return;
    state.project.glossary.splice(Number(idx), 1);
    renderGlossary();
  });

  els.saveSettingsBtn.addEventListener('click', () => {
    state.settings = {
      apiKey: els.apiKeyInput.value.trim(),
      baseUrl: els.baseUrlInput.value.trim() || 'https://api.deepseek.com',
      chatModel: els.chatModelInput.value.trim() || 'deepseek-chat',
      workerUrl: els.workerUrlInput.value.trim() || 'http://127.0.0.1:8765',
    };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
    setStatus('设置已保存到本地浏览器');
  });

  // 画布 Pointer Events（原生支持鼠标 + 10 点触控 + 仿制图章 + 双层橡皮）
  els.mainCanvas.addEventListener('pointerdown', (e) => {
    const page = currentPage();
    if (!page || !state.rawImg) return;
    els.mainCanvas.setPointerCapture(e.pointerId);
    const pt = getCanvasPoint(e);

    if (state.tool === 'clone') {
      if (e.altKey || state.clonePicking || !state.cloneSource) {
        state.cloneSource = { x: pt.px, y: pt.py };
        state.clonePicking = false;
        setStatus(`图章取样点已设在 (${Math.round(pt.px)}, ${Math.round(pt.py)})，现在可直接涂抹复制网点`);
        renderCanvas();
        return;
      }
      state.drag = {
        type: 'clone',
        offsetX: state.cloneSource.x - pt.px,
        offsetY: state.cloneSource.y - pt.py,
      };
      stampClone(pt.px, pt.py, state.drag.offsetX, state.drag.offsetY);
      return;
    }

    if (state.tool === 'brush' || state.tool === 'eraser' || state.tool === 'erase_auto') {
      state.drag = { type: state.tool, lastX: pt.px, lastY: pt.py };
      strokeLayer(state.tool, pt.px, pt.py, pt.px, pt.py);
      return;
    }

    if (state.tool === 'draw') {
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

    const boxes = page.boxes || [];
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i];
      if (b.id === state.selectedBoxId && Math.abs(pt.nx - (b.x + b.w)) < 0.03 && Math.abs(pt.ny - (b.y + b.h)) < 0.03) {
        state.drag = { type: 'resize', box: b };
        return;
      }
      if (pt.nx >= b.x && pt.nx <= b.x + b.w && pt.ny >= b.y && pt.ny <= b.y + b.h) {
        state.selectedBoxId = b.id;
        state.drag = { type: 'move', box: b, offsetX: pt.nx - b.x, offsetY: pt.ny - b.y };
        renderCanvas();
        renderBoxList();
        const cardEl = els.boxList.querySelector(`[data-box-id="${b.id}"]`);
        if (cardEl) cardEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        return;
      }
    }
    state.selectedBoxId = null;
    renderCanvas();
    renderBoxList();
  });

  els.mainCanvas.addEventListener('pointermove', (e) => {
    if (!state.drag) return;
    const pt = getCanvasPoint(e);
    const d = state.drag;

    if (d.type === 'clone') {
      stampClone(pt.px, pt.py, d.offsetX, d.offsetY);
    } else if (d.type === 'brush' || d.type === 'eraser' || d.type === 'erase_auto') {
      strokeLayer(d.type, d.lastX, d.lastY, pt.px, pt.py);
      d.lastX = pt.px;
      d.lastY = pt.py;
    } else if (d.type === 'move') {
      d.box.x = Math.max(0, Math.min(1 - d.box.w, pt.nx - d.offsetX));
      d.box.y = Math.max(0, Math.min(1 - d.box.h, pt.ny - d.offsetY));
      renderCanvas();
    } else if (d.type === 'resize') {
      d.box.w = Math.max(0.02, Math.min(1 - d.box.x, pt.nx - d.box.x));
      d.box.h = Math.max(0.02, Math.min(1 - d.box.y, pt.ny - d.box.y));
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

  els.mainCanvas.addEventListener('pointerup', async () => {
    if (!state.drag) return;
    const finished = state.drag;
    state.drag = null;
    if (finished.type === 'draw') {
      renderBoxList();
      renderPageList();
    }
    if (['brush', 'eraser', 'erase_auto', 'clone'].includes(finished.type)) {
      await flushDirtyLayers();
    }
  });

  // AI 按作品背景自动提取术语表
  els.extractGlossBtn.addEventListener('click', async () => {
    if (!state.project) return;
    els.extractGlossBtn.disabled = true;
    setStatus('正在调用模型世界知识识别作品并提取官方术语表...');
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
      await saveProjectNow();
      setStatus(`识别作品：${res.detectedWork || '已匹配'}，新增 ${added} 条官方术语`);
    } catch (err) {
      setStatus(`术语提取失败: ${err.message}`);
    } finally {
      els.extractGlossBtn.disabled = false;
    }
  });

  // 滚轮缩放（Ctrl+滚轮）+ 空格/中键拖动画布平移
  let spaceDown = false;
  let panState = null;

  els.canvasViewport.addEventListener('wheel', (e) => {
    if (!state.rawImg || !e.ctrlKey) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.12 : -0.12;
    state.zoom = Math.max(0.2, Math.min(2.5, Number((state.zoom + delta).toFixed(2))));
    els.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
    renderCanvas();
  }, { passive: false });

  els.canvasViewport.addEventListener('pointerdown', (e) => {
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

  window.addEventListener('keydown', (e) => {
    const inInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
    if (e.code === 'Space' && !inInput) {
      spaceDown = true;
      els.canvasViewport.classList.add('panning');
      e.preventDefault();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveProjectNow();
      return;
    }
    if (inInput) return;
    if (e.key === 'Escape') {
      state.selectedBoxId = null;
      renderCanvas();
      renderBoxList();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && state.selectedBoxId) {
      const page = currentPage();
      if (!page) return;
      page.boxes = page.boxes.filter((b) => b.id !== state.selectedBoxId);
      page.boxes.forEach((b, i) => { b.order = i + 1; });
      state.selectedBoxId = null;
      renderCanvas();
      renderBoxList();
      renderPageList();
    } else if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      const pages = state.project?.pages || [];
      const idx = pages.findIndex((p) => p.id === state.pageId);
      const next = idx + (e.key === 'ArrowRight' ? 1 : -1);
      if (next >= 0 && next < pages.length) selectPage(pages[next].id);
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      spaceDown = false;
      if (!panState) els.canvasViewport.classList.remove('panning');
    }
  });
}

function stampClone(tx, ty, offsetX, offsetY) {
  const r = state.brushSize / 2;
  const sx = tx + offsetX;
  const sy = ty + offsetY;
  paintCtx.save();
  paintCtx.beginPath();
  paintCtx.arc(tx, ty, r, 0, Math.PI * 2);
  paintCtx.clip();
  paintCtx.drawImage(
    state.rawImg,
    sx - r, sy - r, r * 2, r * 2,
    tx - r, ty - r, r * 2, r * 2
  );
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

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('文件读取失败'));
    reader.readAsDataURL(file);
  });
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ---------- v0.3 界面层：流程状态 / 自动保存 / 工具联动 / 快捷键 / 拖拽导入 ---------- */
const STAGE_KEYS = ['detect', 'ocr', 'inpaint', 'translate'];
const inInput = () => ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);

function stageStatus(page) {
  const boxes = page?.boxes || [];
  const filled = boxes.filter((b) => (b.originalText || '').trim()).length;
  const need = boxes.filter((b) => !isSfxKept(b) && (b.originalText || '').trim());
  const translated = need.filter((b) => (b.translatedText || '').trim()).length;
  return {
    detect: { done: boxes.length > 0, meta: boxes.length ? `${boxes.length} 框` : '' },
    ocr: { done: filled > 0, meta: boxes.length ? `${filled}/${boxes.length}` : '' },
    inpaint: { done: !!page?.autoInpaintFile, meta: page?.autoInpaintFile ? '已修' : '' },
    translate: { done: need.length > 0 && translated === need.length, meta: need.length ? `${translated}/${need.length}` : '' },
  };
}

let pipelineSig = '';
let runningAll = false;
function renderPipeline(force = false) {
  const page = currentPage();
  const st = stageStatus(page);
  const lis = STAGE_KEYS.map((k) => els.pipeline.querySelector(`[data-stage="${k}"]`));
  const busy = lis.map((li) => li.querySelector('button').disabled);
  const sig = JSON.stringify([page?.id, st, busy, runningAll]);
  if (!force && sig === pipelineSig) return;
  pipelineSig = sig;
  const next = STAGE_KEYS.find((k) => !st[k].done);
  els.pipeline.classList.toggle('no-page', !page);
  lis.forEach((li, i) => {
    const k = STAGE_KEYS[i];
    li.classList.toggle('done', st[k].done);
    li.classList.toggle('next', !!page && k === next);
    li.classList.toggle('running', busy[i]);
    li.querySelector('small').textContent = st[k].meta;
  });
  const all = !!page && !next;
  els.runAllBtn.disabled = !page || all || runningAll || busy.some(Boolean);
  els.runAllBtn.textContent = all ? '本页已完成' : next && next !== 'detect' ? '继续处理' : '处理本页';
}
const stageObserver = new MutationObserver(() => renderPipeline());
STAGE_KEYS.forEach((k) => stageObserver.observe(els.pipeline.querySelector(`[data-stage="${k}"] button`), { attributes: true, attributeFilter: ['disabled'] }));

els.runAllBtn.addEventListener('click', async () => {
  const page = currentPage();
  if (!page || runningAll) return;
  const btns = { detect: els.detectWorkerBtn, ocr: els.collageOcrBtn, inpaint: els.inpaintWorkerBtn, translate: els.translatePageBtn };
  runningAll = true;
  renderPipeline(true);
  try {
    for (const k of STAGE_KEYS) {
      if (state.pageId !== page.id) break;
      if (stageStatus(currentPage())[k].done) continue;
      btns[k].click();
      await new Promise((r) => setTimeout(r, 80));
      while (btns[k].disabled) await new Promise((r) => setTimeout(r, 200));
      if (state.pageId !== page.id || !stageStatus(currentPage())[k].done) break;
    }
  } finally {
    runningAll = false;
    renderPipeline(true);
  }
});

// 重新切框会覆盖已有气泡与译文，先确认
els.detectWorkerBtn.addEventListener('click', (e) => {
  const boxes = currentPage()?.boxes || [];
  if (boxes.some((b) => (b.translatedText || '').trim()) && !confirm('重新切框会覆盖本页已有的气泡和译文，继续吗？')) {
    e.stopImmediatePropagation();
  }
});

/* 保存状态 + 自动保存 */
let dirty = false;
let editVer = 0;
let saveTimer = null;
function setSaveState(s) {
  els.saveProjectBtn.dataset.state = s;
  els.saveProjectBtn.querySelector('.label').textContent = { saved: '已保存', dirty: '未保存', saving: '保存中…', error: '保存失败，点此重试' }[s];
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
      await saveProjectNow();
      if (v === editVer) dirty = false;
      else setSaveState('dirty');
    } catch {
      setSaveState('error');
    }
  }, 1200);
}
window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

els.boxList.addEventListener('input', (e) => {
  const card = e.target.closest('[data-box-id]');
  if (card && e.target.dataset.field === 'status') card.dataset.status = e.target.value;
  setTimeout(() => renderPipeline(), 0);
  markDirty();
});
els.boxList.addEventListener('click', (e) => { if (e.target.dataset.action === 'delete') markDirty(); });
[els.addGlossBtn, els.sortBoxesBtn, els.autoFitFontsBtn].forEach((b) => b.addEventListener('click', markDirty));
els.glossaryList.addEventListener('click', markDirty);
[els.workContextInput, els.stylePromptInput].forEach((i) => i.addEventListener('input', markDirty));
els.sfxModeSelect.addEventListener('change', markDirty);
els.mainCanvas.addEventListener('pointerup', () => { if (['move', 'resize', 'draw'].includes(state.drag?.type)) markDirty(); });
window.addEventListener('keydown', (e) => {
  if ((e.key === 'Delete' || e.key === 'Backspace') && state.selectedBoxId && !inInput()) markDirty();
});

/* 工具联动：选项条只显示当前工具相关的设置 */
function syncToolUI() {
  document.body.dataset.tool = state.tool;
  els.toolGrid.querySelectorAll('.tool-btn').forEach((b) =>
    b.classList.toggle('active', b.dataset.tool === state.tool || (b.dataset.tool === 'eraser' && state.tool === 'erase_auto')));
  document.querySelectorAll('[data-for]').forEach((el) => { el.hidden = !el.dataset.for.split(' ').includes(state.tool); });
  document.querySelectorAll('[data-erase]').forEach((b) => b.classList.toggle('active', b.dataset.erase === state.tool));
  els.mainCanvas.style.cursor = state.tool === 'select' ? 'default' : 'crosshair';
}
els.toolGrid.addEventListener('click', () => setTimeout(syncToolUI, 0));
els.pickCloneBtn.addEventListener('click', () => setTimeout(syncToolUI, 0));
document.querySelectorAll('[data-erase]').forEach((b) => b.addEventListener('click', () => {
  state.tool = b.dataset.erase;
  syncToolUI();
  setStatus(state.tool === 'eraser' ? '橡皮：擦除人工精修层' : '橡皮：擦除 AI 修补层，露出原图');
}));
syncToolUI();

/* 快捷键：V 选择 / R 画框 / B 笔刷 / S 图章 / E 橡皮 / [ ] 调大小 */
const TOOL_KEYS = { v: 'select', r: 'draw', b: 'brush', s: 'clone', e: 'eraser' };
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || inInput() || els.settingsDialog.open) return;
  const k = e.key.toLowerCase();
  if (TOOL_KEYS[k]) {
    if (k === 'e' && state.tool === 'erase_auto') return;
    els.toolGrid.querySelector(`[data-tool="${TOOL_KEYS[k]}"]`).click();
  } else if (k === '[' || k === ']') {
    els.brushSizeInput.value = Number(els.brushSizeInput.value) + (k === ']' ? 4 : -4);
    els.brushSizeInput.dispatchEvent(new Event('input'));
  }
});

/* 拖拽导入（按文件名自然排序） */
['dragenter', 'dragover'].forEach((t) => els.canvasViewport.addEventListener(t, (e) => {
  if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); els.canvasViewport.classList.add('dragging'); }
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

/* 设置对话框 + 弹层收起 */
els.settingsBtn.addEventListener('click', () => els.settingsDialog.showModal());
els.closeSettingsBtn.addEventListener('click', () => els.settingsDialog.close());
els.saveSettingsBtn.addEventListener('click', () => els.settingsDialog.close());
els.settingsDialog.addEventListener('click', (e) => { if (e.target === els.settingsDialog) els.settingsDialog.close(); });
document.addEventListener('click', (e) => {
  document.querySelectorAll('details.pop[open]').forEach((d) => { if (!d.contains(e.target)) d.open = false; });
});

init().catch((err) => setStatus(`初始化失败: ${err.message}`));
