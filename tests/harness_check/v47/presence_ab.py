"""A/B of official-usage settings on the presence detector (V1g prompt + grammar, 62 frames, hi/lo).
Usage: presence_ab.py OUT.json mode[,nl] [mode[,nl] ...] [--conds lo,hi] [--runs N]
  e.g. presence_ab.py results/presence.json base base,nl rep think samp --runs 1
Sequential requests. Prompt/grammar/frames are imported unchanged from presence_eval.py.
"""
import importlib.util
import json
import statistics
import sys
from collections import Counter
from pathlib import Path

import v47lib as L

PE = Path(__file__).resolve().parents[2] / "agent_feasibility" / "presence" / "presence_eval.py"
spec = importlib.util.spec_from_file_location("presence_eval", PE)
pe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pe)
V = pe.VARIANTS["V1g"]


def run(variant, cond, frames, runs):
    mode, _, flag = variant.partition(",")
    rows = []
    for r in range(runs):
        for fid, label, kind, jpeg in frames:
            msgs = [{"role": "user", "content": [L.img_part_bytes(jpeg), {"type": "text", "text": V["prompt"]}]}]
            raw, info = L.chat(msgs, grammar=V["grammar"], max_tokens=V["max_tokens"], mode=mode, nl=flag == "nl")
            out, _ = L.parse_json(raw)
            pred = out.get("label", "PARSE_ERROR")
            rows.append(dict(id=fid, truth=label, pred=pred, run=r, secs=round(info["secs"], 3),
                             prompt_tokens=info["prompt_tokens"], completion_tokens=info["completion_tokens"],
                             think=info.get("think", "")[:300]))
    acc = sum(x["truth"] == x["pred"] for x in rows) / len(rows)
    secs = sorted(x["secs"] for x in rows)
    errs = Counter(f"{x['id']}->{x['pred']}" for x in rows if x["truth"] != x["pred"])
    s = dict(variant=variant, cond=cond, n=len(rows), acc=round(acc, 4), median_s=round(statistics.median(secs), 3),
             p90_s=secs[int(0.9 * (len(secs) - 1))],
             median_completion_tokens=statistics.median(x["completion_tokens"] for x in rows),
             prompt_tokens=statistics.median(x["prompt_tokens"] or 0 for x in rows), errors=dict(errs))
    print(json.dumps(s), flush=True)
    return s, rows


if __name__ == "__main__":
    a = sys.argv[1:]
    out = a.pop(0)
    conds, runs = ["lo", "hi"], 1
    if "--conds" in a:
        i = a.index("--conds"); conds = a[i + 1].split(","); del a[i:i + 2]
    if "--runs" in a:
        i = a.index("--runs"); runs = int(a[i + 1]); del a[i:i + 2]
    fr = pe.build_frames()
    L.chat([{"role": "user", "content": [L.img_part_bytes(pe.encode(fr[0][3], "lo")), {"type": "text", "text": "hi"}]}],
           max_tokens=2)  # warm-up
    res = {"summary": [], "rows": {}}
    for cond in conds:
        frames = [(fid, label, kind, pe.encode(im, cond)) for fid, label, kind, im in fr]
        for v in a:
            s, rows = run(v, cond, frames, runs)
            res["summary"].append(s)
            res["rows"][f"{v}|{cond}"] = rows
    res["think_stats"] = {"n": len(L.STATS["think_tokens"]), "unclosed": L.STATS["think_unclosed"],
                          "median_think_tokens": statistics.median(L.STATS["think_tokens"]) if L.STATS["think_tokens"] else 0}
    Path(out).parent.mkdir(exist_ok=True, parents=True)
    Path(out).write_text(json.dumps(res, indent=1))
