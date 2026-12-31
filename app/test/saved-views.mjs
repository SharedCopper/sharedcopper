// SPDX-License-Identifier: AGPL-3.0-or-later
// How a board is shown, end to end (app/src/collab/saved-views.ts, app/src/layer-presets.ts, the Layers and Display
// panels), with two people on the board of the commands' tests.
//
//   S1  All, Front, and Back: the layers, the side the board is seen from, and the pressed button
//   S2  Flip View and the status bar's "Flipped view"; the middle of the view stays
//   S3  tools in a flipped view: a click, a drag, R and Shift+R, Align to Left, a box
//   S4  Save Preset…: a built-in name is refused; one saved is an edit the other person has; replaced, undone, deleted
//   S5  a preset of the project's shows its layers, objects, and side; a built-in one brings the objects back
//   S6  Save Viewport…, and going to one (from a flipped view too)
//   S7  K, "Draw as outlines", "Labels on copper", and Zones: Outlines change what is drawn, for one person only
//   S8  a reload keeps the view: flipped, the layers, the outlines, and the labels
//   S9  someone who can only watch has the presets, and nothing to save or delete
//
//   node saved-views.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --out <dir>
//                        [--renderer cairo|webgpu] [--only S1,S2]
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { board, id } from "../../core-harness/test/board-commands-board.mjs";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { editsSince } from "./edits-since.mjs";
import { TEST_ORG, signedIn, testAccount, withTestAccount } from "../../server/test/test-org.ts";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const renderer = opt("renderer", "cairo");
const only = opt("only", "");
const port = Number(opt("port", "8803"));

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const server = spawn(
  process.execPath,
  withTestAccount([opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", join(out, "data")]),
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
const step = (name, checks, more = {}) => {
  const failedChecks = Object.keys(checks).filter((k) => checks[k] !== true);
  const ok = !failedChecks.length;
  result.steps.push({ name, ok, failedChecks, ...more });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${failedChecks.join(", ")} ${JSON.stringify(more).slice(0, 1500)}`}`);
};
const wanted = (name) => !only || only.split(",").includes(name);
const logs = [];
const live = new Set();

async function open(name, path, ctx) {
  ctx ??= await browser.newContext(signedIn({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 }, name));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  await page.goto(`${base}${path}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.layerPairs, null, { timeout: 180000 });
  await page.waitForTimeout(500);
  live.add(page);
  page.on("close", () => live.delete(page));
  return { ctx, page, name };
}
const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
const seqOf = (p) => ev(p, () => window.sharedcopper.collab.session.serverSeq);
async function settled(pages) {
  await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.collab.session.settled(20000))));
  const t = Date.now();
  while (Date.now() - t < 20000) {
    const seqs = await Promise.all(pages.map(seqOf));
    if (seqs.every((s) => s === seqs[0])) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}
const layers = (p) => ev(p, () => window.sharedcopper.collab.view.layers.map((l) => ({ name: l.canonical ?? l.name, kind: l.kind, visible: l.visible, object: l.object })));
const shown = async (p) => (await layers(p)).filter((l) => l.kind !== "object" && l.visible).map((l) => l.name);
const objectShown = async (p, name) => (await layers(p)).find((l) => l.object === name)?.visible;
const flipped = (p) => ev(p, () => window.sharedcopper.collab.view.mirrored);
const pressed = async (p, ...ids) => {
  const out = [];
  for (const i of ids) if ((await p.page.locator(`#${i}`).getAttribute("aria-pressed")) === "true") out.push(i);
  return out;
};
const quick = (p) => pressed(p, "layers-all", "layers-front", "layers-back");
const status = (p) => p.page.locator("#status").textContent();
const active = (p) => ev(p, () => {
  const { view, route } = window.sharedcopper.collab;
  return view.layers.find((l) => l.id === route.activeLayer)?.canonical;
});
const tick = (p) => p.page.waitForTimeout(250);
const middle = (p) => ev(p, () => {
  const r = document.getElementById("stage").getBoundingClientRect();
  const c = window.sharedcopper.collab.view.worldAt(r.width / 2, r.height / 2);
  return [c.x / 1e6, c.y / 1e6].map((v) => Math.round(v * 10) / 10);
});
/** A picture of the canvas, as a hash: what is drawn, without the pointer's things on top. */
const drawn = async (p) => {
  await p.page.mouse.move(5, 5);
  await p.page.waitForTimeout(300);
  // (What a key changed is said over the canvas for a moment)
  await p.page.waitForSelector(".key-change", { state: "detached" });
  const box = await p.page.locator("#stage").boundingBox();
  return createHash("sha256").update(await p.page.screenshot({ clip: { x: box.x + 80, y: box.y + 80, width: box.width - 160, height: box.height - 220 } })).digest("hex").slice(0, 12);
};

/** The Display panel starts collapsed. */
async function openDisplay(p) {
  const toggle = p.page.locator("#display-panel .panel-toggle");
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
}

const info = (p, n) => ev(p, (k) => window.sharedcopper.collab.info(k), id(n));
const place = async (p, n) => {
  const i = await info(p, n);
  return [i.x / 1e6, i.y / 1e6];
};
async function select(p, ...n) {
  await ev(p, (k) => window.sharedcopper.collab.select(k), n.map(id));
  await ev(p, () => window.sharedcopper.collab.tool.settledSelection());
}
const selectedNumbers = async (p) => (await ev(p, () => window.sharedcopper.collab.tool.selection)).map((k) => Number(k.slice(-12))).sort((a, b) => a - b);
async function zoomTo(p, x0, y0, across) {
  await ev(
    p,
    async ([x, y, a]) => {
      const st = document.getElementById("stage").getBoundingClientRect();
      await window.sharedcopper.collab.view.setViewport(x * 1e6, y * 1e6, (a * 1e6) / st.width);
    },
    [x0, y0, across],
  );
  await tick(p);
}
const at = (p, x, y) =>
  ev(
    p,
    (q) => {
      const v = window.sharedcopper.collab.view;
      const c = v.worldToCss(q[0] * 1e6, q[1] * 1e6);
      const r = v.canvas.getBoundingClientRect();
      return { x: r.left + c.x, y: r.top + c.y };
    },
    [x, y],
  );
async function drag(p, from, to) {
  const a = await at(p, ...from), b = await at(p, ...to);
  await p.page.mouse.move(a.x, a.y, { steps: 3 });
  await p.page.mouse.down();
  await p.page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 5 });
  await p.page.mouse.move(b.x, b.y, { steps: 5 });
  await tick(p);
  await p.page.mouse.up();
}
/** What @a act changes, on both pages. */
async function edit(p, act) {
  const s0 = await seqOf(p);
  await act();
  await p.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0, { timeout: 15000 });
  await settled([alice, bob]);
}
const undo = (p) => edit(p, () => ev(p, () => window.sharedcopper.collab.session.undo()));

const menuButton = { presets: "#layer-presets", viewports: "#viewports" };
const items = (p) => p.page.locator('[role="menu"]').last().locator('[role^="menuitem"]').evaluateAll((els) => els.map((e) => e.dataset.id));
async function openMenu(p, which) {
  await p.page.locator(menuButton[which]).click();
  await p.page.waitForSelector('[role="menu"]', { timeout: 10000 });
  return items(p);
}
/** Choose @a ids one after another (a submenu's entry, and one in it) in a menu. */
async function choose(p, which, ...ids) {
  await openMenu(p, which);
  for (const i of ids) await p.page.locator(`[role="menu"] [data-id="${i}"]`).last().click();
  await tick(p);
}
const closeMenu = (p) => p.page.keyboard.press("Escape");
const dialog = (p) => p.page.locator("#save-view");
const okButton = (p) => dialog(p).locator('button[type="submit"]');
async function saveAs(p, which, name) {
  await choose(p, which, "save");
  await dialog(p).waitFor({ state: "visible" });
  await dialog(p).locator("input").fill(name);
  const text = await okButton(p).textContent();
  await okButton(p).click();
  await dialog(p).waitFor({ state: "hidden" });
  await settled([alice, bob]);
  return text;
}
const pages = (p) => ev(p, async () => (await window.sharedcopper.collab.client.request("sharedcopper.boardsetup.v1.Get", {})).pages);
const presets = async (p) => (await pages(p))["board-layer-presets"].presets;
const viewports = async (p) => (await pages(p))["board-viewports"].viewports;

let alice, bob;
try {
  const zone = `(zone (net 3) (net_name "/C") (layer "F.Cu") (uuid "${id(500)}") (hatch edge 0.5) (connect_pads (clearance 0.2)) (min_thickness 0.2)
    (fill yes (thermal_gap 0.3) (thermal_bridge_width 0.3))
    (polygon (pts (xy 60 60) (xy 90 60) (xy 90 80) (xy 60 80)))
    (filled_polygon (layer "F.Cu") (pts (xy 60 60) (xy 90 60) (xy 90 80) (xy 60 80))))`;
  const f = new FormData();
  f.append("pcb", new Blob([board.replace(/\)\s*$/, `${zone}\n)`)]), "views.kicad_pcb");
  f.append("pro", new Blob(['{ "meta": { "filename": "views.kicad_pro", "version": 3 } }']), "views.kicad_pro");
  f.append("title", "Saved views");
  f.append("by", "Alice");
  f.set("org", TEST_ORG);
  const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const made = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(made)}`);
  [alice, bob] = await Promise.all([open("Alice", made.url), open("Bob", made.url)]);
  const A = alice.page;
  const all = await shown(alice);

  if (wanted("S1")) {
    const start = await quick(alice);
    await A.locator("#layers-front").click();
    await tick(alice);
    const front = { shown: await shown(alice), pressed: await quick(alice), flipped: await flipped(alice), active: await active(alice) };
    await A.locator("#layers-back").click();
    await tick(alice);
    const back = { shown: await shown(alice), pressed: await quick(alice), flipped: await flipped(alice), active: await active(alice) };
    await shot(alice, "back");
    await A.locator("#layers-all").click();
    await tick(alice);
    const again = { shown: await shown(alice), pressed: await quick(alice), flipped: await flipped(alice), active: await active(alice) };
    step(
      "S1 All, Front, and Back: the layers, the side, the active layer, and the pressed button",
      {
        start: same(start, ["layers-all"]),
        frontLayers: front.shown.includes("F.Cu") && front.shown.includes("Edge.Cuts") && !front.shown.some((l) => l.startsWith("B.")),
        frontPressed: same(front.pressed, ["layers-front"]) && !front.flipped && front.active === "F.Cu",
        backLayers: back.shown.includes("B.Cu") && back.shown.includes("Edge.Cuts") && !back.shown.some((l) => l.startsWith("F.")),
        backPressed: same(back.pressed, ["layers-back"]) && back.flipped && back.active === "B.Cu",
        all: same(again.shown, all) && same(again.pressed, ["layers-all"]) && !again.flipped && again.active === "B.Cu",
        bob: !(await flipped(bob)) && same(await shown(bob), all),
      },
      { start, front, back, again },
    );
  }

  if (wanted("S2")) {
    await zoomTo(alice, 10, 10, 100);
    const before = await middle(alice);
    const chip = A.locator("#view-flipped");
    const hidden = !(await chip.isVisible());
    await A.locator("#flip-view").click();
    await tick(alice);
    const on = { flipped: await flipped(alice), middle: await middle(alice), pressed: await pressed(alice, "flip-view"), chip: await chip.isVisible(), quick: await quick(alice) };
    const left = await at(alice, 20, 20), right = await at(alice, 60, 20);
    await chip.click();
    await tick(alice);
    step(
      "S2 Flip View turns the board over about the middle of the view, and the status bar turns it back",
      {
        hidden,
        on: on.flipped && on.chip && same(on.pressed, ["flip-view"]) && same(on.quick, []),
        middle: same(on.middle, before),
        mirrored: left.x > right.x,
        off: !(await flipped(alice)) && !(await chip.isVisible()) && same(await quick(alice), ["layers-all"]),
      },
      { before, on, left, right },
    );
  }

  if (wanted("S3")) {
    await A.locator("#flip-view").click();
    await tick(alice);
    await zoomTo(alice, 0, 0, 100);
    const q = await at(alice, 25, 60);
    await A.mouse.click(q.x, q.y);
    await tick(alice);
    const clicked = await selectedNumbers(alice);

    await select(alice, 100);
    await edit(alice, () => drag(alice, [20, 20.7], [25, 25.7]));
    const dragged = await place(bob, 100);
    await undo(alice);

    // (what turns counterclockwise as seen turns clockwise on the board)
    await select(alice, 100);
    await edit(alice, () => A.keyboard.press("r"));
    const ccw = (await info(bob, 100)).orientation;
    await undo(alice);
    await select(alice, 100);
    await edit(alice, () => A.keyboard.press("Shift+R"));
    const cw = (await info(bob, 100)).orientation;
    await undo(alice);

    await select(alice, 100, 110);
    const r2 = await at(alice, 40, 20);
    await A.mouse.click(r2.x, r2.y, { button: "right" });
    await A.waitForSelector('[role="menu"]');
    await A.locator('[role="menu"] [data-id="align-menu"]').click();
    await edit(alice, () => A.locator('[role="menu"] [data-id="align-left"]').click());
    const aligned = [(await place(bob, 100))[0], (await place(bob, 110))[0]];
    await undo(alice);

    // (a box drawn to the right, as seen, takes what is inside: R1 and what is on it, not the track that sticks out)
    await A.keyboard.press("Escape");
    await A.keyboard.press("Escape");
    await drag(alice, [27, 13], [12, 27]);
    await tick(alice);
    const inside = await selectedNumbers(alice);
    await A.keyboard.press("Escape");
    await drag(alice, [12, 13], [27, 27]);
    await tick(alice);
    const touching = await selectedNumbers(alice);
    await A.keyboard.press("Escape");
    await A.locator("#flip-view").click();
    await tick(alice);
    step(
      "S3 in a flipped view: a click, a drag, R and Shift+R, Align to Left, and boxes go by what is seen",
      {
        clicked: same(clicked, [210]),
        dragged: Math.abs(dragged[0] - 25) < 0.6 && Math.abs(dragged[1] - 25) < 0.6,
        rotated: Math.abs(((ccw % 360) + 360) % 360 - 270) < 0.01 && Math.abs(((cw % 360) + 360) % 360 - 90) < 0.01,
        // (their left, as seen, is the larger x)
        aligned: aligned[0] === aligned[1] && aligned[0] > 39,
        inside: same(inside, [100]),
        touching: touching.includes(100) && touching.includes(200),
      },
      { clicked, dragged, ccw, cw, aligned, inside, touching },
    );
  }

  if (wanted("S4")) {
    await A.locator("#layers-front").click();
    await tick(alice);
    const offered = await openMenu(alice, "presets");
    await shot(alice, "presets-menu");
    const checked = await A.locator('[role="menu"] [aria-current="true"]').evaluateAll((els) => els.map((e) => e.dataset.id));
    await closeMenu(alice);
    await choose(alice, "presets", "save");
    await dialog(alice).waitFor({ state: "visible" });
    const emptyOff = await okButton(alice).isDisabled();
    await dialog(alice).locator("input").fill("Front Layers");
    const refused = (await okButton(alice).isDisabled()) && /built-in/.test(await dialog(alice).locator(".dlg-error").textContent());
    await shot(alice, "save-preset");
    await A.keyboard.press("Escape");
    await dialog(alice).waitFor({ state: "hidden" });

    const s0 = await seqOf(alice);
    const save = await saveAs(alice, "presets", "Front/only");
    const one = (await editsSince(bob, s0)) === 1;
    const said = await status(alice);
    const first = await presets(bob);
    const bobs = await openMenu(bob, "presets");
    await closeMenu(bob);
    await A.locator("#layers-back").click();
    await tick(alice);
    const replace = await saveAs(alice, "presets", "Front/only");
    const warned = await dialog(alice).locator(".dlg-note").textContent();
    const second = await presets(bob);
    await undo(alice);
    const undone = await presets(bob);
    await edit(alice, () => choose(alice, "presets", "delete", "delete:Front/only"));
    const gone = await presets(bob);
    await undo(alice);
    const back = await presets(bob);
    await A.locator("#layers-all").click();
    await tick(alice);
    step(
      "S4 Save Preset…: checked names, one edit, shared, replaced, undone, and deleted",
      {
        offered: offered.includes("show:All Layers") && offered.includes("show:Back Assembly View") && !offered.includes("show:Inner Copper Layers") && offered.includes("save") && !offered.includes("delete"),
        checked: same(checked, ["show:Front Layers"]),
        emptyOff,
        refused,
        saved: save === "Save" && one && /Saved the preset/.test(said),
        shared: Object.keys(first).length === 1 && first["Front/only"].flip === false && bobs.includes("show:Front/only"),
        warned: /Replaces the project's preset “Front\/only”/.test(warned),
        replaced: replace === "Replace" && second["Front/only"].flip === true,
        undone: same(undone, first),
        deleted: same(gone, {}),
        broughtBack: same(back, first),
      },
      { offered, checked, save, said, bobs, replace, gone },
    );
  }

  if (wanted("S5")) {
    // Bob hides tracks, sees only the back, and saves that; Alice uses it
    await bob.page.locator("#layers-back").click();
    const tracks = await ev(bob, () => window.sharedcopper.collab.view.layers.find((l) => l.object === "tracks").id);
    await bob.page.locator(`#layers input[data-layer="${tracks}"], input[data-layer="${tracks}"]`).first().click();
    await tick(bob);
    await saveAs(bob, "presets", "Bottom without tracks");
    await choose(alice, "presets", "show:Bottom without tracks");
    const on = { shown: await shown(alice), tracks: await objectShown(alice, "tracks"), flipped: await flipped(alice), active: await active(alice) };
    await openMenu(alice, "presets");
    const checked = await A.locator('[role="menu"] [aria-current="true"]').evaluateAll((els) => els.map((e) => e.dataset.id));
    await shot(alice, "presets-own");
    await closeMenu(alice);
    await choose(alice, "presets", "show:All Copper Layers");
    const after = { shown: await shown(alice), tracks: await objectShown(alice, "tracks"), flipped: await flipped(alice) };
    await A.locator("#layers-all").click();
    await bob.page.locator("#layers-all").click();
    await bob.page.locator(`input[data-layer="${tracks}"]`).first().click();
    await tick(alice);
    step(
      "S5 a project's preset shows its layers, objects, and side; a built-in one brings the objects back",
      {
        applied: on.shown.includes("B.Cu") && !on.shown.includes("F.Cu") && on.tracks === false && on.flipped && on.active === "B.Cu",
        checked: same(checked, ["show:Bottom without tracks"]),
        copper: same([...after.shown].sort(), ["B.Cu", "Edge.Cuts", "F.Cu"]) && !after.flipped,
        objects: after.tracks === true,
      },
      { on, checked, after },
    );
  }

  if (wanted("S6")) {
    await zoomTo(alice, 90, 10, 60);
    const saved = await middle(alice);
    await saveAs(alice, "viewports", "Graphics");
    const v = (await viewports(bob)).Graphics;
    await zoomTo(alice, 0, 0, 200);
    await choose(alice, "viewports", "show:Graphics");
    const back = await middle(alice);
    await zoomTo(bob, 0, 0, 200);
    await bob.page.locator("#flip-view").click();
    await choose(bob, "viewports", "show:Graphics");
    const bobs = await middle(bob);
    const width = await ev(bob, () => document.getElementById("stage").getBoundingClientRect().width / window.sharedcopper.collab.view.cssPerNm() / 1e6);
    await openMenu(bob, "viewports");
    await shot(bob, "viewports-menu");
    await closeMenu(bob);
    await saveAs(bob, "viewports", "From the back");
    const flippedOne = (await viewports(alice))["From the back"];
    await bob.page.locator("#flip-view").click();
    await edit(alice, () => choose(alice, "viewports", "delete", "delete:From the back"));
    step(
      "S6 a viewport is saved, shared, and gone to, from a flipped view too",
      {
        saved: !!v && Math.abs(v.w - 60e6) < 1e4,
        back: same(back, saved),
        bob: same(bobs, saved) && Math.abs(width - 60) < 0.01,
        flipped: Math.abs(flippedOne.x + flippedOne.w / 2 - (v.x + v.w / 2)) < 1e5,
        deleted: same(Object.keys(await viewports(bob)), ["Graphics"]),
      },
      { saved, v, back, bobs, width, flippedOne },
    );
  }

  if (wanted("S7")) {
    await A.keyboard.press("Escape");
    await zoomTo(alice, 15, 15, 50);
    await zoomTo(bob, 15, 15, 50);
    const filled = await drawn(alice), bobsBefore = await drawn(bob);
    await A.keyboard.press("k");
    const said = await A.locator(".key-change").textContent().catch(() => "");
    const tracks = await drawn(alice);
    await A.keyboard.press("k");
    const again = await drawn(alice);
    const chips = A.locator(".outline-chips .chip");
    await openDisplay(alice);
    const looks = {};
    for (const name of ["Vias", "Pads", "Text"]) {
      const chip = chips.filter({ hasText: name });
      await chip.click();
      looks[name] = await drawn(alice);
      if (name === "Text") await shot(alice, "text-outlines");
      await chip.click();
    }
    // (Closer: a track has its net's name once it's wide enough on the screen)
    await zoomTo(alice, 17, 16, 14);
    const labelled = await drawn(alice);
    await shot(alice, "labels");
    const unlabelled = {};
    for (const name of ["Pad numbers", "Nets on pads", "Nets on tracks"]) {
      const chip = A.locator(".label-chips .chip", { hasText: name });
      await chip.click();
      unlabelled[name] = await drawn(alice);
      await chip.click();
    }
    const relabelled = await drawn(alice);
    await zoomTo(alice, 55, 50, 50);
    const zoneFilled = await drawn(alice);
    await A.getByRole("radiogroup", { name: "Zones" }).getByText("Outlines", { exact: true }).click();
    const zoneOutline = await drawn(alice);
    await shot(alice, "zone-outlines");
    await A.getByRole("radiogroup", { name: "Zones" }).getByText("Filled", { exact: true }).click();
    const zoneAgain = await drawn(alice);
    step(
      "S7 K, Draw as outlines, Labels on copper, and Zones: Outlines change what is drawn, for one person only",
      {
        tracks: tracks !== filled && again === filled,
        said: said === "Draw as outlines: Tracks on", // (the Display panel is collapsed)
        chips: new Set([filled, ...Object.values(looks)]).size === 4,
        labels: relabelled === labelled && new Set([labelled, ...Object.values(unlabelled)]).size === 4,
        zones: zoneOutline !== zoneFilled && zoneAgain === zoneFilled,
        bob: (await drawn(bob)) === bobsBefore,
      },
      { filled, tracks, again, said, looks, labelled, unlabelled, relabelled, zoneFilled, zoneOutline, zoneAgain },
    );
  }

  if (wanted("S8")) {
    await A.locator("#layers-back").click();
    await openDisplay(alice);
    await A.locator(".outline-chips .chip", { hasText: "Pads" }).click();
    await A.locator(".label-chips .chip", { hasText: "Nets on pads" }).click();
    await A.waitForTimeout(1500);
    const before = { shown: await shown(alice), flipped: await flipped(alice), quick: await quick(alice) };
    await A.close();
    alice = await open("Alice", made.url, alice.ctx);
    const after = { shown: await shown(alice), flipped: await flipped(alice), quick: await quick(alice) };
    const pads = await alice.page.locator(".outline-chips .chip", { hasText: "Pads" }).getAttribute("aria-pressed");
    const labels = await alice.page.locator(".label-chips .chip").evaluateAll((l) => l.map((e) => e.getAttribute("aria-pressed")).join());
    const chip = await alice.page.locator("#view-flipped").isVisible();
    await shot(alice, "reloaded");
    step("S8 a reload keeps the side, the layers, the outlines, and the labels", { same: same(before, after), flipped: after.flipped && chip, pads: pads === "true", labels: labels === "true,false,true" }, { before, after, pads, labels });
  }

  if (wanted("S9")) {
    const vera = testAccount(join(out, "data"), { login: "vera", name: "Vera", role: "viewer" });
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
    await ctx.addCookies(vera.cookie.split(/;\s*/).map((c) => ({ name: c.slice(0, c.indexOf("=")), value: c.slice(c.indexOf("=") + 1), url: base })));
    const w = await open("Vera", made.url, ctx);
    const presetList = await openMenu(w, "presets");
    await closeMenu(w);
    const viewportList = await openMenu(w, "viewports");
    await shot(w, "viewer");
    await closeMenu(w);
    await w.page.locator("#layers-back").click();
    await tick(w);
    const changes = (list) => list.some((i) => /^(save|delete)/.test(i));
    step(
      "S9 a viewer has the presets, viewports, and Flip View, and nothing to save or delete",
      { presets: presetList.includes("show:Front Layers") && !changes(presetList), viewports: viewportList.length > 0 && !changes(viewportList), flips: await flipped(w) },
      { presetList, viewportList },
    );
  }
} catch (e) {
  step("exception", { none: false }, { error: String(e?.stack || e) });
  let i = 0;
  for (const p of live) await p.screenshot({ path: join(out, `exception-${i++}.png`) }).catch(() => {});
}

if (logs.length) step("no page errors", { none: false }, { logs: logs.slice(0, 20) });
result.serverLog = serverLog.join("").split("\n").slice(-80);
await writeFile(join(out, `results-${renderer}.json`), JSON.stringify(result, null, 2));
await browser.close();
server.kill("SIGTERM");
const failed = result.steps.filter((s) => !s.ok);
console.error(`${result.steps.length - failed.length}/${result.steps.length} steps passed (${renderer})`);
process.exit(failed.length ? 1 : 0);
