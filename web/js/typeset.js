export const FONT_FAMILIES = {
  sans: '"Microsoft YaHei", "PingFang SC", "HarmonyOS Sans SC", "Noto Sans CJK SC", sans-serif',
  serif: '"SimSun", "Songti SC", "Noto Serif CJK SC", serif',
  heavy: '"Microsoft YaHei", "Heiti SC", "PingFang SC", sans-serif',
  round: '"YouYuan", "STYuanti", "PingFang SC", "Microsoft YaHei", sans-serif',
  kaiti: '"KaiTi", "STKaiti", "Kaiti SC", "PingFang SC", serif',
  fangsong: '"FangSong", "STFangsong", "FangSong_GB2312", "SimSun", serif',
  mincho: '"Noto Serif CJK SC", "Source Han Serif SC", "SimSun", serif',
  gothic: '"Noto Sans CJK SC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
};

export const FONT_FAMILY_OPTIONS = [
  { value: 'sans', label: '标准黑体（对话推荐）' },
  { value: 'gothic', label: '思源黑体 / Noto Sans' },
  { value: 'heavy', label: '粗黑体（爆发 / 强调）' },
  { value: 'round', label: '圆体 / 柔和' },
  { value: 'serif', label: '标准宋体（独白推荐）' },
  { value: 'mincho', label: '明朝 / 思源宋体' },
  { value: 'kaiti', label: '楷体（手写 / 古风）' },
  { value: 'fangsong', label: '仿宋（公文 / 旁白）' },
];

export function isValidFontFamily(key) {
  return Object.prototype.hasOwnProperty.call(FONT_FAMILIES, key);
}

export function normalizeFontFamily(key, fallback = 'sans') {
  return isValidFontFamily(key) ? key : fallback;
}

export const PRESETS = {
  dialogue: { fontFamily: 'sans', weight: '600', fillColor: '#111111', strokeColor: '#ffffff', strokeWidth: 3, lineHeight: 1.2 },
  thought: { fontFamily: 'serif', weight: '400', fillColor: '#222222', strokeColor: '#ffffff', strokeWidth: 2, lineHeight: 1.25 },
  shout: { fontFamily: 'heavy', weight: '900', fillColor: '#000000', strokeColor: '#ffffff', strokeWidth: 5, lineHeight: 1.15 },
  sfx: { fontFamily: 'heavy', weight: '900', fillColor: '#111111', strokeColor: '#ffffff', strokeWidth: 6, lineHeight: 1.15 },
};

export function resolveBoxStyle(box, defaults = null) {
  const p = PRESETS[box?.preset] || PRESETS.dialogue;
  const familyKey = normalizeFontFamily(box?.fontFamily || defaults?.fontFamily || p.fontFamily || 'sans');
  return {
    fontKey: familyKey,
    fontCss: FONT_FAMILIES[familyKey] || FONT_FAMILIES.sans,
    weight: p.weight,
    fillColor: box?.fillColor || p.fillColor,
    strokeColor: box?.strokeColor || p.strokeColor,
    strokeWidth: box?.strokeWidth ?? p.strokeWidth,
    lineHeight: Number(box?.lineHeight) || p.lineHeight || 1.2,
    fontSize: Number(box?.fontSize) || 22,
    rotation: Number(box?.rotation) || 0,
  };
}

/**
 * 将竖排文本拆分为渲染 token，自动识别纵中横（！？ / ?! / !! / ?? / 两位数字）
 */
export function tokenizeVertical(text) {
  const tokens = [];
  const regex = /(！？|!\?|!!|\?\?|\d{2})|([\s\S])/g;
  let m;
  while ((m = regex.exec(text)) !== null) {
    if (m[1]) {
      tokens.push({ text: m[1], tcy: true });
    } else {
      tokens.push({ text: m[2], tcy: false });
    }
  }
  return tokens;
}

export function drawTypesetText(c, box, canvasW, canvasH, scale = 1) {
  const bx = box.x * canvasW;
  const by = box.y * canvasH;
  const bw = box.w * canvasW;
  const bh = box.h * canvasH;
  const text = String(box.translatedText || '').trim();
  if (!text) return { overflow: false };

  const st = resolveBoxStyle(box);
  const fontSize = Math.max(10, Math.round(st.fontSize * scale));
  const strokeW = Math.max(0, st.strokeWidth * scale);
  const rotation = st.rotation * (Math.PI / 180);
  let overflow = false;

  c.save();
  c.translate(bx + bw / 2, by + bh / 2);
  if (rotation !== 0) c.rotate(rotation);
  c.font = `${st.weight} ${fontSize}px ${st.fontCss}`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.lineJoin = 'round';
  c.fillStyle = st.fillColor;
  c.strokeStyle = st.strokeColor;
  c.lineWidth = strokeW;

  if (box.writingMode === 'vertical') {
    const lineStep = fontSize * st.lineHeight;
    const charStep = fontSize * 1.05;
    const maxTokensPerCol = Math.max(1, Math.floor((bh - 8 * scale) / charStep));
    const cols = [];
    for (const para of text.split(/\n/)) {
      const toks = tokenizeVertical(para);
      if (!toks.length) {
        cols.push([]);
        continue;
      }
      for (let i = 0; i < toks.length; i += maxTokensPerCol) {
        cols.push(toks.slice(i, i + maxTokensPerCol));
      }
    }
    const totalW = cols.length * lineStep;
    if (totalW > bw + 4 * scale) overflow = true;
    const startX = totalW / 2 - lineStep / 2;

    cols.forEach((col, colIdx) => {
      const x = startX - colIdx * lineStep;
      const colH = col.length * charStep;
      const startY = -colH / 2 + charStep / 2;
      col.forEach((tok, rowIdx) => {
        const y = startY + rowIdx * charStep;
        c.save();
        c.translate(x, y);
        if (tok.tcy) {
          c.font = `${st.weight} ${Math.round(fontSize * 0.78)}px ${st.fontCss}`;
        } else if (/[—…⋯「」『』（）()~～－\-〈〉《》]/.test(tok.text)) {
          c.rotate(Math.PI / 2);
        } else if (/[，。、]/.test(tok.text)) {
          c.translate(fontSize * 0.24, -fontSize * 0.24);
        }
        if (strokeW > 0) c.strokeText(tok.text, 0, 0);
        c.fillText(tok.text, 0, 0);
        c.restore();
      });
    });
  } else {
    const lineStep = fontSize * (st.lineHeight + 0.05);
    const maxW = Math.max(fontSize, bw - 8 * scale);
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
      if (cur || !para) lines.push(cur);
    }
    const totalH = lines.length * lineStep;
    if (totalH > bh + 4 * scale) overflow = true;
    const startY = -totalH / 2 + lineStep / 2;
    lines.forEach((line, idx) => {
      const y = startY + idx * lineStep;
      if (strokeW > 0) c.strokeText(line, 0, y);
      c.fillText(line, 0, y);
    });
  }
  c.restore();
  return { overflow };
}

const measureCanvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
const measureCtx = measureCanvas ? measureCanvas.getContext('2d') : null;

function fitsInsideBox(box, fontSize, bw, bh) {
  const text = String(box.translatedText || '').trim();
  if (!text) return true;
  const st = resolveBoxStyle(box);
  // 漫画椭圆气泡内安全留白（四角贴边留 16% 缓冲，避免文字压到气泡弧线框）
  const padX = Math.max(12, bw * 0.16);
  const padY = Math.max(12, bh * 0.16);
  const usableW = Math.max(fontSize, bw - padX);
  const usableH = Math.max(fontSize, bh - padY);

  if (box.writingMode === 'vertical') {
    const lineStep = fontSize * st.lineHeight;
    const charStep = fontSize * 1.05;
    const maxTokensPerCol = Math.max(1, Math.floor(usableH / charStep));
    let totalCols = 0;
    for (const para of text.split(/\n/)) {
      const toks = tokenizeVertical(para);
      totalCols += Math.max(1, Math.ceil(toks.length / maxTokensPerCol));
    }
    return totalCols * lineStep <= usableW && maxTokensPerCol >= 1;
  }

  const lineStep = fontSize * (st.lineHeight + 0.05);
  if (measureCtx) {
    measureCtx.font = `${st.weight} ${fontSize}px ${st.fontCss}`;
  }
  const lines = [];
  for (const para of text.split(/\n/)) {
    let cur = '';
    for (const ch of Array.from(para)) {
      const nextW = measureCtx ? measureCtx.measureText(cur + ch).width : (cur.length + 1) * fontSize;
      if (nextW > usableW && cur) {
        lines.push(cur);
        cur = ch;
      } else {
        cur += ch;
      }
    }
    if (cur || !para) lines.push(cur);
  }
  return lines.length * lineStep <= usableH;
}

export function autoFitBoxFont(box, imgW, imgH, options = {}) {
  const txt = (box.translatedText || '').trim();
  if (!txt || !imgW || !imgH) return;
  const bw = box.w * imgW;
  const bh = box.h * imgH;
  const capSetting = Number(options.fontSizeCap);
  const presetCap = (box.preset === 'shout' || box.preset === 'sfx') ? 52 : (Number.isFinite(capSetting) && capSetting > 0 ? capSetting : 40);
  const maxTry = Math.min(presetCap, Math.max(16, Math.round(Math.min(bw, bh) * 0.4)));
  let chosen = 12;
  for (let fs = maxTry; fs >= 12; fs--) {
    if (fitsInsideBox(box, fs, bw, bh)) {
      chosen = fs;
      break;
    }
  }
  box.fontSize = chosen;
}
