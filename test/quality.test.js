import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateBox, evaluateProject, formatQualityReport } from '../src/pipeline/quality.js';

function sampleProject() {
  return {
    sfxMode: 'translate',
    pages: [
      {
        id: 'p1',
        originalFilename: '01.jpg',
        boxes: [
          { id: 'b1', order: 1, source: 'bubble_cv', w: 0.15, h: 0.15, originalText: '本当!?', translatedText: '真的！？' },
          { id: 'b2', order: 2, source: 'bubble_cv', w: 0.15, h: 0.15, originalText: '行くぞ。', translatedText: '走吧' },
          { id: 'b3', order: 3, source: 'bubble_cv', w: 0.05, h: 0.05, originalText: '一之', translatedText: '一之' },
          { id: 'b4', order: 4, source: 'bubble_cv', w: 0.05, h: 0.05, originalText: 'こんちゅう', translatedText: '昆虫' },
          { id: 'b5', order: 5, source: 'ctd', w: 0.2, h: 0.2, originalText: '音', translatedText: '', preset: 'sfx', sfxMode: 'keep' },
          { id: 'b6', order: 6, source: 'bubble_cv', w: 0.15, h: 0.15, originalText: '残念', translatedText: '真可惜\n下次吧' },
          { id: 'b7', order: 7, source: 'bubble_cv', w: 0.15, h: 0.15, originalText: 'はい', translatedText: 'かな中文' },
        ],
      },
    ],
  };
}

test('evaluateBox：识别噪声框、保留拟声不参与覆盖', () => {
  const p = sampleProject();
  const boxes = p.pages[0].boxes;
  assert.equal(evaluateBox(boxes[2], 'translate').noise, true, '小尺寸无假名短汉字候选判噪声');
  assert.equal(evaluateBox(boxes[2], 'translate').hasSource, true);
  assert.equal(evaluateBox(boxes[4], 'translate').hasSource, false, 'sfx keep 不参与覆盖率');
  assert.equal(evaluateBox(boxes[1], 'translate').punctOk, false);
  assert.equal(evaluateBox(boxes[5], 'translate').newline, true);
  assert.equal(evaluateBox(boxes[6], 'translate').kana, true);
});

test('evaluateProject：五项质量门与逐页明细', () => {
  const res = evaluateProject(sampleProject());
  assert.equal(res.totals.sourceBoxes, 6, 'sfx keep 不算应译');
  assert.equal(res.totals.translated, 6);
  assert.equal(res.totals.noiseBoxes, 1, '只有小尺寸无假名短汉字候选「一之」判噪声');
  assert.equal(res.totals.kanaBoxes, 1);
  assert.equal(res.totals.newlineBoxes, 1);
  assert.equal(res.totals.punctOk, 5);
  assert.equal(res.totals.punctTotal, 6);
  assert.equal(res.ok, false);
  const md = formatQualityReport(res);
  assert.match(md, /译文覆盖率/);
  assert.match(md, /待处理/);
  const strictOk = evaluateProject(sampleProject(), {
    gates: { coverageMin: 0.5, punctConsistencyMin: 0.5, kanaResidueMax: 99, newlineResidueMax: 99, noiseBoxMax: 99 },
  });
  assert.equal(strictOk.ok, true);
});

test('标点对应率仅作参考：标点不一致不再阻止质量门通过', () => {
  const clean = {
    sfxMode: 'translate',
    pages: [
      {
        id: 'p1',
        originalFilename: '01.jpg',
        boxes: [
          { id: 'b1', order: 1, source: 'bubble_cv', w: 0.15, h: 0.15, originalText: '行くぞ。', translatedText: '走吧！' },
        ],
      },
    ],
  };
  const res = evaluateProject(clean);
  assert.equal(res.totals.punctConsistency, 0);
  const punctGate = res.gates.find((g) => g.id === 'punct');
  assert.equal(punctGate.advisory, true);
  assert.equal(res.ok, true);
  assert.match(formatQualityReport(res), /标点对应率（参考）.*参考/);
});
