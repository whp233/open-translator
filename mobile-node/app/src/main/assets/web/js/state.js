import { STAGE_KEYS, isSfxKept as isSfxKeptBase, stageStatus as stageStatusBase } from './progress.js';

export { STAGE_KEYS, STAGE_LABELS, projectProgress, pendingPages } from './progress.js';

const SETTINGS_KEY = 'open_translator_settings_v3';
const THEME_KEY = 'open_translator_theme_v1';

export const STATUS_COLOR = {
  pending: '#737d91',
  draft: '#e09f3e',
  proofread: '#2eb872',
  question: '#ef5a5a',
  sel: '#5b6cff',
};

/**
 * 手机主机模式判别：PC 打开 http://<手机IP>:3210 时，推理节点就在手机自身（同主机不同端口 8765）。
 * 此时默认 workerUrl 必须是手机地址，不能沿用电脑回环 127.0.0.1（那会连回 PC 自己）。
 * PC 本地模式保持原默认（127.0.0.1:8765 本地 worker / USB 转发）。
 */
export function sameHostWorkerUrl() {
  try {
    const { protocol, hostname } = window.location;
    if (protocol === 'http:' || protocol === 'https:') {
      return `${protocol}//${hostname}:8765`;
    }
  } catch { /* 非浏览器环境（单测）走默认 */ }
  return 'http://127.0.0.1:8765';
}

export function loadSettings() {
  const runningOnPhoneHost = typeof window !== 'undefined'
    && window.location?.port === '3210';
  const defaults = {
    apiKey: '',
    baseUrl: 'https://api.deepseek.com',
    chatModel: 'deepseek-chat',
    workerUrl: runningOnPhoneHost ? sameHostWorkerUrl() : 'http://127.0.0.1:8765',
    inpaintWorkerUrl: '',
    workerToken: '',
    detectConf: 0.38,
    detectDilate: 3,
    detectDenoise: false,
    typesetFontFamily: 'sans',
    typesetFontSizeCap: 40,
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
  return localStorage.getItem(THEME_KEY) || 'auto';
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
  return isSfxKeptBase(box, state.project);
}

export function stageStatus(page) {
  return stageStatusBase(page, state.project);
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
