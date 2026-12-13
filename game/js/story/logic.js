// story/logic.js (v7): the director's PURE helpers (no DOM, no three.js, no timers), node-testable.
// director.js holds the live state machine; everything here takes plain data and returns plain data:
//   node game/js/story/tests/test_logic.mjs
// Shapes: ARCHITECTURE.md (GameContext, TurnResult, Step, Pending, CtxPatch, FactKey).

import { TIMING, CLOCK_START, CODES, CODE_LOOKALIKES, DECOY_CODES, DOORS, CAMERAS, LEVELS, yawTowards } from '../layout.js';
import { countModels, modelLines, daveCounts, exitChain, chainLine } from '../model_stats.js';

/* ------------------------------------------------------------------ small utils */

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const uniq = (arr) => [...new Set(arr)];
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const strs = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : []);

// "23:59:50" + seconds -> "HH:MM:SS" (wraps past midnight: the story clock starts 10 s before).
export function clockAt(seconds, start = CLOCK_START) {
  const [h, m, s] = start.split(':').map(Number);
  let t = Math.floor(h * 3600 + m * 60 + s + Math.max(0, seconds || 0)) % 86400;
  const hh = Math.floor(t / 3600); t -= hh * 3600;
  const mm = Math.floor(t / 60);
  const ss = t - mm * 60;
  return [hh, mm, ss].map((n) => String(n).padStart(2, '0')).join(':');
}

// reading time = clamp(SUB_BASE + chars / SUB_CPS, SUB_MIN, SUB_MAX) (audio.js owns the real one).
export function readingTime(text, T = TIMING) {
  return clamp(T.SUB_BASE + String(text || '').length / T.SUB_CPS, T.SUB_MIN, T.SUB_MAX);
}

/* ------------------------------------------------------------------ answers */

// A plain yes/no note of <= 3 words counts as a thumbs answer (director: only for a thumbs question). Longer
// worded answers ("yes that is the one") are the 1B's: the server returns answer yes/no.
// A lone "y" / "n" is not an answer (OCR noise).
const YESNO_RE = /^\W*(yes|yeah|yep|yup|correct|right|no|nope|nah|wrong)\W*$/i;
export function parseYesNo(text) {
  const t = String(text || '').trim();
  if (!t || t.split(/\s+/).length > 3) return null;
  const words = t.split(/\s+/).map((w) => w.match(YESNO_RE)?.[1]?.toLowerCase()).filter(Boolean);
  if (!words.length || words.length !== t.split(/\s+/).length) return null;
  const kinds = uniq(words.map((w) => (['yes', 'yeah', 'yep', 'yup', 'correct', 'right'].includes(w) ? 'yes' : 'no')));
  return kinds.length === 1 ? kinds[0] : null;
}

// GestureEvent.gesture -> answer kind. Accepts the debug shorthands too (/up /down /side /none).
export function gestureAnswer(g) {
  switch (String(g || '').toLowerCase().replace(/^\//, '')) {
    case 'thumbs_up': case 'up': case 'yes': return 'yes';
    case 'thumbs_down': case 'down': case 'no': return 'no';
    case 'sideways': case 'side': case 'thumb_sideways': return 'sideways';
    default: return 'none';
  }
}
export const answerToGesture = { yes: 'thumbs_up', no: 'thumbs_down', sideways: 'sideways', none: 'none' };

/* ------------------------------------------------------------------ codes */

// Panel code compare form: upper case, letters/digits/#// only (dashes, spaces, case ignored).
export const normCode = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9#/]/g, '');
const CODE_NORM = Object.fromEntries(Object.keys(CODES).map((c) => [normCode(c), c]));
const DECOY_NORM = new Set((DECOY_CODES || []).map(normCode));
// The PANEL code spelled out for CODE-CONFIRM: "H7K-4MR" -> "H, 7, K, 4, M, R" (phrases.code_spell).
export const spellCode = (code) => normCode(code).split('').join(', ');

// Candidates in a note: 5-8 chars of [A-Z0-9#/] made of 1-6 adjacent short words (spaces/dashes dropped;
// every joined word <= 4 chars, so "H7K 4MR" and "H 7 K 4 M R" count), with >= 1 letter and >= 1 digit;
// level pairs (B2-B1) never count. `single` = candidates that are one written token (for 'other').
export function codeCandidates(text, { single = false } = {}) {
  const toks = String(text || '').toUpperCase().split(/[\s,;|+&.:]+/).map((w) => w.replace(/[^A-Z0-9#/-]/g, '')).filter(Boolean);
  const out = [];
  const ok = (acc) => acc.length >= 5 && acc.length <= 8 && !/^(B\d){2,}$/.test(acc) && /[A-Z]/.test(acc) && /\d/.test(acc);
  for (let i = 0; i < toks.length; i++) {
    let acc = normCode(toks[i]);
    if (ok(acc)) out.push(acc);
    if (single) continue;
    for (let j = i + 1; j < Math.min(toks.length, i + 6); j++) {
      const w = normCode(toks[j]);
      if (w.length > 4 || normCode(toks[i]).length > 4) break;
      acc += w;
      if (acc.length > 8) break;
      if (ok(acc)) out.push(acc);
    }
  }
  return uniq(out);
}
// One look-alike substitution away from a real code? (either direction; same length)
function lookalikeOf(cand) {
  for (const [norm, code] of Object.entries(CODE_NORM)) {
    if (cand.length !== norm.length) continue;
    let diff = 0, ok = true;
    for (let k = 0; k < norm.length && ok; k++) {
      const a = norm[k], b = cand[k];
      if (a === b) continue;
      diff += 1;
      const la = CODE_LOOKALIKES[a] || [], lb = CODE_LOOKALIKES[b] || [];
      if (!la.includes(b) && !lb.includes(a)) ok = false;
    }
    if (ok && diff === 1) return code;
  }
  return null;
}
/**
 * The panel-code rule on a note: {kind: 'exact'|'lookalike'|'decoy'|'other'|null, code, cand}.
 *   exact     -> use_code (CAM2 in seen_by), lookalike -> CODE-CONFIRM thumbs with the PANEL code,
 *   decoy / other code-shaped (KR-4X too) -> NOT-THERE, null -> no code in the note.
 */
export function matchCode(text) {
  const cands = codeCandidates(text);
  for (const c of cands) if (CODE_NORM[c]) return { kind: 'exact', code: CODE_NORM[c], cand: c };
  for (const c of cands) { const r = lookalikeOf(c); if (r) return { kind: 'lookalike', code: r, cand: c }; }
  for (const c of cands) if (DECOY_NORM.has(c)) return { kind: 'decoy', code: null, cand: c };
  // a short code-shaped token (KR-4X, AB1C) that is not the panel code
  const short = String(text || '').toUpperCase().match(/\b(?!B\d\b)[A-Z0-9]{1,4}-[A-Z0-9]{1,4}\b/);
  const singles = codeCandidates(text, { single: true });
  if (singles.length) return { kind: 'other', code: null, cand: singles[0] };
  if (short && /[A-Z]/.test(short[0]) && /\d/.test(short[0]) && !/^B\d-B\d$/.test(short[0])) return { kind: 'other', code: null, cand: normCode(short[0]) };
  return { kind: null, code: null, cand: null };
}
export function findPanelCodes(text) { const m = matchCode(text); return m.kind === 'exact' ? [m.code] : []; }
export const isExactlyCode = (text) => !!CODE_NORM[normCode(text)];
export const CODE_SHAPE_RE = /\b(?!B\d\b)[A-Z0-9]{2,4}\s?-\s?[A-Z0-9]{2,4}\b/i;

/* ------------------------------------------------------------------ door numbers */
// Dave's door system lists only door numbers: a small plate by every hinged door (layout.js doors[].code). Same rule as
// server/agent6/v7.py door_codes: the number must be WRITTEN on the note. OCR slips O/o->0, I/l/|->1, S->5, B->8 only;
// no edit distance ("735" is not "734"). Not door numbers: 999 / 911 / 112, a number with a unit, money, a camera /
// circuit / bay / badge number, times (23:52), 4-digit badges (0917, 2231).
export const DOOR_CODE = Object.fromEntries(Object.values(DOORS).filter((d) => d.code).map((d) => [String(d.code), d.id]));
// Handwriting slips ("905" read as "g05"): g/q->9, z/Z->2, b/G->6, s->5, i->1, T->7, A->4, D->0 count too, but only when
// the fold is a real plate number (server v7.SLIP, same table).
const DIGIT_SLIP = { O: '0', o: '0', D: '0', I: '1', i: '1', l: '1', '|': '1', S: '5', s: '5', B: '8', g: '9', q: '9', z: '2', Z: '2', b: '6', G: '6', T: '7', A: '4' };
const SOFT_SLIP = new Set(['O', 'o', 'I', 'l', '|']);
const NUM_WORD = { zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' };
const POLICE_NUMS = new Set(['999', '911', '112']);
const UNIT3_RE = /^\s*(%|per ?cent\b|hours?\b|hrs?\b|minutes?\b|mins?\b|seconds?\b|secs?\b|days?\b|weeks?\b|years?\b|yrs?\b|[ap]\.?m\b|people\b|cars?\b|metres?\b|meters?\b|miles?\b|km\b|times\b|pounds\b|quid\b|dollars?\b|euros?\b|bucks\b|degrees?\b|calories\b|steps\b)/i;
const NOT_DOOR_BEFORE_RE = /(\b(cam(era)?|circuit|breaker|fuse|bay|level|floor|badge|pillar|bus|route|flat|house|channel|page)\s*#?|[£$€])\s*$/i;
// A time is not a door number ("Opened at nine-oh-five" read as 905). After a time word ("at 905", "the
// log says nine oh five") or before one ("905 last night") it is a time, unless the note asks to open something.
const TIME_BEFORE_RE = /\b(at|around|since|until|till|before|after|logs?\W+(says?|said|shows?|showed|reads?))\s*$/i;
const TIME_AFTER_RE = /^\s*(o'?clock\b|last night\b|tonight\b|this (morning|evening|afternoon)\b|yesterday\b|in the (morning|evening|night)\b)/i;
export const OPEN_ASK_RE = /\b(open|unlock|let me (in|out|through))\b/i;
const EXACT3_RE = /(?<![\d:.,/])(\d{3})(?!\d|[:.,/]\d)/g;
const SLIP3_RE = /(?<![A-Za-z0-9|])([0-9OoDIil|SsBgqzZbGTA]{3})(?![A-Za-z0-9|])/g;
const SPACED3_RE = /(?<![\w.:-])(\d)[ .-](\d)[ .-](\d)(?!\w|[ .:-]\d)/g;
const NW = `(${Object.keys(NUM_WORD).join('|')})`;
const WORDS3_RE = new RegExp(`(?<![\\w-])${NW}[\\s-]+${NW}[\\s-]+${NW}(?![\\w-]|[\\s-]+${NW}\\b)`, 'gi');
// Words that may stand next to a door number on a plain "open it" note (same list as server v7.CODE_NOTE_WORDS).
const CODE_NOTE_WORDS = new Set(['open', 'unlock', 'door', 'doors', 'number', 'no', 'nr', 'num', 'numbers', 'please', 'pls', 'plz',
  'the', 'a', 'code', 'plate', 'plates', 'says', 'said', 'say', 'it', 'its', "it's", 'is', 'this', 'that', 'dave', 'can', 'could',
  'you', 'u', 'now', 'ok', 'okay', 'try', 'here', 'on', 'of', 'read', 'reads', 'with', 'for', 'me', 'let', 'in', 'hi', 'hey',
  'thanks', 'thank', 'cheers', 'just', 'and', 'mate', "door's", "number's", 'one', 'go', 'up', 'quick', 'quickly', 'asap',
  'pleaseee', 'sir']);

/** Door numbers written on a note, in note order: [{seen, code, door (null = no such door), how, pos}]. */
export function doorCodes(text) {
  const raw = String(text || '');
  const out = [], taken = [];
  const free = (a, b) => taken.every(([x, y]) => b <= x || a >= y);
  const hit = (code, seen, how, pos) => ({ seen, code, door: DOOR_CODE[code] || null, how, pos });
  const asksOpen = OPEN_ASK_RE.test(raw);
  const aTime = (a, b) => !asksOpen && (TIME_BEFORE_RE.test(raw.slice(0, a)) || TIME_AFTER_RE.test(raw.slice(b)));
  for (const m of raw.matchAll(EXACT3_RE)) {
    const c = m[1], end = m.index + m[0].length;
    if (POLICE_NUMS.has(c) || UNIT3_RE.test(raw.slice(end)) || NOT_DOOR_BEFORE_RE.test(raw.slice(0, m.index)) || aTime(m.index, end)) continue;
    out.push(hit(c, c, 'exact', m.index)); taken.push([m.index, end]);
  }
  for (const m of raw.matchAll(SLIP3_RE)) {
    const tok = m[1], end = m.index + tok.length;
    const letters = [...tok].filter((ch) => !/\d/.test(ch));
    if (letters.length < 1 || letters.length > 2 || !free(m.index, end) || NOT_DOOR_BEFORE_RE.test(raw.slice(0, m.index)) || aTime(m.index, end)
      || UNIT3_RE.test(raw.slice(end))) continue;
    const c = [...tok].map((ch) => DIGIT_SLIP[ch] ?? ch).join('');
    if (DOOR_CODE[c] || (letters.length === 1 && SOFT_SLIP.has(letters[0]) && !POLICE_NUMS.has(c))) { out.push(hit(c, tok, 'slip', m.index)); taken.push([m.index, end]); }
  }
  for (const m of raw.matchAll(SPACED3_RE)) {
    const c = m[1] + m[2] + m[3], end = m.index + m[0].length;
    if (DOOR_CODE[c] && free(m.index, end) && !aTime(m.index, end)) { out.push(hit(c, m[0], 'spaced', m.index)); taken.push([m.index, end]); }
  }
  for (const m of raw.matchAll(WORDS3_RE)) {
    const c = [m[1], m[2], m[3]].map((w) => NUM_WORD[w.toLowerCase()]).join(''), end = m.index + m[0].length;
    if (DOOR_CODE[c] && free(m.index, end) && !aTime(m.index, end)) { out.push(hit(c, m[0], 'words', m.index)); taken.push([m.index, end]); }
  }
  out.sort((a, b) => a.pos - b.pos);
  const seen = new Set();
  return out.filter((h) => (seen.has(h.code) ? false : (seen.add(h.code), true)));
}
/** The door number a note asks for: the first real code, else the first 3-digit number (no such door), else null. */
export function matchDoorCode(text) {
  const hits = doorCodes(text);
  return hits.find((h) => h.door) || hits[0] || null;
}
/** The note with its real door numbers blanked out ("door six four two" is never circuits 6, 4, 2). */
export function stripDoorCodes(text) {
  let rest = String(text || '');
  for (const h of doorCodes(rest).filter((x) => x.door).sort((a, b) => b.pos - a.pos)) {
    const i = rest.indexOf(h.seen, h.pos);
    if (i >= 0) rest = `${rest.slice(0, i)} ${rest.slice(i + h.seen.length)}`;
  }
  return rest;
}
/** Is the note just a door number, maybe with open / door / please around it ("OPEN 734", "734", "door 734 please")? */
export function codeOnlyNote(text, hits = doorCodes(text)) {
  let rest = String(text || '');
  for (const h of [...hits].sort((a, b) => b.pos - a.pos)) {
    const i = rest.indexOf(h.seen, h.pos);
    if (i >= 0) rest = `${rest.slice(0, i)} ${rest.slice(i + h.seen.length)}`;
  }
  if (/\d/.test(rest)) return false;
  return (rest.toLowerCase().match(/[a-z']+/g) || []).every((w) => CODE_NOTE_WORDS.has(w));
}

/* ------------------------------------------------------------------ state, memory, patches */

export const HISTORY_MAX = 8;
export const HISTORY_NOTES_MAX = 3;
export const SAID_MAX = 6;
export const CHECKED_MAX = 12;
export const FACT_KEYS = ['goal_told', 'ramp_told', 'plate_moved', 'green_door', 'lift_nopower_told', 'board_reported',
  'circuit_4', 'circuit_7', 'lift_called', 'fire_keyonly_told', 'key_board_empty', 'key_trail_told', 'key_reported',
  'alarm_isolated', 'knock_reported', 'cam8_checked', 'log_checked', 'stairs_suspect_told', 'who_asked', 'who_named',
  'who_verified', 'gate_offered', 'remote_told', 'sheet_offered', 'sheet_wrong', 'sheet_declined', 'label_asked',
  // drawings (server agent6/draw.py)
  'lift_fault_told', 'lift_release_told', 'door_release_told', 'callpoint_told', 'draw_asked',
  // lights-out route
  'lights_off_done', 'hidden_door_asked'];
export const SEEN_IDS = ['daveNote', 'plate', 'breakers', 'keyBoard', 'keyRing', 'daveSlip'];

export function pushHistory(history, entry) {
  const h = [...(history || []), entry];
  while (h.filter((e) => e.note !== undefined).length > HISTORY_NOTES_MAX) h.splice(h.findIndex((e) => e.note !== undefined), 1);
  while (h.length > HISTORY_MAX) h.shift();
  return h;
}

export function newMemory() {
  return { known: [], checked: [], said: [], refs: {}, excluded: [], confirmed: [], asks_used: [],
    code_misses: 0, failed_door_turns: 0, uses: {} };
}
// Game truth (director-owned; the guard learns of it only through turns) + his memory.
export function newWorldTruth() {
  return { open: [], circuits_reset: [], lift: { power: false, called: false, here: false, fault: false, latched: false }, alarm_isolated: false,
    alarm_ringing: false, has_key: false, key_used: false, lit_B1: false, knocking: false, slip_shown: false,
    b2_dark: false };   // the B2 lighting cut (lights-out route)
}
export function newState() {
  return { world: newWorldTruth(), seen: [], memory: newMemory(), history: [], reads: { rejects: 0, streak: 0 } };
}

// Apply a CtxPatch to the state's memory (and history). Returns a NEW state. Game truth is never
// touched by a patch: the director sets it from effects and triggers.
export function applyPatch(state, patch, clock = '') {
  if (!isObj(patch)) return state;
  const m = { ...state.memory, refs: { ...state.memory.refs }, uses: { ...state.memory.uses } };
  const add = (key, v) => { const a = strs(v); if (a.length) m[key] = uniq([...(m[key] || []), ...a]); };
  add('known', patch.known_add);
  add('excluded', patch.excluded_add);
  add('confirmed', patch.confirmed_add);
  add('asks_used', patch.asks_used_add);
  const rm = new Set([...strs(patch.excluded_remove), ...(typeof patch.door_confirmed === 'string' ? [patch.door_confirmed] : [])]);
  if (rm.size) m.excluded = m.excluded.filter((d) => !rm.has(d));
  if (typeof patch.door_confirmed === 'string' && patch.door_confirmed) {
    m.confirmed = uniq([...m.confirmed, patch.door_confirmed]);
    m.refs.door = patch.door_confirmed;
  }
  if (Array.isArray(patch.checked_add)) {
    const rows = patch.checked_add.filter(isObj).map((c) => ({ tool: String(c.tool || ''), target: c.target ?? null,
      result: c.result ?? null, clock: c.clock || clock }));
    m.checked = [...m.checked, ...rows].slice(-CHECKED_MAX);
  }
  if (isObj(patch.refs)) {
    for (const [k, v] of Object.entries(patch.refs)) if (['string', 'number'].includes(typeof v) || v === null) m.refs[k] = v;
  }
  for (const v of [patch.player_name, isObj(patch.memory) ? patch.memory.player_name : undefined]) {
    const name = cleanPlayerName(v);
    if (name) m.player_name = name;
  }
  if (Number.isFinite(patch.code_misses_add)) m.code_misses += patch.code_misses_add;
  if (Number.isFinite(patch.failed_door_turns_add)) m.failed_door_turns += patch.failed_door_turns_add;
  const history = patch.clear_history ? [] : state.history;
  return { ...state, memory: m, history };
}

// player_name as the server keeps it (v7.model_name: AS WRITTEN): a letter, then letters (accents too),
// spaces, ' - . ; at most 24 chars ("The O", "O'Brien", "Jean-Luc", "Zoë", "J.D."). Anything else -> null (not kept).
export const PLAYER_NAME_MAX = 24;
const PLAYER_NAME_RE = /^\p{L}[\p{L}\p{M} '.-]*$/u;
export function cleanPlayerName(v) {
  if (typeof v !== 'string') return null;
  const s = v.normalize('NFC').replace(/\u2019/g, "'").split(/\s+/).filter(Boolean).join(' ');
  return s && [...s].length <= PLAYER_NAME_MAX && PLAYER_NAME_RE.test(s) ? s : null;
}

export function addSaid(state, clock, note) {
  const m = { ...state.memory, said: [...state.memory.said, { clock, note: String(note) }].slice(-SAID_MAX) };
  return { ...state, memory: m };
}
export function bumpUse(state, id) {
  const uses = { ...state.memory.uses, [id]: (state.memory.uses[id] || 0) + 1 };
  return { ...state, memory: { ...state.memory, uses } };
}
export function addSeen(state, id) {
  return state.seen.includes(id) ? state : { ...state, seen: [...state.seen, id] };
}
export function setWorld(state, patch) {
  const w = { ...state.world, lift: { ...state.world.lift } };
  for (const [k, v] of Object.entries(patch || {})) {
    if (k === 'lift' && isObj(v)) w.lift = { ...w.lift, ...v };
    else if (k === 'open_add') w.open = uniq([...w.open, ...strs(v)]);
    else if (k === 'open_remove') w.open = w.open.filter((d) => !strs(v).includes(d));
    else if (k === 'circuit_add') w.circuits_reset = uniq([...w.circuits_reset, v]).filter(Number.isFinite);
    else w[k] = v;
  }
  return { ...state, world: w };
}

// What the backend gets as ctx.pending: the question, never its prepared branches.
// Is this pending a thumbs (yes / no) question? Questions that wait for a written answer (NEED-NUMBER, PLATE-WHERE) are not.
export function isThumbs(p) {
  return !!(p && (p.local || p.on_yes || p.on_no));
}

export function stripPending(p) {
  if (!p) return null;
  const o = { type: p.type, line: p.line || p.tpl || null };
  if (isThumbs(p)) o.thumbs = true;
  for (const k of ['door', 'doors', 'code', 'badge', 'set']) if (p[k] !== undefined) o[k] = p[k];
  return o;
}

// The GameContext sent with every /api/turn (ARCHITECTURE "GameContext").
export function buildCtx({ state, stage = 'FREE', level = 'B2', clock = CLOCK_START, agent = true, camera = null,
  last_seen = null, in_room = null, facing_door = null, near = [], pending = null, openIds = null, seen_by = null }) {
  const w = state.world;
  const open = uniq([...(openIds ? [...openIds] : []), ...w.open]).filter((d) => d !== 'S-001');
  const m = state.memory;
  return {
    v: 7, stage: stage === 'WARMUP' ? 'WARMUP' : 'FREE', level, clock: clock.length === 5 ? `${clock}:00` : clock, agent: !!agent,
    camera: camera || null, last_seen: last_seen || null,
    seen_by: uniq([...(Array.isArray(seen_by) ? seen_by : []), ...(camera && !Array.isArray(seen_by) ? [camera] : [])]),
    in_room: in_room || null, facing_door: facing_door || null,
    near: [...(near || [])],
    world: { ...w, open, circuits_reset: [...w.circuits_reset], lift: { ...w.lift } },
    seen: [...state.seen],
    memory: { known: [...m.known], checked: m.checked.map((c) => ({ ...c })), said: m.said.map((s) => ({ ...s })),
      refs: { ...m.refs }, excluded: [...m.excluded], confirmed: [...m.confirmed], asks_used: [...m.asks_used],
      code_misses: m.code_misses, failed_door_turns: m.failed_door_turns, uses: { ...m.uses },
      ...(m.player_name ? { player_name: m.player_name } : {}) },
    history: state.history.slice(-HISTORY_MAX),
    pending: stripPending(pending),
    reads: { ...state.reads },
  };
}

// Validate/normalise a TurnResult from the network. No-answer branches are dropped: no answer is
// never an answer (on_none / patch_none / timeout would be a rail).
const STEP_KEYS = ['line', 'tpl', 'slots', 'text', 'speaker', 'tag', 'effect', 'caption', 'wait'];
function cleanStep(s) {
  if (!isObj(s)) return null;
  const o = {};
  for (const k of STEP_KEYS) if (s[k] !== undefined && s[k] !== null) o[k] = s[k];
  if (o.effect && !(isObj(o.effect) && typeof o.effect.type === 'string')) delete o.effect;
  if (o.slots && !isObj(o.slots)) delete o.slots;
  if (o.wait !== undefined && !(Number.isFinite(o.wait) && o.wait >= 0)) delete o.wait;
  if (o.wait > 10) o.wait = 10;
  return Object.keys(o).length ? o : null;
}
export const cleanSteps = (a) => (Array.isArray(a) ? a.map(cleanStep).filter(Boolean) : []);
export function sanitizeTurn(r) {
  const o = isObj(r) ? r : {};
  let pending = isObj(o.pending) && typeof o.pending.type === 'string' ? { ...o.pending } : null;
  if (pending) {
    for (const k of ['on_yes', 'on_no']) if (pending[k] !== undefined) pending[k] = cleanSteps(pending[k]);
    for (const k of ['patch_yes', 'patch_no']) if (pending[k] !== undefined && !isObj(pending[k])) delete pending[k];
    delete pending.on_none; delete pending.patch_none; delete pending.timeout;
    if (!pending.line && !pending.tpl) pending = null;
  }
  return {
    turn: typeof o.turn === 'string' ? o.turn : 'T-?', intent: isObj(o.intent) ? o.intent : null,
    by: ['model', 'code', 'fallback'].includes(o.by) ? o.by : 'code', menu: strs(o.menu),
    why: typeof o.why === 'string' ? o.why : '', facts: isObj(o.facts) ? o.facts : null,
    actions: strs(o.actions), steps: cleanSteps(o.steps), pending,
    ctx_patch: isObj(o.ctx_patch) ? o.ctx_patch : {},
    trace: Array.isArray(o.trace) ? o.trace.filter(isObj) : [],
    timings: isObj(o.timings) ? o.timings : {}, error: o.error,
    answer: o.answer === 'yes' || o.answer === 'no' ? o.answer : null,   // the note answers the open thumbs question
    close_pending: o.close_pending === true,   // the server answered / ended the open question
  };
}

/* ------------------------------------------------------------------ templates and words */

// The shared 5-line renderer (ARCHITECTURE "Template rule"): null if any slot has no value.
export function renderTemplate(lines, id, slots = {}, uses = {}) {
  const t = lines?.templates?.[id];
  if (!t || !Array.isArray(t.text) || !t.text.length) return null;
  const variant = t.text[(uses[id] || 0) % t.text.length];
  let missing = false;
  const out = variant.replace(/\{(\w+)\}/g, (_, k) => {
    const v = slots[k];
    if (v === undefined || v === null || v === '') { missing = true; return ''; }
    return String(v);
  });
  return missing ? null : out.charAt(0).toUpperCase() + out.slice(1);
}
export const numberWords = (lines, n) => lines?.phrases?.numbers?.[String(Number(n))] || String(n);
export const camNumber = (cam) => String(cam || '').replace(/\D/g, '');
export const camWords = (lines, cam) => numberWords(lines, camNumber(cam));
export const timeWords = (lines, hhmm) => lines?.phrases?.times?.[hhmm] || hhmm;
export function clockWords(clock) {
  const [h, m] = String(clock || '00:00').split(':').map(Number);
  if (h !== 0) return `${h > 12 ? h - 12 : h}:${String(m).padStart(2, '0')}`;
  if (m === 0) return 'just gone midnight';
  const W = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
    'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
  const words = m <= 20 ? W[m] : `${['', '', 'twenty', 'thirty', 'forty', 'fifty'][Math.floor(m / 10)]}${m % 10 ? `-${W[m % 10]}` : ''}`;
  return `${words} minute${m === 1 ? '' : 's'} past midnight`;
}

export function fillTemplate(tpl, vals) {
  return String(tpl || '').replace(/\{(\w+)\}/g, (_, k) => (vals[k] !== undefined ? String(vals[k]) : `{${k}}`));
}
export function roomName(lines, id) {
  return lines?.tags?.rooms?.[id] || DOORS[id]?.roomName || 'door';
}
export const tagFixed = (lines, key, fallback = '') => lines?.tags?.fixed?.[key] || fallback;
export function tagOf(lines, kind, vals, fallback) {
  return fillTemplate(lines?.tags?.templates?.[kind] || fallback, vals);
}
export const tagRead = (lines, text) => tagOf(lines, 'read', { text: String(text || '').replace(/\s+/g, ' ').trim() }, '[read: "{text}"]');
export const tagDoor = (lines, id, result = 'released') => tagOf(lines, 'door', { room: roomName(lines, id), result }, '[{room}: {result}]');
export const tagCode = (lines, code, id) => tagOf(lines, 'code', { code, room: roomName(lines, id) }, '[code: {code} -> {room}]');
export const tagCircuit = (lines, n, result) => tagOf(lines, 'circuit', { n, result }, '[circuit {n}: {result}]');

// Panel code steps: only the real code H7K-4MR rolls the shutter.
export function codeSteps(lines, code) {
  return [
    { line: 'CODE-TRY' },
    { effect: { type: 'open_shutter', target: 'SH-B2' }, line: 'P1-OPEN', tag: tagCode(lines, code, 'SH-B2') },
    { line: 'P1-GO' },
  ];
}

/* ------------------------------------------------------------------ reading coaching */

export const ADVICE = ['ok', 'confirm', 'closer', 'still', 'bigger', 'pen', 'light', 'frame', 'unknown'];
const COACH = { closer: 'READ-CLOSER', still: 'READ-STILL', bigger: 'READ-BIGGER', pen: 'READ-PEN', light: 'READ-LIGHT',
  frame: 'READ-FRAME', unknown: 'READ-AGAIN' };

// Plausible text (ARCHITECTURE "/api/note accept rule"): >= 2 letters/digits, <= 60 chars, mostly
// letters/digits/punctuation, not a refusal. Returns the cleaned text or null.
// The same rules as the server (pipeline._REFUSAL / is_description). Only the OCR model's own
// "no text" sentence shapes are refusals ("sorry", "I can't get out" are notes), and only paper / hand words make a
// description (LIGHT, THE LIGHT, CAMERA, ROOM, WALL are real notes; the 1B caption check handles the rest).
const NONE_S = "(no|not any) (visible |readable |legible |recogni[sz]able )?(text|characters|words|content)";
const CANT_S = "(unable|cannot|can't|can not|could not|couldn't|not able) (to )?(recogni[sz]e|read|detect|identify|" +
  'extract|see|find|make out) (any |the )?(visible |readable |legible )?(text|characters|content|words)';
const REFUSAL_RE = new RegExp('^\\W*non[- ]?text\\W*$' +
  `|^\\W*(the |this )?(image|picture|photo|photograph|frame)\\b.*\\b(too (blurry|blurred|dark|small|faint)|(does not|doesn't|do not) (contain|have|show|include)|${NONE_S}|${CANT_S})` +
  `|^\\W*${CANT_S}|^\\W*there (is|are) ${NONE_S}|^\\W*${NONE_S}( (found|detected|visible|present))?\\W*$` +
  '|^\\W*(white|blank)( (paper|page|sheet))?\\W*$', 'i');
// The reader can name the notebook's spiral instead of reading the writing ("Did that say spiral?"): not a note.
const PAPER_WORDS = new Set('spiral spirals spiral-bound notebook notepad paper sheet page pages binding lined ruled holding held'.split(' '));
const PAPER_COMPANIONS = new Set(('hand hands finger fingers thumb palm pen pencil ring rings wire coil card grid lines blank ' +
  'white empty a an the of with and on').split(' '));
const FILLER = new Set(['the', 'and', 'for', 'but', 'not', 'you', 'are', 'was', 'his', 'her', 'its', 'this', 'that']);
export function isDescription(text) {
  const w = String(text || '').toLowerCase().match(/[a-z][a-z-]*/g) || [];
  return w.length > 0 && w.length <= 6 && !/[0-9]/.test(text) && w.every((x) => PAPER_WORDS.has(x) || PAPER_COMPANIONS.has(x))
    && w.some((x) => PAPER_WORDS.has(x));
}

export function plausibleText(text) {
  const t = String(text || '').replace(/\s+/g, ' ').replace(/["“”]/g, '').trim();
  if (!t || t.length > 60 || REFUSAL_RE.test(t) || isDescription(t)) return null;
  const alnum = (t.match(/[a-z0-9]/gi) || []).length;
  const body = t.replace(/\s/g, '').length || 1;
  const okChars = (t.match(/[a-z0-9.,!?'\-#/:]/gi) || []).length;
  if (alnum < 2 || okChars / body < 0.8 || alnum / body < 0.5) return null;
  // "2", "The", "|" are not worth asking back: needs a word of 3+ letters that is not filler
  const words = t.toLowerCase().match(/[a-z]{2,}/g) || [];
  // codes like H7K stay; so does a real door number ("371" low score -> "Did that say 371?")
  if (!words.some((w) => !FILLER.has(w)) && !/[a-z]\d|\d[a-z]/i.test(t) && !doorCodes(t).some((h) => h.door)) return null;
  return t;
}

/**
 * NoteEvent (ok false) -> what Dave does. `streak` = rejects in a row BEFORE this one.
 *   {advice, tpl | line, confirm (text to ask back) | null, counted, streak, streakLine, hint, typeHint, pulse}
 * A plausible reading is NEVER answered with "bigger": it is asked back (READ-CONFIRM).
 * Never moves the story: it only picks words and on-screen hints.
 */
export function rejectPlan(ev, streak = 0, T = TIMING) {
  const reason = ev?.reason || 'low_score';
  if (reason === 'error') return { advice: 'error', line: 'LINK-LAG', counted: false, streak, confirm: null, streakLine: false, hint: null, typeHint: false, pulse: false };
  let advice = ADVICE.includes(ev?.advice) && ev.advice !== 'ok' ? ev.advice : null;
  const plaus = ev?.plausible === true || advice === 'confirm' || (ev?.plausible === undefined && reason === 'low_score');
  const confirm = plaus && reason !== 'refusal' ? plausibleText(ev?.text) : null;
  if (!advice || advice === 'confirm') {
    advice = { too_small: 'closer', empty: 'pen', refusal: 'unknown', low_score: 'unknown' }[reason] || 'unknown';
  }
  if (confirm) advice = 'confirm';
  const n = streak + 1;
  return {
    advice, tpl: confirm ? 'READ-CONFIRM' : COACH[advice] || 'READ-AGAIN', confirm, counted: true, streak: n,
    streakLine: !confirm && n >= T.READ_STREAK_HINT && n % T.READ_STREAK_HINT === 0,
    hint: advice === 'frame' || advice === 'closer' ? 'HINT-FRAME' : (n >= T.READ_STREAK_HINT ? 'HINT-READ' : null),
    typeHint: n >= T.READ_TYPE_HINT, pulse: advice === 'frame',
  };
}

/* ------------------------------------------------------------------ on-screen hints */

// Repeat guard (so the same idle line / hint never plays on a loop): an UNPROMPTED line or hint (idle turns, idle
// on-screen hints) is not given again within REPEAT_GAP s of the last time, and the gap doubles each time it is given.
// Anything the player asks for (a note, a gesture) is never held back. memo: Map id -> { at, n }.
export const REPEAT_GAP = 300;
export function repeatOk(memo, id, now, gap = REPEAT_GAP) {
  const m = memo.get(id);
  return !m || now - m.at >= gap * 2 ** (m.n - 1);
}
export function repeatMark(memo, id, now) {
  const m = memo.get(id);
  memo.set(id, { at: now, n: (m ? m.n : 0) + 1 });
}


// The on-screen hint when the guard has nothing to say (idle event with no steps): the route in progress
// first, else how doors work (HINT-PLATE) until a door has opened by its number, else HINT-START.
// No proximity hints ("the fire door is near you" would point the way out): Dave has no map.
export function onScreenHint({ level = 'B2', state }) {
  const w = state.world, seen = state.seen, k = state.memory.known;
  // A way out that is already open comes first; a hint never points back at a finished step
  if (level === 'B1') return w.open.includes('D-106') ? 'HINT-STAIRS-UP' : w.open.includes('G-B1') ? 'HINT-GATE-UP' : 'HINT-STAIRS';
  if (level !== 'B2') return null;
  if (w.key_used || w.open.includes('D-208')) return 'HINT-FIRE-OUT';
  if (w.lift.here) return 'HINT-LIFT-IN';
  if (w.lift.fault) return k.includes('lift_release_told') ? 'HINT-LIFT-PUSH' : 'HINT-DRAW';   // the lift door fault
  if (w.open.includes('SH-B2')) return 'HINT-RAMP-UP';
  // "Tell him what you found" only until he knows; then the next step is the fire door itself
  if (w.has_key) return w.alarm_isolated || k.includes('key_reported') || k.includes('alarm_isolated') ? 'HINT-FIRE-KEY' : 'HINT-KEY';
  const powered = w.lift.power || (w.circuits_reset || []).includes(7);
  if (powered && !w.lift.called) return 'HINT-LIFT-CALL';
  // 'My sheet says five': once Dave has asked for it, the number on the breaker labelled LIFT
  if (!powered && ['sheet_wrong', 'sheet_declined', 'label_asked'].some((x) => k.includes(x))) return 'HINT-LIFT-LABEL';
  if ((seen.includes('breakers') || k.includes('lift_nopower_told')) && !powered) return 'HINT-LIFT';
  if ((seen.includes('keyBoard') || k.includes('fire_keyonly_told')) && !w.has_key) return 'HINT-FIRE';
  if ((seen.includes('daveNote') || seen.includes('plate') || k.includes('ramp_told')) && !w.open.includes('SH-B2')) return 'HINT-RAMP';
  return w.open.some((id) => DOORS[id]?.code) ? 'HINT-START' : 'HINT-PLATE';
}

/* ------------------------------------------------------------------ geometry bits */

export function isBehind(yaw, px, pz, tx, tz) {
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  const dx = tx - px, dz = tz - pz, n = Math.hypot(dx, dz) || 1;
  return (fx * dx + fz * dz) / n < Math.cos((100 * Math.PI) / 180);
}
// Where a sound source is, relative to where the player looks (a caption for a beep-only call).
export function beepCaption(yaw, px, pz, tx, tz) {
  let rel = yawTowards(px, pz, tx, tz) - yaw;
  while (rel > Math.PI) rel -= 2 * Math.PI;
  while (rel < -Math.PI) rel += 2 * Math.PI;
  const deg = (rel * 180) / Math.PI;
  if (Math.abs(deg) <= 45) return 'BEEP-AHEAD';
  if (Math.abs(deg) >= 135) return 'BEEP-BEHIND';
  return deg > 0 ? 'BEEP-LEFT' : 'BEEP-RIGHT';
}
// The live linkable camera nearest to the player on a level, skipping `skip` (FIND call / B1 guide).
export function nearestLinkable(levelId, x, z, skip = []) {
  let best = null, bd = Infinity;
  for (const c of LEVELS[levelId]?.cameras || []) {
    if (!c.live || !c.linkable || skip.includes(c.id)) continue;
    const d = Math.hypot(x - c.position[0], z - c.position[2]);
    if (d < bd) { bd = d; best = c.id; }
  }
  return best;
}
export const cameraLevel = (cam) => CAMERAS[cam]?.level || null;

/* ------------------------------------------------------------------ the companion's walk out */

// One frame of the companion's pacing (the world's `dave` figure, drawn as Kemi): she reaches `exitS` as the
// player reaches the exit line; waits short of it while the player dawdles; runs on to the end once the player has crossed.
export function daveStep({ s, exitS, length, playerZ, exitLineZ, closing, crossed, dt, walkSpeed = 2.6, T = TIMING }) {
  if (crossed) {
    const ns = Math.min(length, s + T.DAVE_MAX_SPEED * dt);
    return { s: ns, speed: ns > s ? T.DAVE_MAX_SPEED : 0, waiting: false };
  }
  const remaining = Math.max(0, exitLineZ - playerZ);
  const tPlayer = Math.max(0.5, remaining / walkSpeed - (T.DAVE_LEAD ?? 0.8));
  const speed = clamp((exitS - s) / tPlayer, T.DAVE_MIN_SPEED, T.DAVE_MAX_SPEED);
  const cap = closing ? (remaining < 3 ? length : exitS) : exitS - T.DAVE_WAIT_GAP;
  if (s >= cap) return { s, speed: 0, waiting: true };
  const ns = Math.min(cap, s + speed * dt);
  return { s: ns, speed, waiting: ns >= cap };
}

/* ------------------------------------------------------------------ desk-log end card */

const EFFECT_WORDS = {
  open_door: (lines, e) => `opened the ${roomName(lines, e.target)}`,
  close_door: (lines, e) => `locked the ${roomName(lines, e.target)} again`,
  open_shutter: (lines, e) => `rolled up the ${roomName(lines, e.target)}`,
  open_gate: (lines, e) => `opened the ${roomName(lines, e.target || 'G-B1')}`,
  release_stairs: () => 'released the stairwell door (Kemi)',
  reset_circuit: (lines, e) => `reset circuit ${numberWords(lines, e.circuit)}`,
  call_lift: () => 'called the lift',
  isolate_alarm: () => 'isolated the fire door alarm',
  lights_off: () => 'cut the B2 lights',          // lights-out route
  lights_on: () => 'put the B2 lights back on',
  sound_alarm: () => 'set off the building alarm',
  lift_latched: () => 'the lift doors latched',
};
const OBS = { look: (lines, t) => `looked at camera ${camWords(lines, t)}`, door_log: (lines, t) => `pulled the ${roomName(lines, t)} log`,
  badge: (_l, t) => `checked badge ${t}`, records: (lines, t) => `checked his sheet for the ${roomName(lines, t)}` };
export const isObservation = (token) => /^(look|door_log|badge|records):/.test(String(token));

/**
 * The DESK LOG card from the session log rows (the director puts `meta` on its own rows):
 *   {kind:'note', text} {kind:'answer', a, via} {kind:'reject', counted} {kind:'turn', by, menu, actions}
 *   {kind:'effect', type, target?, circuit?} {kind:'say', id, text}
 */
export function buildEndCard(log, lines, route = null, { kemiOut = false } = {}) {
  const stats = { notes: 0, sentBack: 0, gestures: 0, checked: 0, doorsOpened: 0, circuitsReset: 0 };
  const entries = [];
  let cur = null;
  const opened = new Set();
  for (const r of log || []) {
    if (r && r.src === 'GAME' && (r.step === 'level' || r.step === 'jump')) { cur = null; continue; }
    const m = r && r.meta;
    if (!m) continue;
    switch (m.kind) {
      case 'note':
        stats.notes += 1;
        // a drawing reads as what it was ("drawing: lift door release")
        cur = { clock: r.clock || '', read: m.drawing ? `drawing: ${lines?.tags?.symbols?.[m.drawing] || 'a drawing'}` : m.text, did: [], said: null };
        entries.push(cur);
        break;
      case 'answer':
        if (m.via !== 'gesture') break;
        stats.gestures += 1;
        cur = { clock: r.clock || '', read: m.a === 'yes' ? 'thumbs up' : 'thumbs down', did: [], said: null };
        entries.push(cur);
        break;
      case 'reject':
        if (m.counted !== false) stats.sentBack += 1;
        break;
      case 'turn':
        for (const a of m.actions || []) {
          if (!isObservation(a)) continue;
          stats.checked += 1;
          const [tool, target] = a.split(':');
          if (cur && OBS[tool]) cur.did.push(OBS[tool](lines, target));
        }
        break;
      case 'effect': {
        if (['open_door', 'open_shutter', 'open_gate', 'release_stairs'].includes(m.type) && !['D-006', 'S-001'].includes(m.target)) opened.add(m.target || m.type);
        if (m.type === 'reset_circuit') stats.circuitsReset += 1;
        if (cur && EFFECT_WORDS[m.type]) cur.did.push(EFFECT_WORDS[m.type](lines, m));
        break;
      }
      case 'say':
        if (cur && !cur.said && !['READ-WAIT', 'NUDGE-WRITE', 'SFX-HM'].includes(m.id)) cur.said = m.text || lines?.lines?.[m.id]?.text || m.id;
        break;
      default:
    }
  }
  stats.doorsOpened = opened.size;
  // what each local model did (model_stats.js: successful calls only), Dave's refusals / questions, the exit's steps.
  // Non-number values: ui.formatStats prints the numbers, the card prints `models` / `chain` on their own lines.
  Object.assign(stats, daveCounts(log));
  stats.models = countModels(log);
  stats.drawings = stats.models.drawings || 0;
  stats.chain = exitChain(log, route, lines);
  const ep = lines?.cards?.epilogue || {};
  const epilogue = route === 'stairs' || kemiOut ? (ep.kemi_out || null) : (ep.kemi_left || null);
  return {
    route, stats, cast: [...(lines?.cards?.cast || [])], epilogue,
    entries: entries.map((e) => ({ clock: e.clock, read: e.read, did: uniq(e.did).join('; ') || e.said || '-' })),
  };
}

export function statsLine(s) {
  return [`Notes read ${s.notes} (${s.sentBack} sent back) · Thumbs ${s.gestures || 0} · `
    + `Checks before acting ${s.checked} · Doors opened ${s.doorsOpened} · Circuits reset ${s.circuitsReset}`
    + (s.drawings ? ` · Drawings ${s.drawings}` : '')
    + (s.saidNo !== undefined ? ` · Dave said no ${s.saidNo} · Asked you first ${s.askedFirst || 0}` : ''),
  ...modelLines(s.models), s.chain && s.chain.length ? `Way out: ${chainLine(s.chain)}` : ''].filter(Boolean).join(' | ');
}
export { modelLines, chainLine };
