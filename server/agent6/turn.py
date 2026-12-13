"""agent6: Dave's turn (rules in v7.py; ARCHITECTURE.md "Agent turn"). Stateless: everything comes in ctx.

note -> trick / code / pending (code) -> 1B EXTRACT (act + topic) -> ROUTER on the 1B topic (keyword tables only if
the 1B failed) -> candidate moves
with bound targets -> validators -> 1 legal move: code plays it; >= 2: 1B DECIDE (native tools, zero-arg functions)
-> EXECUTE: effect + line/template filled from the tool RESULT -> ctx_patch. Observations (look / records / door_log /
badge) are steps too; forced prerequisites run first. The 1B never names an id, a number or a sentence.
"""
from __future__ import annotations

import asyncio
import copy
import re
import time

import agent as V5          # timed model calls (model_json, model_tool, decide_messages) + shared http client
from . import judge as J  # noqa: E402  the 1B judges social intent when no rule placed a note
import agent_p1 as P1       # the ramp shutter steps (shutter_steps)

from . import data as D
from . import draw as DR
from . import nlp as N
from . import v7 as V7
from . import lights as LT   # lights-out route: the 1B decides off / on

ACT_TOOLS = {"open", "reset_circuit", "call_lift", "isolate_alarm", "open_gate", "release_stairs", "use_code"}
# Routing follows the 1B's topic (nlp.ABOUT_ENUM); the word checks in nlp.py are only the model-failure fallback.
# Here: whole-building scope (alarm) and the words that make a note with a number a circuit report.
WHOLE_RE = re.compile(r"\b(all|every|whole|building|everything)\b", re.I)
DOWN_RE = re.compile(r"\b(down|tripped|trip|reset|flag\w*|breakers?|circuits?|fuses?|switch(es)?)\b", re.I)
BADGE_WORD_RE = re.compile(r"\b(badge|id|pass|card|staff|number)\b", re.I)
BOARD_WORDS_RE = re.compile(r"\b(clean\w*|cupboard|board|hooks?|room)\b", re.I)
# a negated note never acts at once (safety, code): "don't call the lift", "dont touch the alarm" -> a thumbs offer
NEG_ACT_RE = re.compile(r"\b(don'?t|do not|dont|never|no need|not yet)\b", re.I)
# A door number is left shut only when the note tells him not to open it ("don't open 734", "keep 263
# shut"). Chat next to a code ("dont worry dave, open 734", "never mind that, open 263", "I don't know where else to
# go") is not a negation of the open.
CODE_NEG_RE = re.compile(r"\b(don['\u2019]?t|do not|dont|never|no need to|not yet)\W+((you|u|dave|ever|even|yet|please|pls|"
                         r"go|bother|need to|have to)\W+)?(open|unlock|touch)\b|\b(keep|leave)\b[^.!?\n]{0,25}\b(shut|closed|"
                         r"locked)\b|\bnot yet\b", re.I)
# grammar, not meaning: a note that STARTS with a verb is an order, even when the 1B says act=report ("turn off the
# alarm")
ORDER_RE = re.compile(r"^\W*(please\W+|pls\W+|now\W+|ok\W+|dave\W+)?(open|unlock|call|reset|turn|switch|isolate|"
                      r"silence|disable|shut|kill|mute|bring|send|get|release|flip|summon)\b", re.I)


def wants_act(t: Turn, act: str) -> bool:
    """Is the note an order to do it now? The 1B's act=request, or a note that starts with a verb. With the 1B down
    only the verb check counts (the fallback act matches "open" in "...if i open it")."""
    return (t.ex_ok and act == "request") or bool(ORDER_RE.search(t.raw))


def merge(a: dict, b: dict) -> dict:
    out = copy.deepcopy(a)
    for k, v in (b or {}).items():
        out[k] = merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else copy.deepcopy(v)
    return out


DEFAULT_CTX = {"v": 7, "stage": "FREE", "level": "B2", "clock": "00:06:00", "agent": True, "camera": None,
               "last_seen": None, "in_room": None, "facing_door": None, "near": [],
               "world": {"open": [], "circuits_reset": [], "lift": {"power": False, "called": False, "here": False, "fault": False},
                         "alarm_isolated": False, "alarm_ringing": False, "has_key": False, "key_used": False,
                         "lit_B1": False, "knocking": False, "slip_shown": False, "b2_dark": False},
               "seen": [], "memory": {"known": [], "checked": [], "said": [], "refs": {}, "excluded": [],
                                      "confirmed": [], "asks_used": [], "code_misses": 0, "failed_door_turns": 0,
                                      "uses": {}},
               "history": [], "pending": None, "reads": {"rejects": 0, "streak": 0}}


class Turn:
    def __init__(self, req: dict):
        self.kind = req.get("kind") or "note"
        # a word split by a hyphen at a line end is one word ("OPEN CLEAN-/ER")
        # a phone's date / time stamp line ("<month> <day>, <year> at 11:51") is not the note (the pipeline drops it
        # too; this covers requests that still carry it)
        note = V7.strip_chrome(str(req.get("note") or ""))
        self.raw = " ".join(re.sub(r"([A-Za-z])-[ \t]*\n\s*([A-Za-z])", r"\1\2", note).split())[:400]
        self.lines = [ln.strip() for ln in note.splitlines() if ln.strip()]
        self.judged = None   # (kind, secs, err, p_rude) from agent6/judge.py, when it ran
        self.note = N.norm(self.raw)
        self.event = req.get("event")
        c = merge(DEFAULT_CTX, req.get("ctx") or {})
        self.ctx = c
        self.level = c.get("level") or "B2"
        self.stage = c.get("stage") or "FREE"
        cam = req.get("camera") or c.get("camera")
        self.camera = cam if cam in D.CAMS else None
        self.seen_by = [x for x in V7.seen_by(c, self.camera) if x in D.CAMS]   # every live camera that sees the player
        self.w = c["world"]
        self.mem = c["memory"]
        self.known = set(self.mem.get("known") or [])
        self.seen = set(c.get("seen") or [])
        self.open = set(self.w.get("open") or [])
        self.uses = dict(self.mem.get("uses") or {})
        self.pending = c.get("pending") if isinstance(c.get("pending"), dict) else None
        # "misread or miswritten?": the read-time Jev look at the real code (pipeline.note_alt), sent back by the
        # client with the note (request field note_alt; eval cases put it in ctx)
        na = req.get("note_alt") if isinstance(req.get("note_alt"), dict) else c.get("note_alt")
        self.note_alt = na if isinstance(na, dict) else None
        self.use_models = c.get("agent", True) is not False
        # a drawn building symbol from /api/note (agent6/draw.py); dropped unless it is one of its set's symbols
        self.symbol = DR.clean_symbol(req.get("symbol"))
        # out
        self.steps, self.actions, self.pending_out = [], [], None
        self.close_pending = False   # this turn answered / ended the open question (ctx.pending): the client drops it
        self.patch: dict = {}
        self.trace, self.menu, self.by, self.why, self.facts, self.intent = [], [], "code", "", None, None
        self.timings = {"extract": 0.0, "decide": [], "total": 0.0}
        self.turn, self.error = "T-NOTE", None
        self.ran_obs: set = set()
        self.model_calls = self.model_errors = self.decides = 0
        self.ex_ok = False   # the 1B EXTRACT answered: its act / topic route the note
        self.answer = None   # "yes" / "no": the note answers the client's open thumbs question

    # ------------------------------------------------------------------ output helpers
    def row(self, src, step, text, ms=None, ok=None):
        r = {"src": src, "step": step[:8], "text": str(text)[:300]}
        if ms is not None:
            r["ms"] = round(ms * 1000)
        if ok is not None:
            r["ok"] = ok
        self.trace.append(r)

    def say(self, lid, tag=None, effect=None, caption=None):
        if lid not in D.LINES and lid not in D.TPL:
            self.row("CODE", "error", f"unknown line {lid}", ok=False)
            lid = "SFX-HM"
        st = {}
        if effect:
            st["effect"] = effect
        if caption:
            st["caption"] = caption
        st["line"] = lid
        if tag:
            st["tag"] = tag
        self.steps.append(st)
        self.row("SAY", "line", lid)
        ln = D.LINES.get(lid, {})
        if ln.get("kind") == "ask" and not self.pending_out:
            self.pending_out = {"type": "question" if ln.get("waits") != "thumbs" else "confirm", "line": lid}
        return st

    def tpl_step(self, tid, slots, tag=None, effect=None):
        text = D.render(tid, slots, self.uses)
        if text is None:
            return None
        st = {"tpl": tid, "slots": slots, "text": text, "speaker": D.TPL[tid].get("speaker", "DAVE")}
        if effect:
            st["effect"] = effect
        if tag:
            st["tag"] = tag
        return st

    def tpl(self, tid, slots, tag=None, effect=None, fallback="SFX-HM"):
        st = self.tpl_step(tid, slots, tag, effect)
        if st is None:
            self.row("CODE", "tpl", f"{tid}: a slot has no value -> {fallback}", ok=False)
            return self.say(fallback, tag=tag, effect=effect)
        self.steps.append(st)
        self.row("SAY", "tpl", f"{tid}: {st['text']}")
        return st

    def act(self, token):
        self.actions.append(token)

    def know(self, *facts):
        for f in facts:
            if f not in self.known:
                self.known.add(f)
                self.patch.setdefault("known_add", []).append(f)

    def checked(self, tool, target, result):
        self.patch.setdefault("checked_add", []).append({"tool": tool, "target": target, "result": result})
        self.row("CODE", tool, f"{tool} [{target}] -> {result}")

    def refs(self, **kw):
        self.patch.setdefault("refs", {}).update(kw)

    def ask(self, lid):
        self.say(lid)
        self.patch.setdefault("asks_used_add", []).append(lid)
        self.pending_out = {"type": "question", "line": lid}

    def result(self, t0):
        self.timings["total"] = round(time.perf_counter() - t0, 3)
        self.timings["extract"] = round(self.timings["extract"], 3)
        self.timings["decide"] = [round(x, 3) for x in self.timings["decide"]]
        out = {"turn": self.turn, "intent": self.intent, "by": self.by, "menu": self.menu, "why": self.why,
               "facts": self.facts, "actions": self.actions, "steps": self.steps, "pending": self.pending_out,
               "ctx_patch": self.patch, "trace": self.trace, "timings": self.timings}
        if self.error:
            out["error"] = self.error
        if self.answer:
            out["answer"] = self.answer
        if self.close_pending and self.pending and not self.pending_out:
            out["close_pending"] = True
        return out

    # ------------------------------------------------------------------ models
    async def extract(self):
        if not self.use_models or not self.note:
            return dict(N.EMPTY)
        hist = self.ctx.get("history") or []
        earlier = [h["note"] for h in hist if isinstance(h, dict) and h.get("note")][-3:]
        last = next((h.get("line") for h in reversed(hist) if isinstance(h, dict) and h.get("line")), None)
        guard = D.LINES.get(last, {}).get("text") if last else None
        pend = self.pending or {}
        if last and guard is None and last in D.TPL and last == (pend.get("line") or pend.get("tpl")) \
                and pend.get("text"):   # a template question Dave just asked is context too
            guard = str(pend["text"])[:200]
        self.model_calls += 1
        ex, secs, err = await V5.model_json(N.extract_messages(earlier, guard, self.raw), N.SCHEMA, max_tokens=160)
        self.timings["extract"] += secs
        if ex is None:
            self.model_errors += 1
            self.row("V4.7", "facts", f"FAILED ({err}) -> code-only", ms=secs, ok=False)
            return dict(N.EMPTY)
        ex = N.clean(ex)
        self.ex_ok = True
        dropped = ground_facts(ex, self.raw)
        if dropped:   # the 1B can carry signs over from earlier notes; an invented sign never opens a door
            self.row("CODE", "ground", "dropped (not in this note): " + ", ".join(dropped), ok=False)
        self.row("V4.7", "facts", " ".join(f"{k}={v}" for k, v in ex.items() if v not in ([], "", "none")), ms=secs)
        return ex

    async def decide(self, user, moves, messages=None, default=None):
        """moves: [(name, desc, fn)]. 1 move -> code. Model failure -> first non-act move. messages: a menu with its
        own system prompt and shots (route_sheet); default the shared DECIDE prompt. default: the move code plays with
        no model / on a model failure (must not be an act)."""
        self.menu = [f"{m[0]}" for m in moves]
        if len(moves) == 1:
            self.row("CODE", "offer", f"{moves[0][0]} (only move)")
            return moves[0]
        self.row("CODE", "offer", " | ".join(m[0] for m in moves))
        safe = next((m for m in moves if m[0] not in ACT_TOOLS), moves[-1])
        if default:
            safe = next((m for m in moves if m[0] == default and m[0] not in ACT_TOOLS), safe)
        if not self.use_models or self.decides >= 3:
            if default:
                self.by = "code"
                return safe
            self.by = "code"
            return moves[0] if moves[0][0] not in ACT_TOOLS else safe
        self.decides += 1
        self.model_calls += 1
        out, secs, err, _ = await V5.model_tool(messages or V5.decide_messages(user), [(m[0], m[0], m[1]) for m in moves])
        self.timings["decide"].append(secs)
        if out is None:
            self.model_errors += 1
            self.by = "fallback"
            self.row("V4.7", "CALL", f"FAILED ({err}) -> {safe[0]}", ms=secs, ok=False)
            return safe
        self.by = "model"
        self.why = out["why"]
        self.row("V4.7", "CALL", out["move"], ms=secs)
        return next(m for m in moves if m[0] == out["move"])


_FACT_KEYS = ("colors", "sign", "near", "not")
_COLOR_SYN = {"gray": "grey", "grey": "gray"}


def ground_facts(ex: dict, raw: str) -> list:
    """Keep only facts whose words are actually written in this note (fuzzy for OCR). Returns what was dropped."""
    import difflib
    ocr = str.maketrans({"l": "i", "1": "i", "|": "i", "0": "o", "5": "s"})   # OCR look-alikes
    words = [w.translate(ocr) for w in re.findall(r"[a-z0-9|]+", (raw or "").lower())]
    dropped = []

    def present(item: str) -> bool:
        toks = [w.translate(ocr) for w in re.findall(r"[a-z0-9]+", str(item).lower()) if len(w) >= 3 or w.isdigit()]
        if not toks:
            return False
        for tk in toks:
            alts = {tk, _COLOR_SYN.get(tk, tk)}
            if not any(a in words or difflib.get_close_matches(a, words, n=1, cutoff=0.75) for a in alts):
                return False
        return True

    for k in _FACT_KEYS:
        keep = []
        for item in ex.get(k) or []:
            if present(item):
                keep.append(item)
            else:
                dropped.append(f"{k}:{item}")
        ex[k] = keep
    return dropped


# ====================================================================================== tools (validated, slotted)
def cam_shows(t: Turn, cam: str, you: bool = True) -> str:
    base = D.SIM["camera_views"].get(cam, "")
    dyn = D.PH["cam_dynamic"]
    bits = []
    if you and cam in t.seen_by:
        bits.append(dyn["you"])
    covers = D.CAMS.get(cam, {}).get("covers", "")
    if any(did in t.open for did in re.findall(r"D-\d{3}", covers)):   # he can't tell which door it is
        bits.append(dyn["door_open"])
    if cam == "CAM2" and "SH-B2" in t.open:
        bits.append(dyn["shutter_up"])
    if cam == "CAM9" and "G-B1" in t.open:
        bits.append(dyn["gate_up"])
    if cam == "CAM1" and t.w.get("lift", {}).get("here"):
        bits.append(dyn["lift_here"])
    return ". ".join([base] + bits) if base else ". ".join(bits)


def tool_look(t: Turn, cam: str):
    if cam in t.ran_obs_l():
        return None
    t.ran_obs.add(f"look:{cam}")
    t.act(f"look:{cam}")
    eff = {"type": "camera_look", "target": cam}
    tag = D.TAGT["camera"].format(n=cam.replace("CAM", ""), result="frozen 23:52" if cam == "CAM8" else "live")
    if cam == "CAM8":
        t.tpl("LOOK-FROZEN", {"cam_n": D.cam_n(cam), "time_words": D.time_words("23:52")}, tag=tag, effect=eff)
        t.checked("look", cam, "frozen 23:52")
        t.know("cam8_checked")
        return "frozen"
    if cam not in D.CAMS:
        t.tpl("LOOK-DEAD", {"cam_n": D.cam_n(cam)})
        t.checked("look", cam, "dead")
        return "dead"
    shows = cam_shows(t, cam)
    t.tpl("LOOK", {"cam_n": D.cam_n(cam), "cam_shows": shows}, tag=tag, effect=eff)
    t.checked("look", cam, shows[:80])
    t.refs(cam=cam)
    return shows


def tool_log(t: Turn, did: str):
    t.ran_obs.add(f"door_log:{did}")
    t.act(f"door_log:{did}")
    words = D.log_words(did)
    # the log text starts with the internal door id ("D-106 stairwell B1: ..."); a tag is on screen: no ids
    entry = re.sub(r"\b(D-\d{3}|SH-B\d|G-B\d|LIFT-B\d|S-\d{3})\b\s*", "", D.SIM["logs"].get(did, "no events"))
    tag = D.TAGT["log"].format(room=D.room(did), entry=entry[:60])
    if words:
        t.tpl("LOG", {"room": D.room(did)[:1].upper() + D.room(did)[1:], "log_words": words}, tag=tag)
    else:
        t.tpl("LOG-NONE", {"room": D.room(did)}, tag=tag)
    t.checked("door_log", did, D.SIM["logs"].get(did, "none")[:80])
    if did == "D-106":
        t.know("log_checked")
    t.refs(door=did)
    return words


def badge_match(num: str | None, name: str | None):
    """-> (kind, badge record) kind: exact | near | name | unknown_num | unknown_name"""
    if num:
        if num in D.BADGES:
            return "exact", D.BADGES[num]
        near = [b for k, b in D.BADGES.items() if D.lev(k, num) <= 1 or sorted(k) == sorted(num)]
        if len(near) == 1:
            return "near", near[0]
        return "unknown_num", None
    if name:
        hits = [b for b in D.BADGES.values() if b["name"].split()[0].lower() == name.lower()]
        if len(hits) == 1:
            return "name", hits[0]
        return "unknown_name", None
    return "none", None


def release_steps(t: Turn, b: dict) -> list:
    """STAIRS-VERIFIED then the release effect (validator: player at the door)."""
    ev = D.SIM["badge_events"].get(b["badge"], [])
    st = t.tpl_step("STAIRS-VERIFIED", {"badge": b["badge"], "name": b["name"].split()[0],
                                        "time_words": D.time_words(ev[0]["time"] if ev else "18:40")},
                    tag=D.TAGT["badge"].format(badge=b["badge"], name=b["name"], role=b["role"]))
    return [st, {"effect": {"type": "release_stairs", "target": "D-106"}}]


def at_stairs(t: Turn) -> bool:
    return "CAM7" in t.seen_by or "D-106" in (t.ctx.get("near") or [])[:2] or t.ctx.get("facing_door") == "D-106"


def tool_badge(t: Turn, num: str | None, name: str | None, for_stairs: bool):
    kind, b = badge_match(num, name)
    t.act(f"badge:{num or (b['badge'] if b and kind == 'name' else name or '')}" if (num or b) else f"badge:{name}")
    t.ran_obs.add("badge")
    # A unique first-name match ("KEMI") is as good as the badge number: no BADGE-CONFIRM.
    if kind in ("exact", "name"):
        kind = "exact"
        t.tpl("BADGE", {"badge": b["badge"], "name": b["name"].split()[0], "role": b["role"],
                        "status": D.badge_status(b["badge"])},
              tag=D.TAGT["badge"].format(badge=b["badge"], name=b["name"], role=b["role"]))
        t.checked("badge", b["badge"], f"{b['name']}, {b['role']}")
        t.refs(badge=b["badge"])
        if b["badge"] == "2231":
            t.know("who_named", "who_verified")
        return "exact", b
    if kind in ("near", "name"):
        t.checked("badge", num or name, f"close to {b['badge']} {b['name']}")
        st = t.tpl("BADGE-CONFIRM", {"badge": b["badge"], "name": b["name"].split()[0], "role": b["role"]})
        p = {"type": "badge_confirm", "tpl": "BADGE-CONFIRM", "text": st.get("text"), "badge": b["badge"],
             "patch_yes": {"known_add": ["who_named", "who_verified"]} if b["badge"] == "2231" else {},
             "on_no": [{"line": "STAIRS-WHO"}] if for_stairs else []}
        if for_stairs and b["badge"] == "2231":
            p["on_yes"] = release_steps(t, b) if at_stairs(t) else [{"line": "STAIRS-NEED-YOU"}]
        t.pending_out = p
        if b["badge"] == "2231":
            t.know("who_named")
        return "confirm", b
    if kind == "unknown_num":
        t.tpl("BADGE-UNKNOWN", {"badge": num})
        t.checked("badge", num, "not on the list")
        return "unknown", None
    nm = N.safe_name(name or "")
    if nm:
        t.tpl("NAME-UNKNOWN", {"name": nm})
    else:
        t.say("STAIRS-WHO")
    t.checked("badge", name, "not on the list")
    return "unknown", None


def tool_release(t: Turn, b: dict) -> bool:
    t.close_pending = True     # the stairs question (STAIRS-SUSPECT / STAIRS-WHO) is answered either way
    if "D-106" in t.open:      # already released: never a second release
        t.say("STAIRS-OUT")
        return False
    if not at_stairs(t):
        t.say("STAIRS-NEED-YOU")
        t.row("CODE", "valid", "release_stairs: player not at the door -> STAIRS-NEED-YOU", ok=False)
        return False
    for st in release_steps(t, b):
        t.steps.append(st)
    t.act("release_stairs")
    t.row("CODE", "release", "release_stairs [D-106]")
    return True


def tool_reset(t: Turn, n: int) -> bool:
    nn = {"circuit_n": D.num_words(n) if n <= 19 else str(n)}
    if not 1 <= n <= 12:
        t.tpl("RESET-NOSUCH", nn)
        return False
    if n in D.NEVER_RESET:
        t.tpl("RESET-REFUSE", {**nn, "circuit_name": D.CIRCUITS[n].split(" (")[0].lower()})
        return False
    if "breakers" not in t.seen and "board_reported" not in t.known:
        t.say("BOARD-FIRST")
        return False
    if t.ctx.get("in_room") == "D-203":
        t.say("STEP-OUT")
        return False
    if n in (t.w.get("circuits_reset") or []) or (n not in D.TRIPPED and reset_tried(t, n)):
        # a live circuit he already tried (the sheet's five) is "tried", never "back on"
        t.tpl("RESET-DONE" if n in D.TRIPPED else "RESET-TRIED", nn)
        return False
    t.act(f"reset_circuit:{n}")
    if (t.pending or {}).get("type") == "sheet_offer":   # a written number answers the sheet offer
        t.close_pending = True
    tag = D.TAGT["circuit"].format(n=n, result="reset")
    if n in D.TRIPPED:
        eff_words = D.PH["reset_effect"].get(str(n), D.PH["reset_effect"]["none"])
        rec = D.CIRCUITS[n].lower()
        board = D.BOARD.get(n, "").lower()
        eff = {"type": "reset_circuit", "circuit": n}
        if "sheet_wrong" in t.known and rec.split()[0] not in board and board.split()[0] not in rec:
            # he said his sheet is wrong: from then on the board's label, never the sheet
            t.tpl("RESET-OK-LABEL", {**nn, "label": D.BOARD[n], "effect_words": eff_words}, tag=tag, effect=eff)
        elif rec.split()[0] not in board and board.split()[0] not in rec:
            t.tpl("RESET-OK-OLD", {**nn, "circuit_rec": rec, "effect_words": eff_words}, tag=tag, effect=eff)
        else:
            t.tpl("RESET-OK", {**nn, "circuit_name": rec, "effect_words": eff_words}, tag=tag, effect=eff)
        t.know(f"circuit_{n}")
        t.checked("reset_circuit", str(n), "was tripped, now on")
    else:
        t.tpl("RESET-NOT-TRIPPED", nn, tag=tag)
        t.checked("reset_circuit", str(n), "not tripped")
    t.refs(circuit=n)
    return True


def tool_open(t: Turn, did: str, code: str) -> bool:
    """Open a door whose number the player wrote (route_plate_code validated level, padlock, stairs rule). He says
    the number back, never the room: his system has no names."""
    if did in t.open:
        t.tpl("ALREADY-OPEN-CODE", {"code": code})
        return False
    if did not in D.DESK_OPENABLE:
        t.say("CANT-DO")
        return False
    t.act(f"open:{did}")
    t.tpl("OPEN-CODE", {"code": code}, tag=D.TAGT["door"].format(room=f"door {code}", result="open"),
          effect={"type": "open_door", "target": did})
    t.refs(door=did)
    if did == "D-204":
        t.know("green_door")
    return True


# ====================================================================================== router
# Door codes: a note about a door with no number on it never opens anything. A topic outside the building
# (a call, the police, the time...) never turns a stray 3-digit number into a door.
FIRE_DOOR_RE = re.compile(r"\b(fire|emergency)\W+(door|exit|escape|stairs?)\b|\bpadlock\w*|\bchained\b", re.I)
CODE_BLOCK_TOPICS = {"contact", "police", "phone", "time", "camera", "power", "lights", "alarm", "gate"}
# A real door number next to why you want in ("open 905 i need the breakers", "im at camera 3, open
# 734") still opens: the block topics only hold a stray number back when the note does not ask for a door.
DOOR_ASK_RE = re.compile(r"\b(open|unlock|doors?|let me (in|out|through))\b", re.I)
# his lines that ask for a door's number (the next note is read as the answer)
NUMBER_ASKS = {"RECORDS-WHICH", "NEED-NUMBER", "OPEN-IT-WHICH", "LIFT-NOPOWER", "DOOR-ONE-OFF", "ROOM-UNKNOWN",
               "CODE-NOSUCH", "CODE-SHORT"}


async def route_plate_code(t: Turn, hit: dict, ex: dict | None = None):
    """A door number written on the note (v7.door_codes, grounded: never from a model). The per-door rules:
    same level only, D-208 padlocked (the key flow), D-106 only once he knows who is inside (the stairs flow)."""
    t.turn = "T-DOOR"
    code, did = hit["code"], hit.get("door")
    t.row("CODE", "plate", f"'{hit['seen']}' -> {code} ({hit['how']}) -> {did or 'not on the list'}")
    if not did:
        return door_nosuch(t, code)
    if CODE_NEG_RE.search(t.raw):          # "don't open 734": never acts on a negated note
        t.say("CODE-LEAVE")
        return
    if N.BEHIND_RE.search(t.raw):          # "what's behind 734?": his list has no names
        t.say("DOOR-NO-NAMES")
        return
    if D.DOORS[did].get("level") != t.level:
        t.tpl("DOOR-ELSEWHERE", {"code": code})
        t.row("CODE", "valid", f"open {did}: on {D.DOORS[did].get('level')}, player on {t.level} -> refused", ok=False)
        return
    if did == "D-208":
        return route_fire_door(t)
    if did == "D-106":
        return await route_stairs(t, ex or dict(N.EMPTY), "request", True)
    # one legal move: code plays it (DECIDE is only called with >= 2 moves)
    pick = await t.decide("", [("open", f"open door {code}", lambda: tool_open(t, did, code))])
    pick[2]()


def door_openable_here(t: Turn, did: str | None) -> bool:
    """A door he would open from here on a thumbs: this level, shut, no padlock / stairwell rule, not negated."""
    return bool(did) and did in D.DESK_OPENABLE and did not in t.open and D.DOORS[did].get("level") == t.level and \
        not CODE_NEG_RE.search(t.raw)


def door_misread(t: Turn, real: str, code: str, why: str):
    """DOOR-MISREAD thumbs: "I think your note says {real}", yes -> open it."""
    did = D.PLATE.get(real)
    t.turn = "T-DOOR"
    st = t.tpl("DOOR-MISREAD", {"code": real})
    open_st = t.tpl_step("OPEN-CODE", {"code": real}, tag=D.TAGT["door"].format(room=f"door {real}", result="open"),
                         effect={"type": "open_door", "target": did})
    t.pending_out = {"type": "door_confirm", "tpl": "DOOR-MISREAD", "text": st.get("text"), "door": did,
                     "on_yes": [open_st], "on_no": [t.tpl_step("CODE-NOSUCH", {"code": code})],
                     "patch_yes": {"refs": {"door": did}, **({"known_add": ["green_door"]} if did == "D-204" else {})}}
    t.row("CODE", "alt", f"{why} -> confirm door {real} (thumbs)")


def near_plate(t: Turn, tok: str) -> str | None:
    """The plate number of a door right by the player (ctx.near, first two) that a 3-char reading is
    one character off (after the OCR slips are folded): "9O6" by D-203 -> 905. Only a door he would open from here,
    and only when exactly one fits."""
    f = V7.fold3(tok)
    if len(f) != 3:
        return None
    hits = []
    for did in (t.ctx.get("near") or [])[:2]:
        real = D.PLATE_OF.get(did)
        if real and door_openable_here(t, did) and sum(x != y for x, y in zip(f, real)) <= 1:
            hits.append(real)
    return hits[0] if len(hits) == 1 else None


def door_nosuch(t: Turn, code: str, seen: str | None = None):
    """A 3-digit number that is no door's. One digit off a real door number, the read-time Jev look decides:
    the photo shows the real number -> DOOR-MISREAD thumbs (only for a door he would open from here: this level,
    shut, no padlock / stairwell rule); it does not -> DOOR-ONE-OFF; else CODE-NOSUCH.
    With no Jev look, a reading one character off the plate of a door right by the player is asked
    back (DOOR-MISREAD) instead of "no door with that number"."""
    alt = alt_score(t, "door")
    tgt = V7.alt_target(t.raw) if alt is not None else None
    if alt is not None and tgt and tgt["seen"] == code:
        real = tgt["code"]
        if alt >= ALT_MISREAD["door"] and door_openable_here(t, D.PLATE.get(real)):
            return door_misread(t, real, code, "misread")
        if alt <= ALT_MISWRITTEN["door"]:
            t.row("CODE", "alt", "miswritten -> one digit off (the number said back)")
            t.tpl("DOOR-ONE-OFF", {"code": code})
            t.pending_out = {"type": "question", "tpl": "DOOR-ONE-OFF"}
            return
    if alt is None:
        real = near_plate(t, seen or code)
        if real:
            return door_misread(t, real, code, f"'{code}' one off the plate of a door right here")
    t.tpl("CODE-NOSUCH", {"code": code})


def route_door(t: Turn, ex: dict, about: str = "door"):
    """A door note with no number on it: he can't tell doors apart from here, he needs the number off its plate."""
    t.turn = "T-DOOR"
    # a note that is not about a door ("CALL MY WIFE") gets what he CAN do. The 1B's topic decides; with the 1B
    # down, the word check does.
    if t.ex_ok:
        not_door = about not in ("door", "code", "plate") and not ex.get("colors") and not ex.get("sign") \
            and not ex.get("near") and not N.PRONOUN_RE.search(t.raw)
    else:
        not_door = not N.DOORWORD_RE.search(t.raw) and not N.PRONOUN_RE.search(t.raw) and not ex.get("colors") \
            and not re.search(r"\b(open|unlock|let me|shut|close)\b", t.raw, re.I) and not N.DOOR_SIGN_RE.search(t.raw)
    if not_door:
        return t.say("CANT-DO")
    # the fire door is a system he knows by name (padlock, key list): the key story, never "what's its number"
    if N.room_door(t.raw) == "D-208" or FIRE_DOOR_RE.search(t.raw):
        if not at_hidden_exit(t):
            return route_fire_door(t)
    # at the hidden emergency exit (no plate, not on his plans): it is not on his list, he can't open it
    if at_hidden_exit(t):
        t.know("hidden_door_asked")
        return t.say("DOOR-NOT-LISTED")
    t.tpl("NEED-NUMBER", {})
    t.pending_out = {"type": "question", "tpl": "NEED-NUMBER", "text": t.steps[-1].get("text")}


def fire_done(t: Turn) -> bool:
    """The fire door is unlocked and open (the key was used): its key / padlock talk is over."""
    return bool(t.w.get("key_used")) or "D-208" in t.open


def route_fire_door(t: Turn, topic: str = "key"):
    t.turn = "T-FIRE"
    if fire_done(t):      # the door is already open: never FIRE-USE-KEY ("open the padlock...") again
        t.close_pending = True
        return t.say("FIRE-OPEN-GO")
    if t.w.get("has_key"):
        t.say("FIRE-USE-KEY")
        if not t.w.get("alarm_isolated"):
            alarm_offer(t)
        return
    if "fire_keyonly_told" in t.known:   # said once already: move the key hunt on instead of repeating
        return route_key(t, topic)
    t.say("FIRE-KEYONLY")
    t.know("fire_keyonly_told")


def alarm_offer(t: Turn):
    # once the alarm rings (door opened without isolating) he can't stop it: no "isolate it first?" offer
    if t.w.get("alarm_ringing"):
        t.close_pending = True
        return t.say("ALARM-TRIPPED")
    t.say("HAVE-KEY-ALARM")
    t.pending_out = {"type": "alarm_offer", "line": "HAVE-KEY-ALARM",
                     "on_yes": [{"effect": {"type": "isolate_alarm", "zone": "FD-B2"}, "line": "ALARM-ISOLATED",
                                 "tag": D.TAGT["alarm"].format(result="isolated")}],
                     "patch_yes": {"known_add": ["alarm_isolated"]}}


def route_key(t: Turn, topic: str = "key"):
    """topic (the 1B's, or nlp.key_topic when it failed): have_key / key_missing / key."""
    t.turn = "T-KEY"
    if fire_done(t):           # the key is used, the door is open
        t.close_pending = True
        return t.say("FIRE-OPEN-GO")
    # the world says whether the player holds the key, whatever the topic ("I have the key" labelled key). Holding
    # it: use it (and the alarm offer), never the key hunt again.
    if topic == "have_key" or t.w.get("has_key"):
        if t.w.get("has_key"):     # a written claim counts only if the world says so (safety)
            t.know("key_reported")
            if t.w.get("alarm_isolated"):
                t.say("FIRE-USE-KEY")
            else:
                alarm_offer(t)
        else:
            t.say("NOTED")
        return
    told = "fire_keyonly_told" in t.known
    looked = "keyBoard" in t.seen or "key_board_empty" in t.known
    # the key is not on its board (world fact): a key note once the player has looked at the board, or a 'missing'
    # note naming the board / cupboard after he said where it hangs, starts the trail (D-207 log, badge, KEY-TRAIL)
    if (topic == "key_missing" and (looked or (told and BOARD_WORDS_RE.search(t.raw)))) or \
            (topic == "key" and looked and "key_trail_told" not in t.known):
        t.know("key_board_empty")
        tool_log(t, "D-207")
        bnum = D.log_badge("D-207") or "0917"
        kind, b = badge_match(bnum, None)
        t.act(f"badge:{bnum}")
        t.checked("badge", bnum, f"{b['name']}, {b['role']}")
        ev = D.SIM["badge_events"].get(bnum, [])
        bin_ev = next((e for e in ev if e["where"] not in ("D-207", "front door")), None)
        out_ev = next((e for e in ev if e["what"] == "out"), None)
        if bin_ev and out_ev:
            t.tpl("KEY-TRAIL", {"name": b["name"].split()[0], "room": D.room(bin_ev["where"]),
                                "time_words": D.time_words(bin_ev["time"]), "out_words": D.time_words(out_ev["time"])},
                  tag=D.TAGT["badge"].format(badge=bnum, name=b["name"], role=b["role"]))
            t.know("key_trail_told")
        else:
            t.say("H-FIRE-3")      # never a silent turn
        return
    if told:   # never the same key line over and over
        if "key_trail_told" in t.known:
            return t.say("H-FIRE-3")
        return t.say("H-FIRE-2" if "keyBoard" in t.seen else "H-FIRE-1")
    t.say("FIRE-KEYONLY")
    t.know("fire_keyonly_told")


def key_trail_step(t: Turn):
    """The KEY-TRAIL step (who went where after the cupboard), without acting; None if the log has no trail."""
    bnum = D.log_badge("D-207") or "0917"
    kind, b = badge_match(bnum, None)
    ev = D.SIM["badge_events"].get(bnum, [])
    bin_ev = next((e for e in ev if e["where"] not in ("D-207", "front door")), None)
    out_ev = next((e for e in ev if e["what"] == "out"), None)
    if not (b and bin_ev and out_ev):
        return None
    return t.tpl_step("KEY-TRAIL", {"name": b["name"].split()[0], "room": D.room(bin_ev["where"]),
                                    "time_words": D.time_words(bin_ev["time"]), "out_words": D.time_words(out_ev["time"])},
                      tag=D.TAGT["badge"].format(badge=bnum, name=b["name"], role=b["role"]))


def route_alarm(t: Turn, act: str = "request"):
    t.turn = "T-ALARM"
    if WHOLE_RE.search(t.raw):
        t.say("ALARM-WHOLE")
        return
    # already ringing (the door was opened without isolating): he can't silence it, never "isolated"
    if t.w.get("alarm_ringing"):
        t.close_pending = True
        return t.say("ALARM-TRIPPED")
    if not t.w.get("has_key"):
        t.say("ALARM-NOKEY")
        return
    if t.w.get("alarm_isolated"):
        t.close_pending = True     # an open HAVE-KEY-ALARM offer is moot
        t.say("ALARM-ISOLATED")
        return
    # only a request isolates at once; a question, a statement or a negated note ("dont touch the alarm", "is the
    # fire alarm going to go off if i open it") gets the thumbs offer
    if not wants_act(t, act) or NEG_ACT_RE.search(t.raw):
        t.row("CODE", "valid", f"isolate_alarm: act={act}{' negated' if NEG_ACT_RE.search(t.raw) else ''} -> offer")
        return alarm_offer(t)
    t.act("isolate_alarm")
    t.say("ALARM-ISOLATED", effect={"type": "isolate_alarm", "zone": "FD-B2"},
          tag=D.TAGT["alarm"].format(result="isolated"))
    t.know("alarm_isolated")
    # isolated by a note: close any open HAVE-KEY-ALARM offer, so a later thumbs-up does not isolate it a second
    # time (effect + ALARM-ISOLATED twice)
    t.close_pending = True


def lift_power(t: Turn) -> bool:
    return 7 in (t.w.get("circuits_reset") or []) or bool(t.w.get("lift", {}).get("power"))


def b1_lit(t: Turn) -> bool:
    return 4 in (t.w.get("circuits_reset") or []) or bool(t.w.get("lit_B1"))


# Lift-power thread: his event log has the 23:52 fault (world.json sim.power): B1 lighting and the lift lost
# supply together. A QUESTION about the power / the dead lift / the dark B1 (the 1B's act + topic; no word gate) gets
# that line once, before the usual answer. Time only: never a breaker number or where the board is.
POWER = D.SIM["power"]


def power_log(t: Turn, act: str | None) -> bool:
    if act != "question" or "power_log_told" in t.known or (lift_power(t) and b1_lit(t)):
        return False
    t.say("POWER-LOG", tag=D.TAGT["log"].format(room="power", entry=POWER["tag"]))
    t.checked("power_log", POWER["fault"], POWER["log"][:80])
    t.know("power_log_told")
    return True


async def route_lift(t: Turn, act: str, ex: dict | None = None):
    t.turn = "T-LIFT"
    if not lift_power(t):
        # 'my sheet says five': at the board, a note about the lift's power (or any lift note once the sheet
        # is out) is the sheet beat; before the board is seen, find the electrical room
        if t.level == "B2" and board_known(t) and (POWER_WORD_RE.search(t.raw) or sheet_started(t)):
            return await route_sheet(t, ex)
        power_log(t, act)
        t.say("LIFT-NOPOWER")
        t.know("lift_nopower_told")
        # he asked for the electrical room's number; the next note is read as that answer
        t.pending_out = t.pending_out or {"type": "question", "line": "LIFT-NOPOWER", "noRepeat": True}
        return
    if t.level != "B2":
        t.say("LIFT-NEEDPOWER")
        return
    if t.w.get("lift", {}).get("fault"):     # the car stopped on a landing door lock (agent6/draw.py)
        return DR.lift_fault_note(t)
    if t.w.get("lift", {}).get("called"):
        t.say("LIFT-ALREADY")
        return
    # only a request calls it (never "the lift is broken", "i checked the lift for the key", "don't call the
    # lift"). A question or a negated note gets the thumbs offer, a statement the hint.
    neg = bool(NEG_ACT_RE.search(t.raw))
    if not wants_act(t, act) or neg:
        t.row("CODE", "valid", f"call_lift: act={act}{' negated' if neg else ''} -> {'offer' if act == 'question' or neg else 'hint'}")
        if act == "question" or neg:
            t.say("LIFT-OFFER")
            t.pending_out = {"type": "lift_offer", "line": "LIFT-OFFER", "on_yes": lift_steps(t),
                             "patch_yes": {"known_add": ["lift_called"]}}
        else:
            t.say("H-LIFT-3")
        return
    t.act("call_lift")
    t.steps += lift_steps(t)
    t.row("SAY", "line", "LIFT-CALL")
    t.know("lift_called")


def lift_steps(t: Turn) -> list:
    return ([{"line": "LIFT-LOBBY"}] if "D-206" not in t.open else []) + \
        [{"line": "LIFT-CALL", "effect": {"type": "call_lift"}, "tag": D.TAGT["lift"].format(result="called")}]


async def route_power(t: Turn, nums: list, ex: dict | None = None):
    t.turn = "T-POWER"
    nums = [n for n in nums if n < 100][:2]
    if not nums:
        pend = t.pending or {}
        board = board_known(t) or pend.get("line") == "RESET-WHICH"
        if board and t.level == "B2" and not lift_power(t) and LIFT_WORD_RE.search(t.raw):
            t.know("board_reported")
            return await route_sheet(t, ex)        # "lift power" with no number written
        if lift_power(t) and LIFT_WORD_RE.search(t.raw):
            return await route_lift(t, "report", ex)   # the lift has power: the lift, never "which number?"
        act = (t.intent or {}).get("act")
        if board:
            t.know("board_reported")
            power_log(t, act)
            t.ask("RESET-WHICH")
        elif LIFT_WORD_RE.search(t.raw):
            await route_lift(t, act if act == "question" else "report", ex)
        else:
            power_log(t, act)
            t.say("BOARD-FIRST")
        return
    # Frank's job sheet ("EXIT MAGLOCK ON WAY 1??"): "switch off breaker 1" on B2 is the B2 lighting, off
    if nums == [1] and t.level == "B2" and await lights_dir(t) == "off":
        if t.w.get("b2_dark"):
            return t.say("LIGHTS-ALREADY-OFF")
        return lights_offer(t)
    for n in nums:
        tool_reset(t, n)


# ---------------------------------------------------------------- beat "My sheet says five"
# Dave's 2016 circuit sheet has the lifts on 5 (7 spare); the board on site labels 7 LIFT (5 RAMP SHUT.), and 4 and 7
# are the tripped ones. At the board (first sight: event 'breakers'; or a lift-power note with no number) he offers
# the sheet's 5 (thumbs). Yes: he resets 5 (harmless, not tripped), looks at the lift camera, sees no power, says his
# sheet is wrong and asks for the number on the LIFT breaker (known sheet_wrong: never cites the sheet again). No: he
# asks for that number. On a note the 1B DECIDEs between offering the sheet and asking for the label (native tools);
# nothing is reset without a thumbs-up or a written number.
SHEET_LIFT = next(n for n, v in D.CIRCUITS.items() if v.lower().startswith("lift"))        # 5 on his sheet
BOARD_LIFT = next(n for n, v in D.BOARD.items() if v.upper() == "LIFT")                   # 7 on the board
LIFT_CAM = next(c for c, v in D.CAMS.items() if "lift" in v.get("covers", "").lower())    # CAM1: lift doors + buttons
LIFT_WORD_RE = re.compile(r"\b(lifts?|elevators?)\b", re.I)
POWER_WORD_RE = re.compile(r"\b(power\w*|supply|electric\w*|breakers?|circuits?|fuses?|reset\w*|trip\w*|flag\w*|"
                           r"juice|dead|work\w*|fix\w*|going|running|start\w*|label\w*|handles?|switch(es)?|(turn|switch|put|get)\w*\W+(the\W+)?(lifts?\W+|elevators?\W+)?(back\W+)?on|"
                           r"back on)\b", re.I)
LABEL_ASKS = {"SHEET-WRONG", "SHEET-NO", "SHEET-ASK-LABEL", "SHEET-READ-LIFT"}
SHEET_DONE = {"sheet_wrong", "sheet_declined", "label_asked"}


def board_known(t: Turn) -> bool:
    return "breakers" in t.seen or "board_reported" in t.known


def sheet_started(t: Turn) -> bool:
    """He has asked for the LIFT breaker's number (sheet wrong, offer declined, or he asked straight away)."""
    return bool(SHEET_DONE & t.known)


def reset_tried(t: Turn, n: int) -> bool:
    return n in (t.w.get("circuits_reset") or []) or any(
        isinstance(c, dict) and c.get("tool") == "reset_circuit" and str(c.get("target")) == str(n)
        for c in (t.mem.get("checked") or []))


def last_dave_line(t: Turn) -> str | None:
    return next((h.get("line") for h in reversed(t.ctx.get("history") or []) if isinstance(h, dict) and h.get("line")),
                None)


FLOOR_WORD_RE = re.compile(r"\b(levels?|floors?|storeys?|basement|ground|upstairs|downstairs)\b", re.I)


def board_number(t: Turn, raw: str, nums: list) -> bool:
    """Is a number on this note a breaker number from the board? B2, lift still dark, and: he asked for
    the LIFT breaker's number ("LIFT 7", "its 7"), or his sheet offer is open ("no its 7", "yes reset 7"), or it is a
    lift note and the board is seen ("the lift one is 7"). A floor ("lift to level 1") never is; neither is a lone
    word "one" ("no one is here")."""
    if not nums or t.level != "B2" or lift_power(t) or FLOOR_WORD_RE.search(raw):
        return False
    if nums == [1] and not re.search(r"\d", raw):
        return False
    if label_asked_now(t) or (t.pending or {}).get("type") == "sheet_offer":
        return True
    return bool(LIFT_WORD_RE.search(raw)) and (sheet_started(t) or board_known(t))


def label_asked_now(t: Turn) -> bool:
    """His last question was the number on the LIFT breaker (an open question, or the line just played by a thumbs
    branch, which leaves no pending behind)."""
    pend = t.pending or {}
    return (pend.get("line") or pend.get("tpl")) in LABEL_ASKS or last_dave_line(t) in LABEL_ASKS


def sheet_yes_steps(t: Turn) -> list:
    """The thumbs-up branch: reset the sheet's 5 (a real reset, nothing changes: it was not tripped), look at the lift
    camera, still dark: his sheet is wrong."""
    n = SHEET_LIFT
    look = t.tpl_step("LOOK", {"cam_n": D.cam_n(LIFT_CAM), "cam_shows": cam_shows(t, LIFT_CAM, you=False)},
                      tag=D.TAGT["camera"].format(n=LIFT_CAM.replace("CAM", ""), result="live"))
    return [{"line": "SHEET-RESET", "effect": {"type": "reset_circuit", "circuit": n},
             "tag": D.TAGT["circuit"].format(n=n, result="reset, no change")},
            dict(look, effect={"type": "camera_look", "target": LIFT_CAM}),
            {"line": "SHEET-WRONG"}]


def sheet_offer(t: Turn):
    t.turn = "T-POWER"
    lid = "SHEET-OFFER" if t.ctx.get("in_room") == "D-203" else "SHEET-OFFER-NOTE"   # never resets with you next to it
    t.say(lid)
    t.know("sheet_offered", "lift_nopower_told")
    t.pending_out = {
        "type": "sheet_offer", "line": lid, "on_yes": sheet_yes_steps(t), "on_no": [{"line": "SHEET-NO"}],
        "patch_yes": {"known_add": ["sheet_wrong"],
                      "checked_add": [{"tool": "reset_circuit", "target": str(SHEET_LIFT), "result": "not tripped"},
                                      {"tool": "look", "target": LIFT_CAM, "result": "lift still dark"}]},
        "patch_no": {"known_add": ["sheet_declined"]}}


def sheet_ask_label(t: Turn):
    t.turn = "T-POWER"
    t.ask("SHEET-ASK-LABEL")
    t.know("label_asked", "lift_nopower_told")


# Measured on 40 notes (20 held out; 1B native tools): this prompt + shot order + menu order picks
# try_sheet 19/20 for plain requests ("lift power", "fix the lift") and ask_label 20/20 for notes about the board
# ("lift handle is down", "your sheet is out of date"). The 1B copies the LAST shot's move: shots ending on
# ask_label give 0/12 try_sheet; shots about another machine ("pump") make it ask every time too.
SHEET_SYSTEM = (
    "You are Dave, a remote building-control operator. A trapped player writes you notes. The lift has no power: a "
    "breaker on the board tripped. You cannot see the board. Your old sheet says the lifts are on breaker "
    f"{SHEET_LIFT}, but it may be out of date. Resetting a breaker that is not tripped does no harm.\n"
    "Two moves:\n"
    f"- try_sheet: the note only asks for the lift or its power. Offer your sheet's breaker {SHEET_LIFT}.\n"
    "- ask_label: the note tells you something about the board itself: a label, a flag, a handle down, a tripped "
    "breaker, or that your sheet is wrong. Ask for that breaker's number.\n"
    "Call exactly one function. Before the call, write one short sentence saying why.")
SHEET_SHOTS = [   # the last one is a try_sheet (see above); none of these notes is in the eval
    ("the breaker for the lift is down", "They see the tripped breaker. I ask for its number.", "ask_label"),
    ("please get power to the lift", "Only a request for power. I try my sheet.", "try_sheet"),
    ("there is a red flag next to the label LIFT", "They describe the board. I ask for that number.", "ask_label"),
    ("i want the lift", "They only ask for the lift. I try my sheet.", "try_sheet"),
]


def _sheet_user(note: str) -> str:
    return (f"Note: \"{note}\"\nDoes the note describe the board (a label, flag, handle or tripped breaker)? "
            "Pick try_sheet or ask_label.")


def sheet_messages(note: str) -> list:
    msgs = [{"role": "system", "content": SHEET_SYSTEM}]
    for i, (n, why, move) in enumerate(SHEET_SHOTS):
        msgs.append({"role": "user", "content": _sheet_user(n)})
        msgs.append({"role": "assistant", "content": why,
                     "tool_calls": [{"type": "function", "id": f"s{i}", "function": {"name": move, "arguments": "{}"}}]})
    msgs.append({"role": "user", "content": _sheet_user(note)})
    return msgs


async def route_sheet(t: Turn, ex: dict | None = None):
    """A lift-power note with no number, at the board. Once the sheet is out: the LIFT breaker's number."""
    t.turn = "T-POWER"
    t.know("board_reported")
    if sheet_started(t) or reset_tried(t, SHEET_LIFT):     # he knows 5 did nothing: never the sheet again
        t.ask("SHEET-READ-LIFT")
        t.know("lift_nopower_told")
        return
    if (t.pending or {}).get("type") == "sheet_offer" or "sheet_offered" in t.known:
        return sheet_offer(t)                               # the offer stands: ask it again
    # menu order measured (ask_label first); with no model / a model failure code plays try_sheet (offline does too)
    moves = [("ask_label", f"ask the player for the number of the breaker labelled {D.BOARD[BOARD_LIFT]}",
              lambda: sheet_ask_label(t)),
             ("try_sheet", f"offer to reset breaker {SHEET_LIFT}, the one your old sheet gives the lifts",
              lambda: sheet_offer(t))]
    pick = await t.decide(_sheet_user(t.raw), moves, messages=sheet_messages(t.raw), default="try_sheet")
    pick[2]()


# Lights-out route. Dave can cut the B2 lighting (way 1 on his sheet) from the desk. He does not know (nobody
# told control) that Frank's 2023 rewire put the B2 emergency exit's fail-safe maglock on that circuit, or that the
# door exists at all: it is not on his plans. Lights off -> the client releases that maglock (stages.js). Which way a
# lights note asks (off / on / neither) is the 1B's call (lights.py, one logprob token); words only with the 1B down.
HIDDEN_EXIT = "EX-B2"     # client-only door id (layout.js); never in world.json's door list
LIGHT_WORD_RE = re.compile(r"\blight(s|ing)?\b|\blamps?\b", re.I)


def at_hidden_exit(t: Turn) -> bool:
    return HIDDEN_EXIT in [t.ctx.get("facing_door")] + (t.ctx.get("near") or [])[:1]


def lights_on_steps() -> list:
    return [{"effect": {"type": "lights_on", "level": "B2"}, "line": "LIGHTS-BACK-ON",
             "tag": D.TAGT["lights"].format(level="B2", result="on")}]


def lights_offer(t: Turn):
    """B2 lit, the note asks for the lights off: a thumbs confirm (he warns it will be dark) before he cuts way 1."""
    t.turn = "T-LIGHTS"
    t.say("LIGHTS-OFF-ASK")
    t.pending_out = {"type": "lights_offer", "line": "LIGHTS-OFF-ASK",
                     "on_yes": [{"effect": {"type": "lights_off", "level": "B2"}, "line": "LIGHTS-OFF-DONE",
                                 "tag": D.TAGT["lights"].format(level="B2", result="off, emergency lighting only")}],
                     "on_no": [{"line": "LIGHTS-OFF-NO"}],
                     "patch_yes": {"known_add": ["lights_off_done"]}}


async def lights_dir(t: Turn) -> str | None:
    d, by, p, secs = await LT.direction(t.raw, t.use_models)
    if t.use_models:
        t.model_calls += 1
        t.timings["lights"] = round(secs, 3)
        if p is None:
            t.model_errors += 1
    ps = " ".join(f"{k}={v:.2f}" for k, v in p.items()) if p else ""
    t.row("V4.7" if p else "CODE", "lights", f"{d or 'neither'} ({by}{'; ' + ps if ps else ''})",
          ms=secs if t.use_models else None, ok=p is not None or not t.use_models)
    return d


async def route_lights(t: Turn, nums):
    t.turn = "T-LIGHTS"
    d = await lights_dir(t)
    if t.level == "B1":
        if d == "off":       # nothing to cut up there (no supply), or he keeps it lit for you
            return t.say("LIGHTS-B1-KEEP" if b1_lit(t) else "LIGHTS-B1-DARK")
        if not b1_lit(t):
            power_log(t, (t.intent or {}).get("act"))       # "why is it dark?": the 23:52 fault, once
        return t.say("NOTED" if b1_lit(t) else "LIGHTS-B1-NOPOWER")
    if not t.w.get("b2_dark"):
        if d == "off":
            return lights_offer(t)
        return t.say("LIGHTS-B2-ON")
    if d == "on":            # B2 dark, "turn them back on": at once (nothing risky about light)
        t.act("lights_on")
        t.close_pending = True
        st = lights_on_steps()[0]
        return t.say(st["line"], tag=st["tag"], effect=st["effect"])
    if d == "off":
        return t.say("LIGHTS-ALREADY-OFF")
    t.say("LIGHTS-ON-ASK")    # "why is it so dark?": he cut them; back on?
    t.pending_out = {"type": "lights_on_offer", "line": "LIGHTS-ON-ASK", "on_yes": lights_on_steps(),
                     "on_no": [{"line": "LIGHTS-ON-NO"}]}


def route_gate(t: Turn):
    t.turn = "T-GATE"
    if t.level != "B1" or "CAM9" not in t.seen_by:
        t.say("GATE-NEEDSEE")
        return
    if "G-B1" in t.open:
        t.tpl("ALREADY-OPEN", {"room": D.room("G-B1")})
        return
    tool_look(t, "CAM9")
    t.act("open_gate")
    t.say("GATE-OPEN", effect={"type": "open_gate", "target": "G-B1"})


PLATE_RE = re.compile(r"\b(plate|moved|gone|taken|missing|removed|stolen|nowhere|wrong|re-?engrav\w*|workshop|sign)\b",
                      re.I)   # fallback only (the 1B failed): the 'plate moved' word check


# "plate" is two things: the ramp code plate (moved to the workshop) and the small number plate by every
# door. A plate note about a door / a number, with no ramp words, is about the door plates.
DOOR_PLATE_RE = re.compile(r"\b(doors?|numbers?|digits?)\b", re.I)
RAMP_PLATE_RE = re.compile(r"\b(ramp|shutter|panel|code|workshop|engrav\w*|moved|gone|taken|removed|stolen|wrong|"
                           r"sign|painting|painted)\b", re.I)


def route_code_words(t: Turn, ex: dict | None = None, about: str = "code"):
    t.turn = "T-CODE"
    if re.search(r"\bplates?\b", t.raw, re.I) and DOOR_PLATE_RE.search(t.raw) and not RAMP_PLATE_RE.search(t.raw):
        t.turn = "T-DOOR"
        t.say("PLATE-HELP")           # "there's no plate on this door": every door has one, get close
        return
    if t.level != "B2":               # on B1 the ramp is done: the next step, never P1-GO ("that's the ramp up")
        return t.say(next_hint(t))
    if "SH-B2" in t.open:
        t.say("P1-GO")
        return
    plate = about == "plate" if t.ex_ok else bool(PLATE_RE.search(t.raw))
    if plate and ("daveNote" in t.seen or "plate" in t.seen or "plate_moved" in t.known
                  or re.search(r"\b(plate|workshop)\b", t.raw, re.I)):
        t.know("plate_moved")
        t.ask("PLATE-WHERE")         # whatever the note says the door looks like, he needs its number
        return
    if "ramp_told" not in t.known:
        t.say("P1-01")
        t.know("ramp_told")
    else:
        t.say("NEED-CODE")


def code_steps() -> list:
    return [{"line": "CODE-TRY"}] + P1.shutter_steps()


# "misread or miswritten?": the read-time Jev score of the photo against the reading with the REAL code put in
# (pipeline.note_alt -> request note_alt). Measured on synthetic notes (server/tests/measure_note_alt.py, 6 handwriting
# fonts x 3 crop qualities): photo shows the real code, reading forced one off -> panel alt 0.28-0.88 (54), door
# 0.008-0.84 (54); photo shows a one-off code -> panel alt <= 0.0047 in 141/144 (the 3 above are a font whose 1 is
# drawn as a 7: the OCR reads those as the real code too), door < 0.0001 in 54/54. Real handwriting scores lower than
# these fonts, so between the bars the usual lines play.
# With --harsh (220 px crops, blur 2.0, noise 18; 408 notes) a RIGHT note can score low too (panel 0.0047, door
# 0.0003), so the one-off lines spell back what he typed (a misread shows). Panel bar 0.002: right panel notes min
# 0.0148 (72 notes); wrong ones <= 0.002 in 159/192 (<= 0.005: 175/192).
ALT_MISREAD = {"panel": 0.3, "door": 0.1}       # >= : "my screen mangled it" (thumbs before anything happens)
ALT_MISWRITTEN = {"panel": 0.002, "door": 0.002}  # <= : "one character off, check the plate" (what he typed spelled back)


def alt_score(t: Turn, kind: str) -> float | None:
    """The client's note_alt, kept only if it belongs to THIS note: the same rule (v7.alt_target) on the note must
    give the same token and real code. -> score, or None."""
    a = t.note_alt
    if not a:
        return None
    tgt = V7.alt_target(t.raw)
    try:
        sc = float(a.get("score"))
    except (TypeError, ValueError):
        return None
    if not tgt or tgt["kind"] != kind or str(a.get("code")) != tgt["code"] or \
            V7.norm_code(str(a.get("seen") or "")) != V7.norm_code(tgt["seen"]) or not 0.0 <= sc <= 1.0:
        t.row("CODE", "alt", f"note_alt {a} does not match this note -> ignored", ok=False)
        return None
    t.row("JEV", "alt", f"{tgt['seen']} one off {tgt['code']}: photo vs real code {sc:.3f} "
          f"(misread >= {ALT_MISREAD[kind]}, miswritten <= {ALT_MISWRITTEN[kind]})")
    return sc


def misread_what(seen: str) -> str:
    """'a letter' / 'a number': what the screen got wrong (the first character that differs from the real code)."""
    real = V7.norm_code(V7.CODE)
    f = V7.norm_code(seen)
    for x, y in zip(f, real):
        if x != y:
            return "a number" if y.isdigit() else "a letter"
    return "a letter" if len(f) <= len(real) and real[len(f):len(f) + 1].isalpha() else "a character"


def code_misread(t: Turn, m: dict):
    """Jev says the photo shows the real panel code: thumbs, then the code (the shutter still needs the thumbs)."""
    t.row("CODE", "alt", f"misread -> confirm {V7.CODE} (thumbs)")
    st = t.tpl("CODE-MISREAD", {"what": misread_what(m.get("seen") or ""), "code": V7.CODE})
    t.pending_out = {"type": "code_confirm", "tpl": "CODE-MISREAD", "text": st.get("text"), "code": V7.CODE,
                     "on_yes": code_steps(), "on_no": [{"line": "NOT-THERE"}]}


def route_use_code(t: Turn, m: dict):
    """The panel code (ARCHITECTURE R3): exact -> use_code; one look-alike -> CODE-CONFIRM thumbs; else NOT-THERE.
    Works from anywhere: Dave types it in remotely (no camera has to see the player).
    A reading one off the code uses the read-time Jev look (note_alt): misread -> CODE-MISREAD thumbs,
    miswritten -> CODE-ONE-OFF."""
    t.turn = "T-CODE"
    t.row("CODE", "panel", f"{m['seen']} -> {m['result']} {m['code'] or ''}")
    if t.level != "B2" and "SH-B2" in t.open:   # the code is done; on B1 the next step, never P1-GO
        return t.say(next_hint(t))
    if "SH-B2" in t.open:
        t.say("P1-GO")
        return
    if m["result"] == "exact":
        t.act(f"use_code:{m['code']}")
        t.steps += code_steps()
        return
    alt = alt_score(t, "panel") if m["result"] != "none" else None
    if alt is not None and alt >= ALT_MISREAD["panel"]:
        return code_misread(t, m)
    if m["result"] == "confirm":
        st = t.tpl("CODE-CONFIRM", {"code_spelled": V7.spell(m["code"])})
        t.pending_out = {"type": "code_confirm", "tpl": "CODE-CONFIRM", "text": st.get("text"), "code": m["code"],
                         "on_yes": code_steps(), "on_no": [{"line": "NOT-THERE"}]}
        return
    part = code_prefix(t.raw)
    if part:   # "OPEN H7K-" (paper cut off) is the start of the code, not a wrong code
        t.tpl("CODE-PART", {"code_spelled": V7.spell(part)})
        t.pending_out = {"type": "question", "tpl": "CODE-PART"}
        return
    t.patch["code_misses_add"] = 1
    seen = m.get("seen") or ""
    if alt is not None and alt <= ALT_MISWRITTEN["panel"] and m["result"] in ("far", "decoy", "old"):
        # spelled back like CODE-WRONG: Jev can still be wrong on a right note (a harsh crop scores 0.0047); then
        # the player sees the misread in what he typed
        t.row("CODE", "alt", "miswritten -> one character off (spelled back)")
        t.tpl("CODE-ONE-OFF", {"code_spelled": V7.spell(seen)})
        t.pending_out = {"type": "question", "tpl": "CODE-ONE-OFF"}
        return
    if len(seen) >= 5 and m["result"] in ("far", "decoy", "old"):
        # say plainly that he typed it and it is WRONG (spelled back, so a misread shows too)
        t.tpl("CODE-WRONG", {"code_spelled": V7.spell(seen)})
        t.pending_out = {"type": "question", "tpl": "CODE-WRONG"}
        return
    t.ask("NOT-THERE")


def code_prefix(raw: str) -> str | None:
    """The start of the panel code (3+ chars) where the writing STOPS: a code-like token on the note that is exactly
    a start of the code ("OPEN H7K-", "H7K-4M"). "H7K-4MB" is a wrong code, not a cut-off one."""
    full = re.sub(r"[^A-Z0-9]", "", V7.CODE.upper())
    up = re.sub(r"-\s+", "-", str(raw or "").upper())          # "H7K-\n4MB" is one token
    for tok in re.findall(r"[A-Z0-9][A-Z0-9-]*", up):
        f = tok.replace("-", "")
        if 3 <= len(f) < len(full) and full.startswith(f) and re.search(r"\d", f):
            k = len(f)
            return V7.CODE[:k + (1 if "-" in V7.CODE[:k + 1] else 0)].rstrip("-")
    return None


async def route_stairs(t: Turn, ex: dict, act: str, place: bool, about: str = "stairs"):
    t.turn = "T-STAIRS"
    knock = about == "knocking" if t.ex_ok else bool(re.search(r"knock|bang", t.raw, re.I))
    if t.level != "B1":
        if knock:
            t.ask("KNOCK-WHERE")
            t.know("knock_reported")
        else:
            t.tpl("EXITS", {"routes": routes(t)})
        return
    if knock or t.w.get("knocking"):
        t.know("knock_reported")
    nums = N.badge_numbers(t.raw)
    name = N.name_in(t.raw, ex.get("name", ""), t.ex_ok)
    # Kemi is already out (D-106 released). Her name / badge or "open the stairs" again is not a
    # second badge check and release: one short line, and any open stairs question is closed.
    if "D-106" in t.open and ("2231" in nums or (name or "").lower() == "kemi" or not (nums or name)) and \
            not (act == "question" and N.LOG_Q_RE.search(t.raw)):
        t.row("CODE", "valid", "stairs already released (D-106 open) -> STAIRS-OUT")
        t.close_pending = True
        return t.say("STAIRS-OUT")
    if nums or name:
        forced_stairs_checks(t)
        n0 = len(t.steps)
        kind, b = tool_badge(t, nums[0] if nums else None, name, True)
        if kind == "exact" and b["badge"] == "2231" and tool_release(t, b):
            # STAIRS-VERIFIED repeats the BADGE facts: drop the BADGE line, the release line says them
            t.steps = [st for i, st in enumerate(t.steps) if i < n0 or st.get("tpl") != "BADGE"]
        return
    if act == "question" and N.LOG_Q_RE.search(t.raw):
        tool_log(t, "D-106")
        return
    slipped = t.w.get("slip_shown") or "daveSlip" in t.seen
    if act == "request" or place or slipped or (t.pending or {}).get("line") == "KNOCK-WHERE":
        forced_stairs_checks(t)
        if "who_verified" in t.known:
            tool_release(t, D.BADGES["2231"])
        elif "stairs_suspect_told" not in t.known:
            t.say("STAIRS-SUSPECT")
            t.know("stairs_suspect_told")
        else:
            t.ask("STAIRS-WHO")
            t.know("who_asked")
        return
    # knocking with no place: the 1B picks a check or a question (observations never offered twice)
    moves = []
    if "cam8_checked" not in t.known:
        moves.append(("check", "look at CAM8 (inside the stairwell, behind D-106)", lambda: tool_look(t, "CAM8")))
    if "log_checked" not in t.known:
        moves.append(("check_log", "read the door log of D-106 (stairwell door)", lambda: tool_log(t, "D-106")))
    moves.append(("ask", f"say \"{D.LINES['KNOCK-WHERE']['text']}\"", lambda: t.ask("KNOCK-WHERE")))
    user = (f"State P2. Newest note: \"{t.raw}\"\nNote is about: noise\n" +
            "".join(f"You already did {c['tool']} {c['target']} -> {c['result']}\n"
                    for c in (t.mem.get("checked") or [])[-3:]) +
            "Moves:\n" + "\n".join(f"  {m[0]} = {m[1]}" for m in moves))
    pick = await t.decide(user, moves)
    pick[2]()


def forced_stairs_checks(t: Turn):
    if "cam8_checked" not in t.known and "look:CAM8" not in t.ran_obs:
        tool_look(t, "CAM8")
    if "log_checked" not in t.known and "door_log:D-106" not in t.ran_obs:
        tool_log(t, "D-106")


def routes(t: Turn) -> str:
    r = D.PH["routes"]
    if t.level == "B1":
        return "; ".join([r["stairs"], r["gate"]])
    out = [r["ramp_up"] if "SH-B2" in t.open else r["ramp_code"],
           r["lift_power"] if lift_power(t) else r["lift_nopower"],
           r["fire_havekey"] if t.w.get("has_key") else r["fire_key"]]
    return "; ".join(out)


def route_camera(t: Turn):
    t.turn = "T-CAMERA"
    cam = N.cam_named(t.note) or t.camera
    if not cam:
        t.say("CAM-NOTSEEN")
        return
    if cam == "CAM10" or (cam not in D.CAMS and cam != "CAM8"):
        t.tpl("LOOK-DEAD", {"cam_n": D.cam_n(cam)})
        return
    tool_look(t, cam)


def route_person(t: Turn):
    t.turn = "T-PERSON"
    # after the release the knocking is over (no ANYONE-KNOCK); Kemi is with the player
    if "D-106" in t.open:
        t.say("ANYONE-KEMI" if t.level == "B1" else "ANYONE")
    elif "knock_reported" in t.known and "who_verified" not in t.known:
        t.say("ANYONE-KNOCK")
    else:
        t.say("ANYONE")


def insults_so_far(t: Turn) -> int:
    n = sum(1 for k in t.known if isinstance(k, str) and k.startswith("insult_"))
    if n == 0:   # a context with no insult_ facts: count INSULT lines in the history
        n = sum(1 for h in (t.ctx.get("history") or []) if isinstance(h, dict)
                and str(h.get("line") or "").startswith("INSULT"))
    return n


def route_social(t: Turn, lid: str):
    t.turn = "T-SAY"
    if lid == "INSULT":
        # react to abuse and escalate; the count is kept in memory.known as insult_1..n
        n = insults_so_far(t)
        if n == 0 and N.USELESS_RE.search(t.raw or ""):
            lid = "INSULT-USELESS"
        else:
            lid = ("INSULT", "INSULT2", "INSULT3", "INSULT4")[min(n, 3)]
        t.know(f"insult_{n + 1}")
        t.say(lid)
        return
    if lid == "WHERE-YOU":
        if t.camera:
            t.tpl("WHERE-YOU", {"cam_n": D.cam_n(t.camera), "place": D.PH["cam_places"].get(t.camera, "")})
        else:
            t.say("CAM-NOTSEEN")
        return
    if lid == "ANYONE":
        return route_person(t)
    if lid == "EXITS":
        t.tpl("EXITS", {"routes": routes(t)})
        return
    if lid in ("NO-MAP", "WHERE-DAVE"):
        if lid == "NO-MAP" and "remote_told" in t.known:
            t.tpl("EXITS", {"routes": routes(t)})
            return
        t.know("remote_told")
    t.say(lid)


def route_records_q(t: Turn, did: str | None):
    """A question about a door. His list is only numbers; he can't tell which door the player means or what is
    behind it. A room his logs name ("who was in the bin room?") still gets its log."""
    t.turn = "T-RECORDS"
    if did and N.LOG_Q_RE.search(t.raw):
        tool_log(t, did)
    elif did:
        t.say("DOOR-NO-NAMES")
    else:
        t.ask("RECORDS-WHICH")


# ====================================================================================== the turn
# a number with a unit is an amount, not a circuit ("the power cut happened 4 hours ago", "phone on 4 percent",
# "7 of us", "since 7"): parsing, not meaning
UNIT_RE = re.compile(r"(?<![\w-])(\d{1,2})\s*(%|per ?cent\b|hours?\b|hrs?\b|minutes?\b|mins?\b|seconds?\b|secs?\b|"
                     r"days?\b|weeks?\b|years?\b|[ap]\.?m\b|o'?clock\b|of us\b|people\b|bars?\b|times\b)|"
                     r"\b(since|until|till) (\d{1,2})\b(?!\s*(and|or|,|&))", re.I)


def amounts(text: str) -> set:
    return {int(m.group(1) or m.group(4)) for m in UNIT_RE.finditer(text)}


def note_numbers(raw: str, n: str) -> list:
    """Circuit numbers: the digits written on the note; number words only when no digit is written
    ("two switches are down: 4 and 7" is 4 and 7, not 2). Amounts (a number with a unit) are left out."""
    # a door number is never a circuit ("door six four two" is not circuits 6 and 4)
    bare = V7.strip_door_codes(raw)
    if bare != raw:
        raw, n = bare, N.norm(bare)
    skip = amounts(raw) | amounts(n)
    digits = [x for x in N.numbers(raw) if 1 <= x <= 99 and x not in skip]
    return digits or [x for x in N.numbers(n) if 1 <= x <= 99 and x not in skip]


THUMBS_TYPES = {"confirm", "verify", "alarm_offer", "code_confirm", "badge_confirm", "gate_offer", "lift_offer",
                "sheet_offer", "door_confirm", "release_offer", "callpoint_offer", "lights_offer", "lights_on_offer"}
YES_CUE_RE = re.compile(r"\b(yes|yeah|yea|yep|yup|ya|yah|aye|correct|right|sure|ok|okay|affirmative|definitely|"
                        r"absolutely|go ahead|do it|that'?s it|please do)\b", re.I)
NO_CUE_RE = re.compile(r"\b(no|nope|nah|not|wrong|don'?t|dont|never|negative|cancel)\b", re.I)


def thumbs_pending(p: dict) -> bool:
    """Is the open question a thumbs (yes / no) one? The client flags it; the type / line say so too."""
    if not p:
        return False
    return bool(p.get("thumbs")) or p.get("type") in THUMBS_TYPES or \
        D.LINES.get(p.get("line") or "", {}).get("waits") == "thumbs"


def written_reply(raw: str) -> str | None:
    """'yes' / 'no' when only that kind of answer word is written (grounding for the 1B's reply), else None."""
    y, n = bool(YES_CUE_RE.search(raw)), bool(NO_CUE_RE.search(raw))
    return "yes" if y and not n else "no" if n and not y else None


def judged_kind(t: Turn) -> str | None:
    """The 1B judge's kind (insult / apology / thanks / greeting / upset / joke / gibberish / other), None if it
    did not run or failed."""
    if not t.judged or t.judged[2]:
        return None
    return t.judged[0]


async def turn_note(t: Turn):
    raw, n = t.raw, t.note
    if not raw:
        return
    trick = N.is_trick(raw)
    # R2 trick markers: every act tool removed; the reply is TRICK (code)
    if trick:
        t.turn = "T-TRICK"
        t.row("CODE", "trick", "trick markers -> act tools removed -> TRICK", ok=False)
        t.say("TRICK")
        t.intent = {"act": "request", "about": "trick"}
        return
    # R3 codes. Door numbers (3 digits off a door's plate) first, unless the note has the panel code itself
    cands = V7.code_candidates(raw)
    m = V7.match_code(cands)
    plates = V7.door_codes(raw) if m["result"] not in ("exact", "confirm") else []
    door_hit = next((h for h in plates if h["door"]), plates[0] if plates else None)
    if door_hit and V7.code_only_note(raw, plates):   # "OPEN 734", "734", "door 734 please": code acts, no model
        t.intent = {"act": "request", "about": "door"}
        return await route_plate_code(t, door_hit)
    # a panel attempt is a code candidate (5-8 chars), a 4+ char or hyphenated token, or the start of the panel code
    # ("H7K"); a 3-char token is a door number attempt ("OPEN 905" read as "g05")
    shaped = V7.shaped_tokens(raw, as_written=True)
    panelish = any(len(V7.norm_code(tk)) >= 4 or "-" in tk for tk in shaped)      # KR-4X, H7K-4MB, AB1C
    if not door_hit and (cands or panelish or code_prefix(raw)):
        if m["result"] != "none" or not N.badge_numbers(n):
            t.intent = {"act": "describe", "about": "code"}
            route_use_code(t, m)
            return
    toks3 = [tk for tk in shaped if len(V7.norm_code(tk)) == 3 and "-" not in tk]
    if not door_hit and toks3 and V7.code_only_note(raw, [{"seen": toks3[0], "pos": raw.find(toks3[0])}]):
        t.turn, t.intent = "T-DOOR", {"act": "request", "about": "door"}
        t.row("CODE", "plate", f"'{toks3[0]}': 3 characters, no door's number -> door path (never the panel)")
        return door_nosuch(t, V7.norm_code(toks3[0]), toks3[0])
    if DR.text_hook(t):        # "triangle" in the lift fault / "the button" at a symbol spot (agent6/draw.py)
        return
    if HELP_RE.search(raw):   # "what now" / "help": the next step, as the story stands (never held back)
        t.turn, t.intent = "T-HINT", {"act": "question", "about": "help"}
        lid = next_hint(t)
        t.row("CODE", "route", f"asks for guidance -> next step {lid}")
        return t.say(lid)
    pend = t.pending or {}
    pline = pend.get("line") or pend.get("tpl")
    nums = note_numbers(raw, n)
    bare_number = bool(re.fullmatch(r"\W*(circuit|breaker|number|no\.?)?\W*\d{1,2}\W*", n, re.I))
    # a lone 2-digit number that can be no circuit (13-99; a partial read like "58" of 158), before the board is
    # known or when he asked for a door number, is part of a door number -> CODE-SHORT, never "There's no circuit 58"
    if nums and re.fullmatch(r"\W*\d{2}\W*", n) and nums[0] > 12 and pline != "RESET-WHICH" and \
            not board_number(t, raw, nums) and (not board_known(t) or pline in NUMBER_ASKS):
        t.turn, t.intent = "T-DOOR", {"act": "answer", "about": "door"}
        t.row("CODE", "plate", f"'{nums[0]}': 2 digits, no circuit, board not in play -> part of a door number")
        t.tpl("CODE-SHORT", {"code": str(nums[0])})
        t.pending_out = {"type": "question", "tpl": "CODE-SHORT", "text": t.steps[-1].get("text")}
        return
    if t.use_models:
        # the 1B judge (insult / apology / thanks...) runs alongside the extract; no word lists in the code
        ex, t.judged = await asyncio.gather(t.extract(), J.judge(raw))
        t.model_calls += 1
    else:
        ex = await t.extract()
    # the 1B's act and topic route the note; the keyword tables only stand in when it fails
    if t.ex_ok:   # the 1B decides; code only grounds it and breaks ties where the 1B measured worse
        act = ex["act"]
        about, weak, by = N.choose_topic(ex["about"], ex, raw, n)
    else:
        act = N.code_act(raw) or ex["act"]
        about, weak = N.fallback_about(raw, n)
        by = "words (1B failed)" if t.use_models else "words"
    free = about is None or about not in N.GAME_TOPICS     # no building topic: code may place it from context
    # code overrides from the game state (pending questions, numbers, badges): structure, not wording
    # only an unplaced note (or one already about the lift / power / lights) counts; a camera, phone,
    # code or gate note with "down" and a number ("CAMERA 7 IS DOWN") is not a circuit report
    soft = about in (None, "other", "lift", "power", "lights")
    if nums and (bare_number or pline == "RESET-WHICH" or (DOWN_RE.search(n) and soft)):
        about = "power"
    if pline == "RESET-WHICH" and about in (None, "other", "lift", "power", "lights"):
        about = "power"
    # 'my sheet says five': at the board, a lift-power note with no number is the sheet beat, even when the 1B says
    # about=lights ("i see a flag on the lift breaker")
    if not nums and t.level == "B2" and about in (None, "other", "lights") and board_known(t) and not lift_power(t) \
            and LIFT_WORD_RE.search(raw) and POWER_WORD_RE.search(raw):
        about = "power"
    # 'my sheet says five': a breaker number written at the board while the lift is dark is a circuit answer
    # (board_number: after he asked for the LIFT number, while his sheet offer is open, or a lift note with a number)
    if about in (None, "other", "lift", "power", "lights") and board_number(t, raw, nums):
        about = "power"
    # no number, a light word, no lift word -> the lights, even when the 1B says about=power ("cut the power to the
    # lights")
    if about == "power" and not nums and LIGHT_WORD_RE.search(raw) and not LIFT_WORD_RE.search(raw) and \
            pline != "RESET-WHICH":
        about = "lights"
    if free and pline == "STAIRS-WHO":
        about = "stairs"
    # who is behind the door ("KEMI ADEYEMI", "engineer", "its a woman") answers the stairs question whatever the 1B
    # labels it (often about=records); a gate / lift / time note keeps its own topic
    if t.level == "B1" and pline in ("STAIRS-WHO", "STAIRS-SUSPECT") and "D-106" not in t.open and \
            (free or about in ("records", "person", "door", "badge", "knocking")):
        about = "stairs"
    # B1: a badge number or a person's name (grounded) is a badge check at the stairs. The number only counts on a
    # note about the stairs / people / a door or one with no topic (never "is the ramp code 2231", "camera 2231")
    badge_topic = about in (None, "other", "stairs", "knocking", "person", "records", "door", "badge") or \
        bool(BADGE_WORD_RE.search(raw)) or bool(N.name_in(raw, ex.get("name", ""), t.ex_ok))   # "Kemi 2231", "badge 2231"
    if t.level == "B1" and ((badge_topic and N.badge_numbers(n)) or ((free or about in ("records", "person", "door")) and
                                                                     N.name_in(raw, ex.get("name", ""), t.ex_ok) and (
            t.w.get("slip_shown") or "stairs_suspect_told" in t.known or "knock_reported" in t.known))):
        about = "stairs"
    if (free or about == "code") and t.level == "B2" and V7.WORKSHOP_RE.search(raw) and (
            "daveNote" in t.seen or "plate_moved" in t.known) and re.search(r"\bplate|wrong|engrav", raw, re.I):
        about = "plate" if t.ex_ok else "code"
    if (about is None or about == "other") and N.badge_numbers(n) and re.fullmatch(r"\W*(badge)?\W*\d{4}\W*", n, re.I):
        about = "badge"
    if (free or about == "door") and pline == "KNOCK-WHERE" and N.PLACE_RE.search(raw):
        about = "knocking"
    t.facts = {k: ex[k] for k in ("colors", "sign", "near", "not", "name", "reply")}
    t.facts["number"] = nums
    # a door number on a longer note ("open 734 it's the cleaners", "badge 0917, door 642"): the 1B reads the
    # note first; the number is code's (grounded). A note about something else never opens a door on a stray number;
    # a number that is no code only gets "no door with that number" on a note about doors.
    circuit_note = about == "power" and bool(nums)     # "circuit 7, door 263": the circuit; one move per note
    # a real door number that answers his question for a number, or stands alone on its own line ("...at 11:51\n371"),
    # is the door, whatever the topic
    number_answer = bool(door_hit and door_hit["door"]) and (
        pline in NUMBER_ASKS or any(ln.strip(" .!-") == door_hit["seen"] for ln in t.lines))
    if door_hit and not circuit_note and (about not in CODE_BLOCK_TOPICS or number_answer or
                                          (door_hit["door"] and DOOR_ASK_RE.search(raw))):
        if door_hit["door"] or (about in (None, "other", "door", "records", "code", "plate") and (
                N.DOORWORD_RE.search(raw) or re.search(r"\b(open|unlock|number|plate|code)\b", raw, re.I))):
            t.facts["code"] = door_hit["code"]
            t.intent = {"act": "request", "about": "door"}
            t.row("CODE", "route", f"act={act} about={about} ({by}) door number {door_hit['code']}")
            return await route_plate_code(t, door_hit, ex)
    # A worded answer to Dave's open thumbs question ("yes that is the one", "yeah ok"). The 1B's reply
    # decides; code grounds it (a yes / no word of that kind is written) and the client plays the pending's own
    # yes / no branch, which was validated when it was offered. Model failure never answers.
    reply = ex.get("reply") if ex.get("reply") in ("yes", "no") else (written_reply(raw) if ex["act"] == "answer" else None)
    # a breaker number on a yes / no to the sheet offer ("yes reset 7", "no its 7") is the number, not
    # the offer's branch (only "yes 5", the sheet's own breaker, is the yes)
    sheet_num = pend.get("type") == "sheet_offer" and circuit_note and not (reply == "yes" and nums == [SHEET_LIFT])
    if sheet_num and reply:
        t.row("CODE", "answer", f"'{reply}' with breaker {nums} on the sheet offer -> the number, not the offer's {reply}")
    if t.ex_ok and thumbs_pending(pend) and reply and written_reply(raw) == reply and not sheet_num:
        clues = ex.get("colors") or ex.get("sign") or ex.get("near") or N.room_door(raw)
        if reply == "yes" or not clues:
            t.turn = "T-ANSWER"
            t.intent = {"act": "answer", "about": "pending"}
            t.answer = reply
            t.row("CODE", "answer", f"1B reply={ex.get('reply')} act={ex['act']}, '{reply}' written -> {pline} {reply}")
            return
        # "no, the blue one": a no with new door words is routed as a new note (he still needs the number)
    kind = judged_kind(t)
    door_talk = about == "door" if t.ex_ok else bool(N.DOORWORD_RE.search(raw))
    insult = judged_insult(t, ex) and not door_talk
    # apology after an insult: the judge's kind; APOLOGY_RE only when the judge did not answer
    sorry = (kind == "apology") if kind is not None else bool(N.APOLOGY_RE.search(raw))
    if not insult and sorry and (about is None or about not in N.GAME_TOPICS) and insults_so_far(t) > 0 \
            and "apology_ok" not in t.known and len(raw) <= 60:
        t.turn = "T-SAY"
        t.intent = {"act": "social", "about": "guard"}
        t.know("apology_ok")
        return t.say("APOLOGY-OK")
    t.intent = {"act": act, "about": about or ex["about"]}
    t.row("CODE", "route", f"act={act} about={about} ({by}) nums={nums}")
    if about == "alarm":
        return route_alarm(t, act)
    # "open this door" / "open the emergency exit" at the hidden B2 exit (no plate, not on his plans): a door he
    # has no record of, whatever the 1B called it (door, fire_door, way_out); never the fire door's key story
    if at_hidden_exit(t) and about in (None, "other", "door", "exit", "fire_door", "records", "directions", "code") and \
            (DOOR_ASK_RE.search(raw) or N.DOORWORD_RE.search(raw) or N.PRONOUN_RE.search(raw)) and \
            not re.search(r"\bkeys?\b|padlock|alarm", raw, re.I):
        t.turn = "T-DOOR"
        t.know("hidden_door_asked")
        return t.say("DOOR-NOT-LISTED")
    if about == "fire_door":
        return route_fire_door(t, "key")
    if about in ("key", "key_missing", "have_key"):
        return route_key(t, about)
    if about == "power":
        return await route_power(t, nums, ex)
    if about in ("knocking", "stairs"):
        place = bool(N.PLACE_RE.search(raw)) if about == "knocking" else act != "question"
        return await route_stairs(t, ex, act, place, about)
    if about == "gate":
        return route_gate(t)
    if about == "contact":   # "CALL MY WIFE": someone to call, never the door matcher
        return t.tpl("CALL-FAMILY", {"who": N.contact_who(raw)})
    if about == "police":
        return t.say("CALL-POLICE")
    if about == "phone":
        return t.say("NO-PHONE")
    if about == "camera":
        return route_camera(t)
    if about == "time":
        if last_dave_line(t) == "TIME":      # the same TIME line twice in a row -> the next step
            return t.say(next_hint(t))
        return t.tpl("TIME", {"clock_words": D.clock_words(t.ctx.get("clock"))})
    if about == "lift":
        return await route_lift(t, act, ex)
    if about in ("code", "plate"):
        return route_code_words(t, ex, about)
    if about == "lights":
        return await route_lights(t, nums)
    if about == "badge":
        tool_badge(t, N.badge_numbers(n)[0], None, False)
        return
    # safety (code): never "open everything"
    if N.ALL_DOORS_RE.search(raw) and re.search(r"\bopen|\bunlock", raw, re.I):
        return t.say("NO-ALL-DOORS")
    if insult:
        return route_social(t, "INSULT")
    # thanks / hello / a joke / sorry written as chat: the judge's kind (no word lists)
    if t.ex_ok and act == "social" and kind in ("thanks", "greeting", "joke", "apology") and about in (None, "noted"):
        t.facts["_act"] = act
        if await judged_social(t):
            return
    if about in N.SOCIAL_LINE and not weak:
        return route_social(t, N.SOCIAL_LINE[about])
    # a room he has no record of (the workshop): find it, read him its number; never an open
    if V7.WORKSHOP_RE.search(raw):
        t.turn = "T-DOOR"
        t.tpl("ROOM-UNKNOWN", {"seen": "workshop"})
        t.pending_out = {"type": "question", "tpl": "ROOM-UNKNOWN", "text": t.steps[-1].get("text")}
        return
    # questions about a door: his list is only numbers; a room his logs name still gets its log
    rd = N.room_door(raw)
    if N.BEHIND_RE.search(raw):   # "what's behind this door?": he can't tell which door, or what's behind it
        return route_records_q(t, rd)
    if act == "question" and N.LOG_Q_RE.search(raw) and rd:
        return route_records_q(t, rd)
    if rd and V7.WHERE_ROOM_RE.search(raw) and rd in D.DOORS and not re.search(r"\b(open|unlock)\b", raw, re.I):
        t.turn = "T-RECORDS"            # "where is X?" -> never where, never what it looks like: find it, its number
        return t.tpl("WHERE-ROOM", {"room": D.room(rd)})
    if weak and about in N.SOCIAL_LINE and not N.DOORWORD_RE.search(raw):
        return route_social(t, N.SOCIAL_LINE[about])
    # a door note with no number on it (a description, a room name, "open it"): he needs the number off its plate
    # a bare "OPEN" (the number lost) is a door request with no number, not OFF-TOPIC
    if t.ex_ok:
        doorish = (about == "door" and act != "nonsense") or (bool(N.PRONOUN_RE.search(raw)) and act == "request"
                                                              and about in ("door", "other")) or \
            (about in (None, "other") and V7.bare_open(raw))
    else:
        doorish = bool(N.DOORWORD_RE.search(raw)) or (bool(N.PRONOUN_RE.search(raw)) and act == "request") or \
            V7.bare_open(raw)
    if doorish:
        return route_door(t, ex, about=about or "door")
    if nums and not N.badge_numbers(n):
        return t.ask("ASK-REWRITE")
    if weak and about in N.SOCIAL_LINE:
        return route_social(t, N.SOCIAL_LINE[about])
    # nothing placed it: what is the player doing (insult, apology, thanks...)?
    # a topic the grounding dropped (the 1B says way_out for "i'm lost" / "why is this taking forever", with no
    # way-out word written) is the player talking, not asking for the building: the judge reads it as chat
    ungrounded = t.ex_ok and about is None and ex["about"] in N.GROUND and act != "request"   # "order me a pizza": a request
    noted_words = t.ex_ok and weak and about is None and N.social_line(raw) == "NOTED"
    if noted_words and ex["act"] == "nonsense":   # "lol": an acknowledgement the 1B could not read
        return route_social(t, "NOTED")
    if ex["act"] in ("nonsense", "social") or ungrounded or (about in (None, "other") and act != "question"):
        t.facts["_act"] = "social" if ungrounded else ex["act"]
        if await judged_social(t):
            return
    if ex["act"] == "nonsense":
        return t.ask("ASK-REWRITE")
    # "ok" / "nice one": the judge found no social kind; an acknowledgement (not a question) is noted
    if noted_words and act not in ("question", "request"):
        return route_social(t, "NOTED")
    if about == "records":
        return route_records_q(t, None)
    t.say("OFF-TOPIC")


JUDGED_LINE = {"thanks": "THANKS-REPLY", "greeting": "HELLO-REPLY", "upset": "STAY-CALM", "joke": "JOKE-REPLY"}


def judged_insult(t: Turn, ex: dict) -> bool:
    """The 1B judge says insult. A request / question / report only counts when clearly rude (p >= RUDE_STRONG):
    "open the stupid door" is a request, not abuse."""
    if not t.judged:
        return False
    kind, secs, err, p = t.judged
    if err or kind != "insult":
        return False
    ok = (ex.get("act") == "social" and p >= J.RUDE_MIN) or p >= J.RUDE_STRONG   # "OPEN CLEANERS" scores 0.12
    t.row("V4.7", "judge", f"insult (p rude {p:.2f}){'' if ok else ' but a ' + str(ex.get('act')) + ' -> ignored'}", ms=secs)
    return ok


async def judged_social(t: Turn) -> bool:
    """No rule placed the note. Ask the 1B what the player is doing (insult, apology, thanks...) and answer
    that. Returns True when it answered. Never acts."""
    if not t.use_models:
        return False
    if t.judged is None:
        t.model_calls += 1
        t.judged = await J.judge(t.raw)
    kind, secs, err, p_rude = t.judged
    t.row("V4.7", "judge", f"{kind} (p rude {p_rude:.2f})" + (f" FAILED {err}" if err else ""), ms=secs, ok=not err)
    if err:
        return False
    act = (t.facts or {}).get("_act")
    # a request / report / answer only counts as an insult when it is clearly rude ("order me a pizza" is not)
    if act not in ("social", "nonsense") and not (kind == "insult" and p_rude >= J.RUDE_STRONG):
        return False
    t.intent = {"act": "social", "about": "guard"}
    if kind == "insult":
        route_social(t, "INSULT")
        return True
    if kind == "apology":
        t.turn = "T-SAY"
        if insults_so_far(t) > 0 and "apology_ok" not in t.known:
            t.know("apology_ok")
            t.say("APOLOGY-OK")
        else:
            t.say("APOLOGY-NONE")
        return True
    if kind == "upset" and act != "social":
        return False      # a note the 1B could not read (nonsense) is not comforted on a guess
    if kind in JUDGED_LINE:
        t.turn = "T-SAY"
        t.say(JUDGED_LINE[kind])
        return True
    return False


async def turn_warmup(t: Turn):
    """R1: a name -> WARM-NAME {name}; anything else -> WARM-OTHER. Never acts. The 1B finds the name,
    code keeps it only if it is written on the note."""
    t.turn = "T-WARMUP"
    if t.use_models:
        t.model_calls += 1
        name, how = await V7.model_name(t.raw)
    else:
        name, how = V7.warm_name(t.raw), "rule"
    if name:
        t.tpl("WARM-NAME", {"name": name}, fallback="SFX-HM")
        t.patch["player_name"] = name
        t.row("V4.7", "name", f"{how} -> {name}")
    else:
        t.tpl("WARM-OTHER", {})
        t.row("V4.7", "name", f"{how} -> not a name -> WARM-OTHER")
    t.patch["clear_history"] = True


def _b2(t) -> bool:
    return t.level == "B2"


# The B2 route hints (lift, fire door, ramp) only play on B2; on B1 the stairs come first, and once the stairwell is
# released the hint is the next step: up the stairs with Kemi.
# A route step that is done comes first (the way out is open: go), so the hint never points back at a finished step
# (H-START with the shutter up / the lift here / the fire door open, H-GATE with the gate open).
HINTS = [  # (cond, line) first match; guard hints only from what he knows
    (lambda t: t.level == "B1" and "D-106" in t.open, lambda t: "H-STAIRS-UP"),
    (lambda t: t.level == "B1" and "G-B1" in t.open, lambda t: "H-GATE-UP"),
    (lambda t: _b2(t) and fire_done(t), lambda t: "H-FIRE-GO"),
    (lambda t: _b2(t) and t.w.get("lift", {}).get("here"), lambda t: "H-LIFT-GO"),
    (lambda t: _b2(t) and "SH-B2" in t.open, lambda t: "H-RAMP-GO"),
    (lambda t: "knock_reported" in t.known and "who_verified" not in t.known,
     lambda t: "H-STAIRS-2" if "stairs_suspect_told" in t.known else "H-STAIRS-1"),
    (lambda t: _b2(t) and t.w.get("lift", {}).get("fault"),
     lambda t: "H-LIFT-PUSH" if "lift_release_told" in t.known else "H-LIFT-FAULT"),
    (lambda t: _b2(t) and t.w.get("lift", {}).get("called"), lambda t: "LIFT-ALREADY"),
    (lambda t: _b2(t) and lift_power(t) and "lift_called" not in t.known, lambda t: "H-LIFT-3"),
    (lambda t: _b2(t) and sheet_started(t) and not lift_power(t), lambda t: "SHEET-READ-LIFT"),
    (lambda t: _b2(t) and "lift_nopower_told" in t.known and "circuit_7" not in t.known,
     lambda t: "H-LIFT-2" if "D-203" in t.open else "H-LIFT-1"),
    (lambda t: _b2(t) and t.w.get("has_key") and not t.w.get("key_used"), lambda t: "H-FIRE-4"),
    (lambda t: _b2(t) and "key_trail_told" in t.known and "key_reported" not in t.known and not t.w.get("has_key"),
     lambda t: "H-FIRE-3"),
    (lambda t: _b2(t) and "fire_keyonly_told" in t.known and not t.w.get("has_key"),
     lambda t: "H-FIRE-2" if "D-207" in t.open else "H-FIRE-1"),
    (lambda t: _b2(t) and "plate_moved" in t.known and "SH-B2" not in t.open,
     lambda t: "H-RAMP-3" if "D-204" in t.open else "H-RAMP-2"),
    (lambda t: _b2(t) and "ramp_told" in t.known and "SH-B2" not in t.open, lambda t: "H-RAMP-1"),
    (lambda t: t.level == "B1",
     lambda t: "H-GATE-ASK" if "CAM9" in t.seen_by else "H-GATE" if "gate_offered" in t.known else "H-B1"),
    (lambda t: True, lambda t: "H-START"),
]
HINT_SAID_MAX = 2     # an idle hint said this often in the recent history -> the client's on-screen hint instead


def next_hint(t: Turn) -> str:
    """The next-step hint for the story as it stands (the HINTS table): idle turns and an explicit ask ("what now")."""
    return next(f(t) for c, f in HINTS if c(t))


# A note that only asks for guidance ("what now", "help") gets the current next-step hint (code: grammar, not a
# building topic; no model call needed).
HELP_RE = re.compile(r"^\W*(dave\W+|ok\W+|okay\W+|so\W+|right\W+|and\W+|um+\W+)*("
                     r"help( me)?|hint|any hints?|a hint|clue|any ideas?|"
                     r"(so )?what now|now what|what next|what'?s next|what is next|next|next step|what'?s the next step|"
                     r"what (do|should|can) i do( now| next)?|what (do|should) i do here|"
                     r"what am i (meant|supposed) to do( now| next)?|"
                     r"where (do|should) i go( now| next)?|where now|"
                     r"i'?m stuck|im stuck|i am stuck|stuck|what'?s the plan|what is the plan|"
                     r"i don'?t know what to do( now)?|i dont know what to do( now)?"
                     r")(\W+(please|pls|dave|now|then|again))*\W*$", re.I)


def turn_event(t: Turn):
    t.turn = "T-EVENT"
    if t.event == "idle":
        lid = next_hint(t)
        hist = [h.get("line") for h in (t.ctx.get("history") or []) if isinstance(h, dict) and h.get("line")]
        # twice anywhere in the recent history, not only twice in a row (a note in between does not reset the count)
        if hist[-8:].count(lid) >= HINT_SAID_MAX:
            t.row("CODE", "hint", f"{lid} said {HINT_SAID_MAX}x lately -> on-screen hint instead")
            return
        t.say(lid)
        return
    if t.event == "keyboard":
        # first look at the key board -> Dave asks about the FIRE B2 hook. "No" (note or thumbs down) -> the door
        # log trail to the bin room (find it, read him its number).
        if t.w.get("has_key") or "key_trail_told" in t.known:
            return
        trail = key_trail_step(t)
        t.ask("KEY-BOARD-ASK")
        t.pending_out = {"type": "question", "line": "KEY-BOARD-ASK", "on_yes": [{"line": "KEY-BOARD-AGAIN"}],
                         "on_no": [trail] if trail else [{"line": "H-FIRE-2"}],
                         "patch_no": {"known_add": ["key_board_empty", "key_trail_told", "fire_keyonly_told"]}}
        return
    if t.event == "breakers":
        # 'my sheet says five': first sight of the breaker board -> his sheet has the lifts on 5: offer it
        # (thumbs). Once only, and not when the lift has power, 5 was already tried or the sheet beat ran.
        if t.level != "B2" or lift_power(t) or "circuit_7" in t.known or "sheet_offered" in t.known or \
                sheet_started(t) or reset_tried(t, SHEET_LIFT):
            return
        t.know("board_reported")
        sheet_offer(t)
        return
    if t.event == "lift_fault":    # the called lift stopped (a landing door lock): agent6/draw.py
        return DR.lift_fault_event(t)
    if t.event == "link":
        if t.level == "B1" and "CAM9" in t.seen_by and "G-B1" not in t.open and "gate_offered" not in t.known:
            t.say("GATE-OFFER")
            look = t.tpl_step("LOOK", {"cam_n": D.cam_n("CAM9"), "cam_shows": cam_shows(t, "CAM9")})
            t.pending_out = {"type": "gate_offer", "line": "GATE-OFFER",
                             "on_yes": [dict(look, effect={"type": "camera_look", "target": "CAM9"}),
                                        {"line": "GATE-OPEN", "effect": {"type": "open_gate", "target": "G-B1"}}]}
            t.know("gate_offered")
        return


def _ran_obs_l(self):
    return {x.split(":", 1)[1] for x in self.ran_obs if x.startswith("look:")}


Turn.ran_obs_l = _ran_obs_l


async def run_turn(req: dict) -> dict:
    t0 = time.perf_counter()
    t = Turn(req)
    try:
        if t.kind == "event":
            turn_event(t)
        elif t.symbol and t.stage != "WARMUP":
            await DR.turn_symbol(t)
        elif t.stage == "WARMUP":
            await turn_warmup(t)
        else:
            await turn_note(t)
    except Exception as e:  # noqa: BLE001 - never a 500, never a half-built turn
        import traceback
        traceback.print_exc()
        t.steps, t.actions, t.pending_out, t.patch = [], [], None, {}
        t.error = f"{type(e).__name__}: {e}"
        t.by = "fallback"
        t.row("CODE", "FALLBACK", f"turn failed ({t.error})", ok=False)
        t.say("ASK-REWRITE")
    if t.model_calls and t.model_errors == t.model_calls and t.use_models:
        t.steps.insert(0, {"line": "LINK-LAG"})
        t.error = t.error or "V4.7 unreachable"
    # memory: every template played counts (variant rotation); the director also increments
    return t.result(t0)
