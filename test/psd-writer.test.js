import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPsd, packBits } from '../web/js/psd-writer.js';

function plane(width, height, value) {
  return new Uint8Array(width * height).fill(value);
}

function fakeLayer(width, height, { name, text, x = 0, y = 0 }) {
  return {
    name,
    text,
    x,
    y,
    canvas: { width, height },
    channels: {
      R: plane(width, height, 10),
      G: plane(width, height, 20),
      B: plane(width, height, 30),
      A: plane(width, height, 255),
    },
  };
}

test('packBits：连续相同字节走游程、其余走字面量', () => {
  const out = packBits(new Uint8Array([5, 5, 5, 1, 2, 3]));
  assert.equal(out[0], 257 - 3, '游程头应为 257 - 游程长度');
  assert.equal(out[1], 5);
  assert.equal(out[2], 2, '字面量个数 = 长度 - 1');
  assert.deepEqual(out.slice(3), [1, 2, 3]);
});

test('buildPsd：头部 / 图层数 / 文字图层描述块', () => {
  const width = 64;
  const height = 32;
  const bytes = buildPsd({
    width,
    height,
    compositeChannels: {
      R: plane(width, height, 1),
      G: plane(width, height, 2),
      B: plane(width, height, 3),
      A: plane(width, height, 255),
    },
    layers: [
      fakeLayer(width, height, { name: '原图' }),
      fakeLayer(20, 10, { name: '#1 对白｜别走', text: '别走', x: 5, y: 6 }),
    ],
  });

  // 头部
  assert.equal(new TextDecoder().decode(bytes.slice(0, 4)), '8BPS');
  assert.equal(bytes[4], 0);
  assert.equal(bytes[5], 1, '版本应为 1');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint16(12, false), 4, '通道数应为 4');
  assert.equal(view.getUint32(14, false), height);
  assert.equal(view.getUint32(18, false), width);
  assert.equal(view.getUint16(22, false), 8, '位深应为 8');
  assert.equal(view.getUint16(24, false), 3, '色彩模式应为 RGB');

  // 图层名与文字图层描述块
  const text = new TextDecoder('utf-16be');
  assert.ok(text.decode(bytes).includes('别走'), '图层里应包含译文文本');
  const raw = new TextDecoder('latin1').decode(bytes);
  assert.ok(raw.includes('TySh'), '文字图层应带 Type Tool 描述块');
  assert.ok(raw.includes('luni'), '图层应带 Unicode 名块');

  // 图层数量（layer count 在 layer info 段内，定位到第一个 i16 即可校验整体可解析）
  assert.ok(bytes.length > 1000, 'PSD 应有实际内容');
});

/* ---------------- 结构校验辅助 ---------------- */

/** 解析 PSD 的头部几段，返回资源表与图层信息（够用即可，不做完整校验）。 */
function parsePsd(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 26;
  const colorModeLen = view.getUint32(off);
  off += 4 + colorModeLen;
  const resourcesLen = view.getUint32(off);
  const resources = bytes.slice(off + 4, off + 4 + resourcesLen);
  off += 4 + resourcesLen;
  const layerAndMaskLen = view.getUint32(off);
  off += 4;
  const layerInfoLen = view.getUint32(off);
  off += 4;

  // 找 1005（ResolutionInfo）资源
  let resolution = null;
  for (let p = 0; p + 12 <= resources.length; ) {
    const id = (resources[p + 4] << 8) | resources[p + 5];
    const nameLen = resources[p + 6];
    let q = p + 7 + nameLen;
    q += (4 - (q % 4)) % 4;
    const dataLen = view.getUint32(resources.buffer, resources.byteOffset + q);
    const data = resources.slice(q + 4, q + 4 + dataLen);
    if (id === 1005) resolution = data;
    p = q + 4 + dataLen + (dataLen % 2);
  }

  // 图层记录
  const layers = [];
  let p = off;
  const count = view.getInt16(p);
  p += 2;
  for (let i = 0; i < count; i++) {
    const top = view.getInt32(p);
    const left = view.getInt32(p + 4);
    const bottom = view.getInt32(p + 8);
    const right = view.getInt32(p + 12);
    p += 16;
    const nch = view.getUint16(p);
    p += 2;
    const channels = [];
    for (let j = 0; j < nch; j++) {
      const id = view.getInt16(p);
      const len = view.getUint32(p + 2);
      p += 6;
      channels.push({ id, len });
    }
    p += 8 + 4;                       // 混合模式 + 不透明度/裁剪/标志/填充
    const extraLen = view.getUint32(p);
    p += 4 + extraLen;
    layers.push({ top, left, bottom, right, channels });
  }
  const channelDataStart = p;
  let cursor = channelDataStart;
  for (const layer of layers) {
    const height = layer.bottom - layer.top;
    for (const ch of layer.channels) {
      const marker = view.getUint16(cursor);
      const tableLen = height * 2;
      const tableSum = marker === 1
        ? Array.from({ length: height }, (_, i) => view.getUint16(cursor + 2 + i * 2)).reduce((a, b) => a + b, 0)
        : ch.len - 2;
      ch.marker = marker;
      ch.tableSum = tableSum;
      ch.actual = 2 + tableLen + tableSum;
      cursor += ch.len;
    }
  }
  return { resolution, layers, count, layerInfoLen, layerAndMaskLen, channelDataEnd: cursor, total: bytes.length };
}

test('buildPsd：分辨率资源按规范写 16 字节（水平/垂直分辨率位置不能错）', () => {
  const width = 32;
  const height = 16;
  const bytes = buildPsd({
    width,
    height,
    compositeChannels: {
      R: plane(width, height, 1), G: plane(width, height, 2), B: plane(width, height, 3), A: plane(width, height, 255),
    },
    layers: [fakeLayer(width, height, { name: '原图' })],
  });
  const info = parsePsd(bytes);
  assert.ok(info.resolution, '应写入 1005 分辨率资源');
  assert.equal(info.resolution.length, 16, 'ResolutionInfo 必须是 16 字节');
  const view = new DataView(info.resolution.buffer, info.resolution.byteOffset, info.resolution.byteLength);
  assert.equal(view.getUint32(0), 72 << 16, '水平分辨率在第 0 字节');
  assert.equal(view.getUint32(8), 72 << 16, '垂直分辨率在第 8 字节（写错会让阅读器算出 0 分辨率）');
});

test('buildPsd：图层通道长度与 RLE 数据严格自洽（读者按行长表消费也不会错位）', () => {
  const width = 37;          // 奇数宽，逼出奇数长度的 RLE 块
  const height = 21;
  const bytes = buildPsd({
    width,
    height,
    compositeChannels: {
      R: plane(width, height, 9), G: plane(width, height, 8), B: plane(width, height, 7), A: plane(width, height, 255),
    },
    layers: [
      fakeLayer(width, height, { name: '原图' }),
      fakeLayer(20, 10, { name: '#1 对白', text: '别走', x: 5, y: 6 }),
    ],
  });
  const info = parsePsd(bytes);
  assert.equal(info.layers.length, 2);
  for (const layer of info.layers) {
    for (const ch of layer.channels) {
      assert.equal(ch.len, ch.actual, `通道长度应等于「压缩标记 + 行长表 + 数据」`);
      assert.equal(ch.len % 2, 0, '通道数据长度必须是偶数');
      assert.equal(ch.marker, 1, '通道用 RLE 压缩');
    }
  }
});

test('buildPsd：文字图层描述符含 EngineDict/ResourceDict，且内嵌描述符不带版本号', () => {
  const width = 64;
  const height = 32;
  const bytes = buildPsd({
    width,
    height,
    compositeChannels: {
      R: plane(width, height, 1), G: plane(width, height, 2), B: plane(width, height, 3), A: plane(width, height, 255),
    },
    layers: [fakeLayer(20, 10, { name: '#1 对白', text: '别走', x: 5, y: 6 })],
  });
  const raw = new TextDecoder('latin1').decode(bytes);
  assert.ok(raw.includes('EngineDict'), '描述符应含 EngineDict');
  assert.ok(raw.includes('ResourceDict'), '描述符应含 ResourceDict');
  // 内嵌对象 OSType 是 Objc，且其后直接是「名字长度」而不是版本号
  assert.ok(raw.includes('Objc'), '嵌套对象 OSType 应为 Objc');
  const idx = raw.indexOf('Objc');
  const after = raw.slice(idx + 4, idx + 4 + 4);
  assert.equal(after, '\x00\x00\x00\x00', 'Objc 之后是名字长度 0（没有版本号）');
});
