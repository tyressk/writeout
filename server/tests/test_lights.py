"""Lights-out route: lights off / on routing, the thumbs offer, the hidden exit (no model: the 1B is mocked)."""
import asyncio
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "server"))
sys.path.insert(0, str(ROOT / "tests" / "v6_eval"))

from agent6 import lights as LT  # noqa: E402
import test_agent6 as TA  # noqa: E402

DARK = {"b2_dark": True}


def turn(note, **ctx):
    return TA.turn(note, **ctx)


def said(r):
    return [s.get("line") or s.get("tpl") for s in r["steps"]]


def model_says(monkeypatch, d):
    """The 1B's (mocked) answer for every lights note: 'off' / 'on' / None."""
    async def fake(note, use_model=True):
        return d, "1B", {"off": 0.9 if d == "off" else 0.05, "on": 0.9 if d == "on" else 0.05, "neither": 0.05}, 0.01
    monkeypatch.setattr(LT, "direction", fake)


def test_lights_off_asks_first_then_effect_on_thumbs():
    for note in ("turn off the lights", "kill all the lights", "lights off please"):
        r = turn(note)
        p = r["pending"] or {}
        assert said(r) == ["LIGHTS-OFF-ASK"] and p.get("type") == "lights_offer" and not r["actions"], (note, r)
        assert p["on_yes"][0]["effect"] == {"type": "lights_off", "level": "B2"} and p["on_no"] == [{"line": "LIGHTS-OFF-NO"}]


def test_lights_back_on_when_dark():
    r = turn("turn the lights back on", world=DARK)
    assert said(r) == ["LIGHTS-BACK-ON"] and r["actions"] == ["lights_on"], r
    assert r["steps"][0]["effect"] == {"type": "lights_on", "level": "B2"}


def test_lights_on_when_lit_and_off_when_dark():
    assert said(turn("turn the lights on")) == ["LIGHTS-B2-ON"]
    assert said(turn("turn off the lights", world=DARK)) == ["LIGHTS-ALREADY-OFF"]
    r = turn("why is it so dark?", world=DARK)
    assert said(r) == ["LIGHTS-ON-ASK"] and r["pending"]["type"] == "lights_on_offer", r


def test_b1_lights_off_is_refused():
    b1 = dict(level="B1", camera="CAM5", last_seen="CAM5")
    assert said(turn("turn off the lights", **b1)) == ["LIGHTS-B1-DARK"]
    r = turn("lights off please", world={"circuits_reset": [4], "lit_B1": True}, **b1)
    assert said(r) == ["LIGHTS-B1-KEEP"] and not r["actions"], r


def test_the_1b_decides_the_direction(monkeypatch):
    # an unusual phrasing the words would not catch: the 1B's "off" wins
    model_says(monkeypatch, "off")
    r = turn("please could the lights be ended")
    assert said(r) == ["LIGHTS-OFF-ASK"], r
    # and the 1B's "neither" wins over the words ("lights off" in a statement)
    model_says(monkeypatch, None)
    r = turn("the lights off thing scares me", world=DARK)
    assert said(r) == ["LIGHTS-ON-ASK"], r
    model_says(monkeypatch, "on")
    r = turn("dave, the lights please", world=DARK)
    assert said(r) == ["LIGHTS-BACK-ON"], r


def test_offers_wait_for_thumbs():
    from agent6.turn import thumbs_pending
    assert thumbs_pending(turn("turn off the lights")["pending"])
    assert thumbs_pending(turn("why is it so dark?", world=DARK)["pending"])


def test_way_one_off_is_the_lights():
    r = turn("switch off breaker 1", seen=["breakers"])
    assert said(r) == ["LIGHTS-OFF-ASK"] and not r["actions"], r


def test_hidden_exit_is_not_on_his_list():
    at = dict(facing_door="EX-B2", near=["EX-B2", "D-207"])
    for note in ("open this door", "open the emergency exit", "what is this door?"):
        r = turn(note, **at)
        assert said(r) == ["DOOR-NOT-LISTED"] and not r["actions"], (note, r)
    r = turn("open 734", **at)       # a real number still opens its door
    assert r["actions"] == ["open:D-207"], r


def test_words_fallback_shape():
    assert LT.words_dir("turn off the lights") == "off" and LT.words_dir("kill all the lights") == "off"
    assert LT.words_dir("turn the lights back on") == "on" and LT.words_dir("lights on") == "on"
    assert LT.words_dir("the lights are broken") is None and LT.words_dir("why is it dark") is None
    assert LT.words_dir("turn them off. no wait, turn them back on") == "on"


def test_probs_from_logprobs(monkeypatch):
    class R:
        def raise_for_status(self):
            pass

        def json(self):
            top = [{"token": "off", "logprob": math.log(0.7)}, {"token": "on", "logprob": math.log(0.2)},
                   {"token": "neither", "logprob": math.log(0.1)}]
            return {"choices": [{"logprobs": {"content": [{"top_logprobs": top}]}}]}

    class C:
        async def post(self, *a, **k):
            assert k["json"]["grammar"] == LT.GRAMMAR and k["json"]["max_tokens"] == 1
            return R()

    class Broken:
        async def post(self, *a, **k):
            raise RuntimeError("down")
    monkeypatch.setattr(LT.V5, "client", lambda: C())
    d, by, p, _ = asyncio.run(LT.direction("make it dark in here"))
    assert d == "off" and by == "1B" and abs(p["off"] - 0.7) < 1e-6
    monkeypatch.setattr(LT.V5, "client", lambda: Broken())
    d, by, p, _ = asyncio.run(LT.direction("turn the lights off"))
    assert d == "off" and by.startswith("words (1B failed") and p is None
