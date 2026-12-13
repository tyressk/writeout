"""Presence detection feasibility: can MiniCPM-V 4.7 1B tell, from ONE webcam frame,
whether the player is showing nothing / a note / a hand gesture?

Also: (ocr) does MiniCPM-OCR read a note from a full frame (no frame guide) as well as from a crop?
      (trigger) a cheap pixel heuristic, simulated here, that would decide WHEN to call the model.

Usage (any machine that reaches the servers: only HTTP calls + tiny PIL ops):
  .venv/bin/python tests/agent_feasibility/presence/presence_eval.py build          # write frames/ for inspection
  .venv/bin/python tests/agent_feasibility/presence/presence_eval.py run [V1 V2 ...] [--conds hi,lo]
  .venv/bin/python tests/agent_feasibility/presence/presence_eval.py report
  .venv/bin/python tests/agent_feasibility/presence/presence_eval.py ocr
  .venv/bin/python tests/agent_feasibility/presence/presence_eval.py trigger
Requests are strictly sequential, temperature 0.
"""
import base64, difflib, io, json, re, statistics, sys, time
from collections import Counter, defaultdict
from pathlib import Path

import httpx
from PIL import Image, ImageEnhance, ImageOps

HERE = Path(__file__).parent
TESTS = HERE.parent.parent
FRAMES = HERE / "frames"
RESULTS = HERE / "results"
MODEL_URL = "http://127.0.0.1:18470/v1/chat/completions"
OCR_URL = "http://127.0.0.1:18490/v1/chat/completions"
LABELS = ["nothing", "note", "gesture"]

# ---------------------------------------------------------------- dataset
NOTE_BOX = {  # note bounding boxes in the 1920x1080 photos (by eye, from tests/crop_test.py + contact sheet)
    "crossout": (660, 570, 1290, 1020), "indirect": (560, 720, 1300, 1080),
    "scribble": (600, 668, 1340, 1080), "simple": (628, 648, 1300, 1080)}
OCR_TRUTH = {
    "crossout": "take the left path",  # "right" is crossed out; reading it too is tolerated in the score below
    "indirect": "don't trust the door with the flickering light, take the second one",
    "scribble": "give him the money", "simple": "go back"}


def dark(im, f=0.45):
    return ImageEnhance.Brightness(im).enhance(f)


def build_frames():
    """Return [(id, label, kind, PIL.Image)]. kind tags the augmentation, for per-kind error analysis."""
    out = []
    P = lambda n: Image.open(TESTS / "photos" / f"{n}.jpg").convert("RGB")
    G = lambda g, i: Image.open(TESTS / "gestures" / g / f"f{i}.jpg").convert("RGB")
    # NOTE: 4 photos x 5 framings
    for n in NOTE_BOX:
        im = P(n)
        out += [(f"note_{n}_full", "note", "full", im),
                (f"note_{n}_mid", "note", "crop16x9", im.crop((400, 450, 1520, 1080))),
                (f"note_{n}_tight", "note", "tight", im.crop((520, 520, 1420, 1080))),
                (f"note_{n}_shift", "note", "shift", im.crop((0, 300, 1386, 1080))),
                (f"note_{n}_dark", "note", "dark", dark(im))]
    # GESTURE: 4 gestures x (3 full + dark + centre crop + mirrored)
    for g in ["thumbsup", "sideways", "fingers3", "fingers10"]:
        out += [(f"gest_{g}_f{i}", "gesture", "full", G(g, i)) for i in (1, 3, 5)]
        out += [(f"gest_{g}_dark", "gesture", "dark", dark(G(g, 2))),
                (f"gest_{g}_crop", "gesture", "crop16x9", G(g, 4).crop((160, 90, 1120, 630))),
                (f"gest_{g}_mirror", "gesture", "mirror", ImageOps.mirror(G(g, 6)))]
    # NOTHING: faces with no hand sign, head/wall crops of the note photos, hand-free crops of gesture frames
    for g in ("nod", "shake"):
        out += [(f"none_{g}_f{i}", "nothing", "face", G(g, i)) for i in (1, 3, 5)]
        out.append((f"none_{g}_dark", "nothing", "dark", dark(G(g, 2))))
    for n in NOTE_BOX:
        out.append((f"none_{n}_head", "nothing", "head_crop", P(n).crop((480, 0, 1440, 540))))
    for n in ("crossout", "simple"):
        out.append((f"none_{n}_wall", "nothing", "empty_wall", P(n).crop((1200, 0, 1920, 405))))
    out += [("none_fingers3_nohand", "nothing", "face_crop", G("fingers3", 1).crop((680, 0, 1280, 338))),
            ("none_thumbsup_nohand", "nothing", "face_crop", G("thumbsup", 1).crop((720, 0, 1280, 315))),
            ("none_fingers10_nohand", "nothing", "face_crop", G("fingers10", 1).crop((300, 0, 976, 380))),
            ("none_sideways_shirt", "nothing", "shirt_text", G("sideways", 1).crop((760, 420, 1280, 712)))]
    return out


def encode(im, cond):
    """hi = what a 720p webcam gives (max side 1280, q85); lo = realistic degraded (640px, JPEG q60)."""
    im = im.copy()
    side, q = {"hi": (1280, 85), "lo": (640, 60)}[cond]
    im.thumbnail((side, side))
    buf = io.BytesIO(); im.save(buf, "JPEG", quality=q)
    return buf.getvalue()


def img_part(jpeg):
    return {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + base64.b64encode(jpeg).decode()}}

# ---------------------------------------------------------------- prompt variants
DEFS = ("Categories:\n"
        "- note: a sheet of paper, card or notebook with writing on it is held up\n"
        "- gesture: a hand makes a sign at the camera (thumb up, thumb down, thumb sideways, or raised fingers) and there is no paper\n"
        "- nothing: no paper and no hand sign (only a face, a body, a room, or hands that are not making a sign)")
DEFS_W = ("Categories:\n"
          "- note: a sheet of paper, card or notebook with writing on it is held up\n"
          "- gesture: a hand makes a sign at the camera (thumb up, thumb down, thumb sideways, raised fingers, a wave, "
          "an OK sign, a peace sign, a middle finger, an open palm) and there is no paper\n"
          "- nothing: no paper and no hand sign (only a face, a body, a room, or hands that are not making a sign)")
FINE = ["nothing", "note", "thumbs_up", "thumbs_down", "thumb_sideways",
        "fingers_1", "fingers_2", "fingers_3", "fingers_4", "fingers_5", "other_hand"]

VARIANTS = {
    # label only: cheapest possible answer
    "V1": dict(
        prompt="This is one frame from a webcam. Is the person holding something up toward the camera?\n" + DEFS +
               "\nAnswer with JSON.",
        schema={"type": "object", "properties": {"label": {"enum": LABELS}}, "required": ["label"]},
        max_tokens=20, derive=lambda o: o["label"]),
    # V1 with a hand-written GBNF grammar (no whitespace freedom, so no tab padding)
    "V1g": dict(
        prompt="This is one frame from a webcam. Is the person holding something up toward the camera?\n" + DEFS +
               "\nAnswer with JSON.",
        grammar='root ::= "{\\"label\\": \\"" ("nothing" | "note" | "gesture") "\\"}"',
        max_tokens=20, derive=lambda o: o["label"]),
    # V1g with any hand sign counted as a gesture (open-ended gestures)
    "V1w": dict(
        prompt="This is one frame from a webcam. Is the person holding something up toward the camera?\n" + DEFS_W +
               "\nAnswer with JSON.",
        grammar='root ::= "{\\"label\\": \\"" ("nothing" | "note" | "gesture") "\\"}"',
        max_tokens=20, derive=lambda o: o["label"]),
    # V1w + tablets / phone screens count as notes
    "V1t": dict(
        prompt="This is one frame from a webcam. Is the person holding something up toward the camera?\n" +
               DEFS_W.replace("a sheet of paper, card or notebook with writing", "a sheet of paper, card, notebook, tablet or phone screen with writing") +
               "\nAnswer with JSON.",
        grammar='root ::= "{\\"label\\": \\"" ("nothing" | "note" | "gesture") "\\"}"',
        max_tokens=20, derive=lambda o: o["label"]),
    # reasoning first: one short sentence, then label
    "V2": dict(
        prompt="This is one frame from a webcam. First, in one short sentence, say what the person is holding up "
               "toward the camera, if anything. Then choose the label.\n" + DEFS + "\nAnswer with JSON.",
        schema={"type": "object", "properties": {"seen": {"type": "string", "maxLength": 160},
                                                 "label": {"enum": LABELS}}, "required": ["seen", "label"]},
        max_tokens=90, derive=lambda o: o["label"]),
    # checklist: short description + two booleans; the GAME derives the label (paper wins over hand)
    "V3": dict(
        prompt="This is one frame from a webcam. Describe in a few words what the person is holding up toward "
               "the camera (or 'nothing'). Then answer two questions:\n"
               "paper_with_writing: is a sheet of paper, card or notebook with writing on it visible?\n"
               "hand_sign: is a hand making a sign at the camera (thumb up/down/sideways or raised fingers)?\n"
               "Answer with JSON.",
        schema={"type": "object", "properties": {"holding_up": {"type": "string", "maxLength": 100},
                                                 "paper_with_writing": {"type": "boolean"},
                                                 "hand_sign": {"type": "boolean"}},
                "required": ["holding_up", "paper_with_writing", "hand_sign"]},
        max_tokens=70,
        derive=lambda o: "note" if o["paper_with_writing"] else ("gesture" if o["hand_sign"] else "nothing")),
    # fine label in one call (presence + which gesture), collapsed to 3 classes for the matrix
    "V4": dict(
        prompt="This is one frame from a webcam. What is the person showing the camera?\n"
               "- note: paper, card or notebook with writing held up\n"
               "- thumbs_up / thumbs_down / thumb_sideways: one hand, thumb pointing up / down / sideways\n"
               "- fingers_1 ... fingers_5: one hand holding up that many fingers\n"
               "- other_hand: some other hand sign, or two hands\n"
               "- nothing: no paper and no hand sign\nAnswer with JSON.",
        schema={"type": "object", "properties": {"label": {"enum": FINE}}, "required": ["label"]},
        max_tokens=20,
        derive=lambda o: o["label"] if o["label"] in ("nothing", "note") else "gesture"),
}
FINE_OK = {"thumbsup": {"thumbs_up"}, "sideways": {"thumb_sideways"}, "fingers3": {"fingers_3"},
           "fingers10": {"other_hand", "fingers_5"}}


def ask(variant, jpeg):
    v = VARIANTS[variant]
    body = {"temperature": 0, "max_tokens": v["max_tokens"],
            "messages": [{"role": "user", "content": [img_part(jpeg), {"type": "text", "text": v["prompt"]}]}],
            }
    if "grammar" in v: body["grammar"] = v["grammar"]
    else: body["response_format"] = {"type": "json_schema", "json_schema": {"schema": v["schema"]}}
    t = time.perf_counter()
    r = httpx.post(MODEL_URL, json=body, timeout=120)
    secs = time.perf_counter() - t
    r.raise_for_status()
    j = r.json()
    raw = j["choices"][0]["message"]["content"]
    try:
        out = json.loads(raw); recovered = False
    except Exception:  # llama.cpp's json grammar allows trailing whitespace; the 1B sometimes pads with tabs
        out = {k: json.loads(val) for k, val in re.findall(r'"(\w+)"\s*:\s*("(?:[^"\\]|\\.)*"|true|false)', raw)}
        recovered = True
    try:
        label = v["derive"](out)
    except Exception:
        out, label = {"raw": raw}, "PARSE_ERROR"
    tm = j.get("timings", {})
    return dict(label=label, out=out, recovered=recovered, secs=round(secs, 3), prompt_tokens=j.get("usage", {}).get("prompt_tokens"),
                completion_tokens=j.get("usage", {}).get("completion_tokens"),
                prompt_ms=tm.get("prompt_ms"), predicted_ms=tm.get("predicted_ms"), bytes=len(jpeg))


def cmd_build():
    FRAMES.mkdir(exist_ok=True)
    fr = build_frames()
    for fid, label, kind, im in fr:
        (FRAMES / f"{fid}.jpg").write_bytes(encode(im, "lo"))
    print(Counter(l for _, l, _, _ in fr), len(fr))


def cmd_run(variants, conds):
    RESULTS.mkdir(exist_ok=True)
    fr = build_frames()
    ask("V1", encode(fr[0][3], "lo"))  # warm-up
    for cond in conds:
        jp = {fid: encode(im, cond) for fid, _, _, im in fr}
        for v in variants:
            path = RESULTS / f"{v}_{cond}.jsonl"
            with path.open("w") as f:
                for fid, label, kind, im in fr:
                    r = ask(v, jp[fid])
                    r.update(id=fid, truth=label, kind=kind, variant=v, cond=cond)
                    f.write(json.dumps(r) + "\n"); f.flush()
                    mark = "ok " if r["label"] == label else "XX "
                    print(f"{v} {cond} {mark}{fid:28s} -> {r['label']:8s} {r['secs']:.2f}s  {json.dumps(r['out'])[:110]}")
            print()
    cmd_report()


def cmd_report():
    rows = [json.loads(l) for p in sorted(RESULTS.glob("V*_*.jsonl")) for l in p.open()]
    by = defaultdict(list)
    for r in rows: by[(r["variant"], r["cond"])].append(r)
    summary = {}
    for (v, c), rs in sorted(by.items()):
        cm = Counter((r["truth"], r["label"]) for r in rs)
        acc = sum(r["truth"] == r["label"] for r in rs) / len(rs)
        secs = sorted(r["secs"] for r in rs)
        p90 = secs[int(0.9 * (len(secs) - 1))]
        print(f"== {v} / {c}: {sum(r['truth']==r['label'] for r in rs)}/{len(rs)} = {acc:.0%}   "
              f"latency median {statistics.median(secs):.2f}s p90 {p90:.2f}s max {secs[-1]:.2f}s   "
              f"prompt_tokens ~{statistics.median([r['prompt_tokens'] or 0 for r in rs]):.0f}")
        cols = LABELS + ["PARSE_ERROR"]
        print("   truth\\pred " + " ".join(f"{c_:>8s}" for c_ in cols[:3]))
        for t in LABELS:
            print(f"   {t:10s} " + " ".join(f"{cm[(t, p)]:8d}" for p in cols[:3]) +
                  (f"   parse_err {cm[(t, 'PARSE_ERROR')]}" if cm[(t, 'PARSE_ERROR')] else ""))
        wrong = [f"{r['id']}->{r['label']}" for r in rs if r["truth"] != r["label"]]
        print("   errors:", ", ".join(wrong) or "none")
        rec = sum(r.get("recovered", False) for r in rs)
        if rec: print(f"   (raw output was not valid JSON for {rec} frames: trailing-whitespace padding; label recovered by regex)")
        if v == "V4":
            g = [r for r in rs if r["truth"] == "gesture"]
            fine = sum(r["out"].get("label") in FINE_OK[r["id"].split("_")[1]] for r in g)
            print(f"   fine gesture label correct: {fine}/{len(g)}  " +
                  str(Counter((r["id"].split("_")[1], r["out"].get("label")) for r in g)))
        summary[f"{v}_{c}"] = dict(acc=acc, n=len(rs), median_s=statistics.median(secs), p90_s=p90,
                                  confusion={f"{t}->{p}": cm[(t, p)] for t in LABELS for p in cols})
        print()
    (RESULTS / "summary.json").write_text(json.dumps(summary, indent=1))

# ---------------------------------------------------------------- OCR: full frame vs crop
def norm(s):
    s = s.lower().replace("’", "'")
    s = re.sub(r"~~.*?~~", " ", s)
    return " ".join(re.sub(r"[^a-z0-9' ]", " ", s).split())


def ocr_call(jpeg):
    body = {"temperature": 0, "max_tokens": 256, "messages": [{"role": "user", "content": [
        img_part(jpeg), {"type": "text", "text": "Text Recognition:"}]}]}
    t = time.perf_counter()
    r = httpx.post(OCR_URL, json=body, timeout=120); r.raise_for_status()
    j = r.json()
    return j["choices"][0]["message"]["content"].strip(), time.perf_counter() - t, j.get("usage", {}).get("prompt_tokens")


def enc(im, side, q):
    im = im.copy(); im.thumbnail((side, side)); b = io.BytesIO(); im.save(b, "JPEG", quality=q); return b.getvalue()


def cmd_ocr():
    from importlib import import_module  # noqa
    RESULTS.mkdir(exist_ok=True)
    CROP = {"simple": (700, 720, 1140, 940), "indirect": (620, 780, 1290, 1080),
            "scribble": (650, 740, 1210, 1040), "crossout": (720, 630, 1270, 800)}  # same as tests/crop_test.py
    rows = []
    ocr_call(enc(Image.open(TESTS / "photos/simple.jpg"), 640, 85))  # warm-up
    for n in ["simple", "indirect", "crossout", "scribble"]:
        im = Image.open(TESTS / "photos" / f"{n}.jpg").convert("RGB")
        cases = {"full_1920_q90": enc(im, 1920, 90), "full_1280_q85": enc(im, 1280, 85),
                 "full_640_q60": enc(im, 640, 60),
                 "note_box_q85": enc(im.crop(NOTE_BOX[n]), 1920, 85),
                 "text_crop_q85": enc(im.crop(CROP[n]), 1920, 85),
                 "text_crop_from640_q60": enc(im.resize((640, 360)).crop(tuple(v // 3 for v in CROP[n])), 1920, 60)}
        for k, jp in cases.items():
            text, secs, pt = ocr_call(jp)
            truth = norm(OCR_TRUTH[n])
            got = norm(text)
            sim = difflib.SequenceMatcher(None, truth, got).ratio()
            # crossout: also accept a reading that includes the crossed-out word
            if n == "crossout":
                sim = max(sim, difflib.SequenceMatcher(None, "take the right left path", got).ratio())
            rows.append(dict(note=n, case=k, text=text, sim=round(sim, 3), secs=round(secs, 2), prompt_tokens=pt))
            print(f"{n:9s} {k:22s} sim {sim:.2f}  {secs:5.2f}s  tok {pt}  {text!r}")
        print()
    (RESULTS / "ocr_fullframe.json").write_text(json.dumps(rows, indent=1))

# ---------------------------------------------------------------- cheap trigger, simulated
def small_gray(im, w=64):
    g = im.convert("L").resize((w, w * 9 // 16)); return list(g.tobytes())


def mad(a, b):
    return sum(abs(x - y) for x, y in zip(a, b)) / len(a)


def changed_frac(a, b, thr=25):
    return sum(abs(x - y) > thr for x, y in zip(a, b)) / len(a)


def cmd_trigger():
    """What a ~20-line JS check would see: per sequence, stillness (frame-to-frame diff) and change vs an
    'empty-handed' baseline frame of the same scene (nod/f1 for the sessions in front of the same wall)."""
    G = lambda g, i: Image.open(TESTS / "gestures" / g / f"f{i}.jpg").convert("RGB")
    base = small_gray(G("nod", 1))
    for g in ["nod", "shake", "thumbsup", "fingers3", "fingers10", "sideways"]:
        fr = [small_gray(G(g, i)) for i in range(1, 7)]
        still = [mad(fr[i], fr[i + 1]) for i in range(5)]
        vs_base = [changed_frac(base, f) for f in fr]
        print(f"{g:10s} frame-to-frame MAD {' '.join(f'{x:4.1f}' for x in still)}   "
              f"changed-vs-baseline {' '.join(f'{x:.2f}' for x in vs_base)}"
              + ("   (different scene: baseline not comparable)" if g == "sideways" else ""))


if __name__ == "__main__":
    a = sys.argv[1:] or ["report"]
    if a[0] == "build": cmd_build()
    elif a[0] == "run":
        conds = ["hi", "lo"]
        if "--conds" in a:
            i = a.index("--conds"); conds = a[i + 1].split(","); a = a[:i] + a[i + 2:]
        cmd_run(a[1:] or list(VARIANTS), conds)
    elif a[0] == "report": cmd_report()
    elif a[0] == "ocr": cmd_ocr()
    elif a[0] == "trigger": cmd_trigger()
