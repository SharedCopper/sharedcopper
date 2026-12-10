// SPDX-License-Identifier: AGPL-3.0-or-later
// Screenshots for the public website (sharedcopper.com), staged on purpose rather than taken from the test suites.
// The document server (data dir) and two signed-in headless Chromium pages, "Alex" and "Sam" (made-up names, no real
// person, example.com accounts that never show), on one project: KiCad's public pic_programmer demo (board and
// schematic). Nothing opens on any screen. Desktop viewport 1440×900 at deviceScaleFactor 2, lossless PNG.
//
//   hero-light.png, hero-dark.png  Alex's board page while Sam routes a connection: Sam's cursor at the router's
//                    head, his route in progress, both avatars in the header, DRC run on the server just before.
//                    (Staging: Sam rips up one two-pad net's tracks, DRC runs, then Sam re-routes it along the old
//                    path by mouse and stops part way. Afterwards he abandons it and undoes the rip-up.)
//   schematic-update-pcb.png       the schematic with Sam's cursor and selection on a symbol whose value he changed,
//                    Alex's Update PCB from Schematic panel listing the change (previewed, not applied)
//   schematic-fields-table.png     the same sheet with the Symbol Fields Table open
//   history-compare.png            the ripped-up version compared with the live board: the net's tracks (added) and Alex's new
//                    value on a part (changed), zoomed to the changes; DRC run again first (0 and 0)
//   fab-outputs.png                Fabrication Outputs with Gerbers chosen (then generated: the zip downloads)
// Every frame is checked for text that must not ship (the old product name, hosts, emails, error banners): the
// findings go to results.json, and any of them fails the run.
//
//   node site-shots.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --fplib <dir> --symlib <dir>
//                       --app <dist> --demos <kicad demos dir> --out <dir> [--renderer webgpu|cairo]
//   env: HERO_ZOOM (the share of the board's width the hero shows; default 0.6)
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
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
const VIEWPORT = { width: 1440, height: 900 };
const SCALE = 2;
const HERO_ZOOM = Number(process.env.HERO_ZOOM || 0.6);

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const dataDir = join(out, "data");

// ---- Accounts: Alex owns the org the project lives in ("alex"), Sam edits in it
const alex = testAccount(dataDir, { login: "alex", name: "Alex" });
const sam = testAccount(dataDir, { login: "sam", name: "Sam", role: "editor", in: alex.org });

const server = spawn(
  process.execPath,
  [serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--fplib", opt("fplib"), "--symlib", opt("symlib"), "--app", opt("app"),
    "--port", String(port), "--data", dataDir, "--public-repos", "deny"],
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SHAREDCOPPER_REVISION: "site-shots" } },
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

const result = { renderer, viewport: VIEWPORT, deviceScaleFactor: SCALE, steps: [], shots: {}, leaks: [] };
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
async function audit(p, file) {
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
  result.shots[file] = { ...(result.shots[file] ?? {}), popups: found.popups };
  if (leaks.length) result.leaks.push({ file, leaks });
}
/** A full-page PNG of @a p, audited. @a park: the pointer off the page first (no hover states or tooltips; not on
 *  a page whose pointer is part of the scene: it is that user's cursor on the other pages). */
async function shot(p, file, { park = true } = {}) {
  if (park) await p.page.mouse.move(0, 0, { steps: 1 }).catch(() => {});
  await p.page.waitForTimeout(400);
  await p.page.screenshot({ path: join(out, file), type: "png" });
  await audit(p, file);
  console.error(`shot ${file}`);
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

/**
 * A two-pad net routed with one chain of segments on one layer, no vias or arcs: what Sam rips up and routes again.
 * Returns its segments' kiids and the chain's vertices from one pad to the other (the chain's ends are the pads').
 * (Pads are footprints' children, not listed as board items: they are counted from the board file.)
 */
async function pickNet(p) {
  const text = await ev(p, () => window.sharedcopper.collab.boardText());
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
    // Long enough to read at the hero's zoom, with a few corners to follow; short enough to stay in one area
    const score = Math.abs(length - 30e6) / 1e6 + (verts.length < 4 ? 20 : 0) + (verts.length > 8 ? 10 : 0);
    candidates.push({ net, layer: segs[0].layer, kiids: segs.map((s) => s.kiid), verts, length, score });
  }
  candidates.sort((x, y) => x.score - y.score);
  if (!candidates.length) throw new Error("no two-pad net routed with one chain of segments");
  return { pick: candidates[0], others: candidates.slice(1, 6).map((c) => [c.net, Math.round(c.length / 1e5) / 10, c.verts.length]) };
}

/** The board's extent (footprints and tracks), nm. */
async function boardBox(p) {
  const items = [...(await ev(p, () => window.sharedcopper.collab.list("FOOTPRINT"))), ...(await ev(p, () => window.sharedcopper.collab.list("PCB_TRACK")))];
  const x0 = Math.min(...items.map((i) => i.bbox[0])), y0 = Math.min(...items.map((i) => i.bbox[1]));
  const x1 = Math.max(...items.map((i) => i.bbox[0] + i.bbox[2])), y1 = Math.max(...items.map((i) => i.bbox[1] + i.bbox[3]));
  return [x0, y0, x1 - x0, y1 - y0];
}

/** Run DRC on the server from @a p's page and wait for both pages to have the result for the current seq. */
async function runDrc(p, pages) {
  const seq = await boardSeq();
  await p.page.click("#drc");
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

let A = null;
let S = null;
try {
  // ---- The project: KiCad's pic_programmer demo, uploaded by Alex into his org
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
  S = await open(sam);
  const both = [A, S];
  for (const p of both) await ev(p, () => window.sharedcopper.project.setMode("board"));
  result.drawnWith = { Alex: await ev(A, () => window.sharedcopper.rendererInfo()), Sam: await ev(S, () => window.sharedcopper.rendererInfo()) };

  // DRC on the demo as uploaded (what the hero's badge will say, but for the connection ripped up below)
  result.drcAsUploaded = await runDrc(A, both);
  note("DRC as uploaded", result.drcAsUploaded);

  // ---- (a) hero: Sam rips up a net and routes it again while Alex watches
  const { pick, others } = await pickNet(A);
  note("net to route", { net: pick.net, layer: pick.layer, lengthMm: Math.round(pick.length / 1e5) / 10, vertices: pick.verts.length, others });
  const box = await boardBox(A);
  const st = await ev(A, () => document.getElementById("stage").getBoundingClientRect().toJSON());
  const nmPerPx = Math.max((box[2] * HERO_ZOOM) / st.width, (box[3] * HERO_ZOOM) / st.height);
  // Centred mostly on the route, kept on the board
  const rc = pick.verts.reduce((s, v) => [s[0] + v[0] / pick.verts.length, s[1] + v[1] / pick.verts.length], [0, 0]);
  const halfW = (st.width / 2) * nmPerPx, halfH = (st.height / 2) * nmPerPx;
  const clamp = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.min(Math.max(v, lo), hi));
  const cx = clamp(0.3 * (box[0] + box[2] / 2) + 0.7 * rc[0], box[0] + halfW, box[0] + box[2] - halfW);
  const cy = clamp(0.3 * (box[1] + box[3] / 2) + 0.7 * rc[1], box[1] + halfH, box[1] + box[3] - halfH);
  for (const p of both) await boardView(p, cx, cy, nmPerPx);

  await ev(S, (k) => window.sharedcopper.collab.remove(k), pick.kiids);
  await settle(both);
  const rippedSeq = await boardSeq();
  result.drcHero = await runDrc(S, both);
  note("DRC with the net ripped up", result.drcHero);

  // Sam routes along the old path: every corner but the last fixed by clicks, then the head part way along the last leg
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
  const fixed = Math.max(1, verts.length - 3);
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
  const head = { x: at.x + (next.x - at.x) * 0.65, y: at.y + (next.y - at.y) * 0.65 };
  await glide(at, head);
  await S.page.waitForTimeout(300);
  await waitIn(A, () => [...window.sharedcopper.collab.session.peers.values()].some((p) => p.name === "Sam" && p.presence.route?.tracks?.length && p.presence.cursor), null, 10000);
  await A.page.waitForTimeout(500);
  result.heroPresence = await ev(A, () => [...window.sharedcopper.collab.session.peers.values()].map((p) => ({ name: p.name, route: p.presence.route ? { net: p.presence.route.net, tracks: p.presence.route.tracks?.length } : null, cursor: !!p.presence.cursor })));
  result.heroDrcLine = await ev(A, () => document.getElementById("drc-summary").textContent);
  await shot(A, "hero-light.png");
  await A.page.emulateMedia({ colorScheme: "dark" });
  await shot(A, "hero-dark.png");
  await A.page.emulateMedia({ colorScheme: "light" });
  // Sam's own screen, for comparison (his pointer stays where it is: the router's head follows it)
  await shot(S, "hero-sam-light.png", { park: false });
  await S.page.emulateMedia({ colorScheme: "dark" });
  await shot(S, "hero-sam-dark.png", { park: false });
  await S.page.emulateMedia({ colorScheme: "light" });

  // The route abandoned (Esc) and Sam's rip-up undone (Ctrl+Z): the board is back to the demo's own routing, to the
  // micron. (A route finished by hand is not the old one exactly, and the ground pour keeps the old route's gap until
  // a refill; a refill is a change to the whole pour, which a compare then shows across the board.)
  await S.page.keyboard.press("Escape");
  await waitIn(S, () => !window.sharedcopper.collab.route.routing, null, 8000);
  await S.page.keyboard.press("Escape");
  await S.page.keyboard.press("Control+z");
  await S.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, rippedSeq, { timeout: 30000 });
  await settle(both);
  const unrouted = (await ev(A, () => window.sharedcopper.collab.ratsnest())).length;
  note("Sam abandoned the route and undid the rip-up", { unrouted });
  if (unrouted) throw new Error(`${unrouted} unrouted after the undo`);

  // ---- (c) history: Alex changes a part's value, DRC again, then the ripped-up version compared with live
  {
    const fps = (await ev(A, () => window.sharedcopper.collab.list("FOOTPRINT"))).map((f) => ({ ...f, ref: f.ref ?? f.reference })).filter((f) => !f.locked && f.ref && !f.ref.startsWith("#"));
    // The resistor nearest the route gets a new value (a change that moves nothing: every connection stays routed)
    const part = fps.filter((f) => /^R\d+$/.test(f.ref)).sort((p, q) => Math.hypot(p.x - rc[0], p.y - rc[1]) - Math.hypot(q.x - rc[0], q.y - rc[1]))[0];
    const was = (await ev(A, (k) => window.sharedcopper.collab.info(k), part.kiid)).value;
    const value = was === "68K" ? "56K" : "68K";
    await ev(A, ([k, v]) => window.sharedcopper.collab.setProps(k, { Value: v }), [part.kiid, value]);
    await settle(both);
    note("Alex changed a value", { ref: part.ref, was, value });
    result.drcFinal = await runDrc(A, both);
    note("DRC after the edits", result.drcFinal);
    // The version after the rip-up: the last one before Sam's route
    const vs = (await (await fetch(`${base}/api/boards/${boardId}/history?limit=50`, { headers: { cookie: alex.cookie } })).json()).versions;
    result.versions = vs.map((v) => ({ seq: v.seq, author: v.author, summary: v.summary ?? v.label ?? null }));
    const target = rippedSeq; // (the board with the net ripped up: before Sam's undo brought the tracks back and Alex's value)
    await A.page.click("#history-panel .panel-toggle").catch(() => {});
    await waitIn(A, () => document.querySelectorAll("#history-body .history-row").length >= 2, null, 30000);
    const more = A.page.locator(`#history-body .history-row-menu[aria-label="More actions for version ${target}"]`);
    if (await more.count()) {
      await more.click();
      await A.page.locator(`.popup-menu [role="menuitem"][data-label="Compare with live"]`).click();
    } else await ev(A, (s) => window.sharedcopper.collab.history.plan({ mode: "compare", seq: s }), target);
    await waitIn(A, () => {
      const h = window.sharedcopper.collab.history;
      const bar = document.querySelector(".history-bar");
      return h.planView?.plan && h.lastDiff && bar && !bar.hidden && !bar.innerText.includes("Calculating");
    }, null, 90000);
    await A.page.click(".history-bar button:has-text('Zoom to changes')");
    await A.page.waitForTimeout(600);
    result.compare = await ev(A, () => ({ bar: document.querySelector(".history-bar").innerText, counts: window.sharedcopper.collab.history.planView.plan.counts }));
    await shot(A, "history-compare.png");
    await A.page.click(".history-bar button:has-text('Back to live')");
    await waitIn(A, () => document.querySelector(".history-bar").hidden && !document.getElementById("collab-tools").inert);
    // Alex undoes his value (the schematic still says the old one: Update PCB below would list it), DRC again
    await ev(A, () => window.sharedcopper.collab.session.undo());
    await settle(both);
    result.drcAfterUndo = await runDrc(A, both);
    note("Alex undid his value; DRC", result.drcAfterUndo);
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
    const [d] = await Promise.all([A.page.waitForEvent("download", { timeout: 180000 }), A.page.locator("#fab-outputs button[type=submit]").click()]);
    result.fabDownload = d.suggestedFilename();
  }

  // ---- (b) the schematic: Sam changes a value and stays on the symbol; Alex previews Update PCB from Schematic
  {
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
    for (const p of both) await ev(p, async ([cx, cy]) => {
      const r = document.getElementById("sch-canvas").getBoundingClientRect();
      await window.sharedcopper.project.pane.setViewport({ cx, cy, nmPerCssPixel: Math.max(180e6 / r.width, 20000) });
    }, c);
    await A.page.waitForTimeout(500);
    await ev(S, ([k]) => window.sharedcopper.project.setProps(k, { Value: "4.7K" }), [sym.uuid]);
    await settle(both);
    // Sam selects it and rests his pointer on it: a point near its centre where a hit test finds the symbol
    const at = await ev(S, async ([x, y, ref]) => {
      const prj = window.sharedcopper.project;
      const r = document.getElementById("sch-canvas").getBoundingClientRect();
      const c = prj.toClient(x, y);
      for (let d = 0; d <= 200; d += 6)
        for (const [dx, dy] of [[0, 0], [0, -1], [0, 1], [-1, 0], [1, 0]]) {
          const h = await prj.hitTest(c.x + dx * d - r.left, c.y + dy * d - r.top);
          if (h?.type === "Symbol" && h.symbol?.reference === ref) return { x: c.x + dx * d, y: c.y + dy * d };
          if (!d) break;
        }
      throw new Error(`no point on ${ref} near (${c.x}, ${c.y})`);
    }, [...c, sym.ref]);
    await S.page.mouse.move(at.x, at.y);
    await S.page.mouse.click(at.x, at.y);
    await S.page.mouse.move(at.x + 40, at.y + 24, { steps: 4 });
    await waitIn(A, () => [...window.sharedcopper.project.session.peers.values()].some((p) => p.name === "Sam" && p.presence.cursor), null, 10000).catch(() => {});
    note("Sam changed a value on the schematic", { ref: sym.ref, sheet: sym.path });
    await A.page.locator("#sch-canvas").click({ position: { x: 5, y: 5 } });
    await A.page.keyboard.press("Escape");
    await ev(A, () => window.sharedcopper.project.updatePcb.show());
    await A.page.waitForFunction(() => window.sharedcopper.project.updatePcb.last, null, { timeout: 60000 });
    await ev(A, () => window.sharedcopper.project.updatePcb.preview());
    await A.page.waitForTimeout(600);
    // Infos hidden (KiCad's "Processing symbol…" lines): the actions and warnings, with Sam's change in view
    const infos = A.page.locator('#sch-update-pcb .chip[data-severity="info"]');
    await infos.click();
    await A.page.waitForTimeout(300);
    if (/Processing symbol/.test(await ev(A, () => document.getElementById("sch-update-pcb").innerText))) await infos.click();
    await A.page.waitForTimeout(300);
    await A.page.locator("#sch-update-pcb").getByText(/value from .* to 4\.7K/).first().scrollIntoViewIfNeeded().catch(() => {});
    result.updatePcb = (await ev(A, () => window.sharedcopper.project.updatePcb.last?.report ?? [])).filter((l) => l.severity !== "info").map((l) => l.text).slice(0, 12);
    await shot(A, "schematic-update-pcb.png");
    await ev(A, () => window.sharedcopper.project.updatePcb.hide());
    await A.page.locator('#sch-draw [data-action="fieldsTable"]').click();
    await A.page.waitForFunction(() => window.sharedcopper.project.fieldsTable.table?.ok, null, { timeout: 90000 });
    await A.page.waitForTimeout(600);
    await shot(A, "schematic-fields-table.png");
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
