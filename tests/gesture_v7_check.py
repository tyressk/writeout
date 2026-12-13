"""Quick check of pipeline.gesture_v7 (open-ended signs) vs gesture_v5 on tests/gestures (3 frames per call).
Needs the V4.7 server: .venv/bin/python tests/gesture_v7_check.py"""
import asyncio, sys
from pathlib import Path
from PIL import Image
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import pipeline as P  # noqa: E402

WANT = {"thumbsup": "yes", "sideways": None, "fingers3": None, "fingers10": None, "nod": None, "shake": None}


async def main():
    root = Path(__file__).parent / "gestures"
    for g in sorted(WANT):
        imgs = [Image.open(p).convert("RGB") for p in sorted((root / g).glob("f*.jpg"))]
        for k in range(0, len(imgs) - 2, 3):
            fr = imgs[k:k + 3]
            v7, v5 = await P.gesture_v7(fr), await P.gesture_v5(fr)
            ok = "OK " if (WANT[g] is None or v7["meaning"] == WANT[g]) else "BAD"
            print(f"{ok} {g:10s} v7={v7['meaning']:8s} sign={v7['sign']!r:18s} fingers={v7['fingers']} {v7['ms']}ms | v5={v5['gesture']}  raw={v7['raw']}")
    # no sign: the paper photos and a plain frame
    for n in ["simple", "indirect"]:
        im = Image.open(Path(__file__).parent / "photos" / f"{n}.jpg").convert("RGB")
        v7 = await P.gesture_v7([im, im, im])
        print(f"{'OK ' if v7['meaning'] == 'none' else 'BAD'} paper:{n} v7={v7['meaning']} sign={v7['sign']!r}")

asyncio.run(main())
