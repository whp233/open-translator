import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');
const exists = (rel) => existsSync(join(root, rel));

// 手机主机（feat/phone-host）契约锁：这些文件/字段是 PC 浏览器连手机 3210 时的前后端约定。
// 不跑 Android 构建（本机无 SDK），只锁静态契约面，防止后续改动悄悄漂移。

test('手机主机核心文件齐备', () => {
  for (const rel of [
    'mobile-node/app/src/main/java/com/whp233/opentranslator/node/HostServer.kt',
    'mobile-node/app/src/main/java/com/whp233/opentranslator/node/PhoneProjectStore.kt',
    'mobile-node/app/src/main/java/com/whp233/opentranslator/node/PhoneDeepSeekClient.kt',
    'mobile-node/build-local-signed.ps1',
  ]) {
    assert.equal(exists(rel), true, `缺少文件: ${rel}`);
  }
});

test('HostServer 路由与 PC server.js 对照齐全', () => {
  const host = read('mobile-node/app/src/main/java/com/whp233/opentranslator/node/HostServer.kt');
  const routes = [
    '/api/health',
    '/api/projects',
    '/api/ocr',
    '/api/ocr-collage',
    '/api/ocr-bubbles',
    '/api/translate',
    '/api/extract-glossary',
    '/api/models',
    '/api/worker/health',
    '/api/worker/detect',
    '/api/worker/inpaint',
  ];
  for (const r of routes) {
    assert.ok(host.includes(r), `HostServer 缺路由: ${r}`);
  }
  // 工程面关键动作
  for (const needle of ['pages/order', '/reset', 'files/(raw|auto|paint|mask)']) {
    assert.ok(host.includes(needle), `HostServer 缺工程路由片段: ${needle}`);
  }
  // 本地推理直连与响应字段（前端展示依赖）
  assert.ok(host.includes('servedBy'), 'detect/inpaint 应回 servedBy');
  assert.ok(host.includes('computeMs'), 'detect/inpaint 应回 computeMs');
  assert.ok(host.includes('phone-host'), '应回 host=phone-host');
});

test('PhoneProjectStore 与 PC project-store 同契约（同目录结构）', () => {
  const store = read('mobile-node/app/src/main/java/com/whp233/opentranslator/node/PhoneProjectStore.kt');
  for (const needle of ['project.json', '"raw"', '"auto"', '"paint"', '"mask"', '.trash']) {
    assert.ok(store.includes(needle), `PhoneProjectStore 缺契约片段: ${needle}`);
  }
  // 原子写：临时文件 + rename
  assert.ok(store.includes('renameTo'), 'project.json 应原子替换');
});

test('PhoneDeepSeekClient 覆盖 OCR/翻译/术语/模型且不落 key', () => {
  const client = read('mobile-node/app/src/main/java/com/whp233/opentranslator/node/PhoneDeepSeekClient.kt');
  for (const needle of ['/v1/tools/ocr', '/chat/completions', '/models', 'Authorization']) {
    assert.ok(client.includes(needle), `PhoneDeepSeekClient 缺片段: ${needle}`);
  }
  // 不得把 key 写盘或打日志（只允许从请求头/Keystore 注入后内存使用）
  assert.ok(!/File\([^)]*key/i.test(client), '客户端不得把 key 落盘');
  assert.ok(!client.includes('Log.'), '客户端不得打印日志（可能带 key）');
});

test('前端同源默认：3210 端口下切到同主机 8765', () => {
  const state = read('web/js/state.js');
  assert.ok(state.includes('sameHostWorkerUrl'), 'state.js 缺 sameHostWorkerUrl');
  assert.ok(state.includes("window.location?.port === '3210'"), 'state.js 缺 3210 判别');
  assert.ok(state.includes(':8765'), 'state.js 缺同主机 8765 构造');
});

test('APK assets 由根 web/ 打包（单真源）', () => {
  const gradle = read('mobile-node/app/build.gradle.kts');
  assert.ok(gradle.includes('assets.srcDirs'), 'build.gradle.kts 应引用根 web/ 作 assets');
  assert.ok(gradle.includes('../../web'), 'assets 应指向仓库根 web/');
  // 签名四件套缺一即停（防本地误编异签名包）
  assert.ok(gradle.includes('GradleException'), '四件套不齐应直接停构建');
  assert.ok(gradle.includes('KEY_ALIAS'), '签名说明应含 KEY_ALIAS');
});

test('本地同签构建脚本存在且失败即停', () => {
  const script = read('mobile-node/build-local-signed.ps1');
  assert.ok(script.includes('ANDROID_KEYSTORE_PATH'), '脚本应检查签名四件套');
  assert.ok(script.includes('KEY_STORE_PASSWORD'), '脚本应检查签名密码');
  assert.ok(script.includes('platforms'), '脚本应检查 SDK 平台');
  assert.ok(script.includes('assembleDebug') || script.includes('assembleRelease'), '脚本应调用 assemble 任务');
});
