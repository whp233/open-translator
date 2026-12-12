# Android Phone Compute Node

> 状态：局域网 + USB 协同架构与实测指南。当前 Worker 使用 ONNX Runtime `CPUExecutionProvider`，尚未启用 Hexagon NPU。

## 原生 App 一键协同（M1，推荐路线）

`mobile-node/` 的原生 APK 取代 Termux 手工部署：电脑端设置里点「生成配对二维码」→ 手机 App「扫码连接电脑」→ 节点即注册上线，电脑端面板实时显示在线状态/延迟/模型就绪度；模型可经局域网从电脑直传（见 `mobile-node/README.md`）。下方 Termux 流程保留作对照与回退。

## 推荐协同拓扑

```text
PC 浏览器（Canvas 画布 / 手动涂抹 / 排版 / 工程状态）
             |
     PC Node.js 服务端（工程存储 + 云端 OCR/翻译 + 算力路由）
             |  (X-Worker-Token + 耗时统计)
             +--> 局域网 Wi-Fi: http://<手机IP>:8765  (bash worker/start-lan.sh)
             +--> USB 有线转发: http://127.0.0.1:8765 (adb forward tcp:8765 tcp:8765)
             v
 手机 Termux Python Worker（骁龙 7s Gen 3（SM7635）ARM64 CPU）
```

PC 始终是工程原图、图层和撤销历史的唯一数据源；手机只作为无头视觉协处理器，接收原图或裁剪块，返回气泡框/掩码/修补块。

## 任务分流建议（3 代 i5 PC vs 骁龙 7s Gen 3 手机）

| 任务 | 建议位置 | 说明 |
|---|---|---|
| 画布交互、手动画笔/仿制图章、撤销历史、工程保存 | PC 浏览器 + Node | 交互对延迟敏感，工程数据留在电脑本地更安全 |
| DeepSeek OCR / 翻译 API 调用 | PC Node 服务端 | 网络 IO 密集型任务，放手机无加速意义 |
| CTD 气泡检测（整页推理） | 手机节点优先实测 | 独立推理任务，是否更快以同图端到端实测为准 |
| LaMa 局部修补 | 手机（裁剪块）或 PC 分流 | 可在设置中单独指定「修图节点地址」，按实测总耗时切换 |

## 实测方法

每次切框或修图后，前端 Toast 会同时给出「纯推理耗时」与「含局域网传输总耗时」。用同一张漫画页分别测试 PC 与手机，若手机端「含传输总耗时」显著低于 PC，即保留手机主算；若大图 LaMa 受 Wi-Fi 传输拖累，可将修图节点独立切回本地。

## 算力调度层（2026-12-12 夜落地）

浏览器仍然传「主节点地址」，但服务端多了一层调度（`src/worker/scheduler.js`），四件事以前没有：

1. **排队**：每个节点一条串行通道（Worker 本身单模型串行推理），队列上限 4；满了直接回 429，前端不用干等 90–180s。
2. **故障转移**：主节点连不上 / 超时 / 5xx → 自动换下一个候选（其他手机节点 → 本机 PC worker），失败节点冷却 30s。返回体带 `failover[]`，写明「哪个节点、什么错误、什么时候切的」。
3. **自适应选路**：没有显式主节点时按实测 p50/EWMA 排序（`data/worker-stats.json`）；显式设的主节点永远排第一，只有失败才往下走。
4. **实测落盘**：每次推理写 `projects/<工程>/metrics.jsonl`（任务 / 节点 / 是否成功 / 排队 ms / 推理 ms / 图片字节），节点卡与 `/api/worker/plan` 读同一份数据。

接口：`GET /api/worker/plan?task=detect|inpaint&prefer=URL`（仅本机）、`GET /api/worker/stats`；`POST /api/worker/detect|inpaint` 与逐泡 OCR 用的 `/crops` 都走这层。

界面：切框/修图完成时状态栏追加「算在 手机节点 X / PC 本机 · 排队 Nms · 已从 Y 自动切换」；手机节点卡显示实测 p50（切框 / 修图）。

### CTD 分块（大页才开）

`OT_DETECT_TILE=auto` 默认：只有长边 >2048 的页面才按 2×2 分块（每块内缩放 0.68，等同 1500px 常规页），常规 1000–1700px 页仍走原来的整页单次推理——实测 1500px 页分块会把跨接缝的气泡拆成两个半框，且耗时 +67%。`/detect` 支持 `tileMode`（`0` 关、`auto` 默认、数字 = 最多几块）单次覆盖，返回 `tiles` 字段（`1x1` / `2x2`）便于排查。

### OCR 裁泡的路由约束（2026-12-12 夜）

逐泡 OCR 走 `POST /api/ocr-bubbles`：服务端先用 worker 的 `/crops` 把每个气泡裁成小图，再逐张送 DeepSeek。**这一步现在不进调度层**——crops 默认钉死 PC 本机 worker（`WORKER_URL` 可覆盖），detect / inpaint 照旧按本节规则选路；只有环境变量 `OT_CROPS_ROUTE=auto` 才恢复「客户端主节点优先 + 自适应排序」的旧行为，专供排查，不建议常开。

为什么不建议让手机节点跑 `/crops`：

1. **没在真机校准**：手机 0.3.0 的 `/crops` 是 Kotlin 重写（拆泡 + 白边 + 锐化），pad 比例、缩放、锐化强度都没跟 PC 的 Python 实现逐像素对齐。crops 是 OCR 的**唯一输入**，裁切边界差几像素，模型读到的就是另一张图——换节点等于换输入，精度在两个节点之间没法直接比。
2. **手机并不更快**：同一页（`page-05.webp`，1000×1500，195664 bytes）实测 crops 手机 987 / 346ms、PC 187ms（`data/worker-stats.json` 的 p50）。裁图是内存裁剪 + PNG 编码，本来就是 PC 的强项。
3. **传输更亏**：crops 要把整页原图（此页 95KB 起）发到手机、再拉回多张 PNG，局域网往返吃掉选路省下的那点时间。

观察口径：`/api/ocr-bubbles` 响应带 `cropsRoute`（`pc` / `auto`）；改完看 `projects/<工程>/metrics.jsonl` 里 `task:"crops"` 行的 `node.kind` 是否始终为 `pc`，`data/worker-stats.json` 里手机节点的 `crops` 计数不再增长即生效。

待验证：手机 `/crops` 与 PC `/crops` 输出的逐框像素对照（尺寸 / pad / 锐化），以及换回 PC 后 OCR 精度回升的页面级 A/B——两项都还没做，别当结论引用。
