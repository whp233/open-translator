# Open Translator

> 轻量级漫画 / 同人汉化工作台：**浏览器是唯一的几何与渲染真相源**，Node 3210 负责工程存储与云端代理，视觉节点只做纯张量函数。
> 架构与取舍以 [docs/DECISIONS_2026-12-16.md](docs/DECISIONS_2026-12-16.md) 为准；开发前先读 [CLAUDE.md](CLAUDE.md)。

![工作台界面](docs/screenshots/studio-light.png)

## 现在是什么样

- **队列 + 复核的工作台**：左侧页面队列（「待复核」筛选 + 每页存疑/未译/待校计数），画布上方四步流程条，中间画布详情，右侧翻校 / 排版 / 术语面板；键盘 J/K 切框、A 标已校并跳下一框、Q 标存疑、Shift+A（或「接受」按钮）接受本页；支持浅色（默认）与深色，并可在设置里切换「界面风格」：**Studio（新版默认）** 或 **经典（Editorial 纸感）**。
- **浏览器零传输修图**：纯白气泡由浏览器直接分类并像素级填白（`web/js/white-bubble.js`），0 次模型调用；网点 / 纹理 / 拟声框才需要视觉节点。
- **云端 OCR + 翻译**：默认逐泡（逐块）识别保证归属与准确率（视觉节点只列拆不拆行、单框复读/截断保护并在截断判空后补 1 次、裁图缓存、空白跳过、无对白页自动跳过、单框重识）；设置里可选“批量拼版 OCR（实验）”把一框一块的页面拼成一张少计费页（段落数不符自动退回逐块，实测真实本子不稳）；整页上下文初翻、术语表与作品背景；键值只留在本机浏览器或服务端 `.env`。
- **手机算力懒人接入（电脑侧已实现）**：设置里点「连接手机（扫码配对）」出二维码，手机 App 扫码后自动登记节点、从电脑局域网下载模型（CTD/LaMa）并自动回填节点地址与令牌；安卓 App 裁剪移植与真机联测待做（见 `docs/PHONE_NODE_DESIGN.md`）。
- **漫画气泡断行引擎**：竖排/横排共用动态规划断行——中文词边界（Intl.Segmenter）、禁则（行首不落句读、行尾不放开括号）、标点优先断句、列/行均衡避免孤字、行尾标点可压缩、译文里换行可手动断列；浏览器绘制与 M0 度量共用同一引擎（见 `docs/TYPESETTING.md`）。
- **竖排标点按表处理**：引号/括号转 90° 并贴字格右缘、句读点贴右上角并挤半格，优先用 Unicode 竖排呈现形、字体缺字自动回退旋转（见 `docs/TYPESETTING.md`）。
- **实心 / 空心 / 混排三种字形**：常规台词实心、重点句反白（白底黑框）、一句话里只让关键词空心，可加投影与光晕做出层次（见 `docs/TYPESETTING.md`）。
- **单框撤回 + 撤回后复用**：气泡卡片上有「撤回」按钮、`Alt+Z` 撤回当前框；历史按页隔离不再因切页丢失；撤回整页后 OCR 与译文按内容哈希复用，重跑不再重复调用模型（见 `docs/UNDO_HISTORY.md`）。
- **可计算的质量**：M0 五指标（回填率 / 译文覆盖率 / 残字率 / 嵌字溢出率 / 缺字率）一条命令出改前/改后对照表。
- **零运行时依赖**：Node 18.18+（推荐 24）直接运行，无构建步骤、无 npm 运行时依赖；前端是原生 ES Modules + Canvas 2D。

## 快速开始

```bash
# 1. 启动（零依赖）
npm start                     # http://127.0.0.1:3210

# 2. 在页面顶部点「配置 API Key」填入 DeepSeek Key（或写到 .env）
#    .env: DEEPSEEK_API_KEY=sk-...

# 3. 导入漫画页 → 左侧流程依次执行，或点「处理本页」
```

可选：非白气泡的模型修补需要视觉节点。推荐走手机节点：设置里点「连接手机（扫码配对）」（方案见 [docs/PHONE_NODE_DESIGN.md](docs/PHONE_NODE_DESIGN.md)，安卓 App 待移植）；也可用过渡期 PC / Termux 节点，见 [docs/PHONE_COMPUTE_NODE.md](docs/PHONE_COMPUTE_NODE.md)。纯白气泡与排版 / 导出不依赖节点。

## 界面与交互

| 区域 | 作用 |
|---|---|
| 顶部栏 | 工程切换、**处理本页 / 批量**、导出、API / 节点状态、主题、设置 |
| 左侧栏 | **页面队列**（筛选分段、缩略图、四阶段进度点、待复核计数）；经典主题下还包含 **本页流程** 卡片 |
| 中央 | 画布上方 **流程步骤条**（切框 → 识字 → 修图 → 初翻，可单步执行）；悬浮工具坞（选择 / 抓手 / 画框 / 笔刷 / 图章 / 橡皮 / 撤销 / 对比）、画布、底部上下文操作条、缩放坞 |
| 右侧栏 | **翻校**（气泡卡片、状态、原文/译文、重识/重翻/删）、**排版**（风格预设、字体、描边、行距、旋转）、**术语与风格** |
| 底部 | 状态栏：当前操作结果与快捷键提示 |

常用快捷键：`V/H/R` 选择/抓手/画框，`B/S/E` 笔刷/图章/橡皮，`空格+拖动` 平移，`\\` 对比原图，`Ctrl+Z/Y` 撤销/重做（整页），`Alt+Z` 撤回当前气泡（单框），`Ctrl+Enter` 译文框内标记已校并跳下一框，`Alt+←/→` 切页。

## M0 度量（质量判据）

```bash
npm run verify:m0         # 终端对照表 + gallery-test/reports/m0-report.md
npm test                  # 70 项单测（含 M0 口径、PNG 编解码、P0 数据保护、OCR 批量拼版与模拟云端链路、无对白页/截断重试、复核队列、排版断行引擎与竖排标点、字形风格、单框撤回、页面存档与模型缓存）
```

当前基线（详见 [docs/M0_METRICS.md](docs/M0_METRICS.md) 与 [gallery-test/reports/m0-report.md](gallery-test/reports/m0-report.md)）：

| 指标 | 阈值 | 改前 baseline-v0 | 改后 after-v1 |
|---|---|---|---|
| 回填率 | ≥95% | 84.21% | 84.21%（夹具未改 OCR） |
| 译文覆盖率 | ≥95% | 87.50% | 87.50%（夹具未改翻译） |
| 残字率（flat） | ≤2% | 20.48% | **0.00%** |
| 嵌字溢出率 | ≤3% | 14.29% | **0.00%** |
| 缺字率 | 0% | 1.27% | 1.27%（硬门槛拦截） |

> 说明：`baseline-v0` 是确定性校准夹具；`after-v1` 的白泡直填与自动适字号是浏览器真实代码输出，OCR/翻译文本沿用夹具（沙箱无云端 Key）。用真实链路跑样张后，把产物按目录协议写入 `gallery-test/runs/<name>/` 再 `--run` 复测即可。

## 测试与验证脚本

```bash
npm test                                   # node --test（70 项）
npm run verify-ocr                         # OCR 响应解析冒烟
npm run verify:m0                          # M0 对照表
npm run verify:m0:refresh                  # 重新生成样张/夹具/after 实测（需 python3 + PIL + playwright）
node scripts/m0-browser-run.mjs            # 浏览器白泡直填 + 自动适字号实测
node scripts/ui-smoke.mjs                  # 可选：无头浏览器界面冒烟（需全局 playwright）
node scripts/seed-demo.mjs                 # 可选：用 3 张样张灌演示工程
```

## 目录结构

```text
web/                     原生 ESM 前端（Studio：index.html / styles.css；经典：classic.html / classic.css；共用 app.js / js/*）
src/                     Node 网关（server.js）、工程存储、OCR/翻译代理、worker 客户端
worker/                  Python 视觉节点（过渡期实现：CTD / LaMa / crops）
scripts/                 verify-report.mjs（M0）、m0-browser-run.mjs、ui-smoke.mjs 等
gallery-test/            M0 样张、手标、runs、报告与生成脚本
test/                    node --test 单测
docs/                    决策记录、M0 口径、架构与界面文档
projects/                本地工程数据（不入库）
```

## 文档索引

- [docs/DECISIONS_2026-12-16.md](docs/DECISIONS_2026-12-16.md) — 架构决策记录（ADR）与明确不做清单
- [CLAUDE.md](CLAUDE.md) — 给后续 Agent 的约束与工作手册
- [docs/M0_METRICS.md](docs/M0_METRICS.md) — 五指标口径、样张协议、复现命令
- [docs/OCR_PIPELINE.md](docs/OCR_PIPELINE.md) — OCR 批量拼版、计费口径、准确率保护与验证状态
- [docs/TYPESETTING.md](docs/TYPESETTING.md) — 自动排版与断行引擎（禁则/词边界/标点优先/均衡/标点挤压）与竖排标点规则、实心·空心·混排字形风格
- [docs/UNDO_HISTORY.md](docs/UNDO_HISTORY.md) — 单框撤回、智能框选撤回、按页隔离的历史、撤回后的 OCR/译文复用与页面存档
- [docs/INPAINT_V2_2026-12-25.md](docs/INPAINT_V2_2026-12-25.md) — 修图 v2（复杂背景白块/残字修复）、24 样本模型评测与质量优先策略、全自动修复完整流程
- [docs/TESTPAGE_BENCHMARK_2026-12-24.md](docs/TESTPAGE_BENCHMARK_2026-12-24.md) — 7 页测试稿翻译/嵌字实测基准（逐页指标、质量门、渲染成品）
- [benchmark/README.md](benchmark/README.md) — 可复跑基准资产（页面快照 + manifest + 跑分/渲染/残字度量脚本）
- [docs/PATCH_REVIEW_2026-12-25.md](docs/PATCH_REVIEW_2026-12-25.md) — 外部补丁 v2（white-bubble / typeset-rules / marquee-undo）逐模块审核与采纳结论
- [docs/UI_REDESIGN.md](docs/UI_REDESIGN.md) — 前端重构与 Studio / 经典两套主题的信息架构说明
- [docs/ENGINE_ARCHITECTURE.md](docs/ENGINE_ARCHITECTURE.md) — 产品与引擎原则
- [docs/PHONE_COMPUTE_NODE.md](docs/PHONE_COMPUTE_NODE.md) — 手机 / 局域网视觉节点部署（过渡期）
- [docs/PHONE_NODE_DESIGN.md](docs/PHONE_NODE_DESIGN.md) — 手机算力懒人接入方案（扫码配对 + 模型分发 + 自动配置；电脑侧已实现、App 待移植）

## 已知差距（诚实清单）

- 真实 DeepSeek 链路的 M0 基线尚未跑（沙箱无 Key）；当前回填/覆盖率数字来自夹具。
- OCR 已用真实 Key 在合成样张与真实本子 8 页上实测：合成样张拼版最快 1 次/页；真实本子上批量拼版段落不稳、与单框相似度 0.41–1.00，已降级为实验开关（默认逐块识别）；视觉节点 `_split_crop` 已改为只列拆（停用会把竖排拆碎的行拆，29 框→44 块），8 页真实本子 OCR 调用 78→53 次（约 −32%）、空框 2；单框复读/截断输出判空并走 text/rich 兜底。真实页面无人工标注基准，列拆与整框只能互比。详见 `docs/OCR_PIPELINE.md`。
- 白泡 CV 阈值只在 3 张合成样张上校准过，真实漫画页需复标；纹理 / 复杂背景框由视觉节点 LaMa 修补（24 样本评测中 MI-GAN 低于 Telea，已不接入）；修图基准见 `docs/INPAINT_V2_2026-12-25.md`。
- M2 复核体验已落地（待复核队列 / 键盘判定 / 接受本页），但验收目标「单页人工 ≤30 秒」尚未做真实计时测量。
- 手机算力接入按 ADR-16：电脑侧扫码配对 / 模型分发 / 自动配置已落地并沙盒验证（假手机节点）；安卓 App 尚未移植构建、真机未实测；调度层、多节点/故障转移/自适应选路、手机全栈仍不进入 main。
- 缺字检测目前只能识别 U+FFFD / 私用区字符；浏览器逐字字形对比待补。
