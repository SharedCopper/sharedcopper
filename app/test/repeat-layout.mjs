// SPDX-License-Identifier: AGPL-3.0-or-later
// Repeat Layout and linked layouts, end to end (app/src/collab/repeat-layout.ts, look-around.ts, and the session's
// preview()), with two people on KiCad's multichannel mixer: four channels of 26 footprints, the last one routed.
//
//   L1  the menu selects the whole repeating circuit from one footprint; the dialog lists the other channels, by sheet
//   L2  the board shows the preview for this page alone; Cancel takes it away, and nothing was sent
//   L3  a channel turned off stays as it was; Repeat Layout is one edit, one undo, and the same for everyone
//   L4  what someone else changes meanwhile comes once the dialog closes, with Cancel and with Repeat Layout
//   L5  beside the dialog the board pans and zooms; a circuit pointed at is ringed, and its button shows it
//   L6  linked layouts: a change to one is copied to the others; one taken out no longer changes
//   L7  from a placement rule area; with nothing selected it says what to select
//   L8  a phone: everything in view
//
//   node repeat-layout.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --demos <kicad demos>
//                          --out <dir> [--renderer cairo|webgpu] [--only L1,L2]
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
const renderer = opt("renderer", "cairo");
const only = opt("only", "");
const port = Number(opt("port", "8809"));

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

async function open(name, path) {
  const ctx = await browser.newContext(signedIn({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 }, name));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  await page.goto(`${base}${path}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.repeatLayout, null, { timeout: 180000 });
  await page.waitForTimeout(500);
  live.add(page);
  return page;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const request = (p, method, params) => p.evaluate(([m, q]) => window.sharedcopper.collab.client.request(m, q), [method, params]);
const seqOf = (p) => p.evaluate(() => window.sharedcopper.collab.session.serverSeq);
const status = (p) => p.locator("#status").textContent();
const shot = (p, name) => p.screenshot({ path: join(out, `${name}.png`) });
const file = (p) => p.evaluate(async () => new TextDecoder().decode((await window.sharedcopper.collab.client.request("sharedcopper.board.v1.Save", {})).data));
async function settled(pages) {
  await Promise.all(pages.map((p) => p.evaluate(() => window.sharedcopper.collab.session.settled(20000))));
  for (const end = Date.now() + 20000; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
    const seqs = await Promise.all(pages.map(seqOf));
    if (seqs.every((s) => s === seqs[0])) return;
  }
}
async function select(p, kiids) {
  await p.evaluate((k) => window.sharedcopper.collab.select(k), kiids);
  await p.evaluate(() => window.sharedcopper.collab.tool.settledSelection());
}
/** Where footprints are: x, y, and orientation. */
const places = (p, kiids) =>
  p.evaluate(
    (ids) =>
      Promise.all(ids.map((kiid) => window.sharedcopper.collab.client.request("sharedcopper.edit.v1.ItemInfo", { kiid }).then(({ info }) => [info.x, info.y, info.orientation]))),
    kiids,
  );
/** What @a act changes, on both pages. */
async function edit(p, act) {
  const s0 = await seqOf(p);
  await act();
  await p.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0, { timeout: 30000 });
  await settled([alice, bob]);
}
const history = (p, what) => edit(p, () => p.evaluate((w) => window.sharedcopper.collab.session[w](), what));

const demo = join(opt("demos"), "multichannel/multichannel_mixer");
const pcb = await readFile(`${demo}-unrouted.kicad_pcb`, "utf8");
/** Each channel's footprints, in the order of the symbols that they share: [KIID…] by sheet. */
const channels = {};
for (const block of pcb.split(/\r?\n\t\(footprint /).slice(1)) {
  const at = (re) => re.exec(block)?.[1];
  const sheet = at(/\n\t\t\(sheetname "([^"]*)"\)/);
  if (/^\/CH\d\/$/.test(sheet)) (channels[sheet] ??= []).push({ kiid: at(/\n\t\t\(uuid "([^"]+)"\)/), own: at(/\n\t\t\(path "[^"]*\/([^"/]+)"\)/) });
}
for (const [sheet, parts] of Object.entries(channels)) channels[sheet] = parts.sort((a, b) => (a.own < b.own ? -1 : 1)).map((p) => p.kiid);
const [CH1, CH2, CH3, CH4] = [1, 2, 3, 4].map((n) => channels[`/CH${n}/`]);

let alice, bob;
try {
  const form = new FormData();
  form.append("pcb", new Blob([pcb]), "mixer.kicad_pcb");
  form.append("pro", new Blob([await readFile(`${demo}.kicad_pro`)]), "mixer.kicad_pro");
  form.append("title", "Mixer");
  form.append("by", "Alice");
  form.set("org", TEST_ORG);
  const up = await fetch(`${base}/api/boards`, { method: "POST", body: form });
  const board = await up.json();
  if (!up.ok) throw new Error(`upload failed: ${JSON.stringify(board)}`);
  [alice, bob] = await Promise.all([open("Alice", board.url), open("Bob", board.url)]);
  let start = await file(alice);

  const d = alice.locator("#repeat-layout");
  const button = (name) => d.getByRole("button", { name, exact: true });
  const toggle = (name) => d.getByRole("switch", { name, exact: true });
  const idle = () => alice.evaluate(() => window.sharedcopper.collab.repeatLayout.dialog.idle());
  const result = () =>
    alice.evaluate(() => {
      const r = window.sharedcopper.collab.repeatLayout.dialog.result;
      return { from: r.from, name: r.name, link: r.link, parts: r.parts.length, ops: r.ops.length, channels: r.channels.map((c) => ({ name: c.name, on: c.on, linked: c.linked, parts: c.parts.length })) };
    });
  const rows = () => d.locator("[data-channel] .switch").evaluateAll((els) => els.map((e) => [e.textContent, e.getAttribute("aria-checked")]));
  const show = async (kiids) => {
    if (kiids) await select(alice, kiids);
    await alice.evaluate(() => void window.sharedcopper.collab.repeatLayout.run("repeat:layout"));
    await d.waitFor({ state: "visible", timeout: 60000 });
  };
  const cancel = async () => {
    await button("Cancel").click();
    await d.waitFor({ state: "hidden" });
    await settled([alice, bob]);
  };
  const apply = () =>
    edit(alice, async () => {
      await button("Repeat Layout").click();
      await d.waitFor({ state: "hidden" });
    });
  /** Right-click the middle of @a kiid, and then the entries one after another. */
  const menu = async (kiid, ...ids) => {
    const q = await alice.evaluate(async (k) => {
      const { client, view } = window.sharedcopper.collab;
      const { info } = await client.request("sharedcopper.edit.v1.ItemInfo", { kiid: k });
      const st = document.getElementById("stage").getBoundingClientRect();
      const nm = 60e6 / st.width;
      await view.setViewport(info.x - (st.width / 2) * nm, info.y - (st.height / 2) * nm, nm);
      const c = view.worldToCss(info.x, info.y);
      const r = view.canvas.getBoundingClientRect();
      return { x: r.left + c.x, y: r.top + c.y };
    }, kiid);
    await alice.waitForTimeout(200);
    await alice.mouse.click(q.x, q.y, { button: "right" });
    await alice.waitForSelector('[role="menu"]', { timeout: 10000 });
    const entries = await alice.locator('[role="menu"] [data-id]').evaluateAll((els) => els.map((e) => e.dataset.id));
    for (const id of ids) await alice.locator(`[role="menu"] [data-id="${id}"]`).first().click();
    return entries;
  };
  /** Every footprint of @a copy lies to its @a copy anchor as its counterpart in @a from does (positions as places() has them). */
  const follows = (from, copy) => {
    const offset = ([ax, ay, ao], [x, y, o]) => {
      const turn = (-ao * Math.PI) / 180;
      const [dx, dy] = [x - ax, y - ay];
      // (seen from the first footprint, turned as it is; y goes down)
      return [dx * Math.cos(turn) - dy * -Math.sin(turn), dx * -Math.sin(turn) + dy * Math.cos(turn), (((o - ao) % 360) + 360) % 360];
    };
    return from.every((at, i) => {
      const [a, b] = [offset(from[0], at), offset(copy[0], copy[i])];
      return Math.hypot(a[0] - b[0], a[1] - b[1]) < 1000 && Math.abs(a[2] - b[2]) < 0.01;
    });
  };

  if (wanted("L1")) {
    await select(alice, [CH1[0]]);
    await menu(CH1[0], "cmd:select-menu", "repeat:largest");
    await alice.waitForFunction(() => window.sharedcopper.collab.tool.selection.length > 1, null, { timeout: 60000 });
    const grown = await alice.evaluate(() => [...window.sharedcopper.collab.tool.selection]);
    const said = await status(alice);
    const entries = await menu(CH1[0], "repeat:layout");
    await d.waitFor({ state: "visible", timeout: 60000 });
    const [r, listed, text] = [await result(), await rows(), await d.innerText()];
    await shot(alice, "dialog");
    await cancel();
    step(
      "L1 the menu selects the whole circuit from one footprint; the dialog lists the other channels, by sheet",
      {
        grown: same([...grown].sort(), [...CH1].sort()),
        said: said === "Selected 26 footprints",
        entry: entries.includes("repeat:layout") && !entries.includes("repeat:update"),
        channels: same(listed.map(([n]) => n).sort(), ["/CH2/", "/CH3/", "/CH4/"]) && listed.every(([, on]) => on === "true"),
        source: text.includes("Copies the layout of /CH1/ (26 footprints)"),
        info: text.includes("The board shows a preview of 3 copies."),
      },
      { said, listed, r, text },
    );
  }

  if (wanted("L2")) {
    const s0 = await seqOf(alice);
    const before = await places(alice, CH2);
    await show(CH1);
    const [from, here, there] = [await places(alice, CH1), await places(alice, CH2), await places(bob, CH2)];
    const alone = (await file(bob)) === start && (await seqOf(bob)) === s0;
    await alice.keyboard.press("Escape");
    await d.waitFor({ state: "hidden" });
    await settled([alice, bob]);
    step(
      "L2 the board shows the preview for this page alone; Cancel takes it away, and nothing was sent",
      { shown: !same(before, here) && follows(from, here), alone, there: same(before, there), back: (await file(alice)) === start, seq: (await seqOf(alice)) === s0 },
      { before: before.slice(0, 3), here: here.slice(0, 3), from: from.slice(0, 3) },
    );
  }

  if (wanted("L3")) {
    const s0 = await seqOf(alice);
    const before = await places(alice, CH3);
    await show(CH4);
    await toggle("/CH3/").click();
    await toggle("Tracks and vias").click();
    const needs = await toggle("Only tracks connected to the footprints").isDisabled();
    await idle();
    const without = (await file(alice)).split("\n\t(segment\n").length;
    const off = await places(alice, CH3);
    await toggle("Tracks and vias").click();
    await idle();
    const routed = (await file(alice)).split("\n\t(segment\n").length;
    const info = await d.locator(".is-info").innerText();
    await shot(alice, "preview");
    await apply();
    const [a, b] = [await file(alice), await file(bob)];
    const [from, one, two, three] = [await places(bob, CH4), await places(bob, CH1), await places(bob, CH2), await places(bob, CH3)];
    const said = await status(alice);
    const oneEdit = (await editsSince(alice, s0)) === 1;
    await history(alice, "undo");
    const undone = [await file(alice), await file(bob)];
    await history(alice, "redo");
    const redone = [await file(alice), await file(bob)];
    await history(alice, "undo");
    step(
      "L3 a channel turned off stays as it was; Repeat Layout is one edit, one undo, and the same for everyone",
      {
        off: same(before, off) && same(before, three),
        needs,
        tracks: routed > without && without === start.split("\n\t(segment\n").length,
        info: info === "The board shows a preview of 2 copies.",
        copied: follows(from, one) && follows(from, two),
        oneEdit,
        everyone: a === b && a !== start,
        said: said === "Repeated the layout on 2 circuits",
        undone: undone.every((x) => x === start),
        redone: redone.every((x) => x === a),
      },
      { needs, info, said, segments: [without, routed], from: from.slice(0, 3), two: two.slice(0, 3) },
    );
  }

  if (wanted("L4")) {
    const move = (kiid, dx) => bob.evaluate(([k, x]) => window.sharedcopper.collab.session.edit(() => window.sharedcopper.collab.client.request("sharedcopper.edit.v1.MoveExact", { kiids: [k], dx: x, dy: 0 })), [kiid, dx]);
    const s0 = await seqOf(alice);
    const was = await places(alice, [CH1[3], CH2[3]]);
    await show(CH1);
    const moved = await move(CH2[3], 1e6);
    await bob.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0, { timeout: 15000 });
    await alice.waitForTimeout(500);
    const waits = (await seqOf(alice)) === s0;
    await cancel();
    const canceled = [await file(alice), await file(bob)];
    const came = await places(alice, [CH2[3]]);
    await show(CH1);
    const s1 = await seqOf(bob);
    await move(CH2[3], 1e6);
    await bob.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s1, { timeout: 15000 });
    await apply();
    await settled([alice, bob]);
    const kept = [await file(alice), await file(bob)];
    // (Her undo already takes the part back to where it was before his last move)
    await history(alice, "undo");
    for (let i = 0; i < 2; i++) await bob.evaluate(() => window.sharedcopper.collab.session.undo());
    await settled([alice, bob]);
    step(
      "L4 what someone else changes meanwhile comes once the dialog closes, with Cancel and with Repeat Layout",
      { moved: moved.ok, waits, came: came[0][0] === was[1][0] + 1e6, canceled: canceled[0] === canceled[1], kept: kept[0] === kept[1] && kept[0] !== canceled[0] },
      { was, came, waits },
    );
  }

  // (After L4 the zones are filled again: two people edited in between)
  start = await file(alice);

  if (wanted("L5")) {
    await show(CH1);
    const view = () =>
      alice.evaluate(() => {
        const v = window.sharedcopper.collab.view;
        return { at: v.worldToCss(0, 0), scale: v.cssPerNm() };
      });
    const v0 = await view();
    await alice.mouse.move(500, 400);
    await alice.mouse.wheel(0, -300);
    await alice.waitForTimeout(200);
    const v1 = await view();
    await alice.mouse.down();
    await alice.mouse.move(560, 430, { steps: 4 });
    await alice.mouse.up();
    await alice.waitForTimeout(200);
    const v2 = await view();
    const ringOf = () => alice.evaluate(() => window.sharedcopper.collab.overlay.ring);
    await toggle("/CH4/").hover();
    await alice.waitForFunction(() => window.sharedcopper.collab.overlay.ring, null, { timeout: 5000 });
    const ring = await ringOf();
    const box = await alice.evaluate((k) => window.sharedcopper.collab.tool.boxOf(k), CH4);
    await button("Show /CH4/ on the board").click();
    await alice.waitForTimeout(400);
    const middle = await alice.evaluate(([x, y, w, h]) => {
      const c = window.sharedcopper.collab.view.worldToCss(x + w / 2, y + h / 2);
      const st = document.getElementById("stage").getBoundingClientRect();
      return [Math.abs(c.x - st.width / 2), Math.abs(c.y - st.height / 2)];
    }, box);
    await shot(alice, "ring");
    await alice.mouse.move(500, 400);
    await alice.waitForTimeout(200);
    const open = await d.isVisible();
    await cancel();
    step(
      "L5 beside the dialog the board pans and zooms; a circuit pointed at is ringed, and its button shows it",
      {
        zoomed: v1.scale > v0.scale * 1.2,
        panned: Math.abs(v2.at.x - v1.at.x - 60) < 1.5 && Math.abs(v2.at.y - v1.at.y - 30) < 1.5 && v2.scale === v1.scale,
        ring: same(ring, box),
        shown: middle.every((x) => x < 3),
        open,
        gone: (await ringOf()) === null,
        nothing: (await file(alice)) === start,
      },
      { v0, v1, v2, ring, box, middle },
    );
  }

  if (wanted("L6")) {
    await show(CH1);
    await toggle("Keep layouts linked to update together").click();
    await idle();
    await apply();
    const linked = await file(alice);
    // One of the first channel's footprints moves; the others follow
    await edit(alice, () => alice.evaluate((k) => window.sharedcopper.collab.session.edit(() => window.sharedcopper.collab.client.request("sharedcopper.edit.v1.MoveExact", { kiids: [k], dx: 2e6, dy: 0 })), CH1[5]));
    await select(alice, [CH1[5]]);
    let entries;
    await edit(alice, async () => (entries = await menu(CH1[5], "repeat:update")));
    await alice.waitForFunction(() => /linked layout/.test(document.getElementById("status").textContent), null, { timeout: 15000 });
    const said = await status(alice);
    const [from, ...copies] = await Promise.all([CH1, CH2, CH3, CH4].map((c) => places(bob, c)));
    // One taken out stays as it is
    await select(alice, [CH2[5]]);
    await edit(alice, () => menu(CH2[5], "repeat:unlink"));
    await edit(alice, () => alice.evaluate((k) => window.sharedcopper.collab.session.edit(() => window.sharedcopper.collab.client.request("sharedcopper.edit.v1.MoveExact", { kiids: [k], dx: 0, dy: 1e6 })), CH1[5]));
    await select(alice, [CH1[5]]);
    await edit(alice, () => menu(CH1[5], "repeat:update"));
    const [two, three] = [await places(bob, CH2), await places(bob, CH3)];
    const after = await places(bob, CH1);
    const equal = (await file(alice)) === (await file(bob));
    for (let i = 0; i < 6; i++) await history(alice, "undo");
    step(
      "L6 linked layouts: a change to one is copied to the others; one taken out no longer changes",
      {
        entries: entries.includes("repeat:update") && entries.includes("repeat:unlink"),
        said: said === "Updated 3 linked layouts",
        follow: copies.every((c) => follows(from, c)),
        out: same(two, copies[0]) && !follows(after, two),
        still: follows(after, three),
        equal,
        linked: linked !== start,
        back: (await file(alice)) === start,
      },
      { entries, said },
    );
  }

  if (wanted("L7")) {
    await select(alice, []);
    await alice.evaluate(() => window.sharedcopper.collab.repeatLayout.run("repeat:layout"));
    const none = await status(alice);
    const areas = [];
    for (const { kiid } of (await request(alice, "sharedcopper.zone.v1.List", {})).zones ?? []) if ((await request(alice, "sharedcopper.edit.v1.LinkedLayouts", { kiids: [kiid] })).areas) areas.push(kiid);
    await show([areas[0]]);
    const r = await result();
    const loose = await toggle("Include circuits missing a footprint").count();
    await cancel();
    step(
      "L7 from a placement rule area; with nothing selected it says what to select",
      { none: /^Select the footprints of a circuit first/.test(none), areas: areas.length === 4, from: r.from === "area" && r.channels.length === 3 && r.parts === 26, loose: !loose, nothing: (await file(alice)) === start },
      { none, areas, r },
    );
  }

  if (wanted("L8")) {
    await alice.setViewportSize({ width: 390, height: 844 });
    await show(CH1);
    await alice.waitForTimeout(300);
    await shot(alice, "phone");
    const lost = await alice.evaluate(() => {
      const dlg = document.querySelector("#repeat-layout");
      const box = dlg.getBoundingClientRect();
      const shown = (sel) => {
        const r = dlg.querySelector(sel).getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && r.top >= box.top && r.bottom <= innerHeight;
      };
      const wide = [...dlg.querySelectorAll("button, input")].filter((e) => e.checkVisibility() && (e.getBoundingClientRect().left < 0 || e.getBoundingClientRect().right > innerWidth)).map((e) => e.textContent);
      return { wide, footer: shown('button[type="submit"]'), board: box.top > innerHeight * 0.35 };
    });
    await cancel();
    step("L8 a phone: everything in view", { wide: !lost.wide.length, footer: lost.footer, board: lost.board }, { lost });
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
