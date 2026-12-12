# 手机 × 电脑分布式算力方案评估（2026-12-12）

> 评估对象：`origin/main` `bbaf678`（手机局域网协同与配对鉴权）+ `docs/PHONE_COMPUTE_NODE.md` + `worker/server.py`。
> 结论：**作为「单台手机协处理器」已经可用（MVP+）；作为「分布式计算平台」还不完备**，缺调度层、可观测性、故障转移和自适应选路。

---

## 一、现在实际怎么跑

```text
PC 浏览器（Canvas 编辑 / 工程状态）
      │  同源 fetch
      ▼
PC Node 服务（:3210，工程存储 + DeepSeek OCR/翻译 + 代理）
      │  X-Worker-Token
      ├──► 手机 Termux Worker（Wi-Fi http://<手机IP>:8765）
      └──► 手机 Termux Worker（USB adb forward 127.0.0.1:8765）
```

- **浏览器不直连手机**，所有跨域问题由 PC Node 代理掉；这是正确选择。
- Worker 接口：`GET /health`、`POST /detect`（CTD 切框 + 文字掩码）、`POST /inpaint`（整页/单框 LaMa）、`POST /crops`（逐泡裁切给云端 OCR）、`POST /unload`。
- 鉴权：`start-lan.sh` 以 `0.0.0.0` 启动时自动生成 6 位配对码（`X-Worker-Token`）；USB/127.0.0.1 默认免密；`WORKER_TOKEN=none` 可显式关闭。
- 低内存：`OT_LOW_MEM=1` 默认开启，空闲 90s 卸载 ONNX 会话；`ThreadingHTTPServer` + `ENGINE._lock` 串行推理。
- 回退：OCR 在 `/crops` 失败时前端回退「编号拼图 OCR」；切框、修图没有本地回退。
- 测速：Toast 同时显示「推理耗时 / 含传输总耗时」，健康检查显示 ORT 版本、ExecutionProvider、低内存模式。

---

## 二、完备性评分

| 维度 | 评分 | 说明 |
|---|---|---|
| 功能闭环（切框/裁泡/修图） | 8/10 | 三个核心视觉任务都能远程执行，OCR/翻译留在云端合理 |
| 部署与使用 | 7/10 | USB 零配置 + 局域网一键脚本 + WakeLock；但每次重启 Worker 会换配对码，Termux 被杀后无自启 |
| 安全 | 5/10 | 有配对码，但 6 位、HTTP 明文、无速率限制/失败锁定；health 原来也强制 Token，导致「在线未配对」被误判离线（本次已修） |
| 调度与编排 | 3/10 | 只有单主节点 + 可选修图节点地址；无队列、并发控制、取消、重试、故障转移、自动选路 |
| 性能与传输 | 4/10 | 每次切框/裁泡都传整页 base64（体积膨胀 33%）；无压缩/分块；无基准持久化；无温度/降频监控 |
| 可观测性 | 5/10 | health + 单次耗时 Toast；无历史指标、无节点心跳、无任务日志 |
| 资源适配（4GB PC） | 8/10 | 手机承担 ONNX，PC 只做 IO/Canvas；低内存与空闲卸载到位 |
| NPU 利用 | 2/10 | 明确使用 CPUExecutionProvider，骁龙 7+ Gen 3 的 Hexagon 未启用（文档已如实说明） |

**综合：约 5.3/10**——能干活，但离「分布式」还差一层调度与治理。

---

## 三、本次已修

1. **`/health` 允许匿名**，并在请求带 Token 时返回 `authOk`。前端现在能区分：
   - 节点离线（连接失败）
   - 节点在线但需填写配对码
   - 节点在线但配对码错误
2. 前端健康检查提示改为「已配对 / 配对码无效 / 需填写配对码 / 免密」，不再把「未配对」笼统显示成「节点离线」。

---

## 四、缺口与建议（按优先级）

### P0 · 半天到两天，收益最大

1. **固定配对码**：在 `start-lan.sh` 里写死一个 `WORKER_TOKEN`（或从 `~/.config/open-translator/worker.env` 读取），避免手机重启后每次回电脑改设置。配对码仍只在可信 Wi-Fi 使用。
2. **节点离线时的明确回退**：
   - 切框：提示「手机节点离线，是否改用 PC 本地 Worker？」并在设置里支持「备用节点地址」。
   - 修图：目前完全硬依赖节点；至少给出可操作的错误文案（启动 `worker/server.py` / 检查 USB 转发）。
3. **传输减重**：`/detect` 与 `/crops` 改为 `multipart/form-data` 二进制上传（或让前端先把长边压到 2400px 再传），省掉 base64 的 33% 膨胀；对 Wi-Fi 下的整页传输很值。
4. **请求超时与取消**：前端 `AbortController` 已有超时；服务端到 Worker 的 fetch 没有取消通道。至少在 Worker 忙时快速返回 429/队列位置，而不是让前端干等 90–180s。

### P1 · 一周量级，进入「分布式」

5. **Worker Registry**：Node 端维护节点表（id、地址、能力 CTD/LaMa、最近 p50/p95、在线状态），`/api/worker/*` 按任务类型和实测耗时选节点。
6. **任务队列**：切框/修图入队（单 Worker 串行），返回 job id；前端轮询或 SSE 看排队/执行/完成，支持取消排队任务。
7. **心跳与自动重连**：前端每 30s health；节点掉线时自动切备用节点/本地 Worker，并在任务条提示。
8. **性能档案落盘**：把每次「推理耗时 / 传输耗时 / 图片尺寸 / 节点」写进 `projects/<id>/metrics.jsonl`，用真实数据决定「大图 LaMa 留 PC、小图切手机」。
9. **温度/降频**：Termux 读 `/sys/class/thermal/thermal_zone*/temp`，health 返回温度；超过阈值暂停接单并提示「手机过热，已暂停」。
10. **重试失败页**：配合 UI 任务条，支持「只重试失败页」。

### P2 · 实验/长期

11. **NPU（QNN Execution Provider）**：需要 Android 上可用的 ONNX Runtime QNN build + Qualcomm AI Engine Direct SDK；Termux 环境难度高，建议先在 PC 上用 QNN EP 验证模型兼容性，再考虑手机。
12. **HTTPS / 组网**：局域网自签证书或 Tailscale/WireGuard，把「可信 Wi-Fi」前提变成可验证的传输安全。
13. **Android 前台服务/自启**：Termux 被杀是长期运行的最大敌人；可用 `termux-services` 或 Termux:Boot。
14. **二进制协议**：msgpack/Protobuf 替代 JSON + base64，为未来多节点、多任务铺路。

---

## 五、安全提醒

- 局域网模式下的 Token 与图像都是 HTTP 明文；**不要做端口映射、不要在公共 Wi-Fi 开 8765**。文档已提醒，建议在 `start-lan.sh` 启动时再打印一行醒目警告。
- 6 位配对码空间约 8.9 亿，暴力猜测不现实，但没有失败计数/封禁；如果以后暴露到更大网络，需要加速率限制。
- PDF 提示词里出现过明文 GitHub PAT，已确认未进入本仓库；请确保已撤销。
