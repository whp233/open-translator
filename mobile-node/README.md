# Open Translator 手机计算节点（Android 原生版）

替代 Termux Python worker：原生 Android 应用常驻前台服务，提供与 PC 端现有协议完全一致的 HTTP 接口，PC 侧零改动。

## 与现方案的关系

- 协议不变：`GET /health`、`POST /detect`、`POST /inpaint`、`POST /crops`、`POST /unload`，鉴权头 `X-Worker-Token`。
- PC 侧仍通过 Node 代理 `/api/worker/*` 调用，节点地址在设置里填 `http://<手机IP>:8765` 或 USB 转发的 `http://127.0.0.1:8765`。
- Termux 版保留作对照/回退，直到原生版通过同页对照实测。

## 里程碑

| 里程碑 | 内容 | 状态 |
|---|---|---|
| M0 | 工程骨架：前台服务 + HTTP 服务 + `/health` + CI 出 APK | 本次 |
| M1 | `/crops`（Bitmap 裁切）+ 配对码 UI | 待做 |
| M2 | `/detect` CTD ONNX（模型云端下载后加载） | 待做 |
| M3 | `/inpaint` LaMa ONNX | 待做 |
| M4 | 应用自更新（version.json + PackageInstaller）与模型清单更新 | 待做 |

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
