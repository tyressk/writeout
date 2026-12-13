"""Beats "My sheet says five" and "Misread or miswritten?" (no model: ctx.agent=false; LIVE=1 adds the 1B DECIDE)."""
import asyncio
import os
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "server"))

from agent6 import data as D  # noqa: E402
from agent6 import turn as T  # noqa: E402
from agent6 import v7 as V7  # noqa: E402
from agent6.turn import run_turn  # noqa: E402

BOARD = {"v": 7, "level": "B2", "camera": "CAM1", "seen": ["breakers"], "world": {"open": ["D-203"]}}


def run(note=None, event=None, live=False, **ctx):
    c = T.merge(BOARD, ctx)
    c["agent"] = live
    req = {"kind": "event", "event": event, "ctx": c} if event else {"kind": "note", "note": note, "ctx": c}
    return asyncio.run(run_turn(req))


def ids(r):
    return [s.get("line") or s.get("tpl") for s in r["steps"]]


# ------------------------------------------------------------------------------------------- the world facts
def test_world_sheet_vs_board():
    assert D.CIRCUITS[5].lower().startswith("lift") and D.CIRCUITS[7].lower() == "spare"
    assert D.BOARD[7] == "LIFT" and D.BOARD[5].startswith("RAMP")
    assert D.TRIPPED == {4, 7} and 5 not in D.TRIPPED
    assert (T.SHEET_LIFT, T.BOARD_LIFT, T.LIFT_CAM) == (5, 7, "CAM1")


# ------------------------------------------------------------------------------------------- beat 1
def test_breakers_event_offers_sheet_with_thumbs():
    r = run(event="breakers", in_room="D-203")
    p = r["pending"]
    assert r["actions"] == [] and p["type"] == "sheet_offer" and p["line"] == "SHEET-OFFER"
    assert T.thumbs_pending(p)
    yes = p["on_yes"]
    assert yes[0]["effect"] == {"type": "reset_circuit", "circuit": 5} and yes[0]["line"] == "SHEET-RESET"
    assert yes[1]["effect"] == {"type": "camera_look", "target": "CAM1"} and "buttons dark" in yes[1]["text"]
    assert "in the picture" not in yes[1]["text"]           # the look is played later: never "you're in frame"
    assert yes[-1]["line"] == "SHEET-WRONG"
    assert p["patch_yes"]["known_add"] == ["sheet_wrong"] and p["on_no"] == [{"line": "SHEET-NO"}]
    assert p["patch_no"]["known_add"] == ["sheet_declined"]
    assert "sheet_offered" in r["ctx_patch"]["known_add"]


@pytest.mark.parametrize("ctx", [
    {"memory": {"known": ["sheet_offered"]}},
    {"memory": {"known": ["sheet_wrong"]}},
    {"memory": {"known": ["circuit_7"]}},
    {"world": {"circuits_reset": [7], "lift": {"power": True}}},
    {"memory": {"checked": [{"tool": "reset_circuit", "target": "5", "result": "not tripped"}]}},
    {"level": "B1"},
])
def test_breakers_event_only_once_and_only_when_useful(ctx):
    r = run(event="breakers", in_room="D-203", **ctx)
    assert not r["steps"] and not r["pending"] and not r["actions"]


def test_lift_power_note_no_number_rules_plays_try_sheet():
    r = run("lift power")
    assert r["menu"] == ["ask_label", "try_sheet"] and r["by"] == "code"
    assert ids(r) == ["SHEET-OFFER-NOTE"] and r["pending"]["type"] == "sheet_offer" and r["actions"] == []


def test_lift_power_before_board_is_find_the_room():
    r = run("lift power", seen=[])
    assert ids(r) == ["LIFT-NOPOWER"] and not r["actions"]


def test_after_sheet_wrong_never_the_sheet_again():
    sw = {"memory": {"known": ["sheet_offered", "sheet_wrong"]}, "world": {"open": ["D-203"], "circuits_reset": [5]},
          "history": [{"speaker": "guard", "line": "SHEET-WRONG"}]}
    for note in ("lift power", "call the lift", "turn the lift on"):
        r = run(note, **sw)
        assert ids(r) == ["SHEET-READ-LIFT"] and not r["actions"], (note, ids(r))
        assert "sheet" not in D.LINES["SHEET-READ-LIFT"]["text"].lower()
    for note in ("LIFT 7", "7", "its seven"):
        r = run(note, **sw)
        assert r["actions"] == ["reset_circuit:7"] and ids(r) == ["RESET-OK-LABEL"], (note, ids(r))
        assert "sheet" not in r["steps"][0]["text"].lower() and "LIFT" in r["steps"][0]["text"]
    r = run("5", **sw)
    assert ids(r) == ["RESET-TRIED"] and not r["actions"]
    r = run(event="idle", **sw)
    assert ids(r) == ["SHEET-READ-LIFT"]


def test_no_path_asks_for_the_label_number():
    sn = {"memory": {"known": ["sheet_offered", "sheet_declined"]}, "history": [{"speaker": "guard", "line": "SHEET-NO"}]}
    r = run("lift 7", **sn)
    assert r["actions"] == ["reset_circuit:7"]
    r = run("lift power", **sn)
    assert ids(r) == ["SHEET-READ-LIFT"] and not r["actions"]


def test_written_number_closes_an_open_sheet_offer():
    pend = {"pending": {"type": "sheet_offer", "line": "SHEET-OFFER", "thumbs": True},
            "memory": {"known": ["sheet_offered"]}}
    r = run("7", **pend)
    assert r["actions"] == ["reset_circuit:7"] and r.get("close_pending") is True
    r = run("lift power", **pend)
    assert ids(r) == ["SHEET-OFFER-NOTE"] and r["menu"] == [] and not r["actions"]


# a breaker number written at the board while the lift is dark is the number, whatever else is on it
OFFER = {"pending": {"type": "sheet_offer", "line": "SHEET-OFFER-NOTE", "thumbs": True},
         "memory": {"known": ["sheet_offered", "lift_nopower_told"]}}


@pytest.mark.parametrize("note", ["LIFT 7", "the lift one is 7", "the lift is 7", "no its 7", "yes reset 7",
                                  "no, the lift is on seven"])
def test_breaker_number_while_sheet_offer_open(note):
    r = run(note, **OFFER)
    assert r["actions"] == ["reset_circuit:7"] and r.get("close_pending") is True, (note, ids(r))
    assert "LIFT-NOPOWER" not in ids(r) and "SHEET-NO" not in ids(r)


@pytest.mark.parametrize("note", ["LIFT 7", "the lift one is 7", "the lift is 7"])
def test_lift_number_once_board_seen(note):
    r = run(note)
    assert r["actions"] == ["reset_circuit:7"], (note, ids(r))


def test_lift_number_not_a_breaker():
    assert ids(run("lift 7", seen=[])) == ["LIFT-NOPOWER"]                 # board not seen: find the room
    for note in ("no one is here", "take the lift to level 1"):
        r = run(note, **OFFER)
        assert not any(a.startswith("reset_circuit") for a in r["actions"]), (note, r["actions"])
    r = run("lift 7", in_room="D-203", **OFFER)                           # never with you next to the board
    assert ids(r) == ["STEP-OUT"] and not r["actions"] and not r.get("close_pending")


def test_no_reset_without_number_or_thumbs():
    for note in ("lift power", "the lift breaker is tripped", "fix the lift", "the one marked LIFT has a flag"):
        r = run(note)
        assert not any(a.startswith("reset_circuit") for a in r["actions"]), (note, r["actions"])


def test_in_room_offer_says_step_out():
    r = run("lift power", in_room="D-203")
    assert ids(r) == ["SHEET-OFFER"] and "step out" in D.LINES["SHEET-OFFER"]["text"].lower()


@pytest.mark.skipif(os.environ.get("LIVE") != "1", reason="LIVE=1 for the live 1B")
def test_live_sheet_decide():
    tries = ["lift power", "can you turn the lift on", "fix the lift", "power on the lift"]
    asks = ["the lift breaker is tripped", "the handle marked lift is down", "lift breaker has tripped",
            "the board says lift on a different one"]
    got_t = sum(ids(run(n, live=True)) == ["SHEET-OFFER-NOTE"] for n in tries)
    got_a = sum(ids(run(n, live=True)) == ["SHEET-ASK-LABEL"] for n in asks)
    assert got_t >= 3 and got_a >= 3, (got_t, got_a)


# ------------------------------------------------------------------------------------------- beat 2
def alt(code, score, kind, seen):
    return {"code": code, "score": score, "kind": kind, "seen": seen}


def test_alt_target_rule():
    assert V7.alt_target("H7K-4MR") is None and V7.alt_target("hello") is None and V7.alt_target("734") is None
    t = V7.alt_target("OPEN H7K 4MB please")
    assert t["kind"] == "panel" and t["seen"] == "H7K4MB" and t["alt_text"] == "OPEN H7K 4MR please"
    assert V7.alt_target("H7K-44MR")["alt_text"].endswith("H7K-4MR")          # an extra character
    t = V7.alt_target("open 735")
    assert (t["kind"], t["code"], t["alt_text"]) == ("door", "734", "open 734")
    assert V7.alt_target("MX4-HR7") is None and V7.alt_target("123") is None   # a decoy, a number far from any door


def test_bars_are_ordered():
    for k in ("panel", "door"):
        assert 0 < T.ALT_MISWRITTEN[k] < T.ALT_MISREAD[k] <= 1


@pytest.mark.parametrize("score,want", [(0.72, "CODE-MISREAD"), (0.0003, "CODE-ONE-OFF"), (0.002, "CODE-ONE-OFF"),
                                        (0.0047, "CODE-WRONG"), (0.05, "CODE-WRONG")])
def test_panel_one_off(score, want):
    r = run("H7K-4MB", camera="CAM2", note_alt=alt("H7K-4MR", score, "panel", "H7K4MB"))
    assert ids(r) == [want] and not r["actions"]
    if want == "CODE-MISREAD":
        p = r["pending"]
        assert p["type"] == "code_confirm" and T.thumbs_pending(p) and "H7K-4MR" in r["steps"][0]["text"]
        assert any((s.get("effect") or {}).get("type") == "open_shutter" for s in p["on_yes"])
    if want == "CODE-ONE-OFF":   # what he typed is spelled back (a misread shows), never the real code
        txt = r["steps"][0]["text"]
        assert V7.spell("H7K4MB") in txt and "4MR" not in txt and V7.spell("H7K4MR") not in txt
        assert r["pending"] == {"type": "question", "tpl": "CODE-ONE-OFF"}


def test_panel_request_field_wins_and_foreign_alt_ignored():
    req = {"kind": "note", "note": "H7K-4MB", "ctx": T.merge(BOARD, {"agent": False, "camera": "CAM2"}),
           "note_alt": alt("H7K-4MR", 0.9, "panel", "H7K4MB")}
    assert ids(asyncio.run(run_turn(req))) == ["CODE-MISREAD"]
    r = run("H7K-4MB", camera="CAM2", note_alt=alt("H7K-4MR", 0.9, "panel", "H7K4XX"))
    assert ids(r) == ["CODE-WRONG"]
    r = run("H7K-4MB", camera="CAM2", note_alt={"code": "H7K-4MR", "score": "lots", "kind": "panel", "seen": "H7K4MB"})
    assert ids(r) == ["CODE-WRONG"]


def test_lookalike_keeps_confirm_and_exact_wins():
    r = run("H7K-4NR", camera="CAM2", note_alt=alt("H7K-4MR", 0.001, "panel", "H7K4NR"))
    assert ids(r) == ["CODE-CONFIRM"]
    r = run("H7K-4MR", camera="CAM2", note_alt=alt("H7K-4MR", 0.0, "panel", "H7K4MB"))
    assert r["actions"] == ["use_code:H7K-4MR"]


@pytest.mark.parametrize("note,a,want", [
    ("735", alt("734", 0.6, "door", "735"), "DOOR-MISREAD"),
    ("735", alt("734", 0.0, "door", "735"), "DOOR-ONE-OFF"),
    ("open 735", alt("734", 0.05, "door", "735"), "CODE-NOSUCH"),
    ("OPEN 827", alt("826", 0.9, "door", "827"), "CODE-NOSUCH"),     # the stairwell keeps its own rule
    ("OPEN 599", alt("589", 0.9, "door", "599"), "CODE-NOSUCH"),     # the padlocked fire door
    ("OPEN 527", alt("517", 0.9, "door", "527"), "CODE-NOSUCH"),     # another level
])
def test_door_one_off(note, a, want):
    r = run(note, camera="CAM2", note_alt=a)
    assert ids(r) == [want] and not r["actions"], ids(r)
    if want == "DOOR-ONE-OFF":   # the number he wrote is said back (a misread shows)
        assert "735" in r["steps"][0]["text"] and "734" not in r["steps"][0]["text"]
    if want == "DOOR-MISREAD":
        p = r["pending"]
        assert p["type"] == "door_confirm" and T.thumbs_pending(p)
        assert p["on_yes"][0]["effect"] == {"type": "open_door", "target": "D-207"}


def test_door_misread_never_for_an_open_door():
    r = run("735", camera="CAM2", world={"open": ["D-207"]}, note_alt=alt("734", 0.9, "door", "735"))
    assert ids(r) == ["CODE-NOSUCH"]
