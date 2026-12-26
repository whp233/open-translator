import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getTransitiveDeps,
  expandWithDependencies,
  planBatchExecution,
} from '../web/js/batch-plan.js';
import {
  resolvePreviewMode,
  stepPreviewIndex,
  computePreviewStageMetrics,
} from '../web/js/preview-mode.js';

function makePage({ id, filename, boxes = [], autoInpaintFile = null, noText = false }) {
  return { id, originalFilename: filename || `${id}.jpg`, boxes, autoInpaintFile, noText };
}

test('依赖链展开：translate 递归依赖 ocr -> detect；inpaint 依赖 detect', () => {
  assert.deepEqual(getTransitiveDeps('detect'), []);
  assert.deepEqual(getTransitiveDeps('ocr'), ['detect']);
  assert.deepEqual(getTransitiveDeps('inpaint'), ['detect']);
  assert.deepEqual(getTransitiveDeps('translate'), ['detect', 'ocr']);
  assert.deepEqual(expandWithDependencies(['translate', 'inpaint']), ['detect', 'ocr', 'inpaint', 'translate']);
});

test('planBatchExecution：未完成页跳过已完成页与无对白页', () => {
  const pages = [
    makePage({
      id: 'p1',
      boxes: [{ id: 'b1', originalText: 'こんにちは', translatedText: '你好' }],
      autoInpaintFile: 'p1_auto.png',
    }),
    makePage({ id: 'p2', boxes: [], noText: true }),
    makePage({ id: 'p3', boxes: [] }),
  ];
  const plan = planBatchExecution({
    pages,
    selectedStages: ['detect', 'ocr', 'inpaint', 'translate'],
    scope: 'incomplete',
    autoIncludeDeps: true,
    forceRerun: false,
  });
  assert.equal(plan.summary.totalPages, 1); // p1(completed) & p2(noText completed) excluded from incomplete scope
  assert.equal(plan.summary.runnablePages, 1);
  assert.equal(plan.items[0].pageId, 'p3');
  assert.deepEqual(plan.items[0].stagesToRun, ['detect', 'ocr', 'inpaint', 'translate']);
});

test('planBatchExecution：已完成页 + forceRerun 支持单独重翻或重修', () => {
  const donePage = makePage({
    id: 'p1',
    boxes: [{ id: 'b1', originalText: 'ありがとう', translatedText: '谢谢' }],
    autoInpaintFile: 'p1_auto.png',
  });
  const planRun = planBatchExecution({
    pages: [donePage],
    selectedStages: ['translate'],
    scope: 'completed',
    autoIncludeDeps: true,
    forceRerun: true,
  });
  assert.equal(planRun.summary.runnablePages, 1);
  assert.deepEqual(planRun.items[0].stagesToRun, ['translate']);
  assert.deepEqual(planRun.items[0].autoAddedStages, []);

  const planSkip = planBatchExecution({
    pages: [donePage],
    selectedStages: ['translate'],
    scope: 'completed',
    autoIncludeDeps: true,
    forceRerun: false,
  });
  assert.equal(planSkip.summary.runnablePages, 0);
  assert.equal(planSkip.summary.skippedPages, 1);
  assert.ok(planSkip.summary.warnings.length > 0);
});

test('planBatchExecution：缺少前置依赖时支持自动补齐或严格阻断', () => {
  const rawPage = makePage({ id: 'p1', boxes: [] });
  const blocked = planBatchExecution({
    pages: [rawPage],
    selectedStages: ['translate'],
    scope: 'all',
    autoIncludeDeps: false,
    forceRerun: false,
  });
  assert.equal(blocked.summary.runnablePages, 0);
  assert.equal(blocked.summary.blockedPages, 1);
  assert.deepEqual(blocked.items[0].missingDeps, ['detect', 'ocr']);

  const auto = planBatchExecution({
    pages: [rawPage],
    selectedStages: ['translate'],
    scope: 'all',
    autoIncludeDeps: true,
    forceRerun: false,
  });
  assert.equal(auto.summary.runnablePages, 1);
  assert.equal(auto.summary.blockedPages, 0);
  assert.deepEqual(auto.items[0].stagesToRun, ['detect', 'ocr', 'translate']);
  assert.deepEqual(auto.items[0].autoAddedStages, ['detect', 'ocr']);
});

test('planBatchExecution：指定页面范围仅处理勾选 ID；空步骤时不可执行', () => {
  const pages = [
    makePage({ id: 'p1', boxes: [] }),
    makePage({ id: 'p2', boxes: [] }),
    makePage({ id: 'p3', boxes: [] }),
  ];
  const selected = planBatchExecution({
    pages,
    selectedStages: ['detect'],
    scope: 'selected',
    selectedPageIds: ['p2'],
  });
  assert.equal(selected.items.length, 1);
  assert.equal(selected.items[0].pageId, 'p2');
  assert.equal(selected.summary.runnablePages, 1);

  const emptyStages = planBatchExecution({
    pages,
    selectedStages: [],
    scope: 'all',
  });
  assert.equal(emptyStages.summary.runnablePages, 0);
  assert.ok(emptyStages.summary.warnings.length > 0);
});

test('preview-mode：模式回退、翻页循环与多视口响应式尺寸计算', () => {
  assert.equal(resolvePreviewMode('phone'), 'phone');
  assert.equal(resolvePreviewMode('web'), 'web');
  assert.equal(resolvePreviewMode('invalid'), 'web');

  assert.equal(stepPreviewIndex(0, -1, 5), 4);
  assert.equal(stepPreviewIndex(4, 1, 5), 0);
  assert.equal(stepPreviewIndex(0, 1, 0), -1);

  // 1600×900 参考视口：手机模式窄列竖滑，网页模式宽幅审阅
  const phone1600 = computePreviewStageMetrics({ viewportWidth: 1600, viewportHeight: 900, imageWidth: 900, imageHeight: 1415, mode: 'phone', fit: 'width' });
  const web1600 = computePreviewStageMetrics({ viewportWidth: 1600, viewportHeight: 900, imageWidth: 900, imageHeight: 1415, mode: 'web', fit: 'width' });
  assert.equal(phone1600.displayWidth, 430);
  assert.ok(web1600.displayWidth > phone1600.displayWidth && web1600.displayWidth <= 1040);

  // fit=height 在 1600×900 下保证整页不超出视口高度
  const webFitH = computePreviewStageMetrics({ viewportWidth: 1600, viewportHeight: 900, imageWidth: 900, imageHeight: 1415, mode: 'web', fit: 'height' });
  assert.ok(webFitH.displayHeight <= 900 - 96 + 1);
  assert.equal(webFitH.scrollable, false);

  // 小屏手机视口 390×844 下自适应不溢出
  const phoneSmall = computePreviewStageMetrics({ viewportWidth: 390, viewportHeight: 844, imageWidth: 900, imageHeight: 1415, mode: 'phone', fit: 'width' });
  assert.ok(phoneSmall.displayWidth < 390);
});
