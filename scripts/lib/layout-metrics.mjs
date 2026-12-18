/**
 * 与 web/js/typeset.js 同公式的纯 Node 排版溢出估算（零依赖）。
 * CJK/全角字符按 1em 计，ASCII 字母数字按 0.56em、空格 0.3em 计；
 * 仅供 verify-report 在 Node 中检查溢出，不用于实际绘制。
 */
export function tokenizeVertical(text) {
  const tokens = [];
  const regex = /(！？|!\?|!!|\?\?|\d{2})|([\s\S])/g;
  let m;
  while ((m = regex.exec(String(text || ''))) !== null) {
    if (m[1]) tokens.push({ text: m[1], tcy: true });
    else tokens.push({ text: m[2], tcy: false });
  }
  return tokens;
}

export function estimateTextWidth(text, fontSize) {
  let w = 0;
  for (const ch of Array.from(String(text || ''))) {
    if (ch === ' ') w += fontSize * 0.3;
    else if (/[\u0000-\u00ff]/.test(ch)) w += fontSize * 0.56;
    else w += fontSize;
  }
  return w;
}

export function measureBoxOverflow(box, canvasW, canvasH) {
  const bw = box.w * canvasW;
  const bh = box.h * canvasH;
  const text = String(box.translatedText || '').trim();
  const fontSize = Math.max(10, Number(box.fontSize) || 22);
  const lineHeight = Number(box.lineHeight) || 1.2;
  if (!text) return { overflow: false, neededW: 0, neededH: 0 };

  if (box.writingMode === 'vertical') {
    const lineStep = fontSize * lineHeight;
    const charStep = fontSize * 1.05;
    const maxTokensPerCol = Math.max(1, Math.floor((bh - 8) / charStep));
    let cols = 0;
    for (const para of text.split(/\n/)) {
      const toks = tokenizeVertical(para);
      cols += Math.max(1, Math.ceil(toks.length / maxTokensPerCol));
    }
    const neededW = cols * lineStep;
    return { overflow: neededW > bw + 4, neededW, neededH: 0 };
  }

  const lineStep = fontSize * (lineHeight + 0.05);
  const maxW = Math.max(fontSize, bw - 8);
  const lines = [];
  for (const para of text.split(/\n/)) {
    let cur = '';
    for (const ch of Array.from(para)) {
      if (estimateTextWidth(cur + ch, fontSize) > maxW && cur) {
        lines.push(cur);
        cur = ch;
      } else {
        cur += ch;
      }
    }
    if (cur || !para) lines.push(cur);
  }
  const neededH = lines.length * lineStep;
  return { overflow: neededH > bh + 4, neededW: 0, neededH, lines: lines.length };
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
