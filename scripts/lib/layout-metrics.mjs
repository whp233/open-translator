/**
 * 与 web/js/typeset.js 共用同一套断行引擎的纯 Node 溢出估算（零依赖）。
 * 不再自己维护第二套断行公式，避免浏览器排版与度量口径漂移。
 */
import { layoutMangaText } from '../../web/js/typeset.js';

export { tokenizeVertical, estimateTextWidth, tokenizeText, layoutMangaText } from '../../web/js/typeset.js';

export function measureBoxOverflow(box, canvasW, canvasH) {
  const bw = box.w * canvasW;
  const bh = box.h * canvasH;
  const text = String(box.translatedText || '').trim();
  const fontSize = Math.max(10, Number(box.fontSize) || 22);
  const lineHeight = Number(box.lineHeight) || 1.2;
  if (!text) return { overflow: false, neededW: 0, neededH: 0 };

  if (box.writingMode === 'vertical') {
    const charStep = fontSize * 1.05;
    const lineStep = fontSize * lineHeight;
    const layout = layoutMangaText({
      text,
      writingMode: 'vertical',
      fontSize,
      lineHeight,
      maxAdvance: Math.max(charStep, bh - 8),
    });
    const neededW = layout.lines.length * lineStep;
    return { overflow: neededW > bw + 4, neededW, neededH: 0 };
  }

  const lineStep = fontSize * (lineHeight + 0.05);
  const layout = layoutMangaText({
    text,
    writingMode: 'horizontal',
    fontSize,
    lineHeight,
    maxAdvance: Math.max(fontSize, bw - 8),
  });
  const neededH = layout.lines.length * lineStep;
  return { overflow: neededH > bh + 4, neededW: 0, neededH, lines: layout.lines.length };
}

/** 缺字检测：替换符 U+FFFD 与 Unicode 私用区字符，或运行产物显式记录的 missingGlyphs */
export function findMissingGlyphs(text, box = null) {
  const missing = [];
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    const cp = s.codePointAt(i);
    if (cp > 0xffff) i++;
    const ch = String.fromCodePoint(cp);
    if (cp === 0xfffd || (cp >= 0xe000 && cp <= 0xf8ff)) missing.push(ch);
  }
  if (Array.isArray(box?.missingGlyphs)) {
    for (const g of box.missingGlyphs) {
      if (!missing.includes(g)) missing.push(g);
    }
  }
  return missing;
}

export function levenshtein(a, b) {
  const s = Array.from(String(a || ''));
  const t = Array.from(String(b || ''));
  if (!s.length) return t.length;
  if (!t.length) return s.length;
  let prev = Array.from({ length: t.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s.length; i++) {
    const cur = [i];
    for (let j = 1; j <= t.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[t.length];
}

export function textSimilarity(a, b) {
  const s = Array.from(String(a || ''));
  const t = Array.from(String(b || ''));
  const denom = Math.max(s.length, t.length);
  if (!denom) return 1;
  return Math.max(0, 1 - levenshtein(s, t) / denom);
}
