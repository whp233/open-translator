# 补丁接入记录：Workstream A（open-translator-singularity-bundle.zip）

- 日期：2026-12-27
- 来源：外部补丁 `open-translator-singularity-bundle.zip`（补丁 + 6 个文件副本 + DEPLOY.md）
- 补丁基准：`05f2ea3`（`whp233/open-translator` 的 origin/main）
- 落地分支：`feat/singularity-updates`
- 结论：**逐模块采纳 + 2 处适配 + 1 项功能补线**；无整包替换

---

## 1. 接入前复核：基准对不上，先同步主干

补丁说明写明基准是 `05f2ea3`，而本仓库克隆的 `origin/main` 停在 `eb44e88`——差了 8 个提交
（`94d31a8` batch-preview、`dc05cb9` translate 提示词、`ea81da2` batch 错误面板、
`ee6a09c` typeset/white-bubble、`23b57e1` 接受跳页、`05f2ea3` 本地 OCR 裁图）。

第一反应是「补丁来自另一条分支」，用 GitHub API 核对后确认是**本地克隆陈旧**，不是分叉：
上游 `main` 的 HEAD 就是 `05f2ea3`，且 `a0e6c51`（本仓库当时的 HEAD）是它的祖先。
`git fetch` 在本沙箱要用 `http.version=HTTP/1.1` 才连得通。

同步后 `git apply --check` 对补丁 6 个文件**全部零冲突**，说明补丁与主干对得很齐。

**基线单测数更正**：DEPLOY.md 写「基准预期 192/192」，实测 `05f2ea3` 的基线是 **185/185**，
192 是**打补丁之后**的数（185 + 补丁自带 7 条用例）。差 7 条，别当成基线回归。

## 2. 逐模块评审

| # | 模块 | 外部补丁做了什么 | 本仓库现状 | 结论 |
|---|---|---|---|---|
| M1 | `src/server.js` | `/api/translate` 支持 `force`；局部重翻时把整页对白当上下文透传 | 无 `force`；局部重翻只把目标框送模型 | **采纳 + 补客户端接线** |
| M2 | `web/app.js` | `saveProjectNow` 串行化 + `editVer` 版本护栏；切页保存失败不再静默跳页 | 保存无串行化；保存中出错会被 `.catch(() => {})` 吞掉后照常切页 | **采纳** |
| M3 | `web/js/history.js` | `undoBox` 从最新记录往前找；新增 `peekUndo/peekRedo` | `undoBox` 用 `findIndex`（找**最旧**），而 `lastEntryForBox` 已是从最新往前找 | **采纳** |
| M4 | `web/js/typeset.js` | 放宽 `title/sfx/shout` 与大号气泡的字号上限 | 上限 26/36px | **采纳** |
| M5 | `web/js/typeset.js` | 字体缺竖排呈现形时用几何图元回退标点 | 只回退「原字 + 旋转 90°」 | **采纳 + 补回归护栏** |
| M6 | `web/js/typeset.js` | 新增 `computeExpandedTextBox`（白泡内安全扩框） | 无 | **采纳，但不接渲染路径** |
| M7 | `web/js/psd-export.js` | 新增零依赖分层 PSD 导出（栅格文字层 + `luni` 中文层名） | ADR-19 已于 2026-12-24 撤回 | **有条件采纳（只收模块，不接 UI）** |

### M1 翻译：补上的那根线才是重点

补丁给服务端加了 `force`，但**前端从头到尾没发过这个字段**——功能等于没上线。
更要命的是现状本身就是个 bug：`/api/translate` 按「原文 + 上下文指纹」查缓存，
用户点「重翻此框」时原文没改、上下文没变 → **缓存必然命中 → 0 次模型调用 → 译文原样返回**，
按钮按下去等于没按。

适配：`web/app.js` 的 `runTranslateStage` 在 `targetIds` 非空（即用户显式点了某一框的重翻）时
带 `force: true`；**整页重跑仍然走缓存复用**，不破坏 ADR-20「撤回后重跑不重复计费」。

服务端侧 `isPartial` 的判定是对的：`allPageBoxes = body.boxes` 是前端传来的整页气泡，
`missing` 只是待翻的那几框，于是 `translateMangaBoxes` 拿到 `targetIds` → 走
`pageFullLinesContext` 分支 → 模型能看见全页对白再翻这一框（否则单框重翻是「盲翻」，
人称与术语全靠猜）。

新增 `test/translate-context.test.js` 用假云端把这条链路钉死：整页首翻 1 次调用 →
整页重跑 0 次调用 → 局部重翻不带 force 命中缓存 0 次调用 → 带 force 才真的再调 1 次，
且这次请求的 `bubbles` 只有目标框、`pageFullLinesContext` 是全页 3 框 → force 之后整页重跑
仍是 0 次调用（缓存已刷新）。

### M3 单框撤回：补丁修的是一个真 bug，而且仓库里已有反证

`lastEntryForBox`（气泡卡片「撤回」按钮的提示文案）**本来就是从最新往前找**，
`undoBox` 却用 `findIndex` 找最旧——同一个框改三次，点「撤回」退回的是第一次而不是最后一次。
两处语义打架，补片把 `undoBox` 改成倒序扫，与既有文案逻辑对齐。采纳。

### M4 字号上限：放宽了，但基准上打不出水花

新上限（title 120 / shout 96 / 对话 34~60）仍受 `fitsInsideBox` 硬约束兜底。
7 页真实 benchmark（63 个框）实测：**改前改后 63 框字号一个都没变，溢出都是 0**——
因为这些框都是 dialogue/sfx 预设且受 0.42/0.45 比例约束，新上限只对 `title` 预设与超大框生效，
而基准里没有 title 框。所以这条改动**在基准上未被覆盖**，只能靠单测守住（补丁自带用例已覆盖）。

### M5 竖排标点几何回退：补丁没测到的坑，我补上了

补丁只在 `drawGeometricVerticalPunct` 本体上测了「画不画得出来」，
**没测它被嵌进绘制循环后会不会把同段其余文字吃掉**。而矩形排版路径里
几何分支用的是 `return`（形状排版路径用 `continue`）——一旦哪天这个 `forEach` 被改成
`for` 循环，`return` 就会中断整段文字。

补了两条护栏并做了变异验证：把 `col.forEach` 改成「只画前 2 个 token」模拟丢字，
新用例如期失败；改回后恢复全绿。另加一条「几何图元不越出字格」。

**一处我自己改错又改回来的地方**：我一度把 `planVerticalGlyph` 的 `dx/dy` 一起传给几何绘制，
想让句读点对齐 ADR-18 的「贴字格右上角」。实测那组位移是按**原字墨迹盒**算的
（浏览器里 `dx≈+0.42字号、dy≈-0.62字号`），叠到本来就自带偏移的几何图元上会把标点**推出字格**。
已回退，改为在代码注释里写清「几何图元自带偏移，不要再叠 dx/dy」。
代价是几何回退的句读点没有严格贴右缘（只保证不出格、不豆腐块），记在下面的已知局限里。

### M6 computeExpandedTextBox：收下，但明确不接渲染路径

它依赖 `estimateSafeExpandedRect`（本仓库 `web/js/white-bubble.js` 已有，补丁基准也对得上）。
接进每帧重绘就意味着整页 `getImageData`，收益不明而开销确定，补丁自己也标了这条限制。
按补丁口径收为「已封装就绪的公开接口」，不接生产渲染路径，单测守住回退行为。

### M7 PSD 导出：把 ADR-19 的边界重新划一次

仓库在 2026-12-24 按用户指示撤下了 PSD 工程导出（`web/js/psd-writer.js` 连同脚本、测试、文档），
ADR-19 写明「若要恢复须重新评估并修订 ADR」。

本次重新评估的结论：

- 补丁给的 `web/js/psd-export.js` 是**另一套实现**——栅格化文字层（不写 `TySh` 描述符），
  避开了被撤回那版「Photopea 能解析但画布不绘制」的雷区；
- 它是**自包含新文件**，不接 UI、不被任何生产代码 import，删掉不影响任何路径；
- 产物可以**用第三方解析器独立验证**（下面第 3 节）。

所以：收录模块与单测，**不接「导出 PSD」按钮**，ADR-19 改写为「核心模块已收录、UI 未接」。
文字层是栅格层，不是 Photoshop 原生可编辑文字图层——这一点在模块头注释里写明了。
如果不要这个模块，`git rm web/js/psd-export.js test/workstream-a.test.js` 即可摘干净。

## 3. 验证记录

| 项目 | 方法 | 结果 |
|---|---|---|
| 单测 | `npm test` | 基准 185/185 → 补丁后 192/192 → 加评审用例后 **198/198** |
| 翻译 force / 整页上下文 | 新增 `test/translate-context.test.js`（假云端 HTTP） | 5 条断言全过，覆盖「不 force 不调用 / force 才调用 / 只翻目标框但带整页上下文 / force 后缓存已刷新」 |
| 几何标点不丢字 | 新增用例 + **变异验证**（故意改成丢字 → 用例如期失败 → 还原 → 全绿） | 护栏有效 |
| 7 页真实渲染基准 | `scripts/bench-render.mjs --project projects/proj_my109ji1_83376a` | 改前/改后均 **溢出 0 / JS 错误 0 / 字体 7/7 加载**；63 框字号 **0 处变化** |
| M0 五指标 | `scripts/m0-browser-run.mjs` + `verify-report.mjs` | 与仓库基线**逐项相同**（84.21% / 87.50% / 0.00% / 0.00% / 1.27%） |
| 界面冒烟 | `scripts/ui-smoke.mjs` | 改前改后**同样 25 项检查 / 6 项失败 / 0 个 JS 报错**，失败项完全一致（见下） |
| PSD 产物 | **Pillow 12.2.0 独立解析** + 从零手写的 `luni` 解析器 | 能打开、4 图层、trim 边界正确、合成预览像素正确、中文层名 `原图/修图底图/嵌字·对白1/拟声词·Bang` 正确、opacity 与可见位正确 |

PSD 那条可以自己复跑（脚本已入库，刻意不引用 `web/js/psd-export.js` 自己的解析器——
自己写自己验只是自洽）：

```bash
node scripts/psd-sample.mjs /tmp/psd-sample.psd
python3 scripts/psd-verify.py /tmp/psd-sample.psd
```

界面冒烟那 6 项失败**不是本次改动引入的**：基准（stash 掉全部改动）跑出来是同一批失败。
它们来自环境与工程状态，不是代码：smoke 脚本期望加载 3 页的「样张」工程，而
`projects/` 里最近被改的是 7 页的 benchmark 工程（队列数、待复核页数因此对不上）；
「修图阶段」失败是因为沙箱里没有视觉节点（`:8765` 不通）。
基准对照必须 stash 后单独跑——smoke 脚本会改工程状态（接受气泡、落盘 autoInpaint），
重复跑结果会漂移。

## 4. 本轮相对原补丁的改动

| 文件 | 改动 | 原因 |
|---|---|---|
| `web/app.js` | 局部重翻（`targetIds` 非空）时带 `force: true` | 补丁只做了服务端，客户端不发 → 「重翻此框」是空操作 |
| `src/server.js` | `Boolean(body.force)`（补丁写的是 `=== true`） | 与同文件 OCR 的 `force` 语义保持一致 |
| `web/js/typeset.js` | 注释写清「几何图元自带偏移，不要叠 dx/dy」 | 评审中发现叠上去会推出字格 |
| `test/workstream-a.test.js` | 补 5 条用例（不丢字 ×2 / 不越格 / geometricFallback 标记 / 中文层名双写） | 补丁的用例没覆盖到这些 |
| `test/translate-context.test.js` | 新增（服务端链路） | 补丁没有任何服务端用例 |
| `docs/PATCH_REVIEW_2026-12-27.md` | 新增 | 本文件 |

## 5. 未验证 / 已知局限

1. **PSD 未在 Photoshop / Photopea 真机验证**：只用 Pillow 独立解析确认了二进制结构与图层元数据，
   栅格文字层的真机表现未知。
2. **几何竖排标点的句读点未严格贴字格右缘**：回退图元只保证不出格、不豆腐块，
   与 ADR-18「句读点贴右上角」有细微差距（仅在字体缺竖排呈现形时出现）。
3. **字号上限的放宽在 7 页基准上未被覆盖**（基准无 title 预设框），只有单测守着。
4. **翻译 force 未在真实云端 Key 上跑过**：测试用假云端验证了调用次数与请求体，
   没有真实计费与真实译文质量数据。
5. **界面冒烟的 6 项失败未修**：属于既有的环境/工程状态问题，不在本次范围。
6. **Workstream B（`worker/` 并行线）不在本包内**：按 DEPLOY.md 的说法，本沙箱拿不到
   `open-translator-worker-singularity.patch`，未处理。

## 6. 回滚方式

本轮改动集中在 `feat/singularity-updates` 分支，主干未动。要撤：
```bash
git push origin --delete feat/singularity-updates
```
若只要摘掉 PSD 模块：`git rm web/js/psd-export.js` 并删掉 `test/workstream-a.test.js` 中
PSD 相关的两条用例。
