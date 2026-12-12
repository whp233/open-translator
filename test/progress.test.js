import test from 'node:test';
import assert from 'node:assert/strict';
import {
  stageStatus, isPageComplete, projectProgress, pendingPages, isSfxKept,
} from '../web/js/progress.js';

const makePage = (over = {}) => ({
  id: 'p1',
  boxes: [],
  maskFile: null,
  autoInpaintFile: null,
  paintFile: null,
  ...over,
});

test('空页：切框未跑不算完成；识字/修图/初翻视为完成', () => {
  const st = stageStatus(makePage());
  assert.equal(st.detect.done, false);
  assert.equal(st.ocr.done, true);
  assert.equal(st.inpaint.done, true);
  assert.equal(st.translate.done, true);
  assert.equal(isPageComplete(makePage()), false);
});

test('跑过 CTD 但 0 框（封面页）：切框算完成，整页完成', () => {
  const page = makePage({ maskFile: 'p1_mask.png' });
  assert.equal(stageStatus(page).detect.done, true);
  assert.equal(isPageComplete(page), true);
});

test('有框无原文：识字未完成，批量会继续 OCR', () => {
  const page = makePage({ boxes: [{ id: 'b1', order: 1, originalText: '', translatedText: '' }] });
  const st = stageStatus(page);
  assert.equal(st.detect.done, true);
  assert.equal(st.ocr.done, false);
  assert.equal(st.translate.done, true); // 没有可翻译内容
});

test('全部译文就位的普通页：四阶段完成', () => {
  const page = makePage({
    boxes: [{ id: 'b1', order: 1, originalText: 'テスト', translatedText: '测试' }],
    autoInpaintFile: 'p1_auto.png',
  });
  assert.equal(isPageComplete(page), true);
});

test('人工精修层存在也算修图完成', () => {
  const page = makePage({
    boxes: [{ id: 'b1', order: 1, originalText: 'テスト', translatedText: '测试' }],
    paintFile: 'p1_paint.png',
  });
  assert.equal(stageStatus(page).inpaint.done, true);
});

test('全拟声保留页：初翻视为完成，不会卡批量', () => {
  const page = makePage({
    boxes: [{ id: 'b1', order: 1, originalText: 'ドドド', translatedText: '', sfxMode: 'keep' }],
    autoInpaintFile: 'p1_auto.png',
  });
  assert.equal(stageStatus(page).translate.done, true);
  assert.equal(isPageComplete(page), true);
});

test('isSfxKept 支持框级与工程级设置', () => {
  assert.equal(isSfxKept({ sfxMode: 'keep' }), true);
  assert.equal(isSfxKept({ sfxMode: 'translate' }, { sfxMode: 'keep' }), false);
  assert.equal(isSfxKept({ sfxMode: 'inherit' }, { sfxMode: 'keep' }), true);
  assert.equal(isSfxKept({}, null), false);
});

test('projectProgress 统计各阶段与整体百分比', () => {
  const project = {
    sfxMode: 'translate',
    pages: [
      makePage({ id: 'a', maskFile: 'a.png', autoInpaintFile: 'a_auto.png' }),
      makePage({ id: 'b', boxes: [{ id: 'b1', order: 1, originalText: 'x', translatedText: '' }] }),
      makePage({ id: 'c', boxes: [{ id: 'c1', order: 1, originalText: 'x', translatedText: 'y' }], autoInpaintFile: 'c_auto.png' }),
    ],
  };
  const p = projectProgress(project);
  assert.equal(p.total, 3);
  assert.equal(p.donePages, 2);
  assert.equal(p.pendingPages, 1);
  assert.equal(p.stages.detect, 3);
  assert.equal(p.stages.translate, 2); // b 页有待翻内容
  assert.equal(p.percent, 67);
  assert.deepEqual(pendingPages(project).map((x) => x.id), ['b']);
});
