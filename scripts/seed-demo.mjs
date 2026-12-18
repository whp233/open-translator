#!/usr/bin/env node
/** Seed a demo project from gallery-test samples (dev/screenshot helper). Usage: node scripts/seed-demo.mjs [baseUrl] */
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const base = process.argv[2] || 'http://127.0.0.1:3210';
const j = (r) => r.json();
const names = ['01_after_school', '02_night_action', '03_close_up'];

const existing = await fetch(base + '/api/projects').then(j);
let pid = existing.projects?.find((p) => p.name === '放课后 · 第1话 · 样张')?.id;
if (pid) {
  await fetch(base + '/api/projects/' + pid, { method: 'DELETE' }).then(j);
}
const created = await fetch(base + '/api/projects', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ name: '放课后 · 第1话 · 样张' }),
}).then(j);
pid = created.project.id;

for (const name of names) {
  const buf = await readFile(join(ROOT, 'gallery-test', 'pages', name + '.png'));
  const dataUrl = 'data:image/png;base64,' + buf.toString('base64');
  await fetch(base + '/api/projects/' + pid + '/pages', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: name + '.png', dataUrl, width: 1000, height: 1500 }),
  }).then(j);
}
const proj = await fetch(base + '/api/projects/' + pid).then(j);
proj.project.workContext = '原创校园短篇《放课后的约定》，角色：学长（先輩）、后辈（後輩）';
proj.project.glossary = [
  { source: '先輩', target: '学长', note: '后辈对学长的称呼' },
  { source: '放課後', target: '放学后', note: '' },
  { source: '屋上', target: '天台', note: '' },
];
const sizes = [32, 26, 28, 26, 38, 30];
for (let pi = 0; pi < proj.project.pages.length; pi++) {
  const page = proj.project.pages[pi];
  const ann = JSON.parse(await readFile(join(ROOT, 'gallery-test', 'annotations', names[pi] + '.json'), 'utf8'));
  page.boxes = ann.boxes.map((b, i) => ({
    id: b.id, order: b.order, x: b.x, y: b.y, w: b.w, h: b.h,
    preset: b.preset, writingMode: b.writingMode, sfxMode: b.sfxMode,
    originalText: b.originalText, translatedText: b.translatedText,
    status: b.type === 'sfx' ? 'pending' : (i % 4 === 2 ? 'question' : i === 1 ? 'proofread' : 'draft'),
    note: i === 2 ? '语气可再口语一点' : '',
    fontSize: Math.min(38, sizes[i % sizes.length]),
    strokeWidth: 2, rotation: 0,
  }));
  page.maskFile = null;
  page.autoInpaintFile = null;
}
await fetch(base + '/api/projects/' + pid, {
  method: 'PUT', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(proj.project),
}).then(j);
console.log('seeded', pid);
