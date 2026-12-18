import { inflateSync } from 'node:zlib';

/**
 * 零依赖 PNG 解码器：支持 8-bit 灰度/RGB/灰度Alpha/RGBA/调色板，非隔行。
 * 返回 { width, height, rgba: Uint8Array }（RGBA 4 通道）。
 */
export function decodePng(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== SIG[i]) throw new Error('不是有效的 PNG 文件');
  }
  let pos = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  let palette = null;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  if (bitDepth !== 8) throw new Error('仅支持 8-bit PNG，当前 bitDepth=' + bitDepth);
  if (interlace !== 0) throw new Error('不支持隔行 PNG');
  const channelsMap = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const channels = channelsMap[colorType];
  if (!channels) throw new Error('不支持的 PNG colorType=' + colorType);

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = new Uint8Array(height * stride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  let off = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[off++];
    const rowStart = y * stride;
    const prevStart = (y - 1) * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[off++];
      const left = i >= channels ? pixels[rowStart + i - channels] : 0;
      const up = y > 0 ? pixels[prevStart + i] : 0;
      const upLeft = y > 0 && i >= channels ? pixels[prevStart + i - channels] : 0;
      let val;
      switch (filter) {
        case 0: val = x; break;
        case 1: val = x + left; break;
        case 2: val = x + up; break;
        case 3: val = x + ((left + up) >> 1); break;
        case 4: val = x + paeth(left, up, upLeft); break;
        default: throw new Error('未知 PNG filter=' + filter);
      }
      pixels[rowStart + i] = val & 0xff;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, p = 0; i < width * height; i++, p += channels) {
    const o = i * 4;
    if (colorType === 6) {
      rgba[o] = pixels[p]; rgba[o + 1] = pixels[p + 1]; rgba[o + 2] = pixels[p + 2]; rgba[o + 3] = pixels[p + 3];
    } else if (colorType === 2) {
      rgba[o] = pixels[p]; rgba[o + 1] = pixels[p + 1]; rgba[o + 2] = pixels[p + 2]; rgba[o + 3] = 255;
    } else if (colorType === 0) {
      rgba[o] = rgba[o + 1] = rgba[o + 2] = pixels[p]; rgba[o + 3] = 255;
    } else if (colorType === 4) {
      rgba[o] = rgba[o + 1] = rgba[o + 2] = pixels[p]; rgba[o + 3] = pixels[p + 1];
    } else if (colorType === 3) {
      const idx = pixels[p] * 3;
      rgba[o] = palette[idx]; rgba[o + 1] = palette[idx + 1]; rgba[o + 2] = palette[idx + 2]; rgba[o + 3] = 255;
    }
  }
  return { width, height, rgba };
}

export function lumaAt(rgba, pixelIndex) {
  const i = pixelIndex * 4;
  return rgba[i] * 0.299 + rgba[i + 1] * 0.587 + rgba[i + 2] * 0.114;
}
