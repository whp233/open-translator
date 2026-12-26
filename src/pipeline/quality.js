/**
 * 自动化汉化质量门（纯函数，无 IO / 无 DOM）。
 *
 * 以 7 页翻校测试稿为基准，在 M0 五指标之外补齐「无人值守」最容易翻车的四项：
 *  - 译文覆盖率：有原文且非保留拟声的框，是否都有译文；
 *  - 标点对应率：punct-lint 口径（全半角/省略号折叠），对照原文标点，仅作参考（翻译允许按中文习惯润色标点，不再作为硬门槛）；
 *  - 假名残留：译文里不应出现日文假名（OCR 振假名污染 / 模型漏译的明确信号）；
 *  - 换行残留：译文不应带 \n（排版层会把 \n 当强制换列）；
 *  - 噪声框：白泡 CV 候选里读出垃圾文字（一/二/中一…）却被当成台词译出的框。
 */
import { punctuationDiff, describePunctuationDiff } from '../translate/punct-lint.js';
import { hasKanaResidue } from '../ocr/postprocess.js';
import { isGarbageOcrText, isSfxKeptBox } from '../../web/js/page-status.js';

export const DEFAULT_GATES = Object.freeze({
  coverageMin: 0.95,
  punctConsistencyMin: 0.95,
  kanaResidueMax: 0,
  newlineResidueMax: 0,
  noiseBoxMax: 0,
});

/** 单框检查：返回该框是否参与翻译、以及各项问题标记 */
export function evaluateBox(box, projectSfxMode = 'translate') {
  const source = String(box?.originalText || '').trim();
  const text = String(box?.translatedText || '').trim();
  const kept = isSfxKeptBox(box, projectSfxMode);
  const hasSource = Boolean(source) && !kept;
  const translated = Boolean(text);
  const diff = translated && source ? punctuationDiff(source, text) : null;
  return {
    order: box?.order,
    id: box?.id,
    source,
    text,
    hasSource,
    translated,
    kana: translated && hasKanaResidue(text),
    newline: text.includes('\n'),
    punctOk: !diff || diff.ok,
    punctDiff: diff && !diff.ok ? diff : null,
    punctDescription: diff && !diff.ok ? describePunctuationDiff(diff) : '',
    noise: box?.source === 'bubble_cv' && isGarbageOcrText(source, box),
  };
}

/** 评估整个工程（项目 JSON 结构：{ pages:[{ originalFilename, boxes, sfxMode? }] , sfxMode? }） */
export function evaluateProject(project, { gates = {} } = {}) {
  const g = { ...DEFAULT_GATES, ...gates };
  const projectSfxMode = project?.sfxMode || 'translate';
  const pages = [];
  const totals = {
    pages: 0,
    boxes: 0,
    sourceBoxes: 0,
    translated: 0,
    punctTotal: 0,
    punctOk: 0,
    kanaBoxes: 0,
    newlineBoxes: 0,
    noiseBoxes: 0,
  };

  for (const pg of project?.pages || []) {
    const row = {
      pageId: pg.id,
      file: pg.originalFilename || pg.id,
      boxes: 0,
      sourceBoxes: 0,
      translated: 0,
      punctTotal: 0,
      punctOk: 0,
      kana: [],
      newline: [],
      punctBad: [],
      noise: [],
    };
    for (const box of pg.boxes || []) {
      const r = evaluateBox(box, projectSfxMode);
      row.boxes++;
      if (r.noise) row.noise.push({ order: r.order, text: r.source.replace(/\s+/g, ' ').slice(0, 12) });
      if (!r.hasSource) continue;
      row.sourceBoxes++;
      if (!r.translated) continue;
      row.translated++;
      row.punctTotal++;
      if (r.punctOk) row.punctOk++;
      else row.punctBad.push({ order: r.order, desc: r.punctDescription });
      if (r.kana) row.kana.push(r.order);
      if (r.newline) row.newline.push(r.order);
    }
    totals.pages++;
    totals.boxes += row.boxes;
    totals.sourceBoxes += row.sourceBoxes;
    totals.translated += row.translated;
    totals.punctTotal += row.punctTotal;
    totals.punctOk += row.punctOk;
    totals.kanaBoxes += row.kana.length;
    totals.newlineBoxes += row.newline.length;
    totals.noiseBoxes += row.noise.length;
    pages.push(row);
  }

  const coverage = totals.sourceBoxes ? totals.translated / totals.sourceBoxes : 1;
  const punctConsistency = totals.punctTotal ? totals.punctOk / totals.punctTotal : 1;
  const gateRows = [
    { id: 'coverage', label: '译文覆盖率', value: coverage, display: pct(coverage), threshold: `≥ ${pct(g.coverageMin)}`, pass: coverage >= g.coverageMin },
    { id: 'punct', label: '标点对应率（参考）', value: punctConsistency, display: pct(punctConsistency), threshold: `参考 ≥ ${pct(g.punctConsistencyMin)}`, pass: punctConsistency >= g.punctConsistencyMin, advisory: true },
    { id: 'kana', label: '假名残留框', value: totals.kanaBoxes, display: String(totals.kanaBoxes), threshold: `≤ ${g.kanaResidueMax}`, pass: totals.kanaBoxes <= g.kanaResidueMax },
    { id: 'newline', label: '换行残留框', value: totals.newlineBoxes, display: String(totals.newlineBoxes), threshold: `≤ ${g.newlineResidueMax}`, pass: totals.newlineBoxes <= g.newlineResidueMax },
    { id: 'noise', label: '噪声框', value: totals.noiseBoxes, display: String(totals.noiseBoxes), threshold: `≤ ${g.noiseBoxMax}`, pass: totals.noiseBoxes <= g.noiseBoxMax },
  ];

  return {
    ok: gateRows.filter((row) => !row.advisory).every((row) => row.pass),
    gates: gateRows,
    totals: { ...totals, coverage, punctConsistency },
    pages,
  };
}

function pct(n) {
  return `${(Number(n) * 100).toFixed(1)}%`;
}

/** 输出给文档/终端用的 Markdown 简报 */
export function formatQualityReport(result) {
  const lines = [];
  lines.push('## 质量门');
  lines.push('');
  lines.push('| 指标 | 实测 | 门槛 | 结果 |');
  lines.push('|---|---|---|---|');
  for (const row of result.gates) {
    lines.push(`| ${row.label} | ${row.display} | ${row.threshold} | ${row.advisory ? '参考' : row.pass ? '✅ 通过' : '❌ 未过'} |`);
  }
  lines.push('');
  lines.push('## 逐页');
  lines.push('');
  lines.push('| 页 | 框数 | 应译 | 已译 | 标点一致 | 假名残留 | 换行残留 | 噪声框 |');
  lines.push('|---|---|---|---|---|---|---|---|');
  for (const p of result.pages) {
    const pctText = p.punctTotal ? `${p.punctOk}/${p.punctTotal}` : '-';
    lines.push(`| ${p.file} | ${p.boxes} | ${p.sourceBoxes} | ${p.translated} | ${pctText} | ${p.kana.length || 0} | ${p.newline.length || 0} | ${p.noise.length || 0} |`);
  }
  const problems = [];
  for (const p of result.pages) {
    for (const x of p.punctBad) problems.push(`- ${p.file} 第${x.order}框 标点：${x.desc}`);
    if (p.kana.length) problems.push(`- ${p.file} 假名残留框：${p.kana.join('、')}`);
    if (p.newline.length) problems.push(`- ${p.file} 换行残留框：${p.newline.join('、')}`);
    if (p.noise.length) problems.push(`- ${p.file} 噪声框：${p.noise.map((n) => `#${n.order}(${String(n.text).replace(/\s+/g, ' ')})`).join('、')}`);
  }
  if (problems.length) {
    lines.push('');
    lines.push('## 待处理');
    lines.push('');
    lines.push(...problems.slice(0, 40));
    if (problems.length > 40) lines.push(`- …其余 ${problems.length - 40} 项略`);
  }
  return lines.join('\n') + '\n';
}
