const SETTINGS_KEY = 'open_translator_settings_v3';
const THEME_KEY = 'open_translator_theme_v1';

export const STAGE_KEYS = ['detect', 'ocr', 'inpaint', 'translate'];

export const STATUS_COLOR = {
  pending: '#737d91',
  draft: '#e09f3e',
  proofread: '#2eb872',
  question: '#ef5a5a',
  sel: '#5b6cff',
};

export function loadSettings() {
  const defaults = {
    apiKey: '',
    baseUrl: 'https://api.deepseek.com',
    chatModel: 'deepseek-chat',
    workerUrl: 'http://127.0.0.1:8765',
    inpaintWorkerUrl: '',
    workerToken: '',
    detectConf: 0.38,
    detectDilate: 3,
    detectDenoise: false,
  };
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || localStorage.getItem('open_translator_settings_v2') || '{}');
    return { ...defaults, ...saved };
  } catch {
    return defaults;
  }
}

export function saveSettingsToStorage(settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export function loadTheme() {
  return localStorage.getItem(THEME_KEY) || 'light';
}

export function applyTheme(theme) {
  localStorage.setItem(THEME_KEY, theme);
  if (theme === 'dark' || theme === 'light') {
    document.documentElement.dataset.theme = theme;
  } else {
    delete document.documentElement.dataset.theme;
  }
}

export const state = {
  projects: [],
  project: null,
  pageId: null,
  selectedBoxId: null,
  hoverBoxId: null,
  statusFilter: 'all',
  tool: 'select', // select | hand | draw | brush | clone | eraser
  eraseTarget: 'paint', // paint | auto
  cloneSrcMode: 'raw', // raw | composite
  brushSize: 24,
  brushColor: '#ffffff',
  clonePicking: false,
  cloneSource: null, // { x, y } in image pixels
  comparingRaw: false,
  zoom: 1,
  panX: 0,
  panY: 0,
  layers: { auto: true, paint: true, mask: false, typeset: true, boxes: true },
  rawImg: null,
  autoCanvas: document.createElement('canvas'),
  paintCanvas: document.createElement('canvas'),
  maskCanvas: document.createElement('canvas'),
  dirtyPaint: false,
  dirtyAuto: false,
  dirtyProject: false,
  editVer: 0,
  saveTimer: null,
  settings: loadSettings(),
  overflowBoxes: new Set(),
};

export function currentPage() {
  if (!state.project || !state.pageId) return null;
  return state.project.pages.find((p) => p.id === state.pageId) || null;
}

export function currentBox() {
  const page = currentPage();
  if (!page || !state.selectedBoxId) return null;
  return page.boxes.find((b) => b.id === state.selectedBoxId) || null;
}

export function isSfxKept(box) {
  const mode = box?.sfxMode || 'inherit';
  if (mode === 'keep') return true;
  if (mode === 'translate') return false;
  return (state.project?.sfxMode || 'translate') === 'keep';
}

export function stageStatus(page) {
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

/**
 * 轻量化撤销/重做栈：
 * - 气泡框编辑存 JSON 快照（几 KB）
 * - 画布笔刷/图章/橡皮仅存脏矩形区域的 ImageData 补丁（4GB 内存友好）
 */
class HistoryManager {
  constructor(limit = 30) {
    this.limit = limit;
    this.undoStack = [];
    this.redoStack = [];
    this.onChange = null;
  }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
    this.onChange?.();
  }

  canUndo() { return this.undoStack.length > 0; }
  canRedo() { return this.redoStack.length > 0; }

  push(entry) {
    this.undoStack.push(entry);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
    this.onChange?.();
  }

  undo(applyEntry) {
    const entry = this.undoStack.pop();
    if (!entry) return false;
    applyEntry(entry, 'undo');
    this.redoStack.push(entry);
    this.onChange?.();
    return true;
  }

  redo(applyEntry) {
    const entry = this.redoStack.pop();
    if (!entry) return false;
    applyEntry(entry, 'redo');
    this.undoStack.push(entry);
    this.onChange?.();
    return true;
  }
}

export const history = new HistoryManager(30);
export const cloneBoxes = (boxes) => JSON.parse(JSON.stringify(boxes || []));
