#!/usr/bin/env node
/**
 * M0 "after" runner: executes the real browser modules on the 3 sample pages.
 *
 * - inpaint: web/js/white-bubble.js (classify + direct fill flat bubbles; texture/sfx untouched)
 * - typeset: web/js/typeset.js (autoFitBoxFont + drawTypesetText)
 * - OCR / translation text is reused from the baseline run (no cloud key in CI sandbox)
 *
 * Usage: node scripts/m0-browser-run.mjs [--from gallery-test/runs/baseline-v0] [--out gallery-test/runs/after-v1]
 */
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve, join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const argVal = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const FROM = resolve(ROOT, argVal('--from', 'gallery-test/runs/baseline-v0'));
const OUT = resolve(ROOT, argVal('--out', 'gallery-test/runs/after-v1'));

function loadPlaywright() {
  const require = createRequire(import.meta.url);
  try { return require('playwright'); } catch {}
  try {
    const globalRoot = execSync('npm root -g', { encoding: 'utf8' }).trim();
    return require(join(globalRoot, 'playwright'));
  } catch {}
  throw new Error('未找到 playwright（可选：仅用于生成 M0 after 样本）');
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.css': 'text/css' };

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/__m0__') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!doctype html><meta charset="utf-8"><body>m0</body>');
    }
    const full = resolve(ROOT, '.' + decodeURIComponent(url.pathname));
    if (!full.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
    const buf = await readFile(full);
    res.writeHead(200, { 'Content-Type': MIME[extname(full)] || 'application/octet-stream' });
    res.end(buf);
  } catch {
    res.writeHead(404); res.end('not found');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const project = JSON.parse(await readFile(join(FROM, 'project.json'), 'utf8'));
const { chromium } = loadPlaywright();
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
page.on('console', (m) => { if (m.type() === 'error') console.error('[browser]', m.text()); });
await page.goto(`http://127.0.0.1:${port}/__m0__`);

const result = await page.evaluate(async (proj) => {
  const wb = await import('/web/js/white-bubble.js');
  const ts = await import('/web/js/typeset.js');
  const out = { pages: [], diagnostics: [] };
  for (const p of proj.pages) {
    const img = new Image();
    img.src = '/gallery-test/pages/' + encodeURIComponent(p.filename);
    await img.decode();
    const W = img.naturalWidth, H = img.naturalHeight;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const imageData = ctx.getImageData(0, 0, W, H);
    const route = wb.routeAndFillBubbles(imageData, W, H, p.boxes, { projectSfxMode: 'translate' });
    ctx.putImageData(imageData, 0, 0);
    const cleanedDataUrl = cv.toDataURL('image/png');

    const boxes = p.boxes.map((b) => ({ ...b }));
    const overflows = [];
    for (const box of boxes) {
      if (!box.translatedText || !box.translatedText.trim()) continue;
      if (box.preset === 'sfx' || box.sfxMode === 'keep') continue;
      ts.autoFitBoxFont(box, W, H);
      const { overflow } = ts.drawTypesetText(ctx, box, W, H, 1);
      if (overflow) overflows.push(box.id);
    }
    const renderedDataUrl = cv.toDataURL('image/png');
    out.pages.push({ page: p.page, cleanedDataUrl, renderedDataUrl, boxes, route, overflows, width: W, height: H });
  }
  return out;
}, project);

await mkdir(join(OUT, 'cleaned'), { recursive: true });
await mkdir(join(OUT, 'rendered'), { recursive: true });
const pagesOut = [];
for (const p of result.pages) {
  const b64 = (url) => Buffer.from(url.split(',')[1], 'base64');
  await writeFile(join(OUT, 'cleaned', p.page), b64(p.cleanedDataUrl));
  await writeFile(join(OUT, 'rendered', p.page), b64(p.renderedDataUrl));
  pagesOut.push({ page: p.page, filename: p.page, width: p.width, height: p.height, boxes: p.boxes });
  console.log(`[${p.page}] flat=${p.route.stats.flatCount} texture=${p.route.stats.textureCount} sfx=${p.route.stats.sfxCount} filledPx=${p.route.stats.filledPixels} overflow=${p.overflows.join(',') || 'none'}`);
}
await writeFile(join(OUT, 'project.json'), JSON.stringify({
  name: 'M0 实测 · after-v1（浏览器白泡直填 + 自动适字号）',
  kind: 'm0-run',
  runner: 'm0-browser-run.mjs',
  pages: pagesOut,
}, null, 2));
await writeFile(join(OUT, 'manifest.json'), JSON.stringify({
  name: 'after-v1',
  kind: 'browser-real-run',
  note: '修图：web/js/white-bubble.js 实际运行（flat 直填 / texture 留给模型 / sfx 只遮字）；排版：web/js/typeset.js autoFitBoxFont + drawTypesetText 实际运行；OCR/翻译文本沿用 baseline-v0 夹具（沙箱无云端 Key）。',
  ocr: 'fixture-same-as-baseline', translate: 'fixture-same-as-baseline',
  inpaint: 'browser-white-bubble-v1', typeset: 'browser-autofit-v1',
}, null, 2));

await browser.close();
server.close();
console.log('after run written to', OUT);
