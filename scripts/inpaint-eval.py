#!/usr/bin/env python3
"""修图（inpainting）模型与策略的可复现评测。

做法：从真实漫画页里挑「没有文字掩码」的干净区域（按背景类型分类），
再用中文字体把合成文字叠上去——干净区域就是 ground truth。
把文字遮罩交给各候选模型/算法擦除，只在遮罩内算 PSNR/SSIM 与耗时。
纯 CPU、零额外依赖（numpy + cv2 + onnxruntime）。

用法:
  python3 scripts/inpaint-eval.py --project projects/proj_my109ji1_83376a \\
      --models-dir worker/models --out gallery-test/reports/inpaint-eval \\
      --per-cat 6 --max-side 768
"""
import argparse
import glob
import json
import os
import random
import sys
import time
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
PATCH = 160
PAD = 72
FONT_CANDIDATES = [
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
]
CHARS = "漫画翻译测试文字修图背景网点美工校对嵌字效果静音分级还原"


def find_font():
    for p in FONT_CANDIDATES:
        if Path(p).exists():
            return p
    hits = glob.glob("/usr/share/fonts/**/*CJK*", recursive=True)
    return hits[0] if hits else None


# ----------------------------- 背景类型 -----------------------------
def classify_patch(g):
    mean, std = float(g.mean()), float(g.std())
    if std < 4 or mean < 25:
        return None
    dark = (g < 110).astype(np.uint8)
    n, _, stats, _ = cv2.connectedComponentsWithStats(dark, connectivity=8)
    areas = stats[1:, 4] if n > 1 else np.array([])
    tiny = float(areas[(areas >= 1) & (areas <= 25)].sum()) / max(1, int(dark.sum()))
    big = float(areas[areas >= 120].sum()) / max(1, int(dark.sum()))
    if mean >= 228 and std < 18:
        return "plain"
    if tiny >= 0.45 and big < 0.35:
        return "screentone"
    if big >= 0.35:
        return "lineart"
    return "mixed"


def load_real_candidates(project):
    proj = Path(project)
    if not proj.is_absolute():
        proj = ROOT / proj
    pj = json.loads((proj / "project.json").read_text(encoding="utf-8"))
    rows = []
    for pi, pg in enumerate(pj.get("pages", [])):
        raw_p = proj / "raw" / pg["rawFile"]
        if not raw_p.exists():
            continue
        raw = np.array(Image.open(raw_p).convert("RGB"))
        mask = None
        if pg.get("maskFile"):
            mp = proj / "mask" / pg["maskFile"]
            if mp.exists():
                mask = np.array(Image.open(mp).convert("L"))
        gray = cv2.cvtColor(raw, cv2.COLOR_RGB2GRAY).astype(np.float32)
        H, W = gray.shape
        step = 64
        for y in range(0, H - PATCH + 1, step):
            for x in range(0, W - PATCH + 1, step):
                if mask is not None and (mask[y:y + PATCH, x:x + PATCH] > 60).any():
                    continue
                g = gray[y:y + PATCH, x:x + PATCH]
                cat = classify_patch(g)
                if cat in (None, "mixed"):
                    continue
                rows.append({"page": pi, "x": x, "y": y, "cat": cat, "raw": raw, "source": "real"})
    return rows


# ----------------------------- 合成背景 -----------------------------
def synthetic_patch(cat, rng):
    if cat == "plain":
        bg = np.full((PATCH, PATCH), 250, np.float32) + np.random.normal(0, 1.2, (PATCH, PATCH))
        rgb = np.clip(bg, 0, 255).astype(np.uint8)
        return np.stack([rgb] * 3, axis=-1), "plain"
    if cat == "gradient":
        yy, xx = np.mgrid[0:PATCH, 0:PATCH].astype(np.float32)
        kind = rng.choice(["linear", "halo"])
        if kind == "linear":
            ang = rng.uniform(0, np.pi)
            t = (xx * np.cos(ang) + yy * np.sin(ang)) / (PATCH * 1.2)
            g = 236 - (t - t.min()) / (np.ptp(t) + 1e-6) * rng.uniform(70, 130)
        else:
            cx = rng.uniform(PATCH * 0.35, PATCH * 0.65)
            cy = rng.uniform(PATCH * 0.35, PATCH * 0.65)
            r = np.hypot(xx - cx, yy - cy) / (PATCH * 0.62)
            g = 250 - np.clip(r, 0, 1.4) ** 2 * 150
            nray = 90
            ang = np.arctan2(yy - cy, xx - cx)
            rays = (np.cos(ang * nray) > 0.72) & (r > 0.42)
            g = np.where(rays, np.clip(g - 95, 0, 255), g)
        g = g + np.random.normal(0, 1.5, (PATCH, PATCH))
        rgb = np.clip(g, 0, 255).astype(np.uint8)
        return np.stack([rgb] * 3, axis=-1), "gradient"
    if cat == "lineart":
        g = np.full((PATCH, PATCH), 246, np.float32) + np.random.normal(0, 2.5, (PATCH, PATCH))
        canvas = np.clip(g, 0, 255).astype(np.uint8)
        for _ in range(rng.randint(4, 7)):
            pts = np.array([[rng.randint(0, PATCH - 1), rng.randint(0, PATCH - 1)] for _ in range(rng.randint(2, 4))], np.int32)
            cv2.polylines(canvas, [pts], False, int(rng.uniform(8, 45)), rng.randint(2, 5), cv2.LINE_AA)
        for _ in range(rng.randint(2, 5)):
            c = (rng.randint(0, PATCH - 1), rng.randint(0, PATCH - 1))
            cv2.circle(canvas, c, rng.randint(8, 34), int(rng.uniform(20, 90)), rng.choice([1, 2, -1]), cv2.LINE_AA)
        rgb = np.clip(canvas, 0, 255).astype(np.uint8)
        return np.stack([rgb] * 3, axis=-1), "lineart"
    if cat == "screentone":
        yy, xx = np.mgrid[0:PATCH, 0:PATCH].astype(np.float32)
        step = rng.uniform(5.0, 8.0)
        ang = rng.uniform(-0.5, 0.5)
        u = xx * np.cos(ang) + yy * np.sin(ang)
        v = -xx * np.sin(ang) + yy * np.cos(ang)
        dot = np.cos(2 * np.pi * u / step) * np.cos(2 * np.pi * v / step)
        radius = rng.uniform(0.25, 0.5)
        g = np.where(dot > (1 - radius * 2), rng.uniform(40, 80), rng.uniform(238, 250)).astype(np.float32)
        g += np.random.normal(0, 2.0, (PATCH, PATCH))
        rgb = np.clip(g, 0, 255).astype(np.uint8)
        return np.stack([rgb] * 3, axis=-1), "screentone"
    raise ValueError(cat)


def pick_synthetic(cat, n, rng):
    out = []
    for i in range(n):
        g, c = synthetic_patch(cat, rng)
        out.append({"page": -1 - i, "x": 0, "y": 0, "cat": c, "raw": g, "source": "synthetic"})
    return out


# ----------------------------- 叠字与遮罩 -----------------------------
def overlay_text(raw_rgb, rng, font_path):
    """在裁剪块（含 PAD 外扩）上叠一列/两列竖排文字，返回 (带字图像, 遮罩)。"""
    img = Image.fromarray(raw_rgb.copy())
    draw = ImageDraw.Draw(img)
    ph, pw = raw_rgb.shape[:2]
    font_size = rng.choice([26, 30, 34])
    font = ImageFont.truetype(font_path, font_size)
    x0 = PAD + rng.randint(18, 46)
    y0 = PAD + rng.randint(14, 30)
    col_step = font_size + rng.randint(6, 10)
    row_step = font_size + rng.randint(4, 8)
    light = float(raw_rgb[PAD:PAD + PATCH, PAD:PAD + PATCH].mean()) > 110
    fill = (0, 0, 0) if light else (255, 255, 255)
    mask_img = Image.new("L", (pw, ph), 0)
    mdraw = ImageDraw.Draw(mask_img)
    ncols = rng.choice([1, 2])
    per_col = rng.randint(max(3, int((PATCH - 80) / row_step) - 1), max(4, int((PATCH - 72) / row_step)))
    for c in range(ncols):
        px = x0 + c * col_step
        py = y0 + rng.randint(0, 8)
        for _ in range(per_col):
            ch = rng.choice(CHARS)
            draw.text((px, py), ch, font=font, fill=fill, stroke_width=0)
            mdraw.text((px, py), ch, font=font, fill=255)
            py += row_step
    out = np.array(img)
    mask = np.array(mask_img)
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    mask = cv2.dilate(mask, k, iterations=1)
    return out, mask


# ----------------------------- 评测指标 -----------------------------
def psnr(a, b, mask):
    m = mask > 127
    if not m.any():
        return float("nan")
    mse = float(((a[m].astype(np.float32) - b[m].astype(np.float32)) ** 2).mean())
    return 99.0 if mse < 1e-9 else float(10 * np.log10(255.0 ** 2 / mse))


def _ssim_gray(a, b):
    a = a.astype(np.float32)
    b = b.astype(np.float32)
    C1, C2 = (0.01 * 255) ** 2, (0.03 * 255) ** 2
    k = (11, 11)
    mu_a = cv2.GaussianBlur(a, k, 1.5)
    mu_b = cv2.GaussianBlur(b, k, 1.5)
    va = cv2.GaussianBlur(a * a, k, 1.5) - mu_a * mu_a
    vb = cv2.GaussianBlur(b * b, k, 1.5) - mu_b * mu_b
    cov = cv2.GaussianBlur(a * b, k, 1.5) - mu_a * mu_b
    return ((2 * mu_a * mu_b + C1) * (2 * cov + C2)) / ((mu_a ** 2 + mu_b ** 2 + C1) * (va + vb + C2))


def ssim_masked(a, b, mask):
    m = mask > 127
    if not m.any():
        return float("nan")
    ga = cv2.cvtColor(a, cv2.COLOR_RGB2GRAY) if a.ndim == 3 else a
    gb = cv2.cvtColor(b, cv2.COLOR_RGB2GRAY) if b.ndim == 3 else b
    return float(_ssim_gray(ga, gb)[m].mean())


# ----------------------------- 候选方法 -----------------------------
class Methods:
    def __init__(self, models_dir, max_side=768):
        self.models_dir = Path(models_dir) if models_dir else None
        self.max_side = max_side
        self.sessions = {}
        self.lama_alias = None

    def _sess(self, name):
        if name in self.sessions:
            return self.sessions[name]
        if not self.models_dir or not name:
            return None
        import onnxruntime as ort
        p = self.models_dir / name
        if not p.exists():
            self.sessions[name] = None
            return None
        self.sessions[name] = ort.InferenceSession(str(p), providers=["CPUExecutionProvider"])
        return self.sessions[name]

    def available(self):
        out = ["solid", "telea", "ns"]
        if self._sess("lama-manga.onnx") is not None:
            out.append("lama-manga")
        else:
            for alt in ("lama_large_512px.onnx", "lama_fp32.onnx"):
                if self.models_dir and (self.models_dir / alt).exists():
                    self.lama_alias = alt
                    out.append("lama-manga")
                    break
        if self._sess("lama_large_512px.onnx") is not None or (self.models_dir and (self.models_dir / "lama_fp32.onnx").exists()):
            out.append("lama-general")
        if self._sess("migan_pipeline_v2.onnx") is not None:
            out.append("migan")
        return out

    def run(self, name, crop_rgb, mask):
        if name == "solid":
            out = crop_rgb.copy()
            med = np.median(crop_rgb[mask <= 127], axis=0).astype(np.uint8)
            out[mask > 127] = med
            return out
        if name == "telea":
            return cv2.inpaint(cv2.cvtColor(crop_rgb, cv2.COLOR_RGB2BGR), mask, 3, cv2.INPAINT_TELEA)[:, :, ::-1].copy()
        if name == "ns":
            return cv2.inpaint(cv2.cvtColor(crop_rgb, cv2.COLOR_RGB2BGR), mask, 3, cv2.INPAINT_NS)[:, :, ::-1].copy()
        if name == "lama-manga":
            sess = self._sess("lama-manga.onnx") or self._sess(self.lama_alias)
            return self._lama_dynamic(sess, crop_rgb, mask, self.max_side)
        if name == "lama-general":
            sess = self._sess("lama_large_512px.onnx") or self._sess("lama_fp32.onnx")
            return self._lama_fixed(sess, crop_rgb, mask)
        if name == "migan":
            return self._migan(self._sess("migan_pipeline_v2.onnx"), crop_rgb, mask)
        raise ValueError(name)

    @staticmethod
    def _lama_fixed(sess, rgb, mask, size=512):
        ch, cw = rgb.shape[:2]
        side = max(ch, cw)
        pt = (side - ch) // 2
        pb = side - ch - pt
        pl = (side - cw) // 2
        pr = side - cw - pl
        sq = cv2.copyMakeBorder(rgb, pt, pb, pl, pr, cv2.BORDER_REFLECT_101)
        sm = cv2.copyMakeBorder(mask, pt, pb, pl, pr, cv2.BORDER_CONSTANT, value=0)
        ir = cv2.resize(sq, (size, size), interpolation=cv2.INTER_AREA)
        mr = cv2.resize(sm, (size, size), interpolation=cv2.INTER_NEAREST)
        x = np.transpose(ir.astype(np.float32) / 255.0, (2, 0, 1))[None]
        m = (mr.astype(np.float32) > 127).astype(np.float32)[None, None]
        ins = sess.get_inputs()
        out = sess.run(None, {ins[0].name: x, ins[1].name: m})[0][0]
        out = np.transpose(out, (1, 2, 0))
        out = np.clip(out * 255.0 if out.max() <= 1.5 else out, 0, 255).astype(np.uint8)
        sqo = cv2.resize(out, (side, side), interpolation=cv2.INTER_CUBIC)
        return sqo[pt:pt + ch, pl:pl + cw]

    @staticmethod
    def _lama_dynamic(sess, rgb, mask, max_side=768):
        ch, cw = rgb.shape[:2]
        scale = min(1.0, max_side / max(ch, cw))
        if scale < 1.0:
            nh = max(8, int(round(ch * scale / 8)) * 8)
            nw = max(8, int(round(cw * scale / 8)) * 8)
            rgb = cv2.resize(rgb, (nw, nh), interpolation=cv2.INTER_AREA)
            mask = cv2.resize(mask, (nw, nh), interpolation=cv2.INTER_NEAREST)
        h, w = rgb.shape[:2]
        ph, pw = (-h) % 8, (-w) % 8
        if ph or pw:
            rgb = cv2.copyMakeBorder(rgb, 0, ph, 0, pw, cv2.BORDER_REFLECT_101)
            mask = cv2.copyMakeBorder(mask, 0, ph, 0, pw, cv2.BORDER_CONSTANT, value=0)
        x = np.transpose(rgb.astype(np.float32) / 255.0, (2, 0, 1))[None]
        m = (mask.astype(np.float32) > 127).astype(np.float32)[None, None]
        ins = sess.get_inputs()
        out = sess.run(None, {ins[0].name: x, ins[1].name: m})[0][0]
        out = np.transpose(out, (1, 2, 0))
        out = np.clip(out * 255.0 if out.max() <= 1.5 else out, 0, 255).astype(np.uint8)[:h, :w]
        if (h, w) != (ch, cw):
            out = cv2.resize(out, (cw, ch), interpolation=cv2.INTER_CUBIC)
        return out

    @staticmethod
    def _migan(sess, rgb, hole_mask):
        h, w = rgb.shape[:2]
        x = np.transpose(rgb, (2, 0, 1))[None].astype(np.uint8)
        keep = (((hole_mask <= 127).astype(np.uint8)) * 255)[None, None]
        ins = sess.get_inputs()
        out = sess.run(None, {ins[0].name: x, ins[1].name: keep})[0]
        return np.transpose(out[0], (1, 2, 0))[:h, :w]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--project", default="projects/proj_my109ji1_83376a")
    ap.add_argument("--models-dir", default=os.environ.get("OT_MODELS_DIR", str(ROOT / "worker" / "models")))
    ap.add_argument("--out", default=str(ROOT / "gallery-test" / "reports" / "inpaint-eval"))
    ap.add_argument("--per-cat", type=int, default=6)
    ap.add_argument("--max-side", type=int, default=768)
    ap.add_argument("--seed", type=int, default=20261225)
    ap.add_argument("--methods", default="")
    args = ap.parse_args()

    rng = random.Random(args.seed)
    np.random.seed(args.seed)
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    font_path = find_font()
    if not font_path:
        raise SystemExit("找不到 CJK 字体，无法生成合成文字")

    methods = Methods(args.models_dir, args.max_side)
    avail = methods.available()
    if args.methods:
        avail = [m.strip() for m in args.methods.split(",") if m.strip()]

    real = load_real_candidates(args.project)
    by_cat = {}
    for r in real:
        by_cat.setdefault(r["cat"], []).append(r)
    rng.shuffle(by_cat.get("lineart", []))
    rng.shuffle(by_cat.get("screentone", []))
    chosen = []
    need = {"plain": args.per_cat, "gradient": args.per_cat, "screentone": args.per_cat, "lineart": args.per_cat}
    for cat in ("screentone", "lineart"):
        got = by_cat.get(cat, [])[: max(0, need[cat] - 1)]
        chosen += got
        chosen += pick_synthetic(cat, need[cat] - len(got), rng)
    chosen += by_cat.get("plain", [])[:1]
    chosen += pick_synthetic("plain", need["plain"] - min(1, len(by_cat.get("plain", []))), rng)
    chosen += pick_synthetic("gradient", need["gradient"], rng)

    results = []
    examples = {}
    for idx, item in enumerate(chosen):
        raw = item["raw"]
        H, W = raw.shape[:2]
        cat = item["cat"]
        if item["source"] == "synthetic":
            base = raw[:PATCH, :PATCH]
            crop_gt = cv2.copyMakeBorder(base, PAD, PAD, PAD, PAD, cv2.BORDER_REFLECT_101)
        else:
            x, y = item["x"], item["y"]
            cx, cy = x + PATCH // 2, y + PATCH // 2
            x1, y1 = max(0, cx - PATCH // 2 - PAD), max(0, cy - PATCH // 2 - PAD)
            x2, y2 = min(W, cx + PATCH // 2 + PAD), min(H, cy + PATCH // 2 + PAD)
            crop_gt = raw[y1:y2, x1:x2]
            hh, ww = crop_gt.shape[:2]
            if hh < PATCH + 2 * PAD or ww < PATCH + 2 * PAD:
                pt, pl = max(0, PATCH + 2 * PAD - hh) // 2, max(0, PATCH + 2 * PAD - ww) // 2
                pb, pr = PATCH + 2 * PAD - hh - pt, PATCH + 2 * PAD - ww - pl
                crop_gt = cv2.copyMakeBorder(crop_gt, pt, pb, pl, pr, cv2.BORDER_REFLECT_101)
            crop_gt = crop_gt[:PATCH + 2 * PAD, :PATCH + 2 * PAD]
        r2 = random.Random(args.seed + idx * 17)
        crop_text, mask = overlay_text(crop_gt, r2, font_path)
        item_res = {"id": idx, "cat": cat, "source": item["source"], "page": item["page"], "x": item["x"], "y": item["y"], "methods": {}}
        comps = {}
        for name in avail:
            t0 = time.time()
            try:
                out = methods.run(name, crop_text, mask)
                comp = crop_text.copy()
                comp[mask > 127] = out[mask > 127]
                dt = time.time() - t0
                p = psnr(comp, crop_gt, mask)
                s = ssim_masked(comp, crop_gt, mask)
                item_res["methods"][name] = {"psnr": round(p, 2), "ssim": round(s, 4), "sec": round(dt, 2)}
                comps[name] = comp
            except Exception as e:  # noqa: BLE001
                item_res["methods"][name] = {"error": str(e)[:200]}
        results.append(item_res)
        ex = examples.setdefault(cat, [])
        if len(ex) < 2:
            tiles = [crop_gt, crop_text] + [comps[n] for n in avail if n in comps]
            hh = max(t.shape[0] for t in tiles)
            ww = sum(t.shape[1] for t in tiles) + 6 * (len(tiles) - 1)
            canvas = np.full((hh, ww, 3), 255, np.uint8)
            off = 0
            for t in tiles:
                canvas[:t.shape[0], off:off + t.shape[1]] = t
                off += t.shape[1] + 6
            Image.fromarray(canvas).save(out_dir / ("example-%s-%d.png" % (cat, len(ex))))
            ex.append(idx)

    cats = ["plain", "gradient", "screentone", "lineart"]
    summary = {}
    for cat in cats:
        rows = [r for r in results if r["cat"] == cat]
        if not rows:
            continue
        summary[cat] = {"n": len(rows)}
        for name in avail:
            vals = [r["methods"][name] for r in rows if "psnr" in r["methods"].get(name, {})]
            if not vals:
                continue
            summary[cat][name] = {
                "psnr": round(float(np.mean([v["psnr"] for v in vals])), 2),
                "ssim": round(float(np.mean([v["ssim"] for v in vals])), 4),
                "sec": round(float(np.mean([v["sec"] for v in vals])), 2),
            }
    overall = {"n": len(results)}
    for name in avail:
        vals = [r["methods"][name] for r in results if "psnr" in r["methods"].get(name, {})]
        if vals:
            overall[name] = {
                "psnr": round(float(np.mean([v["psnr"] for v in vals])), 2),
                "ssim": round(float(np.mean([v["ssim"] for v in vals])), 4),
                "sec": round(float(np.mean([v["sec"] for v in vals])), 2),
            }
    report = {"settings": vars(args), "models": avail, "perCategory": summary, "overall": overall, "items": results}
    (out_dir / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    def fmt(v):
        return "-" if not v else ("%.2f / %.3f / %.2fs" % (v["psnr"], v["ssim"], v["sec"]))

    lines = ["# 修图模型评测（inpaint-eval）", "", "样本数：%d（每类目标 %d）｜max_side=%d｜seed=%d" % (len(results), args.per_cat, args.max_side, args.seed), "",
             "每格：PSNR(dB，遮罩内) / SSIM（遮罩内） / 平均耗时", "",
             "| 背景类型 | 样本 | " + " | ".join("@" + m for m in avail) + " |",
             "|---|---:|" + "---|" * len(avail)]
    for cat in cats:
        if cat not in summary:
            continue
        lines.append("| %s | %d | " % (cat, summary[cat]["n"]) + " | ".join(fmt(summary[cat].get(m)) for m in avail) + " |")
    lines.append("| **整体** | %d | " % overall["n"] + " | ".join(fmt(overall.get(m)) for m in avail) + " |")
    (out_dir / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))
    print("saved:", out_dir / "report.md")


if __name__ == "__main__":
    main()
