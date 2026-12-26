import { layoutInShape, spanAt, profileCentroid } from './layout/shape.js';
import { estimateSafeExpandedRect } from './white-bubble.js';

export const FONT_FAMILIES = {
  // 优先汉化组字体包（基本字体 7 款：兰亭中黑/大黑、准雅宋/特雅宋、华康圆体 W5/W7/W9）。
  // 字体装在系统里（Windows 右键安装 / fontconfig）时浏览器可直接命中；缺字体时按顺序回退到系统字体。
  sans: '"FZLanTingHei-DB-GBK", "微软雅黑", "Microsoft YaHei", "PingFang SC", "HarmonyOS Sans SC", "Noto Sans CJK SC", sans-serif',
  serif: '"FZYaSong-M-GBK", "FZYaSong-H-GBK", "SimSun", "Songti SC", "Noto Serif CJK SC", serif',
  heavy: '"FZLanTingHei-EB-GBK", "FZLanTingHei-DB-GBK", "Microsoft YaHei", "Heiti SC", "PingFang SC", sans-serif',
  round: '"DFPYuanW7-GB", "DFPYuanW5-GB", "YouYuan", "STYuanti", "PingFang SC", "Microsoft YaHei", sans-serif',
};

export const PRESETS = {
  dialogue: { fontFamily: 'sans', weight: '600', fillColor: '#111111', strokeColor: '#ffffff', strokeWidth: 3, lineHeight: 1.2 },
  thought: { fontFamily: 'serif', weight: '400', fillColor: '#222222', strokeColor: '#ffffff', strokeWidth: 2, lineHeight: 1.25 },
  shout: { fontFamily: 'heavy', weight: '900', fillColor: '#000000', strokeColor: '#ffffff', strokeWidth: 5, lineHeight: 1.15 },
  sfx: { fontFamily: 'heavy', weight: '900', fillColor: '#111111', strokeColor: '#ffffff', strokeWidth: 6, lineHeight: 1.15 },
  // 空心字（白底黑边）：漫画里常见的「反白」强调字，与实心字混排形成层次
  hollow: { fontFamily: 'sans', weight: '700', fillColor: '#ffffff', strokeColor: '#111111', strokeWidth: 4, lineHeight: 1.2, textStyle: 'hollow' },
};

/**
 * 字形风格：
 * - solid  实心字：填充色 + 描边（默认气泡体）
 * - hollow 空心字：内部填底色、外圈粗描边（漫画「反白」字）
 * - mixed  混排：emphasisText 命中的片段走空心，其余走实心，形成主次层次
 */
export const TEXT_STYLES = {
  solid: { id: 'solid', label: '实心字', desc: '填充色实心 + 浅色描边' },
  hollow: { id: 'hollow', label: '空心字', desc: '内部底色 + 深色粗描边（反白）' },
  mixed: { id: 'mixed', label: '空心+实心混排', desc: '重点片段空心，其余实心' },
};

// 层次：0 无 / 1 投影 / 2 投影 + 白色描边光晕
export const TEXT_DEPTHS = {
  0: { id: 0, label: '无', desc: '单层文字' },
  1: { id: 1, label: '轻投影', desc: '文字下方一层柔和投影' },
  2: { id: 2, label: '投影+光晕', desc: '投影 + 白色外发光描边' },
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
    // 字形风格 / 层次
    textStyle: TEXT_STYLES[box?.textStyle] ? box.textStyle : (p.textStyle || 'solid'),
    // 空心字固定一套「内部底色 + 外框墨色」，不跟随实心字的填充/描边，
    // 这样在实心 / 空心之间切换时不会出现白字白底这类看不见的结果。
    hollowFillColor: box?.hollowFillColor || '#ffffff',
    hollowStrokeColor: box?.hollowStrokeColor || '#111111',
    emphasisText: String(box?.emphasisText || ''),
    textDepth: Number.isFinite(Number(box?.textDepth)) ? Number(box.textDepth) : (Number(p.textDepth) || 0),
    shadowColor: box?.shadowColor || p.shadowColor || 'rgba(0,0,0,0.42)',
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

/* ============================================================
   标点模型：横排 / 竖排分别处理
   - 竖排 ROTATE：成对引号、括号等需要转 90°，并贴到字格右侧
   - 竖排 CORNER：句读点（、。，：；！？）不旋转，贴到字格右上角
   - 横排：保持水平形态，只做「连续标点挤压」
   ============================================================ */

export const PUNCT_CLASS = { NORMAL: 'normal', ROTATE: 'rotate', CORNER: 'corner', UPRIGHT: 'upright' };

// 竖排需要转 90° 的字形：成对引号、括号、书名号、破折号、波浪号等
const ROTATE_PUNCT = new Set(Array.from('「」『』“”‘’()（）［］[]｛｝{}〈〉《》【】〔〕〖〗｟｠…‥—―–〜～ｰ－_＝＝'));
// 竖排需要贴到字格右上角的句读点
const CORNER_PUNCT = new Set(Array.from('、。，．：；'));
// 竖排正立居中的感叹/问号（避免被推到右上角造成悬空感）
const UPRIGHT_PUNCT = new Set(Array.from('！？!?'));
// 句读点中允许挤成半格的（句号/逗号/顿号/冒号/分号）；！？保留整格，避免读感变形
const CORNER_HALF = new Set(Array.from('、。，．：；'));
// 开 / 闭括号与引号：开括号贴字格右上，闭括号贴右下
const OPEN_PUNCT = new Set(Array.from('「『“‘（［｛〈《【〔〖｟([{<'));
const CLOSE_PUNCT = new Set(Array.from('」』”’）］｝〉》】〕〗｠)]}>'));
// 竖排专用 Unicode 呈现形（已按 Unicode 码位逐项校验；字体缺字时自动回退到旋转）
export const VERTICAL_FORMS = {
  '、': '︑', // U+FE11 vertical ideographic comma
  '。': '︒', // U+FE12 vertical ideographic full stop
  '，': '︐', // U+FE10 vertical comma
  '：': '︓', // U+FE13 vertical colon
  '；': '︔', // U+FE14 vertical semicolon
  '！': '︕', // U+FE15 vertical exclamation mark
  '？': '︖', // U+FE16 vertical question mark
  '…': '︙', // U+FE19 vertical horizontal ellipsis
  '‥': '︰', // U+FE30 vertical two dot leader
  '—': '︱', // U+FE31 vertical em dash
  '―': '︱', // U+FE31 vertical em dash fallback
  '（': '︵', // U+FE35 vertical left parenthesis
  '）': '︶', // U+FE36 vertical right parenthesis
  '｛': '︷', // U+FE37 vertical left curly bracket
  '｝': '︸', // U+FE38 vertical right curly bracket
  '〔': '︹', // U+FE39 vertical left tortoise shell bracket
  '〕': '︺', // U+FE3A vertical right tortoise shell bracket
  '【': '︻', // U+FE3B vertical left black lenticular bracket
  '】': '︼', // U+FE3C vertical right black lenticular bracket
  '《': '︽', // U+FE3D vertical left double angle bracket
  '》': '︾', // U+FE3E vertical right double angle bracket
  '〈': '︿', // U+FE3F vertical left angle bracket
  '〉': '﹀', // U+FE40 vertical right angle bracket
  '「': '﹁', // U+FE41 vertical left corner bracket
  '」': '﹂', // U+FE42 vertical right corner bracket
  '『': '﹃', // U+FE43 vertical left white corner bracket
  '』': '﹄', // U+FE44 vertical right white corner bracket
  '［': '﹇', // U+FE47 vertical left square bracket
  '］': '﹈', // U+FE48 vertical right square bracket
  '“': '﹁', // 中文竖排双引号映射为直角引号
  '”': '﹂',
  '‘': '﹃', // 中文竖排单引号映射为白直角引号
  '’': '﹄',
};

/** 判断一个字符的标点类别（横竖排共用分类表，落位规则按排向区分）。 */
export function classifyPunct(ch) {
  const c = Array.from(String(ch || ''))[0] || '';
  if (!c) return PUNCT_CLASS.NORMAL;
  if (UPRIGHT_PUNCT.has(c)) return PUNCT_CLASS.UPRIGHT;
  if (CORNER_PUNCT.has(c)) return PUNCT_CLASS.CORNER;
  if (ROTATE_PUNCT.has(c)) return PUNCT_CLASS.ROTATE;
  return PUNCT_CLASS.NORMAL;
}

/** 是否为任意标点（用于横排「连续标点挤压」）。 */
export function isPunctChar(ch) {
  return classifyPunct(ch) !== PUNCT_CLASS.NORMAL;
}

const BREAK_COST_WORD = 2.6; // 断在词内部（最不自然）
const BREAK_COST_CHAR = 0.55; // 断在词与词之间
const BREAK_COST_CLAUSE = 0.08; // 断在逗号/顿号等分句后
const AWKWARD_START_COST = 0.75; // 断在虚词/语气词前面
const PARTICLE_START_COST = 6.0; // 断在「的/了/着」前面：按组内标准视为列首违规，重罚（可避免时必避开，极窄框才会被迫）
const PARTICLE_START = new Set(Array.from('的了着'));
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
    if (
      pair === '！？' || pair === '？！' || pair === '！！' || pair === '？？'
      || pair === '!?' || pair === '?!' || pair === '!!' || pair === '??'
    ) {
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
  if (next.kind === 'char' && PARTICLE_START.has(next.text)) p += PARTICLE_START_COST;
  else if (next.kind === 'char' && AWKWARD_LINE_START.has(next.text)) p += AWKWARD_START_COST;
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

export function layoutParagraphTokens(tokens, limit, maxLines) {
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

/**
 * 变容量版断列 DP：limits[k] 是第 k 列（按阅读顺序）各自的可用长度。
 * 与 layoutParagraphTokens 的区别：椭圆/圆角气泡两侧列短、中间列长，
 * 不再把所有列压到最短列的统一容量，而是让每列吃满自己的剖面长度。
 * 要求恰好用满 limits.length 列（少列由外层按更少列数重试），放不下返回 { lines: [], valid: false }。
 */
export function layoutParagraphTokensVariable(tokens, limits, maxLines = Infinity) {
  const capList = (Array.isArray(limits) ? limits : [limits]).map((v) => Math.max(1, Number(v) || 1));
  const n = Math.min(capList.length, Number.isFinite(maxLines) ? Math.max(0, Math.floor(maxLines)) : capList.length);
  if (!n) return { lines: [], valid: false };
  const maxCap = Math.max(...capList.slice(0, n));
  // 超过任意一列容量的不可拆 token 退化为逐字符（与统一容量版一致）
  const toks = [];
  for (const tok of tokens) {
    const chars = Array.from(tok.text || '');
    if (tok.advance > maxCap + 1e-6 && chars.length > 1) {
      for (const ch of chars) toks.push({ ...tok, text: ch, kind: 'char', advance: tok.advance / chars.length });
    } else {
      toks.push(tok);
    }
  }
  const m = toks.length;
  if (m < n) return { lines: [], valid: false };
  const prefix = [0];
  for (let i = 0; i < m; i++) prefix.push(prefix[i] + toks[i].advance);

  const INF = Infinity;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(INF));
  const back = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(-1));
  dp[0][0] = 0;
  for (let k = 1; k <= n; k++) {
    const cap = capList[k - 1];
    for (let i = 1; i <= m; i++) {
      for (let s = i - 1; s >= 0; s--) {
        const lineAdv = prefix[i] - prefix[s];
        if (lineAdv > cap + 1e-6) {
          const allow = squeezeAllowance(toks[i - 1], lineAdv, cap);
          if (allow <= 0) break;
        }
        if (dp[k - 1][s] === INF) continue;
        if (s > 0 && !canBreakBetween(toks[s - 1], toks[s])) continue;
        if (i < m && !canBreakBetween(toks[i - 1], toks[i])) continue;
        const squeezed = lineAdv > cap + 1e-6;
        const effAdv = squeezed ? cap : lineAdv;
        const slackRatio = cap > 0 ? (cap - effAdv) / cap : 0;
        let cost = dp[k - 1][s] + slackRatio * slackRatio * BALANCE_WEIGHT + LINE_FIXED_COST;
        if (squeezed) cost += SQUEEZE_PENALTY;
        if (i < m) cost += breakPenalty(toks[i - 1], toks[i]);
        if (k === n && i === m && n > 1) {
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
  if (dp[n][m] === INF) return { lines: [], valid: false };
  const lines = [];
  let i = m;
  for (let k = n; k >= 1; k--) {
    const s = back[k][i];
    if (s < 0) return { lines: [], valid: false };
    const cap = capList[k - 1];
    const line = toks.slice(s, i).map((t) => ({ ...t }));
    const lineSum = line.reduce((sum, t) => sum + t.advance, 0);
    if (lineSum > cap + 1e-6 && line.length) {
      const last = line[line.length - 1];
      const allow = squeezeAllowance(last, lineSum, cap);
      if (allow > 0) {
        last.squeezed = true;
        last.advance = Math.max(last.advance * 0.5, last.advance - allow);
      }
    }
    lines.unshift(line);
    i = s;
  }
  return { lines, cost: dp[n][m], valid: true };
}

function tokenAdvanceFactory(writingMode, fontSize, measure) {
  const charStep = fontSize * 1.05;
  if (writingMode === 'vertical') {
    return (tok) => {
      if (tok.kind === 'space') return charStep * 0.5;
      if (tok.kind === 'latin' && Array.from(tok.text).length > 2) {
        return Math.max(charStep, measure(tok.text) + fontSize * 0.12);
      }
      // 竖排句读点挤半格（詰め）：墨迹贴在字格右上角，后字紧跟
      if (tok.kind === 'char' && CORNER_HALF.has(Array.from(tok.text)[0] || '')) {
        return charStep * 0.5;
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
    if (mode === 'horizontal') {
      // 横排「连续标点挤压」：后一个标点只占半格，字形同步横向压扁，避免与前字重叠
      for (let i = 1; i < tokens.length; i++) {
        const prev = tokens[i - 1];
        const cur = tokens[i];
        if (cur.kind !== 'char' || prev.kind !== 'char') continue;
        if (!isPunctChar(cur.text) || !isPunctChar(prev.text)) continue;
        cur.advance = Math.min(cur.advance, fontSize * 0.5);
        cur.condensed = true;
      }
    }
    const res = layoutParagraphTokens(tokens, limit, maxLines);
    lines.push(...res.lines);
  }
  return { lines, lineStep, charStep, mode };
}

/* ============================================================
   绘制
   ============================================================ */

/* ------------------------------------------------------------
   竖排字形落位
   ------------------------------------------------------------ */

/** 参考测量字号：墨迹盒按此字号测量后按比例缩放到实际字号 */
const INK_REF_PX = 100;
const inkCache = new Map();
let inkCanvas = null;

/** 量一个字符的墨迹盒（相对对齐点），字体缺字时返回 null。 */
export function measureInkBox(ch, weight, fontCss) {
  const key = `${weight}|${fontCss}|${ch}`;
  if (inkCache.has(key)) return inkCache.get(key);
  let box = null;
  if (typeof document !== 'undefined' && ch) {
    if (!inkCanvas) {
      inkCanvas = document.createElement('canvas');
      inkCanvas.width = 240;
      inkCanvas.height = 240;
    }
    const ctx = inkCanvas.getContext('2d', { willReadFrequently: true });
    // 必须铺白底再取像素：透明像素的 RGB 为 0，会被当成墨迹把整块画布算成字形
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 240, 240);
    ctx.font = `${weight} ${INK_REF_PX}px ${fontCss}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#000';
    ctx.fillText(ch, 120, 120);
    const data = ctx.getImageData(0, 0, 240, 240).data;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let y = 0; y < 240; y++) {
      for (let x = 0; x < 240; x++) {
        if (data[(y * 240 + x) * 4] < 128) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    if (x1 >= x0) box = { x0: x0 - 120, x1: x1 - 120, y0: y0 - 120, y1: y1 - 120 };
  }
  inkCache.set(key, box);
  return box;
}

/** 缺字（豆腐块）判定：与私用区字符的墨迹盒一致即视为字体没有该字形。 */
function isMissingGlyph(ch, weight, fontCss) {
  const box = measureInkBox(ch, weight, fontCss);
  if (!box) return true;
  const ref = measureInkBox('\uE0FF', weight, fontCss);
  if (!ref) return false;
  return Math.abs(box.x0 - ref.x0) < 1.5 && Math.abs(box.x1 - ref.x1) < 1.5
    && Math.abs(box.y0 - ref.y0) < 1.5 && Math.abs(box.y1 - ref.y1) < 1.5;
}

/**
 * 计算竖排下一个 token 的字形与落位。
 * 返回 { display, rotate, dx, dy, fontSize }
 * - display：实际绘制的字符（优先 Unicode 竖排呈现形，缺字回退原字 + 旋转）
 * - rotate：是否需要把字形顺时针转 90°
 * - dx/dy：把墨迹摆到目标区域的位移
 */
export function planVerticalGlyph(token, opts = {}) {
  const {
    fontSize = 22,
    weight = '600',
    fontCss = FONT_FAMILIES.sans,
    drawX = 0,
    drawY = 0,
    columnRight = 0,
    cellTop = 0,
    cellBottom = 0,
  } = opts;
  const raw = Array.from(String(token.text || ''))[0] || '';
  const cls = classifyPunct(raw);
  const margin = Math.max(1, fontSize * 0.06);
  const out = { display: raw, rotate: false, dx: 0, dy: 0, fontSize, cls };

  if (cls === PUNCT_CLASS.NORMAL) return out;

  // 优先使用 Unicode 竖排呈现形；字体缺失 U+FE10-U+FE19/U+FE30 时启用几何回退或旋转，避免豆腐块
  let display = raw;
  const form = VERTICAL_FORMS[raw];
  if (form && !isMissingGlyph(form, weight, fontCss)) {
    display = form;
  } else if (form && (raw === '…' || raw === '‥' || raw === '：' || raw === '；' || raw === '。' || raw === '、' || raw === '，')) {
    out.geometricFallback = raw;
    if (cls === PUNCT_CLASS.ROTATE) out.rotate = true;
  } else if (cls === PUNCT_CLASS.ROTATE) {
    out.rotate = true;
  }
  out.display = display;

  const box = measureInkBox(display, weight, fontCss);
  if (!box) return out;
  const k = fontSize / INK_REF_PX;
  let ink = { x0: box.x0 * k, x1: box.x1 * k, y0: box.y0 * k, y1: box.y1 * k };
  if (out.rotate) {
    // 顺时针转 90°：(x,y) -> (-y,x)
    ink = { x0: -box.y1 * k, x1: -box.y0 * k, y0: box.x0 * k, y1: box.x1 * k };
  }

  const isOpen = OPEN_PUNCT.has(raw);
  const isClose = CLOSE_PUNCT.has(raw);
  if (isOpen || isClose) {
    // 成对引号 / 括号：贴字格右缘；开括号在格顶、闭括号在格底
    const targetRight = columnRight - margin;
    const dx = targetRight - drawX - ink.x1;
    if (isClose) {
      const targetBottom = cellBottom - margin;
      out.dx = dx;
      out.dy = targetBottom - drawY - ink.y1;
    } else {
      const targetTop = cellTop + margin;
      out.dx = dx;
      out.dy = targetTop - drawY - ink.y0;
    }
    return out;
  }
  if (cls === PUNCT_CLASS.CORNER) {
    // 句读点：贴字格右上角（不旋转）
    const targetRight = columnRight - margin;
    out.dx = targetRight - drawX - ink.x1;
    out.dy = cellTop - drawY - ink.y0;
    return out;
  }
  // 破折号 / 竖省略号等：格内居中
  out.dx = -(ink.x0 + ink.x1) / 2;
  out.dy = -(ink.y0 + ink.y1) / 2;
  return out;
}

const GEOMETRIC_PUNCT_SUPPORTED = new Set(['…', '‥', '：', '；', '。', '、', '，']);

/**
 * 字体缺少竖排呈现形（U+FE10-U+FE19 / U+FE30）时的几何矢量回退绘制。
 * 返回 true 表示已用 Canvas 几何图元绘制，调用方无需再 fillText 避免豆腐块。
 *
 * 落位说明：几何图元自带相对字格中心的偏移（句读点偏右上、竖省略号竖排三点），
 * 画在字格原点即可；**不要**再叠加 planVerticalGlyph 的 dx/dy——
 * 那组位移是按「原字墨迹盒」算的，叠上去会把标点推出字格。
 */
export function drawGeometricVerticalPunct(ctx, ch, fontSize, st = {}, { scale = 1 } = {}) {
  if (!ctx || typeof ctx.arc !== 'function' || typeof ctx.beginPath !== 'function' || !GEOMETRIC_PUNCT_SUPPORTED.has(ch)) return false;
  const r = Math.max(1, fontSize * 0.085);
  const fill = st.fillColor || '#111111';
  const stroke = st.strokeColor || '#ffffff';
  const sw = Math.max(0, (st.strokeWidth || 0) * scale);

  const drawDot = (cx, cy, rad) => {
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    if (sw > 0) {
      ctx.lineWidth = sw;
      ctx.strokeStyle = stroke;
      ctx.stroke();
    }
    ctx.fillStyle = fill;
    ctx.fill();
  };

  ctx.save();
  if (ch === '…') {
    const step = fontSize * 0.28;
    drawDot(0, -step, r);
    drawDot(0, 0, r);
    drawDot(0, step, r);
  } else if (ch === '‥') {
    const step = fontSize * 0.2;
    drawDot(0, -step, r);
    drawDot(0, step, r);
  } else if (ch === '：') {
    const step = fontSize * 0.16;
    drawDot(-step, 0, r * 1.05);
    drawDot(step, 0, r * 1.05);
  } else if (ch === '；') {
    const step = fontSize * 0.16;
    drawDot(-step, 0, r * 1.05);
    drawDot(step, -r * 0.3, r * 1.05);
    ctx.beginPath();
    ctx.moveTo(step + r * 0.6, -r * 0.1);
    ctx.quadraticCurveTo(step + r * 0.8, r * 2.1, step - r * 1.1, r * 2.4);
    ctx.lineWidth = Math.max(1, r * 0.9);
    ctx.lineCap = 'round';
    ctx.strokeStyle = fill;
    ctx.stroke();
  } else if (ch === '。') {
    ctx.beginPath();
    ctx.arc(fontSize * 0.24, -fontSize * 0.24, r * 1.35, 0, Math.PI * 2);
    ctx.lineWidth = Math.max(1, fontSize * 0.06);
    ctx.strokeStyle = fill;
    ctx.stroke();
  } else if (ch === '、') {
    ctx.beginPath();
    ctx.moveTo(fontSize * 0.14, -fontSize * 0.34);
    ctx.quadraticCurveTo(fontSize * 0.26, -fontSize * 0.22, fontSize * 0.32, -fontSize * 0.1);
    ctx.lineWidth = Math.max(1.2, fontSize * 0.09);
    ctx.lineCap = 'round';
    ctx.strokeStyle = fill;
    ctx.stroke();
  } else if (ch === '，') {
    const cx = fontSize * 0.24;
    const cy = -fontSize * 0.26;
    drawDot(cx, cy, r * 1.1);
    ctx.beginPath();
    ctx.moveTo(cx + r * 0.7, cy + r * 0.2);
    ctx.quadraticCurveTo(cx + r * 0.9, cy + r * 2.2, cx - r * 0.9, cy + r * 2.5);
    ctx.lineWidth = Math.max(1, r * 0.9);
    ctx.lineCap = 'round';
    ctx.strokeStyle = fill;
    ctx.stroke();
  }
  ctx.restore();
  return true;
}

/* ------------------------------------------------------------
   字形风格绘制（实心 / 空心 / 混排 + 层次）
   ------------------------------------------------------------ */

/** 计算混排模式下的强调片段区间（UTF-16 偏移）。 */
export function emphasisRanges(text, emphasisText) {
  const s = String(text || '');
  const key = String(emphasisText || '').trim();
  if (!key) {
    const first = Array.from(s)[0];
    if (!first) return [];
    return [{ start: 0, end: first.length }];
  }
  const ranges = [];
  let from = 0;
  while (from <= s.length) {
    const idx = s.indexOf(key, from);
    if (idx < 0) break;
    ranges.push({ start: idx, end: idx + key.length });
    from = idx + Math.max(1, key.length);
  }
  return ranges;
}

/** token 是否落在强调区间内（按重叠比例判定）。 */
function tokenIsEmphasis(tok, ranges) {
  if (!ranges || !ranges.length) return false;
  const start = tok.start ?? 0;
  const end = tok.end ?? start;
  const len = Math.max(1, end - start);
  for (const r of ranges) {
    const overlap = Math.min(end, r.end) - Math.max(start, r.start);
    if (overlap > 0 && overlap / len >= 0.5) return true;
  }
  return false;
}

/**
 * 绘制一段字形（可带层次）。
 * hollow=true 时走「空心字」：先粗描边再填内部底色，留下反白字框。
 */
function paintTextRun(c, text, st, opts = {}) {
  const { fontSize, hollow = false, scale = 1, depth = 0 } = opts;
  const baseFont = `${st.weight} ${fontSize}px ${st.fontCss}`;
  c.font = baseFont;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.lineJoin = 'round';
  c.lineCap = 'round';

  if (depth >= 1) {
    c.save();
    c.fillStyle = st.shadowColor;
    c.translate(Math.max(1, fontSize * 0.055), Math.max(1, fontSize * 0.07));
    c.fillText(text, 0, 0);
    c.restore();
    c.font = baseFont;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
  }
  if (depth >= 2) {
    c.save();
    c.strokeStyle = 'rgba(255,255,255,0.92)';
    c.lineWidth = Math.max(2, fontSize * 0.14);
    c.strokeText(text, 0, 0);
    c.restore();
    c.font = baseFont;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
  }

  if (hollow) {
    const hollowW = Math.max(2, st.strokeWidth * (fontSize / 22) * 1.5);
    c.strokeStyle = st.hollowStrokeColor || st.strokeColor;
    c.lineWidth = hollowW;
    c.strokeText(text, 0, 0);
    c.fillStyle = st.hollowFillColor;
    c.fillText(text, 0, 0);
    return;
  }

  const strokeW = Math.max(0, st.strokeWidth * scale);
  if (strokeW > 0) {
    c.strokeStyle = st.strokeColor;
    c.lineWidth = strokeW;
    c.strokeText(text, 0, 0);
  }
  c.fillStyle = st.fillColor;
  c.fillText(text, 0, 0);
}

/** 该框整体是否走空心渲染。 */
function isHollowBox(st) {
  return st.textStyle === 'hollow';
}

/** 混排模式下某个 token 是否空心。 */
function isHollowToken(st, tok, ranges) {
  if (st.textStyle === 'hollow') return true;
  if (st.textStyle !== 'mixed') return false;
  return tokenIsEmphasis(tok, ranges);
}

/** 计算矩形气泡的安全排版区域（自适应留白：避免小框被过度压缩，大框保留弧线缓冲）。 */
export function computeSafeTextBox(bw, bh, writingMode = 'vertical') {
  const vertical = writingMode !== 'horizontal';
  const padRatioX = vertical ? 0.12 : 0.14;
  const padRatioY = vertical ? 0.14 : 0.12;
  const padX = Math.min(24, Math.max(6, bw * padRatioX));
  const padY = Math.min(24, Math.max(6, bh * padRatioY));
  return {
    padX,
    padY,
    usableW: Math.max(12, bw - padX),
    usableH: Math.max(12, bh - padY),
  };
}

function drawTypesetTextRect(c, box, canvasW, canvasH, scale = 1) {
  const bx = box.x * canvasW;
  const by = box.y * canvasH;
  const bw = box.w * canvasW;
  const bh = box.h * canvasH;
  const text = String(box.translatedText || '').trim();
  if (!text) return { overflow: false };

  const st = resolveBoxStyle(box);
  const fontSize = Math.max(10, Math.round(st.fontSize * scale));
  const rotation = st.rotation * (Math.PI / 180);
  let overflow = false;
  const ranges = st.textStyle === 'mixed' ? emphasisRanges(text, st.emphasisText) : [];
  const vertical = box.writingMode === 'vertical';
  const safeBox = computeSafeTextBox(bw, bh, vertical ? 'vertical' : 'horizontal');
  const clipPad = Math.max(2, Math.ceil((st.strokeWidth || 0) * scale));

  c.save();
  // 防串框硬裁剪：文字溢出时绝不越界覆盖相邻气泡或画面线条
  if (typeof c.beginPath === 'function' && typeof c.rect === 'function' && typeof c.clip === 'function') {
    c.beginPath();
    c.rect(bx - clipPad, by - clipPad, bw + clipPad * 2, bh + clipPad * 2);
    c.clip();
  }
  c.translate(bx + bw / 2, by + bh / 2);
  if (rotation !== 0) c.rotate(rotation);
  const baseFont = `${st.weight} ${fontSize}px ${st.fontCss}`;
  c.font = baseFont;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.lineJoin = 'round';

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
      maxAdvance: Math.max(charStep, safeBox.usableH),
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
        const cellTop = cursorY;
        const cellBottom = cursorY + tok.advance;
        const y = cellTop + tok.advance / 2;
        cursorY = cellBottom;
        const len = Array.from(tok.text).length;
        const isLatin = tok.kind === 'latin';
        const isPair = tok.kind === 'pair';
        const runFont = (isPair || (isLatin && len <= 2))
          ? Math.round(fontSize * 0.78)
          : fontSize;

        c.save();
        c.translate(x, y);
        c.font = `${st.weight} ${runFont}px ${st.fontCss}`;

        let display = tok.text;
        let rotate = false;
        let dx = 0;
        let dy = 0;
        let geoPunct = null;
        if (isPair || (isLatin && len <= 2)) {
          // 纵中横：短英文 / 成对标点整体横排，不参与竖排标点落位
          rotate = false;
        } else if (isLatin) {
          rotate = true;
        } else {
          const plan = planVerticalGlyph(tok, {
            fontSize: runFont,
            weight: st.weight,
            fontCss: st.fontCss,
            drawX: x,
            drawY: y,
            columnRight: x + fontSize / 2,
            cellTop,
            cellBottom,
          });
          display = plan.display;
          rotate = plan.rotate;
          dx = plan.dx;
          dy = plan.dy;
          geoPunct = plan.geometricFallback || null;
        }
        if (geoPunct && drawGeometricVerticalPunct(c, geoPunct, runFont, st, { scale })) {
          c.restore();
          return;
        }
        if (dx || dy) c.translate(dx, dy);
        if (rotate) c.rotate(Math.PI / 2);
        paintTextRun(c, display, st, {
          fontSize: runFont,
          hollow: isHollowToken(st, tok, ranges),
          scale,
          depth: st.textDepth,
        });
        c.restore();
      });
    });
  } else {
    const layout = layoutMangaText({
      text,
      writingMode: 'horizontal',
      fontSize,
      lineHeight: st.lineHeight,
      maxAdvance: Math.max(fontSize, safeBox.usableW),
      measure,
    });
    const { lines, lineStep } = layout;
    const totalH = lines.length * lineStep;
    if (totalH > bh + 4 * scale) overflow = true;
    const startY = -totalH / 2 + lineStep / 2;
    lines.forEach((line, idx) => {
      const y = startY + idx * lineStep;
      // 同一行内按 token 逐段绘制：混排时逐段判断实心 / 空心，连续标点按挤压后的推进量排布
      const totalW = line.reduce((sum, tok) => sum + tok.advance, 0);
      let x = -totalW / 2;
      line.forEach((tok) => {
        const w = tok.advance;
        c.save();
        c.translate(x + w / 2, y);
        c.font = baseFont;
        if (tok.condensed) {
          // 标点挤压：按墨迹把字形摆进半格，避免与前后字重叠（不做字形变形）
          const ink = measureInkBox(tok.text, st.weight, st.fontCss);
          if (ink) {
            const k = fontSize / INK_REF_PX;
            c.translate(-(ink.x0 + ink.x1) * k / 2, 0);
          }
        }
        paintTextRun(c, tok.text, st, {
          fontSize,
          hollow: isHollowToken(st, tok, ranges),
          scale,
          depth: st.textDepth,
        });
        c.restore();
        x += w;
      });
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
  const vertical = box.writingMode === 'vertical';
  const safe = computeSafeTextBox(bw, bh, vertical ? 'vertical' : 'horizontal');
  const usableW = Math.max(fontSize, safe.usableW);
  const usableH = Math.max(fontSize, safe.usableH);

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

function autoFitBoxFontRect(box, imgW, imgH) {
  const txt = (box.translatedText || '').trim();
  if (!txt || !imgW || !imgH) return;
  const bw = box.w * imgW;
  const bh = box.h * imgH;
  const minDim = Math.min(bw, bh);
  // 自适应上限：按预设与气泡尺寸等比放宽，避免标题/拟声/大喊框被过严的 30px 上限压小，同时受 fitsInsideBox 严格约束不溢出
  let maxTry;
  if (box.preset === 'title' || box.preset === 'sfx') {
    maxTry = Math.min(120, Math.max(24, Math.round(minDim * 0.65)));
  } else if (box.preset === 'shout') {
    maxTry = Math.min(96, Math.max(20, Math.round(minDim * 0.55)));
  } else {
    const baseCap = 34;
    const scaledCap = minDim >= 160 ? Math.min(60, Math.round(minDim * 0.34)) : baseCap;
    maxTry = Math.min(Math.max(baseCap, scaledCap), Math.max(14, Math.round(minDim * 0.45)));
  }
  let chosen = 12;
  for (let fs = maxTry; fs >= 12; fs--) {
    if (fitsInsideBox(box, fs, bw, bh)) {
      chosen = fs;
      break;
    }
  }
  box.fontSize = chosen;
}

/* ============================================================
   形状感知排版（layout v2）：以气泡安全区剖面为容器
   box.shape.profile 存在时启用；否则回退到矩形版（v1）。
   设计见 docs/REFACTOR_PLAN_2026-12-24.md §3.2
   ============================================================ */

export function hasShapeProfile(box) {
  const p = box?.shape?.profile;
  return Boolean(p && Array.isArray(p.yTop) && p.yTop.length && Array.isArray(p.yBot) && p.yBot.length);
}

function shapeMeasure(st, fontSize) {
  if (measureCtx) {
    measureCtx.font = `${st.weight} ${fontSize}px ${st.fontCss}`;
    return (t) => measureCtx.measureText(t).width;
  }
  return (t) => estimateTextWidth(t, fontSize);
}

function sliceProfile(profile, vertical, offPx) {
  const step = profile.step || 2;
  const k = Math.max(0, Math.round(offPx / step));
  if (vertical) {
    return {
      ...profile,
      yTop: profile.yTop.slice(k),
      yBot: profile.yBot.slice(k),
      w: Math.max(0, (profile.w || 0) - k * step),
    };
  }
  return {
    ...profile,
    xLeft: profile.xLeft.slice(k),
    xRight: profile.xRight.slice(k),
    h: Math.max(0, (profile.h || 0) - k * step),
  };
}

/**
 * 在气泡剖面里排整段文本。
 * @returns {{cols: Array<{tokens:Array,x:number,top:number,bot:number,height:number,cap:number}>, valid:boolean, fill:number, charStep:number, lineStep:number}}
 */
export function layoutShapeText({ text, vertical, fontSize, lineHeight = 1.2, profile, measure, maxCols = 16 }) {
  const mode = vertical ? 'vertical' : 'horizontal';
  const adv = tokenAdvanceFactory(mode, fontSize, measure);
  const charStep = vertical ? fontSize * 1.05 : fontSize;
  const lineStep = vertical ? fontSize * lineHeight : fontSize * (lineHeight + 0.05);
  const paras = String(text || '').split(/\n/).map((p) => p.trim()).filter(Boolean);
  if (!paras.length) return { cols: [], valid: true, fill: 0, charStep, lineStep };

  const cols = [];
  let valid = true;
  let fillSum = 0;
  let fillN = 0;
  let offset = 0;
  for (const para of paras) {
    const toks = tokenizeText(para);
    if (!toks.length) continue;
    assignWordIds(toks, para);
    for (const t of toks) t.advance = adv(t);
    const prof = offset > 0 ? sliceProfile(profile, vertical, offset) : profile;
    const res = layoutInShape({
      tokens: toks,
      vertical,
      fontSize,
      lineHeight,
      profile: prof,
      dpLayout: layoutParagraphTokens,
      dpLayoutVar: layoutParagraphTokensVariable,
      maxCols,
    });
    if (!res.valid || !res.cols.length) { valid = false; break; }
    for (const c of res.cols) cols.push({ ...c, x: c.x + offset });
    fillSum += res.fill * res.n;
    fillN += res.n;
    offset += res.n * lineStep;
    if (offset > (vertical ? profile.w : profile.h) + 1) { valid = false; break; }
  }
  return { cols, valid, fill: fillN ? fillSum / fillN : 1, charStep, lineStep };
}

/** 适框字号（v2）：以原文字高为基准，在气泡剖面里找能放下的最大字号。 */
function autoFitBoxFontShape(box, imgW, imgH) {
  const text = String(box.translatedText || '').trim();
  if (!text || !imgW || !imgH) return;
  const st = resolveBoxStyle(box);
  const vertical = box.writingMode === 'vertical';
  const profile = box.shape.profile;
  const minDim = Math.max(8, Math.min(profile.w, profile.h));
  const glyphH = Number(box.src?.glyphH) || 0;
  const fs0 = glyphH > 0 ? glyphH / 0.88 : minDim * 0.14;
  const fsMin = Math.max(8, Math.round(fs0 * 0.55));
  const fsMax = Math.min(96, Math.max(fsMin, Math.round(fs0 * 1.25)), Math.round(minDim * 0.62));
  const start = Math.max(fsMin, Math.min(fsMax, Math.round(fs0)));

  const tryAt = (fs) => {
    const lay = layoutShapeText({
      text, vertical, fontSize: fs, lineHeight: st.lineHeight, profile, measure: shapeMeasure(st, fs),
    });
    return lay.valid && lay.cols.length ? lay : null;
  };

  let chosen = null;
  for (let fs = start; fs >= fsMin; fs--) {
    const lay = tryAt(fs);
    if (lay) { chosen = { fs, lay, fit: fs === start ? 'auto' : 'shrunk' }; break; }
  }
  if (!chosen) {
    box.fontSize = fsMin;
    box.layoutOverflow = true;
    box.layout = { fontSize: fsMin, fit: 'manual', overflow: true };
    return;
  }
  // 气泡明显富余（空置率高）时尝试放大，但不超过原文字高 1.25 倍
  if (chosen.lay.fill > 0.55) {
    for (let fs = chosen.fs + 1; fs <= fsMax; fs++) {
      const lay = tryAt(fs);
      if (lay && lay.fill <= 0.55) { chosen = { fs, lay, fit: 'grown' }; break; }
    }
  }
  box.fontSize = chosen.fs;
  box.layoutOverflow = false;
  box.layout = {
    fontSize: chosen.fs,
    fit: chosen.fit,
    overflow: false,
    fill: Number(chosen.lay.fill.toFixed(3)),
    cols: chosen.lay.cols.length,
  };
}

function drawTypesetTextShape(c, box, canvasW, canvasH, scale = 1) {
  const bx = box.x * canvasW;
  const by = box.y * canvasH;
  const bw = box.w * canvasW;
  const bh = box.h * canvasH;
  const text = String(box.translatedText || '').trim();
  if (!text) return { overflow: false };

  const st = resolveBoxStyle(box);
  const vertical = box.writingMode === 'vertical';
  const profile = box.shape.profile;
  const rotation = st.rotation * (Math.PI / 180);
  const ranges = st.textStyle === 'mixed' ? emphasisRanges(text, st.emphasisText) : [];
  // 无气泡（压在画面上）：自动加投影 + 白色光晕保证可读（不改框数据）
  const depth = box.shape.kind === 'none' ? Math.max(2, st.textDepth) : st.textDepth;

  const k = profile.w ? bw / profile.w : 1; // 剖面像素 → 画布像素
  const fsImg = Math.max(10, Number(st.fontSize) || 22);
  const fontSize = Math.max(8, Math.round(fsImg * k));
  const baseFont = `${st.weight} ${fontSize}px ${st.fontCss}`;

  c.save();
  c.font = baseFont;
  const measure = (t) => { c.font = `${st.weight} ${fsImg}px ${st.fontCss}`; return c.measureText(t).width; };
  const layout = layoutShapeText({ text, vertical, fontSize: fsImg, lineHeight: st.lineHeight, profile, measure });
  const overflow = !layout.valid || layout.cols.some((col) => col.height > col.cap + 1);
  // 度量 v2：字格越界数 + 断行违规（列首助词/标点、孤字列），供 shape-report 统计
  let cellsTotal = 0;
  let cellsOut = 0;
  const violations = [];
  if (layout.valid) {
    for (let ci = 0; ci < layout.cols.length; ci++) {
      const col = layout.cols[ci];
      let cursor = (col.top + col.bot) / 2 - col.height / 2;
      for (const tok of col.tokens) {
        cellsTotal += 1;
        if (cursor < col.top - 0.5 || cursor + tok.advance > col.bot + 0.5) cellsOut += 1;
        cursor += tok.advance;
      }
      // 列首规则只约束「断出来的列」（第 0 列开头是原文本自然起点，不算违规）
      const first = ci > 0 ? col.tokens[0] : null;
      if (first) {
        const ch = Array.from(String(first.text || ''))[0] || '';
        if ('的了着'.includes(ch)) violations.push({ type: 'lineStartParticle', ch });
        if (isPunctChar(ch)) violations.push({ type: 'lineStartPunct', ch });
        if (layout.cols.length > 1 && ci > 0 && col.tokens.length === 1 && Array.from(String(first.text || '')).length <= 1) {
          violations.push({ type: 'orphanCol', ch });
        }
      }
    }
  }

  const clipPad = Math.max(2, Math.ceil((st.strokeWidth || 0) * scale));
  if (typeof c.beginPath === 'function' && typeof c.rect === 'function' && typeof c.clip === 'function') {
    c.beginPath();
    c.rect(bx - clipPad, by - clipPad, bw + clipPad * 2, bh + clipPad * 2);
    c.clip();
  }
  c.translate(bx + bw / 2, by + bh / 2);
  if (rotation !== 0) c.rotate(rotation);
  c.lineJoin = 'round';

  for (const col of layout.cols) {
    if (vertical) {
      const x = col.x * k - bw / 2;
      let cursorY = ((col.top + col.bot) / 2 - col.height / 2) * k - bh / 2;
      for (const tok of col.tokens) {
        const cellTop = cursorY;
        const cellBottom = cursorY + tok.advance * k;
        const y = (cellTop + cellBottom) / 2;
        cursorY = cellBottom;
        const len = Array.from(tok.text).length;
        const isLatin = tok.kind === 'latin';
        const isPair = tok.kind === 'pair';
        const runFont = (isPair || (isLatin && len <= 2)) ? Math.round(fontSize * 0.78) : fontSize;
        c.save();
        c.translate(x, y);
        c.font = `${st.weight} ${runFont}px ${st.fontCss}`;
        let display = tok.text;
        let rotate = false;
        let dx = 0;
        let dy = 0;
        let geoPunct = null;
        if (isPair || (isLatin && len <= 2)) {
          rotate = false;
        } else if (isLatin) {
          rotate = true;
        } else {
          const plan = planVerticalGlyph(tok, {
            fontSize: runFont,
            weight: st.weight,
            fontCss: st.fontCss,
            drawX: x,
            drawY: y,
            columnRight: x + fontSize / 2,
            cellTop,
            cellBottom,
          });
          display = plan.display;
          rotate = plan.rotate;
          dx = plan.dx;
          dy = plan.dy;
          geoPunct = plan.geometricFallback || null;
        }
        if (geoPunct && drawGeometricVerticalPunct(c, geoPunct, runFont, st, { scale })) {
          c.restore();
          continue;
        }
        if (dx || dy) c.translate(dx, dy);
        if (rotate) c.rotate(Math.PI / 2);
        paintTextRun(c, display, st, {
          fontSize: runFont,
          hollow: isHollowToken(st, tok, ranges),
          scale,
          depth,
        });
        c.restore();
      }
    } else {
      // 横排：col.x 是行中心 y，top/bot 是该行可用左右界
      const y = col.x * k - bh / 2;
      let cursorX = ((col.top + col.bot) / 2 - col.height / 2) * k - bw / 2;
      for (const tok of col.tokens) {
        const w = tok.advance * k;
        c.save();
        c.translate(cursorX + w / 2, y);
        c.font = baseFont;
        if (tok.condensed) {
          const ink = measureInkBox(tok.text, st.weight, st.fontCss);
          if (ink) {
            const kk = fontSize / INK_REF_PX;
            c.translate(-(ink.x0 + ink.x1) * kk / 2, 0);
          }
        }
        paintTextRun(c, tok.text, st, {
          fontSize,
          hollow: isHollowToken(st, tok, ranges),
          scale,
          depth,
        });
        c.restore();
        cursorX += w;
      }
    }
  }
  c.restore();
  return { overflow, violations, cellsTotal, cellsOut, cols: layout.cols.length };
}

/* ---------------- v1 / v2 调度 ---------------- */
export function drawTypesetText(c, box, canvasW, canvasH, scale = 1) {
  if (hasShapeProfile(box)) return drawTypesetTextShape(c, box, canvasW, canvasH, scale);
  return drawTypesetTextRect(c, box, canvasW, canvasH, scale);
}

export function autoFitBoxFont(box, imgW, imgH) {
  if (hasShapeProfile(box)) return autoFitBoxFontShape(box, imgW, imgH);
  return autoFitBoxFontRect(box, imgW, imgH);
}

/**
 * 安全扩框后的文字排版区域（只向纯白气泡内部外扩，遇黑边/网点/邻框自动停止）。
 * 未传入像素数据时直接回退为常规 computeSafeTextBox。
 */
export function computeExpandedTextBox(box, imageData, imgW, imgH, otherBoxes = [], opts = {}) {
  if (!box || !imgW || !imgH) return null;
  let targetBox = box;
  if (imageData && imageData.data) {
    try {
      const expanded = estimateSafeExpandedRect(box, imageData.data, imgW, imgH, otherBoxes, opts);
      if (expanded && expanded.w >= box.w && expanded.h >= box.h) {
        targetBox = { ...box, x: expanded.x, y: expanded.y, w: expanded.w, h: expanded.h };
      }
    } catch {
      // 安全回退到原始框
    }
  }
  return computeSafeTextBox(targetBox.w * imgW, targetBox.h * imgH, targetBox.writingMode || 'vertical');
}
