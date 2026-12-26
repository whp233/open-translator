/**
 * 译文标点契约检查（对齐汉化组翻校要求：标点与原文完全一致，不随意增删改）。
 *
 * 口径：
 *  - 全角/半角折叠后比较（OCR 常把 ！？ 输出成 ASCII，人工排版会转全角，不视为不一致）；
 *  - 省略号折叠：3 个点/单个「…」按 1 计，6 个点/「……」按 2 计；长度与原文严格一致；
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
/** 破折号族：形状严格比对，但可消耗「拖长音额度」 */
const DASH_CHARS = ['—', '―'];

/** 片假名（不含长音符本身）：用于区分「词内长音符」与「拖长音符号」 */
const KANA_RE = /[\u30A0-\u30FF\u31F0-\u31FF\uFF66-\uFF9F]/;
const isKatakana = (ch) => !!ch && ch !== 'ー' && KANA_RE.test(ch);

/** 省略号归一：... / ．．． 统一成若干个「…」（3点=1个，6点=2个），再按数量与原文严格比对（原文 … 对 …，原文 …… 对 ……） */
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

/**
 * 统计「拖长音符号」数量：长音符「ー」且前后都不是片假名时才算拖长音。
 *  - 「わーい」「だー！」「面白ーい」→ 拖长音，中文可用「—」表达，不算多标点；
 *  - 「コーヒー」「ラーメン」→ 片假名词内部的词法长音符，不算标点。
 */
export function countLongMarks(text) {
  const s = String(text || '');
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== 'ー') continue;
    const prev = s[i - 1] || '';
    const next = s[i + 1] || '';
    if (!isKatakana(prev) && !isKatakana(next)) n++;
  }
  return n;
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
  // 拖长音额度：原文的拖长音符号「ー」允许译文改用破折号表达（「わーい」→「哇—」），
  // 属于等价翻译，不判为多标点；原文若本来就是破折号（——/―），仍按形状严格比对。
  let budget = countLongMarks(original);
  if (budget > 0) {
    for (const ch of DASH_CHARS) {
      if (!extra[ch]) continue;
      const use = Math.min(extra[ch], budget);
      extra[ch] -= use;
      budget -= use;
      if (extra[ch] === 0) delete extra[ch];
    }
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
