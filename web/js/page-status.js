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
  return {
    noText: false,
    detect: { done: boxes.length > 0, meta: boxes.length ? `${boxes.length} 框` : '' },
    ocr: { done: filled > 0, meta: boxes.length ? `${filled}/${boxes.length}` : '' },
    inpaint: { done: !!page?.autoInpaintFile, meta: page?.autoInpaintFile ? '已修' : '' },
    translate: { done: need.length > 0 && translated === need.length, meta: need.length ? `${translated}/${need.length}` : '' },
  };
}
