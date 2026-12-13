/**
 * 阶段进度判定（纯函数，无 DOM 依赖，可在 Node 中单测）
 *
 * 判定规则要点（修复 Luna 版批量流程的真实卡死场景）：
 * - 切框：跑过 CTD 即算完成（0 框封面页会留下 maskFile），不再用 boxes.length > 0
 * - 识字：空页直接算完成；有框时至少要有一框识别出原文
 * - 修图：AI 修补层或人工精修层任一存在即算完成（手工安全填白也算）
 * - 初翻：没有可翻译内容（空页 / 全拟声保留）直接算完成
 */

export const STAGE_KEYS = ['detect', 'ocr', 'inpaint', 'translate'];

export const STAGE_LABELS = {
  detect: '切框',
  ocr: '识字',
  inpaint: '修图',
  translate: '初翻',
};

/** 拟声框是否按「保留原图、不译」处理。project 可为空（只看框级设置）。 */
export function isSfxKept(box, project = null) {
  const mode = box?.sfxMode || 'inherit';
  if (mode === 'keep') return true;
  if (mode === 'translate') return false;
  return (project?.sfxMode || 'translate') === 'keep';
}

export function stageStatus(page, project = null) {
  const boxes = page?.boxes || [];
  const hasPage = Boolean(page);
  const noBoxes = boxes.length === 0;
  const filled = boxes.filter((b) => (b.originalText || '').trim()).length;
  const need = boxes.filter((b) => !isSfxKept(b, project) && (b.originalText || '').trim());
  const translated = need.filter((b) => (b.translatedText || '').trim()).length;
  const hasInpaint = Boolean(page?.autoInpaintFile || page?.paintFile);

  return {
    detect: {
      done: hasPage && (!noBoxes || Boolean(page?.maskFile)),
      meta: noBoxes ? (page?.maskFile ? '0 框' : '') : `${boxes.length} 框`,
    },
    ocr: {
      done: hasPage && (noBoxes || filled > 0),
      meta: noBoxes ? '' : `${filled}/${boxes.length}`,
    },
    inpaint: {
      done: hasPage && (noBoxes || hasInpaint),
      meta: noBoxes ? '' : hasInpaint ? '已修' : '',
    },
    translate: {
      done: hasPage && (need.length === 0 || translated === need.length),
      meta: need.length ? `${translated}/${need.length}` : '',
    },
  };
}

export function isPageComplete(page, project = null) {
  if (!page) return false;
  const st = stageStatus(page, project);
  return STAGE_KEYS.every((k) => st[k].done);
}

export function projectProgress(project) {
  const pages = project?.pages || [];
  const total = pages.length;
  const stages = { detect: 0, ocr: 0, inpaint: 0, translate: 0 };
  let donePages = 0;
  for (const p of pages) {
    const st = stageStatus(p, project);
    let allDone = true;
    for (const k of STAGE_KEYS) {
      if (st[k].done) stages[k]++;
      else allDone = false;
    }
    if (allDone) donePages++;
  }
  return {
    total,
    donePages,
    pendingPages: total - donePages,
    stages,
    percent: total ? Math.round((donePages / total) * 100) : 0,
  };
}

/** 下一批需要处理的页（未完成页）。 */
export function pendingPages(project) {
  return (project?.pages || []).filter((p) => !isPageComplete(p, project));
}
