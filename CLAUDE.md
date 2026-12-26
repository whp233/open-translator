# CLAUDE.md — open-translator Agent 项目须知

> 给后续参与开发的 AI / 协作者看的约束与实践手册。**任何架构变更前先读 [docs/DECISIONS_2026-12-16.md](docs/DECISIONS_2026-12-16.md)。**

## 项目一句话

轻量级漫画/同人汉化工作台：浏览器是唯一的几何与渲染真相源；Node 3210 负责工程存储与云端代理；视觉算力节点只做纯张量函数（/detect、/inpaint）。

## 当前架构（按决策记录）

| 层 | 位置 | 职责 | 红线 |
|---|---|---|---|
| 浏览器前端 | `web/`（原生 ES Modules + Canvas 2D，无构建步骤） | 解码/缩放/裁切/掩码/白泡 CV/修图路由/合成/嵌字/导出 | 不跑 ML 模型 |
| Node 网关 | `src/server.js`（零依赖，default 3210） | 工程存储、静态资源、OCR/翻译云代理、视觉节点代理 | API key 不出本机；不做图片中转双跳 |
| 视觉节点 | `worker/server.py`（过渡期 PC 实现） | /health、/detect、/inpaint、/crops | 无状态；不认识页/框/字体/几何 |
| 云端 | DeepSeek OCR + Chat | 逐泡裁切 + 批量拼版 OCR、整页翻译 + 术语表 | 禁止让 VLM 输出框坐标 |

工程数据：`projects/<id>/project.json` + `raw/`、`auto/`、`paint/`、`mask/`；原图只读，两层修补可回溯，导出时叠加。
前端状态集中在 `web/js/state.js`（阶段状态纯函数在 `web/js/page-status.js`）；画布渲染在 `web/js/canvas-engine.js`；排版断行在 `web/js/typeset.js`（`layoutMangaText` 为浏览器绘制 / `autoFitBoxFont` / Node 度量共用引擎，规则见 `docs/TYPESETTING.md`）；白泡分类/直填在 `web/js/white-bubble.js`；撤销栈在 `web/js/history.js`（无 DOM 依赖，按 pageId 分组 + 单框 diff）；模型结果复用规则在 `src/storage/model-cache.js`（原文哈希 + 上下文指纹），页面存档/恢复在 `src/storage/project-store.js`；OCR 对话后处理（去振假名读音行/复读行/孤立单字）在 `src/ocr/postprocess.js`，标点闭环在 `src/translate/punct-loop.js`，质量门在 `src/pipeline/quality.js`（报告 CLI `scripts/quality-report.mjs`）。

## 明确不做（提了直接否）

- 手机全栈 / 手机 detect / 手机 crops / 手机排版 / 手机导出成品 / 手机全流程 UI
- 调度层、多节点配对/网关、故障转移、自适应选路（ADR-16 修订：允许单节点扫码配对 + 仅配对窗口开启的临时配对/模型分发通道，见 `docs/PHONE_NODE_DESIGN.md`）
- QNN·HTP / NNAPI / OpenVINO / 4GB 上跑 SD / 老 Intel 的 INT8 量化
- 让 VLM 输出几何坐标
- 在 M0 未通过（R-09）前增加新功能（修 bug、补测试、文档、度量除外）

## 开发约定

- **零依赖**：`src/`、`web/` 不引入 npm 运行时依赖；Node ≥18.18（推荐 24）。`web/` 没有打包器，直接写原生 ESM。
- 界面中文；代码标识符英文；保持现有模块拆分，不要把逻辑重新塞回 `web/app.js`。
- 修改 `web/index.html`（Studio）或 `web/classic.html`（经典）时保留 `app.js` 依赖的元素 id/class 契约；改 id 必须同步改 `web/app.js` 与 `web/js/ui.js`（经典/新版气泡模板按 `html[data-ui-style]` 分叉，其余模板共用）。
- 任何会覆盖用户译文的操作必须先确认或可撤销；检测到 0 框时必须保留原有气泡与译文。
- 新增度量/验证脚本放 `scripts/`，测试放 `test/*.test.js`（`node --test`）。
- 提交信息用中文、说明动机与验证方式；一个提交只做一件事。

## 常用命令

```bash
npm start                 # 启动 http://127.0.0.1:3210
npm test                  # node --test（当前测试基线：见 README）
npm run verify-ocr        # OCR 解析冒烟
npm run verify:m0         # M0 度量：3 张样张 + 手标 → 改前/改后对照表
node scripts/quality-report.mjs projects/<id>/project.json   # 测试页质量门（覆盖率/标点/假名/换行/噪声框）
node scripts/verify-report.mjs --run gallery-test/runs/<name>   # 评估某次真实产物
```

## M0 五指标（唯一质量判据）

回填率 ≥95% ｜ 译文覆盖率 ≥95% ｜ 残字率 ≤2%（仅 flat 框，相对阈值） ｜ 嵌字溢出率 ≤3% ｜ 缺字率 0%（硬门槛）。
定义、样本格式、运行方式见 `docs/M0_METRICS.md`。**不要凭主观感受判断质量，先跑表。**

## 里程碑顺序

M0 度量 → M1 修图路由（白泡直填/纹理 MI-GAN/拟声只遮字）→ M2 复核体验（队列+问题页+键盘判定+批量接受）→ M3 传输与手机（裸 RGBA + 请求合并）。
决策门按内存判断：手机能常驻全部模型且 PC 不跑 ONNX。

## 当前状态与已知差距（2026-12-27）

- 已落地：决策文档、仓库收口、M0 样本+脚本+基线报告、浏览器白泡分类与 flat 直填首版、自动排版断行引擎（`web/js/typeset.js` 动态规划断行：Intl.Segmenter 词边界 + 禁则 + 标点优先 + 列均衡 + 标点挤压；`scripts/lib/layout-metrics.mjs` 复用同一引擎；见 `docs/TYPESETTING.md`）、前端工作台重构、Studio 主题（默认）+ 经典主题（`classic.html`/`classic.css`，设置里可切换）、M2 复核体验（待复核队列 + 键盘判定 J/K/A/Q/Shift+A + 接受本页；`docs/UI_REDESIGN.md` M2 段）、OCR 机制重设计（ADR-11–15：默认逐块单泡识别 + 裁图缓存/空白跳过；批量拼版降级为实验开关，真实本子实测不稳；视觉节点裁块只列拆不拆行、单框复读/截断保护、截断判空后补 1 次；无对白页 `noText` 不阻塞批量；见 `docs/OCR_PIPELINE.md`）、手机算力懒人接入电脑侧（ADR-16：二维码配对 + 临时配对/模型分发通道 + 模型库 sha256 流式下载 + 设置入口/弹窗/自动回填；假手机节点沙盒 E2E 13/13；见 `docs/PHONE_NODE_DESIGN.md`）。
- 已落地（2026-12-23，ADR-17/18/20；ADR-19 PSD 导出已于 2026-12-24 撤回）：空心/混排/分层字形风格（框级数据模型 `textStyle`/`emphasisText`/`textDepth`，见 `docs/TYPESETTING.md`）、竖排标点分表与墨迹对齐（Unicode 竖排呈现形优先，字体缺字时回退「原字 + 旋转 90°」；横排规则独立）、单框撤回 + 按 pageId 分组的撤销栈（气泡卡片「撤回」按钮、Alt+Z；见 `docs/UNDO_HISTORY.md`）、OCR 内容寻址缓存 + 翻译上下文指纹缓存、整页重置前存档（≤5 份）与一键恢复（0 次模型调用）。
- 已落地（2026-12-24，ADR-21）：OCR 后处理（ruby 读音/复读行/孤立单字清理 + 译文剥假名兜底）、标点闭环（`/api/translate` 对不一致框只修标点重译 1 次，严格更优才采纳）、质量门（覆盖率/标点一致率/假名残留/换行残留/噪声框，`node scripts/quality-report.mjs <project.json>`）、组字体接入 `FONT_FAMILIES` 栈；7 页测试稿质量门全过（标点 100%、残留 0、溢出 0/63）；单测 86 项全过。
- 过渡期遗留：`worker/server.py` 仍可在 PC 跑 CTD/LaMa；旧 UI 分支 `feat/ui-redesign`/`redesign-ui` 已清理；`review/luna-ui-fixes` 的调度/手机等超范围功能未合入 main；**安卓工程已于 2026-12-26 并入 main**（`mobile-node/`，取自归档分支 `feat/phone-app-v1` 的 `mobile-node/`，21 个文件），CI 用 `.github/workflows/build-phone-apk.yml` 出 Debug APK（源码直接取主干，不再从分支 checkout）。
- 未验证：空心字内部底色固定纯白、未按气泡底色自动取样；OCR/翻译缓存命中的真实收益未在真实 Key 上计量（沙箱无云端 Key，只验证了命中即不调模型这一分支）；MI-GAN 真机性能、XNNPACK 回落、裸 RGBA 交叉点、热降频曲线、白泡 CV 在真实页上的阈值校准、M2 验收目标「单页人工 ≤30 秒」（未计时实测）、手机扫码配对真机流程（安卓 App 已出包并装到真机，但**扫码配对与模型同步的真机链路未完成验证**；浏览器直连数据面未接入 `web/app.js`）；**PSD 模块未在 Photoshop / Photopea 真机验证**（仅 Pillow 12.2.0 独立解析通过，文字层是栅格层不是原生可编辑文字层）；几何竖排标点回退的句读点未严格贴字格右缘（仅保证不出格、不豆腐块）；字号上限的新档位在 7 页基准上未被覆盖（基准无 title 预设框）。
- 已落地（2026-12-26）：AI 汉化提示词明确授权「在忠实原意基础上适度润色与本地化」（可调整标点、用词、语序、语气，不得改意/遗漏/过度发挥）；默认翻译不再自动触发标点重译，仅显式传 `fixPunctuation: true` 才开启严格标点模式；质量门「标点对应率」改为参考指标不参与 PASS/FAIL（`docs/DECISIONS_2026-12-16.md` 2026-12-26 行）。
- 已落地（2026-12-27，外部补丁 Workstream A 逐模块接入，见 `docs/PATCH_REVIEW_2026-12-27.md`）：翻译局部重翻真的再翻了（`force` 绕过缓存 + 整页对白作上下文，且前端已接线——此前该按钮因缓存命中而 0 次调用）、保存竞态修复（`saveProjectNow` 串行化 + `editVer` 护栏，切页保存失败留在当前页）、单框撤回取**最新**一次改动（此前退回的是最旧一次）、字号上限放宽（仍受 `fitsInsideBox` 约束）、字体缺竖排呈现形时的标点几何回退、`web/js/psd-export.js` 零依赖分层 PSD 模块（**UI 未接**，ADR-19 已修订）。单测 185→198 全过；7 页 benchmark 溢出 0/63；M0 五指标与基线逐项相同。
- 诚实原则：报告与提交里区分“实测”“夹具校准”“未测”，不要混写。
