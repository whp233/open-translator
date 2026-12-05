const SETTINGS_KEY = 'open_translator_settings_v1';

const state = {
  projects: [],
  project: null,
  pageId: null,
  selectedBoxId: null,
  tool: 'select', // select | draw | brush | eraser
  brushSize: 24,
  brushColor: '#ffffff',
  zoom: 1,
  layers: { paint: true, typeset: true, boxes: true },
  rawImg: null,
  paintCanvas: document.createElement('canvas'),
  dirtyPaint: false,
  drag: null,
  settings: loadSettings(),
};

const els = {
  projectSelect: document.getElementById('projectSelect'),
  newProjectBtn: document.getElementById('newProjectBtn'),
  imageUploadInput: document.getElementById('imageUploadInput'),
  runOcrBtn: document.getElementById('runOcrBtn'),
  autoFillBtn: document.getElementById('autoFillBtn'),
  translatePageBtn: document.getElementById('translatePageBtn'),
  exportPngBtn: document.getElementById('exportPngBtn'),
  toolGrid: document.getElementById('toolGrid'),
  brushSizeInput: document.getElementById('brushSizeInput'),
  brushSizeVal: document.getElementById('brushSizeVal'),
  brushColorInput: document.getElementById('brushColorInput'),
  togglePaint: document.getElementById('togglePaint'),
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
  saveProjectBtn: document.getElementById('saveProjectBtn'),
  glossSource: document.getElementById('glossSource'),
  glossTarget: document.getElementById('glossTarget'),
  glossNote: document.getElementById('glossNote'),
  addGlossBtn: document.getElementById('addGlossBtn'),
  stylePromptInput: document.getElementById('stylePromptInput'),
  glossaryList: document.getElementById('glossaryList'),
  apiKeyInput: document.getElementById('apiKeyInput'),
  baseUrlInput: document.getElementById('baseUrlInput'),
  ocrPurposeSelect: document.getElementById('ocrPurposeSelect'),
  chatModelInput: document.getElementById('chatModelInput'),
  saveSettingsBtn: document.getElementById('saveSettingsBtn'),
  envKeyHint: document.getElementById('envKeyHint'),
  rawOcrOutput: document.getElementById('rawOcrOutput'),
};

const ctx = els.mainCanvas.getContext('2d');
const paintCtx = state.paintCanvas.getContext('2d');

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    return {
      apiKey: saved.apiKey || '',
      baseUrl: saved.baseUrl || 'https://api.deepseek.com',
      purpose: saved.purpose || 'rich_layout_recognition',
      chatModel: saved.chatModel || 'deepseek-chat',
    };
  } catch {
    return { apiKey: '', baseUrl: 'https://api.deepseek.com', purpose: 'rich_layout_recognition', chatModel: 'deepseek-chat' };
  }
}

function setStatus(msg) {
  els.statusText.textContent = msg;
}

function currentPage() {
  if (!state.project || !state.pageId) return null;
  return state.project.pages.find((p) => p.id === state.pageId) || null;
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
  els.ocrPurposeSelect.value = state.settings.purpose;
  els.chatModelInput.value = state.settings.chatModel;

  const health = await api('/api/health');
  els.envKeyHint.textContent = health.hasEnvKey
    ? '服务端 .env 已检测到 DEEPSEEK_API_KEY（此处留空即可直接使用）。'
    : '服务端未配置 .env 密钥，请在此填入你的 DeepSeek API Key。';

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
  els.stylePromptInput.value = project.stylePrompt || '';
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
      const active = p.id === state.pageId ? 'active' : '';
      return `<li class="page-item ${active}" data-page-id="${p.id}">
        <span>P${idx + 1} · ${escapeHtml(p.originalFilename)}</span>
        <span class="page-badge">${(p.boxes || []).length}框</span>
      </li>`;
    })
    .join('');
}

async function selectPage(pageId) {
  if (state.dirtyPaint) {
    await flushPaintLayer();
  }
  state.pageId = pageId;
  state.selectedBoxId = null;
  renderPageList();

  const page = currentPage();
  if (!page) return;

  setStatus(`加载页面: ${page.originalFilename}...`);
  const rawUrl = `/api/projects/${state.project.id}/files/raw/${encodeURIComponent(page.rawFile)}?t=${Date.now()}`;
  const img = await loadImage(rawUrl);
  state.rawImg = img;

  state.paintCanvas.width = img.naturalWidth;
  state.paintCanvas.height = img.naturalHeight;
  paintCtx.clearRect(0, 0, state.paintCanvas.width, state.paintCanvas.height);

  if (page.paintFile) {
    try {
      const pUrl = `/api/projects/${state.project.id}/files/paint/${encodeURIComponent(page.paintFile)}?t=${Date.now()}`;
      const pImg = await loadImage(pUrl);
      paintCtx.drawImage(pImg, 0, 0);
    } catch {
      // 忽略尚未生成的修补层
    }
  }

  els.emptyHint.classList.add('hidden');
  els.canvasStack.classList.remove('hidden');
  els.rawOcrOutput.textContent = page.ocrRawText || '（本页尚未执行 OCR）';

  fitZoom();
  renderCanvas();
  renderBoxList();
  setStatus(`已加载 ${page.originalFilename} (${img.naturalWidth}×${img.naturalHeight})`);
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

  // 2. 涂白修补层
  if (exportMode || state.layers.paint) {
    c.drawImage(state.paintCanvas, 0, 0, w, h);
  }

  const page = currentPage();
  const boxes = page?.boxes || [];

  // 3. 嵌字渲染层
  if (exportMode || state.layers.typeset) {
    for (const box of boxes) {
      if (!box.translatedText || !box.translatedText.trim()) continue;
      drawTypesetText(c, box, w, h, scale);
    }
  }

  // 4. 气泡框与编号（仅编辑视图）
  if (!exportMode && state.layers.boxes) {
    for (const box of boxes) {
      const bx = box.x * w;
      const by = box.y * h;
      const bw = box.w * w;
      const bh = box.h * h;
      const selected = box.id === state.selectedBoxId;

      c.save();
      c.strokeStyle = selected ? '#f5b041' : '#4ecdc4';
      c.lineWidth = selected ? 2.5 : 1.5;
      c.strokeRect(bx, by, bw, bh);

      // 编号徽章
      const tag = `#${box.order}`;
      c.fillStyle = selected ? '#f5b041' : '#22201e';
      c.fillRect(bx, Math.max(0, by - 18), 28, 18);
      c.fillStyle = selected ? '#181716' : '#4ecdc4';
      c.font = 'bold 12px sans-serif';
      c.fillText(tag, bx + 4, Math.max(13, by - 5));

      // 右下角缩放手柄
      if (selected) {
        c.fillStyle = '#f5b041';
        c.fillRect(bx + bw - 8, by + bh - 8, 12, 12);
      }
      c.restore();
    }
  }

  return targetCanvas;
}

function drawTypesetText(c, box, canvasW, canvasH, scale) {
  const bx = box.x * canvasW;
  const by = box.y * canvasH;
  const bw = box.w * canvasW;
  const bh = box.h * canvasH;
  const text = box.translatedText.trim();
  const fontSize = Math.max(10, Math.round((box.fontSize || 22) * scale));
  const strokeW = Math.max(0, (box.strokeWidth ?? 3) * scale);

  c.save();
  c.font = `600 ${fontSize}px "Microsoft YaHei", "PingFang SC", sans-serif`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.lineJoin = 'round';
  c.fillStyle = '#111111';
  c.strokeStyle = '#ffffff';
  c.lineWidth = strokeW;

  if (box.writingMode === 'vertical') {
    const lineStep = fontSize * 1.15;
    const charStep = fontSize * 1.05;
    const maxCharsPerCol = Math.max(1, Math.floor((bh - 8) / charStep));
    const cols = [];
    for (const para of text.split(/\n/)) {
      const chars = Array.from(para);
      for (let i = 0; i < chars.length; i += maxCharsPerCol) {
        cols.push(chars.slice(i, i + maxCharsPerCol));
      }
    }
    const totalW = cols.length * lineStep;
    const startX = bx + bw / 2 + totalW / 2 - lineStep / 2;

    cols.forEach((col, colIdx) => {
      const x = startX - colIdx * lineStep;
      const colH = col.length * charStep;
      const startY = by + bh / 2 - colH / 2 + charStep / 2;
      col.forEach((ch, rowIdx) => {
        const y = startY + rowIdx * charStep;
        const rotatePunct = /[—…「」『』（）()~～]/.test(ch);
        c.save();
        c.translate(x, y);
        if (rotatePunct) c.rotate(Math.PI / 2);
        if (strokeW > 0) c.strokeText(ch, 0, 0);
        c.fillText(ch, 0, 0);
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
    const startY = by + bh / 2 - totalH / 2 + lineStep / 2;
    lines.forEach((line, idx) => {
      const x = bx + bw / 2;
      const y = startY + idx * lineStep;
      if (strokeW > 0) c.strokeText(line, x, y);
      c.fillText(line, x, y);
    });
  }
  c.restore();
}

function renderBoxList() {
  const page = currentPage();
  const boxes = page?.boxes || [];
  if (boxes.length === 0) {
    els.boxList.innerHTML = '<div class="hint-box">暂无气泡框。点击顶部「云端 OCR 识别」或用左侧「手动画框」添加。</div>';
    return;
  }

  els.boxList.innerHTML = boxes
    .map((b) => {
      const active = b.id === state.selectedBoxId ? 'active' : '';
      return `<div class="box-card ${active}" data-box-id="${b.id}">
        <div class="box-head">
          <span class="box-num">#${b.order}</span>
          <select class="status-sel" data-field="status">
            <option value="pending" ${b.status === 'pending' ? 'selected' : ''}>待翻</option>
            <option value="draft" ${b.status === 'draft' ? 'selected' : ''}>初翻</option>
            <option value="proofread" ${b.status === 'proofread' ? 'selected' : ''}>已校</option>
            <option value="question" ${b.status === 'question' ? 'selected' : ''}>存疑</option>
          </select>
          <button class="btn-del" data-action="delete" title="删除该框">删除</button>
        </div>
        <textarea data-field="originalText" placeholder="日文原文">${escapeHtml(b.originalText || '')}</textarea>
        <textarea data-field="translatedText" placeholder="中文译文（实时嵌字预览）">${escapeHtml(b.translatedText || '')}</textarea>
        <div class="box-controls">
          <select data-field="writingMode">
            <option value="vertical" ${b.writingMode === 'vertical' ? 'selected' : ''}>竖排</option>
            <option value="horizontal" ${b.writingMode === 'horizontal' ? 'selected' : ''}>横排</option>
          </select>
          <label>字号 <input type="number" min="10" max="72" value="${b.fontSize || 22}" data-field="fontSize" style="width:54px;" /></label>
          <label>描边 <input type="number" min="0" max="12" value="${b.strokeWidth ?? 3}" data-field="strokeWidth" style="width:46px;" /></label>
        </div>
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

async function saveProjectNow() {
  if (!state.project) return;
  state.project.stylePrompt = els.stylePromptInput.value;
  if (state.dirtyPaint) {
    await flushPaintLayer();
  }
  await api(`/api/projects/${state.project.id}`, {
    method: 'PUT',
    body: JSON.stringify(state.project),
  });
  setStatus('工程已保存');
}

async function flushPaintLayer() {
  const page = currentPage();
  if (!page || !state.dirtyPaint) return;
  const dataUrl = state.paintCanvas.toDataURL('image/png');
  const res = await api(`/api/projects/${state.project.id}/pages/${page.id}/paint`, {
    method: 'PUT',
    body: JSON.stringify({ dataUrl }),
  });
  page.paintFile = res.paintFile;
  state.dirtyPaint = false;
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

    // 采样边框四周像素计算背景主色，避开纯网点/深图误涂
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
  setStatus(`已按边缘主色自动涂白 ${count} 个气泡（可用触控橡皮擦/笔刷精修）`);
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
        body: JSON.stringify({
          filename: file.name,
          dataUrl,
          width: img.naturalWidth,
          height: img.naturalHeight,
        }),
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
    els.toolGrid.querySelectorAll('.tool-btn').forEach((b) => b.classList.toggle('active', b === btn));
  });

  els.brushSizeInput.addEventListener('input', () => {
    state.brushSize = Number(els.brushSizeInput.value);
    els.brushSizeVal.textContent = String(state.brushSize);
  });
  els.brushColorInput.addEventListener('input', () => {
    state.brushColor = els.brushColorInput.value;
  });

  els.togglePaint.addEventListener('change', () => { state.layers.paint = els.togglePaint.checked; renderCanvas(); });
  els.toggleTypeset.addEventListener('change', () => { state.layers.typeset = els.toggleTypeset.checked; renderCanvas(); });
  els.toggleBoxes.addEventListener('change', () => { state.layers.boxes = els.toggleBoxes.checked; renderCanvas(); });

  els.zoomInBtn.addEventListener('click', () => { state.zoom = Math.min(2.5, Number((state.zoom + 0.15).toFixed(2))); els.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`; renderCanvas(); });
  els.zoomOutBtn.addEventListener('click', () => { state.zoom = Math.max(0.2, Number((state.zoom - 0.15).toFixed(2))); els.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`; renderCanvas(); });
  els.zoomFitBtn.addEventListener('click', () => { fitZoom(); renderCanvas(); });

  // 右侧 Tab 切换
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('active', p.id === `tab-${btn.dataset.tab}`));
    });
  });

  // 核心工作流按钮
  els.runOcrBtn.addEventListener('click', async () => {
    const page = currentPage();
    if (!page) return setStatus('请先导入并选中一页漫画');
    els.runOcrBtn.disabled = true;
    setStatus(`正在调用 DeepSeek OCR (${state.settings.purpose})...`);
    try {
      const res = await api('/api/ocr', {
        method: 'POST',
        body: JSON.stringify({
          projectId: state.project.id,
          pageId: page.id,
          purpose: state.settings.purpose,
          baseUrl: state.settings.baseUrl,
        }),
      });
      page.boxes = res.boxes;
      page.ocrRawText = res.rawText;
      els.rawOcrOutput.textContent = res.rawText || '（空返回）';
      renderPageList();
      renderCanvas();
      renderBoxList();
      setStatus(`OCR 完成：识别到 ${res.boxes.length} 个气泡框`);
    } catch (err) {
      setStatus(`OCR 失败: ${err.message}`);
    } finally {
      els.runOcrBtn.disabled = false;
    }
  });

  els.autoFillBtn.addEventListener('click', autoFillWhiteBubbles);

  els.translatePageBtn.addEventListener('click', async () => {
    const page = currentPage();
    if (!page || !page.boxes.length) return setStatus('当前页没有可翻译的气泡框');
    els.translatePageBtn.disabled = true;
    setStatus('正在结合上下文与术语表进行 AI 初翻...');
    try {
      const res = await api('/api/translate', {
        method: 'POST',
        body: JSON.stringify({
          boxes: page.boxes,
          glossary: state.project.glossary || [],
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

  els.exportPngBtn.addEventListener('click', () => {
    const page = currentPage();
    if (!page || !state.rawImg) return;
    const outCanvas = renderCanvas(true);
    const link = document.createElement('a');
    link.download = `translated_${page.originalFilename.replace(/\.[^.]+$/, '')}.png`;
    link.href = outCanvas.toDataURL('image/png');
    link.click();
    setStatus(`已导出原图分辨率成品 PNG`);
  });

  els.saveProjectBtn.addEventListener('click', saveProjectNow);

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

  // 翻校卡片联动编辑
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
    renderCanvas();
  });

  // 术语表操作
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

  // 设置保存
  els.saveSettingsBtn.addEventListener('click', () => {
    state.settings = {
      apiKey: els.apiKeyInput.value.trim(),
      baseUrl: els.baseUrlInput.value.trim() || 'https://api.deepseek.com',
      purpose: els.ocrPurposeSelect.value,
      chatModel: els.chatModelInput.value.trim() || 'deepseek-chat',
    };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
    setStatus('设置已保存到本地浏览器');
  });

  // 画布 Pointer Events（同时原生支持鼠标与 10 点触控屏）
  els.mainCanvas.addEventListener('pointerdown', (e) => {
    const page = currentPage();
    if (!page || !state.rawImg) return;
    els.mainCanvas.setPointerCapture(e.pointerId);
    const pt = getCanvasPoint(e);

    if (state.tool === 'brush' || state.tool === 'eraser') {
      state.drag = { type: state.tool, lastX: pt.px, lastY: pt.py };
      strokePaint(pt.px, pt.py, pt.px, pt.py);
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
        writingMode: 'vertical',
        fontSize: 22,
        strokeWidth: 3,
      };
      page.boxes.push(newBox);
      state.selectedBoxId = id;
      state.drag = { type: 'draw', box: newBox, startX: pt.nx, startY: pt.ny };
      renderCanvas();
      return;
    }

    // select 模式：检查是否命中当前框缩放角，或命中任意框移动
    const boxes = page.boxes || [];
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i];
      const handleX = b.x + b.w;
      const handleY = b.y + b.h;
      if (b.id === state.selectedBoxId && Math.abs(pt.nx - handleX) < 0.03 && Math.abs(pt.ny - handleY) < 0.03) {
        state.drag = { type: 'resize', box: b };
        return;
      }
      if (pt.nx >= b.x && pt.nx <= b.x + b.w && pt.ny >= b.y && pt.ny <= b.y + b.h) {
        state.selectedBoxId = b.id;
        state.drag = { type: 'move', box: b, offsetX: pt.nx - b.x, offsetY: pt.ny - b.y };
        renderCanvas();
        renderBoxList();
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

    if (d.type === 'brush' || d.type === 'eraser') {
      strokePaint(d.lastX, d.lastY, pt.px, pt.py);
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
      d.box.writingMode = d.box.h > d.box.w * 1.15 ? 'vertical' : 'horizontal';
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
    if (finished.type === 'brush' || finished.type === 'eraser') {
      await flushPaintLayer();
    }
  });
}

function strokePaint(x1, y1, x2, y2) {
  paintCtx.save();
  paintCtx.lineCap = 'round';
  paintCtx.lineJoin = 'round';
  paintCtx.lineWidth = state.brushSize;
  if (state.tool === 'eraser') {
    paintCtx.globalCompositeOperation = 'destination-out';
    paintCtx.strokeStyle = 'rgba(0,0,0,1)';
  } else {
    paintCtx.globalCompositeOperation = 'source-over';
    paintCtx.strokeStyle = state.brushColor;
  }
  paintCtx.beginPath();
  paintCtx.moveTo(x1, y1);
  paintCtx.lineTo(x2, y2);
  paintCtx.stroke();
  paintCtx.restore();
  state.dirtyPaint = true;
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

init().catch((err) => setStatus(`初始化失败: ${err.message}`));
