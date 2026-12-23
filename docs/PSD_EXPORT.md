# PSD 工程导出（2026-12-24）

目标：把汉化工程导出成 **Photoshop 能直接打开、能二次修改** 的 `.psd` 文件，效果接近「人工嵌字后另存为 PSD」：原图、修补层、每个气泡的文字都是独立图层，文字本身带 Type Tool 信息。

## 为什么放在浏览器端

ADR-06 定的规矩是「浏览器是唯一的几何与渲染真相源」。PSD 里每个图层的像素必须和导出 PNG **完全一致**，否则用户在 Photoshop 里看到的和成品对不上。所以 PSD 的组装不经过 Node：

- 浏览器用同一套 `drawTypesetText()` 渲染每个气泡的文字 → 得到每个文字图层的像素；
- 浏览器用同一套合成管线渲染扁平预览 → 作为 PSD 的 Image Data；
- 浏览器把两者组装成 PSD 字节 → 直接下载。

Node 侧不做图片中转（ADR：不做图片中转双跳），也不引入 npm 运行时依赖（零依赖红线）。

## 入口

| 位置 | 行为 |
|---|---|
| 顶栏「导出 PSD」 | 导出当前页为单个 `.psd`（原图 + 修补层 + 每泡一个文字图层） |
| 顶栏「导出全部 PSD」 | 逐页切换并导出 `01_xxx.psd`、`02_xxx.psd`…，打包成一个 ZIP |

两者都在浏览器端组装，Node 不参与。

## 文件结构（`web/js/psd-writer.js`）

```
8BPS 头（RGB / 8bit / 4 通道）
├ Color Mode Data（空）
├ Image Resources
│   └ 1005 分辨率信息（72 DPI）
├ Layer and Mask Information
│   └ Layer Info
│       ├ 图层记录（自下而上）
│       └ 通道数据（RLE / PackBits）
└ Image Data（整页扁平合成预览，RLE）
```

## 图层结构

| 图层 | 内容 | 说明 |
|---|---|---|
| `原图` | 整页原图 | 底层，铺满整页 |
| `AI 修补` | 自动修图层 | 有内容时才生成 |
| `人工修补` | 笔刷/图章修补层 | 有内容时才生成 |
| `#序号 译文` | 每个气泡的文字 | 透明底、位置与气泡对齐；带 `TySh` 描述块 |

文字图层的附加块：

- `luni`：**Unicode 图层名**（Pascal 名字只支持 ASCII，中文名必须靠它），名字里带序号与译文，方便在 Photoshop 图层面板里认；
- `TySh`：Type Tool 对象设置（描述符里写 `Txt ` 文本），让 Photoshop 把图层识别成**文字图层**，可以直接用文字工具改字、再排版。

即使某个 Photoshop 版本忽略 `TySh`，图层像素本身就是渲染好的字，**不会丢字**。

## 关键实现细节（踩过的坑）

1. **RLE 布局**：PSD 的 RLE 不是「每行前面带长度」，而是「**先写所有行的压缩长度表，再把所有行的数据依次拼接**」。写成行内长度会导致 Pillow / 部分解析器读不出合成图。
2. **Image Resource 与附加块是两种格式**：
   - Image Resource：`'8BIM'` + **2 字节整数** ID + Pascal 名（偶数对齐）+ 长度 + 数据（偶数对齐）；
   - 图层附加块：`'8BIM'` + **4 字节** key + 长度 + 数据（数据本身按 4 字节对齐）。
3. **图层记录的长度块**：opacity/clipping/flags 之后是 **1 字节 Filler**，再跟 4 字节长度，长度覆盖「蒙版块 + 混合范围块 + 图层名 + 附加块」；Pascal 名长度**含结尾 null**。
4. **合成预览要写 4 个平面**：文件头声明了 4 通道，合成图即使不透明也要写 alpha 平面，否则部分解析器判定文件被截断。
5. **分辨率资源（1005）必须是 16 字节且字段顺序固定**：水平分辨率(fixed 16.16) → 水平单位 → 宽度单位 → 垂直分辨率 → 垂直单位 → 高度单位。写错顺序会让阅读器把垂直分辨率读成 0（GIMP 直接报「Image resolution is out of bounds」并拒绝打开）。
6. **通道数据长度必须与 RLE 内容严格自洽**：声明长度 = 「2 字节压缩标记 + 行长表 + 数据」，且为偶数。补齐偶数长度时，**补位必须落在 RLE 块内部**（给最后一行补一个 PackBits 空操作字节 0x80 并同步行长表）；补在数据之外会让「按行长表消费」的阅读器整体错位一个字节。
7. **文字描述符的两层结构不一样**：顶层文字描述符带 4 字节版本号（version 16），内嵌的 `'Objc'` 对象**不带版本号**（OSType 是 `Objc` 而不是 `Obj `）。另外必须带 `EngineDict` / `ResourceDict` 两个标准键，少了它们严格的阅读器会在读描述符时抛错。

## 验证

### 自动校验

- `test/psd-writer.test.js`（5 项）：头部字段（版本/通道/尺寸/位深/色彩模式）、`TySh` 与 `luni` 块存在、PackBits 游程/字面量编码，以及三条**结构回归**：分辨率资源 16 字节且字段位置正确、每个通道的声明长度与 RLE 内容严格自洽（且为偶数）、文字描述符含 `EngineDict`/`ResourceDict` 且内嵌描述符不带版本号。
- `node scripts/psd-verify.mjs`：**用第三方编辑器（GIMP 2.10）真实打开**这个 PSD，打印图层信息并导出合成 PNG。GIMP 打不开会直接报「Error loading PSD file: Unexpected end of file」——这正是下面第 5、6 条坑的发现方式。没有 gimp 时脚本会跳过。

### 实测结果

| 工具 | 结果 |
|---|---|
| `psd-tools` 1.28 | 读出全部 3 个图层、图层名，两个文字图层识别为 `TypeLayer` 且文本正确（`「你来了啊。」` / `别过来！`） |
| `Pillow` | 能打开并解码合成预览，与浏览器渲染一致 |
| **GIMP 2.10.34** | **成功打开**：3 个图层、名称/偏移/尺寸全对，合成渲染与预期逐像素一致 |
| Photopea（网页版 PS） | **能解析**：图层名、Unicode 名、`TySh`（识别为可编辑文字图层，缩略图显示 T 标记）、图层像素（它自己重新导出的 PSD 里像素逐字节一致）。但**画布不绘制**（见「已知限制」） |
| Photoshop 真机 | **未验证**（沙箱里没有 Photoshop） |

想自己复现一份样张 PSD（竖排 + 横排 + 空心字），用仓库里的脚本，不需要手工点界面：

```bash
node scripts/psd-sample.mjs          # 产出 gallery-test/psd/sample.psd 与 sample-composite.png
```

再用两个独立解析器校验：

```
$ python3 - <<'PY'
from psd_tools import PSDImage
psd = PSDImage.open('sample.psd')
for layer in psd.descendants():
    print(type(layer).__name__, repr(layer.name), getattr(layer, 'text', ''))
PY
TypeLayer '#1 对白｜「你来了啊。」' '「你来了啊。」'
TypeLayer '#2 对白｜别过来！' '别过来！'
```

## 已知限制

- 导出内容是**当前页原图尺寸**的一页；批量导出走「每页一个 PSD 再打包 ZIP」（两个入口都已实现）。
- 文字图层的字体/字号/行距等排版属性没有写进 `TySh`（只写了文本内容与必要的标准键），在 Photoshop 里改字后需要自己调字号与位置。
- **未做 Photoshop 真机打开验证**（本沙箱无 Photoshop）。已用 GIMP 2.10.34 真实打开并渲染验证，psd-tools / Pillow 两个独立解析器也能正确读取；Photopea 能完整解析但画布不绘制（见下条），故「Photoshop 里可直接改字」这一点仍是**未验证**。
- **Photopea（网页版 PS）画布不绘制本工具生成的 PSD**：它能读出图层名、文字图层标记和图层像素（自行重新导出后像素逐字节一致），但画布一片空白，控制台报 `EngineDict` / `ResourceDict` 读取异常——说明它对 TySh 描述符内部结构的要求比 Photoshop 更严。GIMP 渲染正常、Photopea 不渲染，差异点尚未定位。
