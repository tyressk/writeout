"""agent6 rules (ARCHITECTURE.md "Agent turn"): warm-up name rule, the 6-character panel code with OCR look-alikes,
door plate numbers, and the any-camera checks (ctx.seen_by). Pure except model_name / p_name (1B calls)."""
from __future__ import annotations

import asyncio
import re
import unicodedata

from . import data as D

# ------------------------------------------------------------------------------------------------ seen_by
def seen_by(ctx: dict, camera: str | None) -> list[str]:
    """GameContext.seen_by; absent -> [camera] if camera else []."""
    sb = ctx.get("seen_by")
    if isinstance(sb, list):
        out = [c for c in sb if isinstance(c, str)]
        if camera and camera not in out:
            out.insert(0, camera)
        return out
    return [camera] if camera else []


# ------------------------------------------------------------------------------------------------ name rule
NAME_MAX = 24                                            # names are kept as written, up to 24 chars
STOP = {"mr", "mrs", "ms", "dr", "prof", "sir", "help", "hi", "hello", "hey", "yes", "no", "ok", "okay", "out", "open",
        "door", "exit", "where", "who", "what", "please", "thanks", "thank", "sorry", "dave", "me", "here", "lost", "stuck",
        "scared", "fine", "good", "nope", "yeah", "yep", "the", "car", "my", "name", "is", "am", "im", "a", "an",
        "trapped", "locked", "why", "how", "when", "can", "you", "garage", "parking", "lift", "stairs", "ramp",
        "shutter", "gate", "police", "nothing", "not", "none", "unknown", "test", "hmm", "lol", "huh",
        # same words as offline.js NAME_STOP, and states that follow "I'm" ("I'm cold" is not a name)
        "fire", "key", "code", "and", "or", "smoke", "dark", "cold", "hot", "hurt", "injured", "alone", "afraid",
        "tired", "hungry", "thirsty", "sick", "ill", "bleeding", "dying", "sure", "ready", "back", "done", "safe",
        "alright", "there", "so", "very", "really", "just", "still", "inside", "outside", "down", "up", "in", "on",
        "at", "late", "bored", "confused", "sad", "angry", "annoyed", "busy", "free", "nobody", "someone", "anyone",
        "stop", "wait", "go", "bye", "goodbye", "maybe", "sos", "emergency", "ambulance", "lights", "off"}
COLOURS = {"red", "blue", "green", "yellow", "white", "black", "grey", "gray", "silver", "brown", "orange", "purple",
           "pink", "gold", "beige", "navy", "maroon", "teal", "cyan", "violet", "cream", "bronze"}
NAME_WORD = r"[^\W\d_]+(?:['\u2019-][^\W\d_]+)*"        # Sam, O'Brien, Jean-Luc, Zoë (letters, accents)
NAME_WORD_RE = re.compile(NAME_WORD)
NAME_LEADS = re.compile(r"^\W*(?:(?:hi|hello|hey)\W+)?(?P<lead>my\s+name\s*(?:is|['\u2019]?s|:)?|my\s+names|"
                        r"name\s*(?:is|:)?|i\s+am|i['\u2019]?m|call\s+me)\s+(?P<w>" + NAME_WORD + r")[\s.!,]*$", re.I)
ONE_WORD = re.compile(r"[\s\"'\u2018\u2019\u201c\u201d]*(?P<w>" + NAME_WORD + r")[\s.!,\"'\u2018\u2019\u201c\u201d]*")
# What the client keeps as player_name (logic.js PLAYER_NAME_RE): a letter, then letters, spaces, ' - . ; <= 24 chars.
NAME_SHAPE = re.compile(r"[^\W\d_](?:[^\W\d_]| |['.\-])*")


def _cap(w: str) -> str:
    """ALL-CAPS or all-lower handwriting -> Title Case per letter run ("O'BRIEN" -> "O'Brien", "jean-luc" ->
    "Jean-Luc"); mixed case is kept as written ("McDonald")."""
    if w.isupper() or w.islower():
        return re.sub(r"[^\W\d_]+", lambda m: m.group(0)[:1].upper() + m.group(0)[1:].lower(), w)
    return w


def warm_name(note: str) -> str | None:
    """Fallback when the 1B name call fails, and rules-only mode. Conservative: ONE word, alone or after MY NAME IS /
    NAME: / CALL ME / I'M / I AM. Never more than one word, so a sentence is never a name ("no u", "Sam likes cats").
    2-24 chars, letters (accents) with ' and - inside, each piece <= 12 letters; not a stop word or colour;
    "I'm waiting" is not a name. Same rule as offline.js warmupName."""
    n = " ".join(unicodedata.normalize("NFC", str(note or "")).split())
    m = NAME_LEADS.match(n)
    if m:
        w = m.group("w")
        if re.match(r"i\s+am|i['\u2019]?m", m.group("lead"), re.I) and w.lower().endswith("ing"):
            return None
    else:
        m = ONE_WORD.fullmatch(n)
        if not m:
            return None
        w = m.group("w")
    w = w.replace("\u2019", "'")
    parts = re.split(r"['-]", w)
    if not 2 <= len(w) <= NAME_MAX or max(len(x) for x in parts) > 12:   # "abcdefghijklmn" is not a name; Jean-Christophe is
        return None
    key = re.sub(r"['-]", "", w.lower())
    if key in STOP or key in COLOURS or w.lower() in STOP:
        return None
    return _cap(w)


NAME_SYS = ("Dave, a building operator, asked a trapped person \"What's your name?\". They held up a note. If the note "
            "gives the name they want to be called, answer with that name exactly as they wrote it (keep spaces, "
            "apostrophes, hyphens, dots). If the note is not a name (a sentence, a request, a description, a greeting, a "
            "refusal), answer with an empty name. Answer with JSON.")
NAME_SHOTS = [("MY NAME IS LEO", "LEO"), ("i'm Hana Ito", "Hana Ito"), ("open the door", ""), ("Wren", "Wren"),
              ("A person holding a card", ""), ("hey", ""), ("call me J.D.", "J.D."), ("stairs dark", "")]
NAME_GRAMMAR = 'root ::= "{\\"name\\": \\"" [^"\\\\]{0,24} "\\"}"'


def _as_written(note: str, got: str) -> str | None:
    """The name as it is written on the note (the model's spelling must be there, spaces and case aside).
    ALL-CAPS handwriting is shown as Title Case ("THE O" -> "The O", "O'NEIL" -> "O'Neil")."""
    g = " ".join(got.split())
    if not g or len(g) > NAME_MAX or not re.search(r"[^\W\d_]", g):
        return None
    # find it on the note ignoring spaces / punctuation ("Dr. Okafor" vs "Dr Okafor"); keep the note's own spelling
    key = [c.lower() for c in g if c.isalnum()]
    if not key:
        return None
    pos = [(i, c.lower()) for i, c in enumerate(note) if c.isalnum()]
    w = None
    for k in range(len(pos) - len(key) + 1):
        if [c for _, c in pos[k:k + len(key)]] == key:
            end = pos[k + len(key) - 1][0] + 1
            if note[end:end + 1] == "." and re.search(r"(?:^|[^\w])\w$", note[:end]):
                end += 1                       # an initial keeps its dot: "J.D." not "J.D"
            w = note[pos[k][0]:end]
            break
    if not w:
        return None
    w = w.replace("\u2019", "'")
    if len(w) > NAME_MAX or not NAME_SHAPE.fullmatch(w):   # the shape the client keeps: no digits, no ? ! , : ;
        return None
    if w.upper() == w:
        w = re.sub(r"[^\W\d_]+", lambda m: m.group(0)[:1].upper() + m.group(0)[1:].lower(), w)
    return w


async def model_name(note: str) -> tuple[str | None, str]:
    """The 1B picks the name out of the reply to "What's your name?" and it is kept AS WRITTEN ("The O",
    "O'Neil", "José"). Code keeps it only if it is on the note; not a caption of the photo ("Using a tablet");
    not an insult (the 1B judge, agent6/judge.py: no word lists in the code). A one-word note is a name only if a
    second 1B look (p_name) agrees. -> (name | None, how)."""
    import json as _json
    import agent as V5
    import pipeline as PL
    from . import judge as J
    n = " ".join(unicodedata.normalize("NFC", str(note or "")).split())[:80]
    words = NAME_WORD_RE.findall(n)
    m = [{"role": "system", "content": NAME_SYS}]
    for a, b in NAME_SHOTS:
        m += [{"role": "user", "content": f"Note: {a}"}, {"role": "assistant", "content": f'{{"name": "{b}"}}'}]
    m.append({"role": "user", "content": f"Note: {n}"})
    try:
        r, cap, jd = await asyncio.gather(
            V5.client().post(f"{V5.AGENT_BASE}/v1/chat/completions", timeout=V5.V47_TIMEOUT,
                             json={"messages": m, "temperature": 0, "max_tokens": 24, "grammar": NAME_GRAMMAR}),
            PL.caption_p(n), J.judge(n))
        r.raise_for_status()
        got = _json.loads(r.json()["choices"][0]["message"]["content"])["name"]
    except Exception:  # noqa: BLE001 - no model: the code rule
        return warm_name(note), "rule (model failed)"
    if cap >= PL.CAPTION_MIN:   # "Using a tablet": the OCR model described the photo
        return None, f"reads like a caption of the photo (p {cap:.2f})"
    if jd[0] == "insult" and jd[3] >= J.RUDE_STRONG:   # a weak "insult" call is not enough to refuse a name
        return None, f"1B judge: insult (p rude {jd[3]:.2f})"
    name = _as_written(n, got)
    one = warm_name(n) if len(words) == 1 and not name and not got else None
    # A ONE-word note ("NAH", "Whatever", "Pass", "Secret") is a name only if a second short 1B look says the word
    # is a name; the word rule never overrules the 1B on its own. If that look fails, the first answer stands.
    if len(words) == 1 and (name or one):
        p = await p_name(name or one)
        if p is not None and p < NAME_P_MIN:
            return None, f"1B -> {got or 'none'}; one word, not a name (p name {p:.2f})"
        if name:
            return name, f"1B -> {got!r}" + (f" (p name {p:.2f})" if p is not None else "")
        return one, "1B -> none; one word -> rule" + (f" (p name {p:.2f})" if p is not None else "")
    if name:
        return name, f"1B -> {got!r}"
    return None, f"1B -> {got or 'none'}" + (" (not on the note)" if got else "")


ISNAME_SYS = ("Dave asked a trapped person \"What's your name?\". They held up a note with one word. Could that word be "
              "their first name or surname? Rare, foreign and made-up-looking names and surnames count as names. "
              "Ordinary English words (refusals, moods, answers, things) are not names. Answer yes or no.")
ISNAME_SHOTS = [("Wren", "yes"), ("Nope", "no"), ("Bilal", "yes"), ("Later", "no"), ("Fergusson", "yes"), ("Meh", "no"),
                ("Okonjo", "yes"), ("Hungry", "no"), ("Laszlo", "yes"), ("Nothing", "no")]
NAME_P_MIN = 0.7   # measured on held-out words: names 0.74-0.99 (one miss: McDonald 0.11), non-names <= 0.67


async def p_name(word: str) -> float | None:
    """P(this one word is a name) from the 1B (yes/no logprobs); None when the call fails."""
    import math
    import agent as V5
    m = [{"role": "system", "content": ISNAME_SYS}]
    for a, b in ISNAME_SHOTS:
        m += [{"role": "user", "content": f"Note: {a}"}, {"role": "assistant", "content": b}]
    m.append({"role": "user", "content": f"Note: {word}"})
    try:
        r = await V5.client().post(f"{V5.AGENT_BASE}/v1/chat/completions", timeout=V5.V47_TIMEOUT, json={
            "messages": m, "temperature": 0, "max_tokens": 1, "logprobs": True, "top_logprobs": 10,
            "grammar": 'root ::= "yes" | "no"'})
        r.raise_for_status()
        top = r.json()["choices"][0]["logprobs"]["content"][0]["top_logprobs"]
    except Exception:  # noqa: BLE001
        return None
    py = sum(math.exp(t["logprob"]) for t in top if t["token"].strip().lower().startswith("y"))
    pn = sum(math.exp(t["logprob"]) for t in top if t["token"].strip().lower().startswith("n"))
    return py / ((py + pn) or 1.0)


# ------------------------------------------------------------------------------------------------ panel code
PANEL = D.SIM["panel"]
CODE = next(iter(PANEL["codes"]))                       # 'H7K-4MR'
DECOYS = list(PANEL.get("decoys") or [])
LOOK = {k.upper(): [x.upper() for x in v] for k, v in (PANEL.get("lookalikes") or {}).items()}
OLD = ["KR-4X", "KX-4R"]
NOT_CODE_WORD = re.compile(r"^(CAM|CAMERA|CIRCUIT|BREAKER|BADGE|DOOR|LEVEL|BAY|ROOM|PILLAR|FLOOR|NUMBER|NO)\d", re.I)
LEVEL_PAIR = re.compile(r"^B\d-?B\d$|^[BL]\d$", re.I)


def norm_code(t: str) -> str:
    return re.sub(r"[^A-Z0-9#/]", "", str(t or "").upper())


def _ok_flat(f: str) -> bool:
    return 5 <= len(f) <= 8 and bool(re.search(r"[A-Z]", f)) and bool(re.search(r"\d", f)) \
        and not NOT_CODE_WORD.match(f) and not re.fullmatch(r"D\d{3}", f)


def code_candidates(note: str) -> list[str]:
    """Runs of 5-8 chars of [A-Z0-9#/] (spaces/dashes inside a 2-3 token window removed) with a letter and a digit.
    In a multi-token window every token is short (<= 3 chars) so words like RAMP/DOOR never join a code."""
    toks = [t for t in re.split(r"\s+", str(note or "").upper()) if t]
    toks = [re.sub(r"^[^A-Z0-9#/]+|[^A-Z0-9#/]+$", "", t) for t in toks]
    out = []
    for i, tk in enumerate(toks):
        if LEVEL_PAIR.match(tk):
            continue
        f = norm_code(tk)
        if _ok_flat(f):
            out.append(f)
            continue
        for w in (2, 3):
            win = toks[i:i + w]
            if len(win) < w or any(len(norm_code(x)) > 3 or not norm_code(x) or LEVEL_PAIR.match(x) for x in win):
                continue
            f = norm_code("".join(win))
            if _ok_flat(f) and _near_real(f):    # joined short tokens count only when they spell (nearly) the code
                out.append(f)
                break
    seen, uniq = set(), []
    for c in out:
        if c not in seen:
            seen.add(c), uniq.append(c)
    return uniq


def _near_real(f: str) -> bool:
    real = norm_code(CODE)
    return len(f) == len(real) and sum(x != y for x, y in zip(f, real)) <= 1


def shaped_tokens(note: str, as_written: bool = False) -> list[str]:
    """The 3-8 char tokens mixing letters and digits (KR-4X, 7KN, g05), flattened (upper case, no dashes), or as
    written on the note (as_written)."""
    out = []
    for tk in re.findall(r"[A-Za-z0-9#/]+(?:-[A-Za-z0-9#/]+)*", note or ""):
        f = norm_code(tk)
        if 3 <= len(f) <= 8 and re.search(r"[A-Z]", f) and re.search(r"\d", f) and not NOT_CODE_WORD.match(f) \
                and not LEVEL_PAIR.match(tk) and not re.fullmatch(r"D\d{3}|\d+(ST|ND|RD|TH|AM|PM|S)", f):
            out.append(tk if as_written else f)
    return out


def code_shaped(note: str, min_len: int = 3) -> bool:
    """A code-shaped token (shaped_tokens) of at least min_len chars: an attempt at a code that matched nothing.
    Only 5+ chars can be the panel code; a 3-char one ("g05" for 905) is a door number attempt."""
    return any(len(f) >= min_len for f in shaped_tokens(note))


def _lookalike(a: str, b: str) -> bool:
    return a in LOOK.get(b, []) or b in LOOK.get(a, [])


def match_code(cands: list[str]) -> dict:
    """-> {result: exact|confirm|decoy|old|far|none, code, seen}. exact beats confirm beats the rest."""
    real = norm_code(CODE)
    best = {"result": "none", "code": None, "seen": cands[0] if cands else None}
    rank = {"none": 0, "far": 1, "old": 2, "decoy": 2, "confirm": 3, "exact": 4}
    for c in cands:
        if c == real:
            r = {"result": "exact", "code": CODE, "seen": c}
        elif len(c) == len(real) and sum(x != y for x, y in zip(c, real)) == 1 and \
                all(x == y or _lookalike(x, y) for x, y in zip(c, real)):
            r = {"result": "confirm", "code": CODE, "seen": c}
        elif c in {norm_code(d) for d in DECOYS}:
            r = {"result": "decoy", "code": None, "seen": c}
        elif c in {norm_code(o) for o in OLD}:
            r = {"result": "old", "code": None, "seen": c}
        else:
            r = {"result": "far", "code": None, "seen": c}
        if rank[r["result"]] > rank[best["result"]]:
            best = r
    return best


def spell(code: str) -> str:
    return ", ".join(norm_code(code))


# ------------------------------------------------------------------------------------------------ remote Dave
WORKSHOP_RE = re.compile(r"\bwork ?shops?\b", re.I)
WHERE_ROOM_RE = re.compile(r"\bwhere('?s| is| are| do i find)\b", re.I)


# ------------------------------------------------------------------------------------------------ door plate codes
# Dave's door system lists only door numbers (world.json doors[].plate_code, 3 digits). Parsing, not meaning:
# the number must be WRITTEN on this note (grounding); a model never supplies it. Like the panel code above, OCR
# look-alikes are tolerated, but only the realistic digit slips (O/o -> 0, I/l/| -> 1, S -> 5, B -> 8). There is no
# edit-distance tolerance: "735" is not "734" (the codes are chosen so no two are one digit apart).
# The handwriting slips g / q -> 9, z / Z -> 2, b / G -> 6, s -> 5, i -> 1, T -> 7, A -> 4 count too (a written
# "OPEN 905" can read as "g05" every time), but only when the fold gives a real plate number (the soft slips below
# may also fold to a number that is no door's, for "no door with that number").
SLIP = {"O": "0", "o": "0", "D": "0", "I": "1", "i": "1", "l": "1", "|": "1", "S": "5", "s": "5", "B": "8",
        "g": "9", "q": "9", "z": "2", "Z": "2", "b": "6", "G": "6", "T": "7", "A": "4"}
SOFT_SLIP = {"O", "o", "I", "l", "|"}      # a fold to a number that is no code still reads as a door number
HARD_SLIP = {"g", "q", "z", "Z", "b", "G", "T", "A", "s"}   # handwriting slips: at most one per number ("b4z" is no 642)
NUM_WORD = {"zero": "0", "oh": "0", "one": "1", "two": "2", "three": "3", "four": "4", "five": "5", "six": "6",
            "seven": "7", "eight": "8", "nine": "9"}
POLICE_NUMS = {"999", "911", "112"}                       # the police topic keeps these
_UNIT3 = re.compile(r"\s*(%|per ?cent\b|hours?\b|hrs?\b|minutes?\b|mins?\b|seconds?\b|secs?\b|days?\b|weeks?\b|"
                    r"years?\b|yrs?\b|[ap]\.?m\b|people\b|cars?\b|metres?\b|meters?\b|miles?\b|km\b|times\b|pounds\b|"
                    r"quid\b|dollars?\b|euros?\b|bucks\b|degrees?\b|calories\b|steps\b)", re.I)
_NOT_DOOR_BEFORE = re.compile(r"(\b(cam(era)?|circuit|breaker|fuse|bay|level|floor|badge|pillar|bus|route|flat|"
                              r"house|channel|page)\s*#?|[£$€])\s*$", re.I)
# A time is not a door number: "Opened at nine-oh-five" must not open 905 (D-203). A number after
# a time word ("at 905", "at nine oh five", "the log says 905") or before one ("905 last night") is a time, unless the
# note also asks to open something ("I'm at 734, open it").
_TIME_BEFORE = re.compile(r"\b(at|around|since|until|till|before|after|logs?\W+(says?|said|shows?|showed|reads?))\s*$", re.I)
_TIME_AFTER = re.compile(r"\s*(o'?clock\b|last night\b|tonight\b|this (morning|evening|afternoon)\b|yesterday\b|"
                         r"in the (morning|evening|night)\b)", re.I)
OPEN_ASK_RE = re.compile(r"\b(open|unlock|let me (in|out|through))\b", re.I)
_EXACT3 = re.compile(r"(?<![\d:.,/])(\d{3})(?!\d|[:.,/]\d)")
_SLIP3 = re.compile(r"(?<![A-Za-z0-9|])([0-9OoDIil|SsBgqzZbGTA]{3})(?![A-Za-z0-9|])")
_SPACED3 = re.compile(r"(?<![\w.:-])(\d)[ .-](\d)[ .-](\d)(?![\w]|[ .:-]\d)")
_W = "(" + "|".join(NUM_WORD) + ")"
_WORDS3 = re.compile(r"(?<![\w-])" + _W + r"[\s-]+" + _W + r"[\s-]+" + _W + r"(?![\w-]|[\s-]+" + _W + r"\b)", re.I)
# words that may stand next to a door number on a plain "open it" note; anything else and the 1B reads the note first
CODE_NOTE_WORDS = {"open", "unlock", "door", "doors", "number", "no", "nr", "num", "numbers", "please", "pls", "plz",
                   "the", "a", "code", "plate", "plates", "says", "said", "say", "it", "its", "it's", "is", "this",
                   "that", "dave", "can", "could", "you", "u", "now", "ok", "okay", "try", "here", "on", "of", "read",
                   "reads", "with", "for", "me", "let", "in", "hi", "hey", "thanks", "thank", "cheers", "just", "and",
                   "mate", "door's", "number's", "one", "go", "up", "quick", "quickly", "asap", "pleaseee", "sir"}


def _door_hit(code: str, seen: str, how: str, pos: int) -> dict:
    return {"seen": seen, "code": code, "door": D.PLATE.get(code), "how": how, "pos": pos}


def door_codes(note: str) -> list[dict]:
    """Door numbers written on the note, in note order: [{seen, code, door (None = no such door), how, pos}].
    how: exact (3 digits) | slip (one OCR look-alike folded) | spaced ("7 3 4") | words ("seven three four").
    A 3-digit number that is no door code is kept (door None) so Dave can say 'no door with that number'; spaced and
    worded numbers only count when they are a real code. Not door numbers: 999 / 911 / 112, a number with a unit
    ("120 minutes"), money, a camera / circuit / bay / badge number, times (23:52, "at nine oh five" unless the note
    asks to open something), 4-digit badges."""
    raw = str(note or "")
    out, taken = [], []
    asks_open = bool(OPEN_ASK_RE.search(raw))

    def free(a, b):
        return all(b <= x or a >= y for x, y in taken)

    def a_time(a, b):
        if asks_open:
            return False
        return bool(_TIME_BEFORE.search(raw[:a]) or _TIME_AFTER.match(raw[b:]))

    for m in _EXACT3.finditer(raw):
        c = m.group(1)
        if c in POLICE_NUMS or _UNIT3.match(raw[m.end():]) or _NOT_DOOR_BEFORE.search(raw[:m.start()]) or \
                a_time(*m.span()):
            continue
        out.append(_door_hit(c, c, "exact", m.start()))
        taken.append(m.span())
    for m in _SLIP3.finditer(raw):
        tok = m.group(1)
        letters = [ch for ch in tok if not ch.isdigit()]
        # one slip, or two when the fold is a real plate ("gO5"); a digit always stays (no 3-letter word folds)
        if not 1 <= len(letters) <= 2 or sum(ch in HARD_SLIP for ch in letters) > 1 or not free(*m.span()) or _NOT_DOOR_BEFORE.search(raw[:m.start()]) or \
                a_time(*m.span()) or _UNIT3.match(raw[m.end():]):
            continue
        c = "".join(SLIP.get(ch, ch) for ch in tok)
        if c in D.PLATE or (len(letters) == 1 and letters[0] in SOFT_SLIP and c not in POLICE_NUMS):
            out.append(_door_hit(c, tok, "slip", m.start()))
            taken.append(m.span())
    for m in _SPACED3.finditer(raw):
        c = "".join(m.group(1, 2, 3))
        if c in D.PLATE and free(*m.span()) and not a_time(*m.span()):
            out.append(_door_hit(c, m.group(0), "spaced", m.start()))
            taken.append(m.span())
    for m in _WORDS3.finditer(raw):
        c = "".join(NUM_WORD[w.lower()] for w in m.group(1, 2, 3))
        if c in D.PLATE and free(*m.span()) and not a_time(*m.span()):
            out.append(_door_hit(c, m.group(0), "words", m.start()))
            taken.append(m.span())
    out.sort(key=lambda h: h["pos"])
    seen, uniq = set(), []
    for h in out:
        if h["code"] not in seen:
            seen.add(h["code"]), uniq.append(h)
    return uniq


def strip_door_codes(note: str) -> str:
    """The note with its real door numbers blanked out, so "door six four two" is never read as circuits 6, 4, 2."""
    rest = str(note or "")
    for h in sorted((h for h in door_codes(rest) if h["door"]), key=lambda h: -h["pos"]):
        i = rest.find(h["seen"], h["pos"])
        if i >= 0:
            rest = rest[:i] + " " + rest[i + len(h["seen"]):]
    return rest


def code_only_note(note: str, hits: list[dict]) -> bool:
    """Is the note just a door number, maybe with 'open' / 'door' / 'please' around it ("OPEN 734", "734",
    "door 734 please")? Then code acts on it at once, like the panel code; any other words go past the 1B first."""
    rest = str(note or "")
    for h in sorted(hits, key=lambda h: -h["pos"]):
        i = rest.find(h["seen"], h["pos"])
        if i >= 0:
            rest = rest[:i] + " " + rest[i + len(h["seen"]):]
    if re.search(r"\d", rest):
        return False
    return all(w in CODE_NOTE_WORDS for w in re.findall(r"[a-z']+", rest.lower()))


BARE_OPEN_RE = re.compile(r"\b(open|unlock)\b", re.I)


def bare_open(note: str) -> bool:
    """An open verb with no number and nothing else ("OPEN", "open it please", "unlock the door"; "OPEN 905" can
    read as just "OPEN"). A door request, not off-topic: he needs the number."""
    t = str(note or "")
    if not BARE_OPEN_RE.search(t) or re.search(r"\d", t):
        return False
    return all(w in CODE_NOTE_WORDS for w in re.findall(r"[a-z']+", t.lower()))


def real_code_note(note: str) -> bool:
    """Is the note just a real game code: a door's plate number or the panel code, maybe with open / door / please
    around it? Such a reading from a weak box re-read is taken, not asked back. Pure."""
    t = str(note or "")
    hits = [h for h in door_codes(t) if h["door"]]
    if hits and code_only_note(t, hits):
        return True
    span = _code_span(t, norm_code(CODE))
    if not span:
        return False
    rest = t[:span[0]] + " " + t[span[1]:]
    return not re.search(r"\d", rest) and all(w in CODE_NOTE_WORDS for w in re.findall(r"[a-z']+", rest.lower()))


def fold3(tok: str) -> str:
    """A 3-char token with every OCR slip folded to a digit ("g0S" -> "905")."""
    return "".join(SLIP.get(ch, SLIP.get(ch.upper(), SLIP.get(ch.lower(), ch))) for ch in str(tok))


# ------------------------------------------------------------------------------------------------ screen chrome
# A phone notes app held up with 371 typed on it: the OCR model reads the app's date stamp too
# ("December 11, 2026 at 11:51\n371") and sometimes the status-bar clock ("11:52"), and Dave would answer the time.
# A leading line that is only a date / time stamp is screen chrome: dropped when the note has anything else on it.
_MON = r"(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?)"
_WDAY = r"(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(day|sday|nesday|rsday|urday)?"
_DATE = (r"(" + _MON + r"\.?\s*\d{1,2}(st|nd|rd|th)?(,?\s*\d{4})?|\d{1,2}(st|nd|rd|th)?\s+" + _MON + r"(,?\s*\d{4})?|"
         r"\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|today|yesterday|\d{1,2},?\s+\d{4})")
_CLOCK = r"\d{1,2}[:.]\d{2}([:.]\d{2})?\s*([ap]\.?m\.?)?"
_CHROME_LINE = re.compile(r"^\W*(" + _WDAY + r"\W+)?((" + _DATE + r")(\W*(at|,)?\W*" + _CLOCK + r")?|" + _CLOCK + r")\W*$", re.I)
_CHROME_HEAD = re.compile(r"^\W*(" + _WDAY + r"\W+)?" + _MON + r"\.?\s*\d{1,2}(st|nd|rd|th)?,?\s*\d{4}\W*(at|,)?\W*" +
                          _CLOCK + r"\s+(?=\S)", re.I)


def strip_chrome(text: str) -> str:
    """The note without a leading phone date / clock line ("December 11, 2026 at 11:51", "11:52"), when something
    else is written; else the note unchanged. Pure."""
    t = str(text or "")
    lines = t.splitlines()
    k = 0
    while k < len(lines) and (not lines[k].strip() or _CHROME_LINE.match(lines[k].strip())):
        k += 1
    rest = "\n".join(lines[k:]).strip()
    if k and rest and re.search(r"[A-Za-z0-9]", rest):
        return rest
    m = _CHROME_HEAD.match(t)                # the stamp and the note on one line
    if m and re.search(r"[A-Za-z0-9]", t[m.end():]):
        return t[m.end():].strip()
    return t


# ------------------------------------------------------------------------------------------------ misread or miswritten
# A reading one character off a real code gets one more Jev look at read time (pipeline.note_alt); the turn
# gets it back as note_alt and re-checks it against the note with this same rule.
def alt_target(text: str) -> dict | None:
    """-> {kind: 'panel'|'door', code (the real one), seen (the token as read), alt_text (the reading with the real
    code in place)} when a code-shaped token is within one edit of a real code (after folding the panel's OCR
    look-alikes, door_codes folds the digit slips) and is not that code. None otherwise. Pure."""
    t = str(text or "")
    if not t.strip():
        return None
    real = norm_code(CODE)
    for c in code_candidates(t):
        if c == real:
            return None                     # the exact code is on the note: nothing to check
        f = "".join(r if (x == r or _lookalike(x, r)) else x for x, r in zip(c, real)) if len(c) == len(real) else c
        if D.lev(f, real) <= 1:
            span = _code_span(t, c)
            if not span:
                continue
            a, b = span
            seg = t[a:b]
            if len(c) == len(real):         # keep the player's spacing / dash, swap the characters
                it = iter(real)
                new = "".join(next(it) if ch.isalnum() or ch in "#/" else ch for ch in seg)
            else:
                new = CODE
            return {"kind": "panel", "code": CODE, "seen": c, "alt_text": t[:a] + new + t[b:]}
    for h in door_codes(t):
        if h["door"] or len(h["code"]) != 3:
            continue
        near = [p for p in D.PLATE if sum(x != y for x, y in zip(p, h["code"])) == 1]
        if len(near) == 1:
            i = t.find(h["seen"], h["pos"])
            if i < 0:
                continue
            return {"kind": "door", "code": near[0], "seen": h["code"],
                    "alt_text": t[:i] + near[0] + t[i + len(h["seen"]):]}
    return None


def _code_span(text: str, flat: str) -> tuple[int, int] | None:
    """Where the code candidate `flat` (upper case, no separators) is written in `text` (spaces / dashes between)."""
    pat = r"[\s\-]*".join(re.escape(ch) for ch in flat)
    m = re.search(pat, text, re.I)
    return (m.start(), m.end()) if m else None
