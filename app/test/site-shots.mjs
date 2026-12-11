// SPDX-License-Identifier: AGPL-3.0-or-later
// Screenshots for the public website (sharedcopper.com), staged on purpose rather than taken from the test suites.
// The document server (data dir) and two signed-in headless Chromium pages, "Alex" and "Riley" (made-up names, no real
// person, example.com accounts that never show), on one project: KiCad's public pic_programmer demo (board and
// schematic). Nothing opens on any screen. Desktop viewport 1680×1050 (--viewport) at deviceScaleFactor 2, lossless
// PNG: at 1440 px the board page's header cuts the project's name short, and the run fails if it does. The schematic
// shots are 1440×900 (at 1680 the Sheets list in the dock shows a row cut in half).
// Each site shot has a dark twin (<name>-dark.png), taken right after it in the same state with the system's dark
// theme (prefers-color-scheme): the site shows those to dark-mode visitors. A dark frame with the light header fails
// the run.
//
//   hero-light.png, hero-dark.png  Alex's board page while Riley routes a connection: Riley's cursor at the router's
//                    head, their route in progress, both avatars in the header, DRC run on the server just before.
//                    (Staging: Riley rips up one two-pad net's tracks on the front copper, across open board; DRC
//                    runs, then Riley re-routes it along the old path by mouse and stops three quarters along the
//                    last leg; then finishes it. The light and dark frames must differ in the header's colour, or
//                    the run fails.)
//   schematic-update-pcb.png       the schematic with Riley's cursor and selection on a symbol whose value they changed,
//                    Alex's Update PCB from Schematic panel listing the change (previewed, not applied)
//   schematic-fields-table.png     the same sheet with the Symbol Fields Table open
//   history-compare.png            the ripped-up version compared with the live board: Riley's hand-routed tracks (added)
//                    and Alex's new value on R20 (changed), zoomed to the changes, Riley's pointer off the board; DRC
//                    run again first (0 and 0). Then every staging edit is undone, and DRC is 0 and 0 again.
//   fab-outputs.png                Fabrication Outputs with Gerbers chosen (then generated: the zip downloads)
// Every frame is checked for text that must not ship (the old product name, hosts, emails, error banners): the
// findings go to results.json, and any of them fails the run.
//
// --clips a,b,c also records looping clips of three scenes (site-clips.mjs: frames at 2×, light and dark), into
// <out>/clips/<name>-<theme>/%05d.png. Each cycle is rehearsed once unrecorded, then recorded: it begins in the state it
// ends in, and the run fails unless its last frame is its first, byte for byte. A page's own pointer is drawn as an
// arrow. Frames are taken once a step has settled (the server's DRC, an update's round trip): the clips skip the waits.
//   a  hero         Alex's board page as the hero: Riley finishes the route (DRC 0 and 0), holds, undoes it, and
//                   routes it again corner by corner to where the clip began, while Alex's pointer circles nearby
//   b  update-pcb   Riley's page in Split (schematic and board), Layers and Selection Filter collapsed for the dock's
//                   room: Riley clicks Update PCB and R1's new value lands on the board; then undone, previewed again
//   c  history-compare  Alex's live board: the ripped-up version compared with live from History, then Back to live
// The hero clip adds versions to the board's history (the route and its undo): record it in a run of its own, so
// the history panel in (c) is as in the still.
//
//   node site-shots.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --fplib <dir> --symlib <dir>
//                       --app <dist> --demos <kicad demos dir> --out <dir> [--renderer webgpu|cairo] [--viewport WxH]
//                       [--clips a,b,c]
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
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
const SCH_VIEWPORT = { width: 1440, height: 900 };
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
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SHAREDCOPPER_REVISION: "site-shots", QUOTAS: "off" } },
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
async function shot(p, file, { park = true } = {}) {
  if (park) await p.page.mouse.move(0, 0, { steps: 1 }).catch(() => {});
  await ev(p, () => (document.getElementById("status").textContent = ""));
  await p.page.waitForTimeout(400);
  await p.page.screenshot({ path: join(out, file), type: "png" });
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
  else await p.page.click("#drc");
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

/** @a p's Update PCB from Schematic panel shown and previewed, Infos hidden (KiCad's "Processing symbol…" lines),
 *  and the list scrolled to start at a whole entry, as far down as keeps Riley's change (to 4.7K) in view. Its chip is
 *  clicked through the DOM: the page's pointer stays where it is. */
async function previewUpdate(p) {
  await ev(p, () => window.sharedcopper.project.updatePcb.show());
  await p.page.waitForFunction(() => window.sharedcopper.project.updatePcb.last, null, { timeout: 60000 });
  await ev(p, () => window.sharedcopper.project.updatePcb.preview());
  await p.page.waitForTimeout(600);
  const text = () => ev(p, () => document.getElementById("sch-update-pcb").innerText);
  if (/Processing symbol/.test(await text())) {
    await ev(p, () => document.querySelector('#sch-update-pcb .chip[data-severity="info"]').click());
    await p.page.waitForTimeout(300);
  }
  if (/Processing symbol/.test(await text())) throw new Error(`${p.name}: Update PCB still lists Infos`);
  const scrolled = await ev(p, () => {
    const lines = [...document.querySelectorAll("#sch-update-pcb .report-lines li")].filter((li) => li.getClientRects().length);
    const mine = lines.find((li) => /value from .* to 4\.7K/.test(li.textContent));
    if (!mine) return { error: "Riley's change is not listed" };
    let box = mine.parentElement;
    while (box && !(box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
    if (!box) return { scrolled: false };
    const view = () => box.getBoundingClientRect().top + box.clientTop;
    const first = lines.find((li) => mine.getBoundingClientRect().bottom - li.getBoundingClientRect().top <= box.clientHeight) ?? mine;
    // Riley's change is the list's last entry: scrolled to the end, a list whose height isn't whole entries starts on
    // a fragment. Its height trimmed (by less than a line) to the entries from the first whole one.
    const pad = parseFloat(getComputedStyle(box).paddingTop) + parseFloat(getComputedStyle(box).paddingBottom);
    if (mine === lines.at(-1)) box.style.maxHeight = `${Math.ceil(mine.getBoundingClientRect().bottom - first.getBoundingClientRect().top + pad)}px`;
    box.scrollTop += first.getBoundingClientRect().top - view();
    return { scrolled: true, box: box.id || box.className, first: first.textContent.slice(0, 80), last: mine.textContent.slice(0, 80) };
  });
  if (scrolled.error) throw new Error(`${p.name}: ${scrolled.error}`);
  await p.page.waitForTimeout(300);
  return scrolled;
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

  // Riley routes along the old path: every corner fixed by clicks, then the head three quarters along the last leg
  await S.page.click("#tool-route");
  await waitIn(S, () => document.getElementById("tool-route").getAttribute("aria-pressed") === "true");
  // The router on the net's layer (its two pads are through-hole: the active layer decides)
  const layers = await ev(S, () => [...document.querySelectorAll("#route-layer option")].map((o) => ({ value: o.value, text: o.textContent })));
  const layer = layers.find((l) => l.value === pick.layer || l.text === pick.layer) ?? (pick.layer === "F.Cu" ? layers[0] : layers.at(-1));
  await S.page.selectOption("#route-layer", layer.value);
  await S.page.waitForTimeout(200);
  result.routeLayer = { net: pick.layer, chosen: layer, options: layers };
  const verts = await Promise.all(pick.verts.map((v) => toClient(S, v)));
  const startAt = verts[0];
  await S.page.mouse.move(startAt.x, startAt.y);
  await S.page.mouse.click(startAt.x, startAt.y);
  await waitIn(S, () => window.sharedcopper.collab.route.routing, null, 10000);
  const fixed = verts.length - 2;
  const glide = async (from, to, steps = 8) => {
    for (let i = 1; i <= steps; i++) {
      await S.page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
      await S.page.waitForTimeout(25);
    }
  };
  let at = startAt;
  for (let i = 1; i <= fixed; i++) {
    await glide(at, verts[i]);
    await S.page.mouse.click(verts[i].x, verts[i].y);
    await S.page.waitForTimeout(120);
    at = verts[i];
  }
  const next = verts[fixed + 1];
  const head = { x: at.x + (next.x - at.x) * 0.75, y: at.y + (next.y - at.y) * 0.75 };
  await glide(at, head);
  await S.page.waitForTimeout(300);
  await waitIn(A, () => [...window.sharedcopper.collab.session.peers.values()].some((p) => p.name === "Riley" && p.presence.route?.tracks?.length && p.presence.cursor), null, 10000);
  await A.page.waitForTimeout(500);
  result.heroPresence = await ev(A, () => [...window.sharedcopper.collab.session.peers.values()].map((p) => ({ name: p.name, route: p.presence.route ? { net: p.presence.route.net, tracks: p.presence.route.tracks?.length } : null, cursor: !!p.presence.cursor })));
  result.heroDrcLine = await ev(A, () => document.getElementById("drc-summary").textContent);
  await shot(A, "hero-light.png");
  await darkShot(A, "hero-dark.png");
  // Riley's own screen, for comparison (their pointer stays where it is: the router's head follows it)
  await shot(S, "hero-riley-light.png", { park: false });
  await darkShot(S, "hero-riley-dark.png", { park: false });

  // ---- Clip (a): from the hero's state, Riley finishes the route, holds, undoes it and routes it again by the same
  // clicks back to the head; Alex's pointer circles beside the route while Riley moves. Ends on its first frame.
  if (CLIPS.has("a")) {
    const far = verts.at(-1);
    await addPointer(A.page);
    const stage = await ev(A, () => document.getElementById("stage").getBoundingClientRect().toJSON());
    const mx = verts.reduce((n, v) => n + v.x, 0) / verts.length, my = verts.reduce((n, v) => n + v.y, 0) / verts.length;
    const home = { x: Math.min(Math.max(mx - 180, stage.left + 100), stage.right - 100), y: Math.min(Math.max(my + 140, stage.top + 100), stage.bottom - 40) };
    const legFrames = (a, b) => Math.min(14, Math.max(4, Math.round(Math.hypot(b.x - a.x, b.y - a.y) / 22)));
    // Riley's glides: to the far pad; after the undo, back to the first pad; then corner by corner to the head
    const legs = [[head, far, 8], [far, startAt, 16]];
    let q = startAt;
    for (let i = 1; i <= fixed; i++) legs.push([q, verts[i], legFrames(q, verts[i])]), (q = verts[i]);
    legs.push([q, head, legFrames(q, head)]);
    const motion = legs.reduce((n, l) => n + l[2], 0);
    let moved = 0;
    const rileyGlide = (c, [a, b, n]) =>
      c.tween(n, async (t) => {
        const e = ease(t);
        await S.page.mouse.move(a.x + (b.x - a.x) * e, a.y + (b.y - a.y) * e);
        const u = ++moved / motion;
        await pointTo(A.page, home.x + 70 * Math.sin(2 * Math.PI * u), home.y - 40 * (1 - Math.cos(2 * Math.PI * u)));
      });
    const drcIs = async (violations, unconnected) => {
      const d = await runDrc(S, both, { quiet: true });
      if (d.violations !== violations || d.unconnected !== unconnected) throw new Error(`hero clip: DRC ${JSON.stringify(d)}, not ${violations} and ${unconnected}`);
      return d;
    };
    let routed, undone;
    const c = await record(A, "a-hero", () => syncPresence(S, A), async (c) => {
      moved = 0;
      await pointTo(A.page, home.x, home.y);
      await c.take(36);
      await rileyGlide(c, legs[0]);
      await S.page.mouse.click(far.x, far.y);
      await waitIn(S, () => !window.sharedcopper.collab.route.routing, null, 8000).catch(() => {});
      if (await ev(S, () => window.sharedcopper.collab.route.routing)) await S.page.keyboard.press("End");
      await waitIn(S, () => !window.sharedcopper.collab.route.routing, null, 8000);
      await settle(both);
      routed = await drcIs(0, 0);
      await c.take(54);
      await ev(S, () => window.sharedcopper.collab.session.undo());
      await settle(both);
      undone = await drcIs(0, 1);
      await c.take(24);
      // (the router stays the tool after a route ends)
      await ev(S, () => document.getElementById("tool-route").getAttribute("aria-pressed") === "true" || document.getElementById("tool-route").click());
      await rileyGlide(c, legs[1]);
      await S.page.mouse.click(startAt.x, startAt.y);
      await waitIn(S, () => window.sharedcopper.collab.route.routing, null, 10000);
      for (let i = 1; i <= fixed; i++) {
        await rileyGlide(c, legs[i + 1]);
        await S.page.mouse.click(verts[i].x, verts[i].y);
        await S.page.waitForTimeout(120);
      }
      await rileyGlide(c, legs.at(-1));
    });
    await removePointer(A.page);
    note("clip a-hero", { ...c.summary(), drcRouted: [routed.violations, routed.unconnected], drcUndone: [undone.violations, undone.unconnected] });
  }

  // Riley finishes the route by hand: the last leg to the far pad (End, if the click on the pad left the router open).
  // It is on the front copper, which has no pour: no refill is needed for DRC to stand.
  const end = verts.at(-1);
  await glide(head, end, 4);
  await S.page.mouse.click(end.x, end.y);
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
    const fps = (await ev(A, () => window.sharedcopper.collab.list("FOOTPRINT"))).map((f) => ({ ...f, ref: f.ref ?? f.reference })).filter((f) => !f.locked && f.ref && !f.ref.startsWith("#"));
    // R20: near the route, and its value's text stands clear of other text (a changed value is drawn where the old
    // one was: on a part whose value text overlaps another's, such as R13 beside R12, the two run together)
    const part = fps.find((f) => f.ref === "R20");
    if (!part) throw new Error("no R20 on the board");
    const was = (await ev(A, (k) => window.sharedcopper.collab.info(k), part.kiid)).value;
    const value = was === "3.3K" ? "2.7K" : "3.3K";
    await ev(A, ([k, v]) => window.sharedcopper.collab.setProps(k, { Value: v }), [part.kiid, value]);
    await settle(both);
    note("Alex changed a value", { ref: part.ref, was, value });
    result.drcFinal = await runDrc(A, both);
    note("DRC after the edits", result.drcFinal);
    if (result.drcFinal.violations || result.drcFinal.unconnected) throw new Error(`DRC after the edits: ${JSON.stringify(result.drcFinal)}`);
    // The version after the rip-up: the last one before Riley's route
    const vs = (await (await fetch(`${base}/api/boards/${boardId}/history?limit=50`, { headers: { cookie: alex.cookie } })).json()).versions;
    result.versions = vs.map((v) => ({ seq: v.seq, author: v.author, summary: v.summary ?? v.label ?? null }));
    const target = rippedSeq; // (the board with the net ripped up: before Riley's route and Alex's value)
    await A.page.click("#history-panel .panel-toggle").catch(() => {});
    await waitIn(A, () => document.querySelectorAll("#history-body .history-row").length >= 2, null, 30000);
    const more = A.page.locator(`#history-body .history-row-menu[aria-label="More actions for version ${target}"]`);
    if (await more.count()) {
      await more.click();
      await A.page.locator(`.popup-menu [role="menuitem"][data-label="Compare with live"]`).click();
    } else await ev(A, (s) => window.sharedcopper.collab.history.plan({ mode: "compare", seq: s }), target);
    const compared = () => {
      const h = window.sharedcopper.collab.history;
      const bar = document.querySelector(".history-bar");
      return h.planView?.plan && h.lastDiff && bar && !bar.hidden && !bar.innerText.includes("Calculating");
    };
    await waitIn(A, compared, null, 90000);
    await A.page.click(".history-bar button:has-text('Zoom to changes')");
    await A.page.waitForTimeout(600);
    const zoomed = await ev(A, () => ({ ...window.sharedcopper.collab.view.camera }));
    result.compare = await ev(A, () => ({ bar: document.querySelector(".history-bar").innerText, counts: window.sharedcopper.collab.history.planView.plan.counts }));
    await shot(A, "history-compare.png");
    await darkShot(A, "history-compare-dark.png");
    await A.page.click(".history-bar button:has-text('Back to live')");
    const live = () => document.querySelector(".history-bar").hidden && !document.getElementById("collab-tools").inert;
    await waitIn(A, live);

    // ---- Clip (c): the live board at the compare's framing; Alex opens the compare from History (the version's ⋯
    // menu, Compare with live), holds, and goes Back to live
    if (CLIPS.has("c")) {
      const cam = await ev(A, () => ({ ...window.sharedcopper.collab.view.camera }));
      result.clipCompareCamera = { zoomed, afterBack: cam };
      if (["centerX", "centerY", "nmPerPixel"].some((k) => cam[k] !== zoomed[k])) await boardView(A, zoomed.centerX, zoomed.centerY, zoomed.nmPerPixel * SCALE);
      // The version's row shown: its group (Riley's: the rip-up and the route) expanded
      const menuSel = `#history-body .history-row-menu[aria-label="More actions for version ${target}"]`;
      for (let i = 0; i < 10 && !(await A.page.locator(menuSel).count()); i++) {
        if (!(await ev(A, () => { const b = document.querySelector('#history-body .history-expand[aria-expanded="false"]'); b?.click(); return !!b; }))) break;
        await A.page.waitForTimeout(250);
      }
      if (!(await A.page.locator(menuSel).count())) throw new Error(`clip c: no row for version ${target} in History`);
      await ev(A, (s) => document.querySelector(s).scrollIntoView({ block: "nearest" }), menuSel);
      await addPointer(A.page);
      const stage = await ev(A, () => document.getElementById("stage").getBoundingClientRect().toJSON());
      const home = { x: stage.left + stage.width * 0.6, y: stage.top + stage.height * 0.62 };
      const centre = async (sel) => {
        const b = await A.page.locator(sel).first().boundingBox();
        if (!b) throw new Error(`clip c: ${sel} not shown`);
        return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      };
      const c = await record(A, "c-history-compare", undefined, async (c) => {
        await pointTo(A.page, home.x, home.y);
        await c.take(30);
        const menuAt = await centre(menuSel);
        await glideClip(c, A, home, menuAt, 18);
        await A.page.mouse.click(menuAt.x, menuAt.y);
        await A.page.waitForTimeout(300);
        await c.take(9);
        const itemAt = await centre(`.popup-menu [role="menuitem"][data-label="Compare with live"]`);
        await glideClip(c, A, menuAt, itemAt, 8);
        await A.page.mouse.click(itemAt.x, itemAt.y);
        await waitIn(A, compared, null, 90000);
        await A.page.waitForTimeout(600);
        result.clipCompareCounts = await ev(A, () => window.sharedcopper.collab.history.planView.plan.counts);
        await c.take(75);
        const backAt = await centre(".history-bar button:has-text('Back to live')");
        await glideClip(c, A, itemAt, backAt, 14);
        await A.page.mouse.click(backAt.x, backAt.y);
        await waitIn(A, live);
        await A.page.waitForTimeout(300);
        await c.take(15);
        await glideClip(c, A, backAt, home, 18);
      });
      await removePointer(A.page);
      note("clip c-history-compare", c.summary());
    }
    // Every staging edit undone, newest first: Alex's value (the schematic still says the old one: Update PCB below
    // would list it), then Riley's route and rip-up. The board is the demo's own again, to the micron; DRC again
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

  // ---- (d) Fabrication Outputs: Gerbers generated
  {
    for (const p of both) await boardView(p, box[0] + box[2] / 2, box[1] + box[3] / 2, Math.max((box[2] * 1.1) / st.width, (box[3] * 1.1) / st.height));
    await A.page.click("#doc-menu-btn");
    await A.page.locator(".popup-menu [role=menuitem]", { hasText: "Fabrication Outputs…" }).click();
    await waitIn(A, () => window.sharedcopper.collab.fabOutputs.shown);
    await A.page.locator("#fab-outputs .fab-outputs [role=radio]", { hasText: /^Gerbers$/ }).click();
    await A.page.waitForTimeout(300);
    // (the dialog closes on Generate: the shot is of the choice, then the job runs to check it does)
    await shot(A, "fab-outputs.png");
    await darkShot(A, "fab-outputs-dark.png");
    const [d] = await Promise.all([A.page.waitForEvent("download", { timeout: 180000 }), A.page.locator("#fab-outputs button[type=submit]").click()]);
    result.fabDownload = d.suggestedFilename();
  }

  // ---- (b) the schematic: Riley changes a value and stays on the symbol; Alex previews Update PCB from Schematic
  {
    // 1440×900 for the schematic (the dock's Sheets list fits whole rows there)
    for (const p of both) await p.page.setViewportSize(SCH_VIEWPORT);
    for (const p of both) await ev(p, () => window.sharedcopper.project.setMode("sch"));
    await A.page.waitForTimeout(800);
    const root = await ev(A, () => window.sharedcopper.project.current()?.path);
    const refs = (await ev(A, () => window.sharedcopper.collab.list("FOOTPRINT"))).map((f) => f.ref ?? f.reference).filter((r) => /^R\d+$/.test(r ?? ""));
    const places = await ev(A, (r) => window.sharedcopper.project.findSymbols(r), refs);
    // A resistor on the sheet shown
    const onRoot = places.filter((x) => x.path === root || places.every((y) => y.path !== root));
    const sym = onRoot.sort((p, q) => p.ref.localeCompare(q.ref, undefined, { numeric: true }))[0];
    if (!sym) throw new Error(`no resistor on the sheet shown (${root})`);
    const c = [sym.bbox[0] + sym.bbox[2] / 2, sym.bbox[1] + sym.bbox[3] / 2];
    // The sheet framed around the symbol, about two thirds of it across
    const schW = await ev(A, () => document.getElementById("sch-canvas").getBoundingClientRect().width);
    const schNmPerPx = Math.max(180e6 / schW, 20000);
    const schView = (p) => ev(p, ([cx, cy, k]) => window.sharedcopper.project.pane.setViewport({ cx, cy, nmPerCssPixel: k }), [...c, schNmPerPx]);
    for (const p of both) await schView(p);
    await A.page.waitForTimeout(500);
    // A point near the symbol's centre where a hit test finds it (and its value there)
    const symbolAt = (p) => ev(p, async ([x, y, ref]) => {
      const prj = window.sharedcopper.project;
      const r = document.getElementById("sch-canvas").getBoundingClientRect();
      const c = prj.toClient(x, y);
      for (let d = 0; d <= 200; d += 6)
        for (const [dx, dy] of [[0, 0], [0, -1], [0, 1], [-1, 0], [1, 0]]) {
          const h = await prj.hitTest(c.x + dx * d - r.left, c.y + dy * d - r.top);
          if (h?.type === "Symbol" && h.symbol?.reference === ref) return { x: c.x + dx * d, y: c.y + dy * d, value: h.symbol.value };
          if (!d) break;
        }
      throw new Error(`no point on ${ref} near (${c.x}, ${c.y})`);
    }, [...c, sym.ref]);
    const schWas = (await symbolAt(A)).value;
    await ev(S, ([k]) => window.sharedcopper.project.setProps(k, { Value: "4.7K" }), [sym.uuid]);
    await settle(both);
    // Riley selects it and rests their pointer on it: a point near its centre where a hit test finds the symbol
    const at = await symbolAt(S);
    await S.page.mouse.move(at.x, at.y);
    await S.page.mouse.click(at.x, at.y);
    await S.page.mouse.move(at.x + 40, at.y + 24, { steps: 4 });
    await waitIn(A, () => [...window.sharedcopper.project.session.peers.values()].some((p) => p.name === "Riley" && p.presence.cursor), null, 10000).catch(() => {});
    note("Riley changed a value on the schematic", { ref: sym.ref, sheet: sym.path });
    await A.page.locator("#sch-canvas").click({ position: { x: 5, y: 5 } });
    await A.page.keyboard.press("Escape");
    result.updatePcbScroll = await previewUpdate(A);
    result.updatePcb = (await ev(A, () => window.sharedcopper.project.updatePcb.last?.report ?? [])).filter((l) => l.severity !== "info").map((l) => l.text).slice(0, 12);
    await shot(A, "schematic-update-pcb.png");
    await darkShot(A, "schematic-update-pcb-dark.png");
    await ev(A, () => window.sharedcopper.project.updatePcb.hide());
    await A.page.locator('#sch-draw [data-action="fieldsTable"]').click();
    await A.page.waitForFunction(() => window.sharedcopper.project.fieldsTable.table?.ok, null, { timeout: 90000 });
    await A.page.waitForTimeout(600);
    await shot(A, "schematic-fields-table.png");

    // ---- Clip (b): Riley's page in Split, the schematic half framed as the still, the board half on the part's
    // footprint, Update PCB previewed; Riley clicks Update PCB and the new value lands on the board. Then undone (on
    // the board), previewed again, and the pointer back where it began
    if (CLIPS.has("b")) {
      await ev(S, () => window.sharedcopper.project.setMode("split"));
      await S.page.waitForTimeout(1000);
      result.splitLayout = await ev(S, () => ({ mode: window.sharedcopper.project.mode(), sch: document.getElementById("sch-canvas").getBoundingClientRect().toJSON(), board: document.getElementById("stage").getBoundingClientRect().toJSON() }));
      if (result.splitLayout.mode !== "split") throw new Error(`clip b: Split shows as ${result.splitLayout.mode} at ${SCH_VIEWPORT.width} px`);
      // Riley's selection cleared (its Properties panel in the dock would push Update PCB down), the schematic framed
      await S.page.keyboard.press("Escape");
      await schView(S);
      const fp = (await ev(S, () => window.sharedcopper.collab.list("FOOTPRINT"))).find((f) => (f.ref ?? f.reference) === sym.ref);
      if (!fp) throw new Error(`clip b: no ${sym.ref} on the board`);
      // (by reference: Update PCB may replace the footprint, with a new kiid)
      const boardValue = () => ev(S, async (ref) => {
        const f = (await window.sharedcopper.collab.list("FOOTPRINT")).find((f) => (f.ref ?? f.reference) === ref);
        return f ? (await window.sharedcopper.collab.info(f.kiid))?.value : null;
      }, sym.ref);
      const fpWas = await boardValue();
      if (!fpWas) throw new Error(`clip b: no value for ${sym.ref} on the board`);
      // The board framed on the footprint and its value (drawn below it), 16 mm across
      await boardView(S, fp.bbox[0] + fp.bbox[2] / 2, fp.bbox[1] + fp.bbox[3] / 2 + 1.2e6, 16e6 / result.splitLayout.board.width);
      await S.page.waitForTimeout(500);
      // The dock is shared with the board's panels in Split: Layers and Selection Filter collapsed for room, and the
      // Sheets panel (where Update PCB is) scrolled to show the panel from its button to Riley's change
      await ev(S, () => {
        for (const id of ["layers-panel", "selection-panel"]) {
          const panel = document.getElementById(id);
          if (!panel.classList.contains("collapsed")) panel.querySelector(".panel-toggle").click();
        }
      });
      const updateInView = async () => {
        await previewUpdate(S);
        return ev(S, () => {
          const dock = document.getElementById("sheets-panel");
          const mine = [...document.querySelectorAll("#sch-update-pcb .report-lines li")].find((li) => /to 4\.7K/.test(li.textContent));
          const btn = document.querySelector("#sch-update-pcb .primary-btn");
          // The panel's title at the top, if Riley's change still shows; else the change at the bottom
          const panel = document.getElementById("sch-update-pcb");
          dock.scrollTop += panel.getBoundingClientRect().top - dock.getBoundingClientRect().top;
          if (mine.getBoundingClientRect().bottom + 8 > dock.getBoundingClientRect().bottom) dock.scrollTop += mine.getBoundingClientRect().bottom + 8 - dock.getBoundingClientRect().bottom;
          const d = dock.getBoundingClientRect(), b = btn.getBoundingClientRect();
          return { scrollTop: dock.scrollTop, buttonShown: b.top >= d.top && b.bottom <= d.bottom };
        }).then(async (r) => {
          // (showing the panel moves the schematic's view: framed as the still again)
          await schView(S);
          return r;
        });
      };
      result.clipUpdatePcbPanel = await updateInView();
      if (!result.clipUpdatePcbPanel.buttonShown) throw new Error(`clip b: the Update PCB button and Riley's change don't fit the dock together: ${JSON.stringify(result.clipUpdatePcbPanel)}`);
      await addPointer(S.page);
      let applied, drcApplied;
      const centre = c;
      const clipB = await record(S, "b-update-pcb", undefined, async (c) => {
        // (where things are now: the rehearsal may have moved them)
        const symAt = await ev(S, ([x, y]) => window.sharedcopper.project.toClient(x, y), centre);
        const home = { x: symAt.x + 40, y: symAt.y + 24 };
        const btn = await S.page.locator("#sch-update-pcb .primary-btn").boundingBox();
        if (!btn) throw new Error("clip b: no Update PCB button shown");
        const btnAt = { x: btn.x + btn.width / 2, y: btn.y + btn.height / 2 };
        await pointTo(S.page, home.x, home.y);
        await c.take(45);
        await glideClip(c, S, home, btnAt, 20);
        await S.page.mouse.click(btnAt.x, btnAt.y);
        await waitIn(S, () => /PCB updated/.test(document.getElementById("sch-update-pcb").innerText), null, 60000);
        await settle(both);
        applied = await boardValue();
        if (applied !== "4.7K") throw new Error(`clip b: ${sym.ref} on the board is ${applied} after Update PCB`);
        drcApplied = await runDrc(S, both, { quiet: true });
        await c.take(84);
        await ev(S, () => window.sharedcopper.collab.session.undo());
        await settle(both);
        if ((await boardValue()) !== fpWas) throw new Error(`clip b: ${sym.ref} on the board is ${await boardValue()} after the undo, not ${fpWas}`);
        const drcUndone = await runDrc(S, both, { quiet: true });
        if (drcUndone.violations || drcUndone.unconnected) throw new Error(`clip b: DRC after the undo ${JSON.stringify(drcUndone)}`);
        await updateInView();
        await c.take(24);
        await glideClip(c, S, btnAt, home, 20);
      });
      await removePointer(S.page);
      note("clip b-update-pcb", { ...clipB.summary(), board: [fpWas, applied], drcApplied: [drcApplied.violations, drcApplied.unconnected] });
    }

    // Riley's value on the schematic undone (the last staging edit)
    await ev(S, () => window.sharedcopper.project.undo());
    await settle(both);
    const schNow = (await symbolAt(A)).value;
    note("Riley's schematic edit undone", { ref: sym.ref, was: schWas, now: schNow });
    if (schWas === undefined || schNow !== schWas) throw new Error(`${sym.ref} on the schematic is ${schNow} after the undo, not ${schWas}`);
  }

  // Every clip ends on the frame it began with
  for (const c of Object.values(clips)) {
    const s = c.summary();
    const loops = {};
    for (const t of ["light", "dark"]) loops[t] = (await readFile(c.file(t, 0))).equals(await readFile(c.file(t, c.count - 1)));
    result.clips[c.name] = { ...s, loops };
    if (!loops.light || !loops.dark) throw new Error(`clip ${c.name} doesn't end on its first frame: ${JSON.stringify(loops)}`);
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
