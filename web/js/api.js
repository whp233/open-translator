import { SETTINGS_KEY } from './constants.js';

export function loadSettings() {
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

export function saveSettings(settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export async function apiRequest(path, settings, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (settings?.apiKey) {
    headers['X-DeepSeek-Key'] = settings.apiKey;
  }
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片加载失败'));
    img.src = src;
  });
}

export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('文件读取失败'));
    reader.readAsDataURL(file);
  });
}

export function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
