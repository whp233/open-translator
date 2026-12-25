# 补丁 v2 审核记录（open-translator-patch-v2.zip）

- 日期：2026-12-25
- 审核对象：外部提交的补丁包（`white-bubble.js` / `typeset-rules.js` / `marquee-undo.js` + `INTEGRATION.md`）
- 审核方式：逐模块与本仓库现有实现对照 + 在本仓库 7 页真实 benchmark 上复算 + 跑单测
- 结论：**部分采纳**。1 个模块整体不采纳（white-bubble），1 个模块改造后采纳（typeset-rules 的列数打分已落进生产路径），1 个模块与本仓库已有实现重复、不采纳但吸收其交互创意（marquee-undo）

---

## 0. 结论速览

| 模块 | 结论 | 依据 |
|---|---|---|
| `white-bubble.js` | **不整包替换**；其中「外环采样 + 边缘密度门控」值得搬到 worker 端 | 与本仓库「质量优先、全量交给 worker」的架构冲突；返回结构与调用方不一致；需要前端新增 per-box 掩码通道 |
| `typeset-rules.js` | **改造后采纳**：列数打分思想已落进 `web/js/layout/shape.js`；纯函数规则以 `web/js/typeset-rules.js` 收录并配单测；July 全局解码与纵中横压缩**暂不接入** | 「瘦长单列」的根因判断正确；July 码位全局套用会误伤正常文本；纵中横需要改竖排绘制路径 |
| `marquee-undo.js` | **不采纳**（与本仓库 `web/js/region-undo.js` 重复），但吸收「确认胶囊 + 图层开关」交互 | 历史记录格式与本仓库 `HistoryManager.pushBatch` 不兼容；per-patch 修图回滚所需数据模型本仓库不存在 |

---

## 1. white-bubble.js：为什么不能整包替换

补丁的判断是对的——旧版白泡判据确实宽松：

- 本仓库现版 `web/js/white-bubble.js`：框内 88% 椭圆采样、`luma>=225` 占比 ≥0.72 即判 flat（`whiteLuma:225 / bgMinLuma:225 / whiteRatioMin:0.72 / darkRatioMax:0.30`），
  淡网点、细集中线确实可能被误判成「纯白」而直接填白。
- 补丁换成「外环（掩码外 3~7px）亮度中位 ≥242、标准差 ≤6、高频边缘占比 ≤0.015」，并把直填范围收敛到「CTD 文字掩码膨胀 2px」，方向正确。

但**整包替换会破坏三处既有契约**：

1. **架构冲突（最关键）**。本仓库默认修图模式是 `inpaintMode: 'full'`：浏览器侧**不做**白泡直填，全部框走 worker 完整流程（见 `web/app.js:832` 的 `if (!targetIds && !fullAuto ...)`——浏览器直填只在 fast 模式生效）。
   补丁的价值集中在 fast 路径，而 fast 路径不是当前默认。直接替换等于在一条次要路径上做重构，风险收益不匹配。
2. **可撤销性冲突**。浏览器直填的像素写进 `localAutoCanvas`，是**叠加在模型层之上**的独立画布；而「智能框选撤回」是清 `auto/`、`paint/` 分层像素。两者叠加时撤回清不干净浏览器直填的像素，会留下无法撤回的成果。这是本仓库已知的架构毛刺，补丁没有触及。
3. **接口面不一致**。补丁版 `analyzeBubble` 返回 `{type, reason, bgLuma, ringStd, edgeRatio, bg}`，旧版返回 `{type, whiteRatio, darkRatio, bgLuma, total}`；`WHITE_BUBBLE_DEFAULTS` 的键也整体换了一套。
   当前调用方只有 `web/app.js` 与 `scripts/m0-browser-run.mjs`，二者只用 `route.stats`，短期不会炸；但 `scripts/m0-browser-run.mjs` 是 M0 度量基线的生成脚本，改判据会让 `gallery-test/reports` 的基线口径漂移，需要连带重跑基线。

另外，补丁要求 `masksByBoxId`（每个框一份 CTD 掩码）才能做「掩码收敛直填」。本仓库前端确实加载了页面级掩码图层（`web/app.js:618` → `canvas.loadLayerIfExists(page.maskFile, 'mask', maskCtx)`），所以技术上可以按框裁切出来，但需要新增一条「掩码 → per-box Uint8Array」的通道，补丁未包含。

**建议**：把「外环采样 + 边缘密度门控」作为**判据改进**搬到 `worker/server.py::_classify_bg`（worker 端本来就有掩码与极性判定，信息更全），而不是替换前端模块。本轮未实施，已记为后续项。

---

## 2. typeset-rules.js：判断成立的部分已落地

### 2.1 「自动排版总排成瘦长单列」——根因判断正确，已修

补丁指出 `shape.js` 里的 `n < best.n` 盲目追求最少列数。经核对本仓库 `web/js/layout/shape.js`，确实如此：

```js
const cost = n * 0.12 + fill * 1.6 + (res.cost || 0) * 0.25;   // 代价函数算得挺好
if (!best || n < best.n || (n === best.n && cand.cost < best.cost)) best = cand;  // 但被"列数少优先"直接覆盖
if (n >= 2 && fill < 0.35) break;                              // 填充率一低就提前收工
```

代价函数被算出来后又被 `n < best.n` 无条件覆盖，等于「只要单列装得下就一定单列」；再加上 `fill < 0.35` 的提前终止，胖气泡里的短文本会被压成一条瘦长竖列。

**已落地改造**（`web/js/layout/shape.js`）：

- 选列改为**按代价择优**（去掉 `n < best.n` 的覆盖）；
- 代价里加入补丁同款的「文字块胖瘦比 ↔ 气泡可用区胖瘦比」一致性惩罚 + 孤字列惩罚；
- 提前终止条件从「填充率低」改为「气泡已经放不下更多列」；
- 代价里的列数改用**实际用到的列数** `res.lines.length`（否则 DP 只用 1 列时也会按 n 计价）。

**实测**（7 页 benchmark 工程 `proj_my2bljoc_66d186`，68 个带剖面的框，`/workspace/work/measure_cols.mjs`）：

| 指标 | 修改前 | 修改后 |
|---|---:|---:|
| 竖排框走单列的比例 | 30/65 | **20/65** |
| 横向框走单列 | 2/3 | 2/3 |

即 10 个框从「瘦长单列」变成按气泡形状分列。

### 2.2 的/地/得 列首禁则——本仓库已有更稳的实现，不改

本仓库 `web/js/typeset.js` 已有：
- `PARTICLE_START = 的了着` + `PARTICLE_START_COST = 6.0`（重罚但允许在极窄框被挤）
- `AWKWARD_LINE_START = 的了着过地得吗呢吧啊呀嘛哦啦么` + `AWKWARD_START_COST`

也就是**软禁则**：能避开就避开，窄框装不下才被迫断开。补丁给的 `STRICT_HEAD_BAN` 是硬禁则集合，若直接塞进 `LINE_START_FORBIDDEN`，遇到连续「的/地/得」会把窄框顶到溢出。本仓库的选择更符合翻校实践，因此**保留软禁则**，把补丁的 `lintColumnBreaks` 作为**事后质检**收录（可单测，不参与断列决策）。

### 2.3 July 字体全角符号解码——默认不启用

补丁的 `JULY_PUNCT_MAP` 把 `ＡＳＤＱＷＥＺＸ１２３４５` 映射成 `！/！！/！！！/！？/〜/♡/♪/“/”`（教程 p.23）。
映射本身自洽，但有两个风险：

1. 这些码位在**普通文本**里就是全角字母/数字（如「１」「Ａ」），全局套用会把正常译文里的全角数字改成波浪号；
2. 补丁建议在 `src/translate/punct-lint.js` 里先调用——那会改变标点契约的**比较基线**（原文侧被解码后再与译文比对），等于把「字体编码」问题混进「标点一致率」指标。

**采纳方式**：以 `normalizeJulyPunct(text)` 形式收录进 `web/js/typeset-rules.js`，**按需调用**，不接入全局文本管线；文档里写明启用条件（确认使用 July 字体）。

### 2.4 数字纵中横压缩 / 符号缩进——规则收录，绘制接入留待后续

- `digitHorizontalScale`：2 位 0.72 / 3 位 0.56 / 4 位以上 0.45；
- `glyphAdvanceScale`：引号括号顿号等 0.8、竖排英文 0.5。

本仓库竖排是「一字一格」的绘制路径（`planVerticalGlyph` 逐 token 定位），要真正实现 2+ 位数字横排 + 压缩，需要改字形绘制路径，属于独立改动。本轮把规则作为可单测的纯函数收录，**不假装已经生效**。

### 2.5 行距 125%

教程的「自动行距 125%」与本仓库 `PRESETS`（dialogue 1.2 / thought 1.25 / shout 1.15）不完全一致。改全局默认行距会同时影响所有气泡的排版高度与溢出率，属于需要连带跑基准的产品级改动，本轮**未改**，只在 `AL_GROUP_DEFAULTS.autoLineHeight` 里保留该常量。

---

## 3. marquee-undo.js：与本仓库已有实现重复

本仓库已有 `web/js/region-undo.js`（本轮新增、已接前端与单测）：

| 维度 | 本仓库 region-undo.js | 补丁 marquee-undo.js |
|---|---|---|
| 命中规则 | 中心在选区内 **或** 重叠 ≥35% | 中心在选区内 **或** 重叠 ≥30% |
| 回滚对象 | 命中框的译文/备注/状态 + 该框 auto/paint 层像素 | 框 + inpaint 补丁 + 笔刷（per-object） |
| 历史记录 | `HistoryManager.pushBatch` 复合记录，`applyHistoryEntry` 支持 batch 逆序/正序回放 | `history.push({type:'marquee-undo', scope, plan})`——**与本仓库 HistoryManager 的记录格式不兼容**，直接塞进去不会被 `applyHistoryEntry` 正确回放 |
| 交互 | 框选后立即执行 + 画布高亮闪烁 | 弹出确认胶囊显示命中数量，确认后执行 |

两点关键差异说明补丁不能直接用：

1. **历史格式不兼容**。本仓库 `web/js/history.js` 的复合撤销走 `pushBatch()`，`applyHistoryEntry()` 按 `batch` 分支逆序/正序回放；补丁那条 `history.push(entry)` 记录会被当成普通条目处理，`Ctrl+Z` 不会恢复整次框选撤回。
2. **per-patch 修图回滚缺少数据模型**。补丁的 `scene.inpaintPatches` 假设每个修补补丁是独立对象；本仓库的修图成果是**整页 auto 层 PNG**（按框分区写入），没有"补丁对象"这层结构。本仓库的做法是按命中框的像素矩形清 auto/paint 层，效果等价且能落地。

**吸收的部分**：确认胶囊（先看命中数量再执行）与图层开关（只撤框 / 只撤修图 / 只撤笔刷）是好交互，本轮未实现，记为后续项。

---

## 4. 本轮实际改动清单（代码侧）

| 文件 | 改动 |
|---|---|
| `web/js/layout/shape.js` | 选列改为代价优先；加入胖瘦比一致性与孤字列惩罚；提前终止条件改为「放不下更多列」；代价按实际列数计 |
| `web/js/typeset-rules.js`（新增） | 收录 A.L.Group 规则纯函数（July 解码 / 数字纵中横缩放 / 符号缩进 / 列首禁则质检 / 平衡列数近似模型 / 字体映射表），并在文件头写明每条规则的采纳状态 |
| `test/typeset-rules.test.js`（新增） | 7 条单测：July 解码、数字缩放、字距系数、列首禁则质检、胖瘦比选列、宽扁气泡不再单列、窄高气泡仍单列 |
| `src/translate/punct-lint.js` | 新增「拖长音额度」：原文的拖长音符号 `ー`（非片假名词内）允许译文用破折号表达，不再判为多标点；破折号形状仍严格比对 |
| `test/punct-lint.test.js` | 补拖长音额度单测 |
| `scripts/bench-manga.mjs` | `--restat` 扩展到全部页面（不再只补跳过页），每页都能拿到修图统计；表格增加「重墨平涂」列 |
| `web/app.js` | 修图状态栏显示「重墨平涂」计数 |

单测：`npm test` → **106/106 通过**（修改前 98/98）。

---

## 5. 剩余跟进项（不在本轮范围）

1. 把「外环采样 + 边缘密度门控」搬进 `worker/server.py::_classify_bg`，替代内缩 12% 核心区的采样（信息更全，且不受前端直填路径限制）。
2. 浏览器直填层（`localAutoCanvas`）与「智能框选撤回」的可撤销性对齐：要么直填像素写进 auto 层，要么撤回时一并清掉。
3. 框选撤回的确认胶囊 + 图层开关交互。
4. 竖排 2+ 位数字横排 + 压缩（纵中横）绘制路径改造。
5. 是否把默认行距统一到 125%（需连带跑 7 页基准看溢出率）。
