"""Extra A/B: (1) which part of degrade(0.8) costs OCR accuracy (max side vs blur/noise/contrast),
(2) an off-recipe crossout prompt vs the official "Text Recognition:" on struck-through notes.

Usage: .venv/bin/python tests/harness_check/ocr/ab_extra.py OUT.jsonl
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import httpx
from PIL import Image, ImageFilter

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ab_ocr  # noqa: E402
from ab_ocr import URL, data_url, pipeline  # noqa: E402


def resize_long(img: Image.Image, side: int) -> Image.Image:
    if max(img.size) <= side:
        return img
    s = side / max(img.size)
    return img.resize((max(1, round(img.width * s)), max(1, round(img.height * s))), Image.BILINEAR)


def cond(img: Image.Image, c: str) -> Image.Image:
    if c == "d08":
        return pipeline.degrade(img, 0.8)
    if c == "size448_only":  # just the 0.8 max side, colour, no blur/contrast/grain
        return resize_long(img, 448)
    if c == "fx08_at960":  # blur/contrast/grain of 0.8 but the long side of level 0 (960)
        big = resize_long(img, 960)
        g = big.convert("L").filter(ImageFilter.GaussianBlur(0.4 + 0.8 * 0.8))  # degrade(0.8)'s blur, grain, contrast; no downscale
        lo, hi = int(18 * 0.8), int(255 - 40 * 0.8)
        g = g.point(lambda v: lo + v * (hi - lo) // 255)
        tile = pipeline._noise_tile().resize(g.size) if g.size != (1024, 1024) else pipeline._noise_tile()
        k = (4 + 14 * 0.8) / 32.0
        from PIL import ImageChops
        noise = tile.point(lambda v: max(0, min(255, round(128 + (v - 128) * k))))
        return ImageChops.add(g, noise, scale=1.0, offset=-128).convert("RGB")
    if c == "raw":
        return img
    raise ValueError(c)


def body(img, prompt):
    return {"messages": [{"role": "user", "content": [
        {"type": "image_url", "image_url": {"url": data_url(img, "png")}},
        {"type": "text", "text": prompt}]}], "cache_prompt": False, "temperature": 0, "max_tokens": 256}


def main():
    out = Path(sys.argv[1]).open("a")
    cli = httpx.Client(timeout=120)
    data = ab_ocr.samples()
    jobs = []
    for name, kind, truth, cw, img in data:
        for c in ("size448_only", "fx08_at960"):
            jobs.append((name, kind, truth, cw, img, c, "ours", "Text Recognition:"))
        if cw:
            for c in ("raw", "d04"):
                jobs.append((name, kind, truth, cw, img, c, "xprompt",
                             "Text Recognition (skip any word that is crossed out):"))
    cli.post(URL, json=body(data[0][4], "Text Recognition:"))
    for name, kind, truth, cw, img, c, v, prompt in jobs:
        im = cond(img, c) if c != "d04" else pipeline.degrade(img, 0.4)
        t0 = time.perf_counter()
        r = cli.post(URL, json=body(im, prompt))
        wall = time.perf_counter() - t0
        j = r.json()
        ch = j["choices"][0]
        row = {"name": name, "kind": kind, "truth": truth, "crossed": cw, "cond": c, "variant": v,
               "size": list(im.size), "raw": ch["message"]["content"], "finish": ch["finish_reason"],
               "wall_ms": round(wall * 1000, 1), "prompt_n": j["timings"]["prompt_n"],
               "prompt_ms": round(j["timings"]["prompt_ms"], 1), "pred_n": j["timings"]["predicted_n"],
               "pred_ms": round(j["timings"]["predicted_ms"], 1)}
        out.write(json.dumps(row, ensure_ascii=False) + "\n")
        out.flush()
        print(f"{name:42} {c:12} {v:7} {row['raw'][:50]!r}", flush=True)


if __name__ == "__main__":
    main()
