#!/usr/bin/env python3
"""度量 v2：按气泡形状量溢出、按画面墨迹量压画、按修图层量残字。

用法: python3 scripts/shape-report.py <project_dir> <render_dir> [--json OUT]

输入:
  project.json（region 后的框：shape/src/scope/regionsFile）
  render_dir/metrics.json（scripts/render-pages.mjs 产出的排版度量：字号/fit/越界/断行违规）
  render_dir/<page>.text.png（仅文字层，用于压画率）
  regions/<page>_regions.png（label map，像素值 = box.labelIndex）
  raw/ 与 auto/（修图前后，用于残字率；无 auto 层则跳过该页残字）

输出: 控制台汇总 + （可选）JSON 明细。纯本地读文件，不调用任何模型。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import cv2
import numpy as np


def _imread_rgb(path: Path):
    img = cv2.imread(str(path), cv2.IMREAD_COLOR)
    return None if img is None else cv2.cvtColor(img, cv2.COLOR_BGR2RGB)


def _percentile(vals, q):
    if not vals:
        return 0.0
    return float(np.percentile(np.array(vals, dtype=np.float32), q))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('project_dir')
    ap.add_argument('render_dir')
    ap.add_argument('--json', default='')
    ap.add_argument('--strict', action='store_true')
    args = ap.parse_args()

    pdir = Path(args.project_dir).resolve()
    rdir = Path(args.render_dir).resolve()
    project = json.loads((pdir / 'project.json').read_text(encoding='utf-8'))
    rmetrics = json.loads((rdir / 'metrics.json').read_text(encoding='utf-8'))
    # 按页分组：不同页会有相同的框 ID（b_1…），必须页内匹配
    score_by_page = {}
    for pg in rmetrics.get('pages', []):
        stem = Path(pg.get('file') or pg.get('id') or '').stem
        score_by_page[stem] = {b['id']: b for b in pg.get('boxes', [])}

    rows = []
    flagged = {'shapeOverflow': [], 'paintOverflow': [], 'fontDeviation': [], 'lineViolation': [], 'residual': [], 'lengthRatio': []}
    all_font_dev = []
    total_boxes = 0
    residual_pages = 0

    for page in project.get('pages', []):
        raw = _imread_rgb(pdir / 'raw' / (page.get('rawFile') or ''))
        if raw is None:
            continue
        h, w = raw.shape[:2]
        fname = Path(page.get('originalFilename') or page['id']).stem
        text_path = rdir / f'{fname}.text.png'
        text_img = cv2.imread(str(text_path), cv2.IMREAD_UNCHANGED) if text_path.exists() else None
        text_alpha = None
        if text_img is not None and text_img.ndim == 3 and text_img.shape[2] == 4:
            text_alpha = text_img[:, :, 3]
        label_map = None
        if page.get('regionsFile'):
            lp = pdir / 'regions' / page['regionsFile']
            if lp.exists():
                label_map = cv2.imread(str(lp), cv2.IMREAD_GRAYSCALE)
        raw_gray = cv2.cvtColor(raw, cv2.COLOR_RGB2GRAY)
        text_mask = None
        if page.get('maskFile'):
            mp = pdir / 'mask' / page['maskFile']
            mimg = cv2.imread(str(mp), cv2.IMREAD_UNCHANGED) if mp.exists() else None
            if mimg is not None:
                if mimg.ndim == 3 and mimg.shape[2] == 4:
                    text_mask = mimg[:, :, 3] > 30 if int(mimg[:, :, 3].min()) < 250 else mimg[:, :, 0] > 127
                elif mimg.ndim == 3:
                    text_mask = mimg.max(axis=2) > 127
                else:
                    text_mask = mimg > 127
                if text_mask.shape[:2] != (h, w):
                    text_mask = cv2.resize(text_mask.astype(np.uint8), (w, h), interpolation=cv2.INTER_NEAREST) > 0
            else:
                text_mask = None
        auto_gray = None
        if page.get('autoInpaintFile'):
            # auto 层是 RGBA 局部补丁（透明处=未修补），必须先合成到原图再比较
            ap = pdir / 'auto' / page['autoInpaintFile']
            auto_rgba = cv2.imread(str(ap), cv2.IMREAD_UNCHANGED) if ap.exists() else None
            if auto_rgba is not None and auto_rgba.ndim == 3 and auto_rgba.shape[2] == 4:
                if auto_rgba.shape[:2] != raw.shape[:2]:
                    auto_rgba = cv2.resize(auto_rgba, (raw.shape[1], raw.shape[0]), interpolation=cv2.INTER_LINEAR)
                alpha = auto_rgba[:, :, 3] > 127
                comp = raw.copy()
                comp[alpha] = auto_rgba[:, :, 2::-1][alpha]  # BGR -> RGB
                auto_gray = cv2.cvtColor(comp, cv2.COLOR_RGB2GRAY)
            elif auto_rgba is not None:
                auto_gray = cv2.cvtColor(cv2.cvtColor(auto_rgba, cv2.COLOR_BGR2RGB), cv2.COLOR_RGB2GRAY)
            else:
                auto_gray = raw_gray
        elif False:
            pass
        if auto_gray is not None:
            residual_pages += 1

        page_rows = []
        for box in page.get('boxes', []):
            m = score_by_page.get(fname, {}).get(box['id'])
            if not m:
                continue
            if box.get('preset') == 'sfx' or not str(box.get('translatedText') or '').strip():
                continue
            total_boxes += 1
            idx = int(box.get('labelIndex') or 0)
            x1 = max(0, int(round(float(box['x']) * w)))
            y1 = max(0, int(round(float(box['y']) * h)))
            x2 = min(w, int(round((float(box['x']) + float(box['w'])) * w)))
            y2 = min(h, int(round((float(box['y']) + float(box['h'])) * h)))
            row = {'id': box['id'], 'page': fname, 'fontSize': m.get('fontSize'), 'srcGlyphH': m.get('srcGlyphH'), 'fit': m.get('fit'), 'shape': m.get('shape')}

            # 1) 形状溢出：字格落在安全区外的比例
            cells_total = int(m.get('cellsTotal') or 0)
            cells_out = int(m.get('cellsOut') or 0)
            ovf = bool(m.get('overflow')) or bool(m.get('layoutOverflow')) or cells_out > 0
            row['cellsTotal'] = cells_total
            row['cellsOut'] = cells_out
            row['shapeOverflow'] = ovf
            if ovf:
                flagged['shapeOverflow'].append(f"{fname}#{box['id']}")

            # 2) 压画率：本框矩形内的文字墨迹落在气泡形状之外的比例
            if text_alpha is not None and label_map is not None and label_map.shape[:2] == (h, w):
                ink = text_alpha[y1:y2, x1:x2] > 24
                ink_cnt = int(ink.sum())
                if ink_cnt > 0:
                    lab = label_map[y1:y2, x1:x2]
                    outside = int(np.logical_and(ink, lab != idx).sum())
                    ratio = outside / ink_cnt
                    row['paintOverflow'] = round(ratio, 4)
                    if ratio > 0.03:
                        flagged['paintOverflow'].append(f"{fname}#{box['id']}:{ratio:.1%}")

            # 3) 字号偏差：字号是 em 尺寸，与原文比的是实际字高（CJK 字形墨迹约占 em 的 0.88）
            gh = float(m.get('srcGlyphH') or 0)
            fs = float(m.get('fontSize') or 0)
            if gh > 0 and fs > 0:
                dev = abs(fs * 0.88 - gh) / gh
                row['fontDeviation'] = round(dev, 3)
                all_font_dev.append(dev)
                if dev > 0.30:
                    flagged['fontDeviation'].append(f"{fname}#{box['id']}:{dev:.0%}")

            # 4) 断行违规
            viol = m.get('violations') or []
            row['violations'] = len(viol)
            if viol:
                flagged['lineViolation'].append(f"{fname}#{box['id']}:{','.join(v.get('type','?') for v in viol)}")

            # 5) 残字率：修图后区域掩码内残留深色墨迹 / 修图前原文墨迹
            if auto_gray is not None and label_map is not None and text_mask is not None and label_map.shape[:2] == (h, w):
                # 只统计原文文字掩码（CTD）∩ 气泡区域内的墨迹，排除气泡描边与压框人物线条
                region = np.logical_and(label_map[y1:y2, x1:x2] == idx, text_mask[y1:y2, x1:x2])
                rg = raw_gray[y1:y2, x1:x2]
                ag = auto_gray[y1:y2, x1:x2]
                # 文字极性由气泡底色决定（白底黑字 / 黑底白字），底色取区域里掩码之外的像素
                bg_sel = np.logical_and(label_map[y1:y2, x1:x2] == idx, ~text_mask[y1:y2, x1:x2])
                bg_med = float(np.median(rg[bg_sel])) if int(bg_sel.sum()) >= 16 else 255.0
                if bg_med >= 160:
                    before = int(np.logical_and(rg < 140, region).sum())
                    after = int(np.logical_and(ag < 140, region).sum())
                else:
                    before = int(np.logical_and(rg > 200, region).sum())
                    after = int(np.logical_and(ag > 200, region).sum())
                if before >= 12:
                    ratio = after / before
                    row['residual'] = round(ratio, 4)
                    if ratio > 0.02:
                        flagged['residual'].append(f"{fname}#{box['id']}:{ratio:.1%}")

            # 6) 译文长度比
            ol = int(m.get('origLen') or 0)
            tl = int(m.get('transLen') or 0)
            if ol > 0:
                lr = tl / ol
                row['lengthRatio'] = round(lr, 2)
                if lr > 1.4:
                    flagged['lengthRatio'].append(f"{fname}#{box['id']}:{lr:.2f}")
            page_rows.append(row)
        rows.extend(page_rows)

    paint = [r['paintOverflow'] for r in rows if 'paintOverflow' in r]
    resid = [r['residual'] for r in rows if 'residual' in r]
    summary = {
        'boxes': total_boxes,
        'shapeOverflowBoxes': len(flagged['shapeOverflow']),
        'shapeOverflowRate': round(len(flagged['shapeOverflow']) / max(1, total_boxes), 4),
        'paintOverflowBoxes': len(flagged['paintOverflow']),
        'paintOverflowRate': round(len(flagged['paintOverflow']) / max(1, total_boxes), 4),
        'paintOverflowMedian': round(_percentile(paint, 50), 4),
        'fontDeviationMedian': round(_percentile(all_font_dev, 50), 4),
        'fontDeviation30Boxes': len(flagged['fontDeviation']),
        'lineViolationBoxes': len(flagged['lineViolation']),
        'residualMedian': round(_percentile(resid, 50), 4) if resid else None,
        'residualBoxes': len(flagged['residual']),
        'residualPages': residual_pages,
        'lengthRatioBoxes': len(flagged['lengthRatio']),
        'fitCounts': {},
    }
    for r in rows:
        key = r.get('fit') or 'v1'
        summary['fitCounts'][key] = summary['fitCounts'].get(key, 0) + 1
    gates = {
        'shapeOverflow': summary['shapeOverflowBoxes'] == 0,
        'paintOverflow': summary['paintOverflowRate'] <= 0.03,
        'fontDeviation': summary['fontDeviationMedian'] <= 0.15,
        'lineViolation': summary['lineViolationBoxes'] == 0,
        'residual': (summary['residualMedian'] is not None and summary['residualMedian'] <= 0.02) if residual_pages else None,
    }
    report = {'summary': summary, 'gates': gates, 'flagged': flagged, 'boxes': rows}
    out_path = Path(args.json) if args.json else (rdir / 'shape-report.json')
    out_path.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding='utf-8')

    print(f"度量 v2  {pdir.name}  （{total_boxes} 框；残字统计 {residual_pages} 页）")
    print(f"  形状溢出: {summary['shapeOverflowBoxes']} 框（门槛 0） {'PASS' if gates['shapeOverflow'] else 'FAIL'}")
    print(f"  压画率  : 超标 {summary['paintOverflowBoxes']} 框 / {summary['paintOverflowRate']:.1%}（门槛 ≤3%），中位 {summary['paintOverflowMedian']:.2%} {'PASS' if gates['paintOverflow'] else 'FAIL'}")
    print(f"  字号偏差: 中位 {summary['fontDeviationMedian']:.1%}（门槛 ≤15%），>30% {summary['fontDeviation30Boxes']} 框 {'PASS' if gates['fontDeviation'] else 'FAIL'}")
    print(f"  断行违规: {summary['lineViolationBoxes']} 框（门槛 0） {'PASS' if gates['lineViolation'] else 'FAIL'}")
    rv = 'n/a' if summary['residualMedian'] is None else f"{summary['residualMedian']:.1%}"
    print(f"  残字率  : 中位 {rv}（门槛 ≤2%），>2% {summary['residualBoxes']} 框" + ('' if gates['residual'] is None else (' PASS' if gates['residual'] else ' FAIL')))
    print(f"  译文偏长: >1.4× {summary['lengthRatioBoxes']} 框（仅标记，不进门槛）")
    print(f"  fit 分布: {summary['fitCounts']}")
    for key in ('shapeOverflow', 'paintOverflow', 'lineViolation', 'residual', 'fontDeviation'):
        if flagged[key]:
            names = flagged[key][:12]
            more = '' if len(flagged[key]) <= 12 else f' …+{len(flagged[key]) - 12}'
            print(f"  [{key}] {', '.join(names)}{more}")
    print(f"明细: {out_path}")
    if args.strict:
        hard = [gates['shapeOverflow'], gates['paintOverflow'], gates['fontDeviation'], gates['lineViolation']]
        if gates['residual'] is not None:
            hard.append(gates['residual'])
        if not all(hard):
            sys.exit(1)


if __name__ == '__main__':
    main()