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
