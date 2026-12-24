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
import os
import platform
import secrets
import socket
import sys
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
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from segment import build_regions  # noqa: E402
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
    def detect(self, img_rgb: np.ndarray, conf_thresh=0.38, mask_dilate=3, denoise_screentone=False):
        t0 = time.time()
        h, w = img_rgb.shape[:2]
        work_rgb = cv2.medianBlur(img_rgb, 3) if denoise_screentone else img_rgb

        with self._lock:
            sess = self._ensure_ctd()
            if sess is not None:
                boxes, mask = self._detect_ctd_onnx(sess, work_rgb, conf_thresh=conf_thresh)
                engine = "ctd_onnx"
                # 白泡 CV 候选与 CTD 取并集：CTD 漏检的低分辨率竖排气泡由 CV 补回，
                # OCR 阶段会把无文字的候选框剪掉（见 web/js/page-status.js pruneEmptyCandidateBoxes）。
                if os.environ.get("OT_BUBBLE_CV", "1") != "0":
                    try:
                        cv_boxes = self._detect_white_bubbles(work_rgb)
                    except Exception:
                        cv_boxes = []
                    if cv_boxes:
                        boxes = self._merge_detect_boxes(boxes, cv_boxes)
                        engine = "ctd_onnx+bubble_cv"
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
            "boxes": boxes,
            "maskDataUrl": encode_mask_png_data_url(mask),
        }

    # -------------------- 1.5 气泡区域分割（region = 气泡形状 + 文字块） --------------------
    def segment(self, img_rgb: np.ndarray, mask_u8=None, boxes=None):
        t0 = time.time()
        h, w = img_rgb.shape[:2]
        boxes = list(boxes or [])
        if not boxes:
            return {
                "regions": [],
                "splits": {},
                "stats": {"boxes": 0, "regions": 0, "splits": 0, "elapsedMs": 0},
                "width": w,
                "height": h,
                "labelMapDataUrl": "",
            }
        text_mask = None
        if mask_u8 is not None and getattr(mask_u8, "shape", None) is not None and mask_u8.shape[:2] == (h, w):
            text_mask = mask_u8
        res = build_regions(img_rgb, text_mask, boxes)
        label = res["labelMap"].astype(np.uint8)
        buf = io.BytesIO()
        Image.fromarray(label, mode="L").save(buf, format="PNG", optimize=True)
        label_url = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
        stats = dict(res.get("stats") or {})
        stats["elapsedMs"] = int((time.time() - t0) * 1000)
        return {
            "regions": res["regions"],
            "splits": res["splits"],
            "stats": stats,
            "width": w,
            "height": h,
            "labelMapDataUrl": label_url,
        }

    def _detect_ctd_onnx(self, sess, img_rgb: np.ndarray, conf_thresh=0.4, input_size=1024):
        h, w = img_rgb.shape[:2]
        scale = min(input_size / w, input_size / h)
        new_w, new_h = int(round(w * scale)), int(round(h * scale))
        resized = cv2.resize(img_rgb, (new_w, new_h), interpolation=cv2.INTER_AREA)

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

        raw_boxes = []
        raw_scores = []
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
                raw_boxes.append([x1, y1, x2 - x1, y2 - y1])
                raw_scores.append(score)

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


    # -------------------- 1b. 白气泡 CV 候选（召回兜底） --------------------
    # CTD 对低分辨率 / 小字号竖排日文召回差（实测 838x1224 测试页只给 3 个框 →
    # 该页真实气泡 4 个）；这里补一条「近白连通域 + 闭合轮廓 + 内部纯白度」的候选，
    # 与 CTD 取并集去重。候选只负责召回，是否真有文字交给后续 OCR 过滤：
    # web/js/page-status.js 的 pruneEmptyCandidateBoxes 会丢弃 OCR 为空的 bubble_cv 框。
    def _detect_white_bubbles(self, img_rgb: np.ndarray, white_thr: int = 220, min_bright_ratio: float = 0.5):
        h, w = img_rgb.shape[:2]
        gray = cv2.cvtColor(img_rgb, cv2.COLOR_RGB2GRAY)
        white = (gray >= white_thr).astype(np.uint8) * 255
        num, labels, stats, _ = cv2.connectedComponentsWithStats(white, connectivity=4)
        area_page = float(w * h)
        k = max(5, int(round(min(w, h) * 0.014)))
        if k % 2 == 0:
            k += 1
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
        rk = max(3, (k // 2) | 1)
        ring_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (rk, rk))
        cands = []
        for i in range(1, num):
            x, y, bw, bh, area = stats[i]
            if area < area_page * 0.0025 or area > area_page * 0.13:
                continue
            if bw < w * 0.04 or bh < h * 0.025:
                continue
            sub = (labels[y:y + bh, x:x + bw] == i).astype(np.uint8) * 255
            closed = cv2.morphologyEx(sub, cv2.MORPH_CLOSE, kernel, iterations=2)
            cnts, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            if not cnts:
                continue
            c = max(cnts, key=cv2.contourArea)
            filled_area = float(cv2.contourArea(c))
            if filled_area <= 0:
                continue
            fill_ratio = area / filled_area
            if fill_ratio < 0.62 or fill_ratio > 0.995:
                continue
            (_, _), (rw, rh), _ = cv2.minAreaRect(c)
            if rw < 10 or rh < 10:
                continue
            rect_fill = filled_area / float(rw * rh)
            if rect_fill < 0.62:
                continue
            if max(rw, rh) / max(1.0, min(rw, rh)) > 3.6:
                continue
            filled_mask = np.zeros((bh, bw), np.uint8)
            cv2.drawContours(filled_mask, [c], -1, 255, -1)
            inside = filled_mask > 0
            roi_gray = gray[y:y + bh, x:x + bw]
            dark = (roi_gray <= 110) & inside
            dark_ratio = float(dark.sum()) / max(1, int(inside.sum()))
            if dark_ratio < 0.025 or dark_ratio > 0.45:
                continue
            cw, ch = max(2, bw // 8), max(2, bh // 8)
            core = roi_gray[ch:bh - ch, cw:bw - cw]
            if core.size < 100:
                continue
            bright_ratio = float((core >= 240).mean())
            if bright_ratio < min_bright_ratio:
                continue
            ring = cv2.dilate(filled_mask, ring_kernel, iterations=1) - filled_mask
            pad = 6
            y0, y1 = max(0, y - pad), min(h, y + bh + pad)
            x0, x1 = max(0, x - pad), min(w, x + bw + pad)
            rp = np.zeros((y1 - y0, x1 - x0), np.uint8)
            rp[y - y0:y - y0 + bh, x - x0:x - x0 + bw] = ring
            g_pad = gray[y0:y1, x0:x1]
            ring_dark = float(((g_pad < 150) & (rp > 0)).sum()) / max(1, int((rp > 0).sum()))
            if ring_dark < 0.12:
                continue
            hull_area = float(cv2.contourArea(cv2.convexHull(c)))
            solidity = filled_area / hull_area if hull_area > 0 else 0.0
            if solidity < 0.70:
                continue
            bx, by, bbw, bbh = cv2.boundingRect(c)
            cands.append({
                "x": round(float(x + bx) / w, 4),
                "y": round(float(y + by) / h, 4),
                "w": round(float(bbw) / w, 4),
                "h": round(float(bbh) / h, 4),
                "confidence": round(float(min(0.95, 0.45 + 0.5 * solidity * bright_ratio)), 3),
                "source": "bubble_cv",
                "_area": int(area),
            })
        cands.sort(key=lambda b: b["_area"], reverse=True)
        for b in cands:
            b.pop("_area", None)
        return cands

    @staticmethod
    def _merge_detect_boxes(ctd_boxes, cv_boxes):
        """CTD 框 + 白泡 CV 框取并集：被 CV 气泡框包含的 CTD 框让位，IoU 高者去重。"""
        def inter(a, b):
            x1 = max(a["x"], b["x"]); y1 = max(a["y"], b["y"])
            x2 = min(a["x"] + a["w"], b["x"] + b["w"]); y2 = min(a["y"] + a["h"], b["y"] + b["h"])
            return max(0.0, x2 - x1) * max(0.0, y2 - y1)
        def area(b):
            return max(1e-9, b["w"] * b["h"])
        merged = [dict(b) for b in (cv_boxes or [])]
        for b in (ctd_boxes or []):
            keep = True
            for m in merged:
                ia = inter(b, m)
                if ia / area(b) > 0.6 or ia / (area(b) + area(m) - ia) > 0.3:
                    keep = False
                    break
            if keep:
                merged.append(dict(b, source=b.get("source", "ctd")))
        return merged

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
    def inpaint(self, img_rgb: np.ndarray, mask_u8: np.ndarray, boxes: list, pad_px=96, dilate_px=2):
        t0 = time.time()
        h, w = img_rgb.shape[:2]

        repair_rgba = np.zeros((h, w, 4), dtype=np.uint8)
        solid_filled = 0
        lama_inpainted = 0
        fallback_inpainted = 0
        shape_clipped = 0
        residual_repaired = 0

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
                ink = (roi < 140).astype(np.uint8) * 255
                mask_u8[y1:y2, x1:x2] = np.maximum(mask_u8[y1:y2, x1:x2], ink)

        if dilate_px > 0 and mask_u8.max() > 0:
            k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (dilate_px * 2 + 1, dilate_px * 2 + 1))
            work_mask = cv2.dilate(mask_u8, k, iterations=1)
        else:
            work_mask = mask_u8.copy()

        regions = boxes if boxes else [{"x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}]
        complex_crops = []

        # 第一遍：区分「纯色/白底气泡」与「复杂网点/压人物气泡」，并补全漏检字边与假名掩码
        for b in regions:
            bx1 = max(0, int(round(b["x"] * w)))
            by1 = max(0, int(round(b["y"] * h)))
            bx2 = min(w, int(round((b["x"] + b["w"]) * w)))
            by2 = min(h, int(round((b["y"] + b["h"]) * h)))
            if bx2 - bx1 < 4 or by2 - by1 < 4:
                continue

            box_mask = work_mask[by1:by2, bx1:bx2].copy()
            box_rgb = img_rgb[by1:by2, bx1:bx2]
            box_gray = cv2.cvtColor(box_rgb, cv2.COLOR_RGB2GRAY)
            bh_box, bw_box = box_mask.shape

            # 区域约束：有气泡轮廓（shape.polygon）时把擦除范围限制在气泡内部，
            # 避免伤到分格线 / 气泡描边 / 框外人物；无气泡（kind=none，压在画面上）不裁剪。
            shape = b.get("shape") if isinstance(b.get("shape"), dict) else None
            inside_bool = None
            if shape and shape.get("kind") != "none" and isinstance(shape.get("polygon"), list) and len(shape["polygon"]) >= 3:
                pts = []
                for p in shape["polygon"]:
                    if not isinstance(p, (list, tuple)) or len(p) < 2:
                        continue
                    pts.append([int(round(float(p[0]) * w)) - bx1, int(round(float(p[1]) * h)) - by1])
                if len(pts) >= 3:
                    poly_u8 = np.zeros((bh_box, bw_box), np.uint8)
                    cv2.fillPoly(poly_u8, [np.array(pts, dtype=np.int32)], 1)
                    if int(poly_u8.sum()) > int(0.15 * bh_box * bw_box):
                        inside_bool = poly_u8 > 0
                        box_mask = np.where(inside_bool, box_mask, 0).astype(np.uint8)
                        shape_clipped += 1

            # 取内缩 12% 的核心背景区判定是否为纯色/白底气泡（网点需 >90% 单一色才算纯色，避免误把网点当纯白）
            ix1, ix2 = int(bw_box * 0.12), max(int(bw_box * 0.88), int(bw_box * 0.12) + 1)
            iy1, iy2 = int(bh_box * 0.12), max(int(bh_box * 0.88), int(bh_box * 0.12) + 1)
            inner_gray = box_gray[iy1:iy2, ix1:ix2]
            inner_mask = box_mask[iy1:iy2, ix1:ix2]
            # 排除掩码像素和深色墨迹，看剩余背景本身是否纯色无网点
            inner_non_mask = box_rgb[iy1:iy2, ix1:ix2][inner_mask == 0]
            if len(inner_non_mask) < 16:
                inner_non_mask = box_rgb[box_mask == 0]

            is_solid = False
            fill_color = None
            if len(inner_non_mask) > 16:
                med = np.median(inner_non_mask, axis=0)
                diff = np.max(np.abs(inner_non_mask.astype(np.int16) - med.astype(np.int16)), axis=1)
                inliers = inner_non_mask[diff <= 20]
                # 要求 88% 以上非掩码背景像素集中在同一纯色内，且排除均匀分布的微小网点噪点
                if len(inliers) >= len(inner_non_mask) * 0.88 and float(np.std(inliers)) < 11.0:
                    cand_color = np.median(inliers, axis=0).astype(np.uint8)
                    ih, iw = inner_gray.shape
                    diff_2d = np.max(np.abs(box_rgb[iy1:iy2, ix1:ix2].astype(np.int16) - cand_color.astype(np.int16)), axis=2)
                    outliers = np.logical_and(diff_2d > 35, inner_mask == 0).astype(np.uint8)
                    is_dot_screen = False
                    if ih >= 18 and iw >= 18 and np.count_nonzero(outliers) >= 12:
                        n_out, _, o_stats, _ = cv2.connectedComponentsWithStats(outliers, connectivity=8)
                        tiny_cells = set()
                        tiny_count = 0
                        for oid in range(1, n_out):
                            ox, oy, ow, oh, oarea = o_stats[oid]
                            if oarea <= 16 and ow <= 6 and oh <= 6:
                                tiny_count += 1
                                cy_c = min(2, int((oy + oh * 0.5) * 3 / max(1, ih)))
                                cx_c = min(2, int((ox + ow * 0.5) * 3 / max(1, iw)))
                                tiny_cells.add((cy_c, cx_c))
                        if tiny_count >= 12 and len(tiny_cells) >= 4:
                            is_dot_screen = True
                    if not is_dot_screen:
                        fill_color = cand_color
                        is_solid = True

            if is_solid:
                bg_luma = float(fill_color[0]) * 0.299 + float(fill_color[1]) * 0.587 + float(fill_color[2]) * 0.114
                # 纯白/浅底气泡：连通域补全 CTD 漏检的笔画、顶行/边行汉字、假名(ルビ)与抗锯齿字边，同时保留贴边的气泡黑框线
                if bg_luma > 155:
                    dark = (box_gray < int(bg_luma - 38)).astype(np.uint8)
                    n_lbl, lbls, stats, _ = cv2.connectedComponentsWithStats(dark, connectivity=8)
                    text_ink = np.zeros_like(box_mask)
                    margin_x = 2
                    margin_y = 2
                    for cid in range(1, n_lbl):
                        cx, cy, cw_c, ch_c, _ = stats[cid]
                        touches_edge = (cx <= 1 or cy <= 1 or (cx + cw_c) >= bw_box - 1 or (cy + ch_c) >= bh_box - 1)
                        huge_border = touches_edge and (cw_c > bw_box * 0.50 or ch_c > bh_box * 0.50)
                        if huge_border:
                            continue  # 气泡外框或人物头发压边，保留！
                        comp_mask = (lbls == cid)
                        # 与 CTD 掩码重叠，或位于气泡安全内区（距边缘 >= 2px）的汉字/假名/标点，全部纳入擦除
                        in_safe_core = (cx >= margin_x and cy >= margin_y and (cx + cw_c) <= bw_box - margin_x and (cy + ch_c) <= bh_box - margin_y)
                        overlaps_ctd = np.any(np.logical_and(comp_mask, box_mask > 0))
                        if overlaps_ctd or in_safe_core:
                            text_ink[comp_mask] = 255
                    if text_ink.max() > 0:
                        k_ink = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
                        text_ink = cv2.dilate(text_ink, k_ink, iterations=1)
                        box_mask = np.maximum(box_mask, text_ink)

                if box_mask.max() == 0:
                    continue
                halo_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
                halo_band = cv2.subtract(cv2.dilate(box_mask, halo_k, iterations=1), box_mask) > 0
                halo_ink = np.logical_and(halo_band, box_gray.astype(np.float32) < bg_luma - 32.0)
                target = np.logical_or(box_mask > 127, halo_ink)
                if inside_bool is not None:
                    target = np.logical_and(target, inside_bool)
                    # 残字自检：气泡内仍是孤立的深色墨迹（非描边、非大块人物）补进擦除，避免漏字残影
                    resid = np.logical_and(box_gray < bg_luma - 38, np.logical_and(inside_bool, ~target)).astype(np.uint8)
                    if int(resid.sum()) >= 6:
                        n_res, res_lbl, res_stats, _ = cv2.connectedComponentsWithStats(resid, connectivity=8)
                        near_edge = cv2.dilate((~inside_bool).astype(np.uint8), np.ones((3, 3), np.uint8), iterations=1) > 0
                        for rid in range(1, n_res):
                            rx, ry, rw_c, rh_c, ra = res_stats[rid]
                            if ra < 6 or ra > 0.04 * (bh_box * bw_box):
                                continue
                            if rw_c > bw_box * 0.45 or rh_c > bh_box * 0.45:
                                continue
                            comp = res_lbl == rid
                            if np.any(np.logical_and(comp, near_edge)):
                                continue
                            target |= comp
                            residual_repaired += 1
                repair_rgba[by1:by2, bx1:bx2, :3][target] = fill_color
                repair_rgba[by1:by2, bx1:bx2, 3][target] = 255
                solid_filled += 1
            else:
                if box_mask.max() == 0:
                    # 无掩码的复杂框兜底提取深色墨迹
                    box_mask = (box_gray < 140).astype(np.uint8) * 255
                else:
                    # 混合框（气泡内压边框/头发，如 P5 #2/#3）：CTD 漏检但周围是白底的汉字/假名同样补进掩码，不误伤网点与框线
                    dark = (box_gray < 130).astype(np.uint8)
                    n_lbl, lbls, stats, _ = cv2.connectedComponentsWithStats(dark, connectivity=8)
                    near_ctd = cv2.dilate(box_mask, np.ones((15, 15), np.uint8), iterations=1) > 0
                    ring_k = np.ones((9, 9), np.uint8)
                    extra_ink = np.zeros_like(box_mask)
                    for cid in range(1, n_lbl):
                        cx, cy, cw_c, ch_c, area_c = stats[cid]
                        if area_c < 8:
                            continue
                        if cx < 2 or cy < 2 or (cx + cw_c) > bw_box - 2 or (cy + ch_c) > bh_box - 2:
                            continue
                        if cw_c > bw_box * 0.45 or ch_c > bh_box * 0.35:
                            continue
                        comp_mask = (lbls == cid)
                        if np.all(box_mask[comp_mask] > 0):
                            continue
                        overlaps_near = np.any(np.logical_and(comp_mask, near_ctd))
                        if max(cw_c, ch_c) < 7 and not overlaps_near:
                            continue
                        comp_u8 = comp_mask.astype(np.uint8)
                        ring = (cv2.dilate(comp_u8, ring_k, iterations=1) - comp_u8) > 0
                        ring_vals = box_gray[ring]
                        if len(ring_vals) > 0 and float(np.mean(ring_vals > 210)) >= 0.72:
                            extra_ink[comp_mask] = 255
                    if extra_ink.max() > 0:
                        box_mask = np.maximum(box_mask, extra_ink)
                    if inside_bool is not None:
                        box_mask = np.where(inside_bool, box_mask, 0).astype(np.uint8)
                if box_mask.max() > 0:
                    complex_crops.append((bx1, by1, bx2, by2, box_mask))

        # 第二遍：只有存在复杂背景（网点/渐变/压人物拟声词）时才懒加载 LaMa
        if complex_crops:
            close_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
            dil_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
            with self._lock:
                lama_sess = self._ensure_lama()
                for bx1, by1, bx2, by2, box_mask in complex_crops:
                    cx1 = max(0, bx1 - pad_px)
                    cy1 = max(0, by1 - pad_px)
                    cx2 = min(w, bx2 + pad_px)
                    cy2 = min(h, by2 + pad_px)

                    crop_rgb = img_rgb[cy1:cy2, cx1:cx2]
                    crop_mask = np.zeros((cy2 - cy1, cx2 - cx1), dtype=np.uint8)
                    # 闭运算填平汉字笔画间孤立缝隙 + 适度外扩，杜绝 LaMa 吸取字边残影涂成黑块
                    clean_box_mask = cv2.morphologyEx(box_mask, cv2.MORPH_CLOSE, close_k)
                    clean_box_mask = cv2.dilate(clean_box_mask, dil_k, iterations=1)
                    crop_mask[by1 - cy1:by2 - cy1, bx1 - cx1:bx2 - cx1] = clean_box_mask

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
                "shapeClipped": shape_clipped,
                "residualRepaired": residual_repaired,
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
    def crops(self, img_rgb: np.ndarray, boxes: list, pad_ratio=0.05, min_side=140, max_side=840, split=True):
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
            # 裁切拆分：实测行拆会把真实竖排文字按字间隙切碎（调用翻倍），已在 _split_crop 内停用行拆；
            # 列拆（多列竖排按列拆开、右→左）保留，整框识别会漏列（实测少读 20%+ 文字）。
            # split=false 时整框一次识别（仅调试用）。
            parts = self._split_crop(crop) if split else [crop]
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
        注意：实测行拆会把真实竖排文字按字间隙切碎（单框被拆成 5–6 块、调用翻倍，
        整框识别反而更稳），因此默认只做列拆（多列竖排仍按列拆开，右→左顺序）。
        """
        if depth >= 3:
            return [crop]
        h, w = crop.shape[:2]
        if min(h, w) < 24 or max(h, w) < 80:
            return [crop]
        # 单个竖排列只有 ~40-90px 宽，列内字距留白会被误判为行切点 → 碎片化；
        # 因此行切要求够宽、列切要求够高（多泡/多列区域天然满足）
        row_split_ok = False  # 行拆已停用：会把竖排文字按字间隙切碎，实测整框识别更稳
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
            "source": b.get("source", "ctd"),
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
            if not self._check_auth():
                return
            return self._send_json(200, ENGINE.health())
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

            if self.path == "/segment":
                img_rgb = decode_data_url_to_rgb(body["imageBase64"])
                mask_u8 = decode_data_url_to_mask(body.get("maskBase64", ""))
                result = ENGINE.segment(img_rgb, mask_u8, boxes=body.get("boxes", []))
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
                    split=bool(body.get("split", True)),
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
