import test from 'node:test';
import assert from 'node:assert/strict';
import { decodePng } from '../scripts/lib/png.mjs';
import { measureBoxOverflow, findMissingGlyphs, textSimilarity } from '../scripts/lib/layout-metrics.mjs';
import { evaluateRun } from '../scripts/verify-report.mjs';

test('PNG 解码器读取 1x1 透明 PNG', () => {
  const tiny = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
  const img = decodePng(tiny);
  assert.equal(img.width, 1);
  assert.equal(img.height, 1);
  assert.equal(img.rgba.length, 4);
});

test('排版溢出估算：横向超宽溢出、适框字号不溢出', () => {
  const base = { x: 0.1, y: 0.1, w: 0.3, h: 0.05, writingMode: 'horizontal', translatedText: '放学后的约定', lineHeight: 1.2 };
  assert.equal(measureBoxOverflow({ ...base, fontSize: 68 }, 1000, 1500).overflow, true);
  assert.equal(measureBoxOverflow({ ...base, fontSize: 22 }, 1000, 1500).overflow, false);
});

test('竖排溢出估算：字符数超过可用列高判定溢出', () => {
  const box = { x: 0.1, y: 0.1, w: 0.05, h: 0.08, writingMode: 'vertical', translatedText: '这是一段很长的竖排译文', fontSize: 30, lineHeight: 1.2 };
  assert.equal(measureBoxOverflow(box, 1000, 1500).overflow, true);
});

test('缺字检测识别 U+FFFD 与私用区字符', () => {
  assert.deepEqual(findMissingGlyphs('有人在吗？\ufffd'), ['\ufffd']);
  assert.deepEqual(findMissingGlyphs('正常译文！'), []);
  assert.deepEqual(findMissingGlyphs('正常', { missingGlyphs: ['龘'] }), ['龘']);
});

test('OCR 相似度对漏字降权', () => {
  assert.equal(textSimilarity('おはよう、先輩！', 'おはよう、先輩！'), 1);
  assert.ok(textSimilarity('おはよう、先輩', 'おはよう、先輩！') < 1);
});

test('M0 报告：基准夹具能抓到问题，after 的白泡直填与自动适字号达标', async () => {
  const before = await evaluateRun('gallery-test/runs/baseline-v0');
  const after = await evaluateRun('gallery-test/runs/after-v1');
  assert.equal(before.metrics.fillRate, 84.21);
  assert.equal(before.metrics.translationCoverage, 87.5);
  assert.ok(before.metrics.residualRate > 10, `baseline residual ${before.metrics.residualRate}`);
  assert.equal(before.checks.residualRate, false);
  assert.ok(before.metrics.overflowRate > 3);
  assert.equal(after.metrics.residualRate, 0);
  assert.equal(after.checks.residualRate, true);
  assert.equal(after.metrics.overflowRate, 0);
  assert.equal(after.checks.overflowRate, true);
  assert.ok(after.metrics.missingGlyphRate > 0, '译文里的 U+FFFD 应被缺字硬门槛拦下');
  assert.equal(after.checks.missingGlyphRate, false);
  // after 的白泡分类：3 页分别 5/4/4 个 flat、1/1/1 个 texture、1/1/1 个 sfx
  const totalFlat = after.pages.reduce((n, p) => n + p.boxes, 0);
  assert.equal(totalFlat, 19);
});
