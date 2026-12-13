"""Calibrate JEV_THRESHOLD and the degrade mapping on real photos + synthetic marker notes.

Usage: python server/tests/calibrate.py OUT.jsonl
For every (image, degrade level): OCR the degraded image, then Jev-score
  - the OCR reading (what the game uses),
  - the true text,
  - the true text with one character changed (a wrong reading).
Prints a summary table; CALIBRATION.md records the numbers.
"""
from __future__ import annotations

import asyncio
import json
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from PIL import Image  # noqa: E402

import notegen  # noqa: E402
import pipeline  # noqa: E402

LEVELS = [0.0, 0.2, 0.4, 0.6, 0.8, 1.0]
TEXTS = ["KR-4X", "KX-4R", "KR4X", "open the garage door", "I like tutti frutti",
         "turn the lights on", "KX-4R KR-4X"]
STYLES = ["big", "medium", "pen", "tiny", "messy"]
REAL = {  # name: true text
    "simple": "go back",
    "indirect": "don't trust the door with the flickering light, take the second one",
    "scribble": "Give him the money",
    "crossout": "Take the left path",
}


def norm(t: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", t.lower())


def samples():
    for i, text in enumerate(TEXTS):
        for style in STYLES:
            yield f"syn/{style}/{text}", style, text, notegen.note_crop(notegen.make_frame(text, style, seed=i))
    for name, text in REAL.items():
        yield f"photo/{name}", "photo", text, notegen.note_crop(notegen.photo_frame(notegen.TESTS / "photos" / f"{name}.jpg"))
        yield f"crop/{name}", "crop", text, Image.open(notegen.TESTS / "crops" / f"{name}.png").convert("RGB")
    yield "syn/blank", "blank", "", notegen.note_crop(notegen.make_frame("", "big", seed=99))


async def main(out_path: str) -> None:
    # Resumable: rows already in OUT are kept and skipped (a run may be cut by a timeout).
    done = set()
    if Path(out_path).exists():
        for line in Path(out_path).read_text().splitlines():
            r = json.loads(line)
            done.add((r["name"], r["level"]))
    out = open(out_path, "a")
    for name, kind, truth, img in samples():
        for lv in LEVELS:
            if (name, lv) in done:
                continue
            t0 = time.perf_counter()
            small = pipeline.degrade(img, lv)
            text = await pipeline.ocr(small)
            row = {"name": name, "kind": kind, "truth": truth, "level": lv, "ocr": text,
                   "correct": bool(truth) and norm(text) == norm(truth)}
            row["s_ocr"] = await pipeline.jev(small, text) if pipeline._has_content(text) else 0.0
            if truth:
                row["s_true"] = await pipeline.jev(small, truth)
                row["s_wrong"] = await pipeline.jev(small, notegen.corrupt(truth, seed=len(name)))
            row["secs"] = round(time.perf_counter() - t0, 2)
            out.write(json.dumps(row) + "\n")
            out.flush()
            print(f"{name:34} lv={lv:.1f} ocr={text[:30]!r:34} ok={int(row['correct'])} "
                  f"s_ocr={row['s_ocr']:.3f} s_true={row.get('s_true', 0):.3f} s_wrong={row.get('s_wrong', 0):.3f}",
                  flush=True)
    await pipeline.close_client()


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1] if len(sys.argv) > 1 else "calibration.jsonl"))
