const ICONS = {
  select: '<svg class="ico" viewBox="0 0 24 24"><path d="M5 3l14 9-6 1.5L10.5 20z"/></svg>',
  hand: '<svg class="ico" viewBox="0 0 24 24"><path d="M18 11V6a2 2 0 0 0-4 0v4M14 10V4a2 2 0 0 0-4 0v6M10 10.5V6a2 2 0 0 0-4 0v8l-1.6-1.6a2 2 0 0 0-2.8 2.8l4.7 4.7A4 4 0 0 0 9.1 21H15a5 5 0 0 0 5-5v-5a2 2 0 0 0-2-2z"/></svg>',
  draw: '<svg class="ico" viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="2" stroke-dasharray="3 2"/><path d="M12 9v6M9 12h6"/></svg>',
  brush: '<svg class="ico" viewBox="0 0 24 24"><path d="M9.06 11.9l8.07-8.06a2.85 2.85 0 1 1 4.03 4.03l-8.06 8.08"/><path d="M7.07 14.94c-1.66 0-3 1.35-3 3.02 0 1.33-2.5 1.52-2 2.02 1.08 1.1 2.49 2.02 4 2.02 2.2 0 4-1.8 4-4.04a3.01 3.01 0 0 0-3-3.02z"/></svg>',
  clone: '<svg class="ico" viewBox="0 0 24 24"><path d="M5 20h14"/><path d="M7 16h10l-1-4H8z"/><path d="M10 12V7a2 2 0 1 1 4 0v5"/></svg>',
  eraser: '<svg class="ico" viewBox="0 0 24 24"><path d="M7 21h10"/><path d="m16.5 3.5 4 4L9 19H5l-2.5-2.5z"/></svg>',
  undo: '<svg class="ico" viewBox="0 0 24 24"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>',
  redo: '<svg class="ico" viewBox="0 0 24 24"><path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/></svg>',
  compare: '<svg class="ico" viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>',
  plus: '<svg class="ico" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  theme: '<svg class="ico" viewBox="0 0 24 24"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
  help: '<svg class="ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>',
  settings: '<svg class="ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.02 1.51 1H21a2 2 0 1 1 0 4h-.09c-.74.02-1.25.44-1.51 1z"/></svg>',
};

export function hydrateIcons() {
  document.querySelectorAll('[data-tool] .t-ico').forEach((el) => {
    const tool = el.closest('[data-tool]')?.dataset.tool;
    if (tool && ICONS[tool]) el.innerHTML = ICONS[tool];
  });
  const map = {
    undoBtn: 'undo',
    redoBtn: 'redo',
    compareRawBtn: 'compare',
    newProjectBtn: 'plus',
    themeBtn: 'theme',
    helpBtn: 'help',
    settingsBtn: 'settings',
  };
  for (const [id, name] of Object.entries(map)) {
    const btn = document.getElementById(id);
    if (!btn) continue;
    const slot = btn.querySelector('.t-ico') || btn;
    slot.innerHTML = ICONS[name];
  }
}
