# Open Translator: Product and Engine Architecture

## 产品定位

Open Translator 是面向漫画/同人汉化工作流的垂直工作台（导入 -> 切框 -> 识字 -> 修图 -> 初翻 -> 嵌字 -> 校对 -> 导出），不追求重写为通用 PS 编辑器。

## 从 PhotoCraft 等 Clean-Room 编辑器借鉴的工程原则

1. **命令模式解耦**：逐步将 `web/app.js` 中的流程动作抽离为独立命令（如 `boxes.detect`、`ocr.run`、`repair.apply`、`translation.apply`），让网页按钮、批处理脚本与 AI Agent 复用同一套入口。
2. **非破坏性数据模型**：原图只读；AI 自动修补与手动涂抹分双层存储；文本框使用归一化坐标以兼容不同分辨率导出。
3. **保持轻量技术栈**：继续坚持 Node.js 零依赖 + 原生 Canvas 2D + Python ONNX Worker，不引入重型构建工具或 Rust/WebGPU 重写负担。
