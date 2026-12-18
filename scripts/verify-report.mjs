#!/usr/bin/env node
/**
 * M0 五指标验证器（一条命令出表）
 *
 *   npm run verify:m0                          # baseline-v0 → after-v1 对照表，写 gallery-test/reports/m0-report.md
 *   node scripts/verify-report.mjs --run <dir> # 只评估某一次运行产物
 *   node scripts/verify-report.mjs --baseline <dir> --after <dir> [--out <md>]
 *
 * 指标定义见 docs/M0_METRICS.md。
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng, lumaAt } from './lib/png.mjs';
import { measureBoxOverflow, findMissingGlyphs, textSimilarity } from './lib/layout-metrics.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const GALLERY = join(ROOT, 'gallery-test');
const ANNO_DIR = join(GALLERY, 'annotations');
const PAGES_DIR = join(GALLERY, 'pages');

export const THRESHOLDS = {
  fillRate: { min: 95, unit: '%', label: '回填率', rule: '≥95%' },
  translationCoverage: { min: 95, unit: '%', label: '译文覆盖率', rule: '≥95%' },
  residualRate: { max: 2, unit: '%', label: '残字率（flat）', rule: '≤2%' },
  overflowRate: { max: 3, unit: '%', label: '嵌字溢出率', rule: '≤3%' },
  missingGlyphRate: { max: 0, unit: '%', label: '缺字率', rule: '=0%' },
};

const args = process.argv.slice(2);
function arg(name, fallback = null) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const hasFlag = (name) => args.includes(name);

async function loadJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function loadAnnotations() {
  const list = [];
  const { readdir } = await import('node:fs/promises');
  for (const name of (await readdir(ANNO_DIR)).filter((n) => n.endsWith('.json')).sort()) {
    list.push(await loadJson(join(ANNO_DIR, name)));
  }
  return list;
}

function isTranslatable(gt) {
  return !(gt.type === 'sfx' || gt.sfxMode === 'keep');
}

function pct(n, d) {
  if (!d) return 0;
  return Number(((n / d) * 100).toFixed(2));
}

/** 相对阈值：以原图框内近白背景中位亮度为纸白，luma < bg*0.62 视为墨迹 */
function paperLuma(img, gtBox) {
  const W = img.width, H = img.height;
  const cx = (gtBox.x + gtBox.w / 2) * W;
  const cy = (gtBox.y + gtBox.h / 2) * H;
  const rx = (gtBox.w * W / 2) * 0.88;
  const ry = (gtBox.h * H / 2) * 0.88;
  const samples = [];
  for (let y = Math.max(0, Math.floor(cy - ry)); y < Math.min(H, Math.ceil(cy + ry)); y += 2) {
    const dy = (y + 0.5 - cy) / ry;
    for (let x = Math.max(0, Math.floor(cx - rx)); x < Math.min(W, Math.ceil(cx + rx)); x += 2) {
      const dx = (x + 0.5 - cx) / rx;
      if (dx * dx + dy * dy > 1) continue;
      const l = lumaAt(img.rgba, y * W + x);
      if (l >= 225) samples.push(l);
    }
  }
  if (!samples.length) return 255;
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)];
}

export async function evaluateRun(runDir) {
  const absDir = resolve(runDir);
  const project = await loadJson(join(absDir, 'project.json'));
  let manifest = {};
  if (existsSync(join(absDir, 'manifest.json'))) manifest = await loadJson(join(absDir, 'manifest.json'));
  const annotations = await loadAnnotations();

  const totals = {
    boxes: 0, filled: 0,
    translatable: 0, translated: 0,
    flatInk: 0, flatResidual: 0,
    translatedForOverflow: 0, overflow: 0,
    translatedChars: 0, missingChars: 0, missingBoxes: 0,
    ocrSimilaritySum: 0,
    issues: {
      fillMissing: [], translationMissing: [], overflow: [],
      missingGlyphs: [], residual: [],
    },
  };
  const pageResults = [];

  for (const anno of annotations) {
    const runPage = (project.pages || []).find((p) =>
      p.filename === anno.page || p.page === anno.page || basename(p.filename || p.page || '') === anno.page
    );
    const origImg = decodePng(await readFile(join(PAGES_DIR, anno.page)));
    let cleaned = null;
    for (const candidate of [join(absDir, 'cleaned', anno.page), join(absDir, 'pages', anno.page)]) {
      if (existsSync(candidate)) { cleaned = decodePng(await readFile(candidate)); break; }
    }
    const W = anno.width, H = anno.height;
    const page = {
      page: anno.page,
      boxes: anno.boxes.length,
      flatInk: 0, flatResidual: 0,
      filled: 0, translatable: 0, translated: 0, overflow: 0, missingChars: 0,
      translatedChars: 0,
    };

    for (const gt of anno.boxes) {
      totals.boxes++;
      page.translatable += isTranslatable(gt) ? 1 : 0;
      const rb = (runPage?.boxes || []).find((b) => Number(b.order) === Number(gt.order))
        || (runPage?.boxes || []).find((b) => String(b.id) === String(gt.id))
        || null;

      // 1) 回填率
      if (rb && String(rb.originalText || '').trim()) {
        totals.filled++; page.filled++;
      } else {
        totals.issues.fillMissing.push(`${anno.page}#${gt.order}`);
      }
      if (rb && String(rb.originalText || '').trim()) {
        totals.ocrSimilaritySum += textSimilarity(rb.originalText, gt.originalText);
      }

      // 2) 译文覆盖率
      if (isTranslatable(gt)) {
        totals.translatable++; page.translatable = page.translatable;
        if (rb && String(rb.translatedText || '').trim()) {
          totals.translated++; page.translated++;
        } else {
          totals.issues.translationMissing.push(`${anno.page}#${gt.order}`);
        }
      }

      // 3) 残字率（仅 flat 框，相对阈值）
      if (gt.type === 'flat') {
        const bg = paperLuma(origImg, gt);
        const threshold = bg * 0.62;
        const tr = gt.textRect;
        const x0 = Math.max(0, Math.floor(tr.x * W)), y0 = Math.max(0, Math.floor(tr.y * H));
        const x1 = Math.min(W, Math.ceil((tr.x + tr.w) * W)), y1 = Math.min(H, Math.ceil((tr.y + tr.h) * H));
        let ink = 0, residual = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            if (lumaAt(origImg.rgba, y * W + x) >= threshold) continue;
            ink++;
            if (!cleaned || lumaAt(cleaned.rgba, y * W + x) < threshold) residual++;
          }
        }
        totals.flatInk += ink; totals.flatResidual += residual;
        page.flatInk += ink; page.flatResidual += residual;
        const rate = pct(residual, ink);
        totals.issues.residual.push({ box: `${anno.page}#${gt.order}`, rate, ink, residual });
      }

      if (!rb) continue;
      const trans = String(rb.translatedText || '').trim();

      // 4) 嵌字溢出率
      if (trans && isTranslatable(gt)) {
        totals.translatedForOverflow++;
        const m = measureBoxOverflow({ ...gt, ...rb, translatedText: trans }, W, H);
        if (m.overflow) {
          totals.overflow++; page.overflow++;
          totals.issues.overflow.push(`${anno.page}#${gt.order}`);
        }
      }

      // 5) 缺字率
      if (trans && isTranslatable(gt)) {
        const chars = Array.from(trans).length;
        totals.translatedChars += chars; page.translatedChars += chars;
        const missing = findMissingGlyphs(trans, rb);
        if (missing.length) {
          totals.missingChars += missing.length; totals.missingBoxes++;
          page.missingChars += missing.length;
          totals.issues.missingGlyphs.push({ box: `${anno.page}#${gt.order}`, chars: missing });
        }
      }
    }
    pageResults.push({
      ...page,
      residualRate: pct(page.flatResidual, page.flatInk),
      overflowRate: pct(page.overflow, page.translated),
    });
  }

  const metrics = {
    fillRate: pct(totals.filled, totals.boxes),
    translationCoverage: pct(totals.translated, totals.translatable),
    residualRate: pct(totals.flatResidual, totals.flatInk),
    overflowRate: pct(totals.overflow, totals.translatedForOverflow),
    missingGlyphRate: totals.translatedChars ? Number(((totals.missingChars / totals.translatedChars) * 100).toFixed(4)) : 0,
    ocrAccuracy: pct(totals.ocrSimilaritySum, totals.boxes),
  };
  const checks = {};
  for (const [k, t] of Object.entries(THRESHOLDS)) {
    const v = metrics[k];
    checks[k] = t.min !== undefined ? v >= t.min : t.max === 0 ? v === 0 : v <= t.max;
  }
  return {
    run: basename(absDir),
    dir: absDir,
    manifest,
    metrics,
    checks,
    counts: {
      boxes: totals.boxes, filled: totals.filled,
      translatable: totals.translatable, translated: totals.translated,
      flatInk: totals.flatInk, flatResidual: totals.flatResidual,
      overflow: totals.overflow, translatedForOverflow: totals.translatedForOverflow,
      missingChars: totals.missingChars, missingBoxes: totals.missingBoxes,
      translatedChars: totals.translatedChars,
    },
    pages: pageResults,
    issues: totals.issues,
  };
}

function fmt(v, digits = 2) {
  return `${Number(v).toFixed(digits)}%`;
}
function verdict(ok) { return ok ? '✅ 通过' : '❌ 未达'; }

function renderComparisonMd(before, after, generatedAt) {
  const lines = [];
  lines.push('# M0 度量报告（改前 / 改后对照）');
  lines.push('');
  lines.push(`生成时间：${generatedAt} ｜ 命令：\`npm run verify:m0\``);
  lines.push('');
  lines.push(`- 改前：\`${before.run}\`（${before.manifest.kind || 'run'}） — ${before.manifest.note || ''}`);
  lines.push(`- 改后：\`${after.run}\`（${after.manifest.kind || 'run'}） — ${after.manifest.note || ''}`);
  lines.push('');
  lines.push('## 总表');
  lines.push('');
  lines.push('| 指标 | 阈值 | 改前 | 改后 | 变化 | 改前判定 | 改后判定 |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const [k, t] of Object.entries(THRESHOLDS)) {
    const b = before.metrics[k], a = after.metrics[k];
    const unit = t.unit || '';
    const delta = Number((a - b).toFixed(2));
    const deltaText = `${delta > 0 ? '+' : ''}${delta.toFixed(2)}${unit}`;
    lines.push(`| ${t.label} | ${t.rule} | ${fmt(b)} | ${fmt(a)} | ${deltaText} | ${verdict(before.checks[k])} | ${verdict(after.checks[k])} |`);
  }
  lines.push(`| OCR 字符准确率（参考） | — | ${fmt(before.metrics.ocrAccuracy)} | ${fmt(after.metrics.ocrAccuracy)} | ${(after.metrics.ocrAccuracy - before.metrics.ocrAccuracy).toFixed(2)}% | — | — |`);
  lines.push('');
  lines.push('> 数值口径：回填率 = 有非空原文的框 / 总框；译文覆盖率 = 有非空译文的框 / 可译框；残字率 = flat 框文字区域残留墨迹像素 / 原墨迹像素（相对纸白阈值 bg×0.62）；嵌字溢出率 = 实际排版溢出框 / 已翻译框；缺字率 = 缺字字符 / 已翻译字符。');
  lines.push('');
  for (const [title, r] of [['改后分页明细', after], ['改前分页明细', before]]) {
    lines.push(`## ${title}（${r.run}）`);
    lines.push('');
    lines.push('| 页 | 回填 | 译文覆盖 | 残字率 | 溢出 | 缺字 | 已译/可译 |');
    lines.push('|---|---|---|---|---|---|---|');
    for (const p of r.pages) {
      const fill = p.boxes ? pct(p.filled, p.boxes) : 0;
      const cov = pct(p.translated, p.translatable);
      lines.push(`| ${p.page} | ${p.filled}/${p.boxes} (${fmt(fill)}) | ${p.translated}/${p.translatable} (${fmt(cov)}) | ${fmt(p.residualRate)} | ${p.overflow} 框 | ${p.missingChars} 字 | ${p.translated}/${p.translatable} |`);
    }
    lines.push('');
  }
  lines.push('## 未达标与问题清单');
  lines.push('');
  for (const [title, r] of [['改前', before], ['改后', after]]) {
    lines.push(`### ${title}（${r.run}）`);
    lines.push('');
    const failed = Object.entries(r.checks).filter(([, ok]) => !ok).map(([k]) => THRESHOLDS[k].label);
    lines.push(`- 未达标：${failed.length ? failed.join('、') : '无'}`);
    lines.push(`- 未回填框：${r.issues.fillMissing.join('、') || '无'}`);
    lines.push(`- 缺译文框：${r.issues.translationMissing.join('、') || '无'}`);
    lines.push(`- 溢出框：${r.issues.overflow.join('、') || '无'}`);
    lines.push(`- 缺字框：${r.issues.missingGlyphs.map((x) => `${x.box}(${x.chars.join('')})`).join('、') || '无'}`);
    const worst = [...r.issues.residual].filter((x) => x.rate > 0).sort((a, b) => b.rate - a.rate).slice(0, 5);
    lines.push(`- 残字最高框：${worst.map((x) => `${x.box} ${x.rate}%`).join('、') || '无'}`);
    lines.push('');
  }
  lines.push('## 诚实说明');
  lines.push('');
  lines.push('- `baseline-v0` 是确定性校准夹具：模拟旧路径“漏 OCR / 缺译文 / 白泡只擦 82% / 固定 68px 字号”，用于验证度量器能否抓到问题，不代表某次真实模型跑分。');
  lines.push('- `after-v1` 中白泡分类/直填与自动适字号由浏览器真实代码（`web/js/white-bubble.js`、`web/js/typeset.js`）执行；OCR/翻译文本沿用夹具（沙箱无云端 Key），所以回填率/覆盖率未提升是如实反映。');
  lines.push('- 下一步：用真实 DeepSeek Key 在 3 张样张上跑完整链路，把产物写到 `gallery-test/runs/<name>/` 后用 `--run` 复测；M1 完成后再观察残字率与模型调用量。');
  lines.push('');
  return lines.join('\n');
}

function renderSingleMd(r, generatedAt) {
  const lines = [];
  lines.push(`# M0 度量报告 · ${r.run}`);
  lines.push('');
  lines.push(`生成时间：${generatedAt} ｜ 目录：\`${r.dir}\``);
  lines.push('');
  lines.push('| 指标 | 阈值 | 实测 | 判定 |');
  lines.push('|---|---|---|---|');
  for (const [k, t] of Object.entries(THRESHOLDS)) {
    lines.push(`| ${t.label} | ${t.rule} | ${fmt(r.metrics[k])} | ${verdict(r.checks[k])} |`);
  }
  lines.push(`| OCR 字符准确率（参考） | — | ${fmt(r.metrics.ocrAccuracy)} | — |`);
  lines.push('');
  lines.push('| 页 | 回填 | 译文覆盖 | 残字率 | 溢出 | 缺字 |');
  lines.push('|---|---|---|---|---|---|');
  for (const p of r.pages) {
    lines.push(`| ${p.page} | ${p.filled}/${p.boxes} | ${p.translated}/${p.translatable} | ${fmt(p.residualRate)} | ${p.overflow} | ${p.missingChars} |`);
  }
  lines.push('');
  return lines.join('\n');
}

async function main() {
  const runArg = arg('--run');
  const outArg = arg('--out');
  const generatedAt = new Date().toISOString();
  if (runArg) {
    const r = await evaluateRun(runArg);
    const md = renderSingleMd(r, generatedAt);
    console.log(md);
    if (outArg) {
      await mkdir(dirname(resolve(ROOT, outArg)), { recursive: true });
      await writeFile(resolve(ROOT, outArg), md);
    }
    if (hasFlag('--json')) console.log(JSON.stringify(r, null, 2));
    return;
  }

  const beforeDir = arg('--baseline', join(GALLERY, 'runs', 'baseline-v0'));
  const afterDir = arg('--after', join(GALLERY, 'runs', 'after-v1'));
  const before = await evaluateRun(beforeDir);
  const after = await evaluateRun(afterDir);
  const md = renderComparisonMd(before, after, generatedAt);

  console.log('M0 度量 · 改前 / 改后对照');
  console.log('指标'.padEnd(18), '阈值'.padEnd(8), '改前'.padStart(9), '改后'.padStart(9), ' 判定');
  for (const [k, t] of Object.entries(THRESHOLDS)) {
    console.log(
      t.label.padEnd(16),
      t.rule.padEnd(8),
      fmt(before.metrics[k]).padStart(9),
      fmt(after.metrics[k]).padStart(9),
      ` ${verdict(before.checks[k])} → ${verdict(after.checks[k])}`
    );
  }
  const reportDir = join(GALLERY, 'reports');
  await mkdir(reportDir, { recursive: true });
  const outMd = outArg ? resolve(ROOT, outArg) : join(reportDir, 'm0-report.md');
  await writeFile(outMd, md);
  await writeFile(join(reportDir, 'm0-report.json'), JSON.stringify({ generatedAt, baseline: before, after }, null, 2));
  console.log('\n报告已写入:', outMd);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
