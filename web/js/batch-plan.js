import { STAGE_KEYS, stageStatus, isNoTextPage } from './page-status.js';

export const STAGE_LABELS = {
  detect: '切框',
  ocr: '识字',
  inpaint: '修图',
  translate: '初翻',
};

/**
 * 流水线硬依赖表（基于真实执行链路）：
 * - detect：无前置，生成气泡框
 * - ocr：需要已切出的气泡框（detect）
 * - inpaint：需要已切出的气泡框/掩码（detect）
 * - translate：需要已有原文的气泡框（ocr，间接依赖 detect）
 */
export const STAGE_DEPS = {
  detect: [],
  ocr: ['detect'],
  inpaint: ['detect'],
  translate: ['ocr'],
};

export const BATCH_SCOPES = ['incomplete', 'completed', 'all', 'selected'];

/** 把所选步骤按流水线顺序规范化，去重。 */
export function normalizeSelectedStages(selectedStages = STAGE_KEYS) {
  const wanted = new Set(
    (Array.isArray(selectedStages) ? selectedStages : [])
      .map((s) => String(s || '').trim())
      .filter((s) => STAGE_KEYS.includes(s))
  );
  return STAGE_KEYS.filter((k) => wanted.has(k));
}

/** 递归收集某个步骤的所有上游前置依赖（按 STAGE_KEYS 顺序返回）。 */
export function getTransitiveDeps(stage) {
  const needed = new Set();
  const stack = [...(STAGE_DEPS[stage] || [])];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (needed.has(cur)) continue;
    needed.add(cur);
    for (const parent of STAGE_DEPS[cur] || []) {
      if (!needed.has(parent)) stack.push(parent);
    }
  }
  return STAGE_KEYS.filter((k) => needed.has(k));
}

/** 展开所选步骤并自动补齐缺失的上游依赖，保持严格流水线顺序。 */
export function expandWithDependencies(selectedStages) {
  const base = normalizeSelectedStages(selectedStages);
  const full = new Set(base);
  for (const st of base) {
    for (const dep of getTransitiveDeps(st)) full.add(dep);
  }
  return STAGE_KEYS.filter((k) => full.has(k));
}

/** 判断页面在当前项目 sfxMode 下是否四阶段全部完成。 */
export function isPageCompleted(page, projectSfxMode = 'translate') {
  const st = stageStatus(page, projectSfxMode);
  return STAGE_KEYS.every((k) => st[k].done);
}

/** 判断某个页面目前是否满足某个步骤的运行前置条件。 */
export function isStageReady(page, stage, projectSfxMode = 'translate') {
  const st = stageStatus(page, projectSfxMode);
  const deps = getTransitiveDeps(stage);
  const missingDeps = deps.filter((d) => !st[d].done);
  return { ready: missingDeps.length === 0, missingDeps };
}

/**
 * 为批量处理生成完整的依赖感知执行计划（纯函数，无 DOM/IO 依赖）。
 */
export function planBatchExecution({
  pages = [],
  selectedStages = STAGE_KEYS,
  scope = 'incomplete',
  selectedPageIds = [],
  autoIncludeDeps = true,
  forceRerun = false,
  projectSfxMode = 'translate',
} = {}) {
  const stages = normalizeSelectedStages(selectedStages);
  const safeScope = BATCH_SCOPES.includes(scope) ? scope : 'incomplete';
  const idSet = new Set((selectedPageIds || []).map((id) => String(id)));

  const items = [];
  let runnablePages = 0;
  let skippedPages = 0;
  let blockedPages = 0;
  let noTextSkipped = 0;
  let totalStageRuns = 0;
  let autoAddedCount = 0;
  const stageCounts = { detect: 0, ocr: 0, inpaint: 0, translate: 0 };

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const st = stageStatus(page, projectSfxMode);
    const completed = STAGE_KEYS.every((k) => st[k].done);
    const noText = isNoTextPage(page);

    let inScope = false;
    if (safeScope === 'all') inScope = true;
    else if (safeScope === 'incomplete') inScope = !completed;
    else if (safeScope === 'completed') inScope = completed;
    else if (safeScope === 'selected') inScope = idSet.has(String(page.id));

    if (!inScope) continue;

    if (stages.length === 0) {
      skippedPages++;
      items.push({
        pageId: page.id,
        index: i,
        filename: page.originalFilename || `P${i + 1}`,
        status: 'skip',
        reason: '未选择任何步骤',
        stagesToRun: [],
        autoAddedStages: [],
        missingDeps: [],
        completed,
        noText,
      });
      continue;
    }

    // 无对白页：除非勾选强制重跑切框，否则一律跳过
    if (noText && !(forceRerun && stages.includes('detect'))) {
      skippedPages++;
      noTextSkipped++;
      items.push({
        pageId: page.id,
        index: i,
        filename: page.originalFilename || `P${i + 1}`,
        status: 'skip',
        reason: '无对白页（已跳过）',
        stagesToRun: [],
        autoAddedStages: [],
        missingDeps: [],
        completed,
        noText,
      });
      continue;
    }

    // 决定本页实际需要执行的所选步骤
    const targetStages = forceRerun
      ? [...stages]
      : stages.filter((k) => !st[k].done);

    if (targetStages.length === 0) {
      skippedPages++;
      items.push({
        pageId: page.id,
        index: i,
        filename: page.originalFilename || `P${i + 1}`,
        status: 'skip',
        reason: '所选步骤已完成',
        stagesToRun: [],
        autoAddedStages: [],
        missingDeps: [],
        completed,
        noText,
      });
      continue;
    }

    // 计算本页缺少的前置依赖
    const plannedSet = new Set(targetStages);
    const missingSet = new Set();
    for (const stage of targetStages) {
      for (const dep of getTransitiveDeps(stage)) {
        if (!st[dep].done && !plannedSet.has(dep)) {
          missingSet.add(dep);
        }
      }
    }
    const missingDeps = STAGE_KEYS.filter((k) => missingSet.has(k));

    if (missingDeps.length > 0 && !autoIncludeDeps) {
      blockedPages++;
      items.push({
        pageId: page.id,
        index: i,
        filename: page.originalFilename || `P${i + 1}`,
        status: 'blocked',
        reason: `缺少前置：${missingDeps.map((d) => STAGE_LABELS[d]).join(' / ')}`,
        stagesToRun: [],
        autoAddedStages: [],
        missingDeps,
        completed,
        noText,
      });
      continue;
    }

    const autoAddedStages = autoIncludeDeps ? [...missingDeps] : [];
    const runSet = new Set([...targetStages, ...autoAddedStages]);
    const stagesToRun = STAGE_KEYS.filter((k) => runSet.has(k));

    runnablePages++;
    autoAddedCount += autoAddedStages.length;
    totalStageRuns += stagesToRun.length;
    for (const s of stagesToRun) stageCounts[s]++;

    items.push({
      pageId: page.id,
      index: i,
      filename: page.originalFilename || `P${i + 1}`,
      status: 'run',
      reason: autoAddedStages.length
        ? `自动补齐：${autoAddedStages.map((d) => STAGE_LABELS[d]).join('、')}`
        : '',
      stagesToRun,
      autoAddedStages,
      missingDeps: [],
      completed,
      noText,
    });
  }

  const warnings = [];
  if (stages.length === 0) {
    warnings.push('请至少勾选一个要执行的步骤。');
  }
  if (blockedPages > 0) {
    warnings.push(`有 ${blockedPages} 页缺少前置步骤而被阻断，可开启「自动补齐前置依赖」或手动补勾上游步骤。`);
  }
  if (autoAddedCount > 0) {
    warnings.push(`将为部分页面自动补齐 ${autoAddedCount} 个缺失的前置步骤。`);
  }
  if (safeScope === 'completed' && !forceRerun && stages.length > 0) {
    warnings.push('当前为「已完成页」范围且未开启强制重跑，已完成的步骤会被跳过。');
  }

  return {
    scope: safeScope,
    selectedStages: stages,
    autoIncludeDeps: Boolean(autoIncludeDeps),
    forceRerun: Boolean(forceRerun),
    items,
    summary: {
      totalPages: items.length,
      runnablePages,
      skippedPages,
      blockedPages,
      noTextSkipped,
      totalStageRuns,
      stageCounts,
      autoAddedCount,
      warnings,
    },
  };
}
