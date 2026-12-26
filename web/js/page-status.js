/**
 * 页面阶段状态（纯函数，无 DOM 依赖，便于 node --test 直接覆盖）。
 * - 四阶段：响应切框 / 识字 / 修图 / 初翻
 * - 无对白页：检测到 0 框（如纯拟声/空白页）并打了 page.noText 标记时，视为已完成/跳过，
 *   不阻塞「批量处理全部页面」；用户手动画框或重跑切框检测到框后自动恢复正常流程。
 */
export const STAGE_KEYS = ['detect', 'ocr', 'inpaint', 'translate'];

export function isNoTextPage(page) {
  return Boolean(page?.noText) && (page?.boxes || []).length === 0;
}

export function isSfxKeptBox(box, projectSfxMode = 'translate') {
  const mode = box?.sfxMode || 'inherit';
  if (mode === 'keep') return true;
  if (mode === 'translate') return false;
  return projectSfxMode === 'keep';
}

/** 单个气泡的复核问题分类：question（存疑）> untranslated（未译）> unproofread（已译未校）；无问题返回 null。 */
export function boxIssue(box, projectSfxMode = 'translate') {
  const kept = isSfxKeptBox(box, projectSfxMode);
  const hasSrc = Boolean((box.originalText || '').trim());
  const hasDst = Boolean((box.translatedText || '').trim());
  if (box.status === 'question') return 'question';
  if (!kept && hasSrc && !hasDst) return 'untranslated';
  if (hasDst && (box.status || 'pending') !== 'proofread') return 'unproofread';
  return null;
}

/** 一页里还需要人工处理的框 id（按阅读顺序）。 */
export function reviewBoxIds(page, projectSfxMode = 'translate') {
  const ids = [];
  for (const b of page?.boxes || []) {
    if (boxIssue(b, projectSfxMode)) ids.push(b.id);
  }
  return ids;
}

/** 复核信息：存疑 / 未译 / 待校 计数 + 问题框 id 列表；firstIssueId 优先指向存疑框。 */
export function pageReviewInfo(page, projectSfxMode = 'translate') {
  let question = 0;
  let untranslated = 0;
  let unproofread = 0;
  const issueIds = [];
  let firstQuestionId = null;
  for (const b of page?.boxes || []) {
    const issue = boxIssue(b, projectSfxMode);
    if (!issue) continue;
    issueIds.push(b.id);
    if (issue === 'question') {
      question++;
      if (!firstQuestionId) firstQuestionId = b.id;
    } else if (issue === 'untranslated') {
      untranslated++;
    } else {
      unproofread++;
    }
  }
  return {
    question,
    untranslated,
    unproofread,
    total: issueIds.length,
    issueIds,
    firstIssueId: firstQuestionId || issueIds[0] || null,
  };
}

/**
 * 接受本页后要跳转的下一页 id：按当前页面队列筛选，取排在当前页后面的第一条。
 * - filter='all'：直接取下一页；
 * - filter='review'：取下一个仍有复核问题的页（当前页接受后通常已无问题）；
 * - filter='error'：取下一个仍有批量错误的页；
 * - 已是队列最后一页时返回 null（不绕回）。
 */
export function nextQueuePageId(pages, currentPageId, { filter = 'all', projectSfxMode = 'translate' } = {}) {
  const list = Array.isArray(pages) ? pages : [];
  const idx = list.findIndex((p) => p.id === currentPageId);
  if (idx < 0) return null;
  for (let i = idx + 1; i < list.length; i++) {
    const p = list[i];
    if (filter === 'review' && pageReviewInfo(p, projectSfxMode).total === 0) continue;
    if (filter === 'error' && !p.batchError) continue;
    return p.id;
  }
  return null;
}

const CJK_RE = /[\u3040-\u30ff\u3400-\u9fff]/;
const KANA_RE = /[\u3040-\u30ff]/;

/**
 * OCR 结果是否「明显不是文字」：
 *  1) 空串；或去掉括号/标点后只剩 ≤3 个非 CJK 字符（模型遇到太小/模糊裁块时常吐出 "(1)"、"1"）；
 *  2) 只有 1–3 个汉字、完全不含假名、且框很小（<页面面积 1.2%）—— 多为衣服/手臂线条被误读成「一」「之」。
 * 只用于剪掉白泡 CV 补检出来的候选框，CTD 框与人工框不受影响。
 */
export function isGarbageOcrText(text, box = null) {
  const t = String(text || '').trim();
  if (!t) return true;
  if (!CJK_RE.test(t)) {
    const core = t.replace(/[\s()（）\[\]{}<>《》「」『』、。.,!?:;…~〜\-_/\\|'"\x60]/g, '');
    return core.length <= 3;
  }
  if (KANA_RE.test(t)) return false;
  const compact = t.replace(/[\s\n]/g, '');
  const small = box ? (Number(box.w) || 0) * (Number(box.h) || 0) < 0.012 : false;
  return small && compact.length <= 3;
}

/**
 * 剪掉「白泡 CV 候选框」中没读出文字的框（含被用户改过译文的框一律保留）。
 * 与 worker 的 _detect_white_bubbles 配套：候选只负责召回，OCR 负责验证。
 */
export function pruneInvalidCandidateBoxes(boxes) {
  const kept = [];
  const dropped = [];
  for (const b of boxes || []) {
    const protectedBox = (b?.translatedText || '').trim() || b?.status === 'proofread' || b?.status === 'question';
    if (b?.source === 'bubble_cv' && !protectedBox && isGarbageOcrText(b?.originalText, b)) dropped.push(b);
    else kept.push(b);
  }
  return { boxes: kept, dropped };
}

export function stageStatus(page, projectSfxMode = 'translate') {
  const boxes = page?.boxes || [];
  if (isNoTextPage(page)) {
    return {
      noText: true,
      detect: { done: true, meta: '无对白', skip: true },
      ocr: { done: true, meta: '跳过', skip: true },
      inpaint: { done: true, meta: '跳过', skip: true },
      translate: { done: true, meta: '跳过', skip: true },
    };
  }
  const filled = boxes.filter((b) => (b.originalText || '').trim()).length;
  const need = boxes.filter((b) => !isSfxKeptBox(b, projectSfxMode) && (b.originalText || '').trim());
  const translated = need.filter((b) => (b.translatedText || '').trim()).length;
  // 「智能框选撤回」会局部还原修图层：在重新修图前，本页修图阶段不算完成
  const pendingInpaint = boxes.some((b) => b?.needsInpaint);
  return {
    noText: false,
    detect: { done: boxes.length > 0, meta: boxes.length ? `${boxes.length} 框` : '' },
    ocr: { done: filled > 0, meta: boxes.length ? `${filled}/${boxes.length}` : '' },
    inpaint: { done: !!page?.autoInpaintFile && !pendingInpaint, meta: pendingInpaint ? '待重修' : (page?.autoInpaintFile ? '已修' : '') },
    translate: { done: need.length > 0 && translated === need.length, meta: need.length ? `${translated}/${need.length}` : '' },
  };
}
