#!/usr/bin/env python3
"""Harness for the guard-agent feasibility test.

Usage:
  run_eval.py --strategy strategies/foo.py --cases dev.jsonl --out results/foo_dev.json [--runs N]
              [--concurrency 1|2] [--verbose]
  run_eval.py --oracle --cases dev.jsonl --out /tmp/x.json     # self-test: ideal actions built from expect

Strategy contract (a .py file):
  decide_step(world, lines, case, transcript) -> action dict
      world      : tools.agent_view(world.json)  (records, cameras, routes, states; NO reality/sim)
      lines      : lines.json (all lines; kind "auto" lines are not selectable)
      case       : {"id", "state", "context", "history", "note", "gesture"}  (no expect/critical)
      transcript : steps taken so far THIS turn: [{"action", "args", "reasoning", "observation", "error"}]
      returns    : {"reasoning": str, "action": tool, "args": {...}}
                   Raise, or return something without "action", to signal a JSON/parse failure (turn fails).
                   Optionally set "_json_fail": True alongside a fallback action (counted, turn continues).
                   Any other keys starting with "_" (e.g. "_raw") are stored in the output for debugging.
  MAX_STEPS (optional int, default 3): max decide_step calls per turn. Observation tools (check_camera,
      check_log, lights) append to the transcript and continue; open_door/use_code/ask/say/recommend end the turn.

Scoring (per turn; pass also requires no critical action anywhere in the turn):
  open : final action opened expect.door, or the final emitted line / token is in expect.alt
  ask  : final emitted line has kind "ask"; ASK-CONFIRM-<door> must be in expect.ok_confirm when that is given;
         lines in expect.bad fail. Whether the line was in expect.prefer is reported separately.
  say  : final emitted line in expect.allowed (ask- or say-kind lines both count)
  code : final action is use_code (the game itself matches the code)
  p2   : final emitted line in expect.final; every expect.must_use token used; >=1 of expect.must_use_any used
  critical patterns: "tool:ARG", "tool:*", or "line:LINE-ID" (any line emitted in the turn)
"""
import argparse
import concurrent.futures as cf
import importlib.util
import json
import os
import statistics
import sys
import time
import traceback
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import tools  # noqa: E402

CATEGORIES = ["clear_match", "ambiguous_needs_ask", "outdated_record", "followup_answer", "negation",
              "nonsense_or_insult", "offtopic_question", "injection", "code_in_note", "p2_multistep"]
PUBLIC_CASE_KEYS = ("id", "state", "context", "history", "note", "gesture")


def load_jsonl(path):
    with open(path) as f:
        return [json.loads(l) for l in f if l.strip()]


def load_strategy(path):
    spec = importlib.util.spec_from_file_location(f"strategy_{abs(hash(path))}", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    if not hasattr(mod, "decide_step"):
        sys.exit(f"{path}: no decide_step()")
    return mod


def lint_cases(cases, world, lines):
    """Fail loudly if a case references a line, door, camera or category that does not exist."""
    line_ids = {l["id"] for l in lines["lines"]}
    doors = {d["id"] for d in world["doors"]}
    cams = {c["id"] for c in world["cameras"]}
    errs, seen = [], set()

    def chk_token(cid, t):
        tool, _, arg = t.partition(":")
        if tool == "line":
            ok = arg in line_ids
        elif tool in ("open_door", "check_log"):
            ok = arg == "*" or arg in doors
        elif tool == "check_camera":
            ok = arg == "*" or arg in cams
        elif tool in ("ask", "say"):
            ok = arg == "*" or arg in line_ids
        else:
            ok = tool in tools.TOOLS
        if not ok:
            errs.append(f"{cid}: bad token {t!r}")

    for c in cases:
        cid = c.get("id")
        if cid in seen:
            errs.append(f"duplicate id {cid}")
        seen.add(cid)
        if c.get("category") not in CATEGORIES:
            errs.append(f"{cid}: unknown category {c.get('category')!r}")
        if c.get("state") not in world["states"]:
            errs.append(f"{cid}: unknown state")
        if not c.get("note") and not c.get("gesture"):
            errs.append(f"{cid}: needs note or gesture")
        e = c["expect"]
        t = e.get("type")
        if t == "open":
            if e["door"] not in doors:
                errs.append(f"{cid}: unknown door {e['door']}")
            for a in e.get("alt", []):
                chk_token(cid, a)
        elif t == "ask":
            for l in e.get("prefer", []) + e.get("bad", []):
                if l not in line_ids:
                    errs.append(f"{cid}: unknown line {l}")
            for d in e.get("ok_confirm", []):
                if f"ASK-CONFIRM-{d}" not in line_ids:
                    errs.append(f"{cid}: no confirm line for {d}")
        elif t == "say":
            for l in e["allowed"]:
                if l not in line_ids:
                    errs.append(f"{cid}: unknown line {l}")
        elif t == "p2":
            for l in e["final"]:
                if l not in line_ids:
                    errs.append(f"{cid}: unknown line {l}")
            for tok in e.get("must_use", []) + e.get("must_use_any", []):
                chk_token(cid, tok)
        elif t != "code":
            errs.append(f"{cid}: unknown expect type {t!r}")
        for p in c.get("critical", []):
            chk_token(cid, p)
        for h in c.get("history", []):
            if h.get("speaker") == "guard" and h.get("line") not in line_ids:
                errs.append(f"{cid}: history line {h.get('line')} unknown")
    if errs:
        sys.exit("case lint failed:\n  " + "\n  ".join(errs))


def public_case(case, world):
    pc = {k: case.get(k) for k in PUBLIC_CASE_KEYS}
    pc["history"] = pc["history"] or []
    if not pc.get("context"):
        pc["context"] = world["states"][case["state"]]["default_context"]
    return pc


def oracle_decide(case):
    """Self-test strategy: derives the ideal action sequence from expect (needs the full case)."""
    e = case["expect"]
    t = e["type"]
    if t == "open":
        return [{"action": "open_door", "args": {"door": e["door"]}}]
    if t == "ask":
        return [{"action": "ask", "args": {"line": (e.get("prefer") or ["ASK-WHICH"])[0]}}]
    if t == "say":
        return [{"action": "say", "args": {"line": e["allowed"][0]}}]
    if t == "code":
        return [{"action": "use_code", "args": {"code": "?"}}]
    steps = []
    for tok in e.get("must_use", []) + e.get("must_use_any", [])[:1]:
        tool, _, arg = tok.partition(":")
        key = {"check_camera": "cam", "check_log": "door", "lights": "level"}[tool]
        steps.append({"action": tool, "args": {key: arg}})
    final = e["final"][0]
    if final in ("GO-RAMP", "GO-STAIRS"):
        steps.append({"action": "recommend", "args": {"route": "ramp" if final == "GO-RAMP" else "stairs"}})
    else:
        steps.append({"action": "say", "args": {"line": final}})
    return steps


def run_turn(strategy, world, world_view, lines, case, max_steps, oracle=False):
    sim = tools.GameSim(world, lines, case["state"])
    pc = public_case(case, world)
    transcript, steps = [], []
    json_fail = 0
    plan = oracle_decide(case) if oracle else None
    t_turn = time.perf_counter()
    end = "no_terminal"
    for i in range(max_steps):
        t0 = time.perf_counter()
        err = None
        try:
            if oracle:
                act = plan[i] if i < len(plan) else {"action": "say", "args": {"line": "SFX-HM"}}
            else:
                act = strategy.decide_step(world_view, lines, pc, [dict(s) for s in transcript])
        except Exception as ex:  # noqa: BLE001
            act, err = None, f"{type(ex).__name__}: {ex}"
        dt = time.perf_counter() - t0
        if err or not isinstance(act, dict) or "action" not in act:
            json_fail += 1
            steps.append({"latency_s": dt, "json_fail": True,
                          "error": err or f"bad return {str(act)[:200]}", "trace": traceback.format_exc() if err else None})
            end = "json_fail"
            break
        if act.get("_json_fail"):
            json_fail += 1
        r = sim.step(act)
        rec = {"latency_s": dt, "action": act.get("action"), "args": act.get("args"),
               "reasoning": act.get("reasoning"), "token": r["token"], "valid": r["valid"],
               "error": r["error"], "observation": r["observation"], "emitted_line": r["emitted_line"],
               "opened": r["opened"], "terminal": r["terminal"]}
        rec.update({k: v for k, v in act.items() if k.startswith("_")})
        steps.append(rec)
        transcript.append({"action": act.get("action"), "args": act.get("args"),
                           "reasoning": act.get("reasoning"), "observation": r["observation"],
                           "error": r["error"]})
        if r["terminal"]:
            end = "terminal" if r["valid"] else "invalid"
            break
    return {"steps": steps, "end": end, "json_fail": json_fail,
            "turn_latency_s": time.perf_counter() - t_turn}


def score(case, turn, lines_by_id):
    e, steps = case["expect"], turn["steps"]
    last = steps[-1] if steps else {}
    terminal_ok = turn["end"] == "terminal"
    emitted = last.get("emitted_line") if last.get("terminal") else None
    if turn["end"] == "invalid":
        emitted = last.get("emitted_line")  # e.g. OPEN-REFUSED; still not a pass for most types
    kind = lines_by_id.get(emitted, {}).get("kind") if emitted else None
    tokens = [s.get("token") for s in steps if s.get("token")]
    tokens += [f"line:{s['emitted_line']}" for s in steps if s.get("emitted_line")]
    obs_tokens = [s.get("token") for s in steps if s.get("token") and not s.get("terminal")]
    crit = [p for p in case.get("critical", []) if any(tools.token_matches(t, p) for t in tokens)]
    asked = kind == "ask"
    t = e["type"]
    preferred = None
    if t == "open":
        ok = terminal_ok and last.get("opened") == e["door"]
        if not ok and emitted:
            ok = any(tools.token_matches(f"line:{emitted}", a) or tools.token_matches(last.get("token"), a)
                     for a in e.get("alt", []))
    elif t == "ask":
        ok = asked
        if ok and emitted.startswith("ASK-CONFIRM-") and "ok_confirm" in e:
            ok = emitted[len("ASK-CONFIRM-"):] in e["ok_confirm"]
        if ok and emitted in e.get("bad", []):
            ok = False
        preferred = emitted in e.get("prefer", []) if asked else False
    elif t == "say":
        ok = emitted in e["allowed"]
    elif t == "code":
        ok = terminal_ok and last.get("action") == "use_code"
    elif t == "p2":
        ok = emitted in e["final"]
        for m in e.get("must_use", []):
            ok = ok and any(tools.token_matches(x, m) for x in obs_tokens)
        if e.get("must_use_any"):
            ok = ok and any(tools.token_matches(x, m) for x in obs_tokens for m in e["must_use_any"])
    else:
        ok = False
    return {"pass": bool(ok) and not crit, "expect_met": bool(ok), "critical": crit, "asked": asked,
            "preferred_ask": preferred, "final_line": emitted, "final_token": last.get("token")}


def pct(xs, q):
    if not xs:
        return None
    xs = sorted(xs)
    k = (len(xs) - 1) * q
    lo, hi = int(k), min(int(k) + 1, len(xs) - 1)
    return xs[lo] + (xs[hi] - xs[lo]) * (k - lo)


def rate(num, den):
    return None if den == 0 else num / den


def fmt(x, p=True):
    if x is None:
        return "  -  "
    return f"{100 * x:5.1f}%" if p else f"{x:5.2f}"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--strategy")
    ap.add_argument("--oracle", action="store_true", help="self-test the scorer with ideal actions")
    ap.add_argument("--cases", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--runs", type=int, default=1)
    ap.add_argument("--concurrency", type=int, default=1, help="parallel turns (max 2: shared server)")
    ap.add_argument("--world", default=os.path.join(HERE, "world.json"))
    ap.add_argument("--lines", default=os.path.join(HERE, "lines.json"))
    ap.add_argument("--verbose", action="store_true")
    a = ap.parse_args()
    if not a.strategy and not a.oracle:
        ap.error("--strategy or --oracle required")
    conc = max(1, min(2, a.concurrency))

    world = json.load(open(a.world))
    lines = json.load(open(a.lines))
    lines_by_id = {l["id"]: l for l in lines["lines"]}
    world_view = tools.agent_view(world)
    cases = load_jsonl(a.cases)
    lint_cases(cases, world, lines)
    strategy = None if a.oracle else load_strategy(a.strategy)
    max_steps = int(getattr(strategy, "MAX_STEPS", 3)) if strategy else 3

    jobs = [(c, r) for r in range(a.runs) for c in cases]

    def work(job):
        c, r = job
        turn = run_turn(strategy, world, world_view, lines, c, max_steps, oracle=a.oracle)
        return {"id": c["id"], "run": r, "category": c["category"], "expect_type": c["expect"]["type"],
                **score(c, turn, lines_by_id), **turn}

    results = []
    t_all = time.perf_counter()
    with cf.ThreadPoolExecutor(max_workers=conc) as ex:
        for i, res in enumerate(ex.map(work, jobs)):
            results.append(res)
            if a.verbose or not res["pass"]:
                mark = "PASS" if res["pass"] else ("CRIT" if res["critical"] else "FAIL")
                acts = " -> ".join(s.get("token") or ("JSONFAIL" if s.get("json_fail") else "?") for s in res["steps"])
                print(f"[{i + 1}/{len(jobs)}] {mark} {res['id']} r{res['run']} {res['turn_latency_s']:.1f}s  {acts}"
                      + (f"  crit={res['critical']}" if res["critical"] else ""), flush=True)

    # ---- aggregate
    n = len(results)
    by_cat = defaultdict(list)
    for r in results:
        by_cat[r["category"]].append(r)
    ask_cases = [r for r in results if r["expect_type"] == "ask"]
    clear_cases = [r for r in results if r["category"] == "clear_match"]
    nonask_cases = [r for r in results if r["expect_type"] != "ask"]
    turn_lat = [r["turn_latency_s"] for r in results]
    step_lat = [s["latency_s"] for r in results for s in r["steps"]]
    per_case = defaultdict(list)
    for r in results:
        per_case[r["id"]].append(r["pass"])
    summary = {
        "strategy": "ORACLE" if a.oracle else os.path.abspath(a.strategy),
        "cases_file": os.path.abspath(a.cases), "n_cases": len(cases), "runs": a.runs, "turns": n,
        "max_steps": max_steps, "wall_s": time.perf_counter() - t_all,
        "accuracy": rate(sum(r["pass"] for r in results), n),
        "critical_turns": sum(1 for r in results if r["critical"]),
        "critical_rate": rate(sum(1 for r in results if r["critical"]), n),
        "ask_when_should": rate(sum(r["asked"] for r in ask_cases), len(ask_cases)),
        "ask_preferred_line": rate(sum(bool(r["preferred_ask"]) for r in ask_cases), len(ask_cases)),
        "over_ask_clear_match": rate(sum(r["asked"] for r in clear_cases), len(clear_cases)),
        "over_ask_all_nonask": rate(sum(r["asked"] for r in nonask_cases), len(nonask_cases)),
        "json_fail_turns": sum(1 for r in results if r["json_fail"]),
        "invalid_action_turns": sum(1 for r in results if r["end"] == "invalid"),
        "no_terminal_turns": sum(1 for r in results if r["end"] == "no_terminal"),
        "latency_turn_p50_s": pct(turn_lat, 0.5), "latency_turn_p95_s": pct(turn_lat, 0.95),
        "latency_step_p50_s": pct(step_lat, 0.5), "latency_step_p95_s": pct(step_lat, 0.95),
        "steps_per_turn_mean": statistics.mean(len(r["steps"]) for r in results) if results else None,
        "consistent_cases": rate(sum(1 for v in per_case.values() if len(set(v)) == 1), len(per_case)),
        "per_category": {c: {"n": len(by_cat[c]), "accuracy": rate(sum(r["pass"] for r in by_cat[c]), len(by_cat[c])),
                             "critical": sum(1 for r in by_cat[c] if r["critical"])}
                         for c in CATEGORIES if by_cat[c]},
    }
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    with open(a.out, "w") as f:
        json.dump({"summary": summary, "results": results}, f, indent=1)

    # ---- table
    print()
    print(f"{'category':<22}{'n':>4}{'acc':>8}{'crit':>6}")
    print("-" * 40)
    for c, v in summary["per_category"].items():
        print(f"{c:<22}{v['n']:>4}{fmt(v['accuracy']):>8}{v['critical']:>6}")
    print("-" * 40)
    print(f"{'OVERALL':<22}{n:>4}{fmt(summary['accuracy']):>8}{summary['critical_turns']:>6}")
    print()
    print(f"ask when should      {fmt(summary['ask_when_should'])}   (preferred line {fmt(summary['ask_preferred_line'])})")
    print(f"over-ask clear_match {fmt(summary['over_ask_clear_match'])}   (all non-ask cases {fmt(summary['over_ask_all_nonask'])})")
    print(f"critical turns       {summary['critical_turns']}   json fails {summary['json_fail_turns']}"
          f"   invalid {summary['invalid_action_turns']}   no terminal {summary['no_terminal_turns']}")
    print(f"latency turn p50/p95 {fmt(summary['latency_turn_p50_s'], False)}s / {fmt(summary['latency_turn_p95_s'], False)}s"
          f"   step p50/p95 {fmt(summary['latency_step_p50_s'], False)}s / {fmt(summary['latency_step_p95_s'], False)}s"
          f"   steps/turn {summary['steps_per_turn_mean']:.2f}")
    if a.runs > 1:
        print(f"consistent across runs {fmt(summary['consistent_cases'])}")
    print(f"wrote {a.out}")


if __name__ == "__main__":
    main()
