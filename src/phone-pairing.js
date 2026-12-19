import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { networkInterfaces, hostname } from 'node:os';
import qrcode from './vendor/qrcode-generator.js';

/** 本机可用局域网 IPv4（排除回环、链路本地 169.254/16 与基准保留段 198.18/15） */
export function lanIpv4s() {
  const out = [];
  for (const addrs of Object.values(networkInterfaces())) {
    for (const addr of addrs || []) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (addr.address.startsWith('169.254.') || addr.address.startsWith('198.18.')) continue;
      out.push(addr.address);
    }
  }
  // USB 调试兜底：adb reverse tcp:8766 tcp:8766 时手机访问 127.0.0.1 也能到电脑
  if (!out.includes('127.0.0.1')) out.push('127.0.0.1');
  return out;
}

/** 生成二维码 SVG（白底 + 4 模块静区，单 path 渲染；输出尺寸固定便于弹窗内缩放） */
export function renderQrSvg(text, { margin = 4, size = 240 } = {}) {
  const qr = qrcode(0, 'M');
  qr.addData(String(text), 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  let d = '';
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      if (qr.isDark(row, col)) d += `M${col + margin} ${row + margin}h1v1h-1z`;
    }
  }
  const total = n + margin * 2;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${size}" height="${size}" shape-rendering="crispEdges" role="img" aria-label="手机配对二维码">` +
    `<rect width="${total}" height="${total}" fill="#ffffff"/><path d="${d}" fill="#111111"/></svg>`
  );
}

function secretEquals(a, b) {
  const ha = Buffer.from(String(a ?? ''), 'utf8');
  const hb = Buffer.from(String(b ?? ''), 'utf8');
  if (ha.length !== hb.length || ha.length === 0) return false;
  return timingSafeEqual(ha, hb);
}

/**
 * 手机节点配对（单节点）：一次一个配对邀请（默认 10 分钟有效、claim 一次即失效），
 * 配对成功后保存唯一一台手机节点（地址/端口/令牌/设备信息），重新配对即覆盖旧节点。
 * 不做多节点调度/故障转移；仅给浏览器直连与 Node 代理提供目标地址。
 */
export function createPhonePairing({ dataFile = '', ttlMs = 10 * 60 * 1000, now = () => Date.now() } = {}) {
  let offer = null;
  let node = null;

  if (dataFile && existsSync(dataFile)) {
    try {
      const saved = JSON.parse(readFileSync(dataFile, 'utf8'));
      if (saved?.node?.ip) node = saved.node;
    } catch {
      // 损坏文件按未配对处理，不阻断启动
    }
  }

  function persist() {
    if (!dataFile) return;
    try {
      if (!node) {
        if (existsSync(dataFile)) unlinkSync(dataFile);
        return;
      }
      mkdirSync(dirname(dataFile), { recursive: true });
      const tmp = dataFile + '.tmp';
      writeFileSync(tmp, JSON.stringify({ node }, null, 2), 'utf8');
      renameSync(tmp, dataFile);
    } catch {
      // 持久化失败不阻断配对主流程（内存状态仍有效）
    }
  }

  function createOffer({ port, serverName = hostname() } = {}) {
    const ips = lanIpv4s();
    const secret = randomBytes(16).toString('hex');
    offer = { secret, ips, port: Number(port), serverName, createdAt: now(), expiresAt: now() + ttlMs };
    const qrPayload = JSON.stringify({ v: 1, t: 'ot-pair', ips, port: offer.port, secret, name: serverName });
    return { ips, port: offer.port, serverName, createdAt: offer.createdAt, expiresAt: offer.expiresAt, qrPayload };
  }

  function offerValid() {
    return Boolean(offer && now() < offer.expiresAt);
  }

  function currentOffer() {
    return offer ? { ...offer } : null;
  }

  function cancelOffer() {
    offer = null;
  }

  function claim(secret, info = {}) {
    if (!offerValid()) throw new Error('配对邀请不存在或已过期，请在电脑端重新生成二维码');
    if (!secretEquals(secret, offer.secret)) throw new Error('配对码不匹配');
    const ip = String(info.ip || '').trim();
    const port = Number(info.port) || 0;
    const token = String(info.token || '').trim();
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) throw new Error('手机地址格式不正确（需要 IPv4）');
    if (port < 1 || port > 65535) throw new Error('手机端口不正确');
    if (token.length < 8) throw new Error('节点令牌无效（至少 8 位）');
    const id = String(info.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '') || `phone_${randomBytes(6).toString('hex')}`;
    node = {
      id,
      ip,
      port,
      token,
      device: String(info.device || '手机').slice(0, 80),
      version: String(info.version || '').slice(0, 24),
      caps: Array.isArray(info.caps) ? info.caps.map(String).slice(0, 10) : [],
      pairedAt: now(),
    };
    offer = null; // 一次性：claim 成功后旧二维码立即失效
    persist();
    return { ...node };
  }

  function getNode() {
    return node ? { ...node } : null;
  }

  function forget() {
    node = null;
    offer = null;
    persist();
  }

  return { createOffer, claim, offerValid, currentOffer, cancelOffer, getNode, forget, ttlMs };
}
