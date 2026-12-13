"""Interleaved latency A/B (the GPU may be shared, so variants alternate per item to see the same load).

Usage: python latency_ab.py N VARIANT [VARIANT ...]
For N items (spread over the set), each variant is requested in turn, 3 rounds; reports median ms
of Jev request time + client-side render time per variant.
"""
from __future__ import annotations

import json
import statistics as st
import sys
import time
from pathlib import Path

import httpx
from PIL import Image

import renders
from score_ab import URL, png_url

HERE = Path(__file__).resolve().parent


def main(n: int, variants: list[str]) -> None:
    items = [json.loads(l) for l in open(HERE / "data" / "items.jsonl")]
    items = items[:: max(1, len(items) // n)][:n]
    cli = httpx.Client(timeout=300)
    ms = {v: [] for v in variants}
    rms = {v: [] for v in variants}
    for rnd in range(3):
        for it in items:
            orig = png_url(Image.open(HERE / it["img"]))
            for v in (variants if rnd % 2 == 0 else variants[::-1]):
                t0 = time.perf_counter()
                r = png_url(renders.render(v, it["text"])) if not v.startswith("chromium") else png_url(renders.render(v, it["text"]))
                t1 = time.perf_counter()
                body = {"state": it["text"], "files": [orig, r],
                        "questions": {"consistency": {"type": "choice", "criteria": {"0": None, "1": None}}}}
                resp = cli.post(URL, json=body)
                resp.raise_for_status()
                ms[v].append((time.perf_counter() - t1) * 1000)
                rms[v].append((t1 - t0) * 1000)
    for v in variants:
        print(f"{v:12} jev ms median {st.median(ms[v]):6.1f} mean {st.mean(ms[v]):6.1f}  render+encode ms median {st.median(rms[v]):5.1f}  (n={len(ms[v])})")


if __name__ == "__main__":
    main(int(sys.argv[1]), sys.argv[2:])
