#!/usr/bin/env node
/**
 * 生成一个样例 PSD（竖排 + 横排 + 空心字），用于人工在 Photoshop 里验证图层与文字是否可编辑。
 *
 *   node scripts/psd-sample.mjs [输出目录]
 *
 * 依赖：全局 playwright + Chromium（与 scripts/ui-smoke.mjs 相同）。
 * 产物：<输出目录>/sample.psd 与 <输出目录>/sample-composite.png（默认 gallery-test/psd/，已 gitignore）。
 * 说明：这是开发期验证脚本，不参与线上流程；PSD 写出器本体在 web/js/psd-writer.js。
 */
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const outDir = resolve(ROOT, process.argv[2] || 'gallery-test/psd');
await mkdir(outDir, { recursive: true });

const require = createRequire(import.meta.url);
let pw;
try { pw = require('playwright'); } catch { pw = require(join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'playwright')); }

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png' };
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/__blank__') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!doctype html><meta charset="utf-8"><body></body>');
    }
    const buf = await (await import('node:fs/promises')).readFile(resolve(ROOT, '.' + decodeURIComponent(url.pathname)));
    res.writeHead(200, { 'Content-Type': MIME[extname(url.pathname)] || 'application/octet-stream' });
    res.end(buf);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const browser = await pw.chromium.launch({ headless: true });
const page = await browser.newPage();
page.on('pageerror', (e) => console.error('[browser error]', e.message));
await page.goto('http://127.0.0.1:' + port + '/__blank__');

const out = await page.evaluate(async () => {
  const ts = await import('/web/js/typeset.js');
  const psd = await import('/web/js/psd-writer.js');
  const W = 900, H = 700;

  const bg = document.createElement('canvas');
  bg.width = W; bg.height = H;
  const bctx = bg.getContext('2d');
  bctx.fillStyle = '#f2efe6';
  bctx.fillRect(0, 0, W, H);
  bctx.fillStyle = '#ffffff';
  bctx.beginPath(); bctx.ellipse(220, 180, 150, 110, 0, 0, Math.PI * 2); bctx.fill();
  bctx.beginPath(); bctx.ellipse(650, 500, 170, 120, 0, 0, Math.PI * 2); bctx.fill();

  const boxes = [
    { id: 'b1', order: 1, x: 120 / W, y: 130 / H, w: 200 / W, h: 100 / H, writingMode: 'vertical',
      preset: 'dialogue', translatedText: '「你来了啊。」', fontSize: 28, fillColor: '#111111', strokeColor: '#ffffff', strokeWidth: 3 },
    { id: 'b2', order: 2, x: 540 / W, y: 450 / H, w: 220 / W, h: 110 / H, writingMode: 'horizontal',
      preset: 'hollow', translatedText: '别过来！', fontSize: 30, textStyle: 'hollow' },
  ];

  const layers = [{ name: '原图', canvas: bg, x: 0, y: 0 }];
  for (const box of boxes) {
    const bx = Math.round(box.x * W), by = Math.round(box.y * H);
    const bw = Math.round(box.w * W), bh = Math.round(box.h * H);
    const pad = 6;
    const cv = document.createElement('canvas');
    cv.width = bw + pad * 2; cv.height = bh + pad * 2;
    const ctx = cv.getContext('2d');
    ctx.translate(pad - bx, pad - by);
    ts.drawTypesetText(ctx, box, W, H, 1);
    layers.push({ name: '#' + box.order + ' 对白｜' + box.translatedText, canvas: cv, x: bx - pad, y: by - pad, text: box.translatedText });
  }

  const comp = document.createElement('canvas');
  comp.width = W; comp.height = H;
  const cctx = comp.getContext('2d');
  cctx.drawImage(bg, 0, 0);
  for (const box of boxes) ts.drawTypesetText(cctx, box, W, H, 1);

  const bytes = psd.buildPsd({ width: W, height: H, composite: comp, layers });
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  return {
    psdBase64: btoa(bin),
    pngBase64: comp.toDataURL('image/png').split(',')[1],
    size: bytes.length,
    layers: layers.map((l) => l.name),
  };
});

await writeFile(join(outDir, 'sample.psd'), Buffer.from(out.psdBase64, 'base64'));
await writeFile(join(outDir, 'sample-composite.png'), Buffer.from(out.pngBase64, 'base64'));
console.log('PSD 已生成：' + join(outDir, 'sample.psd') + '（' + out.size + ' bytes）');
console.log('合成预览：' + join(outDir, 'sample-composite.png'));
console.log('图层：' + JSON.stringify(out.layers));

await browser.close();
server.close();
