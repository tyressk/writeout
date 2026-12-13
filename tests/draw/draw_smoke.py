"""Drawings smoke test (needs the real models): synthetic hand-drawn symbols (sketch_real.py, rendered in
memory, never saved) through the /api/note path: the OCR read + the 1B symbol check (symbols.check_image) +
symbols.drawing_kind. Plus a written note on the same paper (text must win). Text-only output.

  timeout 900 .venv/bin/python tests/draw/draw_smoke.py [--n 2]
"""
from __future__ import annotations

import argparse
import asyncio
import statistics
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parents[1] / "server"))

from PIL import ImageDraw, ImageFont  # noqa: E402

import pipeline  # noqa: E402
import symbols as S  # noqa: E402
from sketch_real import VARIANTS, make_frame  # noqa: E402

GAME = {"lobby": ["triangle", "wrench"], "stair": ["door", "hand", "wheelchair"]}
OTHERS = ["warn", "scribble", "smiley", "house"]


def written(text: str):
    f = make_frame("scribble", "marker", 99)
    d = ImageDraw.Draw(f)
    d.rectangle((390, 230, 890, 560), fill=(236, 236, 240))
    try:
        font = ImageFont.truetype("DejaVuSans-Bold.ttf", 110)
    except OSError:
        font = ImageFont.load_default()
    d.text((440, 320), text, fill=(25, 25, 30), font=font)
    return f


async def one(img, set_, why):
    t0 = time.perf_counter()
    read, sym = await asyncio.gather(pipeline.read_note_v5(img, None), S.check_image(img, None, set_, why))
    kind = S.drawing_kind(read, sym, why)
    return read, sym, kind, round((time.perf_counter() - t0) * 1000)


async def main(n: int) -> int:
    rows, bad = [], []
    for set_, syms in GAME.items():
        for name in syms + OTHERS:
            for style, seed in VARIANTS[:n]:
                why = "asked" if seed % 2 else "near"
                read, sym, kind, ms = await one(make_frame(name, style, seed), set_, why)
                want = name if name in syms else "none"
                got = sym["final"] if kind == "symbol" else "none"
                rows.append((set_, name, style, seed, why, repr(read.get("text", ""))[:24], sym["pick"], sym["verify"],
                             got, kind, (sym.get("seen") or "") + (" [agree]" if sym.get("agree") else ""), ms,
                             sym["ms"]["total"]))
                if name not in syms and kind == "symbol":
                    bad.append(f"false symbol: {name} -> {got}")
    for text in ("KEMI", "734", "HELP", "TRIANGLE", "WHAT IS IT", "DOOR", "OK"):   # written words under "asked" stay notes
        read, sym, kind, ms = await one(written(text), "lobby", "asked")
        rows.append(("lobby", f"text {text}", "-", 0, "asked", repr(read.get("text", ""))[:24], sym["pick"], sym["verify"],
                     sym["final"], kind, sym.get("seen"), ms, sym["ms"]["total"]))
        if kind is not None:
            bad.append(f"written {text} became a drawing ({kind})")
    print(f"{'set':6} {'drawn':10} {'style':7} {'why':6} {'ocr':24} {'pick':10} {'chk':4} {'final':10} {'kind':8} ms    seen")
    for r in rows:
        print(f"{r[0]:6} {r[1]:10} {r[2]:7} {r[4]:6} {r[5]:24} {str(r[6]):10} {str(r[7]):4} {r[8]:10} {str(r[9]):8} {r[11]:5} {r[10]}")
    game = [r for r in rows if r[1] in GAME[r[0]]]
    hit = sum(r[8] == r[1] for r in game)
    ms = [r[12] for r in rows]
    print(f"\ngame symbols right {hit}/{len(game)}; distractors kept out {sum(r[9] != 'symbol' for r in rows if r[1] in OTHERS)}"
          f"/{sum(r[1] in OTHERS for r in rows)}; symbol check p50 {statistics.median(ms):.0f} ms, max {max(ms)} ms")
    for b in bad:
        print("BAD", b)
    return 1 if bad else 0


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=2, help="variants per symbol")
    sys.exit(asyncio.run(main(ap.parse_args().n)))
