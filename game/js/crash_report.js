// crash_report.js: a crash leaves a trace in the playtest log. Uncaught errors, rejected promises and main-thread
// freezes (a tiny worker watches a 1 s heartbeat; no beat for FREEZE_MS while the tab is visible = a freeze, reported
// once, then again when it recovers) go to POST /api/clientlog -> logs/playtest/<run>/NNNN_client.json. Text only.
const FREEZE_MS = 6000;
const MAX_REPORTS = 40;
let sent = 0;
const state = () => {
  try {
    const g = window.__game, rows = (g && g.director && g.director.log) || [];
    const r = rows[rows.length - 1];
    return { stage: g && g.director ? String(g.director.state) : 'loading', row: r ? `${r.src}:${r.step}:${(r.meta && r.meta.id) || r.text || ''}`.slice(0, 200) : '' };
  } catch { return { stage: '?', row: '' }; }
};
function report(kind, msg, stack = '') {
  if (sent++ >= MAX_REPORTS) return;
  const body = JSON.stringify({ kind, msg: String(msg || '').slice(0, 1000), stack: String(stack || '').slice(0, 2000), ...state(),
    url: location.search, ua: navigator.userAgent.slice(0, 160) });
  try { fetch('/api/clientlog', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {}); } catch { /* */ }
}

export function installCrashReport() {
  window.addEventListener('error', (e) => report('error', e.message || (e.target && e.target.src ? `load failed ${e.target.src}` : 'error'),
    e.error && e.error.stack), true);
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    report('rejection', (r && r.message) || String(r), r && r.stack);
  });
  // freeze watch: the worker can still fetch while the page's main thread is stuck
  try {
    const src = `let last = Date.now(), hidden = false, frozen = 0, info = {};
onmessage = (m) => { const d = m.data || {}; if (d.t === 'beat') { if (frozen) { postMessage({ t: 'back', ms: Date.now() - frozen }); frozen = 0; } last = Date.now(); info = d.info || info; }
  if (d.t === 'vis') { hidden = d.hidden; last = Date.now(); } };
setInterval(() => { if (!hidden && !frozen && Date.now() - last > ${FREEZE_MS}) { frozen = last;
  fetch('/api/clientlog', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'freeze', msg: 'main thread stuck > ${FREEZE_MS / 1000} s', ms: String(Date.now() - last), ...info }) }).catch(() => {}); } }, 1000);`;
    const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    w.onmessage = (m) => { if (m.data && m.data.t === 'back') report('unfreeze', `main thread back after ${Math.round(m.data.ms / 1000)} s`); };
    setInterval(() => w.postMessage({ t: 'beat', info: state() }), 1000);
    document.addEventListener('visibilitychange', () => w.postMessage({ t: 'vis', hidden: document.hidden }));
  } catch (e) { console.warn('[crash_report] no freeze watch', e && e.message); }
}
