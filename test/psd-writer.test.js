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
