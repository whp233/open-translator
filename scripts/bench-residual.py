#!/usr/bin/env python3
"""
残字率 / 擦除覆盖率度量（极性无关版）

原口径的坑：黑底白字区域（封面 logo）里，黑色背景像素本身 luma 很低，
会被误判成「残留的墨」，所以改成：
  1) 用大核中值滤波估计局部背景 bg
  2) 墨迹 = |gray - bg| > 阈值（白字黑底、黑字白底都能识别）
  3) 墨迹像素在「原图 + 修图层」合成后是否发生变化：
     没变化 = 没被修掉的残留字；变了 = 已修掉
残字率 = 框内墨迹中未被修掉的比例；擦除覆盖率 = 框内墨迹中已被修掉的比例。
"""
import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

INK_DIFF = 40     # 与局部背景的灰度差超过该值算墨迹
CHANGE_DIFF = 25  # 修图前后灰度差超过该值算「被处理过」
BG_KERNEL = 41    # 局部背景中值滤波核


def _boxes_mask(boxes, h, w):
    m = np.zeros((h, w), dtype=bool)
    for b in boxes or []:
        x1 = max(0, int(round(float(b.get("x", 0)) * w)))
        y1 = max(0, int(round(float(b.get("y", 0)) * h)))
        x2 = min(w, int(round((float(b.get("x", 0)) + float(b.get("w", 0))) * w)))
        y2 = min(h, int(round((float(b.get("y", 0)) + float(b.get("h", 0))) * h)))
        if x2 > x1 and y2 > y1:
            m[y1:y2, x1:x2] = True
    return m


def page_residual(raw_path, mask_path, auto_path, boxes=None):
    raw = np.array(Image.open(raw_path).convert("RGB")).astype(np.float32)
    mask = np.array(Image.open(mask_path).convert("L"))
    auto = np.array(Image.open(auto_path).convert("RGBA")).astype(np.float32)
    h, w = mask.shape[:2]
    if auto.shape[:2] != (h, w):
        auto = np.array(Image.open(auto_path).convert("RGBA").resize((w, h))).astype(np.float32)
    alpha = auto[:, :, 3:4] / 255.0
    comp = raw * (1 - alpha) + auto[:, :, :3] * alpha

    gray = cv2.cvtColor(raw.astype(np.uint8), cv2.COLOR_RGB2GRAY).astype(np.float32)
    bg = cv2.medianBlur(gray.astype(np.uint8), BG_KERNEL).astype(np.float32)
    ink = np.abs(gray - bg) > INK_DIFF

    cgray = cv2.cvtColor(comp.astype(np.uint8), cv2.COLOR_RGB2GRAY).astype(np.float32)
    changed = np.abs(cgray - gray) > CHANGE_DIFF

    in_box = _boxes_mask(boxes, h, w)
    ink_all = ink & (mask > 127)
    ink_box = ink_all & in_box
    changed_all = changed & ink_all
    changed_box = changed_all & in_box

    def rate(num, den):
        return round(num / den, 5) if den else None

    return {
        "inkPixels": int(ink_all.sum()),
        "residualRate": rate(int((ink_all & ~changed_all).sum()), int(ink_all.sum())),
        "repairCoverage": rate(int(changed_all.sum()), int(ink_all.sum())),
        "inBoxInkPixels": int(ink_box.sum()),
        "inBoxResidualRate": rate(int((ink_box & ~changed_box).sum()), int(ink_box.sum())),
        "inBoxRepairCoverage": rate(int(changed_box.sum()), int(ink_box.sum())),
        "inBoxResidualPixels": int((ink_box & ~changed_box).sum()),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--project", required=True)
    ap.add_argument("--out", default="")
    args = ap.parse_args()
    proj = Path(args.project)
    data = json.loads((proj / "project.json").read_text(encoding="utf-8"))
    pages = []
    agg = {"ink": 0, "resid": 0, "cov": 0, "boxInk": 0, "boxResid": 0, "boxCov": 0}
    for p in data.get("pages", []):
        if not (p.get("maskFile") and p.get("autoInpaintFile")):
            pages.append({"file": p.get("originalFilename"), "skipped": "no mask/auto"})
            continue
        raw = proj / "raw" / p["rawFile"]
        mask = proj / "mask" / p["maskFile"]
        auto = proj / "auto" / p["autoInpaintFile"]
        if not (raw.exists() and mask.exists() and auto.exists()):
            pages.append({"file": p.get("originalFilename"), "skipped": "missing file"})
            continue
        r = page_residual(raw, mask, auto, p.get("boxes"))
        r["file"] = p.get("originalFilename")
        pages.append(r)
        agg["ink"] += r["inkPixels"]
        agg["resid"] += r["inkPixels"] * (r["residualRate"] or 0)
        agg["cov"] += r["inkPixels"] * (r["repairCoverage"] or 0)
        agg["boxInk"] += r["inBoxInkPixels"]
        agg["boxResid"] += r["inBoxResidualPixels"]
        agg["boxCov"] += r["inBoxInkPixels"] * (r["inBoxRepairCoverage"] or 0)

    out = {"project": proj.name, "pages": pages,
           "overall": {
               "residualRate": round(agg["resid"] / agg["ink"], 5) if agg["ink"] else None,
               "repairCoverage": round(agg["cov"] / agg["ink"], 5) if agg["ink"] else None,
               "inBoxResidualRate": round(agg["boxResid"] / agg["boxInk"], 5) if agg["boxInk"] else None,
               "inBoxRepairCoverage": round(agg["boxCov"] / agg["boxInk"], 5) if agg["boxInk"] else None,
           }}
    pct = lambda v: "-" if v is None else ("%.2f%%" % (v * 100))
    print("| 页 | 墨迹像素 | 全页残字率 | 框内残字率 | 框内擦除覆盖率 |")
    print("|---|---:|---:|---:|---:|")
    for p in pages:
        if p.get("skipped"):
            print("| " + str(p.get("file")) + " | - | - | - | - |")
            continue
        print("| " + str(p["file"]) + " | " + str(p["inkPixels"]) + " | " + pct(p["residualRate"])
              + " | " + pct(p.get("inBoxResidualRate")) + " | " + pct(p.get("inBoxRepairCoverage")) + " |")
    o = out["overall"]
    print()
    print("整体：全页残字率 " + pct(o["residualRate"]) + "，框内残字率 " + pct(o["inBoxResidualRate"])
          + "，框内擦除覆盖率 " + pct(o["inBoxRepairCoverage"]))
    if args.out:
        Path(args.out).write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
        print("saved", args.out)


if __name__ == "__main__":
    main()
