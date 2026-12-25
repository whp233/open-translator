/**
 * 形状感知 + 语义优先自适应排版引擎（shape-v2.js）
 *
 * 来源：外部补丁 open-translator-patch-v3.zip（Gemini 产出，2026-12-25）。
 * 本仓库接入状态见 docs/PATCH_REVIEW_V3_2026-12-25.md。
 *
 * 与生产实现 web/js/layout/shape.js 的关系（**不要直接替换**）：
 *   1) 本模块声称要修的「n < best.n 盲目追求最少列」——生产 shape.js 上一轮已按
 *      代价择优修掉（见 docs/PATCH_REVIEW_2026-12-25.md §2.1），本模块无增量；
 *   2) 本模块用**椭圆近似** columnSpanInBubble 估算每列可用高度，而生产 shape.js
 *      用 worker/segment.py 算出的**真实气泡轮廓剖面**（profile.yTop/yBot）。
 *      直接接入生产会把真实剖面降级成椭圆近似——补丁自己的注释也写了
 *      「实际接入时直接使用 segment.py 的 profile[col]」；
 *   3) 本模块的价值在于：LLM 语义预断行入口 + 离线 benchmark 对照模型
 *      （legacyLayoutColumns 用于复现旧行为做 A/B）。
 *
 * 去重说明：HEAD_BAN 与 digitHorizontalScale 与 web/js/typeset-rules.js 中的
 * STRICT_HEAD_BAN / digitHorizontalScale 完全相同，这里改为直接复用，
 * 避免仓库里存在两套「同值不同源」的规则。
 */

import { STRICT_HEAD_BAN, digitHorizontalScale } from '../typeset-rules.js';

// 重导出不能产生本地绑定，这里显式建常量，保证与 typeset-rules 同一套集合
const HEAD_BAN = STRICT_HEAD_BAN;

export { HEAD_BAN };
export { digitHorizontalScale };

const NUM_UNIT_RE = /^\d+(?:\.\d+)?(?:倍|人|万|亿|年|月|日|天|岁|话|页|次|个|只|名|米|秒|分|小时|元|円|%|％)/;

/** 语义保护分词：保证「20倍」「50万人」「！？」「……」不被拆到两列 */
export function semanticTokenize(text) {
  const s = String(text || '');
  const tokens = [];
  let i = 0;
  while (i < s.length) {
    const slice = s.slice(i);
    const numUnit = slice.match(NUM_UNIT_RE);
    if (numUnit) {
      tokens.push({ text: numUnit[0], kind: 'num_unit' });
      i += numUnit[0].length;
      continue;
    }
    const latinWord = slice.match(/^[A-Za-z][A-Za-z0-9'’-]*/);
    if (latinWord) {
      tokens.push({ text: latinWord[0], kind: 'latin_word' });
      i += latinWord[0].length;
      continue;
    }
    const punctPair = slice.match(/^(?:！！？|！？|？！|!!|！！|\?\?|……|——)/);
    if (punctPair) {
      tokens.push({ text: punctPair[0], kind: 'punct_pair' });
      i += punctPair[0].length;
      continue;
    }
    tokens.push({ text: s[i], kind: 'char' });
    i++;
  }
  return tokens;
}

/** 检查已断列结果里的列首禁则与数量词拆开 */
export function auditColumns(cols) {
  let headBanViolations = 0;
  let splitNumUnits = 0;
  const details = [];
  for (let i = 1; i < cols.length; i++) {
    const prev = cols[i - 1];
    const curr = cols[i];
    if (!curr || !curr.length) continue;
    const firstChar = curr[0];
    if (HEAD_BAN.has(firstChar)) {
      headBanViolations++;
      details.push(`col${i}:head_ban(${firstChar})`);
    }
    const joined = (prev.slice(-3) + curr.slice(0, 3));
    const m = joined.match(/\d+(?:倍|人|万|亿|年|月|日|天|岁|话|个|只|名)/);
    if (m) {
      const unitStart = prev.slice(-3).length;
      const idx = joined.indexOf(m[0]);
      if (idx < unitStart && idx + m[0].length > unitStart) {
        splitNumUnits++;
        details.push(`col${i}:split_num_unit(${m[0]})`);
      }
    }
  }
  return { headBanViolations, splitNumUnits, details };
}

/**
 * 椭圆/云朵模拟安全高度函数（实际接入时直接使用 segment.py 的 profile[col]）。
 */
export function columnSpanInBubble(bubbleW, bubbleH, colX, padRatio = 0.10) {
  const rx = (bubbleW * (1 - padRatio * 2)) / 2;
  const ry = (bubbleH * (1 - padRatio * 2)) / 2;
  const dx = Math.abs(colX) / Math.max(1, rx);
  if (dx >= 0.96) return 0;
  return 2 * ry * Math.sqrt(Math.max(0, 1 - dx * dx));
}

/**
 * 计算自适应字号（独立每列高度 + 二分最大舒适字号 + 留出呼吸边距）。
 */
export function fitFontSizePerColumn({ lines, bubbleW, bubbleH, lineHeight = 1.25, padRatio = 0.10, minSize = 14, maxSize = 44, scaleBias = 1.0 }) {
  const n = Math.max(1, lines.length);
  let lo = minSize, hi = maxSize, best = minSize;
  for (let step = 0; step < 12; step++) {
    const mid = (lo + hi) / 2;
    const lineStep = mid * lineHeight;
    const totalW = n * lineStep;
    const maxW = bubbleW * (1 - padRatio * 2);
    let ok = totalW <= maxW;
    if (ok) {
      for (let j = 0; j < n; j++) {
        const colX = ((n - 1) / 2 - j) * lineStep;
        const availH = columnSpanInBubble(bubbleW, bubbleH, colX, padRatio);
        const needH = Array.from(lines[j]).length * (mid * 1.04);
        if (needH > availH) { ok = false; break; }
      }
    }
    if (ok) { best = mid; lo = mid; }
    else hi = mid;
  }
  return Math.max(minSize, Math.min(maxSize, Math.round(best * scaleBias)));
}

/**
 * 旧版模拟 baseline（用于 benchmark 对比）：
 * 还原旧 shape.js 的 `min(len)` 截断 + 无语义 `floor(H / step)` 硬切列行为。
 */
export function legacyLayoutColumns(text, bubbleW, bubbleH, fontSize, lineHeight = 1.2) {
  const chars = Array.from(String(text || ''));
  const maxN = Math.max(1, Math.floor((bubbleW * 0.9) / (fontSize * lineHeight)));
  const minH = columnSpanInBubble(bubbleW, bubbleH, ((maxN - 1) / 2) * fontSize * lineHeight * 0.5, 0.05);
  const perCol = Math.max(2, Math.floor(minH / (fontSize * 1.05)));
  const cols = [];
  for (let i = 0; i < chars.length; i += perCol) {
    cols.push(chars.slice(i, i + perCol).join(''));
  }
  return { cols, fontSize };
}

/**
 * 新版 shape-v2 布局：优先 LLM lines，否则语义分词贪心平衡断列 + 每列独立安全高度二分字号。
 */
export function smartLayoutColumns({ text, llmLines = null, bubbleW, bubbleH, lineHeight = 1.25, scaleBias = 1.0 }) {
  let cols;
  if (Array.isArray(llmLines) && llmLines.length) {
    cols = llmLines.slice();
  } else {
    const tokens = semanticTokenize(text);
    const totalLen = tokens.reduce((s, t) => s + t.text.length, 0);
    const targetRatio = bubbleW / Math.max(1, bubbleH);
    const estCols = Math.max(1, Math.min(8, Math.round(Math.sqrt(totalLen * targetRatio * 0.9))));
    const targetPerCol = Math.ceil(totalLen / estCols);
    cols = [];
    let cur = '';
    for (let i = 0; i < tokens.length; i++) {
      const tk = tokens[i];
      if (cur && cur.length + tk.text.length > targetPerCol && !HEAD_BAN.has(tk.text[0])) {
        cols.push(cur);
        cur = tk.text;
      } else {
        cur += tk.text;
      }
    }
    if (cur) cols.push(cur);
  }
  const fontSize = fitFontSizePerColumn({ lines: cols, bubbleW, bubbleH, lineHeight, scaleBias });
  return { cols, fontSize };
}
