# 补丁 v3 审核记录（open-translator-patch-v3.zip）

- 日期：2026-12-25
- 审核对象：外部提交的补丁包（`white-bubble.js` / `shape-v2.js` / `llm-layout-director.js` + `package.json`）
- 审核方式：逐模块与本仓库现有实现对照 + 在 7 页真实 benchmark 工程（`proj_my2bljoc_66d186`，68 个带剖面的框）上用真实像素复算 + 跑单测
- 结论：**收录 3 个模块并补适配与单测，不接入生产路径**。三个模块都带接口/口径差异，直接落生产会破前端导入、漂移 M0 基线、改变译文输出契约

---

## 0. 结论速览

| 模块 | 结论 | 依据 |
|---|---|---|
| `white-bubble.js`（v3） | **收录为 `web/js/white-bubble-v3.js`，不替换生产模块**；三处接口退化已记录 | 与 v1 是两套判据（不是新旧版本），68 框上判定只有 37/68 一致；整包替换会破 `web/app.js` 的 `routeAndFillBubbles` 导入，并让 `scripts/m0-browser-run.mjs` 的 M0 基线口径漂移 |
| `shape-v2.js` | **收录为 `web/js/layout/shape-v2.js`**，规则与 `typeset-rules.js` 去重；不接生产 | 它要修的「瘦长单列」上一轮已修进生产 `shape.js`；它用椭圆近似替换真实轮廓剖面，接生产是精度降级 |
| `llm-layout-director.js` | **收录为 `web/js/llm-layout-director.js`**，修正字段名/阈值/跨页匹配；不接生产 | 三处硬缺陷（字段名错、面积阈值抓不到、跨页比较）；接生产要改 `/api/translate` 输出契约 |

---

## 1. 复现方法（本轮所有数字的来源）

```bash
# 一条命令复现本轮全部对比数字
python3 scripts/compare-inpaint-routes.py projects/proj_my2bljoc_66d186
```

脚本用 PIL 解码原图与页面级掩码到临时目录，再调 `scripts/lib/compare-routes.mjs` 跑两套判据并打印分布、一致率、漂移明细与碎片框命中率。

数据：`projects/proj_my2bljoc_66d186`（7 页，原图 838×1224，68 框全部带 `shape.profile`）。

**踩坑提醒**：`project.json` 里 `page.width/height` 是 **0**（老工程走的是不写尺寸的入库路径），任何离线度量脚本若从这里取页宽高都会退化成 0 像素框，判据全部失真。本轮统计用的是原图真实尺寸。

---

## 2. white-bubble v3：与 v1 是两套判据，不是版本迭代

### 2.1 实测对比（68 框，真实像素 + 页面级掩码裁成 per-box 掩码）

| 判据 | 分布 |
|---|---|
| v1（生产，框内 88% 椭圆采样） | flat 40 / texture 28 |
| v3（外环采样 + 方差门控，**带** per-box 掩码） | flat_white 23 / texture_manga 27 / complex_redraw 17 / **flat_dark 1** |
| v3（外环采样，**无**掩码） | flat_white 1 / texture_manga 4 / complex_redraw 63 |

- **判定一致仅 37/68（54%）** → 两套判据在同一批真实页上分歧过半，整包替换必然要重跑 M0 基线口径。
- **掩码通道是硬前提，不是可选项**：没有 per-box 文字掩码时，外环采样落在文字上，63/68 直接判 `complex_redraw`（噪声来源是笔画边缘，不是背景）。

### 2.2 v3 的真实增量：flat_dark 精确命中 1 框

7 页里唯一命中 `flat_dark` 的是第 07 页 `b_17`「咖啡店」（黑底反白字）：外环 `bgLuma=10`、`std=1.76`，掩码直填 2760 px。v1 对同一框的判据是 `whiteRatio=0.35 / darkRatio=0.47` → texture，**完全看不出是黑底**。

这正是补丁要打的场景，也正是本仓库已知缺口（`docs/INPAINT_V2_2026-12-25.md` §7.4：通用 LaMa 512 在黑底白字上会复原文字，残字率 12.23%）。**结论：v3 的 flat_dark 判据值得搬到 worker 端 `_classify_bg`，而不是放在浏览器直填里。**

### 2.3 整包替换会破的三处契约

1. **前端导入直接崩**：v3 删掉了 `routeAndFillBubbles`，而 `web/app.js:12` 与 `scripts/m0-browser-run.mjs:67` 正在用它。
2. **M0 基线口径漂移**：`scripts/m0-browser-run.mjs` 是基线生成脚本，换判据后 `gallery-test/reports` 的基线必须连带重跑。
3. **浏览器直填本就非默认路径**：默认 `inpaintMode:'full'`（见 `docs/INPAINT_V2_2026-12-25.md` §四）跳过浏览器直填，所有框走 worker 完整流程。为一条次要路径替换生产模块，风险收益不匹配。

### 2.4 收录时记录的两处退化（未改算法）

- **框过紧 → 外环无采样点**：文字掩码几乎占满框时，`analyzeRingBackground` 返回 `valid:false`（`std=999`）→ 路由退化为 `texture_manga`。真实碎片框「一」「奶」正落在此情形（v1 反而判 flat）。
- **complex_redraw 占比高**：17/68 判为需高阶重绘，本仓库这类框走 worker LaMa 流水线，浏览器侧无对应后端。

---

## 3. shape-v2：三条声称的修复，两条已过时

| 补丁声称修复的问题 | 本仓库现状 |
|---|---|
| ① `n < best.n` 盲目追求最少列 → 胖气泡被压成瘦长单列 | **上一轮已修**：`web/js/layout/shape.js` 已改为代价择优（胖瘦比一致性 + 孤字列惩罚），见 `docs/PATCH_REVIEW_2026-12-25.md` §2.1。补丁此处无增量 |
| ② 全局 `H = min(各列可用高度)` 一刀切 | **仍然存在**：生产 `shape.js` 里 `H = Math.min(H, len)` 仍是跨列取最小。这是真缺口 |
| ③ 优先采纳 LLM 语义预断行 | 生产 DP 断行（`typeset.js`）已有软禁则；LLM 预断行是新能力，但要配合 llm-layout-director 一起接 |

**更关键的一点**：shape-v2 用**椭圆近似** `columnSpanInBubble` 估算每列可用高度，而生产 `shape.js` 用 `worker/segment.py` 算出的**真实气泡轮廓剖面**（`profile.yTop/yBot`，68/68 框都有）。补丁自己的注释也写了「实际接入时直接使用 segment.py 的 profile[col]」。**直接把 shape-v2 接进生产等于把真实剖面降级成椭圆近似。**

**去重**：`HEAD_BAN` 与 `digitHorizontalScale` 与 `web/js/typeset-rules.js` 的 `STRICT_HEAD_BAN` / `digitHorizontalScale` **完全同值**，已改为直接复用，避免仓库里存在两套「同值不同源」的规则。

---

## 4. llm-layout-director：能力新，但有三处硬缺陷

1. **字段名不对**：补丁读 `b.zh / b.jp`，本仓库框模型是 `translatedText / originalText`。按补丁原样跑，`flagFragmentBoxes` 在真实 68 框上命中 **0**（取不到文本，长度恒为 0）。已按 `translatedText → zh → originalText → jp` 顺序兼容取值。
2. **面积阈值抓不到真实碎片**：补丁默认 `maxFragArea=0.0045`（占整页 0.45%）。本仓库 3 个真实单字框面积是 `0.0048`（哟）、`0.0076`（奶）、`0.0176`（一）——**全部超阈，默认值一个都抓不到**。放宽到 0.02 后命中「奶」（→ 邻居「奶奶」）与「一」，而「哟」因无邻居包含该字不被误伤。已把默认改为 0.02 并单测固化。
3. **跨页比较**：邻居查找用归一化坐标，而框坐标是**页内**归一化值，跨页比较没有意义（补丁原实现会把另一页的框当邻居）。已加 `pageId/page` 隔离。

**另有一处策略冲突**：`parseLayoutIntent` 的列首校验用的是**硬禁则**（`STRICT_HEAD_BAN`），与生产 `typeset.js` 的**软禁则**策略不同——「了」在禁则集合内，LLM 若把「了」单独成行，整组断行会被丢弃（连带丢掉 LLM 的全部断行）。已在单测里固化为已知局限，未改行为。

**不接生产的原因**：`buildLayoutDirectorInstruction` 一旦并入翻译请求，`/api/translate` 的输出契约就要变（`translations` 条目需额外带 `role/lines/scaleBias/emphasis/keepRaw`）。现有标点闭环（`src/translate/punct-loop.js`）、质量门（`src/pipeline/quality.js`）都按现行契约工作，属于需要单独评估的契约变更。

---

## 5. 本轮实际改动清单

| 文件 | 改动 |
|---|---|
| `web/js/white-bubble-v3.js`（新增） | 收录 v3 判据（外环采样 / 四路路由 / 掩码收敛直填），加接入前置条件与已知局限说明 |
| `web/js/layout/shape-v2.js`（新增） | 收录语义断列 + 每列独立字号二分 + legacy 对照模型；`HEAD_BAN`/`digitHorizontalScale` 改为复用 `typeset-rules.js` |
| `web/js/llm-layout-director.js`（新增） | 收录导演 prompt / 意图解析 / 碎片框过滤；修正字段名、面积阈值、跨页匹配；规则集与 `typeset-rules.js` 去重 |
| `test/white-bubble-v3.test.js`（新增） | 8 条：像素换算、外环采样、四路路由（flat_white/flat_dark/complex_redraw）、掩码直填、无掩码退化、掩码占满框退化 |
| `test/shape-v2.test.js`（新增） | 10 条：规则去重、语义分词、数量词绑定、禁则审计、椭圆高度、字号二分、LLM 断行优先、scaleBias、legacy 基线 |
| `test/llm-layout-director.test.js`（新增） | 12 条：prompt 字段、意图解析（采纳/丢字/禁则/回退）、字段兼容、碎片框命中与不误伤、阈值实测、跨页隔离 |

单测：`npm test` → **136/136 通过**（修改前 106/106）。

---

## 6. 剩余跟进项（不在本轮范围）

1. 把 v3 的 `flat_dark` 判据搬到 `worker/server.py::_classify_bg`（worker 端有掩码与极性，信息更全），直接打本仓库已知缺口「黑底白字被 LaMa 复原」。
2. 生产 `shape.js` 的跨列 `H = min(...)` 是否改为「每列各自用轮廓内真实高度并独立居中」——这是补丁里唯一仍然成立的排版缺口。
3. `/api/translate` 输出契约扩展（排版意图字段）需要单独立项：标点闭环、质量门、缓存指纹（`src/storage/model-cache.js`）都要跟着评估。
4. `project.json` 的 `page.width/height` 为 0 的老工程入库路径需要修，否则任何离线度量脚本都会退化。
