#!/usr/bin/env node
/**
 * 生成一个用于校验的分层 PSD 样例（走仓库里的 web/js/psd-export.js）。
 *
 *   node scripts/psd-sample.mjs [out.psd]
 *
 * 产物给 scripts/psd-verify.py 用第三方解析器（Pillow）独立校验：
 * 模块自己的解析器和自己的 writer 互验不算数，必须换一个解析器才算数。
 */
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { buildLayeredPsd } from '../web/js/psd-export.js';

const OUT = resolve(process.argv[2] || '/tmp/psd-sample.psd');
const W = 64;
const H = 48;

function solid(r, g, b, a = 255) {
  const arr = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    arr[i * 4] = r;
    arr[i * 4 + 1] = g;
    arr[i * 4 + 2] = b;
    arr[i * 4 + 3] = a;
  }
  return arr;
}

// 一块只占 (12..40, 10..30) 的不透明矩形，用来验证 trim 后的包围盒
const patch = new Uint8Array(W * H * 4);
for (let y = 10; y < 30; y++) {
  for (let x = 12; x < 40; x++) {
    const i = (y * W + x) * 4;
    patch[i] = 20;
    patch[i + 1] = 20;
    patch[i + 2] = 30;
    patch[i + 3] = 255;
  }
}

const psd = buildLayeredPsd({
  width: W,
  height: H,
  layers: [
    { name: '原图', rgba: solid(240, 238, 235, 255), trim: false },
    { name: '修图底图', rgba: solid(255, 255, 255, 255), trim: false },
    { name: '嵌字·对白1', rgba: patch, visible: true, opacity: 220, trim: true },
    { name: '拟声词·Bang', rgba: solid(255, 0, 0, 255), visible: false, opacity: 128, trim: false },
  ],
});

await writeFile(OUT, Buffer.from(psd));
console.log(`样例已写入 ${OUT}（${W}x${H}，4 图层，${psd.length} 字节）`);
console.log('下一步：python3 scripts/psd-verify.py ' + OUT);
