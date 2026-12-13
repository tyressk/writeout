"""Live tests: the FastAPI app (in-process) against the REAL running llama-servers (OCR 18490, Jev 18499, V4.7 18470).

Run where the servers are up:  .venv/bin/python -m pytest -q server/tests  (Windows: .venv/Scripts/python.exe)
Skipped automatically when they are down. Expectations are the calibrated ones (CALIBRATION.md).
"""
from __future__ import annotations

import base64
import io
import json
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

import agent
import notegen as N
import server
from agent6.turn import merge

pytestmark = pytest.mark.live
TESTS = Path(__file__).resolve().parents[2] / "tests"
BOX = {k: round(v) for k, v in N.hold_box_px().items()}


@pytest.fixture(scope="module")
def client():
    with TestClient(server.app) as c:
        yield c


def durl(img: Image.Image) -> str:
    buf = io.BytesIO()
    img.convert("RGB").save(buf, "JPEG", quality=90)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()


def norm(t: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", t.upper())


def frames(name: str, idx=(1, 2, 3)) -> list[str]:
    d = TESTS / "gestures" / name
    if not d.is_dir():
        pytest.skip("tests/gestures (real webcam captures) is not in the public repo")
    return [durl(Image.open(d / f"f{i}.jpg")) for i in idx]


DEFAULTS = json.loads((TESTS / "v6_eval" / "cases.jsonl").read_text().splitlines()[0])["_defaults"]  # ctx.v 7


def ctx(**kw):
    """A GameContext (ctx.v 7, the eval defaults), live 1B."""
    return merge(DEFAULTS, {"agent": True, **kw})


def check_trace(rows):
    assert rows, "empty trace"
    for t in rows:
        assert {"src", "step", "text"} <= set(t) and len(t["step"]) <= 8, t


# ---------------------------------------------------------------- basics
def test_health(client):
    h = client.get("/api/health").json()
    assert h["ocr"] and h["jev"] and h["v47"] and h["version"] == "v7", h


def test_static_index(client):
    r = client.get("/")
    assert r.status_code == 200 and "<html" in r.text.lower()


# ---------------------------------------------------------------- presence (V1g grammar, 640 px)
def test_presence_note(client):
    img = N.make_scene("open the green door", "big", seed=1, paper_frac=0.3)
    r = client.post("/api/presence", json={"image": durl(img)}).json()
    assert r["label"] in ("note", "nothing", "gesture") and "error" not in r
    assert r["label"] == "note", r


def test_presence_bad_image_is_safe(client):
    r = client.post("/api/presence", json={"image": "data:image/jpeg;base64,AAAA"}).json()
    assert r["label"] == "nothing"


# ---------------------------------------------------------------- note: crop -> OCR -> Jev
@pytest.mark.parametrize("text,bg,style", [("KR-4X", "warm", "big"), ("open the green door", "white", "medium"),
                                           ("is the ramp safe?", "dark", "pen")])
def test_note_scene_reads(client, text, bg, style):
    img = N.make_scene(text, style, seed=3, bg=bg, paper_frac=0.3)
    r = client.post("/api/note", json={"image": durl(img), "box": BOX, "camera": "CAM2"}).json()
    assert r["ok"] and r["reason"] == "ok", r["trace"]
    assert norm(r["text"]) == norm(text)
    assert r["crop"]["w"] < BOX["w"] or r["crop"]["h"] < BOX["h"]  # cropped inside the box
    assert r["crop_image"].startswith("data:image/") and r["score"] >= r["threshold"]
    check_trace(r["trace"])


def test_note_too_small(client):
    img = N.make_scene("open the green door", "pen", seed=5, bg="white", paper_frac=0.06)
    r = client.post("/api/note", json={"image": durl(img), "box": BOX}).json()
    assert r["reason"] == "too_small" and not r["ok"] and r["timings"]["ocr"] == 0


def test_note_blank_rejected(client):
    img = N.make_scene("", "big", seed=9, paper_frac=0.3)
    r = client.post("/api/note", json={"image": durl(img), "box": BOX}).json()
    assert not r["ok"] and r["reason"] in ("empty", "refusal", "low_score", "too_small")


def test_note_hand_crop_photo(client):
    img = Image.open(TESTS / "crops" / "scribble.png").convert("RGB")
    r = client.post("/api/note", json={"image": durl(img), "box": {"x": 0, "y": 0, "w": img.width, "h": img.height},
                                       "degrade": 0.4}).json()
    assert r["ok"] and norm(r["text"]) == norm("Give him the money"), r["trace"]


def test_note_force_reject_and_bad_image(client):
    img = N.make_scene("KR-4X", "big", seed=1, paper_frac=0.3)
    r = client.post("/api/note", json={"image": durl(img), "box": BOX, "force_reject": True}).json()
    assert not r["ok"] and r["reason"] == "low_score"
    r = client.post("/api/note", json={"image": "not an image"}).json()
    assert not r["ok"] and r["reason"] == "error"


# ---------------------------------------------------------------- gesture: thumbs only
@pytest.mark.parametrize("name,ok", [("thumbsup", {"thumbs_up"}), ("sideways", {"sideways", "none"}),   # a sideways thumb is no answer (it reads as a wave)
                                     ("nod", {"none"}), ("fingers3", {"none"})])
def test_gesture(client, name, ok):
    r = client.post("/api/gesture", json={"frames": frames(name)}).json()
    assert r["gesture"] in ok, r
    assert len(r["votes"]) == 3


def test_gesture_no_frames(client):
    assert client.post("/api/gesture", json={"frames": []}).json()["gesture"] == "none"


# ---------------------------------------------------------------- turn (agent6: 1B extract -> code -> decide)
def test_turn_green_door_asks(client):
    r = client.post("/api/turn", json={"kind": "note", "note": "the green door", "ctx": ctx()}).json()
    assert not any(a.startswith("open:") for a in r["actions"]), r["actions"]
    assert r["steps"]
    check_trace(r["trace"])


def test_turn_bike_cage_needs_its_number(client):
    """Door codes: a description never opens; the number off the plate does."""
    r = client.post("/api/turn", json={"kind": "note", "note": "open the green cage door, bikes inside",
                                       "ctx": ctx(camera="CAM4", last_seen="CAM4")}).json()
    assert not any(a.startswith("open:") for a in r["actions"]), r
    assert any(s.get("tpl") == "NEED-NUMBER" for s in r["steps"]), r["steps"]
    r = client.post("/api/turn", json={"kind": "note", "note": "371",
                                       "ctx": ctx(camera="CAM4", last_seen="CAM4")}).json()
    assert r["actions"] == ["open:D-204"], r


def test_turn_knocking_checks_before_stairs(client):
    r = client.post("/api/turn", json={"kind": "note", "note": "knocking from the stairwell door",
                                       "ctx": ctx(level="B1", camera="CAM7", near=["D-106"],
                                                  world={**DEFAULTS["world"], "knocking": True})}).json()
    assert "look:CAM8" in r["actions"] and "release_stairs" not in r["actions"], r["actions"]


def test_turn_model_down_falls_back_safely(client, monkeypatch):
    monkeypatch.setattr(agent, "AGENT_BASE", "http://127.0.0.1:9")  # nothing listens: connection refused
    r = client.post("/api/turn", json={"kind": "note", "note": "open the green cage door, bikes inside",
                                       "ctx": ctx(camera="CAM4", last_seen="CAM4")}).json()
    assert not any(a.startswith("open:") for a in r["actions"]), r["actions"]
    assert r["steps"] and any(t.get("ok") is False for t in r["trace"])


def test_turn_garbage_ctx_is_safe(client):
    r = client.post("/api/turn", json={"kind": "note", "note": "hello", "ctx": {"v": 7, "stage": 5, "history": "x"}}).json()
    assert r["steps"] and "trace" in r
