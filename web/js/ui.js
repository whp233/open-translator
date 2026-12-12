import { escapeHtml } from './api.js';
import { state, currentPage, currentBox, stageStatus, STAGE_KEYS } from './state.js';
import { resolveBoxStyle, normalizeFontFamily } from './typeset.js';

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
    el.style.transition = 'opacity 0.18s ease';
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
  okBtn.className = danger ? 'danger' : 'primary';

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
  okBtn.className = 'primary';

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
  els.pageCount.textContent = String(pages.length);
  els.pageList.innerHTML = pages
    .map((p, idx) => {
      const st = stageStatus(p);
      const dots = STAGE_KEYS.map((k) => `<i class="${st[k].done ? 'on' : ''}"></i>`).join('');
      const thumbUrl = `/api/projects/${state.project.id}/files/raw/${encodeURIComponent(p.rawFile)}`;
      return `<li class="page-chip ${p.id === state.pageId ? 'active' : ''}" data-page-id="${p.id}" title="${escapeHtml(p.originalFilename)}">
        <img class="page-thumb" src="${thumbUrl}" loading="lazy" alt="P${idx + 1}" />
        <div class="page-meta">
          <div class="page-title-row"><b>P${idx + 1}</b><span class="dots">${dots}</span></div>
          <span class="page-name">${escapeHtml(p.originalFilename)}</span>
        </div>
        <button class="page-del-btn" data-del-page="${p.id}" title="移除此页" aria-label="删除 P${idx + 1}">✕</button>
      </li>`;
    })
    .join('');
  els.pageList.querySelector('.active')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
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

export function renderBoxList(els) {
  const page = currentPage();
  const boxes = page?.boxes || [];
  updateBoxSummary(els);

  const filtered = state.statusFilter === 'all'
    ? boxes
    : boxes.filter((b) => (b.status || 'pending') === state.statusFilter);

  if (boxes.length === 0) {
    els.boxList.innerHTML = '<div class="empty-pane">本页还没有气泡框。<br/>点击顶部「处理本页」自动切框，或按 <b>R</b> 在画布手动画框。</div>';
    return;
  }
  if (filtered.length === 0) {
    els.boxList.innerHTML = '<div class="empty-pane">当前筛选条件下没有气泡。</div>';
    return;
  }

  const opt = (v, cur, label) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${label}</option>`;
  const presetLabel = { dialogue: '对话', thought: '独白', shout: '爆发', sfx: '拟声' };

  els.boxList.innerHTML = filtered
    .map((b) => {
      const st = b.status || 'pending';
      const dirLabel = b.writingMode === 'horizontal' ? '横排' : '竖排';
      const pLabel = presetLabel[b.preset || 'dialogue'] || '对话';
      const fSize = b.fontSize || 22;
      return `<div class="box-card ${b.id === state.selectedBoxId ? 'active' : ''}" data-box-id="${b.id}" data-status="${st}">
        <div class="box-head">
          <span class="box-num" data-action="focus-box" title="在画布居中查看 #${b.order}">#${b.order}</span>
          <span class="box-meta-chip" data-action="open-typeset" title="点击进入「排版」精调样式">${dirLabel} · ${pLabel} · ${fSize}px</span>
          <select data-field="status" aria-label="校对状态">${opt('pending', st, '待翻')}${opt('draft', st, '初翻')}${opt('proofread', st, '已校')}${opt('question', st, '存疑')}</select>
          <button class="mini-act" data-action="reocr" title="仅重识此框原文">重识</button>
          <button class="mini-act" data-action="retrans" title="结合上下文重翻此框">重翻</button>
          <button class="mini-act danger" data-action="delete" title="删除此框">删</button>
        </div>
        <textarea class="src" rows="3" data-field="originalText" placeholder="日文原文（点「重识」或直接输入）">${escapeHtml(b.originalText || '')}</textarea>
        <textarea class="dst" rows="3" data-field="translatedText" placeholder="中文译文（Ctrl+Enter 标记已校并跳下一框）">${escapeHtml(b.translatedText || '')}</textarea>
        ${b.note ? `<div class="box-note">${escapeHtml(b.note)}</div>` : ''}
      </div>`;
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

  const st = resolveBoxStyle(box, { fontFamily: normalizeFontFamily(state.settings?.typesetFontFamily) });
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
}

export function renderGlossary(els) {
  const list = state.project?.glossary || [];
  if (!list.length) {
    els.glossaryList.innerHTML = '<li class="empty-pane">暂无术语。可输入作品背景后点「提取官方术语表」，或手动添加。</li>';
    return;
  }
  els.glossaryList.innerHTML = list
    .map(
      (g, idx) => `<li class="glossary-item">
        <span><strong>${escapeHtml(g.source)}</strong> → ${escapeHtml(g.target)}${g.note ? ` <small style="color:var(--muted)">(${escapeHtml(g.note)})</small>` : ''}</span>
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
