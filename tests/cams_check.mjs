// Headless check of the camera lights (run from ~/browser-tools, where puppeteer-core is installed; game server on :9033).
import puppeteer from "puppeteer-core";
const b = await puppeteer.launch({ executablePath: process.env.HOME + "/browser-tools/chrome/chrome-headless-shell/linux-158.0.8127.107/chrome-headless-shell-linux64/chrome-headless-shell", args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
const p = await b.newPage(); await p.setViewport({ width: 960, height: 540 }); const errs = [];
p.on("pageerror", (e) => errs.push("pageerror " + e.message));
await p.goto("http://127.0.0.1:9033/?start=FREE", { waitUntil: "load", timeout: 60000 });
await p.waitForFunction(() => window.__game && window.__game.ready, { timeout: 150000 });
await p.mouse.click(480, 270);
await p.waitForFunction(() => window.__game.director.state === "FREE", { timeout: 60000 }).catch(() => {});
for (const [x, z, look] of [[-18.4, -1.4, "CAM2"], [-11, -7.6, "CAM1"]]) {
  await p.evaluate((x, z, look) => { const g = window.__game, c = g.layout.CAMERAS[look]; g.player.teleport({ x, y: 0, z }, g.layout.yawTowards(x, z, c.position[0], c.position[2])); }, x, z, look);
  await new Promise((r) => setTimeout(r, 4000));
  const st = await p.evaluate(() => ({ state: window.__game.director.state, linked: window.__game.links.linked, cams: window.__game.world.camStates().filter((c) => c.level === "B2") }));
  console.log("at", x, z, "facing", look, "state", st.state, "linked", st.linked);
  for (const c of st.cams) console.log("   ", c.id, "seeing", c.seeing, "near", c.near, "talking", c.talking, "led", c.led, "x", c.ledScale, "halo", c.halo);
  await p.screenshot({ path: "/tmp/cams_" + look + ".png" });
}
console.log("errors:", errs.length, errs.slice(0, 3).join(" | "));
await b.close();
