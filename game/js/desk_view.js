// desk_view.js: Dave's building-control desk, full screen (Tab / F2 once ui.console.attachView
// has been called). What Dave looks at and the buttons he presses:
//   header    DAVE · BUILDING CONTROL · clock, AGENT / OCR / JEV / 1B lamps
//   MAIN FEED the camera he watches (camera_look 6 s > linked > last seen > nearest live), SWITCHED
//             flash + a static burst on a change; tiles: every camera on this level (CAM8 is a frozen frame)
//   RECORDS   ui.js's console rows, docked (the crop thumbnail above them is the CLIPBOARD)
//   console   door buttons with LEDs, circuit breakers labelled from his 2016 sheet (records.circuits;
//             he can't see what tripped: a breaker only lights once he resets it, then the board's
//             real label shows), lift (power, floor, CALL), fire/alarm (FD-B2 key, building alarm,
//             guarded D-106 release), the model pipeline (OCR > JEV > 1B > ACTION) and settings chips.
// An SVG cursor glides to a control (~250 ms) and presses it when an effect row arrives. Panel state is
// re-derived from the truth every tick (world.isOpen, director.ctx.world); rows only start animations.
//
// Feeds are real renders of the scene from the CCTV cameras into small render targets (quality.p.deskFeed
// / deskTiles sizes and rates), with the player as a figure (figures.js; faces.js puts the face on it),
// the floor view cones hidden. While the desk is open, ownsFrame = true and render() replaces the main
// render: the canvas is cleared to the desk colour and each target is drawn into its DOM window
// (scissored viewport) through a CCTV grade shader. The render targets use the screen's program
// variant (tone mapped, sRGB out) so opening the desk never compiles shaders. Closed: nothing runs.

import { CAMERAS, LEVELS, DOORS, BREAKERS, nearestLiveCamera, yawTowards, collidersFor, segmentHitsBox } from './layout.js';
import { createPlayerFigure } from './figures.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const camNum = (id) => String(id || '').replace(/^CAM\s*/i, '');
const FALLBACK_Q = {
  low: { deskFeed: { w: 256, h: 144, fps: 4 }, deskTiles: { w: 128, h: 72, fps: 1 } },
  medium: { deskFeed: { w: 320, h: 180, fps: 6 }, deskTiles: { w: 160, h: 90, fps: 1 } },
  high: { deskFeed: { w: 480, h: 270, fps: 10 }, deskTiles: { w: 192, h: 108, fps: 2 } },
};
const LOOK_HOLD_MS = 6000;      // a camera_look holds the main feed this long
const PRESS_MS = 260;           // cursor glide
const PENDING_MIN_MS = 900;     // a pressed door LED stays amber at least this long
const FROZEN_LABEL = 'FROZEN 23:52';   // the minute Kemi went into the stairwell (layout.js, world.json, lines.json)
// What each camera covers (the operator's own labels).
const WHERE = {
  CAM1: 'B2 north · lift lobby, electrical', CAM2: 'B2 south · ramp shutter, bays', CAM3: 'B2 west aisle · pump room', CAM4: 'B2 east · bays 10-13, bike store',
  CAM5: 'B1 east · ramp from B2', CAM6: 'B1 east aisle', CAM7: 'B1 west · stairwell D-106', CAM8: 'B1 stair lobby · fault', CAM9: 'B1 · ramp gate', CAM10: 'ground · street door',
};

const VERT = `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
// Input is display-ready (tone mapped, sRGB). Grey (or green for night cameras), gain, grain,
// scanlines, vignette, a static burst on a switch, a faint frozen-frame tint.
const FRAG = `
uniform sampler2D tMap; uniform float uNight, uTime, uStatic, uGain, uFrozen; uniform vec2 uRes;
varying vec2 vUv;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec2 uv = vUv;
  vec3 c = texture2D(tMap, uv).rgb;
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  l = clamp(l * uGain, 0.0, 1.0);
  l = pow(l, 0.92);
  vec3 g = uNight > 0.5 ? vec3(0.62, 1.0, 0.66) * (0.06 + l) : mix(vec3(l), c * uGain, 0.14) + vec3(0.01, 0.012, 0.012);
  vec2 px = floor(uv * uRes);
  float n = hash(px + floor(uTime * 24.0) * 17.0) - 0.5;
  g += n * (uNight > 0.5 ? 0.13 : 0.07);
  g *= 0.9 + 0.1 * sin(uv.y * uRes.y * 3.14159);
  float band = smoothstep(0.0, 0.04, abs(fract(uv.y - uTime * 0.11) - 0.5));
  g *= 0.96 + 0.04 * band;
  vec2 d = uv - 0.5; g *= 1.0 - dot(d, d) * 0.85;
  float s = hash(floor(uv * uRes * 0.5) + floor(uTime * 40.0));
  g = mix(g, vec3(s * 0.85), uStatic);
  g = mix(g, g * vec3(0.92, 0.95, 1.05), uFrozen);
  gl_FragColor = vec4(clamp(g, 0.0, 1.0), 1.0);
}`;

const CURSOR_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 2 L3 19 L7.6 14.8 L10.6 21.6 L13.4 20.4 L10.4 13.6 L16.6 13.6 Z"/></svg>`;

export function createDeskView({ THREE, renderer, scene, camera, world, player, links, director, ui, quality, faces, detector, records } = {}) {
  if (!THREE || !renderer || !scene || !world || !ui) throw new Error('desk_view: missing deps');
  const qp = () => {
    const p = quality && quality.p;
    const f = FALLBACK_Q[(quality && quality.tier) || 'medium'] || FALLBACK_Q.medium;
    return { deskFeed: (p && p.deskFeed) || f.deskFeed, deskTiles: (p && p.deskTiles) || f.deskTiles, tier: (quality && quality.tier) || 'medium' };
  };
  const sheet = (records && records.circuits) || {};

  // ------------------------------------------------------------------ DOM
  const root = document.createElement('div');
  root.className = 'dv';
  root.innerHTML = `
    <div class="dv-head">
      <span class="dv-title">DAVE <i>&middot;</i> BUILDING CONTROL</span>
      <span class="dv-clock">--:--:--</span>
      <span class="dv-lvl"></span>
      <span class="dv-status"></span>
      <span class="dv-keys"><kbd>Tab</kbd> back to the car park</span>
    </div>
    <div class="dv-mid">
      <div class="dv-left">
        <div class="dv-mainwrap">
          <div class="dv-win dv-main" data-win="main">
            <div class="dv-ov dv-ov-tl"><b class="dv-rec"></b><span class="dv-maincam">CAM</span> <span class="dv-live">LIVE</span></div>
            <div class="dv-ov dv-ov-tr dv-mainclock"></div>
            <div class="dv-ov dv-ov-bl dv-mainwhy"></div>
            <div class="dv-sw">SWITCHED</div>
          </div>
          <div class="dv-mainbar"><span class="dv-where"></span><span class="dv-feedinfo"></span></div>
        </div>
        <div class="dv-tiles"></div>
      </div>
      <div class="dv-right"><div class="dv-rechead">RECORDS <span>Shift+F2 detail</span></div><div class="dv-recslot"></div></div>
    </div>
    <div class="dv-bottom">
      <section class="dv-p dv-doors"><h4>DOORS <span class="dv-doorlvl"></span></h4><div class="dv-doorgrid"></div></section>
      <section class="dv-p dv-brk"><h4>CIRCUITS <span>sheet 2016</span></h4><div class="dv-brkgrid"></div></section>
      <section class="dv-p dv-lift"><h4>LIFT</h4>
        <div class="dv-liftrow"><span class="dv-lamp dv-liftpow"></span><span class="dv-cap">POWER</span></div>
        <div class="dv-seg dv-liftfloor">--</div>
        <button type="button" tabindex="-1" class="dv-btn dv-liftcall"><i class="led"></i><span>CALL</span></button>
      </section>
      <section class="dv-p dv-alarm"><h4>FIRE / ALARM</h4>
        <div class="dv-key" title="FD-B2 alarm key"><span class="dv-keydial"><i></i></span><span class="dv-keylab"><b>FD-B2</b><small class="k-n">NORMAL</small><small class="k-i">ISOL</small></span></div>
        <div class="dv-liftrow"><span class="dv-lamp red dv-bell"></span><span class="dv-cap">BUILDING ALARM</span></div>
        <div class="dv-guard" title="stairwell D-106 release"><span class="dv-cover"></span><span class="dv-gsw"><i></i></span><span class="dv-cap">D-106<br>RELEASE</span><i class="led"></i></div>
      </section>
      <section class="dv-p dv-pipe"><h4>PIPELINE</h4>
        <div class="dv-pipeline">
          <div class="dv-node" data-n="ocr"><b>OCR</b><small></small></div><i class="dv-arrow"></i>
          <div class="dv-node" data-n="jev"><b>JEV</b><small></small></div><i class="dv-arrow"></i>
          <div class="dv-node" data-n="m1b"><b>1B</b><small></small></div><i class="dv-arrow"></i>
          <div class="dv-node" data-n="act"><b>ACTION</b><small></small></div>
        </div>
        <div class="dv-last"></div>
        <div class="dv-settings settings"></div>
      </section>
    </div>
    <div class="dv-cursor">${CURSOR_SVG}</div>`;
  ui.root.appendChild(root);
  const $ = (s) => root.querySelector(s);
  const el = {
    clock: $('.dv-clock'), lvl: $('.dv-lvl'), status: $('.dv-status'), main: $('.dv-main'), mainCam: $('.dv-maincam'),
    mainClock: $('.dv-mainclock'), where: $('.dv-where'), feedinfo: $('.dv-feedinfo'), last: $('.dv-last'), mainWhy: $('.dv-mainwhy'), live: $('.dv-live'), tiles: $('.dv-tiles'), recslot: $('.dv-recslot'),
    doorgrid: $('.dv-doorgrid'), doorlvl: $('.dv-doorlvl'), brkgrid: $('.dv-brkgrid'),
    liftPow: $('.dv-liftpow'), liftFloor: $('.dv-liftfloor'), liftCall: $('.dv-liftcall'),
    key: $('.dv-key'), bell: $('.dv-bell'), guard: $('.dv-guard'), cursor: $('.dv-cursor'),
    nodes: Object.fromEntries([...root.querySelectorAll('.dv-node')].map((n) => [n.dataset.n, n])),
  };
  ui.mountSettings?.($('.dv-settings'));
  // Keep clicks inside the desk (a click on the 3D canvas would re-lock the pointer).
  root.addEventListener('mousedown', (e) => e.stopPropagation());
  root.addEventListener('click', (e) => {
    e.stopPropagation();
    const t = e.target.closest?.('.dv-tile');
    if (t && t.dataset.cam && CAMERAS[t.dataset.cam]?.live !== false) { lookCam = t.dataset.cam; lookUntil = performance.now() + LOOK_HOLD_MS; }
  });

  // ------------------------------------------------------------------ breakers (static: 12)
  const shortSheet = (n) => {
    const t = String(sheet[n] || '').replace(/\(.*?\)/g, '').trim().toUpperCase();
    return t.replace('LIGHTING', 'LTG').replace('VENTILATION', 'VENT').replace('FIRE ALARM PANEL', 'FIRE PANEL').replace('RAMP SHUTTER', 'RAMP SHUT.').slice(0, 11) || '?';
  };
  el.brkgrid.innerHTML = Array.from({ length: 12 }, (_, i) => i + 1).map((n) =>
    `<div class="dv-b" data-n="${n}"><span class="n">${n}</span><span class="sw"><i></i></span><span class="l">${esc(shortSheet(n))}</span><span class="board"></span></div>`).join('');
  const brkEl = (n) => el.brkgrid.querySelector(`.dv-b[data-n="${Number(n)}"]`);

  // ------------------------------------------------------------------ per-level panels
  let builtLevel = null;
  const tiles = new Map();       // camId -> {el, rt, at, frozen, done}
  function doorList(lvl) {
    return Object.values(DOORS).filter((d) => d.level === lvl && !d.isLift && d.id !== 'D-106' && !d.hidden);   // hidden doors are not on his list
  }
  function doorShort(d) {
    if (d.id === 'S-001') return 'STREET';
    const m = /^D-(\d+)$/.exec(d.id);
    return m ? m[1] : d.id;
  }
  const deskOk = (d) => d.openable !== false && !d.keyOnly && !d.crackOnly;
  function buildLevel(lvl) {
    builtLevel = lvl;
    el.lvl.textContent = lvl === 'EXIT' ? 'GROUND' : `LEVEL ${lvl}`;
    el.doorlvl.textContent = lvl === 'EXIT' ? 'G' : lvl;
    el.doorgrid.innerHTML = doorList(lvl).map((d) =>
      `<button type="button" tabindex="-1" class="dv-btn door${deskOk(d) ? '' : ' na'}${d.isShutter ? ' wide' : ''}" data-id="${esc(d.id)}">` +
      `<i class="led"></i><span>${esc(doorShort(d))}</span><small>${esc(deskOk(d) ? (d.roomName || d.kind || '') : (d.keyOnly ? 'key only' : 'local'))}</small></button>`).join('');
    for (const t of tiles.values()) t.rt?.dispose();
    tiles.clear();
    const cams = (LEVELS[lvl]?.cameras || []);
    el.tiles.innerHTML = cams.map((c) =>
      `<div class="dv-tile${c.live === false ? ' frozen' : ''}" data-cam="${esc(c.id)}"><div class="dv-win"></div>` +
      `<div class="dv-tlab"><i class="led"></i>CAM ${esc(camNum(c.id))}<span>${c.live === false ? 'NO UPDATE' : (c.look === 'night' || LEVELS[lvl].look === 'night') ? 'IR' : ''}</span></div>` +
      `${c.live === false ? `<div class="dv-frozen">${FROZEN_LABEL}</div>` : ''}</div>`).join('');
    el.tiles.style.setProperty('--n', String(Math.max(cams.length, 4)));
    for (const c of cams) tiles.set(c.id, { el: el.tiles.querySelector(`.dv-tile[data-cam="${c.id}"]`), rt: null, at: -1e9, frozen: c.live === false, done: false });
    // B1 only: the guarded stairwell switch; the alarm key lives on B2's fire door
    el.guard.classList.toggle('hidden', lvl !== 'B1');
    layoutSizes();
  }
  const doorBtn = (id) => el.doorgrid.querySelector(`.dv-btn[data-id="${id}"]`);

  // ------------------------------------------------------------------ truth -> panel (every tick)
  const demo = { circuits: new Set(), liftPower: false, liftCalled: false, liftHere: false, alarmIso: false };
  const pending = new Map();   // element -> until (ms): amber LED after a press
  const pressedAt = new Map(); // element -> when it was pressed
  const boardShown = new Set();
  let liftCallAt = 0;
  function truth() {
    let w = {};
    try { w = (director && director.ctx && director.ctx.world) || {}; } catch { w = {}; }
    const lift = w.lift || {};
    return {
      circuits: new Set([...(w.circuits_reset || []), ...demo.circuits]),
      liftPower: !!lift.power || demo.liftPower,
      liftCalled: !!lift.called || demo.liftCalled,
      liftHere: !!lift.here || demo.liftHere,
      liftFault: !!lift.fault,
      alarmIso: !!w.alarm_isolated || demo.alarmIso,
      alarmRing: !!w.alarm_ringing,
      b2Dark: !!w.b2_dark,   // way 1 (B2 lighting) switched off from the desk
    };
  }
  const isOpen = (id) => { try { return !!world.isOpen(id); } catch { return false; } };
  function syncPanel(now) {
    const T = truth();
    for (const b of el.doorgrid.querySelectorAll('.dv-btn.door')) {
      const open = isOpen(b.dataset.id);
      // amber from the press until the door reports open (the motor runs), at least PENDING_MIN_MS
      const pend = (pending.get(b) || 0) > now || (!open && now - (pressedAt.get(b) || -1e9) < 4000);
      b.dataset.st = pend ? 'pending' : open ? 'open' : 'shut';
    }
    for (let n = 1; n <= 12; n++) {
      const b = brkEl(n);
      const pend = (pending.get(b) || 0) > now;
      const reset = T.circuits.has(n);
      b.dataset.st = pend ? 'pending' : n === 1 && T.b2Dark ? 'off' : reset ? 'reset' : 'idle';
      if (reset && !pend && !boardShown.has(n)) {
        boardShown.add(n);
        const real = BREAKERS.labels[n];
        const mine = shortSheet(n);
        const tag = b.querySelector('.board');
        tag.textContent = real && real.toUpperCase() !== mine ? `board: ${real}` : 'ok';
        b.classList.toggle('twist', !!real && real.toUpperCase() !== mine);
      }
    }
    el.liftPow.classList.toggle('on', T.liftPower);
    const callPend = (pending.get(el.liftCall) || 0) > now;
    el.liftCall.dataset.st = callPend ? 'pending' : T.liftCalled ? 'open' : T.liftPower ? 'shut' : 'off';
    let floor = '--';
    if (T.liftFault) floor = 'FLT';
    else if (T.liftPower) {
      const lvl = world.level === 'EXIT' ? 'G' : world.level;
      if (T.liftHere) floor = lvl;
      else if (T.liftCalled) { const seq = ['G', 'B1', 'B2']; const k = Math.min(seq.length - 1, Math.floor((now - liftCallAt) / 1800)); floor = `${seq[k]}${k < seq.length - 1 ? '▼' : ''}`; }
      else floor = 'G';
    }
    if (el.liftFloor.textContent !== floor) el.liftFloor.textContent = floor;
    el.liftFloor.classList.toggle('on', T.liftPower);
    el.liftFloor.classList.toggle('flt', T.liftFault);
    const keyPend = (pending.get(el.key) || 0) > now;
    el.key.dataset.st = keyPend ? 'pending' : T.alarmIso ? 'isol' : 'normal';
    el.bell.classList.toggle('on', T.alarmRing);
    const gPend = (pending.get(el.guard) || 0) > now;
    el.guard.dataset.st = gPend ? 'pending' : isOpen('D-106') ? 'open' : 'shut';
    // header
    const st = ui.console.statusState || {};
    const on = (v) => v === true || v === 'on' || v === 'online';
    const lamp = (k, lab) => `<span class="${k in st ? (on(st[k]) ? 'ok' : 'off') : 'unk'}"><i></i>${lab}</span>`;
    const html = lamp('agent', 'AGENT') + lamp('ocr', 'OCR') + lamp('jev', 'JEV') + lamp('v47', '1B');
    if (el.status.innerHTML !== html) el.status.innerHTML = html;
  }

  // ------------------------------------------------------------------ cursor + presses
  const queue = [];
  let busyUntil = 0, cursorIdleAt = 0;
  let cx = 0, cy = 0;
  function cursorTo(x, y, glide = true) {
    cx = x; cy = y;
    el.cursor.style.transition = glide ? `transform ${PRESS_MS}ms cubic-bezier(.3,.7,.3,1), opacity .3s` : 'none';
    el.cursor.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }
  function centerOf(t) {
    const r = t.getBoundingClientRect(), R = root.getBoundingClientRect();
    return [r.left - R.left + r.width * 0.55, r.top - R.top + r.height * 0.6];
  }
  // press(target element, onPress, {hold}) -> queued; one at a time.
  function press(t, onPress, { minPending = PENDING_MIN_MS, noClick = false } = {}) {
    if (!t) return;
    queue.push({ t, onPress, minPending, noClick });
  }
  function runQueue(now) {
    if (now < busyUntil || !queue.length) {
      if (!queue.length && now > cursorIdleAt + 2500) el.cursor.classList.add('idle');
      return;
    }
    const job = queue.shift();
    el.cursor.classList.remove('idle');
    if (open && job.t.offsetParent !== null) {
      const [x, y] = centerOf(job.t);
      cursorTo(x, y);
    }
    pending.set(job.t, now + PRESS_MS + job.minPending);
    pressedAt.set(job.t, now + PRESS_MS);
    busyUntil = now + PRESS_MS + 380;
    cursorIdleAt = busyUntil;
    setTimeout(() => {
      if (!job.noClick) {
        el.cursor.classList.add('click');
        job.t.classList.add('pressed');
        setTimeout(() => { el.cursor.classList.remove('click'); job.t.classList.remove('pressed'); }, 200);
      }
      try { job.onPress?.(); } catch (e) { console.warn('[desk] press', e); }
    }, PRESS_MS);
  }

  // ------------------------------------------------------------------ rows -> animations
  let lookCam = null, lookUntil = 0, lookRemote = false;
  const nodeAt = {};
  function lightNode(k, text, cls = '') {
    const n = el.nodes[k];
    if (!n) return;
    n.querySelector('small').textContent = String(text || '').slice(0, 26);
    n.className = `dv-node lit ${cls}`;
    nodeAt[k] = performance.now();
  }
  // the last exchange in one line: what was read, what was done, model time
  const last = { read: '', did: '', ms: 0 };
  function paintLast() {
    if (!last.read && !last.did) { el.last.textContent = ''; return; }
    el.last.innerHTML = `${last.read ? `READ <b>${esc(last.read)}</b>` : ''}${last.did ? ` <i>&rarr;</i> <b class="did">${esc(last.did)}</b>` : ''}` +
      `${last.ms ? ` <span>${(last.ms / 1000).toFixed(1)} s</span>` : ''}`;
  }
  function onRow(r) {
    if (!r || typeof r !== 'object') return;
    const src = String(r.src || '').toUpperCase();
    const ms = typeof r.ms === 'number' ? ` ${(r.ms / 1000).toFixed(1)}s` : '';
    const m = r.meta || {};
    if (m.kind === 'note' || m.kind === 'sign') { last.read = m.kind === 'sign' ? `thumbs: ${m.meaning || '?'}` : `"${String(m.text || '').slice(0, 40)}"`; last.did = ''; last.ms = 0; paintLast(); }
    if ((src === 'OCR' || src === 'JEV' || src === 'V4.7' || src === 'V47') && typeof r.ms === 'number' && r.step !== 'face') { last.ms += r.ms; paintLast(); }
    if (m.kind === 'effect' && m.type) { last.did = `${m.type.replace(/_/g, ' ')} ${m.target || m.circuit || ''}`.trim(); paintLast(); }
    if (src === 'OCR') lightNode('ocr', `${r.text || ''}${ms}`);
    else if (src === 'JEV') lightNode('jev', `${r.text || ''}${ms}`, r.ok === false ? 'bad' : '');
    else if (src === 'V4.7' || src === 'V47') lightNode('m1b', `${r.step || ''} ${r.text || ''}${ms}`.trim());
    if (m.kind === 'note' || m.kind === 'sign') lightNode('jev', m.kind === 'sign' ? `sign: ${m.meaning || ''}` : `note ok`);
    if (m.kind === 'turn') {
      const by = (m.use && m.use.by) || m.by || r.badge || '';
      lightNode('m1b', by === '1B' || by === 'model' ? 'model turn' : `rule: ${m.turn || ''}`, by === '1B' ? '' : 'rule');
      lightNode('act', (m.actions && m.actions.length ? m.actions.join(', ') : 'say only'));
    }
    const img = r.image || r.crop_image || r.cropImage;
    if (img) holdNote(img);
    // SOMEONE ON CAMERA (story/beats.js): Dave's eye goes to a camera, maybe on another floor
    if (m.kind === 'beat' && m.look && CAMERAS[m.look]) {
      lookCam = m.look; lookRemote = CAMERAS[m.look].level !== world.level;
      lookUntil = performance.now() + (Number(m.ms) || LOOK_HOLD_MS);
      return;
    }
    if (m.kind !== 'effect') return;
    lightNode('act', `${m.type || ''} ${m.target || m.circuit || ''}`.trim());
    switch (m.type) {
      case 'open_door': case 'open_shutter': case 'open_gate':
        press(doorBtn(m.target || 'G-B1'));
        focusOn({ kind: 'door', door: m.target || 'G-B1', half: 1.5, ms: 4500 });
        break;
      case 'release_stairs':
        press(el.guard, () => el.guard.classList.add('lifted'), { minPending: 1400 });
        break;
      case 'reset_circuit':
        press(brkEl(m.circuit), null, { minPending: 1100 });
        break;
      case 'lights_off': case 'lights_on':   // B2 lighting = way 1 on his sheet
        press(brkEl(1), null, { minPending: 900 });
        break;
      case 'call_lift':
        press(el.liftCall, () => { liftCallAt = performance.now(); });
        break;
      case 'isolate_alarm':
        press(el.key, null, { minPending: 700 });
        break;
      case 'sound_alarm':
        el.bell.classList.add('flash'); setTimeout(() => el.bell.classList.remove('flash'), 2500);
        break;
      case 'camera_look': {
        const c = m.target;
        const t = c && tiles.get(c);
        if (t && t.el && CAMERAS[c]?.live !== false) press(t.el, () => { lookCam = c; lookUntil = performance.now() + LOOK_HOLD_MS; }, { minPending: 0 });
        break;
      }
      default: break;
    }
  }
  const unsubRow = ui.console.onRow ? ui.console.onRow(onRow) : () => {};

  // ------------------------------------------------------------------ 3D: figure, cameras, targets
  let fig = null, figFailed = false;
  const fallbackMat = () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.05 });
  function ensureFigure() {
    if (fig || figFailed) return fig;
    try {
      const mat = (world.materials && world.materials.props) || fallbackMat();
      fig = createPlayerFigure(mat);
      fig.root.visible = false;
      fig.root.traverse((o) => { o.frustumCulled = false; });
      scene.add(fig.root);
      if (faceState) applyFace(faceState);
      precompileFigure();
    } catch (e) { figFailed = true; console.warn('[desk] player figure', e); }
    return fig;
  }
  // the figure's programs (a face or paper map is a new program): compiled when they change, in the
  // background where the browser can, instead of on the next feed render
  function precompileFigure() {
    if (!fig) return;
    fig.root.visible = true;
    try { (renderer.compileAsync ? renderer.compileAsync(scene, camera) : renderer.compile(scene, camera))?.catch?.(() => {}); } catch { /* */ }
    fig.root.visible = false;
  }
  let faceState = null, lastFaceCanvas = null;
  function applyFace(s) {
    faceState = s;
    // a new photo face: the main feed zooms on the figure's head for a few seconds (if it is tracking you)
    if (s && s.canvas && s.canvas !== lastFaceCanvas) { lastFaceCanvas = s.canvas; focusOn({ kind: 'face', half: 0.42, ms: 6500 }); }
    if (!fig) return;
    try { fig.setFace?.(s && s.canvas ? s.canvas : null); } catch (e) { console.warn('[desk] setFace', e); }
    try { if (s && s.appearance) fig.setAppearance?.(s.appearance); } catch (e) { console.warn('[desk] setAppearance', e); }
    precompileFigure();
  }
  const unsubFace = faces && typeof faces.subscribe === 'function' ? faces.subscribe(applyFace) : () => {};

  // the note in the figure's hands: the crop the reader got (browser memory only), ~4 s
  let paperTex = null, paperUntil = 0, paperKind = null, blankTex = null;
  function blankPaper() {
    if (blankTex) return blankTex;
    const c = document.createElement('canvas'); c.width = 64; c.height = 45;
    const g = c.getContext('2d');
    g.fillStyle = '#ecebe4'; g.fillRect(0, 0, 64, 45);
    g.strokeStyle = '#3a3a3a'; g.lineWidth = 3;
    for (let i = 0; i < 3; i++) { g.beginPath(); g.moveTo(10, 12 + i * 10); g.lineTo(54 - i * 8, 12 + i * 10); g.stroke(); }
    blankTex = new THREE.CanvasTexture(c); blankTex.colorSpace = THREE.SRGBColorSpace;
    return blankTex;
  }
  function setPaper(tex, kind, ms) {
    if (paperTex && paperTex !== tex && paperTex !== blankTex) paperTex.dispose();
    paperTex = tex; paperKind = kind; paperUntil = performance.now() + ms;
    try { ensureFigure()?.holdPaper?.(tex); } catch (e) { console.warn('[desk] holdPaper', e); }
  }
  function holdNote(dataUrl) {
    const img = new Image();
    img.onload = () => {
      const t = new THREE.Texture(img);
      t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true;
      setPaper(t, 'note', 4000);
    };
    img.src = String(dataUrl);
  }
  function tickPaper(now) {
    const det = detector || (typeof window !== 'undefined' && window.__game && window.__game.detector);
    const busy = !!(det && det.busy);
    if (paperTex && now > paperUntil && !(busy && paperKind === 'blank')) {
      if (paperTex !== blankTex) paperTex.dispose();
      paperTex = null; paperKind = null;
      try { fig?.holdPaper?.(null); } catch { /* */ }
    }
    if (busy && !paperTex) setPaper(blankPaper(), 'blank', 1500);
  }

  // figure pose from the player (walk amplitude from speed)
  let phase = 0;
  function poseFigure(dt) {
    if (!fig || !player) return;
    const p = player.position;
    let sp = 0;
    try { const v = player.velocity; sp = Math.hypot(v.x, v.z); } catch { sp = 0; }
    fig.root.position.set(p.x, p.y || 0, p.z);
    fig.root.rotation.y = player.yaw || 0;
    const amp = clamp(sp / 2.6, 0, 1.3);
    phase += dt * (2.2 + sp * 2.4) * (amp > 0.05 ? 1 : 0.2);
    try { fig.pose?.(phase, amp, amp * 0.06); } catch { /* */ }
  }

  // PTZ focus on the main feed: Dave's camera pans and zooms onto what just happened, then eases back:
  // the player's head when the 1B has found a face (so the face is more than a few pixels), the door he
  // just released (when that camera has a clear line to it).
  let focus = null;
  function focusOn(f) { const now = performance.now(); focus = { ...f, from: now, until: now + f.ms }; }
  const _fp = new THREE.Vector3();
  function focusPoint(id) {
    if (!focus || !fig) return null;
    const c = CAMERAS[id];
    if (!c || c.level !== world.level) return null;
    if (focus.kind === 'face') {
      if (!(focus.force || (links && links.linked === id))) return null;
      fig.root.updateMatrixWorld(true);
      if (fig.head) fig.head.getWorldPosition(_fp); else _fp.copy(fig.root.position).setY(1.65);
      _fp.y -= 0.08;
      return _fp;
    }
    const d = DOORS[focus.door];
    if (!d || d.level !== c.level || !Array.isArray(d.at)) return null;
    const [dx, dz] = d.at, [cx, , cz] = c.position;
    const L = Math.hypot(cx - dx, cz - dz);
    if (L > 22 || L < 1) return null;
    const px = dx + ((cx - dx) / L) * 0.8, pz = dz + ((cz - dz) / L) * 0.8;   // just in front of the door
    if (focus.clear?.[id] === undefined) {
      let open = new Set();
      try { open = world.openSet ? world.openSet() : open; } catch { /* */ }
      const sx = cx + ((dx - cx) / L) * 0.45, sz = cz + ((dz - cz) / L) * 0.45;
      let clear = true;
      for (const b of collidersFor(c.level, open)) { if (b.tall && segmentHitsBox(sx, sz, px, pz, b)) { clear = false; break; } }
      (focus.clear ||= {})[id] = clear;
    }
    if (!focus.clear[id]) return null;
    return _fp.set(dx, Math.min(1.1, (d.height || 2.1) / 2), dz);
  }
  const focusWeight = (now) => {
    if (!focus) return 0;
    if (now >= focus.until) { focus = null; return 0; }
    const w = Math.min(1, (now - focus.from) / 800, (focus.until - now) / 800);
    return w * w * (3 - 2 * w);
  };

  const feedCam = new THREE.PerspectiveCamera(68, 16 / 9, 0.35, 70);
  const _d = new THREE.Vector3(), _t = new THREE.Vector3();
  function poseFeedCam(id, main = false) {
    const c = CAMERAS[id];
    if (!c) return false;
    const [x, y, z] = c.position, [lx, ly, lz] = c.lookAt;
    _d.set(lx - x, ly - y, lz - z).normalize();
    feedCam.position.set(x + _d.x * 0.32, y + _d.y * 0.32, z + _d.z * 0.32);   // clear of the housing
    _t.set(lx, ly, lz);
    let fov = 68;
    const w = main ? focusWeight(performance.now()) : 0;
    const fp = w > 0 ? focusPoint(id) : null;
    if (fp) {
      const dist = feedCam.position.distanceTo(fp);
      const zf = clamp((2 * Math.atan(focus.half / Math.max(0.5, dist)) * 180) / Math.PI, 7, 68);
      _t.lerp(fp, w);
      fov = 68 + (zf - 68) * w;
    }
    if (feedCam.fov !== fov) { feedCam.fov = fov; feedCam.updateProjectionMatrix(); }
    feedCam.lookAt(_t);
    feedCam.updateMatrixWorld();
    focusShown = !!fp;
    return true;
  }
  let focusShown = false;
  const isNight = (id) => (CAMERAS[id]?.look === 'night') || LEVELS[CAMERAS[id]?.level]?.look === 'night'
    || !!(world.levelDark && world.levelDark(CAMERAS[id]?.level));   // lighting cut -> IR
  function makeRT(w, h) {
    const rt = new THREE.WebGLRenderTarget(w, h, { depthBuffer: true, stencilBuffer: false, samples: 0, type: THREE.UnsignedByteType });
    // Allocated as plain RGBA8 (colorSpace unset at first bind), then flagged like an XR target with an
    // sRGB colour space: materials render with the same program variant as the screen (tone mapped,
    // sRGB encoded in the shader), so no shader compiles when the desk opens.
    rt.texture.generateMipmaps = false;
    rt.texture.minFilter = THREE.LinearFilter; rt.texture.magFilter = THREE.LinearFilter;
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(rt);
    renderer.setRenderTarget(prev);
    rt.texture.colorSpace = THREE.SRGBColorSpace;
    rt.isXRRenderTarget = true;
    return rt;
  }
  let mainRT = null, mainSize = '';
  function ensureMainRT() {
    const f = qp().deskFeed;
    const key = `${f.w}x${f.h}`;
    if (mainRT && key === mainSize) return mainRT;
    mainRT?.dispose();
    mainRT = makeRT(f.w, f.h); mainSize = key; mainAt = -1e9;
    return mainRT;
  }
  let tileSize = '';
  function ensureTileRT(t) {
    const f = qp().deskTiles;
    const key = `${f.w}x${f.h}`;
    if (key !== tileSize) { for (const x of tiles.values()) { x.rt?.dispose(); x.rt = null; x.done = false; } tileSize = key; }
    if (!t.rt) { t.rt = makeRT(f.w, f.h); t.at = -1e9; }
    return t.rt;
  }
  function renderFeed(id, rt, main = false) {
    if (!poseFeedCam(id, main)) return false;
    const lvl = CAMERAS[id]?.level;
    // a camera on another floor (the guard-on-CCTV beat): that level is shown for this one render, no player figure
    if (lvl && lvl !== world.level) return typeof world.withLevel === 'function' ? world.withLevel(lvl, () => drawFeed(id, rt, false)) : false;
    return drawFeed(id, rt, true);
  }
  function drawFeed(id, rt, withFig) {
    const fog = scene.fog;
    const night = isNight(id);
    const far0 = fog ? fog.far : 0;
    if (fog && night) fog.far = far0 * 2.4;           // IR sees further than the eye in the dark
    try { world.setFovVisible?.(false); } catch { /* */ }
    if (fig) fig.root.visible = withFig && !!player;
    const prev = renderer.getRenderTarget();
    try {
      renderer.setRenderTarget(rt);
      renderer.render(scene, feedCam);
    } finally {
      renderer.setRenderTarget(prev);
      if (fig) fig.root.visible = false;
      try { world.setFovVisible?.(true); } catch { /* */ }
      if (fog && night) fog.far = far0;
    }
    return true;
  }

  // the CCTV grade blit
  const blitMat = new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG, depthTest: false, depthWrite: false, toneMapped: false,
    uniforms: { tMap: { value: null }, uNight: { value: 0 }, uTime: { value: 0 }, uStatic: { value: 0 }, uGain: { value: 1 }, uFrozen: { value: 0 }, uRes: { value: new THREE.Vector2(320, 180) } },
  });
  const blitScene = new THREE.Scene();
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), blitMat);
  quad.frustumCulled = false;
  blitScene.add(quad);
  const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  // ------------------------------------------------------------------ main feed choice
  let mainCam = null, mainAt = -1e9, switchAt = -1e9, mainWhy = '';
  function pickMain(now) {
    const lvl = world.level;
    const ok = (c) => c && CAMERAS[c] && CAMERAS[c].level === lvl && CAMERAS[c].live !== false;
    if (lookCam && now < lookUntil && ok(lookCam)) return [lookCam, 'operator look'];
    // Dave watching a camera on another floor (beat row with look): held while it lasts
    if (lookCam && lookRemote && now < lookUntil && CAMERAS[lookCam] && CAMERAS[lookCam].live !== false) return [lookCam, `another floor · ${CAMERAS[lookCam].level}`];
    if (links && ok(links.linked)) return [links.linked, 'tracking you'];
    if (links && ok(links.lastSeen)) return [links.lastSeen, 'last saw you'];
    try { const p = player.position; const c = nearestLiveCamera(lvl, p.x, p.z); if (ok(c)) return [c, 'nearest']; } catch { /* */ }
    const any = (LEVELS[lvl]?.cameras || []).find((c) => c.live !== false);
    return [any ? any.id : null, ''];
  }

  // ------------------------------------------------------------------ window rects (cached)
  let rectsDirty = true, rectsAt = 0, rects = { main: null, tiles: new Map() };
  function measureRects(now) {
    if (!rectsDirty && now - rectsAt < 1000) return;
    rectsDirty = false; rectsAt = now;
    const C = renderer.domElement.getBoundingClientRect();
    const H = C.height;
    const rectOf = (w) => {
      if (!w || w.offsetParent === null) return null;
      const r = w.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return null;
      return { x: r.left - C.left, y: H - (r.bottom - C.top), w: r.width, h: r.height };
    };
    rects.main = rectOf(el.main);
    rects.tiles = new Map([...tiles].map(([id, t]) => [id, rectOf(t.el?.querySelector('.dv-win'))]));
  }
  // Sizes in JS (one rule, no CSS guesswork): the main feed as big as fits beside the tiles column and
  // a records column of at least ~27 vw; every window 16:9.
  function layoutSizes() {
    const W = window.innerWidth, H = window.innerHeight;
    const head = 34, pad = 8;
    const bot = clamp(Math.round(H * 0.27), 168, 236);
    const midH = H - head - bot - 3 * pad;
    const n = Math.max(4, tiles.size);
    const tileH = (midH - (n - 1) * 6) / n;
    const tileWinH = Math.max(30, tileH - 16);
    const tileW = Math.round(tileWinH * 16 / 9);
    const recMin = clamp(Math.round(W * 0.27), 290, 560);
    const mainW = Math.max(240, Math.min((midH - 26) * 16 / 9, W - recMin - tileW - 4 * pad));
    const S = ui.root.style;   // on #ui: the inset and the subtitles place themselves by these too
    S.setProperty('--dv-bot', `${bot}px`);
    S.setProperty('--dv-midh', `${Math.round(midH)}px`);
    S.setProperty('--dv-mainw', `${Math.round(mainW)}px`);
    S.setProperty('--dv-mainh', `${Math.round(mainW * 9 / 16)}px`);
    S.setProperty('--dv-tilew', `${tileW}px`);
    S.setProperty('--dv-tileh', `${Math.round(tileWinH)}px`);
    S.setProperty('--dv-recw', `${Math.round(W - mainW - tileW - 4 * pad)}px`);
    rectsDirty = true;
  }
  window.addEventListener('resize', () => { if (open) layoutSizes(); rectsDirty = true; });

  // ------------------------------------------------------------------ open / close
  let open = false;
  function setOpen(on) {
    on = !!on;
    if (on === open) return;
    open = on;
    root.classList.toggle('on', open);
    if (open) {
      ensureFigure();
      if (builtLevel !== world.level) buildLevel(world.level);
      layoutSizes();
      mainAt = -1e9;
      for (const t of tiles.values()) if (!t.frozen) t.at = -1e9;
      const R = root.getBoundingClientRect();
      cursorTo(R.width * 0.62, R.height * 0.9, false);
      el.cursor.classList.add('idle');
    } else {
      queue.length = 0;
    }
  }
  function mount(deskEl) { if (deskEl && deskEl.parentNode !== el.recslot) el.recslot.appendChild(deskEl); }

  // ------------------------------------------------------------------ per frame
  let lastTick = 0, lastClock = '';
  function update(dt = 0.016, nowMs = performance.now()) {
    if (!open) {
      // a note crop (webcam-derived) held while the desk is closed is still let go after ~4 s
      if (paperTex && performance.now() > paperUntil) {
        if (paperTex !== blankTex) paperTex.dispose();
        paperTex = null; paperKind = null;
        try { fig?.holdPaper?.(null); } catch { /* */ }
      }
      return;
    }
    const now = performance.now();   // wall clock for holds and animations (render() schedules on the frame clock)
    if (builtLevel !== world.level) buildLevel(world.level);
    runQueue(now);
    tickPaper(now);
    poseFigure(dt);
    if (now - lastTick > 200) {
      lastTick = now;
      syncPanel(now);
      for (const [k, n] of Object.entries(el.nodes)) if (n.classList.contains('lit') && now - (nodeAt[k] || 0) > 4000) n.classList.remove('lit');
    }
    let clock = '';
    try { clock = director?.clock?.() || ui.clockText?.() || ''; } catch { clock = ''; }
    if (clock !== lastClock) { lastClock = clock; el.clock.textContent = clock; el.mainClock.textContent = clock; }
    const [c, why] = pickMain(now);
    if (c !== mainCam) {
      const had = mainCam !== null;
      mainCam = c; mainAt = -1e9;
      el.mainCam.textContent = c ? `CAM ${camNum(c)}` : 'NO CAMERA';
      el.where.textContent = c ? (WHERE[c] || '') : '';
      if (had) {
        switchAt = now;
        el.main.classList.remove('switched'); void el.main.offsetWidth; el.main.classList.add('switched');
      }
      for (const [id, t] of tiles) t.el?.classList.toggle('main', id === c);
    }
    const whyShown = focusShown && focus ? (focus.kind === 'face' ? 'zoom · face found by the 1B' : `zoom · ${focus.door}`) : why;
    if (whyShown !== mainWhy) { mainWhy = whyShown; el.mainWhy.textContent = whyShown; }
    const q = qp();
    const fi = `${q.deskFeed.w}×${q.deskFeed.h} · ${q.deskFeed.fps} fps · ${String(q.tier).toUpperCase()}`;
    if (el.feedinfo.textContent !== fi) el.feedinfo.textContent = fi;
  }

  function render(nowMs = performance.now()) {
    const now = Number.isFinite(nowMs) ? nowMs : performance.now();
    measureRects(now);
    // 1. at most one scene render per frame: the main feed when due, else one tile (round-robin)
    const q = qp();
    let did = false;
    if (mainCam) {
      ensureMainRT();
      const fps = Math.max(0.5, q.deskFeed.fps) * (focus ? 2 : 1);   // the pan runs smoother than the stills
      if (now - mainAt >= 1000 / fps) { if (renderFeed(mainCam, mainRT, true)) { mainAt = now; did = true; } }
    }
    if (!did) {
      const live = [...tiles].filter(([id, t]) => id !== mainCam && !t.frozen && rects.tiles.get(id));
      const frozen = [...tiles].filter(([id, t]) => t.frozen && !t.done && rects.tiles.get(id));
      if (frozen.length) {
        const [id, t] = frozen[0];
        if (renderFeed(id, ensureTileRT(t))) { t.done = true; t.at = now; }
      } else if (live.length) {
        const perSec = q.tier === 'low' ? Math.max(0.5, q.deskTiles.fps) : Math.max(0.5, q.deskTiles.fps) * live.length;
        const gap = 1000 / perSec;
        const oldest = live.reduce((a, b) => (b[1].at < a[1].at ? b : a));
        // a tile never drawn since the desk opened is drawn at once (one per frame), then the rate applies
        if (oldest[1].at === -1e9 || now - lastTileAt >= gap) {
          ensureTileRT(oldest[1]);
          if (renderFeed(oldest[0], oldest[1].rt)) { oldest[1].at = now; lastTileAt = now; }
        }
      }
    }
    // 2. composite: clear to the desk colour, then each window through the grade
    const r = renderer;
    const size = r.getSize(_size);
    r.getClearColor(_clear); const alpha0 = r.getClearAlpha(); const auto0 = r.autoClear;
    r.setRenderTarget(null);
    r.setScissorTest(false);
    r.setViewport(0, 0, size.x, size.y);
    r.setClearColor(0x090b0a, 1);
    r.clear(true, true, false);
    r.autoClear = false;
    r.setScissorTest(true);
    const t = now / 1000;
    const blit = (rect, rt, { night = false, stat = 0, frozen = false, w = 320, h = 180 } = {}) => {
      if (!rect || !rt) return;
      r.setViewport(rect.x, rect.y, rect.w, rect.h);
      r.setScissor(rect.x, rect.y, rect.w, rect.h);
      const U = blitMat.uniforms;
      U.tMap.value = rt.texture; U.uNight.value = night ? 1 : 0; U.uTime.value = frozen ? 3.7 : t;
      U.uStatic.value = stat; U.uGain.value = (night ? 2.6 : 1.15) * (frozen ? 1.6 : 1); U.uFrozen.value = frozen ? 1 : 0;
      U.uRes.value.set(w, h);
      r.render(blitScene, orthoCam);
    };
    try {
      if (mainCam && mainAt > -1e9) {
        const stat = clamp(1 - (performance.now() - switchAt) / 320, 0, 1);
        blit(rects.main, mainRT, { night: isNight(mainCam), stat, w: q.deskFeed.w, h: q.deskFeed.h });
      }
      for (const [id, tl] of tiles) {
        const rect = rects.tiles.get(id);
        if (!rect) continue;
        if (id === mainCam && mainAt > -1e9) blit(rect, mainRT, { night: isNight(id), w: q.deskTiles.w, h: q.deskTiles.h });
        else if (tl.rt && tl.at > -1e9) blit(rect, tl.rt, { night: isNight(id), frozen: tl.frozen, w: q.deskTiles.w, h: q.deskTiles.h });
        else if (mainRT) blit(rect, mainRT, { night: isNight(id), stat: 1, w: q.deskTiles.w, h: q.deskTiles.h });   // not drawn yet: static
      }
    } finally {
      r.setScissorTest(false);
      r.setViewport(0, 0, size.x, size.y);
      r.autoClear = auto0;
      r.setClearColor(_clear, alpha0);
    }
  }
  let lastTileAt = -1e9;
  const _size = new THREE.Vector2();
  const _clear = new THREE.Color();

  // the blit program and the figure: compiled now, not on the first open
  try { renderer.compile(blitScene, orthoCam); } catch { /* */ }
  ensureFigure();

  // ------------------------------------------------------------------ demo (screenshots / video)
  // Opens the desk with the player in CAM4's view near the bike store and plays a scripted exchange:
  // the note (a drawn paper, never a webcam image), OCR, JEV, 1B, open D-204, reset 7, call the lift,
  // look CAM1. Resolves when the script is done.
  async function debugDemo({ door = 'D-204', at = [14.5, 5.8], cam = 'CAM4', note = 'OPEN 204', speed = 1 } = {}) {
    const wait = (ms) => new Promise((res) => setTimeout(res, ms / speed));
    if (world.level !== 'B2') world.setLevel('B2');
    const c = CAMERAS[cam];
    try { player.teleport([at[0], 0, at[1]], yawTowards(at[0], at[1], c.position[0], c.position[2])); } catch (e) { console.warn('[desk] demo teleport', e); }
    lookCam = cam; lookUntil = performance.now() + 2600 / speed;
    if (!ui.console.open) ui.console.open = true;
    else setOpen(true);
    ui.console.status({ agent: 'online', ocr: true, jev: true, v47: true, webcam: 'on' });
    const paper = document.createElement('canvas'); paper.width = 320; paper.height = 220;
    const g = paper.getContext('2d');
    g.fillStyle = '#efede4'; g.fillRect(0, 0, 320, 220);
    g.fillStyle = '#1b1b1f'; g.font = 'bold 64px "Comic Sans MS", "Marker Felt", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(note.split(' ')[0] || '', 160, 78); g.fillText(note.split(' ').slice(1).join(' '), 160, 150);
    const img = paper.toDataURL('image/jpeg', 0.8);   // a drawn note, in memory only
    const R = (o) => ui.console.row(o);
    R({ src: 'GAME', step: 'note', text: `"${note}" jev 0.91`, image: img, meta: { kind: 'note', text: note } });
    R({ src: 'OCR', step: 'read', text: note, ms: 412 });
    await wait(150);
    R({ src: 'JEV', step: 'judge', text: 'readable 0.91', ms: 96 });
    R({ src: 'V4.7', step: 'turn', text: `open ${door}`, ms: 830 });
    R({ src: 'CODE', step: 'turn', text: `note by 1B -> open_door ${door}`, badge: '1B', meta: { kind: 'turn', by: '1B', turn: 'note', menu: [], actions: [`open_door ${door}`], use: { by: '1B' } } });
    R({ src: 'CODE', step: 'open', text: `${door} -> released`, meta: { kind: 'effect', type: 'open_door', target: door } });
    await wait(PRESS_MS + 60);
    try { world.openDoor(door); } catch (e) { console.warn('[desk] demo openDoor', e); }
    await wait(500);
    ui.subtitle?.({ speaker: 'DAVE', text: `${door}, the bike store. Released. Go on in.` });
    await wait(2700);
    ui.clearSubtitle?.();
    R({ src: 'CODE', step: 'reset', text: 'circuit 7 -> reset', meta: { kind: 'effect', type: 'reset_circuit', circuit: 7 } });
    await wait(PRESS_MS + 100);
    demo.circuits.add(7); demo.liftPower = true;
    try { world.setLiftPower?.(true); } catch { /* */ }
    await wait(2200);
    R({ src: 'CODE', step: 'lift', text: 'lift called', meta: { kind: 'effect', type: 'call_lift' } });
    await wait(PRESS_MS + 100);
    demo.liftCalled = true;
    await wait(2200);
    R({ src: 'CAM', step: 'look', text: 'CAM1', meta: { kind: 'effect', type: 'camera_look', target: 'CAM1' } });
    await wait(1200);
  }

  const view = {
    get open() { return open; },
    get ownsFrame() { return open && !!mainCam; },
    get mainCamera() { return mainCam; },
    setOpen, mount, update, render, debugDemo,
    /** Screenshots: zoom the main feed on the figure's head now (as after a new face). */
    debugZoom(ms = 6500, cam = null) { if (cam) { lookCam = cam; lookUntil = performance.now() + ms; } focusOn({ kind: 'face', half: 0.42, ms, force: true }); },
    get figure() { return fig; },
    get root() { return root; },
    stats() { return { main: mainCam, tiles: [...tiles.keys()], feed: mainSize, tile: tileSize, queue: queue.length }; },
    dispose() {
      unsubRow(); unsubFace();
      mainRT?.dispose(); for (const t of tiles.values()) t.rt?.dispose();
      blitMat.dispose(); quad.geometry.dispose();
      if (fig) scene.remove(fig.root);
      root.remove();
    },
  };
  ui.console.attachView?.(view);
  return view;
}
