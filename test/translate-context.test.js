import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppServer } from '../src/server.js';

const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

async function postJson(url, body, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

function makeBoxes() {
  return [
    { id: 'b1', order: 1, x: 0.1, y: 0.1, w: 0.3, h: 0.15, preset: 'dialogue', writingMode: 'vertical', status: 'pending', fontSize: 24, strokeWidth: 3, originalText: 'おはよう', translatedText: '' },
    { id: 'b2', order: 2, x: 0.5, y: 0.1, w: 0.3, h: 0.15, preset: 'dialogue', writingMode: 'vertical', status: 'pending', fontSize: 24, strokeWidth: 3, originalText: 'こんにちは', translatedText: '' },
    { id: 'b3', order: 3, x: 0.1, y: 0.4, w: 0.3, h: 0.15, preset: 'dialogue', writingMode: 'vertical', status: 'pending', fontSize: 24, strokeWidth: 3, originalText: 'さようなら', translatedText: '' },
  ];
}

async function setupPage(base, boxes) {
  const created = await postJson(`${base}/api/projects`, { name: '翻译上下文测试' });
  const projectId = created.data.project.id;
  const uploaded = await postJson(`${base}/api/projects/${projectId}/pages`, {
    filename: 'p1.png',
    dataUrl: TINY_PNG,
    width: 1000,
    height: 1500,
  });
  const pageId = uploaded.data.page.id;
  const full = await fetch(`${base}/api/projects/${projectId}`).then((r) => r.json());
  full.project.pages[0].boxes = boxes;
  await fetch(`${base}/api/projects/${projectId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(full.project),
  });
  return { projectId, pageId };
}

/** 假云端：回一个与请求 bubbles 一一对应的译文，并记录每次请求的用户载荷。 */
function createMockChat() {
  const calls = [];
  const server = createServer(async (req, res) => {
    const raw = (await readBody(req)).toString('utf8');
    const reqBody = JSON.parse(raw);
    const userMsg = reqBody.messages.find((m) => m.role === 'user')?.content || '';
    const jsonStart = userMsg.indexOf('\n');
    const payload = JSON.parse(userMsg.slice(jsonStart + 1));
    calls.push(payload);
    const translations = (payload.bubbles || []).map((b) => ({ id: b.id, text: `译文${b.id}`, note: '' }));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ translations }) } }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    }));
  });
  return { server, calls };
}

test('翻译：整页重跑复用缓存 0 次调用；局部重翻 force 绕过缓存并带上整页对白上下文', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ot-translate-ctx-'));
  const app = createAppServer({ projectsDir: dir });
  const base = await listen(app);
  const chat = createMockChat();
  const chatUrl = await listen(chat.server);
  try {
    const boxes = makeBoxes();
    const { projectId, pageId } = await setupPage(base, boxes);
    const headers = { 'X-DeepSeek-Key': 'sk-test' };
    const common = { projectId, pageId, boxes, baseUrl: chatUrl, model: 'test-model' };

    // 1) 整页首翻：1 次模型调用，3 条译文，缓存落盘
    const first = await postJson(`${base}/api/translate`, common, headers);
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.equal(first.data.stats.cached, 0);
    assert.equal(first.data.stats.modelCalls, 3);
    assert.equal(first.data.translations.length, 3);
    assert.equal(chat.calls.length, 1);
    assert.equal(chat.calls[0].bubbles.length, 3, '整页首翻应把整页气泡都交给模型');
    assert.equal(chat.calls[0].pageFullLinesContext, undefined, '整页首翻不需要额外的整页上下文块');

    // 2) 整页重跑（撤回后重跑）：全部命中缓存，0 次模型调用（ADR-20 复用不被破坏）
    const again = await postJson(`${base}/api/translate`, common, headers);
    assert.equal(again.status, 200, JSON.stringify(again.data));
    assert.equal(again.data.stats.cached, 3);
    assert.equal(again.data.stats.modelCalls, 0);
    assert.equal(chat.calls.length, 1, '整页重跑不应再调用模型');

    // 3) 局部重翻但不 force：缓存命中 → 0 次模型调用（这正是「重翻此框」按下去没反应的根因）
    const noForce = await postJson(
      `${base}/api/translate`,
      { ...common, targetIds: ['b1'] },
      headers,
    );
    assert.equal(noForce.status, 200, JSON.stringify(noForce.data));
    assert.equal(noForce.data.stats.cached, 1);
    assert.equal(noForce.data.stats.modelCalls, 0);
    assert.equal(chat.calls.length, 1, '未 force 的局部重翻命中缓存，不该调用模型');

    // 4) 局部重翻 + force：绕过缓存真的再翻一次，且只翻目标框、但把整页对白当上下文给模型
    const forced = await postJson(
      `${base}/api/translate`,
      { ...common, targetIds: ['b1'], force: true },
      headers,
    );
    assert.equal(forced.status, 200, JSON.stringify(forced.data));
    assert.equal(forced.data.stats.cached, 0, 'force 应绕过翻译缓存');
    assert.equal(forced.data.stats.modelCalls, 1);
    assert.equal(chat.calls.length, 2, 'force 局部重翻应真的调用一次模型');
    const payload = chat.calls[1];
    assert.equal(payload.bubbles.length, 1, '只翻被选中的那一个框');
    assert.equal(payload.bubbles[0].id, 'b1');
    assert.ok(payload.pageFullLinesContext, '局部重翻应附带整页对白上下文');
    assert.equal(payload.pageFullLinesContext.length, 3, '整页上下文应覆盖全页 3 个框');
    assert.deepEqual(
      payload.pageFullLinesContext.map((b) => b.order),
      [1, 2, 3],
    );
    assert.equal(forced.data.translations.length, 1);
    assert.equal(forced.data.translations[0].id, 'b1');
    assert.equal(forced.data.translations[0].text, '译文b1');

    // 5) force 重翻后缓存被刷新：再跑一次整页仍然命中缓存，不重复计费
    const after = await postJson(`${base}/api/translate`, common, headers);
    assert.equal(after.status, 200, JSON.stringify(after.data));
    assert.equal(after.data.stats.cached, 3);
    assert.equal(chat.calls.length, 2, 'force 之后整页重跑仍应 0 次额外调用');
  } finally {
    app.close();
    chat.server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
