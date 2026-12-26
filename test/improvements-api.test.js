import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppServer } from '../src/server.js';

const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

async function withMockUpstream(handler, fn) {
  const upstream = createServer(handler);
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  try {
    return await fn(`http://127.0.0.1:${upstream.address().port}`);
  } finally {
    upstream.closeAllConnections?.();
    upstream.close();
  }
}

test('/api/translate：响应透传 strict_id alignment，空 text 不计入 matched', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ot-align-'));
  const app = createAppServer({ projectsDir: dir });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.address().port}`;
  let chatCalls = 0;
  try {
    await withMockUpstream((req, res) => {
      if (req.url === '/chat/completions') {
        chatCalls++;
        req.resume();
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            choices: [{
              message: {
                content: JSON.stringify({
                  translations: [
                    { id: 'b_1', text: '你好' },
                    { id: 'b_2', text: '   ' },
                    { id: 'b_1', text: '重复的你好' },
                    { id: 'b_9', text: '多余项' },
                  ],
                }),
              },
            }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }));
        });
        return;
      }
      res.writeHead(404);
      res.end('{}');
    }, async (mockBase) => {
      const res = await fetch(`${base}/api/translate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-deepseek-key': 'sk-test' },
        body: JSON.stringify({
          boxes: [
            { id: 'b_1', order: 1, originalText: 'こんにちは' },
            { id: 'b_2', order: 2, originalText: 'ありがとう' },
            { id: 'b_3', order: 3, originalText: 'さようなら' },
          ],
          baseUrl: mockBase,
          model: 'deepseek-chat',
        }),
      });
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.alignment.mode, 'strict_id');
      assert.equal(json.alignment.total, 3);
      assert.equal(json.alignment.matched, 1);
      assert.deepEqual(json.alignment.unmatchedIds, ['b_2', 'b_3']);
      assert.deepEqual(json.alignment.duplicateIds, ['b_1']);
      assert.equal(json.alignment.invalidCount, 2);
      assert.deepEqual(json.translations, [{ id: 'b_1', text: '你好', note: '' }]);
      assert.equal(chatCalls, 1);
    });
  } finally {
    app.closeAllConnections?.();
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('/api/ocr-collage：接收 boxOrders 并按自定义编号映射，不串框', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ot-collage-api-'));
  const app = createAppServer({ projectsDir: dir });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.address().port}`;
  const htmlTable = '<table><tr><td> [#5] </td><td> [#8] </td><td> [#9] </td></tr>'
    + '<tr><td>子供を保護した</td><td>不安で眠れない？</td><td>…わかった。</td></tr></table>';
  let ocrCalls = 0;
  try {
    await withMockUpstream((req, res) => {
      if (req.url === '/v1/tools/ocr') {
        ocrCalls++;
        req.resume();
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            id: 'ocr-test',
            pages: [{ text: htmlTable, finish_reason: 'stop' }],
            page_count: 1,
            usage: {},
          }));
        });
        return;
      }
      res.writeHead(404);
      res.end('{}');
    }, async (mockBase) => {
      const res = await fetch(`${base}/api/ocr-collage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-deepseek-key': 'sk-test' },
        body: JSON.stringify({
          collageDataUrl: `data:image/png;base64,${TINY_PNG_B64}`,
          boxIds: ['id-a', 'id-b', 'id-c'],
          boxOrders: [5, 8, 9],
          baseUrl: mockBase,
        }),
      });
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.deepEqual(json.items, [
        { id: 'id-a', order: 5, text: '子供を保護した' },
        { id: 'id-b', order: 8, text: '不安で眠れない？' },
        { id: 'id-c', order: 9, text: '…わかった。' },
      ]);
      assert.equal(ocrCalls, 1);
    });
  } finally {
    app.closeAllConnections?.();
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
