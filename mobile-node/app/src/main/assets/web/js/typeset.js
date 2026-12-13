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

/* ── 竖排标点规范（縦組）────────────────────────────────────────────
 * 1) 句读类（。、，．：；？！）字形保持正立，整体挪到字格右上/右侧，
 *    和 SimSun 竖排形式（︒︑︓︔︖︕）的落点一致；半角 ?! ,:; 在 CJK 语境下先转全角。
 * 2) 引号/括号/波浪线/长音符按顺时针 90° 旋转，等价于 ﹁﹂︵︶︙ 这些竖排形式。
 * 3) 省略号合并成一条竖点串（…… = 6 点等距），破折号合并成一条竖线（—— 占 2 格），
 *    不能按「一字一格」拆开，否则竖点和竖线会被字距切成互不相连的碎块。
 */
const CJK_CLASS = /[\u3000-\u303f\u3040-\u30ff\u31c0-\u31ef\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;
const ELLIPSIS_CHARS = new Set(['…', '⋯', '‥']);
const DASH_CHARS = new Set(['—', '―']);
const VERT_ROTATE = new Set(Array.from('「」『』（）〈〉《》【】〔〕［］｛｝～~〜ー－-'));

/** 竖排句读的位移（单位 em，相对字格中心；第一项向右、第二项向上为正） */
export const VERTICAL_FILL = {
  '。': [0.5, -0.5],
  '、': [0.5, -0.5],
  '，': [0.5, -0.5],
  '．': [0.5, -0.5],
  '：': [0.6, -0.38],
  '；': [0.6, -0.38],
  '？': [0.4, 0],
  '！': [0.42, 0],
};

const HALF_TO_FULL = { '?': '？', '!': '！', ',': '，', ':': '：', ';': '；' };

/**
 * 竖排前的标点归一：半角问号/叹号/逗号/冒号/分号转全角，半角连续句点转中文省略号。
 * 数字与字母夹着的不动（3.5 / 1,000 / 12:30 保持原样）。
 */
export function normalizeVerticalPunct(text) {
  const chars = Array.from(String(text ?? '').replace(/\.{2,}/g, '……'));
  const out = [];
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    const full = HALF_TO_FULL[ch];
    if (!full) {
      out.push(ch);
      continue;
    }
    const prev = chars[i - 1];
    const next = chars[i + 1];
    const numeric = /\d/.test(prev || '') && /\d/.test(next || '');
    const cjkContext = prev === undefined || next === undefined
      || CJK_CLASS.test(prev) || CJK_CLASS.test(next);
    out.push(cjkContext && !numeric ? full : ch);
  }
  return out.join('');
}

/**
 * 将竖排文本拆分为渲染 token。
 * 每个 token 带 advance（占几个字格），供排版与自动适字号共用。
 * kind：char / fill / rotate / tcy / ellipsis / dash / break
 */
export function tokenizeVertical(text) {
  const chars = Array.from(normalizeVerticalPunct(text));
  const tokens = [];
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    if (ch === '\n') {
      tokens.push({ kind: 'break', text: '', advance: 0 });
      continue;
    }
    // 省略号整段合并
    if (ELLIPSIS_CHARS.has(ch) || (ch === '.' && chars[i + 1] === '.')) {
      let dots = 0;
      let cells = 0;
      while (i < chars.length) {
        const c = chars[i];
        if (c === '…' || c === '⋯') { dots += 3; cells += 1; i += 1; }
        else if (c === '‥') { dots += 2; cells += 1; i += 1; }
        else if (c === '.' && chars[i + 1] === '.') {
          let n = 0;
          while (chars[i] === '.') { n += 1; i += 1; }
          dots += n;
          cells += Math.max(1, Math.ceil(n / 3));
        } else break;
      }
      i -= 1;
      tokens.push({ kind: 'ellipsis', text: '……', advance: Math.max(1, cells), dots });
      continue;
    }
    // 破折号整段合并成一条竖线
    if (DASH_CHARS.has(ch)) {
      let n = 0;
      while (i < chars.length && DASH_CHARS.has(chars[i])) { n += 1; i += 1; }
      i -= 1;
      tokens.push({ kind: 'dash', text: '——', advance: n });
      continue;
    }
    // 纵中横：！？ !? !! ?? ？？ ！！ 以及两位数字
    const pair = ch + (chars[i + 1] || '');
    if (/^(！？|？！|！！|？？|!\?|\?!|!!|\?\?)$/.test(pair)) {
      tokens.push({ kind: 'tcy', text: pair, advance: 1 });
      i += 1;
      continue;
    }
    if (/\d/.test(ch) && /\d/.test(chars[i + 1] || '')) {
      tokens.push({ kind: 'tcy', text: ch + chars[i + 1], advance: 1 });
      i += 1;
      continue;
    }
    if (VERTICAL_FILL[ch]) {
      tokens.push({ kind: 'fill', text: ch, advance: 1 });
      continue;
    }
    if (VERT_ROTATE.has(ch)) {
      tokens.push({ kind: 'rotate', text: ch, advance: 1 });
      continue;
    }
    tokens.push({ kind: 'char', text: ch, advance: 1 });
  }
  return tokens;
}

/**
 * 竖排分列：按字格高度把 token 依次塞进竖列，超出就换到左边一列。
 * 返回 [{ items:[{tok,offset,height}], height }]，offset 从列顶算起。
 */
export function layoutVerticalColumns(tokens, charStep, maxColHeight) {
  const cols = [];
  let cur = [];
  let used = 0;
  const flush = () => {
    cols.push({ items: cur, height: used });
    cur = [];
    used = 0;
  };
  for (const tok of tokens) {
    if (tok.kind === 'break') { flush(); continue; }
    const h = tok.advance * charStep;
    if (cur.length && used + h > maxColHeight) flush();
    cur.push({ tok, offset: used, height: h });
    used += h;
  }
  if (cur.length) flush();
  else if (!cols.length) cols.push({ items: [], height: 0 });
  return cols;
}

/** 画一个竖排省略号：把点等距铺满整段占位，前后不留断口 */
function drawVerticalEllipsis(c, dots, span, fontSize) {
  const n = Math.max(1, dots);
  const r = Math.max(0.8, fontSize * 0.062);
  const pitch = span / n;
  for (let k = 0; k < n; k += 1) {
    const y = -span / 2 + pitch * (k + 0.5);
    c.beginPath();
    c.arc(0, y, r, 0, Math.PI * 2);
    c.fill();
  }
}

/** 画一条竖排破折号：整段一根线，两侧留半格内边距 */
function drawVerticalDash(c, span, fontSize) {
  const thick = Math.max(1, fontSize * 0.085);
  const pad = Math.min(fontSize * 0.12, span * 0.1);
  c.fillRect(-thick / 2, -span / 2 + pad, thick, Math.max(1, span - pad * 2));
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
    const maxColHeight = Math.max(charStep, bh - 8 * scale);
    const cols = layoutVerticalColumns(tokenizeVertical(text), charStep, maxColHeight);
    const totalW = cols.length * lineStep;
    if (totalW > bw + 4 * scale) overflow = true;
    const startX = totalW / 2 - lineStep / 2;

    cols.forEach((col, colIdx) => {
      const x = startX - colIdx * lineStep;
      const startY = -col.height / 2;
      col.items.forEach((item) => {
        const tok = item.tok;
        const y = startY + item.offset + item.height / 2;
        c.save();
        c.translate(x, y);
        if (tok.kind === 'ellipsis') {
          drawVerticalEllipsis(c, tok.dots, item.height, fontSize);
          c.restore();
          return;
        }
        if (tok.kind === 'dash') {
          drawVerticalDash(c, item.height, fontSize);
          c.restore();
          return;
        }
        if (tok.kind === 'tcy') {
          c.font = `${st.weight} ${Math.round(fontSize * 0.78)}px ${st.fontCss}`;
        } else if (tok.kind === 'rotate') {
          c.rotate(Math.PI / 2);
        } else if (tok.kind === 'fill') {
          const [dx, dy] = VERTICAL_FILL[tok.text] || [0.4, -0.4];
          c.translate(fontSize * dx, fontSize * dy);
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
    const maxColHeight = Math.max(charStep, usableH);
    const cols = layoutVerticalColumns(tokenizeVertical(text), charStep, maxColHeight);
    const tallest = cols.reduce((m, col) => Math.max(m, col.height), 0);
    return cols.length * lineStep <= usableW && tallest <= maxColHeight;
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
