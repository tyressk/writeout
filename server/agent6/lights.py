"""Lights-out route: which way does a lights note want the lights? (turn.py route_lights)

The 1B decides: one constrained token (off / on / neither) with logprobs, like judge._p_rude, so the answer is a
probability, not a phrase match. The regexes below are only the model-down fallback (ctx.agent false, or the call
failed). The shots are generic and held out from tests/v6_eval/cases.jsonl."""
from __future__ import annotations

import math
import re
import time

import agent as V5  # shared http client + the 1B base url

DIRS = ("off", "on", "neither")
SYSTEM = ("A person trapped in an underground car park writes a note to Dave, the remote operator who controls the car "
          "park lights. What does the note ask Dave to do with the lights?\n"
          "off: switch them off, cut them, kill them, make it dark.\n"
          "on: switch them on, back on, restore them, make it light again.\n"
          "neither: a question, a complaint, a description or anything else.\n"
          "Answer off, on or neither.")
SHOTS = [("switch the lamps off", "off"), ("can we have the lighting back", "on"), ("why do the lights flicker", "neither"),
         ("cut the power to the lighting", "off"), ("bring them back please", "on"), ("its really dark in here", "neither"),
         ("dave make it dark", "off"), ("the lights are broken", "neither")]
GRAMMAR = 'root ::= "off" | "on" | "neither"'
P_MIN = 0.5   # the winning direction needs at least this share of the three

# model-down fallback (grammar of an order, not a word list of meanings): "turn/switch/shut ... off|out", "kill/cut
# the lights", "lights off/out", "make it dark" -> off; "turn/switch/put/bring ... on|back", "lights (back) on",
# "restore" -> on. A statement ("the lights are off", "why is it dark") is neither.
OFF_RE = re.compile(r"\b(turn|switch|shut|put|knock|kill|cut)\b[^.?!\n]{0,24}\b(off|out)\b|\b(kill|cut|douse)\b[^.?!\n]{0,14}"
                    r"\b(lights?|lighting|power)\b|\blights?\s+(off|out)\b|\bmake it dark\b", re.I)
ON_RE = re.compile(r"\b(turn|switch|put|bring|get)\b[^.?!\n]{0,24}\b(on|back)\b|\blights?\s+(back\s+)?on\b|\brestore\w*\b|"
                   r"\bback on\b", re.I)


def words_dir(note: str) -> str | None:
    """Fallback only: 'off' / 'on' from the shape of an order, None when it is neither or both."""
    off, on = bool(OFF_RE.search(note or "")), bool(ON_RE.search(note or ""))
    if off and on:   # "turn off ... no, back on": the last order wins
        lo = max(m.start() for m in OFF_RE.finditer(note))
        ln = max(m.start() for m in ON_RE.finditer(note))
        return "off" if lo > ln else "on"
    return "off" if off else "on" if on else None


def _note(note: str) -> str:
    n = " ".join(str(note or "").split())[:120]
    letters = [c for c in n if c.isalpha()]
    if len(letters) >= 3 and sum(c.isupper() for c in letters) >= 0.8 * len(letters):
        n = n.lower()   # handwriting is often ALL CAPS; the 1B reads caps as shouting (judge._note)
    return n


def messages(note: str) -> list:
    m = [{"role": "system", "content": SYSTEM}]
    for n, k in SHOTS:
        m += [{"role": "user", "content": f"Note: {n}"}, {"role": "assistant", "content": k}]
    m.append({"role": "user", "content": f"Note: {_note(note)}"})
    return m


def _bucket(tok: str) -> str | None:
    t = tok.strip().lower()
    if t.startswith("of"):
        return "off"
    if t.startswith("on"):
        return "on"
    if t.startswith("ne") or t == "n":
        return "neither"
    return None


async def probs(note: str) -> tuple[dict | None, float, str | None]:
    """P(off / on / neither) from the 1B's first token (None on a failure), seconds, error."""
    t0 = time.perf_counter()
    try:
        r = await V5.client().post(f"{V5.AGENT_BASE}/v1/chat/completions", timeout=V5.V47_TIMEOUT, json={
            "messages": messages(note), "temperature": 0, "max_tokens": 1, "logprobs": True, "top_logprobs": 10,
            "grammar": GRAMMAR})
        r.raise_for_status()
        top = r.json()["choices"][0]["logprobs"]["content"][0]["top_logprobs"]
    except Exception as e:  # noqa: BLE001 - no probability: the caller falls back to the words
        return None, time.perf_counter() - t0, f"{type(e).__name__}: {e}"[:120]
    p = {k: 0.0 for k in DIRS}
    for t in top:
        b = _bucket(t.get("token", ""))
        if b:
            p[b] += math.exp(t["logprob"])
    tot = sum(p.values())
    if tot <= 0:
        return None, time.perf_counter() - t0, "no off/on/neither token"
    return {k: v / tot for k, v in p.items()}, time.perf_counter() - t0, None


async def direction(note: str, use_model: bool = True) -> tuple[str | None, str, dict | None, float]:
    """-> (dir 'off' / 'on' / None, by '1B' / 'words' / 'words (1B failed: ...)', probs, seconds)."""
    if not use_model:
        return words_dir(note), "words", None, 0.0
    p, secs, err = await probs(note)
    if p is None:
        return words_dir(note), f"words (1B failed: {err})", None, secs
    best = max(DIRS, key=lambda k: p[k])
    return (best if best != "neither" and p[best] >= P_MIN else None), "1B", p, secs
