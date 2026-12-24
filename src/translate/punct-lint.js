/**
 * 译文标点契约检查（对齐汉化组翻校要求：标点与原文完全一致，不随意增删改）。
 *
 * 口径：
 *  - 全角/半角折叠后比较（OCR 常把 ！？ 输出成 ASCII，人工排版会转全角，不视为不一致）；
 *  - 省略号折叠：3 个点/6 个点统一按 1/2 个「…」计；
 *  - 只统计标点，不含括号以外的符号语句。
 * 用法：server.js / 前端复核队列可据此标记「标点不一致」的框并触发重译。
 */

const FOLD = {
  '!': '！',
  '?': '？',
  ',': '，',
  '.': '。',
  ':': '：',
  ';': '；',
  '~': '～',
  '(': '（',
  ')': '）',
  '｡': '。',
  '､': '、',
};
export const PUNCT_CHARS = new Set(Array.from('、。，！？…—―「」『』（）【】〔〕《》〈〉“”‘’：；～・'));

/** 省略号归一：... / ．．． / …… 统一成若干个「…」（3点=1个，6点=2个） */
function foldEllipsis(text) {
  return String(text || '')
    .replace(/(?:\.\s*){3,6}/g, (m) => {
      const dots = (m.match(/\./g) || []).length;
      return dots >= 6 ? '……' : '…';
    })
    .replace(/[．]{3,6}/g, (m) => (m.length >= 6 ? '……' : '…'))
    .replace(/…{3,}/g, '……');
}

/** 把标点折叠成全角规范形，便于比较（不改动原文，只用于 diff） */
export function foldPunct(text) {
  const s = foldEllipsis(text);
  let out = '';
  for (const ch of s) out += FOLD[ch] || ch;
  return out;
}

/** 统计一段文本里的标点清单（折叠后） */
export function punctuationInventory(text) {
  const inv = {};
  for (const ch of foldPunct(text)) {
    if (PUNCT_CHARS.has(ch)) inv[ch] = (inv[ch] || 0) + 1;
  }
  return inv;
}

/**
 * 比较原文与译文的标点清单。
 * 返回 { ok, missing: {标点: 缺几个}, extra: {标点: 多几个} }
 */
export function punctuationDiff(original, translated) {
  const a = punctuationInventory(original);
  const b = punctuationInventory(translated);
  const missing = {};
  const extra = {};
  for (const ch of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const d = (b[ch] || 0) - (a[ch] || 0);
    if (d > 0) extra[ch] = d;
    else if (d < 0) missing[ch] = -d;
  }
  return { ok: !Object.keys(missing).length && !Object.keys(extra).length, missing, extra };
}

/** 给复核/重译用的中文描述，例如「多了『，』×1；少了『！』×1」 */
export function describePunctuationDiff(diff) {
  if (!diff || diff.ok) return '';
  const parts = [];
  for (const [ch, n] of Object.entries(diff.extra || {})) parts.push(`多了「${ch}」×${n}`);
  for (const [ch, n] of Object.entries(diff.missing || {})) parts.push(`少了「${ch}」×${n}`);
  return parts.join('；');
}
