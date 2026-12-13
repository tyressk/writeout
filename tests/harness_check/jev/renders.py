"""Render variants for Jev's second image.

ours      : server/pipeline.py render_text (NotoSans-Regular 40 px, 30/20 px margins, 60 px line pitch)
off_pil   : Pillow approximation of the official renderer for plain Latin text
            (scripts/minicpm-ocr-jev/renderer/render_module/render_label.py):
            body font-size 18px, line-height 2.0, <p> margin 0.2em, markdown nl2br (one line per
            newline), DPR 1, Latin glyphs in DejaVu Sans (what the bundled reference render
            01_text_putnam/reference_render.png shows), width search keeping aspect <= 8 when the
            natural width > 480 px, then _trim_white_border(padding=16) clamped to the capture area.
noto18    : off_pil geometry with NotoSans-Regular (font held constant vs ours -> isolates size/geometry)
dejavu40  : ours geometry with DejaVu Sans (isolates font)
chromium  : the official HTML/CSS rendered by Chromium (render_chromium.py), loaded from disk.
"""
from __future__ import annotations

import hashlib
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "server"))
import pipeline  # noqa: E402

HERE = Path(__file__).resolve().parent
CHROMIUM_DIR = HERE / "data" / "renders_chromium"

_fonts: dict = {}


def font(name: str, size: int) -> ImageFont.FreeTypeFont:
    k = (name, size)
    if k not in _fonts:
        local = HERE / "data" / "fonts" / name  # a local font copy, for machines without DejaVuSans.ttf
        _fonts[k] = ImageFont.truetype(str(local), size) if local.exists() else pipeline.find_font(name, size)
        assert _fonts[k].getname()[0] in ("DejaVu Sans", "Noto Sans"), _fonts[k].getname()
    return _fonts[k]


def key(text: str) -> str:
    return hashlib.sha1(text.encode("utf-8")).hexdigest()[:16]


def _probe():
    return ImageDraw.Draw(Image.new("L", (1, 1)))


def _wrap_words(line: str, f, width: float) -> list[str]:
    d = _probe()
    out, cur = [], ""
    for w in line.split(" "):
        t = w if not cur else cur + " " + w
        if d.textlength(t, font=f) <= width or not cur:
            cur = t
        else:
            out.append(cur)
            cur = w
    out.append(cur)
    return out


def official_like(text: str, fontname: str = "DejaVuSans.ttf", size: int = 18) -> Image.Image:
    f = font(fontname, size)
    d = _probe()
    lh = 2.0 * size  # line-height: 2.0
    margin = 0.2 * size  # p { margin: 0.2em 0 }
    src_lines = [l for l in text.split("\n")]

    def layout(width: float | None):
        lines = []
        for l in src_lines:
            lines += _wrap_words(l, f, width) if width else [l]
        w = width if width else max(d.textlength(l, font=f) for l in lines)
        h = len(lines) * lh + 2 * margin
        return lines, max(1.0, w), h

    lines, w, h = layout(None)
    if w / h > 8 and w > 480:  # TABLE_LAYOUT_SCRIPT, no-table branch
        hi = min(1200.0, w)
        lines_hi, w_hi, h_hi = layout(hi)
        if w_hi / h_hi <= 8:
            lines, w, h = lines_hi, w_hi, h_hi
        else:
            lo = 480.0
            lines_lo, w_lo, h_lo = layout(lo)
            if w_lo / h_lo <= 8:
                best = lo
                for _ in range(12):
                    mid = (lo + hi) / 2
                    _, wm, hm = layout(mid)
                    if wm / hm <= 8:
                        best, lo = mid, mid
                    else:
                        hi = mid
                lines, w, h = layout(best)
            else:
                lines, w, h = lines_lo, w_lo, h_lo
    W, H = int(round(w)) + 1, int(round(h))
    img = Image.new("RGB", (W, H), "white")
    dr = ImageDraw.Draw(img)
    asc, desc = f.getmetrics()
    half = (lh - (asc + desc)) / 2
    for i, l in enumerate(lines):
        dr.text((0, margin + i * lh + half), l, font=f, fill="black")
    # _trim_white_border(padding=16)
    bbox = ImageChops.difference(img, Image.new("RGB", img.size, "white")).getbbox()
    if not bbox:
        return img
    p = 16
    return img.crop((max(bbox[0] - p, 0), max(bbox[1] - p, 0), min(bbox[2] + p, W), min(bbox[3] + p, H)))


def ours_geometry(text: str, fontname: str) -> Image.Image:
    f = font(fontname, 40)
    lines = text.split("\n") or [""]
    w = int(max(_probe().textlength(l, font=f) for l in lines)) + 60
    img = Image.new("RGB", (max(w, 80), 60 * len(lines) + 40), "white")
    d = ImageDraw.Draw(img)
    for i, line in enumerate(lines):
        d.text((30, 20 + 60 * i), line, font=f, fill="black")
    return img


def render(variant: str, text: str) -> Image.Image:
    if variant == "ours":
        return pipeline.render_text(text)
    if variant == "off_pil":
        return official_like(text)
    if variant == "noto18":
        return official_like(text, "NotoSans-Regular.ttf")
    if variant == "dejavu40":
        return ours_geometry(text, "DejaVuSans.ttf")
    if variant.startswith("chromium"):
        return Image.open(HERE / "data" / f"renders_{variant}" / f"{key(text)}.png").convert("RGB")
    raise ValueError(variant)
