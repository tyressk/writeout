// detector.js: the no-key pipeline (ARCHITECTURE.md "Detector"). Active only
// between enable(cam) and disable() (= while any camera links the player, so only while the webcam is on).
//
// Fast pickup (target: paper up -> reaction <= 2 s):
//  1. Gate (webcam.motion()): something raised (or the JS paper detector sees paper in HOLD_BOX) and
//     steady NOTE_STILL_SEC (hand sway tolerated, NOTE_MOTION_TOL), or the still/fallback paths.
//  2. One presence label (frames at PRESENCE_SIDE_V7) decides first: note -> read now; gesture -> (one
//     label is enough) GESTURE_FRAMES at GESTURE_SIDE -> api.gesture -> onGesture.
//     A first reading cut off at the frame edge (ev.partial) is read once more after PARTIAL_RETRY; an
//     unreadable one gets one fresh frame after FRESH_RETRY. Only then is anything emitted.
//     (Optional, off by default: TIMING.NOTE_SPECULATIVE reads at once when the JS paper detector
//     sees paper, in parallel with presence, and emits nothing unless presence agrees.)
//  3. Latch: after a read the same paper/hand is ignored until presence says "nothing" or the frame
//     jumps; after a rejected reading a re-try comes NOTE_RETRY_GAP after the paper was adjusted.
//     The same text again within SAME_NOTE_WINDOW -> `repeat: true`.
//     Showings: every event carries `showing` (an id that changes only once nothing was raised for
//     SHOWING_GAP s, or the paper detector lost the paper and the picture moved SHOWING_FAR from its last
//     frame) and `held` (same showing as the previous event). A text already read in one showing (a re-read
//     after sway / HELD_REREAD, a reader flicker, a cut-off part) emits nothing (inset tick); a changed text is
//     a new event once a confirming read (CONFIRM_GAP) agrees.
//  4. Presence errors count as "nothing" outside a latch (never as background); during a latch they
//     change nothing. 3 in a row -> activity 'offline'.
// GPU calls are sequential: nothing new starts while paused (the director pauses during turns) or
// while a read runs. A read already running when disable() is called still finishes and emits.
// NoteEvent: the /api/note fields + `timings.{paper_up, read_start, read_done, up_to_read, up_to_done}` and
// `speculative`. Rejected reading: inset shows the crop (WHAT I SEE + coaching word, never the
// reading text) before the event. A plausible reading is never coached as "bigger" ('confirm').

import { TIMING, HOLD_BOX } from './layout.js';
import { changedFrac } from './webcam.js';

const TICK_MS = 100;
const LATCH_POLL = 1.5;       // s between presence checks while latched on a paper that was read
const IDLE_POLL = 1.0;        // s between presence checks while the gate stays open with nothing up
const LATCH_MAX = 12;         // s: a latch never outlives this (a swap to a new paper whose jump was
                              // missed would otherwise stay ignored; the same paper again -> repeat)
const LATCH_AWAY = 0.05;      // the picture strayed this far from the read frame -> that paper/hand went away
const CYCLE_MAX = 25;         // s: a detection cycle that runs longer than this is abandoned
const HOLD_HINT_SEC = 1.5;    // s raised without the gate opening -> brackets + HINT-HOLD
const LATCH_MAX_REJECT = 4;   // s: after a rejected reading the same paper is tried again at the latest this soon
const RETRY_GAP = TIMING.NOTE_RETRY_GAP ?? 0.6;   // ...or this soon once the player adjusted it
const HELD_REREAD = 4;      // s: a note still held up this long after its reading is read again (tablets)
const LATCH_ADJUST = 0.03;    // share of the picture changed since the rejected read = "adjusted"
const SHOWING_GAP = 1.0;      // s: nothing raised this long = the paper/hand went away; the next one is a new showing
const SHOWING_FAR = 0.12;     // ...or no paper seen and the picture this far from the last frame with the paper in it
const CONFIRM_GAP = 0.4;      // s: a changed text on a paper that never went away is read once more after this

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const normText = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// One showing of a note must not become several turns, so readings are compared by key.
// noteKey: case, spaces and punctuation dropped; in words (tokens without a digit) l reads as i (KEMl = KEMI).
// A note with a digit in it (panel codes, numbers) matches only exactly: one character is the correction the
// code puzzle waits for (H7K 4MP -> H7K 4MR). Words (4+ letters) also match with one small slip: a letter
// dropped/added (KEMI/KEM, CLEANERS/CLEANER) or a look-alike letter swapped (KEMI/KEMT); a different letter
// (STOP/SHOP, WHERE/THERE) or two slips (WHO/HOW ARE YOU) is a different note.
// (A reader flickering between readings of one held paper is handled by the detector: see finishNote.)
export const noteKey = (t) => String(t || '').toLowerCase().split(/[^a-z0-9]+/)
  .map((w) => (/\d/.test(w) ? w : w.replace(/l/g, 'i'))).join('');
const CONFUSABLE = new Set(['it', 'ij', 'mn', 'hn', 'uv', 'vy', 'ce', 'ef', 'ao', 'do', 'oq', 'co', 'gq', 'kx']);
const subCost = (p, q) => (p === q ? 0 : CONFUSABLE.has(p < q ? p + q : q + p) ? 0.5 : 1);
function slipCost(a, b) {   // edit distance: indel 0.5, look-alike swap 0.5, other swap 1
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j * 0.5);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i * 0.5];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 0.5, cur[j - 1] + 0.5, prev[j - 1] + subCost(a[i - 1], b[j - 1]));
    prev = cur;
  }
  return prev[b.length];
}
export function sameNote(a, b) {
  const x = noteKey(a), y = noteKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  if (/\d/.test(x) || /\d/.test(y)) return false;
  if (Math.max(x.length, y.length) < 4 || Math.abs(x.length - y.length) > 1) return false;
  return slipCost(x, y) <= 0.5;
}
// Drawings: a drawing has no text; this key stands in for it wherever readings are compared (one showing =
// one event, the director's dedupe). The digit keeps noteKey from fuzzy-matching it against a written note.
export const drawKeyOf = (ev) => (ev && ev.drawing ? `#draw0:${(ev.symbol && ev.symbol.final) || 'none'}` : null);
const keyOf = (ev) => drawKeyOf(ev) || ev.text;

// Short coaching word under the crop in the inset (the guard's line says it in full).
export const ADVICE_WORDS = {
  closer: 'CLOSER', still: 'HOLD STILL', bigger: 'BIGGER LETTERS', pen: 'DARKER PEN',
  light: 'MORE LIGHT', frame: 'CENTRE IT', unknown: 'TRY AGAIN', confirm: 'IS THIS IT?',
};
// advice for an event (with no advice field, derive it from the reason).
export function adviceOf(r) {
  const a = r && r.advice;
  if (r && r.ok) return 'ok';
  // never "bigger" for a plausible reading (the director asks "Did that say ...?").
  if (r && r.plausible && (!a || a === 'bigger' || a === 'unknown')) return 'confirm';
  if (a && a !== 'ok' && ADVICE_WORDS[a]) return a;
  const reason = r && r.reason;
  return reason === 'too_small' ? 'closer' : reason === 'empty' ? 'pen' : reason === 'low_score' ? 'bigger' : 'unknown';
}

export function createDetector({ webcam, api, ui, audio = null, world = null } = {}) {
  let enabled = false, cam = null, look = 'color';
  let paused = 0, busy = false, degrade = 0, forceReject = false;   // clean frames (degrade 0)
  let rejectsInRow = 0;
  let latched = false, latchedAt = 0, latchMax = LATCH_MAX, lastPoll = 0, errorsInRow = 0, offlineSaid = false;
  let tickGen = 0, staleLatch = false;   // staleLatch: unlatched by age, the same paper may still be up
  let lastRead = { text: '', at: -1e9 }, lastOk = true;
  let raisedAt = 0, holdCorners = false;   // "seen, but not still yet" feedback (HOLD_HINT_SEC)
  let timer = null, ticking = false;
  // Showings: one id per "paper/hand held up" until it goes away (nothing raised for SHOWING_GAP s,
  // tracked every tick, also while paused for Dave's turn and while a read runs). Every event carries it
  // (ev.showing; ev.held = same showing as the previous event). The same text again in one showing is not
  // a new event; the director drops piled-up duplicates by it.
  let showing = 0, showingOpen = false, absentSince = 0, bigSeen = false, lastMotion = null;
  let paperSeen = false, paperFrame = null;   // this showing: the paper detector saw it; the last frame it did
  let shownNote = { showing: -1, text: '', read: false };   // last readable text emitted in `showing`
  let readTexts = { showing: -1, list: [], sent: [] };  // every readable text read in that showing (emitted or swallowed); sent = emitted
  let coachedIn = -1;                          // the showing a held-paper reject was coached in (once each)
  let candidate = null;                        // { showing, text }: a changed text waiting for a second read
  let shownGesture = { showing: -1, key: null };
  let drawCtx = null;                          // () => {set, spot, why} | null (director drawContext)
  const subs = { note: new Set(), gesture: new Set(), activity: new Set() };

  const now = () => performance.now() / 1000;
  const safe = (fn) => { try { return fn(); } catch (e) { console.warn('[detector]', e); return undefined; } };
  const emit = (k, v) => { for (const cb of [...subs[k]]) safe(() => cb(v)); };
  const activity = (phase, extra = {}) => emit('activity', { phase, camera: cam, ...extra });
  const inset = () => (ui && ui.inset) || null;
  const canStart = () => enabled && paused <= 0 && !busy && webcam && webcam.active;

  /* ---------------------------------------------------------------- showings */
  // Gone = nothing raised against the empty baseline, OR (no baseline, or a stale one that keeps "raised" on after
  // the paper was lowered) the paper detector saw the paper in this showing, sees none now, and the
  // picture differs from the last frame it was in by SHOWING_FAR. Either for SHOWING_GAP s ends the showing; with
  // neither (a hand sign without a baseline) only presence "nothing" ends it.
  function trackShowing(m, t) {
    if (!m) return;
    if (m.paper) {
      paperSeen = true;
      const f = safe(() => webcam.frame && webcam.frame());
      if (f) paperFrame = f;
    }
    const gone = (m.baseline && !m.raised) || (paperSeen && !m.paper && paperGone());
    if (!gone) { absentSince = 0; return; }
    if (!absentSince) absentSince = t;
    if (t - absentSince >= SHOWING_GAP) closeShowing();
  }
  function paperGone() {
    if (!paperFrame) return true;
    const f = safe(() => webcam.frame && webcam.frame());
    return !f || f.length !== paperFrame.length || changedFrac(f, paperFrame) > SHOWING_FAR;
  }
  function closeShowing() { showingOpen = false; paperSeen = false; paperFrame = null; candidate = null; }
  function presenceNothing() { if (!lastMotion || !lastMotion.baseline) closeShowing(); }
  // webcam.motion() clears its `big` flag: a look between cycles keeps it for the next cycle.
  function motion() {
    const m = webcam.motion();
    lastMotion = m;
    trackShowing(m, now());
    if (bigSeen) { m.big = true; bigSeen = false; }
    return m;
  }
  function peek() {
    const m = safe(() => webcam.motion());
    if (!m) return;
    lastMotion = m;
    if (m.big) bigSeen = true;
    trackShowing(m, now());
  }
  function rearm(o) { bigSeen = false; webcam.rearmMotion(o); }
  function showingNow() {
    if (!showingOpen) { showing += 1; showingOpen = true; absentSince = 0; }
    return showing;
  }

  /* ---------------------------------------------------------------- presence */
  async function label(trace) {
    const shot = await webcam.capture({ maxSide: TIMING.PRESENCE_SIDE_V7 || TIMING.PRESENCE_SIDE || 640, quality: 0.8 });
    if (!shot) return { label: 'nothing', error: 'no frame' };
    try {
      const r = await api.presence(shot.dataUrl);
      const lb = ['note', 'gesture', 'nothing'].includes(r && r.label) ? r.label : 'nothing';
      if (r && r.error) { errorsInRow += 1; trace.push({ src: 'V4.7', step: 'see', text: `error: ${r.error}`, ms: r.ms, ok: false }); }
      else errorsInRow = 0;
      return { label: lb, ms: r && r.ms, error: r && r.error };
    } catch (e) {
      errorsInRow += 1;
      trace.push({ src: 'V4.7', step: 'see', text: `error: ${(e && e.message) || e}`, ok: false });
      return { label: 'nothing', error: String((e && e.message) || e) };
    } finally {
      if (errorsInRow >= 3 && !offlineSaid) { offlineSaid = true; activity('offline'); }
      if (errorsInRow === 0) offlineSaid = false;
    }
  }

  function quiet({ baseline = false, since = null } = {}) {
    safe(() => inset() && inset().brackets('off'));
    safe(() => rearm({ baseline, since }));
    activity('idle');
  }

  /* ---------------------------------------------------------------- one detection cycle */
  // Fast pickup:
  //  gate open (raised/paper + steady NOTE_STILL_SEC, sway OK) ->
  //   a) only with TIMING.NOTE_SPECULATIVE (off): JS paper detector says paper -> read and one presence
  //      label in parallel; nothing is shown unless presence says note;
  //   b) one presence label (PRESENCE_SIDE_V7): note -> read now (settleNote); gesture -> one label is
  //      enough, then the gesture frames.
  async function cycle() {
    const m = motion();
    const t = now();
    if (latched) {
      // The paper/hand that was just read: wait for it to go away (big motion or "nothing").
      const age = t - latchedAt;
      // After a rejected reading the player adjusts the paper: re-try soon once the picture changed.
      const adjusted = !lastOk && age >= RETRY_GAP && (m.away || 0) > LATCH_ADJUST;
      const gone = m.big || (m.away || 0) > LATCH_AWAY;
      if (gone || adjusted || age > latchMax) { staleLatch = !gone && !adjusted; latched = false; safe(() => rearm()); return; }
      if (!m.ready || t - lastPoll < LATCH_POLL) return;
      lastPoll = t;
      const snapL = safe(() => webcam.frame && webcam.frame()) || null;
      const lb = await label([]);
      // A presence error says nothing about the paper: stay latched (LATCH_MAX / motion still end it).
      // Treating it as "nothing" would make the paper still held up the empty background and clear staleLatch.
      if (lb.error) return;
      if (lb.label === 'nothing') { latched = false; staleLatch = false; presenceNothing(); safe(() => rearm({ baseline: true, since: snapL })); }
      // A tablet stays up while the writing on it changes, so the latch never sees it "go away". Still a note
      // after HELD_REREAD s (or the picture changed): read it again. The same text again is a silent repeat
      // (staleLatch window). The same for a hand sign still held up.
      else if ((lb.label === 'note' || lb.label === 'gesture') && (age > HELD_REREAD || (m.away || 0) > LATCH_ADJUST)) { latched = false; staleLatch = true; safe(() => rearm()); }
      return;
    }
    if (!m.ready) {
      // Something is up but the gate stays shut (it keeps moving): show the corner brackets so the
      // player knows they were seen, and once per game tell them to hold it still.
      if (m.raised || m.paper) {
        if (!raisedAt) raisedAt = t;
        if (t - raisedAt > HOLD_HINT_SEC && !holdCorners) {
          holdCorners = true;
          safe(() => inset() && inset().brackets('corners'));
          safe(() => ui && ui.hintOnce && ui.hintOnce('HINT-HOLD'));
        }
      } else if (raisedAt) {
        raisedAt = 0;
        if (holdCorners) { holdCorners = false; safe(() => inset() && inset().brackets('off')); }
      }
      return;
    }
    const paperUp = raisedAt ? Math.min(raisedAt, t) : t;   // first seen raised (timing)
    raisedAt = 0; holdCorners = false;
    if (m.fallback && !m.paper && t - lastPoll < IDLE_POLL) return;
    lastPoll = t;
    busy = true;
    const myCam = cam, myLook = look;
    const trace = [];
    const timing = { paper_up: +paperUp.toFixed(2), gate: +t.toFixed(2) };
    const snap = safe(() => webcam.frame && webcam.frame()) || null;   // what presence is about to look at
    let done = null;   // 'note' | 'gesture' | null (= nothing read, no latch)
    try {
      // a) the paper detector: straight to the reader. Off by default (TIMING.NOTE_SPECULATIVE false):
      // the paper detector fires on the room and on half-raised paper, and gestures wait behind those
      // reads. As an option, the read and one presence label run in parallel and nothing is shown or
      // played until presence agrees it is a note.
      let first = null;
      if (m.paper && TIMING.NOTE_SPECULATIVE !== false) {
        trace.push({ src: 'CAM', step: 'see', text: `paper ${Number(m.paperFrac || 0).toFixed(2)} -> read + look` });
        const [ev, lb] = await Promise.all([fetchNote(myCam, myLook, [...trace], { timing, speculative: true }), label(trace)]);
        first = lb;
        if (lb.label === 'note' || (lb.error && ev && (ev.ok || ev.plausible))) {
          snapUi(myCam);
          // this read started before presence looked, so the paper may still be coming up: a cut-off
          // reading is read again even when it passed.
          if ((await settleNote(ev, myCam, myLook, trace, timing, { rereadPartialOk: true })) === null) return;
          done = 'note';
          return;
        }
        if (lb.label === 'nothing') {
          trace.length = 0;
          if (!lb.error) { staleLatch = false; presenceNothing(); }
          quiet({ baseline: !lb.error, since: snap });
          return;
        }
        // gesture: fall through to the gesture branch with this label
      }
      // b) one presence label.
      if (!enabled) return;
      if (!first) first = await label(trace);   // silent: no brackets/UI until the model says note or gesture
      if (first.label === 'nothing') {
        trace.length = 0;
        if (!first.error) { staleLatch = false; presenceNothing(); }
        quiet({ baseline: !first.error, since: snap });   // a white shirt etc. becomes background
        return;
      }
      if (first.label === 'note') {
        trace.unshift({ src: 'V4.7', step: 'see', text: 'note (1 label)', ms: Math.round(Number(first.ms) || 0) });
        snapUi(myCam);
        const ev0 = await fetchNote(myCam, myLook, [...trace], { timing });
        if ((await settleNote(ev0, myCam, myLook, trace, timing)) === null) return;
        done = 'note';
        return;
      }
      // One 'gesture' label is enough (asking for a second agreeing label loses real gestures); the gesture
      // reader itself votes over 3 frames, and a hand that is no sign comes back 'none' and is dropped.
      trace.unshift({ src: 'V4.7', step: 'see', text: 'gesture (1 label)', ms: Math.round(Number(first.ms) || 0) });
      await readGesture(myCam, myLook, trace);
      done = 'gesture';
    } finally {
      if (done) {
        latched = true; lastPoll = now(); latchedAt = lastPoll;
        if (done === 'gesture') lastOk = true;
        latchMax = lastOk ? LATCH_MAX : LATCH_MAX_REJECT;
        safe(() => webcam.markRef && webcam.markRef());
      }
      busy = false;
      safe(() => rearm());
    }
  }

  function snapUi(myCam) {
    safe(() => inset() && inset().brackets('snap', HOLD_BOX));
    safe(() => audio && audio.sfx('lensWhirr', { position: world && world.cameraPosition(myCam), volume: 0.6 }));
    activity('snap');
  }

  // -> 'ok' | 'rejected' | 'quiet' (speculative read with nothing readable: no event, presence decides).
  // The first frame often catches the paper still coming up (blurred, half in). Presence already said
  // "note", so take one fresh frame shortly after and read that, instead of a rejection, a latch and a new
  // presence call (~3-5 s).
  // A failed request (reason 'error': no frame, backend down) is reported as it is, not retried.
  const rejected = (ev) => !!ev && !ev.ok && !ev.plausible && !ev.partial && !ev.drawing && ev.reason !== 'error';

  // Presence said "note" and `ev` is the first reading: at most one more read, then emit.
  //  - cut off at the frame edge (ev.partial: the paper is still coming up) and not accepted -> read again
  //    after PARTIAL_RETRY (with rereadPartialOk also when accepted: the speculative read started early);
  //  - unreadable -> one fresh frame after FRESH_RETRY;
  //  - else emit it. Returns the finishNote result, or null if the detector was disabled while waiting.
  async function settleNote(ev, myCam, myLook, trace, timing, { rereadPartialOk = false } = {}) {
    let wait = 0;
    if (ev && ev.partial && ev.reason !== 'error' && (!ev.ok || rereadPartialOk)) {
      trace.push({ src: 'CAM', step: 'see', text: 'paper cut off at the frame edge -> read again' });
      wait = TIMING.PARTIAL_RETRY ?? 0.7;
    } else if (rejected(ev)) {
      trace.push({ src: 'CAM', step: 'see', text: 'first frame unreadable (paper still moving?) -> one fresh frame' });
      wait = TIMING.FRESH_RETRY ?? 0.35;
    } else {
      return confirmChange(finishNote(ev, false), myCam, myLook, trace, timing);
    }
    await sleep(wait * 1000);
    if (!enabled) return null;
    return readNote(myCam, myLook, trace, { timing });
  }
  // finishNote said 'confirm' (a changed text on a paper that never went away): read it once more; only a
  // second read that agrees makes it a new event (a reader flickering KEMI/KEMT or H7K 4MX/4MB emits nothing).
  async function confirmChange(r, myCam, myLook, trace, timing) {
    if (r !== 'confirm') return r;
    trace.push({ src: 'CAM', step: 'see', text: 'changed text on a paper still up -> read once more to confirm' });
    await sleep(CONFIRM_GAP * 1000);
    if (!enabled) return null;
    return readNote(myCam, myLook, trace, { timing, confirming: true });
  }

  async function readNote(myCam, myLook, trace, opts = {}) {
    activity('reading', { box: HOLD_BOX });
    safe(() => inset() && inset().freeze(true));
    safe(() => inset() && inset().scan(true));
    let ev;
    try { ev = await fetchNote(myCam, myLook, trace, opts); } finally {
      safe(() => inset() && inset().freeze(false));
      safe(() => inset() && inset().scan(false));
      safe(() => inset() && inset().brackets('off'));
    }
    const r = finishNote(ev, !!opts.speculative, !!opts.confirming);
    return opts.confirming ? (r === 'confirm' ? 'ok' : r) : confirmChange(r, myCam, myLook, trace, opts.timing || {});
  }

  // The request only (no UI): the note event, with ev.partial when the paper runs off the bottom of the frame.
  async function fetchNote(myCam, myLook, trace, { timing = {}, speculative = false } = {}) {
    const t0 = now();
    const tm = { ...timing, read_start: +t0.toFixed(2) };
    let ev, shotH = 0;
    try {
      const shot = await webcam.capture({ maxSide: TIMING.NOTE_SIDE || 1280, quality: 0.88 });
      if (!shot) throw new Error('no webcam frame');
      shotH = shot.h;
      const box = webcam.holdBox(shot.w, shot.h);
      const fr = forceReject; forceReject = false;
      const draw = drawCtx ? safe(drawCtx) || null : null;   // a drawn symbol could be expected here
      const r = await api.note({ image: shot.dataUrl, box, camera: myCam, look: myLook, degrade, force_reject: fr || undefined, draw });
      const rows = [...trace, ...((r && r.trace) || [])];
      if (r && r.crop_image) rows.push({ src: 'CAM', step: 'crop', text: `${r.reason || ''} paper ${Number(r.paper_frac || 0).toFixed(2)}`, image: r.crop_image, detail: true });
      const c = r && r.crop;
      ev = {
        ok: !!(r && r.ok), text: String((r && r.text) || ''), score: r && r.score, threshold: r && r.threshold,
        reason: (r && r.reason) || (r && r.ok ? 'ok' : 'error'), repeat: false, typed: false, camera: myCam,
        advice: adviceOf(r), plausible: !!(r && r.plausible && !r.ok),
        crop: c, cropImage: r && r.crop_image, timings: { ...(r && r.timings), client: +(now() - t0).toFixed(2) }, trace: rows,
        speculative,
        // misread or miswritten: the read-time Jev look at the real code, for this read only (the turn's note_alt)
        note_alt: r && r.alt && typeof r.alt === 'object' && !Array.isArray(r.alt) ? r.alt : null,
        partial: !!(c && shotH && Number.isFinite(c.y) && Number.isFinite(c.h) && c.y + c.h >= shotH - 6),
        // drawings: 'symbol' | 'unknown' (the server's symbols.drawing_kind) and the 1B's symbol result
        drawing: r && ['symbol', 'unknown'].includes(r.drawing) && r.symbol ? r.drawing : null,
        symbol: r && r.symbol && typeof r.symbol === 'object' ? r.symbol : null,
      };
    } catch (e) {
      ev = { ok: false, text: '', reason: 'error', advice: 'unknown', plausible: false, repeat: false, typed: false, camera: myCam, timings: { client: +(now() - t0).toFixed(2) },
        trace: [...trace, { src: 'OCR', step: 'error', text: String((e && e.message) || e), ok: false }] };
    }
    tm.read_done = +now().toFixed(2);
    ev.timings = { ...ev.timings, ...tm,
      up_to_read: tm.paper_up ? +(tm.read_start - tm.paper_up).toFixed(2) : undefined,
      up_to_done: tm.paper_up ? +(tm.read_done - tm.paper_up).toFixed(2) : undefined };
    ev.trace.push({ src: 'GAME', step: 'pickup', text: `paper up -> read ${ev.timings.up_to_read ?? '?'} s -> result ${ev.timings.up_to_done ?? '?'} s${speculative ? ' (paper detector)' : ''}`, detail: true });
    return ev;
  }

  // Every readable text read in one showing (emitted, swallowed, or a flicker that was not confirmed): the same
  // text again (sameNote), or a part of one (cut-off reading "Open" of "Open 15"), is not a new message.
  // "A part of one" counts only against a text that was emitted, so a short text is not swallowed as part of a
  // longer reading that was never confirmed.
  const readBefore = (sh, text) => readTexts.showing === sh && (readTexts.list.some((t) => sameNote(t, text))
    || readTexts.sent.some((t) => { const a = noteKey(text), b = noteKey(t); return a.length >= 2 && b.includes(a); }));
  const noteRead = (sh, text, sent = false) => {
    if (readTexts.showing !== sh) readTexts = { showing: sh, list: [], sent: [] };
    if (!readTexts.list.includes(text)) readTexts.list.push(text);
    if (sent && !readTexts.sent.includes(text)) readTexts.sent.push(text);
  };
  function finishNote(ev, speculative, confirming = false) {
    // A speculative read (no model said "note" yet) that found nothing readable: stay quiet.
    if (speculative && !ev.ok && !ev.plausible && !ev.drawing && ev.reason !== 'error') { activity('idle'); return 'quiet'; }
    const wasStale = staleLatch; staleLatch = false;
    // The showing this reading belongs to. ev.held = the paper never went away since the last event.
    const sh = showingNow();
    ev.showing = sh;
    ev.held = shownNote.showing === sh;
    const readable = ev.ok || (ev.plausible && !!String(ev.text || '').trim()) || !!ev.drawing;
    const key = keyOf(ev);   // a drawing compares by its symbol, never by its (junk) text
    const settled = () => { lastOk = true; activity('idle'); return 'ok'; };
    if (ev.reason !== 'error' && ev.held && shownNote.read) {
      // The same paper, still up (latch dropped on sway, or the HELD_REREAD re-read of a tablet): the same text
      // again (or one read before in this showing, or a part of one), or an unreadable frame of a paper already
      // read, is not a new message: no event.
      if (!readable) {
        // An unreadable confirming frame says nothing about the candidate; it stays for the next read.
        // A paper still up that will not read is coached once.
        if (!confirming && ev.reason !== 'error' && coachedIn !== sh) { coachedIn = sh; coach(ev); }
        lastOk = false; activity('idle');
        return 'ok';
      }
      if (readBefore(sh, key)) {
        if (confirming && candidate && candidate.showing === sh) { noteRead(sh, candidate.text); candidate = null; }   // a flicker
        lastRead = { text: normText(key), at: now() }; safe(() => inset() && inset().tick());
        return settled();
      }
      // A changed text: the player wrote more / swapped the paper, or the reader slipped. New only once two reads
      // in a row agree (the first one asks for a confirming read; 'confirm').
      if (!(candidate && candidate.showing === sh && sameNote(candidate.text, key))) {
        if (candidate && candidate.showing === sh) noteRead(sh, candidate.text);   // the last candidate was a flicker
        candidate = { showing: sh, text: key };
        if (confirming) return settled();
        activity('idle');
        return 'confirm';
      }
      candidate = null;
    }
    lastOk = ev.ok || !!ev.drawing;
    if (readable && ev.reason !== 'error') { shownNote = { showing: sh, text: key, read: true }; noteRead(sh, key, true); }
    else if (!ev.held) shownNote = { showing: sh, text: '', read: false };
    if (ev.ok) {
      rejectsInRow = 0;
      const n = normText(ev.text);
      const win = wasStale ? LATCH_MAX + 15 : (TIMING.SAME_NOTE_WINDOW || TIMING.REPEAT_WINDOW || 8);
      // A paper taken down and shown again is a new showing;
      // `repeat` only says the text matches the last reading (the director decides: new if Dave answered since).
      if (n && n === lastRead.text && now() - lastRead.at < win) ev.repeat = true;
      lastRead = { text: n, at: now() };
    } else if (ev.drawing) {
      rejectsInRow = 0;   // a drawing is not an unreadable note: no coaching
      lastRead = { text: normText(key), at: now() };
    } else if (++rejectsInRow >= 2) coach(ev);
    activity('idle');
    emit('note', ev);
    return ev.ok || ev.drawing ? 'ok' : 'rejected';
  }

  // A rejected reading: show the player what the reader got, before the guard says why.
  function coach(ev) {
    const ins = inset();
    if (!ins || ev.reason === 'error' && !ev.cropImage) return;
    const word = ev.plausible ? ADVICE_WORDS.confirm : ADVICE_WORDS[ev.advice] || ADVICE_WORDS.unknown;
    const ms = (TIMING.CROP_SHOW || 2.5) * 1000;
    if (ev.cropImage && ins.showCrop) safe(() => ins.showCrop(ev.cropImage, { label: 'WHAT I SEE', ms, hint: word }));
    if (ev.advice === 'frame' && ins.pulseBox) safe(() => ins.pulseBox());
  }

  async function readGesture(myCam, myLook, trace) {
    activity('gesture');
    const t0 = now();
    let ev;
    try {
      const frames = [];
      const n = TIMING.GESTURE_FRAMES || 3;
      for (let i = 0; i < n; i++) {
        if (i) await sleep((TIMING.GESTURE_GAP || 0.35) * 1000);
        // 640 px: the size the gesture reader was measured on (server GESTURE_FRAME_SIDE); not PRESENCE_SIDE_V7.
        const s = await webcam.capture({ maxSide: TIMING.GESTURE_SIDE || 640, quality: 0.8 });
        if (s) frames.push(s.dataUrl);
      }
      if (!frames.length) throw new Error('no webcam frame');
      const r = await api.gesture({ frames, camera: myCam, look: myLook });
      const g = ['thumbs_up', 'thumbs_down', 'sideways', 'none'].includes(r && r.gesture) ? r.gesture : 'none';
      ev = { gesture: g, meaning: (r && r.meaning) || null, sign: (r && r.sign) || '', fingers: (r && r.fingers) || 0, votes: (r && r.votes) || [], typed: false, camera: myCam, timings: { ms: r && r.ms, client: +(now() - t0).toFixed(2) }, trace: [...trace, ...((r && r.trace) || [])] };
    } catch (e) {
      ev = { gesture: 'none', votes: [], typed: false, camera: myCam, timings: { client: +(now() - t0).toFixed(2) },
        trace: [...trace, { src: 'V4.7', step: 'gesture', text: `error: ${(e && e.message) || e}`, ok: false }] };
    }
    // the same sign still held up (same showing: re-read after HELD_REREAD, or the latch dropped on sway): a
    // repeat. The director only uses it to answer a question asked since; otherwise it is ignored (no chatter).
    const key = ev.meaning || ev.gesture;
    const sh = showingNow();
    ev.showing = sh;
    ev.held = shownGesture.showing === sh;
    if (key && key !== 'none' && ev.held && key === shownGesture.key) ev.repeat = true;
    if (key && key !== 'none') shownGesture = { showing: sh, key };
    else if (!ev.held) shownGesture = { showing: sh, key: null };
    staleLatch = false;
    activity('idle');
    emit('gesture', ev);
  }

  async function tick() {
    // between cycles (paused for Dave's turn, a read running): still watch whether the paper goes away
    if (ticking || !canStart()) { if (enabled && webcam && webcam.active) peek(); return; }
    ticking = true;
    const my = ++tickGen;
    let to = null;
    try {
      await Promise.race([cycle(), new Promise((_, rej) => { to = setTimeout(() => rej(new Error('cycle took too long')), CYCLE_MAX * 1000); })]);
    } catch (e) { console.warn('[detector] cycle', e); busy = false; } finally { clearTimeout(to); if (my === tickGen) ticking = false; }
  }

  function enable(camId, lk = 'color') {
    cam = camId || cam; look = lk === 'night' ? 'night' : 'color';
    if (!enabled) { latched = false; lastPoll = 0; }
    enabled = true;
    if (!timer) timer = setInterval(tick, TICK_MS);
  }
  function disable() {
    enabled = false;
    if (timer) { clearInterval(timer); timer = null; }
    latched = false;
    raisedAt = 0; holdCorners = false;
    closeShowing();   // camera off: whatever is shown next is a new showing
    if (!busy) safe(() => inset() && inset().brackets('off'));
  }

  return {
    enable, disable,
    pause() { paused += 1; },
    resume() { paused = Math.max(0, paused - 1); },
    get paused() { return paused; },
    debugState() { return { enabled, paused, busy, ticking, latched, cam, showing, showingOpen, timer: !!timer, webcam: webcam && webcam.status }; },
    get enabled() { return enabled; },
    get busy() { return busy; },
    get camera() { return cam; },
    get showing() { return showing; },   // the current/last showing id (see SHOWING_GAP)
    get degrade() { return degrade; },
    // the server caps degrade at 0 (MAX_DEGRADE)
    setDegrade(d) { const v = Number(d); if (Number.isFinite(v)) degrade = Math.min(1, Math.max(0, v)); },
    forceRejectNext() { forceReject = true; },
    // drawings: fn() -> {set, spot, why} | null, asked before every note read (sent with /api/note)
    setDrawContext(fn) { drawCtx = typeof fn === 'function' ? fn : null; },
    onNote(cb) { subs.note.add(cb); return () => subs.note.delete(cb); },
    onGesture(cb) { subs.gesture.add(cb); return () => subs.gesture.delete(cb); },
    onActivity(cb) { subs.activity.add(cb); return () => subs.activity.delete(cb); },
    // Debug / tests: emit as if detected. Typed notes skip every model (the agent turn still runs).
    inject: {
      note(text) {
        const t = String(text || '');
        emit('note', { ok: true, text: t, score: 1, threshold: 0, reason: 'ok', advice: 'ok', plausible: false, repeat: false, typed: true, camera: cam,
          trace: [{ src: 'GAME', step: 'typed', text: `TYPED "${t}"` }] });
      },
      gesture(g) {
        const gg = ['thumbs_up', 'thumbs_down', 'sideways', 'none'].includes(g) ? g : 'none';
        safe(() => inset() && inset().thumb(gg === 'none' ? 'none' : gg));
        emit('gesture', { gesture: gg, votes: [gg], typed: true, camera: cam, trace: [] });
      },
    },
  };
}
