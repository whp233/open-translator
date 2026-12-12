# Open Translator: Product and Engine Architecture

## 产品定位

Open Translator 是面向漫画/同人汉化工作流的垂直工作台（导入 -> 切框 -> 识字 -> 修图 -> 初翻 -> 嵌字 -> 校对 -> 导出），不追求重写为通用 PS 编辑器。

## 从 PhotoCraft 等 Clean-Room 编辑器借鉴的工程原则

1. **命令模式解耦**：逐步将 `web/app.js` 中的流程动作抽离为独立命令（如 `boxes.detect`、`ocr.run`、`repair.apply`、`translation.apply`），让网页按钮、批处理脚本与 AI Agent 复用同一套入口。
2. **非破坏性数据模型**：原图只读；AI 自动修补与手动涂抹分双层存储；文本框使用归一化坐标以兼容不同分辨率导出。
3. **保持轻量技术栈**：继续坚持 Node.js 零依赖 + 原生 Canvas 2D + Python ONNX Worker，不引入重型构建工具或 Rust/WebGPU 重写负担。

## 命令层落地（2026-12-12）

`web/js/commands.js` 已把四个流程动作从 `app.js` 抽出，对应上面的「命令模式解耦」：

| 命令 | 作用 | 返回 |
|---|---|---|
| `boxes.detect` | CTD 切框 + 文字掩码；0 框不覆盖已有气泡 | `{ res, boxes, preserved }` |
| `ocr.run` | 逐泡裁切 OCR；节点离线自动回退编号拼图 | `{ via, res, filled, total }` |
| `repair.apply` | 整页/单框 LaMa 修补 | `{ res, partial }` |
| `translation.apply` | 结合上下文与术语表的 AI 初翻 | `{ res, updated }` |
| `page.process` | 按缺失阶段串行执行以上四步 | `{ ok, steps, outputs }` |

约定：

- 命令只负责「请求服务端/视觉节点 + 回填传入的 page 对象」，不碰 DOM、不弹窗、不写 history；
  渲染、撤销、Toast 由 `app.js` 的 UI 层负责。
- 浏览器内可直接调用：`window.OT.run('translation.apply', { targetIds: ['box-1'] })`。
- 阶段进度判定在 `web/js/progress.js`（纯函数、无 DOM 依赖，`test/progress.test.js` 覆盖）。
- 下一步若要让 CLI / Python / Agent 直接调用，可把同一套命令下沉到 `src/commands/` 或暴露
  `POST /api/commands/:name`，而不必复制业务逻辑。
