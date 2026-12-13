"""Pure unit tests (no models, no network): the door-number matcher agent6 uses, paper crop, gesture vote, presence
parse, OCR filters, degrade. ~2 s. agent6 turns are tested in test_agent6.py."""
from __future__ import annotations

from PIL import Image

import notegen as N
import papercrop
import pipeline as P
from agent6 import data as D
from agent6 import v7 as V7


def codes(note):
    return [(h["code"], h["door"]) for h in V7.door_codes(note)]


# ------------------------------------------------------------------------------------------------ door numbers
def test_every_door_code_is_unique_and_far_apart():
    cs = list(D.PLATE)
    assert len(cs) == 11 and all(len(c) == 3 and c.isdigit() for c in cs)
    for i, a in enumerate(cs):
        for b in cs[i + 1:]:
            assert sum(x != y for x, y in zip(a, b)) >= 2 and sorted(a) != sorted(b), (a, b)
    assert D.PLATE["734"] == "D-207" and D.PLATE_OF["D-106"] == "826"
    assert "D-208" not in D.DESK_OPENABLE and "D-106" not in D.DESK_OPENABLE and "D-207" in D.DESK_OPENABLE


def test_door_code_exact_and_phrasing():
    for n in ("OPEN 734", "734", "door 734 please", "open door no. 734!", "#734", "OPEN734", "7 3 4", "7-3-4",
              "seven three four"):
        assert codes(n) == [("734", "D-207")], n
        assert V7.code_only_note(n, V7.door_codes(n)), n
    assert not V7.code_only_note("open 734 it's the one with the mop", V7.door_codes("open 734 it's the one with the mop"))


def test_door_code_ocr_slips():
    assert codes("4l8") == [("418", "D-201")] and codes("S89") == [("589", "D-208")]
    assert codes("B26") == [("826", "D-106")] and codes("9O5") == [("905", "D-203")]
    assert codes("l58") == [("158", "D-206")] and codes("open door 4I8") == [("418", "D-201")]


def test_door_code_never_one_digit_off():
    assert codes("735") == [("735", None)] and codes("419") == [("419", None)]


def test_not_door_codes():
    for n in ("999", "call 911", "0917", "badge 2231", "reset 7", "23:52", "H7K-4MR", "KR-4X", "120 minutes",
              "camera 418", "bay 15", "the 50s", "7.34", "\u00a3100", "one two three four", "reset 4 7 2"):
        assert codes(n) == [], n
    assert codes("badge 0917 open 734") == [("734", "D-207")]


def test_door_code_times_are_not_door_numbers():
    # Dave's key-trail log reads "Opened at nine-oh-five": repeating the time back must not open D-203
    for n in ("she opened it at nine oh five", "so maria took the key at nine oh five", "at nine-oh-five",
              "the log says nine oh five", "what happened at nine oh five?", "the log said 905 so she was there at 905",
              "at 905", "905 last night", "around 734"):
        assert [c for c in codes(n) if c[1]] == [], n
    assert codes("pls open nine oh five") == [("905", "D-203")]
    assert codes("im at 734 open it") == [("734", "D-207")], "a note that asks to open: 'at' is a place"
    assert D.time_words("21:05") == "five past nine" and not V7.door_codes(D.time_words("21:05"))


def test_door_numbers_are_not_circuits():
    assert V7.strip_door_codes("now door six four two please").split() == ["now", "door", "please"]
    assert V7.strip_door_codes("circuit seven, door four one eight").split() == ["circuit", "seven,", "door"]
    assert V7.strip_door_codes("circuit 7 and door 263") == "circuit 7 and door  "
    assert V7.strip_door_codes("reset 7") == "reset 7"


# ------------------------------------------------------------------------------------------------ paper crop
def test_papercrop_scene_finds_writing():
    img = N.make_scene("open the green door", "big", seed=1, bg="warm", paper_frac=0.3)
    f = papercrop.find_note(img, N.hold_box_px())
    x0, y0, x1, y1 = f["crop"]
    assert not f["too_small"] and f["method"] in ("text", "paper")
    assert (x1 - x0) * (y1 - y0) < 0.5 * 0.6 * 1280 * 0.72 * 720  # tighter than the box


def test_papercrop_far_is_too_small_and_box_fallback():
    # thin pen on a small sheet against a white wall: the writing is under MIN_TEXT_FRAC of the frame
    img = N.make_scene("open the green door", "pen", seed=5, bg="white", paper_frac=0.06)
    assert papercrop.find_note(img, N.hold_box_px())["too_small"]
    # a distinct sheet under MIN_PAPER_FRAC (5%) of the frame
    img = N.make_scene("open the green door", "medium", seed=5, bg="dark", paper_frac=0.015)
    assert papercrop.find_note(img, N.hold_box_px())["too_small"]
    blank = Image.new("RGB", (1280, 720), (120, 110, 100))
    f = papercrop.find_note(blank, N.hold_box_px())
    assert f["method"] == "box" or f["too_small"]


def test_clamp_box():
    assert papercrop.clamp_box({"x": -10, "y": -10, "w": 5000, "h": 5000}, 640, 480) == (0, 0, 640, 480)


# ------------------------------------------------------------------------------------------------ gesture / presence
def test_vote_thumbs():
    assert P.vote_thumbs(["thumbs_up", "thumbs_up", "none"]) == "thumbs_up"
    assert P.vote_thumbs(["thumbs_up", "thumbs_down", "none"]) == "none"
    assert P.vote_thumbs(["none"] * 3) == "none"
    assert P.map_thumb("pointing_left") == "sideways" and P.map_thumb("waving") == "none"


def test_parse_presence():
    assert P.parse_presence('{"label": "note"}') == "note"
    assert P.parse_presence('junk "label": "gesture" junk') == "gesture"
    assert P.parse_presence("nope") == "nothing" and P.parse_presence('{"label": "cat"}') == "nothing"


# ------------------------------------------------------------------------------------------------ OCR filters
def test_refusal_detection():
    for t in ("[Non-Text]", "The image is too blurry to recognize any text content.", "No text", "无", "blank page"):
        assert P.is_refusal(t), t
    for t in ("KR-4X", "open the garage door", "too dark", "it's too dark down here", "-"):
        assert not P.is_refusal(t), t


def test_clean_ocr_latex_and_junk():
    assert P.clean_ocr_text("go \\(x\\) back") == "go x back"
    assert P.clean_ocr_text("\\[ KR-4X \\]") == "KR-4X"
    assert P._junk(P.clean_ocr_text("\\( \\frac{1}{2} \\)"))
    assert not P._junk("KR-4X") and not P._junk("go back")


def test_degrade_sizes_and_determinism():
    img = Image.new("RGB", (768, 432), "white")
    assert max(P.degrade(img, 0.0).size) == 768
    assert max(P.degrade(img, 0.8).size) == 448
    assert P.degrade(img, 0.5).tobytes() == P.degrade(img, 0.5).tobytes()


# --------------------------------------------------------------------------------------- handwriting and phones
def test_door_code_handwriting_slips_fold_only_to_real_plates():
    # a handwritten "OPEN 905" reads as "g05": it folds to 905 and never gets the panel line
    for n, want in (("g05", "905"), ("OPEN g05", "905"), ("q05", "905"), ("gO5", "905"), ("z63", "263"),
                    ("T34", "734"), ("lS8", "158"), ("37i", "371"), ("6A2", "642"), ("open\ng05", "905")):
        assert [c for c, d in codes(n) if d] == [want], n
        assert V7.code_only_note(n, V7.door_codes(n)), n
    for n in ("G05", "x7q", "big", "at g05", "q05 minutes", "B2", "the 50s", "zzz"):
        assert [c for c in codes(n) if c[1]] == [], n


def test_short_code_shaped_tokens_are_not_panel_attempts():
    assert V7.shaped_tokens("g05") == ["G05"] and V7.shaped_tokens("g05", as_written=True) == ["g05"]
    assert V7.code_shaped("x7q") and not V7.code_shaped("x7q", 5)
    assert V7.code_shaped("KR-4XB", 5) and V7.code_shaped("H7K-4MB", 5)


def test_phone_date_stamp_is_not_the_note():
    for raw, want in (("December 11, 2026 at 11:51\n371", "371"), ("December 11, 2020 at 11:51\n27", "27"),
                      ("17:02:10\nDecember 11, 2026 at 11:51\n371", "371"), ("11:52\nOPEN 905", "OPEN 905"),
                      ("December 11, 2026 at 11:51 371", "371"), ("Tuesday 5 May\nKEMI", "KEMI"),
                      ("11/12/2026 11:51\nopen 158", "open 158")):
        assert V7.strip_chrome(raw) == want, raw
    for raw in ("11 2026 at 11:61", "11:52", "OPEN 905", "at 11:51 open 905", "meet me at 11:51", "KEMI\n2231"):
        assert V7.strip_chrome(raw) == raw, raw
    assert P.strip_chrome("December 11, 2026 at 11:51\n371") == "371"


def test_bare_open_and_real_code_notes():
    for n in ("OPEN", "open it please", "unlock", "Open the door"):
        assert V7.bare_open(n), n
    for n in ("open 905", "open the lift", "open the gate", "hello"):
        assert not V7.bare_open(n), n
    for n in ("371", "open 371", "905 now", "H7K-4MR", "OPEN H7K 4MR", "g05"):
        assert V7.real_code_note(n), n
    for n in ("BIKE OI", "372", "december 371", "KEMI", "open the 371 door its the green one"):
        assert not V7.real_code_note(n), n


def test_drop_lines_keeps_a_handwritten_one_beside_digits():
    # a single-stroke "1" in "158" must not look like a door-frame bar to drop_lines (it would read as "58")
    w, h = 200, 100
    ink = [0] * (w * h)

    def box(x0, y0, x1, y1):
        for y in range(y0, y1):
            for x in range(x0, x1):
                ink[y * w + x] = 1
    box(40, 20, 44, 60)                       # "1": 4 x 40, a tall thin stroke
    box(55, 22, 80, 60), box(90, 22, 115, 60)  # "5", "8": blobs of the same height beside it
    box(180, 2, 183, 98)                      # a frame bar on its own
    out = papercrop.drop_lines(ink, w, h)
    assert out[40 * w + 42] == 1, "the 1 is kept"
    assert out[50 * w + 181] == 0, "the lone bar is dropped"


def test_small_sheet_with_big_writing_is_read():
    # a phone's lit area is a 2% "sheet" while the writing on it is 12% of the frame: it must still reach the OCR
    from PIL import ImageDraw
    img = Image.new("RGB", (1280, 720), (30, 30, 35))
    d = ImageDraw.Draw(img)
    d.rectangle((380, 150, 900, 660), fill=(235, 200, 40))   # a saturated screen: not paper
    d.rectangle((560, 300, 720, 560), fill=(250, 250, 250))  # a small white patch behind the middle digit
    d.text((440, 280), "371", fill=(5, 5, 5), font=N._font("NotoSans-Bold.ttf", 200))
    f = papercrop.find_note(img, N.hold_box_px())
    assert f["distinct"] and f["paper_frac"] < papercrop.MIN_PAPER_FRAC
    assert not f["too_small"] and f["small_sheet"], f


def _fake_read(monkeypatch, reads, jevs, found):
    """read_note_v5 with the models faked: reads = OCR answers per call, jevs = {text: score}, found = find_note."""
    import asyncio
    it = iter(reads)

    async def ocr_raw(img):
        return next(it)

    async def jev(img, text):
        return jevs.get(text, 0.0)

    async def caption_p(text):
        return 0.0

    async def note_alt(*a, **k):
        return None
    monkeypatch.setattr(P, "ocr_raw", ocr_raw)
    monkeypatch.setattr(P, "jev", jev)
    monkeypatch.setattr(P, "caption_p", caption_p)
    monkeypatch.setattr(P, "note_alt", note_alt)
    monkeypatch.setattr(papercrop, "find_note", lambda img, box: dict(found))
    return asyncio.run(P.read_note_v5(Image.new("RGB", (1280, 720), (128, 128, 128))))


SMALL_PHONE = {"crop": (500, 300, 700, 500), "method": "text", "paper_frac": 0.069, "text_frac": 0.03,
               "too_small": False, "distinct": True, "small_sheet": False}


def test_weak_box_rescue_of_a_real_code_is_taken(monkeypatch):
    # the crop reads the phone ("手机"), the box reads "371" at Jev 0.08: taken, not too_small ("closer")
    r = _fake_read(monkeypatch, ["手机", "371"], {"371": 0.08}, SMALL_PHONE)
    assert r["ok"] and r["text"] == "371", r
    r = _fake_read(monkeypatch, ["手机", "BIKE OI"], {"BIKE OI": 0.31}, SMALL_PHONE)
    assert not r["ok"] and r["reason"] == "low_score" and r["plausible"], r   # a guess is asked back, not "closer"


def test_phone_date_stamp_dropped_and_scored_on_the_note(monkeypatch):
    # a misread year (2020) sinks Jev to 0.0018 on a right "371"
    raw = "December 11, 2020 at 11:51\n371"
    r = _fake_read(monkeypatch, [raw], {raw: 0.0018, "371": 0.05}, dict(SMALL_PHONE, paper_frac=0.2))
    assert r["ok"] and r["text"] == "371" and r.get("screen"), r


def test_lone_open_is_asked_back_not_taken_on_the_lexicon(monkeypatch):
    # "OPEN" alone (the 905 line lost) at Jev 0.0169 must not be taken as a game word
    r = _fake_read(monkeypatch, ["OPEN"], {"OPEN": 0.0169}, dict(SMALL_PHONE, paper_frac=0.3))
    assert not r["ok"] and r["reason"] == "low_score", r
    r = _fake_read(monkeypatch, ["KEMI"], {"KEMI": 0.0169}, dict(SMALL_PHONE, paper_frac=0.3))
    assert r["ok"], r


def test_small_sheet_failed_read_still_says_closer(monkeypatch):
    f = dict(SMALL_PHONE, paper_frac=0.024, text_frac=0.117, small_sheet=True)
    r = _fake_read(monkeypatch, ["", ""], {}, f)
    assert not r["ok"] and r["reason"] == "too_small", r
    r = _fake_read(monkeypatch, ["2231"], {"2231": 0.2}, f)
    assert r["ok"] and r["text"] == "2231", r
