import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPairingManager, renderQrSvg } from '../src/pairing.js';
import { createLanGateway } from '../src/lan-gateway.js';
import { createAppServer } from '../src/server.js';

const nodeInfo = {
  id: 'test-device-1',
  ip: '192.168.1.50',
  port: 8765,
  token: 'ABC234',
  device: 'Pixel Test',
  version: '0.2.0',
  caps: ['health'],
};

const listen = (srv, port, host = '127.0.0.1') =>
  new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(port, host, () => resolve(srv.address().port));
  });
const close = (srv) => new Promise((resolve) => srv.close(resolve));

test('renderQrSvg：生成合法 SVG 且同输入可复现', () => {
  const payload = JSON.stringify({ v: 1, t: 'ot-pair', ips: ['192.168.1.2'], port: 3211, secret: 'a'.repeat(32), name: 'PC' });
  const svg1 = renderQrSvg(payload);
  const svg2 = renderQrSvg(payload);
  assert.ok(svg1.startsWith('<svg'));
  assert.ok(svg1.includes('<path d="M'));
  assert.ok(svg1.includes('fill="#ffffff"'));
  assert.equal(svg1, svg2);
});

test('配对：正确 secret 注册节点并下发 lanToken；错误 secret 拒绝；listNodes 不泄露 lanToken', () => {
  const mgr = createPairingManager({ now: () => 1000 });
  const offer = mgr.createOffer({ port: 3211, serverName: 'TEST-PC' });

  assert.throws(() => mgr.claim('deadbeef', nodeInfo), /不匹配/);

  const ok = mgr.claim(offer.secret, nodeInfo);
  assert.equal(ok.ok, true);
  assert.equal(ok.serverName, 'TEST-PC');
  assert.match(ok.lanToken, /^[0-9a-f]{32}$/);

  const nodes = mgr.listNodes();
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].device, 'Pixel Test');
  assert.equal(nodes[0].token, 'ABC234');
  assert.equal(nodes[0].lanToken, undefined, 'listNodes 不得泄露 lanToken');

  assert.ok(mgr.nodeByLanToken(ok.lanToken));
  assert.equal(mgr.nodeByLanToken('nope'), null);
  assert.equal(mgr.currentOffer().secret, offer.secret, 'currentOffer 供网关/测试取当前邀请');
});

test('配对：邀请过期后 claim 拒绝；新邀请作废旧 secret；非 IPv4 地址拒绝', () => {
  let clock = 1000;
  const mgr = createPairingManager({ now: () => clock, ttlMs: 600_000 });
  const o1 = mgr.createOffer({ port: 3211 });
  assert.equal(mgr.claim(o1.secret, nodeInfo).ok, true);

  clock += 601_000;
  assert.throws(() => mgr.claim(o1.secret, nodeInfo), /过期/);

  const o2 = mgr.createOffer({ port: 3211 });
  assert.throws(() => mgr.claim(o1.secret, nodeInfo), /过期|不匹配/);
  assert.equal(mgr.claim(o2.secret, nodeInfo).ok, true);

  assert.throws(() => mgr.claim(o2.secret, { ...nodeInfo, ip: 'not-an-ip' }), /IPv4/);
});

test('注册表持久化：重启（新实例同文件）后节点仍在，removeNode 后消失', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ot-pair-'));
  const dataFile = join(dir, 'pairing-nodes.json');
  const mgr1 = createPairingManager({ dataFile });
  const offer = mgr1.createOffer({ port: 3211 });
  const claimed = mgr1.claim(offer.secret, nodeInfo);

  const mgr2 = createPairingManager({ dataFile });
  const nodes = mgr2.listNodes();
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].id, 'test-device-1');
  assert.ok(mgr2.nodeByLanToken(claimed.lanToken), 'lanToken 应随持久化保留');

  assert.equal(mgr2.removeNode('test-device-1'), true);
  const mgr3 = createPairingManager({ dataFile });
  assert.equal(mgr3.listNodes().length, 0);
  await rm(dir, { recursive: true, force: true });
});

test('局域网网关：claim 注册 → 无令牌 401 → 令牌拉清单/下载模型字节一致/路径穿越 404', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ot-lan-'));
  const modelsDir = join(dir, 'models');
  await mkdir(modelsDir);
  const modelBytes = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251));
  await writeFile(join(modelsDir, 'ctd-test.onnx'), modelBytes);
  const manifest = [{
    name: 'ctd-test.onnx',
    size: modelBytes.length,
    sha256: createHash('sha256').update(modelBytes).digest('hex'),
    url: 'models/ctd-test.onnx',
  }];

  const mgr = createPairingManager({});
  const offer = mgr.createOffer({ port: 0 });
  const gateway = createLanGateway({
    manager: mgr,
    modelsDir,
    manifestLoader: async () => manifest,
  });
  const port = await listen(gateway, 0);
  const base = `http://127.0.0.1:${port}`;

  try {
    const noAuth = await fetch(`${base}/models/manifest`);
    assert.equal(noAuth.status, 401);

    const badClaim = await fetch(`${base}/pair/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: 'wrong', node: nodeInfo }),
    });
    assert.equal(badClaim.status, 400);

    const okClaim = await fetch(`${base}/pair/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: offer.secret, node: nodeInfo }),
    });
    assert.equal(okClaim.status, 200);
    const { lanToken } = await okClaim.json();
    assert.match(lanToken, /^[0-9a-f]{32}$/);

    const mf = await fetch(`${base}/models/manifest`, { headers: { 'X-LAN-Token': lanToken } });
    assert.equal(mf.status, 200);
    assert.deepEqual((await mf.json()).models, manifest);

    const dl = await fetch(`${base}/models/ctd-test.onnx`, { headers: { 'X-LAN-Token': lanToken } });
    assert.equal(dl.status, 200);
    const bytes = Buffer.from(await dl.arrayBuffer());
    assert.equal(bytes.equals(modelBytes), true);
    assert.equal(dl.headers.get('x-sha256'), manifest[0].sha256);

    const trav = await fetch(`${base}/models/..%2Fsecret.json`, { headers: { 'X-LAN-Token': lanToken } });
    assert.equal(trav.status, 404, '路径穿越必须被白名单挡住');
  } finally {
    await close(gateway);
    await rm(dir, { recursive: true, force: true });
  }
});

test('主服务集成：offer 路由出二维码；经网关 claim 假节点后 /api/nodes 在线状态正确', async () => {
  process.env.OT_LAN_PORT = '33211';
  const projDir = await mkdtemp(join(tmpdir(), 'ot-app-'));

  // 假手机节点：一个会应答 /health 的 HTTP 服务（模拟手机 App 的 8765）
  const fakeNode = createHttpServer((req, res) => {
    if (req.url === '/health') {
      const body = JSON.stringify({
        ok: true, platform: 'android', machine: 'arm64-v8a',
        models: { ctd: true, lama: false }, authRequired: true, authOk: true,
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(body);
      return;
    }
    res.writeHead(404).end();
  });
  const fakePort = await listen(fakeNode, 0);

  // 注入独立管理器：测试拿到 currentOffer().secret 走完整扫码链路
  const mgr = createPairingManager({ dataFile: join(projDir, 'pairing-nodes.json') });
  const appServer = createAppServer({ projectsDir: projDir, pairingManager: mgr });
  const appPort = await listen(appServer, 0);
  const appBase = `http://127.0.0.1:${appPort}`;

  try {
    const offerRes = await fetch(`${appBase}/api/pair/offer`);
    assert.equal(offerRes.status, 200);
    const offer = await offerRes.json();
    assert.ok(offer.qrSvg.startsWith('<svg'));
    assert.equal(offer.port >= 33211 && offer.port < 33221, true);
    assert.equal(typeof offer.serverName, 'string');

    const secret = mgr.currentOffer().secret;
    const claimBody = (node) => JSON.stringify({ secret, node });
    const jsonHeaders = { 'Content-Type': 'application/json' };

    const okClaim = await fetch(`http://127.0.0.1:${offer.port}/pair/claim`, {
      method: 'POST', headers: jsonHeaders,
      body: claimBody({ ...nodeInfo, ip: '127.0.0.1', port: fakePort }),
    });
    assert.equal(okClaim.status, 200);

    const deadClaim = await fetch(`http://127.0.0.1:${offer.port}/pair/claim`, {
      method: 'POST', headers: jsonHeaders,
      body: claimBody({ id: 'dead-node', ip: '127.0.0.1', port: 1, device: 'Dead', caps: [] }),
    });
    assert.equal(deadClaim.status, 200);

    const { nodes } = await (await fetch(`${appBase}/api/nodes`)).json();
    assert.equal(nodes.length, 2);
    const live = nodes.find((n) => n.id === 'test-device-1');
    const dead = nodes.find((n) => n.id === 'dead-node');
    assert.equal(live.online, true);
    assert.equal(live.models.ctd, true, '探活应合并 /health 的 models 字段');
    assert.equal(live.authOk, true);
    assert.equal(dead.online, false);

    const delRes = await fetch(`${appBase}/api/nodes/dead-node`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    const after = await (await fetch(`${appBase}/api/nodes`)).json();
    assert.equal(after.nodes.length, 1);
  } finally {
    await appServer.closePhoneGateway();
    await close(appServer);
    await close(fakeNode);
    await rm(projDir, { recursive: true, force: true });
    delete process.env.OT_LAN_PORT;
  }
});
