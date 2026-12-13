"""Live drawing check (dev tool, not part of the game): is a real marker sketch held to the webcam read as the right
building symbol? Same crop as /api/note (papercrop.find_note on the hold box), then the 1B picks among one room's
symbols + none, a yes/no check confirms the pick (the recipe lives in symbols.py), plus a one-line description and the OCR reading for comparison.
Privacy: the frame is analysed in memory and dropped; only text results go to logs/drawcheck/<start>.jsonl."""
from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path

import papercrop
import pipeline

from symbols import DESC, ROOMS, SETS, SHADE_Q, _ask, _grammar, _msg, describe, pick  # noqa: F401  (shared with /api/note)

OCR = f"{pipeline.OCR_BASE}/v1/chat/completions"

LOG = Path(__file__).resolve().parent.parent / "logs" / "drawcheck" / (time.strftime("%Y%m%d-%H%M%S") + ".jsonl")


async def ocr(png_url: str) -> dict:
    a, ms = await _ask({"max_tokens": 48, "messages": _msg(png_url, "Text Recognition:")}, OCR)
    return {"ocr": a.replace("\n", " ")[:80], "ocr_ms": ms}


async def check(data_url: str, room: str, expect: str | None) -> dict:
    t0 = time.perf_counter()
    if room not in ROOMS:
        return {"error": f"unknown room {room}"}
    img = pipeline.decode_image(data_url)
    W, H = img.size
    try:
        found = papercrop.find_note(img, dict(papercrop.HOLD_BOX))
        x0, y0, x1, y1 = found["crop"]
        method = found.get("method", "?")
        if method != "box" and not found.get("too_small"):   # same padding as pipeline.read_note_v5
            px, py = int((x1 - x0) * pipeline.CROP_PAD_X), int((y1 - y0) * pipeline.CROP_PAD_Y)
            x0, y0, x1, y1 = max(0, x0 - px), max(0, y0 - py), min(W, x1 + px), min(H, y1 + py)
    except Exception:  # noqa: BLE001
        x0, y0, x1, y1 = papercrop.clamp_box(dict(papercrop.HOLD_BOX), W, H)
        method = "box"
    crop = img.crop((x0, y0, x1, y1))
    small = crop.copy()
    small.thumbnail((640, 640))
    jpg = pipeline.encode_image(small)
    big = crop.copy()
    big.thumbnail((896, 896))
    png = pipeline.encode_image(big, "PNG")
    del img, crop, big
    res: dict = {"room": room, "expect": expect, "crop": [x0, y0, x1, y1], "frame": [W, H], "method": method}
    try:
        parts = await asyncio.gather(pick(jpg, room), describe(jpg), ocr(png))
        for p in parts:
            res.update(p)
    except Exception as e:  # noqa: BLE001
        res["error"] = f"{type(e).__name__}: {e}"
    res["total_ms"] = round((time.perf_counter() - t0) * 1000)
    if expect:
        res["right"] = res.get("final") == expect
    res["thumb"] = pipeline._thumb(small, 240)   # shown on the page only; never written to disk
    try:
        LOG.parent.mkdir(parents=True, exist_ok=True)
        with LOG.open("a") as f:
            f.write(json.dumps({k: v for k, v in res.items() if k != "thumb"} | {"t": time.strftime("%H:%M:%S")}) + "\n")
    except Exception:  # noqa: BLE001
        pass
    return res
