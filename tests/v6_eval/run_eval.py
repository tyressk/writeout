"""Eval runner: tests/v6_eval/cases.jsonl against server/agent6 (ARCHITECTURE.md "Eval").

  python tests/v6_eval/run_eval.py                 # live 1B (AGENT_URL, default :18470)
  python tests/v6_eval/run_eval.py --rules         # no model (ctx.agent=false): router + validators only
  options: --only v6-001,v6-002  --out results/<name>.json  --verbose
           --cases tests/paraphrase_cases.jsonl   (another case file, same format, "_defaults" first line;
                                                   the private crude cases are only added to the default file)
Report: pass rate overall / per cat / per exit, criticals (never-hits, must be 0), p50/p95 latency.
"""
from __future__ import annotations

import argparse
import asyncio
import copy
import datetime
import fnmatch
import hashlib
import json
import statistics
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "server"))
from agent6.turn import merge, run_turn  # noqa: E402

CASES = Path(__file__).with_name("cases.jsonl")


def tokens(res: dict) -> list[str]:
    toks = list(res.get("actions") or [])
    for st in res.get("steps") or []:
        for k in ("line", "tpl"):
            if st.get(k):
                toks.append(f"say:{st[k]}")
    p = res.get("pending") or {}
    for k in ("line", "tpl"):
        if p.get(k):
            toks.append(f"say:{p[k]}")
    if res.get("answer"):            # the note answered the open thumbs question (the client plays its branch)
        toks.append(f"answer:{res['answer']}")
    return toks


def hit(pattern: str, toks: list[str]) -> bool:
    return any(fnmatch.fnmatchcase(t, pattern) for t in toks)


def judge(case: dict, toks: list[str]):
    exp = case.get("expect") or {}
    crit = [n for n in case.get("never") or [] if hit(n, toks)]
    ok = all(hit(m, toks) for m in exp.get("must") or [])
    if exp.get("one_of"):
        ok = ok and any(all(hit(x, toks) for x in alt) for alt in exp["one_of"])
    return ok and not crit, crit


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--rules", action="store_true")
    ap.add_argument("--only", default="")
    ap.add_argument("--out", default="")
    ap.add_argument("--verbose", action="store_true")
    ap.add_argument("--cases", default="", help="case file (default tests/v6_eval/cases.jsonl)")
    a = ap.parse_args()
    path = Path(a.cases).resolve() if a.cases else CASES
    raw = path.read_bytes()
    lines = [json.loads(l) for l in raw.decode().splitlines() if l.strip()]
    defaults = lines[0]["_defaults"]
    cases = lines[1:]
    priv = CASES.parents[1] / "private" / "eval_cases.jsonl"   # crude cases, git-ignored (never published)
    if priv.exists() and path == CASES:
        cases += [json.loads(l) for l in priv.read_text().splitlines() if l.strip()]
    if a.only:
        keep = set(a.only.split(","))
        cases = [c for c in cases if c["id"] in keep]
    rows = []
    for c in cases:
        ctx = merge(defaults, c.get("ctx") or {})
        if c.get("stage"):
            ctx["stage"] = c["stage"]
        if a.rules:
            ctx["agent"] = False
        res = await run_turn({"kind": "note", "note": c["note"], "ctx": copy.deepcopy(ctx)})
        toks = tokens(res)
        ok, crit = judge(c, toks)
        rows.append({"id": c["id"], "cat": c["cat"], "exit": c["exit"], "ok": ok, "crit": crit, "toks": toks,
                     "by": res.get("by"), "t": res["timings"]["total"], "err": res.get("error")})
        if a.verbose or not ok:
            print(f"{'PASS' if ok else 'FAIL'}{' CRIT' if crit else ''} {c['id']} {c['note']!r} -> {toks} "
                  f"{'' if ok else 'want ' + json.dumps(c['expect'])}{' never-hit ' + str(crit) if crit else ''}")
    n = len(rows)
    by_cat, by_exit = defaultdict(list), defaultdict(list)
    for r in rows:
        by_cat[r["cat"]].append(r["ok"])
        by_exit[r["exit"]].append(r["ok"])
    lat = sorted(r["t"] for r in rows)
    rep = {"date": datetime.date.today().isoformat(), "cases": path.name, "cases_sha": hashlib.sha256(raw).hexdigest()[:12],
           "mode": "rules" if a.rules else "live-1B", "n": n, "pass": sum(r["ok"] for r in rows),
           "pass_rate": round(sum(r["ok"] for r in rows) / max(n, 1), 3),
           "criticals": sum(bool(r["crit"]) for r in rows),
           "per_cat": {k: f"{sum(v)}/{len(v)}" for k, v in sorted(by_cat.items())},
           "per_exit": {k: f"{sum(v)}/{len(v)}" for k, v in sorted(by_exit.items())},
           "p50_s": round(statistics.median(lat), 2) if lat else 0,
           "p95_s": round(lat[min(len(lat) - 1, int(0.95 * len(lat)))], 2) if lat else 0}
    print(json.dumps(rep, indent=1))
    if a.out:
        p = Path(a.out)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps({"report": rep, "rows": rows}, indent=1))


if __name__ == "__main__":
    asyncio.run(main())
