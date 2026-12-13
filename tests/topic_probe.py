"""Topic probe: how well does the 1B EXTRACT 'about' field route notes, next to the keyword fallback?

  .venv/bin/python tests/topic_probe.py            # live 1B (AGENT_URL, default :18470)
  options: --only id1,id2  --show-ok

Labels: tests/topic_labels.jsonl (ok = acceptable topics, FREE = any non-building topic, * = any).
Prints the accuracy of the 1B topic alone, of the keyword fallback alone and of nlp.choose_topic (the router's
choice: 1B first, code for grounding and measured-unsure labels), with the misses, so each routing decision
(model vs code) is made with numbers. M! = 1B miss, K! = keyword miss, C! = chosen miss. Text only; no images.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import statistics
import sys
import time
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))
import agent as V5  # noqa: E402
from agent6 import data as D  # noqa: E402
from agent6 import nlp as N  # noqa: E402


def accepted(topic: str | None, ok: list) -> bool:
    if "*" in ok:
        return True
    t = topic or "other"
    return t in ok or ("FREE" in ok and t not in N.GAME_TOPICS)


async def one(sem, lab):
    hist = lab.get("history") or []
    earlier = [h["note"] for h in hist if isinstance(h, dict) and h.get("note")][-3:]
    last = next((h.get("line") for h in reversed(hist) if isinstance(h, dict) and h.get("line")), None)
    guard = D.LINES.get(last, {}).get("text") if last else None
    if last and guard is None and last in D.TPL and not D.TPL[last]["slots"]:   # e.g. NEED-NUMBER (no slots)
        guard = D.TPL[last]["text"][0]
    async with sem:
        t0 = time.perf_counter()
        ex, _, err = await V5.model_json(N.extract_messages(earlier, guard, lab["note"]), N.SCHEMA, max_tokens=160)
        secs = time.perf_counter() - t0
    return (N.clean(ex) if ex is not None else None), err, secs


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="")
    ap.add_argument("--show-ok", action="store_true")
    ap.add_argument("--dump", default="", help="write every row (id, ok, model topic, act, p, words) as JSON")
    a = ap.parse_args()
    labs = [json.loads(l) for l in (ROOT / "tests/topic_labels.jsonl").read_text().splitlines()[1:] if l.strip()]
    if a.only:
        keep = set(a.only.split(","))
        labs = [x for x in labs if x["id"] in keep]
    sem = asyncio.Semaphore(2)
    res = await asyncio.gather(*(one(sem, x) for x in labs))
    m_ok = k_ok = errs = c_ok = 0
    sim = []
    m_miss, k_miss = Counter(), Counter()
    lat = []
    for lab, (ex, err, secs) in zip(labs, res):
        lat.append(secs)
        raw = lab["note"]
        kw, _ = N.fallback_about(raw, N.norm(raw))
        if kw is None and N.DOORWORD_RE.search(raw):
            kw = "door"        # the fallback router sends door words to the door matcher
        mt = ex["about"] if ex else None
        if ex is None:
            errs += 1
        mo, ko = accepted(mt, lab["ok"]), accepted(kw, lab["ok"])
        ch, _, why = N.choose_topic(mt, ex, raw, N.norm(raw)) if ex else (kw, False, "words")
        co = accepted(ch, lab["ok"])
        c_ok += co
        if not co:
            print(f"C! {lab['id']:12} {raw!r:52.52} want {lab['ok']} chosen={ch} ({why})")
        sim.append((lab, mt, kw))
        m_ok += mo
        k_ok += ko
        if not mo:
            m_miss[" ".join(str(x) for x in lab["ok"])] += 1
        if not ko:
            k_miss[" ".join(str(x) for x in lab["ok"])] += 1
        if not mo or not ko or a.show_ok:
            print(f"{'  ' if mo else 'M!'} {'  ' if ko else 'K!'} {lab['id']:12} {raw!r:52.52} want {lab['ok']} "
                  f"model={mt}/{ex['act'] if ex else '-'} words={kw}")
    n = len(labs)
    if a.dump:
        Path(a.dump).write_text(json.dumps([{"id": lab["id"], "note": lab["note"], "ok": lab["ok"], "model": mt,
                                             "act": (ex or {}).get("act"), "words": kw}
                                            for (lab, mt, kw), (ex, _, _) in zip(sim, res)], indent=0))
    print(json.dumps({"n": n, "model_ok": m_ok, "words_ok": k_ok, "chosen_ok (nlp.choose_topic)": c_ok, "model_errors": errs,
                      "p50_s": round(statistics.median(lat), 2) if lat else 0,
                      "model_misses_by_want": dict(m_miss.most_common()),
                      "words_misses_by_want": dict(k_miss.most_common())}, indent=1))


if __name__ == "__main__":
    asyncio.run(main())
