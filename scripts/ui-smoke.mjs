#!/usr/bin/env node
/** Headless browser smoke test for the redesigned UI. Usage: node scripts/ui-smoke.mjs [url] [outDir] */
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(import.meta.url);
let pw;
try { pw = require('playwright'); } catch { pw = require(join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'playwright')); }
const url = process.argv[2] || 'http://127.0.0.1:3210';
const outDir = resolve(ROOT, process.argv[3] || 'gallery-test/shots');
await mkdir(outDir, { recursive: true });

const browser = await pw.chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
page.on('response', (r) => { if (r.status() >= 400) errors.push(`http ${r.status()} ${r.url()}`); });
page.on('requestfailed', (r) => errors.push('requestfailed: ' + r.url()));
const checks = [];
const check = (name, ok, extra = '') => { checks.push({ name, ok, extra }); console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' — ' + extra : '')); };

await page.goto(url, { waitUntil: 'networkidle' });
await page.evaluate(() => { localStorage.setItem('open_translator_theme_v1', 'light'); document.documentElement.dataset.theme = 'light'; });
await page.waitForTimeout(900);

check('页面加载无 JS 报错', errors.length === 0, errors.join(' | '));
check('显示工程与 3 页队列', await page.locator('#pageList .page-chip').count() === 3);
check('流程步骤 4 步', await page.locator('#pipeline li').count() === 4);
check('无阻塞设置弹窗', !(await page.locator('#settingsDialog').evaluate((d) => d.open)));
check('画布已渲染', await page.locator('#canvasTransform').isVisible());
await page.screenshot({ path: join(outDir, 'light-main.png') });

// switch page
await page.locator('#pageList .page-chip').nth(1).click();
await page.waitForTimeout(700);
check('切页后加载 P2', (await page.locator('#statusText').textContent()).includes('02_night_action'));

// select box -> quick actions & typeset
await page.locator('.box-card').first().click();
await page.waitForTimeout(250);
check('选中气泡后出现快捷操作', await page.locator('#selectQuickActions').isVisible());
await page.locator('.tab-btn[data-tab="typeset"]').click();
await page.waitForTimeout(200);
check('排版表单显示', await page.locator('#typesetForm').isVisible());
check('排版预设 4 个', await page.locator('#tsPresetGrid .preset-card').count() === 4);
await page.screenshot({ path: join(outDir, 'light-typeset.png') });

// glossary
await page.locator('.tab-btn[data-tab="glossary"]').click();
await page.waitForTimeout(200);
check('术语表列表渲染', await page.locator('#glossaryList .glossary-item').count() === 3);

// settings
await page.locator('#settingsBtn').click();
await page.waitForTimeout(250);
check('设置弹窗可打开', await page.locator('#settingsDialog').evaluate((d) => d.open));
await page.screenshot({ path: join(outDir, 'light-settings.png') });
await page.locator('#closeSettingsBtn').click();
await page.waitForTimeout(150);

// help
await page.locator('#helpBtn').click();
await page.waitForTimeout(200);
check('快捷键弹窗可打开', await page.locator('#helpDialog').evaluate((d) => d.open));
await page.locator('#closeHelpBtn').click();

// theme toggle
await page.locator('#themeBtn').click();
await page.waitForTimeout(350);
check('主题切换到深色', await page.evaluate(() => document.documentElement.dataset.theme === 'dark'));
await page.screenshot({ path: join(outDir, 'dark-main.png') });
await page.locator('#themeBtn').click();
await page.waitForTimeout(250);

// back to P1 and test zero-transfer inpaint (worker offline partial success)
await page.locator('#pageList .page-chip').nth(0).click();
await page.waitForTimeout(700);
await page.locator('#inpaintWorkerBtn').click();
await page.waitForTimeout(2200);
const status = await page.locator('#statusText').textContent();
check('修图阶段：白泡直填结果落盘或提示', /直填|修图完成/.test(status), status);
const proj = await page.evaluate(async () => {
  const res = await fetch('/api/projects');
  const list = await res.json();
  const pid = list.projects.find((p) => p.name.includes('样张'))?.id;
  if (!pid) return null;
  const r2 = await fetch('/api/projects/' + pid);
  const data = await r2.json();
  return data.project.pages[0];
});
check('P1 已保存 autoInpaintFile', Boolean(proj?.autoInpaintFile), proj?.autoInpaintFile || '');
await page.screenshot({ path: join(outDir, 'light-after-inpaint.png') });

const failed = checks.filter((c) => !c.ok);
// 视觉节点离线时点击「修图」会预期向 /api/worker/inpaint 发起请求并失败一次
const finalErrors = errors.filter((e) => !/favicon/.test(e) && !/\/api\/worker\/inpaint/.test(e));
console.log('\n=== summary ===');
console.log('checks:', checks.length, 'failed:', failed.length, 'js/console errors:', finalErrors.length);
if (finalErrors.length) console.log(finalErrors.join('\n'));
await browser.close();
process.exit(failed.length || finalErrors.length ? 1 : 0);
