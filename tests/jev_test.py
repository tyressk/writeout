"""Small-model test, step 3: does Jev tell right readings from wrong ones?

For each note image, scores the OCR output and a deliberately corrupted reading.
Jev needs: original image, the candidate text, and that text rendered to an image
(rendered with Pillow here; scores won't match OpenBMB's published scale exactly).

Usage: python jev_test.py [image ...]   (defaults to tests/samples/*.png)
"""
import base64, io, sys, time
from pathlib import Path

import httpx
from PIL import Image, ImageDraw, ImageFont

from ocr_test import SAMPLES, ocr

JEV_URL = "http://127.0.0.1:18499/v1/systemone"

# Small, plausible misreadings: the kind that would send the child the wrong way.
CORRUPT = [
    ("second", "first"), ("don't", "do"), ("back", "black"),
    ("turn around", "turn right"), ("Otherwise", "Then"), ("smiling", "smoking"),
]


def corrupt(text: str) -> str:
    for a, b in CORRUPT:
        if a in text:
            return text.replace(a, b, 1)
    return text + " now"


def render_text(text: str) -> Image.Image:
    font = ImageFont.truetype("NotoSans-Regular.ttf", 40)
    lines = text.split("\n")
    w = int(max(ImageDraw.Draw(Image.new("L", (1, 1))).textlength(l, font=font) for l in lines)) + 60
    img = Image.new("RGB", (w, 60 * len(lines) + 40), "white")
    d = ImageDraw.Draw(img)
    for i, line in enumerate(lines):
        d.text((30, 20 + 60 * i), line, font=font, fill="black")
    return img


def data_url(img: Image.Image) -> str:
    buf = io.BytesIO()
    img.convert("RGB").save(buf, "PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


def jev(original: Path, text: str) -> tuple[float, float]:
    body = {
        "state": text,
        "files": [data_url(Image.open(original)), data_url(render_text(text))],
        "questions": {"consistency": {"type": "choice", "criteria": {"0": None, "1": None}}},
    }
    t = time.perf_counter()
    r = httpx.post(JEV_URL, json=body, timeout=120)
    r.raise_for_status()
    probs = r.json()["answers"]["consistency"]["probabilities"]
    return float(probs["1"]), time.perf_counter() - t


if __name__ == "__main__":
    paths = [Path(a) for a in sys.argv[1:]] or sorted(SAMPLES.glob("*.png"))
    print(f"{'image':22} {'reading':9} {'score':>6} {'time':>6}  text")
    for p in paths:
        read, _ = ocr(p)
        for label, text in (("ocr", read), ("corrupt", corrupt(read))):
            score, secs = jev(p, text)
            print(f"{p.name:22} {label:9} {score:6.3f} {secs:5.2f}s  {text!r}")
