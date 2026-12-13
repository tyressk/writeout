# Backend calibration (measured on an RTX 3080 with CUDA llama.cpp)

All numbers come from the real running models. Reproduce with (on a machine with the servers up):

```
.venv/bin/python server/tests/calibrate.py OUT.jsonl        # Jev threshold + degrade mapping (~4 min)
.venv/bin/python server/tests/calibrate_crop.py OUT.jsonl   # paper/text crop vs frame box (~12 min)
.venv/bin/python tests/agent_feasibility/run_game_agent.py --cases HELDOUT.jsonl \
    --cases tests/agent_feasibility/v5_cases.jsonl --runs 2 --out OUT.json   # /api/turn agent eval (~3 min)
.venv/bin/python -m pytest -q server/tests                  # unit + live tests
```

Other llama.cpp backends (for example Vulkan on an AMD GPU) run the same GGUFs, and scores can shift by a few
hundredths. The chosen threshold leaves room for that (see below). Everything can be overridden by env vars
without code changes: `JEV_THRESHOLD`, `JEV_CONFIRM`, `DEFAULT_DEGRADE`, `MAX_DEGRADE`, `MIN_PAPER_FRAC`, `MIN_TEXT_FRAC`, the model
timeouts `OCR_TIMEOUT` (4 s), `JEV_TIMEOUT` (2 s), `V47_TIMEOUT` (3 s).

## 1. /api/note: degrade, OCR, Jev

### Degrade mapping

`level` 0..1: long side = lerp(960 → 320) px (never upscales), grey, Gaussian blur 0.4+0.8·level px,
contrast squeezed toward mid grey, seeded grain sigma 4+14·level grey levels. The grain is seeded, so the
same note degrades the same way every time and the inset shows exactly what OCR saw.
Input frames are capped at 1280 px before anything else, so Jev never gets a 1080p image (a 1080p image overflows
its context).

The measurements below use level 0.8 as the default (448 px long side for a 768×432 note box). In the game the
degrade is off: the client sends level 0 and the server caps every level at `MAX_DEGRADE` (default 0), because the
CCTV degrade made real handwriting unreadable. `MAX_DEGRADE=1` turns the full degrade back on.

### Data

264 rows = 44 images × 6 degrade levels (0, 0.2, 0.4, 0.6, 0.8, 1.0). For each row: OCR the degraded image,
then Jev-score (a) the OCR reading, (b) the true text, (c) the true text with one character changed.

- Synthetic notes (`server/tests/notegen.py`): a fake 1280×720 webcam frame with a sheet of paper, cropped
  to a centre 60% box. 7 texts ("KR-4X", "KX-4R", "KR4X", "open the garage door",
  "I like tutti frutti", "turn the lights on", "KX-4R KR-4X") × 5 styles:
  `big` (110 px bold marker), `medium` (64 px), `pen` (34 px regular), `tiny` (18 px),
  `messy` (80 px, rotated/jittered glyphs, heavy blur, grey ink).
- Real webcam photos `tests/photos/*` (not in the public repo: they show a person; 1080p, thin pen handwriting, resized to 720p and cropped like the game)
  and the hand-cropped `tests/crops/*` (handwriting filling the image).
- A blank sheet.

### Separation (Jev score of the reading)

| | n | min | 10% | 25% | median | max |
|---|---|---|---|---|---|---|
| correct OCR readings | 197 | 0.035 | 0.388 | 0.659 | 0.778 | 0.928 |
| wrong OCR readings | 60 | 0.000 | 0.000 | 0.000 | 0.020 | 0.442 |
| true text with one char changed | 258 | 0.000 | 0.000 | 0.000 | 0.000 | 0.277 |

Real handwriting scores much lower than font-rendered notes even when read perfectly:
`crop/simple` 0.38–0.55, `crop/scribble` 0.26–0.45, `crop/indirect` 0.29–0.52, `photo/simple` 0.26–0.30.
Clean synthetic notes score 0.7–0.85. So a threshold of 0.6 would reject **every** real handwritten note.

| threshold | correct accepted | wrong OCR accepted | one-char-corrupted accepted |
|---|---|---|---|
| 0.10 | 195/197 | 16/60 | 4/258 |
| 0.20 | 193/197 | 7/60 | 1/258 |
| **0.25** | **192/197** | **7/60** | **1/258** |
| 0.30 | 185/197 | 5/60 | 0/258 |
| 0.40 | 174/197 | 3/60 | 0/258 |
| 0.50 | 167/197 | 0/60 | 0/258 |

### Threshold: `JEV_THRESHOLD`

- Real handwriting that OCR reads correctly scores 0.26–0.55; 0.25 sits just under that band, so a correct
  handwritten reading passes. 0.30 would already reject `photo/simple` read perfectly (0.264–0.301) and
  `crop/scribble` at level 0 (0.261).
- Wrong readings sit at ~0.00–0.03 with a thin tail. The few that pass at 0.25 are near-misses on blurry
  images ("KRAX" for KR4X, "I like tutti fruti"). A near-miss getting through is harmless: the game's
  one-edit code matching handles exactly that case (CODE-CONFIRM). Rejecting a correct
  marker note is the worse failure, because the player can't do anything differently.
- If another backend's scores come out lower, 0.20 costs almost nothing (correct 193/197, wrong 7/60).
- 0.25 was the first choice, then 0.20, because the paper crop put a correctly read real handwritten note
  (photos/simple) at 0.23. The default is **0.10**: 0.20 still rejected correct real handwriting. Plausible text
  needs only `JEV_CONFIRM` (section 4).

### Result at the operating point (threshold 0.25): accepted (of which correct) / n

| style | 0.0 | 0.2 | 0.4 | 0.6 | **0.8 (default)** | 1.0 |
|---|---|---|---|---|---|---|
| big marker | 7 (7)/7 | 7 (7)/7 | 7 (7)/7 | 7 (7)/7 | **7 (7)/7** | 5 (5)/7 |
| medium | 7 (7)/7 | 7 (7)/7 | 7 (7)/7 | 7 (7)/7 | **7 (7)/7** | 6 (4)/7 |
| pen (clean font) | 7 (7)/7 | 7 (7)/7 | 7 (7)/7 | 7 (7)/7 | **7 (7)/7** | 3 (2)/7 |
| tiny | 7 (7)/7 | 7 (7)/7 | 7 (7)/7 | 7 (5)/7 | **2 (1)/7** | 0/7 |
| messy | 6 (6)/7 | 6 (6)/7 | 6 (6)/7 | 5 (5)/7 | **4 (4)/7** | 4 (3)/7 |
| real photo (pen, full frame) | 1 (1)/4 | 1 (1)/4 | 1 (1)/4 | 1 (1)/4 | **0/4** | 0/4 |
| real crop (handwriting fills box) | 3 (3)/4 | 3 (3)/4 | 3 (3)/4 | 3 (3)/4 | **2 (2)/4** | 1 (1)/4 |

At the default 0.8, big and medium marker notes always pass; tiny writing and thin pen handwriting in a full
frame fail ("Write it bigger" / "Thicker. Get closer."); messy writing is a coin flip. At 0.4 even tiny writing
passes. ("crossout" is never read correctly at any level: OCR reads both the crossed-out and the
new word. That's realistic, and the game's READ-CONFLICT covers it for codes.)

### Blank paper and junk

MiniCPM-OCR does not return an empty string for a blank sheet. It says `[Non-Text]` when the image is sharp
and **"The image is too blurry to recognize any text content."** from level 0.6 up, and Jev scores that
sentence **~0.5** against the blank image, so it would be *accepted*. `pipeline.is_refusal()` maps those
answers to empty text, so the game says READ-NONE. The patterns are anchored to the model's own sentence shapes ("The image is ...",
"Unable to ...", "There is no text", a bare "[Non-Text]"/"White"), so a real note reading "too dark" or "it's too dark
down here" is still read (4/4 accepted at 0.8). At degrade 0.8 a blank sheet also
came back as a short Chinese description of the page ("白色矩形纸片" = white rectangular paper, "无" = none); those
specific descriptions count as blank too (5/5 seeds → READ-NONE).
Output with no letters or digits ("-", a stray CJK glyph from an unreadable scrawl) is kept as text but never
accepted (Jev skipped, score 0), so the game says READ-BAD (write bigger), not READ-NONE.

### Latency (RTX 3080)

OCR + Jev on a degraded note: ~0.4–0.7 s per /api/note (OCR + three Jev calls in calibration averaged
0.93 s per row).

## 2. /api/gesture

Each of the 3 frames is asked separately (same prompt and list as below), and **2 of 3 non-none frames must
agree**, else none (no tie break: a wrong yes/no is worse than asking again). `gesture_v7` (the default) reads a
sign name and its meaning from the free description and votes on the meaning; `gesture_v5` (`GESTURE_V5=1`) maps
the label to thumbs_up / thumbs_down / sideways (pointing_* and thumb_sideways) / none. The numbers below measure
the per-frame calls with that thumbs mapping. The live tests cover thumbsup / sideways / nod / fingers3.

Full gesture list (`none, thumbs_up, thumbs_down, thumb_sideways, nodding_yes, shaking_head_no, waving,
pointing_left, pointing_right, holding_up_fingers, covering_face, shrugging`) + a free-text description first
(reasoning) + a `fingers` count. Thumbs mapping: thumbs_up → yes, thumbs_down → no,
pointing_left / pointing_right / thumb_sideways → sideways, everything else → none.

Data: `tests/gestures/{thumbsup,sideways,nod,shake,fingers3,fingers10}` (6 real frames each; not in the public repo) + mirrored copies
+ `thumbsdown_syn` (thumbs-up frames with the hand patch rotated 180°, synthetic: there is no real thumbs-down
capture). The game sends 3 frames (`captureBurst(3, 350)`), so every 3-frame window is scored
(f1-3, f2-4, f3-5, f4-6, f1/3/5, f2/4/6): 6 windows × 14 sets.

| mode | accuracy | real frames only (12 sets) | mean latency per model call |
|---|---|---|---|
| **per-frame, majority of 3** | **77/84** | **71/72** | 0.69 s (3 run in parallel) |
| burst (3 frames, one call) | 69/84 | 65/72 | 1.14 s |

Per set (per-frame mode): thumbsup 6/6 (mirror 6/6), sideways 5/6 (6/6), nod 6/6 (6/6), shake 6/6 (6/6),
fingers3 6/6 (6/6), fingers10 → 5: 6/6 (6/6), thumbsdown_syn 6/6, mirrored thumbsdown_syn 0/6 (the model said
thumbs_up; the pasted, rotated patch is a poor fake, see below). Burst mode lost on sideways-mirror
(4/6), thumbsdown_syn (4/6) and fingers10 (3/6, 4/6).

**Chosen: per-frame majority of 3.** One failed frame counts as none instead of failing the request.
/api/gesture wall time: 1.0–2.6 s for 3 frames.

Not covered by real data: a real thumbs down. Capture `tests/gestures/thumbsdown` (f1..f6.jpg) and add it to
`test_live.py::test_gesture`.

## 3. /api/note: paper/text crop before OCR (`calibrate_crop.py`)

`papercrop.find_note` looks for the writing inside the hold-it-here box (two-scale black-hat ink, paper mask,
spiral-binding rows removed, densest central text block); `read_note_v5` OCRs that crop and, when the reading is
rejected, re-reads the whole box once and keeps the better one (`fallback` below). ~0.1 s for the crop;
/api/note p50 0.42 s, max 1.7 s (with a fallback).

Data: 15 synthetic webcam scenes (`notegen.make_scene`: warm / white / dark wall, sheet 15-30% of the frame,
marker / pen / messy, spiral binding), 2 "held too far" scenes (sheet 6% and 10%), the 4 real photos re-framed so
the note sits in the box (`photo-framed`), the same photos only resized (`photo-raw`, note small and off-centre)
and the 4 hand crops. Truth = the written text; CER on lower-cased, whitespace-collapsed text.

| set (n) | degrade | box: CER / accepted | crop: CER / accepted | crop, box on reject | mean Jev box → crop |
|---|---|---|---|---|---|
| scenes (15) | 0.8 | 0.03 / 13 | 0.03 / 13 | 0.03 / 13 | 0.57 → 0.73 |
| scenes (15) | 0.4 | 0.02 / 14 | 0.02 / 13 | 0.02 / 14 | |
| held far (2) | 0.8 | 0.00 / 2 | 0.00 / 2 | 0.00 / 2 | |
| hand crops (4) | 0.8 | 0.15 / 2 | 0.12 / 3 | 0.12 / 3 | 0.20 → 0.34 |
| photo-framed (4) | 0.8 | 0.54 / 0 | 0.56 / 0 | 0.49 / 0 | 0.04 → 0.08 |
| photo-framed (4) | 0.4 | 0.16 / 0 | 0.24 / 0 | 0.24 / 0 | |
| photo-raw (4) | 0.4 | 0.16 / 1 | 0.51 / 1 | 0.24 / 2 | |

- Marker notes (what the game asks for) read the same with or without the crop, but the crop raises Jev's score
  by ~0.15, i.e. more margin over the 0.25 threshold. Wrong-text accepts (one character changed): 0 in every row
  for both methods.
- Thin pen handwriting in a whole webcam frame stays unreadable at the game's 0.8 either way. The crop sometimes
  cuts a faint line (crossout, indirect), which is why the box is re-read on a reject; that recovers most of it.
  The 2 crop-then-box accepts with CER ≥ 0.2 are partial-but-right readings ("...flickering light." with the last
  line missing; "KR_4X").
- At threshold 0.25 there is no wrong accept, and crops score higher.
- **`MIN_PAPER_FRAC` 0.2 → 0.05**: a marker note on a sheet covering 6% or 10% of the frame still read perfectly
  (Jev 0.80 / 0.85), and the real "simple" photo (sheet 12%) reads at 0.4. Below 5% a distinct sheet, or writing
  under `MIN_TEXT_FRAC` = 1.2% of the frame (thin pen far away), returns `too_small` without OCR.
- Not measured: real webcam marker notes (none captured), the night look (same model input as colour for now).

## 4. Accept rule for plausible text
13 real webcam notes + tests/photos (4): Jev >= 0.10 alone accepts 9/17; plausible text with Jev >= `JEV_CONFIRM`
(0.02), else Jev >= 0.10, accepts 16/17 (the 17th is a blank/blurry refusal) and never coaches "bigger". Correct
short capitals notes scored 0.03-0.09 (BLUE, ALL POLICE, CALL POLICE).
Plausible + Jev < 0.02 -> advice `confirm` (director: "Did that say ...?"). Read p50 0.60 s.
Presence on 53 real webcam frames that were not "nothing": 640 px 53/53 p50 356 ms; 384 px 53/53 p50 289 ms;
320 px 53/53 p50 268 ms. The default `PRESENCE_SIDE` is 384.

The /api/turn agent (server/agent6) is checked with `tests/v6_eval/run_eval.py` (a regression set) and the
held-out `tests/ablation/fresh_cases.jsonl`.
