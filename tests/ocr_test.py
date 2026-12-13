"""Small-model test, step 2: OCR speed and accuracy on note images.

Usage: python ocr_test.py [image ...]
With no arguments, generates synthetic clean and degraded notes in tests/samples/.
"""
import base64, io, random, sys, time
from pathlib import Path

import httpx
from PIL import Image, ImageDraw, ImageFilter, ImageFont

OCR_URL = "http://127.0.0.1:18490/v1/chat/completions"
SAMPLES = Path(__file__).parent / "samples"

NOTES = [
    "go back",
    "don't trust the door with the flickering light,\ntake the second one",
    "if the painting is smiling, turn around.\nOtherwise keep walking.",
]


def render_note(text: str, messy: bool) -> Image.Image:
    font = ImageFont.truetype("NotoSans-Regular.ttf", 44)
    img = Image.new("L", (1100, 300), 235)
    d = ImageDraw.Draw(img)
    y = 40
    for line in text.split("\n"):
        x = 40
        for ch in line:
            dy = random.randint(-6, 6) if messy else 0
            d.text((x, y + dy), ch, font=font, fill=30)
            x += d.textlength(ch, font=font) + (random.randint(-3, 4) if messy else 0)
        y += 70
    if messy:
        img = img.rotate(random.uniform(-6, 6), fillcolor=235, expand=False)
        img = img.filter(ImageFilter.GaussianBlur(2.2))
        noise = Image.effect_noise(img.size, 40)
        img = Image.blend(img, noise, 0.25)
    return img.convert("RGB")


def make_samples() -> list[Path]:
    random.seed(7)
    SAMPLES.mkdir(exist_ok=True)
    paths = []
    for i, note in enumerate(NOTES):
        for messy in (False, True):
            p = SAMPLES / f"note{i}_{'messy' if messy else 'clean'}.png"
            render_note(note, messy).save(p)
            paths.append(p)
    return paths


def b64(path: Path) -> str:
    return base64.b64encode(path.read_bytes()).decode()


def ocr(path: Path) -> tuple[str, float]:
    mime = "image/png" if path.suffix.lower() == ".png" else "image/jpeg"
    body = {
        "messages": [{"role": "user", "content": [
            {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64(path)}"}},
            {"type": "text", "text": "Text Recognition:"},
        ]}],
        "temperature": 0,
        "max_tokens": 512,
    }
    t = time.perf_counter()
    r = httpx.post(OCR_URL, json=body, timeout=120)
    r.raise_for_status()
    return r.json()["choices"][0]["message"]["content"].strip(), time.perf_counter() - t


if __name__ == "__main__":
    paths = [Path(a) for a in sys.argv[1:]] or make_samples()
    ocr(paths[0])  # warm-up
    for p in paths:
        text, secs = ocr(p)
        print(f"--- {p.name}  ({secs:.2f}s)\n{text}\n")
