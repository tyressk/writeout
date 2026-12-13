"""Drawn building symbols (agent6/draw.py, symbols.py, /api/note draw): no model, symbol results mocked."""
import asyncio
import base64
import io
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "server"))

import symbols as S  # noqa: E402
from agent6 import draw as DR  # noqa: E402
from agent6 import judge as J  # noqa: E402
from agent6.turn import run_turn  # noqa: E402

LOBBY = {"level": "B2", "near": ["D-206", "D-203"], "seen_by": ["CAM1"], "camera": "CAM1",
         "world": {"lift": {"power": True, "called": True, "fault": True}, "circuits_reset": [7], "open": ["D-206"]}}
STAIR = {"level": "B1", "near": ["D-106"], "seen_by": ["CAM7"], "camera": "CAM7"}
FIRE = {"level": "B2", "near": ["D-208"], "seen_by": ["CAM4"], "camera": "CAM4", "world": {"open": []}}


def run(note="", symbol=None, kind="note", event=None, agent=False, **ctx):
    c = json.loads(json.dumps(ctx))
    c["agent"] = agent
    return asyncio.run(run_turn({"kind": kind, "note": note, "event": event, "symbol": symbol, "ctx": c}))


def says(r):
    return [s.get("line") or s.get("tpl") for s in r["steps"]]


def sym(final, set_="lobby", seen=None):
    return {"set": set_, "final": final, "pick": final, "verify": "yes", "seen": seen}


def test_lift_fault_beat():
    r = run(kind="event", event="lift_fault", **LOBBY)
    assert says(r) == ["LIFT-FAULT"] and r["pending"]["type"] == "draw" and r["pending"]["set"] == "lobby"
    assert "lift_fault_told" in r["ctx_patch"]["known_add"]
    r = run("call the lift", **LOBBY)
    assert says(r) == ["LIFT-FAULT-DRAW"] and not r["actions"]
    r = run(symbol=sym("wrench"), **LOBBY)
    assert says(r) == ["SYM-WRENCH"] and r["pending"]["type"] == "draw"
    r = run(symbol=sym("triangle", seen="a triangle"), **{**LOBBY, "pending": {"type": "draw", "line": "SYM-WRENCH", "set": "lobby"}})
    assert says(r) == ["SYM-TRIANGLE-FIX"] and r["close_pending"] and "lift_release_told" in r["ctx_patch"]["known_add"]
    told = {**LOBBY, "memory": {"known": ["lift_release_told"]}}
    assert says(run("call the lift", **told)) == ["LIFT-FAULT-AGAIN"]
    assert says(run(kind="event", event="lift_fault", **told)) == ["LIFT-FAULT-KNOWN"]
    assert says(run(symbol=sym("wrench"), **told)) == ["SYM-WRENCH-INFO"]
    # no fault: the event says nothing, the triangle is only explained
    calm = {**LOBBY, "world": {"lift": {"power": True}, "circuits_reset": [7], "open": ["D-206"]}}
    assert says(run(kind="event", event="lift_fault", **calm)) == []
    assert says(run(symbol=sym("triangle"), **calm)) == ["SYM-TRIANGLE"]


def test_triangle_words_during_the_fault_only():
    r = run("there is a triangle above the doors", **LOBBY)
    assert says(r) == ["SYM-TRIANGLE-FIX"]
    assert says(run("a yellow warning triangle", **LOBBY)) != ["SYM-TRIANGLE-FIX"]
    calm = {**LOBBY, "world": {"lift": {"power": True}, "circuits_reset": [7], "open": ["D-206"]}}
    assert "SYM-TRIANGLE" not in says(run("triangle", **calm))


def test_stairs_release_and_call_point():
    r = run(symbol=sym("door", "stair"), **STAIR)
    assert says(r)[-1] == "SYM-DOOR-OFFER" and r["pending"]["type"] == "release_offer"
    assert {"effect": {"type": "release_stairs", "target": "D-106"}} in r["pending"]["on_yes"]
    assert not any(a.startswith("open:") for a in r["actions"])
    r = run(symbol=sym("hand", "stair"), **STAIR)
    assert says(r) == ["SYM-HAND"] and not r["pending"] and "callpoint_told" in r["ctx_patch"]["known_add"]
    r = run(symbol=sym("hand", "stair"), **{**STAIR, "memory": {"known": ["callpoint_told"]}})
    assert says(r) == ["SYM-HAND-OFFER"] and r["pending"]["type"] == "callpoint_offer"
    assert r["pending"]["on_yes"][0]["effect"]["type"] == "sound_alarm"
    assert says(run(symbol=sym("hand", "stair"), **{**STAIR, "world": {"alarm_ringing": True}})) == ["SYM-HAND-RINGING"]
    assert says(run(symbol=sym("wheelchair", "stair"), **STAIR)) == ["SYM-WHEELCHAIR"]
    # away from any door: no offer
    away = {"level": "B1", "camera": "CAM5", "seen_by": ["CAM5"]}
    assert says(run(symbol=sym("door", "stair"), **away)) == ["SYM-DOOR-NEAR"]
    assert says(run(symbol=sym("hand", "stair"), **away)) == ["SYM-HAND-INFO"]
    # fire door: chained, the release won't help, the alarm won't either
    assert says(run(symbol=sym("door", "stair"), **FIRE)) == ["SYM-DOOR-FIRE"]
    assert says(run(symbol=sym("hand", "stair"), **FIRE)) == ["SYM-HAND-FIRE"]


def test_box_words_ask_for_the_picture():
    r = run("what about the button?", **STAIR)
    assert says(r) == ["DRAW-ASK-BOX"] and r["pending"]["set"] == "stair"
    assert "DRAW-ASK-BOX" not in says(run("the lift button lit up", **LOBBY))


def test_bad_symbols_and_junk_text_never_act():
    for bad in ({"set": "stair", "final": "triangle"}, {"set": "plant", "final": "valve"}, {"set": "lobby", "final": "x"}, "triangle"):
        assert DR.clean_symbol(bad) is None, bad
    pend = {"type": "lift_offer", "line": "LIFT-OFFER", "thumbs": True}
    calm = {**LOBBY, "world": {"lift": {"power": True}, "circuits_reset": [7]}, "pending": pend}
    for junk in ("▲", "△", "A", "4", "$\\triangle$", "🔺"):
        r = run(junk, **calm)
        assert not r["actions"] and not r.get("answer"), (junk, r)
    r = run(symbol=sym("none", seen="a bird"), **LOBBY)
    assert says(r) == ["DRAW-NONE"] and r["pending"]["type"] == "draw"


def test_drawing_kind_text_wins():
    s = {"final": "triangle", "seen": "a triangle"}
    assert S.drawing_kind({"text": "▲"}, s, "near") == "symbol"
    assert S.drawing_kind({"text": "$\\triangle$"}, s, "near") == "symbol"
    assert S.drawing_kind({"text": "A 4"}, s, "near") == "symbol"
    assert S.drawing_kind({"text": "KEMI"}, s, "near") is None
    assert S.drawing_kind({"text": "", "raw_text": "734"}, s, "near") is None
    assert S.drawing_kind({"text": ""}, {"final": "none", "seen": "a bird"}, "asked") == "unknown"
    assert S.drawing_kind({"text": ""}, {"final": "none", "seen": "a bird"}, "near") is None
    assert S.drawing_kind({"text": ""}, None, "asked") is None
    # the OCR model naming the drawing is still the drawing (real OCR readings: "Wrench", "Disability")
    assert S.drawing_kind({"text": "( wrench )"}, {"final": "wrench"}, "near") == "symbol"
    assert S.drawing_kind({"text": "Disability"}, {"final": "wheelchair"}, "near") == "symbol"
    assert S.drawing_kind({"text": "open the door"}, {"final": "door"}, "near") is None
    assert S.drawing_kind({"text": "house"}, {"final": "hand"}, "near") is None
    assert S.says_symbol("a hand with a light", "hand") and not S.says_symbol("a lightbulb", "hand")


def test_clean_seen():
    assert S.clean_seen("The drawing shows a triangle inside a circle.") == "a triangle inside a circle"
    assert S.clean_seen("A wrench.") == "a wrench"
    assert S.clean_seen("I'm sorry, I can't help with that.") is None
    assert S.clean_seen("I can't tell what this is") is None
    assert S.clean_seen("door 734") is None and S.clean_seen("") is None and S.clean_seen("$$") is None
    assert len(S.clean_seen("a very long description of a hand pressing a round button with lines around it")) <= 48


def test_seen_goes_through_the_rude_check(monkeypatch):
    async def rude(_, **_k):
        return 0.9

    async def fine(_, **_k):
        return 0.01
    monkeypatch.setattr(J, "_p_rude", rude)
    r = run(symbol=sym("none", seen="a lightning bolt"), agent=True, **LOBBY)
    assert "DRAW-SEEN" not in says(r) and says(r)[-1] == "DRAW-NONE"
    monkeypatch.setattr(J, "_p_rude", fine)
    r = run(symbol=sym("triangle", seen="a triangle in a circle"), agent=True, **LOBBY)
    assert says(r)[0] == "DRAW-SEEN" and "a triangle in a circle" in r["steps"][0]["text"]
    assert says(r)[-1] == "SYM-TRIANGLE-FIX"
    r = run(symbol=sym("hand", "stair", seen="a lightbulb"), agent=True, **STAIR)
    assert "DRAW-SEEN" not in says(r) and says(r) == ["SYM-HAND"]


def test_seen_fails_closed_when_the_rude_check_errors(monkeypatch):
    async def broken(_, fail=0.0):
        return fail
    monkeypatch.setattr(J, "_p_rude", broken)
    r = run(symbol=sym("none", seen="a lightning bolt"), agent=True, **LOBBY)
    assert "DRAW-SEEN" not in says(r) and says(r)[-1] == "DRAW-NONE"


def test_seen_not_said_when_the_1b_says_unfit(monkeypatch):
    async def fine(_, fail=0.0):
        return 0.0

    async def unfit(_):
        return False
    monkeypatch.setattr(J, "_p_rude", fine)
    monkeypatch.setattr(S, "seen_fit", unfit)
    r = run(symbol=sym("none", seen="a lightning bolt"), agent=True, **LOBBY)
    assert "DRAW-SEEN" not in says(r) and says(r)[-1] == "DRAW-NONE"


@pytest.fixture(autouse=True)
def _seen_fit_yes(monkeypatch):
    async def yes(_):
        return True
    monkeypatch.setattr(S, "seen_fit", yes)


@pytest.mark.parametrize("text,final", [
    ("ALARM", "hand"), ("ALARM?", "hand"), ("FIRE ALARM", "hand"), ("PUSH THE BUTTON", "hand"), ("EXIT", "door"),
    ("DOOR", "door"), ("RELEASE THE DOOR", "door"), ("EMERGENCY EXIT", "door"), ("KEY", "triangle"),
    ("KEY?", "triangle"), ("SERVICE", "wrench"), ("MAINTENANCE", "wrench"), ("THE PERSON", "wheelchair")])
def test_written_place_words_stay_notes(text, final):
    assert S.drawing_kind({"text": text, "raw_text": text}, {"final": final, "seen": "x"}, "near") is None


@pytest.mark.parametrize("text", ["OK", "NO", "HI", "ok?", "12"])
def test_short_replies_under_a_draw_question_stay_notes(text):
    assert S.drawing_kind({"text": text}, {"final": "none", "seen": "the letters " + text}, "asked") is None


def _png():
    from PIL import Image
    b = io.BytesIO()
    Image.new("RGB", (320, 240), (200, 200, 200)).save(b, "PNG")
    return "data:image/png;base64," + base64.b64encode(b.getvalue()).decode()


@pytest.mark.parametrize("text,want", [("▲", "symbol"), ("KEMI", None)])
def test_api_note_attaches_the_symbol(monkeypatch, text, want):
    from fastapi.testclient import TestClient
    import server as SV

    async def read(*a, **k):
        return {"ok": False, "text": text, "reason": "low_score", "score": 0.01, "threshold": 0.05, "trace": [],
                "crop": {"x": 0, "y": 0, "w": 10, "h": 10}}

    seen = {}

    async def check(img, box, set_, why="near"):
        seen.update(set=set_, why=why)
        # what the 1B says of the paper: a written word is described as writing (see symbols.misread_drawing)
        return {"set": set_, "final": "triangle", "pick": "triangle", "verify": "yes",
                "seen": "a triangle" if text == "▲" else f"the word {text}",
                "ms": {"pick": 300, "verify": 200, "seen": 600, "total": 900}, "method": "paper"}
    monkeypatch.setattr(SV.pipeline, "read_note_v5", read)
    monkeypatch.setattr(SV.symbols, "check_image", check)
    monkeypatch.setenv("PLAYLOG", "0")
    cl = TestClient(SV.app)
    r = cl.post("/api/note", json={"image": _png(), "draw": {"set": "lobby", "why": "asked"}}).json()
    assert seen == {"set": "lobby", "why": "asked"}
    assert r["drawing"] == want and r["symbol"]["final"] == "triangle"
    assert not any(k in r["symbol"] for k in ("image", "url", "crop"))
    row = [x for x in r["trace"] if x["step"] == "draw"][0]
    assert row["ok"] == (want == "symbol")
    # no draw context (or a bad one): no symbol check at all
    seen.clear()
    for d in (None, {"set": "plant"}, "x"):
        r = cl.post("/api/note", json={"image": _png(), "draw": d}).json()
        assert "symbol" not in r and not seen


def test_check_image_never_raises(monkeypatch):
    from PIL import Image

    async def boom(*a, **k):
        raise RuntimeError("down")
    monkeypatch.setattr(S, "pick_only", boom)
    r = asyncio.run(S.check_image(Image.new("RGB", (320, 240)), None, "lobby", "asked"))
    assert r["final"] == "none" and "down" in r["error"]
    r = asyncio.run(S.check_image(Image.new("RGB", (320, 240)), None, "plant"))
    assert r["final"] == "none" and r["error"]


def test_misread_drawing_under_a_draw_question():
    # a drawn spanner read as "Fork", the 1B described "a trident": a drawing, not an off-topic note
    s = {"final": "none", "seen": "a trident"}
    assert S.drawing_kind({"text": "Fork"}, s, "asked") == "unknown"
    assert S.drawing_kind({"text": "Fork"}, {"final": "wrench", "seen": "a wrench"}, "asked") == "symbol"
    assert S.drawing_kind({"text": "Fork"}, s, "near") is None            # no question open: still a note
    for text, seen in [("KEMI", "the word KEMI"), ("HELP", "help"), ("HELP", "handwritten letters"),
                       ("WHAT IS IT", "a question mark"), ("734", "a number"), ("OK", "a circle"), ("NO", "a cross")]:
        assert S.drawing_kind({"text": text}, {**s, "seen": seen}, "asked") is None, text


def test_seen_agrees():
    assert S.seen_agrees("a door with a horizontal line and an arrow", "door", "stair")
    assert not S.seen_agrees("a house with a door and a window", "door", "stair")
    assert S.seen_agrees("a triangle inside a circle", "triangle", "lobby")
    assert not S.seen_agrees("a triangle with an exclamation mark", "triangle", "lobby")
    assert not S.seen_agrees("a hand next to a door with an arrow", "door", "stair")   # two symbols named
    assert not S.seen_agrees(None, "door", "stair") and not S.seen_agrees("a wrench", "none", "lobby")


@pytest.mark.parametrize("desc,final", [("A door with a horizontal line and an arrow.", "door"),
                                        ("A house with a door.", "none")])
def test_check_image_pick_stands_when_the_description_agrees(monkeypatch, desc, final):
    from PIL import Image

    async def pick(url, set_):
        return "door", 100

    async def no(url, sym):
        return "no", 50

    async def describe(url):
        return {"desc": desc, "desc_ms": 80}
    monkeypatch.setattr(S, "note_crop", lambda img, box: ("data:image/jpeg;base64,", [0, 0, 1, 1], "box"))
    monkeypatch.setattr(S, "pick_only", pick)
    monkeypatch.setattr(S, "verify", no)
    monkeypatch.setattr(S, "describe", describe)
    r = asyncio.run(S.check_image(Image.new("RGB", (32, 24)), None, "stair", "near"))
    assert r["final"] == final and r["verify"] == "no"
    assert r["agree"] == ("pick+seen" if final != "none" else None)
