// SPDX-License-Identifier: AGPL-3.0-or-later
// M4 two-browser layout test: the PCB layout tools under collaboration, driven like a user (mouse
// and keyboard) in two headless Chromium contexts, "Alice" and "Bob", against the document server.
// Runs in the Playwright image on the build host; nothing opens on any screen. After every step
// the boards of Alice, Bob and the server must be byte-identical (KiCad's formatter).
//
// Routing (KiCad's router in the core, app/src/collab/route.ts):
//   - Alice routes an unrouted connection pad to pad with the route tool (X, clicks, pointer moves);
//     Bob sees the route in progress (presence) and then the tracks
//   - a route with a via (V) that changes layer, finished with a double click
//   - a route in shove mode; a route abandoned with Escape (no change)
//   - Bob moves a footprint while Alice routes (his op waits until her route is committed)
//   - Alice changes the project file (a net class, track width and via presets): Bob's open page
//     offers the new presets and routes that net at the class's width with no reload; Alice's undo
//     takes his toolbar back (issue #1)
//   - Alice drags a track with the router (drag 45°) in the select tool; on her screen the track
//     stays drawn: selected, then where the router has it during the drag, and after the drop
//   - Alice undoes the drag and a route (per-user undo)
// Zones (app/src/collab/zone.ts):
//   - Alice draws a GND zone on B.Cu with the zone tool (Z); Bob sees the outline being drawn
//   - Alice drags a zone corner; changes the clearance in the zone panel
//   - Bob fills all zones as a server job; Alice fills all zones locally (B)
// Footprints from KiCad's libraries (app/src/collab/footprints.ts; needs --fplib):
//   - Alice adds a footprint from the chooser (A, search, preview, Place, R rotates, click)
//   - Alice updates a board footprint from its library (properties panel)
// Basics:
//   - grid: a 0.5 mm grid, a footprint dragged with the mouse lands on it
//   - while a footprint with unrouted pads is dragged, its ratsnest follows it and its nets are
//     highlighted; after the drop both are back to normal
//   - R and F while a footprint is dragged turn and flip it in the drag (pcbnew's move): its ratsnest
//     keeps ending on its pads, and the drop is one change that one Ctrl+Z undoes
//   - R rotates, F flips the selected footprint; a box drag selects; Ctrl+C / Ctrl+V pastes a copy at
//     the pointer (it follows the pointer until a click; Esc takes it away); a track's width set in the
//     track panel; Ctrl+Z undoes the paste
// Then downloads the board for KiCad 10.0 (download.kicad_pcb) for scripts/compare/v10-check.sh.
//
//   node layout.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --board <pcb>
//                   --out <dir> [--renderer cairo|webgpu]
import { spawn } from "node:child_process";
import { mkdir, writeFile, copyFile } from "node:fs/promises";
import { join, basename } from "node:path";
import { createRequire } from "node:module";

import { drawnOver, setViewLayer, shown, stageShot, stageShotWithout } from "./stage-pixels.mjs";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { passed } from "./step-passed.mjs";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const board = opt("board");
const renderer = opt("renderer", "cairo");
const port = Number(opt("port", "8766"));
await mkdir(out, { recursive: true });

const docDir = join(out, "doc");
await mkdir(docDir, { recursive: true });
const stem = basename(board, ".kicad_pcb");
await copyFile(board, join(docDir, `${stem}.kicad_pcb`));
await copyFile(board.replace(/\.kicad_pcb$/, ".kicad_pro"), join(docDir, `${stem}.kicad_pro`)).catch(() => {});

const server = spawn(
  process.execPath,
  [opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port),
    ...(opt("fplib") ? ["--fplib", opt("fplib")] : []),
    "--journal", join(out, "journal"), "--doc", `demo=${join(docDir, `${stem}.kicad_pcb`)}`],
  { stdio: ["ignore", "pipe", "pipe"] },
);
const serverLog = [];
server.stdout.on("data", (d) => serverLog.push(String(d)));
server.stderr.on("data", (d) => serverLog.push(String(d)));
await new Promise((resolve, reject) => {
  const check = setInterval(() => {
    if (serverLog.join("").includes("listening on")) {
      clearInterval(check);
      resolve();
    }
  }, 50);
  server.on("exit", (code) => reject(new Error(`server exited ${code}: ${serverLog.join("")}`)));
  setTimeout(() => reject(new Error(`server did not start: ${serverLog.join("")}`)), 60000);
});
const base = `http://127.0.0.1:${port}`;

const result = { board: stem, renderer, steps: [], timings: {} };
// WebGPU in headless Chromium: SwiftShader (webgpu-flags.mjs)
const browser = await chromium.launch({ headless: true, args: renderer === "webgpu" ? WEBGPU_FLAGS : [] });
result.browser = `chromium ${browser.version()}`;

async function openClient(name) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const logs = [];
  page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  await page.goto(`${base}/?doc=demo&name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab, null, { timeout: 120000 });
  const drawnWith = await page.evaluate(() => window.sharedcopper.rendererInfo());
  if (drawnWith?.renderer !== renderer) throw new Error(`${name}: asked for ${renderer}, drawn with ${JSON.stringify(drawnWith)}`);
  return { name, page, logs };
}

const A = await openClient("Alice");
const B = await openClient("Bob");

const ev = (c, fn, arg) => c.page.evaluate(fn, arg);
const settle = async () => {
  for (const c of [A, B]) await ev(c, () => window.sharedcopper.collab.session.settled());
  const seq = (await ev(A, () => window.sharedcopper.collab.serverHash())).seq;
  for (const c of [A, B])
    await c.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq >= s, seq, { timeout: 20000 });
  for (const c of [A, B]) await ev(c, () => window.sharedcopper.collab.session.settled());
};
async function converged(label) {
  await settle();
  const a = await ev(A, () => window.sharedcopper.collab.boardHash());
  const b = await ev(B, () => window.sharedcopper.collab.boardHash());
  const s = await ev(A, () => window.sharedcopper.collab.serverHash());
  return { label, converged: a === b && b === s.hash, seq: s.seq, hash: s.hash.slice(0, 16), alice: a.slice(0, 16), bob: b.slice(0, 16) };
}
/** A board's text with every fp_rect's corners in one order (as app/test/project-sync.mjs). */
function normalizeRects(text) {
  const lines = text.split("\n");
  for (let i = 0; i + 2 < lines.length; i++) {
    if (!lines[i].includes("(fp_rect")) continue;
    const s = /^(\s*)\(start (\S+) (\S+)\)/.exec(lines[i + 1]);
    const e = /^(\s*)\(end (\S+) (\S+)\)/.exec(lines[i + 2]);
    if (!s || !e) continue;
    const [x0, y0, x1, y1] = [s[2], s[3], e[2], e[3]].map(Number);
    lines[i + 1] = `${s[1]}(start ${Math.min(x0, x1)} ${Math.min(y0, y1)})`;
    lines[i + 2] = `${e[1]}(end ${Math.max(x0, x1)} ${Math.max(y0, y1)})`;
  }
  return lines.join("\n");
}
/**
 * converged(), where a moved footprint that is rotated or flipped may differ only in its rectangles'
 * corner order: the page that moved it keeps the library's order, the others get them swapped from the
 * op (same geometry; ISSUES.md "Protobuf round trip"). That counts as converged (rectOrderOnly).
 */
async function convergedRects(label) {
  const c = await converged(label);
  if (c.converged) return c;
  const [a, b, s] = await Promise.all([
    ev(A, () => window.sharedcopper.collab.boardText()),
    ev(B, () => window.sharedcopper.collab.boardText()),
    ev(A, async () => new TextDecoder().decode((await window.sharedcopper.collab.session.serverSave()).data)),
  ]);
  const want = normalizeRects(s);
  const rectOrderOnly = normalizeRects(a) === want && normalizeRects(b) === want;
  return { ...c, converged: rectOrderOnly, rectOrderOnly };
}
const shot = (c, name) => c.page.screenshot({ path: join(out, `${name}-${c.name}.png`) });
const step = (s) => {
  const ok = passed(s);
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${s.note ? ` (${s.note})` : ""}${ok ? "" : " " + JSON.stringify(s).slice(0, 600)}`);
};
async function waitIn(c, fn, arg, timeout = 15000) {
  const t = Date.now();
  while (!(await c.page.evaluate(fn, arg))) {
    if (Date.now() - t > timeout) throw new Error(`timed out in ${c.name} waiting for ${String(fn).slice(0, 120)}`);
    await new Promise((r) => setTimeout(r, 2));
  }
  return Date.now() - t;
}
const toClient = (c, x, y) => ev(c, ([x, y]) => window.sharedcopper.collab.toClient(x, y), [x, y]);
const count = (c, cls) => ev(c, (k) => window.sharedcopper.collab.list(k).then((l) => l.length), cls);
const ratsnest = (c) => ev(c, () => window.sharedcopper.collab.ratsnest());
const routing = (c) => ev(c, () => window.sharedcopper.collab.route.routing);
const peerRoute = (c) => ev(c, () => [...window.sharedcopper.collab.session.peers.values()].map((p) => p.presence.route).find(Boolean) ?? null);

/** The zone panel's layer chips: exactly these layer ids on (a click on each one to change). */
async function setZoneLayers(c, ids) {
  for (const id of ids) {
    if ((await c.page.getAttribute(`#zone-layers [data-layer="${id}"]`, "aria-checked")) !== "true") await c.page.click(`#zone-layers [data-layer="${id}"]`);
  }
  for (const el of await c.page.$$('#zone-layers [aria-checked="true"]')) {
    if (!ids.includes(Number(await el.getAttribute("data-layer")))) await el.click();
  }
}

/** Zoom Alice's and Bob's views onto a region (world nm) so pads are big enough to click. */
async function zoomTo(c, x, y, mmAcross) {
  await ev(c, async ([x, y, w]) => {
    const st = document.getElementById("stage").getBoundingClientRect();
    const nmPerPx = (w * 1e6) / st.width;
    await window.sharedcopper.collab.view.setViewport(x - (st.width / 2) * nmPerPx, y - (st.height / 2) * nmPerPx, nmPerPx);
  }, [x, y, mmAcross]);
  await c.page.waitForTimeout(150);
}

/** Route edge e with the mouse: click its start, move along, then click its end (or double click). */
async function routeWithMouse(c, e, { via = false, finishWithDoubleClick = false, steps = 10, name } = {}) {
  const from = await toClient(c, e.a[0], e.a[1]);
  const to = await toClient(c, e.b[0], e.b[1]);
  await c.page.mouse.move(from.x, from.y);
  await c.page.mouse.click(from.x, from.y);
  await waitIn(c, () => window.sharedcopper.collab.route.routing, null, 5000).catch(() => {});
  const started = await routing(c);
  let presence = null;
  for (let i = 1; i <= steps; i++) {
    await c.page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
    await c.page.waitForTimeout(16);
    if (via && i === Math.floor(steps / 2)) {
      await c.page.keyboard.press("v");
      await waitIn(c, () => window.sharedcopper.collab.route.state?.placingVia, null, 5000).catch(() => {});
      const m = await c.page.evaluate(() => window.sharedcopper.collab.route.state?.placingVia);
      await c.page.mouse.click(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
      result[`${name}-viaPlacing`] = m;
    }
    if (i === steps - 2) {
      await c.page.waitForTimeout(120);
      result[`${name}-width`] = await c.page.evaluate(() => window.sharedcopper.collab.route.state?.width);
      await shot(c, `${name}-routing`);
      const other = c === A ? B : A;
      await other.page.waitForTimeout(80);
      presence = await peerRoute(other);
      await shot(other, `${name}-routing`);
    }
  }
  await c.page.waitForTimeout(60);
  const t = Date.now();
  if (finishWithDoubleClick) await c.page.mouse.dblclick(to.x, to.y);
  else await c.page.mouse.click(to.x, to.y);
  await waitIn(c, () => !window.sharedcopper.collab.route.routing, null, 8000).catch(() => {});
  if (await routing(c)) await c.page.keyboard.press("End");
  await waitIn(c, () => !window.sharedcopper.collab.route.routing, null, 8000);
  return { started, presenceTracks: presence?.tracks?.length ?? 0, presenceNet: presence?.net, clickAt: t };
}

try {
  // ---- choose connections to route: pad to pad, short, on the front copper, distinct nets
  const edges = (await ratsnest(A))
    .filter((e) => e.aType === "PAD" && e.bType === "PAD" && e.length > 1_200_000 && e.length < 8_000_000)
    .sort((p, q) => p.length - q.length);
  if (edges.length < 4) throw new Error(`need 4 pad-to-pad connections, have ${edges.length}`);
  const unroutedStart = (await ratsnest(A)).length;
  result.unroutedStart = unroutedStart;
  const used = new Set();
  const pick = () => {
    const e = edges.find((x) => !used.has(x.aTop) && !used.has(x.bTop));
    used.add(e.aTop);
    used.add(e.bTop);
    return e;
  };
  await shot(A, "r0-start");

  // ---- R1: Alice routes a connection with the mouse; Bob sees it in progress, then the tracks
  {
    const e = pick();
    for (const c of [A, B]) await zoomTo(c, (e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, Math.max(6, (e.length / 1e6) * 3));
    await A.page.keyboard.press("x");
    const tracksBefore = await count(B, "PCB_TRACK");
    const r = await routeWithMouse(A, e, { name: "r1" });
    const seenMs = await waitIn(B, (n) => window.sharedcopper.collab.list("PCB_TRACK").then((l) => l.length > n), tracksBefore);
    const pair = (x) => [x.aItem, x.bItem].sort().join();
    const stillUnrouted = (await ratsnest(B)).some((x) => pair(x) === pair(e));
    await shot(A, "r1-done");
    await shot(B, "r1-done");
    step({ name: "R1 Alice routes a connection with the mouse; Bob saw it in progress and then got the tracks",
      ok: r.started && r.presenceTracks > 0 && !stillUnrouted, net: e.netName, presenceNet: r.presenceNet,
      presenceTracks: r.presenceTracks, clickToBobMs: Date.now() - r.clickAt - 0, waitMs: seenMs, stillUnrouted,
      ...(await converged("R1")) });
  }

  // ---- R2: a route with a via (V), finished with a double click
  {
    const e = pick();
    for (const c of [A, B]) await zoomTo(c, (e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, Math.max(6, (e.length / 1e6) * 3));
    const viasBefore = await count(B, "PCB_VIA");
    const r = await routeWithMouse(A, e, { name: "r2", via: true, finishWithDoubleClick: true });
    await waitIn(B, (n) => window.sharedcopper.collab.list("PCB_VIA").then((l) => l.length > n), viasBefore);
    await shot(A, "r2-done");
    step({ name: "R2 a route with a via (V), finished with a double click", ok: r.started && result["r2-viaPlacing"] === true,
      net: e.netName, vias: (await count(B, "PCB_VIA")) - viasBefore, ...(await converged("R2")) });
  }

  // ---- R3: shove mode, chosen in the panel
  {
    const e = pick();
    for (const c of [A, B]) await zoomTo(c, (e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, Math.max(6, (e.length / 1e6) * 3));
    await A.page.selectOption("#route-mode", "shove");
    await waitIn(A, () => window.sharedcopper.collab.route.state?.mode === "shove", null, 5000).catch(() => {});
    const mode = await ev(A, () => window.sharedcopper.collab.route.state?.mode);
    const n0 = await count(B, "PCB_TRACK");
    const r = await routeWithMouse(A, e, { name: "r3" });
    await waitIn(B, (n) => window.sharedcopper.collab.list("PCB_TRACK").then((l) => l.length !== n), n0);
    step({ name: "R3 a route in shove mode", ok: r.started && mode === "shove", mode, ...(await converged("R3")) });
    await A.page.selectOption("#route-mode", "walkaround");
  }

  // ---- R4: Escape abandons a route: nothing changes
  {
    const e = pick();
    for (const c of [A, B]) await zoomTo(c, (e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, Math.max(6, (e.length / 1e6) * 3));
    const before = await converged("before R4");
    const from = await toClient(A, e.a[0], e.a[1]);
    const to = await toClient(A, e.b[0], e.b[1]);
    await A.page.mouse.move(from.x, from.y);
    await A.page.mouse.click(from.x, from.y);
    await A.page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
    await A.page.keyboard.press("/");
    await waitIn(A, () => window.sharedcopper.collab.route.routing, null, 5000).catch(() => {});
    const started = await routing(A);
    await A.page.keyboard.press("Escape");
    await waitIn(A, () => !window.sharedcopper.collab.route.routing, null, 5000);
    const tool = await ev(A, () => document.getElementById("tool-route").getAttribute("aria-pressed"));
    const after = await converged("R4");
    step({ name: "R4 Escape abandons a route (no change), the route tool stays", ok: started && tool === "true" && after.hash === before.hash,
      started, tool, ...after });
  }

  // ---- R5: Bob moves a footprint while Alice routes; his edit waits for her commit, both land
  {
    const e = pick();
    for (const c of [A, B]) await zoomTo(c, (e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, Math.max(6, (e.length / 1e6) * 3));
    const fps = await ev(B, () => window.sharedcopper.collab.list("FOOTPRINT"));
    const other = fps.filter((f) => !f.locked && f.kiid !== e.aTop && f.kiid !== e.bTop).sort((p, q) => p.y - q.y)[0];
    const from = await toClient(A, e.a[0], e.a[1]);
    const to = await toClient(A, e.b[0], e.b[1]);
    await A.page.mouse.move(from.x, from.y);
    await A.page.mouse.click(from.x, from.y);
    await waitIn(A, () => window.sharedcopper.collab.route.routing, null, 5000).catch(() => {});
    const startedR5 = await routing(A);
    const startMessage = await ev(A, () => ({
      route: document.getElementById("route-status").textContent,
      status: document.getElementById("status").textContent,
      tool: document.getElementById("tool-route").getAttribute("aria-pressed"),
      log: window.sharedcopper.collab.session.log.slice(-3),
      timings: window.sharedcopper.collab.route.timings.slice(-3),
    }));
    await A.page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 5 });
    const moved = await ev(B, ([k]) => window.sharedcopper.collab.moveBy([k], 1_000_000, 0), [other.kiid]);
    await A.page.waitForTimeout(300);
    const heldAtAlice = await ev(A, (k) => window.sharedcopper.collab.info(k).then((i) => i.x), other.kiid);
    await A.page.mouse.move(to.x, to.y, { steps: 5 });
    await A.page.mouse.click(to.x, to.y);
    await waitIn(A, () => !window.sharedcopper.collab.route.routing, null, 8000).catch(() => {});
    if (await routing(A)) await A.page.keyboard.press("End");
    await waitIn(A, () => !window.sharedcopper.collab.route.routing, null, 8000);
    const c = await converged("R5");
    const final = await ev(A, (k) => window.sharedcopper.collab.info(k).then((i) => i.x), other.kiid);
    step({ name: "R5 Bob moves a footprint while Alice routes: held during her route, then both land",
      ok: startedR5 && moved.ok && heldAtAlice === other.x && final === other.x + 1_000_000, startedR5, startMessage,
      heldAtAlice, final, start: other.x, ...c });
  }

  // ---- RP: Alice changes the project file (issue #1): a net class for one net, track width and via
  // presets. Bob's page, open all along, offers the new presets in its toolbar and routes that net at
  // the class's width at once, with no reload; his chosen preset stays where the new list has it.
  {
    const e = edges.find((x) => !used.has(x.aTop) && !used.has(x.bTop) && x.aLayer === x.bLayer && x.netName && !/[*?[\]]/.test(x.netName));
    if (!e) throw new Error("RP: no unrouted connection left on a net a pattern can name");
    used.add(e.aTop);
    used.add(e.bTop);
    const mm = (v) => Math.round(v * 1e6);
    const options = (c, id) => ev(c, (id) => [...document.getElementById(id).options].map((o) => o.textContent), id);
    const widthsBefore = await options(B, "route-width");
    const { state } = await ev(A, () => window.sharedcopper.collab.client.request("sharedcopper.collab.v1.StateOf", { kiid: "project-file" }));
    const pro = JSON.parse(Buffer.from(state, "base64").toString("utf8"));
    const base = pro.net_settings.classes.find((c) => c.name === "Default");
    const cls = { ...base, name: "Power_R6", priority: 0, track_width: 0.25, clearance: 0.12, via_diameter: 0.9, via_drill: 0.45 };
    pro.net_settings.classes.push(cls);
    pro.net_settings.netclass_patterns = [...(pro.net_settings.netclass_patterns ?? []), { netclass: cls.name, pattern: e.netName }];
    pro.board.design_settings.track_widths = [0.0, 0.35, 0.6];
    pro.board.design_settings.via_dimensions = [{ diameter: 0.0, drill: 0.0 }, { diameter: 1.0, drill: 0.5 }];
    const op = { kind: "modify", kiid: "project-file", state: Buffer.from(JSON.stringify(pro, null, 2)).toString("base64") };
    const sent = await ev(A, (op) => {
      const api = window.sharedcopper.collab;
      return api.session.edit(() => api.client.request("sharedcopper.collab.v1.Apply", { ops: [op], capture: true }));
    }, op);
    const toolbarMs = await waitIn(B, () => document.getElementById("route-width").options.length === 3, null, 15000).catch(() => -1);
    const widthsAfter = await options(B, "route-width");
    const viasAfter = await options(B, "route-via");

    // Bob routes the net with the mouse, the net class's width chosen
    for (const c of [A, B]) await zoomTo(c, (e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, Math.max(6, (e.length / 1e6) * 3));
    await B.page.keyboard.press("x");
    await B.page.selectOption("#route-width", "0");
    const before = new Set((await ev(B, () => window.sharedcopper.collab.list("PCB_TRACK"))).map((t) => t.kiid));
    const r = await routeWithMouse(B, e, { name: "rp" });
    const added = (await ev(B, () => window.sharedcopper.collab.list("PCB_TRACK"))).filter((t) => !before.has(t.kiid));
    const widths = [...new Set(await Promise.all(added.map((t) => ev(B, (k) => window.sharedcopper.collab.info(k).then((i) => i.width), t.kiid))))];

    // A preset of the new list chosen, then the same project file again with that preset moved:
    // the choice follows the width
    await B.page.selectOption("#route-width", "2");
    await waitIn(B, () => window.sharedcopper.collab.route.info?.trackWidthIndex === 2, null, 5000).catch(() => {});
    pro.board.design_settings.track_widths = [0.0, 0.6, 0.8];
    const op2 = { kind: "modify", kiid: "project-file", state: Buffer.from(JSON.stringify(pro, null, 2)).toString("base64") };
    await ev(A, (op) => {
      const api = window.sharedcopper.collab;
      return api.session.edit(() => api.client.request("sharedcopper.collab.v1.Apply", { ops: [op], capture: true }));
    }, op2);
    const kept = await waitIn(B, () => document.getElementById("route-width").options[2]?.textContent?.startsWith("0.8"), null, 15000)
      .then(() => ev(B, () => ({ value: document.getElementById("route-width").value, index: window.sharedcopper.collab.route.info?.trackWidthIndex })))
      .catch(() => null);
    await shot(B, "rp-done");
    step({ name: "RP Alice changes the project file; Bob's open page gets the new presets and routes the net at the new class's width",
      ok: sent.ok && toolbarMs >= 0 && result["rp-width"] === mm(cls.track_width) && widthsAfter.length === 3 && viasAfter.length === 2 && r.started && added.length > 0
        && widths.length === 1 && widths[0] === mm(cls.track_width) && kept?.value === "1" && kept?.index === 1,
      net: e.netName, started: r.started, routeWidth: result["rp-width"], added: added.length, widthsBefore, widthsAfter, viasAfter, toolbarMs, trackWidths: widths, kept, ...(await converged("RP")) });

    // Alice undoes both: Bob's toolbar is back to the board's own presets, his choice falls back to
    // the net class's
    for (let i = 0; i < 2; i++) await ev(A, () => window.sharedcopper.collab.session.undo());
    const restored = await waitIn(B, (n) => document.getElementById("route-width").options.length === n, widthsBefore.length, 15000)
      .then(() => true).catch(() => false);
    const undone = { widths: await options(B, "route-width"), value: await ev(B, () => document.getElementById("route-width").value) };
    step({ name: "RPu Alice undoes the project file changes; Bob's toolbar follows, back to the net class's width",
      ok: restored && JSON.stringify(undone.widths) === JSON.stringify(widthsBefore) && undone.value === "0", undone, widthsBefore,
      ...(await converged("RPu")) });
    await B.page.keyboard.press("Escape");
  }

  // ---- R5s: Bob opens the board again (the tracks are now part of what loads) and clicks one: the
  // selection hides it in the board and draws it on top, so it must stay drawn
  {
    await B.page.reload();
    await B.page.waitForFunction(() => window.sharedcopper?.collab, null, { timeout: 120000 });
    await B.page.evaluate(() => document.activeElement?.blur());
    const tracks = (await ev(B, () => window.sharedcopper.collab.list("PCB_TRACK")))
      // (the routes come out a little different each time: enough of them, so one is free of pads and parts)
      .filter((t) => Math.max(t.bbox[2], t.bbox[3]) > 500_000 && Math.max(t.bbox[2], t.bbox[3]) > 3 * Math.min(t.bbox[2], t.bbox[3]))
      .sort((p, q) => Math.max(q.bbox[2], q.bbox[3]) - Math.max(p.bbox[2], p.bbox[3]));
    let checked = null;
    for (const key of ["PageUp", "PageDown"]) {
      await B.page.keyboard.press(key);
      await B.page.waitForTimeout(100);
      for (const t of tracks) {
        const [bx, by, bw, bh] = t.bbox;
        await zoomTo(B, bx + bw / 2, by + bh / 2, 12);
        const p = await toClient(B, bx + bw / 2, by + bh / 2);
        const hit = await B.page.evaluate(async (p) => {
          const st = document.getElementById("stage").getBoundingClientRect();
          return window.sharedcopper.collab.view.hitTest(p.x - st.left, p.y - st.top);
        }, p);
        if (hit?.top !== t.kiid) continue;
        await B.page.mouse.move(p.x, p.y);
        const under = await stageShotWithout(B.page, "Tracks");
        await B.page.mouse.click(p.x, p.y);
        await waitIn(B, (k) => window.sharedcopper.collab.tool.selection.includes(k), t.kiid, 5000);
        await B.page.waitForTimeout(300);
        const selected = await stageShot(B.page);
        await shot(B, "r5s-track-selected");
        const centre = bw > bh ? [bx, by + bh / 2, bx + bw, by + bh / 2] : [bx + bw / 2, by, bx + bw / 2, by + bh];
        checked = { track: t.kiid, drawn: await drawnOver(B.page, under, selected, [{ pts: centre }]) };
        await B.page.keyboard.press("Escape");
        break;
      }
      if (checked) break;
    }
    step({ name: "R5s Bob reopens the board and clicks a track: it stays drawn when selected", ok: !!checked && shown(checked.drawn),
      tracks: tracks.length, ...checked });
  }

  // ---- R6: Alice drags a track with the router (select tool, drag 45°)
  let draggedTrack = null;
  {
    await A.page.keyboard.press("Escape"); // back to the select tool
    const tracks = (await ev(A, () => window.sharedcopper.collab.list("PCB_TRACK")))
      // Horizontal or vertical ones, so the box of where the track was is the track
      .filter((t) => !t.locked && Math.max(t.bbox[2], t.bbox[3]) > 500_000 && Math.max(t.bbox[2], t.bbox[3]) > 3 * Math.min(t.bbox[2], t.bbox[3]))
      .sort((p, q) => Math.max(q.bbox[2], q.bbox[3]) - Math.max(p.bbox[2], p.bbox[3]));
    let done = false;
    const misses = [];
    // The active layer draws on top (as in pcbnew): make it the front copper, then the back
    const candidates = [];
    for (const key of ["PageUp", "PageDown"]) for (const t of tracks.slice(0, 30)) candidates.push({ key, t });
    let activeKey = null;
    for (const { key, t } of candidates) {
      if (key !== activeKey) {
        await A.page.keyboard.press(key);
        await A.page.waitForTimeout(100);
        activeKey = key;
      }
      const cx = t.bbox[0] + t.bbox[2] / 2, cy = t.bbox[1] + t.bbox[3] / 2;
      await zoomTo(A, cx, cy, 12);
      const p = await toClient(A, cx, cy);
      const hit = await A.page.evaluate(async (p) => {
        const st = document.getElementById("stage").getBoundingClientRect();
        return window.sharedcopper.collab.view.hitTest(p.x - st.left, p.y - st.top);
      }, p);
      if (!hit || hit.top !== t.kiid) {
        if (misses.length < 4) misses.push({ track: t.kiid, bbox: t.bbox, p, hit });
        continue;
      }
      await zoomTo(B, cx, cy, 12);
      const before = await converged("before R6");
      // pcbnew's default left drag ("drag selected"): click the track first, then drag it
      await A.page.mouse.move(p.x, p.y);
      // Zone fills hidden while measuring: the drop refills the pours around the track (automatic
      // refill), which would change the board under it between the shots
      await setViewLayer(A.page, "Zones", false);
      await A.page.waitForTimeout(300);
      const under = await stageShotWithout(A.page, "Tracks");
      await A.page.mouse.click(p.x, p.y);
      await waitIn(A, (k) => window.sharedcopper.collab.tool.selection.includes(k), t.kiid, 5000);
      await A.page.mouse.move(p.x, p.y);
      await A.page.waitForTimeout(300);
      const shotBefore = await stageShot(A.page);
      await A.page.mouse.down();
      const horizontal = t.bbox[2] > t.bbox[3];
      for (let i = 1; i <= 12; i++) await A.page.mouse.move(p.x + (horizontal ? 0 : i * 3), p.y + (horizontal ? i * 3 : 0));
      await A.page.waitForTimeout(300);
      // What Alice sees while she drags: the track where the router has it now (pcbnew keeps it drawn)
      const preview = await ev(A, () => window.sharedcopper.collab.tool.routerDragState?.preview ?? null);
      const shotDuring = await stageShot(A.page);
      await shot(A, "r6-dragging");
      await shot(B, "r6-dragging");
      await A.page.mouse.up();
      await settle();
      await A.page.waitForTimeout(300);
      let shotAfter = await stageShot(A.page);
      // (a busy computer draws the drop a little later)
      for (let i = 0; i < 10 && preview?.tracks?.length && !shown(await drawnOver(A.page, under, shotAfter, preview.tracks), 0.4); i++) {
        await A.page.waitForTimeout(300);
        shotAfter = await stageShot(A.page);
      }
      await setViewLayer(A.page, "Zones", true);
      const after = await converged("R6");
      draggedTrack = t.kiid;
      const log = (await ev(A, () => window.sharedcopper.collab.session.log)).slice(-2);
      // The router re-creates the dragged segments (adds), a plain move would modify the track
      const byRouter = log.some((l) => / add PCB_TRACK /.test(l));
      // Drawn over the board without its tracks: the selected track (selection hides it in the board
      // and draws it on top), then where the router has it during the drag, and after the drop
      const tracksNow = preview?.tracks ?? [];
      const [bx, by, bw, bh] = t.bbox;
      const centre = horizontal ? [bx, by + bh / 2, bx + bw, by + bh / 2] : [bx + bw / 2, by, bx + bw / 2, by + bh];
      const selected = await drawnOver(A.page, under, shotBefore, [{ pts: centre }]);
      const during = tracksNow.length ? await drawnOver(A.page, under, shotDuring, tracksNow) : null;
      const dropped = tracksNow.length ? await drawnOver(A.page, under, shotAfter, tracksNow) : null;
      step({ name: "R6 Alice drags a track with the router (drag 45°); it stays drawn when selected, while dragged and after the drop",
        ok: after.hash !== before.hash && byRouter && shown(selected) && shown(during, 0.4) && shown(dropped, 0.4), track: t.kiid,
        byRouter, previewTracks: tracksNow.length, drawnSelected: selected, drawnDuring: during, drawnAfter: dropped, ...after, log });
      done = true;
      break;
    }
    if (!done) step({ name: "R6 Alice drags a track with the router", ok: false, note: "no grabbable track", misses, tracks: tracks.length });
  }

  // ---- R7: Alice undoes the drag, then her last route (Ctrl+Z twice)
  {
    // The board just before the drag: the last step before it that checked convergence
    const dragAt = result.steps.findIndex((s) => s.name.startsWith("R6 Alice drags"));
    const beforeR6 = result.steps.slice(0, dragAt < 0 ? undefined : dragAt).findLast((s) => s.hash)?.hash;
    await A.page.keyboard.press("Control+z");
    const c1 = await converged("R7 undo drag");
    await A.page.keyboard.press("Control+z");
    const c2 = await converged("R7 undo route");
    step({ name: "R7 Alice undoes the drag (board as before it), then a route", ok: !draggedTrack || c1.hash === beforeR6,
      afterUndoDrag: c1.hash, expected: beforeR6, ...c2 });
    await A.page.keyboard.press("Control+Shift+z");
    step({ name: "R7 redo the route", ...(await converged("R7 redo")) });
  }

  // ---- R8: a differential pair (6): Alice starts on a pad of one net of a pair; the router lays both
  //      nets at the pair's width and gap, one op group; X goes back to single tracks
  {
    const partner = (n) => {
      const m = /^(.*?)(\+|-|P|N)$/.exec(n ?? "");
      return m ? m[1] + { "+": "-", "-": "+", P: "N", N: "P" }[m[2]] : null;
    };
    const all = (await ratsnest(A)).filter((x) => x.aType === "PAD" && x.bType === "PAD" && x.netName);
    const names = new Set(all.map((x) => x.netName));
    const e = all.filter((x) => names.has(partner(x.netName))).sort((p, q) => p.length - q.length)[0];
    if (!e) step({ name: "R8 the board has an unrouted differential pair", ok: false });
    else {
      const unroutedOn = async (n) => (await ratsnest(B)).filter((x) => x.netName === n).length;
      const before = [await unroutedOn(e.netName), await unroutedOn(partner(e.netName))];
      for (const c of [A, B]) await zoomTo(c, (e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, Math.max(6, (e.length / 1e6) * 3));
      await A.page.evaluate(() => document.activeElement?.blur());
      await A.page.keyboard.press("Escape");
      await A.page.keyboard.press("6");
      await waitIn(A, () => window.sharedcopper.collab.route.state?.routeType === "diffPair", null, 5000).catch(() => {});
      const switched = await ev(A, () => document.querySelector('#route-type [data-type="diffPair"]').getAttribute("aria-checked"));
      const from = await toClient(A, e.a[0], e.a[1]);
      const to = await toClient(A, e.b[0], e.b[1]);
      await A.page.mouse.move(from.x, from.y);
      await A.page.mouse.click(from.x, from.y);
      await waitIn(A, () => window.sharedcopper.collab.route.routing, null, 5000).catch(() => {});
      let mid = null;
      for (let i = 1; i <= 10; i++) {
        await A.page.mouse.move(from.x + ((to.x - from.x) * i) / 10, from.y + ((to.y - from.y) * i) / 10);
        await A.page.waitForTimeout(16);
        if (i === 7) {
          await A.page.waitForTimeout(120);
          mid = await ev(A, () => {
            const s = window.sharedcopper.collab.route.state;
            return { routing: s?.routing, nets: s?.nets, diffPair: s?.diffPair, tracks: s?.preview?.tracks?.length ?? 0,
              status: document.getElementById("route-status").textContent };
          });
          await shot(A, "r8-routing");
        }
      }
      await A.page.mouse.click(to.x, to.y);
      await waitIn(A, () => !window.sharedcopper.collab.route.routing, null, 8000).catch(() => {});
      if (await routing(A)) await A.page.keyboard.press("End");
      await waitIn(A, () => !window.sharedcopper.collab.route.routing, null, 8000);
      const c = await converged("R8");
      const after = [await unroutedOn(e.netName), await unroutedOn(partner(e.netName))];
      await shot(B, "r8-done");
      step({ name: "R8 Alice routes a differential pair (6): both nets at the pair's width and gap; Bob has both",
        ok: switched === "true" && mid?.routing && mid.nets?.length === 2 && mid.diffPair?.gap > 0 && after[0] < before[0] && after[1] < before[1],
        net: e.netName, partner: partner(e.netName), mid, before, after, ...c });
      await A.page.keyboard.press("x");
      await waitIn(A, () => window.sharedcopper.collab.route.state?.routeType === "single", null, 5000).catch(() => {});
      step({ name: "R8 X goes back to single tracks", ok: (await ev(A, () => window.sharedcopper.collab.route.state?.routeType)) === "single" });
    }
  }

  // ---- R9: pcbnew's Attempt Finish (F) and Route From Other End (Ctrl+E), on nets with one unrouted connection
  //      left (so the nearest unrouted end is the far pad). Each route is one change at Bob, one undo step
  {
    const now = await ratsnest(A);
    const perNet = new Map();
    for (const e of now) perNet.set(e.net, (perNet.get(e.net) ?? 0) + 1);
    const pair = (x) => [x.aItem, x.bItem].sort().join();
    const lone = now
      .filter((e) => e.aType === "PAD" && e.bType === "PAD" && e.length > 2_000_000 && e.length < 10_000_000 && perNet.get(e.net) === 1)
      .sort((p, q) => p.length - q.length);
    const routedAtBob = (e) => waitIn(B, (k) => window.sharedcopper.collab.ratsnest().then((l) => !l.some((x) => [x.aItem, x.bItem].sort().join() === k)), pair(e), 8000)
      .then(() => true, () => false);
    const depth = () => ev(A, () => window.sharedcopper.collab.session.undoStack.length);
    if (lone.length < 2) {
      step({ name: "R9 F and Ctrl+E", ok: false, note: `need 2 lone pad-to-pad connections, have ${lone.length}` });
    } else {
      await A.page.keyboard.press("x");
      // F from a third of the way: the router finishes on the far pad
      {
        const e = lone[0];
        for (const c of [A, B]) await zoomTo(c, (e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, Math.max(6, (e.length / 1e6) * 3));
        const d0 = await depth();
        const from = await toClient(A, e.a[0], e.a[1]);
        const to = await toClient(A, e.b[0], e.b[1]);
        await A.page.mouse.move(from.x, from.y);
        await A.page.mouse.click(from.x, from.y);
        await waitIn(A, () => window.sharedcopper.collab.route.routing, null, 5000).catch(() => {});
        for (let i = 1; i <= 4; i++) await A.page.mouse.move(from.x + ((to.x - from.x) * i) / 12, from.y + ((to.y - from.y) * i) / 12);
        await A.page.waitForTimeout(100);
        await A.page.keyboard.press("f");
        await waitIn(A, () => !window.sharedcopper.collab.route.routing, null, 8000).catch(() => {});
        const finished = !(await routing(A));
        if (!finished) await A.page.keyboard.press("Escape");
        const routed = await routedAtBob(e);
        await shot(A, "r9-attempt-finish");
        step({ name: "R9 F (Attempt Finish) from a third of the way: the route ends on the far pad; Bob has it, one undo step",
          ok: finished && routed && (await depth()) === d0 + 1, net: e.netName, finished, routed, ...(await converged("R9 F")) });
      }
      // Ctrl+E half way: the first half stays, the route goes on from the far pad back to the pointer; a click there finishes
      {
        const e = lone[1];
        for (const c of [A, B]) await zoomTo(c, (e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, Math.max(6, (e.length / 1e6) * 3));
        const d0 = await depth();
        const from = await toClient(A, e.a[0], e.a[1]);
        const to = await toClient(A, e.b[0], e.b[1]);
        const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
        await A.page.mouse.move(from.x, from.y);
        await A.page.mouse.click(from.x, from.y);
        await waitIn(A, () => window.sharedcopper.collab.route.routing, null, 5000).catch(() => {});
        for (let i = 1; i <= 6; i++) await A.page.mouse.move(from.x + ((mid.x - from.x) * i) / 6, from.y + ((mid.y - from.y) * i) / 6);
        await A.page.mouse.click(mid.x, mid.y);
        await A.page.waitForTimeout(100);
        await A.page.keyboard.press("Control+e");
        await A.page.waitForTimeout(300);
        const still = await routing(A);
        const tracksBob = await count(B, "PCB_TRACK");
        await shot(A, "r9-other-end");
        await A.page.mouse.click(mid.x, mid.y);
        await waitIn(A, () => !window.sharedcopper.collab.route.routing, null, 8000).catch(() => {});
        if (await routing(A)) await A.page.keyboard.press("End");
        await waitIn(A, () => !window.sharedcopper.collab.route.routing, null, 8000).catch(() => {});
        const routed = await routedAtBob(e);
        step({ name: "R9 Ctrl+E (Route From Other End) half way: still routing, from the far pad; a click finishes; Bob has it, one undo step",
          ok: still && routed && (await depth()) === d0 + 1, net: e.netName, stillRouting: still, bobTracksMidway: tracksBob, routed,
          ...(await converged("R9 Ctrl+E")) });
      }
    }
  }

  // ---- R10: pcbnew's Route Selected (Shift+X) and Attempt Finish Selected (Shift+F) on a selected pad: the route
  //      tool takes the selection's unrouted connection, then hands back to the Select tool; one undo step each
  {
    const now = await ratsnest(A);
    const perNet = new Map();
    for (const e of now) perNet.set(e.net, (perNet.get(e.net) ?? 0) + 1);
    const pair = (x) => [x.aItem, x.bItem].sort().join();
    const lone = now
      .filter((e) => e.aType === "PAD" && e.bType === "PAD" && e.length > 2_000_000 && e.length < 10_000_000 && perNet.get(e.net) === 1)
      .sort((p, q) => p.length - q.length);
    const routedAtBob = (e) => waitIn(B, (k) => window.sharedcopper.collab.ratsnest().then((l) => !l.some((x) => [x.aItem, x.bItem].sort().join() === k)), pair(e), 8000)
      .then(() => true, () => false);
    const depth = () => ev(A, () => window.sharedcopper.collab.session.undoStack.length);
    const selectTool = () => ev(A, () => document.getElementById("tool-select").getAttribute("aria-pressed") === "true");
    if (lone.length < 2) {
      step({ name: "R10 Shift+X and Shift+F", ok: false, note: `need 2 lone pad-to-pad connections, have ${lone.length}` });
    } else {
      await A.page.keyboard.press("Escape");
      await waitIn(A, () => document.getElementById("tool-select").getAttribute("aria-pressed") === "true", null, 5000).catch(() => {});
      // Shift+X: routing starts on the pad's unrouted end; a click on the far pad finishes, the Select tool is back
      {
        const e = lone[0];
        for (const c of [A, B]) await zoomTo(c, (e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, Math.max(6, (e.length / 1e6) * 3));
        const d0 = await depth();
        await ev(A, (k) => window.sharedcopper.collab.select([k]), e.aItem);
        await waitIn(A, (k) => window.sharedcopper.collab.tool.selection.includes(k), e.aItem, 5000).catch(() => {});
        await A.page.keyboard.press("Shift+X");
        await waitIn(A, () => window.sharedcopper.collab.route.routing, null, 5000).catch(() => {});
        const started = await ev(A, () => ({ routing: window.sharedcopper.collab.route.routing, start: window.sharedcopper.collab.route.state?.start ?? null }));
        const from = await toClient(A, e.a[0], e.a[1]);
        const to = await toClient(A, e.b[0], e.b[1]);
        for (let i = 1; i <= 8; i++) await A.page.mouse.move(from.x + ((to.x - from.x) * i) / 8, from.y + ((to.y - from.y) * i) / 8);
        await A.page.waitForTimeout(100);
        await A.page.mouse.click(to.x, to.y);
        await waitIn(A, () => !window.sharedcopper.collab.route.routing && document.getElementById("tool-select").getAttribute("aria-pressed") === "true", null, 8000).catch(() => {});
        const routed = await routedAtBob(e);
        const atStart = !!started.start && Math.hypot(started.start[0] - e.a[0], started.start[1] - e.a[1]) < 1000;
        await shot(A, "r10-route-selected");
        step({ name: "R10 Shift+X on a pad: routing starts on its unrouted end; a click finishes; Select tool back; Bob has it, one undo step",
          ok: started.routing && atStart && routed && (await selectTool()) && (await depth()) === d0 + 1,
          net: e.netName, started, routed, selectTool: await selectTool(), ...(await converged("R10 Shift+X")) });
      }
      // Shift+F: the router finishes the pad's connection by itself. One it can't is left to the user (as in
      // pcbnew): Esc ends that without a change, and the next candidate is tried
      {
        const tried = [];
        let done = null;
        for (const e of lone.slice(1, 6)) {
          for (const c of [A, B]) await zoomTo(c, (e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, Math.max(6, (e.length / 1e6) * 3));
          const d0 = await depth();
          await ev(A, (k) => window.sharedcopper.collab.select([k]), e.aItem);
          await waitIn(A, (k) => window.sharedcopper.collab.tool.selection.includes(k), e.aItem, 5000).catch(() => {});
          await A.page.keyboard.press("Shift+F");
          await waitIn(A, (d) => window.sharedcopper.collab.route.routing ||
            (document.getElementById("tool-select").getAttribute("aria-pressed") === "true" && window.sharedcopper.collab.session.undoStack.length > d), d0, 8000).catch(() => {});
          await A.page.waitForTimeout(200);
          const leftToUser = await routing(A);
          if (leftToUser) {
            await A.page.keyboard.press("Escape");
            await waitIn(A, () => !window.sharedcopper.collab.route.routing, null, 5000).catch(() => {});
            await settle();
            tried.push({ net: e.netName, leftToUser, unchanged: (await depth()) === d0, selectTool: await selectTool() });
            continue;
          }
          done = { net: e.netName, routed: await routedAtBob(e), oneUndo: (await depth()) === d0 + 1, selectTool: await selectTool() };
          break;
        }
        step({ name: "R10 Shift+F on a pad: the router finishes its connection; Select tool back; Bob has it, one undo step",
          ok: !!done && done.routed && done.oneUndo && done.selectTool && tried.every((t) => t.unchanged && t.selectTool),
          done, leftToUserThenEsc: tried, ...(await converged("R10 Shift+F")) });
      }
    }
  }

  // ---- Z1: Alice draws a zone with the zone tool (Z): net and layer from the panel, 4 corners, a
  //      click on the first closes it; Bob sees the outline being drawn, then the filled zone
  let Z = null;
  {
    const fp = (await ev(A, () => window.sharedcopper.collab.list("FOOTPRINT")))[0];
    const [fx, fy, fw, fh] = fp.bbox;
    const g = 100000;
    const r = (v) => Math.round(v / g) * g;
    const corners = [[r(fx - 1e6), r(fy - 1e6)], [r(fx + fw + 1e6), r(fy - 1e6)], [r(fx + fw + 1e6), r(fy + fh + 1e6)], [r(fx - 1e6), r(fy + fh + 1e6)]];
    for (const c of [A, B]) await zoomTo(c, fx + fw / 2, fy + fh / 2, Math.max(8, (fw / 1e6) * 3));
    await A.page.evaluate(() => document.activeElement?.blur());
    await A.page.keyboard.press("Escape");
    await A.page.keyboard.press("z");
    await A.page.selectOption('#zone-form select[name="net"]', "GND");
    await setZoneLayers(A, [2]);
    const zonesBefore = await count(B, "ZONE");
    let polygonSeen = 0;
    for (const [i, [x, y]] of [...corners, corners[0]].entries()) {
      const p = await toClient(A, x, y);
      await A.page.mouse.move(p.x - 20, p.y - 10, { steps: 2 });
      await A.page.mouse.move(p.x, p.y, { steps: 3 });
      await A.page.mouse.click(p.x, p.y);
      await A.page.waitForTimeout(60);
      if (i === 3) {
        await A.page.waitForTimeout(150);
        polygonSeen = await ev(B, () => [...window.sharedcopper.collab.session.peers.values()].map((p) => p.presence.polygon?.points?.length ?? 0).find(Boolean) ?? 0);
        await shot(A, "z1-drawing");
        await shot(B, "z1-drawing");
      }
    }
    await waitIn(B, (n) => window.sharedcopper.collab.list("ZONE").then((l) => l.length > n), zonesBefore);
    const zones = await ev(B, () => window.sharedcopper.collab.list("ZONE"));
    Z = zones[zones.length - 1].kiid;
    for (const z of zones) {
      const i = await ev(B, (k) => window.sharedcopper.collab.zoneInfo(k), z.kiid);
      if (i.settings.net === "GND" && i.settings.layers[0] === 2 && i.outline.length === 4) Z = z.kiid;
    }
    const info = await ev(B, (k) => window.sharedcopper.collab.zoneInfo(k), Z);
    await shot(A, "z1-done");
    await shot(B, "z1-done");
    step({ name: "Z1 Alice draws a GND zone on B.Cu with the zone tool; Bob saw the outline, then the filled zone",
      ok: polygonSeen > 0 && info.settings.net === "GND" && info.filled, polygonSeen, settings: info.settings,
      corners: info.outline.length, ...(await converged("Z1")) });
  }

  // ---- Z1m: a zone on several layers (pcbnew's zone dialog's layer list): Alice selects Z and turns F.Cu on too in
  //      the panel's layer chips; Bob has Z on F.Cu and B.Cu, filled; its banner shows both; then back to B.Cu
  {
    await A.page.evaluate(() => document.activeElement?.blur());
    await A.page.keyboard.press("Escape");
    await waitIn(A, () => document.getElementById("tool-select").getAttribute("aria-pressed") === "true");
    await ev(A, (k) => window.sharedcopper.collab.selectZone(k), Z);
    // (the card is Z's once its settings are in)
    await waitIn(A, () => document.getElementById("zone-title").textContent === "Selected zone settings", null, 5000).catch(() => {});
    await A.page.click('#zone-layers [data-layer="0"]');
    await waitIn(B, (k) => window.sharedcopper.collab.zoneInfo(k).then((i) => i.settings.layers.length === 2), Z, 8000).catch(() => {});
    await settle();
    const both = await ev(B, (k) => window.sharedcopper.collab.zoneInfo(k), Z);
    const banner = await ev(A, () => document.getElementById("zone-layer-chip")?.textContent ?? "");
    await shot(A, "z1m-two-layers");
    // The last layer can't go: a click on B.Cu after F.Cu is off again leaves it on
    await A.page.click('#zone-layers [data-layer="0"]');
    await waitIn(B, (k) => window.sharedcopper.collab.zoneInfo(k).then((i) => i.settings.layers.length === 1), Z, 8000).catch(() => {});
    await A.page.click('#zone-layers [data-layer="2"]');
    await A.page.waitForTimeout(200);
    await settle();
    const back = await ev(B, (k) => window.sharedcopper.collab.zoneInfo(k), Z);
    step({ name: "Z1m Alice puts Z on F.Cu and B.Cu with the layer chips: Bob has both, filled; the banner shows both; back to B.Cu, which can't go",
      ok: JSON.stringify(both.settings.layers) === "[0,2]" && both.filled && banner.includes("F.Cu") && banner.includes("B.Cu") &&
        JSON.stringify(back.settings.layers) === "[2]",
      layers: both.settings.layers, filled: both.filled, banner, back: back.settings.layers, ...(await converged("Z1m")) });
  }

  // ---- Z2: Alice drags a corner of the zone (select tool, pcbnew's point editor)
  {
    await A.page.evaluate(() => document.activeElement?.blur());
    await A.page.keyboard.press("Escape");
    await waitIn(A, () => document.getElementById("tool-select").getAttribute("aria-pressed") === "true");
    await ev(A, (k) => window.sharedcopper.collab.selectZone(k), Z);
    await waitIn(A, () => window.sharedcopper.collab.pointEditor.state.active);
    const before = await ev(B, (k) => window.sharedcopper.collab.zoneInfo(k), Z);
    const [cx, cy] = before.outline[2];
    const p = await toClient(A, cx, cy);
    await A.page.mouse.move(p.x, p.y);
    await A.page.mouse.down();
    for (let i = 1; i <= 8; i++) await A.page.mouse.move(p.x + i * 4, p.y + i * 3);
    await A.page.waitForTimeout(120);
    await shot(A, "z2-corner");
    await A.page.mouse.up();
    await waitIn(B, ([k, x]) => window.sharedcopper.collab.zoneInfo(k).then((i) => i.outline[2][0] !== x), [Z, cx]);
    const after = await ev(B, (k) => window.sharedcopper.collab.zoneInfo(k), Z);
    step({ name: "Z2 Alice drags a zone corner; Bob gets the new outline, refilled", ok: after.filled, from: [cx, cy], to: after.outline[2],
      ...(await converged("Z2")) });
  }

  // ---- Z3: Alice changes the zone's clearance in the panel
  {
    await A.page.fill('#zone-form input[name="clearance"]', "0.5");
    await A.page.keyboard.press("Tab");
    await waitIn(B, (k) => window.sharedcopper.collab.zoneInfo(k).then((i) => i.settings.clearance === 500000), Z);
    step({ name: "Z3 Alice sets the zone clearance to 0.5 mm in the panel; Bob has it", ...(await converged("Z3")) });
  }

  // ---- Z4: Bob fills all zones as a job on the server; everyone gets the server's fills
  {
    const seq0 = (await converged("before Z4")).seq;
    await B.page.click("#zone-fill-server");
    await waitIn(B, () => window.sharedcopper.collab.session.fillJob?.status === "done" || window.sharedcopper.collab.session.fillJob?.status === "error", null, 60000);
    const job = await ev(B, () => window.sharedcopper.collab.session.fillJob);
    const c = await converged("Z4");
    step({ name: "Z4 Bob fills the zones on the server (job); the fills reach everyone", ok: job.status === "done" && c.seq >= seq0,
      job, ...c });
  }

  // ---- Z5: Alice fills all zones locally (B)
  {
    await A.page.evaluate(() => document.activeElement?.blur());
    await A.page.keyboard.press("b");
    await waitIn(A, () => /Filled \d* ?zones locally/.test(document.getElementById("status").textContent), null, 30000);
    step({ name: "Z5 Alice fills all zones here (B); Bob gets the same fills",
      status: await ev(A, () => document.getElementById("status").textContent), ...(await converged("Z5")) });
    await shot(A, "z5-filled");
  }

  // ---- Z6: automatic refill (on by default): Alice draws a second zone over Z on B.Cu, another net at a
  //      higher priority (so Z's fill really changes); Z is refilled by Alice in the same op group (one
  //      undo takes back both); the Copper Zones toggle turns it off
  {
    const pressed = () => document.getElementById("zone-autofill").getAttribute("aria-pressed");
    const onByDefault = (await ev(A, pressed)) === "true" && (await ev(A, () => window.sharedcopper.collab.session.autoRefill));
    const zi = await ev(B, (k) => window.sharedcopper.collab.zoneInfo(k), Z);
    const xs = zi.outline.map((p) => p[0]), ys = zi.outline.map((p) => p[1]);
    const g = 100000;
    const r = (v) => Math.round(v / g) * g;
    const [mx, my] = [r((Math.min(...xs) + Math.max(...xs)) / 2), r((Math.min(...ys) + Math.max(...ys)) / 2)];
    const [ex, ey] = [r(Math.max(...xs) + 1e6), r(Math.max(...ys) + 1e6)];
    const corners = [[mx, my], [ex, my], [ex, ey], [mx, ey]];
    await A.page.evaluate(() => document.activeElement?.blur());
    await A.page.keyboard.press("Escape");
    await A.page.keyboard.press("z");
    const otherNet = await ev(A, () =>
      [...document.querySelectorAll('#zone-form select[name="net"] option')].map((o) => o.value).find((v) => v && v !== "GND"),
    );
    await A.page.selectOption('#zone-form select[name="net"]', otherNet);
    await setZoneLayers(A, [2]);
    await A.page.fill('#zone-form input[name="priority"]', "9");
    const zonesBefore = await count(B, "ZONE");
    const undoDepth = await ev(A, () => window.sharedcopper.collab.session.undoStack.length);
    for (const [x, y] of [...corners, corners[0]]) {
      const p = await toClient(A, x, y);
      await A.page.mouse.move(p.x - 20, p.y - 10, { steps: 2 });
      await A.page.mouse.move(p.x, p.y, { steps: 3 });
      await A.page.mouse.click(p.x, p.y);
      await A.page.waitForTimeout(60);
    }
    await waitIn(B, (n) => window.sharedcopper.collab.list("ZONE").then((l) => l.length > n), zonesBefore);
    await settle();
    const group = await ev(A, () => window.sharedcopper.collab.session.lastOps.map((o) => ({ kind: o.kind, type: o.type, kiid: o.kiid })));
    const oneStep = (await ev(A, () => window.sharedcopper.collab.session.undoStack.length)) === undoDepth + 1;
    await shot(A, "z6-refilled");
    step({ name: "Z6 Alice draws a zone over Z: Z refilled by Alice in the same op group (refill on by default)",
      ok: onByDefault && oneStep && group.some((o) => o.kind === "add" && o.type === "ZONE") && group.some((o) => o.kiid === Z && o.kind === "modify"),
      onByDefault, oneStep, otherNet, group, ...(await converged("Z6")) });
    await A.page.fill('#zone-form input[name="priority"]', "");

    await A.page.evaluate(() => document.activeElement?.blur());
    await A.page.keyboard.press("Escape");
    await A.page.keyboard.press("Control+z");
    await waitIn(B, (n) => window.sharedcopper.collab.list("ZONE").then((l) => l.length === n), zonesBefore);
    const back = await ev(B, (k) => window.sharedcopper.collab.zoneInfo(k), Z);
    step({ name: "Z6 one undo takes back the new zone and Z's refill", ok: back.filled, ...(await converged("Z6 undo")) });

    await A.page.click("#zone-autofill");
    const off = (await ev(A, pressed)) === "false" && !(await ev(A, () => window.sharedcopper.collab.session.autoRefill));
    const stored = await ev(A, () => localStorage.getItem("sharedcopper.autoRefillZones"));
    await A.page.click("#zone-autofill");
    step({ name: "Z6 the Copper Zones toggle turns automatic refill off and on (remembered per browser)",
      ok: off && stored === "0" && (await ev(A, () => window.sharedcopper.collab.session.autoRefill)), off, stored });
  }

  /** Click a closed outline with the zone tool (each corner, then the first again). */
  const clickOutline = async (c, pts) => {
    for (const [x, y] of [...pts, pts[0]]) {
      const p = await toClient(c, x, y);
      await c.page.mouse.move(p.x - 10, p.y - 5, { steps: 2 });
      await c.page.mouse.move(p.x, p.y, { steps: 2 });
      await c.page.mouse.click(p.x, p.y);
      await c.page.waitForTimeout(60);
    }
  };
  const depthA = () => ev(A, () => window.sharedcopper.collab.session.undoStack.length);
  const g5 = (v) => Math.round(v / 500000) * 500000;
  // Z7 and Z8 look elsewhere; the later steps (F1 places at the view's centre) get the views back as they were
  const viewOf = (c) => ev(c, () => {
    const v = window.sharedcopper.collab.view;
    const cam = v.camera;
    return { x0: cam.centerX - (cam.width / 2) * cam.nmPerPixel, y0: cam.centerY - (cam.height / 2) * cam.nmPerPixel, nmPerCss: cam.nmPerPixel * v.dpr };
  });
  const viewsBefore = [await viewOf(A), await viewOf(B)];

  // ---- Z7: pcbnew's Add Zone Cutout: Alice selects Z, presses Shift+C and draws a square inside it: Bob has Z with
  //      a hole, refilled, one undo step; Esc goes back to the Select tool
  {
    await A.page.evaluate(() => document.activeElement?.blur());
    await A.page.keyboard.press("Escape");
    await waitIn(A, () => document.getElementById("tool-select").getAttribute("aria-pressed") === "true");
    const before = await ev(B, (k) => window.sharedcopper.collab.zoneInfo(k), Z);
    const xs = before.outline.map((p) => p[0]), ys = before.outline.map((p) => p[1]);
    const [bx0, bx1, by0, by1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const cx = g5((bx0 + bx1) / 2), cy = g5((by0 + by1) / 2), w = Math.max(500000, g5((bx1 - bx0) / 8));
    for (const c of [A, B]) await zoomTo(c, cx, cy, Math.max(8, ((bx1 - bx0) / 1e6) * 1.5));
    await ev(A, (k) => window.sharedcopper.collab.selectZone(k), Z);
    await A.page.keyboard.press("Shift+C");
    await waitIn(A, () => document.getElementById("tool-zone").getAttribute("aria-pressed") === "true", null, 5000).catch(() => {});
    const status = await ev(A, () => document.getElementById("zone-status").textContent);
    const d0 = await depthA();
    await clickOutline(A, [[cx - w, cy - w], [cx + w, cy - w], [cx + w, cy + w], [cx - w, cy + w]]);
    await waitIn(B, ([k, n]) => window.sharedcopper.collab.zoneInfo(k).then((i) => i.holes.length > n), [Z, before.holes.length], 8000).catch(() => {});
    const after = await ev(B, (k) => window.sharedcopper.collab.zoneInfo(k), Z);
    await shot(A, "z7-cutout");
    await A.page.keyboard.press("Escape");
    await waitIn(A, () => document.getElementById("tool-select").getAttribute("aria-pressed") === "true", null, 5000).catch(() => {});
    const selectBack = await ev(A, () => document.getElementById("tool-select").getAttribute("aria-pressed") === "true");
    const oneStep = (await depthA()) === d0 + 1;
    const c7 = await converged("Z7");
    // Ctrl+Z gives Z its outline back (and leaves the board as the later steps expect)
    await A.page.keyboard.press("Control+z");
    await waitIn(B, ([k, n]) => window.sharedcopper.collab.zoneInfo(k).then((i) => i.holes.length === n), [Z, before.holes.length], 8000).catch(() => {});
    const undone = (await ev(B, (k) => window.sharedcopper.collab.zoneInfo(k), Z)).holes.length === before.holes.length;
    step({ name: "Z7 Shift+C on Z, a square inside it: Bob has Z with a hole, refilled, one undo step; Esc back to Select",
      ok: /cutout/i.test(status) && after.holes.length === before.holes.length + 1 && after.filled && oneStep && selectBack && undone,
      status, holes: [before.holes.length, after.holes.length], filled: after.filled, undone, ...c7 });
  }

  // ---- Z8: pcbnew's Draw Rule Area (Ctrl+Shift+K): the zone panel turns to Rule area (keepouts, no net or fill
  //      fields); Alice draws one next to Z: Bob has a rule area keeping out tracks, vias and pads, not filled
  {
    await A.page.evaluate(() => document.activeElement?.blur());
    await A.page.keyboard.press("Control+Shift+K");
    await waitIn(A, () => document.getElementById("tool-zone").getAttribute("aria-pressed") === "true", null, 5000).catch(() => {});
    const panel = await ev(A, () => ({
      kind: document.querySelector('#zone-kind [aria-checked="true"]')?.dataset.kind,
      keepoutShown: !document.getElementById("zone-keepout-row").hidden,
      netHidden: document.querySelector('#zone-form select[name="net"]').closest("label").hidden,
      keepout: [...document.querySelectorAll("#zone-keepout [data-keepout]")].filter((b) => b.getAttribute("aria-checked") === "true").map((b) => b.dataset.keepout),
    }));
    const zi = await ev(B, (k) => window.sharedcopper.collab.zoneInfo(k), Z);
    const xs = zi.outline.map((p) => p[0]), ys = zi.outline.map((p) => p[1]);
    const x0 = g5(Math.max(...xs) + 1e6), y0 = g5(Math.min(...ys)), s = 2_000_000;
    for (const c of [A, B]) await zoomTo(c, x0 + s / 2, y0 + s / 2, 12);
    const zonesBefore = await count(B, "ZONE");
    const d0 = await depthA();
    await clickOutline(A, [[x0, y0], [x0 + s, y0], [x0 + s, y0 + s], [x0, y0 + s]]);
    await waitIn(B, (n) => window.sharedcopper.collab.list("ZONE").then((l) => l.length > n), zonesBefore, 8000).catch(() => {});
    const zones = await ev(B, () => window.sharedcopper.collab.list("ZONE"));
    let rule = null;
    for (const z of zones) {
      const i = await ev(B, (k) => window.sharedcopper.collab.zoneInfo(k), z.kiid);
      if (i.settings.ruleArea) rule = i;
    }
    await shot(A, "z8-rule-area");
    // Back to copper zones for the next zone, and the Select tool
    await A.page.click('#zone-kind [data-kind="copper"]');
    await A.page.keyboard.press("Escape");
    const oneStep = (await depthA()) === d0 + 1;
    const c8 = await converged("Z8");
    // Ctrl+Z takes it away (and leaves the board as the later steps expect)
    await A.page.keyboard.press("Control+z");
    await waitIn(B, (n) => window.sharedcopper.collab.list("ZONE").then((l) => l.length === n), zonesBefore, 8000).catch(() => {});
    const undone = (await count(B, "ZONE")) === zonesBefore;
    step({ name: "Z8 Ctrl+Shift+K: the panel turns to Rule area; Alice draws one; Bob has it (keeps out tracks, vias, pads), not filled, one undo step",
      ok: panel.kind === "rule" && panel.keepoutShown && panel.netHidden && !!rule && !rule.filled && rule.settings.net === "" &&
        rule.settings.keepout.tracks && rule.settings.keepout.vias && rule.settings.keepout.pads && oneStep && undone,
      panel, rule: rule && { settings: rule.settings, filled: rule.filled }, undone, ...c8 });
  }
  for (const [i, c] of [A, B].entries()) {
    await ev(c, (v) => window.sharedcopper.collab.view.setViewport(v.x0, v.y0, v.nmPerCss), viewsBefore[i]);
  }

  // ---- F1: Alice adds a footprint from KiCad's libraries: A, search, preview, Place, R, click
  {
    await A.page.evaluate(() => document.activeElement?.blur());
    await A.page.keyboard.press("Escape");
    const fpsBefore = await count(B, "FOOTPRINT");
    await A.page.keyboard.press("a");
    await waitIn(A, () => document.getElementById("fp-chooser").open, null, 30000);
    await A.page.fill("#fp-search", "R_0603_1608Metric resistor");
    await waitIn(A, () => !!document.querySelector('#fp-results [data-id="Resistor_SMD:R_0603_1608Metric"]'), null, 5000);
    await A.page.click('#fp-results [data-id="Resistor_SMD:R_0603_1608Metric"]');
    await waitIn(A, () => document.getElementById("fp-info").textContent.includes("pads"), null, 30000);
    const info = await ev(A, () => document.getElementById("fp-info").textContent);
    await shot(A, "f1-chooser");
    await A.page.click("#fp-ok");
    await waitIn(A, () => !!window.sharedcopper.collab.placeTool.pending);
    const st = await A.page.evaluate(() => document.getElementById("stage").getBoundingClientRect());
    const target = { x: st.left + st.width * 0.7, y: st.top + st.height * 0.3 };
    await A.page.mouse.move(target.x - 30, target.y, { steps: 3 });
    await A.page.mouse.move(target.x, target.y, { steps: 3 });
    await A.page.keyboard.press("r");
    await A.page.waitForTimeout(100);
    await shot(A, "f1-placing");
    await A.page.mouse.click(target.x, target.y);
    await waitIn(B, (n) => window.sharedcopper.collab.list("FOOTPRINT").then((l) => l.length > n), fpsBefore);
    const added = (await ev(B, () => window.sharedcopper.collab.list("FOOTPRINT"))).find((f) => f.ref === "REF**");
    const placed = added ? await ev(B, (k) => window.sharedcopper.collab.info(k), added.kiid) : null;
    await shot(B, "f1-placed");
    step({ name: "F1 Alice adds Resistor_SMD:R_0603_1608Metric from the library chooser (search, preview, R, click); Bob has it",
      ok: !!placed && placed.orientation === 90, info, placed: placed && { ref: placed.reference, value: placed.value, orientation: placed.orientation, x: placed.x, y: placed.y },
      ...(await converged("F1")) });
    result.placedFootprint = added?.kiid;
  }

  // ---- F2: Alice updates a board footprint from its library (properties panel)
  {
    const fps = await ev(A, () => window.sharedcopper.collab.list("FOOTPRINT"));
    await ev(A, () => window.sharedcopper.collab.fplib.load());
    // The first footprint whose library is one of KiCad's official ones
    const target = await ev(A, async (list) => {
      const api = window.sharedcopper.collab;
      for (const f of list) {
        await api.tool.select([f.kiid]);
        await new Promise((r) => setTimeout(r, 30));
        const lib = document.getElementById("prop-libid").textContent.split(":")[0];
        if (lib && api.fplib.index.libs.some((l) => l.name === lib) && f.ref !== "REF**") return { kiid: f.kiid, libid: document.getElementById("prop-libid").textContent, x: f.x, y: f.y };
      }
      return null;
    }, fps);
    if (!target) {
      step({ name: "F2 update a footprint from its library", ok: false, note: "no footprint from an official library" });
    } else {
      const before = await converged("before F2");
      await A.page.click("#prop-update");
      await waitIn(A, () => /Updated|Update failed|not in KiCad/.test(document.getElementById("status").textContent), null, 30000);
      const status = await ev(A, () => document.getElementById("status").textContent);
      const after = await converged("F2");
      const info = await ev(B, (k) => window.sharedcopper.collab.info(k), target.kiid);
      step({ name: `F2 Alice updates ${target.libid} from the library; Bob gets it, same place`,
        ok: /Updated/.test(status) && info && info.x === target.x && info.y === target.y, status, changed: after.hash !== before.hash, ...after });
    }
  }

  // ---- B1: grid 0.5 mm; Alice drags a footprint with the mouse; it moves by multiples of the grid
  const placed = result.placedFootprint;
  {
    await A.page.evaluate(() => document.activeElement?.blur());
    await A.page.keyboard.press("Escape");
    await A.page.selectOption("#grid", "500000");
    const before = await ev(B, (k) => window.sharedcopper.collab.info(k), placed);
    await zoomTo(A, before.x, before.y, 15);
    const grab = await ev(A, async (k) => {
      const api = window.sharedcopper.collab;
      const i = await api.info(k);
      const st = document.getElementById("stage").getBoundingClientRect();
      // The anchor first (a pad), then points of the bounding box that are on the canvas
      const cands = [[i.x, i.y]];
      for (let gy = 1; gy < 8; gy++) for (let gx = 1; gx < 8; gx++) cands.push([i.bbox[0] + (i.bbox[2] * gx) / 8, i.bbox[1] + (i.bbox[3] * gy) / 8]);
      for (const [x, y] of cands) {
        const p = api.toClient(x, y);
        if (p.x < st.left + 5 || p.y < st.top + 5 || p.x > st.right - 5 || p.y > st.bottom - 5) continue;
        const h = await api.view.hitTest(p.x - st.left, p.y - st.top);
        if (h && h.top === k && h.type !== "Text") return p; // a text of the footprint is dragged on its own
      }
      return null;
    }, placed);
    // pcbnew's default left drag ("drag selected"): select by clicking, then drag (a pad drags its footprint)
    await A.page.mouse.click(grab.x, grab.y);
    await waitIn(A, () => window.sharedcopper.collab.tool.selection.length > 0, null, 5000);
    await A.page.mouse.move(grab.x, grab.y);
    await A.page.mouse.down();
    for (let i = 1; i <= 10; i++) await A.page.mouse.move(grab.x + i * 7, grab.y + i * 5);
    await A.page.mouse.up();
    await A.page.waitForTimeout(300);
    result.b1 = { grab, before: [before.x, before.y], selection: await ev(A, () => window.sharedcopper.collab.tool.selection),
      log: (await ev(A, () => window.sharedcopper.collab.session.log)).slice(-2),
      hitAtGrab: await A.page.evaluate(async (p) => { const st = document.getElementById("stage").getBoundingClientRect(); return window.sharedcopper.collab.view.hitTest(p.x - st.left, p.y - st.top); }, grab) };
    await waitIn(B, ([k, x]) => window.sharedcopper.collab.info(k).then((i) => i.x !== x), [placed, before.x]);
    const after = await ev(B, (k) => window.sharedcopper.collab.info(k), placed);
    const dx = after.x - before.x, dy = after.y - before.y;
    step({ name: "B1 grid 0.5 mm: Alice drags a footprint; what it is held by lands on the grid", ok: after.x % 500000 === 0 && after.y % 500000 === 0 && !!(dx || dy),
      dx, dy, ...(await converged("B1")) });
  }

  // ---- B1r: dragging a footprint with unrouted pads: its ratsnest follows it, its nets highlighted
  {
    await A.page.keyboard.press("Escape");
    const unlocked = new Set((await ev(A, () => window.sharedcopper.collab.list("FOOTPRINT"))).filter((f) => !f.locked).map((f) => f.kiid));
    const edge = (await ratsnest(A)).find((e) => e.aType === "PAD" && e.net > 0 && unlocked.has(e.aTop) && e.aTop !== e.bTop);
    if (!edge) {
      step({ name: "B1r dragging a footprint: ratsnest follows, nets highlighted", ok: false, note: "no unrouted pad on an unlocked footprint" });
    } else {
      const fp = edge.aTop;
      const before = await ev(A, (k) => window.sharedcopper.collab.info(k), fp);
      await zoomTo(A, before.x, before.y, 15);
      const grab = await ev(A, async (k) => {
        const api = window.sharedcopper.collab;
        const i = await api.info(k);
        const st = document.getElementById("stage").getBoundingClientRect();
        const cands = [[i.x, i.y]];
        for (let gy = 1; gy < 8; gy++) for (let gx = 1; gx < 8; gx++) cands.push([i.bbox[0] + (i.bbox[2] * gx) / 8, i.bbox[1] + (i.bbox[3] * gy) / 8]);
        for (const [x, y] of cands) {
          const p = api.toClient(x, y);
          if (p.x < st.left + 5 || p.y < st.top + 5 || p.x > st.right - 5 || p.y > st.bottom - 5) continue;
          const h = await api.view.hitTest(p.x - st.left, p.y - st.top);
          if (h && h.top === k) return p;
        }
        return null;
      }, fp);
      const idle = await ev(A, () => window.sharedcopper.collab.moveFeedback());
      await A.page.mouse.click(grab.x, grab.y);
      await waitIn(A, () => window.sharedcopper.collab.tool.selection.length > 0, null, 5000);
      await A.page.mouse.move(grab.x, grab.y);
      await A.page.mouse.down();
      for (let i = 1; i <= 5; i++) await A.page.mouse.move(grab.x + i * 8, grab.y + i * 6);
      await waitIn(A, () => window.sharedcopper.collab.moveFeedback().then((f) => f.lines.length > 0), null, 5000).catch(() => {});
      const mid1 = await ev(A, () => window.sharedcopper.collab.moveFeedback());
      for (let i = 6; i <= 10; i++) await A.page.mouse.move(grab.x + i * 8, grab.y + i * 6);
      const key = (f) => JSON.stringify(f.lines.filter((l) => l.net === edge.net));
      await waitIn(A, (k) => window.sharedcopper.collab.moveFeedback().then((f) => JSON.stringify(f.lines.filter((l) => l.net === k.net)) !== k.was),
        { net: edge.net, was: key(mid1) }, 5000).catch(() => {});
      const mid2 = await ev(A, () => window.sharedcopper.collab.moveFeedback());
      await shot(A, "b1r-dragging");
      await A.page.mouse.up();
      await waitIn(B, ([k, x]) => window.sharedcopper.collab.info(k).then((i) => i.x !== x), [fp, before.x]);
      await waitIn(A, () => window.sharedcopper.collab.moveFeedback().then((f) => f.lines.length === 0), null, 5000).catch(() => {});
      const done = await ev(A, () => window.sharedcopper.collab.moveFeedback());
      const onNet = (f) => f.lines.some((l) => l.net === edge.net);
      const same = (h, g) => h.enabled === g.enabled && JSON.stringify(h.nets) === JSON.stringify(g.nets);
      step({ name: "B1r dragging a footprint: its ratsnest follows it, its nets are highlighted; both end on the drop",
        ok: idle.lines.length === 0 && onNet(mid1) && onNet(mid2) && key(mid1) !== key(mid2)
          && mid1.highlight.enabled && mid1.highlight.nets.includes(edge.net)
          && done.lines.length === 0 && same(done.highlight, idle.highlight),
        footprint: fp, net: edge.netName, lines: [mid1.lines.length, mid2.lines.length], highlight: [idle.highlight, mid1.highlight, done.highlight],
        ...(await converged("B1r")) });
    }
  }

  // ---- B1t: R and F while dragging a footprint, as in pcbnew's move: the footprint turns and flips
  // where it is dragged, its ratsnest keeps ending on its pads, and the drop is one change (one undo)
  {
    await A.page.keyboard.press("Escape");
    const unlocked = new Set((await ev(A, () => window.sharedcopper.collab.list("FOOTPRINT"))).filter((f) => !f.locked).map((f) => f.kiid));
    const edge = (await ratsnest(A)).find((e) => e.aType === "PAD" && e.net > 0 && unlocked.has(e.aTop) && e.aTop !== e.bTop);
    if (!edge) {
      step({ name: "B1t R and F while dragging a footprint", ok: false, note: "no unrouted pad on an unlocked footprint" });
    } else {
      const fp = edge.aTop;
      const start = await converged("before B1t");
      const before = await ev(A, (k) => window.sharedcopper.collab.info(k), fp);
      await zoomTo(A, before.x, before.y, 15);
      // Grab it by a pad (not one of its texts, which a press there would move alone)
      const grab = await ev(A, async (k) => {
        const api = window.sharedcopper.collab;
        const st = document.getElementById("stage").getBoundingClientRect();
        for (const pad of (await api.list("PAD")).filter((p) => p.parent === k)) {
          const p = api.toClient(pad.x, pad.y);
          if (p.x < st.left + 5 || p.y < st.top + 5 || p.x > st.right - 5 || p.y > st.bottom - 5) continue;
          const h = await api.view.hitTest(p.x - st.left, p.y - st.top);
          if (h && h.top === k) return p;
        }
        return null;
      }, fp);
      // Every local ratsnest line ends on one of the dragged footprint's pads, where they are now
      const linesOnPads = async () => {
        const f = await ev(A, () => window.sharedcopper.collab.moveFeedback());
        const pads = (await ev(A, () => window.sharedcopper.collab.list("PAD"))).filter((p) => p.parent === fp);
        const onPad = (q) => pads.some((p) => Math.hypot(p.x - q[0], p.y - q[1]) <= 2000);
        const off = f.lines.filter((l) => !onPad(l.a) && !onPad(l.b));
        return { lines: f.lines.length, off: off.length, example: off[0] ?? null };
      };
      const otherSide = before.layer === "B.Cu" ? "F.Cu" : "B.Cu";
      // The footprint selected (a click on a pad may take the pad), then dragged by its pad
      await ev(A, (k) => window.sharedcopper.collab.select([k]), fp);
      await waitIn(A, (k) => window.sharedcopper.collab.tool.selection.includes(k), fp, 5000);
      await A.page.mouse.move(grab.x, grab.y);
      await A.page.mouse.down();
      for (let i = 1; i <= 5; i++) await A.page.mouse.move(grab.x + i * 8, grab.y + i * 6);
      await waitIn(A, () => window.sharedcopper.collab.moveFeedback().then((f) => f.lines.length > 0), null, 5000).catch(() => {});
      const moving = await linesOnPads();
      const o0 = before.orientation;
      await A.page.keyboard.press("r");
      await waitIn(A, ([k, o]) => window.sharedcopper.collab.info(k).then((i) => i.orientation !== o), [fp, o0], 5000).catch(() => {});
      const rotatedAt = await ev(A, (k) => window.sharedcopper.collab.info(k), fp);
      for (let i = 6; i <= 10; i++) await A.page.mouse.move(grab.x + i * 8, grab.y + i * 6);
      await waitIn(A, (p) => window.sharedcopper.collab.info(p[0]).then((n) => n.x !== p[1] || n.y !== p[2]), [fp, rotatedAt.x, rotatedAt.y], 5000).catch(() => {});
      await A.page.waitForTimeout(100);
      const rotated = { ...(await linesOnPads()), orientation: (await ev(A, (k) => window.sharedcopper.collab.info(k), fp)).orientation };
      await shot(A, "b1t-rotated");
      await A.page.keyboard.press("f");
      await waitIn(A, ([k, l]) => window.sharedcopper.collab.info(k).then((i) => i.layer === l), [fp, otherSide], 5000).catch(() => {});
      const flippedAt = await ev(A, (k) => window.sharedcopper.collab.info(k), fp);
      for (let i = 11; i <= 14; i++) await A.page.mouse.move(grab.x + i * 8, grab.y + i * 6);
      await waitIn(A, (p) => window.sharedcopper.collab.info(p[0]).then((n) => n.x !== p[1] || n.y !== p[2]), [fp, flippedAt.x, flippedAt.y], 5000).catch(() => {});
      await A.page.waitForTimeout(100);
      const flipped = { ...(await linesOnPads()), layer: (await ev(A, (k) => window.sharedcopper.collab.info(k), fp)).layer };
      await shot(A, "b1t-flipped");
      await A.page.mouse.up();
      await waitIn(B, ([k, l]) => window.sharedcopper.collab.info(k).then((i) => i.layer === l), [fp, otherSide], 8000).catch(() => {});
      const dropped = await converged("B1t");
      const atBob = await ev(B, (k) => window.sharedcopper.collab.info(k), fp);
      const log = (await ev(A, () => window.sharedcopper.collab.session.log)).slice(-3);
      await A.page.keyboard.press("Control+z");
      const undone = await converged("B1t undo");
      const good = (s) => s.lines > 0 && s.off === 0;
      step({ name: "B1t R and F while dragging a footprint: it turns and flips in the drag, the ratsnest stays on its pads, one undo step",
        ok: good(moving) && good(rotated) && good(flipped) && ((rotated.orientation - o0 + 360) % 360) === 90 && flipped.layer === otherSide
          && atBob.layer === otherSide && dropped.converged && undone.hash === start.hash,
        footprint: fp, ref: before.reference, moving, rotated, flipped, orientation: [o0, rotated.orientation, atBob.orientation],
        undoneToStart: undone.hash === start.hash, log, ...undone });
    }
  }

  // ---- B1k: pcbnew's M and D from the keyboard: the footprint follows the pointer with no button held,
  //      a click drops it, Esc puts it back; D drags a footprint with the router, its tracks following
  {
    await A.page.evaluate(() => document.activeElement?.blur());
    await A.page.keyboard.press("Escape");
    const kbdMove = async (key, k, px, end) => {
      const i = await ev(A, (k) => window.sharedcopper.collab.info(k), k);
      await zoomTo(A, i.x, i.y, 15);
      await ev(A, (k) => window.sharedcopper.collab.select([k]), k);
      const p = await toClient(A, i.x, i.y);
      await A.page.mouse.move(p.x, p.y);
      await A.page.keyboard.press(key);
      await waitIn(A, () => !!window.sharedcopper.collab.tool.keyboardDragging, null, 5000).catch(() => {});
      const during = await ev(A, () => window.sharedcopper.collab.tool.keyboardDragging);
      for (let s = 1; s <= 10; s++) await A.page.mouse.move(p.x + (s * px) / 10, p.y + s * 2);
      await A.page.waitForTimeout(300);
      if (end === "click") await A.page.mouse.click(p.x + px, p.y + 20);
      else if (end === "force") {
        await A.page.keyboard.down("Control");
        await A.page.mouse.click(p.x + px, p.y + 20);
        await A.page.keyboard.up("Control");
      } else await A.page.keyboard.press("Escape");
      await waitIn(A, () => !window.sharedcopper.collab.tool.keyboardDragging, null, 5000).catch(() => {});
      await settle();
      return { before: i, during };
    };

    // M, then Esc: nothing changes
    const start = await converged("B1k start");
    const esc = await kbdMove("m", placed, 60, "esc");
    const escBack = await converged("B1k M Esc");
    step({ name: "B1k M: the footprint follows the pointer; Esc puts it back", ok: esc.during === "move" && escBack.hash === start.hash,
      during: esc.during, ...escBack });

    // M, then a click: it lands there, one undo step; Bob has it
    const depth = await ev(A, () => window.sharedcopper.collab.session.undoStack.length);
    const m = await kbdMove("m", placed, 60, "click");
    await waitIn(B, ([k, x]) => window.sharedcopper.collab.info(k).then((i) => i.x !== x), [placed, m.before.x]);
    const mAfter = await ev(B, (k) => window.sharedcopper.collab.info(k), placed);
    const mDx = mAfter.x - m.before.x;
    step({ name: "B1k M, then a click: the footprint lands at the pointer (one undo step); Bob has it",
      ok: mDx > 0 && mDx % 500000 === 0 && (await ev(A, () => window.sharedcopper.collab.session.undoStack.length)) === depth + 1,
      dx: mDx, dy: mAfter.y - m.before.y, ...(await converged("B1k M")) });

    // D on a footprint with tracks on its pads: the router's component drag, its tracks follow. Candidates
    // have a track's box corner inside theirs (most first); one with no track on a pad is undone, the next tried
    const tracks = (await ev(A, () => window.sharedcopper.collab.list("PCB_TRACK"))).filter((t) => !t.locked);
    const inside = (b, x, y) => x >= b[0] && y >= b[1] && x <= b[0] + b[2] && y <= b[1] + b[3];
    const corners = (b) => [[b[0], b[1]], [b[0] + b[2], b[1] + b[3]], [b[0] + b[2], b[1]], [b[0], b[1] + b[3]]];
    const hits = (f) => tracks.filter((t) => corners(t.bbox).some(([x, y]) => inside(f.bbox, x, y))).length;
    const fps = (await ev(A, () => window.sharedcopper.collab.list("FOOTPRINT")))
      .filter((f) => !f.locked && f.bbox[2] < 8e6 && f.bbox[3] < 8e6 && hits(f) > 0)
      .sort((a, b) => hits(b) - hits(a));
    let found = null;
    const tried = [];
    for (const fp of fps.slice(0, 6)) {
      const d = await kbdMove("d", fp.kiid, 40, "force");
      await waitIn(B, ([k, x]) => window.sharedcopper.collab.info(k).then((i) => i.x !== x), [fp.kiid, d.before.x], 8000).catch(() => {});
      const dAfter = await ev(B, (k) => window.sharedcopper.collab.info(k), fp.kiid);
      const group = await ev(A, () => window.sharedcopper.collab.session.lastOps.map((o) => ({ kind: o.kind, type: o.type, kiid: o.kiid })));
      const moved = dAfter.x !== d.before.x && group.some((o) => o.kiid === fp.kiid && o.kind === "modify");
      const followed = moved ? group.filter((o) => /PCB_TRACK|PCB_ARC|PCB_VIA/.test(o.type)).length : 0;
      tried.push({ ref: fp.reference, during: d.during, moved, followed });
      if (moved && followed) {
        found = { fp, d, dAfter, group, followed };
        break;
      }
      if (moved) {
        await A.page.keyboard.press("Control+z");
        await waitIn(B, ([k, x]) => window.sharedcopper.collab.info(k).then((i) => i.x === x), [fp.kiid, d.before.x], 8000).catch(() => {});
      }
    }
    if (!found) step({ name: "B1k D drags a footprint with the router, its tracks following", ok: false, tried });
    else {
      const { fp, d, dAfter, group, followed } = found;
      step({ name: "B1k D: the router drags the footprint, the tracks on its pads follow (one op group); Bob has it",
        ok: d.during === "drag", ref: fp.reference, dx: dAfter.x - d.before.x, followed, ops: group.length, tried,
        ...(await convergedRects("B1k D")) });
      await A.page.keyboard.press("Control+z");
      await waitIn(B, ([k, x]) => window.sharedcopper.collab.info(k).then((i) => i.x === x), [fp.kiid, d.before.x], 8000).catch(() => {});
      const undone = await convergedRects("B1k D undo");
      step({ name: "B1k Ctrl+Z takes back the footprint drag and its tracks", ok: (await ev(B, (k) => window.sharedcopper.collab.info(k), fp.kiid)).x === d.before.x, ...undone });
    }
    await A.page.keyboard.press("Escape");
  }

  // ---- B1p: auto-pan (KiCad's): while M moves a footprint, the pointer held near the canvas's right edge pans
  //      the view and the footprint keeps following it onto the board brought into view; Esc puts it back and
  //      the panning stops. The pointer at the edge with nothing in progress pans nothing.
  {
    await A.page.evaluate(() => document.activeElement?.blur());
    await A.page.keyboard.press("Escape");
    const i = await ev(A, (k) => window.sharedcopper.collab.info(k), placed);
    await zoomTo(A, i.x, i.y, 15);
    const st = await ev(A, () => {
      const r = document.getElementById("stage").getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, width: r.width };
    });
    const nmPerPx = 15e6 / st.width;
    const edgeX = st.right - 4;
    const p = await toClient(A, i.x, i.y);
    await A.page.mouse.move(edgeX, p.y);
    await A.page.waitForTimeout(400);
    const idle = await toClient(A, i.x, i.y);
    const start = await converged("B1p start");
    await ev(A, (k) => window.sharedcopper.collab.select([k]), placed);
    await A.page.mouse.move(p.x, p.y);
    await A.page.keyboard.press("m");
    await waitIn(A, () => !!window.sharedcopper.collab.tool.keyboardDragging, null, 5000).catch(() => {});
    for (let s = 1; s <= 10; s++) await A.page.mouse.move(p.x + ((edgeX - p.x) * s) / 10, p.y);
    await A.page.waitForTimeout(800);
    const panned = await toClient(A, i.x, i.y);
    // Without the pan the footprint could go no further right than the edge, (edgeX - p.x) px
    const reach = (edgeX - p.x) * nmPerPx;
    await waitIn(A, ([k, x]) => window.sharedcopper.collab.info(k).then((n) => n.x > x), [placed, i.x + reach + 1e6], 5000).catch(() => {});
    const moved = await ev(A, (k) => window.sharedcopper.collab.info(k), placed);
    await shot(A, "b1p-panned");
    await A.page.keyboard.press("Escape");
    await waitIn(A, () => !window.sharedcopper.collab.tool.keyboardDragging, null, 5000).catch(() => {});
    const stopped = await toClient(A, i.x, i.y);
    await A.page.waitForTimeout(300);
    const after = await toClient(A, i.x, i.y);
    await settle();
    const back = await converged("B1p Esc");
    step({ name: "B1p auto-pan: M near the canvas's edge pans the view, the footprint follows past the old edge; Esc stops it",
      ok: Math.abs(idle.x - p.x) < 1 && p.x - panned.x > 100 && moved.x - i.x > reach + 1e6 && Math.abs(after.x - stopped.x) < 0.5 &&
        back.hash === start.hash,
      idleShiftPx: idle.x - p.x, panPx: p.x - panned.x, footprintDx: moved.x - i.x, reachWithoutPan: Math.round(reach),
      driftAfterEscPx: after.x - stopped.x, ...back });
    await A.page.keyboard.press("Escape");
  }

  // ---- B2: R rotates, F flips the selected footprint (KiCad's keys)
  {
    await A.page.evaluate(() => document.activeElement?.blur());
    await ev(A, (k) => window.sharedcopper.collab.select([k]), placed);
    const o0 = (await ev(B, (k) => window.sharedcopper.collab.info(k), placed)).orientation;
    await A.page.keyboard.press("r");
    await waitIn(B, ([k, o]) => window.sharedcopper.collab.info(k).then((i) => i.orientation !== o), [placed, o0]);
    const o1 = (await ev(B, (k) => window.sharedcopper.collab.info(k), placed)).orientation;
    await A.page.keyboard.press("f");
    await waitIn(B, (k) => window.sharedcopper.collab.info(k).then((i) => i.layer === "B.Cu"), placed);
    step({ name: "B2 R rotates the footprint 90°, F flips it to B.Cu; Bob has both", ok: ((o1 - o0 + 360) % 360) === 90,
      orientation: [o0, o1], ...(await converged("B2")) });
  }

  // ---- B2r: the rotation angle (pcbnew's Editing Options): 45° in the Selection Filter panel, R turns by it,
  //      Shift+R back; remembered in the browser
  {
    await A.page.evaluate(() => document.activeElement?.blur());
    await ev(A, (k) => window.sharedcopper.collab.select([k]), placed);
    const o0 = (await ev(B, (k) => window.sharedcopper.collab.info(k), placed)).orientation;
    await A.page.click('#rotation-angle [data-angle="45"]');
    await A.page.evaluate(() => document.activeElement?.blur());
    await A.page.keyboard.press("r");
    await waitIn(B, ([k, o]) => window.sharedcopper.collab.info(k).then((i) => i.orientation !== o), [placed, o0]);
    const o1 = (await ev(B, (k) => window.sharedcopper.collab.info(k), placed)).orientation;
    const stored = await ev(A, () => localStorage.getItem("sharedcopper.rotationAngle"));
    const label = await ev(A, () => document.getElementById("prop-rot-ccw").textContent);
    await A.page.keyboard.press("Shift+R");
    await waitIn(B, ([k, o]) => window.sharedcopper.collab.info(k).then((i) => i.orientation === o), [placed, o0]);
    await A.page.click('#rotation-angle [data-angle="90"]');
    const turned = (o1 - o0 + 360) % 360;
    step({ name: "B2r rotation angle 45°: R turns the footprint 45°, Shift+R back; remembered; Bob has it",
      ok: (turned === 45 || turned === 315) && stored === "45" && label === "+45°", orientation: [o0, o1], stored, label,
      ...(await converged("B2r")) });
  }

  // ---- B3 + B4: a box drag (left to right) selects; Ctrl+C, then Ctrl+V pastes at the pointer
  {
    const fps = await ev(A, () => window.sharedcopper.collab.list("FOOTPRINT"));
    const minX = Math.min(...fps.map((f) => f.bbox[0])), minY = Math.min(...fps.map((f) => f.bbox[1]));
    const maxX = Math.max(...fps.map((f) => f.bbox[0] + f.bbox[2])), maxY = Math.max(...fps.map((f) => f.bbox[1] + f.bbox[3]));
    await zoomTo(A, (minX + maxX) / 2, (minY + maxY) / 2, ((maxX - minX) / 1e6) * 1.4);
    await ev(A, () => window.sharedcopper.collab.select([]));
    // From an empty corner of the canvas to its middle: a window selects what is inside
    const corner = await A.page.evaluate(async () => {
      const st = document.getElementById("stage").getBoundingClientRect();
      for (const [fx, fy] of [[0.02, 0.06], [0.98, 0.06], [0.02, 0.94], [0.98, 0.94]]) {
        const p = { x: st.width * fx, y: st.height * fy };
        if (!(await window.sharedcopper.collab.view.hitTest(p.x, p.y))) return { x: st.left + p.x, y: st.top + p.y, fx, fy, st };
      }
      return null;
    });
    if (!corner) throw new Error("no empty corner to start a selection box");
    const from = { x: corner.x, y: corner.y };
    const to = { x: corner.st.left + corner.st.width * 0.55, y: corner.st.top + corner.st.height * 0.55 };
    await A.page.mouse.move(from.x, from.y);
    await A.page.mouse.down();
    for (let i = 1; i <= 10; i++) await A.page.mouse.move(from.x + ((to.x - from.x) * i) / 10, from.y + ((to.y - from.y) * i) / 10);
    await A.page.waitForTimeout(100);
    await shot(A, "b3-box");
    await A.page.mouse.up();
    // The box's selection is the core's answer to its end
    await ev(A, () => window.sharedcopper.collab.view.inputSettled());
    const selected = await ev(A, () => window.sharedcopper.collab.tool.selection);
    step({ name: "B3 a box drag from empty space selects what is inside it", ok: selected.length > 0, selected: selected.length,
      direction: corner.fx < 0.5 ? "window" : "crossing" });

    // Copy one footprint (the placed one) and paste it at the pointer
    await A.page.waitForTimeout(300); // the box selection's own select has landed
    await ev(A, (k) => window.sharedcopper.collab.select([k]), placed);
    await waitIn(A, (k) => window.sharedcopper.collab.tool.selection.join() === k, placed);
    const n0 = await count(B, "FOOTPRINT");
    await A.page.keyboard.press("Control+c");
    await waitIn(A, () => /Copied/.test(document.getElementById("status").textContent), null, 5000).catch(() => {});
    result.b4 = { afterCopy: await ev(A, () => document.getElementById("status").textContent),
      selection: await ev(A, () => window.sharedcopper.collab.tool.selection), active: await ev(A, () => document.activeElement?.tagName) };
    const at = await toClient(A, minX + (maxX - minX) * 0.2, minY + (maxY - minY) * 0.2);
    await A.page.mouse.move(at.x, at.y, { steps: 4 });
    // pcbnew's paste: the copy follows the pointer until a click; Esc takes it away, nothing sent
    const pasteHeld = async () => {
      await A.page.keyboard.press("Control+v");
      await waitIn(A, (n) => window.sharedcopper.collab.list("FOOTPRINT").then((l) => l.length === n + 1), n0, 5000).catch(() => {});
      for (let s = 1; s <= 6; s++) await A.page.mouse.move(at.x + s * 6, at.y + s * 4);
      await A.page.waitForTimeout(300);
      return { following: await ev(A, () => window.sharedcopper.collab.tool.keyboardDragging), atBob: await count(B, "FOOTPRINT") };
    };
    const esc = await pasteHeld();
    await A.page.keyboard.press("Escape");
    await waitIn(A, (n) => window.sharedcopper.collab.list("FOOTPRINT").then((l) => l.length === n), n0, 5000).catch(() => {});
    const escAfter = await count(A, "FOOTPRINT");
    step({ name: "B4 Ctrl+V: the copy follows the pointer (Bob doesn't have it yet); Esc takes it away",
      ok: esc.following === "move" && esc.atBob === n0 && escAfter === n0, ...esc, escAfter, ...(await converged("B4 Esc")) });
    const held = await pasteHeld();
    await A.page.mouse.click(at.x + 36, at.y + 24);
    await waitIn(A, () => !window.sharedcopper.collab.tool.keyboardDragging, null, 5000).catch(() => {});
    result.b4.afterPaste = await ev(A, () => document.getElementById("status").textContent);
    result.b4.log = (await ev(A, () => window.sharedcopper.collab.session.log)).slice(-2);
    await waitIn(B, (n) => window.sharedcopper.collab.list("FOOTPRINT").then((l) => l.length === n + 1), n0);
    // (a zone the copy lands in is refilled in the same change)
    const group = await ev(A, async () => {
      const api = window.sharedcopper.collab;
      const zones = new Set((await api.list("ZONE")).map((z) => z.kiid));
      return api.session.lastOps.filter((o) => !zones.has(o.kiid)).map((o) => o.kind);
    });
    step({ name: "B4 Ctrl+C / Ctrl+V, a click: the copy lands there in one change (KiCad's clipboard format); Bob has it",
      ok: held.following === "move" && held.atBob === n0 && group.filter((k) => k === "add").length === 1 && !group.includes("modify"),
      group, ...(await converged("B4")) });
    await A.page.keyboard.press("Control+z");
    await waitIn(B, (n) => window.sharedcopper.collab.list("FOOTPRINT").then((l) => l.length === n), n0);
    step({ name: "B4 Ctrl+Z removes the pasted copy", ...(await converged("B4 undo")) });
  }

  // ---- B5: a track's width in the track panel
  {
    const tracks = await ev(A, () => window.sharedcopper.collab.list("PCB_TRACK"));
    const t = tracks.find((x) => !x.locked);
    await ev(A, (k) => window.sharedcopper.collab.select([k]), t.kiid);
    await waitIn(A, () => !document.getElementById("track-props").hidden);
    await A.page.fill("#prop-width", "0.3");
    await A.page.keyboard.press("Tab");
    await waitIn(B, (k) => window.sharedcopper.collab.info(k).then((i) => i.width === 300000), t.kiid);
    step({ name: "B5 Alice sets a track's width to 0.3 mm in the track panel; Bob has it", ...(await converged("B5")) });
  }

  result.unroutedEnd = (await ratsnest(A)).length;
  const t = await ev(A, () => window.sharedcopper.collab.route.timings);
  const stats = (xs) => {
    const s = [...xs].sort((p, q) => p - q);
    return s.length ? { n: s.length, median: +s[Math.floor(s.length / 2)].toFixed(1), p90: +s[Math.floor(s.length * 0.9)].toFixed(1), max: +s[s.length - 1].toFixed(1) } : null;
  };
  for (const kind of [...new Set(t.map((x) => x.kind))]) result.timings[kind] = stats(t.filter((x) => x.kind === kind).map((x) => x.ms));
  const lat = (await ev(B, () => window.sharedcopper.collab.session.latencies)).filter((l) => l.kind === "peer");
  result.timings.peerApplied = stats(lat.map((l) => l.ms));

  step({ name: "final convergence", ...(await converged("final")) });

  // ---- downloads: native (the server's canonical save) and for KiCad 10.0
  const res = await fetch(`${base}/api/doc/demo/save`);
  await writeFile(join(out, "final.kicad_pcb"), Buffer.from(await res.arrayBuffer()));
  const v10 = await fetch(`${base}/api/boards/demo/download?format=kicad10&force=1`);
  await writeFile(join(out, "download.kicad_pcb"), Buffer.from(await v10.arrayBuffer()));
  result.download = { status: v10.status, seq: v10.headers.get("x-sharedcopper-seq") };
  await shot(A, "r9-final");
  await shot(B, "r9-final");
} catch (e) {
  result.error = String(e.stack || e);
  console.error(result.error);
  for (const c of [A, B]) await shot(c, "error").catch(() => {});
}

for (const c of [A, B]) {
  result[`log${c.name}`] = await ev(c, () => window.sharedcopper.collab?.session.log ?? []).catch(() => []);
  result[`console${c.name}`] = c.logs.filter((l) => /error|warn/i.test(l)).slice(-20);
}
result.serverLog = serverLog.join("").split("\n").slice(-20);
result.ok = !result.error && result.steps.every((s) => s.ok);
await writeFile(join(out, "results.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ok: result.ok, error: result.error, timings: result.timings, steps: result.steps.map((s) => [s.name, s.ok]) }));
await browser.close();
server.kill("SIGTERM");
process.exit(result.ok ? 0 : 1);
