/**
 * 形状感知排版（layout v2）—— 在气泡安全区的「列剖面」里排字。
 *
 * 剖面由 worker/segment.py 从气泡轮廓算出：
 *   竖排：每列 x 处的可用上下界 yTop[i]/yBot[i]（step 像素采样）
 *   横排：每行 y 处的可用左右界 xLeft[i]/xRight[i]
 *
 * 模型（对齐人工嵌字习惯，见 docs/REFACTOR_PLAN_2026-12-24.md §3.2）：
 *   1) 文字块是一个矩形块：n 列，每列等高 H（H 取「所有列可用高度的最小值」）；
 *   2) 块沿气泡的列轴质心居中；
 *   3) 每列在自己的 [yTop, yBot] 里垂直居中（不是所有列共用一条中心线）；
 *   4) 断列交给上层注入的 DP（禁则/词边界/标点挤压/均衡都复用现引擎）。
 *
 * 本模块不依赖 DOM，浏览器与 Node 单测共用。
 */

/** 列轴质心：按可用长度加权，真实气泡（椭圆/爆炸框）不会因尾巴把文字块带偏。 */
export function profileCentroid(profile, vertical) {
  const step = Number(profile?.step) || 2;
  const top = vertical ? profile?.yTop : profile?.xLeft;
  const bot = vertical ? profile?.yBot : profile?.xRight;
  if (!top || !bot || !top.length) return (vertical ? (profile?.w || 0) : (profile?.h || 0)) / 2;
  let sum = 0;
  let wsum = 0;
  for (let i = 0; i < top.length; i++) {
    const a = top[i];
    const b = bot[i];
    if (a < 0 || b < 0) continue;
    const len = b - a;
    if (len <= 0) continue;
    sum += (i * step + step / 2) * len;
    wsum += len;
  }
  if (!wsum) return (vertical ? (profile?.w || 0) : (profile?.h || 0)) / 2;
  return sum / wsum;
}

/**
 * 取 [lo, hi] 带宽内可用的主轴区间（各采样列取交集，保证整列字格都落在安全区内）。
 * 返回 { top, bot, len } 或 null（带宽内有一处出界即判不可用）。
 */
export function spanAt(profile, vertical, lo, hi) {
  const step = Number(profile?.step) || 2;
  const top = vertical ? profile?.yTop : profile?.xLeft;
  const bot = vertical ? profile?.yBot : profile?.xRight;
  if (!top || !bot || !top.length) return null;
  const n = top.length;
  let i0 = Math.max(0, Math.floor(lo / step));
  let i1 = Math.min(n - 1, Math.ceil(hi / step));
  if (i1 < i0) return null;
  let t = -Infinity;
  let b = Infinity;
  for (let i = i0; i <= i1; i++) {
    const a = top[i];
    const c = bot[i];
    if (a < 0 || c < 0) return null;
    if (a > t) t = a;
    if (c < b) b = c;
  }
  if (!(b > t)) return null;
  return { top: t, bot: b, len: b - t };
}

/**
 * 在剖面里排一段文本。
 *
 * @param {object} o
 * @param {Array} o.tokens      已带 advance 的 token（由 typeset.js 分词并度量）
 * @param {boolean} o.vertical  竖排 / 横排
 * @param {number} o.fontSize
 * @param {number} o.lineHeight
 * @param {object} o.profile    列/行剖面
 * @param {function} o.dpLayout (tokens, limitPx, maxLines) => { lines }  上层注入的 DP 断列（统一容量）
 * @param {function} [o.dpLayoutVar] (tokens, limitsPx[], maxLines) => { lines, valid }  变容量 DP（每列独立容量）
 * @param {number} [o.maxCols]
 * @param {number} [o.pad]      安全区额外内缩
 * @returns {{cols: Array<{x:number,top:number,bot:number,tokens:Array,height:number,cap:number}>, n:number, valid:boolean, fill:number, charStep:number, lineStep:number}}
 */
export function layoutInShape({
  tokens,
  vertical,
  fontSize,
  lineHeight = 1.2,
  profile,
  dpLayout,
  dpLayoutVar = null,
  maxCols = 16,
  pad = 2,
}) {
  const charStep = vertical ? fontSize * 1.05 : fontSize;
  const lineStep = vertical ? fontSize * lineHeight : fontSize * (lineHeight + 0.05);
  const T = tokens?.length || 0;
  const empty = { cols: [], n: 0, valid: !T, fill: 1, charStep, lineStep };
  if (!T || !profile) return empty;

  const perpW = vertical ? profile.w : profile.h;
  const cx0 = profileCentroid(profile, vertical);
  const maxN = Math.max(1, Math.min(maxCols, Math.floor(perpW / lineStep)));
  let best = null;

  for (let n = 1; n <= maxN; n++) {
    const spans = [];
    let ok = true;
    for (let j = 0; j < n; j++) {
      const c = vertical
        ? cx0 + ((n - 1) / 2) * lineStep - j * lineStep
        : cx0 - ((n - 1) / 2) * lineStep + j * lineStep;
      const sp = spanAt(profile, vertical, c - fontSize / 2, c + fontSize / 2);
      if (!sp) { ok = false; break; }
      const len = sp.len - pad * 2;
      if (len < charStep * 0.9) { ok = false; break; }
      spans.push({ center: c, top: sp.top, bot: sp.bot, len });
    }
    if (!ok) continue;

    // 生产路径走变容量 DP：每列用自己的剖面长度；未注入时保持旧的统一容量路径（单测/外部调用兼容）
    const varying = typeof dpLayoutVar === 'function';
    const H = varying ? 0 : Math.min(...spans.map((s) => s.len));
    let res;
    if (varying) {
      res = dpLayoutVar(tokens, spans.map((s) => s.len), n);
      // 必须正好用满 n 列：少用列的情况会由外层以更少列数重新居中求解
      if (!res || !res.lines || res.lines.length !== n) continue;
    } else {
      res = dpLayout(tokens, H, n);
      if (!res || !res.lines || !res.lines.length) continue;
      if (res.lines.length > n) continue; // DP 兜底贪心给出了超过 n 列 → 视为装不下
    }
    const used = res.lines.reduce((s, l) => s + l.length, 0);
    if (used < T) continue; // 这个列数装不下

    const heights = res.lines.map((l) => l.reduce((s, t) => s + (t.advance || 0), 0));
    const caps = res.lines.map((_, j) => (varying ? spans[j].len : H));
    let fill = 0;
    for (let j = 0; j < res.lines.length; j++) fill += caps[j] > 0 ? Math.max(0, caps[j] - heights[j]) / caps[j] : 0;
    fill /= Math.max(1, res.lines.length);

    const cols = res.lines.map((line, j) => ({
      tokens: line,
      x: spans[j].center,
      top: spans[j].top,
      bot: spans[j].bot,
      height: heights[j],
      cap: caps[j],
    }));
    // 列数固定代价 + 块内空置率（越贴合越好）+ 断行代价
    // + 文字块胖瘦比与气泡可用区胖瘦比的一致性（避免胖气泡里的文本被压成瘦长单列）
    // + 孤字列惩罚（最后一列只剩一个字时不好看）
    const usedCols = res.lines.length;
    const availMain = vertical ? (profile.h || 0) : (profile.w || 0);
    const blockH = varying ? Math.max(1, ...heights) : H;
    const blockRatio = (usedCols * lineStep) / blockH;
    const availRatio = perpW / Math.max(1, availMain);
    const ratioPenalty = availRatio > 0 && blockRatio > 0
      ? Math.abs(Math.log(blockRatio / availRatio)) * 0.8
      : 0;
    const orphan = usedCols > 1 && res.lines[usedCols - 1].length === 1 ? 1.2 : 0;
    const cost = usedCols * 0.12 + fill * 1.6 + (res.cost || 0) * 0.25 + ratioPenalty + orphan;
    const cand = { cols, n, valid: true, fill, cost, charStep, lineStep };
    // 按代价择优：不再"永远取最少列"（旧逻辑 n < best.n 会让胖气泡里的短文本挤成瘦长单列）
    if (!best || cand.cost < best.cost) best = cand;
    // 只有在气泡已经放不下更多列时才提前结束（填充率不再作为终止条件）
    if (n >= 2 && n * lineStep >= perpW - lineStep) break;
  }

  if (!best) return { ...empty, valid: false };
  return best;
}
