#!/usr/bin/env node
/**
 * 准备手机/本机节点所需模型（零依赖，用 Node 自带 fetch 从 hf-mirror 流式下载）。
 * 用法：node scripts/prepare-models.mjs
 */
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createModelLibrary } from '../src/phone-models.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const modelsDir = process.env.OT_MODELS_DIR || join(ROOT, 'worker', 'models');
const lib = createModelLibrary({ modelsDir });

function fmtMB(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

const before = await lib.manifest();
console.log(`模型目录: ${modelsDir}`);
for (const m of before) {
  console.log(`  - ${m.label} (${m.name}): ${m.exists ? `已就绪 ${fmtMB(m.size)}` : '缺失'}`);
}
const missing = before.filter((m) => !m.exists);
if (!missing.length) {
  console.log('全部模型已就绪，无需下载。');
  process.exit(0);
}
console.log(`开始下载 ${missing.length} 个模型…`);
await lib.ensure(missing.map((m) => m.name));

let last = '';
for (let i = 0; i < 3600; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  const cur = await lib.manifest();
  const line = cur.map((m) => {
    if (m.exists) return `${m.label} ✓`;
    if (m.downloading) {
      const pct = m.total ? `${Math.floor((m.received / m.total) * 100)}%` : `${fmtMB(m.received)}`;
      return `${m.label} ⤓ ${pct}`;
    }
    if (m.error) return `${m.label} ✗ ${m.error}`;
    return `${m.label} ·`;
  }).join('  ');
  if (line !== last) { console.log(line); last = line; }
  if (!cur.some((m) => m.downloading)) {
    const ok = cur.every((m) => m.exists);
    console.log(ok ? '模型准备完成。' : '部分模型下载失败，请检查网络后重试。');
    process.exit(ok ? 0 : 1);
  }
}
console.log('下载超时，请重试。');
process.exit(1);
