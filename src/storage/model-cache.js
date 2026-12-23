import { createHash } from 'node:crypto';

/** 稳定哈希：用于把 OCR / 翻译结果和「原文 + 上下文」绑定起来。 */
export function hashText(text) {
  return createHash('sha256').update(String(text ?? '')).digest('hex');
}

/**
 * 上下文指纹：术语表 / 作品背景 / 风格要求任一变化，旧译文即失效。
 */
export function contextSignature({
  glossary = [],
  workContext = '',
  stylePrompt = '',
  projectName = '',
} = {}) {
  const parts = [
    Array.isArray(glossary)
      ? glossary.map((g) => `${g?.source || ''}=>${g?.target || ''}${g?.note ? `(${g.note})` : ''}`).join('|')
      : String(glossary || ''),
    String(workContext || ''),
    String(stylePrompt || ''),
    String(projectName || ''),
  ];
  return hashText(parts.join('\u0001')).slice(0, 32);
}

/**
 * 在缓存里查一条记录：先按框 ID 找，再按内容哈希找。
 * 框 ID 会因为重新切框而变化，内容哈希不变，所以两者都要支持。
 */
export function lookupCache(cache, { boxId, hash }) {
  const boxes = cache && typeof cache === 'object' ? cache.boxes : null;
  if (!boxes || typeof boxes !== 'object') return null;
  const id = String(boxId ?? '');
  if (id && boxes[id]) return boxes[id];
  if (!hash) return null;
  for (const entry of Object.values(boxes)) {
    if (entry && entry.hash === hash && entry.text) return entry;
  }
  return null;
}

/** 写回缓存：只保留仍然有效的框 ID，超过上限时按时间淘汰最旧的记录。 */
export function mergeCache(cache, entries, { limit = 400 } = {}) {
  const boxes = {};
  const prev = cache && typeof cache === 'object' && cache.boxes && typeof cache.boxes === 'object'
    ? cache.boxes
    : {};
  for (const [id, entry] of Object.entries(prev)) {
    if (entry && entry.text) boxes[id] = entry;
  }
  for (const [id, entry] of Object.entries(entries || {})) {
    if (entry && entry.text) boxes[id] = entry;
  }
  const keys = Object.keys(boxes);
  if (keys.length > limit) {
    keys
      .sort((a, b) => String(boxes[a]?.updatedAt || '').localeCompare(String(boxes[b]?.updatedAt || '')))
      .slice(0, keys.length - limit)
      .forEach((k) => delete boxes[k]);
  }
  return { version: 1, boxes };
}
