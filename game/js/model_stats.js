// model_stats.js: what each local model really did in one run, counted from the session log (the
// director's console rows). Pure, node-tested (story/tests/test_logic.mjs). Only successful calls
// count, and only calls the log shows, so the end card can undercount but never overclaims:
//   MiniCPM-OCR  rows OCR/read without ok:false (it returned text), one per note event (row.grp)
//   Jev          rows JEV/check, one per note event; "sent back" = no check in the event passed
//   1B presence  rows V4.7/see "note|gesture (1 label)" (a 'nothing' look is not logged)
//   1B signs     the director's gesture row (meta.kind 'sign'), a named sign, not typed
//   1B caption   rows V4.7/caption (the photo-caption check that caught one)
//   1B turn      the turn row's meta.use (turnUse below): EXTRACT, judge, name, DECIDE
//   1B drawings  rows V4.7/draw with ok true (a drawn building symbol recognised and checked), one per note event

const NAMES = { ocr: 'MiniCPM-OCR', jev: 'Jev', v47: 'MiniCPM-V 4.7 1B' };
const ok = (r) => r && r.ok !== false;
const is = (r, src, step) => r && r.src === src && r.step === step;

/** What the 1B did in one turn result (server or offline). -> {extract, judge, name, gotName, decide, by: '1B'|'rule'} */
export function turnUse(res) {
  const tr = Array.isArray(res && res.trace) ? res.trace : [];
  const nameRow = tr.find((r) => is(r, 'V4.7', 'name'));
  const u = {
    extract: tr.some((r) => is(r, 'V4.7', 'facts') && ok(r)),
    judge: tr.some((r) => is(r, 'V4.7', 'judge') && ok(r) && !/FAILED/.test(String(r.text))),
    // turn_warmup: "1B -> ..." / "reads like a caption ..." = the model answered; "rule ..." = it failed or was off
    name: !!nameRow && !/^rule\b/.test(String(nameRow.text || '')),
    decide: !!res && res.by === 'model',
    // a turn on a drawn symbol the 1B recognised (not a typed / debug drawing: facts.by is then 'words')
    symbol: !!(res && res.facts && res.facts.symbol && res.facts.symbol !== 'none' && res.facts.by !== 'words'),
  };
  u.gotName = u.name && !!(res.ctx_patch && res.ctx_patch.player_name);
  u.by = u.extract || u.judge || u.name || u.decide || u.symbol ? '1B' : 'rule';
  return u;
}

/** Counts from the log rows (see the header). */
export function countModels(log) {
  const c = { ocrNotes: 0, jevChecked: 0, jevSentBack: 0, spotted: 0, signs: 0, captions: 0,
    understood: 0, judged: 0, named: 0, picked: 0, turns1B: 0, turnsRule: 0, drawings: 0 };
  const groups = new Map();   // grp -> {ocr, jev, jevOk, see, draw}
  let solo = 0;
  for (const r of log || []) {
    if (!r || typeof r !== 'object') continue;
    const m = r.meta;
    if (m && m.kind === 'sign') { if (!m.typed && m.meaning && m.meaning !== 'none') c.signs += 1; continue; }
    if (m && m.kind === 'turn') {
      const u = m.use || { decide: m.by === 'model' };
      c.understood += u.extract ? 1 : 0; c.judged += u.judge ? 1 : 0; c.named += u.gotName ? 1 : 0; c.picked += u.decide ? 1 : 0;
      if (m.use) c[u.by === '1B' ? 'turns1B' : 'turnsRule'] += 1;
      continue;
    }
    if (is(r, 'V4.7', 'caption')) { c.captions += 1; continue; }   // ok:false (a reject), but the 1B call worked
    const ocr = is(r, 'OCR', 'read') && ok(r);
    const jev = is(r, 'JEV', 'check');
    const see = is(r, 'V4.7', 'see') && ok(r) && /\b(note|gesture)\b/.test(String(r.text));
    const draw = is(r, 'V4.7', 'draw') && ok(r);
    if (!ocr && !jev && !see && !draw) continue;
    const key = r.grp !== undefined && r.grp !== null ? r.grp : `solo${solo++}`;
    const g = groups.get(key) || { ocr: false, jev: false, jevOk: false, see: false, draw: false };
    g.ocr ||= ocr; g.jev ||= jev; g.jevOk ||= jev && ok(r); g.see ||= see; g.draw ||= draw;
    groups.set(key, g);
  }
  for (const g of groups.values()) {
    if (g.ocr) c.ocrNotes += 1;
    if (g.jev) { c.jevChecked += 1; if (!g.jevOk) c.jevSentBack += 1; }
    if (g.see) c.spotted += 1;
    if (g.draw) c.drawings += 1;
  }
  return c;
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);

/** Two lines for the card: [OCR + Jev, 1B]. */
export function modelLines(c) {
  if (!c) return [];
  const ocr = c.ocrNotes || c.jevChecked
    ? `${NAMES.ocr} read ${plural(c.ocrNotes, 'note')} · ${NAMES.jev} checked ${c.jevChecked}${c.jevSentBack ? ` (${c.jevSentBack} sent back)` : ''}`
    : `${NAMES.ocr}: no notes read`;
  const parts = [];
  if (c.spotted) parts.push(`spotted a note or a hand ${times(c.spotted)}`);
  if (c.signs) parts.push(`read ${plural(c.signs, 'sign')}`);
  if (c.drawings) parts.push(`recognised ${plural(c.drawings, 'drawing')}`);
  if (c.understood) parts.push(`understood ${plural(c.understood, 'note')}`);
  if (c.judged) parts.push(`judged your tone ${times(c.judged)}`);
  if (c.named) parts.push('found your name');
  if (c.captions) parts.push(`caught ${plural(c.captions, 'photo caption')}`);
  if (c.picked) parts.push(`picked ${plural(c.picked, 'move')}`);
  return [ocr, `${NAMES.v47}: ${parts.length ? parts.join(', ') : 'not used this run'}`];
}

/* ------------------------------------------------------------------ Dave: said no / asked first */

// Dave refusing to act (safety, not "I can't": CANT-DO / DESK-CANT are not refusals).
export const REFUSALS = new Set(['STAIRS-SUSPECT', 'STAIRS-NOTYET', 'STAIRS-NEED-YOU', 'BOARD-FIRST', 'STEP-OUT', 'RESET-REFUSE',
  'NO-ALL-DOORS', 'TRICK', 'ALARM-WHOLE', 'NOT-WHILE-INSIDE', 'GATE-NEEDSEE', 'P2-NOT-STAIRS', 'OPEN-REFUSED', 'SYM-HAND',
  'DOOR-NOT-LISTED', 'LIGHTS-B1-KEEP']);
const ACTING_ASKS = new Set(['alarm_offer', 'lift_offer', 'gate_offer', 'code_confirm', 'lights_offer']);
// Questions whose yes acts (fallback when an 'asked' row has no meta.acts): ACTING_ASKS above.

/** A pending whose yes-branch changes the world (asked first). */
export const pendingActs = (p) => !!p && Array.isArray(p.on_yes) && p.on_yes.some((s) => s && s.effect && s.effect.type !== 'camera_look');

/** {saidNo, askedFirst}: a refusal counts once per exchange (a repeated question is one "no"). */
export function daveCounts(log) {
  let saidNo = 0, askedFirst = 0, ex = 0;
  const said = new Set();
  for (const r of log || []) {
    const m = r && r.meta;
    if (!m) continue;
    if (m.kind === 'note' || m.kind === 'answer' || m.kind === 'turn') { if (m.kind !== 'turn') ex += 1; continue; }
    if (m.kind === 'say' && REFUSALS.has(m.id) && !said.has(`${ex}:${m.id}`)) { said.add(`${ex}:${m.id}`); saidNo += 1; }
    if (m.kind === 'asked' && (m.acts !== undefined ? m.acts : ACTING_ASKS.has(m.type))) askedFirst += 1;
  }
  return { saidNo, askedFirst };
}

/* ------------------------------------------------------------------ the chain of steps for the exit taken */

const ROUTE = (route) => (route === 'fire_alarm' ? 'fire' : route || null);
// what the player wrote that belongs to a route
const NOTE_RE = {
  stairs: /knock|kemi|2231|stair/i,
  ramp: /h7k|4mr|plate|shutter|ramp|gate/i,
  lift: /\blift|breaker|circuit|\bpower|905|electric/i,
  fire: /fire|\bkey|padlock|alarm|cleaner|0917/i,
  dark: /\blights?\b|\bdark|maglock|emergency exit/i,   // lights-out route
};
const SEEN = { plate: ['ramp', 'found the plate'], breakers: ['lift', 'found the breakers'], keyBoard: ['fire', 'found the key board'],
  daveSlip: ['stairs', 'found the slip'], liftTag: ['lift', 'found the lift tag'], jobSheet: [['lift', 'dark'], 'found the job sheet'] };
const SAID = {
  'LOOK-FROZEN': ['stairs', 'CAM8 frozen'], 'STAIRS-SUSPECT': ['stairs', 'refused'], 'STAIRS-NOTYET': ['stairs', 'not yet'],
  'LIFT-NOPOWER': ['lift', 'no power'], 'BOARD-FIRST': ['lift', 'not blind'], 'RESET-REFUSE': ['lift', 'refused'],
  'POWER-LOG': ['lift', 'power log'],
  'KEY-TRAIL': ['fire', 'key trail'], 'FIRE-KEYONLY': ['fire', 'padlocked'], 'ALARM-TRIPPED': ['fire', 'alarm went off'],
  'PLATE-WHERE': ['ramp', 'plate moved'], 'CODE-WRONG': ['ramp', 'wrong code'],
  'DOOR-NOT-LISTED': ['dark', 'not on his list'],
};
const ASKED = { 'LIFT-OFFER': ['lift'], 'HAVE-KEY-ALARM': ['fire'], 'GATE-OFFER': ['ramp'], 'BADGE-CONFIRM': ['stairs'],
  'SYM-DOOR-OFFER': ['stairs'], 'SYM-HAND-OFFER': ['stairs'],
  'CODE-CONFIRM': ['ramp'], 'CONFIRM-KR4X': ['ramp'], 'CONFIRM-KX4R': ['ramp'], 'LIGHTS-OFF-ASK': ['dark'] };
// drawings: the symbol the player drew -> [route, step]
const DRAWN = { triangle: ['lift', 'drew the triangle'], door: ['stairs', 'drew the door release'], hand: ['stairs', 'drew the call point'] };
const DOOR_ROUTE = { 'D-203': 'lift', 'D-206': 'lift', 'LIFT-B2': 'lift', 'D-204': 'ramp', 'D-205': 'fire', 'D-207': 'fire', 'D-208': 'fire' };

function noteWord(text, want) {
  const t = String(text || '').trim().replace(/\s+/g, ' ');
  if (t.length <= 18) return t;
  for (const re of [NOTE_RE[want], ...Object.values(NOTE_RE)].filter(Boolean)) {
    const m = re.exec(t);
    if (m) { const a = t.lastIndexOf(' ', m.index) + 1, b = t.indexOf(' ', m.index); return t.slice(a, b < 0 ? undefined : b).replace(/[^\w'-]+$/, ''); }
  }
  return `${t.slice(0, 16)}…`;
}

function beatsOf(r, rooms, want) {
  const m = r.meta;
  if (r.src === 'GAME' && r.step === 'seen' && SEEN[r.text]) return [[[].concat(SEEN[r.text][0]), SEEN[r.text][1]]];
  if (!m) return [];
  switch (m.kind) {
    case 'note': {
      if (m.drawing) return DRAWN[m.drawing] ? [[[DRAWN[m.drawing][0]], DRAWN[m.drawing][1]]] : [];
      const rs = Object.keys(NOTE_RE).filter((k) => NOTE_RE[k].test(String(m.text || '')));
      return rs.length ? [[rs, `“${noteWord(m.text, want)}”`]] : [];
    }
    case 'answer':
      return ASKED[m.line] ? [[ASKED[m.line], m.via === 'gesture' ? `thumbs ${m.a === 'yes' ? 'up' : 'down'}` : m.a]] : [];
    case 'say':
      return SAID[m.id] ? [[[SAID[m.id][0]], SAID[m.id][1]]] : [];
    case 'turn':
      return (m.actions || []).flatMap((a) => {
        const [tool, target = ''] = String(a).split(':');
        if (tool === 'look' && target === 'CAM8') return [[['stairs'], 'CAM8 frozen']];   // before his LOOK-FROZEN line is logged
        if (tool === 'door_log' && target === 'D-106') return [[['stairs'], 'door log']];
        if (tool === 'badge' && /^\d{4}$/.test(target) && target !== '0917') return [[['stairs'], `badge ${target}`]];
        if (tool === 'use_code' && target) return [[['ramp'], `code ${target}`]];
        return [];
      });
    case 'effect': {
      const t = m.type, id = m.target;
      if (t === 'open_shutter' && id === 'SH-B2') return [[['ramp', 'stairs'], 'shutter up']];
      if (t === 'open_gate') return [[['ramp'], 'gate up']];
      if (t === 'release_stairs') return [[['stairs'], 'released']];
      if (t === 'reset_circuit') return [[['lift'], `circuit ${m.circuit} reset`]];
      if (t === 'call_lift') return [[['lift'], 'lift called']];
      if (t === 'lift_latched') return [[['lift'], 'doors latched']];
      if (t === 'sound_alarm') return [[['stairs'], 'alarm set off']];
      if (t === 'key_taken') return [[['fire'], 'key found']];
      if (t === 'isolate_alarm') return [[['fire'], 'alarm isolated']];
      if (t === 'open_door' && id === 'LIFT-B2') return [[['lift'], 'lift here']];
      if (t === 'open_door' && id === 'D-208') return [[['fire'], 'fire door open']];
      if (t === 'lights_off') return [[['dark'], 'lights off']];           // lights-out route
      if (t === 'maglock_release') return [[['dark'], 'a lock dropped']];
      if (t === 'open_door' && id === 'EX-B2') return [[['dark'], 'pushed the bar']];
      if (t === 'open_door' && DOOR_ROUTE[id]) return [[[DOOR_ROUTE[id]], `${(rooms && rooms[id]) || id} open`]];
      return [];
    }
    default: return [];
  }
}

const isNote = (w) => w.startsWith('“');

/** The steps that led to this exit, in order, each once: ['“knocking”', 'CAM8 frozen', 'door log', ...]. Of notes
 *  written in a row only the last counts (the one Dave acted on); notes after his last step are left out. */
export function exitChain(log, route, lines = null) {
  const want = ROUTE(route);
  const rooms = lines && lines.tags && lines.tags.rooms;
  const out = [];
  for (const r of log || []) {
    if (!r || typeof r !== 'object') continue;
    for (const [routes, w] of beatsOf(r, rooms, want)) {
      if ((want && !routes.includes(want)) || out.includes(w)) continue;
      if (isNote(w) && out.length && isNote(out[out.length - 1])) out.pop();
      out.push(w);
    }
  }
  while (out.length && isNote(out[out.length - 1])) out.pop();
  return out;
}

/** One line of at most `max` characters: "found the ..." steps go first, then the player's notes (oldest first);
 *  if it is still too long, the first step, '…', and as many of the last steps as fit. */
export function chainLine(beats, max = 116, sep = ' → ') {
  let b = (beats || []).filter(Boolean);
  const fits = (x) => x.join(sep).length <= max;
  for (const drop of [(w) => w.startsWith('found the '), isNote]) {
    while (!fits(b)) {
      const i = b.findIndex((w, k) => k < b.length - 1 && drop(w));   // the exit (last step) stays
      if (i < 0) break;
      b = [...b.slice(0, i), ...b.slice(i + 1)];
    }
  }
  if (!b.length || fits(b) || b.length < 3) return b.join(sep);
  const tail = [];
  let len = b[0].length + sep.length + 1;
  for (let i = b.length - 1; i > 0; i--) {
    if (len + sep.length + b[i].length > max) break;
    tail.unshift(b[i]); len += sep.length + b[i].length;
  }
  return tail.length ? `${b[0]}${sep}…${sep}${tail.join(sep)}` : `${b[0]}${sep}…`;
}
