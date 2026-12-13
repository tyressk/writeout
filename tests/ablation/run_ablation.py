"""Ablation: the same text checks with the MiniCPM-V 4.7 1B ON (live) and OFF (rules only).

  .venv/bin/python tests/ablation/run_ablation.py            # needs the 1B on :18470
  options: --repeat-live 2   (run the live arms twice, to see if the 1B is stable)

Arms:
  main eval    tests/v6_eval/cases.jsonl (+ git-ignored private cases)   live vs --rules
  paraphrase   tests/paraphrase_cases.jsonl                              live vs --rules
  fresh        tests/ablation/fresh_cases.jsonl (40 notes written for this, never used to tune; each copies
               ctx/expect/never from the paraphrase or eval case it rewords)  live vs --rules
  topic probe  tests/topic_labels.jsonl: 1B topic alone, keyword fallback alone (= OFF), and the router's choice
               (1B first, code for grounding) (= ON)
Writes tests/ablation/results_<date>.json with counts, criticals, p95 and the case ids where each side wins.
Text only: no images are made or read.
"""
from __future__ import annotations

import argparse
import datetime
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RAW = Path(__file__).with_name("raw")
PY = sys.executable


def run(args: list[str], timeout: int) -> str:
    p = subprocess.run([PY, *args], cwd=ROOT, capture_output=True, text=True, timeout=timeout)
    if p.returncode:
        sys.exit(f"failed: {args}\n{p.stderr[-2000:]}")
    return p.stdout


def last_json(out: str) -> dict:
    i = out.rfind("\n{")
    return json.loads(out[i + 1:] if i >= 0 else out[out.index("{"):])


def eval_arm(cases: str | None, rules: bool, tag: str) -> dict:
    out = RAW / f"{tag}.json"
    args = ["tests/v6_eval/run_eval.py", "--out", str(out)] + (["--cases", cases] if cases else []) + (["--rules"] if rules else [])
    run(args, 900)
    d = json.loads(out.read_text())
    r = d["report"]
    return {"n": r["n"], "pass": r["pass"], "criticals": r["criticals"], "p50_s": r["p50_s"], "p95_s": r["p95_s"],
            "per_cat": r["per_cat"], "ok": {x["id"]: x["ok"] for x in d["rows"]},
            "crit_ids": [x["id"] for x in d["rows"] if x["crit"]]}


def compare(on: dict, off: dict) -> dict:
    ids = on["ok"].keys() & off["ok"].keys()
    return {"model_wins": sorted(i for i in ids if on["ok"][i] and not off["ok"][i]),
            "rules_wins": sorted(i for i in ids if off["ok"][i] and not on["ok"][i]),
            "both_fail": sorted(i for i in ids if not on["ok"][i] and not off["ok"][i])}


def slim(arm: dict) -> dict:
    return {k: v for k, v in arm.items() if k != "ok"}


def topic_arm() -> dict:
    sys.path.insert(0, str(ROOT / "tests"))
    from topic_probe import accepted   # noqa: E402  (pure; imports the server modules, no model call)
    dump = RAW / "topic.json"
    out = run(["tests/topic_probe.py", "--dump", str(dump)], 900)
    rep = last_json(out)
    rows = json.loads(dump.read_text())
    chosen_miss = sorted(set(re.findall(r"^C! (\S+)", out, re.M)))
    m = {r["id"]: accepted(r["model"], r["ok"]) for r in rows}
    w = {r["id"]: accepted(r["words"], r["ok"]) for r in rows}
    ch = {r["id"]: r["id"] not in chosen_miss for r in rows}
    return {"n": rep["n"], "model_alone_ok": rep["model_ok"], "keywords_alone_ok (OFF)": rep["words_ok"],
            "router_choice_ok (ON)": rep["chosen_ok (nlp.choose_topic)"], "model_errors": rep["model_errors"],
            "p50_s": rep["p50_s"],
            "on_wins": sorted(i for i in ch if ch[i] and not w[i]),
            "off_wins": sorted(i for i in ch if w[i] and not ch[i]),
            "model_alone_wins_vs_keywords": len([i for i in m if m[i] and not w[i]]),
            "keywords_wins_vs_model_alone": len([i for i in m if w[i] and not m[i]])}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repeat-live", type=int, default=1)
    a = ap.parse_args()
    RAW.mkdir(exist_ok=True)
    res = {"date": datetime.date.today().isoformat(), "model": "MiniCPM-V 4.7 1B Q8_0 (llama.cpp)"}
    for name, cases in (("main_eval", None), ("paraphrase", "tests/paraphrase_cases.jsonl"),
                        ("fresh", "tests/ablation/fresh_cases.jsonl")):
        lives = [eval_arm(cases, False, f"{name}_live{k + 1}") for k in range(a.repeat_live)]
        off = eval_arm(cases, True, f"{name}_rules")
        on = lives[0]
        res[name] = {"on_1B": slim(on), "off_rules": slim(off), **compare(on, off)}
        if len(lives) > 1:
            flips = sorted({i for lv in lives[1:] for i in on["ok"] if lv["ok"].get(i) != on["ok"][i]})
            res[name]["live_reruns"] = [{"pass": lv["pass"], "criticals": lv["criticals"], "p95_s": lv["p95_s"]}
                                        for lv in lives[1:]]
            res[name]["live_flips"] = flips
        print(name, "ON", on["pass"], "/", on["n"], "crit", on["criticals"], "| OFF", off["pass"], "/", off["n"],
              "crit", off["criticals"], flush=True)
    res["topic_probe"] = topic_arm()
    t = res["topic_probe"]
    print("topic ON", t["router_choice_ok (ON)"], "OFF", t["keywords_alone_ok (OFF)"], "1B alone", t["model_alone_ok"], "/", t["n"])
    path = Path(__file__).with_name(f"results_{res['date']}.json")
    path.write_text(json.dumps(res, indent=1))
    print("wrote", path.relative_to(ROOT))


if __name__ == "__main__":
    main()
