"""A/B of official-usage settings on gestures (tests/gestures, same sets/windows/scoring as
server/tests/gesture_eval.py, same prompt/schema/frame size as server/pipeline.py).
Usage: gesture_ab.py OUT.json variant [variant ...] [--runs N]
  variant = mode[,nl]   mode in base|rep|samp|think|thinks ; nl = "\n" between images/text (official join)
Per-frame mode (what the game uses): every frame once, majority over each 3-frame window.
Burst mode: each 3-frame window in one multi-image request.
Sequential requests.
"""
import json
import statistics
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "server"))
sys.path.insert(0, str(ROOT / "server" / "tests"))
import pipeline as P  # noqa: E402
import gesture_eval as GE  # noqa: E402

import v47lib as L  # noqa: E402


def call(frames, mode, nl):
    content = [P._gesture_frame(f) for f in frames] + [{"type": "text", "text": P._gesture_prompt(len(frames))}]
    raw, info = L.chat([{"role": "user", "content": content}], schema=P.GESTURE_SCHEMA, max_tokens=220,
                       mode=mode, nl=nl)
    try:
        out = json.loads(raw)
    except Exception:
        try:
            out, _ = L.parse_json(raw)
            out.setdefault("gesture", "none"); out.setdefault("fingers", 0)
        except Exception:
            out = {"gesture": "none", "fingers": 0, "description": "PARSE_ERROR"}
    return {"gesture": out.get("gesture", "none"), "fingers": out.get("fingers", 0),
            "desc": str(out.get("description", ""))[:120], "secs": info["secs"],
            "think": info.get("think", "")[:300]}


def score(rep, sets):
    summary = {}
    for m in ("frames", "burst"):
        hits = total = 0
        real_hits = real_total = 0
        per = {}
        for name in sets:
            want = GE.EXPECT[name.split("~")[0]][0]
            h = 0
            for k, w in enumerate(GE.WINDOWS):
                outs = [rep["burst"][name][k]] if m == "burst" else [rep["frames"][name][i] for i in w]
                c = P.combine_gestures(outs, want)
                h += GE.ok(name, c["thumb"], c["fingers"])
            per[name] = h
            hits += h; total += len(GE.WINDOWS)
            if not name.startswith("thumbsdown_syn"):
                real_hits += h; real_total += len(GE.WINDOWS)
        summary[m] = {"acc": f"{hits}/{total}", "real": f"{real_hits}/{real_total}", "per_set": per}
    lf = [x["secs"] for v in rep["frames"].values() for x in v]
    lb = [x["secs"] for v in rep["burst"].values() for x in v]
    summary["lat_frame_median"] = round(statistics.median(lf), 3)
    summary["lat_burst3_median"] = round(statistics.median(lb), 3)
    return summary


if __name__ == "__main__":
    a = sys.argv[1:]
    out = a.pop(0)
    runs = 1
    if "--runs" in a:
        i = a.index("--runs"); runs = int(a[i + 1]); del a[i:i + 2]
    sets = GE.load_sets()
    call([sets["nod"][0]], "base", False)  # warm-up
    res = {}
    for v in a:
        mode, _, flag = v.partition(",")
        for r in range(runs):
            rep = {"frames": {}, "burst": {}}
            for name, frames in sets.items():
                rep["frames"][name] = [call([f], mode, flag == "nl") for f in frames]
            for name, frames in sets.items():
                rep["burst"][name] = [call([frames[i] for i in w], mode, flag == "nl") for w in GE.WINDOWS]
            s = score(rep, sets)
            print(v, r, json.dumps(s), flush=True)
            res[f"{v}#{r}"] = {"summary": s, "raw": rep}
            Path(out).write_text(json.dumps(res, indent=1))
