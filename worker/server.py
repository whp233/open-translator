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
# 修图模型优先级（质量优先，依据 scripts/inpaint-eval.py 实测）：
# 1) 通用 LaMa 512（PSNR/SSIM 最高）2) 漫画微调 LaMa 动态分辨率（备选）3) 旧文件名兼容
LAMA_CANDIDATES = [
    MODELS_DIR / "lama_large_512px.onnx",
    MODELS_DIR / "lama-manga.onnx",
    MODELS_DIR / "lama_fp32.onnx",
    MODELS_DIR / "lama.onnx",
]
# 动态分辨率 LaMa 的最大输入边长（质量/耗时折中，可用环境变量调整）
INPAINT_MAX_SIDE = int(os.environ.get("OT_INPAINT_MAX_SIDE", "768"))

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
                "inpaintModel": ("lama-manga" if lama_path and "manga" in lama_path.name else ("lama" if lama_path else "telea")),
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

    # -------------------- 2. 分级局部背景修补 v2 --------------------
    # 与 v1 的差别（2026-12-25）：
    #   1) 修掉 segment.py polygon 坐标 bug 的兼容：旧工程里「框内局部坐标」的 polygon 自动按框原点平移；
    #   2) 掩码 = CTD 文字掩码 + 「贴近文字」的漏检字形补全（不再把框内所有深色连通域 / 光晕放射线当字擦掉）；
    #   3) 纯色判定改用「内区离群点的空间分布」：放射光晕 / 渐变 / 网点 / 压人物 一律走模型，避免整块填白；
    #   4) 复杂背景走漫画微调 LaMa（动态分辨率，不强制压到 512 正方），不可用时退回通用 LaMa / MI-GAN / Telea；
    #   5) 残字自检（纯色框，字带内补一轮）+ 1px 羽化合成减少接缝。

    @staticmethod
    def _polygon_to_local(shape, b, w, h, bx1, by1, bw, bh, base_bool=None):
        """shape.polygon → 框局部 bool 蒙版。

        正常数据是页面归一化坐标；旧版 segment.py 的 _polygon 漏加 offset，
        存下来的是「框内局部像素 / 页宽高」。两种解释各生成一份掩膜，
        选与 CTD 文字掩码覆盖率更高的那个（旧工程无需重跑区域识别也能正确裁剪）。
        """
        if not isinstance(shape, dict) or shape.get("kind") == "none":
            return None
        poly = shape.get("polygon")
        if not isinstance(poly, list) or len(poly) < 3:
            return None
        pts = []
        bx, by = float(b.get("x", 0)), float(b.get("y", 0))
        for p in poly:
            if not isinstance(p, (list, tuple)) or len(p) < 2:
                continue
            try:
                px, py = float(p[0]), float(p[1])
            except (TypeError, ValueError):
                continue
            if math.isfinite(px) and math.isfinite(py):
                pts.append((px, py))
        if len(pts) < 3:
            return None

        def _make(page_pts):
            lp = []
            for px, py in page_pts:
                x = int(round(px * w)) - bx1
                y = int(round(py * h)) - by1
                if -bw <= x <= 2 * bw and -bh <= y <= 2 * bh:
                    lp.append([x, y])
            if len(lp) < 3:
                return None
            pu = np.zeros((bh, bw), np.uint8)
            cv2.fillPoly(pu, [np.array(lp, dtype=np.int32)], 1)
            if int(pu.sum()) > int(0.12 * bw * bh):
                return pu > 0
            return None

        # 正常解释：页面归一化坐标；旧版解释：局部像素 / 页宽高 → 页面坐标 = 框原点 + 数值
        m_page = _make(pts)
        m_legacy = _make([(bx + px, by + py) for px, py in pts])
        if m_page is None and m_legacy is None:
            return None
        if m_page is None:
            return m_legacy
        if m_legacy is None:
            return m_page
        if base_bool is not None and base_bool.any():
            c_page = int((base_bool & m_page).sum())
            c_legacy = int((base_bool & m_legacy).sum())
            if c_legacy > c_page:
                return m_legacy
            return m_page
        inside = sum(1 for px, py in pts if bx - 0.03 <= px <= bx + float(b.get("w", 1)) + 0.03 and by - 0.03 <= py <= by + float(b.get("h", 1)) + 0.03)
        return m_page if inside >= len(pts) * 0.5 else m_legacy

    @staticmethod
    def _mask_ink_like(gray, bg_luma):
        """按底色极性给出「像墨迹」的二值图（浅底取深墨，深底取亮墨）。"""
        if bg_luma >= 135:
            return (gray < min(150, int(bg_luma - 35))).astype(np.uint8)
        return (gray > max(105, int(bg_luma + 35))).astype(np.uint8)

    def _complete_mask(self, box_gray, base_bool, inside_bool, bw, bh):
        """在 CTD 文字掩码基础上补入「贴近文字」的漏检字形（假名/笔画/标点）。
        只吸收文字带（距已有掩码 <= 约 7% 短边）内的墨迹连通域，且排除细长放射线/大块人物/背景纹理。
        返回 (mask_bool, added_components)。
        """
        base = base_bool.astype(np.uint8)
        bg_luma = float(np.median(box_gray[base == 0])) if (base == 0).any() else 255.0
        ink = self._mask_ink_like(box_gray, bg_luma)
        if inside_bool is not None:
            ink = np.where(inside_bool, ink, 0).astype(np.uint8)
        n, lbl, stats, _ = cv2.connectedComponentsWithStats(ink, connectivity=8)
        extra = np.zeros_like(base)
        added = 0
        near_r = int(max(7, min(20, round(0.07 * min(bw, bh)))))
        near = cv2.dilate(base, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * near_r + 1, 2 * near_r + 1)), iterations=1)
        max_side_box = max(bw, bh)
        for cid in range(1, n):
            cx, cy, cw, ch, area = stats[cid]
            if area < 3:
                continue
            if cw > bw * 0.55 or ch > bh * 0.55 or area > 0.08 * bw * bh:
                continue
            long_side, short_side = max(cw, ch), max(1, min(cw, ch))
            if long_side > 0.28 * max_side_box and long_side / short_side > 6.0:
                continue  # 细长放射线 / 分格线 / 人物轮廓，不碰
            comp = lbl == cid
            if np.any(comp & (near > 0)):
                extra[comp] = 1
                added += 1
        if base.sum() == 0:
            # 掩码为空：只取「像字」的孤立连通域兜底（不再整框扫深色）
            for cid in range(1, n):
                cx, cy, cw, ch, area = stats[cid]
                if area < 6 or area > 0.04 * bw * bh:
                    continue
                if cw > 0.35 * bw or ch > 0.35 * bh:
                    continue
                if max(cw, ch) / max(1, min(cw, ch)) > 5.0:
                    continue
                if cx < 2 or cy < 2 or cx + cw > bw - 2 or cy + ch > bh - 2:
                    continue
                extra[lbl == cid] = 1
                added += 1
        return (base_bool | extra.astype(bool)), added

    @staticmethod
    def _classify_bg(box_rgb, box_gray, mask_bool, inside_bool):
        """背景是否为可纯色填充的平坦底（白泡/纯色底）。
        关键：不只看「内缩区中位色占比」，还看离群像素在空间上的分布——
        放射光晕、渐变、网点、压人物都会在内缩区留下成片离群点，必须交给模型而不是整块填白。
        """
        bh, bw = box_gray.shape
        ix1, ix2 = int(bw * 0.12), max(int(bw * 0.88), int(bw * 0.12) + 1)
        iy1, iy2 = int(bh * 0.12), max(int(bh * 0.88), int(bh * 0.12) + 1)
        sub = box_rgb[iy1:iy2, ix1:ix2]
        m = mask_bool[iy1:iy2, ix1:ix2].copy()
        if inside_bool is not None:
            m = m | (~inside_bool[iy1:iy2, ix1:ix2])
        pix = sub[~m]
        if len(pix) < 24:
            pix = box_rgb[~mask_bool]
            m_all = np.zeros((bh, bw), bool)
            sub_full = box_rgb
            out_map = None
        else:
            sub_full = sub
            m_all = m
            out_map = "inner"
        if len(pix) < 12:
            return False, None, {}
        med = np.median(pix, axis=0)
        diff = np.max(np.abs(pix.astype(np.int16) - med.astype(np.int16)), axis=1)
        inliers = diff <= 20
        inlier_ratio = float(inliers.mean())
        std_in = float(pix[inliers].std()) if inliers.any() else 999.0
        diff_map = np.max(np.abs(sub_full.astype(np.int16) - med.astype(np.int16)), axis=2)
        out_bool = (diff_map > 35) & (~m_all)
        n_out = int(out_bool.sum())
        cells = 0
        if n_out > 0:
            oh, ow = out_bool.shape
            for gy in range(3):
                for gx in range(3):
                    y0, y1 = gy * oh // 3, (gy + 1) * oh // 3
                    x0, x1 = gx * ow // 3, (gx + 1) * ow // 3
                    if int(out_bool[y0:y1, x0:x1].sum()) >= 6:
                        cells += 1
        out_ratio = n_out / max(1, int((~m_all).sum()))
        is_solid = inlier_ratio >= 0.94 and std_in < 12.0 and (out_ratio <= 0.006 or cells <= 1)
        if not is_solid and inlier_ratio >= 0.92 and std_in < 13.0 and cells <= 1 and out_ratio <= 0.02:
            is_solid = True
        color = np.median(pix[inliers], axis=0).astype(np.uint8) if inliers.any() else med.astype(np.uint8)
        # 「重墨图形框」判据：掩码覆盖率高 + 笔画粗 => 擦除区是大面积实心墨块，
        # LaMa 在这种区域会补出竖条纹（实测封面 logo 框 05#3 / 07#3），必须改走平底填充。
        # 再叠加「背景平坦度」门槛，避免把网点/渐变底的黑底白字框误判成图形框。
        mask_cov = float(mask_bool.sum()) / max(1, bw * bh)
        dt = cv2.distanceTransform(mask_bool.astype(np.uint8), cv2.DIST_L2, 3)
        dt_vals = dt[mask_bool]
        stroke_w = float(np.percentile(dt_vals, 90) * 2.0) if dt_vals.size else 0.0
        heavy_ink = bool(mask_cov >= 0.75 and stroke_w >= 18.0 and inlier_ratio >= 0.75)
        return is_solid, color, {
            "inlierRatio": round(inlier_ratio, 3),
            "outlierRatio": round(out_ratio, 4),
            "outCells": cells,
            "maskCoverage": round(mask_cov, 3),
            "strokeWidth": round(stroke_w, 1),
            "heavyInk": heavy_ink,
        }

    @staticmethod
    def _lama_is_dynamic(sess):
        try:
            shapes = sess.get_inputs()[0].shape
            return any(isinstance(x, str) for x in shapes[2:4])
        except Exception:
            return False

    def _inpaint_lama_dynamic(self, sess, crop_rgb, crop_mask, max_side=None):
        """动态分辨率 LaMa（漫画微调权重）：不再把长条气泡压成 512 正方，保留网点/线条细节。"""
        max_side = int(max_side or INPAINT_MAX_SIDE)
        ch, cw = crop_rgb.shape[:2]
        scale = min(1.0, max_side / max(ch, cw))
        rgb, msk = crop_rgb, crop_mask
        if scale < 1.0:
            nh = max(8, int(round(ch * scale / 8)) * 8)
            nw = max(8, int(round(cw * scale / 8)) * 8)
            rgb = cv2.resize(crop_rgb, (nw, nh), interpolation=cv2.INTER_AREA)
            msk = cv2.resize(crop_mask, (nw, nh), interpolation=cv2.INTER_NEAREST)
        h, w = rgb.shape[:2]
        ph, pw = (-h) % 8, (-w) % 8
        if ph or pw:
            rgb = cv2.copyMakeBorder(rgb, 0, ph, 0, pw, cv2.BORDER_REFLECT_101)
            msk = cv2.copyMakeBorder(msk, 0, ph, 0, pw, cv2.BORDER_CONSTANT, value=0)
        img_t = np.transpose(rgb.astype(np.float32) / 255.0, (2, 0, 1))[None, ...]
        mask_t = (msk.astype(np.float32) > 127).astype(np.float32)[None, None, ...]
        ins = sess.get_inputs()
        out = sess.run(None, {ins[0].name: img_t, ins[1].name: mask_t})[0][0]
        out = np.transpose(out, (1, 2, 0))
        out = np.clip(out * 255.0 if out.max() <= 1.5 else out, 0, 255).astype(np.uint8)[:h, :w]
        if (h, w) != (ch, cw):
            out = cv2.resize(out, (cw, ch), interpolation=cv2.INTER_CUBIC)
        return out

    def _repair_crop(self, crop_rgb, crop_mask):
        """按可用模型修补一块 crop：LaMa（首选 512 通用权重；若加载的是动态权重则用动态推理）> Telea。
        实测 MI-GAN 明显低于 Telea（见 gallery-test/reports/inpaint-eval），已从修图链路移除。返回 (rgb, tag)。"""
        sess = self._ensure_lama()
        if sess is not None:
            if self._lama_is_dynamic(sess):
                return self._inpaint_lama_dynamic(sess, crop_rgb, crop_mask), "lama-manga"
            return self._inpaint_lama_onnx(sess, crop_rgb, crop_mask), "lama-512"
        return cv2.inpaint(crop_rgb, crop_mask, 5, cv2.INPAINT_TELEA), "telea"

    def inpaint(self, img_rgb: np.ndarray, mask_u8: np.ndarray, boxes: list, pad_px=96, dilate_px=2, quality="full"):
        t0 = time.time()
        h, w = img_rgb.shape[:2]

        repair_rgba = np.zeros((h, w, 4), dtype=np.uint8)
        solid_filled = 0
        model_inpainted = 0
        fallback_inpainted = 0
        shape_clipped = 0
        residual_repaired = 0
        mask_completed = 0
        heavy_ink_flat = 0
        model_name = "none"

        if mask_u8 is None or mask_u8.shape[:2] != (h, w):
            mask_u8 = np.zeros((h, w), dtype=np.uint8)
        mask_full = mask_u8 >= 96

        regions = boxes if boxes else [{"x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}]
        close_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
        dil_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * max(0, int(dilate_px)) + 1, 2 * max(0, int(dilate_px)) + 1))

        for b in regions:
            bx1 = max(0, int(round(float(b.get("x", 0)) * w)))
            by1 = max(0, int(round(float(b.get("y", 0)) * h)))
            bx2 = min(w, int(round((float(b.get("x", 0)) + float(b.get("w", 0))) * w)))
            by2 = min(h, int(round((float(b.get("y", 0)) + float(b.get("h", 0))) * h)))
            if bx2 - bx1 < 4 or by2 - by1 < 4:
                continue
            bw, bh = bx2 - bx1, by2 - by1
            box_rgb = img_rgb[by1:by2, bx1:bx2]
            box_gray = cv2.cvtColor(box_rgb, cv2.COLOR_RGB2GRAY)

            base_raw = mask_full[by1:by2, bx1:bx2].copy()
            inside_bool = self._polygon_to_local(b.get("shape"), b, w, h, bx1, by1, bw, bh, base_raw)
            if inside_bool is not None:
                shape_clipped += 1
            base_bool = base_raw.copy()
            if inside_bool is not None:
                base_bool &= inside_bool
            mask_bool, added = self._complete_mask(box_gray, base_bool, inside_bool, bw, bh)
            mask_completed += added
            if not mask_bool.any():
                continue

            m = (mask_bool.astype(np.uint8)) * 255
            # 构造顺序很关键：**先膨胀再裁剪**（与旧版一致）。
            # CTD 掩码只盖住字形主体，字形最外缘 1~2px 常落在多边形边界内侧；
            # 先裁后膨胀会让这圈边缘留在掩码外，模型看到半截文字就会把整段文字「复原」出来
            # （实测 07#b_14 黑底白字竖排被补成白块）。
            if dilate_px > 0:
                m = cv2.dilate(m, dil_k, iterations=1)
            if inside_bool is not None:
                m = np.where(inside_bool, m, 0).astype(np.uint8)
            m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, close_k)
            if dilate_px > 0:
                m = cv2.dilate(m, dil_k, iterations=1)
            if inside_bool is not None:
                # 收尾允许最多 dilate_px 外溢（与旧版等价），但不得越界啃到气泡描边 / 框外人物
                allowed = cv2.dilate(inside_bool.astype(np.uint8), dil_k, iterations=1) > 0
                m = np.where(allowed, m, 0).astype(np.uint8)
            if m.max() == 0:
                continue

            is_solid, fill_color, info = self._classify_bg(box_rgb, box_gray, mask_bool, inside_bool)
            heavy_ink = bool(info.get("heavyInk"))
            if not is_solid and heavy_ink and fill_color is not None:
                # 重墨图形框（封面 logo / 粗体标题）：擦除区是大面积实心墨块，
                # LaMa 会补成竖条纹（实测 05#3 / 07#3），改走「纸面平涂」。
                is_solid = True
                heavy_ink_flat += 1
            if is_solid and fill_color is not None:
                target = m > 127
                bg_luma = float(fill_color[0]) * 0.299 + float(fill_color[1]) * 0.587 + float(fill_color[2]) * 0.114
                if heavy_ink:
                    # 重墨框：把「与已有掩码连通」的全部墨迹并入擦除范围，
                    # 避免粗笔画边缘 / 3D 高光 / 描边残留；孤立图形（徽标、边框）不连通，保持原样。
                    ink_u8 = (box_gray < (bg_luma - 32.0)).astype(np.uint8)
                    n_c, lbl_c = cv2.connectedComponents(ink_u8, connectivity=8)
                    ids = np.unique(lbl_c[mask_bool & (ink_u8 > 0)])
                    keep_c = np.zeros(n_c, dtype=bool)
                    if ids.size:
                        keep_c[ids] = True
                    target = target | keep_c[lbl_c]
                else:
                    # 残字自检：只在「文字带」（原掩码外扩 14px）内补残留的孤立墨迹，
                    # 不碰文字带外的放射线/人物/网点（它们不是残字）。
                    ink = self._mask_ink_like(box_gray, bg_luma) > 0
                    band = cv2.dilate((mask_bool.astype(np.uint8)) * 255, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (29, 29)), iterations=1) > 0
                    resid = ink & band & (~target)
                    if inside_bool is not None:
                        resid &= inside_bool
                    if int(resid.sum()) >= 4:
                        n2, lbl2, st2, _ = cv2.connectedComponentsWithStats(resid.astype(np.uint8), connectivity=8)
                        extra2 = np.zeros_like(target)
                        for cid in range(1, n2):
                            cx, cy, cw, ch, area = st2[cid]
                            if area < 4 or cw > 0.25 * bw or ch > 0.25 * bh:
                                continue
                            if cx <= 1 or cy <= 1 or cx + cw >= bw - 1 or cy + ch >= bh - 1:
                                continue
                            extra2 |= (lbl2 == cid)
                        if extra2.any():
                            target = target | extra2
                            residual_repaired += 1
                if inside_bool is not None:
                    target &= inside_bool
                repair_rgba[by1:by2, bx1:bx2, :3][target] = fill_color
                repair_rgba[by1:by2, bx1:bx2, 3][target] = 255
                solid_filled += 1
                continue

            # 复杂背景（网点/渐变/光晕/压人物）：裁上下文 → 模型修补 → 1px 羽化合成
            pad = int(min(192, max(int(pad_px), round(0.25 * max(bw, bh)))))
            cx1 = max(0, bx1 - pad)
            cy1 = max(0, by1 - pad)
            cx2 = min(w, bx2 + pad)
            cy2 = min(h, by2 + pad)
            crop_rgb = img_rgb[cy1:cy2, cx1:cx2]
            crop_mask = np.zeros((cy2 - cy1, cx2 - cx1), dtype=np.uint8)
            crop_mask[by1 - cy1:by2 - cy1, bx1 - cx1:bx2 - cx1] = m
            with self._lock:
                repaired, tag = self._repair_crop(crop_rgb, crop_mask)
                self._touch_idle_timer()
            if tag == "telea":
                fallback_inpainted += 1
            else:
                model_inpainted += 1
                model_name = tag
            target_crop = crop_mask > 127
            alpha = cv2.GaussianBlur(target_crop.astype(np.float32), (3, 3), 0.7)
            alpha = np.clip(alpha, 0.0, 1.0)[..., None]
            comp = (repaired.astype(np.float32) * alpha + crop_rgb.astype(np.float32) * (1.0 - alpha))
            comp = np.clip(comp, 0, 255).astype(np.uint8)
            dst = repair_rgba[cy1:cy2, cx1:cx2]
            dst[..., :3][target_crop] = comp[target_crop]
            dst[..., 3][target_crop] = 255

        elapsed_ms = int((time.time() - t0) * 1000)
        return {
            "inpaintDataUrl": encode_rgba_png_data_url(repair_rgba),
            "stats": {
                "solidFilled": solid_filled,
                "lamaInpainted": model_inpainted,
                "modelInpainted": model_inpainted,
                "fallbackInpainted": fallback_inpainted,
                "modelName": model_name,
                "shapeClipped": shape_clipped,
                "maskCompleted": mask_completed,
                "residualRepaired": residual_repaired,
                "heavyInkFlat": heavy_ink_flat,
                "elapsedMs": elapsed_ms,
            },
        }

    def _inpaint_lama_onnx(self, sess, crop_rgb: np.ndarray, crop_mask: np.ndarray, size=512):
        ch, cw = crop_rgb.shape[:2]
        # 旧版通用 LaMa：固定 512 正方（兼容旧权重）。等比填充成正方形防止长条气泡拉扁网点周期。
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
