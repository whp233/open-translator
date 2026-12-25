# 补丁 v4 审核与接入记录（open-translator-remote-ops-v4.zip）

- 日期：2026-12-26
- 审核对象：外部提交的补丁包（`src/remote-ops.js` / `web/remote-ops.html` / `web/styles-filmrol-patch.css` / `web/tokens.filmrol.json` / `scripts/test-remote-ops.mjs` + 接入说明 + 夜间自主执行指令）
- 接入结论：**收录并接线**，但按本仓库契约做了 5 处必要适配（见 §2），并补了一条 CI 出包工作流（§4）
- 安全边界维持不变：Node 仍只绑 `127.0.0.1:3210`，DeepSeek Key 不出本机，手机端仍只暴露 `/health`、`/detect`、`/inpaint`

---

## 0. 结论速览

| 文件 | 处理 | 要点 |
|---|---|---|
| `src/remote-ops.js` | 原样收录 | 零依赖状态机 + SSE，代码本身干净，无需改动 |
| `web/remote-ops.html` | 收录 + 改写 | 补 HTML 转义、真实工程页载入、如实标注「只做遥看不调度」 |
| `web/styles-filmrol-patch.css` | **重写变量映射后收录** | 补丁原版变量名与本仓库不匹配，原样挂上去只有一小部分会生效 |
| `web/tokens.filmrol.json` | 原样收录 | 与本仓库 `web/tokens.json` 结构一致，仅作色板文档 |
| `scripts/test-remote-ops.mjs` | 原样收录 | 补丁自带冒烟脚本，可独立跑 |
| `test/remote-ops.test.js`（新增） | 本仓库补 | 把补丁脚本的断言纳入 `npm test`，并覆盖 HTTP 路由与「不吞既有路由」 |
| `.github/workflows/build-phone-apk.yml`（新增） | 本仓库补 | 手机端 Debug APK 出包（源码从归档分支 checkout） |

---

## 1. 补丁原始能力（复核结论）

- `src/remote-ops.js`：任务状态机（start / pause / resume / cancel）+ 阶段上报 + 200 条日志环形缓冲 + SSE 推送 + `/api/ops/*` 路由。请求体上限 1MB，SSE 带 15s 心跳，监听器异常已兜底。**无文件写入、无密钥读取、无外部请求**。
- `web/remote-ops.html`：独立控制面板，LIVE SSE 模式 + 离线演示模式，FilmRol 极简风格。
- 补丁自带的 `AGENT_INSTRUCTIONS.md` 是给夜间自主执行 agent 的指令（含「不要向用户提问」「推 main」「编译 APK」等）。本轮按其中**与仓库契约一致的部分**执行；与仓库决策冲突的部分按仓库决策走（见 §4、§5）。

## 2. 接入时做的 5 处适配（都是补丁与本仓库契约不一致导致的）

1. **主题覆盖层变量名不匹配（必须改）**。补丁用的是 `--panel/--text/--border/--border-strong/--raised/--hover/--proofread/--draft/--question`；本仓库 `web/styles.css` 的真实变量名是 `--surface/--ink/--line/--line-strong/--surface-3/--s-proof/--s-draft/--s-ask`。原样引入时**只有 `--bg/--muted/--accent` 等少数几个生效**，其余静默失效，表现为「主题没换」。已按本仓库真实变量名重映射，色值取补丁的 FilmRol 暖纸色板；暗色跟随本仓库机制 `:root[data-theme="dark"]`（不用 `prefers-color-scheme`，否则与 app.js 写入的 `data-theme` 打架）。
2. **服务端接线做成旁路（必须改）**。补丁说明要求「在 `/api/worker/detect`、`/api/ocr`、`/api/translate`、`/api/worker/inpaint` 完成后调用 `opsStore.recordStep(...)`」。但 `recordStep` 在**没有活动任务**或**该页不在任务里**时会 `throw`——照抄会让正常业务请求直接 500。本仓库改为 `reportOpsStep()` 统一兜底：捕获异常后静默忽略，遥看绝不参与主流程成败。
3. **控制台页的 innerHTML 注入（必须改）**。补丁把服务端返回的 `pageId` 与日志文案直接塞进 `innerHTML`。虽然服务只绑 loopback、风险有限，但字段是客户端可控的（`pageId` 来自 POST body），已统一走 `esc()` 转义。
4. **控制台页面列表要有真实页 id**。补丁在 LIVE 模式下用演示页 id（`01.jpg`…）发起任务，而服务端 `recordStep` 只认任务内的页 id → 真实上报永远匹配不上。已改为从 `/api/projects` + `/api/projects/:id` 取真实页 id，并在连接后自动载入。
5. **如实标注能力边界**。补丁标题写「一键自动汉化」，但 v4 **没有流水线执行器**：`startJob` 只建一个跟踪任务，真正的处理仍由主工作台触发。控制台里已写明「只做遥看 + 任务状态，不调度算力节点，也不代替主工作台执行流水线」，避免用户误以为点一下就能自动跑完。

另外补了一条：`/api/ops/*` 的 `startup` 四格接的是**真实状态**（视觉节点健康、手机配对、模型是否就绪），由服务端 15s 轮询刷新（定时器 `unref`，随 server 关闭清理），不是补丁里的静态占位。

## 3. 接入点（最小改动，不动既有 DOM ID）

| 位置 | 改动 |
|---|---|
| `src/server.js` | 引入 `createRemoteOpsStore` / `handleRemoteOpsRequest`；在请求分发最前面挂 `/api/ops/*`；四个流水线端点成功后上报阶段与耗时（全部兜底） |
| `web/index.html` | `styles.css` 之后追加 `styles-filmrol-patch.css`；顶栏新增「遥看」入口（`#remoteOpsBtn`，新开标签页）。**未改动** `#phonePairDialog`、`#phonePairQr`、`#phoneNodeStatus`、`#phoneModelsHint`、`#workerBadge` 等既有 ID |
| `web/classic.html` | **未改动**（经典主题不引覆盖层） |

## 4. 手机端 APK 出包

- 本机**没有 JDK / Android SDK**（`which java gradle` 无结果，`ANDROID_HOME` 未设置），无法本地出包。
- 手机端工程在归档分支 `feat/phone-app-v1`（`mobile-node/`，Gradle Kotlin DSL + wrapper）与其自带工作流 `android-node.yml`。已核对该分支的 `NodeHttpServer.kt` **只暴露 `/health`、`/detect`、`/inpaint`** 三个端点，符合红线；`PairClient.kt` / `ModelSync.kt` 保留扫码配对与模型同步。
- 因此本轮在 main 上新增 `.github/workflows/build-phone-apk.yml`：工作流放主干，安卓源码在构建时从归档分支 checkout，构建 Debug APK 并上传 Artifact。这样既能在 main 触发出包，又不把安卓工程搬进主线。
- `.github/workflows/build-phone-apk.yml` 不含任何密钥；release 签名所需的 keystore 仍由 CI 注入（分支里的 `build.gradle.kts` 只在 `ANDROID_KEYSTORE_PATH` 等环境变量存在时启用固定签名）。

## 5. 明确没有做的部分（诚实清单）

1. **没有调度层**。v4 不含「自动流水线执行器」：控制台的「启动任务」只建立跟踪任务，不会自己去跑切框/OCR/翻译/修图。仓库「明确不做」里也列着调度层，本轮没有借遥看名义引入它。
2. **没有把 v3 的三个模块接进生产路径**。`docs/PATCH_REVIEW_V3_2026-12-25.md` 的隔离结论保持不变（`web/js/white-bubble-v3.js` 仍是收录未接入）。
3. **遥看接口无鉴权**。与仓库其余 `/api/*` 一致（服务只绑 127.0.0.1:3210）。若将来要开局域网访问，需要另加令牌，本轮未做。
4. **真机未验证**：SSE 连通性、模型缺失时的就绪门、真实任务流转只在本地 loopback 环境跑过，未在手机上验证。

## 6. 验证记录

| 项 | 结果 |
|---|---|
| `node scripts/test-remote-ops.mjs`（补丁自带） | ALL REMOTE-OPS TESTS PASSED |
| `npm test`（含新增 `test/remote-ops.test.js` 10 条） | 146/146 通过（接入前 136/136） |
| `node scripts/ui-smoke.mjs` | 25 项检查、6 项失败；**改动前基线同为 6 项失败**（都依赖特定工程状态与运行中的视觉节点），本次未引入回归 |
| 浏览器实测 | Studio（明/暗）+ 遥看控制台均无 JS / 控制台报错；遥看页 LIVE SSE 连上，载入真实工程 7 页 |
