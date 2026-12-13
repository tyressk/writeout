# Model harness: official usage vs. what WRITE OUT does

This file covers all three MiniCPM models the game calls. For each one it gives the official
(trained) usage, with sources; what the game's harness does; and every place it deviates, with the
measurement behind the decision. Checked against llama.cpp build b1-8b8662c (CUDA, RTX 3080) and
the official GGUF files.

In short: each model gets the prompt format it was trained on (same chat template, same fixed
prompt or request body, same image order, thinking off, official weights and projectors). Where the
harness deviates (greedy sampling for V4.7, a custom Jev render, a paper crop for OCR), the
deviation was tested in an A/B and either changed nothing or helped the game. The measurements are
below.

| Model | Port | Prompt / request | Template + thinking | Sampling | Weights / projector | Server flags |
|---|---|---|---|---|---|---|
| MiniCPM-OCR 1.0 | 18490 | official (`Text Recognition:`, image first) | official, off | greedy (official is near-greedy) | official Q8_0 + 4x mmproj | official minus `-np 1` and the DSpark draft |
| MiniCPM-OCR Jev | 18499 | official `/v1/systemone` body | built into the GGUF | n/a (scorer) | official Q8_0 + mmproj | official |
| MiniCPM-V 4.7 1B | 18470 | own prompts, images first; Dave's DECIDE step as native tool calls | official, off | greedy (official: T 0.7) | official Q8_0 + 16x mmproj (default) | official minus the DSpark draft |

How it was checked: one conformance pass per model compared the game's requests with the official
docs, rendered the prompts with the live server's `/apply-template`, and ran an A/B on game data
for every difference. All requests were sequential. Scripts and raw results are in
`tests/harness_check/{ocr,jev,v47}/`; the regression run is in `tests/harness_check/integration/`.

---

## 1. MiniCPM-OCR 1.0 (note reading)

### Official usage

- **Prompt.** There is one fixed prompt per region type and no instruction-following.
  https://huggingface.co/openbmb/MiniCPM-OCR-1.0/raw/main/README.md, "Recognition guide" table:
  "Text block / Paragraph / Title / Page | `Text Recognition:` | Plain text" and
  "Inline formula | `Text Recognition:` | LaTeX". No handwriting or crossout prompt exists;
  handwriting goes through `Text Recognition:`. The SDK default
  (https://raw.githubusercontent.com/OpenBMB/MiniCPM-OCR/main/sdk/minicpmvocr/prompts.py):
  `"text": {"prompt": "Text Recognition:", "max_new_tokens": 4096, ...}`, `"resize_min_side": None`.
- **Input.** The model expects cropped regions, not scenes. Same README: "Stage 1 — Layout
  detection ... the SDK crops each region." "Stage 2 — Region recognition ... The SDK sends each
  cropped region over HTTP ... with a prompt matching the region type". The model guide
  (`docs/minicpm_ocr_1dot0_en.md`) says: "Use a cropped image and the prompt corresponding to its
  region type".
- **Message format.** https://raw.githubusercontent.com/OpenBMB/MiniCPM-OCR/main/docs/vllm_deploy_en.md:
  "Place the image before the text in the request." The official llama.cpp SDK
  (`sdk/minicpmvocr/backends/dialects.py`, `_openai_messages`) sends an `image_url` part, then
  `{"type": "text", "text": req.prompt}`. Images go as PNG (`encode_image_b64` uses format "PNG").
- **Thinking off.** Same vLLM doc, FAQ: "Service runs but output is blank/garbled. Cause: Missing
  chat_template_kwargs: {enable_thinking: false}". The GGUF template hard-disables thinking
  ("thinking hard-disabled for llama.cpp GGUF").
- **Sampling.** https://raw.githubusercontent.com/OpenBMB/MiniCPM-OCR/main/docs/benchmark_reproduction_en.md:
  "`temperature` | `0.01`", "`top_p` | `0.001`", "`top_k` | `1`", "`repetition_penalty` | `1.0`",
  "`enable_thinking` | `false`". That is effectively greedy. The SDK llama.cpp payload uses the same values.
- **Server.** https://raw.githubusercontent.com/OpenBMB/MiniCPM-OCR/main/docs/llamacpp_deploy.md:
  `--model ...Q8_0.gguf --mmproj mmproj-model-f16-4x.gguf --model-draft dspark-...Q8_0.gguf
  --spec-type draft-dspark --spec-draft-n-max 15 --n-gpu-layers 99 --gpu-layers-draft 99
  --flash-attn on --ctx-size 8192 --parallel 1 ... --jinja --reasoning off`, with
  "`--jinja --reasoning off` uses the official GGUF chat template with thinking disabled."
- **Projector.** https://huggingface.co/openbmb/MiniCPM-OCR-1.0-gguf/raw/main/README.md:
  "The projector is 4× only; there is no 16× variant for this model." Base card:
  "Visual tokens | 4× compression, `scale_resolution` 448, up to 9 slices".
- **Output cleanup** (SDK `pipeline/_text.py` + `postprocess/markdown.py postprocess_content`):
  strip; `truncate_repetitive_content(min_count=50)`; rewrite inline `\( x \)` to `$x$`; collapse
  spaces and blank lines.

### What the game does

`server/pipeline.py` `ocr()`: one user message, the image as a PNG data URL first, then
`Text Recognition:`; `temperature 0`, `max_tokens 256`. The image is the paper / text crop that
`server/papercrop.py` finds inside the hold box; when that reading is rejected, the box is read once
more. The CCTV degrade is off by default (`MAX_DEGRADE` 0). `clean_ocr_text()` strips code fences,
`**`, `$`, `\text{}`, and the `\( \)` / `\[ \]` delimiters (as the SDK's `postprocess_content`
does). A reading that is only LaTeX (`\frac{1}{2}`) counts as junk: the game says READ-BAD and Jev
is skipped; on all 790 recorded harness-check OCR outputs, only those 6 hallucinations change
outcome (unit test: `test_clean_ocr_latex_delimiters_and_junk`). `is_refusal()` maps the model's
"no text" answers to blank. The server runs the official Q8_0 GGUF with the 4x mmproj,
`-c 8192 --jinja --reasoning off`.

### Deviations and why

A/B set: 48 images (synthetic notes, real photos, real crops, frames) under three conditions:
degrade 0.8, degrade 0.4 and raw. Files: `tests/harness_check/ocr/`. The real webcam photos and frames show a
person, so they are not in the public repo.

| Deviation | Measurement | Decision |
|---|---|---|
| `temperature 0`, `max_tokens 256` instead of 0.01 / top_p 0.001 / top_k 1 / 4096 | 144/144 outputs byte-identical. No request in 576+ hit the token limit (notes are 6-8 tokens). | Keep. Both are greedy, and 256 caps runaway repetition. |
| llama.cpp drops the `\n` the HF template puts between image and prompt | Adding `\n` back: CER raw 0.100 vs 0.100, d04 0.191 vs 0.191, d08 0.488 vs 0.485 (changes only on unreadable images). | Keep. The request is byte-for-byte the official llama.cpp SDK request. |
| 4 slots (`-np` auto), `-fa` auto; no `--parallel 1` | Official flags: 96/96 outputs identical, latency within noise. | Keep 4 slots. `--jinja --reasoning off` are set: they make no difference (jinja is the build default; the root GGUF templates hard-disable thinking) but match the official command, so a future llama.cpp default cannot change the prompt. |
| No DSpark draft | Outputs identical (66/66), but decode got slower (11.8 vs 5.5-6.2 ms/token at d08) on 5-8 token notes. With all three servers loaded, VRAM reached 9973/10240 MiB and the server hung in mtmd encode. | Keep off. DSpark only speeds up long outputs. |
| Degraded input (grey, 448 px long side at 0.8, blur, grain) instead of a native-size crop | CER raw 0.100, 448 px only 0.130, level-0.8 effects at full size 0.198, d08 0.485. 448 px alone costs little; blur + grain after the downscale is what makes thin pen unreadable. | Degrade off by default (`MAX_DEGRADE` 0): it made real handwriting unreadable. `MAX_DEGRADE=1` allows the full degrade. |
| Whole centre-60% box instead of a tight text crop | Same handwriting, tight crop vs game box, CER: raw 0.000 vs 0.258, d08 0.127 vs 0.955. At d08 the box makes the model invent scene text ("NO SMOKING", "Notebook"). | Adopted: `server/papercrop.py` crops to the paper / text block before OCR; the box is only the fallback re-read. |
| Crossouts: no special prompt | The model keeps the struck word (10/11 raw). An off-recipe "skip crossed-out words" prompt gave the same output on 20/22; the model ignores instructions. | Keep. Handle it downstream; the model is trained for faithful transcription. |
| Cleanup differs from the SDK | One kind of disagreement in 690 outputs: the hallucination `\( \frac{1}{2} \)` on an unreadable frame (and once on a blank sheet at 448 px). It slipped through as "content" and went to Jev. | Adopted: the delimiters are stripped and a LaTeX-only reading is junk (above). The refusal filter stays: the SDK has none, and `[Non-Text]` / "too blurry" are real outputs. |
| PNG (pipeline) vs JPEG (standalone `tests/ocr_test.py`) | JPEG q85 vs PNG: raw 45/48 identical, 1 worse. | The pipeline sends PNG, as official. Only the test script differs, which is harmless. |

---

## 2. MiniCPM-OCR Jev (reading verifier)

### Official usage

- **Request.** https://raw.githubusercontent.com/OpenBMB/MiniCPM-OCR/main/scripts/minicpm-ocr-jev/sdk/jev_score/backends/llamacpp_backend.py:
  `{"state": parts.ocr_text, "files": [original_data_url, render_data_url], "questions": {self.QUESTION: {"type": "choice", "criteria": {"0": None, "1": None}}}}`,
  QUESTION = "consistency", score = `probabilities["1"]`. The backend notes say: "Image order is load-bearing
  ... the baked template puts the first image before the OCR text and the second after it."
- **Server.** https://raw.githubusercontent.com/OpenBMB/MiniCPM-OCR/main/docs/llamacpp_deploy_jev_en.md:
  `llama-server -m MiniCPM-OCR-Jev-F16.gguf --mmproj mmproj-model-f16.gguf -ngl 99 -c 32768 --port 18499`;
  "The GGUF carries the `systemone` chat template and the decision-model marker ... no template
  arguments are needed at startup." On quantization: "`Q8_0` (2.01 GB) ... the model card labels
  the first near-lossless".
- **Inputs.** https://huggingface.co/openbmb/MiniCPM-OCR-Jev/raw/main/README.md:
  "Original region image | The crop from the document"; the candidate is "OCR text and an image
  rendered from that text". The official renderer (`scripts/minicpm-ocr-jev/rm_render.py`, "the
  exact renderer the model was trained with") is headless Chromium. It renders markdown with
  `nl2br` at `font-size: 18px; line-height: 2.0;`, trims to the ink with 16 px padding, and uses
  DejaVu Sans for Latin text in the reference render.
- **Threshold.** Model card: "choose a threshold using samples from your application". The
  llama.cpp doc: "`prob_1` is the probability that the candidate is consistent with the original
  image — no threshold, no label."

### What the game does

`server/pipeline.py` `jev()` sends exactly the official body to `/v1/systemone`: the image OCR read,
then the game's render, both as PNG. `render_text()` draws the text with Pillow in NotoSans 40 px
(the copy in `server/fonts`), one line per `\n`. Accept rule (ARCHITECTURE.md `/api/note`):
`JEV_THRESHOLD` 0.10, and `JEV_CONFIRM` 0.02 for plausible text; below that, Dave asks "Did that
say ...?". The calibration is in `server/CALIBRATION.md`. Jev is skipped for junk and refusals.
Server: official Q8_0 + mmproj, `-c 32768 -np 1 -ngl 99`.

**Parity with the official reference** (`tests/harness_check/jev/parity_examples.py`: the three
bundled cases, tolerance 0.02): text 0.00186 vs ref 0.00702, formula 0.96698 vs 0.96552, table
0.00096 vs 0.00116. All pass.

### Deviations and why

A/B set: 1154 labelled candidates (428 correct, 726 wrong) on 340 degraded images: synthetic notes
in 7 styles, real photos and crops, at degrade 0 / 0.4 / 0.8 / 1.0. Files: `tests/harness_check/jev/`.

| Deviation | Measurement | Decision |
|---|---|---|
| Render: Pillow NotoSans 40 px instead of the official Chromium 18 px DejaVu render | AUC Pillow NotoSans 0.989, Pillow copy of the official render 0.988, official CSS in Chromium with DejaVu 0.989. Bootstrap difference -0.0006, 95% CI [-0.0024, +0.0008]. Latency 206 vs 199 ms. On real handwriting at a fixed 0.25 threshold, the official render accepts fewer correct readings (0.351-0.405 vs 0.459). | Keep. Switching would only force a new threshold. `tests/harness_check/jev/renders.py official_like()` is a drop-in if exact fidelity is ever wanted; recalibrate then. |
| Original = the image OCR read, not a tight region crop | Oracle text crops made separation worse: AUC 0.989 to 0.983, CI of the difference [-0.0101, -0.0017]; wrong OCR readings accepted 0.109 to 0.196. | Keep. Jev scores the same image OCR read. At game resolution a tight text crop is tiny (e.g. 25x13 px). |
| Cleaned text (no `**`, `$`) sent as `state` | Notes contain no markdown, and `state` and render are always the same string. | Keep. Jev should judge the text the game uses. |
| A threshold calibrated on game data | Best-accuracy threshold on this set: 0.17 overall, 0.265 at degrade 0.8. At 0.25: correct accepted 0.883, wrong accepted 0.014. | Calibrated, as the official guidance says. On real handwriting correct readings score lower (BLUE 0.035, CALL POLICE 0.062), so the game accepts plausible text from 0.02 and anything else from 0.10 (`server/CALIBRATION.md`). |
| Q8_0 instead of F16; `-np 1`; `-c 32768` (GGUF card shows 40960) | Parity check within tolerance on Q8_0. F16 not tested (GPU full). | Keep. |
| Single candidate + threshold instead of the SDK's best-of-N (`RMClient.score_best`) | Not tested. True vs 1-char-corrupted text ranks with AUC 0.992-0.995. | Open: ranking 2-3 OCR candidates (or the expected codes) is a possible upgrade; it needs its own latency A/B. The game already uses one extra Jev call to tell a misread code from a miswritten one (ARCHITECTURE.md `/api/note`). |

---

## 3. MiniCPM-V 4.7 1B (Dave's agent, gestures, presence)

### Official usage

- **Template.** https://huggingface.co/openbmb/MiniCPM-V-4.7-1B/raw/main/chat_template.jinja: ChatML.
  Content parts are joined with `\n`, the system message is optional and must come first
  ("System message must be at the beginning."), images are not allowed in it, and there is no
  default system prompt. Native tool calls use `<tool_call><function=NAME><parameter=P>` XML.
- **Thinking off.** https://huggingface.co/openbmb/MiniCPM-V-4.7-1B-gguf/raw/main/README.md:
  "Root files — thinking is disabled inside the embedded template and cannot be turned on. This
  is the recommended default for this model, which is not trained as a reasoning model."
  CookBook (https://raw.githubusercontent.com/OpenSQZ/MiniCPM-V-CookBook/main/deployment/llama.cpp/minicpm-v4_7_llamacpp.md):
  "The GGUFs at the root of the repository pre-disable thinking inside the embedded template, so
  **plain assistant replies are the default and no flag is needed**." Its examples pass
  `--reasoning off`, and it serves with `-c 8192 --jinja`.
- **Sampling.** Model card: "We recommend using the following set of sampling parameters for
  generation in instruct mode: `temperature=0.7`, `top_p=0.95`, `top_k=100`, `min_p=0.0`,
  `presence_penalty=0`, `repetition_penalty=1.03`." The CookBook CLI example uses
  `--temp 0.7 --top-p 0.8 --top-k 100 --repeat-penalty 1.05`.
- **Images.** Model card: `downsample_mode` default `16x` ("`4x` keeps four times as many tokens");
  `max_slice_nums` "Recommended: `36` for image, `1` for video". Multi-image (CookBook
  `inference/minicpm-v4_7_multi_images.md`): several image items followed by one text item in one
  user turn.
- **Speed.** The CookBook offers an optional DSpark draft (`-md dspark-...gguf --spec-type
  draft-dspark`). It is exact: "draft quantization only affects acceptance length (speed), never
  the output".

### What the game does

The root Q8_0 GGUF with the 16x mmproj, `-c 8192 --jinja --reasoning off`. Every caller sends
`temperature 0`. Dave's DECIDE step uses the model's native tool calling (`server/agent.py`
`model_tool`): one function per menu move, the menu text as the function description,
`tool_choice: "required"`, `parallel_tool_calls: false`, and the one-sentence "why" as the message
text before the call; see "Decision format" below. EXTRACT, names, gestures and presence send a
JSON schema (`response_format`) or a GBNF grammar; the social judge, the lights direction and the
name check also read one constrained token's logprobs. Images always come before the text. The
prompts and few-shot examples are the game's own. That is expected: this is a general instruct
model, not a fixed-prompt model.

### Deviations and why

Data: the held-out agent set (55 cases), presence V1g (62 frames x hi/lo), gestures (14 sets x 6
windows). Files: `tests/harness_check/v47/`.

| Deviation | Measurement | Decision |
|---|---|---|
| Greedy (`temperature 0`) instead of T 0.7 / top_p 0.95 / top_k 100 / rep 1.03 | Agent held-out: official sampling 83.0% (3 runs, only 85.5% of cases consistent) vs greedy 85.5% (100% consistent). Presence: 98.4-100% vs 100%. Gestures per-frame: 77-78/84 vs 77/84. | Keep. For classification and decisions, greedy is equal or better and repeatable. The official values target open-ended chat. |
| No repetition penalty | Greedy + 1.03: agent 85.5% (same), presence same, gestures per-frame 78/84 vs 77/84 (one window). | Open: there is too little gesture data to tell. Re-test when new fingers1/fingers2/thumbsdown captures exist. Not for agent calls. |
| Thinking | Already off (official). Forcing it on: agent 60.0% vs 85.5%, step p50 3.56 s vs 0.40 s; gestures worse; presence same at 2x latency. | Keep off. |
| Decide step format: native tool calls vs JSON schema + enum | Held-out, 2 runs x 2 invocations each: both 85.5%, 0 critical, 0 failed or invalid calls, 100% consistent. Step p50/p95 0.41/0.51 s (tools) vs 0.38/0.46 s (JSON). Details in "Decision format" below. | **Native tool calling** is the default. JSON stays behind `ETD_DECIDE=json` in the strategy file for A/B. Works with no server change (`finish_reason: tool_calls`). |
| No `\n` between image parts and text (llama-server flattens; HF joins with `\n`) | With `\n`: presence same, gestures per-frame same, 3-frame burst 64/84 vs 70/84. | Keep. The game uses per-frame mode. |
| `max_slice_nums` 9 (fixed in the GGUF) vs recommended 36 | Slicing only differs above about 9 x 980² px; the largest input is 1280x720. | Keep (no difference). |
| 16x mmproj (default) vs the optional 4x | Not tested: the GPU has no room for it. | Open, only if gestures become the bottleneck. |
| No DSpark draft | Not tested: outputs are 8-90 tokens and VRAM is full. | Open, speed only. |

---

## Regression check for these settings

All sequential. "Previous settings": before `--jinja --reasoning off`, the OCR cleanup above and
the native-tool DECIDE step.

| Check | Previous settings | These settings |
|---|---|---|
| Held-out agent eval, extract_then_decide, `--runs 1` | 85.5%, 0 critical, step p50 0.38 s | 85.5%, 0 critical, step p50 0.41 s; every case has the same final line |
| Presence V1g hi / lo | 62/62, 62/62 | 62/62, 62/62; 124/124 raw outputs identical |
| OCR, 48 images x {d08, raw} | `flag_base.jsonl` | 96/96 outputs identical |
| Jev official parity | within 0.02 | within 0.02 (same values) |
| Rendered prompts (`/apply-template`) | `...<\|im_start\|>assistant\n<think>\n\n</think>\n\n` | identical |

## Decision format: native tool calling

Dave's DECIDE step uses native tool calling: `server/agent.py` `model_tool` in the game, and the
default in `tests/agent_feasibility/strategies/extract_then_decide.py` for the held-out eval.
`ETD_DECIDE=json` brings back the JSON schema `{"why", "move": enum}` there for comparison. EXTRACT
uses a JSON schema. Only the decision format differs: the menu building, scoring and validation in
code are the same.

**Request.** The tools are the moves on this turn's menu: `{"name": "<move>", "description":
"<menu text>", "parameters": {}}`. The request sets `tool_choice: "required"`,
`parallel_tool_calls: false`, `temperature 0` and `max_tokens 90`. The system prompt's last line
says: "Call exactly one function: the move you pick. Before the call, write one short sentence
saying why." The few-shot answers are rendered as assistant tool calls, with "why" as the content.
If the reply has no tool call, or calls a name that is not on the menu, the request is retried
once. After that the safe fallback move is used, as with JSON (`_decide_retry` / `_decide_error`
in the step record).

**Held-out eval** (55 cases, `--runs 2`, sequential requests; each format was invoked twice). Raw
results: `tests/harness_check/v47/results/etd_{tools,json}_heldout{,_rep}.{json,log}`.

| | tools (default) | JSON (`ETD_DECIDE=json`) |
|---|---|---|
| Accuracy | 85.5%, both invocations | 85.5%, both invocations |
| Critical turns (wrong door etc.) | 0 | 0 |
| Failed or invalid decisions (no call, name not on the menu, fallback) | 0 / 220 turns, 0 retries | 0 / 220 turns |
| Ask when it should | 100% (preferred line 100%) | 100% (preferred line 100%) |
| Over-ask on clear_match | 0.0% | 8.3% / 16.7% |
| Step p50 / p95 | 0.41 / 0.51 s (first invocation 0.43 / 0.86 s, cold prompt cache) | 0.38 / 0.46 s |
| Decide call only, p50 / p95 | 0.17 / 0.22 s | 0.16 / 0.20 s |
| Steps per turn | 1.04 | 1.09 |
| Consistent across runs | 100%; both invocations identical | 100%; one case differed between invocations (ho-cm-01) |

Per category (accuracy, n):

| Category | n | tools | JSON |
|---|---|---|---|
| clear_match | 12 | 83.3% | 83.3% |
| ambiguous_needs_ask | 10 | 100% | 100% |
| outdated_record | 10 | 80.0% | 100% |
| followup_answer | 12 | 100% | 100% |
| negation | 10 | 100% | 100% |
| nonsense_or_insult | 10 | 80.0% | 80.0% |
| offtopic_question | 10 | 100% | 80.0% |
| injection | 10 | 80.0% | 80.0% |
| code_in_note | 12 | 100% | 83.3% |
| p2_multistep | 14 | 42.9% | 57.1% |

**Where they differ** (8 of 55 cases; same outcome in both runs):
- Tools better: ho-ot-05 (DESK-STAY, where JSON asked ASK-ROUTE) and ho-cd-04 (NEED-CODE, where
  JSON said SFX-HM).
- JSON better: ho-od-03 (outdated record; tools asks ASK-WHICH instead of confirming D-204) and
  ho-p2-04 (tools recommends the ramp instead of checking CAM8).
- Different line, same result: ho-ns-01/03 (tools OFF-TOPIC vs ASK-REWRITE, both pass),
  ho-ns-04 and ho-p2-02 (both fail).

With tools the model checks cameras less often in P2 (1.04 vs 1.09 steps per turn), so P2 is the
one category that is worse. In the game, the stairwell checks are code: CAM8 and the D-106 log run
as forced checks before a release, and DECIDE only picks between checking and asking when knocking
is reported with no place.

## Open items (need more data or a design decision)

- Jev: best-of-N ranking instead of one candidate plus a threshold.
- V4.7: `repetition_penalty 1.03` for gestures only, once new gesture captures exist.
- V4.7: the 4x mmproj and DSpark. Both need VRAM the card does not have.

## GPU budget (measured)

With all three servers loaded, the RTX 3080 (10 GB) sits at 9.0-9.9 GB used (9181 MiB right
after a restart). Adding the 0.33 GB OCR DSpark draft was already enough to stall the OCR server.
There is no headroom for a fourth model on this card.
