import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createPhonePairing, lanIpv4s, renderQrSvg } from '../src/phone-pairing.js';
import { createPairChannel } from '../src/phone-channel.js';
import { createModelLibrary, MODEL_SPECS } from '../src/phone-models.js';

test('lanIpv4s 返回可用地址并带 USB 兜底 127.0.0.1', () => {
  const ips = lanIpv4s();
  assert.ok(Array.isArray(ips) && ips.length >= 1);
  assert.ok(ips.includes('127.0.0.1'));
  assert.ok(ips.every((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip)));
  assert.ok(!ips.some((ip) => ip.startsWith('169.254.') || ip.startsWith('198.18.')));
});

test('renderQrSvg 输出带路径的 SVG 且内容随文本变化', () => {
  const a = renderQrSvg('{"v":1,"t":"ot-pair","secret":"aaaa"}');
  const b = renderQrSvg('{"v":1,"t":"ot-pair","secret":"bbbb"}');
  assert.match(a, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(a, /viewBox="0 0 \d+ \d+"/);
  assert.match(a, /<path d="M/);
  assert.match(a, /aria-label="手机配对二维码"/);
  assert.notEqual(a, b);
});

test('配对邀请：claim 后一次性失效、单节点覆盖并持久化', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ot-pair-'));
  const file = join(dir, 'phone-node.json');
  try {
    const pairing = createPhonePairing({ dataFile: file, ttlMs: 60000 });
    const offer = pairing.createOffer({ port: 8766, serverName: 'PC-TEST' });
    const payload = JSON.parse(offer.qrPayload);
    assert.equal(payload.v, 1);
    assert.equal(payload.t, 'ot-pair');
    assert.equal(payload.port, 8766);
    assert.equal(payload.name, 'PC-TEST');
    assert.equal(payload.secret.length, 32);
    assert.ok(Array.isArray(payload.ips) && payload.ips.includes('127.0.0.1'));

    assert.throws(() => pairing.claim('wrong-secret', { ip: '192.168.1.20', port: 8765, token: 'token-abc-123' }), /配对码不匹配/);
    assert.throws(() => pairing.claim(payload.secret, { ip: 'not-ip', port: 8765, token: 'token-abc-123' }), /地址格式不正确/);
    assert.throws(() => pairing.claim(payload.secret, { ip: '192.168.1.20', port: 0, token: 'token-abc-123' }), /端口不正确/);
    assert.throws(() => pairing.claim(payload.secret, { ip: '192.168.1.20', port: 8765, token: 'short' }), /令牌无效/);

    const node = pairing.claim(payload.secret, { id: 'phone1', ip: '192.168.1.20', port: 8765, token: 'token-abc-123', device: '骁龙测试机', version: '0.5.0', caps: ['detect', 'inpaint'] });
    assert.equal(node.id, 'phone1');
    assert.equal(node.ip, '192.168.1.20');
    assert.equal(node.port, 8765);
    assert.deepEqual(node.caps, ['detect', 'inpaint']);
    assert.equal(pairing.offerValid(), false, 'claim 后旧邀请应失效');
    assert.throws(() => pairing.claim(payload.secret, { ip: '192.168.1.20', port: 8765, token: 'token-abc-123' }), /过期|不存在/);

    const saved = JSON.parse(await (await import('node:fs/promises')).readFile(file, 'utf8'));
    assert.equal(saved.node.id, 'phone1');

    const reloaded = createPhonePairing({ dataFile: file });
    assert.equal(reloaded.getNode().ip, '192.168.1.20');

    // 重新配对覆盖旧节点
    await new Promise((r) => setTimeout(r, 5));
    const offer2 = reloaded.createOffer({ port: 8766 });
    const node2 = reloaded.claim(JSON.parse(offer2.qrPayload).secret, { id: 'phone2', ip: '192.168.1.21', port: 8766, token: 'token-def-456' });
    assert.equal(node2.id, 'phone2');
    assert.equal(reloaded.getNode().id, 'phone2');

    reloaded.forget();
    assert.equal(reloaded.getNode(), null);
    await assert.rejects(stat(file));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('配对邀请过期后不可认领', () => {
  let clock = 1000;
  const pairing = createPhonePairing({ ttlMs: 1000, now: () => clock });
  const offer = pairing.createOffer({ port: 8766 });
  clock += 1001;
  assert.equal(pairing.offerValid(), false);
  assert.throws(() => pairing.claim(JSON.parse(offer.qrPayload).secret, { ip: '192.168.1.20', port: 8765, token: 'token-abc-123' }), /过期/);
});

test('模型库：清单 sha256、未知模型拒绝、缺失可下载并校验', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ot-models-'));
  try {
    const ctd = Buffer.from('CTD-FAKE-MODEL-DATA');
    const lama = Buffer.from('LAMA-FAKE-MODEL-DATA-LONGER');
    const manifest0 = await createModelLibrary({ modelsDir: dir }).manifest();
    assert.equal(manifest0.length, MODEL_SPECS.length);
    assert.ok(manifest0.every((m) => m.exists === false && m.sha256 === null));

    const lib = createModelLibrary({ modelsDir: dir });
    await writeFile(join(dir, MODEL_SPECS[0].name), ctd);
    await writeFile(join(dir, MODEL_SPECS[1].name), lama);
    const manifest = await lib.manifest();
    assert.equal(manifest[0].sha256, createHash('sha256').update(ctd).digest('hex'));
    assert.equal(manifest[1].sha256, createHash('sha256').update(lama).digest('hex'));
    assert.equal(lib.resolve(MODEL_SPECS[0].name).exists, true);
    assert.equal(lib.resolve('../secret.txt'), null);
    assert.equal(lib.resolve('nope.onnx'), null);

    // 缺失模型 + 注入 fetchImpl：验证流式下载、重命名与 sha256
    const dir2 = await mkdtemp(join(tmpdir(), 'ot-models2-'));
    try {
      const payload = Buffer.alloc(4096, 7);
      const lib2 = createModelLibrary({
        modelsDir: dir2,
        fetchImpl: async () => new Response(payload, { status: 200, headers: { 'content-length': String(payload.length) } }),
      });
      await lib2.ensure([MODEL_SPECS[0].name]);
      let entry;
      for (let i = 0; i < 40; i++) {
        entry = (await lib2.manifest()).find((m) => m.name === MODEL_SPECS[0].name);
        if (entry.exists) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.equal(entry.exists, true);
      assert.equal(entry.size, payload.length);
      assert.equal(entry.sha256, createHash('sha256').update(payload).digest('hex'));
    } finally {
      await rm(dir2, { recursive: true, force: true });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('配对通道：claim → 模型清单/下载 → done 关闭（鉴权与一次性）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ot-channel-'));
  const modelsDir = join(dir, 'models');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(modelsDir, { recursive: true });
  const ctdBytes = Buffer.from('CTD-PAYLOAD-');
  const lamaBytes = Buffer.from('LAMA-PAYLOAD-1234567890');
  await writeFile(join(modelsDir, MODEL_SPECS[0].name), ctdBytes);
  await writeFile(join(modelsDir, MODEL_SPECS[1].name), lamaBytes);

  const pairing = createPhonePairing({ dataFile: join(dir, 'phone-node.json'), ttlMs: 60000 });
  const models = createModelLibrary({ modelsDir });
  let closedReason = '';
  const channel = createPairChannel({ pairing, models, preferredPort: 0, onClosed: (r) => { closedReason = r; } });
  try {
    const port = await channel.start();
    assert.ok(port > 0);
    const offer = pairing.createOffer({ port });
    const base = `http://127.0.0.1:${port}`;

    const health = await fetch(base + '/pair/health').then((r) => r.json());
    assert.equal(health.ok, true);

    const bad = await fetch(base + '/pair/claim', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ secret: 'bad', node: {} }) });
    assert.equal(bad.status, 403);
    const noAuth = await fetch(base + '/models/manifest');
    assert.equal(noAuth.status, 401);

    const claimRes = await fetch(base + '/pair/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: JSON.parse(offer.qrPayload).secret, node: { id: 'phone1', ip: '192.168.1.20', port: 8765, token: 'token-abc-123', device: '测试机', version: '0.5.0', caps: ['detect', 'inpaint'] } }),
    });
    assert.equal(claimRes.status, 200);
    const claim = await claimRes.json();
    assert.equal(claim.ok, true);
    assert.ok(claim.modelToken && claim.modelToken.length >= 16);
    assert.equal(claim.models.length, MODEL_SPECS.length);
    assert.equal(claim.models[0].sha256, createHash('sha256').update(ctdBytes).digest('hex'));
    assert.equal(pairing.getNode().ip, '192.168.1.20');

    // 重复 claim 被拒（邀请已一次性失效）
    const again = await fetch(base + '/pair/claim', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ secret: JSON.parse(offer.qrPayload).secret, node: { ip: '192.168.1.21', port: 8765, token: 'token-abc-123' } }) });
    assert.equal(again.status, 403);

    const manifest = await fetch(base + '/models/manifest', { headers: { 'x-model-token': claim.modelToken } });
    assert.equal(manifest.status, 200);
    assert.equal((await manifest.json()).models.length, MODEL_SPECS.length);

    const download = await fetch(base + `/models/${MODEL_SPECS[0].name}`, { headers: { 'x-model-token': claim.modelToken } });
    assert.equal(download.status, 200);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), ctdBytes);

    const missing = await fetch(base + '/models/unknown.onnx', { headers: { 'x-model-token': claim.modelToken } });
    assert.equal(missing.status, 404);

    const done = await fetch(base + '/pair/done', { method: 'POST', headers: { 'x-model-token': claim.modelToken } });
    assert.equal(done.status, 200);
    await Promise.race([
      channel.waitForClose(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('通道未在完成后关闭')), 3000)),
    ]);
    assert.equal(closedReason, 'done');
    assert.equal(channel.info().active, false);
    await assert.rejects(fetch(base + '/pair/health'));
  } finally {
    await channel.close('test-end');
    await rm(dir, { recursive: true, force: true });
  }
});
