import test from 'node:test';
import assert from 'node:assert/strict';
import { stageStatus, isNoTextPage } from '../web/js/page-status.js';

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
