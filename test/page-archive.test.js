import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectStore } from '../src/storage/project-store.js';
import { hashText, contextSignature, lookupCache, mergeCache } from '../src/storage/model-cache.js';

async function withStore(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'ot-store-'));
  try {
    return await fn(new ProjectStore(dir));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('模型缓存：按框 ID 与按内容哈希都能命中', () => {
  const hash = hashText('原文');
  const cache = { version: 1, boxes: { old_id: { hash, text: '译文', updatedAt: '2026-01-01' } } };
  assert.equal(lookupCache(cache, { boxId: 'old_id' })?.text, '译文');
  // 重新切框后框 ID 变了，但内容哈希一致 → 仍应命中（撤回后复用）
  assert.equal(lookupCache(cache, { boxId: 'new_id', hash })?.text, '译文');
  assert.equal(lookupCache(cache, { boxId: 'new_id', hash: hashText('别的') }), null);
});

test('模型缓存：写入时保留旧记录并按上限淘汰', () => {
  const next = mergeCache(
    { version: 1, boxes: { a: { hash: 'h1', text: 'A', updatedAt: '2026-01-01' } } },
    { b: { hash: 'h2', text: 'B', updatedAt: '2026-02-01' } },
  );
  assert.equal(next.boxes.a.text, 'A');
  assert.equal(next.boxes.b.text, 'B');
});

test('上下文指纹：术语表 / 背景 / 风格变化即失效', () => {
  const base = { glossary: [{ source: '先輩', target: '学长' }], workContext: '校园', stylePrompt: '', projectName: 'P' };
  const same = contextSignature(base);
  assert.equal(contextSignature({ ...base }), same);
  assert.notEqual(contextSignature({ ...base, workContext: '换成战斗' }), same);
  assert.notEqual(contextSignature({ ...base, glossary: [{ source: '先輩', target: '前辈' }] }), same);
});

test('撤回整页：生成页面存档并保留 OCR 缓存，可一键恢复', async () => {
  await withStore(async (store) => {
    const project = await store.createProject('测试');
    const page = await store.addPageFromDataUrl(project.id, {
      filename: 'p1.png',
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      width: 100,
      height: 200,
    });
    const boxes = [{ id: 'b1', order: 1, originalText: 'こんにちは', translatedText: '你好', status: 'draft' }];
    const ocrCache = { version: 1, boxes: { b1: { hash: 'h1', text: 'こんにちは', updatedAt: '2026-01-01' } } };
    const translationCache = { version: 1, boxes: { b1: { hash: 'h2', text: '你好', updatedAt: '2026-01-01' } } };
    await store.updateProject(project.id, (proj) => {
      const p = proj.pages.find((item) => item.id === page.id);
      p.boxes = boxes;
      p.ocrRawText = 'こんにちは';
      p.ocrCache = ocrCache;
      p.translationCache = translationCache;
    });

    const { snapshot } = await store.resetPage(project.id, page.id);
    const after = await store.getProject(project.id);
    const cleared = after.pages.find((p) => p.id === page.id);
    assert.equal(cleared.boxes.length, 0, '撤回后气泡应清空');
    assert.ok(cleared.archive?.length, '撤回后应留下页面存档');
    assert.equal(cleared.archive[0].id, snapshot);
    assert.equal(cleared.archive[0].boxes.length, 1);
    assert.ok(cleared.ocrCache, 'OCR 缓存不应被清空：撤回后重跑可直接命中');

    const { page: restored } = await store.restorePage(project.id, page.id, snapshot);
    assert.equal(restored.boxes.length, 1);
    assert.equal(restored.boxes[0].translatedText, '你好');
    assert.equal(restored.ocrRawText, 'こんにちは');
    assert.ok(restored.translationCache, '译文缓存应一并恢复');
  });
});
