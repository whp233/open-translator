#!/usr/bin/env node
/**
 * 测试页质量门报告：node scripts/quality-report.mjs projects/<id>/project.json [--json] [--strict]
 * 纯读文件，不调用任何模型；阈值可用 --coverage / --punct / --noise 覆盖（调试用）。
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { evaluateProject, formatQualityReport, DEFAULT_GATES } from '../src/pipeline/quality.js';

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const positional = args.filter((a) => !a.startsWith('--'));
if (!positional.length) {
  console.error('用法: node scripts/quality-report.mjs <project.json> [--json] [--strict]');
  process.exit(2);
}
const file = resolve(process.cwd(), positional[0]);
const project = JSON.parse(await readFile(file, 'utf8'));
const gates = {};
for (const arg of args) {
  const m = arg.match(/^--(coverage|punct|noise)=([0-9.]+)$/);
  if (!m) continue;
  if (m[1] === 'coverage') gates.coverageMin = Number(m[2]);
  if (m[1] === 'punct') gates.punctConsistencyMin = Number(m[2]);
  if (m[1] === 'noise') gates.noiseBoxMax = Number(m[2]);
}
const result = evaluateProject(project, { gates });
if (flags.has('--json')) {
  console.log(JSON.stringify({ ok: result.ok, gates: result.gates, totals: result.totals, pages: result.pages }, null, 2));
} else {
  console.log(formatQualityReport(result));
  console.log('总判定:', result.ok ? 'PASS' : 'FAIL');
}
if (flags.has('--strict') && !result.ok) process.exit(1);
