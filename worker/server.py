#!/usr/bin/env python3
"""
Open Translator — 本地/分布式视觉算力节点 (CTD 检测 + 局部 LaMa 修图)
专为 4GB 内存 Windows PC 优化：默认开启低内存模式 (OT_LOW_MEM=1)，
按需单模型懒加载 + 禁用 ONNX 内存池驻留 + 切换时主动 GC，避免双模型同时占满内存。
"""

import base64
import gc
import io
import json
import math
import os
import platform
import secrets
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

try:
    import onnxruntime as ort
except ImportError:
    ort = None

ROOT_DIR = Path(__file__).resolve().parent
MODELS_DIR = Path(os.environ.get("OT_MODELS_DIR", ROOT_DIR / "models"))
CTD_MODEL_PATH = MODELS_DIR / "comictextdetector.pt.onnx"
LAMA_CANDIDATES = [
    MODELS_DIR / "lama_large_512px.onnx",
    MODELS_DIR / "lama_fp32.onnx",
    MODELS_DIR / "lama.onnx",
]

# 4GB 内存 PC 强烈建议开启低内存模式（默认开启）
LOW_MEM_MODE = os.environ.get("OT_LOW_MEM", "1") != "0"
IDLE_UNLOAD_SEC = int(os.environ.get("OT_IDLE_UNLOAD_SEC", "90"))


class VisionEngine:
    def __init__(self):
        self.ctd_sess = None
        self.lama_sess = None
        self.lama_path = self._find_lama_path()
        self._lock = threading.Lock()
        self._idle_timer = None
        self._last_tile_note = ""
        if not LOW_MEM_MODE:
            self._ensure_ctd()
            self._ensure_lama()
        else:
            print("[Worker] 已启用 4GB 低内存模式 (OT_LOW_MEM=1)：单模型互斥常驻 + 空闲自动释放")

    def _touch_idle_timer(self):
        if not LOW_MEM_MODE or IDLE_UNLOAD_SEC <= 0:
            return
        if self._idle_timer is not None:
            self._idle_timer.cancel()
        t = threading.Timer(IDLE_UNLOAD_SEC, self._idle_cleanup)
        t.daemon = True
        t.start()
        self._idle_timer = t

    def _idle_cleanup(self):
        with self._lock:
            if self.ctd_sess is not None or self.lama_sess is not None:
                self._unload_all()
                print("[Worker] 空闲超时，已自动释放 ONNX 模型内存")

    def _find_lama_path(self):
        for cand in LAMA_CANDIDATES:
            if cand.exists():
                return cand
        return None

    def _make_session(self, path: Path):
        if ort is None or not path or not path.exists():
            return None
        opts = ort.SessionOptions()
        cpu_count = os.cpu_count() or 4
        # 保留 1 个核心给 Windows 和浏览器，防止界面假死
        opts.intra_op_num_threads = max(1, min(cpu_count - 1, 3)) if LOW_MEM_MODE else max(1, min(cpu_count, 6))
        opts.inter_op_num_threads = 1
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        if LOW_MEM_MODE:
            # 关闭默认内存池驻留，显著降低 4GB 机器的峰值 RSS
            opts.enable_cpu_mem_arena = False
            opts.enable_mem_pattern = False
        return ort.InferenceSession(str(path), sess_options=opts, providers=["CPUExecutionProvider"])

    def _unload_all(self):
        if self.ctd_sess is not None:
            self.ctd_sess = None
        if self.lama_sess is not None:
            self.lama_sess = None
        gc.collect()

    def _ensure_ctd(self):
        if self.ctd_sess is not None:
            return self.ctd_sess
        if not CTD_MODEL_PATH.exists():
            return None
        if LOW_MEM_MODE and self.lama_sess is not None:
            self.lama_sess = None
            gc.collect()
        try:
            self.ctd_sess = self._make_session(CTD_MODEL_PATH)
            print(f"[Worker] 已加载 CTD 模型: {CTD_MODEL_PATH.name}")
        except Exception as e:
            print(f"[Worker] CTD 加载失败: {e}")
            self.ctd_sess = None
        return self.ctd_sess

    def _ensure_lama(self):
        if self.lama_sess is not None:
            return self.lama_sess
        self.lama_path = self._find_lama_path()
        if not self.lama_path:
            return None
        if LOW_MEM_MODE and self.ctd_sess is not None:
            self.ctd_sess = None
            gc.collect()
        try:
            self.lama_sess = self._make_session(self.lama_path)
            print(f"[Worker] 已加载 LaMa 修图模型: {self.lama_path.name}")
        except Exception as e:
            print(f"[Worker] LaMa ({self.lama_path.name}) 加载失败: {e}")
            self.lama_sess = None
        return self.lama_sess

    def _execution_provider(self):
        for sess in (self.ctd_sess, self.lama_sess):
            if sess is not None:
                providers = sess.get_providers()
                if providers:
                    return providers[0]
        # _make_session explicitly configures CPU; no model session may be loaded yet.
        return "CPUExecutionProvider" if ort is not None else "OpenCV fallback"

    def health(self):
        lama_path = self._find_lama_path()
        return {
            "ok": True,
            "platform": platform.platform(),
            "machine": platform.machine(),
            "lowMemMode": LOW_MEM_MODE,
            "onnxruntime": ort.__version__ if ort else None,
            "executionProvider": self._execution_provider(),
            "authRequired": bool(ACTIVE_WORKER_TOKEN),
            "models": {
                "ctd": CTD_MODEL_PATH.exists() and ort is not None,
                "lama": lama_path is not None and ort is not None,
                "lamaFile": lama_path.name if lama_path else None,
            },
            "modelsDir": str(MODELS_DIR),
        }

    # -------------------- 1. 文字检测与像素级掩码 --------------------
    def detect(self, img_rgb: np.ndarray, conf_thresh=0.38, mask_dilate=3, denoise_screentone=False, tile_mode=None):
        t0 = time.time()
        h, w = img_rgb.shape[:2]
        work_rgb = cv2.medianBlur(img_rgb, 3) if denoise_screentone else img_rgb

        with self._lock:
            sess = self._ensure_ctd()
            if sess is not None:
                boxes, mask = self._detect_ctd_onnx(sess, work_rgb, conf_thresh=conf_thresh, tile_mode=tile_mode)
                engine = "ctd_onnx"
            else:
                boxes, mask = self._detect_fallback_opencv(work_rgb)
                engine = "fallback_opencv"
            self._touch_idle_timer()

        if mask_dilate > 0 and mask.max() > 0:
            k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (mask_dilate * 2 + 1, mask_dilate * 2 + 1))
            mask = cv2.dilate(mask, k, iterations=1)

        boxes = sort_manga_boxes(boxes, w, h)
        elapsed_ms = int((time.time() - t0) * 1000)
        return {
            "engine": engine,
            "elapsedMs": elapsed_ms,
            "width": w,
            "height": h,
            "tiles": getattr(self, "_last_tile_note", "") if engine == "ctd_onnx" else "",
            "boxes": boxes,
            "maskDataUrl": encode_mask_png_data_url(mask),
        }

    # ---- CTD 分块推理：大页不再被压到 1024 长边，小字保住分辨率 ----
    def _tile_specs(self, w: int, h: int, input_size: int, tile_mode=None):
        """按 1024px 目标边长切块；返回 (tiles, note)，tiles 为空表示整页单次推理。

        每块外扩 12% 当重叠区，但只接收「框中心落在本块名义范围」的框——
        跨缝的文字由完整覆盖它的那一块负责，不会出现两个半框。
        OT_DETECT_TILE=0 关掉分块；=auto 默认；=数字 表示本次最多几块。
        """
        raw_mode = tile_mode if tile_mode not in (None, "") else os.environ.get("OT_DETECT_TILE", "auto")
        mode = str(raw_mode).strip().lower()
        if mode in ("0", "off", "false", "no", "none"):
            return [], "off"
        # auto：只有单次推理会被缩到 0.5 以下的大页才分块。1000~1700px 的常规页
        # 实测分块后接缝处会把一个气泡拆成两个框（P4 右侧气泡），且耗时 +67%，
        # 收益只有一个边缘小字 → 默认不分块，保持原有整页行为。
        if mode in ("", "auto", "on", "true", "yes"):
            if max(w, h) <= 2048:
                return [], "single"
        # auto 最多 4 块（2x2）：3000px 扫描页实测 3x3=9 块要 54s，2x2 约 25s，
        # 分辨率已够（块内缩放 0.68，等同 1500px 常规页），性价比最好。
        max_tiles = 4 if mode in ("", "auto", "on", "true", "yes") else 9
        if mode not in ("", "auto", "on", "true", "yes", "1"):
            try:
                max_tiles = max(1, int(mode))
            except ValueError:
                max_tiles = 9
        kx = min(3, max(1, int(math.ceil(w / float(input_size)))))
        ky = min(3, max(1, int(math.ceil(h / float(input_size)))))
        while kx * ky > max_tiles:
            if ky >= kx and ky > 1:
                ky -= 1
            elif kx > 1:
                kx -= 1
            else:
                break
        if kx * ky <= 1:
            return [], "single"

        overlap = 0.12

        def spans(dim: int, k: int):
            cells = []
            for i in range(k):
                a = int(round(dim * i / k))
                b = int(round(dim * (i + 1) / k))
                pad = int(round((b - a) * overlap / 2.0))
                cells.append((a, b, max(0, a - pad), min(dim, b + pad)))
            return cells

        tiles = []
        for (ax, bx, x0, x1) in spans(w, kx):
            for (ay, by, y0, y1) in spans(h, ky):
                tiles.append({"x0": x0, "x1": x1, "y0": y0, "y1": y1, "core": (ax, ay, bx, by)})
        return tiles, f"{kx}x{ky}"

    def _detect_ctd_onnx(self, sess, img_rgb: np.ndarray, conf_thresh=0.4, input_size=1024, tile_mode=None):
        h, w = img_rgb.shape[:2]
        tiles, note = self._tile_specs(w, h, input_size, tile_mode=tile_mode)
        raw_boxes = []
        raw_scores = []
        if not tiles:
            boxes_px, scores, full_mask = self._ctd_tile(sess, img_rgb, conf_thresh, input_size)
            raw_boxes = boxes_px
            raw_scores = scores
            self._last_tile_note = "1x1"
        else:
            full_mask = np.zeros((h, w), dtype=np.uint8)
            for t in tiles:
                tile = img_rgb[t["y0"]:t["y1"], t["x0"]:t["x1"]]
                if tile.size == 0:
                    continue
                boxes_px, scores, mask_t = self._ctd_tile(sess, tile, conf_thresh, input_size)
                if mask_t is not None and mask_t.size:
                    region = full_mask[t["y0"]:t["y1"], t["x0"]:t["x1"]]
                    if region.shape == mask_t.shape:
                        full_mask[t["y0"]:t["y1"], t["x0"]:t["x1"]] = np.maximum(region, mask_t)
                ax, ay, bx, by = t["core"]
                for (bxx, byy, bww, bhh), score in zip(boxes_px, scores):
                    ccx = t["x0"] + bxx + bww / 2.0
                    ccy = t["y0"] + byy + bhh / 2.0
                    if ax <= ccx <= bx and ay <= ccy <= by:
                        raw_boxes.append([t["x0"] + bxx, t["y0"] + byy, bww, bhh])
                        raw_scores.append(score)
            self._last_tile_note = note

        boxes = []
        if raw_boxes:
            keep = cv2.dnn.NMSBoxes(raw_boxes, raw_scores, conf_thresh, 0.45)
            if len(keep) > 0:
                for idx in np.array(keep).flatten():
                    x, y, bw, bh = raw_boxes[idx]
                    boxes.append({
                        "x": round(float(x) / w, 4),
                        "y": round(float(y) / h, 4),
                        "w": round(float(bw) / w, 4),
                        "h": round(float(bh) / h, 4),
                        "confidence": round(float(raw_scores[idx]), 3),
                    })

        # 用像素文字掩码做框精修（可选，OT_BOX_REFINE=1 开启）。
        # 注意：实测密网点画风的漫画里 seg 掩码无法区分文字与图案墨迹，
        # 高瘦拆分/低覆盖剔除容易误伤（P5 左边缘误检高条），默认关闭。
        if os.environ.get("OT_BOX_REFINE") == "1":
            boxes = self._refine_boxes_with_mask(boxes, full_mask, w, h)
        return boxes, full_mask

    def _ctd_tile(self, sess, tile_rgb: np.ndarray, conf_thresh=0.4, input_size=1024):
        """单块 CTD 推理：返回像素坐标框 + 分数 + 与输入同尺寸的文字掩码。"""
        h, w = tile_rgb.shape[:2]
        scale = min(input_size / w, input_size / h)
        new_w, new_h = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
        resized = cv2.resize(tile_rgb, (new_w, new_h), interpolation=cv2.INTER_AREA)

        canvas = np.full((input_size, input_size, 3), 114, dtype=np.uint8)
        canvas[:new_h, :new_w] = resized

        blob = canvas.astype(np.float32) / 255.0
        blob = np.transpose(blob, (2, 0, 1))[None, ...]

        input_name = sess.get_inputs()[0].name
        outputs = sess.run(None, {input_name: blob})

        blk_out = None
        mask_out = None
        for out in outputs:
            if out.ndim == 3 and out.shape[-1] >= 6:
                blk_out = out[0]
            elif out.ndim == 4 and out.shape[1] == 1:
                mask_out = out[0, 0]

        if mask_out is not None:
            valid_mask = mask_out[:new_h, :new_w]
            if valid_mask.max() <= 1.0:
                mask_u8 = (valid_mask > 0.35).astype(np.uint8) * 255
            else:
                mask_u8 = (valid_mask > 90).astype(np.uint8) * 255
            full_mask = cv2.resize(mask_u8, (w, h), interpolation=cv2.INTER_LINEAR)
            full_mask = (full_mask > 127).astype(np.uint8) * 255
        else:
            full_mask = np.zeros((h, w), dtype=np.uint8)

        boxes_px = []
        scores = []
        if blk_out is not None:
            for row in blk_out:
                cx, cy, bw, bh, obj_conf = row[0], row[1], row[2], row[3], row[4]
                cls_conf = float(np.max(row[5:])) if len(row) > 5 else 1.0
                score = float(obj_conf * cls_conf)
                if score < conf_thresh:
                    continue
                x1 = max(0.0, (cx - bw / 2.0) / scale)
                y1 = max(0.0, (cy - bh / 2.0) / scale)
                x2 = min(float(w), (cx + bw / 2.0) / scale)
                y2 = min(float(h), (cy + bh / 2.0) / scale)
                if x2 - x1 < 8 or y2 - y1 < 8:
                    continue
                boxes_px.append([x1, y1, x2 - x1, y2 - y1])
                scores.append(score)
        return boxes_px, scores, full_mask

    def _refine_boxes_with_mask(self, boxes, mask, w, h):
        refined = []
        for b in boxes:
            x1 = max(0, int(round(b["x"] * w)))
            y1 = max(0, int(round(b["y"] * h)))
            x2 = min(w, x1 + max(1, int(round(b["w"] * w))))
            y2 = min(h, y1 + max(1, int(round(b["h"] * h))))
            roi = mask[y1:y2, x1:x2]
            if roi.size == 0:
                continue
            cov = float(np.count_nonzero(roi > 127)) / float(roi.size)
            if cov < 0.02:
                continue  # 图案误检

            bw_px, bh_px = x2 - x1, y2 - y1
            if bh_px >= 240 and bh_px >= 3.5 * bw_px:
                segs = self._split_tall_by_row_gaps(roi)
                if segs and len(segs) >= 2:
                    for (sy1, sy2) in segs:
                        ny1 = max(0.0, float(y1 + sy1 - 4))
                        ny2 = min(float(h), float(y1 + sy2 + 4))
                        if ny2 - ny1 < 24:
                            continue
                        refined.append({
                            "x": b["x"], "w": b["w"],
                            "y": round(ny1 / h, 4),
                            "h": round((ny2 - ny1) / h, 4),
                            "confidence": b["confidence"],
                        })
                    continue
            refined.append(b)
        return refined

    @staticmethod
    def _split_tall_by_row_gaps(roi, min_gap=20, min_seg=40):
        """在掩码行覆盖率的空隙处把纵向堆叠文本切成段；空隙不足则返回 None。"""
        row_cov = (roi > 127).sum(axis=1)
        thresh = max(1, int(roi.shape[1] * 0.03))
        in_text = row_cov > thresh
        runs = []
        start = None
        for y, t in enumerate(in_text):
            if t and start is None:
                start = y
            elif not t and start is not None:
                runs.append([start, y])
                start = None
        if start is not None:
            runs.append([start, len(in_text)])
        if not runs:
            return None
        # 相邻段空隙不足 min_gap 则并回同一段
        merged = []
        for r in runs:
            if merged and r[0] - merged[-1][1] < min_gap:
                merged[-1][1] = r[1]
            else:
                merged.append(r)
        merged = [r for r in merged if r[1] - r[0] >= min_seg]
        if len(merged) < 2:
            return None
        return [(r[0], r[1]) for r in merged]

    def _detect_fallback_opencv(self, img_rgb: np.ndarray):
        h, w = img_rgb.shape[:2]
        gray = cv2.cvtColor(img_rgb, cv2.COLOR_RGB2GRAY)
        _, white = cv2.threshold(gray, 235, 255, cv2.THRESH_BINARY)
        num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(white, connectivity=4)

        boxes = []
        mask = np.zeros((h, w), dtype=np.uint8)
        min_area = (w * h) * 0.004
        max_area = (w * h) * 0.25

        for i in range(1, num_labels):
            x, y, bw, bh, area = stats[i]
            if area < min_area or area > max_area:
                continue
            if bw < 32 or bh < 32 or bw > w * 0.7 or bh > h * 0.7:
                continue
            roi_gray = gray[y:y + bh, x:x + bw]
            roi_comp = (labels[y:y + bh, x:x + bw] == i)
            dark_pixels = (roi_gray < 110)
            dark_ratio = float(np.count_nonzero(dark_pixels)) / float(bw * bh)
            if 0.03 < dark_ratio < 0.45:
                pad_x = int(bw * 0.04)
                pad_y = int(bh * 0.04)
                bx = max(0, x + pad_x)
                by = max(0, y + pad_y)
                bw2 = max(16, bw - pad_x * 2)
                bh2 = max(16, bh - pad_y * 2)
                boxes.append({
                    "x": round(bx / w, 4),
                    "y": round(by / h, 4),
                    "w": round(bw2 / w, 4),
                    "h": round(bh2 / h, 4),
                    "confidence": 0.5,
                })
                ink = np.logical_and(dark_pixels, cv2.dilate(roi_comp.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0)
                mask[y:y + bh, x:x + bw][ink] = 255

        # 兜底检测按面积取前 35 个最像气泡的区域，防止密网点页炸出上百噪点框
        if len(boxes) > 35:
            boxes = sorted(boxes, key=lambda b: b['w'] * b['h'], reverse=True)[:35]
        return boxes, mask

    # -------------------- 2. 分级局部背景修补 --------------------
    def _text_mask_for_box(self, img_rgb, ctd_mask, b, expand_x=24, expand_y=20):
        """Build a per-box erase mask that covers the glyphs AND the white/dark
        outline halo around them.  CTD's seg output only covers the stroke cores;
        LaMa then sees the white halo as surrounding context and paints white
        blobs (the old "精度不高" artifact).  Expanding the sampling window and
        adding high/low-luma pixels within 8px of the stroke fixes that."""
        h, w = img_rgb.shape[:2]
        bx1 = max(0, int(round(b["x"] * w)))
        by1 = max(0, int(round(b["y"] * h)))
        bx2 = min(w, int(round((b["x"] + b["w"]) * w)))
        by2 = min(h, int(round((b["y"] + b["h"]) * h)))
        if bx2 - bx1 < 4 or by2 - by1 < 4:
            return None
        ex1 = max(0, bx1 - expand_x); ey1 = max(0, by1 - expand_y)
        ex2 = min(w, bx2 + expand_x); ey2 = min(h, by2 + expand_y)
        ctd = ctd_mask[ey1:ey2, ex1:ex2] > 127
        if not ctd.any():
            return None

        core = ctd_mask[by1:by2, bx1:bx2] == 0
        if int(core.sum()) >= 16:
            bg = np.median(img_rgb[by1:by2, bx1:bx2][core], axis=0)
        else:
            bg = np.median(img_rgb[ey1:ey2, ex1:ex2][~ctd], axis=0)
        bg_l = float(bg[0]) * 0.299 + float(bg[1]) * 0.587 + float(bg[2]) * 0.114

        gray = cv2.cvtColor(img_rgb[ey1:ey2, ex1:ex2], cv2.COLOR_RGB2GRAY)
        # CTD 偶发漏检单个字（尤其竖排首字被框边截断）：把紧邻已知笔画的
        # 小墨迹连通域补进种子，避免修完还残留一个「挿」。
        seed = ctd.copy()
        near_ctd = cv2.dilate(ctd.astype(np.uint8), np.ones((25, 25), np.uint8), iterations=1) > 0
        dark = (gray.astype(np.float32) < bg_l - 28.0).astype(np.uint8)
        n_d, lbl_d, st_d, _ = cv2.connectedComponentsWithStats(dark, connectivity=8)
        eh, ew = gray.shape
        for cid in range(1, n_d):
            cx, cy, cw, ch, area = st_d[cid]
            if area < 8 or area > 2600:
                continue
            if cx <= 1 or cy <= 1 or (cx + cw) >= ew - 1 or (cy + ch) >= eh - 1:
                continue
            if max(cw, ch) > max(ew, eh) * 0.45:
                continue
            comp = lbl_d == cid
            if np.any(comp & near_ctd):
                seed |= comp
        ring_bright = cv2.dilate(seed.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (17, 17)), iterations=1) > 0
        ring_dark = cv2.dilate(seed.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)), iterations=1) > 0
        # 「白描边」的亮阈值不能用框内非笔画像素的中位数：白描边字（深色底页常见，
        # 本页 b_2/b_3 就是）描边本身占了框内一大半，中位数会取到白，halo 判定永不
        # 触发，擦完只剩一圈白鬼影。改为取「框内中位」与「窗口外框一圈中位」的较小
        # 值 —— 深底取灰底、白气泡取白内壁，两种都判得对。
        frame_vals = np.concatenate([
            gray[0:2, :].ravel(), gray[-2:, :].ravel(),
            gray[:, 0:2].ravel(), gray[:, -2:].ravel(),
        ])
        frame_l = float(np.median(frame_vals)) if frame_vals.size else bg_l
        paint_l = min(bg_l, frame_l)
        # 白色描边可以离字 8px；深色抗锯齿只在 2px 内取，避免把贴字的气泡黑框线一起涂掉。
        halo = (ring_dark & (gray.astype(np.float32) < bg_l - 22.0)) | \
               (ring_bright & (gray.astype(np.float32) > paint_l + 14.0) & (gray > 185))
        m = np.logical_or(seed, halo).astype(np.uint8) * 255
        # 保留靠近框边的大块结构（气泡框线/人物头发压边），避免把外框涂掉
        n_lbl, lbls, stats, _ = cv2.connectedComponentsWithStats(seed.astype(np.uint8), connectivity=8)
        border = np.zeros_like(m)
        bh, bw = m.shape
        for cid in range(1, n_lbl):
            cx, cy, cw, ch, area = stats[cid]
            if cx <= 1 or cy <= 1 or (cx + cw) >= bw - 1 or (cy + ch) >= bh - 1:
                if cw > bw * 0.55 or ch > bh * 0.55:
                    border[lbls == cid] = 1
        if border.any():
            keep = cv2.dilate(border, np.ones((3, 3), np.uint8), iterations=1) > 0
            m[keep] = 0

        # 气泡内部锁定：外扩窗口会把气泡黑框也圈进来，而框线离字往往不到 24px，
        # 于是整圈边线被当成「文字描边」一起擦掉 —— 修完气泡只剩一团白，中文没法嵌回去。
        # 做法：从框中心在「比底色亮」的连通区里长出气泡内部（白/浅色实心区），
        # 把里面的暗色笔画当洞填上，然后只允许在这块内部擦字。
        # 边框、气泡外的人物和网点都不在内部，自然不会被动到。
        nh, nw = gray.shape
        cxp = int(np.clip(round((bx1 + bx2) / 2.0) - ex1, 0, nw - 1))
        cyp = int(np.clip(round((by1 + by2) / 2.0) - ey1, 0, nh - 1))
        box_area = max(1, (bx2 - bx1) * (by2 - by1))
        interior = None
        interior_src = "none"
        bright = (gray.astype(np.float32) > bg_l - 12.0).astype(np.uint8)
        n_lbl2, lbl2, st2, _ = cv2.connectedComponentsWithStats(bright, connectivity=4)
        # 种子点不能死认框中心：竖排字/居中压字时中心像素本身就是笔画，取不到标签，
        # 于是整个 interior lock 静默失效、只剩轮廓回退（深色底页回退常失败）。
        # 这里补一个「框内居中区域最亮点」当备选种子，两条种子任一条通过面积校验即采用。
        seeds = [(cxp, cyp)]
        bxi1 = int(np.clip(bx1 + (bx2 - bx1) * 0.2 - ex1, 0, nw - 1))
        bxi2 = int(np.clip(bx2 - (bx2 - bx1) * 0.2 - ex1, 1, nw))
        byi1 = int(np.clip(by1 + (by2 - by1) * 0.2 - ey1, 0, nh - 1))
        byi2 = int(np.clip(by2 - (by2 - by1) * 0.2 - ey1, 1, nh))
        if bxi2 > bxi1 + 2 and byi2 > byi1 + 2:
            bright_probe = cv2.GaussianBlur(gray, (5, 5), 0)[byi1:byi2, bxi1:bxi2]
            _, _, _, probe_loc = cv2.minMaxLoc(bright_probe)
            seeds.append((bxi1 + int(probe_loc[0]), byi1 + int(probe_loc[1])))
        for sx, sy in seeds:
            lbl_seed = int(lbl2[sy, sx])
            if lbl_seed == 0:
                continue
            comp = (lbl2 == lbl_seed).astype(np.uint8)
            area = int(comp.sum())
            # 上限放宽到 8 倍框面积：气泡常比字框大得多（本页测到 2.95 倍）。
            if not (box_area * 0.45 <= area <= box_area * 8.0):
                continue
            filled = comp.copy()
            ff_mask = np.zeros((nh + 2, nw + 2), np.uint8)
            corner = None
            for fy in (0, nh - 1):
                for fx in (0, nw - 1):
                    if filled[fy, fx] == 0:
                        corner = (fx, fy)
                        break
                if corner is not None:
                    break
            if corner is None:
                continue
            cv2.floodFill(filled, ff_mask, corner, 1)  # 从窗口角上灌外部背景
            holes = np.logical_or(filled == 0, comp > 0).astype(np.uint8) * 255
            # 校验：这块「内部」必须真的把文字包在里面（笔画落在填洞区里）。
            # 否则备选种子可能抓到旁边的白色身体/背景，把真正的字挡在钳制区之外。
            # 包不住就换下一条种子，或退到轮廓回退。
            if ctd.any() and float((holes > 0)[ctd].mean()) < 0.55:
                continue
            inset = max(2, int(round(min(bx2 - bx1, by2 - by1) * 0.010)))
            k = inset * 2 + 1
            interior = cv2.erode(holes, np.ones((k, k), np.uint8))
            interior_src = "bright"
            break
        if interior is None:
            # 回退：找「包住框中心的一圈暗色闭合轮廓」，在其内部擦字
            dark_full = (gray.astype(np.float32) < bg_l - 40.0).astype(np.uint8) * 255
            dark_full = cv2.morphologyEx(dark_full, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
            contours, _ = cv2.findContours(dark_full, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            best = None
            best_area = 0.0
            for cnt in contours:
                area = cv2.contourArea(cnt)
                if area < box_area * 1.05 or area > box_area * 6.0:
                    continue
                if cv2.pointPolygonTest(cnt, (float(cxp), float(cyp)), False) < 0:
                    continue
                if area > best_area:
                    best_area = area
                    best = cnt
            if best is not None:
                interior = np.zeros_like(m)
                cv2.drawContours(interior, [best], -1, 255, thickness=cv2.FILLED)
                inset = max(2, int(round(min(bx2 - bx1, by2 - by1) * 0.012)))
                k = inset * 2 + 1
                interior = cv2.erode(interior, np.ones((k, k), np.uint8))
                interior_src = "contour"
        if interior is not None and int(interior.sum()) > 0:
            m = np.logical_and(m > 0, interior > 0).astype(np.uint8) * 255
        else:
            interior_src = "none"
        if os.environ.get("OT_MASK_DEBUG") == "1":
            print(f"[mask] box x={bx1}-{bx2} y={by1}-{by2} interior={interior_src} "
                  f"mask_px={int((m > 127).sum())}", flush=True)
        return ex1, ey1, ex2, ey2, m

    def inpaint(self, img_rgb: np.ndarray, mask_u8: np.ndarray, boxes: list, pad_px=96, dilate_px=2):
        t0 = time.time()
        h, w = img_rgb.shape[:2]

        repair_rgba = np.zeros((h, w, 4), dtype=np.uint8)
        solid_filled = 0
        lama_inpainted = 0
        fallback_inpainted = 0

        if mask_u8 is None or mask_u8.shape[:2] != (h, w):
            mask_u8 = np.zeros((h, w), dtype=np.uint8)

        if mask_u8.max() == 0 and boxes:
            gray = cv2.cvtColor(img_rgb, cv2.COLOR_RGB2GRAY)
            for b in boxes:
                x1 = max(0, int(round(b["x"] * w)))
                y1 = max(0, int(round(b["y"] * h)))
                x2 = min(w, int(round((b["x"] + b["w"]) * w)))
                y2 = min(h, int(round((b["y"] + b["h"]) * h)))
                if x2 - x1 < 4 or y2 - y1 < 4:
                    continue
                roi = gray[y1:y2, x1:x2]
                # 前端没传掩码时的兜底种子：不能再用固定阈值 140。深色底页（本页
                # 气泡外就是 125 左右的灰底）整框都低于 140，会被当成满屏笔画涂白。
                # 改为「框边一圈的中位亮度」当作局部底色，再按相对暗度取笔画。
                ring_vals = np.concatenate([
                    roi[0:2, :].ravel(), roi[-2:, :].ravel(),
                    roi[:, 0:2].ravel(), roi[:, -2:].ravel(),
                ])
                bg_local = float(np.median(ring_vals)) if ring_vals.size else float(np.median(roi))
                if bg_local < 40.0:
                    bg_local = float(np.median(roi))
                thr = float(np.clip(bg_local * 0.62, 55.0, 165.0))
                ink = (roi < thr).astype(np.uint8) * 255
                mask_u8[y1:y2, x1:x2] = np.maximum(mask_u8[y1:y2, x1:x2], ink)

        regions = boxes if boxes else [{"x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}]
        prepared = []
        for b in regions:
            bx1 = max(0, int(round(b["x"] * w)))
            by1 = max(0, int(round(b["y"] * h)))
            bx2 = min(w, int(round((b["x"] + b["w"]) * w)))
            by2 = min(h, int(round((b["y"] + b["h"]) * h)))
            if bx2 - bx1 < 4 or by2 - by1 < 4:
                continue
            built = self._text_mask_for_box(img_rgb, mask_u8, b)
            if built is None:
                continue
            ex1, ey1, ex2, ey2, bm = built
            if bm.max() == 0:
                continue

            # 纯色/白底气泡判定（沿用原内缩核心区逻辑；这里的 bm 已含描边光环）
            box_rgb = img_rgb[by1:by2, bx1:bx2]
            box_gray = cv2.cvtColor(box_rgb, cv2.COLOR_RGB2GRAY)
            raw_core = mask_u8[by1:by2, bx1:bx2] == 0
            bh_box, bw_box = box_gray.shape
            ix1, ix2 = int(bw_box * 0.12), max(int(bw_box * 0.88), int(bw_box * 0.12) + 1)
            iy1, iy2 = int(bh_box * 0.12), max(int(bh_box * 0.88), int(bh_box * 0.12) + 1)
            inner = box_rgb[iy1:iy2, ix1:ix2][raw_core[iy1:iy2, ix1:ix2]]
            if len(inner) < 16:
                inner = box_rgb[raw_core]
            is_solid = False
            fill_color = None
            if len(inner) > 16:
                med = np.median(inner, axis=0)
                diff = np.max(np.abs(inner.astype(np.int16) - med.astype(np.int16)), axis=1)
                inliers = inner[diff <= 20]
                if len(inliers) >= len(inner) * 0.88 and float(np.std(inliers)) < 11.0:
                    cand = np.median(inliers, axis=0).astype(np.uint8)
                    ih, iw = iy2 - iy1, ix2 - ix1
                    diff_2d = np.max(np.abs(box_rgb[iy1:iy2, ix1:ix2].astype(np.int16) - cand.astype(np.int16)), axis=2)
                    outliers = np.logical_and(diff_2d > 35, raw_core[iy1:iy2, ix1:ix2]).astype(np.uint8)
                    is_dot_screen = False
                    if ih >= 18 and iw >= 18 and np.count_nonzero(outliers) >= 12:
                        n_out, _, o_stats, _ = cv2.connectedComponentsWithStats(outliers, connectivity=8)
                        tiny = 0; cells = set()
                        for oid in range(1, n_out):
                            ox, oy, ow, oh, oarea = o_stats[oid]
                            if oarea <= 16 and ow <= 6 and oh <= 6:
                                tiny += 1
                                cells.add((min(2, int((oy + oh * 0.5) * 3 / max(1, ih))),
                                           min(2, int((ox + ow * 0.5) * 3 / max(1, iw)))))
                        if tiny >= 12 and len(cells) >= 4:
                            is_dot_screen = True
                    if not is_dot_screen:
                        fill_color = cand
                        is_solid = True
            if not is_solid:
                # 局部均匀底判定：掩码边缘 3px 内颜色高度一致时（深色灰底 / 纯白气泡），
                # 直接铺这块底色，不把洞丢给 LaMa。512 的 LaMa 在一堆小洞上常涂出成团
                # 白块 —— 白描边字擦完就变成鬼影。判定不过（网点/渐变）仍走上色。
                bm_hit = bm > 127
                win_rgb = img_rgb[ey1:ey2, ex1:ex2]
                near = cv2.dilate(bm_hit.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0
                near = np.logical_and(near, ~bm_hit)
                if int(near.sum()) >= 200:
                    near_vals = win_rgb[near].astype(np.int16)
                    med_n = np.median(near_vals, axis=0)
                    dev = np.max(np.abs(near_vals - med_n), axis=1)
                    inl = dev <= 18.0
                    if float(np.mean(inl)) >= 0.85 and float(np.std(near_vals[inl])) < 12.0:
                        fill_color = med_n.astype(np.uint8)
                        is_solid = True
            prepared.append((b, ex1, ey1, ex2, ey2, bm, is_solid, fill_color))

        # 先做纯色气泡的即时填充（不占 CPU 推理），复杂背景留给 LaMa
        complex_items = []
        for (b, ex1, ey1, ex2, ey2, bm, is_solid, fill_color) in prepared:
            if is_solid and fill_color is not None:
                target = bm > 127
                sub = repair_rgba[ey1:ey2, ex1:ex2]
                sub[:, :, :3][target] = fill_color
                sub[:, :, 3][target] = 255
                solid_filled += 1
            else:
                complex_items.append((b, ex1, ey1, ex2, ey2, bm))

        if complex_items:
            close_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
            dil_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11))
            with self._lock:
                lama_sess = self._ensure_lama()
                for (b, ex1, ey1, ex2, ey2, bm) in complex_items:
                    cx1 = max(0, ex1 - pad_px); cy1 = max(0, ey1 - pad_px)
                    cx2 = min(w, ex2 + pad_px); cy2 = min(h, ey2 + pad_px)

                    crop_rgb = img_rgb[cy1:cy2, cx1:cx2]
                    crop_mask = np.zeros((cy2 - cy1, cx2 - cx1), dtype=np.uint8)
                    clean = cv2.morphologyEx(bm, cv2.MORPH_CLOSE, close_k)
                    clean = cv2.dilate(clean, dil_k, iterations=1)
                    crop_mask[ey1 - cy1:ey2 - cy1, ex1 - cx1:ex2 - cx1] = clean

                    if lama_sess is not None:
                        repaired_crop = self._inpaint_lama_onnx(lama_sess, crop_rgb, crop_mask)
                        lama_inpainted += 1
                    else:
                        repaired_crop = cv2.inpaint(crop_rgb, crop_mask, 5, cv2.INPAINT_TELEA)
                        fallback_inpainted += 1

                    target = crop_mask > 127
                    repair_rgba[cy1:cy2, cx1:cx2, :3][target] = repaired_crop[target]
                    repair_rgba[cy1:cy2, cx1:cx2, 3][target] = 255
                self._touch_idle_timer()

        elapsed_ms = int((time.time() - t0) * 1000)
        return {
            "inpaintDataUrl": encode_rgba_png_data_url(repair_rgba),
            "stats": {
                "solidFilled": solid_filled,
                "lamaInpainted": lama_inpainted,
                "fallbackInpainted": fallback_inpainted,
                "elapsedMs": elapsed_ms,
            },
        }

    def _inpaint_lama_onnx(self, sess, crop_rgb: np.ndarray, crop_mask: np.ndarray, size=512):
        ch, cw = crop_rgb.shape[:2]
        # 等比填充成正方形再缩放到 512x512，防止长条气泡拉扁扭曲网点周期
        side = max(ch, cw)
        pad_top = (side - ch) // 2
        pad_bottom = side - ch - pad_top
        pad_left = (side - cw) // 2
        pad_right = side - cw - pad_left

        sq_rgb = cv2.copyMakeBorder(crop_rgb, pad_top, pad_bottom, pad_left, pad_right, cv2.BORDER_REFLECT_101)
        sq_mask = cv2.copyMakeBorder(crop_mask, pad_top, pad_bottom, pad_left, pad_right, cv2.BORDER_CONSTANT, value=0)

        img_res = cv2.resize(sq_rgb, (size, size), interpolation=cv2.INTER_AREA)
        mask_res = cv2.resize(sq_mask, (size, size), interpolation=cv2.INTER_NEAREST)

        img_tensor = np.transpose(img_res.astype(np.float32) / 255.0, (2, 0, 1))[None, ...]
        mask_tensor = (mask_res.astype(np.float32) > 127).astype(np.float32)[None, None, ...]

        inputs = sess.get_inputs()
        feed = {inputs[0].name: img_tensor, inputs[1].name: mask_tensor}
        out = sess.run(None, feed)[0][0]
        out = np.transpose(out, (1, 2, 0))
        if out.max() <= 1.5:
            out = np.clip(out * 255.0, 0, 255).astype(np.uint8)
        else:
            out = np.clip(out, 0, 255).astype(np.uint8)
        sq_out = cv2.resize(out, (side, side), interpolation=cv2.INTER_CUBIC)
        return sq_out[pad_top:pad_top + ch, pad_left:pad_left + cw]

    # -------------------- 3. 逐泡裁切（供云端单泡 OCR，归属零歧义） --------------------
    def crops(self, img_rgb: np.ndarray, boxes: list, pad_ratio=0.05, min_side=140, max_side=840):
        h, w = img_rgb.shape[:2]
        results = []
        for idx, b in enumerate(boxes):
            bw = float(b.get("w", 0)) * w
            bh = float(b.get("h", 0)) * h
            # 收紧原图外扩（4~10px），避免相邻气泡（如 P5 #1/#2）文字串入；留白由白边框补齐
            pad_x = max(4, min(10, int(round(bw * pad_ratio))))
            pad_y = max(4, min(10, int(round(bh * pad_ratio))))
            x1 = max(0, int(round(float(b.get("x", 0)) * w)) - pad_x)
            y1 = max(0, int(round(float(b.get("y", 0)) * h)) - pad_y)
            x2 = min(w, int(round((float(b.get("x", 0)) + float(b.get("w", 0))) * w)) + pad_x)
            y2 = min(h, int(round((float(b.get("y", 0)) + float(b.get("h", 0))) * h)) + pad_y)
            if x2 - x1 < 8 or y2 - y1 < 8:
                results.append({"index": idx, "dataUrl": "", "width": 0, "height": 0})
                continue
            crop = img_rgb[y1:y2, x1:x2]
            scale = 1.0
            cur_min = min(crop.shape[:2])
            if cur_min < min_side:
                scale = min(3.0, float(min_side) / max(1, cur_min))
            if max(crop.shape[:2]) * scale > max_side:
                scale = max_side / max(crop.shape[:2])
            if abs(scale - 1.0) > 0.05:
                nw_px = max(8, int(round(crop.shape[1] * scale)))
                nh_px = max(8, int(round(crop.shape[0] * scale)))
                interp = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_CUBIC
                crop = cv2.resize(crop, (nw_px, nh_px), interpolation=interp)
            # 裁切拆分：按空白带把同框的多个气泡/多列竖排拆开（先竖切后横切，最多递归 3 层）
            parts = self._split_crop(crop)
            for sub_idx, part in enumerate(parts):
                # 轻度锐化放大后的文字边缘，降低 webp 压缩糊字引起的假名/汉字误读
                blur = cv2.GaussianBlur(part, (0, 0), 1.0)
                sharp = cv2.addWeighted(part, 1.25, blur, -0.25, 0)
                # 四周补 24px 纯白留白框，防止贴边文字或窄条气泡触发 OCR 漏读/退化
                padded = cv2.copyMakeBorder(sharp, 24, 24, 24, 24, cv2.BORDER_CONSTANT, value=(255, 255, 255))
                ok, buf = cv2.imencode(".png", cv2.cvtColor(padded, cv2.COLOR_RGB2BGR))
                if not ok:
                    results.append({"index": idx, "sub": sub_idx, "dataUrl": "", "width": 0, "height": 0})
                    continue
                results.append({
                    "index": idx,
                    "sub": sub_idx,
                    "dataUrl": "data:image/png;base64," + base64.b64encode(buf).decode("ascii"),
                    "width": int(padded.shape[1]),
                    "height": int(padded.shape[0]),
                })
        return results

    @staticmethod
    def _split_crop(crop, depth=0):
        """
        按空白带把裁切拆成独立气泡区域，最多递归三层：
        - 空列贯穿 → 左右拆（日文竖排：右列先读）
        - 空行贯穿 → 上下拆（堆叠气泡：上先读）
        两轴候选取相对空隙更长者；两半都必须有足够墨迹才拆，防止误伤单个气泡。
        """
        if depth >= 3:
            return [crop]
        h, w = crop.shape[:2]
        if min(h, w) < 24 or max(h, w) < 80:
            return [crop]
        # 单个竖排列只有 ~40-90px 宽，列内字距留白会被误判为行切点 → 碎片化；
        # 因此行切要求够宽、列切要求够高（多泡/多列区域天然满足）
        row_split_ok = w >= 120
        col_split_ok = h >= 120
        gray = cv2.cvtColor(crop, cv2.COLOR_RGB2GRAY)
        ink = (gray < 140)

        def find_gap(n, empty_fn):
            best_len, best_s, best_e, run_s = 0, -1, -1, None
            lo, hi = int(n * 0.15), max(int(n * 0.85), int(n * 0.15) + 1)
            for i in range(lo, hi):
                if empty_fn(i):
                    if run_s is None:
                        run_s = i
                    if i - run_s + 1 > best_len:
                        best_len, best_s, best_e = i - run_s + 1, run_s, i + 1
                else:
                    run_s = None
            return (best_len, best_s, best_e) if best_len >= 10 else None

        candidates = []
        col_ink = ink.sum(axis=0)
        g = find_gap(w, lambda x: col_ink[x] <= max(1, int(h * 0.03))) if col_split_ok else None
        if g and ink[:, :g[1]].mean() >= 0.015 and ink[:, g[2]:].mean() >= 0.015:
            candidates.append(("v", g[0] / float(w), g[1], g[2]))
        row_ink = ink.sum(axis=1)
        g = find_gap(h, lambda y: row_ink[y] <= max(1, int(w * 0.03))) if row_split_ok else None
        if g and ink[:g[1], :].mean() >= 0.015 and ink[g[2]:, :].mean() >= 0.015:
            candidates.append(("h", g[0] / float(h), g[1], g[2]))
        if not candidates:
            return [crop]

        axis, _, s, e = max(candidates, key=lambda c: c[1])
        if axis == "v":
            pieces = [crop[:, e:], crop[:, :s]]  # 右→左
        else:
            pieces = [crop[:s, :], crop[e:, :]]  # 上→下
        out = []
        for piece in pieces:
            out.extend(VisionEngine._split_crop(piece, depth + 1))
        return out


def sort_manga_boxes(boxes, img_w, img_h):
    def key_fn(b):
        band = int((b["y"] + b["h"] * 0.35) / 0.22)
        return (band, -(b["x"] + b["w"]), b["y"])

    ordered = sorted(boxes, key=key_fn)
    result = []
    for idx, b in enumerate(ordered, start=1):
        real_w = b["w"] * img_w
        real_h = b["h"] * img_h
        result.append({
            "id": f"b_{idx}",
            "order": idx,
            "x": b["x"],
            "y": b["y"],
            "w": b["w"],
            "h": b["h"],
            "confidence": b.get("confidence", 1.0),
            "originalText": "",
            "translatedText": "",
            "note": "",
            "status": "pending",
            "preset": "dialogue",
            "writingMode": "vertical" if real_w <= real_h * 1.35 else "horizontal",
            "fontSize": 22,
            "strokeWidth": 3,
            "rotation": 0,
        })
    return result


def decode_data_url_to_rgb(data_url: str) -> np.ndarray:
    raw = data_url.split(",", 1)[1] if "," in data_url else data_url
    img = Image.open(io.BytesIO(base64.b64decode(raw))).convert("RGB")
    return np.array(img)


def decode_data_url_to_mask(data_url: str) -> np.ndarray:
    if not data_url:
        return None
    raw = data_url.split(",", 1)[1] if "," in data_url else data_url
    img = Image.open(io.BytesIO(base64.b64decode(raw))).convert("RGBA")
    arr = np.array(img)
    if arr[:, :, 3].min() < 250:
        return (arr[:, :, 3] > 30).astype(np.uint8) * 255
    return (arr[:, :, 0] > 127).astype(np.uint8) * 255


def encode_mask_png_data_url(mask_u8: np.ndarray) -> str:
    h, w = mask_u8.shape[:2]
    rgba = np.zeros((h, w, 4), dtype=np.uint8)
    hit = mask_u8 > 127
    rgba[hit] = [255, 64, 129, 175]
    buf = io.BytesIO()
    Image.fromarray(rgba, mode="RGBA").save(buf, format="PNG", optimize=True)
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def encode_rgba_png_data_url(rgba: np.ndarray) -> str:
    buf = io.BytesIO()
    Image.fromarray(rgba, mode="RGBA").save(buf, format="PNG", optimize=True)
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


ENGINE = VisionEngine()
ACTIVE_WORKER_TOKEN = ""


def _detect_lan_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            ip = s.getsockname()[0]
            if ip and not ip.startswith("127."):
                return ip
    except Exception:
        pass
    return ""


def _resolve_worker_token(host: str) -> str:
    raw = os.environ.get("WORKER_TOKEN", "").strip()
    if raw.lower() in ("none", "off", "disable", "false", "0"):
        return ""
    if raw:
        return raw
    if host not in ("127.0.0.1", "localhost", "::1"):
        alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
        return "".join(secrets.choice(alphabet) for _ in range(6))
    return ""


class WorkerHandler(BaseHTTPRequestHandler):
    def _send_json(self, code: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def do_GET(self):
        if self.path == "/health":
            # 健康检查允许匿名：前端需要区分「节点离线」与「节点在线但配对码未填/错误」。
            # 推理接口仍严格校验 Token；这里不返回任何图像或工程数据。
            payload = ENGINE.health()
            provided = (self.headers.get("X-Worker-Token") or "").strip()
            payload["authRequired"] = bool(ACTIVE_WORKER_TOKEN)
            payload["authOk"] = (not ACTIVE_WORKER_TOKEN) or provided == ACTIVE_WORKER_TOKEN
            return self._send_json(200, payload)
        return self._send_json(404, {"error": "Not Found"})

    def _check_auth(self) -> bool:
        if not ACTIVE_WORKER_TOKEN:
            return True
        provided = (self.headers.get("X-Worker-Token") or "").strip()
        if provided == ACTIVE_WORKER_TOKEN:
            return True
        self._send_json(401, {"error": "未授权：请在电脑端设置中填写正确的手机配对码 (X-Worker-Token)"})
        return False

    def do_POST(self):
        try:
            if not self._check_auth():
                return
            body = self._read_json()
            if self.path == "/detect":
                img_rgb = decode_data_url_to_rgb(body["imageBase64"])
                result = ENGINE.detect(
                    img_rgb,
                    conf_thresh=float(body.get("confThreshold", 0.38)),
                    mask_dilate=int(body.get("maskDilate", 3)),
                    denoise_screentone=bool(body.get("denoiseScreentone", False)),
                    tile_mode=body.get("tileMode"),
                )
                return self._send_json(200, result)

            if self.path == "/inpaint":
                img_rgb = decode_data_url_to_rgb(body["imageBase64"])
                mask_u8 = decode_data_url_to_mask(body.get("maskBase64", ""))
                result = ENGINE.inpaint(
                    img_rgb,
                    mask_u8,
                    boxes=body.get("boxes", []),
                    pad_px=int(body.get("padPx", 96)),
                    dilate_px=int(body.get("dilatePx", 2)),
                )
                return self._send_json(200, result)

            if self.path == "/unload":
                with ENGINE._lock:
                    ENGINE._unload_all()
                return self._send_json(200, {"ok": True})

            if self.path == "/crops":
                img_rgb = decode_data_url_to_rgb(body["imageBase64"])
                crops = ENGINE.crops(
                    img_rgb,
                    boxes=body.get("boxes", []),
                    pad_ratio=float(body.get("padRatio", 0.05)),
                )
                return self._send_json(200, {"crops": crops})

            return self._send_json(404, {"error": "Not Found"})
        except Exception as exc:
            return self._send_json(500, {"error": str(exc)})


def main():
    global ACTIVE_WORKER_TOKEN
    host = os.environ.get("WORKER_HOST", "127.0.0.1")
    port = int(os.environ.get("WORKER_PORT", "8765"))
    ACTIVE_WORKER_TOKEN = _resolve_worker_token(host)
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer((host, port), WorkerHandler)
    print(f"[Open Translator Worker] 已启动: http://{host}:{port} (low_mem={LOW_MEM_MODE})")
    if host in ("0.0.0.0", "::"):
        lan_ip = _detect_lan_ip()
        if lan_ip:
            print(f"[Open Translator Worker] 局域网协同地址: http://{lan_ip}:{port}")
    if ACTIVE_WORKER_TOKEN:
        print(f"[Open Translator Worker] 局域网配对码 (Token): {ACTIVE_WORKER_TOKEN}")
    else:
        print("[Open Translator Worker] 当前未启用配对码校验（仅建议本机或 USB adb forward 模式）")
    print(f"[Open Translator Worker] 模型目录: {MODELS_DIR}")
    server.serve_forever()


if __name__ == "__main__":
    main()
