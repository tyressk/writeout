"""A/B: the game's MiniCPM-OCR 1.0 calls vs the official usage (model card / SDK / llama.cpp guide).

HTTP only, against 127.0.0.1:18490. Sequential requests, cache_prompt off
so every request pays the full image encode (fair latency).

Usage: .venv/bin/python tests/harness_check/ocr/ab_ocr.py OUT.jsonl [--variants a,b,..] [--conds ..]
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import random
import re
import sys
import time
from pathlib import Path

import httpx
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "server"))
sys.path.insert(0, str(ROOT / "server" / "tests"))
import notegen  # noqa: E402
import pipeline  # noqa: E402

URL = "http://127.0.0.1:18490/v1/chat/completions"
TESTS = ROOT / "tests"
FRAMES = TESTS / "agent_feasibility" / "presence" / "frames"

REAL = {
    "simple": ("go back", None),
    "indirect": ("don't trust the door with the flickering light, take the second one", None),
    "scribble": ("give him the money", None),
    "crossout": ("take the left path", "right"),  # "right" is struck through on the paper
}
SYN_TEXTS = ["KR-4X", "KX-4R KR-4X", "blue door, water on the floor, says PUMP",
             "open the garage door", "turn the lights on"]
SYN_STYLES = ["big", "medium", "messy"]
# (shown words, index of the struck word) -> truth without it
SYN_CROSS = [("take the right left path", 2), ("blue door says PULL PUMP", 3)]


# ----------------------------------------------------------------------------- data
def strike_frame(words: list[str], struck: int, style: str, seed: int) -> Image.Image:
    """Marker note on paper in a fake webcam frame, one word struck through with a wavy line."""
    rng = random.Random(seed)
    fname, size, stroke, _, blur, ink = notegen.STYLES[style]
    size, stroke = min(size, 80), min(stroke, 1)
    font = pipeline.find_font(fname, size)
    frame = Image.new("RGB", (1280, 720))
    d = ImageDraw.Draw(frame)
    for y in range(720):
        c = 200 - y // 12
        d.line([(0, y), (1280, y)], fill=(c + 20, c, c - 15))
    paper = Image.new("RGBA", (640, 420), (236, 236, 240, 255))
    pd = ImageDraw.Draw(paper)
    x, y, sp = 30, 40, pd.textlength(" ", font=font)
    for i, w in enumerate(words):
        wl = pd.textlength(w, font=font)
        if x + wl > 610:
            x, y = 30, y + size * 1.3
        pd.text((x, y), w, font=font, fill=(ink, ink, ink, 255), stroke_width=stroke,
                stroke_fill=(ink, ink, ink, 255))
        if i == struck:
            mid = y + size * 0.62
            pts = [(x - 6 + k * (wl + 12) / 8, mid + rng.uniform(-size * 0.12, size * 0.12)) for k in range(9)]
            pd.line(pts, fill=(ink, ink, ink, 255), width=max(4, size // 7))
        x += wl + sp
    paper = paper.rotate(rng.uniform(-3, 3), resample=Image.BICUBIC, expand=True)
    frame.paste(paper, ((1280 - paper.width) // 2, 170), paper)
    return frame.filter(ImageFilter.GaussianBlur(blur))


def samples():
    """[(name, kind, truth, crossed_word|None, PIL image as the server receives it)]"""
    out = []
    for n, (truth, cw) in REAL.items():
        out.append((f"photo/{n}", "photo", truth, cw,
                    notegen.note_crop(notegen.photo_frame(TESTS / "photos" / f"{n}.jpg"))))
        out.append((f"crop/{n}", "crop", truth, cw, Image.open(TESTS / "crops" / f"{n}.png").convert("RGB")))
        for f in ("full", "mid", "tight", "shift", "dark"):
            out.append((f"frame/{n}_{f}", "frame", truth, cw, Image.open(FRAMES / f"note_{n}_{f}.jpg").convert("RGB")))
    for i, t in enumerate(SYN_TEXTS):
        for st in SYN_STYLES:
            out.append((f"syn/{st}/{t}", "syn", t, None, notegen.note_crop(notegen.make_frame(t, st, seed=i))))
    for i, (t, k) in enumerate(SYN_CROSS):
        words = t.split()
        truth = " ".join(w for j, w in enumerate(words) if j != k)
        for st in ("big", "messy"):
            out.append((f"synx/{st}/{t}", "synx", truth, words[k],
                        notegen.note_crop(strike_frame(words, k, st, seed=10 + i))))
    out.append(("syn/blank", "blank", "", None, notegen.note_crop(notegen.make_frame("", "big", seed=99))))
    # the server caps input at 1280 px before anything (pipeline.decode_image)
    capped = []
    for n, k, t, c, im in out:
        if max(im.size) > pipeline.MAX_INPUT_SIDE:
            im = im.copy()
            im.thumbnail((pipeline.MAX_INPUT_SIDE,) * 2, Image.LANCZOS)
        capped.append((n, k, t, c, im))
    return capped


# ----------------------------------------------------------------------------- requests
def data_url(img: Image.Image, fmt: str) -> str:
    buf = io.BytesIO()
    if fmt == "png":
        img.save(buf, "PNG")
        return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()
    img.convert("RGB").save(buf, "JPEG", quality=85)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()


def body_for(variant: str, img: Image.Image) -> dict:
    prompt, fmt = "Text Recognition:", "png"
    samp = {"temperature": 0, "max_tokens": 256}  # ours (server/pipeline.py ocr())
    if variant == "nl":  # trained template: parts joined with "\n" -> <image>...\nText Recognition:
        prompt = "\nText Recognition:"
    elif variant == "sdk":  # minicpmvocr build_llamacpp_payload + configs/minicpmvocr.yaml decode, text label
        samp = {"temperature": 0.01, "top_p": 0.001, "top_k": 1, "repeat_penalty": 1.0, "max_tokens": 4096}
    elif variant == "jpeg":
        fmt = "jpeg"
    elif variant == "sdk_nl":
        prompt = "\nText Recognition:"
        samp = {"temperature": 0.01, "top_p": 0.001, "top_k": 1, "repeat_penalty": 1.0, "max_tokens": 4096}
    elif variant != "ours":
        raise ValueError(variant)
    return {"messages": [{"role": "user", "content": [
        {"type": "image_url", "image_url": {"url": data_url(img, fmt)}},
        {"type": "text", "text": prompt}]}], "cache_prompt": False, **samp}


def condition(img: Image.Image, cond: str) -> Image.Image:
    if cond == "raw":
        return img
    return pipeline.degrade(img, float(cond[1:]) / 10)  # d08 -> 0.8


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--variants", default="ours,nl,sdk,jpeg")
    ap.add_argument("--conds", default="d08,d04,raw")
    ap.add_argument("--only", default="", help="substring filter on sample name")
    a = ap.parse_args()
    variants, conds = a.variants.split(","), a.conds.split(",")
    done = set()
    outp = Path(a.out)
    if outp.exists():
        for line in outp.read_text().splitlines():
            r = json.loads(line)
            done.add((r["name"], r["cond"], r["variant"]))
    f = outp.open("a")
    cli = httpx.Client(timeout=120)
    data = [s for s in samples() if a.only in s[0]]
    cli.post(URL, json=body_for("ours", data[0][4]))  # warm-up
    for name, kind, truth, cw, img in data:
        for cond in conds:
            im = condition(img, cond)
            vs = variants[:]
            random.Random(hash((name, cond)) & 0xffff).shuffle(vs)  # no fixed order bias
            for v in vs:
                if (name, cond, v) in done:
                    continue
                t0 = time.perf_counter()
                r = cli.post(URL, json=body_for(v, im))
                wall = time.perf_counter() - t0
                r.raise_for_status()
                j = r.json()
                ch = j["choices"][0]
                row = {"name": name, "kind": kind, "truth": truth, "crossed": cw, "cond": cond, "variant": v,
                       "size": list(im.size), "raw": ch["message"]["content"], "finish": ch["finish_reason"],
                       "wall_ms": round(wall * 1000, 1), "prompt_n": j["timings"]["prompt_n"],
                       "prompt_ms": round(j["timings"]["prompt_ms"], 1), "pred_n": j["timings"]["predicted_n"],
                       "pred_ms": round(j["timings"]["predicted_ms"], 1)}
                f.write(json.dumps(row, ensure_ascii=False) + "\n")
                f.flush()
                print(f"{name:42} {cond} {v:6} {row['wall_ms']:6.0f}ms {row['raw'][:50]!r}", flush=True)


if __name__ == "__main__":
    main()
