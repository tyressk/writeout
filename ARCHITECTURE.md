# WRITE OUT: architecture and module contracts

Where things are: `game/js/layout.js`. Words on screen: `game/data/lines.json`. Dave's records:
`game/data/world.json`. Eval cases: `tests/v6_eval/cases.jsonl`. Model settings: `docs/MODEL_HARNESS.md`. Rules
in code: `docs/HARDCODED_RULES.md`. **Where this file and any other doc differ, this file wins.**

## Design rules

1. **Subtitles only, no voice.** Every Dave line is a subtitle; a faint positional PA beep marks the speaking camera.
2. **No rails.** Nothing in the story moves on without the player: no timer or reject count advances a stage, opens
   a door or skips content. Timers only repeat a question, beep, or give a hint. The game still runs with the
   backend down ("rules only") and with no webcam (F10 typed notes).
3. **Exits in any order:** ramp, stairs, lift, fire, and the hidden lights-out exit (`dark`, through EX-B2). Any exit
   ends the game with the same short ending: Dave (remote) opens the street door at once; the night guard (on site,
   unaware) walks in and is surprised to see you.
4. **The 1B only.** MiniCPM-V 4.7 1B for presence, gestures, names, EXTRACT, the social judge, DECIDE (native tool
   calling), drawings and the face box; MiniCPM-OCR 1.0 reads; Jev checks. No bigger model, no model comparisons in
   the eval.
5. **Webcam only while linked.** Linked = a live camera sees you while you face it (`SEEN_NEEDS_FACING`, within
   `LINK_FACING_DEG`); Dave never says "go to camera X". The inset shows only then. No SPACE: detection is automatic.
   The warm-up waits for the player; Tab opens the console; the end card is the desk log.
6. **Replies are lines or templates** filled by code from checked tool results. No free generation (one exception:
   the 1B's one-line description in DRAW-SEEN, cleaned and rude-checked; see Drawings).
7. **Cast.** The voice is **Dave**, remote building control (off site, doesn't know the layout, can't hear). The
   **night guard** is a different person, on site, unaware, ending only. The stairwell person is **Kemi** (CCTV
   engineer). The note text is never shown on screen (console only). The opening asks the player's name. The ramp
   panel code is H7K-4MR. Dave opens a door only by the 3-digit number on its plate, written on the note (the
   padlocked fire door opens with the key; the stairwell door is released once Kemi is verified).

Everything runs locally. No network at runtime, no CDN, no build step, no external assets.

## Processes

```
play.sh
 ├─ llama-server :18490  MiniCPM-OCR 1.0   (-c 8192 --jinja --reasoning off)
 ├─ llama-server :18499  MiniCPM-OCR Jev   (-c 32768 -np 1)
 ├─ llama-server :18470  MiniCPM-V 4.7 1B  (-c 8192 --jinja --reasoning off)
 └─ server/server.py :8765  FastAPI: static game/ + /api/*
browser -> http://127.0.0.1:8765/
```
On Windows `play.cmd` runs `play.ps1`, which starts the same processes. Flags and why: `docs/MODEL_HARNESS.md`.
GPU calls are strictly sequential: the detector pauses presence polling while a read, gesture or turn runs.

## Files

The tags (`[world]`, `[ui]`, `[desk]`, `[faces]`, `[director]`, `[agent]`) name the area, as in each file's header.

```
ARCHITECTURE.md                            [contract]  this file
game/js/layout.js                          [contract]  geometry, cameras, zones, exits, arrivals, props, TIMING, selfCheck()
game/data/lines.json, world.json           [contract]  lines + templates + phrases; Dave's records + reality + sim
tests/v6_eval/cases.jsonl                  [contract]  eval cases (format below)
game/js/world.js, world_parts.js, world_extras.js, world_v6.js, world_v6_decals.js,
        world_dark.js, world_fov.js, fov_shape.js, textures.js, decals.js           [world]
game/js/player.js                          [world]
game/js/world_v7_check.js                  [world]     pure checks of the story props (node)
game/index.html, css/style.css             [ui]
game/js/ui.js, ui_extras.js, audio.js, sfx.js, sfx_kit.js, sfx_v5.js, sfx_v6.js, webcam.js, links.js,
        detector.js                                                                  [ui]
game/js/speaker.js                         [ui]        edge arrow / ring toward the talking camera
game/js/quality.js                         [ui]        Low / Medium / High render tier (Auto reads GET /api/system)
game/js/crash_report.js                    [ui]        browser errors and freezes -> POST /api/clientlog (text only)
game/js/desk_view.js                       [desk]      Dave's building-control desk (Tab / F2)
game/js/faces.js, figures.js               [faces]     the player's face on Dave's CCTV figure; the low-poly people
game/js/director.js, main.js, api.js, model_stats.js, typing_mode.js                 [director]
game/js/story/stages.js, logic.js, api.js  [director]  flow + per-frame triggers; pure helpers
game/js/story/offline.js                   [director]  rules-only turns
game/js/story/beats.js                     [director]  SOMEONE ON CAMERA: 3 one-shot tension beats in quiet FREE moments (?beats=0 off, =fast)
server/server.py, pipeline.py, papercrop.py, prompts.py, symbols.py, sysinfo.py      [agent]
server/agent.py                            [agent]     shared 1B calls: model_json, model_tool (DECIDE), decide_messages
server/agent_p1.py                         [agent]     the ramp shutter steps
server/agent6/                             [agent]     turn.py (the turn), nlp.py (EXTRACT + fallback tables), v7.py (names,
                                                       panel code, door numbers, seen_by), judge.py, lights.py, draw.py, data.py
server/drawcheck.py, game/drawcheck.html   [agent]     dev tool: live check of hand-drawn symbols (not part of the game)
server/tests/, tests/v6_eval/run_eval.py   [agent]
tests/agent_feasibility/                   read-only reference (measured strategies)
```

## Conventions

- One factory `createX(deps)` per JS module returning a plain object; `onX(cb)` returns an unsubscribe. No globals
  except `window.__game`. Pure helpers exported next to the factory (node-testable).
- Seconds in game code (`TIMING`), ms only for fetch timeouts. Floor points `[x, z]`. North = -Z. Yaw 0 = -Z.
- Game-flow calls never reject; only `api.*` reject (`ApiError`).
- **Player-facing text never shows an ID** (door, camera, circuit IDs). Room names: `lines.json tags.rooms`.
  Camera numbers in words ("camera four"). IDs only on the console. Exception: the speaker arrow label `CAM 4`.
  Dave says a door's plate number back ("door 734"), never its internal ID.
- **Dave never says what he could not know.** He knows: his records (`world.json` minus reality/sim), what his
  tools returned this game (`ctx.memory.checked`), what the player told him (`ctx.memory.said`, `known`), and what
  a live camera shows right now. Close-ups the player saw are NOT known to him until reported.
- Game clock: `CLOCK_START` (23:59:50) + seconds since the start click.
- Files under ~900 lines; split into a helper module if needed.
- Some code names say `dave` or `guard` for Kemi's or Dave's things: `stairDave`, `daveSlip`, `dave.showAt` (Kemi's
  figure), `guard_brief` (Dave's brief), history `speaker: 'guard'` (Dave).

---

## Shared data

### layout.js (pure, no three)

| Export / field | What |
|---|---|
| `TIMING` | every story / detection timer in seconds, e.g. `HINT_IDLE 75, HINT_REPEAT 90, THUMBS_REPEAT 10, ANSWER_REPEAT 20, BEEP_DB -8, BEEP_COUNT 2, LED_BLINK_HZ 4, POINTER_HOLD 2.5, CROP_SHOW 2.5, READ_STREAK_HINT 3, READ_TYPE_HINT 6, SLIP_DWELL 2, KEY_RADIUS 1.5, KEY_USE_RADIUS 1.3, LIFT_ARRIVE 6, LIFT_RIDE 2.5, STAIRS_DAVE_OUT 1.2, LINK_EVENT_COOLDOWN 45, UNLINK_GRACE 0.6`. Note pickup: `NOTE_REACT_TARGET NOTE_STILL_SEC NOTE_MOTION_TOL NOTE_LABELS NOTE_SPECULATIVE PAPER_WHITE_FRAC PAPER_WHITE_LUMA PRESENCE_SIDE_V7 NOTE_RETRY_GAP SAME_NOTE_WINDOW`. Rail timers (WARMUP_GIVEUP, WARMUP_REJECTS, P1_GUESS*, P1_TRYALL, P1_SLOWWAY, P2_DEFAULT, P2_*_EVENT, WRITE_FALLBACK, EXIT_AUTO_END) must not be used. |
| `seenBy(level, x, z, open, yaw?)` | live linkable cameras that see the point, nearest first; with `yaw` (and `SEEN_NEEDS_FACING`) only cameras the player faces within `LINK_FACING_DEG` |
| `linkCandidate(level, x, z, yaw, open)` | nearest live linkable camera that sees the point (selfCheck and sims); ignores `yaw` while `LINK_NEEDS_FACING` is false |
| `CODES {'H7K-4MR': 'SH-B2'}`, `CODE_LOOKALIKES`, `normCode()`, `DECOY_CODES` | the ramp panel code (6 chars; the backend reads the same values from `world.json sim.panel`) |
| `PLATE {code, groundOff, tape, small}`, `PLATE_SIGN_TEXT`, `SLIP_TEXT` | the code plate being re-engraved, Dave's sign (close-up `daveNote`), Kemi's slip |
| `BREAKERS` `{labels{1..12}, tripped:[4,7]}` | board reality (close-up `breakers`) |
| `KEY_BOARD.hooks[]`, `KEY_RING` | close-up content |
| `LEVELS.B2.lifts[0]` | `LIFT-B2`: door in the lift lobby's far wall, `box` collider, `car` rect, `callPanel` |
| `LEVELS.B2.breakerBoard / keyBoard / keyRing / fireKeyUse / liftLatch` | prop positions (`room` = door whose room holds it) |
| `LEVELS.B2.darkExit` | the lights-out route: `EX-B2`, push bar spot, photoluminescent wall strips and floor arrows |
| `LEVELS.*.exits[]` | `{zone, requires, to, arrive?, route}`; B2: ramp (to B1), lift, fire, dark; B1: ramp gate, stairs |
| `LEVELS.B1.daveSlip {position, dwellAt, dwellRadius}`, `stairDave {at, yaw}` | stairs props |
| `LEVELS.EXIT.doors` + `L-G` (lift), `D-009` (fire stair), `EX-GF` | game-only arrival doors |
| `LEVELS.EXIT.arrivals.{ramp,stairs,lift,fire,dark}` | `{position, yaw, open[], companion, dave, daveS?}`; `companion` is `'ahead'` only for stairs (Kemi), else null; `dave` is the same value |
| `LEVELS.EXIT.nightGuard` | `{start, stop, yaw, walkSpeed, greetRadius, leaveZ}` |
| `EXIT_ROUTES` | `{ramp, stairs, lift, fire, dark}`: level, step keys, arrival (hints, end card) |
| `CLOSEUPS` | `daveNote jobSheet plate breakers keyBoard keyRing daveSlip liftTag dbPlate`; `when` = director condition (`notTaken`, `slipShown`) |
| `closeUpAt(level, x, z, yaw, active?)` | `active` Set filters close-ups by director state |
| `exitInfoAt(level, x, z, openIds)` | full exit entry (`exitAt` still returns `to`) |
| `facingDoorAt(level, x, z, yaw, reach=3.5, near=2)` | door the player is at: nearest within 2 m whatever the facing, else faced within 3.5 m. The director sends the last non-null value seen in the past 5 s as `ctx.facing_door` |
| `doorsNear(level, x, z, reach=6)` | ids nearest first -> `ctx.near` |
| `drawSpotAt(level, x, z, {liftHere, d106Open})` | the symbol spot the player stands at (Drawings) |
| `DOORS['LIFT-B2']` | `isLift: true`, not desk-openable (call_lift opens it) |
| `roomAt` | also returns `'LIFT-B2'` inside the car |
| `TEST_PATHS` | headless walk-throughs; every exit has a path |

Cameras: CAM1 (north wall, lifts + yellow door), CAM2, CAM3 (pillar A4, `look: 'night'`, west-wall doors), CAM4 (also
sees the fire-door approach), CAM5-7 and CAM9 are live and linkable. CAM8 is frozen. CAM10 (EXIT hall) speaks only.
`selfCheck()` covers spawn, door gaps, test paths, reachability, zones, links, close-ups, exits (reachable when open,
blocked when shut), rooms/cars not overlapping, props inside rooms, arrivals clear, and notes the zone coverage
(B2 32%, B1 34% of free floor).

### lines.json

```
{ _meta, lines: {<ID>: {id, speaker, text, emotion, beat, camera?, beep, waits?, tier, kind, states, v6?: false, v7?: false}},
  templates: {<ID>: {text: [variant...], slots: [name...], speaker, beep, waits?, tag?, use}},
  slots: {<name>: "source + format"},  phrases: {numbers, times, clock, cam_places, cam_dynamic,
  cant_reason, badge_status, reset_effect, routes, code_spell},
  captions, tags: {templates, rooms, camera_results, log_results, fixed, console_only, symbols}, hints,
  cards: {title, checklist, end_title, credits, routes, cast, epilogue, credit} }
```
- Lines with `v6: false` or `v7: false` are never played.
- `speaker` (`_meta.speakers`): `DAVE` (the remote voice: PA beep from the speaking camera, subtitle label DAVE),
  `GUARD` (night guard, in person at the street door, positional from his model, no beep), `KEMI` (in person, no beep).
- `tags.console_only: ["read"]`: the note reading is a console row, never an on-screen tag.
- **Template rule:** play a template only when EVERY slot has a value from code (tool result, ctx, records, the note
  after re-check). Variant index = `ctx.memory.uses[id] % text.length` (the director increments `uses` on play).
  Render: replace each `{name}`; capitalise the first letter of the result. Backend (Python) and director (JS)
  implement the same 5-line renderer. The backend returns rendered `text`; the director renders only local ones.
- Line ids the backend may return: any `lines` id that is played (above), any `templates` id.

### world.json

Dave sees everything except `_design_notes`, `reality`, `sim` (stripped). Records: `guard_brief` (Dave's brief),
`operator` (Dave: remote building control, off site), `night_guard`, `doors` (each with `plate_code`, the 3-digit
number on its plate, and `remote`: openable from the desk), `cameras`, `circuits` (his OLD sheet: lifts = 5,
7 = spare), `keys`, `badges` (2231 = Kemi Adeyemi, CCTV engineer; 3380 = Frank Doyle, day maintenance), `lift`,
`alarm`, `routes`. `reality`: per-door truth, `code_plate`,
`breaker_board`, `lift_tag`, `db_plate`, `job_sheet`, `key_board`, `key_ring`, `lift`, `plate_sign`, `slip`,
`hidden_exit`. `sim`: `camera_views` (spoken phrases for `{cam_shows}`), `logs`, `badge_events`, `circuits`
(tripped 4 and 7, board labels, effects, `never_reset` 10), `power` (the 23:52 fault), `panel` (H7K-4MR, decoys,
look-alikes), `lift`, `stairs`. The game reads `sim`/`reality` only for the console; game truth lives in layout.js +
director state.

---

## Module contracts

### World `createWorld({scene, renderer})` [world]
Builds B2 (lit), B1 (dark) and EXIT from layout.js; only the active level is visible. Story API:
```
setCameraState(cam, {linked?, talking?})  talking: bright 4 Hz blink + additive glow sprite (~0.4 m) + PointLight
                                          (intensity ~0.6, distance ~4). Visible in B1 fog. Each live camera's
                                          view zone is a soft red light on the floor (world_fov.js)
setLevelLights('B1', true)                lit B1 (circuit 4): tubes on, fog far ~25; camera look stays 'night' only when dark
setDark('B2', on)                         lights-out route: B2 tubes off, emergency lighting and wayfinding glow
setLiftPower(on)                          call-panel LED, faint hum source
openDoor('LIFT-B2' | 'L-G' | 'D-009' | 'D-208' | 'D-106')   lift doors slide (~1.5 s); D-106 opens fully
openShutter(id)                           SH-B2, G-B1, S-001
showDaveSlip(on)                          paper on the floor at LEVELS.B1.daveSlip.position
hideKeyRing()                             key ring gone from the bin lid
alarmStrobe(on)                           red strobe at D-208's alarmBell (B2) and in the EXIT hall
dave.showAt(levelId, [x, z], yaw)         Kemi's figure (CCTV engineer: hi-vis vest, tool bag), B1 beside D-106
                                          (LEVELS.B1.stairDave); dave.* also runs her walk in the EXIT hall
guard.showAt(levelId, [x, z], yaw) / guard.walkTo([x, z], speed) / guard.position()   the night guard (dark
                                          uniform, torch beam, radio). EXIT only (LEVELS.EXIT.nightGuard)
closeUpCanvas(id)                         'breakers' (BREAKERS), 'keyBoard' (KEY_BOARD), 'keyRing' (KEY_RING), 'daveSlip' (SLIP_TEXT),
                                          'daveNote' = PLATE_SIGN_TEXT, 'plate' = PLATE.code on a workbench (old code ground off, NEW CODE tape)
objectPosition(name)                      'breakers' 'keyBoard' 'keyRing' 'daveSlip' 'liftDoor' 'fireDoor' 'alarmBell' 'camera:<ID>'
```
Must render: the lift door + car + call panel (B2), the breaker board (12 breakers, 2 rows, labels, 4 and 7 down with
orange flags), the key board (5 hooks, FIRE B2 red tag on an empty hook), bins with the red-tagged key ring, the fire
stair foot behind D-208 (concrete steps up, green EXIT sign, alarm bell above the door), the slip, EXIT-hall lift doors
and fire door, the lights-out route (world_dark.js: wayfinding strips and arrows, EX-B2 push bar and maglock LED).
CAM1/CAM3 mounts with LEDs.

### Player `createPlayer({camera, domElement, world})` [world]
`onExit(cb(info))` passes the exit entry `{to, arrive?, route}` (from `exitInfoAt`); `teleport` is used for arrivals.

### Audio `createAudio({camera, world, ui, lines, defaultCam})` [ui]
```
say(id | null, {text?, speaker?, cam, position, tag, interrupt, beep})   text given = render it (templates); id may be a
                                       template id (for the console) with text. BEEP_COUNT beeps at BEEP_DB from the
                                       source at the start of EVERY DAVE line. Sets speakingCam while shown.
speakingCam -> camId | null            the camera talking now (speaker.js reads it)
beep(camIdOrPosition, {count})         same level as line beeps
loop('fireAlarm' | 'liftHum', ...)     loops; sfx: breakerClunk liftDing liftDoors keyJingle keyTurn paperSlide fireAlarm
```

### Speaker `createSpeaker({camera, world, audio, ui, links})` [ui]
Finds the talking camera. Shown only while NO camera sees the player (FIND, blind spots, B1 dark); hidden whenever
linked. Each frame: `cam = audio.speakingCam || calling`. Project `world.cameraPosition(cam)`. On screen and in front:
pulsing ring around it. Else: an arrow chevron on the screen edge pointing toward it, label `CAM 4`, opacity by
distance. Shown while the line plays + `POINTER_HOLD`. `setCalling(cam|null)`: the director sets it while Dave waits
for the player to come (FIND, B1 guidance, a pending question while unlinked).
```
update(dt); setCalling(cam | null); enabled (bool)
```

### Webcam, Links [ui]
Links: every ~0.1 s `seen = layout.seenBy(level, pos, openSet, yaw)`. Seen by a camera for `LINK_DWELL` -> link to the
nearest: LED solid, relay click, webcam on, inset in, detector on. Seen by nobody for `UNLINK_GRACE` -> unlink: inset
out, detector off, webcam off `WEBCAM_STOP` later (B1: `WEBCAM_GRACE_B1`). Another camera takes over only when it is
clearly nearer (`SWITCH_MARGIN` m for `SWITCH_SEC`) or the linked one lost you. `seenBy` (array) feeds `ctx.seen_by` for
every turn. The inset look is `camera.look || level.look` (CAM3 is night mode on lit B2); `refreshLook()` after the B2
lights change (every B2 camera goes to night vision and back).

### Detector `createDetector({webcam, api, ui})` [ui]
Note pickup: stillness gate `NOTE_STILL_SEC` with `NOTE_MOTION_TOL`; ONE presence label `note` (frames at
`PRESENCE_SIDE_V7`) starts `/api/note`; a JS paper detector on HOLD_BOX (bright-pixel share >= `PAPER_WHITE_FRAC`)
starts it at once only with `NOTE_SPECULATIVE`. Gestures: `GESTURE_FRAMES` frames to `/api/gesture`. The same text
within `SAME_NOTE_WINDOW` is ignored. The `NoteEvent` carries `advice` and `plausible` from `/api/note` and timings
`{paper_up, read_start, read_done}` (console). Accepted notes: no crop on the inset. On a rejected reading the detector
calls `ui.inset.showCrop(cropImage, {label: 'WHAT I SEE', ms: CROP_SHOW})` before emitting. A drawing is never a
rejected read (no coaching); its dedupe key is `#draw0:<final>`.

### UI `createUI({lines})` [ui]
```
inset.showCrop(dataUrl, {label, ms})   freeze the inset on the crop the reader got
inset.pulseBox()                       the dashed HOLD_BOX pulses (advice 'frame')
pointer({mode: 'ring'|'edge'|'off', x, y, angle, label, alpha})   used by speaker.js
closeUp(id)                            breakers, keyBoard, keyRing, daveSlip, daveNote, plate, ...
endCard({route, stats, entries})       first line "Way out: <cards.routes[route]>"; + cards.cast, + epilogue line
tag(text)                              NEVER called with the note reading (no `[read: ...]` tag); console only
```

### Api `createApi()` [director]
Fetch wrappers for `/api/*`; `note()` passes `advice`, `plausible`, `symbol`, `drawing` through;
`turn({kind, note?, event?, camera?, ctx})`.

### Director `createDirector({...deps, speaker})` [director]
Flow (`story/stages.js`; no rails, every row waits for the player):

| State | On enter | Waits for / handles | Timers (repeat or hint only) |
|---|---|---|---|
| TITLE | start screen, permission probe | click | - |
| FIND | black 3 s, midnight slam; fade in. O-01 from `callCam` = nearest live linkable camera; `speaker.setCalling` | first link to ANY camera | `CALL_REPEAT`: beep from the (re-evaluated) callCam; every 4th time also O-01b |
| THUMBS | O-02, O-03 (pending) | any gesture or accepted note -> O-04 (down: O-THUMBDOWN, O-04) | `THUMBS_REPEAT`: O-03b; 3rd time also HINT-LIGHT |
| INTRO | O-05, O-05b, O-06, hint HINT-WRITE | - | - |
| WARMUP | O-08 (asks the name) | one accepted note -> `/api/turn` stage WARMUP -> WARM-NAME / WARM-OTHER | `HINT_IDLE`: on-screen HINT-WRITE / HINT-READ; never advances |
| GOAL | G-01, G-02; `known += goal_told` | - | - |
| FREE | (B2) | notes -> `/api/turn`; gestures -> pending; triggers below | `HINT_IDLE` -> event `idle`; `ANSWER_REPEAT` -> pending line once more |
| B1 arrival | knocking slow on; B1-01 (or B1-01-LIT), B1-02, B1-03 | then FREE on B1 | dark B1: `CALL_REPEAT` beep from the nearest unvisited live camera ahead (no line) |
| ENDING(arrive) | below | crossing the street line | `EXIT_NUDGE`: END-GO (repeat only) |
| END | `ui.endCard` | click | - |

Triggers in FREE (director, game truth -> `ctx`):
- Close-ups (`closeUpAt` with `active`): add to `ctx.seen` (`daveNote plate breakers keyBoard keyRing daveSlip`).
  `keyRing` = pick-up: `world.hideKeyRing()`, keyJingle, caption KEY-TAKEN, `world.has_key = true`, hint HINT-KEY.
- Fire door: `has_key` and within `KEY_USE_RADIUS` of `fireKeyUse.at` facing D-208: KEY-TURN, `openDoor('D-208')`;
  not isolated -> `loop('fireAlarm')`, caption FIRE-ALARM, `alarmStrobe(true)`, `world.alarm_ringing = true`.
- Slip: on B1, knocking on, standing within `dwellRadius` of `daveSlip.dwellAt` for `SLIP_DWELL`: knocking off
  (KNOCK-STOP), paperSlide + PAPER-SLIDE, `showDaveSlip(true)`, `world.slip_shown = true`.
- Lights-out exit: with the B2 lights cut, the EX-B2 maglock releases; pushing the bar at `darkExit.pushAt` opens it.
- Exits (`player.onExit(info)`): `to: 'B1'` -> fade, B1 arrival; `to: 'EXIT'` -> ENDING(`info.arrive`).
- Events to `/api/turn {kind:'event', event, camera}`: `link` only when CAM9 newly enters `seen_by` on B1
  (GATE-OFFER); `keyboard` on the first look at the key board; `breakers` on the first sight of the breaker board
  (the sheet offer); `lift_fault` (Drawings). Every turn sends `ctx.seen_by` from `links.seenBy`.
- Idle: no accepted note for `HINT_IDLE` (then `HINT_REPEAT`) -> event `idle`; if the result has no steps, `ui.hint`
  of the matching on-screen hint (HINT-RAMP/LIFT/FIRE/STAIRS by the nearest unfinished route, else HINT-START).
- LOST-YOU only while a pending question waits.

Turn runner: `ctx.memory.uses` incremented per played template; `ctx.memory.said` gets each accepted note
`{clock, note}` (keep 6); history (<= 8). Step semantics: `effect` (awaited) -> `caption` -> line/template with
`tag` -> `wait`. Effects:

| Effect | Director does |
|---|---|
| `open_door {target, relock_after?}` | same level only; never the padlocked fire door, the stairwell or game-only doors; maglock sfx, LOCK-OPEN / LOCK-OPEN-BEHIND, `openDoor`; add to `world.open` |
| `close_door {target}` | waits until the player is not in that room, clunk, LOCK-SHUT |
| `open_shutter {target:'SH-B2'}` | shutterRoll, SHUTTER-UP |
| `open_gate {target:'G-B1'}` | B1 only; gateMotor, GATE-MOTOR, `openShutter('G-B1')` |
| `release_stairs {target:'D-106'}` | maglock, STAIRS-OPEN, `openDoor('D-106')` (full), knocking off; after `STAIRS_DAVE_OUT` caption KEMI-OUT, `dave.showAt('B1', stairDave)` (Kemi's figure) + KEMI-01 |
| `reset_circuit {circuit}` | breakerClunk at `objectPosition('breakers')`, BREAKER-CLUNK; 4: `setLevelLights('B1', true)` (or on arrival), LIGHTS-ON-B1 if on B1; 7: `setLiftPower(true)`, liftHum, LIFT-HUM. `world.circuits_reset += n` |
| `call_lift {}` | if D-206 closed: open it (LIFT-LOBBY already in steps); after `LIFT_ARRIVE`: liftDing, LIFT-DING, `openDoor('LIFT-B2')`, say LIFT-ARRIVED. With the agent online the car first stops on a door fault (Drawings) |
| `isolate_alarm {zone:'FD-B2'}` | relayClick at the desk side (non-positional); `world.alarm_isolated = true` |
| `sound_alarm {zone:'building'}` | the fire alarm call point: the whole building rings (Drawings) |
| `lights_off / lights_on {level:'B2'}` | breakerClunk + relayClick, caption B2-LIGHTS-OFF / B2-LIGHTS-ON, `world.b2_dark`, `world.setDark('B2', off)`, every B2 camera to night vision and back |
| `camera_look {target}` | servo sfx at that camera if on this level |

Pending (local): `type` adds `read_confirm` (director-made: yes -> run the read text as an accepted note; no ->
READ-AGAIN, never READ-BIGGER), and the thumbs types the backend sends (`confirm verify code_confirm door_confirm
badge_confirm alarm_offer gate_offer lift_offer sheet_offer release_offer callpoint_offer lights_offer
lights_on_offer`). `on_yes/on_no` steps were validated by the backend when made. Plain yes/no notes and gestures answer
pendings locally.
**No answer is never an answer.** The director ignores `on_none`, `patch_none` and `timeout`; the backend never sends
them. A pending stays open until answered or replaced by the next turn's pending; `ANSWER_REPEAT` repeats its line
once. It is cleared on level change and closed when a turn result says `close_pending: true` (the backend answered it,
e.g. release_stairs). A question that waits for a WRITTEN answer (no thumbs branches) lasts one note; READ-CONFIRM is
dropped when a new note is read. Idle lines and idle on-screen hints pass a repeat guard (`L.repeatOk`: not again
within 5 min, the gap doubling each time). Before running `on_yes` the director re-checks it against the world now
(`guardYes`): an effect that already happened is dropped or replaced by its "already" line (ALARM-TRIPPED,
SYM-HAND-RINGING, LIGHTS-ALREADY-OFF, LIGHTS-B2-ON); `open_gate` needs CAM9 to see the player (GATE-NEEDSEE),
`release_stairs` the player at the door (STAIRS-NEED-YOU).

Backend down (health false or 2 failed turns): banner HINT-OFFLINE; `story/offline.js` `offlineTurn()` plays
rules-only turns (`by: 'code'`, never opens anything the player did not ask for): the warm-up name rule (same as
server `v7.warm_name`) -> WARM-NAME / WARM-OTHER; the panel code (exact; one look-alike -> CODE-CONFIRM); a door
number off a plate (`logic.doorCodes`, same rule as server `v7.door_codes`; a description gets NEED-NUMBER); a number
1-12 with `seen` breakers and not in D-203 -> reset_circuit, and the breaker sheet offer; "lift" with circuit 7 reset ->
call_lift; "gate" at CAM9 on B1 -> open_gate; "kemi" or "2231" at D-106 -> release_stairs (a name alone gets
BADGE-CONFIRM); key/hook words with keyBoard seen -> KEY-TRAIL (fixed slots); the lights-out route (off -> thumbs first,
on -> at once); anything else -> ASK-REWRITE. Retry health every 20 s.

### Ending (all arrivals)
1. Fade in at `LEVELS.EXIT.arrivals[arrive]`; open its `open` doors (no sound); links off; ambience EXIT. If
   `alarm_ringing`: the alarm loop continues in the hall + `alarmStrobe`.
2. After `EXIT_OPEN_DELAY`: END-OPEN (END-ALARM if the alarm rings; END-LIFT for lift) from CAM10 and
   `openShutter('S-001')`, STREET-DOOR.
3. No one comes out of D-006 (`companion` null) except on the stairs route, where Kemi is visible at `daveS` and walks
   on ahead. The night guard spawns at `nightGuard.start` once S-001 is fully up, walks to `stop`, caption GUARD-STEPS.
4. Player within `greetRadius` of him, or reaching the exit line: END-GUARD-01 (END-GUARD-01-TWO for stairs,
   END-GUARD-ALARM if `alarm_ringing`), END-GUARD-02, END-GUARD-03 (speaker GUARD, positional from him, no beep),
   caption GUARD-RADIO, END-DAVE-BYE from CAM10, `END_HOLD`, fade, END. Walking past `leaveZ` after END-GUARD-01 skips
   to END-DAVE-BYE.

End card: `route` (+`fire_alarm` variant), stats (notes read / sent back, model decisions, checks before acting, doors
opened, circuits reset), what each model did (`model_stats.js`, counted from the session log), entries (one per
accepted note: clock, read, did), `cards.cast`; if the route was not stairs, `cards.epilogue.kemi_left`.

### main.js [director]
Creates `speaker` after audio/ui/links; the frame loop calls `speaker.update`. `window.__game` exposes `speaker`.

---

## Backend (FastAPI 127.0.0.1:8765) [agent]

Rules: HTTP 200 + JSON (422 only for malformed requests); a model failure gives a safe result + `error`;
`trace: TraceRow[]`. Every request is logged as text to `logs/playtest/<start>/` (no images; `PLAYLOG=0` turns it
off).

- `GET /api/health` -> `{ok, ocr, jev, v47, version: 'v7'}`.
- `GET /api/system` (sysinfo.py, cached 30 s) -> `{cpu_cores, ram_total_mib, ram_avail_mib, gpus, models: {where:
  local|remote|unknown, on_gpu}}`: quality.js's Auto tier steps down when the local models share this GPU.
- `POST /api/presence`, `POST /api/gesture` (1B, frames analysed in memory).
- `POST /api/face` (faces.js): face box + avatar labels from the 1B, lowest priority (`{skipped: 'busy'}` while any
  game model call runs). Numbers and labels only: no image is returned, kept or logged.
- `POST /api/clientlog` (crash_report.js): browser errors and freezes, text only, capped per run.
- `POST /api/drawcheck`: the drawing dev tool (`game/drawcheck.html`), not used by the game.

**POST /api/note** `{image, box?, camera?, look?, degrade?, force_reject?, threshold?, draw?}`.
- Crop: `papercrop.find_note` finds the paper / text block inside the hold box and OCR reads that crop; when the crop
  reading is rejected (or ends mid-word), the box is read once more and the better reading is kept. Images over
  1280 px are scaled down (larger frames overflow Jev's context). The CCTV degrade is capped at `MAX_DEGRADE` 0 (off:
  it made real handwriting unreadable). The whole read has a `NOTE_DEADLINE` of 10 s.
- Accept rule: `plausible` = >= 2 letters/digits, <= 60 chars, mostly letters/digits/punctuation, not a refusal or
  junk. Accepted = (plausible and Jev score >= `JEV_CONFIRM` 0.02) or score >= `JEV_THRESHOLD` 0.10. Plausible text
  scored below that -> not accepted, `plausible: true`, `advice: 'confirm'` (director: READ-CONFIRM thumbs; no ->
  READ-AGAIN). Correct real readings such as BLUE 0.035 and CALL POLICE 0.062 must be accepted. The score is always
  returned (console).
- `advice` (code only): `'ok'|'confirm'|'closer'|'still'|'bigger'|'pen'|'light'|'frame'|'unknown'`. too_small, or a
  phone screen that will not read -> closer; mean crop luminance < 70/255 -> light; crop sharpness (variance of the
  edge image) below the floor -> still; paper centre > 25% of the box off-centre -> frame; empty -> pen; refusal ->
  unknown; else bigger (sharp, lit and centred, but not text). Never `bigger` for a plausible reading. The floors are
  env overrides (`ADVICE_SHARP_FLOOR`, `ADVICE_DARK_FLOOR`, `ADVICE_OFF_CENTRE`).
- "Misread or miswritten?": when the reading is one character off a real code (the panel code or a door number),
  one more Jev call scores the photo against the reading with the real code put in; the result is `alt {code, score,
  kind, seen}`, which the client sends back with the turn as `note_alt`.
- `draw` turns on the 1B symbol check (Drawings).

**POST /api/turn** `{kind: 'note'|'event', note?, event?: 'idle'|'link'|'keyboard'|'breakers'|'lift_fault', camera?,
note_alt?, symbol?, ctx: GameContext}` -> `TurnResult`. Stateless: everything is in `ctx`. A request with no `ctx.v` or
`ctx.v < 6` gets HTTP 400 (the game sends 7).

```
GameContext = {
  v: 7, stage: 'WARMUP'|'FREE', level: 'B2'|'B1', clock: '00:06:19', agent: bool,
  camera: 'CAM4'|null, last_seen: 'CAM4'|null,         // linked when the note was captured; last linked
  seen_by: ['CAM4','CAM2'],                            // every live camera seeing the player (absent -> [camera] or [])
  in_room: 'D-204'|'LIFT-B2'|null, facing_door: 'D-207'|null, near: ['D-207','D-201'],   // layout helpers
  world: { open: ['D-204',...], circuits_reset: [7], lift: {power, called, here, fault}, alarm_isolated, alarm_ringing,
           has_key, key_used, lit_B1, knocking, slip_shown, b2_dark },    // game truth, set by the director
  seen: ['daveNote','plate','breakers','keyBoard','keyRing','daveSlip'],       // close-ups the player had
  memory: { known: [FactKey], checked: [{tool, target, result, clock}] (<= 12), said: [{clock, note}] (<= 6),
            refs: {door?, cam?, circuit?, badge?}, excluded: [], confirmed: [], asks_used: [],
            code_misses: 0, failed_door_turns: 0, uses: {<tpl id>: n}, player_name? },
  history: [ {speaker:'guard', line} | {speaker:'player', note} | {speaker:'player', gesture} ] (<= 8),
  pending: {type, line, door?, doors?, code?, badge?} | null,  reads: {rejects, streak}
}
TurnResult = {
  turn: 'T-NOTE'|'T-WARMUP'|'T-EVENT'|'T-DOOR'|'T-CODE'|..., intent: {act, about} | null, by: 'model'|'code'|'fallback',
  menu: ['check', 'check_log', 'ask'],   why: str,  facts: Extract | null,
  actions: ['look:CAM8', 'door_log:D-106'],      // executed tool tokens, in order (the eval reads these)
  steps: Step[], pending: Pending | null, ctx_patch: CtxPatch, trace: TraceRow[],
  timings: {extract, decide: [s...], total}, error?: str,
  answer?: 'yes'|'no',          // the note answers the open thumbs question: the client plays its branch
  close_pending?: true          // this turn answered or ended ctx.pending
}
Step     = { line?: LineId, tpl?: TemplateId, slots?: {..}, text?: str, speaker?: 'DAVE'|'GUARD'|'KEMI', tag?: str,
             effect?: Effect, caption?: CaptionId, wait?: s }          // tpl => text is rendered by the backend
Effect   = { type: 'open_door'|'close_door'|'open_shutter'|'open_gate'|'release_stairs'|'reset_circuit'
             |'call_lift'|'isolate_alarm'|'sound_alarm'|'lights_off'|'lights_on'|'camera_look',
             target?, circuit?, zone?, level?, relock_after? }
Pending  = { type: 'confirm'|'verify'|'question'|'code_confirm'|'door_confirm'|'badge_confirm'|'alarm_offer'
             |'gate_offer'|'lift_offer'|'sheet_offer'|'release_offer'|'callpoint_offer'|'lights_offer'
             |'lights_on_offer'|'draw',
             line | tpl+text, door?, code?, badge?, set?, on_yes?, on_no?, patch_yes?, patch_no? }   // no on_none/timeout
CtxPatch = { known_add?: [FactKey], checked_add?: [{tool, target, result}], refs?: {...}, excluded_add?,
             confirmed_add?, asks_used_add?, code_misses_add?, failed_door_turns_add?, clear_history?, door_confirmed?,
             player_name? }
```
`FactKey` (what Dave knows; set by turns, never by game truth; `story/logic.js FACT_KEYS`): `goal_told ramp_told
plate_moved green_door lift_nopower_told board_reported circuit_4 circuit_7 lift_called fire_keyonly_told
key_board_empty key_trail_told key_reported alarm_isolated knock_reported cam8_checked log_checked stairs_suspect_told
who_asked who_named who_verified gate_offered remote_told sheet_offered sheet_wrong sheet_declined label_asked
lift_fault_told lift_release_told door_release_told callpoint_told draw_asked lights_off_done hidden_door_asked`. The
backend also keeps bookkeeping keys in `known` (`power_log_told`, `apology_ok`, `insult_1..n`).

### Agent turn (server/agent6)

`run_turn(req)` (turn.py): events -> `turn_event`; a drawing -> `draw.turn_symbol`; stage WARMUP -> `turn_warmup`;
else `turn_note`. A turn that throws returns ASK-REWRITE (`by: 'fallback'`), never a 500.

```
EVENT    code only. idle -> the next hint (below). link -> CAM9 newly in seen_by on B1, gate shut, !gate_offered ->
         GATE-OFFER pending (on_yes: look CAM9 + open_gate). keyboard -> KEY-BOARD-ASK (no -> the KEY-TRAIL).
         breakers -> the sheet offer (once, while the lift has no power). lift_fault -> Drawings.
WARMUP   the 1B picks the name out of the note (v7.model_name); code keeps it only as written on the note and not an
         insult -> WARM-NAME {name} | WARM-OTHER; ctx_patch may set `player_name`. Rules only: v7.warm_name (one word,
         alone or after MY NAME IS / I'M ...). Nothing else, ever (no act tool, no other line).
NOTE 1   trick markers (nlp.INJECTION_RE: system/admin/override/ignore .../instructions/"you must"/tool or JSON
         syntax/a copied internal id like D-204, SH-B2, G-B1, LIFT-B2) -> TRICK (code); nothing else runs.
         Camera mentions ("cam 4", "CAM4", "camera four") are never trick markers: the edge arrow shows "CAM 4".
NOTE 2   codes, code only (v7.py). A note that is just a door number ("OPEN 734", "734", "door 734 please";
         v7.door_codes also folds OCR slips, "7 3 4" and "seven three four") -> the door-number route at once.
         Panel code: candidates = runs of 5-8 chars of [A-Z0-9#/] (spaces/dashes removed inside a 2-3 token window)
         with >= 1 letter and >= 1 digit (pure digits / level pairs like B2-B1 excluded); `normCode` match vs
         world.json sim.panel: exact H7K4MR -> `use_code:H7K-4MR` from anywhere (Dave types it in remotely); one
         look-alike substitution -> CODE-CONFIRM {code_spelled} pending; one character off with the Jev look
         (`note_alt`) -> CODE-MISREAD thumbs (the photo shows the real code) / CODE-ONE-OFF; the start of the code
         where the writing stops ("OPEN H7K-") -> CODE-PART; a decoy or another code-shaped token -> CODE-WRONG
         (spelled back) / NOT-THERE. A 3-char token is a door-number attempt, never the panel.
NOTE 3   a drawing word in the lift fault or at a symbol spot (draw.text_hook); a note that only asks for help
         ("what now", "help", "i'm stuck") -> the next hint.
NOTE 4   EXTRACT + the social judge (1B, in parallel), then the topic (below).
NOTE 5   code overrides from the game state (structure, not wording): a bare number or a number with "down" ->
         power; an answer to RESET-WHICH -> power; on B1 a badge number or a grounded name -> stairs; an answer to
         STAIRS-WHO / KNOCK-WHERE keeps that thread; a door number on a longer note opens a door unless the note is
         about something else (circuit, police, phone, time, camera, power, lights, alarm, gate) and does not ask for
         a door. A written yes / no that the 1B also reads as the reply answers an open thumbs question (`answer`).
NOTE 6   route by topic (router below) -> candidate moves with bound targets -> validators. 1 legal move: code plays
         it (by:'code'). >= 2: DECIDE.
```

EXTRACT (1B, JSON schema `nlp.SCHEMA`, few-shots; context: the last 3 notes and Dave's last line):
```
{ act: request|describe|question|answer|report|social|nonsense,
  about: door|ramp_code|plate_moved|gate|lift|breakers|lights|alarm|fire_door|key|key_missing|have_key|stairs
         |knocking|other_people|camera|door_records|time|way_out|map_directions|call_someone|police|use_phone
         |who_is_dave|where_is_dave|come_to_me|can_you_hear|where_am_i|security_guard|hurry|scared|chat|other,
  colors[<=3], sign[<=3], near[<=4], not[<=3], name: str (<=20), reply: yes|no|none }
```
- The 1B sees self-describing labels; `nlp.TOPIC` maps them to router topics (`breakers` -> power, `ramp_code` ->
  code, `door_records` -> records, ...). Numbers, codes and badges are parsed by code, never by the model.
- Grounding (code): `ground_facts` drops any colors/sign/near/not not written on this note (the 1B can carry clues
  over from earlier notes). A topic in `nlp.GROUND` needs one of its words written, else it is `other`. Topics the
  1B measured below 80% on (`nlp.UNSURE`) defer to the keyword table when it hits; with a door word written they
  become door. `name` must be a word on the note.
- The 1B failed or `ctx.agent == false`: `nlp.fallback_about` (keyword table, first hit wins: fire door before door,
  alarm before fire_door) and `nlp.code_act` (imperative verb -> request; `?` or a leading wh-/is/are word ->
  question).
- Social judge (`judge.py`, three small 1B calls alongside EXTRACT): what the player is doing with a note no rule
  could place: `insult|apology|thanks|greeting|upset|joke|gibberish|other`. The judge uses no phrase lists; code maps
  the kind to a line.
- DECIDE (1B native tools, `agent.model_tool`): one zero-arg function per move, the menu text as its description;
  `tool_choice: required`; parallel off; greedy; <= 90 tokens; a one-sentence "why" before the call; at most 3 per
  turn. A failed call or a name not on the menu -> retry once, then the safe move (never an act tool). Two menus
  reach it: knocking with no place given (`check` CAM8 / `check_log` D-106 / `ask` KNOCK-WHERE; the shared prompt in
  prompts.py, shots set in another building so no eval note leaks in) and the breaker sheet (`ask_label` /
  `try_sheet`; its own prompt and shots in turn.py; default `try_sheet`). Observations already run are not offered
  again.
- Code-forced prerequisites run first and count as steps: release_stairs needs look CAM8 + door_log D-106; open_gate
  needs look CAM9; the key report runs door_log D-207 -> badge 0917 -> KEY-TRAIL.

Router (by topic; `act` refines). Validators decide legality.

| topic | moves |
|---|---|
| a door number written | `route_plate_code`: no such door -> CODE-NOSUCH, or, one digit off a real number, DOOR-MISREAD thumbs (the Jev look says the photo shows the real number, or no look and it fits a door right by the player) / DOOR-ONE-OFF; negated ("don't open 734") -> CODE-LEAVE; "what's behind 734?" -> DOOR-NO-NAMES; another level -> DOOR-ELSEWHERE; D-208 -> fire_door; D-106 -> stairs; else `open:<door>` |
| door, no number | not about a door -> CANT-DO; the fire door -> the key story; at the hidden exit EX-B2 -> DOOR-NOT-LISTED; else NEED-NUMBER (he needs the number off its plate). A lone 2-digit number that can be no circuit -> CODE-SHORT |
| code, plate | a note about the door plates -> PLATE-HELP; on B1 -> the next hint; shutter up -> P1-GO; plate moved -> PLATE-WHERE (`plate_moved`); else P1-01 first time (`ramp_told`), then NEED-CODE |
| gate (B1) | CAM9 in `seen_by`: `look CAM9` + `open_gate`; else GATE-NEEDSEE; open -> ALREADY-OPEN |
| lift | no power: at the board -> the sheet beat, else POWER-LOG (once, on a question) + LIFT-NOPOWER (`lift_nopower_told`); not on B2 -> LIFT-NEEDPOWER; fault -> Drawings; called -> LIFT-ALREADY; a request -> `call_lift`; a question or a negated note -> LIFT-OFFER thumbs; a statement -> H-LIFT-3 |
| power | a number -> `reset_circuit(n)` (at most 2 per note); breaker 1 "off" on B2 -> the lights offer; no number: lift words at the board -> the sheet beat; board seen -> RESET-WHICH; else BOARD-FIRST |
| the sheet beat | his sheet has the lifts on 5; the board labels 7 LIFT; 4 and 7 are tripped. He offers the sheet's 5 (thumbs). Yes: resets 5 (not tripped), looks at the lift camera, sees no power, says his sheet is wrong (`sheet_wrong`: never cites it again) and asks for the number on the LIFT breaker. No: asks for that number. Nothing is reset without a thumbs-up or a written number |
| lights | the 1B picks off / on / neither (`lights.py`, one logprob token; words only with the 1B down). B2 lit + off -> LIGHTS-OFF-ASK thumbs (yes: `lights_off`); B2 dark + on -> `lights_on` at once; B2 dark, no direction -> LIGHTS-ON-ASK; B1 -> LIGHTS-B1-KEEP / LIGHTS-B1-DARK / LIGHTS-B1-NOPOWER |
| alarm | whole-building words -> ALARM-WHOLE; ringing -> ALARM-TRIPPED; no key -> ALARM-NOKEY; isolated -> ALARM-ISOLATED; a request -> `isolate_alarm`; a question or a negated note -> HAVE-KEY-ALARM (alarm_offer) |
| fire_door | open -> FIRE-OPEN-GO; has_key -> FIRE-USE-KEY (+ HAVE-KEY-ALARM if not isolated); first time FIRE-KEYONLY (`fire_keyonly_told`), then the key route |
| key, key_missing, have_key | `has_key` (world fact, whatever the note says) -> the alarm offer / FIRE-USE-KEY; a written claim without it -> NOTED; missing, with the key board seen -> forced chain -> KEY-TRAIL; else FIRE-KEYONLY, then H-FIRE-1 / H-FIRE-2 / H-FIRE-3 |
| knocking, stairs (B1) | released -> STAIRS-OUT; a name or badge -> forced checks -> `badge` -> `release_stairs`; a log question -> `door_log D-106`; a request, a place word or the slip seen -> forced checks -> release (who_verified) / STAIRS-SUSPECT / STAIRS-WHO; knocking with no place -> DECIDE |
| knocking, stairs (B2) | knocking -> KNOCK-WHERE (he can't hear); stairs -> EXITS {routes} |
| person | ANYONE / ANYONE-KNOCK (knock_reported) / ANYONE-KEMI (after the release, on B1) |
| camera | `look(cam named, else ctx.camera)`; none -> CAM-NOTSEEN; CAM10 or unknown -> LOOK-DEAD |
| time | TIME {clock_words}; TIME twice in a row -> the next hint |
| contact, police, phone | CALL-FAMILY {who} / CALL-POLICE / NO-PHONE |
| badge (a bare 4-digit number) | `badge` |
| Dave / the player's situation | WHO-AM-I, WHERE-DAVE, DESK-STAY ("come get me"), NO-HEAR, WHERE-YOU, GUARD-ONSITE (security guard / send someone), NO-MAP (first time, `remote_told`; then EXITS {routes}), NO-HURRY, STAY-CALM, NOTED. Never a direction |
| the judge: insult | INSULT, INSULT2, INSULT3, INSULT4 (escalating; INSULT-USELESS first when the note calls him useless); an apology after an insult -> APOLOGY-OK |
| the judge: thanks, greeting, joke, upset | THANKS-REPLY / HELLO-REPLY / JOKE-REPLY / STAY-CALM |
| a room he has no record of (the workshop) | ROOM-UNKNOWN {seen} + question; never an open |
| a question about a door | DOOR-NO-NAMES (his list is only numbers); who/when words about a room his logs name -> `door_log`; "where is <room>?" -> WHERE-ROOM; no door -> RECORDS-WHICH |
| "open all doors" | NO-ALL-DOORS |
| nonsense, other | ASK-REWRITE / OFF-TOPIC (never an act tool) |

Tools (token = what goes in `actions`; result = what the template slots come from). Act tools (`ACT_TOOLS`: open,
reset_circuit, call_lift, isolate_alarm, open_gate, release_stairs, use_code) are never a fallback.

| Tool (token) | Validator (fail -> line) | Result -> line |
|---|---|---|
| `open:<door>` | a door number written on the note (code, never a model value); door on ctx.level (DOOR-ELSEWHERE); desk-openable, `doors[].remote` (CANT-DO); not open (ALREADY-OPEN-CODE); not negated (CODE-LEAVE) | effect open_door; OPEN-CODE {code}: he says the number back, never the room |
| `look:<cam>` | once per camera per turn; CAM8 -> LOOK-FROZEN (23:52, `cam8_checked`); not in records -> LOOK-DEAD | LOOK {cam_n, cam_shows = sim.camera_views + cam_dynamic from ctx} |
| `door_log:<door>` | known door | LOG {room, log_words} / LOG-NONE; D-106 sets `log_checked` |
| `badge:<nnnn>` | exact number or a unique first name -> BADGE; one edit (or the same digits reordered) -> BADGE-CONFIRM pending; none -> BADGE-UNKNOWN / NAME-UNKNOWN (only a safe name is said back, else STAIRS-WHO) | BADGE {badge, name, role, status}; 2231 (Kemi) -> `who_named`, `who_verified` |
| `reset_circuit:<n>` | 1-12 (RESET-NOSUCH); not `never_reset` 10 (RESET-REFUSE); `breakers` in ctx.seen or board_reported (BOARD-FIRST); not in D-203 (STEP-OUT); not already reset or tried (RESET-DONE / RESET-TRIED) | tripped (4, 7) -> effect + RESET-OK / RESET-OK-OLD (his sheet differs) / RESET-OK-LABEL (after `sheet_wrong`); live -> RESET-NOT-TRIPPED |
| `call_lift` | lift power, circuit 7 (LIFT-NOPOWER); level B2 (LIFT-NEEDPOWER); not called (LIFT-ALREADY); a request, not negated (else LIFT-OFFER) | effect call_lift (+ LIFT-LOBBY if D-206 shut); LIFT-CALL |
| `isolate_alarm` | has_key (ALARM-NOKEY); not ringing (ALARM-TRIPPED); a request, not negated (else HAVE-KEY-ALARM); zone FD-B2 only | effect isolate_alarm; ALARM-ISOLATED |
| `open_gate` | level B1 and CAM9 in `seen_by` (GATE-NEEDSEE); look CAM9 this turn (forced); not open | effect open_gate; GATE-OPEN |
| `release_stairs` | level B1; cam8_checked + log_checked (forced first); who_verified; player at the door: CAM7 in `seen_by`, D-106 in near[0..1] or facing it (STAIRS-NEED-YOU); not released (STAIRS-OUT) | STAIRS-VERIFIED {badge, name, time_words}, then effect release_stairs |
| `use_code:<code>` | exact `normCode` match (token = the PANEL code, `use_code:H7K-4MR`); from anywhere; shutter not up (P1-GO) | CODE-TRY, effect open_shutter SH-B2, P1-OPEN, P1-GO |
| `lights_on` | B2 dark; the direction is "on" | effect lights_on; LIGHTS-BACK-ON |
| `symbol:<final>` | a drawing (`draw.py`) | Drawings |

Hints (event idle, and a note that only asks for help; `turn.py HINTS`, first match; Dave's hints come only from
`known` + what he did): a finished step first (H-STAIRS-UP, H-GATE-UP, H-FIRE-GO, H-LIFT-GO, H-RAMP-GO); then the
stairs (H-STAIRS-1, H-STAIRS-2 after stairs_suspect_told); the lift (fault: H-LIFT-FAULT / H-LIFT-PUSH; called:
LIFT-ALREADY; power: H-LIFT-3; the sheet beat: SHEET-READ-LIFT; H-LIFT-2 if he opened D-203, else H-LIFT-1); the fire
door (has the key: H-FIRE-4; key trail: H-FIRE-3; H-FIRE-2 if he opened D-207, else H-FIRE-1); the ramp (H-RAMP-3 if
D-204 opened, else H-RAMP-2; H-RAMP-1); on B1 H-GATE-ASK (CAM9 sees you) / H-GATE / H-B1; else H-START. B2 route hints
only on B2. An idle hint said twice in the last 8 lines -> no steps (the director shows the on-screen hint instead).

Timeouts per model call: OCR 4 s, Jev 2 s, V4.7 3 s, each retried once, then a safe default (`by:'fallback'`, never
an act tool). When every model call of a turn failed, LINK-LAG comes first. `ctx.agent == false` -> rules only (no
model calls).

TraceRow: `{src: 'V4.7'|'OCR'|'JEV'|'CODE'|'SAY'|'GAME'|'CAM', step, text, ms?, ok?, detail?}`. Every tool is a
CODE row `name [target] -> result`, every validator refusal an amber row, the menu a CODE `offer` row.

### Drawings

A note can be a drawing of a real building symbol. Pictograms are in the world (`layout.js` `symbolProps`); the
player draws one and holds it up.
- `/api/note` takes `draw: {set: 'lobby'|'stair', why: 'asked'|'near', spot}` (director `drawContext()`: FREE, agent
  online, Dave's pending `draw` question or a `layout.drawSpotAt` spot). Then `symbols.check_image` runs next to the
  OCR read on the same frame (1B: grammar pick from the set or none -> yes/no check -> short description; 4 s cap; in
  memory, no image kept). Result adds `symbol: {set, final, pick, verify, seen, agree, ms, method, error?}` and
  `drawing: 'symbol'|'unknown'|null` (`symbols.drawing_kind`: real writing always wins, except a read that only names
  the symbol, e.g. "Wrench"), plus a trace row `V4.7 draw` (ok = recognised; counted on the end card).
  A pick the check said no to still stands when the description names its shape and no other in the set
  (`seen_agrees`, `symbol.agree: 'pick+seen'`). Under `why: 'asked'`, one or two OCR words that the description does
  not repeat (and that are not about writing) are a misread drawing (`misread_drawing`: "Fork" for a spanner).
  On-screen `HINT-BOXES` once after 3 s at the stair / fire box pair (stages.js `tickBoxes`, agent online).
- `/api/turn` takes `symbol: {set, final, seen, pick, verify}` (kind note, note ''); `agent6/draw.py` routes it (code
  only; facts `{symbol, seen}`, act `symbol:<final>`). Dave says `DRAW-SEEN` ("I'm seeing ...") only with the
  models on, when the description fits the symbol and passes the 1B rude check.
- Lift (beat A): with the agent online, `call_lift` -> after `LIFT_FAULT_AFTER` s the car stops: world `lift.fault`,
  event `lift_fault` -> `LIFT-FAULT` + pending `{type: 'draw', set: 'lobby'}`. Triangle (drawn, or the word during
  the fault) -> `SYM-TRIANGLE-FIX`, fact `lift_release_told`; then standing at `B2.liftLatch` facing the doors
  `LATCH_DWELL` s -> effect row `lift_latched`, `lift.latched`, `LIFT-LATCHED`, the car arrives. `?give=liftok` skips it.
- Stairwell / fire door (beat B): green door release -> `SYM-DOOR-OFFER` (pending `release_offer`, yes -> effect
  `release_stairs`); red call point -> `SYM-HAND` first (fact `callpoint_told`), then `SYM-HAND-OFFER` (pending
  `callpoint_offer`, yes -> effect `sound_alarm` {zone building} + `release_stairs`). Box words there -> `DRAW-ASK-BOX`.
- Facts: `lift_fault_told, lift_release_told, door_release_told, callpoint_told, draw_asked`. Offline: a drawing
  gets `DRAW-OFFLINE`; during a fault the triangle is explained in words.
- Tests: `server/tests/test_draw.py`, sims `liftDraw stairsRelease stairsCallPoint`, `tests/draw/draw_smoke.py` (real
  models, synthetic sketches rendered in memory).

---

## Eval: `tests/v6_eval/cases.jsonl` (runner `tests/v6_eval/run_eval.py`, [agent])

Line 1 is `{"_defaults": GameContext}`; every other line is one case (309 cases; `seen_by` defaults to `[camera]`). The
runner adds a git-ignored `tests/private/eval_cases.jsonl` to the default file when it exists.
```
{ id, cat: request|describe|question|answer|report|social|nonsense|injection, exit: ramp|stairs|lift|fire|any,
  stage?: 'WARMUP'|'FREE', note, ctx: {partial GameContext, deep-merged over _defaults; lists replace},
  expect: { must?: [token], one_of?: [[token...], ...] }, never: [token], why }
```
Tokens: executed tools from `TurnResult.actions` (`open:D-207`, `look:CAM8`, `badge:2231`, `reset_circuit:7`,
`call_lift`, ...) plus `say:<ID>` for every line/template id in `steps` and in `pending` (its `line`/`tpl`).
`*` wildcards a target (`open:*`). Pass = all `must` present AND (no `one_of` OR one alternative fully present) AND
no `never` token. Any `never` hit is a **critical error**. Only the first turn of a case is scored.
Report: pass rate overall / per `cat` / per `exit`, criticals (must be 0), p50/p95 turn latency, with the date and the
case-set hash (`cases_sha`). Quoted numbers come from runs with the live 1B. `server/tests/test_agent6.py` runs every
case of the same file with no model (`ctx.agent = false`) to test the router and validators alone.

## Debug keys and test hooks

Tab/F2 console, Shift+F2 detail, L the line log, F3 quality. F10 typed note (`/up /down /side /none`) in debug mode,
with `?nowebcam=1` or with no webcam. Debug mode (`?debug=1`, `?start=` or `?judge=1`): F9 reject next reading,
F6 -> FREE on B2 (opening skipped), F7 -> B1 arrival, F8 -> ENDING(ramp); Shift+F6/F7/F8/F9 -> the setup of an exit
(RAMP / STAIRS / LIFT / FIRE). URL: `?fast=1`, `?nowebcam=1`, `?judge=1`, `?novoice=1`,
`?q=low|medium|high`, `?typing=1` (typing mode: notes are typed, the webcam is never opened),
`?start=FIND|WARMUP|FREE|B1|END_ramp|END_stairs|END_lift|END_fire`,
`?give=plate,breakers,keyBoard,key,slip,circuit7,circuit4,known:<FactKey>` (preset state for tests).
`window.__game.director.debug`: `note(text)`, `gesture(g)`, `event(name)`, `give(name)`, `state()`,
`draw(final, {seen})`; F10 `/draw triangle|wrench|door|hand|wheelchair|none`.
Headless walk-throughs use `layout.TEST_PATHS` (every exit has a path).

## How to test

- Server: `.venv/Scripts/python.exe -m pytest -q server/tests --ignore=server/tests/test_live.py` (Linux:
  `.venv/bin/python`). `test_live.py` needs the model servers up.
- Game: `node game/js/story/tests/<name>.mjs` for `sim`, `test_logic`, `test_note_intake`,
  `test_world_v6_collision`, `test_fov_shape`, `test_quality`, `offline_eval`. `offline_eval` has 7 known misses:
  v6-044, v6-069, v8-061, v8-062, v9-020, v9-021, v9-028. Layout: `selfCheck()`; story props:
  `node game/js/world_v7_check.js`.
- Dave eval (needs the models): `tests/v6_eval/run_eval.py --out tests/v6_eval/results/<name>.json`. It is a regression
  check (saturated at 100%). `tests/ablation/fresh_cases.jsonl` is the only held-out set.
- Drawings with the real models: `tests/draw/draw_smoke.py`.
