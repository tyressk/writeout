"""agent6 shared data: the guard's records, lines/templates, the slot renderer, words for numbers/times. Pure."""
from __future__ import annotations

import json
import re
from pathlib import Path

DATA = Path(__file__).resolve().parents[2] / "game" / "data"
WORLD = json.loads((DATA / "world.json").read_text(encoding="utf-8"))
HIDDEN = ("reality", "sim", "_design_notes")
VIEW = {k: v for k, v in WORLD.items() if k not in HIDDEN}   # what the guard's records say
SIM = WORLD["sim"]                                           # what his tools return (logs, camera views, badges)
LD = json.loads((DATA / "lines.json").read_text(encoding="utf-8"))
LINES = {k: v for k, v in LD["lines"].items() if v.get("v6") is not False and v.get("v7") is not False}
TPL = {k: v for k, v in LD["templates"].items() if v.get("v7") is not False}
PH = LD["phrases"]
ROOMS = LD["tags"]["rooms"]
TAGT = LD["tags"]["templates"]
DOORS = {d["id"]: d for d in VIEW["doors"]}
CAMS = {c["id"]: c for c in VIEW["cameras"]}
BADGES = {b["badge"]: b for b in VIEW["badges"]}
CIRCUITS = {int(k): v for k, v in VIEW["circuits"].items() if k.isdigit()}
TRIPPED = set(SIM["circuits"]["tripped"])
NEVER_RESET = set(SIM["circuits"]["never_reset"])
BOARD = {int(k): v for k, v in SIM["circuits"]["board_labels"].items()}
# Door codes: every hinged door has a 3-digit number plate (world.json doors[].plate_code). Dave's door system
# lists only these numbers. DESK_OPENABLE = the doors he can open from the desk (doors[].remote); D-208 (padlock) and
# D-106 (stairwell rule) have plates but their own routes.
PLATE = {d["plate_code"]: d["id"] for d in VIEW["doors"] if d.get("plate_code")}      # '734' -> 'D-207'
PLATE_OF = {v: k for k, v in PLATE.items()}                                         # 'D-207' -> '734'
DESK_OPENABLE = {d["id"] for d in VIEW["doors"] if d.get("remote")}
NUM_WORDS = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9,
             "ten": 10, "eleven": 11, "twelve": 12}
WORD_OF = {v: k for k, v in NUM_WORDS.items()}
_MIN = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
        "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"]
_TENS = {2: "twenty", 3: "thirty", 4: "forty", 5: "fifty"}


def room(did: str) -> str:
    return ROOMS.get(did, "that door")


def cam_n(cam: str) -> str:
    n = int(re.sub(r"\D", "", cam) or 0)
    return WORD_OF.get(n, str(n))


def num_words(n: int) -> str:
    if n < 20:
        return _MIN[n]
    t, u = divmod(n, 10)
    return _TENS[t] + (f"-{_MIN[u]}" if u else "")


def time_words(hhmm: str) -> str:
    if hhmm in PH["times"]:
        return PH["times"][hhmm]
    try:
        h, m = (int(x) for x in hhmm.split(":")[:2])
    except ValueError:
        return hhmm
    hw = num_words(h % 12 or 12)
    return hw if m == 0 else (f"{hw}-oh-{_MIN[m]}" if m < 10 else f"{hw} {num_words(m)}")


def clock_words(clock: str) -> str:
    try:
        h, m = (int(x) for x in str(clock).split(":")[:2])
    except ValueError:
        return "just gone midnight"
    if h == 0 and m == 0:
        return "just gone midnight"
    if h == 0:
        return "one minute past midnight" if m == 1 else f"{num_words(m)} minutes past midnight"
    return time_words(f"{h:02d}:{m:02d}")


def lev(a: str, b: str) -> int:
    """Levenshtein distance (badge near-matches)."""
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def render(tid: str, slots: dict, uses: dict | None = None) -> str | None:
    """The 5-line renderer (ARCHITECTURE.md): every slot must have a value, variant = uses[id] % n."""
    t = TPL[tid]
    if any(slots.get(s) in (None, "") for s in t["slots"]):
        return None
    text = t["text"][int((uses or {}).get(tid, 0)) % len(t["text"])]
    for k, v in slots.items():
        text = text.replace("{" + k + "}", str(v))
    return text[:1].upper() + text[1:]


def log_words(did: str) -> str | None:
    """sim.logs entry -> spoken words; None = no events tonight."""
    raw = SIM["logs"].get(did)
    if not raw or "no events" in raw.lower():
        return None
    body = raw[raw.find(":") + 1:] if re.match(r"^[A-Z]+-[\w-]+ ", raw) else raw
    out = []
    for m in re.finditer(r"(\d{2}:\d{2})\s+(OPENED|opened|CLOSED|closed)([^.]*)", body):
        what = "Opened" if m.group(2).lower() == "opened" else "Closed"
        extra = m.group(3)
        bit = f"{what} at {time_words(m.group(1))}"
        b = re.search(r"badge (\d{4})", extra)
        if b:
            bit += f", badge {b.group(1)}"
        elif "no badge" in extra.lower():
            bit += ". No badge"
        out.append(bit)
    if not out:
        return body.strip().rstrip(".")
    seen, uniq = set(), []
    for o in out:
        if o not in seen:
            seen.add(o), uniq.append(o)
    return ". ".join(uniq)


def log_badge(did: str) -> str | None:
    m = re.search(r"badge (\d{4})", SIM["logs"].get(did, ""))
    return m.group(1) if m else None


def badge_status(badge: str) -> str:
    ev = SIM["badge_events"].get(badge, [])
    outs = [e for e in ev if e["what"] == "out"]
    if outs:
        return PH["badge_status"]["out"].replace("{time_words}", time_words(outs[-1]["time"]))
    ins = [e for e in ev if e["what"] == "in"]
    return PH["badge_status"]["in"].replace("{time_words}", time_words(ins[0]["time"] if ins else "00:00"))
