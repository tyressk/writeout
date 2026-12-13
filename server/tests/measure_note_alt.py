"""Probe for pipeline.note_alt ("misread or miswritten?"): needs OCR on :18490 and Jev on :18499.

    .venv/bin/python server/tests/measure_note_alt.py [--quick]     (Windows: .venv/Scripts/python.exe)

Synthetic notes are drawn in memory (PIL: handwriting-like fonts, slant, rotation, blur, noise, low resolution like the
game's paper crops) and go through pipeline.degrade like a real read. Nothing is written to disk.
  (a) notes that SHOW the real code; the misread is simulated: Jev(photo, one-off text) = the reading's score,
      Jev(photo, real code text) = the alt score note_alt would get
  (b) notes that SHOW a one-off code (the player wrote it wrong): Jev(photo, real code text) = the alt score
Also: the OCR reading of every note, and the alt score on the notes whose OCR reading really came back one off.
Prints the score distributions as JSON (turn.ALT_MISREAD / ALT_MISWRITTEN are picked from them).

Results (6 fonts x 3 crop qualities; alt = Jev of the photo vs the reading with the real code put in):
  (a) panel, photo shows H7K-4MR, reading one off: alt 0.28-0.88 (p10 0.43, p50 0.72; 43/54 >= 0.5, 52/54 >= 0.3)
      the one-off reading itself scored <= 0.0005 in 52/54 (max 0.07)
  (a) door, photo shows the number: alt 0.008-0.84 (p10 0.19, p50 0.68; 52/54 >= 0.1)
  (b) panel, photo shows a one-off code: alt <= 0.0047 in 141/144; the 3 others (0.29-0.73) are MV Boli "H1K-4MR",
      whose 1 is drawn like a 7: the OCR read those as H7K-4MR too
  (b) door, photo shows a one-off number: alt < 0.0001 in 54/54
  alt with only the code ("H7K-4MR") on a longer note ("OPEN H7K-4MR"): <= 0.014: the whole reading is needed
  natural OCR misreads of true notes: 1 one-off ("OPEN HYK-4MR"), alt 0.675
  Jev call: p50 202 ms, p90 303 ms, max 490 ms (the only extra cost, and only on a one-off reading)
With --harsh (adds 220 px crops, blur 2.0, noise 18; 6 fonts x 4 qualities = 408 notes):
  (a) panel alt min 0.0148 (72; harsh 0.0148-0.78), door min 0.0003 (a harsh "OPEN 905" read as 305)
  (b) panel alt <= 0.005 in 175/192, <= 0.002 in 159/192, <= 0.001 in 151/192; door <= 0.002 in 72/72
  natural OCR misreads (all harsh): 7, alt 0.0003-0.61; Jev call p50 186 ms, p90 248 ms, max 647 ms
Bars (agent6/turn.py): misread panel >= 0.3, door >= 0.1; miswritten panel <= 0.002, door <= 0.002.
A right note can still score under a miswritten bar, so CODE-ONE-OFF / DOOR-ONE-OFF say back what he typed.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import random
import statistics
import sys
import time
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import pipeline as PL  # noqa: E402

WIN = Path("C:/Windows/Fonts" if sys.platform == "win32" else "/mnt/c/Windows/Fonts")   # native Windows or WSL
FONTS = ["Inkfree.ttf", "segoepr.ttf", "comic.ttf", "BRADHITC.TTF", "LHANDW.TTF", "mvboli.ttf"]
# (crop width px, blur, noise sigma, slant)
AUGS = {"clean": (620, 0.5, 4, 0.0), "soft": (420, 1.0, 8, 0.12), "rough": (300, 1.5, 14, 0.25)}
HARSH = {"harsh": (220, 2.0, 18, 0.25)}     # --harsh: a worse crop than the game's usual
TRUE_PANEL = ["H7K-4MR", "H7K 4MR", "OPEN H7K-4MR"]
OFF_PANEL = ["H7K-4MB", "H7K-4NR", "H7X-4MR", "H1K-4MR", "H7K-AMR", "N7K-4MR", "H7K-4MP", "OPEN H7K-4WR"]
TRUE_DOOR = ["734", "OPEN 905", "263"]
OFF_DOOR = ["735", "OPEN 935", "264"]


def font(name: str, size: int) -> ImageFont.FreeTypeFont:
    p = WIN / name
    return ImageFont.truetype(str(p), size) if p.exists() else PL.find_font("NotoSans-Regular.ttf", size)


def note(text: str, fname: str, aug: str, seed: int) -> Image.Image:
    """A paper crop as read_note_v5 cuts it (paper, a bit of wall and thumbs), in memory."""
    rng = random.Random(seed)
    w, blur, sigma, slant = AUGS[aug]
    W, H = 900, 600
    paper = Image.new("L", (W, H), 236)
    d = ImageDraw.Draw(paper)
    size = 150 if len(text) <= 8 else 110
    f = font(fname, size)
    while d.textlength(text, font=f) > W - 80 and size > 40:
        size = int(size * 0.9)
        f = font(fname, size)
    ink = rng.randint(20, 70)
    tw = d.textlength(text, font=f)
    d.text(((W - tw) / 2, (H - size * 1.3) / 2), text, font=f, fill=ink, stroke_width=rng.choice([0, 1, 2]),
           stroke_fill=ink)
    sl = slant * rng.uniform(0.5, 1.0) * rng.choice([-1, 1])
    paper = paper.transform(paper.size, Image.AFFINE, (1, sl, -sl * H / 2, 0, 1, 0), resample=Image.BICUBIC,
                            fillcolor=236)
    paper = paper.rotate(rng.uniform(-5, 5), resample=Image.BICUBIC, expand=True, fillcolor=150)
    frame = Image.new("L", (paper.width + 80, paper.height + 80), 150)
    frame.paste(paper, (40, 40))
    fd = ImageDraw.Draw(frame)
    fd.rectangle((30, frame.height - 120, 140, frame.height), fill=180)     # thumbs on the sheet
    fd.rectangle((frame.width - 140, frame.height - 120, frame.width - 30, frame.height), fill=180)
    s = w / frame.width
    img = frame.resize((w, max(1, round(frame.height * s))), Image.BILINEAR).filter(ImageFilter.GaussianBlur(blur))
    noise = Image.effect_noise(img.size, sigma)
    img = ImageChops.add(img, noise, scale=1.0, offset=-128)
    return img.convert("RGB")


def one_off(text: str, rng: random.Random) -> str:
    """A reading one character off the real code (the simulated misread)."""
    off = 5 if text.upper().startswith("OPEN ") else 0
    idx = [i for i in range(off, len(text)) if text[i].isalnum()]
    i = rng.choice(idx)
    c = text[i]
    pool = "0123456789" if c.isdigit() else "ABCDEFGJLMNPQTUVWXYZ"
    return text[:i] + rng.choice([p for p in pool if p != c]) + text[i + 1:]


def stats(xs: list[float]) -> dict:
    if not xs:
        return {"n": 0}
    xs = sorted(xs)
    q = lambda p: xs[min(len(xs) - 1, int(p * len(xs)))]  # noqa: E731
    bars = [0.5, 0.3, 0.2, 0.1, 0.05, 0.02, 0.01, 0.005, 0.004, 0.003, 0.002, 0.001, 0.0005, 0.0002]
    return {"n": len(xs), "min": round(xs[0], 4), "p10": round(q(0.1), 4), "p50": round(statistics.median(xs), 4),
            "p90": round(q(0.9), 4), "max": round(xs[-1], 4),
            ">=": {str(b): sum(x >= b for x in xs) for b in bars}}


async def main(quick: bool, harsh: bool = False, only_harsh: bool = False):
    fonts = FONTS[:3] if quick else FONTS
    if harsh or only_harsh:
        AUGS.update(HARSH)
    augs = list(HARSH) if only_harsh else list(AUGS)
    rng = random.Random(7)
    out = {k: [] for k in ("a_panel_alt", "a_panel_reading", "a_door_alt", "a_door_reading", "b_panel_alt",
                           "b_panel_reading", "b_door_alt", "b_door_reading", "a_codeonly_alt", "natural_alt")}
    rows, jev_ms = [], []
    seed = 0

    async def J(img, txt):
        t0 = time.perf_counter()
        s = await PL.jev(img, txt)
        jev_ms.append((time.perf_counter() - t0) * 1000)
        return s

    for fn in fonts:
        for aug in augs:
            for group, texts in (("a_panel", TRUE_PANEL), ("a_door", TRUE_DOOR), ("b_panel", OFF_PANEL),
                                 ("b_door", OFF_DOOR)):
                for txt in texts:
                    seed += 1
                    small = PL.degrade(note(txt, fn, aug, seed), 0.0)
                    if group.startswith("a_"):
                        wrong = one_off(txt, rng)
                        tgt = PL.alt_target(wrong)
                        alt_text = tgt["alt_text"] if tgt else txt
                        alt, rd = await J(small, alt_text), await J(small, wrong)
                        if group == "a_panel" and " " in txt and txt.startswith("OPEN"):
                            out["a_codeonly_alt"].append(await J(small, "H7K-4MR"))
                    else:
                        tgt = PL.alt_target(txt)
                        alt_text = tgt["alt_text"] if tgt else txt
                        alt, rd = await J(small, alt_text), await J(small, txt)
                        wrong = txt
                    out[f"{group}_alt"].append(alt)
                    out[f"{group}_reading"].append(rd)
                    read = PL.clean_ocr_text(await PL.ocr_raw(small))
                    nat = PL.alt_target(read)
                    nat_s = None
                    if nat and group.startswith("a_"):      # a real OCR misread of a true note
                        nat_s = await J(small, nat["alt_text"])
                        out["natural_alt"].append(nat_s)
                    rows.append({"font": fn, "aug": aug, "group": group, "written": txt, "reading_sim": wrong,
                                 "alt_text": alt_text, "alt": round(alt, 4), "reading_score": round(rd, 4),
                                 "ocr": read[:40], "ocr_alt": nat and nat["alt_text"],
                                 "ocr_alt_score": None if nat_s is None else round(nat_s, 4)})
                    print(json.dumps(rows[-1]), flush=True)
    rep = {k: stats(v) for k, v in out.items()}
    rep["jev_ms"] = {"p50": round(statistics.median(jev_ms)), "p90": round(sorted(jev_ms)[int(0.9 * len(jev_ms))]),
                     "max": round(max(jev_ms))}
    print("SUMMARY " + json.dumps(rep, indent=1))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--quick", action="store_true")
    ap.add_argument("--harsh", action="store_true", help="add the harsh crop (220 px, blur 2.0, noise 18)")
    ap.add_argument("--only-harsh", action="store_true")
    a = ap.parse_args()
    asyncio.run(main(a.quick, a.harsh, a.only_harsh))
