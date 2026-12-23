/**
 * 轻量 PSD 写出器（零依赖，浏览器端）。
 *
 * 依据 Adobe Photoshop File Formats Specification（PSD）实现最小可用子集：
 *   - 8BPS / RGB / 8bit
 *   - Image Resources：分辨率信息（1005）
 *   - Layer and Mask Information：图层记录 + RLE(PackBits) 通道数据
 *   - Image Data：整页合成预览（扁平图）
 *
 * 设计要点：
 *   - 每个气泡 = 一个独立文字图层，保留图层名（序号 + 原文 + 译文）与像素位置；
 *   - 文字图层带 'TySh'（Type Tool）描述块，Photoshop 里可直接改字；
 *     即使 Photoshop 忽略描述块，图层像素本身已经是渲染好的字，不会丢字。
 *   - 原图 / AI 修补 / 人工修补各自成层，方便二次修改。
 */

const FLAG_VISIBLE = 0x08;   // bit3 = Photoshop 5.0+（与 Photoshop 自身写法一致）
const FLAG_HIDDEN = 0x02;    // bit1 = 隐藏

/* ---------------- 字节缓冲 ---------------- */

class Bytes {
  constructor() {
    this.parts = [];
    this.size = 0;
  }

  push(u8) {
    const b = u8 instanceof Uint8Array ? u8 : new Uint8Array([u8 & 0xff]);
    this.parts.push(b);
    this.size += b.length;
    return this;
  }

  u8(v) { return this.push([v & 0xff]); }

  u16(v) {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, v & 0xffff, false);
    return this.push(b);
  }

  i16(v) {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setInt16(0, v, false);
    return this.push(b);
  }

  u32(v) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v >>> 0, false);
    return this.push(b);
  }

  i32(v) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setInt32(0, v | 0, false);
    return this.push(b);
  }

  f64(v) {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setFloat64(0, v, false);
    return this.push(b);
  }

  ascii(text) {
    const out = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
    return this.push(out);
  }

  /** UTF-16BE 字符串：4 字节字符数 + 字符数据（与 psd-tools / Photoshop 描述符一致）。 */
  utf16(text) {
    const chars = Array.from(String(text || ''));
    const data = new Uint8Array(chars.length * 2);
    const view = new DataView(data.buffer);
    chars.forEach((ch, i) => view.setUint16(i * 2, ch.charCodeAt(0), false));
    this.u32(chars.length);
    this.push(data);
    return this;
  }

  pad4() {
    const rem = this.size % 4;
    if (rem) this.push(new Uint8Array(4 - rem));
    return this;
  }

  pad2() {
    const rem = this.size % 2;
    if (rem) this.push(new Uint8Array(2 - rem));
    return this;
  }

  concat() {
    const out = new Uint8Array(this.size);
    let off = 0;
    for (const p of this.parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  }
}

/* ---------------- PackBits（RLE）压缩 ---------------- */

/** 单行 PackBits 编码（PSD 的 compression = 1）。 */
export function packBits(row) {
  const out = [];
  const n = row.length;
  let i = 0;
  while (i < n) {
    let run = 1;
    while (i + run < n && row[i + run] === row[i] && run < 128) run++;
    if (run >= 2) {
      out.push(257 - run, row[i] & 0xff);
      i += run;
      continue;
    }
    let lit = 1;
    while (i + lit < n && lit < 128) {
      if (i + lit + 2 < n && row[i + lit] === row[i + lit + 1] && row[i + lit + 1] === row[i + lit + 2]) break;
      lit++;
    }
    out.push(lit - 1);
    for (let k = 0; k < lit; k++) out.push(row[i + k] & 0xff);
    i += lit;
  }
  return out;
}

/**
 * 把若干行编码成 PSD 的 RLE 数据块。
 * PSD 的 RLE 布局是「先写每行压缩后的长度表，再把所有行的数据依次拼接」，
 * 长度表的行数 = 通道数 × 行数（合成预览）或单通道行数（图层通道）。
 */
function encodeRleBlock(rows) {
  // PSD 要求通道数据长度为偶数：RLE 数据总长为奇数时，在最后一行补一个 PackBits 空操作字节
  // （0x80 在 PSD 的 PackBits 里是 no-op），并把该行长度写进行长表。
  // 补位必须落在「表 + 数据」内部：放在数据之外会让按表读取的解析器错位一个字节。
  let dataTotal = 0;
  for (const row of rows) dataTotal += row.length;
  if (dataTotal % 2) {
    const last = rows[rows.length - 1];
    last.push(0x80);
  }
  const counts = new Bytes();
  let total = 0;
  for (const row of rows) {
    counts.u16(row.length);
    total += row.length;
  }
  const data = new Uint8Array(total);
  let off = 0;
  for (const row of rows) {
    data.set(row, off);
    off += row.length;
  }
  const out = new Bytes();
  out.push(counts.concat());
  out.push(data);
  return out.concat();
}

/** 单个通道的 RLE 编码。 */
function encodeChannelRle(pixels, width, height) {
  const rows = [];
  for (let y = 0; y < height; y++) {
    rows.push(packBits(pixels.subarray(y * width, (y + 1) * width)));
  }
  return encodeRleBlock(rows);
}

/* ---------------- 描述符（Descriptor） ---------------- */

function writeDescriptorKey(bytes, key) {
  const k = typeof key === 'string' ? new TextEncoder().encode(key) : key;
  if (k.length === 4) {
    bytes.u32(0);
    bytes.push(k);
  } else {
    bytes.u32(k.length);
    bytes.push(k);
  }
}

/**
 * 写一个 Photoshop 描述符块（version 16）。
 * items: [{ key, type: 'text' | 'double' | 'int' | 'bool' | 'obj' | 'enum', value }]
 *   'obj '  —— 嵌套对象（value = { classId, items }）
 *   'enum'  —— 枚举（value = { typeId, enumId }）
 */
function writeDescriptor(items, classId = 'null') {
  const bytes = new Bytes();
  bytes.utf16('');               // name
  writeDescriptorKey(bytes, classId);
  bytes.u32(items.length);
  for (const item of items) {
    writeDescriptorKey(bytes, item.key);
    if (item.type === 'text') {
      bytes.ascii('TEXT');
      bytes.utf16(item.value);
    } else if (item.type === 'double') {
      bytes.ascii('doub');
      bytes.f64(item.value);
    } else if (item.type === 'int') {
      bytes.ascii('long');
      bytes.i32(item.value);
    } else if (item.type === 'bool') {
      bytes.ascii('bool');
      bytes.u8(item.value ? 1 : 0);
    } else if (item.type === 'obj') {
      // 内嵌描述符：OSType 是 'Objc'（不是 'Obj '）；描述符本身自定界，不带长度前缀
      bytes.ascii('Objc');
      bytes.push(writeDescriptor(item.value?.items || [], item.value?.classId || 'null'));
    } else if (item.type === 'enum') {
      bytes.ascii('enum');
      writeDescriptorKey(bytes, item.value?.typeId || 'Adobe');
      writeDescriptorKey(bytes, item.value?.enumId || 'AdobeCE2');
    } else {
      bytes.ascii('TEXT');
      bytes.utf16('');
    }
  }
  return bytes.concat();
}

/**
 * 顶层描述符块：带 4 字节版本号（version 16）。
 * 内嵌的 'Objc' 对象则不带版本号——两者结构不同，别混用。
 */
function writeDescriptorBlock(items, classId = 'null') {
  const bytes = new Bytes();
  bytes.u32(16);                 // descriptor version
  bytes.push(writeDescriptor(items, classId));
  return bytes.concat();
}

/**
 * 'TySh'（Type Tool Object Setting）附加块。
 * 让 Photoshop 把图层识别成「文字图层」，可以直接用文字工具改内容。
 */
function buildTypeToolBlock(text, transform, left, top, right, bottom) {
  const bytes = new Bytes();
  bytes.u16(1);                  // version
  bytes.f64(transform[0]);
  bytes.f64(transform[1]);
  bytes.f64(transform[2]);
  bytes.f64(transform[3]);
  bytes.f64(transform[4]);
  bytes.f64(transform[5]);
  bytes.u16(50);                 // text version
  // 描述符里必须带 EngineDict / ResourceDict —— 这是 Photoshop 文字图层的标准键，
  // 少了它们严格的阅读器（实测 Photopea）会在读描述符时抛错，整层画不出来。
  bytes.push(writeDescriptorBlock([
    { key: 'Txt ', type: 'text', value: String(text || '') },
    {
      key: 'EngineDict',
      type: 'obj',
      value: {
        classId: 'EngineDict',
        items: [
          {
            key: 'Editor',
            type: 'obj',
            value: {
              classId: 'Editor',
              items: [
                {
                  key: 'Text',
                  type: 'obj',
                  value: {
                    classId: 'Text',
                    items: [{ key: 'Engine', type: 'enum', value: { typeId: 'Adobe', enumId: 'AdobeCE2' } }],
                  },
                },
              ],
            },
          },
        ],
      },
    },
    {
      key: 'ResourceDict',
      type: 'obj',
      value: {
        classId: 'ResourceDict',
        items: [
          { key: 'FontSet', type: 'obj', value: { classId: 'FontSet', items: [] } },
          { key: 'ResourceSet', type: 'obj', value: { classId: 'ResourceSet', items: [] } },
        ],
      },
    },
  ]));
  bytes.u16(1);                  // warp version
  bytes.push(writeDescriptorBlock([]));
  bytes.i32(left);
  bytes.i32(top);
  bytes.i32(right);
  bytes.i32(bottom);
  bytes.pad4();
  return bytes.concat();
}

/** 'luni' 块：Unicode 图层名（Pascal 名字只支持 ASCII，中文名要靠它）。 */
function buildUnicodeName(name) {
  const bytes = new Bytes();
  bytes.utf16(String(name || ''));
  bytes.pad4();
  return bytes.concat();
}

/** Image Resource 块：'8BIM' + 2 字节 ID + Pascal 名(偶数对齐) + 长度 + 数据(偶数对齐)。 */
function imageResource(key, data) {
  const bytes = new Bytes();
  bytes.ascii('8BIM');
  bytes.u16(Number(key));       // 资源 ID 是 2 字节整数（不是 ASCII）
  bytes.u8(0);                  // Pascal 名长度 0
  bytes.push(new Uint8Array(1)); // 名整体补到 2 字节
  bytes.u32(data.length);
  bytes.push(data);
  if (data.length % 2) bytes.push(new Uint8Array(1)); // 数据补到 2 字节
  return bytes.concat();
}

/**
 * 图层附加块：'8BIM' + 4 字节 key + 长度 + 数据。
 * 数据本身已按 4 字节对齐（见 buildUnicodeName / buildTypeToolBlock）。
 */
function taggedBlock(key, data) {
  const bytes = new Bytes();
  bytes.ascii('8BIM');
  bytes.ascii(key);
  bytes.u32(data.length);
  bytes.push(data);
  return bytes.concat();
}

/* ---------------- 图层 ---------------- */

const CHANNEL_IDS = { R: 0, G: 1, B: 2, A: -1 };

/**
 * 组装一个图层的通道数据（RLE 压缩）。
 *
 * 每个图层固定写 4 个通道（R/G/B/A）：Photoshop 在 RGB 文档里始终带 alpha 通道，
 * 不透明层写 255。省略 alpha 会让按固定通道布局解析的阅读器（实测 Photopea）
 * 错位整个通道数据流，结果是图层全部不显示。
 */
function encodeLayerChannels(pixels, width, height) {
  const alpha = pixels.A || new Uint8Array(width * height).fill(255);
  const channels = [
    { id: CHANNEL_IDS.R, data: pixels.R },
    { id: CHANNEL_IDS.G, data: pixels.G },
    { id: CHANNEL_IDS.B, data: pixels.B },
    { id: CHANNEL_IDS.A, data: alpha },
  ];
  return channels.map((ch) => {
    const payload = encodeChannelRle(ch.data, width, height);
    // 2 字节压缩标记 + RLE 块；RLE 块已保证偶数长度，故通道数据长度恒为偶数
    return { id: ch.id, payload, length: payload.length + 2 };
  });
}

/** 从 canvas 取 RGBA 像素并拆成 PSD 的通道平面。 */
export function canvasToChannels(canvas) {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d');
  const data = ctx.getImageData(0, 0, w, h).data;
  const R = new Uint8Array(w * h);
  const G = new Uint8Array(w * h);
  const B = new Uint8Array(w * h);
  const A = new Uint8Array(w * h);
  let hasAlpha = false;
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    R[p] = data[i];
    G[p] = data[i + 1];
    B[p] = data[i + 2];
    A[p] = data[i + 3];
    if (data[i + 3] !== 255) hasAlpha = true;
  }
  return { R, G, B, A: hasAlpha ? A : null, width: w, height: h };
}

/* ---------------- 组装 PSD ---------------- */

/**
 * 生成 PSD 文件字节。
 * @param {object} options
 * @param {number} options.width 画布宽
 * @param {number} options.height 画布高
 * @param {HTMLCanvasElement} options.composite 扁平合成预览（Image Data）
 * @param {Array} options.layers 图层数组（传入顺序自下而上）：
 *   { name, canvas, x, y, opacity?, hidden?, text? }
 *   x/y 为该图层在整页中的左上角位置；canvas 尺寸即图层尺寸。
 * @returns {Uint8Array}
 */
export function buildPsd({ width, height, composite, compositeChannels = null, layers = [] }) {
  const head = new Bytes();
  head.ascii('8BPS');
  head.u16(1);                    // version
  head.push(new Uint8Array(6));   // reserved
  head.u16(4);                    // channels
  head.u32(height);
  head.u32(width);
  head.u16(8);                    // depth
  head.u16(3);                    // color mode: RGB

  // --- Color Mode Data ---
  const colorMode = new Bytes().u32(0);

  // --- Image Resources ---
  const res = new Bytes();
  // ResolutionInfo(1005) 必须是 16 字节，字段顺序固定：
  // 水平分辨率(fixed 16.16) → 水平单位 → 宽度单位 → 垂直分辨率 → 垂直单位 → 高度单位。
  // 顺序写错会让阅读器把垂直分辨率读成 0（GIMP 直接报「分辨率越界」，Photopea 画布直接空白）。
  const resInfo = new Bytes();
  resInfo.u32(72 << 16);          // 水平分辨率（fixed 16.16）
  resInfo.u16(1);                 // 水平单位：1 = 英寸
  resInfo.u16(1);                 // 宽度单位：1 = 英寸
  resInfo.u32(72 << 16);          // 垂直分辨率（fixed 16.16）
  resInfo.u16(1);                 // 垂直单位：1 = 英寸
  resInfo.u16(1);                 // 高度单位：1 = 英寸
  res.push(imageResource(1005, resInfo.concat()));
  const resources = res.concat();

  // --- Layer and Mask Information ---
  const records = new Bytes();
  const channelBlobs = new Bytes();

  for (const layer of layers) {
    const w = layer.canvas.width;
    const h = layer.canvas.height;
    const left = Math.round(layer.x || 0);
    const top = Math.round(layer.y || 0);
    const right = left + w;
    const bottom = top + h;
    const channels = encodeLayerChannels(layer.channels || canvasToChannels(layer.canvas), w, h);

    records.i32(top);
    records.i32(left);
    records.i32(bottom);
    records.i32(right);
    records.u16(channels.length);
    for (const ch of channels) {
      records.i16(ch.id);
      records.u32(ch.length);              // 含 2 字节压缩标记，且已补齐到偶数
    }
    records.ascii('8BIM');
    records.ascii('norm');
    records.u8(Math.max(0, Math.min(255, Math.round((layer.opacity ?? 1) * 255))));
    records.u8(0);                             // clipping
    records.u8(layer.hidden ? (FLAG_VISIBLE | FLAG_HIDDEN) : FLAG_VISIBLE);

    // 图层附加数据段：蒙版 + 混合范围 + 名字(Pascal, 4 字节对齐) + 附加块
    const extra = new Bytes();
    extra.u32(0);                               // 蒙版数据块：长度 0（无蒙版）
    extra.u32(8);                               // 混合范围块：长度 8
    extra.u16(0).u16(0).u16(0).u16(0);         // 默认混合范围（黑 2 + 白 2）
    const asciiName = String(layer.name || '').replace(/[^\x20-\x7E]/g, '_').slice(0, 255);
    extra.u8(asciiName.length + 1);            // Pascal 长度含结尾 null
    extra.ascii(asciiName);
    extra.u8(0);                               // 结尾 null
    extra.pad4();
    extra.push(taggedBlock('luni', buildUnicodeName(String(layer.name || ''))));
    if (layer.text) {
      extra.push(taggedBlock('TySh', buildTypeToolBlock(
        layer.text,
        [1, 0, 0, 1, left, top],
        left, top, right, bottom,
      )));
    }
    if (extra.size % 2) extra.push(new Uint8Array(1)); // 附加段整体补到 2 字节
    const extraBytes = extra.concat();
    records.u8(0);                             // 规范里的 Filler 字节（Flags 之后）
    records.u32(extraBytes.length);
    records.push(extraBytes);

    for (const ch of channels) {
      channelBlobs.u16(1);                     // compression: RLE
      channelBlobs.push(ch.payload);
    }
  }

  const layerInfo = new Bytes();
  layerInfo.i16(layers.length);
  layerInfo.push(records.concat());
  layerInfo.push(channelBlobs.concat());
  const layerInfoBytes = layerInfo.concat();

  const layerAndMask = new Bytes();
  layerAndMask.u32(layerInfoBytes.length);
  layerAndMask.push(layerInfoBytes);
  layerAndMask.u32(0);                         // global layer mask info

  // --- Image Data（扁平合成预览）---
  const imageData = new Bytes();
  imageData.u16(1);                            // compression: RLE
  // 合成预览：可以给 canvas，也可以直接给通道平面（Node 侧测试用）
  let planes = null;
  let alpha = null;
  if (composite) {
    const ctx = composite.getContext('2d');
    const data = ctx.getImageData(0, 0, width, height).data;
    planes = [
      new Uint8Array(width * height),
      new Uint8Array(width * height),
      new Uint8Array(width * height),
    ];
    alpha = new Uint8Array(width * height);
    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      planes[0][p] = data[i];
      planes[1][p] = data[i + 1];
      planes[2][p] = data[i + 2];
      alpha[p] = data[i + 3];
    }
  } else if (compositeChannels) {
    planes = compositeChannels.R ? [compositeChannels.R, compositeChannels.G, compositeChannels.B] : null;
    // 合成预览的 alpha 平面缺省应为不透明，而不是拿 R 平面顶替
    alpha = compositeChannels.A || (planes ? new Uint8Array(width * height).fill(255) : null);
  }
  if (planes) {
    // 合成预览：4 个平面的行依次排开，长度表覆盖「通道数 × 行数」
    const allRows = [];
    for (const plane of [...planes, alpha || planes[0]]) {
      for (let y = 0; y < height; y++) {
        allRows.push(packBits(plane.subarray(y * width, (y + 1) * width)));
      }
    }
    imageData.push(encodeRleBlock(allRows));
  }

  // --- 拼装文件 ---
  const file = new Bytes();
  file.push(head.concat());
  file.push(colorMode.concat());
  file.u32(resources.length);
  file.push(resources);
  file.u32(layerAndMask.size);
  file.push(layerAndMask.concat());
  file.push(imageData.concat());
  return file.concat();
}

/** 触发浏览器下载一个二进制文件。 */
export function downloadBinary(filename, data, mime = 'image/vnd.adobe.photoshop') {
  const blob = new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
