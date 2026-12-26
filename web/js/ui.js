import { escapeHtml } from './api.js';
import { state, currentPage, currentBox, STAGE_KEYS, stageStatus, history } from './state.js';
import { pageReviewInfo } from './page-status.js';
import { resolveBoxStyle } from './typeset.js';

export function showToast(msg, tone = 'info', durationMs = 3200) {
  const stack = document.getElementById('toastStack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = 'toast';
  if (tone !== 'info') el.dataset.tone = tone;
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(4px)';
    el.style.transition = 'opacity 0.18s ease, transform 0.18s ease';
    setTimeout(() => el.remove(), 200);
  }, durationMs);
}

export function showModalConfirm({ title = '确认操作', message, confirmText = '确定', danger = false }) {
  const dlg = document.getElementById('modalDialog');
  const titleEl = document.getElementById('modalTitle');
  const msgEl = document.getElementById('modalMsg');
  const inputEl = document.getElementById('modalInput');
  const okBtn = document.getElementById('modalConfirmBtn');
  const cancelBtn = document.getElementById('modalCancelBtn');

  titleEl.textContent = title;
  msgEl.textContent = message;
  inputEl.classList.add('hidden');
  okBtn.textContent = confirmText;
  okBtn.className = danger ? 'btn danger solid' : 'btn primary';

  return new Promise((resolve) => {
    const cleanup = (val) => {
      okBtn.onclick = null;
      cancelBtn.onclick = null;
      dlg.oncancel = null;
      if (dlg.open) dlg.close();
      resolve(val);
    };
    okBtn.onclick = (e) => { e.preventDefault(); cleanup(true); };
    cancelBtn.onclick = () => cleanup(false);
    dlg.oncancel = (e) => { e.preventDefault(); cleanup(false); };
    dlg.showModal();
  });
}

export function showModalInput({ title = '输入', message = '', defaultValue = '', placeholder = '' }) {
  const dlg = document.getElementById('modalDialog');
  const titleEl = document.getElementById('modalTitle');
  const msgEl = document.getElementById('modalMsg');
  const inputEl = document.getElementById('modalInput');
  const okBtn = document.getElementById('modalConfirmBtn');
  const cancelBtn = document.getElementById('modalCancelBtn');

  titleEl.textContent = title;
  msgEl.textContent = message;
  inputEl.classList.remove('hidden');
  inputEl.value = defaultValue;
  inputEl.placeholder = placeholder;
  okBtn.textContent = '确定';
  okBtn.className = 'btn primary';

  return new Promise((resolve) => {
    const cleanup = (val) => {
      okBtn.onclick = null;
      cancelBtn.onclick = null;
      dlg.oncancel = null;
      if (dlg.open) dlg.close();
      resolve(val);
    };
    okBtn.onclick = (e) => {
      e.preventDefault();
      cleanup(inputEl.value.trim() || null);
    };
    cancelBtn.onclick = () => cleanup(null);
    dlg.oncancel = (e) => { e.preventDefault(); cleanup(null); };
    dlg.showModal();
    setTimeout(() => { inputEl.focus(); inputEl.select(); }, 30);
  });
}

export function renderPageList(els) {
  const pages = state.project?.pages || [];
  const sfxMode = state.project?.sfxMode || 'translate';
  const infoById = new Map(pages.map((p) => [p.id, pageReviewInfo(p, sfxMode)]));
  els.pageCount.textContent = String(pages.length);
  if (els.reviewPageCount) {
    els.reviewPageCount.textContent = String(pages.filter((p) => infoById.get(p.id).total > 0).length);
  }
  const errorCount = pages.filter((p) => p.batchError).length;
  if (els.batchErrorCount) els.batchErrorCount.textContent = String(errorCount);
  els.batchErrorChip?.classList.toggle('hidden', errorCount === 0);
  if (!pages.length) {
    els.pageList.innerHTML = '<li class="page-queue-empty"><span>还没有页面</span><small>点击右上角「导入」或拖入图片</small></li>';
    return;
  }
  const visible = state.pageQueueFilter === 'review'
    ? pages.filter((p) => infoById.get(p.id).total > 0)
    : state.pageQueueFilter === 'error'
      ? pages.filter((p) => p.batchError)
      : pages;
  if (!visible.length) {
    els.pageList.innerHTML = state.pageQueueFilter === 'error'
      ? '<li class="page-queue-empty"><span>没有批量错误的页面</span><small>批量处理失败的页面会显示在这里</small></li>'
      : '<li class="page-queue-empty"><span>所有页面都已复核</span><small>没有存疑、未译或待校气泡</small></li>';
    return;
  }
  els.pageList.innerHTML = visible
    .map((p) => {
      const idx = pages.indexOf(p);
      const st = stageStatus(p);
      const info = infoById.get(p.id);
      const dots = STAGE_KEYS.map((k) => `<i class="${st[k].done ? 'on' : ''}" title="${STAGE_LABEL[k]}"></i>`).join('');
      const thumbUrl = `/api/projects/${state.project.id}/files/raw/${encodeURIComponent(p.rawFile)}`;
      const issueParts = [];
      if (info.question) issueParts.push(`存疑 ${info.question}`);
      if (info.untranslated) issueParts.push(`未译 ${info.untranslated}`);
      if (info.unproofread) issueParts.push(`待校 ${info.unproofread}`);
      const issues = issueParts.length
        ? `<span class="page-issues" title="还需人工处理：${issueParts.join('，')}">${issueParts.join(' · ')}</span>`
        : '';
      const batchErr = p.batchError
        ? `<span class="page-issues page-batch-error" title="${escapeHtml(`批量处理失败：${p.batchError.stageLabel || '处理'} — ${p.batchError.message || ''}`)}">错误 · ${escapeHtml(p.batchError.stageLabel || '失败')}</span>`
        : '';
      return `<li class="page-chip ${p.id === state.pageId ? 'active' : ''}" data-page-id="${p.id}" title="${escapeHtml(p.originalFilename)}">
        <div class="page-thumb-wrap">
          <img class="page-thumb" src="${thumbUrl}" loading="lazy" alt="P${idx + 1}" />
          <span class="page-num">${String(idx + 1).padStart(2, '0')}</span>
        </div>
        <div class="page-meta">
          <div class="page-title-row"><b>P${idx + 1}</b><span class="dots">${dots}</span></div>
          <span class="page-name">${escapeHtml(p.originalFilename)}</span>
          <span class="page-state">${pagesStateText(st)}</span>${issues}${batchErr}
        </div>
        <button class="page-del-btn" data-del-page="${p.id}" title="移除此页" aria-label="删除 P${idx + 1}">✕</button>
      </li>`;
    })
    .join('');
  els.pageList.querySelector('.active')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
}

const STAGE_LABEL = { detect: '切框', ocr: '识字', inpaint: '修图', translate: '初翻' };

function pagesStateText(st) {
  if (st.noText) return '无对白页';
  if (!st.detect.done) return '未开始';
  if (!st.ocr.done) return '待识字';
  if (!st.inpaint.done) return '待修图';
  if (!st.translate.done) return '待初翻';
  return '已完成';
}

export function updateBoxSummary(els) {
  const page = currentPage();
  const boxes = page?.boxes || [];
  const todo = boxes.filter((b) => (b.status || 'pending') === 'pending').length;
  const ask = boxes.filter((b) => b.status === 'question').length;
  els.boxSummary.textContent = boxes.length
    ? `${boxes.length} 个气泡${todo ? ` · ${todo} 待翻` : ''}${ask ? ` · ${ask} 存疑` : ''}`
    : '暂无气泡';
}

export function formatBoxPreview(box) {
  const txt = (box.translatedText || '').trim() || (box.originalText || '').trim();
  return txt ? txt.replace(/\s+/g, ' ').slice(0, 80) : '（暂无译文）';
}

function statusOptions(st) {
  const opt = (v, cur, label) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${label}</option>`;
  return opt('pending', st, '待翻') + opt('draft', st, '初翻') + opt('question', st, '存疑') + opt('proofread', st, '已校');
}

export function renderBoxList(els) {
  const page = currentPage();
  const boxes = page?.boxes || [];
  updateBoxSummary(els);

  const filtered = state.statusFilter === 'all'
    ? boxes
    : boxes.filter((b) => (b.status || 'pending') === state.statusFilter);

  if (boxes.length === 0) {
    els.boxList.innerHTML = '<div class="empty-pane"><strong>本页还没有气泡框</strong><p>点击顶部「切框」自动检测，或按 <b>R</b> 在画布手动画框。</p></div>';
    return;
  }
  if (filtered.length === 0) {
    els.boxList.innerHTML = '<div class="empty-pane"><p>当前筛选条件下没有气泡。</p></div>';
    return;
  }

  const presetLabel = { dialogue: '对话', thought: '独白', shout: '爆发', sfx: '拟声' };
  const classic = document.documentElement.dataset.uiStyle === 'classic';

  els.boxList.innerHTML = filtered
    .map((b) => {
      const st = b.status || 'pending';
      const dirLabel = b.writingMode === 'horizontal' ? '横排' : '竖排';
      const pLabel = presetLabel[b.preset || 'dialogue'] || '对话';
      const fSize = b.fontSize || 22;
      const overflow = state.overflowBoxes?.has(b.id);
      const active = b.id === state.selectedBoxId;
      const overflowBadge = overflow ? '<span class="overflow-badge" title="当前字号超出气泡框">溢出</span>' : '';
      const head = `<header class="box-head">
          <button class="box-num" data-action="focus-box" title="在画布居中查看 #${b.order}">#${b.order}</button>${classic ? '' : `
          <div class="box-preview" aria-hidden="true">${escapeHtml(formatBoxPreview(b))}</div>`}
          <button class="box-meta-chip" data-action="open-typeset" title="点击进入「排版」精调样式">${dirLabel} · ${pLabel} · ${fSize}px</button>
          ${overflowBadge}
          <select class="status-select" data-field="status" aria-label="校对状态">${statusOptions(st)}</select>
        </header>`;
      const lastEntry = history.lastEntryForBox(b.id);
      const undoBtn = lastEntry
        ? `<button class="mini-act" data-action="undo-box" title="撤回本框最近一次改动：${escapeHtml(lastEntry.label || '操作')}">撤回</button>`
        : '';
      const fields = `<label class="box-field">
          <span class="box-field-label">原文</span>
          <textarea class="src" rows="2" data-field="originalText" placeholder="日文原文（点「重识」或直接输入）">${escapeHtml(b.originalText || '')}</textarea>
        </label>
        <label class="box-field">
          <span class="box-field-label">译文</span>
          <textarea class="dst" rows="2" data-field="translatedText" placeholder="中文译文（换行 = 手动断列/断行 · Ctrl+Enter 标记已校并跳下一框）">${escapeHtml(b.translatedText || '')}</textarea>
        </label>
        <footer class="box-foot">
          <span class="box-note ${b.note ? '' : 'hidden'}">${escapeHtml(b.note || '')}</span>
          <div class="box-actions">
            ${undoBtn}
            <button class="mini-act" data-action="reocr" title="仅重识此框原文">重识</button>
            <button class="mini-act" data-action="retrans" title="结合上下文重翻此框">重翻</button>
            <button class="mini-act danger" data-action="delete" title="删除此框">删</button>
          </div>
        </footer>`;
      return classic
        ? `<article class="box-card ${active ? 'active' : ''}" data-box-id="${b.id}" data-status="${st}">
        ${head}
        ${fields}
      </article>`
        : `<article class="box-card ${active ? 'active' : ''}" data-box-id="${b.id}" data-status="${st}">
        ${head}
        <div class="box-editor">
          ${fields}
        </div>
      </article>`;
    })
    .join('');
}

export function syncTypesetInspector(els) {
  const box = currentBox();
  if (!box) {
    els.typesetEmpty.classList.remove('hidden');
    els.typesetForm.classList.add('hidden');
    return;
  }
  els.typesetEmpty.classList.add('hidden');
  els.typesetForm.classList.remove('hidden');

  const st = resolveBoxStyle(box);
  els.tsBoxTitle.textContent = `#${box.order}`;
  els.tsPresetGrid.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.preset === (box.preset || 'dialogue'));
  });
  els.tsWritingMode.value = box.writingMode === 'horizontal' ? 'horizontal' : 'vertical';
  els.tsSfxMode.value = box.sfxMode || 'inherit';
  els.tsFontFamily.value = st.fontKey;
  els.tsFontSize.value = String(st.fontSize);
  els.tsFontSizeVal.textContent = String(st.fontSize);
  els.tsStrokeWidth.value = String(st.strokeWidth);
  els.tsStrokeWidthVal.textContent = String(st.strokeWidth);
  els.tsFillColor.value = st.fillColor;
  els.tsStrokeColor.value = st.strokeColor;
  els.tsRotation.value = String(st.rotation);
  els.tsRotationVal.textContent = `${st.rotation}°`;
  els.tsLineHeight.value = String(st.lineHeight);
  els.tsLineHeightVal.textContent = Number(st.lineHeight).toFixed(2);
  els.tsStyleGrid?.querySelectorAll('[data-textstyle]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.textstyle === (st.textStyle || 'solid'));
  });
  if (els.tsEmphasisText) els.tsEmphasisText.value = st.emphasisText || '';
  if (els.tsTextDepth) els.tsTextDepth.value = String(st.textDepth ?? 0);
}

export function renderGlossary(els) {
  const list = state.project?.glossary || [];
  if (!list.length) {
    els.glossaryList.innerHTML = '<li class="empty-pane"><p>暂无术语。可输入作品背景后点「提取官方术语表」，或手动添加。</p></li>';
    return;
  }
  els.glossaryList.innerHTML = list
    .map(
      (g, idx) => `<li class="glossary-item">
        <div class="glossary-text"><strong>${escapeHtml(g.source)}</strong><span class="gloss-arrow">→</span><span>${escapeHtml(g.target)}</span>${g.note ? `<small>${escapeHtml(g.note)}</small>` : ''}</div>
        <button class="mini-act danger" data-gloss-idx="${idx}">删</button>
      </li>`
    )
    .join('');
}

export function syncToolSelectionUI(els) {
  document.body.dataset.tool = state.tool;
  els.toolGrid.querySelectorAll('[data-tool]').forEach((b) => {
    b.classList.toggle('active', b.dataset.tool === state.tool);
  });
  document.querySelectorAll('[data-for]').forEach((el) => {
    const tools = el.dataset.for.split(' ');
    if (el.id === 'selectQuickActions') {
      el.hidden = !(state.tool === 'select' && state.selectedBoxId);
    } else if (el.id === 'selectHintText') {
      el.hidden = !(state.tool === 'select' && !state.selectedBoxId);
    } else {
      el.hidden = !tools.includes(state.tool);
    }
  });
  document.querySelectorAll('[data-erase-target]').forEach((b) => {
    b.classList.toggle('active', b.dataset.eraseTarget === state.eraseTarget);
  });
  document.querySelectorAll('[data-clone-src]').forEach((b) => {
    b.classList.toggle('active', b.dataset.cloneSrc === state.cloneSrcMode);
  });
}
