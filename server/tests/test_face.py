"""/api/face unit tests (no models: pipeline._post is mocked). Box parsing and clamping, the pass-2 mapping, the
busy skip, and the privacy rules: no image in the response, none handed to the playtest log."""
from __future__ import annotations

import asyncio
import base64
import io
import json

import pytest
from PIL import Image

import pipeline as P


def _jpeg(w=640, h=480) -> str:
    b = io.BytesIO()
    Image.new("RGB", (w, h), (90, 100, 110)).save(b, "JPEG")
    return "data:image/jpeg;base64," + base64.b64encode(b.getvalue()).decode()


def _reply(text):
    return {"choices": [{"message": {"content": text}}]}


class FakeModel:
    """Answers by prompt; records every body it was sent."""

    def __init__(self, yes="yes", box1="<box>400 200 600 500</box>", box2="<box>250 250 750 750</box>",
                 look='{"hair": "dark brown", "length": "short", "glasses": true, "top": "red"}', beard="no", hat="no",
                 on_call=None):
        self.ans = {"yes": yes, "box1": box1, "box2": box2, "look": look, "beard": beard, "hat": hat}
        self.calls, self.on_call = [], on_call

    async def __call__(self, url, body, timeout, tries=2):
        self.calls.append(body)
        if self.on_call:
            self.on_call(len(self.calls))
        text = body["messages"][0]["content"][1]["text"]
        img = body["messages"][0]["content"][0]["image_url"]["url"]
        side = Image.open(io.BytesIO(base64.b64decode(img.split(",", 1)[1]))).size
        if text == P.FACE_YN_PROMPT:
            return _reply(self.ans["yes"])
        if text == P.FACE_BOX_PROMPT:
            # pass 1 sees the whole 4:3 frame, pass 2 a square crop
            return _reply(self.ans["box2"] if side[0] == side[1] else self.ans["box1"])
        if text == P.FACE_LOOK_PROMPT:
            return _reply(self.ans["look"])
        if text == P.FACE_BEARD_PROMPT:
            return _reply(self.ans["beard"])
        if text == P.FACE_HAT_PROMPT:
            return _reply(self.ans["hat"])
        raise AssertionError(text)


def run(coro):
    return asyncio.run(coro)


def test_parse_box_clamps_orders_and_rejects():
    assert P.parse_box("<box>100 200 300 400</box>") == [100, 200, 300, 400]
    assert P.parse_box("<box>300 400 100 200</box>") == [100, 200, 300, 400]
    assert P.parse_box("<box>0 0 1000 1000</box>") == [0, 0, 1000, 1000]
    assert P.parse_box("<box>1200 5 1500 90</box>") is None          # clamps to 1000-1000: zero width
    assert P.parse_box("<box>10 10 12 300</box>") is None            # too thin
    assert P.parse_box("<box>1 2 3</box>") is None
    assert P.parse_box("") is None and P.parse_box(None) is None


def test_grammars_cover_the_labels():
    for x in P.FACE_HAIR + P.FACE_LENGTH:
        assert f'"{x}"' in P.FACE_LOOK_GRAMMAR
    assert P.FACE_BOX_GRAMMAR.startswith('root ::= "<box>" n " " n " " n " " n "</box>"')
    assert P.parse_box("<box>1000 999 0 7</box>") == [0, 7, 1000, 999]


def test_parse_look():
    assert P.parse_look('{"hair": "blonde", "length": "long", "glasses": false, "top": "blue"}') == \
        {"hair": "blonde", "length": "long", "glasses": False}
    assert P.parse_look('{"hair": "purple", "length": "very", "glasses": "yes"}') == \
        {"hair": None, "length": None, "glasses": False}
    assert P.parse_look("not json") == {"hair": None, "length": None, "glasses": False}


def test_zoom_and_unzoom_round_trip():
    W, H = 640, 480
    rect = P.zoom_rect([400, 200, 600, 500], W, H)   # px box 256-384 x 96-240 -> side 1.6*144 = 230.4
    cx, cy = (rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2
    assert abs(cx - 320) <= 1 and abs(cy - 168) <= 1
    assert abs((rect[2] - rect[0]) - 230) <= 1 and abs((rect[3] - rect[1]) - 230) <= 1
    # the whole crop maps back onto the rect; its centre quarter onto the middle
    full = P.unzoom_box([0, 0, 1000, 1000], rect, W, H)
    assert full == [round(rect[0] * 1000 / W), round(rect[1] * 1000 / H), round(rect[2] * 1000 / W), round(rect[3] * 1000 / H)]
    mid = P.unzoom_box([250, 250, 750, 750], rect, W, H)
    assert abs((mid[0] + mid[2]) / 2 - 500) <= 2 and abs((mid[1] + mid[3]) / 2 - 350) <= 2
    # clipped at the frame edge
    edge = P.zoom_rect([0, 0, 100, 100], W, H)
    assert edge[0] == 0 and edge[1] == 0


def test_face_two_pass(monkeypatch):
    fm = FakeModel()
    monkeypatch.setattr(P, "_post", fm)
    r = run(P.face(_jpeg()))
    assert r["face"] is True and r["pass2"] is True and not r.get("skipped")
    rect = P.zoom_rect([400, 200, 600, 500], 640, 480)
    assert r["box"] == P.unzoom_box([250, 250, 750, 750], rect, 640, 480)
    assert r["hair"] == "dark brown" and r["length"] == "short" and r["glasses"] is True
    assert r["beard"] is False and r["hat"] is False and r["head_cut"] is False
    assert "top" not in r                                    # top colour is not trusted (pixels decide)
    assert len(fm.calls) == 6
    for b in fm.calls:                                        # grammar-forced, greedy, short
        assert b["temperature"] == 0 and b["grammar"] and b["max_tokens"] <= 60


def test_face_no_and_bad_box(monkeypatch):
    monkeypatch.setattr(P, "_post", FakeModel(yes="no"))
    r = run(P.face(_jpeg()))
    assert r["face"] is False and r["box"] is None
    monkeypatch.setattr(P, "_post", FakeModel(box1="<box>5 5 6 6</box>"))
    assert run(P.face(_jpeg()))["face"] is False


def test_face_pass2_failure_keeps_pass1(monkeypatch):
    monkeypatch.setattr(P, "_post", FakeModel(box2="nothing"))
    r = run(P.face(_jpeg()))
    assert r["face"] is True and r["box"] == [400, 200, 600, 500] and r["pass2"] is False


def test_head_cut(monkeypatch):
    monkeypatch.setattr(P, "_post", FakeModel(box1="<box>400 0 600 300</box>", box2="<box>200 0 800 600</box>"))
    r = run(P.face(_jpeg()))
    assert r["face"] is True and r["box"][1] <= P.HEAD_CUT_Y and r["head_cut"] is True


def test_busy_skip(monkeypatch):
    fm = FakeModel()
    monkeypatch.setattr(P, "_post", fm)
    with P.model_call():
        assert P.busy()
        r = run(P.face(_jpeg()))
    assert r == {**r, "skipped": "busy", "face": False} and fm.calls == []
    assert not P.busy()


def test_arrival_between_steps_aborts(monkeypatch):
    holder = {}

    def arrive(n):
        if n == 2:                       # a note arrives while pass 1 runs
            holder["cm"] = P.model_call().__enter__()
    fm = FakeModel(on_call=arrive)
    monkeypatch.setattr(P, "_post", fm)
    try:
        r = run(P.face(_jpeg()))
    finally:
        holder["cm"].__exit__(None, None, None)
    assert r["skipped"] == "arrived" and r["face"] is False
    assert len(fm.calls) == 2            # nothing after the arrival


def test_model_error_is_safe(monkeypatch):
    async def boom(*a, **k):
        raise P.httpx.ConnectError("down")
    monkeypatch.setattr(P, "_post", boom)
    r = run(P.face(_jpeg()))
    assert r["face"] is False and "ConnectError" in r["error"]
    assert run(P.face("data:image/jpeg;base64,AAAA"))["error"].startswith("bad image")


def _has_image(o) -> bool:
    s = json.dumps(o, default=str)
    return "data:image" in s or "base64" in s or "/9j/" in s


def test_response_and_log_never_carry_an_image(monkeypatch):
    import server
    from fastapi.testclient import TestClient

    monkeypatch.setattr(P, "_post", FakeModel())
    seen = []
    monkeypatch.setattr(server, "_plog", lambda kind, req, res, images=None: seen.append((kind, req, res, images)))
    img = _jpeg()
    with TestClient(server.app) as c:
        r = c.post("/api/face", json={"image": img}).json()
    assert r["face"] is True and not _has_image(r)
    assert seen and all(k == "face" and imgs is None and not _has_image(req) and not _has_image(res)
                        for k, req, res, imgs in seen)


def test_busy_route_skips_and_is_not_logged(monkeypatch):
    import server
    from fastapi.testclient import TestClient

    fm = FakeModel()
    monkeypatch.setattr(P, "_post", fm)
    seen = []
    monkeypatch.setattr(server, "_plog", lambda *a, **k: seen.append(a))
    with TestClient(server.app) as c, P.model_call():
        r = c.post("/api/face", json={"image": _jpeg()}).json()
    assert r["skipped"] == "busy" and fm.calls == [] and seen == []


@pytest.mark.parametrize("route", ["/api/presence", "/api/gesture"])
def test_game_routes_count_as_in_flight(monkeypatch, route):
    import server
    from fastapi.testclient import TestClient

    during = []

    async def spy(url, body, timeout, tries=2):
        during.append(P.busy())
        return _reply('{"label": "nothing"}')
    monkeypatch.setattr(P, "_post", spy)
    monkeypatch.setattr(server, "_plog", lambda *a, **k: None)
    body = {"image": _jpeg()} if route == "/api/presence" else {"frames": [_jpeg()]}
    with TestClient(server.app) as c:
        c.post(route, json=body)
    assert during and all(during) and not P.busy()
