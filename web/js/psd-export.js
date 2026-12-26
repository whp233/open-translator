/**
 * 零依赖分层 PSD 导出模块（纯 ES Module，兼容浏览器与 Node.js）。
 *
 * 格式规范（Adobe Photoshop File Format v1, RGB 8-bit）：
 * - 合成预览图：3 通道 RGB（PackBits RLE 压缩），确保 Photoshop / CSP / GIMP / Photopea 均可直接预览
 * - 每个图层：4 通道 RGBA（-1 Alpha, 0 R, 1 G, 2 B，PackBits RLE 压缩），可选自动裁切透明边距
 * - 图层名称：同时写入 ASCII Pascal 名称回退与 `luni` UTF-16BE 附加信息块，保证中文图层名正确显示
 *
 * 说明：文字层目前以**栅格化透明图层**（Raster Layer）导出，保留精确排版渲染效果，
 * 但不是 Photoshop 原生可编辑矢量文字图层（TySh Descriptor）。
 */

const textEncoder = new TextEncoder();

class ByteWriter {
  constructor(initialSize = 1024) {
    this.chunks = [];
    this.total = 0;
    this._scratch = new Uint8Array(initialSize);
    this._pos = 0;
  }

  _ensure(n) {
    if (this._pos + n <= this._scratch.length) return;
    if (this._pos > 0) {
      this.chunks.push(this._scratch.slice(0, this._pos));
      this._pos = 0;
    }
    const nextCap = Math.max(this._scratch.length * 2, n, 4096);
    this._scratch = new Uint8Array(nextCap);
  }

  u8(v) {
    this._ensure(1);
    this._scratch[this._pos++] = v & 0xff;
    this.total += 1;
  }

  i16(v) {
    this._ensure(2);
    const val = v & 0xffff;
    this._scratch[this._pos++] = (val >>> 8) & 0xff;
    this._scratch[this._pos++] = val & 0xff;
    this.total += 2;
  }

  u16(v) {
    this.i16(v);
  }

  i32(v) {
    this._ensure(4);
    this._scratch[this._pos++] = (v >>> 24) & 0xff;
    this._scratch[this._pos++] = (v >>> 16) & 0xff;
    this._scratch[this._pos++] = (v >>> 8) & 0xff;
    this._scratch[this._pos++] = v & 0xff;
    this.total += 4;
  }

  u32(v) {
    this.i32(v >>> 0);
  }

  ascii(str) {
    for (let i = 0; i < str.length; i++) {
      this.u8(str.charCodeAt(i) & 0x7f);
    }
  }

  bytes(arr) {
    if (!arr || !arr.length) return;
    if (this._pos > 0) {
      this.chunks.push(this._scratch.slice(0, this._pos));
      this._pos = 0;
    }
    this.chunks.push(arr);
    this.total += arr.length;
  }

  zeros(n) {
    if (n <= 0) return;
    this._ensure(n);
    this._scratch.fill(0, this._pos, this._pos + n);
    this._pos += n;
    this.total += n;
  }

  toUint8Array() {
    if (this._pos > 0) {
      this.chunks.push(this._scratch.slice(0, this._pos));
      this._pos = 0;
    }
    const out = new Uint8Array(this.total);
    let offset = 0;
    for (const ch of this.chunks) {
      out.set(ch, offset);
      offset += ch.length;
    }
    return out;
  }
}

/** Adobe PackBits RLE 编码单行字节。 */
export function encodePackBits(row) {
  const len = row.length;
  if (len === 0) return new Uint8Array(0);
  const out = [];
  let i = 0;
  while (i < len) {
    let runLen = 1;
    while (i + runLen < len && runLen < 128 && row[i + runLen] === row[i]) {
      runLen++;
    }
    if (runLen >= 3 || (runLen >= 2 && i + runLen === len)) {
      out.push((257 - runLen) & 0xff, row[i]);
      i += runLen;
    } else {
      const start = i;
      i++;
      while (i < len && i - start < 128) {
        if (i + 2 < len && row[i] === row[i + 1] && row[i] === row[i + 2]) break;
        i++;
      }
      const litLen = i - start;
      out.push(litLen - 1);
      for (let k = start; k < i; k++) out.push(row[k]);
    }
  }
  return Uint8Array.from(out);
}

/** Adobe PackBits RLE 解码（用于单元测试往返验证）。 */
export function decodePackBits(src, offset, byteLen, expectedLen) {
  const out = new Uint8Array(expectedLen);
  let sp = offset;
  const end = offset + byteLen;
  let dp = 0;
  while (sp < end && dp < expectedLen) {
    const header = src[sp] > 127 ? src[sp] - 256 : src[sp];
    sp++;
    if (header >= 0) {
      const count = header + 1;
      for (let k = 0; k < count && sp < end && dp < expectedLen; k++) {
        out[dp++] = src[sp++];
      }
    } else if (header >= -127) {
      const count = 1 - header;
      const val = src[sp++];
      for (let k = 0; k < count && dp < expectedLen; k++) {
        out[dp++] = val;
      }
    }
  }
  return out;
}

/** 把单通道平面（w*h）编码为 PSD PackBits RLE 数据（含 2 字节压缩标志 + 每行字节数表）。 */
function encodeChannelRle(plane, w, h) {
  const writer = new ByteWriter(Math.max(64, w * h));
  writer.u16(1); // compression: RLE (PackBits)
  if (w === 0 || h === 0) return writer.toUint8Array();
  const encodedRows = new Array(h);
  for (let y = 0; y < h; y++) {
    const row = plane.subarray(y * w, (y + 1) * w);
    const enc = encodePackBits(row);
    encodedRows[y] = enc;
    writer.u16(enc.length);
  }
  for (let y = 0; y < h; y++) {
    writer.bytes(encodedRows[y]);
  }
  return writer.toUint8Array();
}

/** 计算 RGBA 图层的非透明包围盒。纯透明图层返回 0x0 矩形。 */
function computeAlphaBounds(rgba, W, H) {
  let minX = W;
  let minY = H;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < H; y++) {
    const rowOff = y * W * 4;
    for (let x = 0; x < W; x++) {
      if (rgba[rowOff + x * 4 + 3] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    return { top: 0, left: 0, bottom: 0, right: 0 };
  }
  return { top: minY, left: minX, bottom: maxY + 1, right: maxX + 1 };
}

/** 生成 ASCII 回退层名（4 字节对齐 Pascal 字符串）。 */
function encodePascalName4(name) {
  const raw = String(name || 'Layer')
    .replace(/[^\x20-\x7e]/g, '_')
    .slice(0, 63);
  const bytes = textEncoder.encode(raw);
  const total = 1 + bytes.length;
  const padded = Math.ceil(total / 4) * 4;
  const out = new Uint8Array(padded);
  out[0] = bytes.length;
  out.set(bytes, 1);
  return out;
}

/** 生成 `8BIMluni` UTF-16BE Unicode 图层名附加块（支持中文图层名）。 */
function encodeLuniBlock(name) {
  const s = String(name || 'Layer');
  const charCount = s.length;
  const dataLen = 4 + charCount * 2;
  const paddedDataLen = dataLen % 2 === 0 ? dataLen : dataLen + 1;
  const w = new ByteWriter(12 + paddedDataLen);
  w.ascii('8BIM');
  w.ascii('luni');
  w.u32(paddedDataLen);
  w.u32(charCount);
  for (let i = 0; i < charCount; i++) {
    w.u16(s.charCodeAt(i));
  }
  if (paddedDataLen > dataLen) w.u8(0);
  return w.toUint8Array();
}

/** 从底向上合成 RGB 预览图（用于 PSD Image Data 段）。 */
function buildCompositeRgb(layers, width, height) {
  const count = width * height;
  const compR = new Uint8Array(count);
  const compG = new Uint8Array(count);
  const compB = new Uint8Array(count);
  compR.fill(255);
  compG.fill(255);
  compB.fill(255);

  for (const layer of layers) {
    if (layer.visible === false) continue;
    const opacity = (layer.opacity ?? 255) / 255;
    const rgba = layer.rgba;
    for (let i = 0; i < count; i++) {
      const a = (rgba[i * 4 + 3] / 255) * opacity;
      if (a <= 0) continue;
      const inv = 1 - a;
      compR[i] = Math.round(rgba[i * 4] * a + compR[i] * inv);
      compG[i] = Math.round(rgba[i * 4 + 1] * a + compG[i] * inv);
      compB[i] = Math.round(rgba[i * 4 + 2] * a + compB[i] * inv);
    }
  }
  return { r: compR, g: compG, b: compB };
}

/**
 * 构建分层 PSD 二进制（Uint8Array）。
 * @param {object} opts
 * @param {number} opts.width
 * @param {number} opts.height
 * @param {Array<{name: string, rgba: Uint8Array, visible?: boolean, opacity?: number, trim?: boolean}>} opts.layers 底->顶顺序
 * @param {Uint8Array|null} [opts.compositeRgba] 可选自定义合成预览图
 */
export function buildLayeredPsd({ width, height, layers = [], compositeRgba = null }) {
  const W = Math.max(1, Math.round(Number(width) || 0));
  const H = Math.max(1, Math.round(Number(height) || 0));
  const expectedLen = W * H * 4;
  if (!Array.isArray(layers) || layers.length === 0) {
    throw new Error('PSD 导出至少需要 1 个图层');
  }
  for (const l of layers) {
    if (!l?.rgba || l.rgba.length !== expectedLen) {
      throw new Error(`图层「${l?.name || 'Layer'}」像素长度不匹配：期望 ${expectedLen}，实际 ${l?.rgba?.length || 0}`);
    }
  }

  // 1. 准备每层包围盒和 4 通道 RLE 数据
  const prepared = layers.map((layer) => {
    const bounds = layer.trim === false
      ? { top: 0, left: 0, bottom: H, right: W }
      : computeAlphaBounds(layer.rgba, W, H);
    const lw = Math.max(0, bounds.right - bounds.left);
    const lh = Math.max(0, bounds.bottom - bounds.top);
    const pixCount = lw * lh;
    const chA = new Uint8Array(pixCount);
    const chR = new Uint8Array(pixCount);
    const chG = new Uint8Array(pixCount);
    const chB = new Uint8Array(pixCount);
    if (pixCount > 0) {
      let di = 0;
      for (let y = bounds.top; y < bounds.bottom; y++) {
        const rowBase = y * W * 4;
        for (let x = bounds.left; x < bounds.right; x++) {
          const si = rowBase + x * 4;
          chR[di] = layer.rgba[si];
          chG[di] = layer.rgba[si + 1];
          chB[di] = layer.rgba[si + 2];
          chA[di] = layer.rgba[si + 3];
          di++;
        }
      }
    }
    const channels = [
      { id: -1, data: encodeChannelRle(chA, lw, lh) },
      { id: 0, data: encodeChannelRle(chR, lw, lh) },
      { id: 1, data: encodeChannelRle(chG, lw, lh) },
      { id: 2, data: encodeChannelRle(chB, lw, lh) },
    ];
    return {
      name: String(layer.name || 'Layer'),
      visible: layer.visible !== false,
      opacity: Math.max(0, Math.min(255, Math.round(layer.opacity ?? 255))),
      bounds,
      channels,
    };
  });

  // 2. 构建 Layer Info 段
  const layerInfo = new ByteWriter(4096);
  layerInfo.i16(prepared.length);
  for (const p of prepared) {
    layerInfo.i32(p.bounds.top);
    layerInfo.i32(p.bounds.left);
    layerInfo.i32(p.bounds.bottom);
    layerInfo.i32(p.bounds.right);
    layerInfo.u16(p.channels.length);
    for (const ch of p.channels) {
      layerInfo.i16(ch.id);
      layerInfo.u32(ch.data.length);
    }
    layerInfo.ascii('8BIM');
    layerInfo.ascii('norm');
    layerInfo.u8(p.opacity);
    layerInfo.u8(0); // clipping: base
    layerInfo.u8(p.visible ? 0 : 0x02); // bit 1: invisible
    layerInfo.u8(0); // filler

    const extra = new ByteWriter(128);
    extra.u32(0); // layer mask data length
    extra.u32(0); // layer blending ranges length
    extra.bytes(encodePascalName4(p.name));
    extra.bytes(encodeLuniBlock(p.name));
    const extraBytes = extra.toUint8Array();
    layerInfo.u32(extraBytes.length);
    layerInfo.bytes(extraBytes);
  }
  for (const p of prepared) {
    for (const ch of p.channels) {
      layerInfo.bytes(ch.data);
    }
  }
  if (layerInfo.total % 2 !== 0) layerInfo.u8(0);
  const layerInfoBytes = layerInfo.toUint8Array();

  // 3. 构建合成预览图（3 通道 RGB PackBits RLE）
  let compR;
  let compG;
  let compB;
  if (compositeRgba && compositeRgba.length === expectedLen) {
    const count = W * H;
    compR = new Uint8Array(count);
    compG = new Uint8Array(count);
    compB = new Uint8Array(count);
    for (let i = 0; i < count; i++) {
      compR[i] = compositeRgba[i * 4];
      compG[i] = compositeRgba[i * 4 + 1];
      compB[i] = compositeRgba[i * 4 + 2];
    }
  } else {
    ({ r: compR, g: compG, b: compB } = buildCompositeRgb(layers, W, H));
  }

  // 4. 组装完整 PSD 文件
  const out = new ByteWriter(layerInfoBytes.length + W * H * 3 + 128);
  // Header (26 bytes)
  out.ascii('8BPS');
  out.u16(1); // version
  out.zeros(6); // reserved
  out.u16(3); // composite channels: RGB
  out.u32(H);
  out.u32(W);
  out.u16(8); // bit depth
  out.u16(3); // color mode: RGB

  // Color Mode Data Section
  out.u32(0);

  // Image Resources Section
  out.u32(0);

  // Layer and Mask Information Section
  const layerMaskLen = 4 + layerInfoBytes.length + 4;
  out.u32(layerMaskLen);
  out.u32(layerInfoBytes.length);
  out.bytes(layerInfoBytes);
  out.u32(0); // global layer mask info length

  // Image Data Section (merged composite, planar R/G/B PackBits RLE)
  out.u16(1); // compression: RLE
  const allRows = [];
  for (const plane of [compR, compG, compB]) {
    for (let y = 0; y < H; y++) {
      const enc = encodePackBits(plane.subarray(y * W, (y + 1) * W));
      allRows.push(enc);
      out.u16(enc.length);
    }
  }
  for (const enc of allRows) {
    out.bytes(enc);
  }
  return out.toUint8Array();
}

/** 解析 PSD 文件头与图层元数据（用于单元测试校验二进制合法性）。 */
export function parsePsdSummary(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const readAscii = (off, len) => {
    let s = '';
    for (let i = 0; i < len; i++) s += String.fromCharCode(buf[off + i]);
    return s;
  };
  let pos = 0;
  const signature = readAscii(pos, 4); pos += 4;
  const version = view.getUint16(pos); pos += 2;
  pos += 6; // reserved
  const channels = view.getUint16(pos); pos += 2;
  const height = view.getUint32(pos); pos += 4;
  const width = view.getUint32(pos); pos += 4;
  const depth = view.getUint16(pos); pos += 2;
  const colorMode = view.getUint16(pos); pos += 2;

  const colorModeLen = view.getUint32(pos); pos += 4 + colorModeLen;
  const imageResLen = view.getUint32(pos); pos += 4 + imageResLen;
  const layerMaskLen = view.getUint32(pos); pos += 4;
  const layerMaskEnd = pos + layerMaskLen;

  const layerInfoLen = view.getUint32(pos); pos += 4;
  const layerCount = view.getInt16(pos); pos += 2;
  const absCount = Math.abs(layerCount);
  const layers = [];
  for (let i = 0; i < absCount; i++) {
    const top = view.getInt32(pos); pos += 4;
    const left = view.getInt32(pos); pos += 4;
    const bottom = view.getInt32(pos); pos += 4;
    const right = view.getInt32(pos); pos += 4;
    const chCount = view.getUint16(pos); pos += 2;
    const chMeta = [];
    for (let c = 0; c < chCount; c++) {
      const id = view.getInt16(pos); pos += 2;
      const len = view.getUint32(pos); pos += 4;
      chMeta.push({ id, len });
    }
    const blendSig = readAscii(pos, 4); pos += 4;
    const blendKey = readAscii(pos, 4); pos += 4;
    const opacity = buf[pos++];
    const clipping = buf[pos++];
    const flags = buf[pos++];
    pos += 1; // filler
    const extraLen = view.getUint32(pos); pos += 4;
    const extraEnd = pos + extraLen;
    const maskLen = view.getUint32(pos); pos += 4 + maskLen;
    const rangeLen = view.getUint32(pos); pos += 4 + rangeLen;
    const nameLen = buf[pos];
    const asciiName = readAscii(pos + 1, nameLen);
    const pascalPadded = Math.ceil((1 + nameLen) / 4) * 4;
    pos += pascalPadded;
    let unicodeName = null;
    while (pos + 12 <= extraEnd) {
      const sig = readAscii(pos, 4);
      const key = readAscii(pos + 4, 4);
      const blockLen = view.getUint32(pos + 8);
      pos += 12;
      if (sig === '8BIM' && key === 'luni' && blockLen >= 4) {
        const charCount = view.getUint32(pos);
        let u = '';
        for (let k = 0; k < charCount; k++) {
          u += String.fromCharCode(view.getUint16(pos + 4 + k * 2));
        }
        unicodeName = u;
      }
      pos += blockLen;
    }
    pos = extraEnd;
    layers.push({
      name: unicodeName ?? asciiName,
      asciiName,
      unicodeName,
      top,
      left,
      bottom,
      right,
      channels: chMeta.length,
      blendSig,
      blendKey,
      opacity,
      clipping,
      visible: (flags & 0x02) === 0,
    });
  }
  const compositeCompression = view.getUint16(layerMaskEnd);
  return {
    signature,
    version,
    channels,
    width,
    height,
    depth,
    colorMode,
    layerInfoLen,
    layerCount: absCount,
    compositeCompression,
    layers,
  };
}
