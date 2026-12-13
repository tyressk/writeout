"""Note to Dave's line, timed: read_note_v5 (crop, OCR, Jev) then run_turn (1B) on the reading.

  .venv/bin/python tests/ablation/note_latency.py [--out tests/ablation/latency_<date>.json]   # needs the model servers

Notes are synthetic: handwriting fonts drawn in memory (server/tests/measure_note_alt.note), pasted into a
1280x720 frame in the hold box, read and thrown away. Nothing is written to disk but the text summary.
Sequential, like one player. Reports p50/p95 of the read, the turn and the sum, and how many readings were kept.
"""
from __future__ import annotations

import argparse
import asyncio
import copy
import datetime
import json
import statistics
import sys
import time
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "server"))
sys.path.insert(0, str(ROOT / "server" / "tests"))
import pipeline as PL  # noqa: E402
from agent6.turn import merge, run_turn  # noqa: E402
from measure_note_alt import FONTS, note  # noqa: E402

TEXTS = ["call the lift", "OPEN 905", "H7K-4MR", "who are you", "I hear knocking", "reset breaker 7"]
AUGS = ["clean", "soft"]


def frame(paper: Image.Image) -> Image.Image:
    W, H = 1280, 720
    f = Image.new("RGB", (W, H), (70, 72, 78))
    bw, bh = int(0.6 * W * 0.9), int(0.72 * H * 0.9)          # inside papercrop.HOLD_BOX
    p = paper.copy()
    p.thumbnail((bw, bh))
    f.paste(p, ((W - p.width) // 2, int(0.22 * H) + (int(0.72 * H) - p.height) // 2))
    return f


def q(xs, p):
    xs = sorted(xs)
    return round(xs[min(len(xs) - 1, int(p * len(xs)))], 2) if xs else None


async def main(out: str):
    defaults = json.loads((ROOT / "tests/paraphrase_cases.jsonl").read_text().splitlines()[0])["_defaults"]
    rows = []
    seed = 100
    for fn in FONTS[:3]:
        for aug in AUGS:
            for txt in TEXTS:
                seed += 1
                img = frame(note(txt, fn, aug, seed))
                t0 = time.perf_counter()
                r = await PL.read_note_v5(img)
                t_read = time.perf_counter() - t0
                del img
                t_turn = None
                if r.get("ok") and r.get("text"):
                    t1 = time.perf_counter()
                    await run_turn({"kind": "note", "note": r["text"], "ctx": copy.deepcopy(merge(defaults, {}))})
                    t_turn = time.perf_counter() - t1
                rows.append({"font": fn, "aug": aug, "written": txt, "read": r.get("text", "")[:40], "ok": bool(r.get("ok")),
                             "read_s": round(t_read, 3), "turn_s": t_turn and round(t_turn, 3)})
                print(json.dumps(rows[-1]), flush=True)
    reads = [r["read_s"] for r in rows]
    turns = [r["turn_s"] for r in rows if r["turn_s"] is not None]
    both = [r["read_s"] + r["turn_s"] for r in rows if r["turn_s"] is not None]
    norm = lambda s: "".join(c for c in s.upper() if c.isalnum())  # noqa: E731
    rep = {"date": datetime.date.today().isoformat(), "n": len(rows), "kept": sum(r["ok"] for r in rows),
           "kept_and_exact": sum(r["ok"] and norm(r["read"]) == norm(r["written"]) for r in rows),
           "read_s": {"p50": q(reads, 0.5), "p95": q(reads, 0.95), "max": q(reads, 1.0)},
           "turn_s": {"p50": q(turns, 0.5), "p95": q(turns, 0.95), "max": q(turns, 1.0)},
           "note_to_line_s": {"p50": q(both, 0.5), "p95": q(both, 0.95), "max": q(both, 1.0)},
           "mean_read_s": round(statistics.mean(reads), 2)}
    print("SUMMARY " + json.dumps(rep, indent=1))
    if out:
        Path(out).write_text(json.dumps({"report": rep, "rows": rows}, indent=1))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="")
    asyncio.run(main(ap.parse_args().out))
