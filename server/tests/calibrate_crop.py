"""/api/note calibration: the frame-box crop vs the paper/text crop (papercrop.find_note).

Usage (servers up): python server/tests/calibrate_crop.py OUT.jsonl
For every sample x method (box | crop | v5 = the real read_note_v5: crop, box re-read on reject) x degrade level (0.8, 0.4): OCR -> clean -> CER vs the truth, Jev score of
the reading (accept = score >= JEV_THRESHOLD and not refusal/junk) and of a one-character-wrong text.
Samples: tests/photos re-framed so the note sits in the hold-it-here box (photo-framed), the same photos only
resized (photo-raw: the note is small and off-centre), tests/crops (whole image = note), and synthetic webcam
scenes (notegen.make_scene: warm / white / dark walls, 4 sizes, spiral binding). Prints the table for
CALIBRATION.md.
"""
from __future__ import annotations

import asyncio
import json
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from PIL import Image  # noqa: E402

import notegen as N  # noqa: E402
import papercrop  # noqa: E402
import pipeline as P  # noqa: E402

REAL = {"simple": "go back", "indirect": "don't trust the door with the flickering light, take the second one",
        "scribble": "Give him the money", "crossout": "Take the left path"}
TEXTS = ["KR-4X", "open the green door", "no sign. cage. bikes inside", "KX-4R KR-4X", "is the ramp safe?",
         "turn the lights on"]
SCENES = [("warm", 0.3, "big"), ("white", 0.3, "medium"), ("dark", 0.25, "pen"), ("warm", 0.15, "big"),
          ("white", 0.2, "messy")]
LEVELS = [0.8, 0.4]


def cer(a: str, b: str) -> float:
    a, b = " ".join(a.lower().split()), " ".join(b.lower().split())
    if not b:
        return 0.0 if not a else 1.0
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return min(1.0, prev[-1] / len(b))


def samples():
    for name, text in REAL.items():
        path = N.TESTS / "photos" / f"{name}.jpg"
        yield f"photo-framed/{name}", "photo-framed", text, N.framed_photo(path), N.hold_box_px()
        raw = N.photo_frame(path)
        yield f"photo-raw/{name}", "photo-raw", text, raw, N.hold_box_px(*raw.size)
        crop = Image.open(N.TESTS / "crops" / f"{name}.png").convert("RGB")
        yield f"crop/{name}", "crop", text, crop, {"x": 0, "y": 0, "w": crop.width, "h": crop.height}
    for i, text in enumerate(TEXTS):
        for j, (bg, frac, style) in enumerate(SCENES):
            if (i + j) % 2:  # half the grid: 15 scenes
                continue
            img = N.make_scene(text, style, seed=i * 7 + j, bg=bg, paper_frac=frac, spiral=(j % 2 == 0))
            yield f"scene/{bg}-{frac}-{style}/{text}", "scene", text, img, N.hold_box_px()
    for frac in (0.06, 0.1):  # held too far away: should come back too_small
        yield f"scene/far-{frac}", "far", "open the green door", N.make_scene("open the green door", "big", 5,
                                                                             paper_frac=frac), N.hold_box_px()


async def read(img: Image.Image, level: float, truth: str) -> dict:
    small = P.degrade(img, level)
    raw = await P.ocr_raw(small)
    text = P.clean_ocr_text(raw)
    row = {"ocr": text, "cer": round(cer(text, truth), 3)}
    if not text or P.is_refusal(text) or P._junk(text):
        row.update(score=0.0, accept=False, s_wrong=None)
        return row
    row["score"] = round(await P.jev(small, text), 4)
    row["accept"] = row["score"] >= P.JEV_THRESHOLD
    row["s_wrong"] = round(await P.jev(small, N.corrupt(truth, seed=len(truth))), 4)
    return row


async def main(out_path: str) -> None:
    rows = []
    with open(out_path, "w") as out:
        for name, kind, truth, img, box in samples():
            x0, y0, x1, y1 = papercrop.clamp_box(box, *img.size)
            found = papercrop.find_note(img, box)
            crops = {"box": img.crop((x0, y0, x1, y1)), "crop": img.crop(found["crop"])}
            for lv in LEVELS:
                v = await P.read_note_v5(img, box, degrade_level=lv)
                r = {"ocr": v["text"], "cer": round(cer(v["text"], truth), 3) if v["reason"] != "too_small" else 1.0,
                     "score": v["score"], "accept": v["ok"], "s_wrong": None, "too_small": v["reason"] == "too_small",
                     "fallback": any("re-read" in t["text"] for t in v["trace"]), "ms": v["timings"]["total"],
                     "name": name, "kind": kind, "truth": truth, "level": lv, "method": "v5"}
                rows.append(r)
                out.write(json.dumps(r) + "\n")
                for method, cimg in crops.items():
                    if method == "crop" and found["too_small"]:
                        r = {"ocr": "", "cer": 1.0, "score": 0.0, "accept": False, "s_wrong": None, "too_small": True}
                    else:
                        r = await read(cimg, lv, truth)
                    r.update(name=name, kind=kind, truth=truth, level=lv, method=method,
                             found=found["method"], paper_frac=found["paper_frac"], text_frac=found["text_frac"])
                    rows.append(r)
                    out.write(json.dumps(r) + "\n")
                    out.flush()
                    print(f"{name[:48]:<48} {lv} {method:<4} cer {r['cer']:.2f} s {r['score']:.2f} "
                          f"{'ACC' if r['accept'] else '---'} {r['ocr'][:40]!r}", flush=True)
    await P.close_client()
    summarize(rows)


def summarize(rows):
    g = defaultdict(list)
    for r in rows:
        g[(r["kind"], r["level"], r["method"])].append(r)
    print(f"\n{'kind':<13}{'lvl':>4} {'method':<6}{'n':>3} {'meanCER':>8} {'exact':>6} {'accept':>7} "
          f"{'acc&CER<.2':>11} {'wrongAcc':>9} {'tooSmall':>9}")
    for (kind, lv, m), v in sorted(g.items()):
        n = len(v)
        wr = [r for r in v if r["s_wrong"] is not None]
        print(f"{kind:<13}{lv:>4} {m:<6}{n:>3} {sum(r['cer'] for r in v) / n:>8.2f} "
              f"{sum(r['cer'] == 0 for r in v):>6} {sum(r['accept'] for r in v):>7} "
              f"{sum(r['accept'] and r['cer'] < 0.2 for r in v):>11} "
              f"{sum(r['s_wrong'] >= P.JEV_THRESHOLD for r in wr):>5}/{len(wr):<3} "
              f"{sum(bool(r.get('too_small')) for r in v):>9}  fallback {sum(bool(r.get('fallback')) for r in v)}")


if __name__ == "__main__":
    if len(sys.argv) > 2 and sys.argv[1] == "--summary":
        summarize([json.loads(x) for x in open(sys.argv[2])])
    else:
        asyncio.run(main(sys.argv[1]))
