export const FONT_FAMILIES = {
  sans: '"Microsoft YaHei", "PingFang SC", "HarmonyOS Sans SC", "Noto Sans CJK SC", sans-serif',
  serif: '"SimSun", "Songti SC", "Noto Serif CJK SC", serif',
  heavy: '"Microsoft YaHei", "Heiti SC", "PingFang SC", sans-serif',
  round: '"YouYuan", "STYuanti", "PingFang SC", "Microsoft YaHei", sans-serif',
};

export const PRESETS = {
  dialogue: { fontFamily: 'sans', weight: '600', fillColor: '#111111', strokeColor: '#ffffff', strokeWidth: 3, lineHeight: 1.2 },
  thought: { fontFamily: 'serif', weight: '400', fillColor: '#222222', strokeColor: '#ffffff', strokeWidth: 2, lineHeight: 1.25 },
  shout: { fontFamily: 'heavy', weight: '900', fillColor: '#000000', strokeColor: '#ffffff', strokeWidth: 5, lineHeight: 1.15 },
  sfx: { fontFamily: 'heavy', weight: '900', fillColor: '#111111', strokeColor: '#ffffff', strokeWidth: 6, lineHeight: 1.15 },
};

export function resolveBoxStyle(box) {
  const p = PRESETS[box?.preset] || PRESETS.dialogue;
  const familyKey = box?.fontFamily || p.fontFamily || 'sans';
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

export function autoFitBoxFont(box, imgW, imgH) {
  const txt = (box.translatedText || '').trim();
  if (!txt || !imgW || !imgH) return;
  const bw = box.w * imgW;
  const bh = box.h * imgH;
  const charCount = Math.max(1, txt.replace(/\s+/g, '').length);
  const areaPerChar = (bw * bh * 0.66) / charCount;
  const ideal = Math.round(Math.sqrt(areaPerChar));
  box.fontSize = Math.max(13, Math.min(52, ideal));
}
