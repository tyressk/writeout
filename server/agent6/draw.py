"""agent6 drawn building symbols (ARCHITECTURE.md "Drawings"). A note can be a drawing of a real building
symbol: /api/note runs the 1B symbol check (server/symbols.py) and the client sends its result with the turn
(TurnReq.symbol). Code routes it; the 1B never names a move here.

Beat A (lift lobby): the called lift stops on a landing door lock (event lift_fault). Dave can't see the doors close
up and asks what is at the top of them. The drawn triangle (the EN 81 drop-key unlock) tells him someone used a
triangle key on them: push both doors together till they latch (the client's latch dwell, stages.js).
Beat B (B1 stairwell D-106 / B2 fire door D-208): two boxes by the door, no text. The green door release frees only
that door (a thumbs offer: the player's call, no badge check); the red fire alarm call point sets off the whole
building and every escape door: two reads and a thumbs-up before anything happens, and the first read sends the
player to the green box.
Words stand in where vision is not needed: "triangle" during the lift fault (the lift route never depends on the 1B);
"the button / box" at a symbol spot gets "draw me the picture on it" (the words can't tell the two boxes apart).
turn.py imports this module; its helpers are imported lazily here (no import cycle).
"""
from __future__ import annotations

import asyncio

import re

from . import data as D
from . import judge as J

SETS = {"lobby": ("triangle", "wrench"), "stair": ("hand", "door", "wheelchair")}
TRIANGLE_RE = re.compile(r"\b(triangle\w*|tri-?angle|key ?holes?|drop ?key|triangular)\b", re.I)
NOT_LIFT_TRIANGLE_RE = re.compile(r"\b(warning|danger|yellow|voltage|electric\w*|breakers?)\b", re.I)
BOX_RE = re.compile(r"\b(box(es)?|break(ing)? (the )?glass|button|call ?point|door release|emergency release)\b", re.I)


def clean_symbol(s) -> dict | None:
    """TurnReq.symbol, sanitized: a known set, a final that is one of its symbols (or 'none'), seen re-cleaned."""
    import symbols as S
    if not isinstance(s, dict) or s.get("set") not in SETS:
        return None
    final = s.get("final")
    if final != "none" and final not in SETS[s["set"]]:
        return None
    return {"set": s["set"], "final": final, "seen": S.clean_seen(s.get("seen")),
            "pick": s.get("pick") if s.get("pick") in SETS[s["set"]] else None,
            "verify": s.get("verify") if s.get("verify") in ("yes", "no") else None}


def symbol_place(t) -> str | None:
    """Where the player stands, from ctx (never from the client's draw context): lobby / stair / fire / None."""
    from .turn import at_stairs
    near = (t.ctx.get("near") or [])[:2]
    face = t.ctx.get("facing_door")
    if t.level == "B2" and (t.ctx.get("in_room") in ("D-206", "LIFT-B2") or face == "LIFT-B2" or
                            (("LIFT-B2" in near or "D-206" in near) and "CAM1" in t.seen_by)):
        return "lobby"
    if t.level == "B1" and at_stairs(t):
        return "stair"
    if t.level == "B2" and (face == "D-208" or "D-208" in near):
        return "fire"
    return None


async def safe_seen(t) -> None:
    """Dave says back what the 1B saw (symbols.clean_seen), only with the models on, only when it fits the symbol
    (a recognised hand described as "a lightbulb" is not said) and only when the 1B rude check passes it."""
    import symbols as S
    seen = (t.symbol or {}).get("seen")
    final = (t.symbol or {}).get("final")
    if not seen or not t.use_models:
        return
    if final != "none" and not S.says_symbol(seen, final):
        t.row("V4.7", "seen", f'"{seen}" does not fit {final} -> not said', ok=False)
        return
    t.model_calls += 2
    p, fit = await asyncio.gather(J._p_rude(seen, fail=1.0), S.seen_fit(seen))   # both fail closed: nothing said
    ok = p < J.RUDE_MIN and fit
    t.row("V4.7", "seen", f'"{seen}" (p rude {p:.2f}, fit {"yes" if fit else "no"}){"" if ok else " -> not shown"}', ok=ok)
    if ok:
        t.tpl("DRAW-SEEN", {"seen": seen})


def draw_pending(t, line: str, set_: str = "lobby") -> None:
    t.pending_out = {"type": "draw", "line": line, "set": set_}
    t.know("draw_asked")


def fault(t) -> bool:
    return bool(t.w.get("lift", {}).get("fault"))


def triangle(t, by: str) -> None:
    t.turn = "T-DRAW"
    t.row("CODE", "draw", f"triangle ({by}) -> landing door release")
    if fault(t):
        t.say("SYM-TRIANGLE-FIX")
        t.close_pending = True
    else:
        t.say("SYM-TRIANGLE")
    t.know("lift_release_told")


def stairs_door(t, place: str | None) -> None:
    from .turn import fire_done, forced_stairs_checks, tool_release
    if place == "fire":
        return t.say("FIRE-OPEN-GO" if fire_done(t) else "SYM-DOOR-FIRE")
    if place != "stair":
        return t.say("SYM-DOOR-NEAR")
    if "D-106" in t.open:
        t.close_pending = True
        return t.say("STAIRS-OUT")
    if "who_verified" in t.known:
        tool_release(t, D.BADGES["2231"])
        return
    forced_stairs_checks(t)
    t.say("SYM-DOOR-OFFER")
    t.know("door_release_told")
    t.pending_out = {"type": "release_offer", "line": "SYM-DOOR-OFFER",
                     "on_yes": [{"line": "SYM-DOOR-GO"}, {"effect": {"type": "release_stairs", "target": "D-106"}}],
                     "on_no": [{"line": "SYM-DOOR-WAIT"}]}


def call_point(t, place: str | None) -> None:
    if t.w.get("alarm_ringing"):
        return t.say("SYM-HAND-RINGING")
    if place == "fire":
        return t.say("SYM-HAND-FIRE")
    if place == "stair" and "D-106" not in t.open:
        if "callpoint_told" not in t.known:
            t.say("SYM-HAND")          # the building alarm, not one door: the green box is the one (no offer yet)
            t.know("callpoint_told")
            return
        t.say("SYM-HAND-OFFER")
        t.pending_out = {"type": "callpoint_offer", "line": "SYM-HAND-OFFER",
                         "on_yes": [{"line": "SYM-HAND-GO", "effect": {"type": "sound_alarm", "zone": "building"}},
                                    {"effect": {"type": "release_stairs", "target": "D-106"}}],
                         "on_no": [{"line": "SYM-HAND-NO"}]}
        return
    t.say("SYM-HAND-INFO")


async def turn_symbol(t) -> None:
    """A drawn symbol (t.symbol, already sanitized). Never acts at once: the release and the alarm are thumbs offers."""
    sym = t.symbol
    f = sym["final"]
    t.turn = "T-DRAW"
    t.intent = {"act": "draw", "about": f}
    t.act(f"symbol:{f}")
    t.facts = {"symbol": f, "seen": sym.get("seen")}
    place = symbol_place(t)
    t.row("CODE", "draw", f"symbol {f} (set {sym['set']}, pick {sym.get('pick')}, check {sym.get('verify')}) at {place or 'no spot'}")
    if f == "none":
        await safe_seen(t)
        t.say("DRAW-NONE")
        return draw_pending(t, "DRAW-NONE", sym["set"])
    await safe_seen(t)
    if f == "triangle":
        return triangle(t, "drawing")
    if f == "wrench":
        if fault(t) and "lift_release_told" not in t.known:
            t.say("SYM-WRENCH")
            return draw_pending(t, "SYM-WRENCH", "lobby")
        return t.say("SYM-WRENCH-INFO")
    if f == "wheelchair":
        return t.say("SYM-WHEELCHAIR")
    if f == "door":
        return stairs_door(t, place)
    if f == "hand":
        return call_point(t, place)


def text_hook(t) -> bool:
    """Words for a symbol (turn_note, after the code routing). True when it answered."""
    raw = t.raw
    pend = t.pending or {}
    lobby_ask = pend.get("type") == "draw" and pend.get("set") == "lobby"
    if (fault(t) or lobby_ask) and t.level == "B2" and TRIANGLE_RE.search(raw) and not NOT_LIFT_TRIANGLE_RE.search(raw):
        t.intent = {"act": "describe", "about": "triangle"}
        t.facts = {"symbol": "triangle", "by": "words"}
        triangle(t, "by words")
        return True
    place = symbol_place(t)
    if place in ("stair", "fire") and BOX_RE.search(raw) and not (place == "stair" and "D-106" in t.open):
        t.turn = "T-DRAW"
        t.intent = {"act": "describe", "about": "box"}
        t.row("CODE", "draw", f"box words at the {place} spot -> ask for the picture on it")
        t.say("DRAW-ASK-BOX")
        draw_pending(t, "DRAW-ASK-BOX", "stair")
        return True
    return False


def lift_fault_event(t) -> None:
    """Event lift_fault (stages.js, a few s after call_lift): the car stopped on an open landing door lock."""
    t.turn = "T-EVENT"
    if not fault(t):
        return
    t.know("lift_fault_told")
    if "lift_release_told" in t.known:
        t.say("LIFT-FAULT-KNOWN")
        return
    t.say("LIFT-FAULT")
    draw_pending(t, "LIFT-FAULT", "lobby")


def lift_fault_note(t) -> None:
    """A lift note during the fault (route_lift)."""
    t.turn = "T-LIFT"
    if "lift_release_told" in t.known:
        t.say("LIFT-FAULT-AGAIN")
        return
    t.say("LIFT-FAULT-DRAW")
    draw_pending(t, "LIFT-FAULT-DRAW", "lobby")
