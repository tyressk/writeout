"""WRITE OUT backend pipeline: images, presence, note reading (crop -> degrade -> OCR -> Jev), gestures.

All model calls go to the three local llama-servers, each with a short timeout and one retry
(OCR 4 s, Jev 2 s, V4.7 3 s). Callers get safe results on failure, never an exception from a model.
Calibration numbers (JEV_THRESHOLD, degrade, MIN_PAPER_FRAC) are explained in server/CALIBRATION.md.
"""
from __future__ import annotations

import asyncio
import base64
import io
import json
import os
import random
import re
import math
import time
from collections import Counter
from pathlib import Path

import httpx
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont, ImageOps

import papercrop

OCR_BASE = os.environ.get("OCR_URL", "http://127.0.0.1:18490")
JEV_BASE = os.environ.get("JEV_URL", "http://127.0.0.1:18499")
AGENT_BASE = os.environ.get("AGENT_URL", "http://127.0.0.1:18470")

# See CALIBRATION.md: correct readings score 0.26-0.55 on real handwriting and ~0.7-0.85
# on clean marker-like notes; a reading with one wrong character scores ~0.00-0.03.
# CALIBRATION.md first chose 0.25, then 0.20 (the paper crop put a correct real handwritten note at 0.23). The
# default is 0.10 because 0.20 still rejected correct real handwriting.
JEV_THRESHOLD = float(os.environ.get("JEV_THRESHOLD", "0.10"))
# Accept rule (ARCHITECTURE.md /api/note): plausible OCR text is accepted when Jev >= JEV_CONFIRM; below it the
# director asks "Did that say ...?". Correct real readings scored BLUE 0.035, ALL POLICE 0.051, CALL POLICE 0.062,
# NONE OF YOUR BUSINESS 0.074, all below 0.10.
# Text that is not "plausible" (e.g. > 60 chars) still needs JEV_THRESHOLD.
JEV_CONFIRM = float(os.environ.get("JEV_CONFIRM", "0.02"))
_PLAUS_OK = re.compile(r"[A-Za-z0-9.,!?'\"\-:;/#&()+*=@%]")


def plausible_text(text: str) -> bool:
    """>= 2 letters/digits, <= 60 chars, mostly letters/digits/punctuation, not a refusal / junk."""
    t = " ".join(str(text or "").split())
    if not t or len(t) > 60 or is_refusal(t) or _latex_only(t):
        return False
    alnum = len(re.findall(r"[A-Za-z0-9]", t))
    chars = t.replace(" ", "")
    return alnum >= 2 and len(_PLAUS_OK.findall(chars)) >= 0.8 * len(chars) and alnum >= 0.5 * len(chars)
# Degrade level the game should use before P1-ZOOM (P1-ZOOM halves it). Server default
# when the client omits it.
DEFAULT_DEGRADE = float(os.environ.get("DEFAULT_DEGRADE", "0.8"))
MAX_DEGRADE = float(os.environ.get("MAX_DEGRADE", "0.0"))
# Per-call timeouts (s), each retried once.
OCR_TIMEOUT = float(os.environ.get("OCR_TIMEOUT", "4"))
JEV_TIMEOUT = float(os.environ.get("JEV_TIMEOUT", "2"))
V47_TIMEOUT = float(os.environ.get("V47_TIMEOUT", "3"))
# Worst cases stay under the browser's timeouts (game/js/api.js TIMEOUTS: presence 5 s, note 12 s, gesture 8 s), so
# the safe server answer reaches the game instead of a client abort: presence one try, gesture one try per frame,
# a whole note read at most NOTE_DEADLINE (server.py).
GESTURE_TIMEOUT = float(os.environ.get("GESTURE_TIMEOUT", "4"))
NOTE_DEADLINE = float(os.environ.get("NOTE_DEADLINE", "10"))

# Jev scores depend on the rendered font, so every machine renders with the NotoSans copy in server/fonts
# (OFL, the font the calibration was measured with). The system folders are only a fallback.
FONT_DIRS = [Path(__file__).resolve().parent / "fonts", Path("/usr/share/fonts/noto"), Path("/usr/share/fonts/truetype/noto"),
             Path("/usr/share/fonts/TTF"), Path("/usr/share/fonts/truetype/dejavu")]
_client: httpx.AsyncClient | None = None


def client() -> httpx.AsyncClient:
    global _client
    if _client is None:
        _client = httpx.AsyncClient(timeout=httpx.Timeout(120, connect=3))
    return _client


async def close_client() -> None:
    global _client
    if _client is not None:
        await _client.aclose()
        _client = None


# ---------------------------------------------------------------------------
# Images
# ---------------------------------------------------------------------------
MAX_INPUT_SIDE = 1280  # 1080p frames overflow Jev's context; never send more than this


def decode_image(data_url: str) -> Image.Image:
    b64 = data_url.split(",", 1)[1] if data_url.startswith("data:") else data_url
    img = Image.open(io.BytesIO(base64.b64decode(b64)))
    img = ImageOps.exif_transpose(img).convert("RGB")
    if max(img.size) > MAX_INPUT_SIDE:
        img.thumbnail((MAX_INPUT_SIDE, MAX_INPUT_SIDE), Image.LANCZOS)
    return img


def encode_image(img: Image.Image, fmt: str = "JPEG", quality: int = 85) -> str:
    buf = io.BytesIO()
    if fmt == "PNG":
        img.save(buf, "PNG")
        mime = "image/png"
    else:
        img.convert("RGB").save(buf, "JPEG", quality=quality)
        mime = "image/jpeg"
    return f"data:{mime};base64," + base64.b64encode(buf.getvalue()).decode()


def _noise_tile(size: int = 1024, seed: int = 1234) -> Image.Image:
    # Seeded gaussian grain (std 1 unit = 32 grey levels around 128) so the same note
    # degrades the same way every time: calibration and gameplay see identical frames.
    rng = random.Random(seed)
    vals = bytes(max(0, min(255, int(128 + 32 * rng.gauss(0, 1)))) for _ in range(size * size))
    return Image.frombytes("L", (size, size), vals)


_NOISE: Image.Image | None = None


def degrade(img: Image.Image, level: float) -> Image.Image:
    """The "old CCTV camera": smaller, grey, softer, grainy, low contrast. level 0..1.

    long side = lerp(960 -> 320); never upscales (a small capture is already small).
    """
    global _NOISE
    level = max(0.0, min(1.0, float(level)))
    target = round(960 - 640 * level)
    g = img.convert("L")
    if max(g.size) > target:
        s = target / max(g.size)
        g = g.resize((max(1, round(g.width * s)), max(1, round(g.height * s))), Image.BILINEAR)
    g = g.filter(ImageFilter.GaussianBlur(0.4 + 0.8 * level))
    # Washed-out contrast of an old sensor: squeeze the range toward mid grey.
    lo, hi = int(18 * level), int(255 - 40 * level)
    g = g.point(lambda v: lo + v * (hi - lo) // 255)
    if _NOISE is None:
        _NOISE = _noise_tile()
    sigma = 4 + 14 * level  # grey levels
    tile = _NOISE.crop((0, 0, min(g.width, 1024), min(g.height, 1024)))
    if tile.size != g.size:
        tile = tile.resize(g.size)
    # noise is 128 +- 32*n; scale it to sigma and add.
    k = sigma / 32.0
    noise = tile.point(lambda v: max(0, min(255, round(128 + (v - 128) * k))))
    g = ImageChops.add(g, noise, scale=1.0, offset=-128)
    return g.convert("RGB")


# ---------------------------------------------------------------------------
# OCR + Jev
# ---------------------------------------------------------------------------
def clean_ocr_text(text: str) -> str:
    t = text.strip()
    t = re.sub(r"^```[a-zA-Z]*\n?|\n?```$", "", t).strip()
    # MiniCPM-OCR answers `Text Recognition:` with inline LaTeX for anything formula-like
    # (model card: "Inline formula | `Text Recognition:` | LaTeX"); the official SDK text path
    # (sdk/minicpmvocr/postprocess/markdown.py postprocess_content) rewrites `\( x \)` to `$x$`.
    # `$` is dropped below, so the `\( \)` / `\[ \]` delimiters are dropped too. Measured: the model's
    # one hallucination on unreadable frames is `\( \frac{1}{2} \)` (docs/MODEL_HARNESS.md).
    t = re.sub(r"\\[()\[\]]", "", t)
    t = t.replace("**", "").replace("$", "")
    t = re.sub(r"\\text\{([^}]*)\}", r"\1", t)
    t = re.sub(r"[ \t]+", " ", t)
    t = "\n".join(line.strip() for line in t.splitlines() if line.strip())
    return t


async def _post(url: str, body: dict, timeout: float, tries: int = 2) -> dict:
    """POST with one retry (tries=2). Raises the last error (callers turn it into a safe result)."""
    last = None
    for _ in range(max(1, tries)):
        try:
            r = await client().post(url, json=body, timeout=timeout)
            r.raise_for_status()
            return r.json()
        except (httpx.HTTPError, ValueError) as e:
            last = e
    raise last


async def ocr_raw(img: Image.Image) -> str:
    """MiniCPM-OCR, official request: the image (PNG) first, then `Text Recognition:`; greedy."""
    body = {
        "messages": [{"role": "user", "content": [
            {"type": "image_url", "image_url": {"url": encode_image(img, "PNG")}},
            {"type": "text", "text": "Text Recognition:"},
        ]}],
        "temperature": 0,
        "max_tokens": 256,
    }
    j = await _post(f"{OCR_BASE}/v1/chat/completions", body, OCR_TIMEOUT)
    return j["choices"][0]["message"]["content"] or ""


async def ocr(img: Image.Image) -> str:
    return clean_ocr_text(await ocr_raw(img))


_FONT: ImageFont.FreeTypeFont | None = None


def find_font(name: str = "NotoSans-Regular.ttf", size: int = 40) -> ImageFont.FreeTypeFont:
    for d in FONT_DIRS:
        if (d / name).exists():
            return ImageFont.truetype(str(d / name), size)
    for fallback in (name, "DejaVuSans.ttf"):
        try:
            return ImageFont.truetype(fallback, size)  # Pillow searches the XDG font dirs
        except OSError:
            pass
    return ImageFont.load_default(size)


def render_text(text: str) -> Image.Image:
    """Jev compares the photo with the candidate text rendered as an image."""
    global _FONT
    if _FONT is None:
        _FONT = find_font("NotoSans-Regular.ttf", 40)
    lines = text.split("\n") or [""]
    probe = ImageDraw.Draw(Image.new("L", (1, 1)))
    w = int(max(probe.textlength(l, font=_FONT) for l in lines)) + 60
    img = Image.new("RGB", (max(w, 80), 60 * len(lines) + 40), "white")
    d = ImageDraw.Draw(img)
    for i, line in enumerate(lines):
        d.text((30, 20 + 60 * i), line, font=_FONT, fill="black")
    return img


async def jev(img: Image.Image, text: str) -> float:
    body = {
        "state": text,
        "files": [encode_image(img, "PNG"), encode_image(render_text(text), "PNG")],
        "questions": {"consistency": {"type": "choice", "criteria": {"0": None, "1": None}}},
    }
    j = await _post(f"{JEV_BASE}/v1/systemone", body, JEV_TIMEOUT)
    probs = j["answers"]["consistency"]["probabilities"]
    return float(probs["1"])


def _latex_only(text: str) -> bool:
    """Only LaTeX commands plus digits/braces (`\\frac{1}{2}`): no word a player could have written."""
    return bool(re.search(r"\\[A-Za-z]+", text)) and not re.search(r"[A-Za-z]", re.sub(r"\\[A-Za-z]+", "", text))


def _has_content(text: str) -> bool:
    # A LaTeX-only reading is the OCR model's hallucination on an unreadable frame: `\( \frac{1}{2} \)`
    # 9 times in 690 harness-check outputs (a framed "go back" note at degrade 0.8, and a blank sheet
    # at 448 px). Never a real reading: junk -> READ-BAD, no Jev call.
    return bool(re.search(r"[A-Za-z0-9]", text)) and not _latex_only(text)


# What MiniCPM-OCR says instead of text when there is none (measured on blank paper:
# "[Non-Text]" when sharp, "The image is too blurry to recognize any text content." when
# degraded, and Jev scores that sentence ~0.5 against the blank image). These mean "blank".
# Anchored to the model's own sentence shapes: a player's note may well say "too dark" or
# "it's too dark down here" (darkness is puzzle 2's theme), and that must be read, not blanked.
_NONE = r"(no|not any) (visible |readable |legible |recogni[sz]able )?(text|characters|words|content)"
_CANT = (r"(unable|cannot|can't|can not|could not|couldn't|not able) (to )?(recogni[sz]e|read|detect|identify|"
         r"extract|see|find|make out) (any |the )?(visible |readable |legible )?(text|characters|content|words)")
_REFUSAL = re.compile(
    r"^\W*non[- ]?text\W*$"
    # "The image is too blurry to recognize any text content." / "This picture contains no text."
    r"|^\W*(the |this )?(image|picture|photo|photograph|frame)\b.*\b(too (blurry|blurred|dark|small|faint)|"
    r"(does not|doesn't|do not) (contain|have|show|include)|" + _NONE + "|" + _CANT + ")"
    # "Unable to recognize any text in the image." (no subject: the model's form, not a note's)
    r"|^\W*" + _CANT +
    r"|^\W*there (is|are) " + _NONE +
    r"|^\W*" + _NONE + r"( (found|detected|visible|present))?\W*$"
    # Measured once at degrade 0.4 on a blank sheet: "White".
    r"|^\W*(white|blank)( (paper|page|sheet))?\W*$", re.I)
# Blank paper at high degradation also comes back as a short Chinese description ("白色矩形纸片"
# = white rectangular paper, "无" = none, "空白" = blank). The game only expects Latin notes,
# but a stray CJK glyph from an unreadable scrawl must still say READ-BAD, so only these
# descriptions of an empty page count as blank.
_CJK_BLANK = re.compile(r"^\W*(无|没有|空白|白纸|白色|纸|无文字|没有文字)[㐀-鿿]*\W*$|"
                        r"^\W*[㐀-鿿]*(纸|空白|无文字|没有文字|没有内容)[㐀-鿿]*\W*$")


# The OCR model sometimes NAMES what it sees ("spiral", "notebook", "a hand") instead of reading writing, and Dave
# would then ask "Did that say spiral?". Whether a reading is a caption of the photo is the 1B's call (caption_p
# below, in _read_one). This code guard is only the part the 1B measurably misses: a short reading made only of words
# for the paper itself / a hand holding it, anchored on a paper word or "holding". On a held-out set the 1B flagged
# 8/24 such captions ("Spiral" 0.02, "Spiral binding" 0.05, "Wire binding" 0.09, and one-word readings are never
# judged); with this guard 23/24 are caught, and only 1/30 short real notes ("paper") is blanked. A broader 50-word
# list blanked 18/30 real notes: LIGHT, THE LIGHT, CAMERA, WALL, ROOM, FACE ... (puzzle 2 is about the lights, CAMERA
# is a game word), so words for the rest of the scene (light, camera, wall, face, room, person) are left to the 1B.
_PAPER_WORDS = {"spiral", "spirals", "spiral-bound", "notebook", "notepad", "paper", "sheet", "page", "pages",
                "binding", "lined", "ruled", "holding", "held"}
_PAPER_COMPANIONS = {"hand", "hands", "finger", "fingers", "thumb", "palm", "pen", "pencil", "ring", "rings", "wire",
                     "coil", "card", "grid", "lines", "blank", "white", "empty", "a", "an", "the", "of", "with", "and",
                     "on"}


def is_description(text: str) -> bool:
    """A short reading (<= 6 words, no digits) made only of paper/hand words, with at least one paper word."""
    words = re.findall(r"[a-z][a-z-]*", (text or "").lower())
    return (bool(words) and len(words) <= 6 and not re.search(r"[0-9]", text or "")
            and all(w in _PAPER_WORDS or w in _PAPER_COMPANIONS for w in words)
            and any(w in _PAPER_WORDS for w in words))


# The OCR model sometimes captions the photo ("Using a tablet") instead of copying writing, typically when nothing
# legible is up (a blank tablet, a blurred frame). Two 1B looks at the reading (text only, P(yes) from token
# probabilities, averaged); a reading is a caption when that is >= CAPTION_MIN AND Jev found it a weak match for the
# image (score < JEV_THRESHOLD). Held-out set: tests/caption_name_tune.py.
CAPTION_MIN = float(os.environ.get("CAPTION_MIN", "0.55"))
_CAP_PROMPTS = [
    ("An OCR model looked at a webcam photo of a person holding up a sheet of paper or a tablet with a handwritten "
     "message. Sometimes, instead of reading the writing, the OCR model describes the photo (a caption). "
     "Is this output a caption describing the photo, rather than a message someone wrote? Answer yes or no.",
     [("A hand holding a sheet of paper", "yes"), ("I'm on level two", "no"), ("Laptop on a desk", "yes"),
      ("WHERE IS THE LIFT", "no"), ("Person in a hoodie", "yes"), ("red car", "no"), ("help me", "no")]),
    ("An OCR model was shown a webcam photo of a person holding up paper or a tablet, and asked to copy the "
     "handwritten words on it. Its output is below. Messages written by the person are usually short, first person "
     "or commands, answers or names (\"yes\", \"I'm stuck\", \"open the door\", \"Kemi\"). A caption is the OCR model "
     "describing what the photo shows in the third person (\"a hand holding a card\", \"tablet on a table\"). "
     "Is the output a caption of the photo? Answer yes or no.",
     [("A hand holding a sheet of paper", "yes"), ("I'm on level two", "no"), ("Laptop on a desk", "yes"),
      ("WHERE IS THE LIFT", "no"), ("Person in a hoodie", "yes"), ("ok", "no"), ("red car", "no"),
      ("I'm writing on my phone", "no"), ("Showing a phone screen", "yes"), ("help me", "no")]),
]


async def _cap_one(sys_: str, shots: list, text: str) -> float:
    m = [{"role": "system", "content": sys_}]
    for n, k in shots:
        m += [{"role": "user", "content": n}, {"role": "assistant", "content": k}]
    m.append({"role": "user", "content": text})
    body = {"messages": m, "temperature": 0, "max_tokens": 1, "logprobs": True, "top_logprobs": 10,
            "grammar": 'root ::= "yes" | "no"'}
    j = await _post(f"{AGENT_BASE}/v1/chat/completions", body, V47_TIMEOUT, tries=1)
    top = j["choices"][0]["logprobs"]["content"][0]["top_logprobs"]
    py = sum(math.exp(t["logprob"]) for t in top if t["token"].strip().lower().startswith("y"))
    pn = sum(math.exp(t["logprob"]) for t in top if t["token"].strip().lower().startswith("n"))
    return py / ((py + pn) or 1.0)


async def caption_p(text: str) -> float:
    """P(the reading is a caption of the photo), 0 for one-word readings or on any failure."""
    t = " ".join(str(text or "").split())[:120]
    if len(re.findall(r"[A-Za-z]+", t)) < 2:
        return 0.0
    try:
        ps = await asyncio.gather(*[_cap_one(sp, sh, t) for sp, sh in _CAP_PROMPTS])
    except Exception:  # noqa: BLE001 - no judgement: not a caption
        return 0.0
    return sum(ps) / len(ps)


def is_refusal(text: str) -> bool:
    t = (text or "").strip()
    return bool(_REFUSAL.search(t) or _CJK_BLANK.match(t) or is_description(t))




# ---------------------------------------------------------------------------
# Presence (V4.7 1B): is the player showing nothing / a note / a gesture?
# ---------------------------------------------------------------------------
# Variant V1t (any hand sign = gesture, tablets/phones = note) of tests/agent_feasibility/presence/presence_eval.py (measured 62/62 lo and hi): one frame, this prompt,
# a strict GBNF grammar (no whitespace freedom), greedy, max_tokens 20.
PRESENCE_DEFS = ("Categories:\n"
                 "- note: a sheet of paper, card, notebook, tablet or phone screen with writing on it is held up\n"
                 "- gesture: a hand makes a sign at the camera (thumb up, thumb down, thumb sideways, raised fingers, a wave, "
                 "an OK sign, a peace sign, a middle finger, an open palm) and there is no paper\n"
                 "- nothing: no paper and no hand sign (only a face, a body, a room, or hands that are not making a sign)")
PRESENCE_PROMPT = ("This is one frame from a webcam. Is the person holding something up toward the camera?\n"
                   + PRESENCE_DEFS + "\nAnswer with JSON.")
PRESENCE_GRAMMAR = 'root ::= "{\\"label\\": \\"" ("nothing" | "note" | "gesture") "\\"}"'
PRESENCE_SIDE = int(os.environ.get("PRESENCE_SIDE", "384"))  # 384 = same label as 640 on 53/53 real frames, p50 289 vs 356 ms
PRESENCE_LABELS = ("nothing", "note", "gesture")


def parse_presence(raw: str) -> str:
    try:
        lab = json.loads(raw).get("label")
    except (ValueError, AttributeError):
        m = re.search(r'"label"\s*:\s*"(\w+)"', raw or "")
        lab = m.group(1) if m else None
    return lab if lab in PRESENCE_LABELS else "nothing"


def presence_image(data_url: str) -> str:
    """Pass a small JPEG through untouched (the measured 'lo' condition is the browser's 640 px JPEG); shrink others."""
    img = decode_image(data_url)
    if max(img.size) <= PRESENCE_SIDE and data_url.startswith("data:image/jpeg"):
        return data_url
    img.thumbnail((PRESENCE_SIDE, PRESENCE_SIDE), Image.LANCZOS)
    return encode_image(img, "JPEG", 80)


async def presence(data_url: str) -> dict:
    t0 = time.perf_counter()
    try:
        url = presence_image(data_url)
    except Exception as e:  # noqa: BLE001
        return {"label": "nothing", "ms": 0, "raw": "", "error": f"bad image: {type(e).__name__}"}
    body = {"temperature": 0, "max_tokens": 20, "grammar": PRESENCE_GRAMMAR,
            "messages": [{"role": "user", "content": [{"type": "image_url", "image_url": {"url": url}},
                                                      {"type": "text", "text": PRESENCE_PROMPT}]}]}
    try:
        j = await _post(f"{AGENT_BASE}/v1/chat/completions", body, V47_TIMEOUT, tries=1)
        raw = j["choices"][0]["message"]["content"] or ""
        return {"label": parse_presence(raw), "ms": round((time.perf_counter() - t0) * 1000), "raw": raw[:80]}
    except Exception as e:  # noqa: BLE001
        return {"label": "nothing", "ms": round((time.perf_counter() - t0) * 1000), "raw": "",
                "error": f"{type(e).__name__}: {str(e)[:120]}"}


# ---------------------------------------------------------------------------
# Note: paper crop -> camera degradation -> OCR -> clean -> Jev
# ---------------------------------------------------------------------------
LOOK_EXTRA = {"color": 0.0, "night": 0.0}  # night vision: same model input for now (unmeasured; CALIBRATION.md)


def _junk(text: str) -> bool:
    return bool(text) and not _has_content(text)


CROP_PAD_X = float(os.environ.get("CROP_PAD_X", "0.2"))
CROP_PAD_Y = float(os.environ.get("CROP_PAD_Y", "0.08"))
CUT_RE = re.compile(r"[-\u2013\u2014/]\s*$")


# Words the story uses (people, places, things to open, the panel code). Used only to skip the read-back question
# for an unsure but plausible reading; it never makes junk readable (plausible_text still has to pass).
GAME_WORDS = {"kemi", "adeyemi", "maria", "silva", "dave", "stairs", "stair", "stairwell", "cleaner", "cleaners", "cupboard",
              "bike", "bikes", "cage", "bin", "bins", "pump", "plant", "electrical", "voltage", "lift", "lobby", "fire",
              "door", "doors", "key", "keys", "shutter", "ramp", "gate", "code", "plate", "workshop", "breaker", "breakers",
              "circuit", "alarm", "police", "help", "open", "badge", "camera", "knocking", "trapped", "h7k", "4mr", "h7k4mr"}


def game_words(text: str) -> list:
    words = re.findall(r"[a-z0-9]{3,}", (text or "").lower())
    hits = [w for w in words if w in GAME_WORDS]
    # at least one game word, and most of the reading is real words (not "KEMI XQZT VVRB")
    return hits if hits and len(hits) * 2 >= len(words) else []


def _norm(t: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", str(t or "").upper())


# "misread or miswritten?": a reading one character off a real code (the panel code, or a door's 3-digit plate
# number) gets ONE more Jev look at the same in-memory crop, with the real code put in the reading. The turn has no
# image, so the score travels with the note result (res["alt"]) and agent6.turn.route_use_code / route_plate_code
# decide: high -> "my screen mangled it" (thumbs), clearly low -> "one character off", else the usual lines.
# Measured on synthetic notes: server/tests/measure_note_alt.py (numbers in its docstring).
ALT_MIN_LEFT = float(os.environ.get("ALT_MIN_LEFT", "1.0"))   # s that must be left before NOTE_DEADLINE to try it


def alt_target(text: str) -> dict | None:
    """agent6.v7.alt_target (pure; the turn re-checks the client's note_alt with the same rule)."""
    from agent6 import v7 as V7   # lazy: agent6 pulls in the turn code
    return V7.alt_target(text)


def strip_chrome(text: str) -> str:
    """agent6.v7.strip_chrome: a phone's leading date / clock line dropped when the note has more."""
    from agent6 import v7 as V7
    return V7.strip_chrome(text)


def real_code_note(text: str) -> bool:
    """agent6.v7.real_code_note: the reading is just a real door number or the panel code."""
    from agent6 import v7 as V7
    return V7.real_code_note(text)


# With a phone held up, the OCR model can name the object instead of reading it ("手机" = phone). Coaching for a
# screen is "closer / bigger text", never "darker pen".
SCREEN_RE = re.compile(r"手机|平板|屏幕|\b(phone|smartphone|mobile|tablet|ipad|iphone|screen)\b", re.I)
LONE_OPEN_RE = re.compile(r"\W*(open|unlock)\W*", re.I)


async def note_alt(small: Image.Image, text: str, trace: list, left: float) -> dict | None:
    """One extra Jev call on the crop the reading was scored on. -> {code, score, kind, seen} | None."""
    tgt = alt_target(text)
    if not tgt:
        return None
    if left < ALT_MIN_LEFT:
        trace.append({"src": "JEV", "step": "alt", "text": f"{tgt['seen']} one off {tgt['code']}: no time left "
                      "-> not checked", "ok": False})
        return None
    t0 = time.perf_counter()
    try:
        s = await asyncio.wait_for(jev(small, tgt["alt_text"]), min(JEV_TIMEOUT * 2, left - 0.3))
    except Exception as e:  # noqa: BLE001 - the extra look is optional: the turn falls back to the usual lines
        trace.append({"src": "JEV", "step": "alt", "text": f"FAILED ({type(e).__name__}) -> not checked", "ok": False})
        return None
    ms = round((time.perf_counter() - t0) * 1000)
    trace.append({"src": "JEV", "step": "alt", "text": f"reading {tgt['seen']} is one off {tgt['code']}: photo vs "
                  f"{tgt['alt_text'][:40]!r} {s:.3f}", "ms": ms})
    return {"code": tgt["code"], "score": round(float(s), 4), "kind": tgt["kind"], "seen": tgt["seen"], "ms": ms}


async def _read_one(crop: Image.Image, level: float, thr: float, trace: list, label: str) -> dict:
    """degrade -> OCR -> clean -> filters -> Jev for one crop. -> {reason, text, raw, score, ok, small, ocr_s, jev_s}.
    Raises on a model failure (the caller turns it into reason 'error')."""
    small = degrade(crop, level)
    r = {"reason": "error", "text": "", "raw": "", "score": 0.0, "ok": False, "small": small, "ocr_s": 0.0,
         "jev_s": 0.0}
    t1 = time.perf_counter()
    raw = await ocr_raw(small)
    t2 = time.perf_counter()
    r["ocr_s"] = round(t2 - t1, 3)
    text = clean_ocr_text(raw)
    r["raw"] = raw[:400]
    if SCREEN_RE.search(raw or ""):
        r["screen"] = True
    ms = round((t2 - t1) * 1000)
    if is_refusal(text):
        r["reason"] = "refusal"
        trace.append({"src": "OCR", "step": "read", "text": f"{label}: no text ({raw[:60]!r})", "ok": False, "ms": ms})
    elif not text:
        r["reason"] = "empty"
        trace.append({"src": "OCR", "step": "read", "text": f"{label}: (empty)", "ok": False, "ms": ms})
    elif _junk(text):
        # letters-free junk or the LaTeX-only hallucination (MODEL_HARNESS.md): unreadable -> the reject ladder
        r.update(reason="low_score", text=text)
        trace.append({"src": "OCR", "step": "read", "text": f"{label}: junk {text[:60]!r} -> unreadable", "ok": False,
                      "ms": ms})
    else:
        trace.append({"src": "OCR", "step": "read", "text": f'{label}: "{text[:120]}"', "ms": ms})
        # A phone notes app adds a date stamp ("December 11, 2026 at 11:51\n371"). One misread digit in it sinks
        # Jev to ~0 on a right code, and Dave would answer the time. The note is what is under it; Jev scores
        # both (the photo shows the stamp too) and the better score counts.
        content = strip_chrome(text)
        if content != text:
            r["screen"] = True
            trace.append({"src": "CODE", "step": "chrome", "text": f"screen date / clock line dropped -> {content[:60]!r}"})
            s_full, s_content, cap = await asyncio.gather(jev(small, text), jev(small, content), caption_p(content))
            score = max(s_full, s_content)
        else:
            score, cap = await asyncio.gather(jev(small, text), caption_p(text))
        text = content
        r["text"] = text
        t3 = time.perf_counter()
        r["jev_s"] = round(t3 - t2, 3)
        r["score"] = round(score, 4)
        r["plausible"] = plausible_text(text)
        # plausible text needs only JEV_CONFIRM; anything else JEV_THRESHOLD (thr = debug override of it)
        r["ok"] = (r["plausible"] and score >= min(JEV_CONFIRM, thr)) or score >= thr
        # a lone "OPEN" is usually a note whose number was lost: asked back, not taken
        if not r["ok"] and r["plausible"] and game_words(text) and not LONE_OPEN_RE.fullmatch(text):
            # an unsure reading made of words this game knows (names, rooms, the code) is taken without
            # "Did that say...?", so a name like Kemi is not asked back every time.
            r["ok"] = True
            trace.append({"src": "CODE", "step": "lexicon", "text": f"game words {game_words(text)} -> accepted",
                          "ok": True})
        r["reason"] = "ok" if r["ok"] else "low_score"
        if cap >= CAPTION_MIN and score < thr:
            r.update(ok=False, reason="refusal", text="")
            trace.append({"src": "V4.7", "step": "caption", "text": f"{text[:60]!r} reads like a caption of the photo "
                          f"(p {cap:.2f}, jev {score:.2f}) -> not writing", "ok": False})
            return r
        bar = min(JEV_CONFIRM, thr) if r["plausible"] else thr
        trace.append({"src": "JEV", "step": "check", "text": f"{score:.2f} {'>=' if r['ok'] else '<'} {bar:.2f} "
                      f"{'(plausible text) ' if r['plausible'] else ''}{'OK' if r['ok'] else 'REJECT'}",
                      "ok": r["ok"], "ms": round((t3 - t2) * 1000)})
    return r


WEAK_RESCUE_SCORE = float(os.environ.get("WEAK_RESCUE_SCORE", "0.45"))
SECOND_READ_MARGIN = 0.5  # s left for the response before server.py's NOTE_DEADLINE


async def read_note_v5(img: Image.Image, box=None, camera: str | None = None, look: str = "color",
                       degrade_level: float | None = None, force_reject: bool = False,
                       threshold: float | None = None) -> dict:
    """The /api/note result (ARCHITECTURE.md). Never raises.
    Paper/text crop first; when that reading is rejected, the hold-it-here box is read once more (CALIBRATION.md:
    the crop can cut faint handwriting) and the better of the two is kept."""
    t0 = time.perf_counter()
    level = DEFAULT_DEGRADE if degrade_level is None else max(0.0, min(1.0, float(degrade_level)))
    level = min(1.0, level + LOOK_EXTRA.get(look, 0.0))
    # The CCTV degrade makes real handwriting unreadable, so it is capped (default 0 = off; MAX_DEGRADE=1 allows the
    # full degrade).
    level = min(level, MAX_DEGRADE)
    thr = JEV_THRESHOLD if threshold is None else float(threshold)
    trace = []
    W, H = img.size
    res = {"ok": False, "text": "", "raw_text": "", "score": 0.0, "threshold": thr, "reason": "error",
           "crop": None, "paper_frac": 0.0, "crop_image": None,
           "timings": {"crop": 0.0, "ocr": 0.0, "jev": 0.0, "total": 0.0}, "trace": trace}
    if box is None:
        box = dict(papercrop.HOLD_BOX)  # fractions of the frame (layout.js HOLD_BOX); clamp_box scales them
    bx = papercrop.clamp_box(box, W, H)
    try:
        found = papercrop.find_note(img, box)
    except Exception as e:  # noqa: BLE001 - a detector bug must not cost the reading: use the box
        found = {"crop": bx, "method": "box", "paper_frac": 0.0, "text_frac": 0.0, "too_small": False,
                 "distinct": False}
        trace.append({"src": "CODE", "step": "crop", "text": f"detector error {type(e).__name__} -> frame box",
                      "ok": False})
    x0, y0, x1, y1 = found["crop"]
    if found.get("method") != "box" and not found.get("too_small"):
        # A hand over the paper can split it, and a tight crop then cuts "OPEN H7K-4MR" to "OPEN H7K-".
        # Give the crop room on every side (clamped to the frame).
        px, py = int((x1 - x0) * CROP_PAD_X), int((y1 - y0) * CROP_PAD_Y)
        x0, y0, x1, y1 = max(0, x0 - px), max(0, y0 - py), min(W, x1 + px), min(H, y1 + py)
    res["paper_frac"] = found["paper_frac"]
    res["timings"]["crop"] = round(time.perf_counter() - t0, 3)
    crop = img.crop((x0, y0, x1, y1))
    size_txt = (f"paper {found['paper_frac']:.0%} of frame" if found["distinct"]
                else f"writing {found['text_frac']:.1%} of frame")

    def done():
        res["timings"]["total"] = round(time.perf_counter() - t0, 3)
        return res

    if found.get("small_sheet"):
        trace.append({"src": "CODE", "step": "crop", "text": f"paper {found['paper_frac']:.0%} of frame but the writing "
                      f"{found['text_frac']:.0%} -> read it (a screen / glare splits the sheet)"})
    if found["too_small"]:
        res.update(reason="too_small", crop={"x": x0, "y": y0, "w": x1 - x0, "h": y1 - y0}, crop_image=_thumb(crop))
        trace.append({"src": "CODE", "step": "crop", "text": f"{found['method']} {x1 - x0}x{y1 - y0}, {size_txt} "
                      f"-> too small, no OCR", "ok": False})
        return done()
    tries = [(found["method"], (x0, y0, x1, y1))]
    if found["method"] != "box" and (x0, y0, x1, y1) != bx:
        tries.append(("box", bx))
    best = None
    first_cut = None
    screen_seen = False
    for n, (label, (a, b, c, d)) in enumerate(tries):
        if n == 0:
            trace.append({"src": "CODE", "step": "crop", "text": f"{label} {c - a}x{d - b} ({size_txt}) -> "
                          f"{camera or 'camera'} {look} degrade {level:.2f}"})
        else:
            trace.append({"src": "CODE", "step": "crop", "text": f"rejected -> re-read the frame box {c - a}x{d - b}",
                          "ok": False})
        try:
            if n == 0:
                r = await _read_one(img.crop((a, b, c, d)), level, thr, trace, label)
            else:
                # Bound the second read: if it ran into server.py's NOTE_DEADLINE, the wait_for there would throw
                # away the first reading that is already done. This way the first one is always returned.
                left = NOTE_DEADLINE - SECOND_READ_MARGIN - (time.perf_counter() - t0)
                if left <= 0:
                    raise asyncio.TimeoutError
                r = await asyncio.wait_for(_read_one(img.crop((a, b, c, d)), level, thr, trace, label), left)
        except asyncio.TimeoutError if n > 0 else ():   # only the bounded second read; a first read error is below
            trace.append({"src": "CODE", "step": "crop", "text": f"box re-read past the {NOTE_DEADLINE:.0f} s budget "
                          "-> keep the first reading", "ok": False})
            break
        except Exception as e:  # noqa: BLE001
            res["error"] = f"{type(e).__name__}: {str(e)[:120]}"
            trace.append({"src": "OCR", "step": "read", "text": f"FAILED ({res['error']})", "ok": False})
            if best is None:
                res["crop"] = {"x": a, "y": b, "w": c - a, "h": d - b}
                return done()
            break
        res["timings"]["ocr"] = round(res["timings"]["ocr"] + r["ocr_s"], 3)
        res["timings"]["jev"] = round(res["timings"]["jev"] + r["jev_s"], 3)
        r["box"] = (a, b, c, d)
        screen_seen = screen_seen or bool(r.get("screen"))
        if best is None or r["ok"] or (not best["ok"] and r["score"] > best["score"]):
            best = r
        cut = r["ok"] and label != "box" and CUT_RE.search(r["text"] or "")
        if cut and n + 1 < len(tries):
            first_cut = r
            trace.append({"src": "CODE", "step": "crop", "text": "reading ends mid-word -> read the frame box too",
                          "ok": False})
            continue
        if first_cut is not None:   # keep the box read only if it has the cut reading AND more
            fc = _norm(first_cut["text"])
            best = r if (r["ok"] and fc and fc in _norm(r["text"]) and len(_norm(r["text"])) > len(fc)) else first_cut
            break
        if r["ok"] or (time.perf_counter() - t0) > OCR_TIMEOUT:  # no second read past the OCR budget
            break
        # A blurry frame (paper still moving) is blurry in the box too;
        # the client takes a fresh frame instead, so don't spend another OCR call on this one.
        if re.search(r"blurr", str(r.get("raw") or ""), re.I):
            trace.append({"src": "CODE", "step": "crop", "text": "frame blurred (paper moving) -> no box re-read",
                          "ok": False})
            break
    a, b, c, d = best["box"]
    res.update(ok=best["ok"], text=best["text"], raw_text=best["raw"], score=best["score"], reason=best["reason"],
               plausible=bool(best.get("plausible")),
               crop={"x": a, "y": b, "w": c - a, "h": d - b}, crop_image=_thumb(best["small"]))
    if screen_seen:
        res["screen"] = True
    # A small note the crop could not read, "rescued" by a weak whole-box read, is a guess (a 1% sticky note
    # came back "BIKE OI" at 0.31): it is asked back ("Did that say ...?"), not acted on and not turned into
    # too_small, which would throw away right readings (a phone showing 371 read correctly 7 times in a row).
    # A reading that is just a real door number / the panel code is taken.
    small = (found["paper_frac"] < 2.5 * papercrop.MIN_PAPER_FRAC if found.get("distinct")
             else found["text_frac"] < 2.5 * papercrop.MIN_TEXT_FRAC)
    if (res["ok"] and len(tries) > 1 and best["box"] == tries[1][1] and small
            and res["score"] < WEAK_RESCUE_SCORE):
        if real_code_note(res["text"]):
            trace.append({"src": "CODE", "step": "crop", "text": f"small note, weak box re-read ({res['score']:.2f}) "
                          f"but it is a real code -> accepted", "ok": True})
        else:
            res.update(ok=False, reason="low_score", plausible=bool(best.get("plausible")))
            trace.append({"src": "CODE", "step": "crop", "text": f"small note, weak box re-read ({res['score']:.2f} < "
                          f"{WEAK_RESCUE_SCORE}) -> ask it back", "ok": False})
    # a sheet the size gate let through only for its big text block (find_note small_sheet): a failed read there
    # still coaches "closer"
    if not res["ok"] and found.get("small_sheet") and not (res["reason"] == "low_score" and res.get("plausible")):
        res["reason"] = "too_small"
    if res["text"] and best.get("small") is not None and res["reason"] in ("ok", "low_score"):
        alt = await note_alt(best["small"], res["text"], trace, NOTE_DEADLINE - (time.perf_counter() - t0))
        if alt:
            res["alt"] = {k: alt[k] for k in ("code", "score", "kind", "seen")}
            res["timings"]["alt"] = round(alt["ms"] / 1000, 3)
    if force_reject and res["ok"]:
        res.update({"ok": False, "reason": "low_score"})
        trace.append({"src": "CODE", "step": "debug", "text": "F9: reading rejected on purpose", "ok": False})
    return done()


def _thumb(img: Image.Image, side: int = 320) -> str:
    im = img.copy()
    im.thumbnail((side, side), Image.LANCZOS)
    return encode_image(im, "JPEG", 70)


# ---------------------------------------------------------------------------
# Gestures (V4.7 1B): gesture_v7 names any sign; gesture_v5 (GESTURE_V5=1) reads thumbs only
# ---------------------------------------------------------------------------
# The FULL gesture list matters (measured): restricting it to thumb labels made the model call a thumbs up
# "sideways". One request per frame, majority of 3 (CALIBRATION.md: 77/84 per-frame vs 69/84 burst).
GESTURES = ["none", "thumbs_up", "thumbs_down", "thumb_sideways", "nodding_yes", "shaking_head_no",
            "waving", "pointing_left", "pointing_right", "holding_up_fingers", "covering_face", "shrugging"]
GESTURE_SCHEMA = {"type": "object", "properties": {
    "description": {"type": "string", "maxLength": 240},
    "gesture": {"enum": GESTURES},
    "fingers": {"type": "integer", "minimum": 0, "maximum": 10}},
    "required": ["description", "gesture", "fingers"]}
GESTURE_FRAME_SIDE = 640
GESTURE_PROMPT = ("This is a webcam frame. Describe what the person's hands do, then name the gesture. "
                  "If they hold up fingers, count the raised fingers on all hands; otherwise fingers = 0.")
V5_THUMB = {"thumbs_up": "thumbs_up", "thumbs_down": "thumbs_down", "thumb_sideways": "sideways",
            "pointing_left": "sideways", "pointing_right": "sideways"}


def map_thumb(label: str) -> str:
    return V5_THUMB.get(label, "none")


def vote_thumbs(votes: list[str]) -> str:
    """2 of 3 must agree (and not be none), else none. Pure."""
    c = Counter(v for v in votes if v != "none")
    if not c:
        return "none"
    g, n = c.most_common(1)[0]
    return g if n >= 2 else "none"


async def _gesture_frame_call(img: Image.Image) -> tuple[str, str]:
    im = img.copy()
    im.thumbnail((GESTURE_FRAME_SIDE, GESTURE_FRAME_SIDE), Image.LANCZOS)
    body = {"temperature": 0, "max_tokens": 220,
            "response_format": {"type": "json_schema", "json_schema": {"schema": GESTURE_SCHEMA}},
            "messages": [{"role": "user", "content": [
                {"type": "image_url", "image_url": {"url": encode_image(im, "JPEG", 85)}},
                {"type": "text", "text": GESTURE_PROMPT}]}]}
    try:
        j = await _post(f"{AGENT_BASE}/v1/chat/completions", body, GESTURE_TIMEOUT, tries=1)
        out = json.loads(j["choices"][0]["message"]["content"])
        return str(out.get("gesture", "none")), ""
    except Exception as e:  # noqa: BLE001 - one bad frame counts as none, it does not sink the vote
        return "none", f"{type(e).__name__}"


# gesture_v7: the 1B describes whatever the hands do, in its own words; code turns that into a sign name and
# what it most likely MEANS to someone watching. Code only acts on the meaning; the name goes into Dave's reply
# ("Was that a peace sign?").
MEANINGS = ["yes", "no", "unsure", "hello", "thanks", "stop", "insult", "pointing", "counting", "other", "none"]
# The fixed gesture list carries the thumbs (measured: the full list keeps a thumbs up from reading "sideways");
# the free sign name covers everything else. Code decides the meaning, never the 1B.
GESTURE_MEANING = {"thumbs_up": "yes", "thumbs_down": "no", "thumb_sideways": "unsure", "waving": "hello",
                   # a wave is motion; from still frames the 1B calls it "pointing" or raised fingers, so
                   # pointing means hello here, not a sideways thumb
                   "pointing_left": "hello", "pointing_right": "hello", "holding_up_fingers": "counting",
                   "shrugging": "unsure"}
# Matched case-insensitively: SIGN_WORDS names a sign "OK sign" (capitals), which a case-sensitive \bok\b would
# miss, and an OK sign would never mean yes.
SIGN_MEANING = [(re.compile(rx, re.I), m) for rx, m in [
    (r"middle finger|the finger|flip", "insult"), (r"\bok\b|okay", "yes"), (r"wave|waving|hello|\bhi\b", "hello"),
    (r"thank|prayer|praying|namaste|heart", "thanks"), (r"stop|open palm|palm out|halt", "stop"),
    (r"point", "pointing"), (r"thumbs? ?up", "yes"), (r"thumbs? ?down", "no"),
    (r"sideways|so-so|so so|maybe|unsure", "unsure")]]
ANSWER_OF = {"yes": "thumbs_up", "no": "thumbs_down", "unsure": "sideways"}


def sign_meaning(gesture: str, sign: str) -> str:
    if gesture in ("thumbs_up", "thumbs_down", "thumb_sideways"):
        return GESTURE_MEANING[gesture]          # the measured thumbs path wins
    for rx, m in SIGN_MEANING:
        if sign and rx.search(sign):
            return m
    # A sign the 1B named in its description (peace sign, crossed fingers) is not overruled by a loose label, so a
    # peace sign labelled pointing_left does not become hello and get renamed "wave". Raised fingers still count.
    if gesture in GESTURE_MEANING and (not sign or gesture == "holding_up_fingers"):
        return GESTURE_MEANING[gesture]
    return "other" if sign else "none"


SIGN_WORDS = [(re.compile(rx, re.I), name) for rx, name in [
    (r"middle finger|giving the finger|flipping", "middle finger"),
    (r"\bok(ay)? (sign|gesture)|circle with (the|their) (thumb|index)", "OK sign"),
    (r"peace sign|\bv sign|victory", "peace sign"), (r"\bwav(e|es|ing)\b", "wave"),
    (r"crossed fingers|fingers crossed", "crossed fingers"),
    (r"\bheart\b", "heart hands"),
    (r"prayer|praying|palms together", "prayer hands"),
    (r"open palm|palm (facing|toward|towards) the camera|stop sign", "open palm"), (r"\bpoint(s|ing)\b", "pointing")]]


async def _sign_frame_call(img: Image.Image) -> tuple[dict, str]:
    """The measured gesture call (as _gesture_frame_call), keeping its free description for the sign name."""
    im = img.copy()
    im.thumbnail((GESTURE_FRAME_SIDE, GESTURE_FRAME_SIDE), Image.LANCZOS)
    body = {"temperature": 0, "max_tokens": 220,
            "response_format": {"type": "json_schema", "json_schema": {"schema": GESTURE_SCHEMA}},
            "messages": [{"role": "user", "content": [
                {"type": "image_url", "image_url": {"url": encode_image(im, "JPEG", 85)}},
                {"type": "text", "text": GESTURE_PROMPT}]}]}
    try:
        j = await _post(f"{AGENT_BASE}/v1/chat/completions", body, GESTURE_TIMEOUT, tries=1)
        out = json.loads(j["choices"][0]["message"]["content"])
        g = str(out.get("gesture") or "none")
        desc = str(out.get("description") or "").lower()
        sign = next((name for rx, name in SIGN_WORDS if rx.search(desc)), "")
        if g in ("thumbs_up", "thumbs_down", "thumb_sideways", "waving", "holding_up_fingers"):
            sign = g.replace("_", " ").replace("holding up fingers", "raised fingers") \
                if not sign or g.startswith("thumb") else sign
        meaning = sign_meaning(g, sign)
        if meaning == "counting" and int(out.get("fingers") or 0) >= 4:
            meaning, sign = "hello", "wave"         # an open hand held up = a wave / hi
        if meaning == "hello" and g.startswith("pointing"):
            sign = "wave"
        return {"meaning": meaning, "sign": sign, "gesture": g, "fingers": int(out.get("fingers") or 0),
                "desc": desc[:120]}, ""
    except Exception as e:  # noqa: BLE001 - one bad frame counts as none, it does not sink the vote
        return {"meaning": "none", "sign": "", "gesture": "none", "fingers": 0, "desc": ""}, f"{type(e).__name__}"


def vote_sign(outs: list[dict]) -> dict:
    """2 of 3 frames must agree on the meaning (none excluded). Pure."""
    c = Counter(o["meaning"] for o in outs if o["meaning"] != "none")
    if not c:
        return {"meaning": "none", "sign": "", "fingers": 0}
    m, n = c.most_common(1)[0]
    if n < 2:
        return {"meaning": "none", "sign": "", "fingers": 0}
    agree = [o for o in outs if o["meaning"] == m]
    sign = Counter(o["sign"] for o in agree if o["sign"]).most_common(1)
    fingers = Counter(o["fingers"] for o in agree).most_common(1)[0][0]
    return {"meaning": m, "sign": sign[0][0] if sign else "", "fingers": fingers}


async def gesture_v7(frames: list[Image.Image]) -> dict:
    t0 = time.perf_counter()
    outs = await asyncio.gather(*[_sign_frame_call(f) for f in frames[:3]])
    per = [o[0] for o in outs]
    v = vote_sign(per)
    ms = round((time.perf_counter() - t0) * 1000)
    errs = [o[1] for o in outs if o[1]]
    g = ANSWER_OF.get(v["meaning"], "none")
    res = {"gesture": g, "meaning": v["meaning"], "sign": v["sign"], "fingers": v["fingers"],
           "votes": [o["meaning"] for o in per], "raw": [o["gesture"] + "/" + (o["sign"] or "-") for o in per], "ms": ms,
           "trace": [{"src": "V4.7", "step": "gesture",
                      "text": ", ".join((o["sign"] or "-") + "=" + o["meaning"] for o in per) + " -> " + v["meaning"]
                              + (" (" + v["sign"] + ")" if v["sign"] else ""), "ms": ms,
                      "ok": v["meaning"] != "none"}]}
    if errs:
        res["error"] = f"{len(errs)} frame(s) failed: {', '.join(errs)}"
    return res


async def gesture_v5(frames: list[Image.Image]) -> dict:
    t0 = time.perf_counter()
    outs = await asyncio.gather(*[_gesture_frame_call(f) for f in frames[:3]])
    raw = [o[0] for o in outs]
    votes = [map_thumb(g) for g in raw]
    g = vote_thumbs(votes)
    ms = round((time.perf_counter() - t0) * 1000)
    errs = [o[1] for o in outs if o[1]]
    res = {"gesture": g, "votes": votes, "raw": raw, "ms": ms,
           "trace": [{"src": "V4.7", "step": "gesture", "text": f"{', '.join(raw)} -> {g}", "ms": ms,
                      "ok": g != "none"}]}
    if errs:
        res["error"] = f"{len(errs)} frame(s) failed: {', '.join(errs)}"
    return res


# ---------------------------------------------------------------------------
# Health
# ---------------------------------------------------------------------------
async def _up(base: str) -> bool:
    try:
        r = await client().get(f"{base}/health", timeout=2)
        return r.status_code == 200
    except httpx.HTTPError:
        return False


async def health() -> dict:
    ocr_ok, jev_ok, v47_ok = await asyncio.gather(_up(OCR_BASE), _up(JEV_BASE), _up(AGENT_BASE))
    return {"ok": ocr_ok and jev_ok and v47_ok, "ocr": ocr_ok, "jev": jev_ok, "v47": v47_ok, "version": "v7"}


# ---------------------------------------------------------------------------
# In-flight model calls (server.py wraps presence / note / gesture / turn): /api/face is the lowest priority
# and never starts while one of them runs, and gives up between its steps when one arrives.
# ---------------------------------------------------------------------------
_INFLIGHT = 0
_ARRIVALS = 0


class model_call:
    """`with pipeline.model_call():` around a game model request (sync enter/exit: one event loop)."""

    def __enter__(self):
        global _INFLIGHT, _ARRIVALS
        _INFLIGHT += 1
        _ARRIVALS += 1
        return self

    def __exit__(self, *exc):
        global _INFLIGHT
        _INFLIGHT = max(0, _INFLIGHT - 1)
        return False


def busy() -> bool:
    return _INFLIGHT > 0


# ---------------------------------------------------------------------------
# Face (V4.7 1B): is there a face, where (two passes), and a few avatar labels. Numbers and labels only: the
# image is decoded in memory and dropped; nothing is written or logged (the browser crops its own frame).
# Measured on public-domain / synthetic faces: pass 1 at 640 px then pass 2 on a 1.6x square
# crop at 448 px -> mean face IoU 0.45, every in-frame face >= 0.32, no boxes on negatives (the yes/no check).
# ---------------------------------------------------------------------------
FACE_CHECK_SIDE = int(os.environ.get("FACE_CHECK_SIDE", "448"))
FACE_BOX_SIDE = int(os.environ.get("FACE_BOX_SIDE", "640"))
FACE_ZOOM_SIDE = int(os.environ.get("FACE_ZOOM_SIDE", "448"))
FACE_ZOOM = 1.6
FACE_LOOK_SIDE = 448
FACE_YN_PROMPT = "Is there a person's face in this image? Answer yes or no."
FACE_BOX_PROMPT = ("Locate the face of the person. Output its bounding box as <box>x1 y1 x2 y2</box> with coordinates "
                   "normalised to 0-1000.")
_N1000 = 'n ::= "1000" | [1-9] [0-9] [0-9] | [1-9] [0-9] | [0-9]'
FACE_BOX_GRAMMAR = 'root ::= "<box>" n " " n " " n " " n "</box>"\n' + _N1000
YES_NO_GRAMMAR = 'root ::= "yes" | "no"'
FACE_HAIR = ("black", "dark brown", "light brown", "blonde", "red", "grey", "white", "none")
FACE_LENGTH = ("bald", "short", "chin length", "shoulder length", "long")
FACE_TOP = ("black", "white", "grey", "navy", "blue", "red", "green", "yellow", "orange", "brown", "pink", "purple")
_alt = lambda xs: " | ".join(f'"{x}"' for x in xs)  # noqa: E731
FACE_LOOK_GRAMMAR = ('root ::= "{\\"hair\\": \\"" hc "\\", \\"length\\": \\"" hl "\\", \\"glasses\\": " b '
                     '", \\"top\\": \\"" tc "\\"}"\n'
                     f"hc ::= {_alt(FACE_HAIR)}\nhl ::= {_alt(FACE_LENGTH)}\nb ::= \"true\" | \"false\"\n"
                     f"tc ::= {_alt(FACE_TOP)}\n")
FACE_LOOK_PROMPT = ("Describe the person in this webcam frame for a simple game avatar: hair colour, hair length, glasses, "
                    "colour of the top they wear. Answer with JSON.")
FACE_BEARD_PROMPT = "Does the person have a beard? Answer yes or no."
FACE_HAT_PROMPT = "Is the person wearing a hat or cap on their head? Answer yes or no."
HEAD_CUT_Y = 5          # 0-1000: a face box touching the top edge = the head is cut off by the frame
MIN_FACE_SIDE = 15      # 0-1000: smaller boxes are noise


def _face_result(**kw) -> dict:
    r = {"face": False, "box": None, "head_cut": False, "hair": None, "length": None, "glasses": False,
         "beard": False, "hat": False, "ms": 0, "timings": {}}
    r.update(kw)
    return r


def parse_box(raw: str) -> list[int] | None:
    """'<box>x1 y1 x2 y2</box>' (or any 4 numbers) -> [x1, y1, x2, y2] clamped to 0-1000 and ordered; None if empty."""
    v = [int(x) for x in re.findall(r"\d+", raw or "")][:4]
    if len(v) < 4:
        return None
    x1, y1, x2, y2 = (max(0, min(1000, a)) for a in v)
    x1, x2 = min(x1, x2), max(x1, x2)
    y1, y2 = min(y1, y2), max(y1, y2)
    if x2 - x1 < MIN_FACE_SIDE or y2 - y1 < MIN_FACE_SIDE:
        return None
    return [x1, y1, x2, y2]


def parse_look(raw: str) -> dict:
    """The appearance JSON (grammar-forced) -> {hair, length, glasses}; unknown values -> None. Top colour is not
    trusted (the 1B guesses it badly); the browser takes it from the pixels under the face."""
    try:
        j = json.loads(raw)
    except (ValueError, TypeError):
        j = {}
    if not isinstance(j, dict):
        j = {}
    return {"hair": j.get("hair") if j.get("hair") in FACE_HAIR else None,
            "length": j.get("length") if j.get("length") in FACE_LENGTH else None,
            "glasses": j.get("glasses") is True}


def zoom_rect(box: list[int], W: int, H: int, k: float = FACE_ZOOM) -> tuple[int, int, int, int]:
    """Pixel square k x the larger side of a 0-1000 box, centred on it, clipped to the frame."""
    x1, y1, x2, y2 = box[0] * W / 1000, box[1] * H / 1000, box[2] * W / 1000, box[3] * H / 1000
    s = k * max(x2 - x1, y2 - y1)
    cx, cy = (x1 + x2) / 2, (y1 + y2) / 2
    return (int(max(0, cx - s / 2)), int(max(0, cy - s / 2)), int(min(W, cx + s / 2)), int(min(H, cy + s / 2)))


def unzoom_box(b: list[int], rect: tuple[int, int, int, int], W: int, H: int) -> list[int]:
    """A 0-1000 box inside the crop `rect` (pixels) -> 0-1000 of the whole frame."""
    cx0, cy0, cx1, cy1 = rect
    cw, ch = max(1, cx1 - cx0), max(1, cy1 - cy0)
    out = [(cx0 + b[0] * cw / 1000) * 1000 / W, (cy0 + b[1] * ch / 1000) * 1000 / H,
           (cx0 + b[2] * cw / 1000) * 1000 / W, (cy0 + b[3] * ch / 1000) * 1000 / H]
    return [int(round(max(0, min(1000, v)))) for v in out]


async def _ask(img: Image.Image, prompt: str, grammar: str, side: int, max_tokens: int) -> str:
    im = img.copy()
    im.thumbnail((side, side), Image.LANCZOS)
    body = {"temperature": 0, "max_tokens": max_tokens, "grammar": grammar,
            "messages": [{"role": "user", "content": [{"type": "image_url", "image_url": {"url": encode_image(im, "JPEG", 85)}},
                                                      {"type": "text", "text": prompt}]}]}
    j = await _post(f"{AGENT_BASE}/v1/chat/completions", body, V47_TIMEOUT, tries=1)
    return j["choices"][0]["message"]["content"] or ""


_FACE_RUNNING = False


async def face(data_url: str) -> dict:
    """-> {face, box [x1,y1,x2,y2] 0-1000 | None, head_cut, hair, length, glasses, beard, hat, ms, timings,
    skipped?: 'busy' | 'arrived', error?}. Never raises; never returns or keeps an image."""
    global _FACE_RUNNING
    t0 = time.perf_counter()
    ms = lambda: round((time.perf_counter() - t0) * 1000)  # noqa: E731
    if busy() or _FACE_RUNNING:
        return _face_result(skipped="busy")
    _FACE_RUNNING = True
    gen = _ARRIVALS
    tm: dict = {}
    try:
        try:
            img = decode_image(data_url)
        except Exception as e:  # noqa: BLE001
            return _face_result(error=f"bad image: {type(e).__name__}", ms=ms())
        W, H = img.size

        def arrived() -> bool:
            return busy() or _ARRIVALS != gen

        # 1+2: is there a face (448 px) and pass-1 box (640 px), side by side (the 1B server has 4 slots)
        yn, raw1 = await asyncio.gather(_ask(img, FACE_YN_PROMPT, YES_NO_GRAMMAR, FACE_CHECK_SIDE, 3),
                                        _ask(img, FACE_BOX_PROMPT, FACE_BOX_GRAMMAR, FACE_BOX_SIDE, 30))
        tm["check_box"] = ms()
        b1 = parse_box(raw1)
        if yn.strip().lower() != "yes" or b1 is None:
            return _face_result(ms=ms(), timings=tm)
        if arrived():
            return _face_result(skipped="arrived", ms=ms(), timings=tm)
        # 3: pass 2 on a 1.6x square crop (448 px), mapped back; 4: avatar labels on the whole frame
        rect = zoom_rect(b1, W, H)
        crop = img.crop(rect)
        raw2, look, beard, hat = await asyncio.gather(
            _ask(crop, FACE_BOX_PROMPT, FACE_BOX_GRAMMAR, FACE_ZOOM_SIDE, 30),
            _ask(img, FACE_LOOK_PROMPT, FACE_LOOK_GRAMMAR, FACE_LOOK_SIDE, 60),
            _ask(img, FACE_BEARD_PROMPT, YES_NO_GRAMMAR, FACE_LOOK_SIDE, 3),
            _ask(img, FACE_HAT_PROMPT, YES_NO_GRAMMAR, FACE_LOOK_SIDE, 3), return_exceptions=True)
        del crop, img
        tm["zoom_look"] = ms() - tm["check_box"]
        b2 = parse_box(raw2) if isinstance(raw2, str) else None
        box = unzoom_box(b2, rect, W, H) if b2 else b1
        if box[2] - box[0] < MIN_FACE_SIDE or box[3] - box[1] < MIN_FACE_SIDE:
            box = b1
        lk = parse_look(look) if isinstance(look, str) else {"hair": None, "length": None, "glasses": False}
        return _face_result(face=True, box=box, head_cut=box[1] <= HEAD_CUT_Y, **lk,
                            beard=isinstance(beard, str) and beard.strip() == "yes",
                            hat=isinstance(hat, str) and hat.strip() == "yes",
                            pass2=b2 is not None, ms=ms(), timings=tm)
    except Exception as e:  # noqa: BLE001 - a face is decoration: any failure is just "no face this time"
        return _face_result(error=f"{type(e).__name__}: {str(e)[:120]}", ms=ms(), timings=tm)
    finally:
        _FACE_RUNNING = False
