// layout.js: the single source of truth for where everything is, plus the tunable timers.
// Any live camera that sees you can link (wide zones); the ramp code is a 6-character code (H7K-4MR) on
// a plate being re-engraved in the bike store ("workshop"); the person in the stairwell is Kemi (CCTV
// engineer); the ending is the night guard (on site, unaware) at the street door. Dave = the remote
// operator (the voice). Four exits (ramp, stairs, lift, fire), the lift car, the breaker board, the
// key board, the key ring, the slip under the stairwell door, EXIT-hall arrivals.
// world.js builds meshes from it, player.js collides with it (via staticColliders/doorBox),
// links.js decides camera links with cameraSees/isFacing, director.js triggers on its points.
// Pure data + pure functions: no three.js import, runs under plain node (selfCheck()).
//
// Units: metres. Y up. One level is active at a time; each level has its own local frame and
// moving between levels is a fade. Compass: NORTH = -Z, SOUTH = +Z, EAST = +X, WEST = -X.
// Yaw (player heading): 0 = facing -Z (north), +PI/2 = facing -X (west), PI = +Z, -PI/2 = +X.
// Door / camera / room IDs match game/data/world.json (the guard's records). The player never
// sees an ID: player-facing text uses room names (DOORS[id].room).
//
// Quick check after any edit:
//   node -e "import('./game/js/layout.js').then(m => { const r = m.selfCheck(); console.log(r.ok ? 'OK' : r.errors.join('\n')); })"

export const PLAYER = {
  radius: 0.35,        // collision radius
  eyeHeight: 1.65,
  walkSpeed: 2.6,      // m/s
  runSpeed: 4.2,       // m/s (Shift)
};

export const YAW = { N: 0, W: Math.PI / 2, S: Math.PI, E: -Math.PI / 2 };
export const yawToDir = (yaw) => ({ x: -Math.sin(yaw), z: -Math.cos(yaw) });
export const yawTowards = (fx, fz, tx, tz) => Math.atan2(-(tx - fx), -(tz - fz));

// Story clock: the lockdown shutter slams at midnight, 10 s after the game starts.
export const CLOCK_START = '23:59:50';

// ---------------------------------------------------------------------------
// Every story/detection timer in one place (seconds) so tuning is a one-line edit.
// ?fast=1 in the URL multiplies the STORY timers (not detection/link ones) by 0.1.
// ---------------------------------------------------------------------------
export const TIMING = {
  // subtitles: reading time = clamp(SUB_BASE + chars / SUB_CPS, SUB_MIN, SUB_MAX), then SUB_GAP
  SUB_BASE: 0.6, SUB_CPS: 24, SUB_MIN: 1.2, SUB_MAX: 7.0, SUB_GAP: 0.2,   // the last lines stay in the mini log
  CALL_REPEAT: 5,          // a waiting guard re-beeps (and repeats his call line) this often
  // camera links (links.js)
  LINK_DWELL: 0.3,         // seen by a live camera this long -> linked (facing it: SEEN_NEEDS_FACING)
  UNLINK_GRACE: 0.6,       // seen by no live camera this long -> unlinked (inset drops)
  WEBCAM_STOP: 1.5,        // after unlink -> webcam tracks stopped (LED off)
  WEBCAM_GRACE_B1: 3.0,    // on B1 the webcam stays on this long between neighbouring cameras
  LINK_FACING_DEG: 60,     // you must be turned towards a camera for it to see you
  CAM_HALF_FOV: 50,        // deg: a 2.8 mm CCTV lens is ~100 deg wide; zones never exceed this (wide: zone.wideHalf)
  SEEN_NEEDS_FACING: true, // seenBy(yaw) keeps only cameras you face within LINK_FACING_DEG; links.js passes yaw, so live linking needs facing
  LINK_NEEDS_FACING: false, // linkCandidate() only (selfCheck/tests); the live link goes through seenBy + SEEN_NEEDS_FACING
  // detection (detector.js)
  MOTION_FPS: 10, STILL_SEC: 0.6, LABEL_GAP: 0.3, LABEL_TRIES: 3,
  GESTURE_FRAMES: 3, GESTURE_GAP: 0.35, REPEAT_WINDOW: 10,
  PRESENCE_SIDE: 640, NOTE_SIDE: 1280,   // PRESENCE_SIDE: fallback only (presence uses PRESENCE_SIDE_V7)
  GESTURE_SIDE: 640,       // gesture frames (server GESTURE_FRAME_SIDE 640, what the gesture reader was measured on)
  // Note pickup. Target: first visible reaction <= NOTE_REACT_TARGET after the paper is up (p50),
  // accepted reading <= 2.5 s. These override STILL_SEC/LABEL_* for notes.
  NOTE_REACT_TARGET: 2.0,  // s, paper up -> "Hang on." / reply starts (report p50/p95)
  NOTE_STILL_SEC: 0.5,     // stillness gate for notes (a shorter gate reads half-raised paper)
  PARTIAL_RETRY: 0.7,      // s: paper cut off at the frame edge -> read again after this
  FRESH_RETRY: 0.35,       // s: presence said note but the first frame was unreadable -> one fresh frame after this
  NOTE_MOTION_TOL: 0.08,   // mean abs frame diff (0..1, 64 px grey) still counted as "still": hand sway OK
  NOTE_LABELS: 1,          // one presence label 'note' is enough
  NOTE_SPECULATIVE: false, // the vision model decides note/gesture/nothing first; nothing is read before it says note
  PAPER_WHITE_FRAC: 0.22,  // JS paper detector: bright pixels in HOLD_BOX >= this -> quick gate (reads at once only with NOTE_SPECULATIVE)
  PAPER_WHITE_LUMA: 170,   // 0..255, "bright" for the paper detector (auto-lowered by frame mean in dim rooms)
  PRESENCE_SIDE_V7: 384,   // presence frame side; gesture frames stay GESTURE_SIDE, the note frame NOTE_SIDE
  NOTE_RETRY_GAP: 0.6,     // after a rejected reading, the next try may start this soon
  SAME_NOTE_WINDOW: 8,     // the same text again within this long is ignored (no double turns)
  // waiting on the player
  THUMBS_WAIT: 8,          // opening: no thumbs -> O-03b; second miss -> carry on as "up"
  ANSWER_WAIT: 20,         // confirm / verify / P2 question: repeat once, then the moment's default
  NUDGE_WRITE: 60,         // after any line that asks to write
  WRITE_FALLBACK: 90,
  LOST_YOU: 8,             // unseen this long while he waits -> LOST-YOU
  // warm-up
  WARMUP_GIVEUP: 90, WARMUP_REJECTS: 3,
  // puzzle 1
  P1_NUDGE_PLATE: 60,      // P1-02 if no note yet
  P1_SLOWWAY: 120,         // after standing at Dave's note with no door opened
  P1_FAILED_TURNS: 3,
  P1_GUESS: 240,           // door stage hard cap -> P1-GUESS opens D-204
  P1_GUESS_TO_TRYALL: 90,  // after P1-GUESS, plate still not seen -> P1-TRYALL anyway
  P1_TRYALL: 120,          // code stage: after P1-04 with no shutter
  P1_CODE_MISSES: 2,
  WRONGDOOR_RELOCK: 5,
  PLATE_RADIUS: 1.5, CLOSEUP_EXIT: 1.9,
  // puzzle 2
  P2_NUDGE: 30, P2_DEFAULT: 60,
  P2_WHY_NUDGE: 60, P2_WHY_EVENT: 90,
  P2_GAP_EVENT: 90,
  STAIRS_SLAM_AFTER: 2.0,
  KNOCK_PERIOD: 5, KNOCK_FAST_PERIOD: 2.5, KNOCK_RESUME: 5, KNOCK_AUDIBLE: 10,
  HOP_REACH: 3.0, HOP_LOST: 4.0,
  // exit
  EXIT_OPEN_DELAY: 0.6,    // after the fade-in
  DAVE_DELAY: 1.8,         // stair door bangs open this long after arrival
  DAVE_MIN_SPEED: 2.4, DAVE_MAX_SPEED: 6.5,
  DAVE_WAIT_GAP: 1.4,      // if the player dawdles Dave stops this far short of the exit line
  DAVE_LEAD: 0.8,          // he reaches the exit line this long before a walking player
  EXIT_NUDGE: 15, EXIT_AUTO_END: 45,
  END_HOLD: 0.4,           // after crossing the exit line, before END-02

  // ---- No timer moves the story on: timers only repeat a question, beep, or show/say a hint.
  // The keys above that would skip content (WARMUP_GIVEUP, WARMUP_REJECTS, P1_GUESS,
  // P1_GUESS_TO_TRYALL, P1_TRYALL, P1_SLOWWAY, P2_DEFAULT, P2_*_EVENT, WRITE_FALLBACK,
  // EXIT_AUTO_END) are unused: the director must not use them.
  HINT_IDLE: 75,           // no accepted note for this long (while linked or free) -> /api/turn event 'idle' (a hint)
  HINT_REPEAT: 90,         // further idle hints at most this often
  THUMBS_REPEAT: 10,       // opening thumbs test: O-03b again (waits forever; any gesture or note answers)
  ANSWER_REPEAT: 20,       // a pending thumbs question is asked once more after this; then it just waits
  // finding the speaking camera
  BEEP_DB: -8,             // PA beep level (dB; much lower is too quiet)
  BEEP_COUNT: 2,           // beeps at the start of every guard line
  LED_BLINK_HZ: 4,         // talking camera: bright blink + glow sprite
  POINTER_HOLD: 2.5,       // the edge arrow stays this long after the line ends
  // reading coaching
  CROP_SHOW: 2.5,          // a rejected reading: the inset shows the crop he got this long
  READ_STREAK_HINT: 3,     // rejects in a row -> on-screen HINT-READ + READ-STREAK line
  READ_TYPE_HINT: 6,       // rejects in a row -> HINT-TYPE (F10 typing) once
  // props and triggers
  SLIP_DWELL: 2.0,         // B1: standing at the stairwell door this long (knocking on) -> Dave's slip
  KEY_RADIUS: 1.5,         // bin room: the key ring is picked up inside this radius
  KEY_USE_RADIUS: 1.3,     // fire door: the key turns when the player (has_key) is this close and facing it
  LIFT_ARRIVE: 6.0,        // call_lift -> car arrives, doors open
  LIFT_RIDE: 2.5,          // inside the car -> fade to the EXIT hall
  STAIRS_DAVE_OUT: 1.2,    // release_stairs: door opens, Dave steps out after this
  // drawings: the called lift stops on a landing door lock (online only); pushing the doors shut latches it
  LIFT_FAULT_AFTER: 3,     // call_lift -> the car stops this long after (LIFT-STOPPED, event lift_fault)
  LATCH_DWELL: 1.0,        // standing at LEVELS.B2.liftLatch, facing the lift doors, this long -> the latch catches
  LATCH_RADIUS: 0.9,
  LINK_EVENT_COOLDOWN: 45, // the same camera's first-link remark is not repeated within this
};

// ---------------------------------------------------------------------------
// Panel codes (game side; the backend reads the same values from world.json sim.panel).
// One 6-character code, letters + digits, no O/0 I/1 S/5 B/8 Z/2 G/6 pairs. Written with a dash on
// the plate; the panel ignores dashes, spaces and case ("h7k 4mr" = H7K-4MR). No crossed-out trap.
// CODE_LOOKALIKES: OCR/handwriting confusions the backend may fold for a thumbs confirm only
// (CODE-CONFIRM "H, 7, K, 4, M, R?"), never for a direct open. One folded char at most.
// ---------------------------------------------------------------------------
export const CODES = { 'H7K-4MR': 'SH-B2' };
export const CODE_LOOKALIKES = { H: ['N', '#', 'A'], 7: ['T', '1', '/'], K: ['X', 'R'], 4: ['A', 'Y', '9'],
  M: ['N', 'W', 'H'], R: ['P', 'K', 'A'] };
export const normCode = (t) => String(t || '').toUpperCase().replace(/[^A-Z0-9#/]/g, '');
export const DECOY_CODES = [
  'MX4-HR7', 'K7H-R4M', 'W3P-9EA', 'T9J-4CX', 'D4V-7KN', 'R7M-3HP', 'X9K-4TE', 'P3W-7AV',
];

// The "hold it here" frame, as fractions of the (unmirrored) webcam frame. The inset draws it,
// the detector sends it to /api/note as the crop box: what is inside the dashes is what is read.
// Sits low: real notes are held in front of the chin/chest (tests/photos).
export const HOLD_BOX = { x: 0.2, y: 0.22, w: 0.6, h: 0.72 };

// The sign taped where the plate was (close-up id 'daveNote'; the sign is not from Dave).
// It says why the plate is gone and where it is. "WORKSHOP" is not a name on
// Dave's door list (his list says "bike store", blue): the player has to describe the door.
export const PLATE_SIGN_TEXT =
  'RAMP CODE PLATE REMOVED - THE CODE ON IT WAS WRONG. BEING RE-ENGRAVED IN THE WORKSHOP: GREEN CAGE DOOR, EAST WALL. - MAINTENANCE';
export const DAVE_NOTE_TEXT = PLATE_SIGN_TEXT;   // alias
// The plate on the workbench in the bike store: old code ground off (bright scuffed metal, unreadable),
// the new code freshly engraved, an engraving pen and a strip of masking tape "NEW CODE" beside it.
export const PLATE = { code: 'H7K-4MR', groundOff: true, tape: 'NEW CODE', small: 'RAMP B2-B1',
  // no crossed-out code: the stencil fields stay empty
  stencil: '', stencilCrossedOut: false, handwritten: 'H7K-4MR' };

// Props (REALITY; the guard's records are in world.json and differ on purpose: his circuit sheet
// predates a rewire, so "lifts" is 5 on his sheet but 7 on the board).
// Breaker board in the electrical room D-203: 12 breakers, 2 rows of 6, handwritten labels.
// Tripped = handle down + orange flag. The close-up 'breakers' draws exactly this.
export const BREAKERS = {
  labels: { 1: 'B2 LTG', 2: 'B2 VENT', 3: 'PUMP', 4: 'B1 LTG', 5: 'RAMP SHUT.', 6: 'GATE B1',
    7: 'LIFT', 8: 'CCTV', 9: 'STAIR LTG', 10: 'FIRE PANEL', 11: 'SPARE', 12: 'SPARE' },
  tripped: [4, 7],          // 4 -> B1 dark, 7 -> lift dead. Reset from the desk (reset_circuit).
};
// Key board in the cleaner's cupboard D-207: hooks with tags. The FIRE B2 hook is EMPTY (the key
// ring is on a bin lid in the bin room D-205: the cleaner left it at 21:15).
export const KEY_BOARD = {
  hooks: [
    { tag: 'BINS', key: true }, { tag: 'PLANT', key: true }, { tag: 'FIRE B2', key: false, tagColor: 'red' },
    { tag: 'PUMP', key: true }, { tag: 'MOPS', key: true },
  ],
};
export const KEY_RING = { tag: 'FIRE B2', tagColor: 'red', keys: 3 };
// The paper slid under the B1 stairwell door (close-up id 'daveSlip'). It is from Kemi, a CCTV
// engineer (contractor), not Dave. Dave is the remote operator and is never on site.
// The lights line ties her to the 23:52 power fault (world.json hidden_truth): CAM8, B1 lights and the lift
// all dropped out the minute she started work.
export const SLIP_TEXT = 'LOCKED IN. CAME TO FIX CAMERA 8. LIGHTS WENT OUT ON ME JUST AS I STARTED. MY KEY WONT WORK ON LOCKDOWN. KEMI - CCTV ENGINEER. BADGE 2231';
export const DAVE_SLIP_TEXT = SLIP_TEXT;   // alias
// Lift-power clues (handwritten / printed things in the world, close-up readable; Dave never says them).
// Frank's tag by the dead lift call button (lift lobby D-206). It names the board and the room, never a door code.
export const LIFT_TAG_TEXT = "LIFT DEAD? CHECK BOARD DB-B2 IN ELECTRICAL ROOM. BOARD RELABELLED 2023 - CONTROL'S SHEET IS WRONG. - FRANK";
// The engraved plate under the DANGER sign on the electrical room door D-203.
export const DB_PLATE = { title: 'DB-B2', sub: 'DISTRIBUTION BOARD' };
// Frank's clipboard in the workshop (bike store D-204), hung on the wall at the end of the workbench.
export const JOB_SHEET_TEXT = 'JOB: REWIRE DB-B2. LIFT MOVED TO WAY 7. TELL CONTROL TO UPDATE SHEET - NOT DONE.';
// Lights-out route: Frank's afterthought in pencil under the job (way 1 = B2 LTG on the board). A hint, not a map.
export const JOB_SHEET_PS = 'EXIT MAGLOCK ON WAY 1??';

const WALL_T = 0.3;   // perimeter wall thickness (outside the bounds)
const ROOM_T = 0.2;   // room wall thickness (outside the room rect)
const CAR = { length: 4.2, width: 1.8 };

// ---------------------------------------------------------------------------
// Levels
// Door fields: id, wall ('N'|'S'|'E'|'W' perimeter wall it sits in), at [x,z] (centre of the
// opening on the wall line), width, height, kind ('steel'|'wood'|'cage'|'glass'|'fire'|'stair'),
// color/sign = REALITY (what the player sees; records are in world.json), room = walkable
// interior rect behind the door (outside the bounds) or null, openable (from the desk),
// props = render hints. Shutters/gates: same, kind 'shutter'|'gate'; `box` overrides the
// collider when the shutter is not in a perimeter wall.
// ---------------------------------------------------------------------------
export const LEVELS = {
  // ===================================================================== B2 (lit)
  B2: {
    sign: 'B2', look: 'color', lit: true, fog: null,
    bounds: { x: [-20, 20], z: [-14, 14] }, floorY: 0, ceilingY: 3.0,
    spawn: { position: [-11, 0, -7.6], yaw: YAW.N },   // facing the yellow car's tail; CAM2 is behind
    pillarSize: 0.7,
    pillars: [
      // column A along the west wall, labelled A1 (north) .. A6 (south); doors are "by A3" / "by A5"
      ...[-10, -6, -2, 2, 6, 10].map((z, i) => ({ at: [-16, z], label: `A${i + 1}` })),
      ...[-8, -2, 4].map((z) => ({ at: [-8, z] })),
      ...[-8, -2, 4].map((z) => ({ at: [9, z] })),
      ...[-10, -5, 0, 11.5].map((z) => ({ at: [12.5, z], sign: z <= 0 ? 'EAST' : null })),
      { at: [12.5, 4.6], camera: 'CAM4' },
    ],
    // Ramp housing: the ramp up to B1 rises north inside it, behind shutter SH-B2 on its south face.
    blocks: [
      { id: 'rampL', x: [-3, -1.5], z: [-2, 8] },
      { id: 'rampR', x: [3.5, 5], z: [-2, 8] },     // Dave's note / plate spot on its south face
      { id: 'rampBack', x: [-1.5, 3.5], z: [-2, -1.2] },
    ],
    ramp: { x: [-1.5, 3.5], z: [8, -1.2], rise: 1.6 },   // visual slope inside the housing
    doors: [
      { id: 'D-201', code: '418', wall: 'W', at: [-20, -2], width: 1.0, height: 2.1, kind: 'steel', color: 'blue', sign: 'PUMP ROOM',
        room: { x: [-22.6, -20.3], z: [-3.2, -0.8] }, openable: true,
        props: [{ type: 'drain', at: [-19.1, -1.3] }, { type: 'puddle', at: [-19.0, -1.4], r: 0.9 }] },
      { id: 'D-202', code: '263', wall: 'S', at: [4.2, 14], width: 1.0, height: 2.1, kind: 'steel', color: 'grey', sign: null,
        room: { x: [3.0, 5.4], z: [14.3, 16.8] }, openable: true, props: [{ type: 'plantHum' }] },
      { id: 'D-203', code: '905', wall: 'N', at: [-3.5, -14], width: 1.0, height: 2.1, kind: 'steel', color: 'yellow',
        sign: 'DANGER HIGH VOLTAGE', boardPlate: true, room: { x: [-4.6, -2.4], z: [-16.2, -14.3] }, openable: true,
        props: [{ type: 'warningTriangle' }] },
      { id: 'D-204', code: '371', wall: 'E', at: [20, 0.7], width: 1.2, height: 2.1, kind: 'cage', color: 'green', sign: null,
        room: { x: [20.3, 23.2], z: [-2.75, 4.15] }, openable: true,
        props: [{ type: 'wetPaint' }, { type: 'paleSignRect' }, { type: 'bikes', along: 'x=22.7', z: [-2.3, 3.7] }] },
      { id: 'D-205', code: '642', wall: 'E', at: [20, -13], width: 1.0, height: 2.1, kind: 'wood', color: 'brown', sign: 'RECYCLING',
        room: { x: [20.3, 22.4], z: [-13.9, -11.9] }, openable: true, props: [{ type: 'bins' }] },
      { id: 'D-206', code: '158', wall: 'N', at: [0, -14], width: 2.0, height: 2.3, kind: 'glass', color: 'glass', sign: 'LIFTS',
        room: { x: [-1.6, 1.6], z: [-17.3, -14.3] }, openable: true, props: [{ type: 'deadLifts' }] },
      { id: 'D-207', code: '734', wall: 'W', at: [-20, 6], width: 1.0, height: 2.1, kind: 'steel', color: 'blue', sign: 'CLEANER',
        room: { x: [-22.2, -20.3], z: [5.0, 7.0] }, openable: true, props: [{ type: 'mopBucket', at: [-19.4, 7.0] }] },
      // Key-only (KEY_RING), alarmed unless the guard isolated zone FD-B2. Behind it: the foot of
      // the fire stair (exit zone -> EXIT hall, arrival 'fire'). `room` is the walkable foot +
      // first flight (a 1 m landing, then 9 risers up to a half landing at z 17.5 where the stair turns
      // east, up out of sight; world_v6.js builds the shaft). The exit fires at the first riser.
      { id: 'D-208', code: '589', wall: 'S', at: [18.5, 14], width: 1.0, height: 2.1, kind: 'fire', color: 'red', sign: 'FIRE EXIT',
        room: { x: [17.7, 19.3], z: [14.3, 17.5] }, openable: false, keyOnly: true,
        props: [{ type: 'fireStairUp' }, { type: 'alarmBell', at: [19.3, 2.4, 13.9] }] },
      // Lights-out route: the B2 emergency exit in the dim south-west corner (the flickering tube), at the end of
      // the south bay row. Not in Dave's records (world.json): no number plate, not desk-openable, painted like the
      // wall. Its fail-safe maglock is fed from way 1 (B2 LTG) since Frank's 2023 rewire: B2 lights off -> it releases
      // (darkExit). Behind it: the foot of an emergency stair (world_dark.js).
      { id: 'EX-B2', hidden: true, wall: 'W', at: [-20, 11.6], width: 1.0, height: 2.1, kind: 'steel', color: 'wall', sign: null,
        room: { x: [-23.4, -20.3], z: [9.4, 12.8] }, openable: false, darkRelease: true },
    ],
    // The lift. Its car door is in the far (north) wall of the lift lobby D-206; the car behind it.
    // 'LIFT-B2' is in DOORS (kind 'lift', not desk-openable: call_lift opens it when the car arrives).
    lifts: [
      { id: 'LIFT-B2', room: 'D-206', at: [0, -17.3], width: 1.2, height: 2.2,
        box: { x: [-0.6, 0.6], z: [-17.5, -17.3] }, car: { x: [-0.9, 0.9], z: [-19.4, -17.5] },
        callPanel: [1.0, 1.2, -17.28] },
    ],
    // props (positions [x, y, z]; `room` = door whose room holds it)
    breakerBoard: { position: [-3.5, 1.4, -16.18], facing: 'S', room: 'D-203' },
    // Frank's tag, taped to the lift surround right of the call panel; his clipboard on the workshop's south
    // wall at the end of the bench (off the plate close-up's facing, so the two zooms never fight)
    liftTag: { position: [1.32, 1.18, -17.29], facing: 'S', room: 'D-206', size: [0.2, 0.28] },
    jobSheet: { position: [21.7, 1.3, -2.74], facing: 'S', room: 'D-204', size: [0.24, 0.32] },
    keyBoard: { position: [-22.18, 1.5, 6.0], facing: 'E', room: 'D-207' },
    keyRing: { position: [21.9, 0.95, -12.3], room: 'D-205' },     // on a bin lid
    fireKeyUse: { door: 'D-208', at: [18.5, 13.25] },                // where the key turns
    // Drawings: real building symbols, pictograms only (no text; the player draws them for Dave).
    // at = [x, y, z] of the plate centre on the wall face; size = its width in m. world_v6.js addSymbol draws them.
    symbolProps: [
      // EN 81 landing door unlock (drop-key triangle) on the lift surround header, right of centre
      { id: 'liftRelease', sym: 'triangle', at: [0.36, 2.26, -17.252], facing: 'S', size: 0.12 },
      // the lift's service light (amber spanner), above the call panel: lit during the door fault
      { id: 'liftService', sym: 'wrench', at: [1.0, 1.44, -17.27], facing: 'S', size: 0.07, lit: 'fault' },
      // fire door D-208: green door release (right of the door) and the red call point (left)
      { id: 'fdRelease', sym: 'door', at: [19.3, 1.2, 13.97], facing: 'N', size: 0.16 },
      { id: 'fdCallPoint', sym: 'hand', at: [17.2, 1.4, 13.97], facing: 'N', size: 0.16 },
    ],
    // where the player pushes the landing doors together (the lift door fault): just in front of LIFT-B2
    liftLatch: { door: 'LIFT-B2', at: [0, -16.7] },
    shutters: [
      { id: 'SH-B2', kind: 'shutter', at: [1.0, 8.0], width: 5.0, height: 2.6, facing: 'S',
        box: { x: [-1.5, 3.5], z: [7.7, 8.0] }, codePanel: [3.75, 1.3, 8.02] },
    ],
    // Render-only wall features (the collider stays a solid wall there).
    wallFeatures: [
      { wall: 'E', from: -2.75, to: 4.15, look: 'mesh' },   // the green bike-store cage front
    ],
    // Where the code plate hung: 4 screw holes, a paint outline and the taped sign.
    plateSpot: { position: [4.25, 1.4, 8.02], facing: 'S', stand: [4.2, 9.4] },
    // The cardboard "RAMP" box inside the bike store: holds the plate and the BIKE STORE sign.
    plateBox: { position: [21.7, 0.22, -0.9], size: [0.6, 0.44, 0.45], room: 'D-204' },
    cars: [
      { at: [-11, -11.6], yaw: YAW.N, tint: 0xf2c418, model: 'hatchback', player: true },   // THE yellow car
      { at: [-17.5, -11.6], yaw: YAW.N, tint: 0x6b1f1f },
      { at: [-5.6, -11.6], yaw: YAW.N, tint: 0x3a4a5a },
      { at: [8, -11.6], yaw: YAW.N, tint: 0xd8d8d0 },
      { at: [-14, 11.8], yaw: YAW.S, tint: 0x9a9ca0 },
      { at: [8, 11.8], yaw: YAW.S, tint: 0x24282e },
      { at: [17.6, 7.6], yaw: YAW.E, tint: 0x2f3d2f },     // bay 12
      { at: [17.6, -6.2], yaw: YAW.E, tint: 0x4a3a2a },    // bay 18
      { at: [17.6, -10.8], yaw: YAW.E, tint: 0x5a5f66 },   // bay 20
    ],
    // East-wall bays 10 (south) .. 20 (north): painted numbers on floor + wall. 14-16 = hatched,
    // in front of the cage.
    bays: Array.from({ length: 11 }, (_, i) => ({ n: 10 + i, x: [15.5, 20], z: 12.2 - i * 2.3, hatched: i >= 4 && i <= 6 })),
    signs: [
      { text: 'EAST', position: [19.9, 2.3, -7.5], facing: 'W' },
      { text: 'B2', position: [-19.9, 2.3, -12], facing: 'E' },
    ],
    // Wide zones (any camera that sees you links; ~45% of each floor is covered, the rest are
    // blind spots: behind the ramp housing, the cage front, the bin corner, the spawn corner).
    cameras: [
      { id: 'CAM2', position: [-4, 2.8, 13.8], lookAt: [4, 0, 9], live: true, linkable: true, zone: { halfAngle: 70, reach: 17 } },
      { id: 'CAM4', position: [12.9, 2.7, 4.6], lookAt: [18, 0, 8], live: true, linkable: true, zone: { halfAngle: 48, reach: 11 } },
      // CAM1: north wall, sees the lift doors and the
      // yellow electrical door. CAM3: on pillar A4's west face, night mode (greyscale: he can't
      // tell the two blue west-wall doors apart by colour).
      { id: 'CAM1', position: [2.2, 2.7, -13.75], lookAt: [-1, 0, -9], live: true, linkable: true, zone: { halfAngle: 75, reach: 14 } },
      { id: 'CAM3', position: [-16.42, 2.7, 2.0], lookAt: [-20, 0, 2], live: true, linkable: true, look: 'night',
        zone: { halfAngle: 80, wideHalf: 62, reach: 12 } },   // wide-angle dome on the pillar (both blue doors)
    ],
    // LOST-YOU plays the first time the player walks in here (CAM4 can't see the cage).
    blindSpots: [{ id: 'cage-front', cam: 'CAM4', zone: { x: [15.4, 20], z: [-3.3, 4.3] } }],
    // `arrive` = which EXIT-hall arrival (LEVELS.EXIT.arrivals) a level-END exit leads to.
    exits: [
      { zone: { x: [-1.2, 3.2], z: [4.5, 7.5] }, requires: 'SH-B2', to: 'B1', route: 'ramp' },
      { zone: { x: [-0.7, 0.7], z: [-19.2, -18.0] }, requires: 'LIFT-B2', to: 'EXIT', arrive: 'lift', route: 'lift' },
      { zone: { x: [17.9, 19.1], z: [15.3, 17.1] }, requires: 'D-208', to: 'EXIT', arrive: 'fire', route: 'fire' },   // inside the stair room, from the first riser
      { zone: { x: [-23.2, -21.4], z: [9.6, 12.6] }, requires: 'EX-B2', to: 'EXIT', arrive: 'dark', route: 'dark' },   // a step past the door
    ],
    // Lights-out route (world_dark.js builds it; stages.js tickDarkDoor pushes the bar). Photoluminescent
    // wayfinding: pale and unremarkable under the tubes, glowing green in the dark. wallStrips: a low strip (y 0.3)
    // on a perimeter wall, `from` -> `to` along it = the arrows' direction (toward the door). floorArrows: [x, z, dir].
    // emergency: bulkheads that light only while B2's lights are out (lights.dark below).
    darkExit: {
      door: 'EX-B2', pushAt: [-19.3, 11.6], pushRadius: 1.0,
      wallStrips: [
        { wall: 'W', from: -13.6, to: -2.75 }, { wall: 'W', from: -1.25, to: 5.25 }, { wall: 'W', from: 6.75, to: 10.85 },
        { wall: 'S', from: -5.6, to: -19.6 }, { wall: 'W', from: 13.6, to: 12.35 },
      ],
      floorArrows: [[-6.5, 8.0, 'W'], [-12.4, 8.0, 'W'], [-15.6, 8.1, 'W'], [-18.4, 9.6, 'S'], [-18.9, 11.6, 'W']],
    },
    lights: {
      strips: [
        { at: [-11, -10.4], axis: 'x', bright: true },   // over the yellow car
        ...[-14, -4, 6, 16].flatMap((x) => [-8.5, -2, 5, 11].map((z) => ({ at: [x, z], axis: 'x',
          flicker: (x === 6 && z === -2) || (x === -14 && z === 11) }))),
      ],
      emergency: [],
      dark: [[1.0, 7.2], [0, -12.4], [16.5, 0.5]],   // on only while the B2 lighting is cut (lights-out route)
    },
    ambience: 'B2',
  },

  // ===================================================================== B1 (dark)
  B1: {
    sign: 'B1', look: 'night', lit: false, fog: { color: 0x050607, near: 0.5, far: 7 },
    bounds: { x: [-20, 20], z: [-12, 12] }, floorY: 0, ceilingY: 3.0,
    spawn: { position: [18, 0, -6], yaw: YAW.W },
    pillarSize: 0.7,
    pillars: [[-14, 6], [-7, -6], [-7, 6], [0, -6], [0, 6], [7, -6], [7, 6], [14, -6], [14, 6]]
      .map(([x, z]) => ({ at: [x, z] })),
    blocks: [{ id: 'stairwell', x: [-19.9, -13], z: [-11.9, -7] }],
    doors: [
      // Stairwell door: on the stairwell block's south face. Released = cracked 10 cm only; the
      // block stays solid (invisible barrier). Knocking behind it.
      { id: 'D-106', code: '826', wall: null, block: 'stairwell', face: 'S', at: [-16, -7], width: 1.0, height: 2.1, kind: 'stair',
        color: 'grey', sign: 'STAIRS', exitSignAbove: true, room: null, openable: false, crackOnly: true },
    ],
    shutters: [
      { id: 'G-B1', kind: 'gate', wall: 'S', at: [11.5, 12], width: 5.0, height: 2.6 },
    ],
    wallFeatures: [{ wall: 'E', from: -8.5, to: -3.5, look: 'rampDown' }],   // where you came up (solid)
    // The stairwell gap glimpse (stairs branch): torch beam sweep + a gloved hand on the door edge.
    stairGap: { door: 'D-106', torch: [-16.3, 1.5, -8.2], hand: [-15.55, 1.32, -7.05] },
    points: {
      junction: [-16, -3.5],
      knock: [-16, 1.2, -8.6],
      gateMotor: [11.5, 2.4, 12.4],
    },
    // Voice hops (P2): each plays its line from its camera until the player is within
    // TIMING.HOP_REACH of `at`. `stop` ends the walk at the junction.
    hops: [
      { cam: 'CAM6', at: [8.5, -3.5], line: 'HOP-1' },
      { cam: 'CAM7', at: [-13.5, -3.5], line: 'HOP-2' },
    ],
    stop: { cam: 'CAM7', at: [-16, -3.5], radius: 1.6, line: 'P2-STOP' },
    gateHop: { cam: 'CAM9', at: [11.5, 9.5], line: 'HOP-3' },
    cars: [
      { at: [-7, 9.8], yaw: YAW.N, tint: 0x1f2328 },
      { at: [3, 9.8], yaw: YAW.S, tint: 0x3b2a2a },
      { at: [-3, -9.8], yaw: YAW.N, tint: 0x24303a },
      { at: [10, -9.8], yaw: YAW.S, tint: 0x2c2c2c },
    ],
    cameras: [
      { id: 'CAM5', position: [14.4, 2.7, -6], lookAt: [19, 0, -5], live: true, linkable: true, zone: { halfAngle: 70, reach: 12 } },
      { id: 'CAM6', position: [7.4, 2.7, -6], lookAt: [12, 0, -3], live: true, linkable: true, zone: { halfAngle: 70, reach: 12 } },
      { id: 'CAM7', position: [-19.8, 2.7, -3], lookAt: [-15, 0, -4.5], live: true, linkable: true, zone: { halfAngle: 70, reach: 12 } },
      { id: 'CAM9', position: [14.8, 2.7, 11.75], lookAt: [8, 0, 6], live: true, linkable: true, zone: { halfAngle: 70, reach: 12 } },
      // Inside the stairwell. Frozen at 23:52: no LED, no zone; only seen through the gap.
      { id: 'CAM8', position: [-18.5, 2.6, -10.5], lookAt: [-16, 0, -8], live: false, frozen: true },
    ],
    blindSpots: [],
    exits: [
      { zone: { x: [9.3, 13.7], z: [12.3, 16] }, requires: 'G-B1', to: 'EXIT', arrive: 'ramp', route: 'ramp' },
      // The stairs exit. release_stairs opens D-106 fully; stepping into its doorway = up the stairs.
      { zone: { x: [-16.55, -15.45], z: [-7.0, -6.3] }, requires: 'D-106', to: 'EXIT', arrive: 'stairs', route: 'stairs' },
    ],
    // Kemi's slip appears on the floor here (TIMING.SLIP_DWELL
    // at the door while knocking); after release_stairs Kemi stands at `stairDave` (= stairCompanion).
    daveSlip: { position: [-15.8, 0.01, -6.7], door: 'D-106', dwellAt: [-16, -6.3], dwellRadius: 1.6 },
    // Drawings: the stairwell door's green release box (right) and the red call point (left); no text
    symbolProps: [
      { id: 'stairRelease', sym: 'door', at: [-15.2, 1.2, -6.97], facing: 'S', size: 0.16 },
      { id: 'stairCallPoint', sym: 'hand', at: [-16.85, 1.25, -6.97], facing: 'S', size: 0.16 },
    ],
    stairDave: { at: [-14.8, -6.2], yaw: YAW.W },   // Kemi: beside the door, out of the doorway
    // Beat "guard on CCTV" (story/beats.js): the night guard on his rounds (radio off), seen by Dave on CAM9
    // while the player is on B2. He walks in from the right of the frame by the gate, then away from the camera into
    // the dark, and is hidden at the end: nobody is there when the player gets up here.
    patrol: { cam: 'CAM9', path: [[17.2, 9.2], [12.0, 8.2], [5.0, 3.0], [-1.0, -1.0]], yaw: YAW.W, walkSpeed: 1.4 },
    get stairCompanion() { return this.stairDave; },
    get slip() { return this.daveSlip; },
    rampUp: { from: [11.5, 12], to: [11.5, 18], width: 5, rise: 1.5 },   // visual beyond the gate
    lights: { strips: [], emergency: [[18, -6], [6.5, -3], [-12, -3], [12, 10]] },
    elevator: { at: [-19.95, 4], facing: 'E', dead: true },
    ambience: 'B1',
  },

  // ===================================================================== EXIT (street level)
  // Top of the exit ramp: a short hall, the street door S-001 at the south end (opened the
  // moment you arrive) and the ground-floor stair door D-006 on the west side (the stairs
  // arrival).
  EXIT: {
    sign: '', look: 'color', lit: true, dim: true, fog: null,
    bounds: { x: [-6, 6], z: [0, 18] }, floorY: 0, ceilingY: 3.2,
    spawn: { position: [0, 0, 1.5], yaw: YAW.S },
    pillarSize: 0, pillars: [], blocks: [],
    doors: [
      // Game-only door (not in the guard's records): the stairwell's street-level exit.
      { id: 'D-006', code: '517', wall: 'W', at: [-6, 6], width: 1.2, height: 2.1, kind: 'stair', color: 'grey', sign: 'STAIRS',
        exitSignAbove: true, room: { x: [-8.6, -6.3], z: [4.8, 7.4] }, openable: false },
      // Game-only doors: where the lift and the fire stair come out (open on that arrival).
      { id: 'L-G', wall: 'E', at: [6, 5.0], width: 1.2, height: 2.2, kind: 'lift', color: 'steel', sign: null,
        room: { x: [6.3, 8.3], z: [4.0, 6.0] }, openable: false },
      { id: 'D-009', code: '290', wall: 'E', at: [6, 12.0], width: 1.0, height: 2.1, kind: 'fire', color: 'red', sign: 'FIRE EXIT',
        room: { x: [6.3, 8.3], z: [11.0, 13.0] }, openable: false },
      // Where the B2 emergency stair comes out (lights-out route; game-only, no plate)
      { id: 'EX-GF', hidden: true, wall: 'W', at: [-6, 13.0], width: 1.0, height: 2.1, kind: 'steel', color: 'grey', sign: null,
        room: { x: [-8.4, -6.3], z: [12.0, 14.2] }, openable: false },
    ],
    shutters: [{ id: 'S-001', kind: 'shutter', wall: 'S', at: [0, 18], width: 6.0, height: 2.8 }],
    wallFeatures: [{ wall: 'N', from: -3, to: 3, look: 'rampDown' }],
    cars: [],
    cameras: [
      // The guard's last camera: speaks, never links (no notes needed at the exit).
      { id: 'CAM10', position: [5.75, 2.9, 14], lookAt: [0, 0, 8], live: true, linkable: false },
    ],
    blindSpots: [],
    exits: [{ zone: { x: [-3, 3], z: [18.6, 26] }, requires: 'S-001', to: 'END' }],
    // Every exit ends here. Dave (remote, CAM10) opens the street door at once. The night guard (on
    // site, unaware all game) walks in from the street as the door rolls up (`nightGuard`).
    // `companion`: 'ahead' only for stairs (Kemi came up with you and walks on ahead, paced along
    // `dave.path`); null = alone. `dave` = alias of companion.
    arrivals: {
      ramp: { position: [0, 0, 1.5], yaw: YAW.S, open: [], companion: null, dave: null },
      stairs: { position: [-4.4, 0, 4.6], yaw: YAW.S, open: ['D-006'], companion: 'ahead', dave: 'ahead', daveS: 2.6 },
      lift: { position: [4.9, 0, 5.0], yaw: YAW.S, open: ['L-G'], companion: null, dave: null },
      fire: { position: [4.9, 0, 12.0], yaw: YAW.S, open: ['D-009'], companion: null, dave: null },
      dark: { position: [-4.9, 0, 13.0], yaw: YAW.S, open: ['EX-GF'], companion: null, dave: null },   // lights-out route
    },
    // The night guard. Starts outside under the streetlight (hidden while S-001 is shut), walks in
    // to `stop` once the street door is up (walk ~1.3 m/s), faces the player. When the player is within
    // `greetRadius` (or crosses the exit line first) he says the END-GUARD-* lines (speaker GUARD, in
    // person: positional from him, no PA beep). The game ends after his last line + END_HOLD, or when
    // the player walks out past `leaveZ` after his first line. Torch in hand, radio on the belt.
    nightGuard: { start: [2.6, 23.0], stop: [1.2, 16.4], yaw: YAW.N, walkSpeed: 1.3, greetRadius: 4.5, leaveZ: 21.0 },
    street: { z: [18, 45], width: 30, streetlight: [3.6, 0, 21.5], rain: true },
    // The companion's walk (Kemi, stairs route): from behind D-006 to just outside the street door.
    // world.dave moves the figure by arc length; the director paces it to reach `exitS` as the player
    // reaches the line.
    dave: {
      path: [[-7.4, 6], [-5.4, 6.0], [-3.2, 11.5], [-1.6, 16.6], [-1.3, 18.6], [-1.0, 21.5]],
      door: 'D-006',
      exitLineZ: 18.6,
    },
    lights: { strips: [{ at: [0, 4], axis: 'x' }, { at: [0, 11], axis: 'x' }], emergency: [] },
    ambience: 'EXIT',
  },
};

export const LEVEL_ORDER = ['B2', 'B1', 'EXIT'];

// ---------------------------------------------------------------------------
// Indexes
// ---------------------------------------------------------------------------
// Player-facing room names (subtitle tags, captions). Same table as lines.json tags.rooms.
const ROOM_NAMES = {
  'D-201': 'pump room', 'D-202': 'plant room', 'D-203': 'electrical room', 'D-204': 'bike store',
  'D-205': 'bin room', 'D-206': 'lift lobby', 'D-207': "cleaner's cupboard", 'D-208': 'fire door',
  'D-106': 'stairwell door', 'G-B1': 'ramp gate', 'SH-B2': 'ramp shutter', 'S-001': 'street door',
  'D-006': 'stair door',
  'LIFT-B2': 'lift', 'L-G': 'lift', 'D-009': 'fire stair door',
  'EX-B2': 'emergency exit', 'EX-GF': 'emergency exit',              // not in Dave's records
};

export const DOORS = {};      // id -> {...door or shutter, level, room name, isShutter}
for (const [lid, L] of Object.entries(LEVELS)) {
  for (const d of L.doors) DOORS[d.id] = { ...d, level: lid, roomName: ROOM_NAMES[d.id], isShutter: false };
  for (const s of L.shutters) DOORS[s.id] = { ...s, level: lid, roomName: ROOM_NAMES[s.id], isShutter: true, openable: true };
  for (const f of L.lifts || []) DOORS[f.id] = { ...f, kind: 'lift', wall: null, level: lid, roomName: ROOM_NAMES[f.id], isShutter: false, isLift: true, openable: false };
}
export const CAMERAS = {};    // id -> {...camera, level}
for (const [lid, L] of Object.entries(LEVELS)) for (const c of L.cameras) CAMERAS[c.id] = { ...c, level: lid };

// Close-ups: a 2D overlay opens automatically when the condition holds (no key).
//   daveNote: within 1.5 m of the plate spot and facing it.
//   plate:    inside the bike store and within PLATE_RADIUS of the box  => the "plate seen" event.
export const CLOSEUPS = {
  daveNote: { level: 'B2', at: [4.25, 8.02], radius: 1.5, facingDeg: 60, room: null },
  // before 'plate' (closeUpAt takes the first match): facing Frank's clipboard on the workshop's south wall
  // reads it; any other way inside the store is still the plate
  jobSheet: { level: 'B2', at: [21.7, -2.75], radius: 1.6, facingDeg: 45, room: 'D-204' },
  plate: { level: 'B2', at: [21.7, -0.9], radius: TIMING.PLATE_RADIUS, facingDeg: null, room: 'D-204' },
  // `when` is a director-side condition (closeUpAt ignores it; pass `active` to filter):
  //   breakers/keyBoard: always; keyRing: until picked up (then it is gone); daveSlip: once the slip is shown.
  breakers: { level: 'B2', at: [-3.5, -15.9], radius: 1.6, facingDeg: null, room: 'D-203' },
  keyBoard: { level: 'B2', at: [-21.9, 6.0], radius: 1.6, facingDeg: null, room: 'D-207' },
  keyRing: { level: 'B2', at: [21.9, -12.3], radius: TIMING.KEY_RADIUS, facingDeg: null, room: 'D-205', when: 'notTaken' },
  daveSlip: { level: 'B1', at: [-15.8, -6.7], radius: 1.4, facingDeg: 70, room: null, when: 'slipShown' },
  // lift-power clues: Frank's tag by the call button (in the lobby, facing the lift wall); the DB-B2 plate on the
  // electrical room door (outside it, facing the door; after 'breakers', which wins inside the room)
  liftTag: { level: 'B2', at: [1.32, -17.3], radius: 1.4, facingDeg: 50, room: 'D-206' },
  dbPlate: { level: 'B2', at: [-3.5, -14], radius: 1.6, facingDeg: 45, room: null },
};

// The exits as routes. `steps` = what must be true in the world, in order;
// the director/back end use it for hints and the end card. Any exit ends the game.
export const EXIT_ROUTES = {
  ramp: { level: 'B2', steps: ['plate_seen', 'SH-B2', 'G-B1'], arrive: 'ramp' },
  stairs: { level: 'B1', steps: ['SH-B2', 'slip_seen', 'who_verified', 'D-106'], arrive: 'stairs' },
  lift: { level: 'B2', steps: ['breakers_seen', 'circuit_7', 'lift_called', 'LIFT-B2'], arrive: 'lift' },
  fire: { level: 'B2', steps: ['key_board_seen', 'key_taken', 'D-208'], arrive: 'fire', optional: ['alarm_isolated'] },
  // discovered by acting, never told: B2 lights off (thumbs) -> the EX-B2 maglock releases -> push the bar
  dark: { level: 'B2', steps: ['lights_off', 'EX-B2'], arrive: 'dark', optional: ['job_sheet_seen'] },
};

// ---------------------------------------------------------------------------
// Pure geometry helpers (used by world, player, links, director, selfCheck)
// AABB = { x:[x0,x1], z:[z0,z1], tall:bool, id?:string }   (tall = blocks line of sight)
// ---------------------------------------------------------------------------
function splitRange(a, b, gaps) {
  const out = [];
  let cur = a;
  for (const [g0, g1] of [...gaps].sort((p, q) => p[0] - q[0])) {
    if (g0 > cur) out.push([cur, Math.min(g0, b)]);
    cur = Math.max(cur, g1);
  }
  if (cur < b) out.push([cur, b]);
  return out.filter(([p, q]) => q - p > 1e-6);
}

// Collider of a door/shutter/gate when CLOSED.
export function doorBox(id) {
  const d = DOORS[id];
  if (!d) return null;
  if (d.box) return { x: [...d.box.x], z: [...d.box.z], tall: true, id };
  const L = LEVELS[d.level];
  const [x0, x1] = L.bounds.x, [z0, z1] = L.bounds.z;
  const h = d.width / 2, [cx, cz] = d.at;
  if (d.block) return null;   // in a solid block: the block itself is the barrier
  switch (d.wall) {
    case 'N': return { x: [cx - h, cx + h], z: [z0 - WALL_T, z0], tall: true, id };
    case 'S': return { x: [cx - h, cx + h], z: [z1, z1 + WALL_T], tall: true, id };
    case 'W': return { x: [x0 - WALL_T, x0], z: [cz - h, cz + h], tall: true, id };
    case 'E': return { x: [x1, x1 + WALL_T], z: [cz - h, cz + h], tall: true, id };
    default: return null;
  }
}

export function carBox(c) {
  const alongZ = Math.abs(Math.sin(c.yaw)) < 0.5;   // N/S facing -> length along z
  const hx = (alongZ ? CAR.width : CAR.length) / 2, hz = (alongZ ? CAR.length : CAR.width) / 2;
  return { x: [c.at[0] - hx, c.at[0] + hx], z: [c.at[1] - hz, c.at[1] + hz], tall: false, id: 'car' };
}

// Everything solid that never moves: perimeter walls (minus door/shutter/gate openings), room
// walls, blocks, pillars, cars, solid props. Doors/shutters are NOT included: add doorBox(id)
// for each one that is currently closed (World.colliders() does this).
export function staticColliders(levelId) {
  const L = LEVELS[levelId];
  const out = [];
  const [x0, x1] = L.bounds.x, [z0, z1] = L.bounds.z;
  const gaps = { N: [], S: [], E: [], W: [] };
  for (const d of [...L.doors, ...L.shutters]) {
    if (!d.wall) continue;
    const c = d.wall === 'N' || d.wall === 'S' ? d.at[0] : d.at[1];
    gaps[d.wall].push([c - d.width / 2, c + d.width / 2]);
  }
  for (const [a, b] of splitRange(x0 - WALL_T, x1 + WALL_T, gaps.N)) out.push({ x: [a, b], z: [z0 - WALL_T, z0], tall: true, id: 'wall-N' });
  for (const [a, b] of splitRange(x0 - WALL_T, x1 + WALL_T, gaps.S)) out.push({ x: [a, b], z: [z1, z1 + WALL_T], tall: true, id: 'wall-S' });
  for (const [a, b] of splitRange(z0, z1, gaps.W)) out.push({ x: [x0 - WALL_T, x0], z: [a, b], tall: true, id: 'wall-W' });
  for (const [a, b] of splitRange(z0, z1, gaps.E)) out.push({ x: [x1, x1 + WALL_T], z: [a, b], tall: true, id: 'wall-E' });
  // room walls: the three sides away from the perimeter wall
  for (const d of L.doors) {
    const r = d.room;
    if (!r) continue;
    const T = ROOM_T, id = `room-${d.id}`;
    const far = { E: 'x1', W: 'x0', N: 'z0', S: 'z1' }[d.wall];
    const walls = [];
    if (d.wall === 'E' || d.wall === 'W') {
      walls.push({ x: [r.x[0] - (d.wall === 'W' ? T : 0), r.x[1] + (d.wall === 'E' ? T : 0)], z: [r.z[0] - T, r.z[0]] });
      walls.push({ x: [r.x[0] - (d.wall === 'W' ? T : 0), r.x[1] + (d.wall === 'E' ? T : 0)], z: [r.z[1], r.z[1] + T] });
      walls.push(far === 'x1' ? { x: [r.x[1], r.x[1] + T], z: [r.z[0], r.z[1]] } : { x: [r.x[0] - T, r.x[0]], z: [r.z[0], r.z[1]] });
    } else {
      walls.push({ x: [r.x[0] - T, r.x[0]], z: [r.z[0] - (d.wall === 'N' ? T : 0), r.z[1] + (d.wall === 'S' ? T : 0)] });
      walls.push({ x: [r.x[1], r.x[1] + T], z: [r.z[0] - (d.wall === 'N' ? T : 0), r.z[1] + (d.wall === 'S' ? T : 0)] });
      // a lift door in this room's far wall cuts a gap in it (N/S rooms only)
      const lift = (L.lifts || []).find((f) => f.room === d.id);
      const farZ = far === 'z1' ? [r.z[1], r.z[1] + T] : [r.z[0] - T, r.z[0]];
      const gaps = lift ? [[lift.at[0] - lift.width / 2, lift.at[0] + lift.width / 2]] : [];
      for (const [a, b] of splitRange(r.x[0], r.x[1], gaps)) walls.push({ x: [a, b], z: farZ });
    }
    for (const w of walls) out.push({ ...w, tall: true, id });
  }
  // lift cars (three walls round `car`, open on the door side)
  for (const f of L.lifts || []) {
    const c = f.car, T = ROOM_T, id = `car-${f.id}`;
    const zIn = f.at[1] > c.z[1] - 0.01 ? [c.z[0] - T, c.z[1]] : [c.z[0], c.z[1] + T];   // door on the +z side
    out.push({ x: [c.x[0] - T, c.x[0]], z: zIn, tall: true, id });
    out.push({ x: [c.x[1], c.x[1] + T], z: zIn, tall: true, id });
    out.push(f.at[1] > c.z[1] - 0.01 ? { x: [c.x[0] - T, c.x[1] + T], z: [c.z[0] - T, c.z[0]], tall: true, id }
      : { x: [c.x[0] - T, c.x[1] + T], z: [c.z[1], c.z[1] + T], tall: true, id });
  }
  for (const b of L.blocks) out.push({ x: [...b.x], z: [...b.z], tall: true, id: b.id });
  const s = L.pillarSize / 2;
  for (const p of L.pillars) out.push({ x: [p.at[0] - s, p.at[0] + s], z: [p.at[1] - s, p.at[1] + s], tall: true, id: 'pillar' });
  for (const c of L.cars) out.push(carBox(c));
  if (L.plateBox) {
    const [bx, , bz] = L.plateBox.position, [sx, , sz] = L.plateBox.size;
    out.push({ x: [bx - sx / 2, bx + sx / 2], z: [bz - sz / 2, bz + sz / 2], tall: false, id: 'plateBox' });
  }
  return out;
}

// All colliders for a level given the set of OPEN door/shutter ids (cracked doors count as closed).
export function collidersFor(levelId, openIds = new Set()) {
  const out = staticColliders(levelId);
  const L = LEVELS[levelId];
  for (const d of [...L.doors, ...L.shutters, ...(L.lifts || [])]) {
    if (openIds.has(d.id)) continue;
    const b = doorBox(d.id);
    if (b) out.push(b);
  }
  return out;
}

const inBox = (b, x, z) => x >= b.x[0] && x <= b.x[1] && z >= b.z[0] && z <= b.z[1];

// Circle (player) vs AABB overlap.
export function circleHitsBox(x, z, r, b) {
  const cx = Math.max(b.x[0], Math.min(x, b.x[1])), cz = Math.max(b.z[0], Math.min(z, b.z[1]));
  return (x - cx) ** 2 + (z - cz) ** 2 < r * r;
}

// Segment vs AABB (slab test), for camera line of sight.
export function segmentHitsBox(ax, az, bx, bz, b) {
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dz = bz - az;
  for (const [p, d, lo, hi] of [[ax, dx, b.x[0], b.x[1]], [az, dz, b.z[0], b.z[1]]]) {
    if (Math.abs(d) < 1e-9) { if (p < lo || p > hi) return false; continue; }
    let ta = (lo - p) / d, tb = (hi - p) / d;
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
    if (t0 > t1) return false;
  }
  return true;
}

export function isFacing(yaw, px, pz, tx, tz, coneDeg = TIMING.LINK_FACING_DEG) {
  const f = yawToDir(yaw);
  const dx = tx - px, dz = tz - pz, n = Math.hypot(dx, dz) || 1;
  return (f.x * dx + f.z * dz) / n >= Math.cos((coneDeg * Math.PI) / 180);
}

// Is the floor point (x,z) inside camera camId's view zone: horizontal cone + reach + line of
// sight (tall static colliders and closed doors cut it; cars do not).
export function cameraSees(camId, x, z, openIds = new Set()) {
  const c = CAMERAS[camId];
  if (!c || !c.live || !c.zone) return false;
  const [cx, , cz] = c.position, [lx, , lz] = c.lookAt;
  const dx = x - cx, dz = z - cz, dist = Math.hypot(dx, dz);
  if (dist > c.zone.reach || dist < 0.3) return false;
  const ln = Math.hypot(lx - cx, lz - cz) || 1;
  const cos = (dx * (lx - cx) + dz * (lz - cz)) / (dist * ln);
  const half = Math.min(c.zone.halfAngle, c.zone.wideHalf || TIMING.CAM_HALF_FOV || 90);
  if (cos < Math.cos((half * Math.PI) / 180)) return false;
  const sx = cx + (dx / dist) * 0.45, sz = cz + (dz / dist) * 0.45;   // step off the mount
  for (const b of collidersFor(c.level, openIds)) {
    if (!b.tall) continue;
    if (inBox(b, x, z)) return false;
    if (segmentHitsBox(sx, sz, x, z, b)) return false;
  }
  return true;
}

// Every live linkable camera that sees (x,z), nearest first (-> ctx.seen_by). Facing is ignored unless
// `yaw` is given (and TIMING.SEEN_NEEDS_FACING): then only cameras the player is turned towards.
export function seenBy(levelId, x, z, openIds = new Set(), yaw = null) {
  const face = (c) => yaw === null || !TIMING.SEEN_NEEDS_FACING || isFacing(yaw, x, z, c.position[0], c.position[2]);
  return LEVELS[levelId].cameras
    .filter((c) => c.linkable && c.live && cameraSees(c.id, x, z, openIds) && face(c))
    .map((c) => [c.id, Math.hypot(x - c.position[0], z - c.position[2])])
    .sort((a, b) => a[1] - b[1]).map((a) => a[0]);
}

// The nearest live linkable camera that sees the player, or null (selfCheck and the sims; the live link
// goes through seenBy). `yaw` is only used when TIMING.LINK_NEEDS_FACING is true.
export function linkCandidate(levelId, x, z, yaw, openIds = new Set()) {
  let best = null, bestD = Infinity;
  for (const c of LEVELS[levelId].cameras) {
    if (!c.linkable || !c.live) continue;
    if (!cameraSees(c.id, x, z, openIds)) continue;
    if (TIMING.LINK_NEEDS_FACING && !isFacing(yaw, x, z, c.position[0], c.position[2])) continue;
    const d = Math.hypot(x - c.position[0], z - c.position[2]);
    if (d < bestD) { bestD = d; best = c.id; }
  }
  return best;
}

// The live camera nearest to (x,z) on a level (speaking cameras included, e.g. CAM10): the
// default source of a guard line when nobody is linked.
export function nearestLiveCamera(levelId, x, z) {
  let best = null, bestD = Infinity;
  for (const c of LEVELS[levelId].cameras) {
    if (!c.live) continue;
    const d = Math.hypot(x - c.position[0], z - c.position[2]);
    if (d < bestD) { bestD = d; best = c.id; }
  }
  return best;
}

// Which camera's zone (ignoring facing) the point is in: for "seen but not linked" hints.
export function zoneAt(levelId, x, z, openIds = new Set()) {
  for (const c of LEVELS[levelId].cameras) if (c.linkable && cameraSees(c.id, x, z, openIds)) return c.id;
  return null;
}

// The door whose room contains the point (or its doorway), else null.
export function roomAt(levelId, x, z) {
  const L = LEVELS[levelId];
  for (const d of L.doors) {
    if (!d.room) continue;
    if (inBox(d.room, x, z)) return d.id;
    const b = doorBox(d.id);
    if (b && inBox(b, x, z)) return d.id;
  }
  for (const f of L.lifts || []) if (inBox(f.car, x, z)) return f.id;   // inside the lift car
  return null;
}

export function blindSpotAt(levelId, x, z) {
  for (const s of LEVELS[levelId].blindSpots || []) if (inBox(s.zone, x, z)) return s.id;
  return null;
}

// Is a close-up due for a player at (x,z,yaw)?  Returns the close-up id or null.
// `active` (optional Set of close-up ids) filters by the director's state (CLOSEUPS[id].when).
export function closeUpAt(levelId, x, z, yaw, active = null) {
  for (const [id, c] of Object.entries(CLOSEUPS)) {
    if (c.level !== levelId) continue;
    if (active && !active.has(id)) continue;
    if (Math.hypot(x - c.at[0], z - c.at[1]) > c.radius) continue;
    if (c.room && roomAt(levelId, x, z) !== c.room) continue;
    if (c.facingDeg && !isFacing(yaw, x, z, c.at[0], c.at[1], c.facingDeg)) continue;
    return id;
  }
  return null;
}

export function exitAt(levelId, x, z, openIds = new Set()) {
  const e = exitInfoAt(levelId, x, z, openIds);
  return e ? e.to : null;
}
// The whole exit entry ({to, arrive?, route, requires}) or null.
export function exitInfoAt(levelId, x, z, openIds = new Set()) {
  for (const e of LEVELS[levelId].exits) if (inBox(e.zone, x, z) && (!e.requires || openIds.has(e.requires))) return e;
  return null;
}

// The door the player is at (for "what's behind this door?" / "open it"), else null.
// Within `near` m: the nearest door whatever the facing (the player turns round to face the camera
// to show the note). Within `reach` m: only a door faced within 60 degrees. Lifts count ('LIFT-B2').
// The director also remembers the last non-null result for 5 s (ARCHITECTURE "ctx.facing_door").
export function facingDoorAt(levelId, x, z, yaw, reach = 3.5, near = 2.0) {
  let best = null, bestD = Infinity;
  const L = LEVELS[levelId];
  for (const d of [...L.doors, ...L.shutters, ...(L.lifts || [])]) {
    const dist = Math.hypot(x - d.at[0], z - d.at[1]);
    if (dist > reach || dist >= bestD) continue;
    if (dist > near && !isFacing(yaw, x, z, d.at[0], d.at[1], 60)) continue;
    best = d.id; bestD = dist;
  }
  return best;
}

// Drawings: where a drawn building symbol could be shown to a camera (the client sends /api/note a draw
// context there; the server's own place check is agent6/draw.py symbol_place). set = the symbols the 1B picks from.
export const SYMBOL_SPOTS = {
  lobby: { level: 'B2', set: 'lobby', room: 'D-206', rect: { x: [-1.8, 1.8], z: [-14.3, -11.5] }, cam: 'CAM1', see: [0, -12.6] },
  stair: { level: 'B1', set: 'stair', at: [-16, -6.3], radius: 2.5, cam: 'CAM7', see: [-16, -6.3] },
  fire: { level: 'B2', set: 'stair', at: [18.5, 13.2], radius: 2.2, cam: 'CAM4', see: [18.5, 13.2] },
};
/** The symbol spot the player stands at, or null. lobby: in D-206 or just outside its glass door (not the D-203
 *  front, where breaker numbers are shown), while the lift is not here; stair: by D-106 while it is shut. */
export function drawSpotAt(levelId, x, z, { liftHere = false, d106Open = false } = {}) {
  const S = SYMBOL_SPOTS;
  if (levelId === 'B2' && !liftHere) {
    const r = S.lobby.rect;
    if (roomAt('B2', x, z) === 'D-206' || (x >= r.x[0] && x <= r.x[1] && z >= r.z[0] && z <= r.z[1])) return 'lobby';
  }
  if (levelId === 'B1' && !d106Open && Math.hypot(x - S.stair.at[0], z - S.stair.at[1]) <= S.stair.radius) return 'stair';
  if (levelId === 'B2' && Math.hypot(x - S.fire.at[0], z - S.fire.at[1]) <= S.fire.radius) return 'fire';
  return null;
}

// Doors within `reach` m of the point, nearest first (context for the back end: "near").
export function doorsNear(levelId, x, z, reach = 6) {
  const L = LEVELS[levelId];
  return [...L.doors, ...L.shutters, ...(L.lifts || [])]
    .map((d) => [d.id, Math.hypot(x - d.at[0], z - d.at[1])])
    .filter(([, dd]) => dd <= reach).sort((a, b) => a[1] - b[1]).map(([id]) => id);
}

// Polylines ([[x,z],...]): length and the point at arc length s (clamped).
export function pathLength(path) {
  let s = 0;
  for (let i = 1; i < path.length; i++) s += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
  return s;
}
export function pointAlong(path, s) {
  let left = Math.max(0, s);
  for (let i = 1; i < path.length; i++) {
    const [ax, az] = path[i - 1], [bx, bz] = path[i];
    const seg = Math.hypot(bx - ax, bz - az);
    if (left <= seg || i === path.length - 1) {
      const t = seg ? Math.min(1, left / seg) : 1;
      return { x: ax + (bx - ax) * t, z: az + (bz - az) * t, heading: Math.atan2(-(bx - ax), -(bz - az)) };
    }
    left -= seg;
  }
  const [x, z] = path[path.length - 1];
  return { x, z, heading: 0 };
}
// Arc length along a path where it first crosses z >= zLine (Dave's "at the exit" mark).
export function arcLengthAtZ(path, zLine) {
  let s = 0;
  for (let i = 1; i < path.length; i++) {
    const [ax, az] = path[i - 1], [bx, bz] = path[i];
    const seg = Math.hypot(bx - ax, bz - az);
    if ((az - zLine) * (bz - zLine) <= 0 && bz !== az) return s + seg * ((zLine - az) / (bz - az));
    s += seg;
  }
  return s;
}

// ---------------------------------------------------------------------------
// Walk-throughs the level must allow (also used by headless tests to drive the player).
// `through` = doors/shutters that are open while walking that path.
// ---------------------------------------------------------------------------
export const TEST_PATHS = {
  B2: [
    { name: 'spawn->CAM2', pts: [[-11, -7.6], [-11, 10.4], [-1, 10.4]] },
    { name: 'CAM2->plateSpot', pts: [[-1, 10.4], [4.2, 9.6]] },
    { name: 'plateSpot->CAM4', pts: [[4.2, 9.6], [6, 8.8], [11, 8.8], [15.8, 10.2]] },
    { name: 'CAM4->cage->box', pts: [[15.8, 10.2], [14.2, 9.0], [14.2, 5.5], [17, 2], [19, 0.7], [20.8, 0.7], [21.0, 0.0]], through: ['D-204'] },
    { name: 'plateSpot->plantRoom', pts: [[4.2, 9.6], [4.2, 13.6], [4.2, 15.2]], through: ['D-202'] },
    { name: 'shutter->ramp', pts: [[1.0, 10.0], [1.0, 9.0], [1.0, 6.5]], through: ['SH-B2'] },
    { name: 'pumpRoom', pts: [[-11, -7.6], [-12, -4], [-17.5, -3.2], [-19.4, -2], [-21, -2]], through: ['D-201'] },
    { name: 'cleaner', pts: [[-11, -7.6], [-12, 4], [-17.5, 4.8], [-19.4, 6], [-21, 6]], through: ['D-207'] },
    { name: 'electrical', pts: [[-11, -7.6], [-9.5, -6.5], [-6.5, -6.5], [-3.5, -8.5], [-3.5, -13.4], [-3.5, -15]], through: ['D-203'] },
    { name: 'lifts', pts: [[-3.5, -8.5], [0, -13.4], [0, -15.5]], through: ['D-206'] },
    { name: 'binRoom', pts: [[14.2, 5.5], [14.2, -3], [14.2, -12.6], [19.6, -13], [21.2, -13]], through: ['D-205'] },
    { name: 'fireDoor', pts: [[14.2, 9.6], [17, 12.6], [18.5, 13.4]] },
    { name: 'spawn->CAM1', pts: [[-11, -7.6], [-9.5, -6.5], [-6.5, -6.5], [-3.5, -8.5], [0, -12.6]] },
    { name: 'liftCar', pts: [[0, -12.6], [0, -15.5], [0, -17.0], [0, -18.6]], through: ['D-206', 'LIFT-B2'] },
    { name: 'breakers', pts: [[-3.5, -8.5], [-3.5, -13.4], [-3.5, -15.4]], through: ['D-203'] },
    { name: 'spawn->CAM3', pts: [[-11, -7.6], [-12, -4], [-17.5, -3.2], [-18.4, -1.4], [-18.4, 5.4]] },
    { name: 'keyBoard', pts: [[-18.4, 5.4], [-19.4, 6], [-21.4, 6]], through: ['D-207'] },
    { name: 'keyRing', pts: [[14.2, -12.6], [19.6, -13], [21.0, -13], [21.5, -12.6]], through: ['D-205'] },
    { name: 'fireStair', pts: [[17, 12.6], [18.5, 13.4], [18.5, 15.0], [18.5, 16.4]], through: ['D-208'] },
    { name: 'darkExit', pts: [[-11, 7.2], [-18.4, 8.4], [-19.3, 11.6], [-21.0, 11.6], [-22.2, 11.4]], through: ['EX-B2'] },   // lights-out route
  ],
  B1: [
    { name: 'arrive->CAM6', pts: [[18, -6], [16, -3.5], [8.5, -3.5]] },
    { name: 'CAM6->junction', pts: [[8.5, -3.5], [-16, -3.5]] },
    { name: 'junction->gate', pts: [[-16, -3.5], [11.5, -3.5], [11.5, 11.0], [11.5, 13.5]], through: ['G-B1'] },
    { name: 'junction->stairsExit', pts: [[-16, -3.5], [-16, -6.5]], through: ['D-106'] },
  ],
  EXIT: [
    { name: 'spawn->street', pts: [[0, 1.5], [0, 19.6]], through: ['S-001'] },
    // arrivals
    { name: 'stairs->street', pts: [[-4.4, 4.6], [-1, 12], [0, 19.6]], through: ['S-001', 'D-006'] },
    { name: 'lift->street', pts: [[4.9, 5.0], [1.5, 12], [0, 19.6]], through: ['S-001', 'L-G'] },
    { name: 'fire->street', pts: [[4.9, 12.0], [1, 17], [0, 19.6]], through: ['S-001', 'D-009'] },
    { name: 'dark->street', pts: [[-4.9, 13.0], [-1, 17], [0, 19.6]], through: ['S-001', 'EX-GF'] },   // lights-out route
  ],
};

// Camera-zone facts the story depends on: [camId, x, z, expected].
const ZONE_FACTS = [
  ['CAM2', -1, 10.4, true],      // the opening: walking round the housing into CAM2
  ['CAM2', 4.2, 9.6, true],      // the plate spot / code stage
  ['CAM2', -11, -7.6, false],    // spawn is far away
  ['CAM4', 15.8, 10.2, true],    // bays 10-13
  ['CAM4', 14.2, 8.0, true],
  ['CAM4', 17, 2, false],        // in front of the cage: blind spot
  ['CAM4', 19, 0.7, false],
  ['CAM4', 18, -12, false],      // bin room corner
  ['CAM5', 18, -6, true],        // B1 arrival
  ['CAM6', 10, -3.5, true],
  ['CAM7', -16, -3.5, true],     // the junction (P2-CHOICE thumbs)
  ['CAM9', 11.5, 9.5, true],     // the gate
  ['CAM1', 0, -12.6, true],      // in front of the lift lobby
  ['CAM1', -3.5, -12.8, true],   // in front of the electrical room
  ['CAM1', -11, -7.6, false],
  ['CAM3', -18.4, -1.4, true],   // in front of the pump room (blue)
  ['CAM3', -18.4, 5.4, true],    // in front of the cleaner's cupboard (blue)
  ['CAM3', -11, -7.6, false],
  ['CAM4', 17, 12.6, true],      // the fire door approach (he can see you at the fire door)
  ['CAM7', -16, -6.3, true],     // at the stairwell door (slip, release)
  // the emergency exit's corner is a blind spot (Dave never sees the door; he only hears of it opening)
  ['CAM3', -19.3, 11.6, false],
  ['CAM2', -19.3, 11.6, false],
];

// ---------------------------------------------------------------------------
// selfCheck(): geometry sanity for every level. Returns { ok, errors[], notes[] }.
// ---------------------------------------------------------------------------
export function selfCheck() {
  const errors = [], notes = [];
  const r = PLAYER.radius;
  for (const lid of LEVEL_ORDER) {
    const L = LEVELS[lid];
    // spawn clear
    const [sx, , sz] = L.spawn.position;
    for (const b of collidersFor(lid)) if (circleHitsBox(sx, sz, r + 0.05, b)) errors.push(`${lid}: spawn hits ${b.id}`);
    // door collider must sit in a wall gap: nothing static overlaps it
    for (const d of [...L.doors, ...L.shutters]) {
      const db = doorBox(d.id);
      if (!db) continue;
      for (const b of staticColliders(lid)) {
        if (b.id === `room-${d.id}` || b.id === 'car') continue;
        const ox = Math.min(db.x[1], b.x[1]) - Math.max(db.x[0], b.x[0]);
        const oz = Math.min(db.z[1], b.z[1]) - Math.max(db.z[0], b.z[0]);
        if (ox > 0.01 && oz > 0.01) errors.push(`${lid}: ${d.id} collider overlaps ${b.id}`);
      }
      // the doorway in front of the door must be clear for the player
      if (d.wall) {
        const n = { N: [0, 1], S: [0, -1], E: [-1, 0], W: [1, 0] }[d.wall];
        const fx = d.at[0] + n[0] * 0.7, fz = d.at[1] + n[1] * 0.7;
        for (const b of staticColliders(lid)) if (circleHitsBox(fx, fz, r, b)) errors.push(`${lid}: in front of ${d.id} blocked by ${b.id}`);
      }
    }
    // rooms: inside bounds? (they must be OUTSIDE the level rect, behind the wall)
    for (const d of L.doors) {
      if (!d.room) continue;
      const [x0, x1] = L.bounds.x, [z0, z1] = L.bounds.z;
      const R = d.room;
      const inside = R.x[0] < x1 && R.x[1] > x0 && R.z[0] < z1 && R.z[1] > z0;
      if (inside) errors.push(`${lid}: room of ${d.id} overlaps the level floor`);
      const mx = (R.x[0] + R.x[1]) / 2, mz = (R.z[0] + R.z[1]) / 2;
      if (roomAt(lid, mx, mz) !== d.id) errors.push(`${lid}: roomAt fails for ${d.id}`);
    }
    // walk-throughs
    for (const p of TEST_PATHS[lid] || []) {
      const open = new Set(p.through || []);
      const cols = collidersFor(lid, open);
      for (let i = 1; i < p.pts.length; i++) {
        const [ax, az] = p.pts[i - 1], [bx, bz] = p.pts[i];
        const n = Math.ceil(Math.hypot(bx - ax, bz - az) / 0.1);
        for (let k = 0; k <= n; k++) {
          const x = ax + ((bx - ax) * k) / n, z = az + ((bz - az) * k) / n;
          const hit = cols.find((b) => circleHitsBox(x, z, r, b));
          if (hit) { errors.push(`${lid}: path ${p.name} blocked by ${hit.id} at (${x.toFixed(2)}, ${z.toFixed(2)})`); k = n + 1; i = p.pts.length; }
        }
      }
    }
    // spawn / every test path start is reachable from spawn? (cheap flood fill on a 0.25 m grid)
    const reach = floodFill(lid, new Set(L.shutters.map((s) => s.id).concat(L.doors.filter((d) => d.openable || d.keyOnly || d.darkRelease).map((d) => d.id),
      (L.lifts || []).map((f) => f.id))));
    for (const p of TEST_PATHS[lid] || []) {
      const [x, z] = p.pts[p.pts.length - 1];
      if (!reach(x, z)) errors.push(`${lid}: end of ${p.name} not reachable from spawn`);
    }
    for (const d of L.doors) if (d.room && d.openable && !reach((d.room.x[0] + d.room.x[1]) / 2, (d.room.z[0] + d.room.z[1]) / 2)) errors.push(`${lid}: room ${d.id} unreachable`);
  }
  for (const [cam, x, z, want] of ZONE_FACTS) {
    const got = cameraSees(cam, x, z);
    if (got !== want) errors.push(`zone: ${cam} sees (${x}, ${z}) = ${got}, want ${want}`);
  }
  // linking at the key spots when facing the camera
  for (const [lid, cam, x, z] of [['B2', 'CAM2', -1, 10.4], ['B2', 'CAM2', 4.2, 9.6], ['B2', 'CAM4', 15.8, 10.2], ['B1', 'CAM7', -16, -3.5],
    ['B2', 'CAM1', 0, -12.6], ['B2', 'CAM1', -3.5, -12.8], ['B2', 'CAM3', -18.4, -1.4], ['B2', 'CAM3', -18.4, 5.4], ['B2', 'CAM4', 17, 12.6],
    ['B1', 'CAM9', 11.5, 9.5], ['B1', 'CAM7', -16, -6.3]]) {
    const c = CAMERAS[cam];
    const yaw = yawTowards(x, z, c.position[0], c.position[2]);
    if (linkCandidate(lid, x, z, yaw) !== cam) errors.push(`link: facing ${cam} at (${x}, ${z}) does not link`);
    // with LINK_NEEDS_FACING off, the same spots link with your back to the camera too
    if (!TIMING.LINK_NEEDS_FACING && !seenBy(lid, x, z).includes(cam)) errors.push(`v7 link: ${cam} at (${x}, ${z}) not in seenBy`);
    if (!TIMING.LINK_NEEDS_FACING && !linkCandidate(lid, x, z, yaw + Math.PI)) errors.push(`v7 link: back to ${cam} at (${x}, ${z}) does not link`);
  }
  // coverage note: share of free floor seen by >= 1 live camera (blind spots are on purpose)
  for (const lid of ['B2', 'B1']) {
    const L = LEVELS[lid], cols = collidersFor(lid);
    let n = 0, seen = 0;
    for (let x = L.bounds.x[0] + 0.5; x < L.bounds.x[1]; x += 1) for (let z = L.bounds.z[0] + 0.5; z < L.bounds.z[1]; z += 1) {
      if (cols.some((b) => circleHitsBox(x, z, 0.2, b))) continue;
      n++; if (seenBy(lid, x, z).length) seen++;
    }
    notes.push(`v7 coverage ${lid}: ${Math.round((100 * seen) / Math.max(1, n))}% of free floor seen by a live camera`);
  }
  {
    const g = LEVELS.EXIT.nightGuard;
    for (const b of collidersFor('EXIT', new Set(['S-001']))) if (circleHitsBox(g.stop[0], g.stop[1], 0.35, b)) errors.push(`EXIT: nightGuard stop hits ${b.id}`);
    for (const [k, a] of Object.entries(LEVELS.EXIT.arrivals)) if (Math.hypot(a.position[0] - g.stop[0], a.position[2] - g.stop[1]) < 1.5) errors.push(`EXIT: nightGuard stops on arrival ${k}`);
    if (normCode('h7k 4mr') !== normCode(Object.keys(CODES)[0])) errors.push('normCode: code must ignore dash/space/case');
    for (const ch of normCode(Object.keys(CODES)[0])) if ('O0I1S5B8Z2G6'.includes(ch)) errors.push(`CODES: ambiguous character ${ch}`);
  }
  // close-ups reachable
  if (closeUpAt('B2', 4.2, 9.4, yawTowards(4.2, 9.4, 4.25, 8.02)) !== 'daveNote') errors.push('closeup: daveNote not triggered at the plate spot');
  if (closeUpAt('B2', 21.0, 0.0, 0) !== 'plate') errors.push('closeup: plate not triggered just inside the bike store');
  if (closeUpAt('B2', 18.5, 0.0, 0) === 'plate') errors.push('closeup: plate triggers from outside the cage');
  if (blindSpotAt('B2', 17, 2) !== 'cage-front') errors.push('blind spot: cage front missing');
  // the plant room is behind the player reading the plate
  {
    const d = DOORS['D-202'], s = LEVELS.B2.plateSpot.stand;
    const yawPlate = yawTowards(s[0], s[1], 4.25, 8.02);
    if (isFacing(yawPlate, s[0], s[1], d.at[0], d.at[1], 120)) errors.push('D-202 is not behind the plate reader');
  }
  // the EXIT.dave path (the companion's walk) is clear
  {
    const dv = LEVELS.EXIT.dave;
    const cols = collidersFor('EXIT', new Set(['S-001', 'D-006']));
    const n = Math.ceil(pathLength(dv.path) / 0.1);
    for (let k = 0; k <= n; k++) {
      const p = pointAlong(dv.path, (pathLength(dv.path) * k) / n);
      const hit = cols.find((b) => circleHitsBox(p.x, p.z, 0.3, b));
      if (hit) { errors.push(`EXIT: Dave's path blocked by ${hit.id} at (${p.x.toFixed(2)}, ${p.z.toFixed(2)})`); break; }
    }
    notes.push(`Dave path ${pathLength(dv.path).toFixed(1)} m, exit mark at ${arcLengthAtZ(dv.path, dv.exitLineZ).toFixed(1)} m`);
  }
  selfCheckV6(errors, notes);
  // codes: decoys at least 2 edits from both real codes
  const flat = (c) => c.replace(/-/g, '');
  for (const dcd of DECOY_CODES) for (const real of Object.keys(CODES)) if (editDistance(flat(dcd), flat(real)) < 2) errors.push(`decoy ${dcd} too close to ${real}`);
  return { ok: errors.length === 0, errors, notes };
}

// More checks: arrivals, close-ups, exits reachable, rooms/cars not overlapping, props in rooms.
function selfCheckV6(errors, notes) {
  const r = PLAYER.radius;
  const rect = (b) => ({ x: b.x, z: b.z });
  const overlap = (a, b) => Math.min(a.x[1], b.x[1]) - Math.max(a.x[0], b.x[0]) > 0.01 && Math.min(a.z[1], b.z[1]) - Math.max(a.z[0], b.z[0]) > 0.01;
  for (const lid of LEVEL_ORDER) {
    const L = LEVELS[lid];
    // rooms and lift cars must not overlap each other
    const rooms = [...L.doors.filter((d) => d.room).map((d) => [d.id, rect(d.room)]), ...(L.lifts || []).map((f) => [f.id, rect(f.car)])];
    for (let i = 0; i < rooms.length; i++) for (let j = i + 1; j < rooms.length; j++) {
      if (overlap(rooms[i][1], rooms[j][1])) errors.push(`${lid}: rooms ${rooms[i][0]} and ${rooms[j][0]} overlap`);
    }
    // every exit zone reachable with everything open
    const all = new Set([...L.doors, ...L.shutters, ...(L.lifts || [])].map((d) => d.id));
    const reach = floodFill(lid, all);
    for (const e of L.exits) {
      const cx = (e.zone.x[0] + e.zone.x[1]) / 2, cz = (e.zone.z[0] + e.zone.z[1]) / 2;
      // stairs exit: the zone's centre is against the stairwell block; test its outer half
      const tz = e.zone.z[1] - 0.05;
      if (!reach(cx, cz) && !reach(cx, tz)) errors.push(`${lid}: exit to ${e.to}${e.arrive ? ` (${e.arrive})` : ''} unreachable`);
      if (e.requires && !DOORS[e.requires]) errors.push(`${lid}: exit requires unknown ${e.requires}`);
      // closed => the zone is not reachable from outside (the door really blocks it)
      if (e.requires && e.to !== 'B1' && e.arrive !== 'stairs') {
        const shut = new Set(all); shut.delete(e.requires);
        if (floodFill(lid, shut)(cx, cz)) errors.push(`${lid}: exit ${e.arrive || e.to} reachable with ${e.requires} closed`);
      }
    }
    // props inside their rooms
    for (const key of ['breakerBoard', 'keyBoard', 'keyRing', 'liftTag', 'jobSheet']) {
      const p = L[key];
      if (!p) continue;
      const room = DOORS[p.room] && DOORS[p.room].room;
      const [x, , z] = p.position;
      if (!room || x < room.x[0] - 0.05 || x > room.x[1] + 0.05 || z < room.z[0] - 0.05 || z > room.z[1] + 0.05) errors.push(`${lid}: ${key} not inside ${p.room}`);
    }
  }
  // EXIT arrivals: spawn clear with that arrival's doors open, inside the hall
  for (const [name, a] of Object.entries(LEVELS.EXIT.arrivals)) {
    const cols = collidersFor('EXIT', new Set(a.open));
    const [x, , z] = a.position;
    for (const b of cols) if (circleHitsBox(x, z, r + 0.05, b)) errors.push(`EXIT: arrival ${name} hits ${b.id}`);
    if (!TEST_PATHS.EXIT.some((p) => p.pts[0][0] === x && p.pts[0][1] === z)) errors.push(`EXIT: arrival ${name} has no test path`);
  }
  for (const route of Object.values(EXIT_ROUTES)) if (!LEVELS.EXIT.arrivals[route.arrive]) errors.push(`route arrival ${route.arrive} missing`);
  // close-ups trigger where the player stands, and not from outside the room
  const cu = [['breakers', 'B2', -3.5, -15.2, 0], ['keyBoard', 'B2', -21.2, 6.0, YAW.W], ['keyRing', 'B2', 21.5, -12.6, 0],
    ['daveSlip', 'B1', -16.0, -6.0, YAW.N]];
  for (const [id, lid, x, z, yaw] of cu) if (closeUpAt(lid, x, z, yaw, new Set([id])) !== id) errors.push(`closeup: ${id} not triggered at (${x}, ${z})`);
  if (closeUpAt('B2', -3.5, -13.6, 0, new Set(['breakers']))) errors.push('closeup: breakers trigger from outside the room');
  // lift-power clues: each fires where it is read, and none steals another's spot
  for (const [id, x, z, tx, tz] of [['liftTag', 1.0, -16.3, 1.32, -17.3], ['dbPlate', -3.5, -12.8, -3.5, -14], ['jobSheet', 21.7, -1.6, 21.7, -2.75]]) {
    const got = closeUpAt('B2', x, z, yawTowards(x, z, tx, tz));
    if (got !== id) errors.push(`closeup: ${id} not triggered at (${x}, ${z}) (got ${got})`);
  }
  if (closeUpAt('B2', -3.5, -15.2, 0) !== 'breakers') errors.push('closeup: the DB-B2 plate steals the breaker board');
  if (closeUpAt('B2', 20.7, -0.9, yawTowards(20.7, -0.9, 21.7, -0.9)) !== 'plate') errors.push('closeup: the job sheet steals the plate');
  if (closeUpAt('B2', 0, -16.7, yawTowards(0, -16.7, 0, -17.3)) === 'liftTag') errors.push('closeup: the lift tag fires at the latch spot');
  if (closeUpAt('B2', -19.4, 6.0, YAW.W, new Set(['keyBoard']))) errors.push('closeup: keyBoard triggers from outside the room');
  // fire key use point and slip dwell point are free floor
  {
    const k = LEVELS.B2.fireKeyUse.at;
    for (const b of collidersFor('B2')) if (circleHitsBox(k[0], k[1], r, b)) errors.push(`B2: fireKeyUse point hits ${b.id}`);
    const s = LEVELS.B1.daveSlip.dwellAt;
    for (const b of collidersFor('B1')) if (circleHitsBox(s[0], s[1], r, b)) errors.push(`B1: slip dwell point hits ${b.id}`);
    const sd = LEVELS.B1.stairDave.at;
    if (Math.hypot(sd[0] - s[0], sd[1] - s[1]) < 0.8) errors.push('B1: stairDave stands in the doorway');
  }
  // drawings: symbol plates sit beside their door (>= 0.1 m outside its opening) on its wall; the spots are
  // free floor, reachable, and seen by their camera; the lift latch point is free floor with the lift doors shut
  for (const lid of ['B2', 'B1']) {
    for (const sp of LEVELS[lid].symbolProps || []) {
      if (!['triangle', 'wrench', 'door', 'hand'].includes(sp.sym)) errors.push(`${lid}: symbol ${sp.id} has an unknown pictogram`);
      const near = [...LEVELS[lid].doors, ...(LEVELS[lid].lifts || [])].filter((d) => Math.hypot(d.at[0] - sp.at[0], d.at[1] - sp.at[2]) < 1.6);
      if (!near.length) errors.push(`${lid}: symbol ${sp.id} is not next to a door`);
      for (const d of near) {
        const ns = Math.abs(sp.at[2] - d.at[1]) < 0.1;   // on a N/S wall
        const off = ns ? Math.abs(sp.at[0] - d.at[0]) - d.width / 2 : 1;
        const above = sp.at[1] - sp.size / 2 >= (d.height || 2.1) - 0.05;
        if (ns && !above && off - sp.size / 2 < 0.1) errors.push(`${lid}: symbol ${sp.id} overlaps ${d.id}'s opening`);
      }
    }
  }
  for (const [name, sp] of Object.entries(SYMBOL_SPOTS)) {
    const [x, z] = sp.see;
    for (const b of collidersFor(sp.level)) if (circleHitsBox(x, z, r, b)) errors.push(`spot ${name}: (${x}, ${z}) hits ${b.id}`);
    if (!seenBy(sp.level, x, z).includes(sp.cam)) errors.push(`spot ${name}: ${sp.cam} does not see (${x}, ${z})`);
    if (drawSpotAt(sp.level, x, z) !== name) errors.push(`spot ${name}: drawSpotAt misses (${x}, ${z})`);
  }
  if (drawSpotAt('B2', -3.5, -12.8)) errors.push('spot lobby: the D-203 front counts as a symbol spot');
  {
    const la = LEVELS.B2.liftLatch.at;
    for (const b of collidersFor('B2', new Set(['D-206']))) if (circleHitsBox(la[0], la[1], r, b)) errors.push(`B2: liftLatch point hits ${b.id}`);
    if (roomAt('B2', la[0], la[1]) !== 'D-206') errors.push('B2: liftLatch point is not in the lift lobby');
  }
  // the breaker board really has both tripped circuits labelled, and "lift" differs from the records
  if (BREAKERS.labels[7] !== 'LIFT' || !BREAKERS.tripped.includes(7) || !BREAKERS.tripped.includes(4)) errors.push('BREAKERS: lift must be 7 and tripped, B1 lighting 4 and tripped');
  // facingDoorAt sanity
  if (facingDoorAt('B2', -18.6, 5.9, YAW.W) !== 'D-207') errors.push('facingDoorAt: cleaner door not found');
  if (facingDoorAt('B2', 0, -15.8, YAW.N) !== 'LIFT-B2') errors.push('facingDoorAt: lift not found from the lobby');
  // showing a note at CAM3 / CAM1 while standing at a door (facing the camera, back to the door)
  for (const [cam, x, z, door] of [['CAM3', -18.6, 5.8, 'D-207'], ['CAM3', -18.6, -1.8, 'D-201'], ['CAM1', -3.5, -12.9, 'D-203'], ['CAM7', -16, -6.3, 'D-106']]) {
    const c = CAMERAS[cam], lid = c.level, yaw = yawTowards(x, z, c.position[0], c.position[2]);
    if (linkCandidate(lid, x, z, yaw) !== cam) errors.push(`link: at ${door} facing ${cam} does not link`);
    if (facingDoorAt(lid, x, z, yaw) !== door) errors.push(`facingDoorAt: at ${door} facing ${cam} gives ${facingDoorAt(lid, x, z, yaw)}`);
  }
  notes.push(`v6: ${Object.keys(EXIT_ROUTES).length} exits, live linkable cameras ${Object.values(CAMERAS).filter((c) => c.live && c.linkable).map((c) => c.id).join(' ')}`);
}

function floodFill(lid, openIds) {
  const L = LEVELS[lid];
  const cols = collidersFor(lid, openIds);
  const xs = [L.bounds.x[0] - 6, L.bounds.x[1] + 6], zs = [L.bounds.z[0] - 6, L.bounds.z[1] + 9];
  const step = 0.25, W = Math.ceil((xs[1] - xs[0]) / step), H = Math.ceil((zs[1] - zs[0]) / step);
  const free = (i, j) => !cols.some((b) => circleHitsBox(xs[0] + i * step, zs[0] + j * step, PLAYER.radius * 0.9, b));
  const seen = new Uint8Array(W * H);
  const si = Math.round((L.spawn.position[0] - xs[0]) / step), sj = Math.round((L.spawn.position[2] - zs[0]) / step);
  const q = [[si, sj]];
  seen[sj * W + si] = 1;
  while (q.length) {
    const [i, j] = q.pop();
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const a = i + di, b = j + dj;
      if (a < 0 || b < 0 || a >= W || b >= H || seen[b * W + a]) continue;
      if (!free(a, b)) { seen[b * W + a] = 2; continue; }
      seen[b * W + a] = 1;
      q.push([a, b]);
    }
  }
  return (x, z) => {
    const i = Math.round((x - xs[0]) / step), j = Math.round((z - zs[0]) / step);
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) if (seen[(j + dj) * W + (i + di)] === 1) return true;
    return false;
  };
}

function editDistance(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] !== b[j - 1]));
  }
  return dp[a.length][b.length];
}
