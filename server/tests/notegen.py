"""Synthetic webcam notes for calibration and tests.

make_frame() fakes a 1280x720 webcam frame of a sheet of paper held up to the camera;
note_crop() then cuts the centre 60% box exactly like webcam.captureNote() does.
"""
from __future__ import annotations

import random
from pathlib import Path

import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import pipeline  # noqa: E402

TESTS = Path(__file__).resolve().parents[2] / "tests"

# style: (font file, size px in the 1280x720 frame, marker stroke, char jitter, blur, ink grey)
STYLES = {
    "big":    ("NotoSans-Bold.ttf", 110, 5, 4, 0.6, 25),
    "medium": ("NotoSans-Bold.ttf", 64, 3, 3, 0.6, 25),
    "pen":    ("NotoSans-Regular.ttf", 34, 0, 2, 0.8, 60),
    "tiny":   ("NotoSans-Regular.ttf", 18, 0, 1, 0.8, 60),
    "messy":  ("NotoSans-Regular.ttf", 80, 1, 18, 2.2, 110),
}


def _font(name: str, size: int) -> ImageFont.FreeTypeFont:
    return pipeline.find_font(name, size)


def _wrap(text: str, font, max_w: float) -> list[str]:
    words, lines, cur = text.split(), [], ""
    d = ImageDraw.Draw(Image.new("L", (1, 1)))
    for w in words:
        t = (cur + " " + w).strip()
        if d.textlength(t, font=font) <= max_w or not cur:
            cur = t
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def make_frame(text: str, style: str = "big", seed: int = 0) -> Image.Image:
    rng = random.Random(seed)
    fname, size, stroke, jitter, blur, ink = STYLES[style]
    frame = Image.new("RGB", (1280, 720))
    d = ImageDraw.Draw(frame)
    for y in range(720):  # warm wall gradient, like the real test photos
        c = 200 - y // 12
        d.line([(0, y), (1280, y)], fill=(c + 20, c, c - 15))
    d.ellipse((520, 40, 760, 330), fill=(70, 50, 40))  # a head behind the paper
    paper_w, paper_h = 600, 400
    paper = Image.new("RGBA", (paper_w, paper_h), (236, 236, 240, 255))
    pd = ImageDraw.Draw(paper)
    font = _font(fname, size)
    if size > 0 and text:
        lines = _wrap(text, font, paper_w - 60)
        while len(lines) * size * 1.25 > paper_h - 40 and size > 20:
            size = int(size * 0.85)
            font = _font(fname, size)
            lines = _wrap(text, font, paper_w - 60)
        total_h = len(lines) * size * 1.25
        y = (paper_h - total_h) / 2
        for line in lines:
            x = (paper_w - pd.textlength(line, font=font)) / 2
            for ch in line:
                cw = pd.textlength(ch, font=font)
                glyph = Image.new("LA", (int(cw + size), int(size * 1.6)), (0, 0))
                ImageDraw.Draw(glyph).text((size // 2, size // 8), ch, font=font, fill=(ink, 255),
                                           stroke_width=stroke, stroke_fill=(ink, 255))
                if jitter > 4:
                    glyph = glyph.rotate(rng.uniform(-jitter, jitter), resample=Image.BICUBIC)
                paper.alpha_composite(glyph.convert("RGBA"),
                                      (int(x - size // 2), int(y + rng.uniform(-jitter, jitter) * 0.8)))
                x += cw + rng.uniform(-jitter, jitter) * 0.3
            y += size * 1.25
    paper = paper.rotate(rng.uniform(-4, 4), resample=Image.BICUBIC, expand=True)
    frame.paste(paper, ((1280 - paper.width) // 2, 200 + rng.randint(-20, 20)), paper)
    d.rectangle((420, 560, 520, 720), fill=(220, 170, 150))  # thumbs holding the sheet
    d.rectangle((760, 560, 860, 720), fill=(220, 170, 150))
    frame = frame.filter(ImageFilter.GaussianBlur(blur))
    return frame


def note_crop(frame: Image.Image) -> Image.Image:
    """Centre 60% box of the frame: what webcam.captureNote() sends."""
    w, h = frame.size
    return frame.crop((int(w * 0.2), int(h * 0.2), int(w * 0.8), int(h * 0.8)))


def photo_frame(path: Path) -> Image.Image:
    """A real 1080p test photo as the game would capture it (1280x720)."""
    return Image.open(path).convert("RGB").resize((1280, 720), Image.LANCZOS)


def corrupt(text: str, seed: int = 0) -> str:
    """Change one alphanumeric character: the near-miss a bad OCR reading would be."""
    rng = random.Random(seed)
    idx = [i for i, c in enumerate(text) if c.isalnum()]
    if not idx:
        return text + "X"
    i = rng.choice(idx)
    c = text[i]
    pool = "0123456789" if c.isdigit() else ("ABCDEFGHJKLMNPQRTUVWXY" if c.isupper() else "abcdefghkmnprstuvwxyz")
    rep = rng.choice([p for p in pool if p != c])
    return text[:i] + rep + text[i + 1:]


# ------------------------------------------------------------------------------------------- hold-box scenes
# A webcam frame with the note held up INSIDE the game's "hold it here" frame (layout.js HOLD_BOX), with the
# backgrounds that break a paper detector: a warm wall, a white wall (paper merges with it), a dark room.
HOLD_BOX = {"x": 0.2, "y": 0.22, "w": 0.6, "h": 0.72}


def hold_box_px(w: int = 1280, h: int = 720) -> dict:
    return {"x": HOLD_BOX["x"] * w, "y": HOLD_BOX["y"] * h, "w": HOLD_BOX["w"] * w, "h": HOLD_BOX["h"] * h}


def make_scene(text: str, style: str = "big", seed: int = 0, bg: str = "warm", paper_frac: float = 0.3,
               dx: float = 0.0, dy: float = 0.05, spiral: bool = False) -> Image.Image:
    """1280x720 frame; the sheet (3:2) covers about paper_frac of the frame, centred in the box (+dx, dy offsets
    as fractions of the frame)."""
    rng = random.Random(seed)
    fname, size, stroke, jitter, blur, ink = STYLES[style]
    W, H = 1280, 720
    frame = Image.new("RGB", (W, H))
    d = ImageDraw.Draw(frame)
    for y in range(H):
        if bg == "white":
            c = (236 - y // 40, 236 - y // 40, 232 - y // 40)
        elif bg == "dark":
            c = (48 - y // 30, 44 - y // 30, 40 - y // 30)
        else:  # warm
            v = 205 - y // 12
            c = (v + 22, v, v - 18)
        d.line([(0, y), (W, y)], fill=c)
    d.rectangle((60, 60, 230, 170), fill=(200, 200, 196))  # a light switch panel / shelf on the wall
    d.ellipse((520, 60, 760, 360), fill=(62, 46, 38))  # a head behind the paper
    pw = int((paper_frac * W * H * 1.5) ** 0.5)
    ph = int(pw / 1.5)
    paper = Image.new("RGBA", (pw, ph), (238, 238, 242, 255))
    pd = ImageDraw.Draw(paper)
    scale = pw / 600.0  # STYLES sizes are for a 600 px wide sheet (make_frame)
    size = max(10, int(size * scale))
    font = _font(fname, size)
    if text:
        lines = _wrap(text, font, pw - 60 * scale)
        while len(lines) * size * 1.25 > ph - 40 * scale and size > 12:
            size = int(size * 0.85)
            font = _font(fname, size)
            lines = _wrap(text, font, pw - 60 * scale)
        y = (ph - len(lines) * size * 1.25) / 2
        for line in lines:
            x = (pw - pd.textlength(line, font=font)) / 2
            for ch in line:
                cw = pd.textlength(ch, font=font)
                glyph = Image.new("LA", (int(cw + size), int(size * 1.6)), (0, 0))
                ImageDraw.Draw(glyph).text((size // 2, size // 8), ch, font=font, fill=(ink, 255),
                                           stroke_width=max(0, int(stroke * scale)), stroke_fill=(ink, 255))
                if jitter > 4:
                    glyph = glyph.rotate(rng.uniform(-jitter, jitter), resample=Image.BICUBIC)
                paper.alpha_composite(glyph.convert("RGBA"), (int(x - size // 2), int(y + rng.uniform(-jitter, jitter))))
                x += cw + rng.uniform(-jitter, jitter) * 0.3
            y += size * 1.25
    if spiral:
        for i in range(14, pw - 14, max(12, pw // 22)):
            pd.ellipse((i, 4, i + 8, 18), outline=(30, 30, 30), width=2)
    paper = paper.rotate(rng.uniform(-4, 4), resample=Image.BICUBIC, expand=True)
    bx = hold_box_px(W, H)
    cx = bx["x"] + bx["w"] / 2 + dx * W
    cy = bx["y"] + bx["h"] / 2 + dy * H
    frame.paste(paper, (int(cx - paper.width / 2), int(cy - paper.height / 2)), paper)
    hy = int(cy + ph / 2 - 40)
    d.rectangle((int(cx - pw / 2 - 40), hy, int(cx - pw / 2 + 50), min(H, hy + 160)), fill=(220, 170, 150))
    d.rectangle((int(cx + pw / 2 - 50), hy, int(cx + pw / 2 + 40), min(H, hy + 160)), fill=(220, 170, 150))
    return frame.filter(ImageFilter.GaussianBlur(blur))


def framed_photo(path: Path) -> Image.Image:
    """A real 1080p test photo, re-framed (1280x720 window) so the note sits inside the hold-it-here box, as a
    player following the on-screen frame would hold it."""
    return Image.open(path).convert("RGB").crop((400, 360, 1680, 1080))
