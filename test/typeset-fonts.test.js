import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FONT_FAMILIES, FONT_FAMILY_OPTIONS, isValidFontFamily, normalizeFontFamily,
  resolveBoxStyle, PRESETS,
} from '../web/js/typeset.js';

test('FONT_FAMILIES 含 8 种排版字体且选项一一对应', () => {
  const keys = Object.keys(FONT_FAMILIES);
  assert.equal(keys.length, 8);
  for (const opt of FONT_FAMILY_OPTIONS) {
    assert.ok(keys.includes(opt.value), `option ${opt.value} missing in FONT_FAMILIES`);
    assert.ok(opt.label.trim().length > 0);
  }
  assert.equal(FONT_FAMILY_OPTIONS.length, 8);
});

test('isValidFontFamily / normalizeFontFamily 拒绝未知键', () => {
  assert.equal(isValidFontFamily('gothic'), true);
  assert.equal(isValidFontFamily('nope'), false);
  assert.equal(normalizeFontFamily('kaiti'), 'kaiti');
  assert.equal(normalizeFontFamily('nope'), 'sans');
  assert.equal(normalizeFontFamily(undefined), 'sans');
  assert.equal(normalizeFontFamily('', 'serif'), 'serif');
});

test('resolveBoxStyle：框自身字体优先，其次应用默认，最后 preset', () => {
  const base = { preset: 'dialogue', translatedText: '示例', writingMode: 'vertical' };
  // 框已指定字体 → 用框的
  assert.equal(resolveBoxStyle({ ...base, fontFamily: 'kaiti' }).fontKey, 'kaiti');
  assert.equal(resolveBoxStyle({ ...base, fontFamily: 'kaiti' }, { fontFamily: 'gothic' }).fontKey, 'kaiti');
  // 框未指定 → 用应用默认
  assert.equal(resolveBoxStyle(base, { fontFamily: 'gothic' }).fontKey, 'gothic');
  // 都没有 → preset 的 dialogue 默认 sans
  assert.equal(resolveBoxStyle(base).fontKey, PRESETS.dialogue.fontFamily);
  // 非法值回退 sans，不会渲染出空字体串
  const bad = resolveBoxStyle({ ...base, fontFamily: 'unknown-font' });
  assert.ok(bad.fontCss.length > 0);
  assert.equal(bad.fontKey, 'sans');
});
