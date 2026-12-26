/**
 * 撤销 / 重做与「单框撤回」的核心逻辑（无 DOM 依赖，可单测）。
 *
 * - 轻量化：气泡框编辑存 JSON 快照，画布笔刷只存脏矩形补丁
 * - 历史按页面分组：来回切页不丢本页的撤回记录（撤回后可直接复用 OCR / 译文）
 * - 单框撤回：只回滚某一个气泡或某一个操作对象，不动同页其它气泡
 */

/** 深拷贝单个气泡框。 */
export const cloneBox = (box) => (box ? JSON.parse(JSON.stringify(box)) : null);

/**
 * 比较前后两组气泡框，得到「每个发生变化的气泡」的 before / after。
 * 用于单框撤回：只取回某一个框自己的旧状态。
 */
export function buildBoxDiff(before = [], after = []) {
  const beforeMap = new Map((before || []).map((b) => [String(b.id), b]));
  const afterMap = new Map((after || []).map((b) => [String(b.id), b]));
  const diff = {};
  for (const [id, b] of afterMap) {
    const prev = beforeMap.get(id);
    if (!prev || JSON.stringify(prev) !== JSON.stringify(b)) {
      diff[id] = { before: cloneBox(prev), after: cloneBox(b) };
    }
  }
  for (const [id, b] of beforeMap) {
    if (!afterMap.has(id)) {
      diff[id] = { before: cloneBox(b), after: null };
    }
  }
  return diff;
}

export class HistoryManager {
  constructor(limit = 30) {
    this.limit = limit;
    this.stacks = new Map(); // pageId -> { undo: [], redo: [] }
    this.pageId = null;
    this.onChange = null;
  }

  _stack() {
    if (!this.pageId) return null;
    let s = this.stacks.get(this.pageId);
    if (!s) {
      s = { undo: [], redo: [] };
      this.stacks.set(this.pageId, s);
    }
    return s;
  }

  /** 切换当前页（历史按页隔离，切页不清空其它页的记录）。 */
  setPage(pageId) {
    this.pageId = pageId;
    this.onChange?.();
  }

  clear() {
    this.stacks.clear();
    this.onChange?.();
  }

  clearPage(pageId) {
    this.stacks.delete(pageId);
    this.onChange?.();
  }

  canUndo() { return (this._stack()?.undo.length || 0) > 0; }
  canRedo() { return (this._stack()?.redo.length || 0) > 0; }
  peekUndo() { const u = this._stack()?.undo; return u?.length ? u[u.length - 1] : null; }
  peekRedo() { const r = this._stack()?.redo; return r?.length ? r[r.length - 1] : null; }

  /** 当前页最近一条影响指定气泡的记录（用于「撤回此框」按钮的提示文案）。 */
  lastEntryForBox(boxId) {
    const s = this._stack();
    if (!s) return null;
    const id = String(boxId);
    for (let i = s.undo.length - 1; i >= 0; i--) {
      const e = s.undo[i];
      if (e.scope?.type === 'box' && String(e.scope.boxId) === id) return e;
      if (e.boxDiff && e.boxDiff[id]) return e;
    }
    return null;
  }

  push(entry) {
    const s = this._stack();
    if (!s) return;
    if (entry.type === 'boxes' && !entry.boxDiff) {
      entry.boxDiff = buildBoxDiff(entry.before, entry.after);
    }
    s.undo.push(entry);
    if (s.undo.length > this.limit) s.undo.shift();
    s.redo = [];
    this.onChange?.();
  }

  /**
   * 复合记录：一次逻辑操作里同时改了图层与气泡（如「智能框选撤回」），
   * Ctrl+Z 一步还原。子记录保持原有类型，应用时按 undo 逆序 / redo 正序执行。
   */
  pushBatch(entries, label = '组合操作') {
    const s = this._stack();
    if (!s) return;
    const list = (entries || []).filter(Boolean);
    if (!list.length) return;
    for (const e of list) {
      if (e.type === 'boxes' && !e.boxDiff) e.boxDiff = buildBoxDiff(e.before, e.after);
    }
    s.undo.push({ type: 'batch', entries: list, label });
    if (s.undo.length > this.limit) s.undo.shift();
    s.redo = [];
    this.onChange?.();
  }

  undo(applyEntry) {
    const s = this._stack();
    if (!s || !s.undo.length) return false;
    const entry = s.undo.pop();
    applyEntry(entry, 'undo');
    s.redo.push(entry);
    this.onChange?.();
    return true;
  }

  redo(applyEntry) {
    const s = this._stack();
    if (!s || !s.redo.length) return false;
    const entry = s.redo.pop();
    applyEntry(entry, 'redo');
    s.undo.push(entry);
    this.onChange?.();
    return true;
  }

  /**
   * 单框撤回：只回滚指定气泡自己的改动，同页其它气泡保持不变。
   * 1) 优先命中「框级」记录（样式 / 译文 / 状态等单框操作），整条出栈；
   * 2) 其次命中「整页」记录里的单框差异：只回滚该框，并补一条新的框级记录，
   *    这样 Ctrl+Z 仍能把它整体撤销回去。
   */
  undoBox(boxId, applyEntry) {
    const s = this._stack();
    if (!s) return null;
    const id = String(boxId);
    let scopedIdx = -1;
    for (let i = s.undo.length - 1; i >= 0; i--) {
      const e = s.undo[i];
      if (e.scope?.type === 'box' && String(e.scope.boxId) === id) {
        scopedIdx = i;
        break;
      }
    }
    if (scopedIdx >= 0) {
      const entry = s.undo[scopedIdx];
      s.undo.splice(scopedIdx, 1);
      applyEntry(entry, 'undo', { boxId: id });
      s.redo.push(entry);
      this.onChange?.();
      return entry;
    }
    let pageIdx = -1;
    for (let i = s.undo.length - 1; i >= 0; i--) {
      const e = s.undo[i];
      if (e.boxDiff && e.boxDiff[id]) {
        pageIdx = i;
        break;
      }
    }
    if (pageIdx < 0) return null;
    const entry = s.undo[pageIdx];
    const diff = entry.boxDiff[id];
    const scoped = {
      type: 'boxes',
      label: `撤回单框：${entry.label || '操作'}`,
      scope: { type: 'box', boxId: id },
      boxDiff: { [id]: diff },
      before: [],
      after: [],
    };
    applyEntry(scoped, 'undo', { boxId: id });
    s.undo.push(scoped);
    this.onChange?.();
    return scoped;
  }
}
