"""Hand-drawn building symbols: the measured MiniCPM-V 4.7 1B recipe from the drawcheck dev page, shared by
/api/note (server.py) and the dev page (drawcheck.py).

A drawing has no text: OCR gives junk ("▲", "→"), the rules have nothing to match; only the vision model can say what
the sketch is. Recipe (synthetic sketches: lift triangle 9/10, door release 9/10, call point 7/10, distractors ~0 after
the check; pick + check ~0.45 s):
  1. a grammar-constrained pick among ONE location's 2-3 symbols + "none", a one-line shape description per symbol;
  2. a grammar yes/no check "does the drawing show <description>?" (without it the 1B grabs any doodle);
  3. a free one-line description (what Dave "sees"), cleaned and rude-checked before it is shown.
Privacy: the frame is analysed in memory and dropped. Nothing here returns or logs an image.
"""
from __future__ import annotations

import asyncio
import math
import os
import re
import time

import papercrop
import pipeline

V47 = f"{pipeline.AGENT_BASE}/v1/chat/completions"
SYMBOL_DEADLINE = float(os.environ.get("SYMBOL_DEADLINE", "4"))

DESC = {
    "triangle": "lift door unlock: a small triangle inside a circle, like a triangular keyhole",
    "wrench": "spanner: a wrench, a handle with an open C-shaped jaw at one end",
    "apart": "door open button: two arrowheads pointing AWAY from a vertical line in the middle",
    "bell": "alarm bell: a bell shape with a small ball under it",
    "head": "voice link: a head or face with curved sound waves in front of the mouth",
    "hand": "fire alarm call point: a square box, a finger pressing a dot in the middle, short rays around the dot",
    "door": "door release: a door (tall rectangle with a handle) and an arrow pointing out of it",
    "wheelchair": "refuge point: a person sitting in a wheelchair",
    "valve": "valve: a bow-tie, two triangles meeting at their tips, empty or filled in",
}
# one location's symbols (the game uses lobby and stair; plant / car are dev-page sets only)
SETS = {
    "lobby": ["triangle", "wrench"],
    "stair": ["hand", "door", "wheelchair"],
    "plant": ["valve"],
    "car": ["apart", "bell", "head"],
}
ROOMS = SETS   # the dev page's name for SETS
GAME_SETS = ("lobby", "stair")
SHADE_Q = ("Look at the two triangles of the bow-tie shape. Are they filled in or scribbled dark with ink, "
           "or are they empty outlines?")


def _msg(url: str, text: str, system: str | None = None) -> list:
    m = [{"role": "user", "content": [{"type": "image_url", "image_url": {"url": url}}, {"type": "text", "text": text}]}]
    return ([{"role": "system", "content": system}] if system else []) + m


async def _ask(body: dict, url: str = V47) -> tuple[str, int]:
    t0 = time.perf_counter()
    j = await pipeline._post(url, {"temperature": 0, **body}, 6.0, tries=1)
    return (j["choices"][0]["message"]["content"] or "").strip(), round((time.perf_counter() - t0) * 1000)


def _grammar(opts: list) -> str:
    return "root ::= " + " | ".join(f'"{o}"' for o in opts)


async def pick_only(url: str, set_: str) -> tuple[str, int]:
    icons = SETS[set_]
    legend = "\n".join(f"- {k}: {DESC[k]}" for k in icons)
    sys_ = ("You are matching a rough hand-drawn sketch on a sheet of paper to one symbol from a legend.\n"
            f"Legend:\n{legend}\n- none: anything else, or no drawing\nAnswer with the single legend word.")
    return await _ask({"max_tokens": 6, "grammar": _grammar(icons + ["none"]),
                       "messages": _msg(url, "Which legend symbol is drawn on the paper?", sys_)})


async def verify(url: str, sym: str) -> tuple[str, int]:
    q = f"Does the drawing on the paper show this symbol: {DESC[sym]}? Answer with one word: yes or no."
    return await _ask({"max_tokens": 3, "grammar": _grammar(["yes", "no"]), "messages": _msg(url, q)})


async def pick(url: str, room: str) -> dict:
    """Dev page: pick, then check (and the valve's filled / empty question), one after the other."""
    ans, ms = await pick_only(url, room)
    out = {"pick": ans, "pick_ms": ms, "verify": None, "verify_ms": 0, "shade": None, "shade_ms": 0}
    if ans in DESC:
        out["verify"], out["verify_ms"] = await verify(url, ans)
        if ans == "valve" and out["verify"] == "yes":
            out["shade"], out["shade_ms"] = await _ask({"max_tokens": 3, "grammar": _grammar(["filled", "empty"]),
                                                        "messages": _msg(url, SHADE_Q + " Answer with one word: filled or empty.")})
    out["final"] = ans if ans in DESC and out["verify"] == "yes" else "none"
    return out


async def describe(url: str) -> dict:
    a, ms = await _ask({"max_tokens": 24, "messages": _msg(url, "What symbol is drawn on the paper? Answer in one short line.")})
    return {"desc": a.replace("\n", " "), "desc_ms": ms}


def note_crop(img, box=None):
    """The /api/note crop (pipeline.read_note_v5): papercrop.find_note on the hold box, the same padding, the frame
    box on a detector error. -> (640 px JPEG data URL, [x0, y0, x1, y1], method). In memory only."""
    W, H = img.size
    box = box or dict(papercrop.HOLD_BOX)
    try:
        found = papercrop.find_note(img, box)
        x0, y0, x1, y1 = found["crop"]
        method = found.get("method", "?")
        if method != "box" and not found.get("too_small"):
            px, py = int((x1 - x0) * pipeline.CROP_PAD_X), int((y1 - y0) * pipeline.CROP_PAD_Y)
            x0, y0, x1, y1 = max(0, x0 - px), max(0, y0 - py), min(W, x1 + px), min(H, y1 + py)
    except Exception:  # noqa: BLE001
        x0, y0, x1, y1 = papercrop.clamp_box(box, W, H)
        method = "box"
    small = img.crop((x0, y0, x1, y1))
    small.thumbnail((640, 640))
    url = pipeline.encode_image(small)
    del small
    return url, [x0, y0, x1, y1], method


async def _check(img, box, set_: str, why: str, res: dict) -> None:
    t0 = time.perf_counter()
    url, _crop, res["method"] = await asyncio.to_thread(note_crop, img, box)
    ans, res["ms"]["pick"] = await pick_only(url, set_)
    res["pick"] = ans if ans in SETS[set_] else "none"
    if res["pick"] != "none":
        (v, res["ms"]["verify"]), d = await asyncio.gather(verify(url, res["pick"]), describe(url))
        res["verify"] = v
        res["final"] = res["pick"] if v == "yes" else "none"
    elif why == "asked":
        d = await describe(url)
    else:
        d = None
    if d:
        res["ms"]["seen"] = d["desc_ms"]
        res["seen"] = clean_seen(d["desc"])
    # The check can say no to a door the 1B itself describes as "a door with a horizontal line and an arrow", and
    # Dave would say both "I'm seeing a door..." and "not on my list". When two of the three 1B answers agree (the
    # pick, and a description that names that symbol's shape and no other in the set), the pick stands.
    if res["pick"] != "none" and res["final"] == "none" and seen_agrees(res["seen"], res["pick"], set_):
        res["final"], res["agree"] = res["pick"], "pick+seen"
    res["ms"]["total"] = round((time.perf_counter() - t0) * 1000)


async def check_image(img, box, set_: str, why: str = "near") -> dict:
    """The symbol check for one note frame (in memory). Never raises: an error or the deadline -> final 'none'.
    -> {set, final, pick, verify, seen, ms: {pick, verify, seen, total}, method[, error]}. No image fields."""
    res = {"set": set_, "final": "none", "pick": None, "verify": None, "seen": None, "agree": None,
           "ms": {"pick": 0, "verify": 0, "seen": 0, "total": 0}, "method": None}
    if set_ not in SETS:
        res["error"] = f"unknown set {set_}"
        return res
    t0 = time.perf_counter()
    try:
        await asyncio.wait_for(_check(img, box, set_, why, res), SYMBOL_DEADLINE)
    except asyncio.TimeoutError:
        res.update(final="none", error=f"symbol check took longer than {SYMBOL_DEADLINE:.0f} s")
    except Exception as e:  # noqa: BLE001
        res.update(final="none", error=f"{type(e).__name__}: {str(e)[:120]}")
    res["ms"]["total"] = round((time.perf_counter() - t0) * 1000)
    return res


_SEEN_LEAD = re.compile(
    r"^\W*((the |this |it )?(symbol|drawing|sketch|image|picture|paper)( drawn| shown| on the paper)*( on the paper)?"
    r"( (is|shows|depicts|contains|has))( an? (drawing|sketch|picture) of)?|"
    r"(it|this) (is|shows|looks like)( an? (drawing|sketch|picture) of)?|"
    r"an? (drawing|sketch|picture) of|there is|i see)\s*:?\s*", re.I)


_SEEN_REFUSAL = re.compile(r"\b(sorry|i can'?t|i cannot|i'm (not|unable)|unable to|not sure|can'?t (see|tell|help|make)|"
                           r"no (drawing|symbol|image)|nothing (drawn|visible|there))\b", re.I)


def clean_seen(text) -> str | None:
    """The 1B's free description as Dave can say it: one line, no lead-in ("The drawing shows ..."), no refusal, no
    digits (Dave never says a number the player did not write), >= 3 letters, <= 48 chars cut at a word, no trailing
    period. None when nothing is left. Whether it is fit to say is the 1B's call (seen_fit, run in agent6/draw.py)."""
    t = " ".join(str(text or "").split())
    if not t or pipeline.is_refusal(t) or _SEEN_REFUSAL.search(t):
        return None
    t = _SEEN_LEAD.sub("", t).strip(" \"'`*:-")
    t = re.split(r"(?<=[a-z])\.\s", t, maxsplit=1)[0]
    t = t.rstrip(" .!,;:")
    if not t or re.search(r"\d", t) or re.search(r"[<>{}\[\]\\$|_=#@]", t) or len(re.findall(r"[A-Za-z]", t)) < 3:
        return None
    if pipeline.is_refusal(t):
        return None
    if len(t) > 48:
        t = t[:49].rsplit(" ", 1)[0].rstrip(" ,;:-")
        t = re.sub(r"(\s+\b(to|the|a|an|of|with|and|in|on|at|from|its|it)\b)+$", "", t, flags=re.I)
    t = re.sub(r"\b([Aa]) (?=[aeiouAEIOU])", r"\1n ", t)        # "a abstract drawing" (the 1B)
    return t if t[1:2].isupper() else t[:1].lower() + t[1:]


# A reading that is real writing: a word of 3+ letters, or a run of 3+ digits (a door code). Text always wins over a
# symbol. OCR junk from a drawing ("▲", "A", "4", "$\triangle$", an emoji) is not text.
TEXTY_RE = re.compile(r"[A-Za-z]{3,}|\d{3,}")


# The OCR model sometimes names a drawing instead of reading it ("Wrench", "( wrench )", "Disability"): a read that is
# only a name for the symbol the 1B checked is still that drawing. Also used to keep Dave's "I'm seeing
# ..." to descriptions that agree with the symbol.
SYMBOL_WORDS = {
    "triangle": r"triangles?|triangular|key|keyhole|circle",
    "wrench": r"wrench(es)?|spanner|tools?|repair|service|maintenance",
    "door": r"doors?|exit|arrow|release|emergency",
    "hand": r"hands?|finger|press|push|button|fire|alarm|call|point",
    "wheelchair": r"wheel ?chairs?|disab\w*|accessib\w*|access|refuge|person|figure",
}
# names_symbol uses only shape names (what the OCR model calls a picture), never words a player writes to ask about
# the place ("ALARM", "EXIT", "KEY?", "SERVICE": those are notes and take the text path).
NAME_WORDS = {
    "triangle": r"triangles?|triangular|keyholes?|circle",
    "wrench": r"wrench(es)?|spanners?",
    "door": r"arrows?",
    "hand": r"hands?|fingers?",
    "wheelchair": r"wheel ?chairs?|disab\w*|accessib\w*",
}
_FILLER = re.compile(r"\b(a|an|the|of|with|and|in|on|icon|symbol|sign|logo|drawing|picture|stick|black|simple|it|is)\b", re.I)


def names_symbol(text, sym: str | None) -> bool:
    """Is `text` (at most 4 words) only a name for symbol `sym`?"""
    if sym not in NAME_WORDS:
        return False
    words = re.findall(r"[A-Za-z]+", _FILLER.sub(" ", re.sub(r"\\[A-Za-z]+", " ", str(text or ""))))
    if not words or len(words) > 4:
        return False
    return all(re.fullmatch(NAME_WORDS[sym], w, re.I) for w in words)


# The shape a description must name for the pick to stand when the yes/no check said no (seen_agrees). Stricter than
# SYMBOL_WORDS: the triangle needs its circle (a warning triangle is not the lift key), the door needs its arrow
# (a house has a door too).
AGREE_RE = {
    "triangle": re.compile(r"\b(triangles?|triangular)\b.*\b(circles?|ring|round)\b|\b(circles?|ring)\b.*\btriang|\bkeyholes?\b", re.I),
    "wrench": re.compile(r"\b(wrench(es)?|spanners?)\b", re.I),
    "door": re.compile(r"\bdoors?\b.*\barrows?\b|\barrows?\b.*\bdoors?\b", re.I),
    "hand": re.compile(r"\b(hands?|fingers?)\b", re.I),
    "wheelchair": re.compile(r"\bwheel ?chairs?\b", re.I),
}


def seen_agrees(seen, pick: str | None, set_: str) -> bool:
    """Does the 1B's description name the picked symbol's shape, and no other symbol of the set?"""
    if not seen or pick not in AGREE_RE or set_ not in SETS:
        return False
    return [s for s in SETS[set_] if s in AGREE_RE and AGREE_RE[s].search(seen)] == [pick]


# Words in a description that mean the paper holds writing, not a drawing (misread_drawing).
_WRITING_RE = re.compile(r"\b(words?|text|letters?|writing|written|says|reads|spel\w*|handwrit\w*)\b", re.I)


def misread_drawing(read: dict, seen) -> bool:
    """Dave asked for a drawing: is the OCR text a misread of one? One or two words of 3+ letters (no 3+ digit code)
    that the 1B's own description of the same paper does not repeat, and the description is not about writing.
    Example: a drawn spanner read as "Fork" (described "a trident") is a misread drawing, not an off-topic note."""
    if not seen or _WRITING_RE.search(str(seen)):
        return False
    text = _strip_tex(read.get("text") or read.get("raw_text"))
    words = re.findall(r"[A-Za-z]+|\d+", text)
    if not words or len(words) > 2 or any(len(w) < 3 or w.isdigit() for w in words):
        return False                # "OK" / "NO" / "HI" and codes stay notes
    return not any(re.search(rf"\b{re.escape(w)}\b", str(seen), re.I) for w in words)


def says_symbol(text, sym: str | None) -> bool:
    """Does a description mention the symbol (one of its words)?"""
    return sym in SYMBOL_WORDS and bool(re.search(rf"\b({SYMBOL_WORDS[sym]})\b", str(text or ""), re.I))


SHORT_TEXT_RE = re.compile(r"[A-Za-z]{2,}|\d{2,}")


def _strip_tex(t) -> str:
    return re.sub(r"\\[A-Za-z]+", " ", str(t or ""))      # LaTeX names from the OCR model ("$\triangle$")


def _texty(t: str, sym: str | None = None) -> bool:
    t = _strip_tex(t)
    return bool(TEXTY_RE.search(t)) and not pipeline.is_refusal(t) and not names_symbol(t, sym)


def drawing_kind(read: dict, sym: dict | None, why: str) -> str | None:
    """Is this note a drawing? 'symbol' (a checked symbol), 'unknown' (Dave asked for a drawing and the 1B described
    something that is none of them) or None (a note: the usual text path)."""
    if not sym:
        return None
    f = sym.get("final") if sym.get("final") not in (None, "none") else None
    misread = why == "asked" and misread_drawing(read, sym.get("seen"))
    if not misread and (_texty(read.get("text"), f) or _texty(read.get("raw_text"), f)):
        return None
    if sym.get("final") not in (None, "none"):
        return "symbol"
    if why == "asked" and sym.get("seen") and (misread or not SHORT_TEXT_RE.search(_strip_tex(read.get("text")) + " " +
                                                                                _strip_tex(read.get("raw_text")))):
        return "unknown"            # "OK" / "NO" / "HI" under an open draw question stay notes (no DRAW-NONE loop)
    return None


SEEN_FIT_SYS = ("Dave, a security operator in a family-friendly game, is about to read out a short description of a "
                "drawing the player held up. Is the description fine to say out loud to anyone? Answer no if it "
                "describes anything crude, sexual, rude, hateful, violent or gross. Answer yes for ordinary shapes, "
                "signs, objects, people, animals and doodles.")


SEEN_FIT_MIN = 0.4   # P(yes). Measured: 24/24 plain descriptions said (lowest 0.52,
                     # "a black triangle"), 8/8 unfit ones kept back (highest 0.29).


async def seen_fit(seen: str) -> bool:
    """The 1B decides whether Dave may say the description (no word lists in code). Fails closed: no answer, False."""
    try:
        j = await pipeline._post(V47, {"temperature": 0, "max_tokens": 1, "logprobs": True, "top_logprobs": 10,
                                       "grammar": _grammar(["yes", "no"]), "messages": [
                                           {"role": "system", "content": SEEN_FIT_SYS},
                                           {"role": "user", "content": f"Description: {seen}"}]}, 6.0, tries=1)
        top = j["choices"][0]["logprobs"]["content"][0]["top_logprobs"]
    except Exception:  # noqa: BLE001
        return False
    py = sum(math.exp(t["logprob"]) for t in top if t["token"].strip().lower().startswith("y"))
    pn = sum(math.exp(t["logprob"]) for t in top if t["token"].strip().lower().startswith("n"))
    return py / ((py + pn) or 1.0) >= SEEN_FIT_MIN
