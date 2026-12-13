"""Summarise ab_*.jsonl: CER (after the game's cleanup + refusal filter, as the game sees it), exact-match,
crossout handling, latency. Usage: analyze.py FILE.jsonl [FILE2 ...]"""
from __future__ import annotations

import json
import re
import statistics as st
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "server"))
import pipeline  # noqa: E402

INLINE_LATEX_RE = re.compile(r"\\\((.+?)\\\)")


def official_clean(text: str) -> str:
    """minicpmvocr text-label path: postprocess_content (strip) + _normalize_crop_text."""
    out = (text or "").strip()
    out = INLINE_LATEX_RE.sub(lambda m: f"${m.group(1).strip()}$", out)
    out = re.sub(r"[ \t]+", " ", out)
    return re.sub(r"\n{3,}", "\n\n", out)


def norm(t: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (t or "").lower()).strip()


def lev(a: str, b: str) -> int:
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def cer(hyp: str, ref: str) -> float:
    h, r = norm(hyp), norm(ref)
    if not r:
        return 0.0 if not h else 1.0
    return min(1.0, lev(h, r) / len(r))


def game_text(raw: str) -> str:
    t = pipeline.clean_ocr_text(raw or "")
    return "" if pipeline.is_refusal(t) else t


def score(r: dict) -> dict:
    t = game_text(r["raw"])
    truth = r["truth"]
    c = cer(t, truth)
    s = {"cer": c, "exact": norm(t) == norm(truth), "text": t}
    if r.get("crossed"):
        s["has_crossed"] = norm(r["crossed"]) in norm(t).split()
        # tolerant CER: also accept a reading that keeps the struck word in place
        words = r["truth"].split()
        # rebuild the shown order (struck word precedes its replacement in all the test notes)
        alt = None
        for k in range(len(words) + 1):
            cand = " ".join(words[:k] + [r["crossed"]] + words[k:])
            if alt is None or cer(t, cand) < cer(t, alt):
                alt = cand
        s["cer_tol"] = min(c, cer(t, alt))
    s["clean_diff"] = official_clean(r["raw"]) != pipeline.clean_ocr_text(r["raw"] or "")
    return s


def main():
    rows = [json.loads(l) for p in sys.argv[1:] for l in Path(p).read_text().splitlines()]
    for r in rows:
        r.update(score(r))
    groups = defaultdict(list)
    for r in rows:
        groups[(r["cond"], r["variant"])].append(r)
    print(f"{'cond':5} {'variant':7} {'n':>4} {'meanCER':>8} {'exact':>6} {'CER real':>8} {'CER syn':>8} "
          f"{'xout kept':>9} {'wall med':>8} {'prompt_ms':>9} {'pred_ms':>8} {'pred_n':>6} {'len-stop':>8}")
    for (cond, v), rs in sorted(groups.items()):
        real = [r for r in rs if r["kind"] in ("photo", "crop", "frame")]
        syn = [r for r in rs if r["kind"] in ("syn", "synx")]
        xo = [r for r in rs if r.get("crossed")]
        print(f"{cond:5} {v:7} {len(rs):4} {st.mean(r['cer'] for r in rs):8.3f} "
              f"{sum(r['exact'] for r in rs):3}/{len(rs):<3}"
              f"{st.mean(r['cer'] for r in real):8.3f} {st.mean(r['cer'] for r in syn):8.3f} "
              f"{sum(r['has_crossed'] for r in xo):4}/{len(xo):<4} "
              f"{st.median(r['wall_ms'] for r in rs):8.0f} {st.median(r['prompt_ms'] for r in rs):9.0f} "
              f"{st.median(r['pred_ms'] for r in rs):8.0f} {st.mean(r['pred_n'] for r in rs):6.1f} "
              f"{sum(r['finish'] == 'length' for r in rs):8}")
    # paired comparison vs ours
    by = {(r["name"], r["cond"], r["variant"]): r for r in rows}
    print("\nPaired vs 'ours' (same image, same cond): identical output / better CER / worse CER")
    for (cond, v) in sorted(groups):
        if v == "ours":
            continue
        same = better = worse = 0
        diffs = []
        for r in groups[(cond, v)]:
            o = by.get((r["name"], cond, "ours"))
            if not o:
                continue
            if r["raw"] == o["raw"]:
                same += 1
            elif r["cer"] < o["cer"] - 1e-9:
                better += 1
                diffs.append(("+", r["name"], o["text"], r["text"]))
            elif r["cer"] > o["cer"] + 1e-9:
                worse += 1
                diffs.append(("-", r["name"], o["text"], r["text"]))
        print(f"  {cond} {v:7} same={same} better={better} worse={worse}")
        for d in diffs[:12]:
            print(f"      {d[0]} {d[1]:40} ours={d[2][:45]!r} -> {d[3][:45]!r}")
    print("\nOutputs that our cleanup and the SDK's text cleanup treat differently:",
          sum(r["clean_diff"] for r in rows), "of", len(rows))
    for r in [r for r in rows if r["clean_diff"]][:8]:
        print("   ", repr(r["raw"][:80]))
    print("\nRaw outputs containing markdown/latex/code markers:",
          sum(bool(re.search(r"```|\*\*|\$|\\\(|\\text|~~|<", r["raw"] or "")) for r in rows))
    for r in [r for r in rows if re.search(r"```|\*\*|\$|\\\(|\\text|~~|<", r["raw"] or "")][:10]:
        print("   ", r["name"], r["cond"], r["variant"], repr(r["raw"][:80]))


if __name__ == "__main__":
    main()
