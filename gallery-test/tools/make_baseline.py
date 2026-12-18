#!/usr/bin/env python3
"""Build the deterministic baseline ("before") fixture for M0 calibration.

This is a calibration fixture, NOT a real model run:
- OCR text is taken from hand annotations, then deliberately degraded (missing boxes + 1 typo)
- Translation is taken from annotations, then deliberately degraded (missing 2 boxes + 1 U+FFFD glyph)
- Flat-box inpaint simulates the old partial fill: 82% of ink pixels erased, 18% residual left
- Typesetting uses a fixed 68px font (no auto-fit), causing overflow on wide-short captions
"""
import json, sys
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
PAGES = ROOT / "pages"
ANNO = ROOT / "annotations"
RUN = ROOT / "runs" / "baseline-v0"
(RUN / "cleaned").mkdir(parents=True, exist_ok=True)

OCR_MISSING = {"p1_b6", "p2_b1", "p3_b5"}
OCR_TYPO = {"p1_b1": ("おはよう、先輩！", "おはよう、先輩")}
TRANS_MISSING = {"p1_b3", "p3_b1"}
TRANS_CORRUPT = {"p2_b2": "有人在吗？\ufffd"}
FIXED_FONT_SIZE = 68


def luma(px):
    return px[0] * 0.299 + px[1] * 0.587 + px[2] * 0.114


def make_cleaned(page_png, anno, out_path):
    img = Image.open(page_png).convert("RGB")
    pix = img.load()
    W, H = img.size
    for b in anno["boxes"]:
        if b["type"] != "flat":
            continue
        tr = b["textRect"]
        x0, y0 = int(tr["x"] * W), int(tr["y"] * H)
        x1, y1 = int((tr["x"] + tr["w"]) * W), int((tr["y"] + tr["h"]) * H)
        for y in range(y0, min(H, y1)):
            for x in range(x0, min(W, x1)):
                p = pix[x, y]
                if luma(p) < 150:
                    # deterministic partial erase: leave ~18% residual specks
                    if ((x * 7 + y * 13) % 100) >= 18:
                        pix[x, y] = (255, 255, 255)
    img.save(out_path, "PNG", optimize=True)


def main():
    pages_out = []
    for anno_path in sorted(ANNO.glob("*.json")):
        anno = json.loads(anno_path.read_text(encoding="utf-8"))
        page_png = PAGES / anno["page"]
        make_cleaned(page_png, anno, RUN / "cleaned" / anno["page"])
        boxes = []
        for b in anno["boxes"]:
            box = {
                "id": b["id"], "order": b["order"],
                "x": b["x"], "y": b["y"], "w": b["w"], "h": b["h"],
                "preset": b["preset"], "writingMode": b["writingMode"],
                "sfxMode": b["sfxMode"],
                "status": "pending",
                "fontSize": FIXED_FONT_SIZE,
                "strokeWidth": 3,
                "rotation": 0,
            }
            orig = b.get("originalText", "")
            trans = b.get("translatedText", "")
            if b["id"] in OCR_MISSING:
                orig = ""
            if b["id"] in OCR_TYPO:
                orig = OCR_TYPO[b["id"]][1]
            if b["id"] in TRANS_MISSING:
                trans = ""
            if b["id"] in TRANS_CORRUPT:
                trans = TRANS_CORRUPT[b["id"]]
            if b["type"] == "sfx":
                trans = ""
            box["originalText"] = orig
            box["translatedText"] = trans
            if trans:
                box["status"] = "draft"
            boxes.append(box)
        pages_out.append({
            "page": anno["page"],
            "filename": anno["page"],
            "width": anno["width"], "height": anno["height"],
            "boxes": boxes,
        })

    project = {
        "name": "M0 校准夹具 · baseline-v0",
        "kind": "m0-run",
        "runner": "fixture-baseline-v0",
        "pages": pages_out,
    }
    (RUN / "project.json").write_text(json.dumps(project, ensure_ascii=False, indent=2), encoding="utf-8")
    manifest = {
        "name": "baseline-v0",
        "kind": "calibration-fixture",
        "note": "模拟旧路径：OCR 漏 3 框 + 1 处漏字；译文缺 2 框 + 1 处 U+FFFD；白泡只擦 82% 墨迹（残字约 18%）；固定 68px 字号导致溢出。",
        "ocr": "fixture", "translate": "fixture", "inpaint": "fixture-partial-82", "typeset": "fixture-fixed-68px",
    }
    (RUN / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print("baseline fixture written to", RUN)


if __name__ == "__main__":
    main()
