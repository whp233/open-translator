import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTranslationSystemPrompt } from '../src/translate/deepseek-chat.js';

test('翻译系统提示词：明确授权适度润色与本地化，同时保留忠实底线', () => {
  const prompt = buildTranslationSystemPrompt({
    sourceLang: '日语',
    targetLang: '简体中文',
    workContext: '测试作品',
    stylePrompt: '轻松口语',
  });
  assert.match(prompt, /明确可以进行适度润色和本地化调整/);
  assert.match(prompt, /不必拘泥于日文原文的表达形式/);
  assert.match(prompt, /标点：可按中文表达习惯合理调整标点与断句/);
  assert.match(prompt, /用词与语序：可调整用词、语序和语气助词/);
  assert.match(prompt, /不得擅自改变原意、遗漏或增添信息/);
  assert.match(prompt, /保留原作基调、人物性格、口癖/);
  assert.doesNotMatch(prompt, /标点与原文严格一一对应/);
  assert.match(prompt, /补充风格要求：轻松口语/);
});

test('翻译系统提示词：无作品背景时使用通用译名兜底', () => {
  const prompt = buildTranslationSystemPrompt();
  assert.match(prompt, /优先采用官方中文译名/);
  assert.doesNotMatch(prompt, /【作品与世界观背景】/);
});
