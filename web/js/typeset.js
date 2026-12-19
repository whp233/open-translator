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

/* ============================================================
   断行引擎（漫画气泡专用）
   1) 分词：英文/数字串、成对标点（！？ !? !! ??）保持整体；
      用 Intl.Segmenter 做中文词切分，避免把「很好 / 我们 / 一起去」拆到两列
   2) 禁则：行首/列首不放句读与闭括号，行尾/列尾不放开括号；
      行尾句读允许最多压缩半格（标点挤压）
   3) 语义优先：标点后断行代价为 0，词内断行代价最高，破折号/省略号不拆
   4) 均衡：按可用高度/宽度做松弛惩罚，避免孤字列或末行只剩一字
   ============================================================ */

// 不能出现在行首/列首的字符（句读、闭括号、小假名、长音、中点等）
export const LINE_START_FORBIDDEN = new Set(Array.from('，。、；：！？…—～・」』）】》〉〕”’｝]｝ヽヾー々ゝゞ.．,!?;:)]}%‰℃°'));
// 不能出现在行尾/列尾的字符（开括号、开引号）
export const LINE_END_FORBIDDEN = new Set(Array.from('「『（【《〈〔“‘｛[{[{￥¥$'));
// 在这些字符后面断行最自然（标点/闭引号/空格），惩罚为 0
const SENTENCE_END = new Set(Array.from('。！？!?…'));
const CLAUSE_END = new Set(Array.from('，、；：,;:'));
const QUOTE_END = new Set(Array.from('」』）】》〉〕”’)]}'));
const NATURAL_BREAK_AFTER = new Set(Array.from('，。、；：！？…—～・」』）】》〉〕”’ ,.!?;:)]}'));
// 行尾/列尾允许被压缩半格的句读
const SQUEEZABLE_END = new Set(Array.from('，。、；：！？…'));
// 中文虚词/语气词放在行首会显得生硬，断在它们前面加一点惩罚
const AWKWARD_LINE_START = new Set(Array.from('的了着过地得吗呢吧啊呀嘛哦啦么'));
// 介词/连词/副词留在行尾会显得半截话，断在它们后面加一点惩罚
const AWKWARD_LINE_END = new Set(Array.from('在把被对向从到与和跟同为给让使于将就才都也还又很太更最不过但而或及以因若虽则便'));

const BREAK_COST_WORD = 2.6; // 断在词内部（最不自然）
const BREAK_COST_CHAR = 0.55; // 断在词与词之间
const BREAK_COST_CLAUSE = 0.08; // 断在逗号/顿号等分句后
const AWKWARD_START_COST = 0.75; // 断在虚词/语气词前面
const AWKWARD_END_COST = 0.45; // 断在介词/连词/副词后面
const MEASURE_WORD_COST = 1.0; // 拆开「2024 年」「第 1 話」这类数量词
const MEASURE_WORDS = new Set(Array.from('年个次天人分秒岁月日号元块米位名本张只条件句页话点些些'));
const BALANCE_WEIGHT = 0.6; // 行/列长度松弛惩罚（越大越追求填满与均衡）
const LINE_FIXED_COST = 0.12; // 每多一列的固定惩罚，避免无谓多分列
const ORPHAN_LAST_LINE_COST = 3.2; // 末行/末列只剩 1 个 token 的重罚
const WIDOW_LAST_LINE_COST = 0.3; // 末行只剩 2 个 token 的小惩罚
const SQUEEZE_PENALTY = 0.06; // 行尾标点压缩的轻微代价

/** 按字符估算宽度（无 canvas 环境使用）：CJK 1em，ASCII 0.56em，空格 0.3em */
export function estimateTextWidth(text, fontSize) {
  let w = 0;
  for (const ch of Array.from(String(text || ''))) {
    if (ch === ' ' || ch === '\t') w += fontSize * 0.3;
    else if (/[\u0000-\u00ff]/.test(ch)) w += fontSize * 0.56;
    else w += fontSize;
  }
  return w;
}

/**
 * 把一段文本切成排版 token（附带 UTF-16 字符偏移 start/end，用于词边界对齐）：
 * - latin：连续英文/数字（含内部 . ' ’ - 连接）作为整体，不拆开
 * - pair：成对纵向标点（！？ !? !! ??）作为整体
 * - space：空白
 * - char：其余单个字符
 */
export function tokenizeText(text) {
  const s = String(text || '');
  const chars = Array.from(s);
  const tokens = [];
  let i = 0;
  let pos = 0; // UTF-16 offset in s
  const isAlnum = (c) => /[A-Za-z0-9]/.test(c);
  while (i < chars.length) {
    const ch = chars[i];
    if (isAlnum(ch)) {
      let j = i + 1;
      while (j < chars.length) {
        if (isAlnum(chars[j])) { j++; continue; }
        if (/[.'’\-]/.test(chars[j]) && j + 1 < chars.length && isAlnum(chars[j + 1])) { j += 2; continue; }
        break;
      }
      const run = chars.slice(i, j).join('');
      tokens.push({ text: run, kind: 'latin', start: pos, end: pos + run.length });
      pos += run.length;
      i = j;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      tokens.push({ text: ' ', kind: 'space', start: pos, end: pos + 1 });
      pos += 1;
      i++;
      continue;
    }
    const pair = chars.slice(i, i + 2).join('');
    if (pair === '！？' || pair === '!?' || pair === '!!' || pair === '??') {
      tokens.push({ text: pair, kind: 'pair', start: pos, end: pos + pair.length });
      pos += pair.length;
      i += 2;
      continue;
    }
    tokens.push({ text: ch, kind: 'char', start: pos, end: pos + ch.length });
    pos += ch.length;
    i++;
  }
  return tokens;
}

/** 兼容旧接口：返回 {text, tcy} 列表（成对标点与 ≤2 字符的英文/数字按纵中横处理） */
export function tokenizeVertical(text) {
  return tokenizeText(text).map((tok) => ({
    text: tok.text,
    tcy: tok.kind === 'pair' || (tok.kind === 'latin' && Array.from(tok.text).length <= 2),
  }));
}

let wordSegmenter = null;
function getWordSegmenter() {
  if (wordSegmenter !== null) return wordSegmenter || null;
  try {
    wordSegmenter = typeof Intl !== 'undefined' && Intl.Segmenter
      ? new Intl.Segmenter('zh', { granularity: 'word' })
      : false;
  } catch {
    wordSegmenter = false;
  }
  return wordSegmenter || null;
}

/** 给 token 打上词编号：同一个词内的 token 共享 wordId，非词（标点/空格）为 -1 */
export function assignWordIds(tokens, para) {
  const seg = getWordSegmenter();
  if (!seg) return tokens;
  let segments;
  try {
    segments = Array.from(seg.segment(String(para || '')));
  } catch {
    return tokens;
  }
  const wordSegs = segments.filter((s) => s.isWordLike);
  if (!wordSegs.length) return tokens;
  for (const tok of tokens) {
    let wid = -1;
    // 优先匹配 token 起点所在词；再兜底看是否完全落在词内
    for (let k = 0; k < wordSegs.length; k++) {
      const w = wordSegs[k];
      const wStart = w.index;
      const wEnd = w.index + w.segment.length;
      if (tok.start >= wStart && tok.start < wEnd) { wid = k; break; }
      if (wStart > tok.start) break;
    }
    tok.wordId = wid;
  }
  return tokens;
}

/** 判断两个相邻 token 之间是否允许断行/断列（禁则核心） */
export function canBreakBetween(prev, next) {
  if (!prev || !next) return false;
  const prevChars = Array.from(prev.text);
  const nextChars = Array.from(next.text);
  const last = prevChars[prevChars.length - 1];
  const first = nextChars[0];
  if (LINE_END_FORBIDDEN.has(last)) return false;
  if (LINE_START_FORBIDDEN.has(first)) return false;
  return true;
}

function lastCharOf(tok) {
  const arr = Array.from(tok.text);
  return arr[arr.length - 1];
}

function breakPenalty(prev, next) {
  const last = lastCharOf(prev);
  if (prev.wordId !== undefined && prev.wordId >= 0 && prev.wordId === next.wordId) {
    return BREAK_COST_WORD;
  }
  if (SENTENCE_END.has(last)) return 0;
  if (CLAUSE_END.has(last)) return BREAK_COST_CLAUSE;
  if (QUOTE_END.has(last)) return 0.12;
  if (prev.kind === 'space' || next.kind === 'space') return 0.08;
  let p = BREAK_COST_CHAR;
  if (last && AWKWARD_LINE_END.has(last)) p += AWKWARD_END_COST;
  if (next.kind === 'char' && AWKWARD_LINE_START.has(next.text)) p += AWKWARD_START_COST;
  // 数量词/序数词尽量不拆：2024 年、第 1 话
  if (prev.kind === 'latin' && /^[0-9]+$/.test(prev.text) && next.kind === 'char' && MEASURE_WORDS.has(next.text)) {
    p += MEASURE_WORD_COST;
  }
  if (prev.kind === 'char' && prev.text === '第' && next.kind === 'latin' && /^[0-9]+$/.test(next.text)) {
    p += MEASURE_WORD_COST;
  }
  return p;
}

/** 行尾 token 若为可压缩句读，且本行略微超限，返回可压缩掉的宽度，否则 0 */
function squeezeAllowance(tok, lineAdv, limit) {
  if (!tok || lineAdv <= limit + 1e-6) return 0;
  const last = lastCharOf(tok);
  if (!SQUEEZABLE_END.has(last)) return 0;
  const over = lineAdv - limit;
  // 行尾句读最多压缩到 45%（即最多让出约 0.55 格）
  if (over > tok.advance * 0.55 + 1e-6) return 0;
  return over;
}

function greedyLines(tokens, limit) {
  // 兜底：DP 无解（极长不可拆 token 等）时按贪心尽量排，仍遵守禁则
  const lines = [];
  let cur = [];
  let curAdv = 0;
  for (const tok of tokens) {
    const adv = tok.advance;
    if (cur.length && curAdv + adv > limit + 1e-6) {
      const canBreak = canBreakBetween(cur[cur.length - 1], tok);
      if (!canBreak && cur.length > 1) {
        // 把当前行最后一个 token 挪到下一行，满足禁则
        const moved = cur.pop();
        curAdv -= moved.advance;
        lines.push(cur);
        cur = [moved, tok];
        curAdv = moved.advance + adv;
        continue;
      }
      lines.push(cur);
      cur = [];
      curAdv = 0;
    }
    cur.push(tok);
    curAdv += adv;
  }
  if (cur.length) lines.push(cur);
  return lines;
}

function layoutParagraphTokens(tokens, limit, maxLines) {
  // 把超过整行/整列宽度的不可拆 token 退化为逐字符
  const toks = [];
  for (const tok of tokens) {
    if (tok.advance > limit + 1e-6 && Array.from(tok.text).length > 1) {
      for (const ch of Array.from(tok.text)) toks.push({ ...tok, text: ch, kind: 'char', advance: tok.advance / Array.from(tok.text).length });
    } else {
      toks.push(tok);
    }
  }
  const m = toks.length;
  if (!m) return { lines: [] };
  const advs = toks.map((t) => t.advance);
  const prefix = [0];
  for (let i = 0; i < m; i++) prefix.push(prefix[i] + advs[i]);
  const total = prefix[m];
  if (total <= limit + 1e-6) return { lines: [toks] };

  const lastTok = toks[m - 1];
  const maxSqueeze = lastTok && SQUEEZABLE_END.has(lastCharOf(lastTok)) ? lastTok.advance * 0.55 : 0;
  const minK = Math.max(1, Math.ceil((total - maxSqueeze) / limit - 1e-9));
  const maxK = Math.min(m, minK + 4);
  const solve = (K) => {
    const INF = Infinity;
    const dp = Array.from({ length: K + 1 }, () => new Array(m + 1).fill(INF));
    const back = Array.from({ length: K + 1 }, () => new Array(m + 1).fill(-1));
    dp[0][0] = 0;
    for (let k = 1; k <= K; k++) {
      for (let i = 1; i <= m; i++) {
        for (let s = i - 1; s >= 0; s--) {
          const lineAdv = prefix[i] - prefix[s];
          if (lineAdv > limit + 1e-6) {
            // 仅允许行尾可压缩句读略微超限
            const allow = squeezeAllowance(toks[i - 1], lineAdv, limit);
            if (allow <= 0) break;
          }
          if (dp[k - 1][s] === INF) continue;
          if (s > 0 && !canBreakBetween(toks[s - 1], toks[s])) continue;
          if (i < m && !canBreakBetween(toks[i - 1], toks[i])) continue;
          const squeezed = lineAdv > limit + 1e-6;
          const effAdv = squeezed ? limit : lineAdv;
          const slackRatio = limit > 0 ? (limit - effAdv) / limit : 0;
          let cost = dp[k - 1][s] + slackRatio * slackRatio * BALANCE_WEIGHT + LINE_FIXED_COST;
          if (squeezed) cost += SQUEEZE_PENALTY;
          if (i < m) cost += breakPenalty(toks[i - 1], toks[i]);
          if (k === K && i === m && K > 1) {
            const count = i - s;
            if (count <= 1) cost += ORPHAN_LAST_LINE_COST;
            else if (count === 2) cost += WIDOW_LAST_LINE_COST;
          }
          if (cost < dp[k][i]) {
            dp[k][i] = cost;
            back[k][i] = s;
          }
        }
      }
    }
    return { cost: dp[K][m], back, K };
  };

  let best = null;
  for (let K = minK; K <= maxK; K++) {
    if (maxLines && K > maxLines && best) break;
    const res = solve(K);
    if (res.cost !== Infinity && (!best || res.cost < best.cost - 1e-9)) best = res;
  }
  if (!best) return { lines: greedyLines(toks.map((t) => ({ ...t })), limit) };

  const lines = [];
  let i = m;
  for (let k = best.K; k >= 1; k--) {
    const s = best.back[k][i];
    if (s < 0) break;
    const line = toks.slice(s, i).map((t) => ({ ...t }));
    // 记录压缩后的实际推进量，保证行/列不超出可用空间
    const lineSum = line.reduce((sum, t) => sum + t.advance, 0);
    if (lineSum > limit + 1e-6 && line.length) {
      const last = line[line.length - 1];
      const allow = squeezeAllowance(last, lineSum, limit);
      if (allow > 0) {
        last.squeezed = true;
        last.advance = Math.max(last.advance * 0.5, last.advance - allow);
      }
    }
    lines.unshift(line);
    i = s;
  }
  return { lines };
}

function tokenAdvanceFactory(writingMode, fontSize, measure) {
  const charStep = fontSize * 1.05;
  if (writingMode === 'vertical') {
    return (tok) => {
      if (tok.kind === 'space') return charStep * 0.5;
      if (tok.kind === 'latin' && Array.from(tok.text).length > 2) {
        return Math.max(charStep, measure(tok.text) + fontSize * 0.12);
      }
      return charStep;
    };
  }
  return (tok) => measure(tok.text);
}

/**
 * 计算整段文本的排版结果（纯函数，可注入宽度测量）。
 * 换行符 \n 为强制断列/断行；段落内自动按禁则 + 词边界 + 标点 + 均衡断行。
 * @returns {{ lines: Array<Array<{text:string,kind:string,advance:number,wordId?:number,squeezed?:boolean}>>, lineStep:number, charStep:number, mode:string }}
 */
export function layoutMangaText({
  text,
  writingMode = 'vertical',
  fontSize = 22,
  lineHeight = 1.2,
  maxAdvance,
  maxLines = Infinity,
  measure = null,
}) {
  const mode = writingMode === 'horizontal' ? 'horizontal' : 'vertical';
  const vertical = mode === 'vertical';
  const charStep = fontSize * 1.05;
  const lineStep = vertical ? fontSize * lineHeight : fontSize * (lineHeight + 0.05);
  const meas = measure || ((t) => estimateTextWidth(t, fontSize));
  const tokenAdv = tokenAdvanceFactory(mode, fontSize, meas);
  const limit = Math.max(1, Number(maxAdvance) || 1);
  const lines = [];
  for (const para of String(text || '').split(/\n/)) {
    const tokens = tokenizeText(para);
    if (!tokens.length) {
      lines.push([]);
      continue;
    }
    assignWordIds(tokens, para);
    for (const tok of tokens) tok.advance = tokenAdv(tok);
    const res = layoutParagraphTokens(tokens, limit, maxLines);
    lines.push(...res.lines);
  }
  return { lines, lineStep, charStep, mode };
}

/* ============================================================
   绘制
   ============================================================ */

const VERTICAL_ROTATE_RE = /[—…⋯「」『』（）()~～－\-〈〉《》ー]/;
const VERTICAL_SHIFT_RE = /[，。、；：]/;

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
  const baseFont = `${st.weight} ${fontSize}px ${st.fontCss}`;
  c.font = baseFont;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.lineJoin = 'round';
  c.fillStyle = st.fillColor;
  c.strokeStyle = st.strokeColor;
  c.lineWidth = strokeW;

  const vertical = box.writingMode === 'vertical';
  const measure = (t) => {
    c.font = baseFont;
    return c.measureText(t).width;
  };

  if (vertical) {
    const charStep = fontSize * 1.05;
    const layout = layoutMangaText({
      text,
      writingMode: 'vertical',
      fontSize,
      lineHeight: st.lineHeight,
      maxAdvance: Math.max(charStep, bh - 8 * scale),
      measure,
    });
    const { lines: cols, lineStep } = layout;
    const totalW = cols.length * lineStep;
    if (totalW > bw + 4 * scale) overflow = true;
    const startX = totalW / 2 - lineStep / 2;

    cols.forEach((col, colIdx) => {
      const x = startX - colIdx * lineStep;
      const colH = col.reduce((sum, tok) => sum + tok.advance, 0);
      let cursorY = -colH / 2;
      col.forEach((tok) => {
        const y = cursorY + tok.advance / 2;
        cursorY += tok.advance;
        c.save();
        c.translate(x, y);
        c.font = baseFont;
        const len = Array.from(tok.text).length;
        if (tok.kind === 'pair' || (tok.kind === 'latin' && len <= 2)) {
          c.font = `${st.weight} ${Math.round(fontSize * 0.78)}px ${st.fontCss}`;
        } else if (tok.kind === 'latin' && len > 2) {
          c.rotate(Math.PI / 2);
        } else if (VERTICAL_ROTATE_RE.test(tok.text)) {
          c.rotate(Math.PI / 2);
        } else if (VERTICAL_SHIFT_RE.test(tok.text)) {
          c.translate(fontSize * 0.24, -fontSize * 0.24);
        }
        if (strokeW > 0) c.strokeText(tok.text, 0, 0);
        c.fillText(tok.text, 0, 0);
        c.restore();
      });
    });
  } else {
    const layout = layoutMangaText({
      text,
      writingMode: 'horizontal',
      fontSize,
      lineHeight: st.lineHeight,
      maxAdvance: Math.max(fontSize, bw - 8 * scale),
      measure,
    });
    const { lines, lineStep } = layout;
    const totalH = lines.length * lineStep;
    if (totalH > bh + 4 * scale) overflow = true;
    const startY = -totalH / 2 + lineStep / 2;
    lines.forEach((line, idx) => {
      const y = startY + idx * lineStep;
      const lineText = line.map((t) => t.text).join('');
      c.font = baseFont;
      if (strokeW > 0) c.strokeText(lineText, 0, y);
      c.fillText(lineText, 0, y);
    });
  }
  c.restore();
  return { overflow };
}

/* ============================================================
   适框字号
   ============================================================ */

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
  const vertical = box.writingMode === 'vertical';

  if (measureCtx) measureCtx.font = `${st.weight} ${fontSize}px ${st.fontCss}`;
  const measure = measureCtx
    ? (t) => measureCtx.measureText(t).width
    : (t) => estimateTextWidth(t, fontSize);
  const layout = layoutMangaText({
    text,
    writingMode: vertical ? 'vertical' : 'horizontal',
    fontSize,
    lineHeight: st.lineHeight,
    maxAdvance: vertical ? usableH : usableW,
    measure,
  });
  if (vertical) {
    return layout.lines.length * fontSize * st.lineHeight <= usableW;
  }
  return layout.lines.length * fontSize * (st.lineHeight + 0.05) <= usableH;
}

export function autoFitBoxFont(box, imgW, imgH) {
  const txt = (box.translatedText || '').trim();
  if (!txt || !imgW || !imgH) return;
  const bw = box.w * imgW;
  const bh = box.h * imgH;
  const presetCap = (box.preset === 'shout' || box.preset === 'sfx') ? 36 : 26;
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
