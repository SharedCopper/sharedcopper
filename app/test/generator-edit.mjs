// SPDX-License-Identifier: AGPL-3.0-or-later
// M11 a5 end to end: pcbnew's point editor on generators (point-edit.ts, core-harness/src/point_edit.h with KiCad
// patch 0121): a placed via stitch area's outline and a placed tuning pattern's end dragged by their handles, with the
// document server (data dir) and headless Chromium pages (Alice, Bob) on KiCad's kit-dev-coldfire-xilinx_5213 board.
// The mouse and keys are the page's own. Points are mm from the board outline's top left.
//   G1 a via stitch area drawn on the GND fills and selected shows its outline's handles; its bottom edge's midpoint
//      dragged up is one group: Bob's area ends at the new edge, with fewer vias
//   G2 Alice's undo puts the corner back
//   G3 Esc during a corner drag puts it back: no group
//   G4 a tuning pattern placed on +3.3V's track and selected shows its handles; its end dragged back along the track is
//      one group: Bob's pattern changes, still one pattern
//   G5 its menu's Rebuild and Update All Tuning Patterns, and the ⋯ menu's Rebuild Patterns and Stitching: each says what
//      it rebuilt, and is one group for Bob, with the same patterns; undone
//
//   node generator-edit.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                           --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { editsSince } from "./edits-since.mjs";
import { TEST_ORG, signedIn, withTestAccount } from "../../server/test/test-org.ts";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const demos = opt("demos");
const renderer = opt("renderer", "cairo");
const port = Number(opt("port", "8799"));
const serverPath = opt("server");
const BOARD = "kit-dev-coldfire-xilinx_5213";
// The board outline's top left (its Edge.Cuts), nm
const ORIGIN = { x: 71.12e6, y: 55.88e6 };
// The stitch area (mm from the outline's top left): inside the GND fills of B.Cu and In1.Cu, no track of its own
const AREA = { x0: 136, y0: 12, x1: 146, y1: 18 };

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const server = spawn(
  process.execPath,
  withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", join(out, "data")]),
  { stdio: ["ignore", "pipe", "pipe"] },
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

const result = { renderer, steps: [] };
const browser = await chromium.launch({ headless: true, args: renderer === "webgpu" ? WEBGPU_FLAGS : [] });
const step = (s) => {
  const ok = s.ok === true;
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${ok ? "" : " " + JSON.stringify(s).slice(0, 2000)}`);
};
const checked = (checks) => ({ ok: Object.values(checks).every((v) => v === true), failedChecks: Object.keys(checks).filter((k) => checks[k] !== true) });
const logs = [];
const live = new Set();

async function open(name, path, viewport = { width: 1400, height: 900 }, touch = false) {
  const ctx = await browser.newContext(signedIn({ viewport, deviceScaleFactor: 1, hasTouch: touch, isMobile: touch }, name));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  await page.goto(`${base}${path}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.drawing, null, { timeout: 180000 });
  await page.waitForTimeout(300);
  live.add(page);
  page.on("close", () => live.delete(page));
  return { ctx, page, name };
}

const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const seqOf = (p) => ev(p, () => window.sharedcopper.collab.session.serverSeq);
async function settled(pages) {
  await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.collab.session.settled(20000))));
  const t = Date.now();
  while (Date.now() - t < 20000) {
    const seqs = await Promise.all(pages.map(seqOf));
    if (seqs.every((s) => s === seqs[0])) return;
    await new Promise((r) => setTimeout(r, 200));
  }
}
const nextSeq = (p, s0) => p.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0, { timeout: 30000 });
/** The page's drawing tool has handled everything sent so far. */
const idle = (p) => ev(p, () => window.sharedcopper.collab.drawing.idle());
/** A board point, mm from the outline's top left, in nm. */
const bp = (x, y) => ({ x: ORIGIN.x + x * 1e6, y: ORIGIN.y + y * 1e6 });
/** @a text without its generators' blocks (a via stitch keeps its via template there: a via at 0, 0 on no net). */
function withoutGenerators(text) {
  let out = "";
  let i = 0;
  for (let at = text.indexOf("(generated", i); at >= 0; at = text.indexOf("(generated", i)) {
    out += text.slice(i, at);
    let depth = 0;
    let j = at;
    for (; j < text.length; j++) {
      if (text[j] === "(") depth++;
      else if (text[j] === ")" && --depth === 0) break;
    }
    // The type stays, for counting the stitches
    out += (text.slice(at, j + 1).match(/\(type "?[\w]+"?\)/) ?? [""])[0];
    i = j + 1;
  }
  return out + text.slice(i);
}
/** The board's vias ({x, y} nm, net name) and its via stitches, as @a p's core saves it. */
const board = async (p) => {
  const text = withoutGenerators(await ev(p, () => window.sharedcopper.collab.boardText()));
  const nets = new Map([...text.matchAll(/\n\t\(net (\d+) "((?:[^"\\]|\\.)*)"\)/g)].map((m) => [m[1], m[2]]));
  const vias = [...text.matchAll(/\(via\b[\s\S]*?\(at ([-\d.]+) ([-\d.]+)\)[\s\S]*?\(net (\d+|"[^"]*")\)/g)].map((m) => ({
    x: Math.round(Number(m[1]) * 1e6),
    y: Math.round(Number(m[2]) * 1e6),
    net: m[3].startsWith('"') ? m[3].slice(1, -1) : (nets.get(m[3]) ?? m[3]),
  }));
  return { vias, stitches: (text.match(/\(type "?via_stitch"?\)/g) ?? []).length };
};
const inArea = (v) => v.x > bp(AREA.x0, 0).x && v.x < bp(AREA.x1, 0).x && v.y > bp(0, AREA.y0).y && v.y < bp(0, AREA.y1).y;
const key = (v) => `${v.x},${v.y}`;
/** Center @a p's view on @a w, @a mmAcross wide. */
async function zoomTo(p, w, mmAcross = 30) {
  await ev(
    p,
    async ([x, y, a]) => {
      const st = document.getElementById("stage").getBoundingClientRect();
      const nmPerPx = (a * 1e6) / st.width;
      await window.sharedcopper.collab.view.setViewport(x - (st.width / 2) * nmPerPx, y - (st.height / 2) * nmPerPx, nmPerPx);
    },
    [w.x, w.y, mmAcross],
  );
  await p.page.waitForTimeout(200);
}
/** The CSS point (page coordinates) of world point @a w on the canvas. */
const at = (p, w) =>
  ev(p, (q) => {
    const v = window.sharedcopper.collab.view;
    const c = v.worldToCss(q.x, q.y);
    const r = v.canvas.getBoundingClientRect();
    return { x: r.left + c.x, y: r.top + c.y };
  }, w);
async function clickAt(p, w, opts = {}) {
  const q = await at(p, w);
  await p.page.mouse.move(q.x, q.y, { steps: 3 });
  await p.page.mouse.click(q.x, q.y, opts);
}
/** Choose @a label (its start) in the open menu. */
async function chooseMenu(p, label) {
  await p.page.locator(`.popup-menu [role="menuitem"][data-label^="${label}"]`).first().click();
}
const dialogShown = (p, shown = true) =>
  p.page.waitForFunction((s) => window.sharedcopper.collab.viaStitchDialog.shown === s, shown, { timeout: 30000 });
/** Shift held: pcbnew does not snap to the board's own items, so the pointer's point is the one used. */
async function shifted(p, fn) {
  await p.page.keyboard.down("Shift");
  try {
    await fn();
  } finally {
    await p.page.keyboard.up("Shift");
  }
}
/** Drag with the mouse from world point @a a to @a b (Shift held), through their middle. */
async function drag(p, a, b, { release = true } = {}) {
  const q0 = await at(p, a);
  const q1 = await at(p, b);
  await shifted(p, async () => {
    await p.page.mouse.move(q0.x, q0.y, { steps: 3 });
    await ev(p, () => window.sharedcopper.collab.pointEditor.idle());
    await p.page.mouse.down();
    await p.page.mouse.move((q0.x + q1.x) / 2, (q0.y + q1.y) / 2, { steps: 4 });
    await p.page.mouse.move(q1.x, q1.y, { steps: 4 });
    await ev(p, () => window.sharedcopper.collab.pointEditor.idle());
    if (release) await p.page.mouse.up();
  });
}
/** The handle of @a p's point editor nearest world point @a w. */
const handleNear = (p, w) =>
  ev(
    p,
    (q) => {
      const pts = window.sharedcopper.collab.pointEditor.state.points;
      let best = null;
      for (const [x, y] of pts) if (!best || Math.hypot(x - q.x, y - q.y) < Math.hypot(best.x - q.x, best.y - q.y)) best = { x, y };
      return best;
    },
    w,
  );
/** The text of the generator block @a kiid names in @a p's board, or "". */
const generatorText = async (p, kiid) => {
  const text = await ev(p, () => window.sharedcopper.collab.boardText());
  const i = text.indexOf(`(uuid "${kiid}")`);
  if (i < 0) return "";
  const start = text.lastIndexOf("(generated", i);
  let depth = 0;
  for (let j = start; j < text.length; j++) {
    if (text[j] === "(") depth++;
    else if (text[j] === ")" && --depth === 0) return text.slice(start, j + 1);
  }
  return "";
};
/** The KIIDs of @a p's board's generators of @a type. */
const generators = async (p, type) => {
  const text = await ev(p, () => window.sharedcopper.collab.boardText());
  return [...text.matchAll(/\(generated\s*\(uuid "([^"]+)"\)\s*\(type "?(\w+)"?\)/g)].filter((m) => m[2] === type).map((m) => m[1]);
};
const near = (a, b, tol = 0.3e6) => Math.abs(a - b) < tol;
const selectOnly = async (p, kiid) => {
  await ev(p, (k) => window.sharedcopper.collab.select([k]), kiid);
  await p.page.waitForFunction(() => window.sharedcopper.collab.pointEditor.state.active, null, { timeout: 30000 });
  await ev(p, () => window.sharedcopper.collab.pointEditor.idle());
};

/** Draw the area's outline with clicks and the card's Close Outline. */
async function drawArea(p, a) {
  await p.page.locator("#tool-draw").click();
  await chooseMenu(p, "Draw Via Stitch Area");
  await p.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "viaStitch", null, { timeout: 30000 });
  for (const [x, y] of [[a.x0, a.y0], [a.x1, a.y0], [a.x1, a.y1], [a.x0, a.y1]]) {
    await clickAt(p, bp(x, y));
    await idle(p);
  }
  await p.page.locator(".board-draw-hint button", { hasText: "Close Outline" }).click();
}

try {
  const f = new FormData();
  f.append("pcb", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pcb`))]), `${BOARD}.kicad_pcb`);
  f.append("pro", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pro`))]), `${BOARD}.kicad_pro`);
  f.append("title", "Generator handles");
  f.append("by", "Alice");
  f.set("org", TEST_ORG);
  const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const doc = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(doc)}`);
  const alice = await open("Alice", doc.url);
  const bob = await open("Bob", doc.url);
  const dlg = (p) => p.page.locator("#via-stitch-props");
  const corner = bp(AREA.x1, AREA.y1);
  const moved = bp(AREA.x1, AREA.y1 + 3);
  // The bottom edge's midpoint handle moves the edge (KiCad's polygon behavior): halfway up the area
  const edge = bp((AREA.x0 + AREA.x1) / 2, AREA.y1);
  const edgeTo = bp((AREA.x0 + AREA.x1) / 2, (AREA.y0 + AREA.y1) / 2);
  const bboxOf = async (p, kiid) => (await ev(p, (k) => window.sharedcopper.collab.info(k), kiid))?.bbox ?? [0, 0, 0, 0];
  let stitch = "";
  let bbox0 = null;

  // G1
  {
    await zoomTo(alice, bp(142, 16), 24);
    await drawArea(alice, AREA);
    await dialogShown(alice);
    await dlg(alice).locator('[data-chooser="Stitch net"]').click();
    await chooseMenu(alice, "GND");
    const pitch = dlg(alice).getByLabel("Pitch");
    await pitch.fill("2");
    await pitch.dispatchEvent("change");
    let s0 = await seqOf(alice);
    await dlg(alice).locator('button[type="submit"]').click();
    await dialogShown(alice, false);
    await nextSeq(alice, s0);
    await idle(alice);
    await settled([alice, bob]);
    stitch = (await generators(bob, "via_stitch"))[0] ?? "";
    bbox0 = await bboxOf(bob, stitch);
    const vias0 = (await board(bob)).vias.length;
    await selectOnly(alice, stitch);
    const handles = await ev(alice, () => window.sharedcopper.collab.pointEditor.state.points.length);
    const h = await handleNear(alice, edge);
    s0 = await seqOf(alice);
    await drag(alice, h, edgeTo);
    await ev(alice, () => window.sharedcopper.collab.pointEditor.idle());
    await settled([alice, bob]);
    const bbox1 = await bboxOf(bob, stitch);
    const vias1 = (await board(bob)).vias.length;
    await alice.page.screenshot({ path: join(out, "stitch-edge.png") });
    step({
      name: "G1 a selected via stitch area shows its outline's handles; its bottom edge's midpoint dragged up is one group: Bob's area ends at the new edge, with fewer vias",
      ...checked({
        stitch: !!stitch,
        handles: handles >= 4,
        onEdge: !!h && near(h.x, edge.x) && near(h.y, edge.y),
        one: (await editsSince(alice, s0)) === 1,
        edgeMoved: near(bbox1[0] + bbox1[2], bbox0[0] + bbox0[2], 0.05e6) && near(bbox1[1] + bbox1[3], edgeTo.y, 0.6e6),
        fewer: vias1 < vias0,
      }),
      handles,
      bbox: [bbox0, bbox1],
      vias: [vias0, vias1],
    });
  }

  // G2
  {
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await settled([alice, bob]);
    const bbox = await bboxOf(bob, stitch);
    step({
      name: "G2 Alice's undo puts the corner back",
      ...checked({ back: !!bbox0 && bbox.every((v, i) => near(v, bbox0[i], 0.05e6)) }),
      bbox,
    });
  }

  // G3
  {
    await selectOnly(alice, stitch);
    const h = await handleNear(alice, corner);
    const s0 = await seqOf(alice);
    await drag(alice, h, moved, { release: false });
    await alice.page.keyboard.press("Escape");
    await alice.page.mouse.up();
    await ev(alice, () => window.sharedcopper.collab.pointEditor.idle());
    await alice.page.waitForTimeout(300);
    await settled([alice, bob]);
    const bbox = await bboxOf(bob, stitch);
    step({
      name: "G3 Esc during a corner drag puts it back: no group",
      ...checked({ none: (await seqOf(alice)) === s0, back: !!bbox0 && bbox.every((v, i) => near(v, bbox0[i], 0.05e6)) }),
      bbox,
    });
    await ev(alice, () => window.sharedcopper.collab.select([]));
  }

  // G4: +3.3V's F.Cu track at y 44.45 from x 7.62 to 17.78, no other copper beside it
  {
    const seg = { a: bp(7.62, 44.45), z: bp(17.78, 44.45) };
    const along = (t, side = 0) => ({ x: seg.a.x + (seg.z.x - seg.a.x) * t, y: seg.a.y + side });
    await zoomTo(alice, bp(12.7, 44.45), 16);
    // 7 with the pointer on the track; a click starts the pattern
    let q = await at(alice, along(0.5));
    await alice.page.mouse.move(q.x, q.y);
    await alice.page.keyboard.press("7");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tuning?.picked, null, { timeout: 30000 });
    await alice.page.mouse.click(q.x, q.y);
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tuning?.placing, null, { timeout: 30000 });
    q = await at(alice, along(0.6));
    await alice.page.mouse.move(q.x, q.y);
    await idle(alice);
    await alice.page.waitForFunction(() => typeof window.sharedcopper.collab.drawing.state.tuning?.length === "number", null, { timeout: 30000 });
    const length = await ev(alice, () => window.sharedcopper.collab.drawing.state.tuning.length);
    // Length Tuning Settings: a target 2 mm longer, the rules overridden
    await alice.page.keyboard.press("Control+l");
    const tdlg = alice.page.locator("#tuning-settings-dialog");
    await tdlg.waitFor({ state: "visible", timeout: 30000 });
    const mm = (nm) => String(+(nm / 1e6).toFixed(4));
    if ((await tdlg.locator('[role="switch"]', { hasText: "No target" }).getAttribute("aria-checked")) === "true")
      await tdlg.locator('[role="switch"]', { hasText: "No target" }).click();
    await tdlg.getByLabel("Minimum", { exact: true }).fill(mm(length + 1.6e6));
    await tdlg.getByLabel("Optimum", { exact: true }).fill(mm(length + 2e6));
    await tdlg.getByLabel("Maximum", { exact: true }).fill(mm(length + 2.4e6));
    if ((await tdlg.locator('[role="switch"]', { hasText: "Override custom rules" }).getAttribute("aria-checked")) !== "true")
      await tdlg.locator('[role="switch"]', { hasText: "Override custom rules" }).click();
    await tdlg.locator("button[type=submit]").click();
    await tdlg.waitFor({ state: "hidden", timeout: 30000 });
    q = await at(alice, along(0.95, 0.3e6));
    await alice.page.mouse.move(q.x, q.y, { steps: 4 });
    await idle(alice);
    await alice.page.mouse.click(q.x, q.y);
    await idle(alice);
    await settled([alice, bob]);
    await alice.page.keyboard.press("Escape");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "", null, { timeout: 30000 });
    const patterns = await generators(bob, "tuning_pattern");
    const pattern = patterns[0] ?? "";
    const text0 = await generatorText(bob, pattern);
    await selectOnly(alice, pattern);
    const handles = await ev(alice, () => window.sharedcopper.collab.pointEditor.state.points);
    // The end handle (pcbnew's second): back along the track
    const end = handles[1] ? { x: handles[1][0], y: handles[1][1] } : along(0.95);
    const to = { x: end.x - 1.5e6, y: end.y };
    const s0 = await seqOf(alice);
    await drag(alice, end, to);
    await ev(alice, () => window.sharedcopper.collab.pointEditor.idle());
    await settled([alice, bob]);
    const text1 = await generatorText(bob, pattern);
    await alice.page.screenshot({ path: join(out, "tuning-end.png") });
    step({
      name: "G4 a selected tuning pattern shows its handles; its end dragged back along the track is one group: Bob's pattern changes, still one pattern",
      ...checked({
        placed: patterns.length === 1,
        handles: handles.length >= 4,
        one: (await editsSince(alice, s0)) === 1,
        changed: !!text1 && text1 !== text0,
        stillOne: (await generators(bob, "tuning_pattern")).length === 1,
      }),
      handles,
      end,
    });

    // G5
    const said = (text) => alice.page.waitForFunction((t) => document.getElementById("status").textContent.startsWith(t), text, { timeout: 60000 }).then(() => true, () => false);
    const rebuild = async (start, text) => {
      const s = await seqOf(alice);
      // The one before can have ended with the same text
      await ev(alice, () => (document.getElementById("status").textContent = ""));
      await start();
      const ok = await said(text);
      await settled([alice, bob]);
      return { said: ok, groups: await editsSince(alice, s), status: await alice.page.locator("#status").textContent() };
    };
    const kinds = async () => [(await generators(bob, "tuning_pattern")).join(), (await generators(bob, "via_stitch")).length].join(" ");
    const kinds0 = await kinds();
    await selectOnly(alice, pattern);
    const openMenu = () => clickAt(alice, along(0.7), { button: "right" });
    const one = await rebuild(async () => {
      await openMenu();
      await alice.page.screenshot({ path: join(out, "rebuild-menu.png") });
      await chooseMenu(alice, "Rebuild");
    }, "Rebuilt 1 tuning pattern");
    await selectOnly(alice, pattern);
    const tuning = await rebuild(async () => {
      await openMenu();
      await chooseMenu(alice, "Routing");
      await chooseMenu(alice, "Update All Tuning Patterns");
    }, "Rebuilt 1 tuning pattern");
    await alice.page.keyboard.press("Escape");
    const all = await rebuild(async () => {
      await alice.page.click("#doc-menu-btn");
      await chooseMenu(alice, "Rebuild Patterns and Stitching");
    }, "Rebuilt 1 tuning pattern and 1 via stitching area");
    const kinds1 = await kinds();
    const converged = (await ev(alice, () => window.sharedcopper.collab.boardText())) === (await ev(bob, () => window.sharedcopper.collab.boardText()));
    const groups = one.groups + tuning.groups + all.groups;
    for (let i = 0; i < groups; i++) {
      const s = await seqOf(alice);
      await alice.page.keyboard.press("Control+z");
      await nextSeq(alice, s);
    }
    await settled([alice, bob]);
    step({
      name: "G5 Rebuild, Update All Tuning Patterns, and Rebuild Patterns and Stitching: one group each, the same patterns after; undone",
      ...checked({
        one: one.said && one.groups <= 1,
        tuning: tuning.said && tuning.groups <= 1,
        all: all.said && all.groups === 1,
        same: kinds1 === kinds0,
        converged,
        undone: (await generatorText(bob, pattern)) === text1,
      }),
      one,
      tuning,
      all,
      kinds0,
      kinds1,
    });
  }
} catch (e) {
  step({ name: "exception", ok: false, error: String(e?.stack || e) });
  let i = 0;
  for (const p of live) await p.screenshot({ path: join(out, `exception-${i++}.png`) }).catch(() => {});
}

result.logs = logs.slice(0, 200);
result.serverLog = serverLog.join("").split("\n").slice(-80);
await writeFile(join(out, `results-${renderer}.json`), JSON.stringify(result, null, 2));
await browser.close();
server.kill("SIGTERM");
const failed = result.steps.filter((s) => !s.ok);
console.error(`${result.steps.length - failed.length}/${result.steps.length} steps passed (${renderer})`);
process.exit(failed.length ? 1 : 0);
