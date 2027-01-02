// SPDX-License-Identifier: AGPL-3.0-or-later
// More pictures for the public website (sharedcopper.com), beside site-shots.mjs's: one scene per feature, each with a
// document server, a data dir, and headless Chromium pages of its own, so the scenes can run at the same time. "Alex" and
// "Riley" are made-up names. The boards are ones that come with KiCad and may be shown: pic_programmer, its simulation
// demos, RoyalBlue54L Feather (CERN-OHL-P), and Tiny Tapeout (Apache 2.0). (Not StickHub: its license is NonCommercial.)
// Each picture is taken light and dark (<scene>.png, <scene>-dark.png), at twice the size. What must not ship (hosts,
// emails, error messages) fails the scene. The scenes named clip-* write a demo's frames instead (<out>/clips/).
//
//   node site-features.mjs --scene <name> --server <server/src/main.ts> --core <dir> --fonts <dir> --fplib <dir>
//                          --symlib <dir> --app <dist> --demos <kicad demos dir> --out <dir> [--port n] [--frames a-b]
//                          [--places id,id]
// The scene "places" opens each of --places (app/src/places/places.ts) by its link and takes what it shows, so a link
// that no longer opens fails the picture.
// (scripts/site-features-test.sh runs them, and encodes the demos.)
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { frameSetup, SETUP_PAGES } from "./site-places.mjs";
import { testAccount } from "../../server/test/test-org.ts";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const scene = opt("scene");
// (A demo's frames from..to of --total: several runs side by side record one demo)
const [FROM, TO] = opt("frames", "0-0").split("-").map(Number);
const out = opt("out");
const demos = opt("demos");
const port = Number(opt("port", "8791"));
const serverPath = opt("server");
const { zipSync } = createRequire(serverPath)("fflate");
const VIEWPORT = { width: 1280, height: 800 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await rm(join(out, scene + FROM), { recursive: true, force: true });
await mkdir(join(out, scene + FROM), { recursive: true });
const dataDir = join(out, scene + FROM, "data");
const alex = testAccount(dataDir, { login: "alex", name: "Alex" });
const riley = testAccount(dataDir, { login: "riley", name: "Riley", role: "editor", in: alex.org });

const serverLog = [];
const server = spawn(
  process.execPath,
  [serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--fplib", opt("fplib"), "--symlib", opt("symlib"), "--app", opt("app"), "--port", String(port), "--data", dataDir, "--public-repos", "deny"],
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SHAREDCOPPER_REVISION: "site-features", QUOTAS: "off" } },
);
for (const s of [server.stdout, server.stderr]) s.on("data", (d) => serverLog.push(String(d)));
for (const t = Date.now(); !serverLog.join("").includes("listening on"); await sleep(50)) {
  if (server.exitCode !== null || Date.now() - t > 60000) throw new Error(`the server did not start: ${serverLog.join("")}`);
}
const base = `http://127.0.0.1:${port}`;
const browser = await chromium.launch({ headless: true, args: [...WEBGPU_FLAGS, "--enable-unsafe-swiftshader"] });
const logs = [];
const leaks = [];

// ---- People and projects
const cookiesOf = (who) =>
  who.cookie.split(/;\s*/).map((c) => {
    const eq = c.indexOf("=");
    return { name: c.slice(0, eq), value: c.slice(eq + 1), domain: "127.0.0.1", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" };
  });
async function pageOf(who, o = {}) {
  const ctx = await browser.newContext({
    viewport: VIEWPORT, deviceScaleFactor: 2, colorScheme: "light", locale: "en-US", timezoneId: "America/Los_Angeles", ...o,
    storageState: { cookies: who ? cookiesOf(who) : [], origins: [] },
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${who?.name} pageerror: ${e.message}`));
  page.on("console", (m) => /error|warn/i.test(m.type()) && logs.push(`${who?.name} ${m.type()}: ${m.text()}`));
  return { ctx, page, name: who?.name ?? "nobody" };
}
const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
async function walk(dir) {
  const files = {};
  async function go(d) {
    for (const name of await readdir(d)) {
      const f = join(d, name);
      if ((await stat(f)).isDirectory()) await go(f);
      else files[relative(dir, f).split("\\").join("/")] = new Uint8Array(await readFile(f));
    }
  }
  await go(dir);
  return files;
}
const as = (who, o = {}) => ({ ...o, headers: { ...o.headers, cookie: who.cookie } });
async function upload(path, { name = path.split("/").pop(), files } = {}) {
  const all = files ?? (await walk(join(demos, path)));
  const form = new FormData();
  form.append("zip", new Blob([zipSync(Object.fromEntries(Object.entries(all).map(([p, d]) => [`${name}/${p}`, d])))]), `${name}.zip`);
  form.append("by", "Alex");
  form.set("org", alex.org);
  const res = await fetch(`${base}/api/projects`, as(alex, { method: "POST", body: form }));
  const meta = await res.json();
  if (!res.ok) throw new Error(`upload: ${JSON.stringify(meta)}`);
  return meta;
}
async function open(who, project, mode = "board", o = {}) {
  const p = await pageOf(who, o);
  await p.page.goto(`${base}${project.url}?renderer=webgpu`);
  // (A project without a board has no board session)
  await p.page.waitForFunction((board) => window.sharedcopper?.project?.pane?.view?.camera && window.sharedcopper.project.session?.connected && (!board || window.sharedcopper.collab?.session?.connected), !!project.board, { timeout: 45000 });
  await sleep(300);
  await ev(p, (m) => window.sharedcopper.project.setMode(m), mode);
  await sleep(500);
  return p;
}

// ---- What is done in a page
const menu = async (p, label) => {
  await p.page.click("#doc-menu-btn");
  await p.page.locator(".popup-menu [role=menuitem]", { hasText: label }).first().click();
};
/** The board's canvas centered on (cx, cy) nm, @a k nm per CSS pixel. */
const boardView = (p, cx, cy, k) =>
  ev(p, ([cx, cy, k]) => {
    const st = document.getElementById("stage").getBoundingClientRect();
    window.sharedcopper.collab.view.setViewport(cx - (st.width / 2) * k, cy - (st.height / 2) * k, k);
  }, [cx, cy, k]);
const boardAt = (p, x, y) => ev(p, ([x, y]) => window.sharedcopper.collab.toClient(x, y), [x, y]);
const parts = (p) => ev(p, async () => (await window.sharedcopper.collab.list("FOOTPRINT")).map((f) => ({ ...f, ref: f.ref ?? f.reference })));
const collapse = (p, ids) =>
  ev(p, (ids) => {
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el && !el.hidden && !el.classList.contains("collapsed")) el.querySelector(".panel-toggle")?.click();
    }
  }, ids);
/** The canvas and the panel at its right, without the header. */
const EDITOR = { x: 268, y: 80, width: 1012, height: 632 };
const hideLayers = (p, names) =>
  ev(p, (names) => {
    for (const box of document.querySelectorAll("#layers-panel input[type=checkbox][data-layer]")) {
      const row = box.closest("label, li, .layer-row") ?? box.parentElement;
      if (names.includes(row.textContent.trim()) && box.checked) box.click();
    }
  }, names);
const sheetView = (p, cx, cy, k) => ev(p, ([cx, cy, k]) => window.sharedcopper.project.pane.setViewport({ cx, cy, nmPerCssPixel: k }), [cx, cy, k]);

// ---- Pictures
// (SITE_SHOTS_HIDE: more words, separated by commas, such as the name of the computer that records)
const HIDE = (process.env.SITE_SHOTS_HIDE ?? "").split(",").filter(Boolean).map((w) => new RegExp(w.replace(/[^\w ]/g, "\\$&"), "i"));
const FORBIDDEN = [...HIDE, /kicad\s*web/i, /127\.0\.0\.1|localhost/i, /[\w.+-]+@[\w-]+\.[\w.]+/, /\bfailed\b|exception|uncaught/i];
async function audit(p, file, clip = { x: 0, y: 0, ...VIEWPORT }) {
  const texts = await ev(p, (c) => {
    const inFrame = (r) => r && r.width > 0 && r.height > 0 && r.left < c.x + c.width && r.right > c.x && r.top < c.y + c.height && r.bottom > c.y;
    const seen = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const r = n.parentElement?.getBoundingClientRect();
      const s = n.parentElement && getComputedStyle(n.parentElement);
      if (n.textContent.trim() && inFrame(r) && s.visibility !== "hidden") seen.push(n.textContent.trim());
    }
    for (const i of document.querySelectorAll("input, textarea")) if (inFrame(i.getBoundingClientRect()) && i.value) seen.push(i.value);
    return seen;
  }, clip);
  for (const t of texts) for (const re of FORBIDDEN) if (re.test(t)) leaks.push(`${file}: ${JSON.stringify(t.slice(0, 160))}`);
}
/** <name>.png and <name>-dark.png of @a p: the page, or @a clip (CSS px) of it. @a park: the pointer off the page first. */
async function shot(p, { name = scene, clip, park = true, settle = 500 } = {}) {
  if (park) await p.page.mouse.move(0, 0);
  for (const theme of ["light", "dark"]) {
    await p.page.emulateMedia({ colorScheme: theme });
    await ev(p, () => {
      const s = document.getElementById("status");
      if (s) s.textContent = "";
    });
    await sleep(settle);
    await p.page.screenshot({ path: join(out, `${name}${theme === "dark" ? "-dark" : ""}.png`), clip });
  }
  await audit(p, name, clip);
  await p.page.emulateMedia({ colorScheme: "light" });
  console.error(`shot ${name}`);
}
/** A clip of @a w x @a h around the middle of @a sel. */
async function around(p, sel, w, h) {
  const b = await p.page.locator(sel).first().boundingBox();
  if (!b) throw new Error(`${sel} isn't shown`);
  const at = (v, size, max) => Math.round(Math.min(Math.max(v - size / 2, 0), max - size));
  return { x: at(b.x + b.width / 2, w, VIEWPORT.width), y: at(b.y + b.height / 2, h, VIEWPORT.height), width: w, height: h };
}

/** Frame @a i of a demo, light and dark. */
async function frame(p, name, i, clip) {
  for (const theme of ["light", "dark"]) {
    await p.page.emulateMedia({ colorScheme: theme });
    await sleep(120);
    // (The status bar's text differs from run to run)
    await ev(p, () => {
      const bar = document.getElementById("status")?.parentElement;
      for (const e of bar?.querySelectorAll("*") ?? []) if (!e.children.length && /loaded in|· net |^Ready$/.test(e.textContent)) e.textContent = "";
      return new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
    });
    await p.page.screenshot({ path: join(out, "clips", `${name}-${theme}`, `${String(i).padStart(5, "0")}.png`), clip });
  }
}
const clipDirs = (name) => Promise.all(["light", "dark"].map((t) => mkdir(join(out, "clips", `${name}-${t}`), { recursive: true })));

// ---- The scenes
/** KiCad's pic_programmer, with its sheets' footprint names hidden as KiCad hides them now (its old file shows them). */
async function picProgrammer(change = (text) => text) {
  const files = await walk(join(demos, "pic_programmer"));
  for (const name of Object.keys(files).filter((n) => n.endsWith(".kicad_sch"))) {
    const text = new TextDecoder().decode(files[name]);
    const hidden = text.replace(/(\(property "Footprint"[^\n]*\n(?:\t+\([^\n]*\)\n)*\t+\(effects)\n(?!\t+\(hide)/g, "$1 (hide yes)\n");
    files[name] = new TextEncoder().encode(change(hidden, name));
  }
  return upload("pic_programmer", { files });
}
/** A smaller window for the library editors and the Gerber viewer: all of it, and still readable. */
const SMALL = { viewport: { width: 1120, height: 700 } };
const FEATHER = "royalblue54L_feather";
/** The Feather in 3D, without the models that KiCad's library doesn't have (two switches are there twice). */
async function open3d() {
  const files = await walk(join(demos, FEATHER));
  const name = "RoyalBlue54L-Feather.kicad_pcb";
  const text = new TextDecoder().decode(files[name]);
  const gone = /\r?\n(\t*)\(model "[^"]*(?:SW_Push_1P1T_NO_Vertical_Wuerth_434133025816|LED_Wurth_150044M155260|Texas_RGY_R-PVQFN-N16_EP2\.05x2\.55mm)\.wrl"[\s\S]*?\n\1\)/g;
  files[name] = new TextEncoder().encode(text.replace(gone, ""));
  const a = await open(alex, await upload(FEATHER, { files }));
  await a.page.click('#view-switch [data-mode="3d"]');
  await a.page.waitForFunction(() => window.sharedcopper.get3d?.()?.settled, null, { timeout: 60000 });
  await sleep(1000);
  return a;
}
/** The 3D view from @a azimuth and @a polar (radians), at @a far times the distance it opened at. */
const turn = (p, azimuth, polar, far = 1) =>
  ev(p, async ([azimuth, polar, far]) => {
    const b = window.sharedcopper.get3d().board3d;
    window.firstDistance ??= b.state.distance;
    b.motion = null;
    b.place({ ...b.state, direction: { azimuth, polar }, distance: window.firstDistance * far });
    for (let i = 0; i < 3; i++) await new Promise((ok) => requestAnimationFrame(ok));
  }, [azimuth, polar, far]);
/** The simulator open on KiCad's rectifier, its first run done: with values that leave a ripple to see and tune. */
async function openSimulator() {
  const files = await walk(join(demos, "simulation/rectifier"));
  let text = new TextDecoder().decode(files["rectifier.kicad_sch"]);
  for (const [from, to] of [['"Value" "1k"', '"Value" "100"'], ['"Value" "100k"', '"Value" "10k"'], ["ampl=1 ", "ampl=5 "]]) {
    if (!text.includes(from)) throw new Error(`the rectifier has no ${from}`);
    text = text.replaceAll(from, to);
  }
  files["rectifier.kicad_sch"] = new TextEncoder().encode(text);
  const a = await open(alex, await upload("rectifier", { files }), "sch");
  await menu(a, "Simulator");
  const panel = a.page.locator(".plugin-panel");
  await panel.locator(".pv-split").waitFor({ timeout: 40000 });
  await panel.getByRole("button", { name: "Run", exact: true }).click();
  await sleep(4000);
  // (A taller panel: more of the curves)
  const edge = await a.page.locator(".plugin-panel-edge").boundingBox();
  await a.page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
  await a.page.mouse.down();
  await a.page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2 - 90, { steps: 4 });
  await a.page.mouse.up();
  await sleep(500);
  return { a, panel };
}
const scenes = {
  // The board sways left and right once: 180 frames (6 s), the last of them next to the first
  async "clip-view-3d"() {
    await clipDirs("view-3d");
    const a = await open3d();
    const clip = { x: 268, y: 46, width: 1012, height: 632 };
    for (let i = FROM; i < TO; i++) {
      const t = (2 * Math.PI * i) / 180;
      await turn(a, 0.45 - 0.9 * Math.sin(t), 0.85 + 0.25 * (1 - Math.cos(t)) / 2);
      await frame(a, "view-3d", i, clip);
    }
    await audit(a, "clip-view-3d", clip);
  },
  async erc() {
    // (Without the wire from R18 to its label: something to find)
    const wire = /\t\(wire\n\t+\(pts\n\t+\(xy 190\.5 40\.64\) \(xy 209\.55 40\.64\)[\s\S]*?\n\t\)\n/;
    const a = await open(alex, await picProgrammer((text, name) => {
      if (name !== "pic_programmer.kicad_sch") return text;
      if (!wire.test(text)) throw new Error("R18's wire isn't there");
      return text.replace(wire, "");
    }), "sch");
    await a.page.locator('#sch-draw [data-action="erc"]').click();
    await sleep(3000);
    await a.page.locator(".erc-go", { hasText: /not connected/i }).first().click();
    await sleep(1200);
    const [r18] = await ev(a, () => window.sharedcopper.project.findSymbols(["R18"]));
    await sheetView(a, r18.bbox[0] + r18.bbox[2] / 2, r18.bbox[1] + r18.bbox[3] / 2 + 5.5e6, 85e6 / 776);
    await sleep(600);
    await shot(a, { clip: EDITOR });
  },
  async "view-3d"() {
    const a = await open3d();
    await turn(a, 0.45, 0.85);
    await shot(a, { clip: { x: 268, y: 46, width: 1012, height: 632 } });
  },
  async simulator() {
    const { a } = await openSimulator();
    const all = (await Promise.all(["V1", "R2", "C1", "D1"].map((r) => ev(a, (r) => window.sharedcopper.project.findSymbols([r]), r)))).flat();
    const x = all.map((s) => s.bbox[0] + s.bbox[2] / 2), y = all.map((s) => s.bbox[1] + s.bbox[3] / 2);
    await sheetView(a, (Math.min(...x) + Math.max(...x)) / 2, (Math.min(...y) + Math.max(...y)) / 2, 105e6 / 1000);
    await shot(a, { clip: { x: 0, y: 120, width: 1043, height: 652 } });
  },
  // A part's slider there and back, the curves following: frames 0..90 of 180 (the way back is the same frames)
  async "clip-tune"() {
    await clipDirs("tune");
    const { a, panel } = await openSimulator();
    const [c1, ...rest] = (await Promise.all(["C1", "V1", "R1", "D1", "R2"].map((r) => ev(a, (r) => window.sharedcopper.project.findSymbols([r]), r)))).flat();
    const all = [c1, ...rest].map((s) => s.bbox);
    const [x0, x1] = [Math.min(...all.map((b) => b[0])), Math.max(...all.map((b) => b[0] + b[2]))];
    const [y0, y1] = [Math.min(...all.map((b) => b[1])), Math.max(...all.map((b) => b[1] + b[3]))];
    await sheetView(a, (x0 + x1) / 2, (y0 + y1) / 2 - 1e6, Math.max((x1 - x0) / 520, (y1 - y0) / 140));
    await sleep(500);
    await panel.getByRole("button", { name: "Tune", exact: true }).click();
    await a.page.waitForSelector(".pick-bar");
    const at = await ev(a, ([x, y]) => window.sharedcopper.project.toClient(x, y), [c1.bbox[0] + c1.bbox[2] / 2, c1.bbox[1] + c1.bbox[3] / 2]);
    await a.page.mouse.click(at.x, at.y);
    const slider = panel.locator(".pv-slider", { hasText: "C1" });
    await slider.waitFor({ timeout: 10000 });
    await a.page.keyboard.press("Escape");
    await panel.locator("button, [role=radio]", { hasText: /^Any$/ }).first().click();
    await sleep(800);
    const lastRun = () => ev(a, () => Math.max(0, ...[...window.sharedcopper.plugins.running.values()][0].curves.all.keys().map((k) => parseInt(k, 10))));
    const track = await slider.locator(".slider-track").boundingBox();
    const y = track.y + track.height / 2;
    await a.page.mouse.move(track.x + track.width / 2, y);
    await a.page.mouse.down();
    for (let i = FROM; i < TO; i++) {
      const was = await lastRun();
      const value = await slider.getByRole("slider").getAttribute("aria-valuenow");
      await a.page.mouse.move(track.x + track.width * (0.03 + 0.94 * (1 - Math.cos((2 * Math.PI * i) / 180)) / 2), y);
      await sleep(60);
      // (At the sheet's own value, where there's nothing to keep, it shows the sheet's run)
      if ((await slider.getByRole("slider").getAttribute("aria-valuenow")) !== value && !(await panel.getByRole("button", { name: "Keep", exact: true }).isDisabled())) {
        for (const t = Date.now(); (await lastRun()) <= was; await sleep(30)) if (Date.now() - t > 8000) throw new Error(`no new run at frame ${i}`);
      }
      await sleep(150);
      await frame(a, "tune", i);
    }
    await a.page.mouse.up();
    await audit(a, "clip-tune");
  },
  async gerbers() {
    const a = await pageOf(null, SMALL);
    await a.page.goto(`${base}/gerbers?renderer=webgpu`);
    const dir = join(demos, "tiny_tapeout/pcba/gerber/v0p9p4");
    await a.page.setInputFiles("#files", (await readdir(dir)).map((f) => join(dir, f)));
    await ev(a, async () => {
      const g = window.sharedcopperGerbers;
      await g.ready;
      await g.settled();
      await g.view.drawn();
    });
    const at = await ev(a, () => {
      const r = document.querySelector("#canvas").getBoundingClientRect();
      const c = window.sharedcopperGerbers.view.worldToCss(55.3e6, -52.51e6);
      return [r.left + c.x, r.top + c.y];
    });
    await a.page.locator(".layer-presets button", { hasText: "Front" }).click();
    await sleep(500);
    await a.page.mouse.click(...at);
    await sleep(500);
    await shot(a);
  },
  async "symbol-editor"() {
    const project = await upload("pic_programmer");
    const [a, b] = await Promise.all([alex, riley].map(async (who) => {
      const p = await pageOf(who, SMALL);
      await p.page.goto(`${base}${project.url}/-/symbols/pic_programmer.kicad_sym?renderer=webgpu&symbol=LT1373`);
      await p.page.waitForFunction(() => window.sharedcopperLibrary, null, { timeout: 45000 });
      return p;
    }));
    await sleep(1000);
    const c = await b.page.locator("#canvas").boundingBox();
    await b.page.mouse.move(c.x + c.width * 0.74, c.y + c.height * 0.24, { steps: 5 });
    await sleep(600);
    await shot(a);
  },
  async "footprint-editor"() {
    const project = await upload(FEATHER);
    const [a, b] = await Promise.all([alex, riley].map(async (who) => {
      const p = await pageOf(who, SMALL);
      await p.page.goto(`${base}${project.url}/-/footprints/lib/footprints/RoyalBlue54L-Feather-Connector_USB.pretty?renderer=webgpu&footprint=USB_C_Receptacle_HRO_TYPE-C-31-M-12`);
      await p.page.waitForFunction(() => window.sharedcopperLibrary, null, { timeout: 45000 });
      return p;
    }));
    await sleep(1000);
    await a.page.waitForSelector(".lib-layer-eye");
    const eyes = await a.page.locator(".lib-layer-eye").evaluateAll((l) => l.map((e) => e.getAttribute("aria-label")));
    const fab = eyes.find((e) => /^Show (F\.|Front )Fab/i.test(e));
    if (!fab) throw new Error(`no fab layer: ${eyes.join(", ")}`);
    await a.page.locator(`.lib-layer-eye[aria-label="${fab}"]`).click();
    await ev(a, () => document.querySelector(".lib-layer-view").closest("details, aside").scrollIntoView({ block: "start" }));
    const c = await b.page.locator("#canvas").boundingBox();
    await b.page.mouse.move(c.x + c.width * 0.8, c.y + c.height * 0.3, { steps: 5 });
    await sleep(600);
    await shot(a);
  },
  // One line of a data bus, which its neighbors have to match
  async "length-tuning"() {
    const a = await open(alex, await upload("kit-dev-coldfire-xilinx_5213"));
    await hideLayers(a, ["F.Fab", "B.Fab", "In1.Cu", "In2.Cu", "B.Cu"]);
    const [from, to] = [{ x: 205.18e6, y: 98.49e6 }, { x: 214.77e6, y: 88.9e6 }];
    const len = Math.hypot(to.x - from.x, to.y - from.y);
    await boardView(a, (from.x + to.x) / 2, (from.y + to.y) / 2 - 1.5e6, 26e6 / 760);
    await sleep(500);
    const at = async (t, side = 0) => {
      const c = await boardAt(a, from.x + (to.x - from.x) * t + ((to.y - from.y) / len) * side, from.y + (to.y - from.y) * t - ((to.x - from.x) / len) * side);
      return [c.x, c.y];
    };
    await a.page.mouse.move(...(await at(0.1)));
    await a.page.keyboard.press("7");
    await sleep(300);
    await a.page.mouse.move(...(await at(0.14)), { steps: 3 });
    await a.page.mouse.move(...(await at(0.1)), { steps: 3 });
    await a.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tuning?.picked, null, { timeout: 30000 });
    await a.page.mouse.click(...(await at(0.1)));
    await a.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tuning?.placing, null, { timeout: 30000 });
    await a.page.mouse.move(...(await at(0.5)));
    await sleep(800);
    await a.page.keyboard.press("Control+l");
    const d = a.page.locator("#tuning-settings-dialog");
    await d.waitFor({ state: "visible" });
    const length = await ev(a, () => window.sharedcopper.collab.drawing.state.tuning.length);
    const none = d.locator('[role="switch"]', { hasText: "No target" });
    if ((await none.getAttribute("aria-checked")) === "true") await none.click();
    for (const [label, more] of [["Minimum", 4.5], ["Optimum", 5], ["Maximum", 5.5]]) await d.getByLabel(label, { exact: true }).fill(String(+(length / 1e6 + more).toFixed(3)));
    const over = d.locator('[role="switch"]', { hasText: "Override custom rules" });
    if ((await over.getAttribute("aria-checked")) !== "true") await over.click();
    await d.locator("button[type=submit]").click();
    await a.page.mouse.move(...(await at(0.85, 1.2e6)), { steps: 6 });
    await sleep(1200);
    await shot(a, { park: false, clip: { x: 268, y: 285, width: 776, height: 485 } });
  },
  async agents() {
    const project = await upload("pic_programmer");
    const a = await open(alex, project);
    const b = await open(riley, project);
    // (The key's name is what the change is signed with)
    const made = await fetch(`${base}/api/auth/api-key/create`, as(alex, { method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify({ name: "Claude Code" }) }));
    const { key } = await made.json();
    if (!key) throw new Error(`no API key: ${made.status}`);
    let id = 0;
    const tool = async (name, args) => {
      const res = await fetch(`${base}/api/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }),
      });
      const said = await res.text();
      const body = JSON.parse(said.startsWith("{") ? said : said.split("\n").find((l) => l.startsWith("data: ")).slice(6));
      if (!res.ok || body.error || body.result?.isError) throw new Error(`${name}: ${JSON.stringify(body)}`);
      return body.result.structuredContent;
    };
    const c5 = (await parts(a)).find((f) => f.ref === "C5");
    await tool("move_items", { board: project.board, items: [c5.kiid], dxMm: 7, dyMm: -3, propose: true, note: "C5 closer to the pins it decouples" });
    await a.page.waitForFunction(() => document.querySelector("#proposals-body .proposal-card"), null, { timeout: 30000 });
    await collapse(a, ["layers-panel", "display-panel", "selection-panel"]);
    await a.page.locator("#proposals-body .proposal-card button", { hasText: /^Preview$/ }).click();
    await sleep(2000);
    await boardView(a, c5.bbox[0] + c5.bbox[2] / 2, c5.bbox[1] + c5.bbox[3] / 2 + 6e6, 60e6 / 776);
    await shot(a, { clip: EDITOR });
    await b.ctx.close();
  },
  async share() {
    const project = await upload("pic_programmer");
    testAccount(dataDir, { login: "sam", name: "Sam" });
    const a = await open(alex, project);
    await a.page.click("#share-btn");
    await a.page.waitForSelector("#share-people", { timeout: 30000 });
    await a.page.fill("#share-people form input", "@sam");
    await a.page.click('#share-people button:text-is("Add")');
    await sleep(1200);
    // (Opened again, without the note that Sam was just added)
    await a.page.keyboard.press("Escape");
    await a.page.click("#share-btn");
    await a.page.waitForSelector("#share-people", { timeout: 30000 });
    await sleep(800);
    await ev(a, () => document.activeElement?.blur());
    await ev(a, () => document.querySelector("#share-people").scrollIntoView({ block: "start" }));
    await sleep(300);
    const d = await a.page.locator("#share-people").boundingBox();
    await shot(a, { clip: { x: Math.round(d.x + d.width / 2 - 334), y: Math.round(d.y - 10), width: 668, height: 418 } });
  },
  async plugins() {
    const a = await open(alex, await upload("pic_programmer"));
    await menu(a, "Plugins…");
    await sleep(5000);
    const d = await a.page.locator("dialog[open]").boundingBox();
    await shot(a, { clip: { x: Math.round(d.x + d.width / 2 - 384), y: Math.round(d.y), width: 768, height: 480 } });
  },
  async drc() {
    const a = await open(alex, await upload("pic_programmer"));
    await hideLayers(a, ["F.Fab", "B.Fab"]);
    const all = await parts(a);
    // LED D9 moved up into D8
    const [d8, d9] = ["D8", "D9"].map((r) => all.find((f) => f.ref === r));
    const mid = (f, i) => f.bbox[i] + f.bbox[i + 2] / 2;
    const up = (mid(d9, 1) - mid(d8, 1)) / 1e6 - 4.4;
    await ev(a, (k) => window.sharedcopper.collab.select([k]), d9.kiid);
    await sleep(500);
    const y = a.page.locator("#prop-y");
    await y.fill(String(parseFloat(await y.inputValue()) - up));
    await y.press("Enter");
    await sleep(1200);
    await ev(a, () => window.sharedcopper.collab.select([]));
    await a.page.click("#drc");
    const panel = a.page.locator("#drc-panel");
    await panel.getByRole("button", { name: "Run DRC", exact: true }).click();
    await a.page.waitForFunction(() => window.sharedcopper.collab.drcPanel.report?.violations.length, null, { timeout: 45000 });
    await sleep(2500);
    await panel.locator(".erc-go", { hasText: /Courtyards overlap/ }).first().click();
    await sleep(1000);
    await boardView(a, mid(d8, 0) - 2e6, (mid(d8, 1) + mid(d9, 1)) / 2, 36e6 / 776);
    await shot(a, { clip: { x: 0, y: 80, width: 1012, height: 632 } });
  },
  async bom() {
    const a = await open(alex, await upload(FEATHER), "sch", { viewport: { width: 1680, height: 900 } });
    await a.page.locator('#sch-draw [data-action="fieldsTable"]').click();
    await a.page.waitForFunction(() => window.sharedcopper.project.fieldsTable.table?.ok, null, { timeout: 60000 });
    await a.page.locator("#sch-fields .chip, #sch-fields [role=radio], #sch-fields button", { hasText: /^Grouped By Value$/ }).first().click();
    await sleep(1200);
    // (Its datasheets and footprints are long: what's left fits)
    await ev(a, () => window.sharedcopper.project.fieldsTable.act([{ show: ["Datasheet", false] }, { show: ["Footprint", false] }]));
    await sleep(1000);
    const d = await a.page.locator("#sch-fields").boundingBox();
    const width = Math.floor(d.width) + 18;
    await shot(a, { clip: { x: Math.ceil(d.x) - 9, y: Math.round(d.y) - 6, width, height: Math.round(width / 1.6) } });
  },
  async calculator() {
    const a = await open(alex, await upload("pic_programmer"), "board", { viewport: { width: 1280, height: 900 } });
    await menu(a, "PCB Calculator");
    await sleep(2000);
    await ev(a, () => document.activeElement?.blur());
    // Its window, down to the chart's axis
    await shot(a, { clip: { x: 262, y: 162, width: 756, height: 576 } });
  },
  async "pin-planner"() {
    const { pinsProject } = await import("./pin-planner-project.mjs");
    const text = await pinsProject(opt("symlib"));
    // Its labels sit right on the pins: each gets a wire, and those at the left read outward
    let n = 0;
    const wired = (d) =>
      d.replace(/\(label "([^"]+)" \(at (\S+) (\S+) 0\)([^\n]*?)\(justify left bottom\)/g, (_, net, x, y, rest) => {
        const left = net === "LED" || net === "BUTTON";
        const end = (mm) => +x + (left ? -mm : mm);
        const wire = `(wire (pts (xy ${x} ${y}) (xy ${end(17.78)} ${y})) (stroke (width 0) (type default)) (uuid "00000000-0000-4000-9000-${String(++n).padStart(12, "0")}"))`;
        return `${wire}\n(label "${net}" (at ${end(2.54)} ${y} ${left ? 180 : 0})${rest}(justify ${left ? "right" : "left"} bottom)`;
      });
    const a = await open(alex, await upload("sensor_node", { files: Object.fromEntries(Object.entries(text).map(([n, d]) => [n, new TextEncoder().encode(wired(d))])) }), "sch", { viewport: { width: 1280, height: 894 } });
    const uuid = await ev(a, () => window.sharedcopper.project.findSymbols(["U1"]).then((s) => s[0].uuid));
    await ev(a, (k) => window.sharedcopper.project.showAndSelect([k]), uuid);
    await a.page.locator('#sch-props [data-action="planPins"]').click();
    const planner = a.page.locator("#sch-pin-planner");
    await planner.locator(".props-menu-btn").first().waitFor();
    for (const use of ["SPI", "I2C", "UART"]) {
      await planner.locator('[data-key="add"]').click();
      const item = a.page.locator(`.popup-menu [role="menuitem"][data-label^="${use}"]`).last();
      if (!(await item.count())) console.error(`no ${use}: ${await a.page.locator(".popup-menu").last().innerText()}`);
      await item.click({ timeout: 5000 }).catch((e) => logs.push(String(e)));
      await sleep(400);
    }
    await sleep(600);
    await ev(a, () => document.activeElement?.blur());
    await ev(a, () => {
      document.querySelector("#sch-pin-planner .pins-use").scrollIntoView({ block: "start" });
      // (The picture starts lower than the panel)
      for (let e = document.querySelector("#sch-pin-planner .pins-use"); e; e = e.parentElement)
        if (e.scrollTop > 0) {
          e.scrollTop -= 118;
          break;
        }
    });
    await sleep(300);
    const [u1] = await ev(a, () => window.sharedcopper.project.findSymbols(["U1"]));
    await sheetView(a, u1.bbox[0] + u1.bbox[2] / 2, u1.bbox[1] + u1.bbox[3] / 2, (u1.bbox[3] * 1.12) / 690);
    await shot(a, { clip: { x: 138, y: 120, width: 1142, height: 714 } });
  },
  async schematic() {
    const project = await picProgrammer();
    const a = await open(alex, project, "sch");
    const b = await open(riley, project, "sch");
    const [q] = await ev(a, () => window.sharedcopper.project.findSymbols(["Q1"]));
    for (const p of [a, b]) {
      if (q.path) await ev(p, (s) => window.sharedcopper.project.pane.showSheet?.(s), q.path);
      await sheetView(p, q.bbox[0] + q.bbox[2] / 2, q.bbox[1] + q.bbox[3] / 2, 120e6 / 760);
    }
    await sleep(500);
    await ev(a, (k) => window.sharedcopper.project.showAndSelect([k]), q.uuid);
    await sheetView(a, q.bbox[0] + q.bbox[2] / 2, q.bbox[1] + q.bbox[3] / 2, 120e6 / 760);
    const c = await b.page.locator("#sch-canvas").boundingBox();
    await b.page.mouse.move(c.x + c.width * 0.84, c.y + c.height * 0.4, { steps: 6 });
    await sleep(800);
    await shot(a, { clip: { ...EDITOR, y: 140 } });
  },
  async "board-setup"() {
    const a = await open(alex, await upload(FEATHER));
    await hideLayers(a, ["F.Fab", "B.Fab"]);
    await menu(a, "Board Setup");
    await sleep(800);
    await a.page.locator("button, [role=tab], [role=radio]", { hasText: /^Physical Stackup$/ }).first().click();
    await sleep(1200);
    await ev(a, () => {
      const row = [...document.querySelectorAll("*")].find((e) => !e.children.length && /^F\.Mask/i.test(e.textContent.trim()) && e.getBoundingClientRect().width > 0);
      row?.scrollIntoView({ block: "start" });
      for (let e = row; e; e = e.parentElement)
        if (e.scrollTop > 0) {
          e.scrollTop -= 14;
          break;
        }
    });
    const holes = (await parts(a)).filter((f) => /^H\d/.test(f.ref));
    const x = holes.map((f) => f.bbox[0] + f.bbox[2] / 2), y = holes.map((f) => f.bbox[1] + f.bbox[3] / 2);
    await boardView(a, (Math.min(...x) + Math.max(...x)) / 2 + 2e6, (Math.min(...y) + Math.max(...y)) / 2, (Math.max(...x) - Math.min(...x) + 14e6) / 730);
    await sleep(800);
    await shot(a, { clip: { x: 0, y: 80, width: 1012, height: 620 } });
  },
  async places() {
    const project = await upload(FEATHER);
    const failed = [];
    for (const id of opt("places", "").split(",").filter(Boolean)) {
      const p = await pageOf(alex);
      try {
        await p.page.goto(`${base}${project.url}?renderer=webgpu&go=${encodeURIComponent(id)}`);
        await p.page.waitForFunction(() => document.documentElement.dataset.place, null, { timeout: 60000 });
        const came = await ev(p, () => document.documentElement.dataset.place);
        if (came !== `${id} opened`) throw new Error(came);
        await hideLayers(p, ["F.Fab", "B.Fab"]);
        // (Past the moment when the control is lit up)
        await sleep(3000);
        await shot(p, { name: `place-${id.replace(/[^\w-]+/g, "_")}`, clip: SETUP_PAGES[id] && (await frameSetup(p.page, id)) });
      } catch (e) {
        failed.push(`${id}: ${String(e.message ?? e).split("\n")[0]}`);
      }
      await p.ctx.close();
    }
    if (failed.length) throw new Error(failed.join("\n"));
  },
};

let error = null;
try {
  if (!scenes[scene]) throw new Error(`no scene ${scene}: ${Object.keys(scenes).join(" ")}`);
  await scenes[scene]();
} catch (e) {
  error = String(e.stack || e);
  console.error(error);
  for (const [i, p] of browser.contexts().flatMap((c) => c.pages()).entries()) await p.screenshot({ path: join(out, `error-${scene}-${i}.png`) }).catch(() => {});
}
const ok = !error && !leaks.length;
await writeFile(join(out, scene + FROM, "results.json"), JSON.stringify({ scene, ok, error, leaks, logs: logs.slice(-40), server: serverLog.join("").split("\n").slice(-30) }, null, 2));
console.log(JSON.stringify({ scene, ok, error: error?.split("\n")[0], leaks, logs: logs.slice(-3) }));
await browser.close();
server.kill("SIGTERM");
process.exit(ok ? 0 : 1);
