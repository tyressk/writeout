"""Does Jev work once the photo is cropped to the writing? Manual crops."""
from pathlib import Path
from PIL import Image
from ocr_test import ocr
from jev_test import jev

CROPS = {  # (left, top, right, bottom) around the handwriting, by eye
    "simple":   (700, 720, 1140, 940),
    "indirect": (620, 780, 1290, 1080),
    "scribble": (650, 740, 1210, 1040),
    "crossout": (720, 630, 1270, 800),
}
EXTRA = {"crossout": ["Take the left path", "Take the right path", "Take the ~~right~~ left path"]}

Path("crops").mkdir(exist_ok=True)
for name, box in CROPS.items():
    p = Path(f"crops/{name}.png")
    Image.open(f"photos/{name}.jpg").crop(box).save(p)
    text, t1 = ocr(p)
    print(f"--- {name}: ocr {t1:.1f}s -> {text!r}")
    for cand in [text] + EXTRA.get(name, []):
        s, t2 = jev(p, cand)
        print(f"    Jev {s:.3f} ({t2:.1f}s)  {cand!r}")
