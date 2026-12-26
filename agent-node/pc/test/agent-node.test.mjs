import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startFakeNode } from './fake-node.mjs';

const PC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(PC_DIR, 'agent-node.mjs');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-node-test-'));
const WORKSPACE = path.join(HOME, 'phone-workspace');
const PORT = 20000 + Math.floor(Math.random() * 20000);
const TOKEN = 'test-token-0123456789abcdef';
const env = { ...process.env, AGENT_NODE_HOME: HOME, AGENT_NODE_OFFLINE_MS: '1200' };
fs.writeFileSync(path.join(HOME, 'config.json'), JSON.stringify({ token: TOKEN, port: PORT, name: 'test-pc' }));

let broker = null;
let fake = null;

function runCli(args) {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { env, timeout: 60000 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout), stderr: String(stderr), err });
    });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitHealth() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch('http://127.0.0.1:' + PORT + '/v1/health'); if (r.ok) return; } catch { /* retry */ }
    await sleep(150);
  }
  throw new Error('broker did not start');
}
async function waitOnline(want = true) {
  for (let i = 0; i < 60; i++) {
    const r = await runCli(['status', '--json']);
    const d = JSON.parse(r.stdout);
    if (!!d.online === want) return d;
    await sleep(200);
  }
  throw new Error('node online state did not become ' + want);
}

test.before(async () => {
  broker = spawn(process.execPath, [CLI, '__serve'], { env, stdio: 'ignore' });
  await waitHealth();
});
test.after(async () => {
  if (fake) fake.stop();
  if (broker) broker.kill();
  await sleep(200);
  try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('配对 payload 含地址与令牌，终端二维码可渲染', async () => {
  const j = await runCli(['pair', '--json']);
  assert.equal(j.code, 0);
  const payload = JSON.parse(j.stdout);
  assert.equal(payload.t, 'agent-node');
  assert.equal(payload.port, PORT);
  assert.equal(payload.token, TOKEN);
  assert.ok(Array.isArray(payload.ips));
  const qr = await runCli(['pair']);
  assert.equal(qr.code, 0);
  assert.ok(qr.stdout.includes('Agent 节点'));
  assert.ok(qr.stdout.includes('\x1b[40m'));
});

test('没有手机时 status 显示离线，exec 退出码 3', async () => {
  const s = JSON.parse((await runCli(['status', '--json'])).stdout);
  assert.equal(s.online, false);
  const r = await runCli(['exec', 'echo hi', '--wait-phone', '0']);
  assert.equal(r.code, 3);
  assert.ok(r.stderr.includes('离线'));
});

test('手机上线：status / exec / exitCode / tool 全部跑通', async () => {
  fake = startFakeNode({ port: PORT, token: TOKEN, workspace: WORKSPACE });
  const s = await waitOnline(true);
  assert.equal(s.node.name, 'Fake Phone');
  assert.equal(s.node.battery, 88);

  const ok = await runCli(['exec', 'echo hello-phone']);
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(ok.stdout, 'hello-phone\n');

  const envl = JSON.parse((await runCli(['exec', 'echo json-ok', '--json'])).stdout);
  assert.equal(envl.ok, true);
  assert.equal(envl.tool, 'sh');
  assert.equal(envl.stdout, 'json-ok\n');
  assert.ok(envl.jobId);

  const bad = await runCli(['exec', 'exit 7']);
  assert.equal(bad.code, 7);

  const tool = await runCli(['tool', 'sysinfo', '--json']);
  assert.equal(tool.code, 0);
  const info = JSON.parse(JSON.parse(tool.stdout).stdout);
  assert.equal(info.device, 'Fake Phone');

  const js = await runCli(['tool', 'js', '--arg', 'code=print(1)', '--json']);
  assert.equal(js.code, 0);
  assert.ok(JSON.parse(js.stdout).stdout.includes('fake-js-ok'));
});

test('文件互传：push → 手机工作区；改文件 → pull 回到电脑', async () => {
  const src = path.join(HOME, 'local-input.txt');
  fs.writeFileSync(src, 'hello from pc ' + 'x'.repeat(1000));
  const pushed = await runCli(['push', src, 'input.txt']);
  assert.equal(pushed.code, 0, pushed.stderr);
  const onPhone = path.join(WORKSPACE, 'input.txt');
  assert.equal(fs.readFileSync(onPhone, 'utf8'), fs.readFileSync(src, 'utf8'));

  const phoneOut = path.join(WORKSPACE, 'result.txt');
  fs.writeFileSync(phoneOut, 'processed on phone');
  const dest = path.join(HOME, 'pulled.txt');
  const pulled = await runCli(['pull', 'result.txt', dest]);
  assert.equal(pulled.code, 0, pulled.stderr);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'processed on phone');

  const j = JSON.parse((await runCli(['pull', 'result.txt', dest, '--json'])).stdout);
  assert.equal(j.sha256, crypto.createHash('sha256').update('processed on phone').digest('hex'));
});

test('超时与取消：任务失败并回传，不卡死队列', async () => {
  const timed = await runCli(['exec', 'sleep 3', '--timeout', '1']);
  assert.equal(timed.code, 1);

  const running = runCli(['exec', 'sleep 20', '--timeout', '30']);
  await sleep(900);
  const list = JSON.parse((await runCli(['jobs', '--json', '--limit', '5'])).stdout);
  const job = list.jobs.find((x) => x.status === 'running');
  assert.ok(job, '应有一个运行中的任务');
  const c = await runCli(['cancel', job.id]);
  assert.equal(c.code, 0);
  const done = await running;
  assert.equal(done.code, 1);

  // 队列恢复：取消后还能继续执行
  const after = await runCli(['exec', 'echo recovered']);
  assert.equal(after.code, 0);
  assert.equal(after.stdout, 'recovered\n');
});

test('手机离线后 status 变离线，exec 返回 3', async () => {
  fake.stop();
  const s = await waitOnline(false);
  assert.equal(s.online, false);
  const r = await runCli(['exec', 'echo nope', '--wait-phone', '0']);
  assert.equal(r.code, 3);
});
