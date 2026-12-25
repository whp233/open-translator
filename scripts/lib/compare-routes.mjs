/**
 * 白泡判据对比：生产 v1（web/js/white-bubble.js） vs 收录的 v3（web/js/white-bubble-v3.js）
 *
 * 用法（由 scripts/compare-inpaint-routes.py 调用）：
 *   node scripts/lib/compare-routes.mjs <projectDir> <dumpDir>
 *   dumpDir 内需有 <pageId>.rgba / <pageId>.mask / dims.json
 *
 * 输出：v1/v3 路由分布、一致率、判据漂移明细、碎片框过滤命中率。
 * 页面像素用真实尺寸解码——project.json 里的 page.width/height 在老工程是 0，不能取用。
 */
import fs from 'node:fs';
import path from 'node:path';
import { analyzeBubble } from '../../web/js/white-bubble.js';
import { classifyBackground, maskGuidedFillBox, boxRectPx } from '../../web/js/white-bubble-v3.js';
import { flagFragmentBoxes } from '../../web/js/llm-layout-director.js';

const [projectDir, dumpDir] = process.argv.slice(2);
if (!projectDir || !dumpDir) {
  console.error('用法: node scripts/lib/compare-routes.mjs <projectDir> <dumpDir>');
  process.exit(2);
}

const project = JSON.parse(fs.readFileSync(path.join(projectDir, 'project.json'), 'utf8'));
const dims = JSON.parse(fs.readFileSync(path.join(dumpDir, 'dims.json'), 'utf8'));
const pages = project.pages || [];

const count = (arr, key) => arr.reduce((m, x) => ((m[x[key]] = (m[x[key]] || 0) + 1), m), {});
const rows = [];

for (const page of pages) {
  const dim = dims[page.id];
  if (!dim) continue;
  const W = dim.w, H = dim.h;
  const rgba = fs.readFileSync(path.join(dumpDir, page.id + '.rgba'));
  const data = new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.length);
  const maskBuf = fs.readFileSync(path.join(dumpDir, page.id + '.mask'));
  const pageMask = new Uint8Array(maskBuf.buffer, maskBuf.byteOffset, maskBuf.length);

  for (const box of page.boxes || []) {
    const rect = boxRectPx(box, W, H);
    const boxMask = new Uint8Array(W * H);
    for (let y = rect.y; y < rect.y + rect.h; y++) {
      for (let x = rect.x; x < rect.x + rect.w; x++) boxMask[y * W + x] = pageMask[y * W + x] ? 1 : 0;
    }
    const v1 = analyzeBubble(data, W, H, box);
    const v3 = classifyBackground(data, W, H, box, { textMask: boxMask });
    const fill = maskGuidedFillBox({ data: new Uint8ClampedArray(data) }, W, H, box, boxMask);
    rows.push({
      page: page.id, id: box.id,
      v1type: v1.type, v3route: v3.route,
      v1bg: v1.bgLuma, v3bg: v3.bgLuma, v3std: v3.ringStd,
      fillChanged: fill.changed,
      text: (box.translatedText || box.originalText || '').slice(0, 12),
    });
  }
}

const total = rows.length;
const same = rows.filter((r) => (r.v1type === 'flat') === (r.v3route === 'flat_white')).length;
console.log('总框数', total);
console.log('v1 判据分布', JSON.stringify(count(rows, 'v1type')));
console.log('v3 带掩码路由', JSON.stringify(count(rows, 'v3route')));
console.log('v1 flat 与 v3 flat_white 判定一致', same, '/', total);
const filled = rows.filter((r) => r.fillChanged > 0);
console.log('v3 掩码直填命中框数', filled.length, '总填充像素', filled.reduce((s, r) => s + r.fillChanged, 0));
const dark = rows.filter((r) => r.v3route === 'flat_dark');
console.log('flat_dark 框:', dark.map((r) => r.id + '(' + r.text + ')').join(' | ') || '(无)');
console.log('');
console.log('=== 判据漂移明细 ===');
for (const r of rows.filter((x) => (x.v1type === 'flat') !== (x.v3route === 'flat_white'))) {
  console.log('  ' + r.page.slice(0, 12) + ' ' + r.id + ' v1=' + r.v1type + '(bg' + r.v1bg + ') v3=' + r.v3route + '(bg' + r.v3bg + ',std' + r.v3std + ') "' + r.text + '"');
}
console.log('');
console.log('=== 碎片框过滤 ===');
const allBoxes = pages.flatMap((p) => (p.boxes || []).map((b) => ({ ...b, pageId: p.id })));
const mapped = flagFragmentBoxes(allBoxes);
console.log('命中（已按本仓库字段名取值）', mapped.length, mapped.map((x) => x.id + '->' + x.duplicateOf).join(' '));
