# Open Translator 手机计算节点（Android 原生版）

替代 Termux Python worker：原生 Android 应用常驻前台服务，提供与 PC 端现有协议完全一致的 HTTP 接口，PC 侧零改动。

## 与现方案的关系

- 协议不变：`GET /health`、`POST /detect`、`POST /inpaint`、`POST /crops`、`POST /unload`，鉴权头 `X-Worker-Token`。
- PC 侧仍通过 Node 代理 `/api/worker/*` 调用，节点地址在设置里填 `http://<手机IP>:8765` 或 USB 转发的 `http://127.0.0.1:8765`。
- Termux 版保留作对照/回退，直到原生版通过同页对照实测。

## 里程碑

| 里程碑 | 内容 | 状态 |
|---|---|---|
| M0 | 工程骨架：前台服务 + HTTP 服务 + `/health` + CI 出 APK | ✅ 64ac5c5 |
| M1 | **扫码配对部署**：电脑端二维码 → App 扫码 claim 注册 → PC 设置面板节点在线可见；模型经局域网从电脑预下载（CTD 90MB + LaMa 198MB，SHA256 校验、断点安全 `.part` 原子改名） | ✅ 本轮 |
| M2 | `/crops`（Bitmap 裁切/拆泡 + 白边 + 轻度锐化，与 PC worker 同协议） | ✅ 0.3.0 |
| M3 | `/detect` CTD ONNX（1024 letterbox + NMS + 文字掩码 PNG） | ✅ 0.3.0（代码，待真机测速） |
| M4 | `/inpaint` LaMa ONNX（纯色气泡直接填色，复杂背景跑 512 LaMa；掩码含白色描边光环，保留气泡框线） | ✅ 0.3.0（代码，待真机测速） |
| M5 | 应用自更新（version.json + PackageInstaller） | 桩已就位 |

`/health` 的 `caps` 会按模型文件是否存在返回 `health / crops / detect / inpaint`；电脑端节点卡「设为主节点」在检测到 `detect` 后开放，并同时把修图路由指向该节点。主动推理默认尝试 XNNPACK，失败自动回退 CPU。

## 一键协同部署流程（M1）

1. 电脑端工作台 → 设置 → 「手机节点 · 扫码一键协同」→ **生成配对二维码**（10 分钟有效）。
2. 手机安装 APK（GitHub Actions 的 `ot-node-debug-apk`），打开 App → **扫码连接电脑** → 对准二维码。
3. App 自动：生成 6 位配对码 → 切到局域网监听 `0.0.0.0:8765` → 向电脑局域网配对网关 `claim` 注册 → 启动前台服务。全程 3 次点击。
4. 电脑端设置面板出现节点卡片（在线 / 延迟 / 模型就绪状态）；模型下载完成后点「设为主节点」即可让切框与修图都走手机。
5. 可选：App 里「下载 / 补齐模型」，从电脑 `:3211` 局域网网关直传（不耗外网）；下载完成后推理即用。

配对协议（PC 端 `src/pairing.js` + `src/lan-gateway.js`）：二维码 payload 为
`{"v":1,"t":"ot-pair","ips":[...],"port":3211,"secret":"…","name":"电脑名"}`；
claim 成功下发 `lanToken`（仅存两端，用于模型清单/下载鉴权）；注册表按 deviceId upsert，持久化 `data/pairing-nodes.json`。
局域网网关只暴露 `/pair/claim` 与 `/models/*`，工程/设置数据面完全不经过它。

## 更新策略（已定：A+C）

- **A 应用自更新**：GitHub Actions 用固定 keystore 签名出包；应用启动时拉 `version.json` 比对版本，下载新 APK 并校验 SHA256，走系统 PackageInstaller 安装（用户点一次「安装」）。
- **C 模型/配置热更**：CTD（约 94MB）与 LaMa（约 198MB）不打进 APK，首启从清单 URL 下载到 `filesDir/models/`，校验 SHA256 后加载；后续模型更新只换文件不换应用。
- 不采用 Tinker 一类运行时热补丁：Android 16 对动态代码执行限制多，v1 维护成本不划算。

## 构建

本地无 Android SDK（4GB 内存机），只走 GitHub Actions：`.github/workflows/android-node.yml`。

固定签名：keystore 以 base64 放 GitHub Secrets（`ANDROID_KEYSTORE_B64`、`KEY_ALIAS`、`KEY_STORE_PASSWORD`、`KEY_PASSWORD`），**禁止换签名**，否则自更新无法覆盖安装。

## 约束

- 设备基线：骁龙 7s Gen 3（SM7635）、Android 16 / SDK 36、arm64-v8a。
- `minSdk 26`、`targetSdk 36`（和实现时核对 Android 16 前台服务类型要求）。
- 包名（暂定，开工前可改）：`com.whp233.opentranslator.node`
