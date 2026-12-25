#!/usr/bin/env node
/**
 * benchmark 成品渲染：用真实排版引擎（web/js/typeset.js）+ 组字体渲染「原图 + 修图层 + 嵌字」，
 * 并统计排版溢出。产出 out/*.png 与 out/render.json。
 *
 * 用法：node scripts/bench-render.mjs --project projects/<工程目录> [--out DIR] [--font-dir DIR]
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, extname, resolve, basename } from 'node:path';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const { chromium } = require(join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'playwright'));

const args = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const PROJECT_DIR = resolve(arg('--project', join(ROOT, 'projects', 'proj_my109ji1_83376a')));
const PROJECT_ID = basename(PROJECT_DIR);
const OUT_DIR = resolve(arg('--out', join(ROOT, 'benchmark', 'reports', 'render')));
const FONT_DIR = arg('--font-dir', '/workspace/_extract/fonts/基本字体');
const FONT_URL_BASE = arg('--font-url', '/_extract/fonts/基本字体');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.css': 'text/css', '.ttf': 'font/ttf' };
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/__r__') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!doctype html><meta charset="utf-8"><body>r</body>');
    }
    // /_extract/... 走素材目录（组字体），其余走仓库根
    const rel = decodeURIComponent(url.pathname);
    const full = rel.startsWith('/_extract/') ? join('/workspace', rel) : join(ROOT, rel);
    const buf = await readFile(full);
    res.writeHead(200, { 'Content-Type': MIME[extname(full)] || 'application/octet-stream' });
    res.end(buf);
  } catch {
    res.writeHead(404);
    res.end('nf');
  }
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
const fontCss = FONTS.map(([family, file]) => '@font-face{font-family:"' + family + '";src:url("' + encodeURI(FONT_URL_BASE + '/' + file) + '") format("truetype");font-weight:100 900;font-style:normal;font-display:block;}').join('\n');

const proj = JSON.parse(await readFile(join(PROJECT_DIR, 'project.json'), 'utf8'));
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
await page.goto('http://127.0.0.1:' + port + '/__r__');
await page.addStyleTag({ content: fontCss });
const fontStatus = await page.evaluate(async (fams) => {
  await document.fonts.ready;
  const out = {};
  for (const f of fams) {
    try { await document.fonts.load('600 20px "' + f + '"'); } catch (e) {}
    out[f] = document.fonts.check('600 20px "' + f + '"');
  }
  return out;
}, FONTS.map((f) => f[0]));

const rest = proj.pages.map((p) => ({ id: p.id, file: p.originalFilename, raw: p.rawFile, auto: p.autoInpaintFile, boxes: p.boxes }));
const out = await page.evaluate(async ({ rest, base }) => {
  const ts = await import('/web/js/typeset.js');
  const res = [];
  for (const p of rest) {
    const img = new Image();
    img.src = base + '/raw/' + encodeURIComponent(p.raw);
    await img.decode();
    const W = img.naturalWidth, H = img.naturalHeight;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    if (p.auto) {
      try {
        const a = new Image();
        a.src = base + '/auto/' + encodeURIComponent(p.auto);
        await a.decode();
        ctx.drawImage(a, 0, 0, W, H);
      } catch (e) {}
    }
    const overflows = [];
    let drawn = 0;
    for (const box of p.boxes) {
      if (!box.translatedText || !box.translatedText.trim()) continue;
      if (box.preset === 'sfx' || box.sfxMode === 'keep') continue;
      const b = { ...box };
      ts.autoFitBoxFont(b, W, H);
      const r = ts.drawTypesetText(ctx, b, W, H, 1);
      drawn++;
      if (r && r.overflow) overflows.push(b.id + ':#' + box.order);
    }
    res.push({ file: p.file, w: W, h: H, url: cv.toDataURL('image/png'), overflows, boxes: p.boxes.length, drawn });
  }
  return res;
}, { rest, base: '/projects/' + PROJECT_ID });

await mkdir(OUT_DIR, { recursive: true });
const summary = [];
for (const p of out) {
  const name = p.file.replace(/\.[^.]+$/, '') + '.png';
  await writeFile(join(OUT_DIR, name), Buffer.from(p.url.split(',')[1], 'base64'));
  summary.push({ file: p.file, out: name, w: p.w, h: p.h, boxes: p.boxes, drawn: p.drawn, overflows: p.overflows });
}
const report = {
  project: PROJECT_ID,
  fontDir: FONT_DIR,
  fonts: fontStatus,
  pages: summary,
  overflowTotal: summary.reduce((a, b) => a + b.overflows.length, 0),
  errors,
};
await writeFile(join(OUT_DIR, 'render.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({
  outDir: OUT_DIR,
  overflowTotal: report.overflowTotal,
  fontsLoaded: Object.values(fontStatus).filter(Boolean).length + '/' + Object.keys(fontStatus).length,
  pages: summary.map((s) => s.file + ':' + s.drawn + '框' + (s.overflows.length ? '/溢出' + s.overflows.length : '')),
  errors: errors.length,
}, null, 1));
await browser.close();
server.close();
