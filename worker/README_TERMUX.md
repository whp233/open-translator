# 手机 Termux 视觉算力节点部署指南

将 `comic-text-detector`（气泡切框 + 像素级文字掩码）和局部 `LaMa` 背景修补放到骁龙 7s Gen 3 手机上运行，为低配置 PC（如 3 代 i5）分担视觉推理算力。

> **硬件说明：** 当前 `server.py` 明确使用 ONNX Runtime `CPUExecutionProvider`，不会自动调用 Qualcomm Hexagon NPU。先把手机作为 ARM64 CPU 节点测速；QNN/NPU 加速需要单独编译运行时与 SDK，后续再单独评估。

## 1. 在手机 Termux 中安装依赖

```bash
pkg update && pkg upgrade -y
pkg install -y python python-numpy python-pillow opencv-python git
pip install onnxruntime
```

> 若 `pip install onnxruntime` 在原生 Termux 找不到 arm64 wheel，可安装 `pkg install tur-repo && pkg install python-onnxruntime`。

## 2. 拉取仓库并下载 ONNX 权重

```bash
git clone https://github.com/whp233/open-translator.git
cd open-translator/worker

# 下载 comictextdetector.pt.onnx 与 lama_large_512px.onnx（默认走 hf-mirror）
python download_models.py
```

> 即使暂时不下载权重，直接运行 `python server.py` 也会启用轻量 OpenCV 兜底模式，方便先测通手机与电脑的连接。

## 3. 启动手机节点

```bash
# USB 直连模式（推荐，配合 adb forward，低延迟且边算边充）
python server.py

# 或局域网 Wi-Fi 一键协同模式（自动打印手机局域网地址 + 6 位配对码）
bash start-lan.sh
```

**安全提醒：** 局域网模式下 `server.py` 会默认生成 6 位配对码（`X-Worker-Token`），请在电脑端「设置」里填入。不要将 8765 端口映射到公网，也不要在公共 Wi-Fi 下关闭配对码校验。

## 4. 电脑端建立 USB 端口转发

手机开启「USB 调试」插上电脑，在电脑终端执行：

```bash
adb forward tcp:8765 tcp:8765
```

随后打开 Open Translator 网页右上角「设置」，填入地址与配对码后点击 **「测试连接并测速」**，看到延迟与 `CTD` / `LaMa` 就绪状态即可使用。切框/修图完成后，Toast 会同时显示「手机推理耗时 / 含局域网传输总耗时」，方便你实测对比 PC 与手机的端到端速度。
