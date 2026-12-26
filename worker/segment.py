#!/usr/bin/env python3
"""气泡区域（region）分割：把「矩形框」升级为「形状 + 文字块」。

设计要点（见 docs/REFACTOR_PLAN_2026-12-24.md §2/§3.1）：
  region = 一组文字列（column group）+ 包含它们的最小闭合气泡轮廓。
  以文字块为种子、气泡轮廓为容器：并框问题从「拆连通域」变成「文字列按轮廓聚类」。

输入：原图 RGB、CTD 文字掩码（可选）、已有框（归一化坐标）。
输出：regions（形状 mask 派生的列/行剖面 + 多边形 + 原文度量 + 框内外分类）、
      label_map（按 region 编号的整页掩码，供修图与度量使用）、boxes→regions 的映射与拆分建议。

纯 CV 实现，不引入新模型；不输出任何模型坐标以外的几何猜测。
"""
from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np

# ---------------------------------------------------------------- 常量
WHITE_THR = 215            # 近白像素阈值（气泡内底）
DARK_THR = 140             # 深色墨迹阈值（无 CTD 掩码时的兜底）
MIN_BUBBLE_AREA = 0.0012   # 气泡面积下限（占整页）
MAX_BUBBLE_AREA = 0.30     # 气泡面积上限
PROFILE_STEP = 2           # 剖面采样步长（px）
SAFE_MARGIN_RATIO = 0.06   # 安全边距 = 短边的 6%
SAFE_MARGIN_MIN = 3        # 安全边距下限（px）
SAFE_MARGIN_EXTRA = 2      # 额外留白（描边宽度补偿）


# ---------------------------------------------------------------- 基础工具
def _px_rect(box: Dict[str, Any], w: int, h: int) -> Tuple[int, int, int, int]:
    x1 = max(0, int(round(float(box.get("x", 0)) * w)))
    y1 = max(0, int(round(float(box.get("y", 0)) * h)))
    x2 = min(w, int(round((float(box.get("x", 0)) + float(box.get("w", 0))) * w)))
    y2 = min(h, int(round((float(box.get("y", 0)) + float(box.get("h", 0))) * h)))
    if x2 - x1 < 2:
        x2 = min(w, x1 + 2)
    if y2 - y1 < 2:
        y2 = min(h, y1 + 2)
    return x1, y1, x2, y2


def _runs(mask_1d: np.ndarray) -> List[Tuple[int, int]]:
    """一维布尔数组 → 连续为真的 [start, end) 区间列表。"""
    out: List[Tuple[int, int]] = []
    start = -1
    for i, v in enumerate(mask_1d):
        if v and start < 0:
            start = i
        elif not v and start >= 0:
            out.append((start, i))
            start = -1
    if start >= 0:
        out.append((start, len(mask_1d)))
    return out


def _glyph_score(mask: np.ndarray) -> int:
    """候选墨迹的「像字程度」：尺寸合理的连通域个数。"""
    n, _, stats, _ = cv2.connectedComponentsWithStats(mask.astype(np.uint8), connectivity=8)
    limit = max(16.0, mask.size * 0.08)
    return sum(1 for i in range(1, n) if 6 <= stats[i][4] <= limit and stats[i][3] >= 4)


def _pick_ink(base: np.ndarray, roi_gray: np.ndarray) -> np.ndarray:
    """在 CTD 掩码（已膨胀）内还原真实字形。

    掩码把相邻列粘成一坨，直接用会导致列数/字高全错；
    浅底取「掩码 ∩ 深色像素」，深底（白字黑边）取「掩码 ∩ 浅色像素」，
    谁更像一堆独立的字就用谁。
    """
    dark = (roi_gray < DARK_THR).astype(np.uint8)
    light = (roi_gray >= WHITE_THR).astype(np.uint8)
    if base.sum() >= 12:
        cands = [(base & dark).astype(np.uint8), (base & light).astype(np.uint8)]
    else:
        cands = [dark, light]
    best, best_score = cands[0], -1
    for c in cands:
        if c.sum() < 8:
            continue
        s = _glyph_score(c)
        if s > best_score:
            best, best_score = c, s
    return best


def _merge_runs(runs: List[Tuple[int, int]], min_gap: int) -> List[Tuple[int, int]]:
    """按「中位段宽的一半」自适应合并相邻段，避免把一列切成两半。"""
    if not runs:
        return []
    widths = [e - s for s, e in runs]
    med = float(np.median(widths)) if widths else 0.0
    thr = max(min_gap, int(round(med * 0.16)))
    merged: List[Tuple[int, int]] = [runs[0]]
    for s, e in runs[1:]:
        ps, pe = merged[-1]
        if s - pe < thr:
            merged[-1] = (ps, e)
        else:
            merged.append((s, e))
    return merged


def _column_groups(ink: np.ndarray, min_gap: int) -> List[Dict[str, int]]:
    """竖排：按列投影把墨迹切成「列组」，返回 [{x1,x2,y1,y2}]（相对 ink 原点）。"""
    col_has = ink.sum(axis=0) > 0
    groups: List[Dict[str, int]] = []
    for s, e in _merge_runs(_runs(col_has), min_gap):
        groups.append({"x1": s, "x2": e})
    for g in groups:
        sub = ink[:, g["x1"]:g["x2"]]
        rows = np.where(sub.sum(axis=1) > 0)[0]
        g["y1"] = int(rows[0]) if rows.size else 0
        g["y2"] = int(rows[-1]) + 1 if rows.size else sub.shape[0]
    return [g for g in groups if (g["x2"] - g["x1"]) >= 2 and (g["y2"] - g["y1"]) >= 2]


def _row_groups(ink: np.ndarray, min_gap: int) -> List[Dict[str, int]]:
    row_has = ink.sum(axis=1) > 0
    groups: List[Dict[str, int]] = []
    for s, e in _merge_runs(_runs(row_has), min_gap):
        groups.append({"y1": s, "y2": e})
    for g in groups:
        sub = ink[g["y1"]:g["y2"], :]
        cols = np.where(sub.sum(axis=0) > 0)[0]
        g["x1"] = int(cols[0]) if cols.size else 0
        g["x2"] = int(cols[-1]) + 1 if cols.size else sub.shape[1]
    return [g for g in groups if (g["x2"] - g["x1"]) >= 2 and (g["y2"] - g["y1"]) >= 2]


# ---------------------------------------------------------------- 气泡候选
def _bubble_owner_map(gray: np.ndarray) -> Tuple[np.ndarray, Dict[int, Dict[str, Any]], np.ndarray]:
    """近白连通域 → 填充轮廓 → owner map（每个像素属于哪个气泡轮廓，0 = 无）。

    返回 (owner, info, white_labels)。info[id] = {area, bbox, solidity}；
    white_labels 是原始近白连通域标签（未填充），用于「两气泡是否被描边隔开」的判定。
    """
    h, w = gray.shape[:2]
    white = (gray >= WHITE_THR).astype(np.uint8)
    num, labels, stats, _ = cv2.connectedComponentsWithStats(white, connectivity=4)
    page_area = float(w * h)
    k = max(5, int(round(min(w, h) * 0.014)))
    if k % 2 == 0:
        k += 1
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))

    owner = np.zeros((h, w), np.int32)
    info: Dict[int, Dict[str, Any]] = {}
    next_id = 1
    for i in range(1, num):
        x, y, bw, bh, area = stats[i]
        if area < page_area * MIN_BUBBLE_AREA or area > page_area * MAX_BUBBLE_AREA:
            continue
        if bw < w * 0.03 or bh < h * 0.02:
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
        filled = np.zeros((bh, bw), np.uint8)
        cv2.drawContours(filled, [c], -1, 255, -1)
        hull_area = float(cv2.contourArea(cv2.convexHull(c)))
        solidity = filled_area / hull_area if hull_area > 0 else 0.0
        if solidity < 0.55:  # 过于破碎的形状不当作气泡
            continue
        region = owner[y:y + bh, x:x + bw]
        write = (filled > 0) & (region == 0)
        region[write] = next_id
        info[next_id] = {
            "area": int(area),
            "bbox": (int(x), int(y), int(x + bw), int(y + bh)),
            "solidity": round(solidity, 3),
            "filled_area": int(filled_area),
        }
        next_id += 1
    return owner, info, labels


# ---------------------------------------------------------------- 形状派生
def _safe_mask(region_mask: np.ndarray, margin: int) -> np.ndarray:
    """距离变换取安全区：离边界 > margin 的像素。"""
    binm = (region_mask > 0).astype(np.uint8)
    dt = cv2.distanceTransform(binm, cv2.DIST_L2, 3)
    return (dt > margin).astype(np.uint8)


def _pick_run(runs: List[Tuple[int, int]], lo: int, hi: int) -> Optional[Tuple[int, int]]:
    """在若干可用段里挑与 [lo, hi]（文字块所在区间）最贴合的一段。"""
    if not runs:
        return None
    best = None
    best_cost = None
    for s, e in runs:
        overlap = max(0, min(e, hi) - max(s, lo))
        gap = 0 if overlap > 0 else (lo - e if e < lo else s - hi)
        cost = (-overlap, gap)
        if best_cost is None or cost < best_cost:
            best, best_cost = (s, e), cost
    return best


def _profiles(safe: np.ndarray, x0: int, y0: int, step: int = PROFILE_STEP, ink: Optional[np.ndarray] = None) -> Dict[str, Any]:
    """安全区 → 列剖面（每列可用上下界）+ 行剖面（每行可用左右界）。

    坐标为相对 region 外接矩形左上角的像素值；无有效段时用 -1。
    传入 ink（该 region 的文字块墨迹）时，每列/每行优先选「文字所在的那一段」：
    气泡轮廓粘连了相邻白区时，剖面会跟着文字通道走，而不是跳到远处的大块白区。"""
    hh, ww = safe.shape
    iy0, iy1, ix0, ix1 = 0, hh, 0, ww
    if ink is not None and ink.shape[:2] == (hh, ww):
        ys, xs = np.where(ink > 0)
        if ys.size:
            iy0, iy1 = int(ys.min()), int(ys.max()) + 1
            ix0, ix1 = int(xs.min()), int(xs.max()) + 1
    y_top: List[int] = []
    y_bot: List[int] = []
    for x in range(0, ww, step):
        col = safe[:, x] > 0
        runs = _runs(col)
        lo, hi = iy0, iy1
        if ink is not None and ink.shape[:2] == (hh, ww):
            irows = np.where(ink[:, x] > 0)[0]
            if irows.size:
                lo, hi = int(irows.min()), int(irows.max()) + 1
        run = _pick_run(runs, lo, hi)
        if run is None:
            y_top.append(-1)
            y_bot.append(-1)
            continue
        y_top.append(int(run[0]))
        y_bot.append(int(run[1]))
    x_left: List[int] = []
    x_right: List[int] = []
    for y in range(0, hh, step):
        row = safe[y, :] > 0
        runs = _runs(row)
        lo, hi = ix0, ix1
        if ink is not None and ink.shape[:2] == (hh, ww):
            icols = np.where(ink[y, :] > 0)[0]
            if icols.size:
                lo, hi = int(icols.min()), int(icols.max()) + 1
        run = _pick_run(runs, lo, hi)
        if run is None:
            x_left.append(-1)
            x_right.append(-1)
            continue
        x_left.append(int(run[0]))
        x_right.append(int(run[1]))
    return {
        "step": step,
        "w": int(ww),
        "h": int(hh),
        "yTop": y_top,
        "yBot": y_bot,
        "xLeft": x_left,
        "xRight": x_right,
    }

def _polygon(region_mask: np.ndarray, x0: int, y0: int, w: int, h: int, eps: float = 1.6) -> List[List[float]]:
    """轮廓 → 页面归一化多边形（x0/y0 是 region_mask 左上角在整页的像素原点，必须加上）。"""
    cnts, _ = cv2.findContours((region_mask > 0).astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not cnts:
        return []
    c = max(cnts, key=cv2.contourArea)
    ap = cv2.approxPolyDP(c, eps, True)
    return [
        [round((float(x0) + float(p[0][0])) / w, 4), round((float(y0) + float(p[0][1])) / h, 4)]
        for p in ap
    ]


def _glyph_metrics(ink: np.ndarray) -> Dict[str, Any]:
    """从墨迹连通域估计原文字高（glyphH）与笔画粗细。"""
    n, _, stats, _ = cv2.connectedComponentsWithStats((ink > 0).astype(np.uint8), connectivity=8)
    heights: List[int] = []
    areas: List[int] = []
    for i in range(1, n):
        x, y, bw, bh, area = stats[i]
        if area < 6 or bh < 4 or bw < 2:
            continue
        heights.append(int(bh))
        areas.append(int(area))
    if not heights:
        return {"glyphH": 0, "stroke": 0, "components": 0}
    med_area = float(np.median(areas))
    big = [h for h, a in zip(heights, areas) if a >= med_area * 0.35]
    glyph_h = float(np.median(big)) if big else float(np.median(heights))
    stroke = float(np.median(areas)) / max(1.0, glyph_h)
    return {"glyphH": round(glyph_h, 1), "stroke": round(stroke, 2), "components": int(len(heights))}


# ---------------------------------------------------------------- 主流程
def _bbox_of(parts: List[Dict[str, Any]], idxs: List[int]) -> Dict[str, int]:
    return {
        "x1": min(parts[i]["x1"] for i in idxs),
        "x2": max(parts[i]["x2"] for i in idxs),
        "y1": min(parts[i]["y1"] for i in idxs),
        "y2": max(parts[i]["y2"] for i in idxs),
    }


def _cluster_ink(labels: np.ndarray, parts: List[Dict[str, Any]], idxs: List[int], ink: np.ndarray) -> np.ndarray:
    """一个文字簇（阶段 1 邻近聚合）在原始 ink 上的掩码。"""
    sel = np.zeros(ink.shape, np.uint8)
    for i in idxs:
        sel |= (labels == parts[i]["label"]).astype(np.uint8)
    return ((sel > 0) & (ink > 0)).astype(np.uint8)


def _lobe_assignment(own_mask: np.ndarray, cluster_inks: List[np.ndarray]) -> Optional[List[int]]:
    """判断一个连通气泡轮廓（owner）是否其实是多个粘连气泡，并返回每个文字簇所属的「气泡瓣」。

    对 owner 掩码做距离变换，逐步提高阈值（等价于从边界向内腐蚀）：
      - 单个椭圆 / 圆角 / 爆炸气泡：距离核心始终是一个连通块，不会拆；
      - 两个气泡粘在一起共享轮廓颈部：阈值越过颈部半径后，核心分裂成 ≥2 瓣。
    只有「≥2 个显著核」且「每个被文字压到的核都确实分到文字簇」时才返回分配，
    否则返回 None（保守不拆，仍按原逻辑合并为一块）。
    """
    own = (own_mask > 0).astype(np.uint8)
    area = int(own.sum())
    if area < 400 or len(cluster_inks) < 2:
        return None
    # 外圈补一圈 0 再算距离：避免轮廓贴到 ROI 边界时距离被抬高
    padded = cv2.copyMakeBorder(own, 1, 1, 1, 1, cv2.BORDER_CONSTANT, value=0)
    dt = cv2.distanceTransform(padded, cv2.DIST_L2, 5)[1:-1, 1:-1]
    max_dt = float(dt.max())
    if max_dt < 3.0:
        return None
    min_core = max(16, int(round(area * 0.010)))
    # 阈值从高到低扫：颈部较粗的粘连要较高阈值才分开，小瓣则可能在过高阈值下消失
    fracs = (0.88, 0.84, 0.80, 0.76, 0.72, 0.68, 0.64, 0.60, 0.56, 0.52,
             0.48, 0.44, 0.40, 0.36, 0.32, 0.28, 0.24, 0.20, 0.16)
    centroids: List[Tuple[float, float]] = []
    for ink_sel in cluster_inks:
        ys, xs = np.where(ink_sel > 0)
        centroids.append((float(xs.mean()), float(ys.mean())) if xs.size else (0.0, 0.0))
    for frac in fracs:
        core = (dt >= max_dt * frac).astype(np.uint8)
        ncore, lab, stats_c, cent = cv2.connectedComponentsWithStats(core, connectivity=8)
        sig = [i for i in range(1, ncore) if int(stats_c[i][cv2.CC_STAT_AREA]) >= min_core]
        if len(sig) < 2:
            continue
        core_cent = [(float(cent[i][0]), float(cent[i][1])) for i in sig]
        dil_r = max(2, min(48, int(round(max_dt * 0.5))))
        kern = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * dil_r + 1, 2 * dil_r + 1))
        core_dil = [cv2.dilate((lab == i).astype(np.uint8), kern, iterations=1) > 0 for i in sig]
        assign: List[int] = []
        for ci, ink_sel in enumerate(cluster_inks):
            hits = [int(np.logical_and(ink_sel > 0, cd).sum()) for cd in core_dil]
            best = int(np.argmax(hits))
            if hits[best] <= 0:
                # 文字簇没压到任何核（核被腐蚀得很小）：退化为最近核质心
                cx, cy = centroids[ci]
                best = min(
                    range(len(sig)),
                    key=lambda k: (core_cent[k][0] - cx) ** 2 + (core_cent[k][1] - cy) ** 2,
                )
            assign.append(best)
        if len(set(assign)) >= 2:
            return assign
    return None


def _ink_blocks(
    ink: np.ndarray,
    glyph_h: float,
    vertical: bool,
    owner_roi: Optional[np.ndarray] = None,
) -> List[Dict[str, Any]]:
    """把框内墨迹按气泡归属聚成文字块（= 气泡里的文字列组）。

    两阶段：
      1) 2D 邻近聚合（列间距小、纵向不分离）→ 先把可能同属一气泡的列收在一起；
      2) 按「每个连通域归属哪个气泡轮廓（owner map）」分组：同 owner 默认视为同一气泡的文字块，
         不同 owner 拆开；无 owner（压在画面上/无气泡）的连通域按阶段 1 的邻近簇各自成块。
         例外：同一 owner 含多个分离文字簇且轮廓有明确颈部（距离核心分瓣）时，按瓣拆块
         （处理两个气泡轮廓粘连成一个连通域的情况）。
    """
    k = max(2, int(round(glyph_h * 0.22)))
    kern = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * k + 1, 2 * k + 1))
    dil = cv2.dilate(ink, kern, iterations=1)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(dil, connectivity=8)
    parts = []
    for i in range(1, n):
        x, y, w, h, area = stats[i]
        if area < 4:
            continue
        parts.append({"x1": int(x), "x2": int(x + w), "y1": int(y), "y2": int(y + h), "label": i})
    if not parts:
        return []
    gh = max(1.0, float(glyph_h))
    parent = list(range(len(parts)))

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    # 阶段 1：宽松聚合（明显分离的才不连）
    for i in range(len(parts)):
        for j in range(i + 1, len(parts)):
            a, b = parts[i], parts[j]
            gx = max(0, max(a["x1"], b["x1"]) - min(a["x2"], b["x2"]))
            gy = max(0, max(a["y1"], b["y1"]) - min(a["y2"], b["y2"]))
            if gh < 8.0:
                if math.hypot(gx, gy) <= max(6.0, gh * 1.6):
                    union(i, j)
                continue
            if vertical:
                if gx < 2.2 * gh and gy < 1.2 * gh:
                    union(i, j)
            else:
                if gy < 2.2 * gh and gx < 1.2 * gh:
                    union(i, j)

    clusters: Dict[int, List[int]] = {}
    for i in range(len(parts)):
        clusters.setdefault(find(i), []).append(i)

    def part_owner(idx: int) -> int:
        if owner_roi is None:
            return 0
        p = parts[idx]
        own = owner_roi[p["y1"]:p["y2"], p["x1"]:p["x2"]]
        sel = labels[p["y1"]:p["y2"], p["x1"]:p["x2"]] == p["label"]
        vals = own[sel]
        vals = vals[vals > 0]
        if vals.size == 0:
            return 0
        u, c = np.unique(vals, return_counts=True)
        return int(u[int(np.argmax(c))])

    # 阶段 2：按气泡 owner 分组；owner=0 的连通域按阶段 1 的邻近簇各自成块。
    # 同 owner 的簇默认合并为一块（一个气泡 = 一个 region）；
    # 但一个连通 owner 里若存在多个空间分离的文字簇、且轮廓距离核心分成多瓣
    # （两个气泡粘在一起/共享轮廓颈部），则按瓣拆成多块，交给 build_regions 的
    # split_region_masks 按文字标记把轮廓切开。
    owner_buckets: Dict[int, List[Tuple[int, List[int]]]] = {}
    groups: Dict[Any, List[int]] = {}
    for root, idxs in clusters.items():
        by_owner: Dict[int, List[int]] = {}
        for i in idxs:
            by_owner.setdefault(part_owner(i), []).append(i)
        for oid, sub in by_owner.items():
            if oid > 0:
                owner_buckets.setdefault(oid, []).append((root, sub))
            else:
                groups.setdefault(("cluster", root), []).extend(sub)

    for oid, entries in owner_buckets.items():
        lobe_assign = None
        if len(entries) >= 2 and owner_roi is not None:
            own_mask = (owner_roi == oid)
            cluster_inks = [_cluster_ink(labels, parts, sub, ink) for _, sub in entries]
            lobe_assign = _lobe_assignment(own_mask, cluster_inks)
        if lobe_assign is not None:
            for (root, sub), lobe in zip(entries, lobe_assign):
                groups.setdefault(("owner_lobe", oid, int(lobe)), []).extend(sub)
        else:
            for root, sub in entries:
                groups.setdefault(("owner", oid), []).extend(sub)

    blocks: List[Dict[str, Any]] = []
    for key, sub in groups.items():
        oid = key[1] if key[0] in ("owner", "owner_lobe") else 0
        if vertical:
            sub.sort(key=lambda i: (-(parts[i]["x1"] + parts[i]["x2"]) / 2.0, (parts[i]["y1"] + parts[i]["y2"]) / 2.0))
        else:
            sub.sort(key=lambda i: ((parts[i]["y1"] + parts[i]["y2"]) / 2.0, (parts[i]["x1"] + parts[i]["x2"]) / 2.0))
        bb = _bbox_of(parts, sub)
        sel = np.zeros(ink.shape, np.uint8)
        for i in sub:
            sel |= (labels == parts[i]["label"]).astype(np.uint8)
        sel = ((sel > 0) & (ink > 0)).astype(np.uint8)
        blocks.append({"x1": bb["x1"], "x2": bb["x2"], "y1": bb["y1"], "y2": bb["y2"], "ink": sel, "ownerHint": oid})

    if vertical:
        blocks.sort(key=lambda b: (-(b["x1"] + b["x2"]) / 2.0, (b["y1"] + b["y2"]) / 2.0))
    else:
        blocks.sort(key=lambda b: ((b["y1"] + b["y2"]) / 2.0, (b["x1"] + b["x2"]) / 2.0))
    return blocks

# ---------------------------------------------------------------- 主流程
def _keep_component_near_ink(mask: np.ndarray, ink: np.ndarray) -> np.ndarray:
    """轮廓可能因闭运算把相邻白区粘进来：只保留与该文字块重叠最多的那一个连通气泡。"""
    binm = (mask > 0).astype(np.uint8)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(binm, connectivity=8)
    if n <= 2:
        return binm
    ink_mask = ink > 0
    best_id, best_hit, best_area = 0, -1, 0
    for i in range(1, n):
        comp = labels == i
        hit = int(np.logical_and(comp, ink_mask).sum())
        area = int(stats[i][4])
        if hit > best_hit or (hit == best_hit and area > best_area):
            best_id, best_hit, best_area = i, hit, area
    if best_id == 1 and n == 2:
        return binm
    keep = (labels == best_id).astype(np.uint8)
    # 保留的连通块至少覆盖大多数墨迹，否则宁可不动（避免把整块轮廓丢掉）
    total_hit = int(np.logical_and(binm > 0, ink_mask).sum())
    if total_hit > 0 and best_hit < total_hit * 0.6:
        return binm
    return keep

def _shape_coherent(region_mask: np.ndarray, ink: np.ndarray, margin: int) -> bool:
    """气泡轮廓的剖面是否自洽（相邻列的可用段不出现大幅跳变）。

    轮廓粘连了相邻气泡/白区时，剖面会出现断层（如窄条气泡粘上方的圆气泡），
    此时按气泡排字必然失败；应退化为「压在画面上」的矩形路由（描边/光晕）。
    """
    ys, xs = np.where(region_mask > 0)
    if ys.size == 0:
        return False
    y1, y2 = int(ys.min()), int(ys.max()) + 1
    x1, x2 = int(xs.min()), int(xs.max()) + 1
    sub_mask = region_mask[y1:y2, x1:x2]
    sub_ink = ink[y1:y2, x1:x2]
    rw, rh = x2 - x1, y2 - y1
    if rw < 4 or rh < 4:
        return False
    safe = _safe_mask(sub_mask, margin)
    if safe.sum() < 16:
        safe = sub_mask.copy()
    prof = _profiles(safe, 0, 0, ink=sub_ink)
    top, bot = prof["yTop"], prof["yBot"]
    n = len(top)
    if n < 4:
        return False
    valid = sum(1 for t, b in zip(top, bot) if t >= 0 and b > t)
    if valid < n * 0.5:
        return False
    # 相邻列的可用段必须有重叠：正常椭圆/爆炸框的列段是嵌套或相交的；
    # 粘连轮廓则会出现完全断开的列段（上段属于另一个气泡）
    jumps = 0
    for i in range(1, n):
        t0, b0, t1, b1 = top[i - 1], bot[i - 1], top[i], bot[i]
        if t0 < 0 or t1 < 0:
            continue
        overlap = min(b0, b1) - max(t0, t1)
        if overlap <= 0.05 * min(b0 - t0, b1 - t1):
            jumps += 1
    return jumps == 0


def build_regions(
    img_rgb: np.ndarray,
    text_mask: Optional[np.ndarray] = None,
    boxes: Optional[List[Dict[str, Any]]] = None,
    opts: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """把矩形框升级为 region（气泡形状 + 文字块 + 框内外分类）。

    boxes: [{id, x, y, w, h, writingMode?, preset?}]（归一化坐标）
    返回:
      {
        "regions": [ {id, boxId, order, rect, shape{kind, polygon, profile, safeRect}, scope, kind, src, inkShare} ],
        "labelMap": np.uint8 (H, W)，像素值 = region 序号（1 起；0 = 无）
        "splits": { boxId: [regionId, ...] }   # 需要拆框的框
        "stats": {...}
      }
    """
    opts = opts or {}
    h, w = img_rgb.shape[:2]
    gray = cv2.cvtColor(img_rgb, cv2.COLOR_RGB2GRAY)
    boxes = list(boxes or [])
    owner, bubble_info, white_labels = _bubble_owner_map(gray)

    regions: List[Dict[str, Any]] = []
    splits: Dict[str, List[str]] = {}
    label_map = np.zeros((h, w), np.uint8)
    next_region_idx = 1

    for bi, box in enumerate(boxes):
        x1, y1, x2, y2 = _px_rect(box, w, h)
        bw, bh = x2 - x1, y2 - y1
        vertical = str(box.get("writingMode") or "vertical") != "horizontal"
        if box.get("writingMode") is None:
            vertical = bh >= bw * 1.05

        # --- 框内墨迹：CTD 掩码是膨胀过的，用 _pick_ink 还原真实字形
        roi_gray = gray[y1:y2, x1:x2]
        base = np.zeros((bh, bw), np.uint8)
        if text_mask is not None and text_mask.shape[:2] == (h, w):
            base = (text_mask[y1:y2, x1:x2] > 127).astype(np.uint8)
        ink = _pick_ink(base, roi_gray)
        metrics = _glyph_metrics(ink)
        glyph_h = metrics["glyphH"] or max(10.0, 0.045 * w)

        blocks = _ink_blocks(ink, glyph_h, vertical, owner[y1:y2, x1:x2])
        if not blocks:
            blocks = [{"x1": 0, "x2": bw, "y1": 0, "y2": bh, "ink": ink}]

        # --- 每块归属哪个气泡轮廓（按墨迹多数）
        for blk in blocks:
            own = owner[y1:y2, x1:x2][blk["ink"] > 0]
            own = own[own > 0]
            if own.size == 0:
                blk["owner"] = 0
                continue
            vals, counts = np.unique(own, return_counts=True)
            share = float(counts.max()) / float(max(1, int((blk["ink"] > 0).sum())))
            blk["owner"] = int(vals[int(np.argmax(counts))]) if share >= 0.35 else 0

        # --- 同一个气泡轮廓里落进多个文字块 → 按块把轮廓切开（分水岭）
        by_owner: Dict[int, List[int]] = {}
        for i, blk in enumerate(blocks):
            if blk["owner"] > 0:
                by_owner.setdefault(blk["owner"], []).append(i)
        contour_parts: Dict[int, np.ndarray] = {}
        for gid, idxs in by_owner.items():
            if len(idxs) < 2:
                continue
            parts = split_region_masks(owner[y1:y2, x1:x2] == gid, [blocks[i]["ink"] for i in idxs])
            for i, part in zip(idxs, parts):
                if int(part.sum()) * 3 >= int((blocks[i]["ink"] > 0).sum()):
                    contour_parts[i] = part

        box_regions: List[Dict[str, Any]] = []
        total_ink = max(1, int(ink.sum()))
        for ci, blk in enumerate(blocks):
            gid = blk["owner"]
            ink_px = int((blk["ink"] > 0).sum())
            if ink_px == 0:
                continue
            if ink_px / total_ink < 0.015 and len(blocks) > 1:
                continue  # 碎片块直接丢弃
            use_bubble = gid > 0
            if use_bubble:
                region_mask = contour_parts.get(ci)
                if region_mask is None:
                    region_mask = (owner[y1:y2, x1:x2] == gid).astype(np.uint8)
                region_mask = _keep_component_near_ink(region_mask, blk["ink"])
                # 粘连轮廓导致的碎裂剖面不按气泡排字：退化为压在画面上的矩形路由
                m_test = max(SAFE_MARGIN_MIN, int(round(min(bw, bh) * SAFE_MARGIN_RATIO))) + SAFE_MARGIN_EXTRA
                if not _shape_coherent(region_mask, blk["ink"], m_test):
                    use_bubble = False
            if use_bubble:
                kind = "bubble"
            else:
                pad = max(3, int(glyph_h * 0.35))
                region_mask = np.zeros((bh, bw), np.uint8)
                region_mask[max(0, blk["y1"] - pad):min(bh, blk["y2"] + pad),
                            max(0, blk["x1"] - pad):min(bw, blk["x2"] + pad)] = 1
                kind = "none"

            ys, xs = np.where(region_mask > 0)
            if ys.size == 0:
                continue
            rx1, rx2 = int(xs.min()), int(xs.max()) + 1
            ry1, ry2 = int(ys.min()), int(ys.max()) + 1
            sub_mask = region_mask[ry1:ry2, rx1:rx2]
            sub_ink = blk["ink"][ry1:ry2, rx1:rx2]
            rw, rh = rx2 - rx1, ry2 - ry1
            margin = max(SAFE_MARGIN_MIN, int(round(min(rw, rh) * SAFE_MARGIN_RATIO))) + SAFE_MARGIN_EXTRA
            safe = _safe_mask(sub_mask, margin)
            if safe.sum() < 16:
                safe = sub_mask.copy()
            profile = _profiles(safe, 0, 0, ink=sub_ink)
            polygon = _polygon(sub_mask, x1 + rx1, y1 + ry1, w, h)

            min_gap = max(2, int(round(glyph_h * 0.22)))
            groups = _column_groups(sub_ink, min_gap) if vertical else _row_groups(sub_ink, min_gap)
            if not groups:
                groups = [{"x1": 0, "x2": rw, "y1": 0, "y2": rh}]

            scope = "in"
            if kind == "none":
                scope = "out"
            else:
                ink_cnt = max(1, int((sub_ink > 0).sum()))
                inside = int(np.logical_and(sub_ink > 0, sub_mask > 0).sum())
                if inside / ink_cnt < 0.8:
                    scope = "cross"

            gmetrics = _glyph_metrics(sub_ink)
            src = {
                "glyphH": gmetrics["glyphH"] or round(glyph_h, 1),
                "cols": len(groups),
                "dir": "vertical" if vertical else "horizontal",
                "components": gmetrics["components"],
            }

            rid = f"{box.get('id', f'b{bi}')}" if len(blocks) == 1 else f"{box.get('id', f'b{bi}')}_s{ci + 1}"
            region = {
                "id": rid,
                "boxId": box.get("id", f"b{bi}"),
                "textOrder": ci,
                "rect": {
                    "x": round((x1 + rx1) / w, 4),
                    "y": round((y1 + ry1) / h, 4),
                    "w": round(rw / w, 4),
                    "h": round(rh / h, 4),
                },
                "shape": {
                    "kind": kind,
                    "polygon": polygon,
                    "profile": profile,
                    "safeRect": {"w": int(rw), "h": int(rh)},
                    "margin": margin,
                },
                "scope": scope,
                "kind": "speech",
                "src": src,
                "inkShare": round(ink_px / total_ink, 3),
            }
            box_regions.append(region)

            idx = next_region_idx
            next_region_idx = (next_region_idx + 1) % 255 or 1
            label_map[y1 + ry1:y1 + ry2, x1 + rx1:x1 + rx2][sub_mask > 0] = idx
            region["labelIndex"] = idx

        if len(box_regions) > 1:
            splits[str(box.get("id", f"b{bi}"))] = [r["id"] for r in box_regions]
        regions.extend(box_regions)

    stats = {
        "boxes": len(boxes),
        "regions": len(regions),
        "splits": len(splits),
        "bubbles": sum(1 for r in regions if r["shape"]["kind"] == "bubble"),
        "noBubble": sum(1 for r in regions if r["shape"]["kind"] == "none"),
        "cross": sum(1 for r in regions if r["scope"] == "cross"),
        "out": sum(1 for r in regions if r["scope"] == "out"),
    }
    return {"regions": regions, "labelMap": label_map, "splits": splits, "stats": stats, "bubbleInfo": bubble_info}


# ---------------------------------------------------------------- 聚类辅助
def split_region_masks(region_bool: np.ndarray, markers: List[np.ndarray]) -> List[np.ndarray]:
    """把一个轮廓按多个标记切成多块掩码（每块一个 cluster）。"""
    if len(markers) <= 1:
        return [region_bool.astype(np.uint8)]
    masks = [m.copy() for m in markers]
    outs = [np.zeros(region_bool.shape, np.uint8) for _ in markers]
    remaining = region_bool.copy()
    for i, m in enumerate(masks):
        sel = (m > 0) & (remaining > 0)
        outs[i][sel] = 1
        remaining[sel] = 0
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    for _ in range(600):
        if remaining.sum() == 0:
            break
        grew = False
        for i, m in enumerate(masks):
            d = cv2.dilate(m, kernel, iterations=1)
            new = (d > 0) & (remaining > 0)
            if new.any():
                outs[i][new] = 1
                remaining[new] = 0
                masks[i] = d
                grew = True
        if not grew:
            break
    if remaining.sum() > 0:
        outs[0][remaining > 0] = 1
    return outs
