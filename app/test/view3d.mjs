// SPDX-License-Identifier: AGPL-3.0-or-later
// The board in 3D (M13, app/src/view3d/): the document server with a data dir + headless Chromium pages (Alice, Bob) on
// KiCad's complex_hierarchy demo, its models from a stand-in for kicad-packages3D that this test serves (a box for every
// file but one), WebGL in software.
//   D1  3D in the view switch: the board and every part's model are drawn, the file the library doesn't have is named
//       with its part, and the board's own tools, layers and cards are away
//   D2  the keys: Z, Shift+Z, Y, X, Home, F, R, +, arrows; T hides the through hole parts and its switch follows; no key
//       starts a tool of the board
//   D3  a click on a part selects it (the inspector shows it), Shift+click a second one, a click beside them none; what
//       is selected on the board is marked in 3D
//   D4  Bob moves, deletes and changes parts: Alice's 3D view follows; her Ctrl+Z in 3D undoes her own change
//   D5  the view cube: a click on a face looks from there, dragging it turns the board
//   D6  Split: the board beside its 3D view, wholly in view in the narrower canvas; the settings fold
//   D7  Alt+3 to 3D and back
//   D8  after a reload: 3D, the same direction and distance, the same switches
//   D9  every switch: silkscreen, solder mask and the board body off, paste and the grid on, orthographic
//   D10 a phone: the board is wholly in view, a tap selects
//   D11 a board alone (its core without the schematic editor) has 3D too, and it is remembered
//   D12 a browser without WebGL is told so
//   D13 models of the project's own and embedded ones: one that's missing appears once the project has it
//   D14 an image of the board: Save Image, and Render Image (the preview, a size, a background, Save, Copy)
//   D15 Export 3D: a mesh and exact shapes, what is in them, their origin, the models left out, VRML and IDF, and Esc
//   D16 a part's 3D models: the preview follows the arrow keys and what is typed, one is chosen from the library, one is
//       embedded, one can't be shown; saved as one change that Bob gets; undo; a viewer can only look
//   D17 the others in 3D: Hal's pointer and selection on the board are in Ida's 3D view, not in her picture of it; hers in
//       3D is on his board, and in his 3D view, on the side it is on; gone when she leaves
//   D18 a block where a part's model is missing, and the boxes around the others
//
//   node view3d.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --demos <kicad demos dir>
//                   --out <dir> [--only "D1|D3"]
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, relative } from "node:path";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { gunzipSync, zstdCompressSync } from "node:zlib";
import { TEST_ORG, signedIn, testAccount, withTestAccount } from "../../server/test/test-org.ts";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const demos = opt("demos");
const port = Number(opt("port", "8779"));
const only = opt("only", "") && new RegExp(`^(${opt("only")})$`);
const runs = (id) => !only || only.test(id);
const serverPath = opt("server");
const { zipSync } = createRequire(serverPath)("fflate");
const PROJECT = "complex_hierarchy";
/** The one file the stand-in library doesn't have, and the parts that ask for it. */
const MISSING = "Potentiometer_Bourns_3266W_Vertical.wrl";

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- The library: a gray box of 5 x 3 x 2 mm on the board (VRML counts tenths of an inch)
const fetched = [];
const box = () => {
  const [x, y, z] = [2.5 / 2.54, 1.5 / 2.54, 2 / 2.54];
  const points = [0, 1, 2, 3, 4, 5, 6, 7].map((c) => [c & 1 ? x : -x, c & 2 ? y : -y, c & 4 ? z : 0].map((v) => v.toFixed(5)).join(" "));
  const faces = ["0 2 3 1", "4 5 7 6", "0 1 5 4", "2 6 7 3", "0 4 6 2", "1 3 7 5"];
  return `#VRML V2.0 utf8
Transform { children [ Shape {
  appearance Appearance { material Material { diffuseColor 0.35 0.36 0.4 } }
  geometry IndexedFaceSet { coord Coordinate { point [ ${points.join(", ")} ] } coordIndex [ ${faces.map((f) => `${f} -1`).join(" ")} ] }
} ] }
`;
};
const box3d = box;
const library = createServer((req, res) => {
  const name = decodeURIComponent(req.url.split("/").pop());
  fetched.push(name);
  if (name.replace(/\.\w+$/, "") === MISSING.replace(/\.\w+$/, "") || !name.endsWith(".wrl")) return void res.writeHead(404).end();
  res.end(box());
});
await new Promise((r) => library.listen(0, "127.0.0.1", r));
const lock = join(out, "models.lock");
await writeFile(lock, `MODELS3D_VERSION=test\nMODELS3D_COMMIT=test\nMODELS3D_URL=http://127.0.0.1:${library.address().port}\n`);

// What is in it: the server has the list already (server/test/model-glb-test.ts gets one with git)
await mkdir(join(out, "data", "models3d", "packages3D"), { recursive: true });
const LISTED = ["Package_DIP.3dshapes/DIP-8_W7.62mm.wrl", "Package_DIP.3dshapes/DIP-14_W7.62mm.wrl", "Package_SO.3dshapes/SOIC-8_3.9x4.9mm_P1.27mm.wrl"];
await writeFile(join(out, "data", "models3d", "packages3D", "test.files.json"), JSON.stringify(LISTED));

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

const server = spawn(
  process.execPath,
  withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), ...["fplib", "symlib"].flatMap((n) => (opt(n) ? [`--${n}`, opt(n)] : [])), "--app", opt("app"), "--port", String(port), "--data", join(out, "data")]),
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, MODELS_LOCK: lock } },
);
const serverLog = [];
server.stdout.on("data", (d) => serverLog.push(String(d)));
server.stderr.on("data", (d) => serverLog.push(String(d)));
await new Promise((resolve, reject) => {
  const late = setTimeout(() => done(new Error(`server did not start: ${serverLog.join("")}`)), 60000);
  const t = setInterval(() => serverLog.join("").includes("listening on") && done(), 50);
  const done = (e) => {
    clearInterval(t);
    clearTimeout(late);
    if (e) reject(e);
    else resolve();
  };
  server.on("exit", (code) => done(new Error(`server exited ${code}: ${serverLog.join("")}`)));
});
const base = `http://127.0.0.1:${port}`;

const result = { steps: [] };
const browser = await chromium.launch({ headless: true, args: ["--enable-unsafe-swiftshader"] });
result.browser = `chromium ${browser.version()}`;
/** A step passes when every named check is exactly true. */
const step = (name, checks, info = {}) => {
  const failed = Object.entries(checks).filter(([, v]) => v !== true).map(([k]) => k);
  result.steps.push({ name, ok: !failed.length, failed, ...info });
  console.error(`${failed.length ? "FAIL" : "ok  "} ${name}${failed.length ? ` [${failed.join(", ")}] ${JSON.stringify(info).slice(0, 2500)}` : ""}`);
};
const pageErrors = [];
const logs = [];
let projectUrl = "";

const context = (name, o = {}) => browser.newContext(signedIn({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1, ...o }, name));
async function open(name, { url = projectUrl, ctx, ...o } = {}) {
  const page = await (ctx ?? (await context(name, o))).newPage();
  page.on("pageerror", (e) => pageErrors.push(`${name}: ${e.message}`));
  page.on("console", (m) => /error|warn/i.test(m.type()) && logs.push(`${name} ${m.type()}: ${m.text()}`));
  await page.goto(`${base}${url}?name=${name}&renderer=cairo`);
  const p = { page, name, ctx: page.context() };
  await up(p, url === projectUrl);
  return p;
}
async function up(p, project = true) {
  await p.page.waitForFunction((project) => window.sharedcopper?.collab?.session && (!project || window.sharedcopper.project?.session) && window.sharedcopper.views?.has("3d"), project, { timeout: 180000 });
  await p.page.evaluate(() => {
    // The view's numbers, for the checks below
    const B = () => window.sharedcopper.get3d().board3d;
    window.v3 = {
      stats: () => B().stats(),
      state: () => B().state,
      deg: () => {
        const { azimuth, polar } = B().state.direction;
        const turn = (((azimuth * 180) / Math.PI) % 360 + 360) % 360;
        return [Math.round(turn > 359.5 ? 0 : turn), Math.round((polar * 180) / Math.PI)];
      },
      /** Each footprint where the canvas shows it on top: [reference, x, y] in page pixels. */
      parts: () => {
        const r = document.querySelector("#stage-3d").getBoundingClientRect();
        const seen = new Map();
        for (let y = 8; y < r.height; y += 8)
          for (let x = 8; x < r.width; x += 8) {
            const f = B().pick(x, y);
            if (!f) continue;
            const s = seen.get(f.reference) ?? { id: f.id, n: 0, x: 0, y: 0 };
            seen.set(f.reference, { id: f.id, n: s.n + 1, x: s.x + x, y: s.y + y });
          }
        // (the middle of it, when that is on it and nothing of the page is over it)
        return [...seen]
          .map(([ref, s]) => ({ ref, id: s.id, x: Math.round(s.x / s.n), y: Math.round(s.y / s.n), n: s.n }))
          .filter((s) => B().pick(s.x, s.y)?.reference === s.ref && document.elementFromPoint(s.x + r.x, s.y + r.y)?.classList.contains("canvas-3d"))
          .sort((a, b) => b.n - a.n)
          .map((s) => ({ ref: s.ref, id: s.id, x: s.x + r.x, y: s.y + r.y }));
      },
      /** Colors on a grid of the canvas: how many kinds, and the share that isn't background. */
      drawn: async () => {
        const bitmap = await createImageBitmap(await B().image());
        const c = new OffscreenCanvas(100, 100).getContext("2d");
        c.drawImage(bitmap, 0, 0, 100, 100);
        const { data } = c.getImageData(0, 0, 100, 100);
        const kinds = new Set();
        let solid = 0;
        let sum = [0, 0, 0];
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 128) continue;
          solid++;
          sum = sum.map((v, k) => v + data[i + k]);
          kinds.add(`${data[i] >> 4} ${data[i + 1] >> 4} ${data[i + 2] >> 4}`);
        }
        return { kinds: kinds.size, solid: solid / 1e4, mean: sum.map((v) => Math.round(v / Math.max(1, solid))) };
      },
      /** The canvas's edge: is any of the board drawn there? */
      touchesEdge: async () => {
        const bitmap = await createImageBitmap(await B().image());
        const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
        c.drawImage(bitmap, 0, 0);
        const { data } = c.getImageData(0, 0, bitmap.width, bitmap.height);
        for (let y = 0; y < bitmap.height; y++)
          for (const x of [0, bitmap.width - 1]) if (data[(y * bitmap.width + x) * 4 + 3] > 128) return true;
        return false;
      },
    };
  });
}
const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
/** The view as it is now is drawn, its models loaded, and no move under way. */
async function settled(p) {
  await p.page.waitForFunction(() => window.sharedcopper.get3d?.()?.settled, null, { timeout: 60000 });
  await still(p);
}
/** The view stands still: the same for three frames (one frame can take long on a machine without a GPU). */
async function still(p) {
  let last = "";
  for (let i = 0; i < 100; i++) {
    const now = await ev(p, async () => {
      for (let n = 0; n < 3; n++) await new Promise((ok) => requestAnimationFrame(ok));
      return JSON.stringify(window.v3.state());
    });
    if (now === last) return;
    last = now;
    await sleep(30);
  }
  throw new Error("the 3D view never came to rest");
}
const key = async (p, k) => {
  await p.page.keyboard.press(k);
  await still(p);
};
const show = async (p, mode) => {
  await p.page.click(`#view-switch [data-mode="${mode}"]`);
  if (mode !== "board" && mode !== "sch") await settled(p);
};
const mode = (p) => ev(p, () => window.sharedcopper.views.mode);
const selected = (p) => ev(p, () => window.sharedcopper.collab.selectionKiids());
const visible = (p, sel) => p.page.locator(sel).first().isVisible();
const waitFor = async (what, fn) => {
  for (const t = Date.now(); Date.now() - t < 20000; await sleep(100)) if (await fn()) return true;
  console.error(`never: ${what}`);
  return false;
};
const sorted = (a) => [...a].sort();
/** The files in a zip file that holds them as they are (app/src/zip.ts). */
function unzip(data) {
  const files = {};
  for (let at = 0; data.readUInt32LE(at) === 0x04034b50; ) {
    const [size, name, extra] = [data.readUInt32LE(at + 18), data.readUInt16LE(at + 26), data.readUInt16LE(at + 28)];
    const start = at + 30 + name + extra;
    files[data.toString("utf8", at + 30, at + 30 + name)] = data.subarray(start, start + size);
    at = start + size;
  }
  return files;
}

let failure = null;
try {
  const files = await walk(join(demos, PROJECT));
  const form = new FormData();
  form.append("zip", new Blob([zipSync(files)]), `${PROJECT}.zip`);
  form.append("by", "Alice");
  form.append("org", TEST_ORG);
  const res = await fetch(`${base}/api/projects`, { method: "POST", body: form });
  if (res.status !== 201) throw new Error(`upload: ${res.status} ${await res.text()}`);
  projectUrl = (await res.json()).url;

  const alice = await open("Alice");
  const footprints = await ev(alice, () => window.sharedcopper.collab.list("FOOTPRINT"));
  const text = Buffer.from(files[`${PROJECT}.kicad_pcb`]).toString();
  const models = [...text.matchAll(/\(model "([^"]+)"/g)].map((m) => m[1].split("/").pop());
  const there = models.filter((m) => m !== MISSING).length;

  // ---- D1
  await show(alice, "3d");
  const stats = await ev(alice, () => window.v3.stats());
  if (runs("D1")) {
    const drawn = await ev(alice, () => window.v3.drawn());
    const missingText = await alice.page.textContent(".missing-3d");
    step(
      "D1 the board in 3D: every model drawn, the missing one named, the board's own tools away",
      {
        "a model for every part that names one": stats.models === there && there > 50,
        "something is drawn": drawn.kinds > 15 && drawn.solid > 0.15,
        "the note": (await alice.page.textContent(".note-3d")) === "1 model isn't shown",
        "the file and its parts": missingText.includes(MISSING) && /For RV\d+, RV\d+\./.test(missingText),
        "asked for once each": fetched.every((f, i) => f.startsWith(MISSING.replace(/\.\w+$/, "")) || fetched.indexOf(f) === i),
        "no layers, tools or routing": !(await visible(alice, "#layers-panel")) && !(await visible(alice, "#tool-route")) && !(await visible(alice, "#route-panel")),
        "hints of its own": (await visible(alice, ".hints-3d")) && !(await visible(alice, "#tool-hints")),
      },
      { stats, there, drawn, missingText, fetched },
    );
  }
  await alice.page.screenshot({ path: join(out, "3d.png") });

  // ---- D18
  if (runs("D18")) {
    const missing = models.length - there;
    const parts = (name) => alice.page.getByRole("switch", { name, exact: true });
    const at = async () => (await ev(alice, () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(window.v3.stats()))))));
    const blocks = (await at()).blocks;
    await alice.page.locator(".missing-file").first().click();
    await alice.page.waitForTimeout(600);
    const near = await ev(alice, () => window.v3.state().distance);
    await alice.page.screenshot({ path: join(out, "blocks.png") });
    await parts("Model bounding boxes").click();
    const boxed = await at();
    await key(alice, "Home");
    // (It glides there)
    await alice.page.waitForFunction((d) => window.v3.state().distance > d / 0.6, near, { timeout: 5000 }).catch(() => {});
    const far = await ev(alice, () => window.v3.state().distance);
    await alice.page.screenshot({ path: join(out, "boxes.png") });
    await parts("Blocks for missing models").click();
    await parts("Model bounding boxes").click();
    const neither = await at();
    await parts("Blocks for missing models").click();
    const again = await at();
    step(
      "D18 a block in place of a missing model, and boxes around the others",
      {
        "a block for each part without its model": blocks === missing && missing > 0,
        "its file in the panel goes to the parts": near < far * 0.6,
        "boxes when asked for": stats.boxes === 0 && boxed.boxes === 1,
        "both can be off": neither.boxes === 0 && neither.blocks === 0 && again.blocks === missing,
      },
      { missing, blocks, near, far, boxed, neither, again },
    );
  }

  // ---- D2
  if (runs("D2")) {
    const at = {};
    for (const [k, name] of [["z", "top"], ["Shift+Z", "bottom"], ["y", "front"], ["x", "right"], ["Shift+X", "left"], ["Home", "home"], ["f", "flipped"]]) {
      await key(alice, k);
      at[name] = await ev(alice, () => window.v3.deg());
    }
    await key(alice, "Home");
    const from = await ev(alice, () => window.v3.state());
    await key(alice, "r");
    const spun = await ev(alice, () => window.v3.deg());
    await key(alice, "+");
    await key(alice, "ArrowRight");
    const moved = await ev(alice, () => window.v3.state());
    await alice.page.keyboard.press("t");
    const hidden = await ev(alice, () => window.v3.stats());
    const off = await alice.page.getByRole("switch", { name: "Through hole" }).getAttribute("aria-checked");
    await alice.page.keyboard.press("t");
    const back = await ev(alice, () => window.v3.stats());
    step(
      "D2 KiCad's 3D viewer keys",
      {
        views: JSON.stringify([at.top, at.bottom, at.front, at.right, at.left, at.home, at.flipped]) === JSON.stringify([[0, 0], [180, 180], [0, 90], [90, 90], [270, 90], [0, 41], [180, 139]]),
        spun: spun[0] === 350,
        closer: moved.distance < from.distance * 0.85,
        panned: Math.abs(moved.target[0] - from.target[0]) > 1,
        "through hole parts off, and on again": hidden.models < stats.models / 2 && off === "false" && back.models === stats.models,
        "no tool of the board started": (await alice.page.getAttribute("#tool-select", "aria-pressed")) === "true",
      },
      { at, spun, hidden, off },
    );
    await key(alice, "Home");
  }

  // ---- D3
  if (runs("D3")) {
    const parts = await ev(alice, () => window.v3.parts());
    const [one, two] = parts;
    await alice.page.mouse.move(one.x, one.y);
    const hovered = await waitFor("the part's name in the status bar", async () => (await alice.page.textContent("#pick")).startsWith(one.ref));
    await alice.page.mouse.click(one.x, one.y);
    const first = await waitFor("one selected", async () => JSON.stringify(await selected(alice)) === JSON.stringify([one.id]));
    const inspected = await waitFor("the inspector", async () => (await alice.page.locator("#inspector-card input").evaluateAll((l) => l.map((i) => i.value))).includes(one.ref));
    await alice.page.keyboard.down("Shift");
    await alice.page.mouse.click(two.x, two.y);
    await alice.page.keyboard.up("Shift");
    const both = await waitFor("two selected", async () => JSON.stringify(sorted(await selected(alice))) === JSON.stringify(sorted([one.id, two.id])));
    const stage = await alice.page.locator("#stage-3d").boundingBox();
    await alice.page.mouse.click(stage.x + 6, stage.y + 6);
    const none = await waitFor("none selected", async () => !(await selected(alice)).length);
    const marks = await ev(alice, () => window.v3.stats().marks);
    await ev(alice, (id) => window.sharedcopper.collab.select([id]), two.id);
    const marked = await waitFor("the mark in 3D", async () => (await ev(alice, () => window.v3.stats().marks)) >= 1);
    await alice.page.screenshot({ path: join(out, "selected.png") });
    await ev(alice, () => window.sharedcopper.collab.select([]));
    step("D3 picking in 3D is selecting on the board, and the other way", { "parts to click": parts.length > 20, hovered, first, inspected, both, none, "no marks then": marks === 0, marked }, { one, two, n: parts.length });
  }

  // ---- D4
  if (runs("D4")) {
    const bob = await open("Bob");
    const [a, b, c] = footprints.filter((f) => /^R\d/.test(f.ref ?? f.reference ?? "")).slice(0, 3).map((f) => f.kiid);
    const sceneOf = (id) => ev(alice, (id) => {
      const f = window.sharedcopper.get3d().board3d.footprint(id);
      return f && { x: f.matrix[12], y: f.matrix[13], dnp: f.dnp };
    }, id);
    const before = await sceneOf(a);
    await ev(bob, (id) => window.sharedcopper.collab.moveBy([id], 5e6, -3e6), a);
    const moved = await waitFor("Bob's move in Alice's 3D view", async () => {
      const now = await sceneOf(a);
      return !!now && Math.abs(now.x - before.x - 5) < 0.001 && Math.abs(now.y - before.y - 3) < 0.001;
    });
    await ev(bob, (id) => window.sharedcopper.collab.remove([id]), b);
    const gone = await waitFor("the part Bob deleted gone", async () => (await sceneOf(b)) === null);
    await settled(alice);
    const less = await ev(alice, () => window.v3.stats().models);
    await ev(alice, (id) => window.sharedcopper.collab.remove([id]), c);
    const own = await waitFor("her own delete", async () => (await sceneOf(c)) === null);
    await settled(alice);
    await alice.page.keyboard.press("Control+z");
    const undone = await waitFor("her undo", async () => (await sceneOf(c)) !== null);
    await settled(alice);
    const at = await ev(alice, () => window.v3.stats().models);
    step("D4 the 3D view follows everyone's edits, and undo works in it", { moved, gone, "one model less": less === stats.models - 1, own, undone, "its model again": at === less }, { before, less, at });
    await ev(bob, () => window.sharedcopper.collab.session.settled(10000));
    await bob.ctx.close();
  }

  // ---- D5
  if (runs("D5")) {
    await key(alice, "Home");
    await alice.page.click('.view-cube-face[data-view="front"]');
    await still(alice);
    const front = await ev(alice, () => window.v3.deg());
    await key(alice, "Home");
    const r = await alice.page.locator(".view-cube").boundingBox();
    await alice.page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
    await alice.page.mouse.down();
    await alice.page.mouse.move(r.x + r.width / 2 + 40, r.y + r.height / 2, { steps: 4 });
    await alice.page.mouse.up();
    await still(alice);
    const dragged = await ev(alice, () => window.v3.deg());
    step("D5 the view cube", { "a face looks from there": front[0] === 0 && front[1] === 90, "dragging turns the board": dragged[0] > 300 && dragged[0] < 350 && dragged[1] === 41 }, { front, dragged });
    await key(alice, "Home");
  }

  // ---- D6
  if (runs("D6")) {
    await key(alice, "z");
    await show(alice, "split");
    const edge = await ev(alice, () => window.v3.touchesEdge());
    const shown = [await visible(alice, "#stage"), await visible(alice, "#stage-3d"), await visible(alice, "#layers-panel .layers-list"), !(await visible(alice, "#sch-stage"))];
    await alice.page.screenshot({ path: join(out, "split.png") });
    await alice.page.click("#view3d-panel .panel-toggle");
    const folded = !(await visible(alice, "#view3d-options"));
    await alice.page.click("#view3d-panel .panel-toggle");
    // (Back in the wide canvas, the board is as large as it was)
    await show(alice, "3d");
    const wide = await ev(alice, () => window.v3.state().distance);
    await key(alice, "z");
    const fit = await ev(alice, () => window.v3.state().distance);
    step("D6 Split has the board beside its 3D view", { "both, with the layers": shown.every(Boolean), "the whole board in view": edge === false, folded, "as large as before, after it": Math.abs(wide / fit - 1) < 0.02 }, { shown, edge, wide, fit });
  }

  // ---- D7
  if (runs("D7")) {
    await show(alice, "sch");
    await alice.page.keyboard.press("Alt+3");
    const to = await mode(alice);
    await alice.page.keyboard.press("Alt+3");
    const from = await mode(alice);
    step("D7 Alt+3 shows the 3D view, and what was there before", { to: to === "3d", from: from === "sch" }, { to, from });
  }

  // ---- D8
  if (runs("D8")) {
    await show(alice, "3d");
    await key(alice, "x");
    await key(alice, "-");
    await alice.page.getByRole("switch", { name: "Silkscreen", exact: true }).click();
    const before = await ev(alice, () => window.v3.state());
    await sleep(700); // (the view state is written a moment after its last change)
    await alice.page.reload();
    await up(alice);
    const at = await mode(alice);
    await settled(alice);
    const after = await ev(alice, () => window.v3.state());
    const silk = await alice.page.getByRole("switch", { name: "Silkscreen", exact: true }).getAttribute("aria-checked");
    step(
      "D8 the page comes back as it was",
      { "in 3D": at === "3d", "the same direction": Math.abs(after.direction.polar - before.direction.polar) < 0.01 && Math.abs(after.direction.azimuth - before.direction.azimuth) < 0.01, "as close": Math.abs(after.distance / before.distance - 1) < 0.02, "silkscreen off": silk === "false" },
      { before, after, silk },
    );
    await alice.page.getByRole("switch", { name: "Silkscreen", exact: true }).click();
    await key(alice, "Home");
  }

  // ---- D9
  if (runs("D9")) {
    await key(alice, "z");
    const flat = async (name) => {
      await alice.page.getByRole("switch", { name, exact: true }).click();
      await sleep(150);
      return ev(alice, () => window.v3.drawn());
    };
    const all = await ev(alice, () => window.v3.drawn());
    const seen = {};
    for (const name of ["Silkscreen", "Solder mask", "Solder paste", "Board body"]) seen[name] = await flat(name);
    for (const name of ["Silkscreen", "Solder mask", "Solder paste", "Board body"]) await flat(name);
    const again = await ev(alice, () => window.v3.drawn());
    await alice.page.getByRole("radio", { name: "10", exact: true }).click();
    const grid = await ev(alice, () => window.v3.drawn());
    await alice.page.getByRole("radio", { name: "Off", exact: true }).click();
    await alice.page.getByRole("radio", { name: "Orthographic" }).click();
    await still(alice);
    const ortho = await ev(alice, () => ({ ...window.v3.state(), edge: null }));
    await alice.page.getByRole("radio", { name: "Perspective" }).click();
    await still(alice);
    const far = (a, b) => Math.hypot(...a.mean.map((v, i) => v - b.mean[i]));
    step(
      "D9 what is shown, by its switches",
      {
        "the mask off shows the board and its copper": far(seen["Solder mask"], all) > 15,
        "the body off leaves the copper": seen["Board body"].solid < all.solid - 0.1,
        "all as before when on again": far(again, all) < 2 && Math.abs(again.solid - all.solid) < 0.005,
        "the grid": grid.solid > all.solid,
        orthographic: ortho.projection === "orthographic",
      },
      { all, seen, again, grid, ortho },
    );
  }

  // ---- D10
  if (runs("D10")) {
    const phone = await open("Carol", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await show(phone, "3d");
    const edge = await ev(phone, () => window.v3.touchesEdge());
    const [part] = await ev(phone, () => window.v3.parts());
    await phone.page.touchscreen.tap(part.x, part.y);
    const tapped = await waitFor("the tap selects", async () => (await selected(phone))[0] === part.id);
    const wide = await ev(phone, () => document.documentElement.scrollWidth);
    await phone.page.screenshot({ path: join(out, "phone.png") });
    await phone.page.getByRole("button", { name: "Images and 3D files" }).tap();
    await phone.page.tap('.popup-menu [data-id="render"]');
    await phone.page.waitForFunction(() => !window.sharedcopper.get3d().renderDialog.busy, null, { timeout: 60000 });
    const fits = await ev(phone, () => {
      const d = document.querySelector("#render-image");
      return d.scrollWidth <= d.clientWidth && d.getBoundingClientRect().right <= innerWidth;
    });
    await phone.page.screenshot({ path: join(out, "phone-render.png") });
    step("D10 a phone", { "the whole board in view": edge === false, tapped, "no sideways scrolling": wide <= 390, "Render Image fits": fits }, { edge, part, wide });
    await phone.ctx.close();
  }

  // ---- D11
  if (runs("D11")) {
    const alone = new FormData();
    alone.set("pcb", new Blob([files[`${PROJECT}.kicad_pcb`]]), "alone.kicad_pcb");
    alone.set("org", TEST_ORG);
    const r = await fetch(`${base}/api/boards`, { method: "POST", body: alone });
    if (r.status !== 201) throw new Error(`board upload: ${r.status} ${await r.text()}`);
    const { url } = await r.json();
    const p = await open("Alice", { url });
    const switched = await visible(p, "#view-switch");
    const sch = await visible(p, '#view-switch [data-mode="sch"]');
    await show(p, "3d");
    const n = await ev(p, () => window.v3.stats().models);
    await sleep(700);
    await p.page.reload();
    await up(p, false);
    const at = await mode(p);
    step("D11 a board without a project", { "Board, 3D and Split": switched && !sch, "its models": n === there, remembered: at === "3d" }, { switched, sch, n, at });
    await p.ctx.close();
  }

  // ---- D12
  if (runs("D12")) {
    const ctx = await context("Dan");
    await ctx.addInitScript(() => {
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
        return kind.startsWith("webgl") ? null : get.call(this, kind, ...rest);
      };
    });
    const p = await open("Dan", { ctx });
    await p.page.click('#view-switch [data-mode="3d"]');
    const said = await waitFor("the message", async () => /needs WebGL 2/.test(await p.page.textContent(".message-3d").catch(() => "")));
    await p.page.click('#view-switch [data-mode="board"]');
    step("D12 without WebGL the page says so, and the board still works", { said, board: await visible(p, "#stage") }, { text: await p.page.textContent(".message-3d") });
    await p.ctx.close();
  }

  // ---- D13
  if (runs("D13")) {
    // The first two parts: one with a file of the project's (which it doesn't have yet), one with an embedded file
    let n = 0;
    const own = text.replace(/\(model "[^"]+"/g, (m) => [`(model "\${KIPRJMOD}/3d/own.wrl"`, `(model "kicad-embed://in.wrl"`][n++] ?? m);
    const data = zstdCompressSync(Buffer.from(box()), { pledgedSrcSize: box().length }).toString("base64");
    const sha = createHash("sha256").update(box()).digest("hex");
    const embedded = own.replace(/\)\s*$/, `(embedded_files (file (name "in.wrl") (type model) (data |${data}|) (checksum "${sha}"))))\n`);
    const mine = new FormData();
    mine.append("zip", new Blob([zipSync({ ...files, [`${PROJECT}.kicad_pcb`]: Buffer.from(embedded) })]), "own.zip");
    mine.append("org", TEST_ORG);
    const r = await fetch(`${base}/api/projects`, { method: "POST", body: mine });
    if (r.status !== 201) throw new Error(`upload: ${r.status} ${await r.text()}`);
    const { url, id } = await r.json();
    const p = await open("Alice", { url });
    await show(p, "3d");
    const before = await ev(p, () => window.v3.stats().models);
    const said = await p.page.textContent(".missing-3d");
    await ev(p, () => (window.sameP = true));
    const add = new FormData();
    add.append("files", new Blob([box()]), "own.wrl");
    add.append("paths", JSON.stringify(["3d/own.wrl"]));
    const added = await fetch(`${base}/api/projects/${id}/files`, { method: "POST", body: add });
    const shown = await waitFor("the project's model", async () => (await ev(p, () => window.v3.stats().models)) === before + 1);
    const now = await p.page.textContent(".missing-3d");
    const list = await (await fetch(`${base}/api/projects/${id}`)).json();
    step(
      "D13 the project's own models and embedded ones",
      {
        "the missing one says what to do": /own\.wrl/.test(said) && /Add it with Update Files…/.test(said),
        "the embedded one is there": !/in\.wrl/.test(said),
        "taken into the project": added.status === 200 && list.files.some((f) => f.path === "3d/own.wrl" && f.kind === "model"),
        "it appears without a reload": shown && !/own\.wrl/.test(now) && (await ev(p, () => window.sameP)) === true,
      },
      { before, said, now, added: added.status, answer: added.ok ? undefined : await added.text() },
    );
    await p.ctx.close();
  }

  // ---- D14
  if (runs("D14")) {
    const p = await open("Dora", { permissions: ["clipboard-read", "clipboard-write"] });
    await show(p, "3d");
    await key(p, "Home");
    const menu = async (id) => {
      await p.page.getByRole("button", { name: "Images and 3D files" }).click();
      await p.page.click(`.popup-menu [data-id="${id}"]`);
    };
    /** An image's size, the color of its corner, and the box of what is drawn, as shares of it. */
    const look = (bytes) =>
      ev(
        p,
        async (list) => {
          const bitmap = await createImageBitmap(new Blob([new Uint8Array(list)]));
          const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
          c.drawImage(bitmap, 0, 0);
          const { data, width, height } = c.getImageData(0, 0, bitmap.width, bitmap.height);
          const corner = [...data.slice(0, 4)];
          const box = [1, 1, 0, 0];
          for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
              const i = (y * width + x) * 4;
              if (corner.every((v, k) => Math.abs(v - data[i + k]) < 100)) continue;
              box[0] = Math.min(box[0], x / width);
              box[1] = Math.min(box[1], y / height);
              box[2] = Math.max(box[2], x / width);
              box[3] = Math.max(box[3], y / height);
            }
          }
          return { width, height, corner, box };
        },
        [...bytes],
      );
    const saved = async (press) => {
      const [d] = await Promise.all([p.page.waitForEvent("download", { timeout: 180000 }), press()]);
      const file = join(out, `image-${result.steps.length}-${d.suggestedFilename()}`);
      await d.saveAs(file);
      return { name: d.suggestedFilename(), ...(await look(await readFile(file))) };
    };
    const busy = () => ev(p, () => window.sharedcopper.get3d().renderDialog.busy);
    const rendered = () => p.page.waitForFunction(() => !window.sharedcopper.get3d().renderDialog.busy, null, { timeout: 180000 });
    const dialog = p.page.locator("#render-image");
    const near = (a, b, by) => a.every((v, i) => Math.abs(v - b[i]) <= by);

    const plain = await saved(() => menu("save"));
    await menu("render");
    const previewing = await waitFor("a preview is made", busy);
    await rendered();
    await p.page.screenshot({ path: join(out, "render.png") });
    const drawn = await saved(() => dialog.getByRole("button", { name: "Save Image" }).click());
    const closed = await waitFor("it closes", async () => !(await dialog.isVisible()));
    await menu("render");
    await dialog.getByRole("radio", { name: "White" }).click();
    await dialog.getByRole("radio", { name: "JPEG" }).click();
    await dialog.getByRole("radio", { name: "Custom" }).click();
    const began = await dialog.getByLabel("Width").inputValue();
    await dialog.getByLabel("Height").fill("300");
    await dialog.getByLabel("Width").fill("9000");
    await dialog.getByLabel("Width").press("Tab");
    const refused = { said: await dialog.getByRole("alert").textContent(), off: await dialog.getByRole("button", { name: "Save Image" }).isDisabled() };
    await dialog.getByLabel("Width").fill("300");
    await dialog.getByLabel("Width").press("Tab");
    await rendered();
    await dialog.getByRole("button", { name: "Copy Image" }).click();
    const copied = await waitFor("it is copied", async () => /Copied/.test(await dialog.getByRole("status").textContent()));
    const clip = await look(
      await ev(p, async () => {
        const [item] = await navigator.clipboard.read();
        return [...new Uint8Array(await (await item.getType("image/png")).arrayBuffer())];
      }),
    );
    const small = await saved(() => dialog.getByRole("button", { name: "Save Image" }).click());
    await menu("render");
    const kept = await dialog.getByRole("radio", { name: "White" }).getAttribute("aria-checked");
    await p.page.keyboard.press("Escape");
    const stopped = await waitFor("Esc ends it", async () => !(await dialog.isVisible()) && !(await busy()));
    step(
      "D14 an image of the board",
      {
        "Save Image is the view as it is": plain.name === `${PROJECT}.png` && plain.corner[3] === 0 && plain.width === (await ev(p, () => window.sharedcopper.get3d().board3d.size.width)),
        "Render Image shows a preview": previewing,
        "it is as large as the view, on nothing": drawn.width === plain.width && drawn.height === plain.height && drawn.corner[3] === 0,
        "the board is where the view has it": near(drawn.box, plain.box, 0.012),
        "saving closes it": closed,
        "Custom starts with the size there was": began === String(plain.width),
        "a size too large is refused": /64 to 8192/.test(refused.said) && refused.off,
        "white, at the size asked for": small.name === `${PROJECT}.jpg` && small.width === 300 && small.height === 300 && near(small.corner, [255, 255, 255, 255], 1),
        "all of the view's width is in a narrower picture": near([small.box[0], small.box[2]], [plain.box[0], plain.box[2]], 0.02),
        "copied as a PNG": copied && clip.width === 300 && String(clip.corner) === "255,255,255,255",
        "its settings are kept": kept === "true",
        "Esc ends it": stopped,
      },
      { plain, drawn, small, clip, began, refused, kept },
    );
    await p.ctx.close();
  }

  // ---- D15
  if (runs("D15")) {
    const p = await open("Eve");
    const dialog = p.page.locator("#export-3d");
    const show3d = async () => {
      await p.page.click("#doc-menu-btn");
      await p.page.click('.popup-menu [data-id="export-3d"]');
      await dialog.waitFor();
    };
    const pick = (option, value) => dialog.locator(`[data-option="${option}"] [data-value="${value}"]`).click();
    const has = (option) => dialog.locator(`[data-option="${option}"]`).getAttribute("aria-checked");
    const flip = (option) => dialog.locator(`[data-option="${option}"]`).click();
    const press = () => dialog.getByRole("button", { name: "Export", exact: true }).click();
    const saved = async () => {
      // (The download, or what the dialog says instead)
      const said = dialog.getByRole("alert").filter({ hasText: /./ });
      const refused = said.waitFor({ timeout: 180000 }).then(async () => Promise.reject(new Error(`the export: ${await said.textContent()}`)));
      const [d] = await Promise.all([Promise.race([p.page.waitForEvent("download", { timeout: 180000 }), refused]), press()]);
      refused.catch(() => {});
      const file = join(out, `export-${Date.now()}-${d.suggestedFilename()}`);
      await d.saveAs(file);
      return { name: d.suggestedFilename(), data: await readFile(file) };
    };
    /** The box of a binary STL, mm. */
    const stlBox = (b) => {
      const min = [1e9, 1e9, 1e9];
      const max = [-1e9, -1e9, -1e9];
      for (let i = 84; i + 50 <= b.length; i += 50)
        for (let v = 12; v < 48; v += 4) {
          const at = ((v - 12) / 4) % 3;
          const n = b.readFloatLE(i + v);
          min[at] = Math.min(min[at], n);
          max[at] = Math.max(max[at], n);
        }
      return { min, max };
    };
    const layers = ["tracks", "pads", "zones", "silkscreen", "soldermask"];

    await show3d();
    const solid = await Promise.all(["body", ...layers].map(has));
    await pick("format", "glb");
    const mesh = await Promise.all(["body", ...layers].map(has));
    const nobody = await dialog.locator('[data-option="parts"] [data-value="selected"]').isDisabled();
    const glb = await saved();
    const left = await waitFor("what is left out is listed", async () => (await dialog.locator(".export3d-result").textContent()).includes(MISSING));
    const said = {
      result: await dialog.locator(".export3d-result").textContent(),
      status: await dialog.getByRole("status").textContent(),
      close: await dialog.locator(".dlg-actions button:not(.primary-btn)").last().textContent(),
    };
    await p.page.screenshot({ path: join(out, "export.png") });

    // The board's body alone, about its center, then about a place on the sheet
    await pick("format", "stl");
    for (const l of layers) await flip(l);
    await pick("parts", "none");
    const centered = stlBox((await saved()).data);
    const closed = await waitFor("it closes", async () => !(await dialog.isVisible()));
    await show3d();
    const kept = [await dialog.locator('[data-option="format"] [aria-checked="true"]').textContent(), await has("tracks")];
    await pick("origin", "custom");
    await dialog.locator('input[data-option="x"]').fill("100");
    await dialog.locator('input[data-option="y"]').fill("50");
    const moved = stlBox((await saved()).data);
    await show3d();
    await flip("body");
    await press();
    const empty = await waitFor("nothing to export is said", async () => /Choose something/.test(await dialog.getByRole("alert").textContent()));
    await flip("body");
    await dialog.getByRole("button", { name: "Cancel" }).click();

    // A compressed STEP file of one part, selected in 3D
    await show(p, "3d");
    const one = await ev(p, () => window.sharedcopper.get3d().board3d.footprints.find((f) => f.models.length && !f.reference.startsWith("RV")).id);
    await ev(p, (id) => window.sharedcopper.collab.tool.select([id]), one);
    await p.page.getByRole("button", { name: "Images and 3D files" }).click();
    await p.page.click('.popup-menu [data-id="export"]');
    const chosen = await dialog.locator('[data-option="parts"] [data-value="selected"]').textContent();
    await pick("parts", "selected");
    await pick("format", "step");
    await dialog.getByText("More options").click();
    await flip("compressed");
    const zipped = await saved();
    const exact = gunzipSync(zipped.data).toString("latin1");
    const vrml = await waitFor("the VRML model is said", async () => /VRML/.test(await dialog.locator(".export3d-result").textContent()));
    await pick("format", "3dpdf");
    const pdf = await saved();
    // The files of KiCad's own exporters: of the selected part, and of the board
    if (!(await dialog.isVisible())) await show3d();
    await pick("format", "vrml");
    const world = await saved();
    if (!(await dialog.isVisible())) await show3d();
    await p.page.screenshot({ path: join(out, "export-vrml.png") });
    await pick("format", "idf");
    await p.page.screenshot({ path: join(out, "export-idf.png") });
    const idf = await saved();
    const pair = unzip(idf.data);
    if (!(await dialog.isVisible())) await show3d();
    await pick("format", "glb");
    await press();
    const going = await waitFor("it is made", () => ev(p, () => window.sharedcopper.getExport3d().isBusy));
    await p.page.keyboard.press("Escape");
    const ended = await waitFor("Esc ends it", async () => !(await dialog.isVisible()));

    const size = (b) => b.max.map((v, i) => v - b.min[i]);
    const middle = (b) => b.max.map((v, i) => (v + b.min[i]) / 2);
    const near = (a, b, by) => a.every((v, i) => Math.abs(v - b[i]) <= by);
    step(
      "D15 Export 3D",
      {
        "exact shapes start with the body only": String(solid) === "true,false,false,false,false,false",
        "a mesh, with the copper, silkscreen, and mask": String(mesh) === "true,true,true,true,true,true",
        "Selected needs a selection": nobody,
        "a GLB file": glb.name === `${PROJECT}.glb` && glb.data.subarray(0, 4).toString() === "glTF" && glb.data.length > 100000,
        "the missing model is named, once saved": left && /RV\d/.test(said.result) && said.status.startsWith(`Saved ${PROJECT}.glb`) && said.close === "Close",
        "the board's center is the origin": near(middle(centered).slice(0, 2), [0, 0], 0.05) && size(centered)[2] > 1.4 && size(centered)[2] < 1.8,
        "with nothing left out, it closes": closed,
        "its settings are kept": String(kept) === "STL,false",
        "another origin moves it": near(size(moved), size(centered), 0.01) && !near(middle(moved).slice(0, 2), [0, 0], 1),
        "nothing to export is refused": empty,
        "a selected part": chosen === "Selected (1)",
        "a compressed STEP file": zipped.name === `${PROJECT}.stpz` && exact.startsWith("ISO-10303-21"),
        "VRML models don't go in it, which is said": vrml,
        "a 3D PDF": pdf.name === `${PROJECT}-3D.pdf` && ["%PDF-", "/Subtype /U3D"].every((s) => pdf.data.includes(s)),
        "a VRML file, with the selected part alone": world.name === `${PROJECT}.wrl` && world.data.subarray(0, 15).toString() === "#VRML V2.0 utf8" && world.data.length > 20000,
        "IDF's two files in a zip file": idf.name === `${PROJECT}-IDF.zip` && String(Object.keys(pair).sort()) === `${PROJECT}.emn,${PROJECT}.emp` && Object.values(pair).every((d) => d.toString().startsWith(".HEADER")),
        "Esc ends an export": going && ended,
      },
      { solid, mesh, said, centered, moved, kept, chosen, names: [glb.name, zipped.name], bytes: [glb.data.length, zipped.data.length, world.data.length, idf.data.length], idf: Object.keys(pair) },
    );
    await p.ctx.close();
  }

  // ---- D16
  if (runs("D16")) {
    const p = await open("Fay");
    const bob = await open("Gus");
    await p.page.click('#view-switch [data-mode="board"]');
    const dialog = p.page.locator("#board-models");
    const box = (name) => dialog.getByRole("textbox", { name, exact: true }).first();
    const read = (who, kiid) => ev(who, (kiid) => window.sharedcopper.client.request("sharedcopper.board3d.v1.FootprintModels", { kiid }), kiid);
    const ready = async (who = p) => {
      await who.page.waitForFunction(() => window.sharedcopper.collab.modelsForm?.shown?.settled, null, { timeout: 60000 });
      return ev(who, () => {
        const form = window.sharedcopper.collab.modelsForm.shown.board3d;
        return { models: form.stats().models, matrix: form.footprint(form.footprints[0].id).models.map((m) => m.matrix) };
      });
    };
    const settledAfter = async (act) => {
      await act();
      await sleep(250);
      return ready();
    };
    const openFor = async (who, kiid) => {
      await ev(who, (id) => window.sharedcopper.collab.tool.select([id]), kiid);
      await who.page.click("#prop-models");
      await who.page.locator("#board-models").waitFor();
      return ready(who);
    };
    const id = (await ev(p, () => window.sharedcopper.collab.list("FOOTPRINT")))[0].kiid;
    const was = await read(p, id);
    const first = await openFor(p, id);
    const title = await dialog.getByRole("heading").first().textContent();
    const raised = await settledAfter(async () => {
      await box("Offset Z").focus();
      await p.page.keyboard.press("ArrowUp");
      await p.page.keyboard.press("ArrowUp");
      await p.page.keyboard.press("Shift+ArrowDown");
    });
    const turned = await settledAfter(() => box("Rotation Z").fill("30"));

    // Another one of the library, on the footprint before it is chosen
    await dialog.getByRole("button", { name: "Add from Library…" }).click();
    const chooser = p.page.locator("#choose-model");
    await chooser.getByRole("option").first().waitFor();
    await chooser.locator("#model-search").fill("soic");
    const found = await waitFor("one model is found", async () => (await chooser.getByRole("option").count()) === 1);
    await p.page.screenshot({ path: join(out, "models-library.png") });
    await p.page.keyboard.press("Enter");
    await chooser.waitFor({ state: "detached" });
    const chosen = await box("Model 2").inputValue();
    const two = await settledAfter(() => {});
    await dialog.locator("input[type=file]").setInputFiles({ name: "mine.wrl", mimeType: "model/vrml", buffer: Buffer.from(box3d()) });
    await box("Model 3").waitFor();
    const three = await settledAfter(() => {});
    await dialog.getByRole("button", { name: "Add by Path" }).click();
    await box("Model 4").fill("${KIPRJMOD}/3d/none.step");
    await box("Model 4").press("Tab");
    const why = await waitFor("why it isn't shown", async () => /^Not shown\. .*[.…]$/.test(await dialog.locator(".fp-model-why").nth(3).textContent()));
    await p.page.screenshot({ path: join(out, "models.png") });
    await dialog.getByRole("button", { name: "Remove Model 4" }).click();
    await dialog.getByRole("button", { name: "OK", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    const got = await waitFor("Bob has them", async () => (await read(bob, id)).models.length === 3);
    const now = await read(bob, id);
    const file = await ev(bob, (kiid) => window.sharedcopper.client.request("sharedcopper.board3d.v1.FootprintFile", { kiid, name: "mine.wrl" }).then((r) => atob(r.data).slice(0, 5)), id).catch((e) => e.message);
    await ev(p, () => document.activeElement?.blur());
    await p.page.keyboard.press("Control+z");
    const undone = await waitFor("undo takes it all back", async () => JSON.stringify(await read(bob, id)) === JSON.stringify(was));

    // Someone who can only look
    const { cookie } = testAccount(join(out, "data"), { login: "vera", name: "Vera", role: "viewer" });
    const cookies = cookie.split(/;\s*/).map((c) => ({ name: c.slice(0, c.indexOf("=")), value: c.slice(c.indexOf("=") + 1), domain: "127.0.0.1", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" }));
    const vera = await open("Vera", { ctx: await browser.newContext({ viewport: { width: 1400, height: 900 }, storageState: { cookies, origins: [] } }) });
    await openFor(vera, id);
    const looks = await ev(vera, () => {
      const d = document.querySelector("#board-models");
      return { off: [...d.querySelectorAll(".models-form input:not([hidden]), .models-form .switch")].every((e) => e.disabled) && ![...d.querySelectorAll(".props-actions button, .fp-model-file button")].some((e) => e.checkVisibility()), buttons: [...d.querySelectorAll(".dlg-actions button")].map((b) => b.textContent) };
    });
    await vera.page.screenshot({ path: join(out, "models-viewer.png") });

    // (column-major, mm: where the model's own zero is, and its x axis)
    const height = (m) => m.matrix[0][14];
    const across = (m) => Math.abs(Math.atan2(m.matrix[0][1], m.matrix[0][0]) - Math.atan2(raised.matrix[0][1], raised.matrix[0][0]));
    const m = now.models;
    step(
      "D16 a part's 3D models",
      {
        "it is named, with its model shown": title === `3D Models: ${was.reference}` && first.models === 1,
        "the arrow keys raise it by 0.5 and 0.1 mm": Math.abs(height(raised) - height(first) - 0.9) < 1e-3,
        "what is typed turns it": Math.abs(across(turned) - Math.PI / 6) < 1e-3,
        "the library's list": found && chosen === "${KICAD10_3DMODEL_DIR}/" + LISTED[2],
        "each is shown": two.models === 2 && three.models === 3,
        "why one isn't": why,
        "Bob has them": got && Math.abs(m[0].offset[2] - was.models[0].offset[2] - 0.9) < 1e-6 && m[0].rotation[2] === was.models[0].rotation[2] - 30 && m[1].file === chosen && m[2].file === "kicad-embed://mine.wrl",
        "and the embedded file": file === "#VRML",
        "one undo": undone,
        "a viewer can only look": looks.off && looks.buttons.join() === "Done",
      },
      { title, first, raised, turned, chosen, two, three, was: was.models, now: m, file, looks },
    );
    await Promise.all([p, bob, vera].map((q) => q.ctx.close()));
  }

  // ---- D17
  if (runs("D17")) {
    const ida = await open("Ida");
    const hal = await open("Hal");
    await hal.page.click('#view-switch [data-mode="board"]');
    await show(ida, "3d");
    const tags = (p) => ev(p, () => [...document.querySelectorAll(".peer-3d")].map((t) => ({ name: t.textContent, far: t.classList.contains("far"), x: t.getBoundingClientRect().x, y: t.getBoundingClientRect().y })));
    const tag = async (p, name) => (await tags(p)).find((t) => t.name === name);
    const pointer = (p, name) => ev(p, (name) => [...window.sharedcopper.collab.session.peers.values()].find((q) => q.name === name)?.presence.cursor, name);
    const picture = () => ev(ida, async () => {
      const data = await window.sharedcopper.get3d().board3d.picture().then((b) => b.arrayBuffer());
      return [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].join();
    });
    const lines = () => ev(ida, () => window.v3.stats().others);
    // (Another step's people may still be leaving)
    await waitFor("nobody else's lines", async () => (await lines()) === 0);
    const clean = await picture();

    const board = await hal.page.locator("#stage").boundingBox();
    await hal.page.mouse.move(board.x + board.width / 2, board.y + board.height / 2);
    await hal.page.mouse.move(board.x + board.width / 2 + 9, board.y + board.height / 2 + 5);
    const came = await waitFor("Hal's pointer in Ida's 3D view", async () => !!(await tag(ida, "Hal")));
    const stage = await ida.page.locator("#stage-3d").boundingBox();
    const his = await tag(ida, "Hal");
    await ev(hal, (id) => window.sharedcopper.collab.select([id]), (await ev(ida, () => window.v3.parts()))[0].id);
    const outlined = await waitFor("what Hal selected", async () => (await lines()) === 1);
    const same = (await picture()) === clean;
    await ida.page.screenshot({ path: join(out, "others.png") });

    const [part] = await ev(ida, () => window.v3.parts());
    await ida.page.mouse.move(part.x, part.y);
    const hers = await waitFor("Ida's pointer on Hal's board", async () => (await pointer(hal, "Ida"))?.z > 0);
    const over = await ev(ida, ([x, y]) => {
      const r = document.querySelector("#stage-3d").getBoundingClientRect();
      return window.sharedcopper.get3d().board3d.pick(x - r.x, y - r.y)?.id;
    }, [part.x, part.y]);
    await show(hal, "3d");
    const both = await waitFor("Ida's pointer in Hal's 3D view", async () => !!(await tag(hal, "Ida")));
    const near = await tag(hal, "Ida");
    await key(hal, "f");
    await still(hal);
    const behind = await waitFor("it is on the far side", async () => (await tag(hal, "Ida"))?.far === true);
    await hal.page.screenshot({ path: join(out, "others-far.png") });
    await ida.page.mouse.move(stage.x + 4, stage.y + 4);
    const away = await waitFor("her pointer left the board", async () => (await pointer(hal, "Ida")) === null && !(await tag(hal, "Ida")));
    await hal.ctx.close();
    const left = await waitFor("Hal left", async () => !(await tag(ida, "Hal")) && (await lines()) === 0);
    step(
      "D17 the others in 3D",
      {
        "a pointer on the board, about where it is": came && Math.abs(his.x - (stage.x + stage.width / 2)) < stage.width / 4 && !his.far,
        "what is selected": outlined,
        "neither is in a picture": same,
        "a pointer in 3D is on the board": hers && over === part.id,
        "and in 3D, on its own side": both && near.far === false && behind,
        "gone with the pointer": away,
        "gone with the person": left,
      },
      { his, near, stage },
    );
    await ida.ctx.close();
  }

  step("no page error", { none: !pageErrors.length }, { pageErrors });
} catch (e) {
  failure = e;
  step("the test ran to its end", { ran: false }, { error: e.stack });
}
result.logs = logs.slice(-200);
result.serverLog = serverLog.join("").split("\n").slice(-200);
await writeFile(join(out, "results.json"), JSON.stringify(result, null, 2));
await browser.close();
library.close();
server.kill("SIGTERM");
const bad = result.steps.filter((s) => !s.ok).length;
console.error(`${result.steps.length - bad}/${result.steps.length} steps pass (${out}/results.json)`);
setTimeout(() => process.exit(bad || failure ? 1 : 0), 300);
