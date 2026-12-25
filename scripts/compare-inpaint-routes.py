#!/usr/bin/env python3
"""
白泡判据对比脚本（v1 vs v3）：解码页面像素与页面级掩码，跑 Node 侧的判据对比。

用法:
    python3 scripts/compare-inpaint-routes.py projects/<projectId> [--dump-dir DIR]

输出与 docs/PATCH_REVIEW_V3_2026-12-25.md 的表格一致。
注意: project.json 里的 page.width/height 在老工程为 0，页尺寸一律取自原图。
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile

from PIL import Image


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    ap.add_argument("--dump-dir", default=None)
    args = ap.parse_args()

    project_dir = args.project.rstrip("/")
    with open(os.path.join(project_dir, "project.json"), encoding="utf-8") as fh:
        project = json.load(fh)

    dump_dir = args.dump_dir or tempfile.mkdtemp(prefix="ot-routes-")
    os.makedirs(dump_dir, exist_ok=True)
    dims = {}

    for page in project.get("pages", []):
        raw_path = os.path.join(project_dir, "raw", page["rawFile"])
        if not os.path.exists(raw_path):
            continue
        image = Image.open(raw_path).convert("RGBA")
        width, height = image.size
        with open(os.path.join(dump_dir, page["id"] + ".rgba"), "wb") as fh:
            fh.write(image.tobytes())
        dims[page["id"]] = {"w": width, "h": height,
                            "jsonW": page.get("width"), "jsonH": page.get("height")}

        mask_path = os.path.join(project_dir, "mask", page.get("maskFile", ""))
        if page.get("maskFile") and os.path.exists(mask_path):
            mask = Image.open(mask_path).convert("L")
            if mask.size != (width, height):
                mask = mask.resize((width, height))
            with open(os.path.join(dump_dir, page["id"] + ".mask"), "wb") as fh:
                fh.write(mask.tobytes())

    with open(os.path.join(dump_dir, "dims.json"), "w", encoding="utf-8") as fh:
        json.dump(dims, fh, indent=1)

    script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "lib", "compare-routes.mjs")
    return subprocess.call(["node", script, project_dir, dump_dir])


if __name__ == "__main__":
    sys.exit(main())
