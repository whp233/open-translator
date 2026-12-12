import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { networkInterfaces, hostname } from 'node:os';
import qrcode from './vendor/qrcode-generator.js';

/** 本机全部可用局域网 IPv4：排除回环、链路本地 169.254/16 与基准保留段 198.18/15（v2rayN 虚拟网卡会用后者） */
export function lanIpv4s() {
  const out = [];
  for (const addrs of Object.values(networkInterfaces())) {
    for (const addr of addrs || []) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (addr.address.startsWith('169.254.') || addr.address.startsWith('198.18.')) continue;
      out.push(addr.address);
    }
  }
  return out;
}

/**
 * 生成二维码 SVG（白底 + 4 模块静区，单 path 渲染，尺寸紧凑适合内嵌弹窗）。
 * 库在 typeNumber<1 时自动升型直到装下 payload；字节模式保证 JSON 原样编码。
 */
export function renderQrSvg(text, { margin = 4 } = {}) {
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
  const size = n + margin * 2;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" ` +
    `width="${size * 4}" height="${size * 4}" shape-rendering="crispEdges" role="img" aria-label="手机配对二维码">` +
    `<rect width="${size}" height="${size}" fill="#ffffff"/>` +
    `<path d="${d}" fill="#111111"/></svg>`
  );
}

function secretEquals(a, b) {
  const ha = Buffer.from(String(a ?? ''), 'utf8');
  const hb = Buffer.from(String(b ?? ''), 'utf8');
  if (ha.length !== hb.length || ha.length === 0) return false;
  return timingSafeEqual(ha, hb);
}

/**
 * 配对与节点注册表。
 * - 一次一个配对邀请（10 分钟有效），新邀请作废旧邀请；
 *   secret 走 timingSafeEqual 比对，防时序侧信道（局域网内属纵深防御）。
 * - 节点按手机持久 deviceId upsert；claim 成功即下发本会话 lanToken
 *   （手机后续拉模型清单/下载用，仅存在服务端内存与手机侧，不经前端）。
 * - 注册表持久化到 data/pairing-nodes.json，服务重启后节点仍在，
 *   离线判定交给 /api/nodes 的实时探活。
 */
export function createPairingManager({ dataFile, ttlMs = 10 * 60 * 1000, now = () => Date.now() } = {}) {
  let offer = null;
  const nodes = new Map();

  if (dataFile && existsSync(dataFile)) {
    try {
      const saved = JSON.parse(readFileSync(dataFile, 'utf8'));
      for (const n of saved.nodes || []) {
        if (n && n.id) nodes.set(String(n.id), n);
      }
    } catch {
      // 损坏文件按空注册表冷启，不阻断配对功能
    }
  }

  function persist() {
    if (!dataFile) return;
    try {
      mkdirSync(dirname(dataFile), { recursive: true });
      writeFileSync(dataFile, JSON.stringify({ nodes: [...nodes.values()] }, null, 2), 'utf8');
    } catch {
      // 持久化失败不阻断配对主流程
    }
  }

  function createOffer({ port, serverName = hostname() } = {}) {
    const ips = lanIpv4s();
    const secret = randomBytes(16).toString('hex');
    offer = { secret, ips, port: Number(port), serverName, createdAt: now(), expiresAt: now() + ttlMs };
    const qrPayload = JSON.stringify({ v: 1, t: 'ot-pair', ips, port: offer.port, secret, name: serverName });
    return { ...offer, qrPayload };
  }

  function offerValid() {
    return Boolean(offer && now() < offer.expiresAt);
  }

  /** 当前邀请（含 secret）。仅供调试/测试与网关内部校验，不进任何 HTTP 响应。 */
  function currentOffer() {
    return offer ? { ...offer } : null;
  }

  function claim(secret, nodeInfo = {}) {
    if (!offerValid()) throw new Error('配对邀请不存在或已过期，请在电脑端重新生成二维码');
    if (!secretEquals(secret, offer.secret)) throw new Error('配对码不匹配');
    const ip = String(nodeInfo.ip || '').trim();
    const port = Number(nodeInfo.port) || 8765;
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) throw new Error('节点地址格式不正确（需要 IPv4）');
    const id = String(nodeInfo.id || '').trim() || `node_${randomBytes(6).toString('hex')}`;
    const lanToken = randomBytes(16).toString('hex');
    const node = {
      id,
      ip,
      port,
      token: String(nodeInfo.token || '').trim(),
      device: String(nodeInfo.device || '未知设备').slice(0, 80),
      version: String(nodeInfo.version || '').slice(0, 24),
      caps: Array.isArray(nodeInfo.caps) ? nodeInfo.caps.map(String).slice(0, 10) : [],
      lanToken,
      pairedAt: now(),
    };
    nodes.set(id, node);
    persist();
    return { ok: true, id, serverName: offer.serverName, lanToken };
  }

  function nodeByLanToken(token) {
    const t = String(token || '').trim();
    if (!t) return null;
    for (const n of nodes.values()) {
      if (n.lanToken && secretEquals(t, n.lanToken)) return n;
    }
    return null;
  }

  function listNodes() {
    return [...nodes.values()].map(({ lanToken, ...rest }) => rest);
  }

  function removeNode(id) {
    const ok = nodes.delete(String(id));
    if (ok) persist();
    return ok;
  }

  return { createOffer, claim, nodeByLanToken, listNodes, removeNode, offerValid, currentOffer };
}
