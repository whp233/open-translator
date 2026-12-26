# 手机算力节点 · 懒人接入方案（2026-12-19）

> 状态：**电脑侧已实现**（扫码配对通道、模型库/分发、设置入口与自动配置），沙盒内用假手机节点端到端验证通过；**安卓节点 App 的裁剪移植 + CI 出包 + 真机联调待做**。
> 配套决策见 `docs/DECISIONS_2026-12-16.md` 的 ADR-16；手动 Termux 路径见 `docs/PHONE_COMPUTE_NODE.md`（保留为兜底，不再加功能）。

## 0. 一句话

手机装一个只做「**扫码配对 + 下模型 + 跑推理**」的 App；电脑照旧跑 Node + 浏览器。电脑上点「连接手机（扫码配对）」出二维码，手机 App 扫一下——地址、令牌、端口、模型全部自动配好，之后切框/修图自动走手机，用户不用手输任何地址或配对码。

## 1. 上一版（`feat/phone-host` 分支）哪里走偏，这一版怎么改

| 旧做法 | 问题 | 本版做法 |
|---|---|---|
| 手机当主机：HostServer 托管前端/工程存储/DeepSeek 调用 | Kotlin 重写整套 Node 后端（双后端漂移）、工程数据与 Key 搬上手机，且与「手机不是第二台电脑」「浏览器是几何与渲染真相源」冲突 | 电脑主机不变；手机 App 只做推理服务，不碰工程/前端/Key |
| 多节点调度层（队列/故障转移/自适应选路/指标） | 只有一台手机的场景用不上，复杂度高、难测 | 单节点：只保存一台手机，扫新码即覆盖旧码；不做调度/故障转移 |
| 独立局域网网关 `:3211` + 浏览器→Node→手机→Node→浏览器双跳 | 多端口多进程；base64 JSON 双重解析，ADR 明确要求删 | 临时配对/模型通道只在配对窗口开启（4 个入口，自动关闭）；数据面规划浏览器直连手机（CORS/PNA），Node 代理保留作兼容回退 |
| 手机端接口膨胀（`/crops` `/unload` 等） | 与 ADR「手机只有 /detect、/inpaint 两个无状态张量端点」冲突；`/crops` 还有像素口径分歧（R-21） | 新 App 只保留 `/health` `/detect` `/inpaint` 三个端点 |
| 与 main 无共同祖先、无法合并 | 历史无法复用，重构不可维护 | 只按文件挑着移植（NodeEngine/NodeHttpServer/NodeService/PairClient/ModelSync + CI 思路），不合并历史 |

## 2. 目标与非目标

**目标（用户视角）**

- 三步：电脑点「连接手机」出码 → 手机 App 扫码 → 自动完成配对 + 下模型；**0 次手输地址/令牌**。
- 电脑继续负责前端操作；手机只负责推理算力。
- 换手机/重装只重扫一次；手机离线有明确提示，可手动切回本机节点。

**非目标（明确不做）**

- ❌ 多节点调度 / 故障转移 / 自适应选路 / 负载均衡
- ❌ 手机跑前端、工程存储或云端调用（手机全栈、手机编辑 UI）
- ❌ 公网/跨网段中继（只局域网；USB 用 `adb reverse` 兜底）
- ❌ 手机生成或修改气泡几何（仍是纯张量函数）

## 3. 架构

```text
PC 浏览器（web/ · 几何与渲染唯一真相源）
   │ 本机回环控制
   ▼
PC Node 3210（仍只绑 127.0.0.1）
   ├─ 工程存储 projects/、云端 OCR/翻译代理（DeepSeek Key 不出电脑）
   ├─ 手机配对管理 data/phone-node.json（单节点）
   ├─ 模型库 worker/models（CTD ~95MB、LaMa ~200MB，sha256 清单）
   └─ 临时配对/模型通道（0.0.0.0:8766，仅配对窗口监听，自动关闭）
        ▲ 手机扫码后 HTTP claim + 下载模型
        │
   ┌────┴─ 推理数据面（规划：浏览器 → 手机直连；Node 代理兼容回退）
   ▼
手机 App（Kotlin 前台服务）
   ├─ 扫码配对（zxing 内嵌）→ POST /pair/claim
   ├─ 模型下载（从电脑临时通道拉 ONNX，sha256 校验，存私有目录）
   └─ 推理服务：/health /detect /inpaint（ONNX Runtime Android + XNNPACK，X-Worker-Token 鉴权）
```

## 4. 流程

### 4.1 首次连接（懒人流程）

1. **电脑**：设置 → 视觉算力节点 → 点「连接手机（扫码配对）」。Node 启动临时通道（优先 8766，占用则自动换临时端口），生成一次性配对码（10 分钟有效），弹窗显示二维码。二维码 payload：`{"v":1,"t":"ot-pair","ips":[局域网IP…,127.0.0.1],"port":8766,"secret":"<32位hex>","name":"电脑名"}`（`127.0.0.1` 是 USB `adb reverse` 兜底）。
2. **手机 App**：点「扫码配对」扫码 → 解析 payload → 逐 IP 尝试 `POST /pair/claim`（带上自己的 IP、端口、令牌、设备名/版本/能力）。
3. **电脑**：校验配对码（10 分钟、一次性、常量时间比对）→ 保存唯一手机节点 `{id,ip,port,token,device,version,caps,pairedAt}` → 返回 `modelToken` 与模型清单（name/size/sha256/url/exists）。
4. **手机**：对照本地模型 sha256，只下载缺的/过期的文件（`GET /models/<name>`，带 `X-Model-Token`），显示进度；下完 `POST /pair/done`。
5. **电脑**：浏览器轮询 `/api/phone/status` 发现新节点 → 自动把设置里的 `workerUrl`/`workerToken` 写成手机节点并落 localStorage → 提示「已连接」后关闭弹窗；临时通道在 done 后自动关闭。

### 4.2 日常使用

- 打开电脑页面直接用已保存的手机地址与令牌；切框/修图走现有节点调用链（当前经 Node 代理；直连手机为下一步，见 §6/§9）。
- 换手机/重扫：再点「连接手机」，新 claim 覆盖旧节点；「忘记此手机」清除节点记录。
- 手机离线：节点胶囊显示离线，可点「检测手机在线」重试；「填入本机 / USB 地址」保留手动切回本机 Termux worker 的兜底，不自动故障转移。

### 4.3 模型缺失时

- 弹窗显示每个模型「已就绪 / 缺失 / 下载中」；有缺失时出现「准备模型（电脑端下载缺失项）」按钮，按现有 hf-mirror 地址流式下载到 `worker/models/`。
- 电脑模型不全时，手机下载接口返回明确错误（不会拿到半截文件）。

## 5. 接口契约（v1，已实现部分）

**临时配对/模型通道（`0.0.0.0`，仅配对窗口，自动关闭）**

| 方法/路径 | 鉴权 | 请求 | 响应 |
|---|---|---|---|
| GET /pair/health | 无 | — | `{ok:true, service:"ot-pair"}` |
| POST /pair/claim | 请求体 secret | `{secret, node:{id,ip,port,token,device,version,caps}}` | `{ok, serverName, node, modelToken, modelWindowMs, models:[…]}` |
| GET /models/manifest | `X-Model-Token` | — | `{models:[{name,label,approxMB,exists,size,sha256,url}]}` |
| GET /models/<name> | `X-Model-Token` | — | 二进制流（application/octet-stream + Content-Length） |
| POST /pair/done | `X-Model-Token` | — | `{ok:true}`（0.8 秒后关闭通道） |

规则：claim 一次性（成功即作废配对码）；配对码 10 分钟过期；claim 后为模型下载保留 30 分钟窗口；过期/完成/取消/忘记都会关闭监听；只允许清单内模型名（防路径穿越）；通道不暴露任何主服务接口。

**主服务（仅 `127.0.0.1`，页面调用）**

| 方法/路径 | 作用 |
|---|---|
| POST /api/phone/pair/start | 重启并启动临时通道 → `{ok, port, ips, serverName, expiresAt, qrPayload, qrSvg, models}` |
| POST /api/phone/pair/cancel | 关闭临时通道、作废配对码 |
| GET /api/phone/status | `{paired, node, channel:{active,port,expiresAt,claimed}, offer, models}` |
| POST /api/phone/forget | 清除节点记录并关闭通道 |
| POST /api/models/ensure | 后台下载缺失模型（`worker/models`），进度在 status 的 models 里 |

节点令牌只返回给本机回环页面用于写入设置，不写日志、不进 URL。

**手机节点（App，局域网，规划移植到新 App）**

| 方法/路径 | 鉴权 | 请求 → 响应 |
|---|---|---|
| GET /health | 可带 `X-Worker-Token` | 返回 `{ok, version, models:{ctd,lama}, executionProvider, authRequired}` |
| POST /detect | `X-Worker-Token` | `{imageBase64, confThreshold, maskDilate, denoiseScreentone}` → `{engine, elapsedMs, width, height, boxes, maskDataUrl}` |
| POST /inpaint | `X-Worker-Token` | `{imageBase64, maskBase64, boxes, padPx, dilatePx}` → `{inpaintDataUrl, elapsedMs, …}` |

- 响应带 CORS：`Access-Control-Allow-Origin`（电脑页面来源）、`Access-Control-Allow-Headers: Content-Type, X-Worker-Token`，预检带 `Access-Control-Allow-Private-Network: true`（Chromium 私有网络访问）。
- v1 传输保持 JSON + dataURL（与现有 `worker/server.py` 契约一致，减少一次性改动）；浏览器直连与裸字节/裸 RGBA 优化按实测门槛再上（门槛：传输耗时占单页 >30%）。

## 6. 手机 App 设计（从分支裁剪移植）

**保留并改造**

- `NodeEngine.kt`、`ImageOps.kt`：CTD / LaMa ONNX 推理（ONNX Runtime Android + XNNPACK）。
- `NodeHttpServer.kt`：只保留 `/health` `/detect` `/inpaint`（删 `/crops` `/unload`），补 CORS/PNA 头与令牌鉴权。
- `NodeService.kt`：前台服务 + 通知栏（显示地址/端口/运行状态），防锁屏被杀。
- `PairClient.kt`：扫码解析 + 逐 IP claim（复用现有 zxing 依赖）。
- `ModelSync.kt`：改为向电脑临时通道 `GET /models/manifest` 对比 sha256、`GET /models/<name>` 下载并校验，删掉旧的公网更新逻辑（首版 App 更新从 GitHub Actions artifact 重装）。
- `NodePrefs.kt`：保存节点令牌、设备 id、模型信息。
- `MainActivity.kt`：重写成三屏状态机：**未配对（大按钮「扫码配对」）→ 下载模型（总进度 + 单文件进度）→ 运行中（地址/端口/已加载模型/重置配对）**。

**移除（不移植）**

`HostServer.kt`、`PhoneProjectStore.kt`、`PhoneDeepSeekClient.kt`、`assets/web/*`、`AppUpdater.kt`、`ModelUpdater.kt`、`src/lan-gateway.js`、多节点版 `src/pairing.js`、`src/worker/scheduler.js`、`worker/start-lan.sh` 的自动化部分。

**权限与系统约束**

INTERNET、CAMERA（仅扫码）、FOREGROUND_SERVICE、WAKE_LOCK、ACCESS_NETWORK_STATE；不申请存储/定位权限；模型存 App 私有目录；首次运行引导用户关闭电池优化（厂商差异大，尽力而为）。

**构建与分发**

`mobile-node/` Gradle 工程（Kotlin + Compose + NanoHTTPD + onnxruntime-android + zxing-android-embedded，minSdk 26 / compileSdk 36）；GitHub Actions 构建 debug APK 并上传 artifact（参考分支 `.github/workflows/android-node.yml`）；首版用户从 Actions artifact 下载安装。

## 7. 本次已实现并验证（2026-12-19，电脑侧 + 假手机节点）

**代码**

- `src/phone-pairing.js`（邀请/一次性 claim/单节点持久化/二维码 SVG）、`src/phone-channel.js`（临时配对+模型通道，自动关闭）、`src/phone-models.js`（模型清单 sha256/流式下载/防穿越）、`src/vendor/qrcode-generator.js`（vendored MIT，无 npm 依赖）。
- `src/server.js` 新增 `/api/phone/*`、`/api/models/ensure` 路由；`createAppServer` 支持 `dataDir`/`modelsDir`（环境变量 `OT_DATA_DIR` / `OT_MODELS_DIR`）。
- `web/index.html`、`web/classic.html`：设置里的「连接手机 / 检测手机在线 / 忘记此手机」入口 + 扫码配对弹窗（二维码、步骤、模型状态）；`web/app.js` 负责轮询/自动回填设置/模型下载进度；两套主题 CSS 同步。
- `test/phone-pairing.test.js` 6 项：地址列表与 USB 兜底、二维码 SVG、配对一次性/过期/持久化/覆盖、模型库 sha256/下载/防穿越、通道 claim→清单→下载→done 关闭与鉴权。

**验证结果**

- `npm test`：**57/57**（原 51 + 新 6）。
- `node scripts/ui-smoke.mjs`：**24/24**，0 报错（含经典主题）。
- `npm run verify:m0`：指标与改前一致，无回退。
- 沙盒端到端（`/workspace/phone-e2e.mjs`，假手机节点 + Playwright，**13/13**）：点「连接手机」出二维码（payload 含局域网 IP + 127.0.0.1 兜底 + 一次性 secret）→ 假手机 claim → 带令牌下载模型（sha256 匹配）→ 页面自动填入地址/令牌并写入 localStorage → `/pair/done` 后临时通道自动关闭 → 节点记录持久化 → 「检测手机在线」显示 XNNPACK / CTD+LaMa 已就绪 → 浏览器直连假手机 `/detect`（CORS 预检通过）→ 忘记此手机清除记录；全程 0 JS 报错。
- 说明：假节点只验证协议与 UI 闭环，**不代表真机性能与真 App 行为**。

## 8. 预期结果与验收标准

| 编号 | 场景 | 预期结果 | 当前状态 |
|---|---|---|---|
| R1 | 配对 | 点「连接手机」≤1s 出码；手机扫码后 ≤5s 显示「已连接」并自动填地址/令牌；手输 0 次 | ✅ 假节点已验证 |
| R2 | 模型 | 首次连接自动下载 CTD+LaMa（sha256 校验）；局域网 20MB/s 约 15s，10MB/s 约 35s，2MB/s 约 3 分钟；第二次打开 0 下载 | 协议已验证；真机待测 |
| R3 | 推理 | 切框/修图走手机成功；结果与 Node 代理一致（同图检查）；真机耗时（CTD / LaMa / 含传输）记入文档 | 待真机 |
| R4 | 离线性 | 手机离线时节点胶囊 2s 内变离线；不丢工程数据；可手动切回本机 worker | 机制已有；待真机 |
| R5 | 安全 | 主服务仍只绑 127.0.0.1；临时通道只在配对窗口开放且仅 4 个入口；配对码 10 分钟一次性；模型下载需 modelToken；推理需 X-Worker-Token；DeepSeek Key 不上手机 | 后端已实现；真机待确认 |
| R6 | 回归 | 单测 57/57、ui-smoke 24/24、M0 无回退 | ✅ 已验证 |
| R7 | 真机必测清单 | 装 APK → 扫码配对 → 首次下模型 → 切框/修图跑通一页 → 锁屏 5 分钟后请求成功 → 记录三组耗时 | ⏳ 待用户执行 |

## 9. 实施阶段

- **P0（本轮已完成）**：ADR-16 + 电脑侧配对/模型/自动配置 + 6 项单测 + 假手机节点 E2E。
- **P1（已完成，2026-12-26）**：安卓 App 已裁剪移植并并入 main（`mobile-node/`），GitHub Actions 出包链路已跑通（`.github/workflows/build-phone-apk.yml`，Debug APK 成功产出）。剩余：真机扫码配对 + 模型同步 + 推理的实测验证。
- **P2**：真机联调与实测入档（CORS/PNA、锁屏保活、IP 变化、厂商后台限制）。
- **P3（按实测门槛）**：浏览器直连手机数据面（替换 Node 代理为主路径，代理保留为回退）；裸字节/裸 RGBA 传输优化。
- **P4**：旧 Termux 手动指南降级为「备用路径」；可选 App 更新通道。

## 10. 风险与未验证（诚实清单）

- **安卓 App 已移植/构建，但真机行为仍未验证**：`mobile-node/` 已并入 main，沙盒无 Android SDK 故由 GitHub Actions 编出 Debug APK（已成功产出多版）；**扫码配对、模型自动同步、真机推理均未在真机跑通**，见 `docs/PATCH_REVIEW_V5_2026-12-26.md` 与 `docs/PATCH_REVIEW_V6_2026-12-26.md`。
- **真机网络细节未验证**：CORS/Private Network Access 在真实手机局域网的兼容性、Windows 防火墙首次拦截 8766 入站（当前无弹窗引导）、不同 Wi-Fi 网段/AP 隔离导致配对失败（只给提示）。
- **锁屏保活未验证**：不同厂商杀后台策略不同，依赖前台服务 + 电池白名单，真机需实测。
- **IP 变化**：v1 不做 mDNS/自动发现；手机 IP 变化后需重新扫码（或重新打开 App 看新地址），后续可评估。
- **手机磁盘/传输**：模型约 300MB，手机需 ≥350MB 空余；Wi-Fi 速度决定首次配对等待时间。
- **配对通道无 TLS**：局域网明文 HTTP + 一次性 secret/token；仅限可信局域网，不映射公网。
- **浏览器直连尚未接入 `web/app.js`**：本轮只通过假节点验证 CORS 预检可行；现有检测/修图仍走 Node 代理（设置里填的地址与令牌已自动配置）。
- OCR 裁图已改为电脑浏览器 Canvas 本地裁块（`web/js/ocr-crops.js` → `/api/ocr-bubbles` 的 `cropTargets`），手机节点无需 `/crops`；旧 Termux `worker/server.py` 的 `/crops` 仅保留为未上传 `cropTargets` 时的兼容回退（ADR-13）。

## 11. 旧分支资产处置表

| 分支文件 | 处置 |
|---|---|
| `NodeEngine.kt`、`ImageOps.kt`、`NodeHttpServer.kt`、`NodeService.kt`、`NodePrefs.kt`、`PairClient.kt`、`ModelSync.kt` | 裁剪移植（删 /crops、/unload；模型改从电脑临时通道下载并校验 sha256） |
| `MainActivity.kt` | 重写为三屏（扫码 → 下载模型 → 运行中） |
| `HostServer.kt`、`PhoneProjectStore.kt`、`PhoneDeepSeekClient.kt`、`assets/web/*` | 不移植（手机全栈方向已否决） |
| `AppUpdater.kt`、`ModelUpdater.kt` | 不移植（首版重装更新即可） |
| `src/lan-gateway.js`、多节点版 `src/pairing.js` | 不移植（以单节点 `phone-pairing.js` + `phone-channel.js` 替代） |
| `src/worker/scheduler.js` 等调度层 | 不移植（ADR-16 仍不做） |
| `.github/workflows/android-node.yml` | 参考重写为只构建 APK 并上传 artifact（待 P1） |
| `test/pairing.test.js` | 参考；新 `test/phone-pairing.test.js` 已覆盖核心契约 |
