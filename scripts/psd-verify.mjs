#!/usr/bin/env node
/**
 * 用第三方编辑器（优先 GIMP）校验导出的 PSD 是否真的能被打开。
 *
 *   node scripts/psd-verify.mjs [psd路径] [输出png]
 *
 * GIMP 用脚本模式打开 PSD，打印图层信息并导出一张合成 PNG；
 * 打开失败会直接报「Error loading PSD file」，比自研解析器更能暴露规范问题。
 * 环境里没有 gimp 时会打印跳过提示并以 0 退出。
 */
import { execSync, spawnSync } from 'node:child_process';
import { existsSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const psdPath = resolve(ROOT, process.argv[2] || 'gallery-test/psd/sample.psd');
const pngPath = resolve(ROOT, process.argv[3] || 'gallery-test/psd/gimp-flatten.png');

if (!existsSync(psdPath)) {
  console.error('找不到 PSD：' + psdPath);
  process.exit(1);
}

function hasGimp() {
  const r = spawnSync('gimp-console', ['--version'], { encoding: 'utf8' });
  return r.status === 0 || (r.stdout || '').includes('GIMP');
}

if (!hasGimp()) {
  console.log('SKIP：环境里没有 gimp-console，跳过第三方打开校验（可先 apt-get install gimp）');
  process.exit(0);
}

const dir = mkdtempSync(join(tmpdir(), 'psd-verify-'));
const scm = join(dir, 'inspect.scm');
writeFileSync(scm, `
(let* ((img (car (gimp-file-load RUN-NONINTERACTIVE "${psdPath}" "x")))
       (layers (gimp-image-get-layers img)) (n (car layers)) (arr (cadr layers)) (i 0))
  (gimp-message (string-append "PSDOK size=" (number->string (car (gimp-image-width img))) "x"
    (number->string (car (gimp-image-height img))) " layers=" (number->string n)))
  (while (< i n)
    (let* ((l (vector-ref arr i)) (off (gimp-drawable-offsets l)))
      (gimp-message (string-append "LAYER " (number->string i) " name=" (car (gimp-item-get-name l))
        " off=" (number->string (car off)) "," (number->string (cadr off))
        " size=" (number->string (car (gimp-drawable-width l))) "x" (number->string (car (gimp-drawable-height l)))))
      (set! i (+ i 1))))
  (let ((fl (car (gimp-image-flatten img))))
    (file-png-save RUN-NONINTERACTIVE img fl "${pngPath}" "flat" 0 9 1 1 1 1 1))
  (gimp-quit 0))
`);

const out = execSync(`gimp-console -i -b '(load "${scm}")' 2>&1 || true`, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
const lines = out.split('\n').filter((l) => /PSDOK|LAYER |Error loading|Unexpected end of file/.test(l));

if (!lines.some((l) => l.includes('PSDOK'))) {
  console.error('FAIL：GIMP 打不开这个 PSD');
  for (const l of lines) console.error('  ' + l.trim());
  process.exit(1);
}

console.log('PASS：GIMP 成功打开 PSD');
for (const l of lines) console.log('  ' + l.replace(/^script-fu-Warning:\s*/, '').trim());
console.log('  合成预览已导出：' + pngPath);
