# 夜间执行简报（远程遥看 v4 补丁接入 + 手机 APK 出包）

- 执行时间：2026-12-25 23:40 → 2026-12-26 00:50
- 仓库：`whp233/open-translator`（分支 `main`）
- 起点提交：`587316e`（feat(patch-v3): 可复现的 v1/v3 判据对比脚本与补丁 v3 评审记录）
- 结束提交：见文末「提交清单」

---

## 1. 已同步文件与提交清单

| 提交 | 内容 |
|---|---|
| `c46ded1` | feat(ops+ui): 接入启动遥看/监控控制台与 FilmRol 主题覆盖层 |
| `33d050a` | ci(phone): 增加手机节点 Debug APK 出包工作流 |
| `c9ad8cc` | docs(ops): 补丁 v4 接入评审记录 |
| （本文件） | docs: 夜间执行简报 |

同步进来的补丁文件：

- `src/remote-ops.js`（零依赖状态机 + SSE + `/api/ops/*` 路由）
- `web/remote-ops.html`（遥看控制台：启动四格 / 任务跟踪 / 实时日志）
- `web/styles-filmrol-patch.css`（FilmRol 主题覆盖层，**按本仓库真实变量名重映射后**收录）
- `web/tokens.filmrol.json`（FilmRol 色板）
- `scripts/test-remote-ops.mjs`（补丁自带冒烟脚本）

本仓库补的文件：

- `test/remote-ops.test.js`（10 条单测，纳入 `npm test`）
- `.github/workflows/build-phone-apk.yml`（手机 Debug APK 出包）
- `docs/PATCH_REVIEW_V4_2026-12-26.md`（接入评审记录）
- `OVERNIGHT_REPORT.md`（本文件）

接线改动（最小改动，未动既有 DOM ID）：

- `src/server.js`：挂 `/api/ops/*`（旁路）；`/api/worker/detect`、`/api/ocr`、`/api/translate`、`/api/worker/inpaint` 成功后上报阶段与耗时，**全部兜底**——遥看失败绝不影响业务请求
- `web/index.html`：引入主题覆盖层；顶栏新增「遥看」入口（新标签页）
- `web/classic.html`：未改动

## 2. 测试与前端自检

| 检查 | 结果 |
|---|---|
| `node scripts/test-remote-ops.mjs` | ✅ ALL REMOTE-OPS TESTS PASSED |
| `npm test` | ✅ 146/146 通过（接入前 136/136，新增 10 条） |
| `node scripts/ui-smoke.mjs` | ⚠️ 25 项检查、6 项失败；**改动前基线同为 6 项失败**（依赖特定工程状态与运行中的视觉节点），本次无回归 |
| 浏览器实测 | ✅ Studio 明/暗 + 遥看控制台无 JS / 控制台报错；遥看页 LIVE SSE 连上，载入真实工程 7 页 |

## 3. 手机节点 APK

✅ **构建成功**（GitHub Actions，Debug 包）

| 项 | 值 |
|---|---|
| 工作流 | `.github/workflows/build-phone-apk.yml`（workflow_dispatch / push main） |
| 运行 | [51816280783](https://github.com/whp233/open-translator/actions/runs/51816280783)（另一次 push 触发 51816275406，同样 success） |
| 源码来源 | 归档分支 `feat/phone-app-v1` 的 `mobile-node/`（main 不放安卓工程） |
| 产物 | Artifact `ot-node-debug-apk` → `app-debug.apk`，45,616,316 字节 |
| SHA256 | `3714c1198ca7c107cd3c4abdd26353404edcd2d52e9f59a6bf9f20b07279d0ec` |

红线复核（对**构建出的 APK** 做的核查，不是只看源码）：

- `classes3.dex` 中服务端点只有 `/health`、`/detect`、`/inpaint` 三个；
- 四个 dex 全量扫描 `deepseek` / `sk-…` 关键词命中 **0**（手机端不碰 Key）；
- 仅 `arm64-v8a` 架构，携带 `libonnxruntime`（本地推理）。

## 4. 跳过 / 未做（不掩盖）

1. **没有调度层 / 没有自动流水线执行器**。v4 的「启动任务」只建立跟踪任务，真正的处理仍由主工作台触发；控制台里已如实标注。仓库「明确不做」里列着调度层，本轮没有借遥看名义引入。
2. **没有把 v3 的三个模块接进生产路径**，`docs/PATCH_REVIEW_V3_2026-12-25.md` 的隔离结论保持不变。
3. **遥看接口无鉴权**，与仓库其余 `/api/*` 一致（服务只绑 127.0.0.1:3210）。若将来开局域网访问，需要另加令牌。
4. **APK 未在真机安装验证**：只做了构建与包内静态核查（端点、密钥、架构），未做真机扫码配对、模型同步与推理实测。
5. **Release 签名未配置**：固定签名 keystore 仍只由 CI 环境变量注入，本次出的是 Debug 包（默认 debug 签名）。
6. **本机无 JDK / Android SDK**，APK 全部由 CI 出包；本地无法复现构建。

## 5. 唯一需要人工动作的一项

把 CI 的 Debug APK（SHA256 `3714c119…79d0ec`）装到手机上做一次真机验证：扫码配对 → 电脑自动同步 CTD/LaMa → 手机跑 `/health`、`/detect`、`/inpaint`。这一步需要实体设备，夜间无法完成。

---

## 6. 补充（2026-12-26 白天）：手机端界面重做 v5 + APK 重出包

**背景**：装上夜间出的 APK 后，手机上仍是旧界面。原因不是打包出错，而是**手机 App 与 PC 网页端是两套代码**：
手机端是归档分支 `feat/phone-app-v1` 下的独立 Android/Compose 工程，v4 补丁只动了 PC 的 `web/`，
根本没碰手机端（详见 `docs/PATCH_REVIEW_V5_2026-12-26.md`）。

**本轮改动**：

| 提交 | 内容 |
|---|---|
| `291068c`（分支 `feat/phone-app-v1`） | 覆盖 `MainActivity.kt` 为 v5 版本：FilmRol 色板、跟随系统深浅色 + 顶栏切换、未配对页桥接线稿图 + LAN/USB 切换、已配对页三端点状态格 + 模型真实进度条；修掉旧版暗色模式黑字叠深灰底。版本 0.4.1 → 0.5.0（versionCode 5 → 6） |
| `dabc284`（main） | v5 接入记录 + 工作流支持可选固定调试签名 |
| `a919a5e`（main） | 修工作流：`secrets` 不能直接用在 step 的 `if` 里，导致首次构建秒失败（一个 job 都没起） |

**新 APK（v0.5.0，最终版）**：

| 项 | 值 |
|---|---|
| 运行 | [51857395137](https://github.com/whp233/open-translator/actions/runs/51857395137)（success） |
| 产物 | `app-debug.apk`，45,649,080 字节 |
| SHA256 | `2ecbed75a91110a5f4562c2ca4db3ea2c852df176dd58365833adcc5d444e473` |
| 签名证书 | `dc04de7f…`（与前两次 CI 的包**不同**） |

**重要：必须先卸载旧版再装。** CI 每次构建都用 AGP 现场生成的调试密钥（`ANDROID_USER_HOME` 指向 `runner.temp`），
所以每次出的包签名都不同（本次已实测三次互不相同），`adb install -r` 会报 `INSTALL_FAILED_UPDATE_INCOMPATIBLE`。
已在工作流里加了「可选固定调试签名」：在仓库 Secrets 配 `OT_DEBUG_KEYSTORE_B64` / `KEY_STORE_PASSWORD` /
`KEY_ALIAS` / `KEY_PASSWORD` 四个变量后，后续 APK 同签名即可覆盖安装（未配置时行为不变）。

**核查（对产物做的）**：包内版本字符串 `0.5.0` ✓；服务端点只有 `/health`、`/detect`、`/inpaint` ✓；
四个 dex 扫 `deepseek` / `sk-…` 命中 0 ✓。

**仍未验证**：真机安装与界面观感（需要实体设备）；v5 界面为外部补丁原样落地，只核对了接口与 API 可用性。

---

## 7. 补充（2026-12-26 上午）：手机扫码页竖屏重做 v6 + 再次出包

**背景**：v0.5.0 装到真机上后扫码页仍是 ZXing 默认的横屏红线取景页（实机截图确认）。
v5 只重做了主页，扫码仍走 ZXing 官方 `CaptureActivity`；v6 补上了这一块。

**改动**：新增原生 Compose 竖屏取景页 `ScanActivity.kt`（复用 zxing-android-embedded 的
`BarcodeView`，零新增依赖）：圆角镂空暗幕 + 四角暖橙角标 + 平滑渐变扫描光带 + 顶部
关闭/闪光灯 HUD + 底部提示胶囊；`MainActivity` 改走 `StartActivityForResult` 取回结果；
清单注册竖屏 `ScanActivity`，`MainActivity` 一并锁定竖屏。版本 0.5.0 → **0.6.0**
（versionCode 6 → 7）。接口层一行未改。

**新 APK（v0.6.0）**：

| 项 | 值 |
|---|---|
| 运行 | [51878467448](https://github.com/whp233/open-translator/actions/runs/51878467448)（success） |
| 产物 | `app-debug.apk`，45,665,508 字节 |
| SHA256 | `4608c1efd9b1e73b69842bbab8478b2e05f213fd80de564bd81009215670d7f3` |
| 签名证书 | `5f96ac84…`（仍是每次新建的调试签名） |

**核查**：版本字符串 `0.6.0` ✓；端点仍只有三个 ✓；包内含 `ScanActivity` / `extra_qr_text` ✓；
密钥扫描唯一一处命中是 R8 混淆类名的**误报**（`&$r8$lambda$…SK-0Fbe5dI…`），非真密钥 ✓。

**仍未验证**：真机上的竖屏取景页观感（相机预览比例、暗幕与光带、闪光灯）。

---

## 8. 补充（2026-12-26 晚）：安卓工程并入 main

**决策**：手机端不再只留在归档分支，`mobile-node/`（21 个文件、192KB）已并入 main。

**取法**（重要）：没有整支 merge `feat/phone-app-v1`——该分支从 `9af4bf9`（2026-12-20 的
老 main）分出，它那套 web/src/docs 是五天前的旧副本，整支并入会与主干大面积冲突。
只取它的 `mobile-node/` 子树，内容与分支尖端（`feat/phone-app-v1` @ `91dc593`，含 v5 主页
`291068c` + v6 竖屏扫码页 `a554169`）逐字节一致。归档分支保留不动。

**三个提交**：

| 提交 | 内容 |
|---|---|
| `766a5e5` | feat(phone): 安卓工程并入主线（mobile-node/） |
| `8058194` | ci(phone): 出包工作流改为直接构建主干源码（去掉 ref/path，push 触发条件加 `mobile-node/**`） |
| `59b1a15` | docs: 更新「安卓 App 只在归档分支」的旧表述（CLAUDE.md / PHONE_NODE_DESIGN.md） |

**验证**：主干自己就能出包——CI 运行 [51942844530](https://github.com/whp233/open-translator/actions/runs/51942844530)
（head_sha `59b1a15`，success），产物 `app-debug.apk` 45,665,508 字节，
SHA256 `7393be7543d32c9763cea198894a9b98db95ceddfde75313eb5ab4d4dd56f109`；
包内版本 `0.6.0`、端点仍只有 `/health` `/detect` `/inpaint`、`ScanActivity` 在、无 Key。
`npm test` 146/146。

**仍未验证**：真机上的扫码配对 + 模型同步 + 推理链路。
