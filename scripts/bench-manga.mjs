#!/usr/bin/env node
/**
 * 漫画翻译 benchmark（翻校测试稿 7 页）· 无人值守端到端跑分
 *
 * 用法：
 *   node scripts/bench-manga.mjs [--pages-dir DIR] [--project-name NAME] [--out DIR]
 *                                [--base URL] [--timeout-ms N] [--run-limit N] [--fresh]
 *
 * 前置：
 *   1) node src/server.js（默认 http://127.0.0.1:3210，需注入 DEEPSEEK_API_KEY）
 *   2) 视觉节点：python3 worker/server.py（默认 http://127.0.0.1:8765，需已下载模型）
 *
 * 流程：对每一页点「处理本页」，直到流程条显示「本页已完成 / 无对白」；
 * 记录每页耗时与各阶段状态文案（含修图统计），输出 run.json / run.md / 页面截图。
 */
import { readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve, basename } from 'node:path';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const { chromium } = require(join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'playwright'));

const args = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const has = (name) => args.includes(name);

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const BASE = arg('--base', process.env.BENCH_BASE || 'http://127.0.0.1:3210');
const PAGES_DIR = resolve(arg('--pages-dir', join(ROOT, 'benchmark', 'pages')));
const PROJECT_NAME = arg('--project-name', '翻校benchmark-' + new Date().toISOString().slice(0, 10));
const OUT_DIR = resolve(arg('--out', join(ROOT, 'benchmark', 'reports', new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-'))));
const TIMEOUT_MS = Number(arg('--timeout-ms', '1200000'));
const RUN_LIMIT = Number(arg('--run-limit', '99'));
const FRESH = has('--fresh');
const RESTAT = has('--restat');

const STAGE_RE = /修图完成 \(([^)]*)\)/;

function parseInpaintStats(text) {
  if (!text || !text.includes('修图完成')) return null;
  const out = { raw: text };
  const pick = (label) => {
    const m = text.match(new RegExp(label + '\\s*(\\d+)'));
    return m ? Number(m[1]) : null;
  };
  out.solidFilled = pick('无损填白');
  out.modelInpainted = pick('LaMa');
  out.fallback = pick('兜底');
  out.shapeClipped = pick('裁形');
  out.heavyInkFlat = pick('重墨平涂');
  const res = text.match(/残字补修\\s*(\\d+)/);
  out.residualRepaired = res ? Number(res[1]) : null;
  const model = text.match(/（([^）]*lama[^）]*)）/i);
  out.modelName = model ? model[1] : null;
  const ms = text.match(/推理\\s*(\\d+)ms/);
  out.modelMs = ms ? Number(ms[1]) : null;
  return out;
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const files = (await readdir(PAGES_DIR)).filter((f) => /\.(jpg|jpeg|png)$/i.test(f)).sort();
  if (!files.length) throw new Error('pages dir empty: ' + PAGES_DIR);

  const list = await (await fetch(BASE + '/api/projects')).json();
  let project = list.projects.find((p) => p.name === PROJECT_NAME);
  if (!project) {
    const created = await (await fetch(BASE + '/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: PROJECT_NAME }),
    })).json();
    project = created.project;
  }
  let full = (await (await fetch(BASE + '/api/projects/' + project.id)).json()).project;
  const have = new Set(full.pages.map((p) => p.originalFilename));
  for (const f of files) {
    if (have.has(f)) continue;
    const buf = await readFile(join(PAGES_DIR, f));
    const ext = f.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
    const dataUrl = 'data:' + ext + ';base64,' + buf.toString('base64');
    const r = await fetch(BASE + '/api/projects/' + project.id + '/pages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: f, dataUrl }),
    });
    if (!r.ok) console.error('upload failed', f, await r.text());
  }
  full = (await (await fetch(BASE + '/api/projects/' + project.id)).json()).project;
  console.log('project', project.id, PROJECT_NAME, 'pages', full.pages.length);

  const settings = {
    apiKey: process.env.DEEPSEEK_API_KEY || '',
    baseUrl: 'https://api.deepseek.com',
    chatModel: 'deepseek-chat',
    workerUrl: 'http://127.0.0.1:8765',
    inpaintWorkerUrl: '',
    workerToken: '',
    detectConf: 0.38,
    detectDilate: 3,
    detectDenoise: false,
    inpaintMode: 'full',
  };

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  const browserErrors = [];
  page.on('pageerror', (e) => browserErrors.push('pageerror: ' + String(e).slice(0, 300)));
  page.on('console', (m) => {
    if (m.type() === 'error') browserErrors.push('console: ' + m.text().slice(0, 300));
  });
  await page.addInitScript((s) => {
    localStorage.setItem('open_translator_settings_v3', JSON.stringify(s));
    localStorage.setItem('open_translator_theme_v1', 'light');
  }, settings);
  await page.goto(BASE + '/');
  await page.waitForSelector('#projectSelect option', { state: 'attached' });
  await page.selectOption('#projectSelect', project.id);
  await page.evaluate(() => document.querySelector('#projectSelect').dispatchEvent(new Event('change', { bubbles: true })));
  await page.waitForSelector('#pageList .page-chip');
  await page.waitForTimeout(1500);

  const btnState = () => page.evaluate(() => {
    const b = document.querySelector('#runAllBtn');
    return {
      label: (b?.textContent || '').trim(),
      disabled: !!b?.disabled,
      status: (document.querySelector('#statusText')?.textContent || '').trim(),
      pipeline: (document.querySelector('#pipeline')?.innerText || '').replace(/\s+/g, ' ').trim(),
    };
  });
  const busyState = () => page.evaluate(() => {
    const running = document.querySelector('#pipeline li.running');
    const status = (document.querySelector('#statusText')?.textContent || '').trim();
    return { running: Boolean(running), status };
  });
  /**
   * 等一次「处理本页」跑完：页面全部完成时「处理本页」按钮会一直禁用，
   * 因此不能靠按钮 enabled 判断空闲，改用流程条 running 标记 + 状态文案稳定判定。
   */
  const waitNotBusy = async (timeoutMs) => {
    const t0 = Date.now();
    let stable = 0;
    let lastStatus = '';
    for (;;) {
      const s = await busyState();
      if (!s.running && s.status === lastStatus) {
        stable++;
        if (stable >= 2) return s;
      } else {
        stable = 0;
        lastStatus = s.status;
      }
      if (Date.now() - t0 > timeoutMs) throw new Error('waitNotBusy timeout: ' + s.status);
      await page.waitForTimeout(700);
    }
  };

  const results = [];
  const pages = full.pages.slice(0, RUN_LIMIT);
  /**
   * 补测某一页的修图统计：直接调网关修图接口（纯本地模型，不产生云端费用），
   * 结果会同时刷新该页 auto 层，因此对每一页都可复现。
   */
  const restatPage = async (pageId, filename) => {
    try {
      const cur = (await (await fetch(BASE + '/api/projects/' + project.id)).json()).project;
      const pg = cur.pages.find((x) => x.id === pageId);
      const r = await fetch(BASE + '/api/worker/inpaint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: project.id,
          pageId,
          workerUrl: settings.workerUrl,
          boxes: (pg && pg.boxes) || [],
        }),
      });
      const j = await r.json();
      console.log('    [' + filename + '] 修图统计 ' + JSON.stringify(j.stats || null));
      return j.stats || null;
    } catch (e) {
      console.log('    [' + filename + '] 修图统计补测失败: ' + e.message);
      return null;
    }
  };
  for (const p of pages) {
    await page.click('#pageList .page-chip[data-page-id="' + p.id + '"]');
    await page.waitForTimeout(700);
    const t0 = Date.now();
    let s = await btnState();
    if (s.label.includes('已完成') || s.label.includes('无对白')) {
      let inpaint = null;
      if (RESTAT) {
        // 跳过页也要拿到本轮的修图统计
        inpaint = await restatPage(p.id, p.originalFilename);
      }
      results.push({ file: p.originalFilename, skipped: true, status: s.status, seconds: 0, inpaint });
      console.log('skip (done)', p.originalFilename);
      continue;
    }
    let attempts = 0;
    let lastStatus = '';
    const stageLog = [];
    for (;;) {
      s = await btnState();
      if (s.label.includes('已完成') || s.label.includes('无对白')) break;
      if (attempts > 12) { stageLog.push('ABORT attempts>12'); break; }
      attempts++;
      await page.click('#runAllBtn');
      const after = await waitNotBusy(TIMEOUT_MS);
      if (after.status !== lastStatus) {
        lastStatus = after.status;
        stageLog.push(lastStatus);
        console.log('    [' + p.originalFilename + '] ' + lastStatus.slice(0, 180));
      }
      if (Date.now() - t0 > TIMEOUT_MS) { stageLog.push('TIMEOUT'); break; }
    }
    const seconds = Math.round((Date.now() - t0) / 1000);
    const shot = join(OUT_DIR, p.originalFilename.replace(/\.[^.]+$/, '') + '.png');
    await page.screenshot({ path: shot });
    let inpaintStats = parseInpaintStats(lastStatus);
    if (RESTAT) {
      // 非跳过页的状态栏会被后续阶段覆盖，统一用接口补测拿到完整修图统计
      inpaintStats = (await restatPage(p.id, p.originalFilename)) || inpaintStats;
    }
    results.push({
      file: p.originalFilename,
      skipped: false,
      seconds,
      status: lastStatus,
      inpaint: inpaintStats,
      pipeline: s.pipeline,
      stageLog,
      screenshot: basename(shot),
    });
    console.log('page done', p.originalFilename, seconds + 's');
  }
  await browser.close();

  const projectId = project.id;
  const finalProject = (await (await fetch(BASE + '/api/projects/' + projectId)).json()).project;
  const out = {
    startedAt: new Date().toISOString(),
    base: BASE,
    projectId,
    projectName: PROJECT_NAME,
    pagesDir: PAGES_DIR,
    pages: results,
    browserErrors: browserErrors.slice(0, 20),
    projectPages: finalProject.pages.map((pg) => ({
      file: pg.originalFilename,
      boxes: (pg.boxes || []).length,
      translated: (pg.boxes || []).filter((b) => (b.translatedText || '').trim()).length,
      autoInpaint: !!pg.autoInpaintFile,
    })),
  };
  await writeFile(join(OUT_DIR, 'run.json'), JSON.stringify(out, null, 2));

  const lines = [];
  lines.push('# 漫画翻译 benchmark 运行记录（' + out.startedAt + '）');
  lines.push('');
  lines.push('- 工程：' + PROJECT_NAME + '（' + projectId + '）｜页面目录：' + PAGES_DIR);
  lines.push('- 自动修复模式：full（全自动修复，完整流程）');
  lines.push('');
  lines.push('| 页 | 耗时(s) | 框数 | 已译 | 修图统计 |');
  lines.push('|---|---:|---:|---:|---|');
  for (const r of results) {
    const pg = out.projectPages.find((x) => x.file === r.file) || {};
    const i = r.inpaint;
    const stat = i
      ? '填白 ' + i.solidFilled + ' / 模型 ' + i.modelInpainted + '（' + (i.modelName || '?') + '） / 裁形 ' + i.shapeClipped + ' / 残字补修 ' + i.residualRepaired + ' / 重墨平涂 ' + (i.heavyInkFlat ?? 0) + ' / 兜底 ' + i.fallback + ' / ' + i.modelMs + 'ms'
      : (r.skipped ? '（已完成，跳过）' : '—');
    lines.push('| ' + r.file + ' | ' + r.seconds + ' | ' + (pg.boxes || 0) + ' | ' + (pg.translated || 0) + ' | ' + stat + ' |');
  }
  lines.push('');
  lines.push('总耗时：' + results.reduce((a, b) => a + (b.seconds || 0), 0) + 's');
  if (out.browserErrors.length) {
    lines.push('');
    lines.push('浏览器报错：');
    for (const e of out.browserErrors) lines.push('- ' + e);
  }
  await writeFile(join(OUT_DIR, 'run.md'), lines.join('\n'));
  console.log('saved', OUT_DIR);
}

main().catch((e) => {
  console.error('bench failed:', e.message);
  process.exit(1);
});
