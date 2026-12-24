#!/usr/bin/env python3
"""离线为工程生成气泡区域（region）：形状剖面 + 框内外分类 + 并框拆分。

用法:
  python3 scripts/regions.py <project_dir> [--write] [--debug-dir DIR]

  <project_dir>  含 project.json / raw / mask 的工程目录
  --write        把 shape/src/scope 写回 project.json（并把并框拆成多个框）
  --debug-dir    输出调试图（轮廓 + 安全区 + 剖面）

不调用任何云端接口；纯本地 CV。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "worker"))

import segment  # noqa: E402


def load_mask(path: Path, shape) -> np.ndarray:
    if not path.exists():
        return None
    im = Image.open(path)
    a = np.array(im)
    if a.ndim == 3:
        # CTD 掩码以 RGBA 存（洋红 + alpha），取 alpha 或亮度
        a = a[:, :, 3] if a.shape[2] == 4 and a[:, :, 3].max() > 0 else a[:, :, :3].max(axis=2)
    if a.shape[:2] != shape[:2]:
        a = cv2.resize(a, (shape[1], shape[0]), interpolation=cv2.INTER_LINEAR)
    return (a > 127).astype(np.uint8) * 255


def split_text_by_regions(text: str, regions: list) -> list:
    """把一个框的原文按 region 的墨迹占比切开（阅读顺序）。

    原文里的换行是 OCR 的列分隔；列数与 region 数不一致时按占比分配字符。
    """
    raw = str(text or "")
    if len(regions) <= 1:
        return [raw]
    lines = [ln for ln in raw.replace("\r", "").split("\n") if ln.strip() != "" or True]
    if len(lines) >= len(regions):
        # 按列数分配：每个 region 拿到的列数与其列组数成正比
        cols = [max(1, int(r.get("src", {}).get("cols", 1))) for r in regions]
        total = sum(cols)
        out, idx = [], 0
        for i, c in enumerate(cols):
            take = round(len(lines) * c / total) if i < len(cols) - 1 else len(lines) - idx
            take = max(1, min(take, len(lines) - idx)) if i < len(cols) - 1 else max(0, len(lines) - idx)
            out.append("\n".join(lines[idx:idx + take]))
            idx += take
        return out
    # 行数不足：按墨迹占比切字符
    shares = [max(0.05, float(r.get("inkShare", 1) / len(regions))) for r in regions]
    total = sum(shares)
    out, idx = [], 0
    chars = list(raw)
    for i, s in enumerate(shares):
        take = round(len(chars) * s / total) if i < len(shares) - 1 else len(chars) - idx
        out.append("".join(chars[idx:idx + take]))
        idx += take
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("project_dir")
    ap.add_argument("--write", action="store_true")
    ap.add_argument("--debug-dir", default="")
    args = ap.parse_args()

    pdir = Path(args.project_dir).resolve()
    project = json.loads((pdir / "project.json").read_text(encoding="utf-8"))
    debug_dir = Path(args.debug_dir) if args.debug_dir else None
    if debug_dir:
        debug_dir.mkdir(parents=True, exist_ok=True)

    report = {"pages": [], "totals": {}}
    tot = {"boxes": 0, "regions": 0, "splits": 0, "noBubble": 0, "cross": 0, "out": 0}

    for page in project.get("pages", []):
        raw = pdir / "raw" / (page.get("rawFile") or "")
        if not raw.exists():
            continue
        img = np.array(Image.open(raw).convert("RGB"))
        h, w = img.shape[:2]
        mask = load_mask(pdir / "mask" / (page.get("maskFile") or ""), (h, w)) if page.get("maskFile") else None
        boxes = page.get("boxes", [])
        res = segment.build_regions(img, mask, boxes)
        st = res["stats"]
        for k in tot:
            tot[k] += st.get(k, 0)
        report["pages"].append({"file": page.get("originalFilename"), **st})

        if debug_dir:
            vis = img.copy()
            lab = res["labelMap"]
            rng = np.random.default_rng(7)
            palette = rng.integers(60, 255, size=(256, 3))
            over = palette[lab]
            m = lab > 0
            vis[m] = (0.55 * vis[m] + 0.45 * over[m]).astype(np.uint8)
            for r in res["regions"]:
                x, y = r["rect"]["x"] * w, r["rect"]["y"] * h
                rw, rh = r["rect"]["w"] * w, r["rect"]["h"] * h
                color = (0, 200, 0) if r["shape"]["kind"] == "bubble" else (0, 0, 220)
                cv2.rectangle(vis, (int(x), int(y)), (int(x + rw), int(y + rh)), color, 2)
                cv2.putText(vis, f"{r['id']}|{r['scope']}|g{r['src']['glyphH']:.0f}|c{r['src']['cols']}",
                            (int(x), max(12, int(y) - 4)), cv2.FONT_HERSHEY_SIMPLEX, 0.4, color, 1, cv2.LINE_AA)
            Image.fromarray(vis).save(debug_dir / f"{page.get('originalFilename', page['id'])}.png")

        if args.write:
            by_box = {}
            for r in res["regions"]:
                by_box.setdefault(r["boxId"], []).append(r)
            new_boxes = []
            for b in boxes:
                rs = sorted(by_box.get(b.get("id"), []), key=lambda r: r["textOrder"])
                if not rs:
                    new_boxes.append(b)
                    continue
                texts = split_text_by_regions(b.get("originalText", ""), rs)
                trans = b.get("translatedText", "")
                if len(rs) > 1 and trans:
                    # 译文没有换行：按原文占比切字符，标记人工复核
                    shares = [max(0.05, float(r.get("inkShare", 0.1))) for r in rs]
                    s_total = sum(shares)
                    chars = list(trans)
                    t_parts, idx = [], 0
                    for i, s in enumerate(shares):
                        take = round(len(chars) * s / s_total) if i < len(shares) - 1 else len(chars) - idx
                        t_parts.append("".join(chars[idx:idx + take]))
                        idx += take
                else:
                    t_parts = [trans] * len(rs)
                for i, r in enumerate(rs):
                    nb = dict(b)
                    if len(rs) > 1:
                        nb["id"] = r["id"]
                        nb["originalText"] = texts[i] if i < len(texts) else ""
                        nb["translatedText"] = t_parts[i] if i < len(t_parts) else ""
                        nb["splitFrom"] = b.get("id")
                        nb["needsReview"] = True
                    nb["x"], nb["y"], nb["w"], nb["h"] = r["rect"]["x"], r["rect"]["y"], r["rect"]["w"], r["rect"]["h"]
                    nb["shape"] = r["shape"]
                    nb["src"] = r["src"]
                    nb["scope"] = r["scope"]
                    nb["kind"] = r["kind"]
                    nb["labelIndex"] = r["labelIndex"]
                    new_boxes.append(nb)
            page["boxes"] = new_boxes
            regions_dir = pdir / "regions"
            regions_dir.mkdir(parents=True, exist_ok=True)
            regions_name = f"{page['id']}_regions.png"
            Image.fromarray(res["labelMap"].astype(np.uint8), mode="L").save(regions_dir / regions_name)
            page["regionsFile"] = regions_name

    if args.write:
        (pdir / "project.json").write_text(json.dumps(project, ensure_ascii=False, indent=2), encoding="utf-8")

    report["totals"] = tot
    print(json.dumps(report, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
