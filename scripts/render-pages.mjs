#!/usr/bin/env node
/**
 * 用真实排版引擎把工程渲染成成品图（无头 Chromium），并输出排版度量。
 *
 * 用法:
 *   node scripts/render-pages.mjs <project_dir> [--out DIR] [--font-dir DIR] [--only 01,02]
 *
 * 输出:
 *   <out>/<page>.png          成品图（原图 + auto 修图层 + 排版文字）
 *   <out>/<page>.text.png     仅文字层（透明底，用于压画率/形状溢出度量）
 *   <out>/metrics.json        每框字号/fit/overflow/列数 + 页面汇总
 */
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, extname, resolve, basename } from 'node:path';
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const require = createRequire(import.meta.url);
function loadPlaywright() {
  try { return require('playwright'); } catch {}
  const g = execSync('npm root -g', { encoding: 'utf8' }).trim();
  return require(join(g, 'playwright'));
}
const { chromium } = loadPlaywright();

const args = process.argv.slice(2);
const projDir = args.find((a) => !a.startsWith('--'));
if (!projDir) { console.error('用法: node scripts/render-pages.mjs <project_dir> [--out DIR] [--font-dir DIR]'); process.exit(1); }
const argOf = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const OUT = resolve(argOf('--out') || join(projDir, 'render'));
const FONT_DIR = argOf('--font-dir') || process.env.OT_FONT_DIR || '';
const onlyArg = argOf('--only');
const ONLY = onlyArg ? onlyArg.split(',') : null;

const REPO = resolve(import.meta.dirname, '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.css': 'text/css', '.ttf': 'font/ttf' };

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/__blank__') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end('<!doctype html><meta charset="utf-8"><body>blank</body>'); }
    const full = resolve(REPO, '.' + decodeURIComponent(url.pathname));
    if (!full.startsWith(REPO)) { res.writeHead(403); return res.end(); }
    const buf = await readFile(full);
    res.writeHead(200, { 'Content-Type': MIME[extname(full)] || 'application/octet-stream' });
    res.end(buf);
  } catch { res.writeHead(404); res.end('nf'); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const FONTS = [
  ['FZLanTingHei-DB-GBK', '方正兰亭中黑_GBK(July).ttf'],
  ['FZLanTingHei-EB-GBK', '方正兰亭大黑_GBK(July).ttf'],
  ['FZYaSong-M-GBK', '方正准雅宋_GBK(July).ttf'],
  ['FZYaSong-H-GBK', '方正特雅宋_GBK(July).ttf'],
  ['DFPYuanW5-GB', '华康圆体W5(July).ttf'],
  ['DFPYuanW7-GB', '华康圆体W7(July).ttf'],
  ['DFPYuanW9-GB', '华康圆体W9(July).ttf'],
];
let fontCss = '';
if (FONT_DIR) {
  fontCss = FONTS.filter(([, f]) => existsSync(join(FONT_DIR, f)))
    .map(([fam, f]) => '@font-face{font-family:"' + fam + '";src:url("font/' + encodeURIComponent(f) + '") format("truetype");font-weight:100 900;font-display:block;}')
    .join('\n');
}

const project = JSON.parse(await readFile(join(projDir, 'project.json'), 'utf8'));
const projId = basename(projDir);
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
page.on('console', (m) => { if (m.type() === 'error') console.error('[browser]', m.text().slice(0, 300)); });
await page.goto('http://127.0.0.1:' + port + '/__blank__');
if (fontCss) {
  await page.route('**/font/*', async (route) => {
    const name = route.request().url().split('/font/').pop();
    const buf = await readFile(join(FONT_DIR, decodeURIComponent(name)));
    await route.fulfill({ status: 200, contentType: 'font/ttf', body: buf });
  });
  await page.addStyleTag({ content: fontCss });
  await page.evaluate(async () => { await document.fonts.ready; });
}

const pages = project.pages.filter((p) => !ONLY || ONLY.some((s) => (p.originalFilename || '').includes(s)));
const payload = pages.map((p) => ({
  id: p.id, file: p.originalFilename, raw: p.rawFile, auto: p.autoInpaintFile, boxes: p.boxes || [],
  base: '/projects/' + projId,
}));

const results = await page.evaluate(async (list) => {
  const ts = await import('/web/js/typeset.js');
  const out = [];
  for (const p of list) {
    const img = new Image(); img.src = p.base + '/raw/' + encodeURIComponent(p.raw); await img.decode();
    const W = img.naturalWidth, H = img.naturalHeight;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    ctx.drawImage(img, 0, 0);
    if (p.auto) {
      try { const a = new Image(); a.src = p.base + '/auto/' + encodeURIComponent(p.auto); await a.decode(); ctx.drawImage(a, 0, 0, W, H); } catch {}
    }
    const tcv = document.createElement('canvas'); tcv.width = W; tcv.height = H;
    const tctx = tcv.getContext('2d');
    const boxes = [];
    for (const raw of p.boxes) {
      if (!raw.translatedText || !raw.translatedText.trim()) continue;
      if (raw.preset === 'sfx' || raw.sfxMode === 'keep') continue;
      const b = { ...raw };
      ts.autoFitBoxFont(b, W, H);
      const r = ts.drawTypesetText(ctx, b, W, H, 1);
      ts.drawTypesetText(tctx, b, W, H, 1);
      boxes.push({
        id: b.id, order: b.order, fontSize: b.fontSize,
        srcGlyphH: b.src?.glyphH || 0,
        fit: b.layout?.fit || null, cols: b.layout?.cols || null,
        overflow: Boolean(r && r.overflow), layoutOverflow: Boolean(b.layoutOverflow),
        violations: (r && r.violations) || [], cellsTotal: (r && r.cellsTotal) || 0, cellsOut: (r && r.cellsOut) || 0,
        shape: b.shape?.kind || null,
        origLen: Array.from(String(raw.originalText || '').replace(/\s+/g, '')).length,
        transLen: Array.from(String(raw.translatedText || '').replace(/\s+/g, '')).length,
      });
    }
    out.push({ id: p.id, file: p.file, w: W, h: H, url: cv.toDataURL('image/png'), textUrl: tcv.toDataURL('image/png'), boxes });
  }
  return out;
}, payload);

await mkdir(OUT, { recursive: true });
const summary = [];
for (const r of results) {
  const name = (r.file || r.id).replace(/\.(jpg|jpeg|png)$/i, '');
  await writeFile(join(OUT, name + '.png'), Buffer.from(r.url.split(',')[1], 'base64'));
  await writeFile(join(OUT, name + '.text.png'), Buffer.from(r.textUrl.split(',')[1], 'base64'));
  const over = r.boxes.filter((b) => b.overflow || b.layoutOverflow).map((b) => b.id);
  const fits = {};
  for (const b of r.boxes) fits[b.fit || 'v1'] = (fits[b.fit || 'v1'] || 0) + 1;
  summary.push({ file: r.file, w: r.w, h: r.h, boxes: r.boxes.length, overflow: over, fits });
}
await writeFile(join(OUT, 'metrics.json'), JSON.stringify({ out: OUT, pages: results.map((r) => ({ id: r.id, file: r.file, w: r.w, h: r.h, boxes: r.boxes })), summary }, null, 2));
console.log(JSON.stringify(summary, null, 1));
await browser.close();
server.close();
