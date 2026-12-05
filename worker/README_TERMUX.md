# 手机 Termux 视觉算力节点部署指南

将 `comic-text-detector`（气泡切框 + 像素级文字掩码）和局部 `LaMa` 背景修补放到骁龙 7s Gen 3 手机上跑，彻底解放 4GB 内存 PC。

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

# 或局域网 Wi-Fi 模式（电脑填手机局域网 IP，如 http://192.168.1.105:8765）
WORKER_HOST=0.0.0.0 python server.py
```

## 4. 电脑端建立 USB 端口转发

手机开启「USB 调试」插上电脑，在电脑终端执行：

```bash
adb forward tcp:8765 tcp:8765
```

随后打开 Open Translator 网页右上角「设置 / 调试」，点击 **「测试手机节点」**，看到 `CTD` / `LaMa` 绿灯亮起即可使用。
