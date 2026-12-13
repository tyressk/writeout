// typing_mode.js: for testing only. Type notes instead of holding them up to the webcam, and optionally start
// further into the story, so a run-through takes minutes. Chosen on the title card (two setting chips, kept in this
// browser) or by URL: ?typing=1 and ?start=<FREE|B1|RAMP|STAIRS|LIFT|FIRE|DARK>. The webcam is never opened in this
// mode. Notes go through the same turn as a read note (they skip only the OCR), so Dave answers exactly as in a game.
//   bar: a box at the top left (the subtitles own the bottom). Enter focuses it, Enter sends, Esc leaves it. "Yes" / "No" = thumbs up / down.
//   /up /down /side = thumbs; /draw triangle|wrench|door|hand|wheelchair|none = a drawing (as the F10 prompt).

const KEY_INPUT = 'writeout.input';
const KEY_START = 'writeout.startAt';
const qs = () => { try { return new URLSearchParams(location.search); } catch { return new URLSearchParams(); } };
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* private mode */ } },
};

export const START_POINTS = [
  { v: '', label: 'Beginning' }, { v: 'FREE', label: 'Skip intro' }, { v: 'B1', label: 'B1' },
  { v: 'RAMP', label: 'Ramp' }, { v: 'STAIRS', label: 'Stairs' }, { v: 'LIFT', label: 'Lift' }, { v: 'FIRE', label: 'Fire door' },
  { v: 'DARK', label: 'Lights out' },
];

export function typingOn() {
  const q = qs().get('typing');
  if (q === '1') return true;
  if (q === '0') return false;
  return store.get(KEY_INPUT) === 'typing';
}
/** Where a typing-mode game starts ('' = the beginning). Only in typing mode; ?start= wins anyway (director). */
export function typingStart() { return typingOn() ? (store.get(KEY_START) || '') : ''; }

/** The two title-card chips. Start-at only shows while typing is chosen. */
export function addTypingSettings(ui) {
  if (!ui || typeof ui.addSetting !== 'function') return;
  const addStart = () => ui.addSetting({
    id: 'startAt', label: 'Start at (testing)', options: START_POINTS,
    get: () => store.get(KEY_START) || '', set: (v) => store.set(KEY_START, v || null),
  });
  ui.addSetting({
    id: 'input', label: 'Notes',
    options: [{ v: 'webcam', label: 'Webcam' }, { v: 'typing', label: 'Type them (testing)' }],
    get: () => (typingOn() ? 'typing' : 'webcam'),
    set: (v) => { store.set(KEY_INPUT, v === 'typing' ? 'typing' : null); if (v === 'typing') addStart(); },
    note: 'typing skips the webcam',
  });
  if (typingOn()) addStart();
}

/** The typing bar. send(text) / thumbs('up'|'down') come from the director's debug hooks. */
export function mountTypingBar({ send, thumbs, root = document.body }) {
  const css = document.createElement('style');
  css.textContent = `
.typebar { position: fixed; left: 2vw; top: 12px; z-index: 80; display: flex; gap: 6px; align-items: center;
  width: min(560px, 44vw); padding: 6px; background: rgba(10, 12, 12, 0.82); border: 1px solid rgba(255, 255, 255, 0.14); pointer-events: auto; }
.typebar input { flex: 1; min-width: 0; padding: 8px 10px; font: 700 17px/1.2 "Comic Sans MS", "Marker Felt", sans-serif; color: #111;
  background: #ecebe4; border: 0; outline: none; }
.typebar button { padding: 8px 10px; font: 600 12px/1 ui-monospace, monospace; letter-spacing: 0.08em; color: #ddd; background: #1d2222;
  border: 1px solid rgba(255, 255, 255, 0.18); cursor: pointer; }
.typebar button:hover { background: #2a3131; }
.typebar .tb-tag { font: 600 10px/1 ui-monospace, monospace; letter-spacing: 0.2em; color: #e0b040; padding: 0 4px; }
.typebar.idle input::placeholder { color: #666; }`;
  document.head.appendChild(css);
  const bar = document.createElement('form');
  bar.className = 'typebar idle';
  bar.innerHTML = `<span class="tb-tag">TEST</span><input type="text" maxlength="200" autocomplete="off" spellcheck="false"
    placeholder="Enter: type a note for Dave"><button type="submit">Send</button>
    <button type="button" data-g="up">Yes 👍</button><button type="button" data-g="down">No 👎</button>`;
  root.appendChild(bar);
  const input = bar.querySelector('input');
  // keys typed here never move the player or hit the game's shortcuts
  for (const t of ['keydown', 'keyup', 'keypress']) {
    bar.addEventListener(t, (e) => {
      e.stopPropagation();
      if (t === 'keydown' && e.key === 'Escape') { e.preventDefault(); input.blur(); }
    });
  }
  bar.addEventListener('mousedown', (e) => e.stopPropagation());
  bar.addEventListener('click', (e) => e.stopPropagation());
  bar.addEventListener('submit', (e) => {
    e.preventDefault();
    const s = input.value.trim();
    if (!s) { input.blur(); return; }
    input.value = '';
    send(s);
  });
  for (const b of bar.querySelectorAll('button[data-g]')) b.addEventListener('click', () => { thumbs(b.dataset.g); b.blur(); });
  input.addEventListener('focus', () => { bar.classList.remove('idle'); try { document.exitPointerLock?.(); } catch { /* */ } });
  input.addEventListener('blur', () => bar.classList.add('idle'));
  // Enter anywhere in the game focuses the box
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || document.activeElement === input) return;
    if (document.querySelector('.prompt.on, #start.on')) return;
    e.preventDefault();
    input.focus();
  });
  return { el: bar, focus: () => input.focus() };
}
