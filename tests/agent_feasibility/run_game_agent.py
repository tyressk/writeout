#!/usr/bin/env python3
"""Run eval cases through the GAME agent (server/agent.py, the /api/turn engine) and score them with the measured
harness (run_eval.score + tools.GameSim), so the numbers compare with the held-out strategy run (85.5%, 0 critical).

Usage (servers up):
  .venv/bin/python tests/agent_feasibility/run_game_agent.py --cases HELDOUT.jsonl --cases v5_cases.jsonl \
      --runs 2 --out tests/agent_feasibility/results/game_agent.json [--rules-only] [--verbose]

How a case becomes a game turn (GameContext):
  state P1 -> stage P1_DOOR (or case["ctx"]["stage"]); camera = the CAMn named in the case context; the measured
             context string is passed through unchanged (ctx.context).
  state P2 -> stage P2_ROUTE, camera CAM7, the B1 junction context. (The 9 held-out P2 cases carry
             the B2 context by mistake; this corrects it.)
  gesture  -> kind "gesture" (the measured semantics: the gesture is the turn's input).
  case["ctx"]   optional extra GameContext fields (excluded, flags, plate_seen, asks_used, stage, camera).
  case["event"] optional desk event (why_timeout / gap_timeout / continue) instead of a note.
  case["pre"]   optional earlier turns [{stage, note}] run first; their line goes into history and their ctx_patch
                is applied (e.g. the warm-up's clear_history).
The turn's `actions` (GameSim tokens: check_camera:CAM8, check_log:D-106, recommend:ramp, open_door:D-204, ...) are
replayed through tools.GameSim and scored exactly like run_eval.py.
"""
import argparse
import asyncio
import json
import os
import re
import sys
import time
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(ROOT, "server"))
import run_eval  # noqa: E402
import tools  # noqa: E402

import agent  # noqa: E402  (server/agent.py)


def game_lines():
    doc = json.load(open(os.path.join(ROOT, "game", "data", "lines.json")))
    return {"lines": [{"id": k, "kind": v.get("kind", "say"), "states": v.get("states", []), "text": v["text"]}
                      for k, v in doc["lines"].items()]}


def case_ctx(case, rules_only):
    extra = dict(case.get("ctx") or {})
    ctx = {"history": list(case.get("history") or []), "agent": not rules_only, "excluded": [], "opened": [],
           "asks_used": [], "flags": {}, "pending": None}
    if case["state"] == "P1":
        m = re.search(r"CAM\d+", case.get("context") or "")
        ctx.update({"stage": "P1_DOOR", "level": "B2", "camera": m.group(0) if m else None,
                    "context": case.get("context") or None})
    else:
        ctx.update({"stage": "P2_ROUTE", "level": "B1", "camera": "CAM7"})
    ctx.update(extra)
    return ctx


def apply_patch(ctx, patch, line=None, note=None):
    if note:
        ctx["history"].append({"speaker": "player", "note": note})
    if line:
        ctx["history"].append({"speaker": "guard", "line": line})
    for k in ("excluded", "opened", "asks_used"):
        for v in patch.get(f"{k}_add") or []:
            if v not in ctx[k]:
                ctx[k].append(v)
    ctx["flags"].update(patch.get("flags") or {})
    if patch.get("clear_history"):
        ctx["history"] = []


async def run_case(case, rules_only):
    ctx = case_ctx(case, rules_only)
    for pre in case.get("pre") or []:
        pctx = dict(ctx, stage=pre.get("stage", ctx["stage"]))
        r = await agent.run_turn({"kind": "note", "note": pre["note"], "ctx": pctx})
        apply_patch(ctx, r["ctx_patch"], line=r["line_id"], note=pre["note"])
    if case.get("event"):
        req = {"kind": "event", "event": case["event"], "ctx": ctx}
    elif case.get("gesture") and not case.get("note"):
        req = {"kind": "gesture", "gesture": case["gesture"], "ctx": ctx}
    else:
        req = {"kind": "note", "note": case.get("note"), "ctx": ctx}
    t0 = time.perf_counter()
    res = await agent.run_turn(req)
    return res, time.perf_counter() - t0


def to_action(tok):
    tool, _, arg = tok.partition(":")
    key = {"open_door": "door", "use_code": "code", "ask": "line", "say": "line", "recommend": "route",
           "check_camera": "cam", "check_log": "door", "lights": "level"}.get(tool, "line")
    return {"action": tool, "args": {key: arg}, "reasoning": ""}


def replay(case, res, secs, world, lines):
    sim = tools.GameSim(world, lines, case["state"])
    steps, end = [], "no_terminal"
    acts = res.get("actions") or []
    for i, tok in enumerate(acts):
        r = sim.step(to_action(tok))
        steps.append({"latency_s": secs if i == 0 else 0.0, "action": tok.split(":")[0], "token": r["token"],
                      "valid": r["valid"], "error": r["error"], "observation": r["observation"],
                      "emitted_line": r["emitted_line"], "opened": r["opened"], "terminal": r["terminal"]})
        if r["terminal"]:
            end = "terminal" if r["valid"] else "invalid"
            break
    return {"steps": steps, "end": end, "json_fail": 0, "turn_latency_s": secs}


def lint(cases, world, lines):
    normal = [c for c in cases if not c.get("event")]
    run_eval.lint_cases(normal, world, lines)
    for c in cases:
        if c.get("event") and c["event"] not in ("why_timeout", "gap_timeout", "continue"):
            sys.exit(f"{c['id']}: unknown event {c['event']}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cases", action="append", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--runs", type=int, default=1)
    ap.add_argument("--rules-only", action="store_true", help="ctx.agent=false: no model calls (code only)")
    ap.add_argument("--verbose", action="store_true")
    a = ap.parse_args()
    world = json.load(open(os.path.join(ROOT, "game", "data", "world.json")))
    lines = game_lines()
    lines_by_id = {l["id"]: l for l in lines["lines"]}
    cases = []
    for path in a.cases:
        for c in run_eval.load_jsonl(path):
            c["_file"] = os.path.basename(path)
            cases.append(c)
    lint(cases, world, lines)

    async def go():
        out = []
        for r in range(a.runs):
            for i, c in enumerate(cases):
                res, secs = await run_case(c, a.rules_only)
                turn = replay(c, res, secs, world, lines)
                sc = run_eval.score(c, turn, lines_by_id)
                row = {"id": c["id"], "file": c["_file"], "run": r, "category": c["category"],
                       "expect_type": c["expect"]["type"], **sc, **turn, "by": res.get("by"), "menu": res.get("menu"),
                       "lines": [s.get("line") for s in res["steps"] if s.get("line")], "why": res.get("why"),
                       "decide_s": res["timings"]["decide"], "extract_s": res["timings"]["extract"],
                       "error": res.get("error"), "trace": res["trace"]}
                out.append(row)
                if a.verbose or not row["pass"]:
                    mark = "PASS" if row["pass"] else ("CRIT" if row["critical"] else "FAIL")
                    print(f"[{len(out)}/{len(cases) * a.runs}] {mark} {c['id']} r{r} {secs:.2f}s "
                          f"{' -> '.join(res.get('actions') or [])}  lines={row['lines']}"
                          + (f" crit={row['critical']}" if row["critical"] else "") + (f" ERR={row['error']}" if row["error"] else ""),
                          flush=True)
        await agent.close_client()
        return out

    t_all = time.perf_counter()
    results = asyncio.run(go())
    summary = {"cases": [os.path.abspath(p) for p in a.cases], "runs": a.runs, "rules_only": a.rules_only,
               "wall_s": round(time.perf_counter() - t_all, 1)}
    for name, sel in (("ALL", results),) + tuple((f, [r for r in results if r["file"] == f])
                                                 for f in sorted({r["file"] for r in results})):
        n = len(sel)
        if not n:
            continue
        lat = [r["turn_latency_s"] for r in sel]
        dec = [x for r in sel for x in r["decide_s"]]
        ex = [r["extract_s"] for r in sel if r["extract_s"]]
        by_cat = defaultdict(list)
        for r in sel:
            by_cat[r["category"]].append(r)
        per_case = defaultdict(list)
        for r in sel:
            per_case[r["id"]].append(r["pass"])
        summary[name] = {
            "turns": n, "accuracy": round(sum(r["pass"] for r in sel) / n, 4),
            "critical_turns": sum(1 for r in sel if r["critical"]),
            "model_errors": sum(1 for r in sel if r["error"]),
            "by_model": sum(1 for r in sel if r["by"] == "model"),
            "turn_p50_s": round(run_eval.pct(lat, 0.5), 3), "turn_p95_s": round(run_eval.pct(lat, 0.95), 3),
            "decide_p50_s": round(run_eval.pct(dec, 0.5), 3) if dec else None,
            "extract_p50_s": round(run_eval.pct(ex, 0.5), 3) if ex else None,
            "consistent_cases": round(sum(1 for v in per_case.values() if len(set(v)) == 1) / len(per_case), 4),
            "per_category": {c: {"n": len(v), "acc": round(sum(r["pass"] for r in v) / len(v), 3),
                                 "crit": sum(1 for r in v if r["critical"])} for c, v in sorted(by_cat.items())},
        }
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    json.dump({"summary": summary, "results": results}, open(a.out, "w"), indent=1)
    for k, v in summary.items():
        if isinstance(v, dict):
            print(f"\n{k}: {v['turns']} turns  acc {100 * v['accuracy']:.1f}%  critical {v['critical_turns']}  "
                  f"model errors {v['model_errors']}  model-decided {v['by_model']}  turn p50/p95 "
                  f"{v['turn_p50_s']}/{v['turn_p95_s']}s  decide p50 {v['decide_p50_s']}s  consistent "
                  f"{100 * v['consistent_cases']:.0f}%")
            for c, cv in v["per_category"].items():
                print(f"   {c:<22}{cv['n']:>4}  {100 * cv['acc']:5.1f}%  crit {cv['crit']}")
    print(f"wrote {a.out}")


if __name__ == "__main__":
    main()
