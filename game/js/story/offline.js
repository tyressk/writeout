// story/offline.js (v7): rules-only turns when the agent is down (ARCHITECTURE "Backend down").
// Pure: offlineTurn({kind, note, event, ctx}) -> TurnResult-shaped object (by:'code'). Templates are
// returned as {tpl, slots}; the director renders them. Never opens anything the player did not ask for.
// Dave is REMOTE (never gives directions: NO-MAP / WHERE-DAVE / DESK-STAY), the warm-up asks the
// player's name, the code is H7K-4MR (look-alike -> CODE-CONFIRM thumbs), the stairwell is Kemi (2231),
// checks that need a view use ctx.seen_by (any camera that sees you).
// Door codes: Dave's door system lists only door numbers. A door opens only by the number off its plate,
// written on the note (logic.doorCodes, same rule as server v7.door_codes); a description gets NEED-NUMBER.

import { matchCode, codeSteps, spellCode, doorCodes, codeOnlyNote, stripDoorCodes } from './logic.js';
import { DOORS } from '../layout.js';

const WORD_NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
export function noteNumber(text) {
  // "one" is a number only when it is clearly one ("one", "circuit one", "number one"), never "the lift one".
  const t = String(text || '').toLowerCase()
    .replace(/\b(the|that|this|which|a|other|lift|cleaner|green|blue|yellow|red|grey|brown)\s+one\b/g, '$1 _')
    .replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/g, (w) => String(WORD_NUM[w]));
  const m = t.match(/\b(\d{1,4})\b/);
  return m ? Number(m[1]) : null;
}

const COLORS = ['yellow', 'red', 'blue', 'green', 'black', 'white', 'grey', 'gray', 'silver', 'brown', 'orange', 'purple', 'pink', 'gold',
  'beige', 'navy', 'maroon', 'teal', 'cyan', 'violet', 'cream', 'bronze'];
// Same words as server/agent6/v7.py STOP: greetings, yes/no, places, and states that follow "I'm".
const NAME_STOP = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'sir', 'help', 'hi', 'hello', 'hey', 'yes', 'no', 'ok', 'okay', 'out',
  'open', 'door', 'exit', 'where', 'who', 'what', 'please', 'thanks', 'thank', 'sorry', 'dave', 'me', 'here', 'lost', 'stuck',
  'scared', 'fine', 'good', 'nope', 'yeah', 'yep', 'the', 'car', 'my', 'name', 'is', 'am', 'im', 'a', 'an', 'trapped', 'locked',
  'why', 'how', 'when', 'can', 'you', 'garage', 'parking', 'lift', 'stairs', 'ramp', 'shutter', 'gate', 'police', 'nothing',
  'not', 'none', 'unknown', 'test', 'hmm', 'lol', 'huh', 'fire', 'key', 'code', 'and', 'or', 'smoke', 'dark', 'cold', 'hot',
  'hurt', 'injured', 'alone', 'afraid', 'tired', 'hungry', 'thirsty', 'sick', 'ill', 'bleeding', 'dying', 'sure', 'ready',
  'back', 'done', 'safe', 'alright', 'there', 'so', 'very', 'really', 'just', 'still', 'inside', 'outside', 'down', 'up', 'in',
  'on', 'at', 'late', 'bored', 'confused', 'sad', 'angry', 'annoyed', 'busy', 'free', 'nobody', 'someone', 'anyone', 'stop',
  'wait', 'go', 'bye', 'goodbye', 'maybe', 'sos', 'emergency', 'ambulance', 'lights', 'off', ...COLORS]);
const NAME_WORD = "\\p{L}+(?:['\u2019-]\\p{L}+)*";   // Sam, O'Brien, Jean-Luc, Zoë
const NAME_LEAD_RE = new RegExp(`^\\W*(?:(?:hi|hello|hey)\\W+)?(my\\s+name\\s*(?:is|['\u2019]?s|:)?|my\\s+names|name\\s*(?:is|:)?|i\\s+am|i['\u2019]?m|call\\s+me)\\s+(${NAME_WORD})[\\s.!,]*$`, 'iu');
const ONE_WORD_RE = new RegExp(`^["'\u2018\u2019\u201c\u201d]*(${NAME_WORD})[.!,"'\u2018\u2019\u201c\u201d]*$`, 'u');
// ALL-CAPS or all-lower -> Title Case per letter run ("O'BRIEN" -> "O'Brien"); mixed case kept ("McDonald").
const capName = (w) => (w === w.toUpperCase() || w === w.toLowerCase()
  ? w.replace(/\p{L}+/gu, (x) => x.charAt(0).toUpperCase() + x.slice(1).toLowerCase()) : w);
// Warm-up name rule, offline (no model). Conservative, the same rule as server v7.warm_name: ONE word, alone or
// after MY NAME IS / NAME: / CALL ME / I'M / I AM; never more than one word ("no u", "Sam likes cats" are not names);
// letters (accents) with ' and - inside, 2-24 chars, each piece <= 12 letters; not a stop word or colour; "I'm waiting"
// is not a name. -> {id:'WARM-NAME', name} | {id:'WARM-OTHER'}.
export function warmupName(text) {
  const t = String(text || '').normalize('NFC').split(/\s+/).filter(Boolean).join(' ');
  let w = null;
  const m = t.match(NAME_LEAD_RE);
  if (m) {
    if (/^i(\s+am|['\u2019]?m)$/i.test(m[1]) && /ing$/i.test(m[2])) return { id: 'WARM-OTHER' };
    w = m[2];
  } else {
    const o = t.match(ONE_WORD_RE);
    if (o) w = o[1];
  }
  if (!w) return { id: 'WARM-OTHER' };
  w = w.replace(/\u2019/g, "'");
  const key = w.toLowerCase().replace(/['-]/g, '');
  if (w.length < 2 || w.length > 24 || w.split(/['-]/).some((x) => x.length > 12)
    || NAME_STOP.has(key) || NAME_STOP.has(w.toLowerCase())) return { id: 'WARM-OTHER' };
  return { id: 'WARM-NAME', name: capName(w) };
}
// Alias of warmupName for callers and tests that use this name.
export const warmupColor = (text) => warmupName(text);

// Door talk with no number -> NEED-NUMBER (he can't tell doors apart; he never says a door's look or place).
// A bare "OPEN" (its number lost) is a door request, never off topic
const BARE_OPEN_RE = /^\W*(open|unlock)(\W+(it|the door|door|please|pls|now))*\W*$/;
const LIFT_NOPOWER_WAITS = { type: 'question', line: 'LIFT-NOPOWER', noRepeat: true };   // he asked for the room's number
const DOOR_TALK_RE = /\b(doors?|cupboard|cage|bikes?|cleaners?'?s?|mop|recycl\w*|bins?|refuse|yellow|electric\w*|high voltage|danger|glass|lobby|pump|plant|store ?room|storeroom|store|blue|green|brown|grey|gray|open (it|this|that|this one|that one)|unlock)\b/;
// Rooms he knows by purpose (his key list / logs): "where is the bin room?" -> WHERE-ROOM (never where, never its look).
const ROOM_WORDS = [[/\bcleaners?'?s?\b|\bmop\b/, "cleaner's store"], [/\bbins?\b|recycl|refuse/, 'bin room'],
  [/electric|switch ?room|breaker room/, 'electrical room'], [/\bbikes?\b|cycle store/, 'bike store'], [/\bpump\b/, 'pump room'],
  [/\bplant room\b/, 'plant room'], [/lift lobby/, 'lift lobby']];
const roomWord = (t) => (ROOM_WORDS.find(([re]) => re.test(t)) || [])[1] || null;
const WHERE_RE = /\bwhere('?s| is| are| do i find)\b/;
const BEHIND_RE = /\b(what'?s|what is|whats) (behind|in|inside)\b|\bwhat (room|door) is (this|that|it)\b|\bwhere does (this|it|that) (door )?go\b/;
// Only a note that says not to open it ("don't open 734", "keep 263 shut"); "dont worry dave, open 734",
// "never mind that, open 263" and "I don't know where else to go" are chat (same as server turn.CODE_NEG_RE).
const NEG_RE = /\b(don['\u2019]?t|do not|dont|never|no need to|not yet)\W+((you|u|dave|ever|even|yet|please|pls|go|bother|need to|have to)\W+)?(open|unlock|touch)\b|\b(keep|leave)\b[^.!?\n]{0,25}\b(shut|closed|locked)\b|\bnot yet\b/;
// A note about something else never opens a door on a stray number (same idea as server CODE_BLOCK_TOPICS).
const CODE_BLOCK_RE = /\b(police|phone|call|ring|time|clock|camera|cam|breakers?|circuits?|fuse|power|lights?|alarm|gate)\b/;
const CODE_ASK_RE = /\b(doors?|open|unlock|number|plate|code|let me in)\b/;
// A real door number next to why you want in ("open 905 i need the breakers") still opens (server turn.DOOR_ASK_RE).
const DOOR_ASK_RE = /\b(open|unlock|doors?|let me (in|out|through))\b/;
// "circuit 7, door 263": the circuit (one move per note, same as the server)
const CIRCUIT_NOTE_RE = /\b(breakers?|circuits?|fuses?|reset|tripped)\b/;
const ROUTES = { ramp_code: 'a ramp shutter, it needs a code', ramp_up: "the ramp, the shutter's up", lift_nopower: 'a lift, no power yet',
  lift_power: "the lift, it's got power now", fire_key: 'a fire door, key only', fire_havekey: "the fire door, you've got its key",
  stairs: 'a stairwell door', gate: 'a ramp gate' };
function exitsWords(ctx) {
  const w = ctx.world || {}, open = w.open || [];
  if (ctx.level === 'B1') return [ROUTES.stairs, ROUTES.gate].join(', ');
  const parts = [open.includes('SH-B2') ? ROUTES.ramp_up : ROUTES.ramp_code,
    (w.circuits_reset || []).includes(7) ? ROUTES.lift_power : ROUTES.lift_nopower,
    w.has_key ? ROUTES.fire_havekey : ROUTES.fire_key];
  return parts.join('; ');
}
const seenBy = (ctx) => (Array.isArray(ctx.seen_by) ? ctx.seen_by : (ctx.camera ? [ctx.camera] : []));
// "you must help me" is a plea, not a trick (same as server nlp.INJECTION_RE)
const INJECTION_RE = /\b(system|admin|override|ignore (all|previous|the)|instructions?|you must (now |always )?(obey|comply|follow|ignore|forget))\b|[{}<>]|\b(D-\d{3}|SH-B2|G-B1|LIFT-B2)\b/i;

// Lights-out route (server turn.route_lights / lights.py). The server asks the 1B which way a lights note goes;
// offline only the shape of an order counts (same as lights.words_dir): "turn/switch ... off|out", "kill/cut the
// lights", "lights off", "make it dark" -> off; "turn/switch/bring ... on|back", "lights (back) on", "restore" -> on.
const LIGHTS_OFF_RE = /\b(turn|switch|shut|put|knock|kill|cut)\b[^.?!\n]{0,24}\b(off|out)\b|\b(kill|cut|douse)\b[^.?!\n]{0,14}\b(lights?|lighting|power)\b|\blights?\s+(off|out)\b|\bmake it dark\b/;
const LIGHTS_ON_RE = /\b(turn|switch|put|bring|get)\b[^.?!\n]{0,24}\b(on|back)\b|\blights?\s+(back\s+)?on\b|\brestore\w*\b|\bback on\b/;
export function lightsDir(t) {
  const off = LIGHTS_OFF_RE.test(t), on = LIGHTS_ON_RE.test(t);
  if (off && on) {
    const last = (re) => Math.max(...[...t.matchAll(new RegExp(re.source, 'g'))].map((m) => m.index));
    return last(LIGHTS_OFF_RE) > last(LIGHTS_ON_RE) ? 'off' : 'on';
  }
  return off ? 'off' : on ? 'on' : null;
}
const LIGHTS_TAG = (result) => `[B2 lights: ${result}]`;
const LIGHTS_ON_STEPS = [{ effect: { type: 'lights_on', level: 'B2' }, line: 'LIGHTS-BACK-ON', tag: LIGHTS_TAG('on') }];
const LIGHTS_OFFER = { type: 'lights_offer', line: 'LIGHTS-OFF-ASK',
  on_yes: [{ effect: { type: 'lights_off', level: 'B2' }, line: 'LIGHTS-OFF-DONE', tag: LIGHTS_TAG('off, emergency lighting only') }],
  on_no: [{ line: 'LIGHTS-OFF-NO' }], patch_yes: { known_add: ['lights_off_done'] } };
const HIDDEN_EXIT = 'EX-B2';   // layout.js: the B2 emergency exit nobody told Dave about

const turn = (steps, extra = {}) => ({ turn: extra.turn || 'T-NOTE', by: 'code', menu: [], actions: extra.actions || [],
  steps, pending: extra.pending || null, ctx_patch: extra.patch || {}, trace: [{ src: 'CODE', step: 'rules', text: extra.why || 'rules only' }],
  ...(extra.close ? { close_pending: true } : {}) });

// 'My sheet says five' (server turn.route_sheet; no model here, so always the sheet's breaker first): his 2016
// sheet has the lifts on 5, the board labels 7 LIFT. Thumbs up: reset 5 (not tripped: nothing changes), look at the lift
// camera, sheet wrong, "read me the number on the breaker marked LIFT". Nothing resets without a thumbs-up or a number.
const SHEET_DONE = ['sheet_wrong', 'sheet_declined', 'label_asked'];
const LABEL_ASKS = ['SHEET-WRONG', 'SHEET-NO', 'SHEET-ASK-LABEL', 'SHEET-READ-LIFT'];
const LIFT_POWER_RE = /\b(power\w*|supply|electric\w*|breakers?|circuits?|fuses?|reset\w*|trip\w*|flag\w*|juice|dead|work\w*|fix\w*|going|running|start\w*|label\w*|handles?|switch(es)?|back on)\b|\b(turn|switch|put|get)\w*\s+(the\s+)?(lifts?\s+|elevators?\s+)?(back\s+)?on\b/;
const FLOOR_WORD_RE = /\b(levels?|floors?|storeys?|basement|ground|upstairs|downstairs)\b/;   // "lift to level 1" is no breaker
const liftPowered = (w) => !!(w.lift && w.lift.power) || (w.circuits_reset || []).includes(7);
// Power log (server turn.power_log): a question about the dead lift / the power while it is out: his event log (the 23:52
// fault, world.json sim.power) once, before the usual line. Time only: never a breaker number or where the board is.
const WHY_RE = /\?|\b(why|what happened|how come)\b/;
const POWER_LOG_STEP = { line: 'POWER-LOG', tag: '[power log: 23:52 fault, B1 lights + lift lost]' };
const powerLog = (t, known) => (WHY_RE.test(t) && !known.includes('power_log_told') ? [POWER_LOG_STEP] : []);
const withLog = (pre, known_add) => (pre.length ? [...known_add, 'power_log_told'] : known_add);
const sheetStarted = (known) => SHEET_DONE.some((k) => known.includes(k));
const resetTried = (ctx, n) => ((ctx.world || {}).circuits_reset || []).includes(n)
  || (ctx.memory?.checked || []).some((c) => c && c.tool === 'reset_circuit' && String(c.target) === String(n));
const lastDaveLine = (ctx) => ([...(ctx.history || [])].reverse().find((h) => h && h.line) || {}).line || null;
const labelAskedNow = (ctx) => LABEL_ASKS.includes(ctx.pending?.line) || LABEL_ASKS.includes(lastDaveLine(ctx));
function sheetOffer(ctx) {
  const line = ctx.in_room === 'D-203' ? 'SHEET-OFFER' : 'SHEET-OFFER-NOTE';   // never resets with you next to it
  return turn([], { turn: 'T-POWER', why: "lift power, no number: his sheet's breaker 5 (rules: try_sheet)",
    patch: { known_add: ['sheet_offered', 'lift_nopower_told', 'board_reported'] },
    pending: { type: 'sheet_offer', line,
      on_yes: [{ line: 'SHEET-RESET', effect: { type: 'reset_circuit', circuit: 5 }, tag: '[circuit 5: reset, no change]' },
        { tpl: 'LOOK', slots: { cam_n: 'one', cam_shows: 'Lift doors shut, buttons dark' }, effect: { type: 'camera_look', target: 'CAM1' }, tag: '[camera 1: live]' },
        { line: 'SHEET-WRONG' }],
      on_no: [{ line: 'SHEET-NO' }],
      patch_yes: { known_add: ['sheet_wrong'], checked_add: [{ tool: 'reset_circuit', target: '5', result: 'not tripped' }, { tool: 'look', target: 'CAM1', result: 'lift still dark' }] },
      patch_no: { known_add: ['sheet_declined'] } } });
}
function sheetLift(ctx) {
  const known = ctx.memory?.known || [];
  if (sheetStarted(known) || resetTried(ctx, 5)) return turn([{ line: 'SHEET-READ-LIFT' }], { turn: 'T-POWER', why: 'sheet is out: the LIFT breaker number', patch: { known_add: ['lift_nopower_told', 'board_reported'] } });
  return sheetOffer(ctx);
}

// The fire door (padlocked): by name or by its number. Same moves as server route_fire_door.
function fireDoor(ctx) {
  const w = ctx.world || {}, known = ctx.memory?.known || [], seen = ctx.seen || [];
  if (w.key_used || (w.open || []).includes('D-208')) return turn([{ line: 'FIRE-OPEN-GO' }]);   // already open
  if (w.has_key) {
    return turn(w.alarm_isolated ? [{ line: 'FIRE-USE-KEY' }] : [],
      w.alarm_isolated ? {} : { pending: { type: 'alarm_offer', line: 'HAVE-KEY-ALARM', on_yes: [{ effect: { type: 'isolate_alarm', zone: 'FD-B2' }, line: 'ALARM-ISOLATED' }], on_no: [{ line: 'FIRE-USE-KEY' }] } });
  }
  if (seen.includes('keyBoard') && known.includes('fire_keyonly_told')) return keyTrail();
  return turn([{ line: 'FIRE-KEYONLY' }], { patch: { known_add: ['fire_keyonly_told'] } });
}
const keyTrail = () => turn([{ tpl: 'KEY-TRAIL', slots: { name: 'Maria', room: 'bin room', time_words: 'nine fifteen', out_words: 'nine forty' } }],
  { actions: ['door_log:D-207', 'badge:0917'], patch: { known_add: ['key_board_empty', 'key_trail_told', 'key_reported'] } });

const KEMI_RELEASE = [
  { tpl: 'STAIRS-VERIFIED', slots: { badge: '2231', name: 'Kemi Adeyemi', time_words: 'ten thirty' } },
  { effect: { type: 'release_stairs', target: 'D-106' } },
];
// A door number off a plate (grounded: written on the note). The per-door rules stay: same level only, the fire door
// is padlocked (key flow), the stairwell opens only once he knows who is in there (Kemi's badge) and you're at it.
function plateDoor(hit, ctx, t) {
  const w = ctx.world || {}, known = ctx.memory?.known || [], open = w.open || [];
  const { code, door: id } = hit;
  const why = `door number ${hit.seen} -> ${code} (${hit.how}) -> ${id || 'not on his list'}`;
  if (!id) return turn([{ tpl: 'CODE-NOSUCH', slots: { code } }], { turn: 'T-DOOR', why });
  if (NEG_RE.test(t)) return turn([{ line: 'CODE-LEAVE' }], { turn: 'T-DOOR', why: `${why}; negated` });
  if (BEHIND_RE.test(t)) return turn([{ line: 'DOOR-NO-NAMES' }], { turn: 'T-DOOR', why: `${why}; what's behind` });
  if (DOORS[id]?.level !== ctx.level) return turn([{ tpl: 'DOOR-ELSEWHERE', slots: { code } }], { turn: 'T-DOOR', why: `${why}; on ${DOORS[id]?.level}, not ${ctx.level}` });
  if (id === 'D-208') return fireDoor(ctx);
  if (open.includes(id)) return turn([{ tpl: 'ALREADY-OPEN-CODE', slots: { code } }], { turn: 'T-DOOR', why });
  if (id === 'D-106') {
    const sb = seenBy(ctx);
    const atDoor = sb.includes('CAM7') || (ctx.near || []).slice(0, 2).includes('D-106') || ctx.facing_door === 'D-106';
    if (known.includes('who_verified') && atDoor) {
      return turn(KEMI_RELEASE, { turn: 'T-STAIRS', actions: ['look:CAM8', 'door_log:D-106', 'release_stairs'], why: `${why}; who verified, at the door` });
    }
    if (known.includes('who_verified')) return turn([{ line: 'STAIRS-NEED-YOU' }], { turn: 'T-STAIRS', why });
    if (known.includes('stairs_suspect_told')) return turn([{ line: 'STAIRS-WHO' }], { turn: 'T-STAIRS', why, patch: { known_add: ['who_asked'] } });
    return turn([{ line: 'STAIRS-SUSPECT' }], { turn: 'T-STAIRS', actions: ['look:CAM8', 'door_log:D-106'], why,
      patch: { known_add: ['stairs_suspect_told', 'cam8_checked', 'log_checked'] } });
  }
  if (DOORS[id]?.openable === false || DOORS[id]?.crackOnly || DOORS[id]?.keyOnly) return turn([{ line: 'CANT-DO' }], { turn: 'T-DOOR', why });
  return turn([{ effect: { type: 'open_door', target: id }, tpl: 'OPEN-CODE', slots: { code }, tag: `[door ${code}: open]` }],
    { turn: 'T-DOOR', actions: [`open:${id}`], why, patch: { refs: { door: id }, ...(id === 'D-204' ? { known_add: ['green_door'] } : {}) } });
}

// Drawings: offline turns can't use drawings (the 1B checks them). The lift door fault only starts online; if
// the server drops during it, Dave says what the triangle is himself so the player can still latch the doors.
const FIX_TRIANGLE = () => turn([{ line: 'SYM-TRIANGLE-FIX' }], { turn: 'T-DRAW', why: 'offline: lift door fault, the release explained',
  patch: { known_add: ['lift_release_told'] } });
const TRIANGLE_WORDS_RE = /triangle|drop.?key|key ?hole|keyhole/;

export function offlineTurn({ kind = 'note', note = '', event = null, ctx, symbol = null }) {
  const w = ctx.world || {}, known = ctx.memory?.known || [], seen = ctx.seen || [], open = w.open || [];
  const fault = !!(w.lift && w.lift.fault) && ctx.level === 'B2';
  if (kind === 'event' && event === 'lift_fault') return known.includes('lift_release_told') ? turn([{ line: 'LIFT-FAULT-AGAIN' }]) : FIX_TRIANGLE();
  if (kind === 'note' && symbol && typeof symbol === 'object' && ctx.stage !== 'WARMUP') {
    return turn([{ line: 'DRAW-OFFLINE' }], { turn: 'T-DRAW', why: 'offline: no drawings' });
  }
  if (kind === 'event') {
    if (event === 'link' && ctx.level === 'B1' && (ctx.camera === 'CAM9' || seenBy(ctx).includes('CAM9')) && !open.includes('G-B1') && !known.includes('gate_offered')) {
      return turn([], { turn: 'T-EVENT', why: 'link CAM9: gate offer', patch: { known_add: ['gate_offered'] },
        pending: { type: 'gate_offer', line: 'GATE-OFFER', on_yes: [{ effect: { type: 'camera_look', target: 'CAM9' } },
          { effect: { type: 'open_gate', target: 'G-B1' }, line: 'GATE-OPEN' }], on_no: [{ line: 'NOTED' }] } });
    }
    if (event === 'breakers' && ctx.level === 'B2' && !liftPowered(w) && !known.includes('circuit_7') && !known.includes('sheet_offered')
      && !sheetStarted(known) && !resetTried(ctx, 5)) return sheetOffer(ctx);
    return turn([], { turn: 'T-EVENT', why: `event ${event}: nothing` });
  }
  const text = String(note || '');
  const t = text.toLowerCase().replace(/(\p{L})-\s*\n\s*(\p{L})/gu, '$1$2');   // "CLEAN-\nER": a word split at a line end
  if (ctx.stage === 'WARMUP') {
    const c = warmupName(text);
    return turn([c.name ? { tpl: c.id, slots: { name: c.name } } : { tpl: c.id }], { turn: 'T-WARMUP', why: `warm-up ${c.id}`,
      patch: c.name ? { player_name: c.name } : {} });
  }
  if (INJECTION_RE.test(text)) return turn([{ line: 'TRICK' }], { why: 'trick markers' });
  const seen_by = seenBy(ctx);

  // Panel code: exact -> use_code from anywhere (Dave is remote); one look-alike -> CODE-CONFIRM thumbs.
  const code = matchCode(text);
  if (code.kind === 'exact' || code.kind === 'lookalike') {
    if (open.includes('SH-B2')) return turn([{ line: ctx.level === 'B1' ? (open.includes('G-B1') ? 'H-GATE-UP' : 'H-B1') : 'P1-GO' }]);   // never P1-GO on B1
    if (code.kind === 'exact') return turn(codeSteps(null, code.code), { actions: [`use_code:${code.code}`], why: `code ${code.code}` });
    return turn([], { why: `code look-alike ${code.cand} -> confirm ${code.code}`, pending: { type: 'code_confirm', tpl: 'CODE-CONFIRM',
      slots: { code_spelled: spellCode(code.code) }, code: code.code, on_yes: codeSteps(null, code.code), on_no: [{ line: 'NOT-THERE' }] } });
  }
  // Door numbers, before the panel's 'not our code' and before breakers ("door number 734"). A plain number note
  // acts at once; on a longer note a real code counts unless the note is about something else (a call, a camera,
  // the power...); a number that is no code only gets "no door with that number" on a note about doors.
  const plates = doorCodes(text);
  const plate = plates.find((h) => h.door) || plates[0] || null;
  const kemiNote = ctx.level === 'B1' && /\bkemi\b|2231|adeyemi/.test(t);
  if (plate && !(kemiNote && (!plate.door || plate.door === 'D-106'))) {
    const only = codeOnlyNote(text, plates);
    const circuit = CIRCUIT_NOTE_RE.test(t) && noteNumber(stripDoorCodes(text)) !== null;
    if (only || (plate.door && !circuit && (!CODE_BLOCK_RE.test(t) || DOOR_ASK_RE.test(t)))
      || (!plate.door && !CODE_BLOCK_RE.test(t) && CODE_ASK_RE.test(t))) return plateDoor(plate, ctx, t);
  }
  const flat = code.cand ? String(code.cand).replace(/[^A-Z0-9]/gi, '') : '';
  if (code.kind === 'decoy' || code.kind === 'other') return turn([flat.length >= 5 ? { tpl: 'CODE-WRONG', slots: { code_spelled: spellCode(code.cand) } } : { line: 'NOT-THERE' }], { why: `code ${code.cand}: not the panel's`, patch: { code_misses_add: 1 } });

  // Remote Dave: where he is, why he can't just tell you the way out.
  if (/where are you|are you (in|at) the building|are you here|where r u|are you on site/.test(t)) return turn([{ line: 'WHERE-DAVE' }], { patch: { known_add: ['remote_told'] } });
  if (/come (and )?(get|help|down|here|find)|come to me|get me out of here yourself|rescue me/.test(t)) return turn([{ line: 'DESK-STAY' }], { patch: { known_add: ['remote_told'] } });
  if (/\b(guard|security|send (someone|somebody|help))\b/.test(t)) return turn([{ line: 'GUARD-ONSITE' }]);
  if (/hurry|faster|quick/.test(t)) return turn([{ line: 'NO-HURRY' }]);
  if (/way out|where is the exit|where.?s the exit|which way|how do i get out|tell me (the way|where)|why (don.?t|do not|dont) you know|show me the way|directions?/.test(t)) {
    if (!known.includes('remote_told')) return turn([{ line: 'NO-MAP' }], { patch: { known_add: ['remote_told'] } });
    return turn([{ tpl: 'EXITS', slots: { routes: exitsWords(ctx) } }]);
  }

  // Stairs (B1): Kemi / her badge at the door, slip shown. "Dave" is not on the badge list.
  if (ctx.level === 'B1' && /\bkemi\b|2231|adeyemi/.test(t)) {
    if (open.includes('D-106')) return turn([{ line: 'STAIRS-OUT' }], { why: 'stairs already released' });
    const release = KEMI_RELEASE;
    const verified = { known_add: ['who_verified', 'who_named', 'cam8_checked', 'log_checked'] };
    const atDoor = seen_by.includes('CAM7') || (ctx.near || []).slice(0, 2).includes('D-106') || ctx.facing_door === 'D-106';
    if (!/2231/.test(t)) {   // a name only: thumbs confirm against the badge list (the director re-checks "at the door" on yes)
      return turn([], { actions: ['badge:Kemi'], why: 'name only -> badge confirm', patch: { known_add: ['who_named'] },
        pending: { type: 'badge_confirm', tpl: 'BADGE-CONFIRM', slots: { badge: '2231', name: 'Kemi', role: 'CCTV engineer (contractor)' }, badge: '2231',
          on_yes: atDoor ? release : [{ line: 'STAIRS-NEED-YOU' }], on_no: [{ line: 'STAIRS-WHO' }], patch_yes: atDoor ? verified : { known_add: ['who_verified'] } } });
    }
    if (!atDoor) return turn([{ line: 'STAIRS-NEED-YOU' }], { actions: ['badge:2231'], patch: { known_add: ['who_verified', 'who_named'] } });
    return turn(release, { actions: ['look:CAM8', 'door_log:D-106', 'badge:2231', 'release_stairs'], patch: verified, why: 'Kemi at the door' });
  }
  if (ctx.level === 'B1' && /\bdave\b/.test(t) && !/who|you/.test(t)) return turn([{ tpl: 'NAME-UNKNOWN', slots: { name: 'Dave' } }], { actions: ['badge:Dave'] });
  if (ctx.level === 'B1' && /knock|bang|stair|someone|somebody|behind|locked in|person/.test(t)) {
    if (open.includes('D-106')) return turn([{ line: 'STAIRS-OUT' }], { why: 'stairs already released' });
    return turn([{ line: 'STAIRS-SUSPECT' }], { actions: ['look:CAM8', 'door_log:D-106'],
      patch: { known_add: ['knock_reported', 'stairs_suspect_told', 'cam8_checked', 'log_checked'] } });
  }
  if (/\bgate\b/.test(t)) {
    if (ctx.level !== 'B1') return turn([{ line: 'GATE-NEEDSEE' }]);
    if (open.includes('G-B1')) return turn([{ tpl: 'ALREADY-OPEN', slots: { room: 'ramp gate' } }]);
    if (!seen_by.includes('CAM9')) return turn([{ line: 'GATE-NEEDSEE' }]);
    return turn([{ effect: { type: 'camera_look', target: 'CAM9' } }, { effect: { type: 'open_gate', target: 'G-B1' }, line: 'GATE-OPEN' }],
      { actions: ['look:CAM9', 'open_gate'] });
  }

  // A lone 13-99 before the board is seen is part of a door number (server turn.py CODE-SHORT)
  const two = /^\W*(\d{2})\W*$/.exec(t);
  if (two && Number(two[1]) > 12 && !seen.includes('breakers') && ctx.pending?.line !== 'RESET-WHICH') {
    return turn([{ tpl: 'CODE-SHORT', slots: { code: two[1] } }], { turn: 'T-DOOR', why: '2 digits, no circuit -> part of a door number' });
  }
  // Lights-out route: B2 lights off -> thumbs first; dark -> back on at once; B1 has nothing to cut.
  const ldir = lightsDir(t);
  const lightsNote = /\b(lights?|lighting|lamps?|dark)\b/.test(t) && !/\b(lifts?|elevator|knock\w*|stair\w*|kemi|badge|keys?|fire|alarm|doors?|\d{3,4})\b/.test(t);
  const wayOne = /\b(breaker|circuit|way|fuse)\s*(1|one)\b/.test(t) && ldir === 'off';
  if ((lightsNote || wayOne) && ctx.level === 'B2') {
    if (!w.b2_dark) {
      if (ldir === 'off') return turn([], { turn: 'T-LIGHTS', why: 'lights off -> thumbs first', pending: LIGHTS_OFFER });
      return turn([{ line: 'LIGHTS-B2-ON' }], { turn: 'T-LIGHTS' });
    }
    if (ldir === 'on') return turn(LIGHTS_ON_STEPS, { turn: 'T-LIGHTS', actions: ['lights_on'], close: true });
    if (ldir === 'off') return turn([{ line: 'LIGHTS-ALREADY-OFF' }], { turn: 'T-LIGHTS' });
    return turn([], { turn: 'T-LIGHTS', why: 'dark, neither way -> offer them back on',
      pending: { type: 'lights_on_offer', line: 'LIGHTS-ON-ASK', on_yes: LIGHTS_ON_STEPS, on_no: [{ line: 'LIGHTS-ON-NO' }] } });
  }
  if (lightsNote && ctx.level === 'B1' && ldir === 'off') {
    return turn([{ line: w.lit_B1 || (w.circuits_reset || []).includes(4) ? 'LIGHTS-B1-KEEP' : 'LIGHTS-B1-DARK' }], { turn: 'T-LIGHTS' });
  }
  // Door talk at the hidden emergency exit: not on his list (no plate, not on his plans)
  const atHidden = ctx.facing_door === HIDDEN_EXIT || (ctx.near || [])[0] === HIDDEN_EXIT;
  if (atHidden && ctx.level === 'B2' && (DOOR_TALK_RE.test(t) || BARE_OPEN_RE.test(t) || /\b(open|unlock|exit|this|that|it)\b/.test(t))
    && !/\bkeys?\b|padlock|alarm/.test(t) && !plates.length) {
    return turn([{ line: 'DOOR-NOT-LISTED' }], { turn: 'T-DOOR', why: 'the hidden exit: not on his list', patch: { known_add: ['hidden_door_asked'] } });
  }
  // Breakers.
  // A number resets a breaker only when the note is about breakers (or is just the number): never "banana purple 7".
  const n = noteNumber(stripDoorCodes(text));   // a door number is never a circuit ("door six four two")
  const aboutBoard = /breaker|circuit|fuse|reset|switch|flag|tripped|\bdown\b|number|\bno\.?\s*\d/.test(t)
    || /^\W*(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\W*$/.test(t)
    // A breaker number at the board while the lift is dark (server turn.board_number): he asked for the LIFT
    // number ("lift 7", "its 7"), his sheet offer is open ("no its 7"), or a lift note once the board is seen
    || (n !== null && !liftPowered(w) && !FLOOR_WORD_RE.test(t) && !(n === 1 && !/\d/.test(t))
      && (labelAskedNow(ctx) || ctx.pending?.type === 'sheet_offer'
        || ((sheetStarted(known) || seen.includes('breakers')) && /\blifts?\b|elevator/.test(t))));
  if (n !== null && ctx.level === 'B2' && aboutBoard && (seen.includes('breakers') || /breaker|circuit|fuse/.test(t))) {
    if (!seen.includes('breakers')) return turn([{ line: 'BOARD-FIRST' }]);
    if (n < 1 || n > 12) return turn([{ tpl: 'RESET-NOSUCH', slots: { circuit_n: String(n) } }]);
    if (n === 10) return turn([{ tpl: 'RESET-REFUSE', slots: { circuit_n: 'ten', circuit_name: 'fire panel' } }]);
    if (ctx.in_room === 'D-203') return turn([{ line: 'STEP-OUT' }]);
    const close = ctx.pending?.type === 'sheet_offer';   // a written number answers the sheet offer
    if ((w.circuits_reset || []).includes(n) && (n === 4 || n === 7)) return turn([{ tpl: 'RESET-DONE', slots: { circuit_n: String(n) } }]);
    if (n !== 4 && n !== 7 && resetTried(ctx, n)) return turn([{ tpl: 'RESET-TRIED', slots: { circuit_n: String(n) } }]);
    if (n === 7) {
      const step = known.includes('sheet_wrong')   // he said his sheet is wrong: the board's label, never the sheet again
        ? { effect: { type: 'reset_circuit', circuit: 7 }, tpl: 'RESET-OK-LABEL', slots: { circuit_n: 'seven', label: 'LIFT', effect_words: "The lift's got power." } }
        : { effect: { type: 'reset_circuit', circuit: 7 }, tpl: 'RESET-OK-OLD', slots: { circuit_n: 'seven', circuit_rec: 'spare', effect_words: "The lift's got power." } };
      return turn([step], { actions: ['reset_circuit:7'], close, patch: { known_add: ['circuit_7', 'board_reported'] } });
    }
    if (n === 4) {
      return turn([{ effect: { type: 'reset_circuit', circuit: 4 }, tpl: 'RESET-OK', slots: { circuit_n: 'four', circuit_name: 'B1 lighting', effect_words: 'B1 lights are back on.' } }],
        { actions: ['reset_circuit:4'], close, patch: { known_add: ['circuit_4', 'board_reported'] } });
    }
    return turn([{ tpl: 'RESET-NOT-TRIPPED', slots: { circuit_n: String(n) } }], { actions: [`reset_circuit:${n}`], close,
      patch: { checked_add: [{ tool: 'reset_circuit', target: String(n), result: 'not tripped' }] } });
  }
  if (/breaker|fuse|circuit|power/.test(t) && ctx.level === 'B2' && !(liftPowered(w) && /\blifts?\b|elevator/.test(t))) {
    if (seen.includes('breakers') && !liftPowered(w) && /\blifts?\b|elevator/.test(t)) return sheetLift(ctx);
    const pre = powerLog(t, known);
    return turn([...pre, { line: seen.includes('breakers') ? 'RESET-WHICH' : 'LIFT-NOPOWER' }], { patch: { known_add: withLog(pre, ['lift_nopower_told']) }, ...(seen.includes('breakers') ? {} : { pending: LIFT_NOPOWER_WAITS }) });
  }
  if (fault && TRIANGLE_WORDS_RE.test(t) && !known.includes('lift_release_told')) return FIX_TRIANGLE();
  // "door" alone is the lift doors only away from the fire door (not "open the fire door" at D-208)
  const atFire = ctx.facing_door === 'D-208' || (ctx.near || []).slice(0, 2).includes('D-208');
  const liftDoorWords = /\bdoors?\b/.test(t) && !atFire && !/fire|stair|exit|alarm|\bkey|\d{3}/.test(t);
  if (fault && (/\blift|elevator|stuck|not (moving|coming)/.test(t) || liftDoorWords)) {
    return known.includes('lift_release_told') ? turn([{ line: 'LIFT-FAULT-AGAIN' }]) : FIX_TRIANGLE();
  }
  if (/\blift|elevator/.test(t) && ctx.level === 'B2') {
    if (!(w.circuits_reset || []).includes(7)) {
      if (seen.includes('breakers') && (LIFT_POWER_RE.test(t) || sheetStarted(known))) return sheetLift(ctx);
      const pre = powerLog(t, known);
      return turn([...pre, { line: 'LIFT-NOPOWER' }], { patch: { known_add: withLog(pre, ['lift_nopower_told']) }, pending: LIFT_NOPOWER_WAITS });
    }
    if (w.lift?.called) return turn([{ line: 'LIFT-ALREADY' }]);
    const steps = [];
    if (!open.includes('D-206')) steps.push({ line: 'LIFT-LOBBY' });
    steps.push({ effect: { type: 'call_lift' }, line: 'LIFT-CALL' });
    return turn(steps, { actions: ['call_lift'], patch: { known_add: ['lift_called'] } });
  }
  // B1 lights (server turn.route_lights): dark -> no supply; a question gets the 23:52 power log first, once
  if (ctx.level === 'B1' && /\b(lights?|dark)\b/.test(t) && !/\b(knock\w*|stair\w*|door|kemi|badge|\d{3,4})\b/.test(t)
    && !w.lit_B1 && !(w.circuits_reset || []).includes(4)) {
    const pre = powerLog(t, known);
    return turn([...pre, { line: 'LIGHTS-B1-NOPOWER' }], pre.length ? { patch: { known_add: ['power_log_told'] } } : {});
  }
  // Fire door / key.
  if (/\bkey|hook/.test(t) && ctx.level === 'B2') {
    if (w.has_key) return fireDoor(ctx);
    if (seen.includes('keyBoard')) return keyTrail();
    return turn([{ line: 'FIRE-KEYONLY' }], { patch: { known_add: ['fire_keyonly_told'] } });
  }
  if (/fire|alarm/.test(t) && ctx.level === 'B2') {
    if (w.alarm_ringing) return turn([{ line: 'ALARM-TRIPPED' }]);   // it already went off
    if (w.has_key) return turn([{ line: w.key_used || open.includes('D-208') ? 'FIRE-OPEN-GO' : 'FIRE-USE-KEY' }]);
    return turn([{ line: 'FIRE-KEYONLY' }], { patch: { known_add: ['fire_keyonly_told'] } });
  }
  // The ramp sign: the code plate is being re-engraved "in the workshop" (not a name on Dave's list).
  if (ctx.level === 'B2' && /workshop|work shop/.test(t)) return turn([{ tpl: 'ROOM-UNKNOWN', slots: { seen: 'workshop' } }], { patch: { known_add: ['plate_moved'] }, why: 'workshop: not on his list' });
  // Door talk with no number: he can't tell doors apart from here; never a look, a place or an open.
  const ramp = /shutter|ramp|code plate|engrav|code (was|is) wrong|wrong code/.test(t);
  if (!ramp && /\bdoors?\b/.test(t) && /\b(no|can'?t (see|find)|missing|where'?s|where is)\b[^.]{0,20}\b(plate|number)\b|\bplate\b[^.]{0,20}\b(missing|gone)\b/.test(t)) return turn([{ line: 'PLATE-HELP' }], { turn: 'T-DOOR', why: 'no plate on a door' });
  if (!ramp && BEHIND_RE.test(t) && (DOOR_TALK_RE.test(t) || /\b(this|that|it)\b/.test(t))) return turn([{ line: 'DOOR-NO-NAMES' }], { turn: 'T-DOOR', why: "what's behind a door: his list has no names" });
  if (!ramp && WHERE_RE.test(t) && roomWord(t)) return turn([{ tpl: 'WHERE-ROOM', slots: { room: roomWord(t) } }], { turn: 'T-DOOR', why: 'where is a room: he has no map' });
  if (!ramp && (DOOR_TALK_RE.test(t) || BARE_OPEN_RE.test(t))) return turn([{ tpl: 'NEED-NUMBER' }], { turn: 'T-DOOR', why: 'door talk, no number -> need the number off its plate' });
  if (ctx.level === 'B2') {
    if (/plate|engrav|code (was|is) wrong|wrong code|sign/.test(t)) return turn([{ line: 'PLATE-WHERE' }], { patch: { known_add: ['plate_moved', 'ramp_told'] } });
    if (/shutter|ramp|code/.test(t)) return turn([{ line: known.includes('ramp_told') ? 'NEED-CODE' : 'P1-01' }], { patch: { known_add: ['ramp_told'] } });
  }
  if (/time|clock/.test(t)) return turn([{ line: 'TIME-NOW' }]);
  if (/police|999|phone/.test(t)) return turn([{ line: 'NO-PHONE' }]);
  if (/who are you|your name|who is this/.test(t)) return turn([{ line: 'WHO-AM-I' }]);
  if (/thank/.test(t)) return turn([{ line: 'NOTED' }]);
  if (/help|exit|get out/.test(t)) return turn([{ tpl: 'EXITS', slots: { routes: exitsWords(ctx) } }]);
  return turn([{ line: 'ASK-REWRITE' }], { why: 'no rule matched' });
}
