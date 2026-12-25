const S = (body) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const ICONS = {
  select: S('<path d="M5 3l14 9-6 1.5L10.5 20z"/>'),
  check: S('<path d="m5 12 5 5L20 7"/>'),
  hand: S('<path d="M18 11V6a2 2 0 0 0-4 0v4M14 10V4a2 2 0 0 0-4 0v6M10 10.5V6a2 2 0 0 0-4 0v8l-1.6-1.6a2 2 0 0 0-2.8 2.8l4.7 4.7A4 4 0 0 0 9.1 21H15a5 5 0 0 0 5-5v-5a2 2 0 0 0-2-2z"/>'),
  draw: S('<rect x="4" y="4" width="16" height="16" rx="2" stroke-dasharray="3 2"/><path d="M12 9v6M9 12h6"/>'),
  brush: S('<path d="M9.06 11.9l8.07-8.06a2.85 2.85 0 1 1 4.03 4.03l-8.06 8.08"/><path d="M7.07 14.94c-1.66 0-3 1.35-3 3.02 0 1.33-2.5 1.52-2 2.02 1.08 1.1 2.49 2.02 4 2.02 2.2 0 4-1.8 4-4.04a3.01 3.01 0 0 0-3-3.02z"/>'),
  clone: S('<path d="M5 20h14"/><path d="M7 16h10l-1-4H8z"/><path d="M10 12V7a2 2 0 1 1 4 0v5"/>'),
  eraser: S('<path d="M7 21h10"/><path d="m16.5 3.5 4 4L9 19H5l-2.5-2.5z"/><path d="m12 8 4 4"/>'),
  undo: S('<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>'),
  redo: S('<path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>'),
  compare: S('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>'),
  plus: S('<path d="M12 5v14M5 12h14"/>'),
  dots: S('<circle cx="5" cy="12" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><circle cx="19" cy="12" r="1.2" fill="currentColor"/>'),
  edit: S('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4z"/>'),
  download: S('<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M4 20h16"/>'),
  upload: S('<path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 20h16"/>'),
  trash: S('<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/><path d="M10 11v6M14 11v6"/>'),
  play: S('<path d="M7 4l13 8-13 8z" fill="currentColor" stroke="none"/>'),
  layers: S('<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/><path d="m3 17.5 9 5 9-5" opacity=".55"/>'),
  sliders: S('<path d="M4 6h10M18 6h2M4 12h2M10 12h10M4 18h8M16 18h4"/><circle cx="16" cy="6" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="14" cy="18" r="2"/>'),
  scan: S('<path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/><path d="M7 12h10"/>'),
  image: S('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 16-5-5L5 20"/>'),
  archive: S('<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8"/><path d="M10 12h4"/>'),
  theme: S('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  help: S('<circle cx="12" cy="12" r="9"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>'),
  settings: S('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.02 1.51 1H21a2 2 0 1 1 0 4h-.09c-.74.02-1.25.44-1.51 1z"/>'),
  sort: S('<path d="M4 6h16M6 12h12M9 18h6"/>'),
  fit: S('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/><path d="M8 12h8"/>'),
  reset: S('<path d="M4 4v6h6"/><path d="M5.5 15a7 7 0 1 0 1.2-7.5L4 10"/>'),
  copy: S('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>'),
  sparkles: S('<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>'),
  close: S('<path d="M6 6l12 12M18 6 6 18"/>'),
  translate: S('<path d="M4 5h8M8 3v2M5 9c1.5 3 4 5 7 6M11 5c-.5 3-2 6-5 8"/><path d="M13 20l4-10 4 10M14.5 16.5h5"/>'),
  wand: S('<path d="M15 4V2M15 22v-2M8 9l-2-2M22 15h-2M4 15H2M8 21l-2 2M22 9l-2 2"/><path d="m14 10 8 8-2 2-8-8z"/><path d="M6 6l12 12"/>'),
  regionUndo: S('<rect x="3" y="4" width="18" height="16" rx="2" stroke-dasharray="4 2.5"/><path d="M9 14.5 6 11.5l3-3"/><path d="M6 11.5h7a3.5 3.5 0 0 1 0 7h-3"/>'),
};

export function hydrateIcons() {
  document.querySelectorAll('[data-icon]').forEach((el) => {
    const name = el.dataset.icon;
    const svg = ICONS[name];
    if (!svg) return;
    if (el.children.length && !el.classList.contains('icon-btn')) {
      el.insertAdjacentHTML('afterbegin', svg);
    } else if (el.textContent.trim()) {
      el.insertAdjacentHTML('afterbegin', svg);
    } else {
      el.innerHTML = svg;
    }
  });
  const map = {
    undoBtn: 'undo', redoBtn: 'redo', compareRawBtn: 'compare',
    newProjectBtn: 'plus', themeBtn: 'theme', helpBtn: 'help', settingsBtn: 'settings',
  };
  for (const [id, name] of Object.entries(map)) {
    const btn = document.getElementById(id);
    if (!btn || btn.querySelector('svg')) continue;
    const slot = btn.querySelector('.t-ico') || btn;
    slot.innerHTML = ICONS[name];
  }
}
