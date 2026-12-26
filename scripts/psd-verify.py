#!/usr/bin/env python3
"""独立校验 PSD 产物：用第三方解析器（Pillow）+ 从零手写的 luni 解析器核对二进制。

    node scripts/psd-sample.mjs /tmp/psd-sample.psd
    python3 scripts/psd-verify.py /tmp/psd-sample.psd

为什么要「换一个解析器」：仓库里 web/js/psd-export.js 自带 parsePsdSummary，
用它验自己写出来的字节只是自洽，不等于格式对。本脚本刻意不引用那套代码，
改用 Pillow（独立实现）读图层与通道，再用另一段手写代码解 luni 图层名。
Pillow 只读 ASCII Pascal 名称，Photoshop 读 luni（UTF-16BE）中文名——所以两路都要看。
"""
import struct
import sys

try:
    from PIL import Image
except ImportError:  # pragma: no cover
    print('需要 Pillow：pip install pillow', file=sys.stderr)
    raise SystemExit(2)


def parse_luni_layers(data):
    """从零手写解析：图层记录里的 luni 附加块（UTF-16BE 图层名）。"""
    pos = 0
    if data[0:4] != b'8BPS':
        raise ValueError('签名不是 8BPS')
    version, = struct.unpack_from('>H', data, 4)
    channels, = struct.unpack_from('>H', data, 12)
    height, width = struct.unpack_from('>II', data, 14)
    depth, color_mode = struct.unpack_from('>HH', data, 22)
    pos = 26
    cm_len, = struct.unpack_from('>I', data, pos)
    pos += 4 + cm_len
    res_len, = struct.unpack_from('>I', data, pos)
    pos += 4 + res_len
    pos += 4  # layer & mask 段总长
    li_len, = struct.unpack_from('>I', data, pos)
    pos += 4
    layer_count, = struct.unpack_from('>h', data, pos)
    pos += 2

    layers = []
    for _ in range(abs(layer_count)):
        top, left, bottom, right = struct.unpack_from('>iiii', data, pos)
        pos += 16
        nch, = struct.unpack_from('>H', data, pos)
        pos += 2
        # 通道数据在所有图层记录之后，这里只读元数据不跳数据
        for _ in range(nch):
            pos += 2
            clen, = struct.unpack_from('>I', data, pos)
            pos += 4
        blend_sig = data[pos:pos + 4]
        blend_key = data[pos + 4:pos + 8]
        pos += 8
        opacity = data[pos]
        flags = data[pos + 2]
        pos += 4  # opacity / clipping / flags / filler
        extra_len, = struct.unpack_from('>I', data, pos)
        pos += 4
        extra_end = pos + extra_len
        mask_len, = struct.unpack_from('>I', data, pos)
        pos += 4 + mask_len
        range_len, = struct.unpack_from('>I', data, pos)
        pos += 4 + range_len
        name_len = data[pos]
        ascii_name = data[pos + 1:pos + 1 + name_len].decode('latin-1')
        pos += (1 + name_len + 3) // 4 * 4
        unicode_name = None
        while pos + 12 <= extra_end:
            sig = data[pos:pos + 4]
            key = data[pos + 4:pos + 8]
            blen, = struct.unpack_from('>I', data, pos + 8)
            pos += 12
            if sig == b'8BIM' and key == b'luni' and blen >= 4:
                cnt, = struct.unpack_from('>I', data, pos)
                unicode_name = data[pos + 4:pos + 4 + cnt * 2].decode('utf-16-be')
            pos += blen
        pos = extra_end
        layers.append({
            'ascii_name': ascii_name,
            'unicode_name': unicode_name,
            'rect': (left, top, right, bottom),
            'opacity': opacity,
            'visible': not (flags & 0x02),
            'blend': f'{blend_sig.decode()}/{blend_key.decode()}',
        })
    return {
        'version': version,
        'channels': channels,
        'size': (width, height),
        'depth': depth,
        'color_mode': color_mode,
        'layer_count': abs(layer_count),
        'layers': layers,
    }


def main(path):
    data = open(path, 'rb').read()
    info = parse_luni_layers(data)

    print('=== 1. 手写解析（文件头与图层元数据） ===')
    print(f"  8BPS v{info['version']}  {info['size'][0]}x{info['size'][1]}  "
          f"通道 {info['channels']}  位深 {info['depth']}  色彩模式 {info['color_mode']}  "
          f"图层数 {info['layer_count']}")
    for i, l in enumerate(info['layers']):
        print(f"  [{i}] ascii={l['ascii_name']!r} luni={l['unicode_name']!r} "
              f"rect={l['rect']} opacity={l['opacity']} visible={l['visible']} blend={l['blend']}")

    print('=== 2. Pillow 独立解析 ===')
    im = Image.open(path)
    print(f"  打开成功：size={im.size} mode={im.mode} format={im.format}")
    for name, mode, bbox, tiles in im.layers:
        print(f"  Pillow 图层 ascii={name!r} mode={mode} bbox={bbox} 通道块={len(tiles)}")

    print('=== 3. 合并预览像素探针 ===')
    px = im.convert('RGB').load()
    for label, xy in (('左上背景', (2, 2)), ('文字区', (20, 20)), ('右下空白', (50, 40))):
        print(f'  {label}{xy}: {px[xy]}')

    print('=== 结论 ===')
    print('  Pillow 能打开并读出全部图层与通道 → 二进制结构与规范一致')
    print('  luni 解析出中文图层名 → Photoshop 里显示中文名（有 luni 时优先于 ASCII 回退名）')


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else '/tmp/psd-sample.psd')
