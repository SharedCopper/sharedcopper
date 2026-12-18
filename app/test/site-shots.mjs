// SPDX-License-Identifier: AGPL-3.0-or-later
// Screenshots and clips for the public website (sharedcopper.com), staged on purpose rather than taken from the test
// suites. The document server (data dir) and two signed-in headless Chromium pages, "Alex" and "Riley" (made-up names,
// no real person, example.com accounts that never show), on one project: KiCad's public pic_programmer demo (board and
// schematic). Nothing opens on any screen. Viewport 1680×1050 (--viewport) at deviceScaleFactor 2, lossless PNG: the
// header shows the project's name whole there (the run fails if it is cut short). F.Fab and B.Fab are hidden on every
// board (their reference and value text doubles the silkscreen's).
// Each shot has a dark twin (<name>-dark.png), taken right after it in the same state with the system's dark theme
// (prefers-color-scheme): the site shows those to dark-mode visitors. A dark frame with the light header fails the run.
//
//   hero-light.png, hero-dark.png  Alex's board page while Riley routes a connection: Riley's cursor at the router's
//                    head in open copper, their route in progress, both avatars in the header, DRC run on the server
//                    just before (0 violations; 1 unconnected: the connection Riley is routing). (Staging: Riley rips
//                    up one two-pad net's tracks on the front copper, across open board; then re-routes it along the
//                    old path by mouse from U2's end and stops 55% along; then finishes it.)
//   history-compare.png            the ripped-up version compared with the live board: Riley's hand-routed tracks (added)
//                    and Alex's new value on R20 (changed), zoomed to the changes, Layers and Selection Filter collapsed so
//                    History shows whole (the value edited with zone refill off: see ISSUES.md); DRC run again first (0 and 0). Then every staging edit is
//                    undone, and DRC is 0 and 0 again.
//   fab-outputs-light.png          Fabrication Outputs: Gerbers, the board's plot settings off so the plot options show,
//                    the board zoomed to fill the frame behind it; cropped to 960×600 around the dialog (then generated:
//                    the zip downloads)
//   update-pcb-light.png           Split on Alex's screen, the left dock's cards collapsed, both halves tight on LED D8:
//                    Riley gave it a smaller footprint in the schematic (LED_D5.0mm to LED_D3.0mm, the same pads), and
//                    Alex's Update PCB lists that change alone (the demo's own differences applied first), Alex's
//                    pointer on Update PCB
// Every frame is checked for text that must not ship (the old product name, hosts, emails, error banners): the
// findings go to results.json, and any of them fails the run.
//
// --clips a,b,c also records looping clips of three scenes (site-clips.mjs: frames at 2×, light and dark), into
// <out>/clips/<name>-<theme>/%05d.png. The site shows the first frame as a still (and alone, for reduced motion), then
// fades the clip in over it: each clip begins on the shot's state. Each cycle is rehearsed once unrecorded, then
// recorded, so it begins in the state it ends in, and the run fails unless its last frame is its first, byte for
// byte. A page's own pointer is drawn as an arrow. Frames are taken once a step has settled (the server's DRC, an
// update's round trip): the clips skip the waits.
//   a  hero         Riley routes on to the far pad, holds on the finished track (DRC 0 and 0), undoes it, and routes
//                   it again from U2 to the head (the whole route about 3.7 s); Alex's pointer circles in open copper
//   b  update-pcb   Alex clicks Update PCB and D8's footprint swaps on the board; the pointer goes to it, holds; undone,
//                   previewed again, and the pointer back on the button
//   c  history-compare  in the compare: hold, Back to live, then Compare with live again from the version's ⋯ menu
// The hero clip adds versions to the board's history (the route and its undo): record it in a run of its own, so
// the history panel in (c) is as in the still.
//
//   node site-shots.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --fplib <dir> --symlib <dir>
//                       --app <dist> --demos <kicad demos dir> --out <dir> [--renderer webgpu|cairo] [--viewport WxH]
//                       [--clips a,b,c]
import { spawn } from "node:child_process";
import { copyFile, mkdir, readdir, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { Clip, addPointer, removePointer, pointTo, ease } from "./site-clips.mjs";
import { testAccount } from "../../server/test/test-org.ts";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const demos = opt("demos");
const renderer = opt("renderer", "webgpu");
const port = Number(opt("port", "8791"));
const serverPath = opt("server");
const { zipSync } = createRequire(serverPath)("fflate");
const PROJECT = "pic_programmer";
const [vw, vh] = opt("viewport", "1680x1050").split("x").map(Number);
const VIEWPORT = { width: vw, height: vh };
const SCALE = 2;
const CLIPS = new Set((opt("clips", "") ?? "").split(",").filter(Boolean));
for (const c of CLIPS) if (!["a", "b", "c"].includes(c)) throw new Error(`--clips: no clip "${c}" (a, b, c)`);
const clipsDir = join(out, "clips");

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const dataDir = join(out, "data");

// ---- Accounts: Alex owns the org the project lives in ("alex"), Riley edits in it
const alex = testAccount(dataDir, { login: "alex", name: "Alex" });
const riley = testAccount(dataDir, { login: "riley", name: "Riley", role: "editor", in: alex.org });

const server = spawn(
  process.execPath,
  [serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--fplib", opt("fplib"), "--symlib", opt("symlib"), "--app", opt("app"),
    "--port", String(port), "--data", dataDir, "--public-repos", "deny"],
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SHAREDCOPPER_REVISION: "site-shots", QUOTAS: "off", AI: "off" } },
);
const serverLog = [];
server.stdout.on("data", (d) => serverLog.push(String(d)));
server.stderr.on("data", (d) => serverLog.push(String(d)));
await new Promise((resolve, reject) => {
  const t = setInterval(() => {
    if (serverLog.join("").includes("listening on")) {
      clearInterval(t);
      resolve();
    }
  }, 50);
  server.on("exit", (code) => reject(new Error(`server exited ${code}: ${serverLog.join("")}`)));
  setTimeout(() => reject(new Error(`server did not start: ${serverLog.join("")}`)), 60000);
});
const base = `http://127.0.0.1:${port}`;

const result = { renderer, viewport: VIEWPORT, deviceScaleFactor: SCALE, steps: [], shots: {}, clips: {}, leaks: [] };
const browser = await chromium.launch({ headless: true, args: renderer === "webgpu" ? WEBGPU_FLAGS : [] });
result.browser = `chromium ${browser.version()}`;
const note = (name, extra = {}) => {
  result.steps.push({ name, ...extra });
  console.error(`ok   ${name}${Object.keys(extra).length ? " " + JSON.stringify(extra).slice(0, 400) : ""}`);
};
const logs = [];

/** Playwright context options signed in as @a who (as test-org.ts's signedIn does). */
const signedInAs = (who, options) => ({
  ...options,
  storageState: {
    cookies: who.cookie.split(/;\s*/).flatMap((c) => {
      const eq = c.indexOf("=");
      return ["127.0.0.1", "localhost"].map((domain) => ({ name: c.slice(0, eq), value: c.slice(eq + 1), domain, path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" }));
    }),
    origins: [],
  },
});

let projectUrl = "";
let projectId = "";
let boardId = "";

async function open(who) {
  const ctx = await browser.newContext(signedInAs(who, { viewport: VIEWPORT, deviceScaleFactor: SCALE, colorScheme: "light", acceptDownloads: true, locale: "en-US", timezoneId: "America/Los_Angeles" }));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${who.name} pageerror: ${e.message}`));
  page.on("console", (m) => /error|warn/i.test(m.type()) && logs.push(`${who.name} ${m.type()}: ${m.text()}`));
  await page.goto(`${base}${projectUrl}?renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.project?.pane?.view?.camera && window.sharedcopper.project.session && window.sharedcopper.collab?.session?.connected, null, { timeout: 180000 });
  const drawnWith = await page.evaluate(() => window.sharedcopper.rendererInfo?.());
  if (drawnWith?.renderer !== renderer) throw new Error(`${who.name}: asked for ${renderer}, drawn with ${JSON.stringify(drawnWith)}`);
  await page.waitForTimeout(300);
  return { ctx, page, name: who.name };
}

const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
async function waitIn(p, fn, arg, timeout = 30000) {
  const t = Date.now();
  while (!(await p.page.evaluate(fn, arg))) {
    if (Date.now() - t > timeout) throw new Error(`timed out in ${p.name} waiting for ${String(fn).slice(0, 160)}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
const boardSeq = async () => (await (await fetch(`${base}/api/boards/${boardId}`, { headers: { cookie: alex.cookie } })).json()).seq;
/** Both pages have applied everything the server sequenced on the board and the schematic. */
async function settle(pages) {
  const seq = await boardSeq();
  for (const p of pages) {
    await ev(p, () => Promise.all([window.sharedcopper.project.session.settled(20000), window.sharedcopper.collab.session.settled(20000)]));
    await p.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq >= s, seq, { timeout: 30000 });
  }
}

// ---- What must not ship: checked on every frame
const FORBIDDEN = [
  [/kicad\s*web/i, "the old product name"],
  [/tomsawyerlabs/i, "an internal host"],
  [/sentinel/i, "an internal host"],
  [/127\.0\.0\.1|localhost/i, "a local address"],
  [/@example\.com|[\w.+-]+@[\w-]+\.[\w.]+/, "an email address"],
  [/\bfailed\b|exception|uncaught|stack trace/i, "an error message"],
];
/** What's on @a p's screen that must not ship: { leaks, popups }. */
async function scan(p) {
  const found = await ev(p, () => {
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none" && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
    };
    const texts = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n.textContent.trim();
      if (t && n.parentElement && visible(n.parentElement)) texts.push(t);
    }
    // Toasts, alerts and banners on screen, whatever they say
    const popups = [...document.querySelectorAll("[role=alert], [role=status], .toast, .banner, .error")]
      .filter((e) => visible(e) && e.textContent.trim())
      .map((e) => `${e.id || e.className}: ${e.textContent.trim().slice(0, 160)}`);
    return { texts, popups };
  });
  const leaks = [];
  for (const t of found.texts) for (const [re, what] of FORBIDDEN) if (re.test(t)) leaks.push(`${what}: ${JSON.stringify(t.slice(0, 160))}`);
  return { leaks, popups: found.popups };
}
async function audit(p, file) {
  const { leaks, popups } = await scan(p);
  result.shots[file] = { ...(result.shots[file] ?? {}), popups };
  if (leaks.length) result.leaks.push({ file, leaks });
}
/** A full-page PNG of @a p, audited. @a park: the pointer off the page first (no hover states or tooltips; not on
 *  a page whose pointer is part of the scene: it is that user's cursor on the other pages). The status bar's last
 *  message is cleared first ("2 sheets loaded in 180 ms", "Downloaded …": about an earlier step, not the scene). */
async function shot(p, file, { park = true, clip } = {}) {
  if (park) await p.page.mouse.move(0, 0, { steps: 1 }).catch(() => {});
  await ev(p, () => (document.getElementById("status").textContent = ""));
  await p.page.waitForTimeout(400);
  await p.page.screenshot({ path: join(out, file), type: "png", clip });
  await audit(p, file);
  console.error(`shot ${file}`);
}

/** @a file's dark twin (<name>-dark.png): the same state with the system's dark theme, then light again. Fails if the
 *  header's colour doesn't change. */
async function darkShot(p, file, opts) {
  const header = () => ev(p, () => getComputedStyle(document.querySelector(".toolbar")).backgroundColor);
  const light = await header();
  await p.page.emulateMedia({ colorScheme: "dark" });
  await p.page.waitForTimeout(300);
  const dark = await header();
  (result.chrome ??= {})[file] = { light, dark };
  if (dark === light) throw new Error(`${file}: the dark frame has the light header (${light})`);
  await shot(p, file, opts);
  await p.page.emulateMedia({ colorScheme: "light" });
  await p.page.waitForTimeout(300);
}

async function walk(dir) {
  const files = {};
  async function go(d) {
    for (const name of await readdir(d)) {
      const p = join(d, name);
      if ((await stat(p)).isDirectory()) await go(p);
      else files[relative(dir, p).split("\\").join("/")] = await readFile(p);
    }
  }
  await go(dir);
  return files;
}

/** Centre the board canvas on (cx, cy) nm, @a nmPerPx nanometres per CSS pixel. */
const boardView = (p, cx, cy, nmPerPx) =>
  ev(p, ([cx, cy, k]) => {
    const st = document.getElementById("stage").getBoundingClientRect();
    return window.sharedcopper.collab.view.setViewport(cx - (st.width / 2) * k, cy - (st.height / 2) * k, k);
  }, [cx, cy, nmPerPx]);
const toClient = (p, [x, y]) => ev(p, ([x, y]) => window.sharedcopper.collab.toClient(x, y), [x, y]);

/** A net reference in the board file: `(net "name")`, or `(net 5 "name")` in older formats. */
const NET = String.raw`\(net (?:\d+ )?"((?:[^"\\]|\\.)*)"\)`;

/** The board's segments (start, end, layer, net, uuid) from its file, in nm. */
function segments(text) {
  const nm = (v) => Math.round(Number(v) * 1e6);
  const re = new RegExp(String.raw`\(segment\s+\(start (\S+) (\S+)\)\s+\(end (\S+) (\S+)\)\s+\(width \S+\)\s+\(layer "([^"]+)"\)\s+${NET}\s+\(uuid "([^"]+)"\)`, "g");
  return [...text.matchAll(re)].map((m) => ({ a: [nm(m[1]), nm(m[2])], b: [nm(m[3]), nm(m[4])], layer: m[5], net: m[6], kiid: m[7] }));
}

/** Distance from @a q to the segment @a a–@a b (nm). */
function toSegment(q, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = dx || dy ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy);
}

/**
 * A two-pad net routed with one chain of segments on one layer, no vias or arcs: what Riley rips up and routes again.
 * Returns its segments' kiids and the chain's vertices from one pad to the other (the chain's ends are the pads').
 * (Pads are footprints' children, not listed as board items: they are counted from the board file.)
 * Preferred: on the front copper (drawn above the back layer's ground pour, so the route in progress reads at a
 * glance), across open board (few other tracks or footprints beside it), about 30 mm long.
 */
async function pickNet(p) {
  const text = await ev(p, () => window.sharedcopper.collab.boardText());
  const fpBoxes = (await ev(p, () => window.sharedcopper.collab.list("FOOTPRINT"))).map((f) => f.bbox);
  const all = segments(text);
  // Each pad's, via's and arc's own block (KiCad's formatter: a block closes on its own line at its indent)
  const netsIn = (re) => [...text.matchAll(re)].map((m) => new RegExp(NET).exec(m[0])?.[1]).filter(Boolean);
  const padsOf = new Map();
  for (const n of netsIn(/^(\t+)\(pad "[\s\S]*?^\1\)/gm)) padsOf.set(n, (padsOf.get(n) ?? 0) + 1);
  if (!padsOf.size) throw new Error("no pad nets found in the board file (its format changed?)");
  const skip = new Set(netsIn(/^(\t+)\((?:via|arc)\b[\s\S]*?^\1\)/gm));
  const byNet = new Map();
  for (const s of segments(text)) {
    if (!byNet.has(s.net)) byNet.set(s.net, []);
    byNet.get(s.net).push(s);
  }
  const key = ([x, y]) => `${Math.round(x / 5000)},${Math.round(y / 5000)}`;
  const candidates = [];
  for (const [net, segs] of byNet) {
    if (!net || padsOf.get(net) !== 2 || skip.has(net) || new Set(segs.map((s) => s.layer)).size !== 1) continue;
    const deg = new Map();
    for (const s of segs) for (const e of [s.a, s.b]) deg.set(key(e), (deg.get(key(e)) ?? 0) + 1);
    const ends = [...deg].filter(([, d]) => d === 1).map(([k]) => k);
    if (ends.length !== 2 || [...deg.values()].some((d) => d > 2)) continue;
    const pt = (k) => segs.flatMap((s) => [s.a, s.b]).find((e) => key(e) === k);
    const [startKey] = ends;
    const left = new Set(segs);
    const verts = [pt(startKey)];
    let at = startKey;
    while (left.size) {
      const s = [...left].find((x) => key(x.a) === at || key(x.b) === at);
      if (!s) break;
      left.delete(s);
      const next = key(s.a) === at ? s.b : s.a;
      verts.push(next);
      at = key(next);
    }
    if (left.size) continue;
    const length = segs.reduce((n, s) => n + Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]), 0);
    // How crowded its path is: points every 0.5 mm (but the 3 mm at each pad) with another net's track within 1 mm,
    // or inside a footprint
    let along = 0, samples = 0, crowded = 0;
    for (let i = 0; i + 1 < verts.length; i++) {
      const [a, b] = [verts[i], verts[i + 1]];
      const leg = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (let d = 0; d < leg; d += 0.5e6) {
        const at = along + d;
        if (at < 3e6 || at > length - 3e6) continue;
        const q = [a[0] + ((b[0] - a[0]) * d) / leg, a[1] + ((b[1] - a[1]) * d) / leg];
        samples++;
        const nearTrack = all.some((s) => s.net !== net && toSegment(q, s.a, s.b) < 1e6);
        const inFootprint = fpBoxes.some(([x, y, w, h]) => q[0] > x && q[0] < x + w && q[1] > y && q[1] < y + h);
        if (nearTrack || inFootprint) crowded++;
      }
      along += leg;
    }
    const crowd = samples ? crowded / samples : 1;
    // Long enough to read at the hero's zoom, short enough to stay in one area; the front layer; open board
    const score = Math.abs(length - 30e6) / 1e6 + (segs[0].layer === "F.Cu" ? 0 : 50) + crowd * 40 + (verts.length > 8 ? 10 : 0);
    candidates.push({ net, layer: segs[0].layer, kiids: segs.map((s) => s.kiid), verts, length, crowd: Math.round(crowd * 100) / 100, score });
  }
  candidates.sort((x, y) => x.score - y.score);
  if (!candidates.length) throw new Error("no two-pad net routed with one chain of segments");
  return { pick: candidates[0], others: candidates.slice(1, 6).map((c) => [c.net, c.layer, Math.round(c.length / 1e5) / 10, c.verts.length, c.crowd]) };
}

/** The board's extent (footprints and tracks), nm. */
async function boardBox(p) {
  const items = [...(await ev(p, () => window.sharedcopper.collab.list("FOOTPRINT"))), ...(await ev(p, () => window.sharedcopper.collab.list("PCB_TRACK")))];
  const x0 = Math.min(...items.map((i) => i.bbox[0])), y0 = Math.min(...items.map((i) => i.bbox[1]));
  const x1 = Math.max(...items.map((i) => i.bbox[0] + i.bbox[2])), y1 = Math.max(...items.map((i) => i.bbox[1] + i.bbox[3]));
  return [x0, y0, x1 - x0, y1 - y0];
}

/** Run DRC on the server from @a p's page and wait for both pages to have the result for the current seq. @a quiet:
 *  through the page's API rather than a click on DRC (between a clip's frames: the pointer stays where it is). */
async function runDrc(p, pages, { quiet = false } = {}) {
  const seq = await boardSeq();
  if (quiet) await ev(p, () => void window.sharedcopper.collab.session.runDrc());
  else {
    // (DRC opens the Design Rules Checker; Run on Server starts the job)
    if (await p.page.locator("#drc-panel").isHidden()) await p.page.click("#drc");
    await p.page.click('#drc-panel button:text-is("Run on Server")');
  }
  for (const q of pages) await waitIn(q, (s) => window.sharedcopper.collab.session.drc?.seq >= s && window.sharedcopper.collab.session.job?.status !== "running", seq, 180000);
  return ev(p, () => {
    const d = window.sharedcopper.collab.session.drc;
    const kinds = {};
    for (const m of d.markers) {
      const k = m.type ?? m.code ?? m.errorCode ?? m.title ?? JSON.stringify(m).slice(0, 80);
      kinds[k] = (kinds[k] ?? 0) + 1;
    }
    return { seq: d.seq, violations: d.violations, unconnected: d.unconnected, markers: d.markers.length, kinds, sample: d.markers.slice(0, 3) };
  });
}

/** @a p's Update PCB from Schematic panel shown and previewed, listing errors and actions only (its Warnings and Infos
 *  chips off), and the dock scrolled to the panel's heading. @a ref: a part the list must name. Chips are clicked
 *  through the DOM: the page's pointer stays where it is. */
async function previewUpdate(p, ref) {
  await ev(p, () => window.sharedcopper.project.updatePcb.show());
  await p.page.waitForFunction(() => window.sharedcopper.project.updatePcb.last, null, { timeout: 60000 });
  await ev(p, () => window.sharedcopper.project.updatePcb.preview());
  await p.page.waitForTimeout(600);
  const shown = await ev(p, (ref) => {
    const panel = document.getElementById("sch-update-pcb");
    for (const [sev, on] of [["error", true], ["warning", false], ["action", true], ["info", false]]) {
      const chip = panel.querySelector(`.chip[data-severity="${sev}"]`);
      if (chip && (chip.getAttribute("aria-pressed") === "true") !== on) chip.click();
    }
    const dock = document.getElementById("sheets-panel");
    dock.scrollTop += panel.getBoundingClientRect().top - dock.getBoundingClientRect().top;
    const d = dock.getBoundingClientRect();
    const inView = (el) => {
      const r = el.getBoundingClientRect();
      return r.height > 0 && r.top >= d.top && r.bottom <= d.bottom;
    };
    const lines = [...panel.querySelectorAll(".report-lines li")].filter((li) => li.getClientRects().length);
    const mine = lines.find((li) => li.textContent.includes(ref));
    return {
      lines: lines.map((li) => li.textContent.trim()),
      heading: inView(panel.querySelector("h3, .panel-head") ?? panel),
      button: inView(panel.querySelector(".primary-btn")),
      listed: !!mine && inView(mine),
    };
  }, ref);
  if (!shown.heading || !shown.button || !shown.listed) throw new Error(`${p.name}: Update PCB's heading, button and ${ref}'s change don't all show: ${JSON.stringify(shown)}`);
  await p.page.waitForTimeout(300);
  return shown;
}

/** Layers @a names hidden on @a p's board (their checkboxes in the Layers panel, through the DOM). */
async function hideLayers(p, names) {
  const done = await ev(p, (names) => {
    const done = [];
    for (const box of document.querySelectorAll("#layers-panel input[type=checkbox][data-layer]")) {
      const row = box.closest("label, li, .layer-row") ?? box.parentElement;
      const name = names.find((n) => new RegExp(`(^|\\s)${n.replace(".", "\\.")}(\\s|$)`).test(row.textContent.trim()));
      if (!name) continue;
      if (box.checked) {
        box.checked = false;
        box.dispatchEvent(new Event("change"));
      }
      done.push(name);
    }
    return done;
  }, names);
  if (names.some((n) => !done.includes(n))) throw new Error(`${p.name}: no ${names.filter((n) => !done.includes(n))} in the Layers panel (${done})`);
  await p.page.waitForTimeout(300);
  return done;
}

/** @a p's panels @a ids collapsed (their toggles, through the DOM); returns which are. */
const collapse = (p, ids) =>
  ev(p, (ids) => {
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el && !el.hidden && !el.classList.contains("collapsed")) el.querySelector(".panel-toggle")?.click();
    }
    return Object.fromEntries(ids.map((id) => [id, document.getElementById(id)?.classList.contains("collapsed") ?? null]));
  }, ids);

/** The project's name whole in @a p's header (not cut to an ellipsis). */
async function headerWhole(p, where) {
  const names = await ev(p, () => [...document.querySelectorAll("#board-name, #project-name")].filter((e) => e.textContent && e.getClientRects().length).map((e) => ({ id: e.id, text: e.textContent, cut: e.scrollWidth > e.clientWidth })));
  if (!names.length || names.some((n) => n.cut)) throw new Error(`${where}: the header doesn't show the project's name whole: ${JSON.stringify(names)}`);
  return names;
}

// ---- Clips (--clips)
const clips = {};
/** A clip of @a p's page: before each frame, @a ready(), the status bar's message cleared, and two animation frames. */
async function clip(p, name, ready = async () => {}, { dry = false } = {}) {
  const c = new Clip({
    page: p.page,
    dir: clipsDir,
    name,
    dry,
    scan: () => scan(p),
    ready: async () => {
      await ready();
      await ev(p, () => (document.getElementById("status").textContent = ""));
      await ev(p, () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      await p.page.waitForTimeout(120);
    },
  });
  await c.init();
  if (!dry) clips[name] = c;
  return c;
}
/** @a cycle(clip) twice: rehearsed (no frames taken), then recorded. The scene's state settles in the rehearsal (a
 *  list's scroll, a view a step moves), so the recorded cycle begins in the state it ends in, and the clip loops. */
async function record(p, name, ready, cycle) {
  await cycle(await clip(p, name, ready, { dry: true }));
  const c = await clip(p, name, ready);
  await cycle(c);
  return c;
}
/** @a frames frames of @a p's pointer gliding (eased) from @a a to @a b. */
const glideClip = (c, p, a, b, frames) =>
  c.tween(frames, (t) => {
    const e = ease(t);
    return pointTo(p.page, a.x + (b.x - a.x) * e, a.y + (b.y - a.y) * e);
  });
/** @a viewer's board page shows @a from's cursor and route as @a from last sent them. (A cursor is sent at most every
 *  30 ms: a clip's moves are further apart, so the last one was sent.) */
async function syncPresence(from, viewer) {
  await from.page.waitForTimeout(60);
  const want = await ev(from, () => {
    const m = window.sharedcopper.collab.session.myPresence;
    return JSON.stringify({ c: m.cursor ?? null, r: m.route ?? null });
  });
  await waitIn(viewer, ([name, want]) => {
    const p = [...window.sharedcopper.collab.session.peers.values()].find((p) => p.name === name);
    return !!p && JSON.stringify({ c: p.presence.cursor ?? null, r: p.presence.route ?? null }) === want;
  }, [from.name, want], 10000);
}

let A = null;
let S = null;
try {
  // ---- The project: KiCad's pic_programmer demo, uploaded by Alex into their org
  {
    const files = await walk(join(demos, PROJECT));
    // The footprint library checks set to Ignore (Board Setup > Violation Severity): they check the footprints
    // against the libraries the server's DRC has configured, not the board (history-report.ts's LIBRARY), and
    // report every official-library footprint there. Desktop KiCad 10 finds no errors on this board.
    const pro = JSON.parse(new TextDecoder().decode(files[`${PROJECT}.kicad_pro`]));
    const sev = (pro.board.design_settings.rule_severities ??= {});
    Object.assign(sev, { lib_footprint_issues: "ignore", lib_footprint_mismatch: "ignore" });
    files[`${PROJECT}.kicad_pro`] = new TextEncoder().encode(JSON.stringify(pro, null, 2) + "\n");
    const zip = zipSync(Object.fromEntries(Object.entries(files).map(([p, d]) => [`${PROJECT}/${p}`, d])));
    const form = new FormData();
    form.append("zip", new Blob([zip]), `${PROJECT}.zip`);
    form.append("by", "Alex");
    form.set("org", alex.org);
    const up = await fetch(`${base}/api/projects`, { method: "POST", body: form, headers: { cookie: alex.cookie } });
    const meta = await up.json();
    if (!up.ok) throw new Error(`upload failed: ${JSON.stringify(meta)}`);
    ({ id: projectId, url: projectUrl, board: boardId } = meta);
    note("uploaded", { projectUrl, files: Object.keys(files).length });
  }
  A = await open(alex);
  S = await open(riley);
  const both = [A, S];
  for (const p of both) await ev(p, () => window.sharedcopper.project.setMode("board"));
  // The project's name in the header whole (an ellipsis at narrower viewports)
  result.headerName = await ev(A, () => [...document.querySelectorAll("#board-name, #project-name")].filter((e) => e.textContent).map((e) => ({ id: e.id, text: e.textContent, cut: e.scrollWidth > e.clientWidth })));
  if (result.headerName.some((n) => n.cut)) throw new Error(`the header cuts the name short at ${vw}×${vh}: ${JSON.stringify(result.headerName)}`);
  result.drawnWith = { Alex: await ev(A, () => window.sharedcopper.rendererInfo()), Riley: await ev(S, () => window.sharedcopper.rendererInfo()) };

  // DRC on the demo as uploaded (what the hero's badge will say, but for the connection ripped up below)
  result.drcAsUploaded = await runDrc(A, both);
  note("DRC as uploaded", result.drcAsUploaded);

  // ---- Every board capture: F.Fab and B.Fab hidden (their reference and value text doubles the silkscreen's)
  for (const p of both) result.fabHidden = await hideLayers(p, ["F.Fab", "B.Fab"]);

  // ---- (a) hero: Riley rips up a net and routes it again while Alex watches
  const { pick, others } = await pickNet(A);
  note("net to route", { net: pick.net, layer: pick.layer, lengthMm: Math.round(pick.length / 1e5) / 10, vertices: pick.verts.length, crowd: pick.crowd, others });
  const box = await boardBox(A);
  const st = await ev(A, () => document.getElementById("stage").getBoundingClientRect().toJSON());
  // Framed on the route: its extent about 70% of the canvas (but at least 35% of the board across), centred on it,
  // kept on the board
  const xs = pick.verts.map((v) => v[0]), ys = pick.verts.map((v) => v[1]);
  const rbox = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  const nmPerPx = Math.max(rbox[2] / (0.7 * st.width), rbox[3] / (0.7 * st.height), (box[2] * 0.35) / st.width);
  const rc = [rbox[0] + rbox[2] / 2, rbox[1] + rbox[3] / 2];
  const halfW = (st.width / 2) * nmPerPx, halfH = (st.height / 2) * nmPerPx;
  const clamp = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.min(Math.max(v, lo), hi));
  const cx = clamp(rc[0], box[0] + halfW, box[0] + box[2] - halfW);
  const cy = clamp(rc[1], box[1] + halfH, box[1] + box[3] - halfH);
  for (const p of both) await boardView(p, cx, cy, nmPerPx);

  await ev(S, (k) => window.sharedcopper.collab.remove(k), pick.kiids);
  await settle(both);
  const rippedSeq = await boardSeq();
  result.drcHero = await runDrc(S, both);
  note("DRC with the net ripped up", result.drcHero);

  // Riley routes along the old path from U2's end, a click at each corner, and stops a little past halfway, in the
  // open copper: the hero's state (and the clip's first frame)
  await S.page.click("#tool-route");
  await waitIn(S, () => document.getElementById("tool-route").getAttribute("aria-pressed") === "true");
  // The router on the net's layer (its two pads are through-hole: the active layer decides)
  const layers = await ev(S, () => [...document.querySelectorAll("#route-layer option")].map((o) => ({ value: o.value, text: o.textContent })));
  const layer = layers.find((l) => l.value === pick.layer || l.text === pick.layer) ?? (pick.layer === "F.Cu" ? layers[0] : layers.at(-1));
  await S.page.selectOption("#route-layer", layer.value);
  await S.page.waitForTimeout(200);
  result.routeLayer = { net: pick.layer, chosen: layer, options: layers };
  const fpsAll = (await ev(A, () => window.sharedcopper.collab.list("FOOTPRINT"))).map((f) => ({ ...f, ref: f.ref ?? f.reference }));
  let path = pick.verts;
  const u2 = fpsAll.find((f) => f.ref === "U2");
  if (u2) {
    const d = (v) => Math.hypot(v[0] - (u2.bbox[0] + u2.bbox[2] / 2), v[1] - (u2.bbox[1] + u2.bbox[3] / 2));
    if (d(path.at(-1)) < d(path[0])) path = [...path].reverse();
  }
  const verts = await Promise.all(path.map((v) => toClient(S, v)));
  const dist = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
  const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const routeLen = verts.slice(1).reduce((n, v, i) => n + dist(verts[i], v), 0);
  // The head: 55% along the route; k, the corner before it
  let k = 0, along = 0;
  while (k + 1 < verts.length - 1 && along + dist(verts[k], verts[k + 1]) < 0.55 * routeLen) along += dist(verts[k], verts[k + 1]), k++;
  const head = lerp(verts[k], verts[k + 1], Math.min(0.95, (0.55 * routeLen - along) / dist(verts[k], verts[k + 1])));
  const startAt = verts[0], end = verts.at(-1);
  const glide = async (from, to, steps = 8) => {
    for (let i = 1; i <= steps; i++) {
      await S.page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
      await S.page.waitForTimeout(25);
    }
  };
  await S.page.mouse.move(startAt.x, startAt.y);
  await S.page.mouse.click(startAt.x, startAt.y);
  await waitIn(S, () => window.sharedcopper.collab.route.routing, null, 10000);
  for (let i = 1; i <= k; i++) {
    await glide(verts[i - 1], verts[i]);
    await S.page.mouse.click(verts[i].x, verts[i].y);
    await S.page.waitForTimeout(120);
  }
  await glide(verts[k], head);
  await S.page.waitForTimeout(300);
  await waitIn(A, () => [...window.sharedcopper.collab.session.peers.values()].some((p) => p.name === "Riley" && p.presence.route?.tracks?.length && p.presence.cursor), null, 10000);
  await A.page.waitForTimeout(500);
  result.heroPresence = await ev(A, () => [...window.sharedcopper.collab.session.peers.values()].map((p) => ({ name: p.name, route: p.presence.route ? { net: p.presence.route.net, tracks: p.presence.route.tracks?.length } : null, cursor: !!p.presence.cursor })));
  result.heroDrcLine = await ev(A, () => document.getElementById("drc-summary").textContent);
  result.heroHead = { leg: k, of: verts.length - 1, at: head };
  await shot(A, "hero-light.png");
  await darkShot(A, "hero-dark.png");

  // ---- Clip (a), from the hero's state: Riley routes on to the far pad, holds on the finished track (DRC 0 and 0),
  // undoes it, and routes it again from U2 to the head (the whole route about 3.7 s at an even pace); Alex's pointer
  // circles slowly in open copper beside the route while Riley moves
  if (CLIPS.has("a")) {
    await addPointer(A.page);
    // Alex's pointer: 110–170 px off the head's leg, on a side clear of footprints
    const leg = { x: verts[k + 1].x - verts[k].x, y: verts[k + 1].y - verts[k].y };
    const n = Math.hypot(leg.x, leg.y);
    const perp = { x: -leg.y / n, y: leg.x / n };
    const fpBoxes = await Promise.all(fpsAll.map(async (f) => [await toClient(A, [f.bbox[0], f.bbox[1]]), await toClient(A, [f.bbox[0] + f.bbox[2], f.bbox[1] + f.bbox[3]])]));
    const clear = (q) => q.x > st.left + 60 && q.x < st.right - 60 && q.y > st.top + 60 && q.y < st.bottom - 60 &&
      fpBoxes.every(([a, b]) => q.x < Math.min(a.x, b.x) - 30 || q.x > Math.max(a.x, b.x) + 30 || q.y < Math.min(a.y, b.y) - 30 || q.y > Math.max(a.y, b.y) + 30);
    const candidates = [110, 140, 170].flatMap((r) => [1, -1].map((s) => ({ x: head.x + perp.x * r * s, y: head.y + perp.y * r * s })));
    const home = candidates.find(clear) ?? candidates[0];
    result.heroAlex = { home, clear: clear(home) };
    // Riley's glides, an even pace (the whole route in about 3.7 s), linear between corners
    const pace = routeLen / 112;
    const legFrames = (a, b) => Math.max(3, Math.round(dist(a, b) / pace));
    const after = verts.slice(k + 1).map((v, i, a) => [i ? a[i - 1] : head, v, legFrames(i ? a[i - 1] : head, v)]);
    const before = verts.slice(1, k + 1).map((v, i) => [verts[i], v, legFrames(verts[i], v)]).concat([[verts[k], head, legFrames(verts[k], head)]]);
    const back = [end, startAt, 15];
    const motion = [...after, back, ...before].reduce((m, l) => m + l[2], 0);
    let moved = 0;
    const rileyGlide = (c, [a, b, frames], eased = false) =>
      c.tween(frames, async (t) => {
        const p = lerp(a, b, eased ? ease(t) : t);
        await S.page.mouse.move(p.x, p.y);
        const u = ++moved / motion;
        await pointTo(A.page, home.x + 30 * Math.sin(2 * Math.PI * u), home.y - 18 * (1 - Math.cos(2 * Math.PI * u)));
      });
    const drcIs = async (violations, unconnected) => {
      const d = await runDrc(S, both, { quiet: true });
      if (d.violations !== violations || d.unconnected !== unconnected) throw new Error(`hero clip: DRC ${JSON.stringify(d)}, not ${violations} and ${unconnected}`);
      return d;
    };
    let routed, undone;
    await pointTo(A.page, home.x, home.y);
    const c = await record(A, "a-hero", () => syncPresence(S, A), async (c) => {
      moved = 0;
      await c.take(15);
      for (const [i, l] of after.entries()) {
        await rileyGlide(c, l);
        await S.page.mouse.click(l[1].x, l[1].y);
        if (i < after.length - 1) await S.page.waitForTimeout(120);
      }
      await waitIn(S, () => !window.sharedcopper.collab.route.routing, null, 8000).catch(() => {});
      if (await ev(S, () => window.sharedcopper.collab.route.routing)) await S.page.keyboard.press("End");
      await waitIn(S, () => !window.sharedcopper.collab.route.routing, null, 8000);
      await settle(both);
      routed = await drcIs(0, 0);
      await c.take(42);
      await ev(S, () => window.sharedcopper.collab.session.undo());
      await settle(both);
      undone = await drcIs(0, 1);
      await c.take(8);
      // (the router stays the tool after a route ends)
      await ev(S, () => document.getElementById("tool-route").getAttribute("aria-pressed") === "true" || document.getElementById("tool-route").click());
      await rileyGlide(c, back, true);
      await S.page.mouse.click(startAt.x, startAt.y);
      await waitIn(S, () => window.sharedcopper.collab.route.routing, null, 10000);
      for (const [i, l] of before.entries()) {
        await rileyGlide(c, l);
        if (i < before.length - 1) {
          await S.page.mouse.click(l[1].x, l[1].y);
          await S.page.waitForTimeout(120);
        }
      }
    });
    await removePointer(A.page);
    note("clip a-hero", { ...c.summary(), drcRouted: [routed.violations, routed.unconnected], drcUndone: [undone.violations, undone.unconnected] });
  }

  // Riley finishes the route by hand: the corners left and the far pad (End, if the click on the pad left the router
  // open). It is on the front copper, which has no pour: no refill is needed for DRC to stand.
  {
    let from = head;
    for (const v of verts.slice(k + 1)) {
      await glide(from, v, 4);
      await S.page.mouse.click(v.x, v.y);
      await S.page.waitForTimeout(120);
      from = v;
    }
  }
  await waitIn(S, () => !window.sharedcopper.collab.route.routing, null, 8000).catch(() => {});
  if (await ev(S, () => window.sharedcopper.collab.route.routing)) await S.page.keyboard.press("End");
  await waitIn(S, () => !window.sharedcopper.collab.route.routing, null, 8000);
  await S.page.keyboard.press("Escape");
  await settle(both);
  const unrouted = (await ev(A, () => window.sharedcopper.collab.ratsnest())).length;
  note("Riley finished the route by hand", { unrouted });
  if (unrouted) throw new Error(`${unrouted} unrouted after Riley's route`);
  // Riley's pointer off the board: their cursor leaves Alex's canvas
  await S.page.mouse.move(2, 2);
  await waitIn(A, () => ![...window.sharedcopper.collab.session.peers.values()].some((p) => p.name === "Riley" && p.presence.cursor), null, 10000);

  // ---- (c) history: Alex changes a part's value, DRC again, then the ripped-up version compared with live: Riley's
  // hand-routed tracks (added) and Alex's value (changed)
  {
    const fps = fpsAll.filter((f) => !f.locked && f.ref && !f.ref.startsWith("#"));
    // R20: near the route, and its value's text stands clear of other text (a changed value is drawn where the old
    // one was: on a part whose value text overlaps another's, such as R13 beside R12, the two run together)
    const part = fps.find((f) => f.ref === "R20");
    if (!part) throw new Error("no R20 on the board");
    const was = (await ev(A, (k) => window.sharedcopper.collab.info(k), part.kiid)).value;
    const value = was === "3.3K" ? "2.7K" : "3.3K";
    // Alex's "Refill zones after edits" off for this one edit, on again after: R20's through-hole pads touch the
    // bottom pour, whose refill would join the edit's version (History would name it "zone", and the compare's
    // Zoom to changes would take in the whole pour, ISSUES.md)
    const autofill = async (on) => {
      const now = await ev(A, () => document.getElementById("zone-autofill").getAttribute("aria-pressed"));
      if ((now === "true") !== on) await ev(A, () => document.getElementById("zone-autofill").click());
      if ((await ev(A, () => document.getElementById("zone-autofill").getAttribute("aria-pressed"))) !== String(on)) throw new Error(`(c): Refill zones after edits didn't turn ${on ? "on" : "off"}`);
    };
    await autofill(false);
    await ev(A, ([k, v]) => window.sharedcopper.collab.setProps(k, { Value: v }), [part.kiid, value]);
    await settle(both);
    await autofill(true);
    note("Alex changed a value", { ref: part.ref, was, value });
    result.drcFinal = await runDrc(A, both);
    note("DRC after the edits", result.drcFinal);
    if (result.drcFinal.violations || result.drcFinal.unconnected) throw new Error(`DRC after the edits: ${JSON.stringify(result.drcFinal)}`);
    const vs = (await (await fetch(`${base}/api/boards/${boardId}/history?limit=50`, { headers: { cookie: alex.cookie } })).json()).versions;
    result.versions = vs.map((v) => ({ seq: v.seq, author: v.author, summary: v.summary ?? v.label ?? null }));
    const target = rippedSeq; // (the board with the net ripped up: before Riley's route and Alex's value)
    // Alex's dock: Layers and Selection Filter collapsed, so History shows its entries whole, higher up (the
    // version's menu opens clear of the page's corner)
    result.collapsedC = await collapse(A, ["layers-panel", "selection-panel"]);
    await A.page.click("#history-panel .panel-toggle").catch(() => {});
    await waitIn(A, () => document.querySelectorAll("#history-body .history-row").length >= 2, null, 30000);
    // The version's row shown: its group (Riley's: the rip-up and the route) expanded
    const menuSel = `#history-body .history-row-menu[aria-label="More actions for version ${target}"]`;
    for (let i = 0; i < 10 && !(await A.page.locator(menuSel).count()); i++) {
      if (!(await ev(A, () => { const b = document.querySelector('#history-body .history-expand[aria-expanded="false"]'); b?.click(); return !!b; }))) break;
      await A.page.waitForTimeout(250);
    }
    if (!(await A.page.locator(menuSel).count())) throw new Error(`no row for version ${target} in History`);
    await ev(A, (s) => document.querySelector(s).scrollIntoView({ block: "nearest" }), menuSel);
    const itemSel = `.popup-menu [role="menuitem"][data-label="Compare with live"]`;
    await A.page.locator(menuSel).click();
    await A.page.locator(itemSel).click();
    const compared = () => {
      const h = window.sharedcopper.collab.history;
      const bar = document.querySelector(".history-bar");
      return h.planView?.plan && h.lastDiff && bar && !bar.hidden && !bar.innerText.includes("Calculating");
    };
    await waitIn(A, compared, null, 90000);
    await A.page.click(".history-bar button:has-text('Zoom to changes')");
    await A.page.waitForTimeout(600);
    // The board a little lower than Zoom to changes leaves it: the compare's banner clear of the route's far end (R8's
    // pad), which ends up under it
    {
      const [c0, c1] = [await toClient(A, [0, 0]), await toClient(A, [1e6, 0])];
      const k = 1e6 / (c1.x - c0.x);
      const st = await ev(A, () => document.getElementById("stage").getBoundingClientRect().toJSON());
      const bar = await ev(A, () => document.querySelector(".history-bar").getBoundingClientRect().toJSON());
      const shift = 80;
      result.compareShift = { cssPx: shift, banner: [bar.top, bar.bottom], stage: [st.top, st.bottom] };
      await boardView(A, (st.left + st.width / 2 - c0.x) * k, (st.top + st.height / 2 - c0.y) * k - shift * k, k);
      await A.page.waitForTimeout(400);
    }
    result.compare = await ev(A, () => ({ bar: document.querySelector(".history-bar").innerText, counts: window.sharedcopper.collab.history.planView.plan.counts }));
    await shot(A, "history-compare.png");
    await darkShot(A, "history-compare-dark.png");
    const live = () => document.querySelector(".history-bar").hidden && !document.getElementById("collab-tools").inert;

    // ---- Clip (c), in the compare (its first frame): hold, Back to live, then the compare again from History (the
    // version's ⋯ menu, Compare with live). Alex's pointer rests in the dock's empty space under History (on no row:
    // a row's hover would compete with the version being compared).
    if (CLIPS.has("c")) {
      await addPointer(A.page);
      const centre = async (sel) => {
        const b = await A.page.locator(sel).first().boundingBox();
        if (!b) throw new Error(`clip c: ${sel} not shown`);
        return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      };
      const rest = await ev(A, () => {
        const rows = [...document.querySelectorAll("#history-body .history-row")].filter((r) => r.getClientRects().length);
        const last = rows.at(-1).getBoundingClientRect();
        const dock = document.getElementById("right-dock").getBoundingClientRect();
        return { x: Math.round(dock.left + dock.width / 2), y: Math.round(Math.min(last.bottom + 90, dock.bottom - 60)), below: last.bottom };
      });
      if (rest.y <= rest.below + 20) throw new Error(`clip c: no empty dock space under History to rest the pointer (${JSON.stringify(rest)})`);
      result.clipCompareRest = rest;
      const at = { x: rest.x, y: rest.y };
      await pointTo(A.page, at.x, at.y);
      const c = await record(A, "c-history-compare", undefined, async (c) => {
        await c.take(60);
        const backAt = await centre(".history-bar button:has-text('Back to live')");
        await glideClip(c, A, at, backAt, 24);
        await A.page.mouse.click(backAt.x, backAt.y);
        await waitIn(A, live);
        await A.page.waitForTimeout(300);
        await c.take(42);
        const menuAt = await centre(menuSel);
        await glideClip(c, A, backAt, menuAt, 24);
        await A.page.mouse.click(menuAt.x, menuAt.y);
        await A.page.waitForTimeout(300);
        result.clipCompareMenu = await ev(A, (s) => document.querySelector(s)?.getBoundingClientRect().toJSON(), ".popup-menu");
        await c.take(18);
        const itemAt = await centre(itemSel);
        await glideClip(c, A, menuAt, itemAt, 12);
        await A.page.mouse.click(itemAt.x, itemAt.y);
        await waitIn(A, compared, null, 90000);
        await A.page.waitForTimeout(300);
        await glideClip(c, A, itemAt, rest, 12);
        // (long enough for the row's hover fade to finish: the frame must match the first byte for byte)
        await A.page.waitForTimeout(1500);
        await c.take(1);
      });
      result.clipCompareCounts = await ev(A, () => window.sharedcopper.collab.history.planView.plan.counts);
      await removePointer(A.page);
      note("clip c-history-compare", c.summary());
    }
    await A.page.click(".history-bar button:has-text('Back to live')");
    await waitIn(A, live);
    // Every staging edit undone, newest first: Alex's value, then Riley's route and rip-up. The board is the demo's own
    // again, to the micron; DRC again
    await ev(A, () => window.sharedcopper.collab.session.undo());
    await settle(both);
    for (let i = 0; i < 2; i++) {
      await ev(S, () => window.sharedcopper.collab.session.undo());
      await settle(both);
    }
    const back = await ev(A, () => window.sharedcopper.collab.boardText());
    const missing = pick.kiids.filter((k) => !back.includes(k));
    const now = segments(back).filter((x) => x.net === pick.net).length;
    if (missing.length || now !== pick.kiids.length) throw new Error(`after the undos, the net has ${now} tracks (${pick.kiids.length} before), ${missing.length} of them missing`);
    result.drcAfterUndo = await runDrc(A, both);
    note("Every staging edit undone; DRC", result.drcAfterUndo);
    if (result.drcAfterUndo.violations || result.drcAfterUndo.unconnected) throw new Error(`DRC after the undos: ${JSON.stringify(result.drcAfterUndo)}`);
  }

  // ---- (d) Fabrication Outputs: Gerbers, the board's plot settings off (the plot options shown), then generated. The
  // board behind zoomed to fill the frame; the frame cropped around the dialog (960×600 CSS px, the dialog about 58%
  // of its width)
  {
    const CROP = { width: 960, height: 600 };
    for (const p of both) await boardView(p, box[0] + box[2] / 2, box[1] + box[3] / 2, Math.min(box[2] / CROP.width, box[3] / CROP.height) * 0.9);
    await A.page.click("#doc-menu-btn");
    await A.page.locator(".popup-menu [role=menuitem]", { hasText: "Fabrication Outputs…" }).click();
    await waitIn(A, () => window.sharedcopper.collab.fabOutputs.shown);
    await A.page.locator("#fab-outputs .fab-outputs [role=radio]", { hasText: /^Gerbers$/ }).click();
    await A.page.waitForTimeout(300);
    const boardPlot = '#fab-outputs [data-option="boardPlotParams"]';
    if ((await A.page.locator(boardPlot).getAttribute("aria-checked")) !== "false") await ev(A, (s) => document.querySelector(s).click(), boardPlot);
    await A.page.waitForTimeout(400);
    if ((await A.page.locator(boardPlot).getAttribute("aria-checked")) !== "false") throw new Error("(d): Use board plot settings is still on");
    const dlg = await ev(A, () => {
      const el = document.querySelector("dialog#fab-outputs.fab-dialog[open]");
      if (!el) throw new Error("(d): no open Fabrication Outputs dialog");
      return el.getBoundingClientRect().toJSON();
    });
    const vp = A.page.viewportSize();
    const clip = {
      x: Math.round(Math.min(Math.max(dlg.x + dlg.width / 2 - CROP.width / 2, 0), vp.width - CROP.width)),
      y: Math.round(Math.min(Math.max(dlg.y + dlg.height / 2 - CROP.height / 2, 0), vp.height - CROP.height)),
      ...CROP,
    };
    result.fabFraming = { dialog: dlg, clip, dialogShare: Math.round((dlg.width / CROP.width) * 100) / 100, fits: dlg.y >= clip.y && dlg.y + dlg.height <= clip.y + clip.height };
    if (!result.fabFraming.fits) throw new Error(`(d): the dialog doesn't fit the frame: ${JSON.stringify(result.fabFraming)}`);
    // (the dialog closes on Generate: the shot is of the choice, then the job runs to check it does)
    await shot(A, "fab-outputs-light.png", { clip });
    await darkShot(A, "fab-outputs-dark.png", { clip });
    const [d] = await Promise.all([A.page.waitForEvent("download", { timeout: 180000 }), A.page.locator("#fab-outputs button[type=submit]").click()]);
    result.fabDownload = d.suggestedFilename();
  }

  // ---- (b) Update PCB from Schematic, in Split on Alex's screen. Riley gave LED D8 a smaller footprint in the
  // schematic (LED_D5.0mm to LED_D3.0mm: the same pads, a smaller body); Alex's Update PCB lists it, and applying it
  // swaps the footprint on the board. The demo's other differences (exclude-from-simulation attributes) are applied
  // first, so the list shows only Riley's change.
  {
    const LED = "D8", FROM = "LED_THT:LED_D5.0mm", TO = "LED_THT:LED_D3.0mm";
    const footprintOf = async (ref) => {
      const text = await ev(A, () => window.sharedcopper.collab.boardText());
      for (const m of text.matchAll(/^\t\(footprint "([^"]+)"[\s\S]*?^\t\)/gm)) if (m[0].includes(`(property "Reference" "${ref}"`)) return m[1];
      return null;
    };
    if ((await footprintOf(LED)) !== FROM) throw new Error(`(b): ${LED} on the board is ${await footprintOf(LED)}, not ${FROM}`);
    await ev(A, () => window.sharedcopper.project.setMode("split"));
    await ev(S, () => window.sharedcopper.project.setMode("sch"));
    await A.page.waitForTimeout(1000);
    result.splitLayout = await ev(A, () => ({ mode: window.sharedcopper.project.mode(), sch: document.getElementById("sch-canvas").getBoundingClientRect().toJSON(), board: document.getElementById("stage").getBoundingClientRect().toJSON() }));
    if (result.splitLayout.mode !== "split") throw new Error(`(b): Split shows as ${result.splitLayout.mode} at ${vw} px`);
    // Alex's docks: the left one's cards collapsed (Inspector, Routing & Grid, Copper Zones), and in the right one
    // (shared with the board's panels in Split) everything under the schematic's panel: Layers, Display, Selection
    // Filter, and History (open from (c))
    result.collapsedB = await collapse(A, ["inspector-card", "route-panel", "zone-panel", "layers-panel", "display-panel", "selection-panel", "history-panel"]);
    await A.page.waitForTimeout(500);
    result.splitLayout = await ev(A, () => ({ mode: window.sharedcopper.project.mode(), sch: document.getElementById("sch-canvas").getBoundingClientRect().toJSON(), board: document.getElementById("stage").getBoundingClientRect().toJSON() }));
    result.headerB = await headerWhole(A, "(b)");

    // The demo's own differences applied (by Alex: undone at the end)
    await ev(A, () => window.sharedcopper.project.updatePcb.show());
    await A.page.waitForFunction(() => window.sharedcopper.project.updatePcb.last, null, { timeout: 60000 });
    await ev(A, () => window.sharedcopper.project.updatePcb.preview());
    await A.page.waitForTimeout(600);
    result.preApplied = (await ev(A, () => window.sharedcopper.project.updatePcb.last?.report ?? [])).filter((l) => l.severity === "action").map((l) => l.text);
    await ev(A, () => window.sharedcopper.project.updatePcb.apply());
    await waitIn(A, () => /PCB updated/.test(document.getElementById("sch-update-pcb").innerText), null, 60000);
    await settle(both);
    note("(b): the demo's differences applied first", { actions: result.preApplied.length });

    // Riley's change: D8's footprint, in the schematic
    const [sym] = await ev(A, (r) => window.sharedcopper.project.findSymbols(r), [LED]);
    if (!sym) throw new Error(`(b): no ${LED} in the schematic`);
    // (R9's footprint field, shown on the sheet, runs into D8's from above: Riley hides it first, as the Properties
    // panel's Show switch does; undone at the end. Update PCB doesn't carry a field's visibility to the board)
    const [r9] = await ev(A, () => window.sharedcopper.project.findSymbols(["R9"]));
    if (!r9) throw new Error("(b): no R9 in the schematic");
    await ev(S, (k) => window.sharedcopper.project.setField(k, { name: "Footprint", visible: false }), r9.uuid);
    await settle(both);
    await ev(S, ([k, fp]) => window.sharedcopper.project.setField(k, { name: "Footprint", text: fp }), [sym.uuid, TO]);
    await settle(both);
    note("Riley gave D8 a smaller footprint in the schematic", { ref: LED, sheet: sym.path, from: FROM, to: TO });

    // Both halves framed tight on D8: the schematic about 40 mm across; the board 16 mm, centred between D8 and D9
    // (5 mm LEDs both: D9 and its reference whole below D8, the one that changes)
    const sc = [sym.bbox[0] + sym.bbox[2] / 2, sym.bbox[1] + sym.bbox[3] / 2];
    const schAt = async (p, k) => {
      if (await ev(p, () => window.sharedcopper.project.current()?.path) !== sym.path) await ev(p, (s) => window.sharedcopper.project.pane.showSheet?.(s), sym.path);
      await ev(p, ([cx, cy, k]) => window.sharedcopper.project.pane.setViewport({ cx, cy, nmPerCssPixel: k }), [...sc, k]);
    };
    const schK = 40e6 / result.splitLayout.sch.width;
    await schAt(A, schK);
    const fp = (await ev(A, async (r) => (await window.sharedcopper.collab.list("FOOTPRINT")).find((f) => (f.ref ?? f.reference) === r), LED));
    const fc = [fp.bbox[0] + fp.bbox[2] / 2, fp.bbox[1] + fp.bbox[3] / 2];
    const d9 = await ev(A, async () => (await window.sharedcopper.collab.list("FOOTPRINT")).find((f) => (f.ref ?? f.reference) === "D9"));
    if (!d9) throw new Error("(b): no D9 on the board");
    const boardK = 16e6 / result.splitLayout.board.width;
    await boardView(A, fc[0], (fc[1] + d9.bbox[1] + d9.bbox[3]) / 2 + 1.5e6, boardK);
    {
      // D8 and D9 (their courtyard boxes and references) inside the board half
      const st = await ev(A, () => document.getElementById("stage").getBoundingClientRect().toJSON());
      const box = async (f) => [await toClient(A, [f.bbox[0], f.bbox[1]]), await toClient(A, [f.bbox[0] + f.bbox[2], f.bbox[1] + f.bbox[3]])];
      const [d8b, d9b] = [await box(fp), await box(d9)];
      result.boardFrameB = { stage: [st.top, st.bottom], d8: [d8b[0].y, d8b[1].y], d9: [d9b[0].y, d9b[1].y] };
      // (a reference sits under its LED, about 3 mm: 3 mm in CSS px at this scale)
      const refPx = 3e6 / boardK;
      if (d8b[0].y < st.top + 8 || d9b[1].y + refPx > st.bottom - 8) throw new Error(`(b): D8 and D9 don't both fit the board half: ${JSON.stringify(result.boardFrameB)}`);
    }
    // Riley's pointer on the schematic, beside D8 (at the same scale on their screen)
    await schAt(S, schK);
    const rAt = await ev(S, ([x, y]) => window.sharedcopper.project.toClient(x, y), sc);
    await S.page.mouse.move(rAt.x + 120, rAt.y + 60, { steps: 4 });
    await waitIn(A, () => [...window.sharedcopper.project.session.peers.values()].some((p) => p.name === "Riley" && p.presence.cursor), null, 10000);

    result.updatePcbB = await previewUpdate(A, LED);
    // The footprint change alone (KiCad patch 0111: the preview listed "Add D8 'Do not place' fabrication attribute"
    // too, which applying it doesn't do)
    if (result.updatePcbB.lines.length !== 1 || !/^(Action )?Change D8 footprint/.test(result.updatePcbB.lines[0])) throw new Error(`(b): Update PCB lists ${JSON.stringify(result.updatePcbB.lines)}`);
    const btn = await A.page.locator("#sch-update-pcb .primary-btn").boundingBox();
    if (!btn) throw new Error("(b): no Update PCB button shown");
    const btnAt = { x: btn.x + btn.width / 2, y: btn.y + btn.height / 2 };
    await A.page.mouse.move(btnAt.x, btnAt.y);
    await shot(A, "update-pcb-light.png", { park: false });
    await darkShot(A, "update-pcb-dark.png", { park: false });

    // ---- Clip (b), from that state (the first frame): Alex clicks Update PCB, D8's footprint swaps on the board; the
    // pointer goes to it on the board, holds; undone (on the board), previewed again, and back to the button
    if (CLIPS.has("b")) {
      await addPointer(A.page);
      const onBoard = await toClient(A, fc);
      const boardAt = { x: onBoard.x + 70, y: onBoard.y + 60 };
      let applied, drcApplied;
      await pointTo(A.page, btnAt.x, btnAt.y);
      const c = await record(A, "b-update-pcb", undefined, async (c) => {
        await c.take(45);
        await A.page.mouse.click(btnAt.x, btnAt.y);
        await waitIn(A, () => /PCB updated/.test(document.getElementById("sch-update-pcb").innerText), null, 60000);
        await settle(both);
        applied = await footprintOf(LED);
        if (applied !== TO) throw new Error(`clip b: ${LED} on the board is ${applied} after Update PCB`);
        drcApplied = await runDrc(A, both, { quiet: true });
        if (drcApplied.violations || drcApplied.unconnected) throw new Error(`clip b: DRC after Update PCB ${JSON.stringify(drcApplied)}`);
        await c.take(36);
        await glideClip(c, A, btnAt, boardAt, 20);
        await c.take(60);
        await ev(A, () => window.sharedcopper.collab.session.undo());
        await settle(both);
        if ((await footprintOf(LED)) !== FROM) throw new Error(`clip b: ${LED} on the board is ${await footprintOf(LED)} after the undo`);
        const drcUndone = await runDrc(A, both, { quiet: true });
        if (drcUndone.violations || drcUndone.unconnected) throw new Error(`clip b: DRC after the undo ${JSON.stringify(drcUndone)}`);
        const again = await previewUpdate(A, LED);
        if (again.lines.length !== 1) throw new Error(`clip b: Update PCB lists ${JSON.stringify(again.lines)} after the undo`);
        await c.take(10);
        await glideClip(c, A, boardAt, btnAt, 20);
      });
      await removePointer(A.page);
      note("clip b-update-pcb", { ...c.summary(), board: [FROM, applied], drcApplied: [drcApplied.violations, drcApplied.unconnected] });
    }

    // Every staging edit undone: Alex's first Update PCB (the demo's differences), then Riley's footprint and R9's
    // field
    await ev(A, () => window.sharedcopper.project.updatePcb.hide());
    await ev(A, () => window.sharedcopper.collab.session.undo());
    await settle(both);
    for (let i = 0; i < 2; i++) {
      await ev(S, () => window.sharedcopper.project.undo());
      await settle(both);
    }
    if ((await footprintOf(LED)) !== FROM) throw new Error(`(b): ${LED} on the board is ${await footprintOf(LED)} after the undos`);
    // Update PCB lists the demo's differences again, and nothing of D8
    await ev(A, () => window.sharedcopper.project.updatePcb.show());
    await ev(A, () => window.sharedcopper.project.updatePcb.preview());
    await A.page.waitForTimeout(600);
    const again = (await ev(A, () => window.sharedcopper.project.updatePcb.last?.report ?? [])).filter((l) => l.severity === "action").map((l) => l.text);
    await ev(A, () => window.sharedcopper.project.updatePcb.hide());
    result.drcAfterB = await runDrc(A, both);
    note("(b): every staging edit undone", { actions: again.length, d8: again.filter((t) => t.includes(LED)), drc: [result.drcAfterB.violations, result.drcAfterB.unconnected] });
    if (again.length !== result.preApplied.length || again.some((t) => t.includes(`${LED} `))) throw new Error(`(b): after the undos Update PCB lists ${JSON.stringify(again)}`);
    if (result.drcAfterB.violations || result.drcAfterB.unconnected) throw new Error(`(b): DRC after the undos ${JSON.stringify(result.drcAfterB)}`);
  }

  // Every clip ends on the frame it began with: byte for byte, or within antialiasing (a glyph or hairline a sub-pixel
  // off: a few levels on a few dozen pixels, or any on a handful), when the last frame is replaced by a copy of the first
  for (const c of Object.values(clips)) {
    const s = c.summary();
    const loops = {};
    for (const t of ["light", "dark"]) {
      const first = c.file(t, 0), last = c.file(t, c.count - 1);
      const [a, b] = [await readFile(first), await readFile(last)];
      if (a.equals(b)) {
        loops[t] = true;
        continue;
      }
      const d = await ev(A, async ([a, b]) => {
        const px = async (b64) => {
          const img = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))], { type: "image/png" }));
          const cv = new OffscreenCanvas(img.width, img.height);
          const g = cv.getContext("2d", { colorSpace: "srgb" });
          g.drawImage(img, 0, 0);
          return g.getImageData(0, 0, img.width, img.height, { colorSpace: "srgb" }).data;
        };
        const [p, q] = [await px(a), await px(b)];
        if (p.length !== q.length) return { size: true };
        let pixels = 0, max = 0;
        for (let i = 0; i < p.length; i += 4) {
          const m = Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2]));
          if (m) pixels++;
          if (m > max) max = m;
        }
        return { pixels, max };
      }, [a.toString("base64"), b.toString("base64")]);
      loops[t] = !d.size && (d.pixels <= 16 || (d.max <= 8 && d.pixels <= 64)) ? { within: d } : false;
      if (loops[t]) {
        // (holds are hard links: the last frame's own link replaced, not its contents)
        await unlink(last);
        await copyFile(first, last);
      } else loops[t] = { off: d };
    }
    result.clips[c.name] = { ...s, loops };
    if (!loops.light || !loops.dark || loops.light.off || loops.dark.off) throw new Error(`clip ${c.name} doesn't end on its first frame: ${JSON.stringify(loops)}`);
    for (const l of s.leaks) result.leaks.push({ file: c.name, leaks: [l] });
  }
} catch (e) {
  result.error = String(e.stack || e);
  console.error(result.error);
  for (const p of [A, S].filter(Boolean)) await p.page.screenshot({ path: join(out, `error-${p.name}.png`) }).catch(() => {});
}

result.console = logs.slice(-40);
result.serverLog = serverLog.join("").split("\n").slice(-30);
result.ok = !result.error && result.leaks.length === 0;
await writeFile(join(out, "results.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ok: result.ok, error: result.error?.split("\n")[0], leaks: result.leaks, drc: result.drcHero, shots: Object.keys(result.shots) }));
await browser.close();
server.kill("SIGTERM");
process.exit(result.ok ? 0 : 1);
