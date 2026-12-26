/**
 * LLM 语义排版导演层（无 DOM 依赖，可单测）
 *
 * 来源：外部补丁 open-translator-patch-v3.zip（Gemini 产出，2026-12-25）。
 * 本仓库接入状态见 docs/PATCH_REVIEW_V3_2026-12-25.md。
 *
 * 目标：在一次 DeepSeek 翻译请求中零额外调用成本地附带输出排版意图，
 * 而非让 LLM 直接算像素坐标。几何计算仍交给排版引擎（生产用 web/js/layout/shape.js）。
 *
 * 本仓库适配（补丁原文与本仓库数据模型的差异，见评审文档）：
 *   1) 补丁用 b.zh / b.jp 取文本，本仓库框模型字段是 translatedText / originalText。
 *      这里按 translatedText → zh → originalText → jp 顺序兼容取值；
 *   2) 碎片框面积阈值默认 0.0045（占整页 0.45%）在本仓库 7 页基准上**一个都抓不到**，
 *      实测真实碎片框面积 0.0048~0.0176，故默认放宽到 0.02；
 *   3) 补丁按归一化坐标找「邻近框」，但框坐标是**页内归一化**值，跨页比较没有意义。
 *      若框对象带 pageId / page 字段，则只在同页内找邻居。
 *
 * 未接入生产路径：buildLayoutDirectorInstruction 会改变 /api/translate 的输出契约
 * （translations 条目需额外带 role/lines/scaleBias/emphasis/keepRaw），
 * 契约变更需要单独评估（现有标点闭环与质量门都按现行契约工作）。
 */

import { STRICT_HEAD_BAN } from './typeset-rules.js';

export const VALID_ROLES = new Set(['dialogue', 'thought', 'shout', 'narrate', 'sfx', 'aside']);
export const VALID_WRITING_MODES = new Set(['vertical', 'horizontal']);
export const VALID_REPAIR_STRATEGIES = new Set(['fill', 'inpaint', 'keep']);

/** 取框文本：优先译文，其次原文，兼容补丁的 zh/jp 字段名 */
export function boxText(box = {}) {
  const v = box.translatedText ?? box.zh ?? box.originalText ?? box.jp ?? '';
  return String(v || '');
}

/** 取框所属页标识（用于隔离跨页匹配）；没有则视为同页 */
function pageKey(box = {}) {
  return box.pageId ?? box.page ?? null;
}

/** 构建并入翻译请求的排版导演 Prompt 片段 */
export function buildLayoutDirectorInstruction() {
  return [
    '在翻译每个气泡时，除译文 `text` 外，一并输出以下排版意图字段（JSON 数组，严禁输出像素坐标）：',
    '- `role`: "dialogue" | "thought" | "shout" | "narrate" | "sfx" | "aside"（决定字体与描边预设）',
    '- `lines`: 字符串数组。按中文语义与阅读呼吸感预先断成短行（拼接后须与 `text` 完全一致）；严禁把「的/地/得/着」或句读标点放在行首；严禁拆开「20倍」「50万人」等数量词；',
    '- `scaleBias`: 0.85（小声嘟囔）~ 1.15（爆发喊叫），常规填 1.0；',
    '- `emphasis`: 需要空心/反白强调的关键词（无则 ""）；',
    '- `keepRaw`: true 表示该框属于无需翻译的背景手写/装饰标点或保留原图拟声字，否则 false。',
    '- `writingMode`: 可选，"vertical" | "horizontal"（未确定则省略，由气泡宽高比决定）；',
    '- `repairStrategy`: 可选，"fill"（纯色底填白）| "inpaint"（复杂底/网点修补）| "keep"（保留原图不修）。',
  ].join('\n');
}

/**
 * 校验并归一化 LLM 返回的单条气泡排版意图；
 * 任何字段缺失或非法时安全回退，绝不阻塞翻译流程。
 */
export function parseLayoutIntent(raw, fallbackText = '') {
  const obj = (raw && typeof raw === 'object') ? raw : {};
  const text = String(obj.text ?? fallbackText ?? '').trim();
  const role = VALID_ROLES.has(obj.role) ? obj.role : 'dialogue';
  const rawScale = Number(obj.scaleBias);
  const scaleBias = Number.isFinite(rawScale)
    ? Math.max(0.8, Math.min(1.25, Number(rawScale.toFixed(2))))
    : 1.0;
  const emphasis = typeof obj.emphasis === 'string' ? obj.emphasis.trim() : '';
  const keepRaw = Boolean(obj.keepRaw);

  let lines = null;
  if (Array.isArray(obj.lines) && obj.lines.length > 0) {
    const cleaned = obj.lines.map((l) => String(l || '').trim()).filter(Boolean);
    const joined = cleaned.join('');
    const normText = text.replace(/\s+/g, '');
    const normJoined = joined.replace(/\s+/g, '');
    // 严格守卫：LLM 预断行拼接后必须不丢字、不改字
    const hasHeadBan = cleaned.some((l, idx) => idx > 0 && STRICT_HEAD_BAN.has(l[0]));
    if (cleaned.length > 0 && normJoined === normText && !hasHeadBan) {
      lines = cleaned;
    }
  }

  const writingMode = VALID_WRITING_MODES.has(obj.writingMode) ? obj.writingMode : null;
  const repairStrategy = VALID_REPAIR_STRATEGIES.has(obj.repairStrategy) ? obj.repairStrategy : null;
  return {
    text,
    role,
    lines,
    scaleBias,
    emphasis,
    keepRaw,
    writingMode,
    repairStrategy,
    usedLlmLines: Boolean(lines),
  };
}

/**
 * 孤立碎片误检框过滤器：
 * 解决截图 2 中女主手臂上多出孤立「奶」字框的问题。
 * 判据：单字（<= 1 有效字符）、面积极小、且与邻近较大框的文本存在子串重合。
 *
 * @param {Array} boxes 同一页的框数组（跨页坐标不可比，勿混页传入）
 * @param {object} opts
 * @param {number} opts.maxFragArea 碎片框最大面积（占整页比例）。默认 0.02，
 *        依据本仓库 7 页基准：真实碎片框面积 0.0048~0.0176，补丁原值 0.0045 会漏掉全部。
 * @param {number} opts.maxCenterDist 归一化中心距上限。默认 0.22。
 */
export function flagFragmentBoxes(boxes = [], opts = {}) {
  const maxFragArea = opts.maxFragArea ?? 0.02; // 占整页面积 <= 2%
  const maxCenterDist = opts.maxCenterDist ?? 0.22; // 归一化中心距 <= 22%
  const flagged = [];

  for (const b of boxes || []) {
    const txt = String(boxText(b)).replace(/[\s！？。，、…!?,.;:「」『』()（）]/g, '');
    const area = Math.max(0, (b.w || 0) * (b.h || 0));
    if (txt.length !== 1 || area > maxFragArea) continue;

    const bx = b.x + b.w / 2;
    const by = b.y + b.h / 2;
    const myPage = pageKey(b);

    const neighbor = (boxes || []).find((other) => {
      if (other.id === b.id) return false;
      if (myPage !== null && pageKey(other) !== null && pageKey(other) !== myPage) return false;
      const otxt = String(boxText(other));
      if (otxt.length < 2) return false;
      const ox = other.x + other.w / 2;
      const oy = other.y + other.h / 2;
      const dist = Math.hypot(bx - ox, by - oy);
      return dist <= maxCenterDist && otxt.includes(txt);
    });

    if (neighbor) {
      flagged.push({ id: b.id, text: txt, duplicateOf: neighbor.id, reason: 'tiny_fragment_duplicate' });
    }
  }
  return flagged;
}
