"""Hand-style sketches of REAL car-park / plant / lift symbols (synthetic, rendered in memory).
Strokes are polylines in a unit square (y down). A stroke given as ("F", pts) is filled (shaded in)."""
from __future__ import annotations

import math
import random
import zlib

from PIL import Image, ImageDraw, ImageFilter

from sketch import _wobble, _ellipse, _rect, icon_strokes as base_strokes

FLAME = [(0.50, 0.08), (0.66, 0.32), (0.76, 0.55), (0.72, 0.76), (0.58, 0.90), (0.42, 0.90),
         (0.28, 0.76), (0.25, 0.55), (0.34, 0.40), (0.40, 0.52), (0.44, 0.30), (0.50, 0.08)]
FLAME_IN = [(0.50, 0.50), (0.60, 0.68), (0.56, 0.84), (0.44, 0.84), (0.42, 0.70), (0.50, 0.50)]


def _tf(pts, s=1.0, ox=0.0, oy=0.0, rot=0.0, cx=0.5, cy=0.5):
    c, si = math.cos(math.radians(rot)), math.sin(math.radians(rot))
    out = []
    for x, y in pts:
        x, y = x - cx, y - cy
        x, y = x * c - y * si, x * si + y * c
        out.append((cx + x * s + ox, cy + y * s + oy))
    return out


def _circle(cx, cy, r, rng=None):
    return _ellipse(cx, cy, r, r, rng=rng)


def _diamond():
    return [(0.5, 0.04), (0.96, 0.5), (0.5, 0.96), (0.04, 0.5), (0.5, 0.04)]


def _hatch(poly_x0, poly_x1, y_top, y_bot, rng, n=6):
    """Zigzag shading inside a vertical band: how people 'fill in' with a pen."""
    pts = []
    for i in range(n + 1):
        x = poly_x0 + (poly_x1 - poly_x0) * i / n
        pts.append((x, y_top if i % 2 == 0 else y_bot))
    return pts


def real_strokes(name, rng):
    S = []
    if name == "triangle":   # EN 81 landing-door unlocking triangle
        r = rng.uniform(0.14, 0.22)
        tri = [(0.5, 0.5 - r), (0.5 + r * 0.95, 0.5 + r * 0.6), (0.5 - r * 0.95, 0.5 + r * 0.6), (0.5, 0.5 - r)]
        if rng.random() < 0.5:
            S.append(("F", tri))
        else:
            S.append(tri)
        if rng.random() < 0.8:
            S.append(_circle(0.5, 0.52, rng.uniform(0.30, 0.38), rng))
    elif name in ("apart", "together"):   # lift door open <|> / door close >|<
        mode = rng.choice(["fill", "outline", "arrow"])
        two = rng.random() < 0.5
        xs = [0.46, 0.54] if two else [0.5]
        for x in xs:
            S.append([(x, 0.22), (x, 0.78)])
        for side in (-1, 1):
            inner, outer = 0.5 + side * (0.10 if two else 0.07), 0.5 + side * 0.40
            if name == "apart":
                tip, base = outer, inner
            else:
                tip, base = inner, outer
            if mode == "arrow":
                S.append([(base, 0.5), (tip, 0.5)])
                d = -0.10 if tip > base else 0.10
                S.append([(tip + d, 0.40), (tip, 0.5), (tip + d, 0.60)])
            else:
                tri = [(base, 0.34), (tip, 0.5), (base, 0.66), (base, 0.34)]
                S.append(("F", tri) if mode == "fill" else tri)
    elif name == "bell":   # EN 81-28 yellow "alarm registered" bell
        S.append([(0.24, 0.72), (0.31, 0.62), (0.32, 0.42), (0.38, 0.29), (0.50, 0.24), (0.62, 0.29),
                  (0.68, 0.42), (0.69, 0.62), (0.76, 0.72), (0.24, 0.72)])
        S.append(_circle(0.5, 0.80, 0.05))
        S.append(_ellipse(0.5, 0.20, 0.04, 0.04))
        if rng.random() < 0.5:   # ringing marks
            S.append([(0.16, 0.40), (0.10, 0.34)]); S.append([(0.84, 0.40), (0.90, 0.34)])
    elif name == "head":   # EN 81-28 green "voice connection" pictogram: talking head
        if rng.random() < 0.6:
            S.append([(0.34, 0.86), (0.30, 0.58), (0.26, 0.38), (0.32, 0.22), (0.45, 0.15), (0.56, 0.20),
                      (0.58, 0.34), (0.64, 0.44), (0.58, 0.47), (0.60, 0.54), (0.56, 0.58), (0.56, 0.66),
                      (0.48, 0.68), (0.48, 0.86)])
            cx = 0.62
        else:
            S.append(_circle(0.36, 0.42, 0.18, rng)); S.append([(0.20, 0.86), (0.28, 0.64), (0.44, 0.64), (0.52, 0.86)])
            S.append([(0.40, 0.48), (0.46, 0.48)])
            cx = 0.56
        for r in (0.10, 0.18, 0.26):
            S.append(_ellipse(cx, 0.50, r, r, -40, 40, n=8))
    elif name == "wrench":   # out-of-service icon on lift displays
        P = []
        P.append(_ellipse(0.5, 0.26, 0.15, 0.15, -60, 240, n=24))
        P.append([(0.575, 0.13), (0.545, 0.24), (0.455, 0.24), (0.425, 0.13)])
        P.append([(0.45, 0.40), (0.45, 0.88), (0.50, 0.92), (0.55, 0.88), (0.55, 0.40)])
        rot = rng.choice([45, 45, -45, 30])
        S += [_tf(p, s=1.0, rot=rot) for p in P]
    elif name == "helmet":   # fire-service mode icon: firefighter's helmet
        S.append(_ellipse(0.5, 0.62, 0.30, 0.38, 180, 360, n=20))
        S.append([(0.08, 0.64), (0.20, 0.62), (0.80, 0.62), (0.90, 0.68), (0.96, 0.78)])
        S.append(_ellipse(0.5, 0.60, 0.12, 0.44, 200, 340, n=14))   # comb ridge
        S.append([(0.44, 0.40), (0.56, 0.40), (0.56, 0.50), (0.50, 0.55), (0.44, 0.50), (0.44, 0.40)])
    elif name == "hand":   # ISO 7010 F005 fire alarm call point
        S.append(_rect(0.08, 0.08, 0.92, 0.92))
        if rng.random() < 0.5:
            S.append(_rect(0.22, 0.20, 0.78, 0.76))
        S.append(_circle(0.5, 0.40, 0.05))
        for k in range(6):
            a = math.radians(-180 + k * 36)
            S.append([(0.5 + 0.10 * math.cos(a), 0.40 + 0.10 * math.sin(a)),
                      (0.5 + 0.17 * math.cos(a), 0.40 + 0.17 * math.sin(a))])
        S.append([(0.47, 0.84), (0.47, 0.50), (0.50, 0.47), (0.53, 0.50), (0.53, 0.62),
                  (0.62, 0.62), (0.66, 0.68), (0.66, 0.84)])   # pointing finger + fist
        S.append([(0.47, 0.66), (0.40, 0.66), (0.38, 0.74), (0.40, 0.84)])
    elif name == "door":   # green emergency door release (door + arrow)
        if rng.random() < 0.5:
            S.append(_rect(0.16, 0.12, 0.52, 0.90))
        else:
            S.append([(0.16, 0.12), (0.52, 0.20), (0.52, 0.82), (0.16, 0.90), (0.16, 0.12)])   # ajar
        S.append(_circle(0.44, 0.52, 0.025))
        S.append([(0.58, 0.52), (0.88, 0.52)]); S.append([(0.78, 0.42), (0.88, 0.52), (0.78, 0.62)])
    elif name == "wheelchair":   # refuge point / EVC
        S.append(_circle(0.42, 0.16, 0.07))
        S.append([(0.40, 0.26), (0.40, 0.54), (0.64, 0.54), (0.70, 0.78), (0.78, 0.78)])
        S.append([(0.40, 0.36), (0.58, 0.40)])
        S.append(_ellipse(0.44, 0.70, 0.20, 0.20, -60, 250, n=24))
        if rng.random() < 0.5:
            S.append(_rect(0.06, 0.04, 0.94, 0.96))
    elif name == "pump":   # ISO 14617 / P&ID pump
        S.append(_circle(0.5, 0.52, 0.30, rng))
        S.append([(0.5, 0.22), (0.92, 0.22)])
        S.append([(0.04, 0.52), (0.20, 0.52)])
        if rng.random() < 0.5:
            tri = [(0.36, 0.34), (0.70, 0.52), (0.36, 0.70), (0.36, 0.34)]
            S.append(("F", tri) if rng.random() < 0.5 else tri)
    elif name in ("hollow", "filled"):   # P&ID valve, open (hollow) / closed (filled)
        L = [(0.15, 0.30), (0.50, 0.50), (0.15, 0.70), (0.15, 0.30)]
        R = [(0.85, 0.30), (0.50, 0.50), (0.85, 0.70), (0.85, 0.30)]
        if name == "filled":
            if rng.random() < 0.5:
                S.append(("F", L)); S.append(("F", R))
            else:
                S.append(L); S.append(R)
                S.append(_hatch(0.18, 0.44, 0.36, 0.64, rng, n=7)); S.append(_hatch(0.56, 0.82, 0.36, 0.64, rng, n=7))
        else:
            S.append(L); S.append(R)
        S.append([(0.02, 0.50), (0.15, 0.50)]); S.append([(0.85, 0.50), (0.98, 0.50)])
        if rng.random() < 0.5:
            S.append([(0.50, 0.50), (0.50, 0.22)]); S.append([(0.40, 0.22), (0.60, 0.22)])
    elif name == "plug":   # ISO 7010 M021 disconnect before maintenance
        if rng.random() < 0.7:
            S.append(_circle(0.5, 0.5, 0.44, rng))
        S.append(_rect(0.20, 0.40, 0.40, 0.60))
        S.append([(0.40, 0.45), (0.50, 0.45)]); S.append([(0.40, 0.55), (0.50, 0.55)])
        S.append([(0.20, 0.50), (0.12, 0.54), (0.08, 0.62)])
        S.append(_rect(0.60, 0.36, 0.72, 0.64))
        S.append([(0.72, 0.50), (0.82, 0.50), (0.88, 0.58)])
    elif name in ("flame", "circle"):   # GHS02 flammable vs GHS03 oxidiser
        if rng.random() < 0.8:
            S.append(_diamond())
        if name == "flame":
            S.append(_tf(FLAME, s=0.48, oy=-0.04)); S.append(_tf(FLAME_IN, s=0.48, oy=-0.04))
            S.append([(0.32, 0.72), (0.68, 0.72)])
        else:
            S.append(_tf(FLAME, s=0.36, oy=-0.12))
            S.append(_circle(0.5, 0.62, 0.12))
            S.append([(0.32, 0.76), (0.68, 0.76)])
    # ---------- distractors ----------
    elif name == "warn":   # generic warning triangle with !
        S.append([(0.5, 0.10), (0.92, 0.86), (0.08, 0.86), (0.5, 0.10)])
        S.append([(0.5, 0.34), (0.5, 0.64)]); S.append(_circle(0.5, 0.75, 0.025))
    elif name == "ring":
        S.append(_circle(0.5, 0.5, 0.34, rng))
    elif name == "tick":
        S.append([(0.15, 0.55), (0.40, 0.80), (0.88, 0.18)])
    elif name == "cloud":
        S.append([(0.15, 0.70)] + _ellipse(0.28, 0.58, 0.14, 0.13, 110, 260, n=8) + _ellipse(0.50, 0.42, 0.20, 0.18, 190, 350, n=10)
                 + _ellipse(0.74, 0.58, 0.14, 0.13, 270, 430, n=8) + [(0.85, 0.70), (0.15, 0.70)])
    else:
        S = base_strokes(name, rng)
    return S


# style -> (wobble amp, line px, blur, drawing frac of paper height, ink grey)
STYLES = {"marker": (0.004, 9, 0.7, 0.78, 25), "sloppy": (0.009, 6, 1.4, 0.62, 60), "biro": (0.005, 4, 0.6, 0.70, 45)}


def make_frame(name, style="marker", seed=0):
    rng = random.Random(zlib.crc32(f"{name}|{style}|{seed}".encode()))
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
    side = ph * frac * rng.uniform(0.9, 1.05)
    ox, oy = (pw - side) / 2 + rng.uniform(-30, 30), (ph - side) / 2 + rng.uniform(-10, 10)
    sx = side * rng.uniform(0.9, 1.15)
    rot = math.radians(rng.uniform(-8, 8))
    col = (ink, ink, ink + 5, 255)
    for st in real_strokes(name, rng):
        fill = isinstance(st, tuple) and st[0] == "F"
        if fill:
            st = st[1]
        st = _wobble(list(st), rng, amp)
        pts = []
        for x, y in st:
            x, y = x - 0.5, y - 0.5
            x, y = x * math.cos(rot) - y * math.sin(rot), x * math.sin(rot) + y * math.cos(rot)
            pts.append((ox + (x + 0.5) * sx, oy + (y + 0.5) * side))
        if fill:
            pd.polygon(pts, fill=col)
        pd.line(pts, fill=col, width=lw, joint="curve")
    paper = paper.rotate(rng.uniform(-4, 4), resample=Image.BICUBIC, expand=True)
    frame.paste(paper, ((1280 - paper.width) // 2, 200 + rng.randint(-20, 20)), paper)
    d.rectangle((420, 560, 520, 720), fill=(220, 170, 150))
    d.rectangle((760, 560, 860, 720), fill=(220, 170, 150))
    return frame.filter(ImageFilter.GaussianBlur(blur))


def note_crop(frame):
    w, h = frame.size
    return frame.crop((int(w * 0.2), int(h * 0.2), int(w * 0.8), int(h * 0.8)))


SYMBOLS = ["triangle", "wrench", "helmet", "apart", "together", "bell", "head", "hand", "door", "wheelchair",
           "pump", "hollow", "filled", "plug", "flame", "circle"]
DISTRACT = ["warn", "ring", "smiley", "scribble", "house", "tick", "cloud"]
VARIANTS = [("marker", s) for s in range(4)] + [("sloppy", s) for s in range(3)] + [("biro", s) for s in range(3)]
