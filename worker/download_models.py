#!/usr/bin/env python3
"""
一键下载 Open Translator 手机节点所需的 ONNX 权重到 worker/models/。
支持自动检测国内镜像 (HF_ENDPOINT=https://hf-mirror.com)。
"""

import os
import urllib.request
from pathlib import Path

MODELS_DIR = Path(__file__).resolve().parent / "models"
MODELS_DIR.mkdir(parents=True, exist_ok=True)

HF_BASE = os.environ.get("HF_ENDPOINT", "https://hf-mirror.com").rstrip("/")

FILES = [
    (
        "comictextdetector.pt.onnx",
        f"{HF_BASE}/ogkalu/comic-text-and-bubble-detector/resolve/main/comictextdetector.pt.onnx",
        "漫画气泡检测 + 像素级文字掩码 (约 90MB)",
    ),
    (
        "lama_large_512px.onnx",
        f"{HF_BASE}/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx",
        "局部背景修补 LaMa ONNX (约 200MB)",
    ),
]


def download(name: str, url: str, desc: str):
    dest = MODELS_DIR / name
    if dest.exists() and dest.stat().st_size > 1_000_000:
        print(f"[跳过] {name} 已存在 ({dest.stat().st_size // 1024 // 1024} MB)")
        return
    print(f"[下载] {name} — {desc}")
    print(f"       URL: {url}")
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=60) as resp, open(dest, "wb") as f:
        total = int(resp.headers.get("Content-Length", "0"))
        done = 0
        while True:
            chunk = resp.read(256 * 1024)
            if not chunk:
                break
            f.write(chunk)
            done += len(chunk)
            if total > 0:
                pct = done * 100 // total
                print(f"\r       进度: {pct}% ({done // 1024 // 1024}/{total // 1024 // 1024} MB)", end="", flush=True)
        print("\n       完成！")


if __name__ == "__main__":
    print(f"模型保存目录: {MODELS_DIR}")
    for fname, url, desc in FILES:
        try:
            download(fname, url, desc)
        except Exception as e:
            print(f"\n[失败] {fname}: {e}")
            print("       你也可以手动下载 ONNX 权重并放到 worker/models/ 目录下。")
