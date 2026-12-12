import { isPageComplete } from './progress.js';

/**
 * 批量处理的「按页选择」纯逻辑（与 DOM 无关，便于单测与未来命令层复用）。
 */

/** 默认勾选：尚未处理完成的页；若全部已完成则退回全选，避免出现“空选”。 */
export function defaultBatchSelection(pages, project = null) {
  const list = Array.isArray(pages) ? pages : [];
  const pending = list.filter((p) => !isPageComplete(p, project));
  return new Set((pending.length ? pending : list).map((p) => p.id));
}

/**
 * Shift 连选：把 fromIndex→toIndex 之间（含两端）的页设为 checked。
 * 返回新的 Set，不修改入参。
 */
export function selectRange(pages, selected, fromIndex, toIndex, checked = true) {
  const list = Array.isArray(pages) ? pages : [];
  const next = new Set(selected || []);
  if (!list.length) return next;
  const a = Math.max(0, Math.min(fromIndex, toIndex));
  const b = Math.min(list.length - 1, Math.max(fromIndex, toIndex));
  for (let i = a; i <= b; i += 1) {
    const page = list[i];
    if (!page) continue;
    if (checked) next.add(page.id);
    else next.delete(page.id);
  }
  return next;
}

/** 选中统计：总数 + 其中仍未完成的页数（用于按钮上的提示）。 */
export function summarizeSelection(pages, selected, project = null) {
  const list = Array.isArray(pages) ? pages : [];
  const picked = list.filter((p) => selected && selected.has(p.id));
  return {
    count: picked.length,
    undone: picked.filter((p) => !isPageComplete(p, project)).length,
    total: list.length,
  };
}
