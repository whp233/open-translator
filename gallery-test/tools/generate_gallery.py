#!/usr/bin/env python3
"""Generate deterministic synthetic manga pages + hand annotations for M0 metrics.

Pages are original synthetic artwork (no copyrighted material), 1000x1500 PNG.
Run: python3 gallery-test/tools/generate_gallery.py
"""
import json, math, os
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
PAGES = ROOT / "pages"
ANNO = ROOT / "annotations"
PAGES.mkdir(parents=True, exist_ok=True)
ANNO.mkdir(parents=True, exist_ok=True)

W, H = 1000, 1500
INK = (17, 17, 17)
PAPER = (251, 250, 247)
BUBBLE = (255, 255, 255)
FONT_JP_PATH = "/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc"
FONT_SANS_PATH = "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"


def font(path, size, index=0):
    return ImageFont.truetype(path, size, index=index)


def draw_panel(draw, box, tone="#e9e9e9", dots=False, speed=False):
    x0, y0, x1, y1 = box
    draw.rectangle(box, fill=tone)
    if dots:
        for yy in range(y0 + 8, y1 - 8, 10):
            for xx in range(x0 + 8, x1 - 8, 10):
                if (xx + yy) % 20 < 10:
                    draw.ellipse((xx, yy, xx + 3, yy + 3), fill="#b9b9b9")
    if speed:
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        for i in range(26):
            ang = i * math.tau / 26
            x2 = cx + math.cos(ang) * 1200
            y2 = cy + math.sin(ang) * 1200
            draw.line((cx + math.cos(ang) * 180, cy + math.sin(ang) * 180, x2, y2), fill="#c9c9c9", width=2)
    draw.rectangle(box, outline=INK, width=7)


def union(b1, b2):
    if b1 is None:
        return b2
    if b2 is None:
        return b1
    return (min(b1[0], b2[0]), min(b1[1], b2[1]), max(b1[2], b2[2]), max(b1[3], b2[3]))


def draw_vertical(draw, text, cx, cy, fnt, step, max_rows, fill=INK):
    chars = [c for c in text if c != "\n"]
    cols = [chars[i:i + max_rows] for i in range(0, len(chars), max_rows)]
    ncols = len(cols)
    bbox = None
    for ci, col in enumerate(cols):
        x = cx + (ncols - 1) * step / 2 - ci * step
        total_h = len(col) * step
        y0 = cy - total_h / 2 + step / 2
        for ri, ch in enumerate(col):
            y = y0 + ri * step
            draw.text((x, y), ch, font=fnt, fill=fill, anchor="mm")
            bbox = union(bbox, draw.textbbox((x, y), ch, font=fnt, anchor="mm"))
    return bbox


def draw_bubble(img, draw, spec, page_boxes):
    kind = spec["type"]
    x0, y0, x1, y1 = spec["rect"]
    w, h = x1 - x0, y1 - y0
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    outline_w = 7

    if kind == "texture":
        layer = Image.new("RGB", (W, H), (207, 207, 207))
        ld = ImageDraw.Draw(layer)
        for yy in range(y0, y1, 9):
            for xx in range(x0, x1, 9):
                ld.ellipse((xx, yy, xx + 3, yy + 3), fill=(150, 150, 150))
        mask = Image.new("L", (W, H), 0)
        ImageDraw.Draw(mask).ellipse((x0, y0, x1, y1), fill=255)
        img.paste(layer, (0, 0), mask)
        draw.ellipse((x0, y0, x1, y1), outline=INK, width=outline_w)
    elif spec.get("cloud"):
        for k in range(10):
            ang = k * math.tau / 10
            bx = cx + math.cos(ang) * (w / 2 - 14)
            by = cy + math.sin(ang) * (h / 2 - 14)
            r = 30
            draw.ellipse((bx - r, by - r, bx + r, by + r), fill=BUBBLE, outline=INK, width=5)
        draw.ellipse((x0 + 10, y0 + 10, x1 - 10, y1 - 10), fill=BUBBLE, outline=INK, width=5)
    elif spec.get("spiky"):
        pts = []
        n = 28
        for k in range(n):
            ang = k * math.tau / n
            rr = 1.0 if k % 2 == 0 else 0.88
            pts.append((cx + math.cos(ang) * (w / 2 + 10) * rr, cy + math.sin(ang) * (h / 2 + 10) * rr))
        draw.polygon(pts, fill=BUBBLE, outline=INK)
        draw.line(pts + [pts[0]], fill=INK, width=outline_w, joint="curve")
    else:
        draw.ellipse((x0, y0, x1, y1), fill=BUBBLE, outline=INK, width=outline_w)

    text = spec["text"]
    writing = spec.get("writingMode", "vertical")
    if writing == "vertical":
        fnt = font(FONT_JP_PATH, spec.get("fontSize", 34))
        step = spec.get("step", int(spec.get("fontSize", 34) * 1.12))
        max_rows = max(1, int((h * 0.62) / step))
        tb = draw_vertical(draw, text, cx, cy, fnt, step, max_rows)
    else:
        fnt = font(FONT_SANS_PATH, spec.get("fontSize", 34))
        draw.text((cx, cy), text, font=fnt, fill=INK, anchor="mm")
        tb = draw.textbbox((cx, cy), text, font=fnt, anchor="mm")

    pad = 7
    tx0, ty0, tx1, ty1 = tb[0] - pad, tb[1] - pad, tb[2] + pad, tb[3] + pad
    tb_rect = [max(x0, tx0), max(y0, ty0), min(x1, tx1), min(y1, ty1)]

    page_boxes.append({
        "id": f"p{spec['page']}_b{spec['order']}",
        "order": spec["order"],
        "type": kind,
        "preset": spec.get("preset", "dialogue"),
        "writingMode": writing,
        "sfxMode": "keep" if kind == "sfx" else "translate",
        "x": round(x0 / W, 4), "y": round(y0 / H, 4),
        "w": round(w / W, 4), "h": round(h / H, 4),
        "textRect": {
            "x": round(tb_rect[0] / W, 4), "y": round(tb_rect[1] / H, 4),
            "w": round((tb_rect[2] - tb_rect[0]) / W, 4), "h": round((tb_rect[3] - tb_rect[1]) / H, 4),
        },
        "originalText": text,
        "translatedText": spec.get("translation", ""),
    })


def draw_sfx(img, draw, spec, page_boxes):
    x0, y0, x1, y1 = spec["rect"]
    layer = Image.new("RGBA", (x1 - x0 + 40, y1 - y0 + 40), (255, 255, 255, 0))
    ld = ImageDraw.Draw(layer)
    fnt = font(FONT_SANS_PATH, spec.get("fontSize", 64), index=2)
    ld.text((layer.width / 2, layer.height / 2), spec["text"], font=fnt, fill=INK + (255,),
            anchor="mm", stroke_width=5, stroke_fill=(255, 255, 255, 255))
    layer = layer.rotate(spec.get("rotate", -12), expand=True, resample=Image.BICUBIC)
    alpha = layer.split()[3]
    bbox = alpha.getbbox()
    layer = layer.crop(bbox)
    px = int((x0 + x1) / 2 - layer.width / 2)
    py = int((y0 + y1) / 2 - layer.height / 2)
    img.paste(layer, (px, py), layer)
    page_boxes.append({
        "id": f"p{spec['page']}_b{spec['order']}",
        "order": spec["order"],
        "type": "sfx",
        "preset": "sfx",
        "writingMode": "horizontal",
        "sfxMode": "keep",
        "x": round(px / W, 4), "y": round(py / H, 4),
        "w": round(layer.width / W, 4), "h": round(layer.height / H, 4),
        "textRect": {
            "x": round(px / W, 4), "y": round(py / H, 4),
            "w": round(layer.width / W, 4), "h": round(layer.height / H, 4),
        },
        "originalText": spec["text"],
        "translatedText": "",
        "sfx": True,
    })


def make_page(page_no, filename, panels, bubbles, sfx_list):
    img = Image.new("RGB", (W, H), PAPER)
    draw = ImageDraw.Draw(img)
    for p in panels:
        draw_panel(draw, p["rect"], p.get("tone", "#e9e9e9"), p.get("dots"), p.get("speed"))
    boxes = []
    for b in bubbles:
        b = dict(b); b["page"] = page_no
        draw_bubble(img, draw, b, boxes)
    for s in sfx_list:
        s = dict(s); s["page"] = page_no
        draw_sfx(img, draw, s, boxes)
    boxes.sort(key=lambda b: b["order"])
    out = PAGES / filename
    img.save(out, "PNG", optimize=True)
    anno = {"page": filename, "width": W, "height": H, "boxes": boxes}
    (ANNO / (Path(filename).stem + ".json")).write_text(json.dumps(anno, ensure_ascii=False, indent=2), encoding="utf-8")
    print("generated", out, len(boxes), "boxes")


# ---------------- Page 1: 放课后的约定 ----------------
make_page(
    1, "01_after_school.png",
    panels=[
        {"rect": (50, 50, 950, 500), "tone": "#f1f1f1", "speed": True},
        {"rect": (50, 540, 950, 980), "tone": "#e8e8e8"},
        {"rect": (50, 1020, 950, 1450), "tone": "#f4f4f4"},
    ],
    bubbles=[
        {"order": 1, "type": "flat", "preset": "dialogue", "rect": (95, 85, 365, 470), "text": "おはよう、先輩！", "fontSize": 34, "step": 38, "translation": "早上好，学长！"},
        {"order": 2, "type": "flat", "preset": "thought", "cloud": True, "rect": (470, 90, 760, 340), "text": "遅刻しそう…", "fontSize": 30, "step": 34, "translation": "要迟到了……"},
        {"order": 3, "type": "flat", "preset": "dialogue", "rect": (150, 590, 540, 930), "text": "放課後、屋上で待ってるね", "fontSize": 32, "step": 36, "translation": "放学后在天台等你哦"},
        {"order": 4, "type": "texture", "preset": "thought", "rect": (610, 620, 890, 860), "text": "……わかった", "fontSize": 28, "step": 32, "translation": "……知道了"},
        {"order": 5, "type": "flat", "preset": "shout", "spiky": True, "rect": (380, 1060, 870, 1400), "text": "もう、ばか！", "fontSize": 46, "step": 52, "translation": "真是的，笨蛋！"},
        {"order": 6, "type": "flat", "preset": "dialogue", "rect": (90, 1330, 400, 1420), "text": "放課後の約束", "fontSize": 34, "writingMode": "horizontal", "translation": "放学后的约定"},
    ],
    sfx_list=[
        {"order": 7, "rect": (790, 330, 930, 470), "text": "ドキ", "fontSize": 64, "rotate": -12},
    ],
)

# ---------------- Page 2: 夜の街 ----------------
make_page(
    2, "02_night_action.png",
    panels=[
        {"rect": (50, 50, 540, 620), "tone": "#dcdcdc", "dots": True},
        {"rect": (560, 50, 950, 620), "tone": "#efefef", "speed": True},
        {"rect": (50, 660, 950, 1450), "tone": "#e2e2e2", "dots": True},
    ],
    bubbles=[
        {"order": 1, "type": "flat", "preset": "dialogue", "rect": (110, 110, 470, 430), "text": "こんな時間に…", "fontSize": 32, "step": 36, "translation": "这种时间……"},
        {"order": 2, "type": "flat", "preset": "dialogue", "rect": (600, 120, 915, 400), "text": "誰かいるの？", "fontSize": 32, "step": 36, "translation": "有人在吗？"},
        {"order": 3, "type": "texture", "preset": "thought", "rect": (600, 760, 900, 1050), "text": "逃げなきゃ", "fontSize": 32, "step": 36, "translation": "必须逃"},
        {"order": 4, "type": "flat", "preset": "dialogue", "rect": (100, 780, 440, 1080), "text": "見つかる前に…", "fontSize": 32, "step": 36, "translation": "在被发现之前……"},
        {"order": 5, "type": "flat", "preset": "dialogue", "rect": (90, 1330, 420, 1410), "text": "夜の街", "fontSize": 34, "writingMode": "horizontal", "translation": "夜晚的街道"},
    ],
    sfx_list=[
        {"order": 6, "rect": (620, 1160, 920, 1400), "text": "ドーン", "fontSize": 84, "rotate": 14},
    ],
)

# ---------------- Page 3: 先輩、聞いて！ ----------------
make_page(
    3, "03_close_up.png",
    panels=[
        {"rect": (50, 50, 950, 760), "tone": "#eeeeee", "speed": True},
        {"rect": (50, 780, 520, 1450), "tone": "#e5e5e5"},
        {"rect": (550, 780, 950, 1450), "tone": "#efefef", "dots": True},
    ],
    bubbles=[
        {"order": 1, "type": "flat", "preset": "dialogue", "rect": (100, 100, 465, 430), "text": "先輩、聞いて！", "fontSize": 36, "step": 40, "translation": "学长，听我说！"},
        {"order": 2, "type": "flat", "preset": "shout", "spiky": True, "rect": (520, 130, 905, 480), "text": "大変だよ！", "fontSize": 46, "step": 52, "translation": "大事不好了！"},
        {"order": 3, "type": "texture", "preset": "thought", "rect": (110, 860, 470, 1180), "text": "本当に…？", "fontSize": 32, "step": 36, "translation": "真的吗……？"},
        {"order": 4, "type": "flat", "preset": "dialogue", "rect": (105, 1215, 475, 1415), "text": "どうしよう", "fontSize": 40, "writingMode": "horizontal", "translation": "该怎么办"},
        {"order": 5, "type": "flat", "preset": "dialogue", "rect": (590, 850, 920, 1160), "text": "落ち着いて", "fontSize": 32, "step": 36, "translation": "冷静一点"},
    ],
    sfx_list=[
        {"order": 6, "rect": (620, 1200, 920, 1420), "text": "ガクッ", "fontSize": 68, "rotate": -10},
    ],
)

# Touch a timestamp marker so output is deterministic
print("done")
