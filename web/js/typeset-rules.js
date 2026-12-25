/**
 * A.L.Group 汉化组嵌字规范规则库（无 DOM 依赖，Node / 浏览器共用）
 *
 * 来源：A.L.Group 嵌字教程 3.0 / 嵌字前必读 / 测试题翻译文本.doc。
 *
 * 本仓库的采纳情况（与补丁 v2 的差异见 docs/PATCH_REVIEW_2026-12-25.md）：
 *  1) ✅ 「平衡列数」的思想已落到生产路径：web/js/layout/shape.js 的 layoutInShape
 *     改为按代价择优（文字块胖瘦比与气泡可用区胖瘦比一致 + 孤字列惩罚），
 *     不再「永远取最少列」——那正是胖气泡被压成瘦长单列的根因。
 *     下面的 chooseBalancedColumnCount 是同一套打分的「矩形近似模型」，
 *     用于离线 QA 估算期望列数，不参与生产排版。
 *  2) ✅ 的/地/得 列首禁则：生产路径已有「重罚但可被挤」的软禁则
 *     （typeset.js 的 PARTICLE_START / AWKWARD_LINE_START），
 *     这里提供 lintColumnBreaks 作为事后质检，避免硬禁则把窄框顶到溢出。
 *  3) ⚠️ July 字体全角符号解码（normalizeJulyPunct）：**默认不启用**。
 *     这些码位（ＡＳＤＱＷＥＺＸ１２３４５）在 July 字体里是符号，在普通文本里是全角字母/数字，
 *     全局套用会误伤正常译文。仅在确认使用 July 字体时按需调用。
 *  4) ⚠️ 数字纵中横压缩（digitHorizontalScale）与符号缩进（glyphAdvanceScale）：
 *     规则已实现并可单测，但生产渲染暂未接入——现有竖排绘制是「一字一格」，
 *     要做 2+ 位数字横排需要改字形绘制路径，属于独立改动，不在本次合并范围。
 */

/** 教程默认值（面板「自动行距 125%」等）。生产预设仍按 web/js/typeset.js 的 PRESETS。 */
export const AL_GROUP_DEFAULTS = {
  autoLineHeight: 1.25,       // 段落面板「自动行距 125%」
  symbolIndentRatio: 0.80,    // 引号 / 括号 / 间隔号 / 顿号 符号缩进 80%
  romanIndentRatio: 0.50,     // 竖排英文间距过大时缩进 50%
  antiAlias: 'smooth',        // 平滑
  forbidItalic: true,         // 日漫正文与标点禁止倾斜
  forbidBoldOnDialogue: true, // 常规框内字不加粗
};

/** PN 汉化组 July 字体全角符号映射表（教程 p.23）。仅在确认使用 July 字体时启用。 */
export const JULY_PUNCT_MAP = {
  'Ａ': { text: '！', upright: true, italic: false, kind: 'excl1' },
  'Ｓ': { text: '！！', upright: true, italic: false, kind: 'excl2' },
  'Ｄ': { text: '！！！', upright: true, italic: false, kind: 'excl3' },
  'Ｑ': { text: '！', upright: true, italic: true, kind: 'excl1_i' },
  'Ｗ': { text: '！！', upright: true, italic: true, kind: 'excl2_i' },
  'Ｅ': { text: '！！！', upright: true, italic: true, kind: 'excl3_i' },
  'Ｚ': { text: '！？', upright: true, italic: false, kind: 'exq1' },
  'Ｘ': { text: '！！？', upright: true, italic: false, kind: 'exq2' },
  '１': { text: '〜', upright: true, italic: false, kind: 'wave' },
  '２': { text: '♡', upright: true, italic: false, kind: 'heart' },
  '３': { text: '♪', upright: true, italic: false, kind: 'note' },
  '４': { text: '“', upright: false, italic: false, kind: 'quote_open' },
  '５': { text: '”', upright: false, italic: false, kind: 'quote_close' },
};

/**
 * 解码包含 July 全角编码的翻译稿（按需调用，不在全局文本管线里自动套用）。
 * @returns {{text:string, hits:Array<{raw:string,text:string,kind:string}>}}
 */
export function normalizeJulyPunct(text) {
  let out = '';
  const hits = [];
  for (const ch of String(text || '')) {
    const entry = JULY_PUNCT_MAP[ch];
    if (entry) {
      out += entry.text;
      hits.push({ raw: ch, ...entry });
    } else {
      out += ch;
    }
  }
  return { text: out, hits };
}

/** 符号缩进 80% 集合（教程 p.23） */
export const INDENT_80_CHARS = new Set(Array.from('“”‘’『』「」()（）·、'));

/** 严格列首禁放（教程 p.22 明确点名「的」「地」不能在列首） */
export const STRICT_HEAD_BAN = new Set(Array.from('的地得着了过吗呢吧啊呀嘛哦啦，。、；：！？…—～・」』）】》〉”’'));

/** 数字纵中横水平缩放倍率（教程 p.30：两位数以上水平压缩） */
export function digitHorizontalScale(digitRun) {
  const len = String(digitRun || '').length;
  if (len <= 1) return 1.0;
  if (len === 2) return 0.72;
  if (len === 3) return 0.56;
  return 0.45;
}

/** 竖排字距/缩进系数 */
export function glyphAdvanceScale(ch, isVertical = true) {
  if (INDENT_80_CHARS.has(ch)) return AL_GROUP_DEFAULTS.symbolIndentRatio;
  if (isVertical && /^[A-Za-z]$/.test(ch)) return AL_GROUP_DEFAULTS.romanIndentRatio;
  return 1.0;
}

/**
 * 检查已断列结果是否违反「的/地/得」等列首禁则（事后质检，不参与断列决策）。
 * @param {Array<Array>} cols 每列的 token 数组（token 可以是字符串或 {text}）
 */
export function lintColumnBreaks(cols) {
  const issues = [];
  for (let i = 1; i < (cols || []).length; i++) {
    const head = cols[i]?.[0];
    const first = (typeof head === 'string' ? head : head?.text) || '';
    const ch = Array.from(first)[0] || '';
    if (STRICT_HEAD_BAN.has(ch)) {
      issues.push({ col: i, char: ch, rule: 'head_ban' });
    }
  }
  return issues;
}

/**
 * 平衡列数选择（矩形近似模型，与 shape.js 生产打分同一套思路）。
 * 用于离线 QA 估算「这个气泡合理上应该排几列」，不参与生产排版。
 */
export function chooseBalancedColumnCount({
  bubbleW,
  bubbleH,
  charCount,
  fontSize,
  lineHeight = AL_GROUP_DEFAULTS.autoLineHeight,
  minCols = 1,
  maxCols = 8,
}) {
  if (!charCount || bubbleW <= 0 || bubbleH <= 0) return 1;
  const charStep = fontSize * 1.05;
  const lineStep = fontSize * lineHeight;
  const targetRatio = bubbleW / bubbleH;
  let bestN = 1;
  let bestScore = Infinity;

  for (let n = minCols; n <= maxCols; n++) {
    const blockW = n * lineStep;
    const rows = Math.ceil(charCount / n);
    const blockH = rows * charStep;
    if (blockW > bubbleW * 0.94 || blockH > bubbleH * 0.94) continue;

    const blockRatio = blockW / Math.max(1, blockH);
    const ratioPenalty = Math.abs(Math.log(blockRatio / targetRatio)) * 2.2;
    const orphanCount = charCount % n;
    const orphanPenalty = orphanCount === 1 && n > 1 ? 1.8 : 0;
    const fill = (charCount * charStep * lineStep) / Math.max(1, bubbleW * bubbleH);
    const score = ratioPenalty + orphanPenalty - fill * 0.6;
    if (score < bestScore) {
      bestScore = score;
      bestN = n;
    }
  }
  return bestN;
}

/** 基本字体映射表（教程 p.20 / 嵌字前必读 §7）；实际可用字体以仓库内置字体栈为准。 */
export const AL_GROUP_FONT_MAP = {
  dialogue: { label: '对话（普黑）', primary: '方正兰亭中黑', family: 'FZLanTingHei-DB-GBK', weight: 400 },
  shout:    { label: '爆发（粗黑）', primary: '方正兰亭大黑', family: 'FZLanTingHei-EB-GBK', weight: 700 },
  thought:  { label: '心理（普圆）', primary: '华康圆体W7', family: 'DFPYuanW7-GB', weight: 400 },
  round_b:  { label: '强调圆（粗圆）', primary: '华康圆体W9', family: 'DFPYuanW9-GB', weight: 700 },
  narrate:  { label: '旁白（普宋）', primary: '方正准雅宋', family: 'FZYaSong-M-GBK', weight: 400 },
  narrate_b:{ label: '重旁白（粗宋）', primary: '方正特雅宋', family: 'FZYaSong-B-GBK', weight: 700 },
};
