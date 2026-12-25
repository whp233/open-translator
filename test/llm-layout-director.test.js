import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VALID_ROLES,
  buildLayoutDirectorInstruction,
  parseLayoutIntent,
  flagFragmentBoxes,
  boxText,
} from '../web/js/llm-layout-director.js';

test('导演 prompt 片段含关键字段声明', () => {
  const s = buildLayoutDirectorInstruction();
  for (const key of ['role', 'lines', 'scaleBias', 'emphasis', 'keepRaw']) {
    assert.ok(s.includes(key), 'prompt 应声明 ' + key);
  }
  assert.ok(s.includes('严禁输出像素坐标'));
});

test('parseLayoutIntent：合法断行被采纳', () => {
  const r = parseLayoutIntent({ text: '你终于来了呀', role: 'shout', lines: ['你终于', '来了呀'], scaleBias: 1.1 });
  assert.equal(r.role, 'shout');
  assert.deepEqual(r.lines, ['你终于', '来了呀']);
  assert.equal(r.usedLlmLines, true);
  assert.equal(r.scaleBias, 1.1);
});

test('parseLayoutIntent：硬禁则会让「了」开头的行整段被丢弃（已知局限）', () => {
  // 补丁用硬禁则（STRICT_HEAD_BAN），与生产 typeset.js 的软禁则策略不同：
  // 「了」在禁则集合内，LLM 把「了」单独成行时整组断行会被丢弃。
  const r = parseLayoutIntent({ text: '别开玩笑了', lines: ['别开', '玩笑', '了'] });
  assert.equal(r.lines, null);
  assert.equal(r.usedLlmLines, false);
});

test('parseLayoutIntent：断行丢字/改字一律丢弃并回退', () => {
  const lost = parseLayoutIntent({ text: '别开玩笑了', lines: ['别开', '玩笑'] });
  assert.equal(lost.lines, null);
  assert.equal(lost.usedLlmLines, false);
  const changed = parseLayoutIntent({ text: '别开玩笑了', lines: ['别开', '玩笑', '了！'] });
  assert.equal(changed.lines, null);
});

test('parseLayoutIntent：列首禁则的断行被丢弃', () => {
  const r = parseLayoutIntent({ text: '这是他的玩具', lines: ['这是他', '的玩具'] });
  assert.equal(r.lines, null);
});

test('parseLayoutIntent：非法角色与越界 scaleBias 安全回退', () => {
  const r = parseLayoutIntent({ text: '你好', role: 'unknown', scaleBias: 9 });
  assert.equal(r.role, 'dialogue');
  assert.equal(r.scaleBias, 1.25);
  const low = parseLayoutIntent({ text: '你好', scaleBias: 0.1 });
  assert.equal(low.scaleBias, 0.8);
  const none = parseLayoutIntent(null, '兜底文本');
  assert.equal(none.text, '兜底文本');
  assert.equal(none.role, 'dialogue');
  assert.ok(VALID_ROLES.has('sfx'));
});

test('boxText：优先取译文，兼容 zh/jp 旧字段', () => {
  assert.equal(boxText({ translatedText: '译文', originalText: '原文' }), '译文');
  assert.equal(boxText({ originalText: '原文' }), '原文');
  assert.equal(boxText({ zh: '中' }), '中');
  assert.equal(boxText({ jp: '日' }), '日');
  assert.equal(boxText({}), '');
});

test('碎片框过滤：用本仓库字段名能抓到「奶」这类误检框', () => {
  const boxes = [
    { id: 'b_8_s1', x: 0.1718, y: 0.5196, w: 0.068, h: 0.1111, translatedText: '奶' },
    { id: 'b_9', x: 0.20, y: 0.52, w: 0.12, h: 0.14, translatedText: '奶奶' },
  ];
  const flagged = flagFragmentBoxes(boxes);
  assert.equal(flagged.length, 1);
  assert.equal(flagged[0].id, 'b_8_s1');
  assert.equal(flagged[0].duplicateOf, 'b_9');
  assert.equal(flagged[0].text, '奶');
});

test('碎片框过滤：没有对应邻居的单字框不误伤', () => {
  const boxes = [
    { id: 'b_2', x: 0.83, y: 0.65, w: 0.063, h: 0.076, translatedText: '哟' },
    { id: 'b_3', x: 0.20, y: 0.20, w: 0.20, h: 0.20, translatedText: '别的台词' },
  ];
  assert.deepEqual(flagFragmentBoxes(boxes), []);
});

test('碎片框过滤：面积阈值按实测放宽后仍能覆盖真实碎片', () => {
  const frag = { id: 'f', x: 0.17, y: 0.51, w: 0.068, h: 0.1111, translatedText: '一' };
  const host = { id: 'h', x: 0.19, y: 0.52, w: 0.12, h: 0.14, translatedText: '一会儿' };
  // 补丁原值 0.0045 会漏掉面积 0.0076 的碎片框
  assert.deepEqual(flagFragmentBoxes([frag, host], { maxFragArea: 0.0045 }), []);
  const r = flagFragmentBoxes([frag, host]);
  assert.equal(r.length, 1);
  assert.equal(r[0].id, 'f');
});

test('碎片框过滤：跨页的框不会被当成邻居', () => {
  const boxes = [
    { id: 'p1_f', pageId: 'page1', x: 0.17, y: 0.51, w: 0.068, h: 0.1111, translatedText: '奶' },
    { id: 'p2_h', pageId: 'page2', x: 0.18, y: 0.52, w: 0.12, h: 0.14, translatedText: '奶奶' },
  ];
  assert.deepEqual(flagFragmentBoxes(boxes), []);
});
