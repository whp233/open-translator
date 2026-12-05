import { PRESETS, STATUS_META, TOOL_HINTS } from './constants.js';
import { escapeHtml } from './api.js';

export function showToast(message, type = 'info', duration = 3200) {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  container.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 220);
  }, duration);
}

export function openModal(modalId) {
  document.querySelectorAll('.modal-backdrop').forEach((m) => m.classList.add('hidden'));
  const target = document.getElementById(modalId);
  if (target) {
    target.classList.remove('hidden');
    const focusEl = target.querySelector('input:not([type="hidden"]), button.btn-primary');
    if (focusEl) setTimeout(() => focusEl.focus(), 40);
  }
}

export function closeAllModals() {
  document.querySelectorAll('.modal-backdrop').forEach((m) => m.classList.add('hidden'));
}

export function updateSaveBadge(els, saveState) {
  // saveState: 'saved' | 'dirty' | 'saving'
  const badge = els.saveStatusBadge;
  if (!badge) return;
  badge.dataset.state = saveState;
  if (saveState === 'saving') {
    badge.textContent = '保存中…';
  } else if (saveState === 'dirty') {
    badge.textContent = '未保存';
  } else {
    badge.textContent = '已保存';
  }
}

export function updatePipelineState(els, page) {
  const hasPage = Boolean(page);
  const boxes = page?.boxes || [];
  const hasBoxes = boxes.length > 0;
  const hasOcr = boxes.some((b) => (b.originalText || '').trim().length > 0);
  const hasInpaint = Boolean(page?.autoInpaintFile || page?.paintFile);
  const hasTrans = boxes.some((b) => (b.translatedText || '').trim().length > 0);

  const setStepState = (btn, done, enabled) => {
    if (!btn) return;
    btn.classList.toggle('is-done', done);
    if (!btn.classList.contains('is-loading')) {
      btn.disabled = !enabled;
    }
  };

  setStepState(els.detectWorkerBtn, hasBoxes, hasPage);
  setStepState(els.collageOcrBtn, hasOcr, hasBoxes);
  setStepState(els.inpaintWorkerBtn, hasInpaint, hasPage);
  setStepState(els.translatePageBtn, hasTrans, hasBoxes);
  setStepState(els.exportPngBtn, false, hasPage);
}

export function updateToolOptionsBar(els, state) {
  const tool = state.tool;
  const showBrushSize = ['brush', 'eraser', 'erase_auto', 'clone'].includes(tool);
  const showBrushColor = tool === 'brush';
  const showClonePick = tool === 'clone';
  const showSelectActions = tool === 'select' || tool === 'draw';

  els.optBrushSizeGroup.classList.toggle('hidden', !showBrushSize);
  els.optBrushColorGroup.classList.toggle('hidden', !showBrushColor);
  els.optCloneGroup.classList.toggle('hidden', !showClonePick);
  els.optSelectActions.classList.toggle('hidden', !showSelectActions);

  els.pickCloneBtn.classList.toggle('active', state.clonePicking);
  if (state.cloneSource) {
    els.cloneCoordsBadge.textContent = `取样 (${Math.round(state.cloneSource.x)}, ${Math.round(state.cloneSource.y)})`;
  } else {
    els.cloneCoordsBadge.textContent = '未取样';
  }

  els.toolHintText.textContent = TOOL_HINTS[tool] || '';
}

export function renderPageList(els, state) {
  const pages = state.project?.pages || [];
  els.pageCount.textContent = String(pages.length);

  if (!pages.length) {
    els.pageList.innerHTML = `<li class="empty-mini">拖入漫画图片，或点击上方「导入」</li>`;
    return;
  }

  els.pageList.innerHTML = pages
    .map((p, idx) => {
      const active = p.id === state.pageId ? 'active' : '';
      const boxes = p.boxes || [];
      const doneCount = boxes.filter((b) => (b.translatedText || '').trim()).length;
      const pct = boxes.length ? Math.round((doneCount / boxes.length) * 100) : 0;
      const thumbUrl = `/api/projects/${state.project.id}/files/raw/${encodeURIComponent(p.rawFile)}`;
      return `<li class="page-item ${active}" data-page-id="${p.id}">
        <div class="page-thumb-wrap">
          <img class="page-thumb" src="${thumbUrl}" alt="P${idx + 1}" loading="lazy" />
          <span class="page-index">P${idx + 1}</span>
        </div>
        <div class="page-meta">
          <div class="page-name" title="${escapeHtml(p.originalFilename)}">${escapeHtml(p.originalFilename)}</div>
          <div class="page-sub">
            <span>${boxes.length} 框</span>
            ${boxes.length ? `<span>已译 ${doneCount}/${boxes.length}</span>` : '<span>待切框</span>'}
          </div>
          <div class="page-progress"><div class="page-progress-bar" style="width:${pct}%"></div></div>
        </div>
      </li>`;
    })
    .join('');
}

export function renderBoxList(els, state, page) {
  const allBoxes = page?.boxes || [];
  const total = allBoxes.length;
  const proofCount = allBoxes.filter((b) => b.status === 'proofread').length;
  const transCount = allBoxes.filter((b) => (b.translatedText || '').trim()).length;

  els.progressSummary.textContent = total ? `已校 ${proofCount} · 已译 ${transCount} / ${total}` : '暂无气泡';
  els.progressBarFill.style.width = total ? `${Math.round((proofCount / total) * 100)}%` : '0%';

  if (total === 0) {
    els.boxList.innerHTML = `<div class="empty-card">
      <p>当前页暂无气泡框</p>
      <span>点击顶部 <strong>1. 切框 (CTD)</strong> 自动检测，或按 <kbd>R</kbd> 手动画框</span>
    </div>`;
    renderBoxInspector(els, null);
    return;
  }

  const filter = state.boxFilter || 'all';
  const filtered = filter === 'all' ? allBoxes : allBoxes.filter((b) => (b.status || 'pending') === filter);

  if (filtered.length === 0) {
    els.boxList.innerHTML = `<div class="empty-card"><p>当前筛选下没有气泡</p></div>`;
  } else {
    els.boxList.innerHTML = filtered
      .map((b) => {
        const active = b.id === state.selectedBoxId;
        const st = STATUS_META[b.status || 'pending'] || STATUS_META.pending;
        const presetLabel = PRESETS[b.preset || 'dialogue']?.label || '对话';
        if (!active) {
          const origPreview = (b.originalText || '').trim() || '（无原文）';
          const transPreview = (b.translatedText || '').trim() || '（待填写译文）';
          return `<div class="box-card compact" data-box-id="${b.id}">
            <div class="box-compact-head">
              <span class="box-order">#${b.order}</span>
              <span class="status-dot" style="background:${st.color}" title="${st.label}"></span>
              <span class="box-compact-preset">${presetLabel} · ${b.writingMode === 'horizontal' ? '横' : '竖'}</span>
              <span class="box-compact-status">${st.label}</span>
            </div>
            <div class="box-compact-orig">${escapeHtml(origPreview)}</div>
            <div class="box-compact-trans ${b.translatedText?.trim() ? '' : 'is-empty'}">${escapeHtml(transPreview)}</div>
          </div>`;
        }

        return `<div class="box-card active" data-box-id="${b.id}">
          <div class="box-head">
            <div class="box-head-left">
              <span class="box-order active">#${b.order}</span>
              <select class="status-sel" data-field="status" aria-label="校对状态">
                <option value="pending" ${(b.status || 'pending') === 'pending' ? 'selected' : ''}>待翻</option>
                <option value="draft" ${b.status === 'draft' ? 'selected' : ''}>初翻</option>
                <option value="proofread" ${b.status === 'proofread' ? 'selected' : ''}>已校</option>
                <option value="question" ${b.status === 'question' ? 'selected' : ''}>存疑</option>
              </select>
            </div>
            <div class="box-head-actions">
              <button class="icon-mini-btn ${b.status === 'proofread' ? 'is-checked' : ''}" data-action="toggle-proofread" title="标记为已校">✓</button>
              <button class="icon-mini-btn danger" data-action="delete" title="删除该气泡 (Delete)">✕</button>
            </div>
          </div>
          <label class="mini-field">
            <span>原文</span>
            <textarea data-field="originalText" rows="2" placeholder="日文原文...">${escapeHtml(b.originalText || '')}</textarea>
          </label>
          <label class="mini-field">
            <span>译文（竖排支持 ！？ 纵中横）</span>
            <textarea data-field="translatedText" rows="2" placeholder="输入中文译文...">${escapeHtml(b.translatedText || '')}</textarea>
          </label>
        </div>`;
      })
      .join('');
  }

  const selectedBox = allBoxes.find((b) => b.id === state.selectedBoxId) || null;
  renderBoxInspector(els, selectedBox);
}

export function renderBoxInspector(els, box) {
  if (!box) {
    els.boxInspector.classList.add('hidden');
    return;
  }
  els.boxInspector.classList.remove('hidden');
  els.inspectorTitle.textContent = `气泡 #${box.order} 嵌字属性`;

  els.inspectorPresetGroup.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.preset === (box.preset || 'dialogue'));
  });
  els.inspectorModeGroup.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === (box.writingMode || 'vertical'));
  });

  els.inspFontSize.value = String(box.fontSize || 22);
  els.inspStrokeWidth.value = String(box.strokeWidth ?? 3);
  els.inspRotation.value = String(box.rotation || 0);
}

export function renderGlossary(els, state) {
  const list = state.project?.glossary || [];
  els.glossaryCount.textContent = String(list.length);
  if (!list.length) {
    els.glossaryList.innerHTML = `<li class="empty-mini">暂无术语，可点击上方 AI 自动提取或手动添加</li>`;
    return;
  }
  els.glossaryList.innerHTML = list
    .map(
      (g, idx) => `<li class="glossary-item">
        <div class="glossary-pair">
          <span class="gloss-src">${escapeHtml(g.source)}</span>
          <span class="gloss-arrow">→</span>
          <span class="gloss-dst">${escapeHtml(g.target)}</span>
          ${g.note ? `<span class="gloss-note">${escapeHtml(g.note)}</span>` : ''}
        </div>
        <button class="icon-mini-btn danger" data-gloss-idx="${idx}" title="删除术语">✕</button>
      </li>`
    )
    .join('');
}
