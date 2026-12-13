"""Tight "region" crop of the ink on a note image (Pillow only), to test Jev with region crops
like it was trained on ("Original region image: the crop from the document", MiniCPM-OCR-Jev card).

Black-hat (closing minus image) keeps thin dark strokes (ink) and drops large dark areas
(head, hands, background). A robust (1%..99%) bbox of the stroke pixels, padded, is the region.
"""
from __future__ import annotations

from PIL import Image, ImageChops, ImageFilter


def ink_box(img: Image.Image, k: int = 9, pad_frac: float = 0.12) -> tuple[int, int, int, int]:
    g = img.convert("L")
    closed = g.filter(ImageFilter.MaxFilter(k)).filter(ImageFilter.MinFilter(k))
    bh = ImageChops.subtract(closed, g).filter(ImageFilter.MedianFilter(3))
    mx = bh.getextrema()[1]
    if mx < 12:
        return (0, 0, img.width, img.height)
    t = max(12, int(0.35 * mx))
    m = bh.point(lambda v: 1 if v > t else 0)
    w, h = m.size
    px = list(m.getdata())
    cols = [0] * w
    rows = [0] * h
    for i, v in enumerate(px):
        if v:
            cols[i % w] += 1
            rows[i // w] += 1
    tot = sum(cols)
    if tot < 20:
        return (0, 0, img.width, img.height)

    def span(hist):
        lo_t, hi_t, c, lo, hi = 0.01 * tot, 0.99 * tot, 0, 0, len(hist) - 1
        for i, v in enumerate(hist):
            c += v
            if c >= lo_t:
                lo = i
                break
        c = 0
        for i, v in enumerate(hist):
            c += v
            if c >= hi_t:
                hi = i
                break
        return lo, hi

    x0, x1 = span(cols)
    y0, y1 = span(rows)
    pw = max(8, int(pad_frac * (x1 - x0)))
    ph = max(8, int(pad_frac * (y1 - y0)), int(0.3 * (y1 - y0)) if y1 - y0 < 40 else 0)
    return (max(0, x0 - pw), max(0, y0 - ph), min(w, x1 + 1 + pw), min(h, y1 + 1 + ph))


def ink_crop(img: Image.Image) -> Image.Image:
    return img.crop(ink_box(img))
