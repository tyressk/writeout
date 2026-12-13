"""Build a labeled Jev A/B set (HTTP only to the OCR server, sequential, cached).

Images: synthetic notes (server/tests/notegen.py styles + 2 extra fonts that match NEITHER
render font, so no render variant gets a free font match) and the real photos/crops,
degraded exactly like the game (pipeline.degrade) at a few levels.
Candidates per image:
  true   : the true text                               label 1
  corr1  : one character changed (notegen.corrupt)     label 0  (same as CALIBRATION.md)
  corr2  : word dropped / two chars transposed          label 0
  ocr    : MiniCPM-OCR reading of the degraded image   label = (norm(ocr) == norm(truth))
Writes data/items.jsonl and data/imgs/*.png.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import random
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "server"))
sys.path.insert(0, str(ROOT / "server" / "tests"))
import notegen  # noqa: E402
import pipeline  # noqa: E402
from PIL import Image  # noqa: E402

HERE = Path(__file__).resolve().parent
DATA = HERE / "data"
IMGS = DATA / "imgs"
LEVELS = [0.0, 0.4, 0.8, 1.0]
TEXTS = ["KR-4X", "KX-4R", "KR4X", "KQ-7Z", "open the garage door", "I like tutti frutti",
         "turn the lights on", "call the elevator", "help me", "who are you?", "KX-4R KR-4X"]
# extra styles: fonts that neither the game's render (Noto Sans) nor the official one (DejaVu Sans) uses
notegen.STYLES["alt"] = ("LiberationSans-Bold.ttf", 90, 3, 3, 0.6, 25)
notegen.STYLES["script"] = ("Z003-MediumItalic.otf", 100, 1, 3, 0.8, 40)
STYLES = ["big", "medium", "pen", "tiny", "messy", "alt", "script"]
REAL = {
    "simple": "go back",
    "indirect": "don't trust the door with the flickering light, take the second one",
    "scribble": "Give him the money",
    "crossout": "Take the left path",
}


PHOTO_VISIBLE = {"indirect": "don't trust the door", "scribble": "Give him the"}


def norm(t: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", t.lower())


def corrupt2(text: str, seed: int) -> str:
    rng = random.Random(seed)
    words = text.split()
    if len(words) >= 3:
        i = rng.randrange(len(words))
        return " ".join(words[:i] + words[i + 1:])
    idx = [i for i, c in enumerate(text) if c.isalnum()]
    for _ in range(20):
        a, b = sorted(rng.sample(idx, 2))
        if text[a] != text[b]:
            s = list(text)
            s[a], s[b] = s[b], s[a]
            return "".join(s)
    return text + "X"


def sources():
    for i, text in enumerate(TEXTS):
        for style in STYLES:
            yield f"syn-{style}-{i}-{norm(text)}", style, text, notegen.note_crop(notegen.make_frame(text, style, seed=i))
    for name, text in REAL.items():
        # the game's centre-60% crop cuts the bottom of these photos: label what is visible
        yield f"photo-{name}", "photo", PHOTO_VISIBLE.get(name, text), notegen.note_crop(notegen.photo_frame(notegen.TESTS / "photos" / f"{name}.jpg"))
        yield f"crop-{name}", "crop", text, Image.open(notegen.TESTS / "crops" / f"{name}.png").convert("RGB")


async def main() -> None:
    IMGS.mkdir(parents=True, exist_ok=True)
    cache_p = DATA / "ocr_cache.json"
    cache = json.loads(cache_p.read_text()) if cache_p.exists() else {}
    items = []
    for name, kind, truth, img in sources():
        for lv in LEVELS:
            small = pipeline.degrade(img, lv)
            iid = f"{name}@{lv}"
            ip = IMGS / f"{hashlib.sha1(iid.encode()).hexdigest()[:12]}.png"
            small.save(ip)
            if iid not in cache:
                cache[iid] = await pipeline.ocr(small)
                cache_p.write_text(json.dumps(cache, indent=0))
            ocr = cache[iid]
            ocr = "" if pipeline.is_refusal(ocr) else ocr
            cands = [("true", truth, 1), ("corr1", notegen.corrupt(truth, seed=len(name)), 0),
                     ("corr2", corrupt2(truth, seed=len(name) + 7), 0)]
            # crossout: "Take the right left path" is consistent with the ink (struck word) but
            # wrong for the game -> ambiguous for a consistency judge, not used.
            if pipeline._has_content(ocr) and "crossout" not in name:
                cands.append(("ocr", ocr, int(norm(ocr) == norm(truth))))
            seen = set()
            for ctype, text, label in cands:
                if ctype.startswith("corr") and norm(text) == norm(truth):
                    continue
                if text in seen:
                    continue
                seen.add(text)
                items.append({"id": f"{iid}|{ctype}", "img": str(ip.relative_to(HERE)), "src": name, "kind": kind,
                              "level": lv, "ctype": ctype, "text": text, "label": label, "truth": truth})
        print(name, flush=True)
    with open(DATA / "items.jsonl", "w") as f:
        for it in items:
            f.write(json.dumps(it) + "\n")
    await pipeline.close_client()
    n1 = sum(i["label"] for i in items)
    print(f"{len(items)} items, {n1} positive, {len(items) - n1} negative")


if __name__ == "__main__":
    asyncio.run(main())
