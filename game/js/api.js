// api.js: fetch wrappers for the local FastAPI backend (server/server.py, /api/*).
// Request/response shapes are ARCHITECTURE.md "Backend" exactly. Every call has a timeout so a hung
// model can never freeze the story. All calls except health() throw ApiError (network, HTTP, timeout,
// bad JSON); the director catches and falls back to rules. health() never throws.
//
// Responses are passed through as the backend sent them, with missing/invalid core fields filled with
// safe defaults (so a half-broken backend reply cannot crash a caller), and `trace` always an array.

export const TIMEOUTS = { health: 3000, presence: 5000, note: 12000, gesture: 8000, turn: 15000, face: 6000 };   // ms (above the server worst cases, pipeline.py)

const LABELS = ['nothing', 'note', 'gesture'];
const GESTURES = ['thumbs_up', 'thumbs_down', 'sideways', 'none'];
const REASONS = ['ok', 'empty', 'refusal', 'low_score', 'too_small', 'error'];
// /api/note coaching (ARCHITECTURE.md "POST /api/note"): why a reading was sent back.
// 'confirm' = plausible text, Jev unsure -> READ-CONFIRM "Did that say ...?" (never 'bigger').
export const ADVICE = ['ok', 'closer', 'still', 'bigger', 'pen', 'light', 'frame', 'unknown', 'confirm'];
// A reply without `advice`: derive what the reason alone says.
const ADVICE_FROM_REASON = { ok: 'ok', too_small: 'closer', empty: 'pen', low_score: 'bigger', refusal: 'unknown', error: 'unknown' };

export class ApiError extends Error {
  constructor(message, { status = 0, path = '', body = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;   // HTTP status, 0 = network / timeout / bad JSON
    this.path = path;
    this.body = body;
  }
}

const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = (v, d = '') => (typeof v === 'string' ? v : d);
const arr = v => (Array.isArray(v) ? v : []);
const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);

// Pure normalizers (exported for node tests).
export function normPresence(r) {
  return { ...r, label: LABELS.includes(r.label) ? r.label : 'nothing', ms: num(r.ms), raw: str(r.raw), trace: arr(r.trace) };
}
export function normNote(r) {
  const reason = REASONS.includes(r.reason) ? r.reason : (r.ok ? 'ok' : 'error');
  const plausible = r.plausible === true && r.ok !== true;
  let advice = r.ok === true ? 'ok' : ADVICE.includes(r.advice) ? r.advice : ADVICE_FROM_REASON[reason] || 'unknown';
  if (plausible && (advice === 'bigger' || advice === 'unknown' || advice === 'ok')) advice = 'confirm';
  return {
    ...r,
    ok: r.ok === true, text: str(r.text), raw_text: str(r.raw_text, str(r.text)),
    score: num(r.score), threshold: num(r.threshold), reason,
    crop: obj(r.crop), paper_frac: num(r.paper_frac), crop_image: str(r.crop_image) || null,
    advice, plausible,
    timings: obj(r.timings) || {}, trace: arr(r.trace),
    // drawings: the 1B symbol check (server symbols.py) and whether the note is a drawing (text always wins)
    symbol: obj(r.symbol), drawing: ['symbol', 'unknown'].includes(r.drawing) && obj(r.symbol) ? r.drawing : null,
  };
}
export function normGesture(r) {
  return { ...r, gesture: GESTURES.includes(r.gesture) ? r.gesture : 'none', votes: arr(r.votes), ms: num(r.ms), trace: arr(r.trace) };
}
export function normTurn(r) {
  return {
    ...r,
    turn: str(r.turn) || null, move: str(r.move) || null, args: obj(r.args) || {},
    intent: obj(r.intent), actions: arr(r.actions).filter(a => typeof a === 'string'),
    by: ['model', 'code', 'fallback'].includes(r.by) ? r.by : 'fallback', menu: arr(r.menu),
    line_id: str(r.line_id) || null, tag_text: str(r.tag_text) || null, why: str(r.why),
    facts: obj(r.facts), steps: arr(r.steps).filter(s => obj(s)), pending: obj(r.pending),
    ctx_patch: obj(r.ctx_patch) || {}, trace: arr(r.trace), timings: obj(r.timings) || {},
  };
}

// /api/face (faces.js): numbers and labels only, never an image. box = [x1, y1, x2, y2] in 0-1000 of the sent frame.
const HAIR = ['black', 'dark brown', 'light brown', 'blonde', 'red', 'grey', 'white', 'none'];
const HAIR_LEN = ['bald', 'short', 'chin length', 'shoulder length', 'long'];
export function normFace(r) {
  const b = Array.isArray(r.box) && r.box.length === 4 && r.box.every(v => typeof v === 'number' && Number.isFinite(v))
    ? r.box.map(v => Math.min(1000, Math.max(0, v))) : null;
  const box = b && b[2] > b[0] && b[3] > b[1] ? b : null;
  return {
    face: r.face === true && !!box, box, head_cut: r.head_cut === true,
    hair: HAIR.includes(r.hair) ? r.hair : null, length: HAIR_LEN.includes(r.length) ? r.length : null,
    glasses: r.glasses === true, beard: r.beard === true, hat: r.hat === true,
    ms: num(r.ms), skipped: str(r.skipped) || null, error: str(r.error) || null,
  };
}

export function createApi({ base = '', fetchImpl = (...a) => fetch(...a), timeouts = {} } = {}) {
  const T = { ...TIMEOUTS, ...timeouts };

  async function request(path, { method = 'GET', body, timeoutMs }) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res, text = '';
    try {
      res = await fetchImpl(base + path, {
        method,
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
      });
      text = await res.text();     // inside the try: the body read is also under the timeout
    } catch (e) {
      const msg = e && e.name === 'AbortError' ? `timeout after ${timeoutMs} ms` : String((e && e.message) || e);
      throw new ApiError(`${path}: ${msg}`, { path });
    } finally {
      clearTimeout(timer);
    }
    let data = null;
    try { data = JSON.parse(text); } catch { /* non-JSON error page */ }
    if (!res.ok) {
      const detail = data && (data.detail || data.error);
      throw new ApiError(`${path}: HTTP ${res.status}${detail ? ` ${JSON.stringify(detail).slice(0, 200)}` : ''}`,
        { status: res.status, path, body: data });
    }
    if (!obj(data)) throw new ApiError(`${path}: bad JSON`, { status: res.status, path, body: text.slice(0, 200) });
    return data;
  }
  const post = (path, body, ms) => request(path, { method: 'POST', body, timeoutMs: ms });

  return {
    timeouts: T,

    // -> {ok, ocr, jev, v47, version}. Never throws: unreachable = all false.
    async health() {
      try {
        const h = await request('/api/health', { timeoutMs: T.health });
        return { ok: !!h.ok, ocr: !!h.ocr, jev: !!h.jev, v47: !!h.v47, version: str(h.version) };
      } catch {
        return { ok: false, ocr: false, jev: false, v47: false, version: '' };
      }
    },

    // image: JPEG dataURL, long side <= 640 -> {label, ms, raw, error?}
    async presence(image) {
      return normPresence(await post('/api/presence', { image }, T.presence));
    },

    // -> {ok, text, raw_text, score, threshold, reason, advice, plausible, crop, paper_frac, crop_image, timings, trace}
    // degrade 0: the clean frame is sent (a CCTV degrade makes handwriting unreadable; the server caps it too).
    async note({ image, box, camera = null, look = 'color', degrade = 0, force_reject = false, draw = null } = {}) {
      const body = { image, box, camera, look, degrade };
      if (force_reject) body.force_reject = true;
      if (obj(draw)) body.draw = draw;   // a drawn symbol could be expected here (director drawContext)
      // Misread or miswritten: a reading one off a real code comes back with alt (the read-time Jev look at
      // the real code). The detector carries it on that read's note event (ev.note_alt); nothing is kept here, so an
      // old read's alt never rides on a later note or a typed one.
      return normNote(await post('/api/note', body, T.note));
    },

    // frames: [dataURL x 3] -> {gesture, votes, ms, trace}
    async gesture({ frames, camera = null, look = 'color' } = {}) {
      return normGesture(await post('/api/gesture', { frames, camera, look }, T.gesture));
    },

    // {kind: 'note'|'event', note?, event?: 'idle'|'link', camera?, ctx} -> TurnResult
    async turn({ kind, note, event, camera, ctx, note_alt, symbol } = {}) {
      const body = { kind, ctx };
      if (note !== undefined && note !== null) body.note = note;
      if (kind === 'note' && obj(symbol)) {   // a drawn symbol (the server re-checks it)
        body.symbol = { set: symbol.set, final: symbol.final, seen: symbol.seen ?? null, pick: symbol.pick ?? null, verify: symbol.verify ?? null };
      }
      if (kind === 'note' && note && obj(note_alt)) body.note_alt = note_alt;   // only this read's own alt
      if (event !== undefined && event !== null) body.event = event;
      if (camera !== undefined && camera !== null) body.camera = camera;
      return normTurn(await post('/api/turn', body, T.turn));
    },

    // image: JPEG dataURL (in memory, never stored) -> normFace. The server skips it ({skipped:'busy'}) while any
    // note / gesture / presence / turn call is in flight: it is the lowest-priority model call.
    async face(image) {
      return normFace(await post('/api/face', { image }, T.face));
    },
  };
}
