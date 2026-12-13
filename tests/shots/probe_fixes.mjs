// Quick checks: ?judge=1 starts with the game view (desk closed), the face
// toggle Off drops every webcam-derived look, CAM8 label. Run: SCRIPT=tests/shots/probe_fixes.mjs bash tests/shots/run.sh
import puppeteer from 'puppeteer-core';
const URL0 = process.env.URL || 'http://127.0.0.1:8791/';
const CHROME = process.env.CHROME || process.env.HOME + '/browser-tools/chrome/chrome-headless-shell/linux-158.0.8127.107/chrome-headless-shell-linux64/chrome-headless-shell';
const b = await puppeteer.launch({ executablePath: CHROME, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'], protocolTimeout: 300000 });
const p = await b.newPage();
await p.setViewport({ width: 960, height: 540 });
const errs = [];
p.on('pageerror', (e) => errs.push(e.message));
await p.goto(URL0 + '?judge=1&nowebcam=1&q=low', { waitUntil: 'load', timeout: 120000 });
await p.waitForFunction(() => window.__game && window.__game.ready && window.__game.deskView, { timeout: 240000, polling: 500 });
await new Promise((r) => setTimeout(r, 1500));
const r = await p.evaluate(() => {
  const g = window.__game, out = {};
  out.judgeDeskOwnsFrame = g.deskView.ownsFrame;
  out.consoleOpen = g.ui.console.open;
  g.ui.console.open = true; out.afterOpen = g.deskView.ownsFrame || 'no main cam (title)'; g.ui.console.open = false;
  g.faces.debugFace(); const before = g.faces.current.appearance.source;
  g.faces.enabled = false; const a = g.faces.current;
  out.face = { before, offSource: a.appearance.source, offCanvas: a.canvas, top: a.appearance.top.toString(16), glasses: a.appearance.glasses };
  g.faces.enabled = true;
  out.cam8 = document.querySelector('.dv-tile.frozen')?.textContent || '(tiles built on open)';
  out.stored = localStorage.getItem('writeout.quality');
  return out;
});
console.log(JSON.stringify(r), 'errors', errs.length, errs.slice(0, 3));
await b.close();
