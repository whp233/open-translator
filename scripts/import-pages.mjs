#!/usr/bin/env node
// 从 zip 或目录批量导入漫画页到 open-translator 工程。
// 走 ProjectStore，与 Web 端「导入图源」完全同一条代码路径（dataURL -> raw/ 落盘 + project.json 登记）。
// 用法：
//   node scripts/import-pages.mjs --zip "<file.zip>" --name "<工程名>"
//   node scripts/import-pages.mjs --dir "<image-dir>" --name "<工程名>"
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, resolve, extname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProjectStore } from '../src/storage/project-store.js';

const ROOT_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const val = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
    out[key] = val;
  }
  return out;
}

/** 读取 JPEG/PNG/GIF 像素尺寸（不解码整图，只读头部）。 */
function imageSize(buf, ext) {
  if (ext === '.png' && buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (ext === '.gif' && buf.length > 10) {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  if (ext === '.webp' && buf.length > 30) {
    const fmt = buf.toString('ascii', 12, 16);
    if (fmt === 'VP8X') return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
    if (fmt === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    if (fmt === 'VP8L') {
      const b = buf.readUInt32LE(21);
      return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
    }
    return { width: 0, height: 0 };
  }
  // JPEG: 扫 SOF 段
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i += 1; continue; }
    const marker = buf[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) break;
    const len = buf.readUInt16BE(i + 2);
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return { width: 0, height: 0 };
}

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dir = args.dir ? resolve(args.dir) : '';
  if (!dir) {
    console.error('缺少 --dir <图片目录>（先用解压工具把 zip 解开）');
    process.exit(2);
  }
  const info = await stat(dir);
  if (!info.isDirectory()) {
    console.error(`不是目录: ${dir}`);
    process.exit(2);
  }
  const name = args.name && args.name !== 'true' ? args.name : basename(dir);

  const entries = (await readdir(dir, { withFileTypes: true }))
    .filter((e) => e.isFile() && IMAGE_EXT.has(extname(e.name).toLowerCase()))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' }));

  if (!entries.length) {
    console.error(`目录里没有图片: ${dir}`);
    process.exit(2);
  }

  const store = new ProjectStore(join(ROOT_DIR, 'projects'));
  await store.ensureRoot();
  const project = await store.createProject(name);
  console.log(`工程已建: ${project.id}  「${project.name}」`);
  console.log(`待导入 ${entries.length} 页`);

  const started = Date.now();
  let done = 0;
  for (const file of entries) {
    const ext = extname(file).toLowerCase();
    const buf = await readFile(join(dir, file));
    const { width, height } = imageSize(buf, ext);
    const dataUrl = `data:${MIME_BY_EXT[ext] || 'image/jpeg'};base64,${buf.toString('base64')}`;
    await store.addPageFromDataUrl(project.id, { filename: file, dataUrl, width, height });
    done += 1;
    if (done % 25 === 0 || done === entries.length) {
      const secs = ((Date.now() - started) / 1000).toFixed(1);
      console.log(`  ${done}/${entries.length}  ${secs}s`);
    }
  }

  const finalProject = await store.getProject(project.id);
  const first = finalProject.pages[0];
  const last = finalProject.pages[finalProject.pages.length - 1];
  console.log(JSON.stringify({
    projectId: finalProject.id,
    name: finalProject.name,
    pages: finalProject.pages.length,
    firstPage: first && { id: first.id, file: first.rawFile, size: `${first.width}x${first.height}` },
    lastPage: last && { id: last.id, file: last.rawFile, size: `${last.width}x${last.height}` },
    elapsedSec: Number(((Date.now() - started) / 1000).toFixed(1)),
  }, null, 2));
}

main().catch((err) => {
  console.error('导入失败:', err?.stack || err);
  process.exit(1);
});
