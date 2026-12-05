# Open Translator (v0.2 混合架构版)

贴近原生汉化组工作流的轻量级漫画/本子翻译工作台。专为 **4GB 内存 PC + 手机 Termux 分布式算力** 设计：

- **PC 端（零 npm 依赖 + 原生 Canvas 前端）**：仅占 ~150MB 内存，负责图源管理、气泡编号拼图、双修补层精修（含网点**仿制图章**与触控笔刷）、汉化组翻校双栏与竖排**纵中横（`！？`）**嵌字导出。
- **手机 Termux 节点（`worker/`）**：运行 `comic-text-detector` ONNX（切气泡 + 像素级文字掩码）与分级局部 `LaMa` 背景修补（纯白气泡像素掩码无损填白，渐变/网点/拟声词局部裁切修补），通过 USB `adb forward` 直连电脑。
- **云端拼图 OCR + 翻校**：把切好的气泡加上留白排成 1 张纯白底 `[#1] [#2]...` 编号拼图发给 DeepSeek OCR，彻底解决整页密集分镜下的单框退化与复读循环，单页仍仅计 1 张费用。

## 快速启动

### 1. 电脑端（Node 18.18+ / Node 24，无需 `npm install`）

```bash
cp .env.example .env   # 可选：填入 DEEPSEEK_API_KEY，也可直接在网页「设置」填写
npm start
```

打开 `http://127.0.0.1:3210`。

### 2. 手机 Termux 算力节点（详见 `worker/README_TERMUX.md`）

```bash
# 手机 Termux 内
cd open-translator/worker
python download_models.py   # 下载 comictextdetector.pt.onnx 与 lama_large_512px.onnx
python server.py

# 电脑终端（USB 直连）
adb forward tcp:8765 tcp:8765
```

## 推荐汉化流程

1. **导入图源** → 点 **「1. 手机切框 (CTD)」** 获取气泡框与像素级文字掩码；必要时手动画框补选拟声词。
2. 点 **「2. 拼图 OCR」** → 自动生成白底编号拼图并回填每条气泡的日文原文。
3. 点 **「3. 手机修图 (LaMa)」** → 生成独立的 `AI 修补层`；若网点区有局部糊块，切 **「擦 AI 修图」** 或用 **「仿制图章」**（Alt+点击或触控设取样点）从旁边吸取网点刷平。
4. 在右侧配置术语表 → 点 **「4. AI 初翻」** 并逐条校对、切换样式预设（对话 / 独白 / 爆发 / 拟声）与自动适框字号 → 点 **「5. 导出 PNG」**。

## 运行测试

```bash
npm test
```
