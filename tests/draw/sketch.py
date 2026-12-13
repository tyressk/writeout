"""Hand-drawn-looking pictogram sketches on paper in a fake webcam crop (synthetic, in memory)."""
from __future__ import annotations

import math
import random

from PIL import Image, ImageDraw, ImageFilter


def _wobble(pts, rng, amp):
    """Resample a polyline and push each point sideways a little: a shaky marker line."""
    out, dx, dy = [], rng.gauss(0, amp * 2), rng.gauss(0, amp * 2)
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        n = max(2, int(math.hypot(x1 - x0, y1 - y0) / 0.03))
        for i in range(n):
            t = i / n
            dx, dy = 0.8 * dx + rng.gauss(0, amp), 0.8 * dy + rng.gauss(0, amp)   # slow drift, not zigzag
            out.append((x0 + (x1 - x0) * t + dx, y0 + (y1 - y0) * t + dy))
    out.append((pts[-1][0] + dx, pts[-1][1] + dy))
    return out


def _ellipse(cx, cy, rx, ry, a0=0, a1=360, n=28, rng=None, gap=0.0):
    # hand-drawn circles often overshoot or leave a gap
    a1 = a1 + (rng.uniform(-25, 20) if rng and a1 - a0 == 360 else 0)
    return [(cx + rx * math.cos(math.radians(a0 + (a1 - a0) * i / n)),
             cy + ry * math.sin(math.radians(a0 + (a1 - a0) * i / n))) for i in range(n + 1)]


def _rect(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)]


def icon_strokes(name, rng):
    S = []
    if name == "bulb":
        S.append(_ellipse(0.5, 0.36, 0.24, 0.26, 140, 400, rng=None))   # glass, open at the bottom
        S.append([(0.38, 0.58), (0.40, 0.70)]); S.append([(0.62, 0.58), (0.60, 0.70)])
        S.append(_rect(0.40, 0.70, 0.60, 0.84))
        S.append([(0.40, 0.75), (0.60, 0.75)]); S.append([(0.40, 0.80), (0.60, 0.80)])
        S.append([(0.47, 0.84), (0.53, 0.84), (0.50, 0.90)])
    elif name == "fan":
        S.append(_ellipse(0.5, 0.5, 0.40, 0.40, rng=rng))
        S.append(_ellipse(0.5, 0.5, 0.06, 0.06, rng=rng))
        k = rng.choice([3, 4])
        for i in range(k):
            a = math.radians(i * 360 / k + rng.uniform(-10, 10))
            b = a + math.radians(45)
            S.append([(0.5 + 0.06 * math.cos(a), 0.5 + 0.06 * math.sin(a)),
                      (0.5 + 0.33 * math.cos(a), 0.5 + 0.33 * math.sin(a)),
                      (0.5 + 0.33 * math.cos(b), 0.5 + 0.33 * math.sin(b)),
                      (0.5 + 0.06 * math.cos(b), 0.5 + 0.06 * math.sin(b))])
    elif name == "drop":
        pts = [(0.5, 0.10)]
        for i in range(25):
            a = math.radians(-30 + 240 * i / 24)
            pts.append((0.5 + 0.26 * math.cos(a), 0.62 + 0.26 * math.sin(a)))
        pts.append((0.5, 0.10))
        S.append(pts)
    elif name == "lift":
        S.append(_rect(0.22, 0.10, 0.78, 0.90))
        S.append([(0.50, 0.18), (0.36, 0.44), (0.64, 0.44), (0.50, 0.18)])
        S.append([(0.36, 0.56), (0.64, 0.56), (0.50, 0.82), (0.36, 0.56)])
    elif name == "stairs":
        n = rng.choice([3, 4, 5])
        x, y, st = 0.12, 0.85, 0.72 / n
        pts = [(x, y)]
        for _ in range(n):
            y -= st; pts.append((x, y)); x += st; pts.append((x, y))
        S.append(pts)
        S.append([(0.12, 0.85), (pts[-1][0], 0.85)])
    elif name == "camera":
        S.append([(0.12, 0.30), (0.70, 0.30), (0.70, 0.58), (0.12, 0.58), (0.12, 0.30)])   # body
        S.append([(0.70, 0.36), (0.86, 0.30), (0.86, 0.58), (0.70, 0.52)])                   # lens hood
        S.append([(0.40, 0.58), (0.40, 0.80)]); S.append([(0.25, 0.80), (0.55, 0.80)])      # wall mount
    elif name == "flame":
        S.append([(0.50, 0.08), (0.66, 0.32), (0.76, 0.55), (0.72, 0.76), (0.58, 0.90), (0.42, 0.90),
                  (0.28, 0.76), (0.25, 0.55), (0.34, 0.40), (0.40, 0.52), (0.44, 0.30), (0.50, 0.08)])
        S.append([(0.50, 0.50), (0.60, 0.68), (0.56, 0.84), (0.44, 0.84), (0.42, 0.70), (0.50, 0.50)])
    elif name == "gate":
        S.append(_rect(0.12, 0.18, 0.88, 0.86))
        for i in range(1, 6):
            x = 0.12 + 0.76 * i / 6
            S.append([(x, 0.18), (x, 0.86)])
    elif name == "shutter":
        S.append([(0.10, 0.14), (0.90, 0.14)])
        S.append(_rect(0.16, 0.14, 0.84, 0.88))
        for i in range(1, 7):
            y = 0.14 + 0.74 * i / 7
            S.append([(0.16, y), (0.84, y)])
    elif name == "smiley":   # negative: not a legend icon
        S.append(_ellipse(0.5, 0.5, 0.36, 0.36, rng=rng))
        S.append(_ellipse(0.38, 0.40, 0.03, 0.04)); S.append(_ellipse(0.62, 0.40, 0.03, 0.04))
        S.append(_ellipse(0.5, 0.55, 0.18, 0.14, 20, 160))
    elif name == "scribble":
        pts = [(rng.uniform(0.2, 0.8), rng.uniform(0.2, 0.8)) for _ in range(12)]
        S.append(pts)
    elif name == "house":
        S.append(_rect(0.25, 0.45, 0.75, 0.88)); S.append([(0.18, 0.48), (0.5, 0.15), (0.82, 0.48)])
        S.append(_rect(0.44, 0.65, 0.56, 0.88))
    return S


# style -> (wobble amp in unit coords, line px, blur, drawing size frac of paper height, ink grey)
STYLES = {"marker": (0.004, 9, 0.7, 0.78, 25), "sloppy": (0.009, 6, 1.4, 0.62, 60)}


def make_frame(name, style="marker", seed=0):
    rng = random.Random(hash((name, style, seed)) & 0xFFFFFF)
    amp, lw, blur, frac, ink = STYLES[style]
    frame = Image.new("RGB", (1280, 720))
    d = ImageDraw.Draw(frame)
    for y in range(720):
        c = 200 - y // 12
        d.line([(0, y), (1280, y)], fill=(c + 20, c, c - 15))
    d.ellipse((520, 40, 760, 330), fill=(70, 50, 40))
    pw, ph = 600, 400
    paper = Image.new("RGBA", (pw, ph), (236, 236, 240, 255))
    pd = ImageDraw.Draw(paper)
    side = ph * frac
    ox, oy = (pw - side) / 2 + rng.uniform(-30, 30), (ph - side) / 2 + rng.uniform(-10, 10)
    sx = side * rng.uniform(0.9, 1.15)   # hand-drawn aspect drift
    rot = math.radians(rng.uniform(-8, 8))
    for st in icon_strokes(name, rng):
        st = _wobble(st, rng, amp)
        pts = []
        for x, y in st:
            x, y = x - 0.5, y - 0.5
            x, y = x * math.cos(rot) - y * math.sin(rot), x * math.sin(rot) + y * math.cos(rot)
            pts.append((ox + (x + 0.5) * sx, oy + (y + 0.5) * side))
        pd.line(pts, fill=(ink, ink, ink + 5, 255), width=lw, joint="curve")
    paper = paper.rotate(rng.uniform(-4, 4), resample=Image.BICUBIC, expand=True)
    frame.paste(paper, ((1280 - paper.width) // 2, 200 + rng.randint(-20, 20)), paper)
    d.rectangle((420, 560, 520, 720), fill=(220, 170, 150))
    d.rectangle((760, 560, 860, 720), fill=(220, 170, 150))
    return frame.filter(ImageFilter.GaussianBlur(blur))


def note_crop(frame):
    w, h = frame.size
    return frame.crop((int(w * 0.2), int(h * 0.2), int(w * 0.8), int(h * 0.8)))


def _fan2(rng):
    """A fan as people often draw it: curved petal blades round a hub, no ring."""
    S = [_ellipse(0.5, 0.5, 0.06, 0.06)]
    k = rng.choice([3, 4])
    for i in range(k):
        a = math.radians(i * 360 / k + rng.uniform(-10, 10))
        pts = []
        for j in range(15):
            t = j / 14
            r = 0.06 + 0.34 * math.sin(math.pi * t) ** 0.6 * (0.3 + 0.7 * t)
            ang = a + math.radians(70 * t)
            pts.append((0.5 + r * math.cos(ang), 0.5 + r * math.sin(ang)))
        S.append(pts)
    return S


_orig = icon_strokes


def icon_strokes(name, rng):  # noqa: F811
    if name == "fan2":
        return _fan2(rng)
    if name == "lift2":   # box with arrows instead of triangles
        return [_rect(0.25, 0.10, 0.75, 0.90), [(0.40, 0.45), (0.40, 0.18)], [(0.32, 0.28), (0.40, 0.18), (0.48, 0.28)],
                [(0.60, 0.55), (0.60, 0.82)], [(0.52, 0.72), (0.60, 0.82), (0.68, 0.72)]]
    return _orig(name, rng)
