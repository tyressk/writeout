"""Compare render variants: AUC, best-threshold accuracy, accept rates, latency/tokens.

Usage: python analyze.py VARIANT [VARIANT ...]   -> prints tables, writes data/results.json
Only items scored by ALL given variants are used (paired comparison).
"""
from __future__ import annotations

import json
import statistics as st
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
NOTO_STYLES = {"big", "medium", "pen", "tiny", "messy"}  # synthetic notes drawn in Noto Sans (= the game's render font)


def auc(pos, neg):
    if not pos or not neg:
        return float("nan")
    s = 0.0
    for p in pos:
        for n in neg:
            s += 1.0 if p > n else (0.5 if p == n else 0.0)
    return s / (len(pos) * len(neg))


def best_acc(pos, neg):
    ths = sorted(set(pos + neg))
    best = (0.0, 0.0)
    n = len(pos) + len(neg)
    for t in ths + [1.01]:
        acc = (sum(p >= t for p in pos) + sum(x < t for x in neg)) / n
        if acc > best[0]:
            best = (acc, t)
    return best


def tpr_at_fpr(pos, neg, fpr=0.02):
    negs = sorted(neg, reverse=True)
    k = int(fpr * len(negs))
    t = negs[k] if k < len(negs) else 0
    return sum(p > t for p in pos) / len(pos), t


def summarize(rows):
    pos = [r["p1"] for r in rows if r["label"] == 1]
    neg = [r["p1"] for r in rows if r["label"] == 0]
    a, t = best_acc(pos, neg)
    tp2, t2 = tpr_at_fpr(pos, neg)
    return {"n+": len(pos), "n-": len(neg), "auc": auc(pos, neg), "best_acc": a, "best_t": t,
            "tpr@fpr2%": tp2, "t@fpr2%": t2,
            "acc@0.25": sum(p >= .25 for p in pos) / max(1, len(pos)), "fa@0.25": sum(x >= .25 for x in neg) / max(1, len(neg)),
            "acc@0.5": sum(p >= .5 for p in pos) / max(1, len(pos)), "fa@0.5": sum(x >= .5 for x in neg) / max(1, len(neg)),
            "pos_med": st.median(pos) if pos else float("nan"), "neg_p90": sorted(neg)[int(.9 * len(neg))] if neg else float("nan")}


def main(variants):
    items = {json.loads(l)["id"]: json.loads(l) for l in open(HERE / "data" / "items.jsonl")}
    sc = {}
    for v in variants:
        p = HERE / "data" / f"scores_{v}.jsonl"
        sc[v] = {json.loads(l)["id"]: json.loads(l) for l in open(p)} if p.exists() else {}
    ids = [i for i in items if all(i in sc[v] for v in variants)]
    print(f"paired items: {len(ids)}")
    groups = {
        "ALL": lambda it: True,
        "real handwriting (photo+crop)": lambda it: it["kind"] in ("photo", "crop"),
        "syn Noto styles": lambda it: it["kind"] in NOTO_STYLES,
        "syn other fonts (alt+script)": lambda it: it["kind"] in ("alt", "script"),
        "level<=0.4": lambda it: it["level"] <= 0.4,
        "level 0.8 (game default)": lambda it: it["level"] == 0.8,
        "level 1.0": lambda it: it["level"] == 1.0,
        "true vs corr1 (1 char)": lambda it: it["ctype"] in ("true", "corr1"),
        "true vs corr2 (word/transpose)": lambda it: it["ctype"] in ("true", "corr2"),
        "OCR readings only": lambda it: it["ctype"] == "ocr",
    }
    res = {}
    for gname, f in groups.items():
        print(f"\n== {gname}")
        print(f"{'variant':12} {'n+':>4} {'n-':>4} {'AUC':>6} {'bestAcc':>7} {'@t':>6} {'TPR@2%FPR':>9} "
              f"{'acc@.25':>7} {'FA@.25':>6} {'acc@.5':>6} {'FA@.5':>6} {'pos_med':>7} {'neg_p90':>7}")
        for v in variants:
            rows = [dict(items[i], p1=sc[v][i]["p1"]) for i in ids if f(items[i])]
            s = summarize(rows)
            res.setdefault(gname, {})[v] = s
            print(f"{v:12} {s['n+']:4} {s['n-']:4} {s['auc']:6.3f} {s['best_acc']:7.3f} {s['best_t']:6.3f} {s['tpr@fpr2%']:9.3f} "
                  f"{s['acc@0.25']:7.3f} {s['fa@0.25']:6.3f} {s['acc@0.5']:6.3f} {s['fa@0.5']:6.3f} {s['pos_med']:7.3f} {s['neg_p90']:7.3f}")
    print("\n== latency / tokens (all paired items)")
    for v in variants:
        ms = [sc[v][i]["ms"] for i in ids]
        tok = [sc[v][i]["tokens"] for i in ids]
        print(f"{v:12} ms median {st.median(ms):7.1f}  p90 {sorted(ms)[int(.9 * len(ms))]:7.1f}  "
              f"tokens mean {st.mean(tok):6.1f}  render px mean {st.mean(sc[v][i]['rw'] * sc[v][i]['rh'] for i in ids):8.0f}")
        res.setdefault("latency", {})[v] = {"ms_median": st.median(ms), "ms_p90": sorted(ms)[int(.9 * len(ms))],
                                            "tokens_mean": st.mean(tok)}
    (HERE / "data" / f"results_{'_'.join(variants)}.json").write_text(json.dumps(res, indent=1))


if __name__ == "__main__":
    main(sys.argv[1:])
