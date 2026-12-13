"""WRITE OUT backend: FastAPI on 127.0.0.1:8765. Serves game/ and /api/health|system|presence|note|gesture|turn|face.

Run: .venv/bin/python server/server.py        (Windows: .venv/Scripts/python.exe; PORT / HOST env vars)
Contract: ARCHITECTURE.md "Backend". Every /api answer is HTTP 200 JSON unless the request is malformed (422), or is
a /api/turn with no ctx.v or ctx.v < 6 (400; the game sends v 7 and agent6 runs the turn). A model
failure is reported in the body (`error`) with a safe result (label nothing, reading not accepted, gesture none, a
safe guard move), so the game never hangs and no model output can corrupt game state.
"""
from __future__ import annotations

import asyncio

import mimetypes
import os
import sys
import traceback
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi import FastAPI  # noqa: E402
from fastapi.responses import JSONResponse  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402
from pydantic import BaseModel  # noqa: E402

import agent  # noqa: E402  (shared V4.7 http client, closed on shutdown)
import agent6  # noqa: E402
import pipeline  # noqa: E402
import symbols  # noqa: E402
import sysinfo  # noqa: E402

GAME_DIR = Path(__file__).resolve().parents[1] / "game"
# Windows takes MIME types from the registry, where .js can be text/plain; ES modules then refuse to load.
for _ext in (".js", ".mjs"):
    mimetypes.add_type("text/javascript", _ext)
HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8765"))


@asynccontextmanager
async def lifespan(app: FastAPI):
    pipeline._NOISE = pipeline._noise_tile()  # build the grain once, not on the first note
    asyncio.get_running_loop().run_in_executor(None, sysinfo.system_info)  # warm /api/system, not awaited
    yield
    await pipeline.close_client()
    await agent.close_client()


app = FastAPI(title="WRITE OUT", lifespan=lifespan)


@app.middleware("http")
async def no_stale_game_files(request, call_next):
    """Browsers cache ES modules heuristically; after an update a player could run old JS against a new
    backend. no-cache = always revalidate (cheap 304s from StaticFiles' ETag)."""
    resp = await call_next(request)
    if not request.url.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-cache"
    return resp


class PresenceReq(BaseModel):
    image: str


class NoteReq(BaseModel):
    image: str
    box: dict[str, float] | None = None
    camera: str | None = None
    look: str = "color"
    degrade: float | None = None
    force_reject: bool = False
    threshold: float | None = None  # debug override; normally env JEV_THRESHOLD
    # drawings: {set: 'lobby'|'stair', spot, why: 'asked'|'near'} when a drawn building symbol could be expected
    # (Dave asked for one, or the player stands at a symbol). The 1B symbol check then runs next to the OCR read.
    draw: dict[str, Any] | None = None


class FaceReq(BaseModel):
    image: str


class GestureReq(BaseModel):
    frames: list[str]
    camera: str | None = None
    look: str = "color"


class TurnReq(BaseModel):
    kind: str = "note"
    note: str | None = None
    event: str | None = None
    camera: str | None = None
    gesture: str | None = None  # extension: kind "gesture" (eval runner); the game resolves thumbs locally
    # "misread or miswritten?": the /api/note result's alt ({code, score, kind, seen}): the read-time Jev look
    # at the real code when the reading was one character off it (pipeline.note_alt). The turn re-checks it.
    note_alt: dict[str, Any] | None = None
    # a drawn symbol (the /api/note symbol result: {set, final, seen, pick, verify}); the turn re-checks it
    symbol: dict[str, Any] | None = None
    ctx: dict[str, Any] = {}


def _err(e: Exception) -> str:
    traceback.print_exc()
    return f"{type(e).__name__}: {e}"



# ---- playtest log (logs/playtest/<start time>/): every request + result as text, no images ----
import base64 as _b64, io as _io, json as _json, itertools as _it, time as _time  # noqa: E402
PLAYLOG = Path(__file__).resolve().parent.parent / "logs" / "playtest" / _time.strftime("%Y%m%d-%H%M%S")
_seq = _it.count(1)


def _plog(kind: str, req: dict, res: Any, images: list | None = None) -> None:
    if os.environ.get("PLAYLOG", "1") == "0":
        return
    try:
        PLAYLOG.mkdir(parents=True, exist_ok=True)
        n = next(_seq)
        stem = PLAYLOG / f"{n:04d}_{_time.strftime('%H%M%S')}_{kind}"
        # Privacy: webcam images are analysed in memory and thrown away. Never written to disk:
        # the log keeps only text (what was read, labels, timings). `images` is ignored on purpose.
        out = dict(res) if isinstance(res, dict) else {"result": res}
        out.pop("crop_image", None)
        Path(f"{stem}.json").write_text(_json.dumps({"req": req, "res": out}, default=str, indent=1))
    except Exception:  # noqa: BLE001 - logging must never break play
        pass


_client_n = _it.count(1)


@app.post("/api/clientlog")
async def api_clientlog(req: dict):
    """Browser errors / freezes (game/js/crash_report.js) into the playtest log. Text only, capped per run."""
    if next(_client_n) > 200:
        return {"ok": False}
    keep = {k: str(req.get(k))[:2000] for k in ("kind", "msg", "stack", "stage", "row", "ms", "url", "ua") if k in req}
    _plog("client", keep, {})
    print(f"[client] {keep.get('kind')}: {keep.get('msg', '')[:200]} (stage {keep.get('stage')})", flush=True)
    return {"ok": True}


@app.get("/api/health")
async def api_health():
    return {**(await pipeline.health()), "version": "v7"}


@app.get("/api/system")
async def api_system():
    """This machine's cores, RAM, GPUs and where the models run (sysinfo.py, cached 30 s): the game's Auto quality."""
    return await asyncio.to_thread(sysinfo.system_info)


@app.post("/api/presence")
async def api_presence(req: PresenceReq):
    try:
        with pipeline.model_call():
            r = await pipeline.presence(req.image)
        _plog("presence", {}, r, [req.image] if r.get("label") != "nothing" else None)
        return r
    except Exception as e:  # noqa: BLE001
        return {"label": "nothing", "ms": 0, "raw": "", "error": _err(e)}


def _note_fail(reason: str, err: str) -> dict:
    return {"ok": False, "text": "", "raw_text": "", "score": 0.0, "threshold": pipeline.JEV_THRESHOLD,
            "reason": reason, "advice": "unknown", "plausible": False, "crop": None, "paper_frac": 0.0, "crop_image": None,
            "timings": {"crop": 0, "ocr": 0, "jev": 0, "total": 0}, "error": err,
            "trace": [{"src": "CODE", "step": "note", "text": err[:200], "ok": False}]}


@app.post("/api/note")
async def api_note(req: NoteReq):
    try:
        img = pipeline.decode_image(req.image)
    except Exception as e:  # noqa: BLE001
        return _note_fail("error", "bad image: " + _err(e))
    try:
        box = req.box
        if box is not None:
            # the box is in pixels of the image the client sent; decode_image may have shrunk a > 1280 px image
            s = _decode_scale(req.image, img) if max(img.size) >= pipeline.MAX_INPUT_SIDE else 1.0
            if s != 1.0 and max(box.values() or [0]) > 1.0:
                box = {k: v * s for k, v in box.items()}
        draw = _draw_req(req.draw)
        read = pipeline.read_note_v5(img, box, req.camera, req.look if req.look in ("color", "night") else "color",
                                     req.degrade, req.force_reject, req.threshold)
        with pipeline.model_call():
            r, sym = await _read_note(read, img, box, draw)
        r.update(note_advice(r, img, box))
        if sym is not None:
            _attach_symbol(r, sym, draw["why"])
        _plog("note", {"box": req.box, "camera": req.camera, "look": req.look, "degrade": req.degrade, "draw": req.draw},
              r, [req.image])
        return r
    except asyncio.TimeoutError:
        return _note_fail("error", f"note read took longer than {pipeline.NOTE_DEADLINE:.0f} s")
    except Exception as e:  # noqa: BLE001
        return _note_fail("error", _err(e))


async def _read_note(read, img, box, draw):
    """The OCR read, plus the 1B symbol check on the same frame when a drawing could be expected."""
    if draw:   # both run on the same in-memory frame; no image is kept
        r, sym = await asyncio.wait_for(asyncio.gather(read, symbols.check_image(img, box, draw["set"], draw["why"])),
                                        pipeline.NOTE_DEADLINE)
    else:
        r, sym = await asyncio.wait_for(read, pipeline.NOTE_DEADLINE), None
    return r, sym


def _draw_req(d) -> dict | None:
    """The client's draw context, kept only if it names a game symbol set."""
    if not isinstance(d, dict) or d.get("set") not in symbols.GAME_SETS:
        return None
    return {"set": d["set"], "why": "asked" if d.get("why") == "asked" else "near", "spot": d.get("spot")}


def _attach_symbol(r: dict, sym: dict, why: str) -> None:
    """r.symbol = the 1B symbol result, r.drawing = 'symbol' | 'unknown' | None (symbols.drawing_kind: text wins),
    plus one trace row (model_stats.js counts V4.7/draw rows with ok true as recognised drawings)."""
    r["symbol"] = {k: sym.get(k) for k in ("set", "final", "pick", "verify", "seen", "agree", "ms", "method", "error")}
    r["drawing"] = symbols.drawing_kind(r, sym, why)
    txt = f"{sym.get('final')} (pick {sym.get('pick')}, check {sym.get('verify') or '-'}"
    txt += ", the description agrees)" if sym.get("agree") else ")"
    if sym.get("seen"):
        txt += f' "{sym["seen"]}"'
    if sym.get("error"):
        txt += f" error {sym['error']}"
    if r["drawing"] is None and sym.get("final") != "none":
        txt += " -> the writing wins"
    r.setdefault("trace", []).append({"src": "V4.7", "step": "draw", "text": txt[:300], "ok": r["drawing"] == "symbol",
                                      "ms": (sym.get("ms") or {}).get("total", 0)})


# Reading coaching (ARCHITECTURE.md /api/note): code only. The thresholds are uncalibrated first guesses
# (env overrides).
SHARP_FLOOR = float(os.environ.get("ADVICE_SHARP_FLOOR", "12"))     # variance of the edge image of the crop
DARK_FLOOR = float(os.environ.get("ADVICE_DARK_FLOOR", "70"))       # mean crop luminance 0..255
OFF_CENTRE = float(os.environ.get("ADVICE_OFF_CENTRE", "0.25"))     # paper centre offset / box size


def note_advice(r: dict, img, box) -> dict:
    """-> {advice, plausible}. ok readings: advice 'ok'."""
    import re as _re

    from PIL import ImageFilter, ImageStat
    if r.get("ok"):
        return {"advice": "ok", "plausible": True}
    reason, text = r.get("reason"), (r.get("text") or r.get("raw_text") or "").strip()
    if reason == "too_small":
        return {"advice": "closer", "plausible": False}
    # A phone screen that will not read needs to come closer (bigger text), not "darker pen" or "centre it",
    # unless the reading is worth asking back
    screen = bool(r.get("screen")) or bool(pipeline.SCREEN_RE.search(r.get("raw_text") or ""))
    if screen and not (reason == "low_score" and (r.get("plausible") or pipeline.plausible_text(text))) \
            and reason not in ("error",):
        return {"advice": "closer", "plausible": False}
    if reason in ("error",):
        return {"advice": "unknown", "plausible": False}
    # Plausible text the checker scored < JEV_CONFIRM -> the director asks "Did that say ...?" (thumbs). Never
    # "bigger" for a plausible reading: correct readings such as BLUE or CALL POLICE can score low.
    if reason == "low_score" and (r.get("plausible") or pipeline.plausible_text(text)):
        return {"advice": "confirm", "plausible": True}
    try:
        c = r.get("crop") or {}
        crop = img.crop((int(c["x"]), int(c["y"]), int(c["x"] + c["w"]), int(c["y"] + c["h"]))).convert("L")
        lum = ImageStat.Stat(crop).mean[0]
        if lum < DARK_FLOOR:
            return {"advice": "light", "plausible": False}
        sharp = ImageStat.Stat(crop.filter(ImageFilter.FIND_EDGES)).var[0]
        if sharp < SHARP_FLOOR:
            return {"advice": "still", "plausible": False}
        W, H = img.size
        bx = box or {"x": 0.2 * W, "y": 0.22 * H, "w": 0.6 * W, "h": 0.72 * H}
        if max(bx.values() or [0]) <= 1.0:
            bx = {"x": bx["x"] * W, "y": bx["y"] * H, "w": bx["w"] * W, "h": bx["h"] * H}
        dx = abs((c["x"] + c["w"] / 2) - (bx["x"] + bx["w"] / 2)) / max(bx["w"], 1)
        dy = abs((c["y"] + c["h"] / 2) - (bx["y"] + bx["h"] / 2)) / max(bx["h"], 1)
        if max(dx, dy) > OFF_CENTRE:
            return {"advice": "frame", "plausible": False}
    except Exception:  # noqa: BLE001
        pass
    if reason == "empty" or not text:
        return {"advice": "pen", "plausible": False}
    if reason == "refusal":
        return {"advice": "unknown", "plausible": False}
    if r.get("score", 0) > 0 or letters_in(text) >= 2:
        return {"advice": "bigger", "plausible": False}   # sharp, lit, centred, but the reading is not text
    return {"advice": "pen", "plausible": False}


def letters_in(text: str) -> int:
    import re as _re
    return len(_re.findall(r"[A-Za-z0-9]", text or ""))


def _decode_scale(data_url: str, img) -> float:
    """decode_image caps the long side at 1280; scale a pixel box the same way."""
    try:
        import base64
        import io

        from PIL import Image
        b64 = data_url.split(",", 1)[1] if data_url.startswith("data:") else data_url
        w, h = Image.open(io.BytesIO(base64.b64decode(b64))).size
        return img.size[0] / float(w) if w else 1.0
    except Exception:  # noqa: BLE001
        return 1.0


@app.post("/api/gesture")
async def api_gesture(req: GestureReq):
    try:
        frames = [pipeline.decode_image(f) for f in req.frames[:3]]
        if not frames:
            return {"gesture": "none", "votes": [], "ms": 0, "trace": [], "error": "no frames"}
        with pipeline.model_call():
            r = await (pipeline.gesture_v5(frames) if os.environ.get("GESTURE_V5") == "1" else pipeline.gesture_v7(frames))
        _plog("gesture", {}, r, list(req.frames[:3]))
        return r
    except Exception as e:  # noqa: BLE001
        return {"gesture": "none", "votes": [], "ms": 0, "error": _err(e),
                "trace": [{"src": "V4.7", "step": "gesture", "text": "failed", "ok": False}]}


class DrawReq(BaseModel):
    image: str
    room: str
    expect: str | None = None


@app.post("/api/drawcheck")
async def api_drawcheck(req: DrawReq):
    """Dev tool (game/drawcheck.html): live check of hand-drawn building symbols. Text-only log, no images kept."""
    import drawcheck
    try:
        return await asyncio.wait_for(drawcheck.check(req.image, req.room, req.expect), 15)
    except Exception as e:  # noqa: BLE001
        return {"error": _err(e)}


@app.post("/api/turn")
async def api_turn(req: TurnReq):
    d = req.model_dump()
    v = (d.get("ctx") or {}).get("v")
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not v >= 6:   # (also NaN)
        # The game always sends v 7; any other client gets a clear error, not a turn.
        return JSONResponse(status_code=400, content={
            "error": f"unsupported ctx.v {v!r}: /api/turn needs ctx.v >= 6 (the game sends 7)"})
    try:
        with pipeline.model_call():
            r = await agent6.run_turn(d)
        _plog("turn", d, r)
        return r
    except Exception as e:  # noqa: BLE001 - run_turn already catches; this is the last line of defence
        return {"turn": "T-EVENT", "move": None, "args": {}, "by": "fallback", "menu": [], "line_id": "SFX-HM",
                "tag_text": None, "why": "", "facts": None, "steps": [{"line": "SFX-HM"}], "pending": None,
                "ctx_patch": {}, "timings": {"extract": 0, "decide": [], "total": 0}, "error": _err(e),
                "trace": [{"src": "CODE", "step": "FALLBACK", "text": "turn failed", "ok": False}]}


@app.post("/api/face")
async def api_face(req: FaceReq):
    """Dave's CCTV figure (game/js/faces.js): face box + avatar labels from the 1B, lowest priority ({skipped: 'busy'}
    while any game model call runs). Numbers and labels only: no image is returned, kept or logged."""
    try:
        r = await pipeline.face(req.image)
    except Exception as e:  # noqa: BLE001
        r = pipeline._face_result(error=_err(e))
    if not r.get("skipped"):   # text only and no appearance labels: did it find a face, how long it took
        _plog("face", {}, {k: r.get(k) for k in ("face", "head_cut", "pass2", "ms", "timings", "error")}, None)
    return r


# Static game last, so /api/* wins. html=True serves index.html at "/".
app.mount("/", StaticFiles(directory=str(GAME_DIR), html=True), name="game")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=HOST, port=PORT, log_level=os.environ.get("LOG_LEVEL", "warning"))
