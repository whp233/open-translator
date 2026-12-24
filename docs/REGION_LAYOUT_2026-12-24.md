# 气泡区域化与形状感知排版 v2（2026-12-24 实施记录）

对应方案：`docs/REFACTOR_PLAN_2026-12-24.md`。本文件记录这一轮实际落地了什么、怎么用、实测数字与未做完的部分。

## 1. 数据模型（region）

region = 文字块（2D 邻近聚类 + 气泡 owner 分组）+ 气泡轮廓（近白连通域填充 + 安全区腐蚀）。
写回工程后每个框新增字段：

- `shape.kind`: `bubble | none`（`none` = 压在画面上/轮廓不自洽，自动走描边+白色光晕）
- `shape.polygon`: 归一化轮廓多边形
- `shape.profile`: 列/行剖面 `{step, w, h, yTop[], yBot[], xLeft[], xRight[]}`（相对外接矩形像素）
- `shape.safeRect` / `shape.margin`: 安全区尺寸与腐蚀边距
- `src`: `{glyphH, cols, dir, components}` 原文排版度量（`glyphH` 作为字号基准）
- `scope`: `in | out | cross`（框内/框外/跨框）
- `kind`: `speech | sfx`
- `labelIndex`: 区域在整页 label map 中的编号（1 起，最多 255）
- 页面级 `regionsFile`: `regions/<pageId>_regions.png`（8-bit 灰度 label map）

旧工程没有 `shape.profile` 时，排版自动回退矩形 v1 路径（`hasShapeProfile` 分派）。

## 2. 分割实现（`worker/segment.py`，纯 CV，无新模型）

1. `_bubble_owner_map`: 近白连通域（`WHITE_THR=215`）→ 闭运算 → 外轮廓填充 → owner map；
2. `_pick_ink`: CTD 掩码（膨胀过）∩ 深/浅色像素按「像一堆独立的字」还原真实字形；
3. `_ink_blocks`: 先 2D 邻近聚合，再按 owner map 全局合并（**同 owner = 同气泡 = 同一 region**）；
   不再用「列间距/对齐」启发式投票切框——实测那会把单气泡 3 列误拆成 3 个 region，写脏 textOrder 与译文；
   只有当框内文字块属于不同 owner（真并框）才拆成多个 region；
4. `_safe_mask` / `_profiles`: 距离变换取安全区（`max(3px, 6%×短边)+2`），剖面每列/行取「文字所在的那一段」（`_pick_run` 引导）；
5. `_keep_component_near_ink` + `_shape_coherent`: 轮廓粘连相邻白区时只保留覆盖墨迹最多的连通块；
   若剖面仍有**完全断开**的相邻列段（两颗气泡粘成一坨），降级为 `kind=none`（矩形 + 光晕路由），不硬按气泡排字。

7 页测试稿实测：63 框 → 63 region，0 拆分；`bubble` 56 / `none` 7（含 1 个刊头 logo 与 1 处粘连气泡）。

## 3. 接线

- `worker/server.py`: 新增 `POST /segment`（`imageBase64`, `maskBase64`, `boxes` → `regions/splits/stats/labelMapDataUrl`），不加载任何模型；
- `src/worker/vision-client.js`: `segmentWithWorker()`；
- `src/regions.js`: `applyRegionsToBoxes()`（纯函数，单测见 `test/regions.test.js`）；一框多 region 时按列数切原文、按 inkShare 切译文并标 `needsReview`；
- `src/server.js`: `POST /api/worker/segment`（保留译文重建区域）；`/api/worker/detect` 切框后**自动**调用 `/segment`，失败不阻塞切框；
- `src/storage/project-store.js`: 新增 `regions` 图层（`regionsFile`，含撤回/恢复/删页归档）；
- `web/index.html` + `web/app.js`: 批量菜单新增「重识气泡区域（保留译文）」（`runSegmentStage`），自动更新 `box.shape` 并重新适框字号。
- 离线批处理：`python3 scripts/regions.py <project_dir> --write [--debug-dir DIR]`。

## 4. 排版 v2（`web/js/layout/shape.js` + `web/js/typeset.js`）

- `layoutInShape`: 枚举列数 n，列中心沿气泡列轴加权质心排布，块取所有列可用高度的最小值；
  每列在自身的 `[yTop,yBot]` 内居中（替代「所有列共用一条中心线」）；断列继续复用 `layoutParagraphTokens` DP（禁则/词边界/标点挤压/孤列罚）；
- `autoFitBoxFontShape`: 基准字号 `fs0 = src.glyphH / 0.88`（em → 墨迹字高），在 `[0.55×, 1.25×]` 搜索，写 `box.layout = {fontSize, fit: auto|shrunk|grown|manual, fill, cols}` 与 `box.layoutOverflow`；
- `drawTypesetTextShape`: 返回 `{overflow, violations, cellsTotal, cellsOut, cols}`——形状越界字格数与断行违规（列首「的/了/着」、列首标点、孤字列）供度量使用；
- 列首「的/了/着」代价从 0.75 提到 6.0（原有软禁则之外的重罚；极窄框无法避开时仍可排，但会被度量标出）；
- `shape.kind === 'none'` 自动 `depth ≥ 2`（投影 + 白色光晕），不改框数据。

## 5. 修图（`worker/server.py` inpaint）

- 有 `shape.polygon` 且非 `none` 时：擦除掩码裁剪到气泡多边形内部（不再整块矩形擦，避免伤到分格线/描边/人物）；
- 纯色气泡修完做**残字自检**：区域内仍残留的孤立深色连通域（排除描边与大块人物）补进擦除；
- 返回 `stats.shapeClipped` / `stats.residualRepaired`。背景模型路由（LaMa）沿用原有实现，未重写。

## 6. 度量 v2（`scripts/render-pages.mjs` + `scripts/shape-report.py`）

```bash
node scripts/render-pages.mjs projects/proj_my109ji1_83376a --out work/render --font-dir '<组字体目录>'
python3 scripts/shape-report.py projects/proj_my109ji1_83376a work/render [--json out.json]
```

指标与口径：
- **形状溢出**：layout 无效或字格落在列安全区外（`cellsOut>0`）的框数；
- **压画率**：`<page>.text.png` 的文字墨迹像素落在本框 label map 区域之外的比例（>3% 记超标框）；
- **字号偏差**：`|fontSize×0.88 − srcGlyphH| / srcGlyphH`（em 尺寸换算成实际字高再比）；
- **断行违规**：列首助词/标点/孤字列（第 0 列开头是原文自然起点，不算违规）；
- **残字率**：`auto` 层（RGBA 补丁合成到原图）在「CTD 文字掩码 ∩ 气泡区域」内的墨迹量 / 修图前同口径墨迹量；文字极性按气泡底色定（白底黑字 / 黑底白字）；
- **译文长度比**：译文字数 / 原文字数（>1.4 仅标记）。

### 7 页测试稿基线（2026-12-24，render_v7）

| 指标 | 结果 | 门槛 | 判定 |
|---|---|---|---|
| 形状溢出 | 0 / 63 框 | 0 | PASS |
| 压画率 | 超标 0 框（中位 0.00%） | ≤3% 框超标 | PASS |
| 字号偏差 | 中位 1.5%，>30% 5 框 | 中位 ≤15% | PASS（5 框进复核） |
| 断行违规 | 1 框（04#b_1 列首「着」） | 0 | FAIL（待优化/接受） |
| 残字率 | 中位 0.0%，>2% 4 框 | ≤2% | PASS（4 框中 07 页 3 框以黑底白字为主，口径需再核） |
| fit 分布 | auto 58 / grown 2 / shrunk 3 | — | — |

说明与已知限制：
- 指标是**实测**（本机无头 Chromium + 真实排版引擎渲染），不是人工标注黄金集；
- 7 页测试稿没有 region/拟声/框内外的标注基线，「归属正确率」未测；
- `none` 7 框中有 3 框是粘连轮廓/刊头降级，视觉可读但形状美观度不如气泡排字；
- 07 页仍有 OCR/翻译层面的病句（「是谁叫对她说…」等），属 P4 OCR 与翻译链路，未在本轮范围内；
- 04#b_1 的列首「着」在气泡容量约束下无更优断点，保留并由度量标出，等待前端复核高亮（P5）承接。

## 7. 未完成（后续）

- P5 UI：`layoutOverflow` / `needsReview` / 断行违规的框高亮与一键复核；形状手动编辑；
- P4 OCR 区域化（ruby 几何过滤、按 region 裁剪、跨框句合并）；
- 修图背景模型路由单一实现（删除/降级 `web/js/white-bubble.js`）；
- 黄金集标注与 m0-metrics 的衔接；
- `layout: {cols}` 前端编辑缓存（手动拖动后 `fit='manual'` 不被覆盖，字段已约定未全接）。