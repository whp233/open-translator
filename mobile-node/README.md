# Open Translator 手机计算节点（Android 原生版 · 单节点懒人接入 v1）

替代 Termux Python worker：原生 Android 应用常驻前台服务，给电脑工作台做「**扫码配对 + 下模型 + 跑推理**」。
协议与电脑端 `docs/PHONE_NODE_DESIGN.md`（ADR-16）一致；本 App 只做无状态张量端点。

## 电脑侧配套（已合入 main）

- 设置 → 「连接手机（扫码配对）」→ 弹窗显示二维码（payload：`{"v":1,"t":"ot-pair","ips":[…],"port":8766,"secret":"…","name":"…"}`），
  同时打开临时配对/模型通道（`0.0.0.0:8766`，仅 `/pair/health`、`/pair/claim`、`/models/manifest`、`/models/<name>`、`/pair/done`）。
- 配对成功即一次性作废二维码；浏览器轮询 `/api/phone/status` 自动把主节点地址/令牌写进设置；通道在 `/pair/done` 或过期后自动关闭。

## App 流程（三屏状态机）

1. **未配对**：一个「📷 扫码配对」大按钮 → 扫电脑弹窗里的二维码；
   `PairClient` 逐 IP `POST /pair/claim`（带本机 IP/端口 8765/推理令牌/设备信息）→ 拿回 `modelToken` + 模型清单。
2. **下载模型**：自动从 `GET {base}/models/manifest`（`X-Model-Token`）对比 sha256，
   缺的/过期的流式下载到 `.part` → 校验 → 原子改名；完成后 `POST /pair/done`（由电脑侧 0.8s 后关闭通道）。
3. **运行中**：前台服务监听 `0.0.0.0:8765`；显示本机地址、模型就绪状态；可重新扫码 / 忘记电脑。

## 接口（手机节点，`X-Worker-Token` 鉴权）

| 方法/路径 | 鉴权 | 说明 |
|---|---|---|
| GET /health | 匿名 | 未带/错令牌只回 `{ok, node, authRequired}`；正确令牌返回 `platform/machine/device/caps/version/models/executionProvider` |
| POST /detect | 必须 | CTD 切框：`{imageBase64, confThreshold, maskDilate, denoiseScreentone}` → `{boxes, maskDataUrl, …}` |
| POST /inpaint | 必须 | LaMa 修图：`{imageBase64, maskBase64, boxes, padPx, dilatePx}` → `{inpaintDataUrl, …}` |

- 响应带 CORS（按请求 `Origin` 回显、`Access-Control-Allow-Private-Network: true`），`OPTIONS` 预检返回 204。
- 推理令牌 = 12 位（去除易混字符），配对时生成并存 SharedPreferences；电脑端注册表里同一令牌用于 `X-Worker-Token`。
- 本版不暴露 `/crops`、`/unload`（切块由电脑本机做，ADR-13；卸载走空闲 90 秒自动释放）。

## 构建

- 本地：`cd mobile-node && ./gradlew :app:assembleDebug`（需要 JDK 17 + Android SDK platform 36 / build-tools 36）。
- CI：`.github/workflows/android-node.yml`（推送到 main/review/feat 分支的 `mobile-node/**` 改动触发，artifact `ot-node-debug-apk`）。

## 版本

- 0.4.0（versionCode 4）：单节点懒人接入 v1（扫码配对 + 自动下模型 + 三屏状态机 + CORS/PNA + `/health` 最小化）。
- 0.3.0：多节点版（旧 `/pair/claim` + `X-LAN-Token` 协议，已废弃）。
