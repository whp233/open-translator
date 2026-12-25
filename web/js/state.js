import { STAGE_KEYS, stageStatus as computeStageStatus, isSfxKeptBox } from './page-status.js';
import { HistoryManager, buildBoxDiff, cloneBox } from './history.js';

export { STAGE_KEYS };

const SETTINGS_KEY = 'open_translator_settings_v3';
const THEME_KEY = 'open_translator_theme_v1';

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
    inpaintMode: 'full', // full = 全自动修复（完整流程，质量优先）| fast = 白泡浏览器直填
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
  pageQueueFilter: 'all', // all | review
  tool: 'select', // select | hand | draw | brush | clone | eraser | region-undo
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
  return isSfxKeptBox(box, state.project?.sfxMode || 'translate');
}

export function stageStatus(page) {
  return computeStageStatus(page, state.project?.sfxMode || 'translate');
}

/** 撤销/重做与「单框撤回」的实现放在 ./history.js（无 DOM 依赖，方便单测）。 */
export { HistoryManager, buildBoxDiff, cloneBox };
export const history = new HistoryManager(30);
export const cloneBoxes = (boxes) => JSON.parse(JSON.stringify(boxes || []));
