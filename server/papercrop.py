"""Paper / text-region crop for /api/note (pure Pillow, no numpy).

Why: MiniCPM-OCR is trained on cropped regions. Measured (docs/MODEL_HARNESS.md): the same handwriting at the game's
degrade 0.8 reads with CER 0.127 from a tight crop and 0.955 from the whole "hold it here" box (the model invents scene
text). So the backend never OCRs the whole frame: it finds the note INSIDE the box and crops to it.

Method (all on small thumbnails, ~0.1 s per frame on one core):
  1. region = the hold-it-here box + a small margin.
  2. ink = thin dark strokes on a brighter local background: black-hat (grey closing minus grey) at 480 px width, two scales
     (thin pen and thick marker), thresholded relative to the strongest strokes; only where the local background is bright (paper).
  3. paper = bright, low-saturation pixels (closed, so the writing does not punch holes); the connected component
     holding most ink is the sheet. "Distinct" when it does not fill the whole region (a white wall behind merges).
  4. text block = the densest cluster of ink (dilated strokes, largest component plus near neighbours).
  5. crop = text block + margin (inside the region); else the sheet; else the box. pipeline.read_note_v5 re-reads
     the box when the crop's reading is rejected (a crop can cut faint handwriting).
  6. too_small: a distinct sheet under MIN_PAPER_FRAC of the frame, or (no distinct sheet) a text block under
     MIN_TEXT_FRAC of the frame. Calibration: server/CALIBRATION.md.
"""
from __future__ import annotations

import math
import os
from collections import deque

from PIL import Image, ImageChops, ImageFilter

MIN_PAPER_FRAC = float(os.environ.get("MIN_PAPER_FRAC", "0.05"))
MIN_TEXT_FRAC = float(os.environ.get("MIN_TEXT_FRAC", "0.012"))
WORK_W = 480   # ink detection width (strokes of a marker note survive; thin pen at arm's length mostly does)
PAPER_W = 120  # paper mask width


def _data(im):
    """Pixel values as a flat sequence (getdata is deprecated in Pillow 12+)."""
    f = getattr(im, "get_flattened_data", None)
    return f() if f else im.getdata()


# The game's "hold it here" box as fractions of the frame (game/js layout.js HOLD_BOX). Used when the client sends
# no box or a bad one, so the fallback is the same box the player sees.
HOLD_BOX = {"x": 0.2, "y": 0.22, "w": 0.6, "h": 0.72}


def _hold_px(w, h):
    return (int(HOLD_BOX["x"] * w), int(HOLD_BOX["y"] * h),
            int((HOLD_BOX["x"] + HOLD_BOX["w"]) * w), min(h, int((HOLD_BOX["y"] + HOLD_BOX["h"]) * h)))


def clamp_box(box, w, h):
    """box {x,y,w,h} in pixels (or fractions <= 1) -> (x0, y0, x1, y1) clamped to the image; bad box -> HOLD_BOX."""
    try:
        x, y, bw, bh = (float(box[k]) for k in ("x", "y", "w", "h"))
        if not all(math.isfinite(v) for v in (x, y, bw, bh)):   # NaN/inf would crash int() below
            raise ValueError("non-finite box")
        if max(x, y, bw, bh) <= 1.0:  # fractions (HOLD_BOX)
            x, y, bw, bh = x * w, y * h, bw * w, bh * h
    except (TypeError, KeyError, ValueError):
        return _hold_px(w, h)
    x0, y0 = max(0, int(x)), max(0, int(y))
    x1, y1 = min(w, int(x + bw)), min(h, int(y + bh))
    if x1 - x0 < 16 or y1 - y0 < 16:
        return _hold_px(w, h)
    return x0, y0, x1, y1


def _components(mask, w, h):
    """4-connected components of a 0/1 list -> [(count, x0, y0, x1, y1, pixels)] (pixels as flat indices)."""
    seen = bytearray(w * h)
    out = []
    for i in range(w * h):
        if not mask[i] or seen[i]:
            continue
        q = deque([i])
        seen[i] = 1
        pix = []
        x0, y0, x1, y1 = w, h, -1, -1
        while q:
            j = q.popleft()
            pix.append(j)
            x, y = j % w, j // w
            x0, x1, y0, y1 = min(x0, x), max(x1, x), min(y0, y), max(y1, y)
            for k in (j - 1 if x > 0 else -1, j + 1 if x < w - 1 else -1, j - w, j + w):
                if 0 <= k < w * h and mask[k] and not seen[k]:
                    seen[k] = 1
                    q.append(k)
        out.append((len(pix), x0, y0, x1, y1, pix))
    out.sort(key=lambda c: -c[0])
    return out


def _otsu(values):
    hist = [0] * 256
    for v in values:
        hist[v] += 1
    total = len(values)
    s_all = sum(i * c for i, c in enumerate(hist))
    w_b = s_b = 0
    best, thr = -1.0, 128
    for t in range(256):
        w_b += hist[t]
        if w_b == 0 or w_b == total:
            continue
        s_b += t * hist[t]
        m_b = s_b / w_b
        m_f = (s_all - s_b) / (total - w_b)
        between = w_b * (total - w_b) * (m_b - m_f) ** 2
        if between > best:
            best, thr = between, t
    return thr


def ink_mask(grey: Image.Image):
    """Dark strokes on a brighter background, two scales: thin pen (k=7 at WORK_W) and thick marker (k=13 at half
    size, i.e. strokes up to ~26 px at WORK_W). Wide dark things (a head, hands, a dark room) are not strokes."""
    fine, thr = _blackhat(grey, 7)
    half = grey.resize((max(8, grey.width // 2), max(8, grey.height // 2)), Image.BILINEAR)
    coarse, _ = _blackhat(half, 13)
    cm = Image.new("L", half.size)
    cm.putdata([255 if v else 0 for v in coarse])
    cm = cm.resize(grey.size, Image.NEAREST)
    return [1 if (a or b) else 0 for a, b in zip(fine, _data(cm))], thr


def _blackhat(grey: Image.Image, k: int):
    closing = grey.filter(ImageFilter.MaxFilter(k)).filter(ImageFilter.MinFilter(k))
    bh = ImageChops.subtract(closing, grey)
    vals = list(_data(bh))
    bg = list(_data(closing))
    top = sorted(vals)[int(len(vals) * 0.995)]
    thr = max(28, int(top * 0.35))
    bg_thr = max(90, _otsu(bg) - 10)
    return [1 if v >= thr and b >= bg_thr else 0 for v, b in zip(vals, bg)], bg_thr


def drop_lines(ink, w, h):
    """Remove stroke components that are long straight lines, not writing: sheet edges, door frames, fence bars,
    ruled lines, the spiral binding row. Writing is short blobs."""
    out = bytearray(ink)
    comps = _components(ink, w, h)

    def in_a_row(x0, y0, x1, y1):
        # A handwritten "1" is a tall thin stroke too (dropping it reads "158" as "58"). One with a glyph of
        # about its height beside it (overlapping rows, within one stroke height) is writing, not a frame bar.
        bh = y1 - y0 + 1
        for c in comps:
            cw, ch = c[3] - c[1] + 1, c[4] - c[2] + 1
            if c[1] == x0 and c[2] == y0 or c[0] < 3 or ch < 0.5 * bh or ch > 1.6 * bh or cw > 3 * bh:
                continue
            overlap = min(y1, c[4]) - max(y0, c[2])
            gap = max(c[1] - x1, x0 - c[3])
            if overlap >= 0.5 * bh and gap <= 1.0 * bh:
                return True
        return False

    for cnt, x0, y0, x1, y1, pix in comps:
        bw, bh = x1 - x0 + 1, y1 - y0 + 1
        vertical = bh > 0.2 * h and bw * 5 < bh and not (bh < 0.6 * h and in_a_row(x0, y0, x1, y1))
        horizontal = bw > 0.3 * w and bh * 12 < bw
        if vertical or horizontal or cnt < 3:
            for j in pix:
                out[j] = 0
    # spiral binding: a long row of identical, evenly spaced loops (letters vary in size and spacing). The sheet may
    # be tilted, so rows are chained neighbour to neighbour, not by one y.
    small = [c for c in comps if 3 <= c[4] - c[2] + 1 <= 0.12 * h and c[0] >= 3 and c[3] - c[1] + 1 <= 0.08 * w]
    small.sort(key=lambda c: c[1])
    chains = []
    for c in small:
        yc, hc = (c[2] + c[4]) / 2, c[4] - c[2] + 1
        best = None
        for ch in chains:
            last = ch[-1]
            gap = c[1] - last[3]
            if 0 <= gap <= 4 * (last[3] - last[1] + 1) + 6 and abs((last[2] + last[4]) / 2 - yc) <= max(4, 0.5 * hc):
                best = ch
                break
        if best is not None:
            best.append(c)
        else:
            chains.append([c])
    for row in chains:
        if len(row) < 8:
            continue
        ws = [c[3] - c[1] + 1 for c in row]
        hs = [c[4] - c[2] + 1 for c in row]
        gaps = [row[k + 1][1] - row[k][1] for k in range(len(row) - 1)]
        if _cv(ws) < 0.3 and _cv(hs) < 0.3 and _cv(gaps) < 0.35 and row[-1][3] - row[0][1] > 0.2 * w:
            for c in row:
                for j in c[5]:
                    out[j] = 0
    return list(out)


def _cv(xs):
    m = sum(xs) / len(xs)
    return (sum((x - m) ** 2 for x in xs) / len(xs)) ** 0.5 / m if m else 9.0


def find_note(img: Image.Image, box) -> dict:
    """-> {crop: (x0,y0,x1,y1), method: 'text'|'paper'|'box', paper_frac, text_frac, too_small, distinct}"""
    W, H = img.size
    bx0, by0, bx1, by1 = clamp_box(box, W, H)
    mx, my = int((bx1 - bx0) * 0.04), int((by1 - by0) * 0.04)
    rx0, ry0, rx1, ry1 = max(0, bx0 - mx), max(0, by0 - my), min(W, bx1 + mx), min(H, by1 + my)
    region = img.crop((rx0, ry0, rx1, ry1)).convert("RGB")
    rw, rh = region.size
    frame_area = float(W * H)
    res = {"crop": (bx0, by0, bx1, by1), "method": "box", "paper_frac": round((bx1 - bx0) * (by1 - by0) / frame_area, 3),
           "text_frac": 0.0, "too_small": False, "distinct": False, "small_sheet": False}

    # ---- ink at WORK_W
    s = WORK_W / rw
    ww, wh = WORK_W, max(8, int(rh * s))
    grey = region.convert("L").resize((ww, wh), Image.BILINEAR)
    ink, _ = ink_mask(grey)

    # ---- paper at PAPER_W (bright + low saturation, closed)
    ps = PAPER_W / rw
    pw, ph = PAPER_W, max(8, int(rh * ps))
    hsv = region.resize((pw, ph), Image.BILINEAR).convert("HSV")
    _, sat, val = hsv.split()
    v_list = list(_data(val))
    v_thr = max(100, _otsu(v_list))
    s_list = list(_data(sat))
    bright_s = sorted(sv for sv, vv in zip(s_list, v_list) if vv >= v_thr) or [0]
    s_thr = max(45, min(110, bright_s[len(bright_s) // 2] + 25))
    pm = Image.new("L", (pw, ph))
    pm.putdata([255 if vv >= v_thr and sv <= s_thr else 0 for vv, sv in zip(v_list, s_list)])
    pm = pm.filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.MinFilter(3))
    paper = [1 if p else 0 for p in _data(pm)]

    # ink pixels -> paper grid, to pick the sheet that holds the writing
    ink_at_paper = [0] * (pw * ph)
    for i, v in enumerate(ink):
        if v:
            x, y = i % ww, i // ww
            px, py = min(pw - 1, int(x * pw / ww)), min(ph - 1, int(y * ph / wh))
            ink_at_paper[py * pw + px] += 1
    comps = _components(paper, pw, ph)
    sheet = None
    best_ink = 0
    for c in comps[:8]:
        if c[0] < 0.02 * pw * ph:
            break
        n_ink = sum(ink_at_paper[j] for j in c[5])
        if n_ink > best_ink:
            sheet, best_ink = c, n_ink
    if sheet is None and comps and comps[0][0] >= 0.05 * pw * ph:
        sheet = comps[0]
    sheet_box = None
    if sheet:
        cnt, x0, y0, x1, y1, _ = sheet
        fill = cnt / float((x1 - x0 + 1) * (y1 - y0 + 1))
        covers = cnt / float(pw * ph)
        touches = (x0 <= 1) + (y0 <= 1) + (x1 >= pw - 2) + (y1 >= ph - 2)
        distinct = covers < 0.85 and not (touches >= 3 and covers > 0.6) and fill > 0.45
        sheet_box = (rx0 + x0 / ps, ry0 + y0 / ps, rx0 + (x1 + 1) / ps, ry0 + (y1 + 1) / ps)
        if distinct:
            res["distinct"] = True
            res["paper_frac"] = round(cnt / (ps * ps) / frame_area, 3)

    # ---- text block: dilate the ink into words/lines, take the biggest block and its neighbours
    allowed = None
    if res["distinct"]:
        sx0, sy0, sx1, sy1 = sheet_box
        allowed = ((sx0 - rx0) * s, (sy0 - ry0) * s, (sx1 - rx0) * s, (sy1 - ry0) * s)
    ink = drop_lines(ink, ww, wh)
    dw, dh = max(8, ww // 3), max(8, wh // 3)
    small = Image.new("L", (ww, wh))
    small.putdata([255 if v else 0 for v in ink])
    small = small.filter(ImageFilter.MaxFilter(3)).resize((dw, dh), Image.BOX)
    small = small.point(lambda p: 255 if p >= 40 else 0).filter(ImageFilter.MaxFilter(3))
    dm = [1 if p else 0 for p in _data(small)]
    blocks = []
    for c in _components(dm, dw, dh):
        cnt, x0, y0, x1, y1, _ = c
        # back to work coords
        b = (x0 * ww / dw, y0 * wh / dh, (x1 + 1) * ww / dw, (y1 + 1) * wh / dh)
        if allowed:
            cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
            if not (allowed[0] <= cx <= allowed[2] and allowed[1] <= cy <= allowed[3]):
                continue
        hgt, wid = b[3] - b[1], b[2] - b[0]
        if wid < 6 or hgt < 3:
            continue
        if hgt > 0.8 * wh and wid < 0.08 * ww:  # long vertical bars (door frames, fences)
            continue
        if wid > 18 * hgt:  # a row of dots (spiral binding, a ruled line broken into bits)
            continue
        # the player holds the note inside the frame: blocks near its centre count more (hair, shelves at the edge)
        cx, cy = (b[0] + b[2]) / 2 / ww - 0.5, (b[1] + b[3]) / 2 / wh - 0.5
        central = max(0.25, 1.0 - 1.3 * (cx * cx + cy * cy) ** 0.5)
        blocks.append((cnt * central, b))
    if blocks:
        blocks.sort(key=lambda x: -x[0])
        cnt0, b0 = blocks[0]
        x0, y0, x1, y1 = b0
        line_h = max(6.0, y1 - y0)
        changed = True
        used = {0}
        while changed:  # grow: neighbouring words / lines of the same note
            changed = False
            for i, (cnt, b) in enumerate(blocks):
                if i in used or cnt < 0.06 * cnt0 or (b[3] - b[1]) < 0.35 * line_h:
                    continue
                gap_x = max(0.0, max(b[0] - x1, x0 - b[2]))
                gap_y = max(0.0, max(b[1] - y1, y0 - b[3]))
                if (gap_y <= 1.0 * line_h and gap_x <= 0.12 * ww) or (gap_y <= 0.3 * line_h and gap_x <= 0.2 * ww):
                    x0, y0, x1, y1 = min(x0, b[0]), min(y0, b[1]), max(x1, b[2]), max(y1, b[3])
                    used.add(i)
                    changed = True
        tw, th = x1 - x0, y1 - y0
        pad = max(0.25 * min(th, 60), 0.03 * ww)
        tx0, ty0 = rx0 + max(0, x0 - pad) / s, ry0 + max(0, y0 - pad) / s
        tx1, ty1 = rx0 + min(ww, x1 + pad) / s, ry0 + min(wh, y1 + pad) / s
        res["text_frac"] = round((tw / s) * (th / s) / frame_area, 4)
        res["crop"] = (int(tx0), int(ty0), int(tx1), int(ty1))
        res["method"] = "text"
    elif res["distinct"]:
        res["crop"] = tuple(int(v) for v in sheet_box)
        res["method"] = "paper"
    # too small: the paper (or, with no distinct sheet, the writing) is a speck in the frame
    if res["distinct"]:
        res["too_small"] = res["paper_frac"] < MIN_PAPER_FRAC
        # A phone screen (dark mode, bezel, glare) can be found as a 2% "sheet" while the writing on it measures
        # 12% of the frame. A text block that big is read, not skipped; a failed read of it still coaches "closer"
        # (pipeline, small_sheet).
        if res["too_small"] and res["method"] == "text" and res["text_frac"] >= MIN_PAPER_FRAC:
            res["too_small"] = False
            res["small_sheet"] = True
    elif res["method"] == "text":
        res["too_small"] = res["text_frac"] < MIN_TEXT_FRAC
    x0, y0, x1, y1 = res["crop"]
    res["crop"] = (max(0, min(x0, W - 8)), max(0, min(y0, H - 8)), min(W, max(x1, x0 + 8)), min(H, max(y1, y0 + 8)))
    return res
