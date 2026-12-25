# 补丁 v5 接入记录：手机节点原生界面重做（open-translator-android-ui-v5.zip）

- 日期：2026-12-26
- 来源：外部补丁 `MainActivity.kt`（789 行）+ `README_ANDROID.md`
- 落地分支：`feat/phone-app-v1`（手机安卓工程所在的归档分支；main 按仓库决策不放安卓工程）
- 结论：**整包采纳**（单文件替换），另补版本号与一处签名相关的 CI 改进

---

## 1. 先回答「为什么手机上还是老前端」

手机 App 不是 PC 网页前端的移植版，它是一套**独立的 Android/Compose 工程**（归档分支的 `mobile-node/`）：

| | PC 工作台 | 手机节点 |
|---|---|---|
| 技术 | 原生 ESM + Canvas，`web/` | Kotlin + Jetpack Compose，`mobile-node/` |
| 代码位置 | main 分支 | 归档分支 `feat/phone-app-v1` |
| v4 补丁的作用 | 换了 FilmRol 主题覆盖层 + 遥看控制台 | **完全没碰**（v4 里没有手机端文件） |

所以 v4 接入后 PC 端变新、手机端不变，是预期内的缺口。v5 补丁正是补这个缺口：把 PC 端那套 FilmRol 色板与极简排版搬到手机原生界面。

## 2. 接入前的复核（逐个核对调用签名）

补丁重写了整个 `MainActivity.kt`，它要调用归档分支里既有的类，签名必须对得上，否则直接编译失败：

| 调用 | 分支实现 | 结论 |
|---|---|---|
| `PairClient.selfIpv4() / randomToken() / parseQr() / claim()` | `PairClient.kt:150/164/42/64` | ✅ 一致 |
| `PairClient.ClaimResult(serverName, baseUrl, modelToken, models)` | `PairClient.kt:29` | ✅ 一致 |
| `PairClient.PairClaimException(serverError, statusCode)` | `PairClient.kt:37` | ✅ 一致 |
| `NodePrefs.getPaired/getToken/setToken/getDeviceId/setPaired/clearPaired` | `NodePrefs.kt:19-54` | ✅ 一致 |
| `ModelSync.syncAll(ctx) { name, pct: Int, note -> }` | `ModelSync.kt:78` | ✅ 一致 |
| `ModelSync.notifyDone(baseUrl, modelToken)` / `modelsDir(ctx)` | `ModelSync.kt:161/60` | ✅ 一致 |

Compose API 版本可用性（`compose-bom:2024.10.01` → Material3 1.3.0、Kotlin 2.0.21）：

- `HorizontalDivider`（M3 ≥1.2）✅
- `LinearProgressIndicator(progress = { … })` �� lambda 重载（M3 ≥1.2）✅
- `mutableIntStateOf`（runtime 1.7）✅
- `catch (_: Exception)`（Kotlin 2.0 支持未使用 catch 参数下划线）✅

结论：**零新增依赖**，不需要动 Gradle 配置。

## 3. 本轮改动

| 位置 | 改动 |
|---|---|
| `feat/phone-app-v1: mobile-node/app/src/main/java/.../MainActivity.kt` | 整体替换为 v5 版本 |
| 同分支 `mobile-node/app/build.gradle.kts` | versionCode 5 → 6、versionName 0.4.1 → 0.5.0（补丁未提，便于与已装旧包区分） |
| main `.github/workflows/build-phone-apk.yml` | 新增「可选固定调试签名」步骤（见 §5） |

界面变化：

- 自带 FilmRol 色板，跟随系统深浅色，顶栏 `☀/☾` 手动切换；
- 修掉旧版裸 `MaterialTheme {}` 导致的**暗色模式黑字叠深灰底**；
- 未配对页：居中 USB/LAN 桥接线稿图 + `01 LAN` / `02 USB` 切换 + 单一胶囊主按钮「扫码连接电脑」；
- 已配对页：设备信息卡 + `/health`、`/detect`、`/inpaint` 三端点状态格 + 启停控制 + CTD/LaMa 真实进度条。

## 4. 红线复核（对构建产物做的，不是只看源码）

- `classes3.dex` 里服务端点只有 `/health`、`/detect`、`/inpaint`；
- 四个 dex 全量扫描 `deepseek` / `sk-…` 命中 0；
- 包内版本号字符串为 `0.5.0`（证明新界面确实在包里）。

## 5. 顺带修掉的一个坑：APK 盖不上旧包

比对两次 CI 出的包，其 **v2 签名证书不同**（`2c5fe3a8…` vs `6c0c9832…`）。原因是工作流把 `ANDROID_USER_HOME` 重定向到 `runner.temp`，AGP 每次都现场生成一次性调试密钥。

后果：手机上已装的 v0.4.1 与新的 v0.5.0 **签名不一致**，`adb install -r` 会报 `INSTALL_FAILED_UPDATE_INCOMPATIBLE`，必须先卸载旧包（会清掉配对信息，重扫一次二维码即可）。

处理：工作流新增可选的固定 keystore 步骤——在仓库 Secrets 配好四个变量
（`OT_DEBUG_KEYSTORE_B64` / `KEY_STORE_PASSWORD` / `KEY_ALIAS` / `KEY_PASSWORD`）后，
后续 APK 使用同一签名即可覆盖安装；分支的 `build.gradle.kts` 本来就支持这套环境变量
（「CI 里设了固定 keystore 时 debug 也同签名，方便覆盖安装」）。未配置时行为不变。

## 6. 未验证 / 已知局限

1. **真机未验证**：只做了 CI 编译与包内静态核查（版本号、端点、密钥、签名），没有在真机上看过界面与交互。
2. **UI 为外部补丁原样落地**：只做了接口与 API 可用性复核，没有替它做设计判断——如果真机观感仍不合预期，下一轮再按截图反馈调。
3. **接口层未动**：`NodeHttpServer` / `NodeEngine` / `ModelSync` 一行未改，只有界面层变了。
