#!/usr/bin/env node
/** Dev helper: screenshot the app with headless Chromium. Usage: node scripts/ui-shot.mjs <out.png> [url] [theme] */
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
let pw;
try { pw = require('playwright'); } catch { pw = require(join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'playwright')); }
const out = process.argv[2] || 'ui.png';
const url = process.argv[3] || 'http://127.0.0.1:3210';
const theme = process.argv[4] || 'light';
const browser = await pw.chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(url, { waitUntil: 'networkidle' });
await page.evaluate((t) => {
  localStorage.setItem('open_translator_theme_v1', t);
  document.documentElement.dataset.theme = t;
  document.getElementById('settingsDialog')?.close();
  document.getElementById('toastStack')?.replaceChildren();
}, theme);
await page.waitForTimeout(1200);
await page.screenshot({ path: out });
console.log('shot', out, 'errors:', errors.length ? errors : 'none');
await browser.close();
