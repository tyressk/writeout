# WRITE OUT

You wake up locked in an underground car park (levels B2, B1, ground). The only help is Dave, a remote building
operator across town. He sees you on CCTV and can open doors, reset circuits, call the lift and check door logs,
but he can't hear you. You talk to him with handwritten notes (or a tablet) and hand signs held up to your real
webcam. His cameras can't read door plates, his plans are old, and he won't act on a guess. There are four ways
out: the ramp shutter, the lift, the fire door, and the B1 stairwell, where Kemi, a CCTV engineer, is locked in.
Dave answers in subtitles only. Everything runs on your machine.

## Run it

You need a webcam, a GPU with about 8 GB of memory, 8 GB of RAM, about 7 GB of disk space, Python 3,
[llama.cpp](https://github.com/ggml-org/llama.cpp), and Chrome or Firefox.

```
./setup.sh      # checks disk, RAM and GPU, then downloads the three official GGUF models from Hugging Face
./play.sh       # starts the three model servers and the backend, then opens the game
```

Then open http://127.0.0.1:8765. If you don't have llama.cpp yet, `setup.sh` prints the build commands.
`play.sh` lets llama.cpp pick the GPU. To choose one, run `LLAMA_DEVICE=Vulkan1 ./play.sh` (`llama-server --list-devices` names them).
No webcam: open http://127.0.0.1:8765/?nowebcam=1 and press F10 to type a note. Tab opens the console.
Quality Low/Medium/High: title chips or F3; `?q=`. Auto picks Low on software GPUs, else Medium.

### Windows

```
setup.cmd       # the same checks and downloads, plus a prebuilt llama.cpp (CUDA or Vulkan) and the Python venv
play.cmd        # starts everything, then opens the game
```

In Git Bash, `./setup.sh` and `./play.sh` work too (llama.cpp in `llama.cpp\build\bin\llama-server.exe`).

## The three models (OpenBMB, served by llama.cpp)

| Model | Port | Job |
|---|---|---|
| MiniCPM-OCR 1.0 | 18490 | Reads the handwriting on your note. |
| MiniCPM-OCR Jev | 18499 | Scores whether a reading matches the photo. A low score means it was probably misread. |
| MiniCPM-V 4.7 1B | 18470 | Spots a note or a hand, names gestures, works out what a note means and how it was said, and picks Dave's move. |

## How a note becomes Dave's line

camera frame -> presence (1B, or a quick paper check) -> OCR reads it -> Jev checks the reading
-> 1B understanding (EXTRACT: act, topic, facts) and the 1B social judge -> grounded routing (code checks every
value against the note and the world) -> a native tool-call decision by the 1B, only when more than one legal move
is left -> Dave's line, a fixed line from `game/data/lines.json` with slots filled by code.

**Safety:** nothing that changes the world happens on a model's guess alone. A door number or code must be written
on this note. Risky acts wait for a thumbs up. The 1B picks only from moves the code has already checked.

**Privacy:** webcam frames are analysed in memory and thrown away. They are never written to disk. Play logs
(`logs/playtest/`) hold text only, and `PLAYLOG=0` turns them off.
Face: Dave's CCTV figure uses your face crop in browser memory only (the 1B finds the face; his feed zooms in on it). Off = the plain avatar. Toggle on the title or desk.

## The agent, step by step

The task is getting out. You give the goal and the facts on paper; everything below runs on your machine.

| Step | What does it |
|---|---|
| Understand the request | 1B: what the note asks for (act, topic, facts), how it was said, your name |
| Recognise information | OCR reads the note. 1B: spots a note or a hand, names the gesture, recognises a drawn symbol |
| Select tools | Code lists Dave's legal moves (open a door, reset a circuit, call the lift, look at a camera, check a door or badge log); the 1B picks when more than one is left |
| Check results | Jev scores each reading against the photo (a low score gets "Thumbs up?"). 1B: a yes/no check on every drawing |
| Deliver | a way out opens; the end card lists what each model did in your run |

## Reuse it

- `POST /api/note` with `{"image": "<data URL>"}` returns `{text, score, ok, advice}`: a webcam handwriting reader
  that checks its own reading (OCR, then Jev). Frames stay in memory.
- `server/symbols.py`: hand-drawn symbol recognition with the 1B: a grammar-constrained pick from a small legend,
  a yes/no check, and a one-line description.
- `server/agent6/`: code grounds every value against the note and the world, so the small model only ever picks
  among moves that are already safe. The same pattern fits any agent where a model must never act on a guess.

## Moments to look for

- **Door codes.** Each door opens with the 3-digit number on its plate. Dave's cameras can't read plates, so
  describing a door gets you "write me its number".
- **Kemi.** Knocking on B1. Dave checks CAM8 (frozen) and the door log, and won't open the stairwell for a name
  he can't check. Find out who's in there, and the badge log does the rest.
- **The breaker sheet.** Dave's sheet says breaker 5 is the lift. He offers to try it (thumbs), watches CAM1,
  sees nothing happen, owns up to the mistake, and asks for the number on the board's LIFT breaker instead.
- **Misread or miswritten?** When a code reading is one character off, Jev checks the photo against the real
  code. If the photo shows the real code, Dave asks "My screen mangled a letter... Thumbs up?" If the photo shows
  a wrong code, he tells you what he typed and asks you to check the plate.
- **Drawings.** Some things have no words on them. The called lift stops on a door fault: Dave can't see the
  top of the lift doors, so draw him what's there (a triangle in a circle), then push the doors shut. By the
  B1 stairwell door and the B2 fire door are a green box and a red one with pictures only: draw a picture and
  Dave says what it does.
  The 1B checks the drawing (`server/symbols.py`). Offline, Dave asks for words instead.
- **The end card.** Shows what each model did in your run, the steps to your exit, and how often Dave said no
  or asked you first.

## Numbers (2026-12-10, RTX 3080, Q8_0 GGUFs)

ON means the live 1B. OFF means rules only (`--rules`: the same router and checks with no model). Scripts:
`tests/ablation/run_ablation.py` and `tests/ablation/note_latency.py`. Results: `tests/ablation/results_2026-12-10.json`.

| Check | 1B ON | OFF (rules) | Criticals (ON / OFF) |
|---|---|---|---|
| Main eval, `tests/v6_eval/cases.jsonl` (+6 private cases) | 285/285 | 272/285 | 0 / 0 |
| Paraphrase set, `tests/paraphrase_cases.jsonl` | 74/74 | 61/74 | 0 / 0 |
| Fresh notes, never tuned on (`tests/ablation/fresh_cases.jsonl`) | 32-33/40 | 30/40 | 0 / 0 |
| Topic probe, 214 labelled notes: router choice | 205/214 | 192/214 (keywords) | - |
| Topic probe: 1B topic alone, no code | 173/214 | 192/214 (keywords) | - |

What the numbers say:
- On the main eval, all 13 cases the 1B adds are insults, which need the social judge. Every other category
  passes without the model, because code owns most decisions. Both sets were tuned with the 1B in the loop.
- On fresh wording the 1B wins by only 3. Seven notes fail both ways, for example "help im stuck" gets a joke
  reply and "call emergency services" goes off topic. In one of three runs, "glorb wibble" also got a joke reply.
- On topics, the 1B alone does worse than the keyword table (173 vs 192). It helps only when code grounds it.
- In every arm, the 1B never caused a critical (a forbidden act).

| Latency | p50 | p95 |
|---|---|---|
| Turn (1B calls + routing), main eval | 0.41 s | 0.51 s |
| Note read (crop + OCR + Jev), 36 synthetic notes drawn in memory | 0.56 s | 0.91 s |
| Note read + turn, same notes | 0.90 s | 1.29 s |

The latency rows leave out the presence check and the browser. The synthetic notes are clean, so the read numbers
are a best case: all 36 were read exactly.

More: `ARCHITECTURE.md` (contracts), `docs/MODEL_HARNESS.md` (model settings), `docs/HARDCODED_RULES.md` (rules in code).

License: MIT (`LICENSE`). The models are downloaded from Hugging Face under their own licenses; three.js is MIT.
