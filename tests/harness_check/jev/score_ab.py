"""Score data/items.jsonl with Jev for one or more render variants (sequential, resumable).

Usage: python score_ab.py VARIANT [VARIANT ...]
Writes data/scores_<variant>.jsonl rows: {id, p1, ms, tokens, rw, rh}.
Request = exactly what pipeline.jev() sends (official llama.cpp body, see parity_examples.py):
  {"state": text, "files": [original PNG, render PNG], "questions": {"consistency": choice {"0","1"}}}
"""
from __future__ import annotations

import base64
import io
import json
import sys
import time
from pathlib import Path

import httpx
from PIL import Image

import renders

HERE = Path(__file__).resolve().parent
URL = "http://127.0.0.1:18499/v1/systemone"


def png_url(img: Image.Image) -> str:
    buf = io.BytesIO()
    img.convert("RGB").save(buf, "PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


def main(variants: list[str]) -> None:
    import os
    items = [json.loads(l) for l in open(HERE / "data" / os.environ.get("ITEMS", "items.jsonl"))]
    suffix = os.environ.get("SUFFIX", "")
    cli = httpx.Client(timeout=300)
    orig_cache: dict[str, str] = {}
    for v in variants:
        out_p = HERE / "data" / f"scores_{v}{suffix}.jsonl"
        done = {json.loads(l)["id"] for l in open(out_p)} if out_p.exists() else set()
        rcache: dict[str, tuple] = {}
        with open(out_p, "a") as out:
            t_start = time.perf_counter()
            for n, it in enumerate(items):
                if it["id"] in done:
                    continue
                if it["img"] not in orig_cache:
                    orig_cache[it["img"]] = png_url(Image.open(HERE / it["img"]))
                if it["text"] not in rcache:
                    r = renders.render(v, it["text"])
                    rcache[it["text"]] = (png_url(r), r.size)
                rurl, rsize = rcache[it["text"]]
                body = {"state": it["text"], "files": [orig_cache[it["img"]], rurl],
                        "questions": {"consistency": {"type": "choice", "criteria": {"0": None, "1": None}}}}
                for attempt in range(6):  # the GPU may be shared with other jobs: back off and retry
                    try:
                        t = time.perf_counter()
                        resp = cli.post(URL, json=body)
                        ms = (time.perf_counter() - t) * 1000
                        resp.raise_for_status()
                        break
                    except httpx.HTTPError as e:
                        print(f"retry {attempt} {it['id']}: {e!r}", flush=True)
                        time.sleep(30)
                else:
                    raise SystemExit("server unavailable")
                j = resp.json()
                out.write(json.dumps({"id": it["id"], "p1": j["answers"]["consistency"]["probabilities"]["1"],
                                      "ms": round(ms, 1), "tokens": j["usage"]["input_tokens"],
                                      "rw": rsize[0], "rh": rsize[1]}) + "\n")
                out.flush()
                if n % 200 == 0:
                    print(f"{v} {n}/{len(items)} {time.perf_counter() - t_start:.0f}s", flush=True)
        print(f"{v} done", flush=True)


if __name__ == "__main__":
    main(sys.argv[1:])
