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
