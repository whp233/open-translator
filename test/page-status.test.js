import test from 'node:test';
import assert from 'node:assert/strict';
import { stageStatus, isNoTextPage, pageReviewInfo, reviewBoxIds, pruneInvalidCandidateBoxes } from '../web/js/page-status.js';

const STAGES = ['detect', 'ocr', 'inpaint', 'translate'];

test('无对白页（noText 且无框）：四阶段视为完成，批量处理不会卡住', () => {
  const page = { noText: true, boxes: [], autoInpaintFile: null };
  const st = stageStatus(page);
  assert.equal(isNoTextPage(page), true);
  assert.equal(st.noText, true);
  for (const k of STAGES) assert.equal(st[k].done, true, k);
});

test('无对白页手动加框后恢复正常阶段判断（不永久跳过）', () => {
  const page = {
    noText: true,
    boxes: [{ id: 'b1', originalText: 'あ', translatedText: '', status: 'pending' }],
  };
  const st = stageStatus(page);
  assert.equal(isNoTextPage(page), false);
  assert.equal(st.noText, false);
  assert.equal(st.detect.done, true);
  assert.equal(st.ocr.done, true);
  assert.equal(st.inpaint.done, false);
  assert.equal(st.translate.done, false);
});

test('没打过 noText 的空框页仍是未开始（避免把检测失败误判成无对白页）', () => {
  const page = { boxes: [] };
  const st = stageStatus(page);
  assert.equal(isNoTextPage(page), false);
  assert.equal(st.noText, false);
  assert.equal(st.detect.done, false);
  assert.equal(st.ocr.done, false);
});

test('普通页面四阶段判定不回退（识字/修图/初翻）', () => {
  const page = {
    boxes: [
      { id: 'b1', originalText: 'あ', translatedText: '啊', status: 'draft' },
      { id: 'b2', originalText: '', translatedText: '', status: 'pending' },
    ],
    autoInpaintFile: 'x_auto.png',
  };
  const st = stageStatus(page);
  assert.equal(st.detect.done, true);
  assert.equal(st.detect.meta, '2 框');
  assert.equal(st.ocr.done, true);
  assert.equal(st.ocr.meta, '1/2');
  assert.equal(st.inpaint.done, true);
  assert.equal(st.translate.done, true);
  assert.equal(st.translate.meta, '1/1');
});

test('拟声词设为保留时不计入翻译进度', () => {
  const page = {
    boxes: [
      { id: 'b1', originalText: 'ゴゴ', translatedText: '', sfxMode: 'keep' },
      { id: 'b2', originalText: 'あ', translatedText: '啊', sfxMode: 'translate' },
    ],
    autoInpaintFile: 'x_auto.png',
  };
  const st = stageStatus(page);
  assert.equal(st.translate.done, true);
  assert.equal(st.translate.meta, '1/1');
});

test('复核信息：存疑 / 未译 / 待校 计数，优先定位存疑框', () => {
  const page = {
    boxes: [
      { id: 'a', status: 'proofread', originalText: 'あ', translatedText: '啊' },
      { id: 'b', status: 'draft', originalText: 'い', translatedText: '伊' },
      { id: 'c', status: 'pending', originalText: 'う', translatedText: '' },
      { id: 'd', status: 'question', originalText: 'え', translatedText: '江' },
      { id: 'e', status: 'pending', originalText: 'ゴ', translatedText: '', sfxMode: 'keep' },
    ],
  };
  const info = pageReviewInfo(page);
  assert.equal(info.question, 1);
  assert.equal(info.untranslated, 1);
  assert.equal(info.unproofread, 1);
  assert.equal(info.total, 3);
  assert.deepEqual(info.issueIds, ['b', 'c', 'd']);
  assert.equal(info.firstIssueId, 'd');
  assert.deepEqual(reviewBoxIds(page), ['b', 'c', 'd']);
});

test('复核信息：无问题页 total=0（已是已校或拟声保留）', () => {
  const page = {
    boxes: [
      { id: 'a', status: 'proofread', originalText: 'あ', translatedText: '啊' },
      { id: 'b', status: 'pending', originalText: 'ゴ', translatedText: '', sfxMode: 'keep' },
    ],
  };
  const info = pageReviewInfo(page);
  assert.equal(info.total, 0);
  assert.equal(info.firstIssueId, null);
  assert.deepEqual(reviewBoxIds(page), []);
});

test('复核信息：全工程 sfxMode=keep 时拟声框未译不算问题', () => {
  const page = { boxes: [{ id: 'a', status: 'pending', originalText: 'ゴ', translatedText: '' }] };
  assert.equal(pageReviewInfo(page, 'keep').total, 0);
  assert.equal(pageReviewInfo(page, 'translate').total, 1);
});

test('白泡候选剪除：OCR 为空/噪声的 bubble_cv 框被丢弃，CTD 框与已译框保留', () => {
  const boxes = [
    { id: 'a', source: 'bubble_cv', originalText: '', translatedText: '' },
    { id: 'b', source: 'bubble_cv', originalText: '(1)', translatedText: '' },
    { id: 'c', source: 'bubble_cv', originalText: 'やあ', translatedText: '' },
    { id: 'd', source: 'ctd', originalText: '', translatedText: '' },
    { id: 'e', source: 'bubble_cv', originalText: '(1)', translatedText: '改过的译文' },
  ];
  const { boxes: kept, dropped } = pruneInvalidCandidateBoxes(boxes);
  assert.deepEqual(dropped.map((b) => b.id), ['a', 'b']);
  assert.deepEqual(kept.map((b) => b.id), ['c', 'd', 'e']);
});

test('白泡候选剪除：小框里只有无假名的 1–3 个汉字也判噪声，大框/含假名保留', () => {
  const boxes = [
    { id: 'a', source: 'bubble_cv', originalText: '一', w: 0.08, h: 0.09, translatedText: '' },
    { id: 'b', source: 'bubble_cv', originalText: '翔太', w: 0.2, h: 0.15, translatedText: '' },
    { id: 'c', source: 'bubble_cv', originalText: 'なか\n一', w: 0.1, h: 0.14, translatedText: '' },
    { id: 'd', source: 'bubble_cv', originalText: '変態だあ', w: 0.05, h: 0.1, translatedText: '' },
  ];
  const { boxes: kept, dropped } = pruneInvalidCandidateBoxes(boxes);
  assert.deepEqual(dropped.map((b) => b.id), ['a']);
  assert.deepEqual(kept.map((b) => b.id), ['b', 'c', 'd']);
});
test('框选撤回后标记待重修：修图阶段不算完成，重新修图后恢复', () => {
  const page = {
    boxes: [{ id: 'b1', originalText: 'あ', translatedText: '啊', status: 'draft', needsInpaint: true }],
    autoInpaintFile: 'x_auto.png',
  };
  const st = stageStatus(page);
  assert.equal(st.inpaint.done, false);
  assert.equal(st.inpaint.meta, '待重修');
  delete page.boxes[0].needsInpaint;
  const st2 = stageStatus(page);
  assert.equal(st2.inpaint.done, true);
  assert.equal(st2.inpaint.meta, '已修');
});
