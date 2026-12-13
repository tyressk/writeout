"""Paired cluster bootstrap (resample source images) of AUC and accept-rate differences B - A.

Usage: python bootstrap.py A B [groupfilter]   groupfilter: all | real | syn
"""
from __future__ import annotations

import json
import random
import sys
from pathlib import Path

from analyze import auc

HERE = Path(__file__).resolve().parent


def main(a: str, b: str, g: str = "all", reps: int = 1000) -> None:
    items = {json.loads(l)["id"]: json.loads(l) for l in open(HERE / "data" / "items.jsonl")}
    sa = {json.loads(l)["id"]: json.loads(l)["p1"] for l in open(HERE / "data" / f"scores_{a}.jsonl")}
    sb = {json.loads(l)["id"]: json.loads(l)["p1"] for l in open(HERE / "data" / f"scores_{b}.jsonl")}
    keep = {"all": lambda it: True, "real": lambda it: it["kind"] in ("photo", "crop"),
            "syn": lambda it: it["kind"] not in ("photo", "crop")}[g]
    ids = [i for i in items if i in sa and i in sb and keep(items[i])]
    clusters: dict[str, list[str]] = {}
    for i in ids:
        clusters.setdefault(items[i]["src"], []).append(i)
    keys = list(clusters)
    rng = random.Random(0)

    def stats(sel):
        pa = [sa[i] for i in sel if items[i]["label"] == 1]; na = [sa[i] for i in sel if items[i]["label"] == 0]
        pb = [sb[i] for i in sel if items[i]["label"] == 1]; nb = [sb[i] for i in sel if items[i]["label"] == 0]
        return (auc(pb, nb) - auc(pa, na),
                sum(x >= .25 for x in pb) / len(pb) - sum(x >= .25 for x in pa) / len(pa),
                sum(x >= .25 for x in nb) / len(nb) - sum(x >= .25 for x in na) / len(na))

    point = stats(ids)
    boots = []
    for _ in range(reps):
        sel = [i for k in (rng.choice(keys) for _ in keys) for i in clusters[k]]
        try:
            boots.append(stats(sel))
        except ZeroDivisionError:
            pass
    for j, name in enumerate(["AUC diff", "accept-correct@0.25 diff", "accept-wrong@0.25 diff"]):
        v = sorted(x[j] for x in boots if x[j] == x[j])
        lo, hi = v[int(.025 * len(v))], v[int(.975 * len(v)) - 1]
        print(f"{g:4} {b} - {a}: {name:26} {point[j]:+.4f}  95% CI [{lo:+.4f}, {hi:+.4f}]  (clusters={len(keys)})")


if __name__ == "__main__":
    main(*sys.argv[1:4])
