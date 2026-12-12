#!/usr/bin/env python3
"""CTD 切框 A/B 基准：同一页、不同分块策略（OT_DETECT_TILE）的框数与耗时对比。

用法:
  python scripts/bench-detect.py --worker http://127.0.0.1:8767 --modes 0,2,4,auto
产物:
  gallery-test/bench/<page>_<mode>.png   掩码叠加图（红=文字掩码），用于肉眼比对漏检
  gallery-test/bench/result.json         原始结果
"""
import argparse
import base64
import glob
import io
import json
import os
import sys
import time
import urllib.request

from PIL import Image
import numpy as np


def post_json(url, payload, timeout=300):
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def load_rgb(path):
    with Image.open(path) as im:
        return np.array(im.convert("RGB")), im.size


def overlay(rgb, mask_png_bytes, out_path):
    mask = Image.open(io.BytesIO(mask_png_bytes)).convert("RGBA")
    if mask.size != (rgb.shape[1], rgb.shape[0]):
        mask = mask.resize((rgb.shape[1], rgb.shape[0]), Image.NEAREST)
    base = Image.fromarray((rgb.astype(np.float32) * 0.45).astype(np.uint8)).convert("RGBA")
    hit = np.array(mask)[:, :, 3] > 30
    arr = np.array(base)
    arr[hit] = (255, 40, 40, 255)
    Image.fromarray(arr).save(out_path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--worker", default="http://127.0.0.1:8767")
    ap.add_argument("--pages", default="gallery-test/page-0*.webp")
    ap.add_argument("--modes", default="0,2,4,auto")
    ap.add_argument("--out", default="gallery-test/bench")
    ap.add_argument("--conf", type=float, default=0.38)
    args = ap.parse_args()

    os.makedirs(args.out, exist_ok=True)
    pages = sorted(glob.glob(args.pages))
    modes = [m.strip() for m in args.modes.split(",") if m.strip()]
    results = []

    for page in pages:
        rgb, size = load_rgb(page)
        image_b64 = "data:image/jpeg;base64," + base64.b64encode(
            __import__("cv2").imencode(".jpg", rgb[:, :, ::-1], [int(__import__("cv2").IMWRITE_JPEG_QUALITY), 92])[1]
        ).decode("ascii")
        name = os.path.splitext(os.path.basename(page))[0]
        row = {"page": name, "size": size, "modes": {}}
        for mode in modes:
            t0 = time.time()
            try:
                res = post_json(args.worker + "/detect", {
                    "imageBase64": image_b64,
                    "confThreshold": args.conf,
                    "maskDilate": 3,
                    "tileMode": mode,
                })
            except Exception as exc:  # noqa: BLE001
                print(f"[ERR] {name} mode={mode}: {exc}")
                row["modes"][mode] = {"error": str(exc)}
                continue
            wall = int((time.time() - t0) * 1000)
            boxes = res.get("boxes", [])
            mask_bytes = base64.b64decode(res["maskDataUrl"].split(",", 1)[1])
            overlay(rgb, mask_bytes, os.path.join(args.out, f"{name}_mode{mode}.png"))
            areas = [b["w"] * b["h"] for b in boxes]
            confs = [b.get("confidence", 0) for b in boxes]
            row["modes"][mode] = {
                "boxes": len(boxes),
                "wallMs": wall,
                "engineMs": res.get("elapsedMs"),
                "tiles": res.get("tiles"),
                "meanConf": round(float(np.mean(confs)), 3) if confs else None,
                "smallBoxes": sum(1 for b in boxes if (b["w"] * size[0]) < 40 or (b["h"] * size[1]) < 40),
                "maskPx": int(np.count_nonzero(np.array(Image.open(io.BytesIO(mask_bytes)))[:, :, 3] > 30)),
            }
            print(f"{name} mode={mode:>4} boxes={len(boxes):>2} small={row['modes'][mode]['smallBoxes']:>2} "
                  f"wall={wall:>5}ms engine={res.get('elapsedMs')}ms tiles={res.get('tiles')} "
                  f"meanConf={row['modes'][mode]['meanConf']} maskPx={row['modes'][mode]['maskPx']}")
        results.append(row)

    with open(os.path.join(args.out, "result.json"), "w", encoding="utf-8") as fh:
        json.dump(results, fh, ensure_ascii=False, indent=2)
    print("saved ->", os.path.join(args.out, "result.json"))


if __name__ == "__main__":
    sys.exit(main())
