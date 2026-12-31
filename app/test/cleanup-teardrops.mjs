// SPDX-License-Identifier: AGPL-3.0-or-later
// M11 a2 end to end: Cleanup Tracks & Vias (app/src/collab/cleanup-dialog.ts) and Edit Teardrops
// (app/src/collab/teardrops-dialog.ts), both on KiCad's code in the core (core-harness/src/cleanup_edit.h), with the
// document server (data dir) and headless Chromium pages (Alice, Bob) on KiCad's complex_hierarchy board alone.
//   C1  a stray copy of a track (pasted off the copper): Build Changes lists it (as the core's dry run), choosing it
//       selects it, a changed option clears the list; Update PCB removes it for Bob, one group, and Bob's dry run
//       finds nothing more; Alice's undo puts it back
//   C2  Refill zones after cleanup: the stray track goes, then every zone refills
//   D1  Edit Teardrops (⋯ menu): PTH, SMD and vias, Add with default values: teardrops for Bob, one group
//   D2  Existing teardrops only (the actions say Set), specified values: best length 70 %, curved edges on; a
//       negative maximum length refused in the dialog; every teardrop set for Bob, one group
//   D3  Track to track: specified values and the filters off; applied, it is the board's setting (Bob's core, the
//       dialog again); Edit default values in Board Setup opens Board Setup's Teardrops page
//   D4  Remove all teardrops: none left for Bob, one group; Alice's undo puts them back
//   B1  Remove Unused Pads: the dialog says how many change, one group; then Restore All Pads has that many
//   M1  Embed 3D Models: the files of a (made up) library go into the board once each, the one it lacks is named
//   B2  Swap Layers: choosing B.Cu for F.Cu sets the other one too; the tracks trade layers for Bob, one group
//   B3  Global Deletions: nothing chosen, nothing to delete; Tracks: the button says how many, and Bob has none
//       (Alice's undo gives the board back after each)
//   P1  phone width (390 px): the dialogs fit
//
//   node cleanup-teardrops.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                      --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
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
const port = Number(opt("port", "8796"));
const serverPath = opt("server");
const BOARD = "complex_hierarchy";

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
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.teardrops, null, { timeout: 180000 });
  await page.waitForTimeout(300);
  live.add(page);
  page.on("close", () => live.delete(page));
  return { ctx, page, name };
}

const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const seqOf = (p) => ev(p, () => window.sharedcopper.collab.session.serverSeq);
/** The edits after @a seq (without the fills that the server did after them). */
const editsSince = (p, seq) =>
  ev(
    p,
    async (seq) => {
      const { versions } = await (await fetch(`/api/boards/${window.sharedcopper.collab.session.doc}/history`)).json();
      return versions.filter((v) => v.seq > seq && !v.follows).length;
    },
    seq,
  );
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
/** The board as @a p's core saves it. */
const saved = async (p) =>
  new TextDecoder().decode(
    new Uint8Array(await ev(p, () => window.sharedcopper.collab.client.request("sharedcopper.board.v1.Save", {}).then((r) => Array.from(new Uint8Array(r.data))))),
  );
/** Each track segment's width (mm) by its uuid, as @a p's core saves the board. */
const segments = async (p) => {
  const m = new Map();
  for (const s of (await saved(p)).split("(segment").slice(1)) {
    const w = /\(width ([\d.]+)\)/.exec(s);
    const u = /\(uuid "([^"]+)"\)/.exec(s);
    if (w && u) m.set(u[1], Number(w[1]));
  }
  return m;
};

/** The teardrops on @a p's board (KiCad's teardrop zones, `(attr (teardrop (type …)))` over several lines as KiCad
 *  writes them), and how many pads and vias carry @a params. */
const teardropsOf = async (p, params) => {
  const text = await saved(p);
  return { zones: (text.match(/\(attr\s+\(teardrop\s+\(type\s/g) ?? []).length, params: params ? text.split(params).length - 1 : 0 };
};
/** A dangling copy of one of @a p's tracks, 5 mm from the page's origin (off the board's copper): the debris. */
const debris = async (p, track) => {
  const s0 = await seqOf(p);
  const r = await ev(
    p,
    async (k) => {
      const c = window.sharedcopper.collab;
      const copy = await c.client.request("sharedcopper.edit.v1.Copy", { kiids: [k] });
      let kiids = [];
      const e = await c.session.edit(async () => {
        const pasted = await c.client.request("sharedcopper.edit.v1.Paste", { text: copy.text, x: 5e6, y: 5e6 });
        kiids = pasted.kiids ?? [];
        return pasted;
      });
      return { ok: e.ok, error: e.error, kiids };
    },
    track,
  );
  if (!r.ok || r.kiids.length !== 1) throw new Error(`paste failed: ${JSON.stringify(r)}`);
  await nextSeq(p, s0);
  return r.kiids[0];
};
const dryRun = (p, options) =>
  ev(p, (o) => window.sharedcopper.collab.client.request("sharedcopper.edit.v1.CleanupTracksAndVias", { dryRun: true, options: o, filter: {} }), options);
const ALL = { shortCircuits: true, redundantVias: true, danglingVias: true, mergeSegments: true, unconnected: true, tracksInPads: false };
const openMenu = async (p, label, id) => {
  await p.page.locator("#doc-menu-btn").click();
  await p.page.getByRole("menuitem", { name: label }).click();
  const dialog = p.page.locator(`#${id}`);
  await dialog.waitFor({ state: "visible", timeout: 10000 });
  return dialog;
};
const pressed = (loc) => loc.getAttribute("aria-checked");

try {
  const f = new FormData();
  f.append("pcb", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pcb`))]), `${BOARD}.kicad_pcb`);
  f.append("pro", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pro`))]), `${BOARD}.kicad_pro`);
  f.append("title", "Cleanup and teardrops");
  f.append("by", "Alice");
  f.set("org", TEST_ORG);
  const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const board = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(board)}`);
  const alice = await open("Alice", board.url);
  const bob = await open("Bob", board.url);
  const tracks = [...(await segments(bob)).keys()];
  if (tracks.length < 3) throw new Error(`only ${tracks.length} tracks on ${BOARD}`);

  // C1
  {
    const stray = await debris(alice, tracks[0]);
    await settled([alice, bob]);
    const expected = await dryRun(alice, ALL);
    const dialog = await openMenu(alice, "Cleanup Tracks & Vias…", "cleanup");
    const refill = dialog.locator('[data-option="refill"]');
    if ((await pressed(refill)) === "true") await refill.click();
    const build = dialog.getByRole("button", { name: "Build Changes" });
    await build.click();
    const list = dialog.locator("[data-changes]");
    await list.waitFor({ state: "visible", timeout: 30000 });
    const listed = Number(await list.getAttribute("data-changes"));
    const entries = await ev(alice, () => window.sharedcopper.collab.cleanup.changes);
    const strayAt = entries.findIndex((c) => c.kiids.includes(stray));
    // (choosing a change selects its items on the board)
    if (strayAt >= 0) await dialog.locator(".cleanup-changes button").nth(strayAt).click();
    await alice.page.waitForTimeout(300);
    const selected = await ev(alice, () => window.sharedcopper.collab.tool.selectedItems.map((i) => i.kiid));
    await dialog.screenshot({ path: join(out, "cleanup.png") });
    // (a choice changed: the list goes, Build Changes again)
    await dialog.locator('[data-option="tracksInPads"]').click();
    const cleared = (await dialog.locator("[data-changes]").count()) === 0 && (await build.isVisible());
    await dialog.locator('[data-option="tracksInPads"]').click();
    await build.click();
    const update = dialog.getByRole("button", { name: "Update PCB" });
    await update.waitFor({ state: "visible", timeout: 30000 });
    const s0 = await seqOf(alice);
    await update.click();
    await nextSeq(alice, s0);
    await settled([alice, bob]);
    const closed = !(await dialog.evaluate((d) => d.open));
    const after = await segments(bob);
    const one = (await editsSince(bob, s0)) === 1;
    const again = await dryRun(bob, ALL);
    const s1 = await seqOf(alice);
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await nextSeq(alice, s1);
    await settled([alice, bob]);
    const undone = await segments(bob);
    step({
      name: "C1 Cleanup Tracks & Vias: Build Changes lists the stray track, a change selects it, Update PCB removes it for Bob, one group; Alice's undo puts it back",
      ...checked({
        dry: expected.ok === true && expected.items.length >= 1,
        listed: listed === expected.items.length,
        stray: strayAt >= 0,
        selected: selected.includes(stray),
        cleared,
        closed,
        removed: !after.has(stray),
        one,
        clean: again.ok === true && again.items.length === 0,
        undone: undone.has(stray),
      }),
      changes: expected.items?.length,
      again: again.items?.slice(0, 5),
    });
  }

  // C2
  {
    const dialog = await openMenu(alice, "Cleanup Tracks & Vias…", "cleanup");
    const refill = dialog.locator('[data-option="refill"]');
    if ((await pressed(refill)) !== "true") await refill.click();
    await dialog.getByRole("button", { name: "Build Changes" }).click();
    await dialog.getByRole("button", { name: "Update PCB" }).click();
    await alice.page.waitForFunction(() => /zones locally|Fill failed/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 120000 });
    await settled([alice, bob]);
    const status = await alice.page.locator("#status").textContent();
    const stray = [...(await segments(bob)).keys()].filter((k) => !tracks.includes(k));
    step({ name: "C2 Refill zones after cleanup: the stray track goes and every zone refills", ...checked({ filled: /zones locally/.test(status), removed: stray.length === 0 }), status });
  }

  // D1
  {
    const before = await teardropsOf(bob);
    const dialog = await openMenu(alice, "Edit Teardrops…", "teardrops");
    for (const k of ["pthPads", "smdPads", "vias"]) if ((await pressed(dialog.locator(`[data-target="${k}"]`))) !== "true") await dialog.locator(`[data-target="${k}"]`).click();
    if ((await pressed(dialog.locator('[data-target="trackToTrack"]'))) === "true") await dialog.locator('[data-target="trackToTrack"]').click();
    await dialog.getByRole("radio", { name: "Add teardrops with default values" }).click();
    await dialog.screenshot({ path: join(out, "teardrops.png") });
    const s0 = await seqOf(alice);
    await dialog.getByRole("button", { name: "Apply and Close" }).click();
    await nextSeq(alice, s0);
    await settled([alice, bob]);
    const last = await ev(alice, () => window.sharedcopper.collab.teardrops.last);
    const after = await teardropsOf(bob);
    step({
      name: "D1 Edit Teardrops: add with default values on pads and vias, teardrops on Bob's board, one group",
      ...checked({ count: last?.ok === true && last.count > 0, added: after.zones > before.zones, one: (await editsSince(bob, s0)) === 1 }),
      before: before.zones,
      after: after.zones,
      last,
    });
  }

  // D2
  {
    const dialog = await openMenu(alice, "Edit Teardrops…", "teardrops");
    await dialog.getByRole("switch", { name: "Existing teardrops only" }).click();
    const set = await dialog.getByRole("radio", { name: "Set teardrops to specified values" }).isVisible();
    await dialog.getByRole("radio", { name: "Set teardrops to specified values" }).click();
    await dialog.locator('input[data-value="lengthPercent"]').fill("70");
    await dialog.locator('[data-value="curvedEdges"]').getByRole("radio", { name: "On" }).click();
    // (a negative length refused in the dialog)
    await dialog.locator('input[data-value="maxLength"]').fill("-1");
    await dialog.getByRole("button", { name: "Apply and Close" }).click();
    await dialog.locator(".dlg-error").filter({ hasText: "Maximum length" }).waitFor({ timeout: 10000 });
    await dialog.locator('input[data-value="maxLength"]').fill("");
    await dialog.screenshot({ path: join(out, "teardrops-specified.png") });
    const s0 = await seqOf(alice);
    await dialog.getByRole("button", { name: "Apply and Close" }).click();
    await nextSeq(alice, s0);
    await settled([alice, bob]);
    const last = await ev(alice, () => window.sharedcopper.collab.teardrops.last);
    const after = await teardropsOf(bob, "(best_length_ratio 0.7)");
    step({
      name: "D2 Existing teardrops only: Set with specified values (best length 70 %, curved edges), a negative length refused: every one set for Bob",
      ...checked({ set, count: last?.ok === true && last.count > 0, params: after.params === last?.count, one: (await editsSince(bob, s0)) === 1 }),
      params: after.params,
      last,
    });
    // (the dialog keeps its filters for the session: Existing teardrops only goes off again)
    const again = await openMenu(alice, "Edit Teardrops…", "teardrops");
    await again.getByRole("switch", { name: "Existing teardrops only" }).click();
    await again.getByRole("button", { name: "Cancel" }).click();
  }

  // D3
  {
    const dialog = await openMenu(alice, "Edit Teardrops…", "teardrops");
    await dialog.locator('[data-target="trackToTrack"]').click();
    const specifiedOff = await dialog.getByRole("radio", { name: "Add teardrops with specified values" }).isDisabled();
    const filtersOff = await dialog.getByRole("switch", { name: "By net", exact: true }).isDisabled();
    await dialog.getByRole("radio", { name: "Add teardrops with default values" }).click();
    const s0 = await seqOf(alice);
    await dialog.getByRole("button", { name: "Apply and Close" }).click();
    await nextSeq(alice, s0);
    await settled([alice, bob]);
    const info = await ev(bob, () => window.sharedcopper.collab.client.request("sharedcopper.edit.v1.TeardropsInfo", {}));
    // Edit default values in Board Setup: Board Setup at its Teardrops page
    const d2 = await openMenu(alice, "Edit Teardrops…", "teardrops");
    const t2t = await pressed(d2.locator('[data-target="trackToTrack"]'));
    await d2.getByRole("button", { name: "Edit default values in Board Setup" }).click();
    await alice.page.waitForFunction(() => window.sharedcopper.collab.boardSetup.shown, null, { timeout: 30000 });
    const page = await ev(alice, () => window.sharedcopper.collab.boardSetup.page);
    await ev(alice, () => window.sharedcopper.collab.boardSetup.hide());
    step({
      name: "D3 Track to track: specified values and filters off; the target saved as the board's setting (Bob, the dialog again); Board Setup's Teardrops page",
      ...checked({ specifiedOff, filtersOff, saved: info.ok === true && info.targets.trackToTrack === true, t2t: t2t === "true", page: page === "board-teardrops", closed: !(await d2.evaluate((d) => d.open)) }),
      page,
    });
  }

  // D4
  {
    const before = await teardropsOf(bob);
    const dialog = await openMenu(alice, "Edit Teardrops…", "teardrops");
    await dialog.getByRole("radio", { name: "Remove all teardrops" }).click();
    const s0 = await seqOf(alice);
    await dialog.getByRole("button", { name: "Apply and Close" }).click();
    await nextSeq(alice, s0);
    await settled([alice, bob]);
    const after = await teardropsOf(bob);
    const one = (await editsSince(bob, s0)) === 1;
    const s1 = await seqOf(alice);
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await nextSeq(alice, s1);
    await settled([alice, bob]);
    const undone = await teardropsOf(bob);
    step({
      name: "D4 Remove all teardrops: none left for Bob, one group; Alice's undo puts them back",
      ...checked({ some: before.zones > 0, removed: after.zones === 0, one, undone: undone.zones === before.zones }),
      before: before.zones,
      after: after.zones,
      undone: undone.zones,
    });
  }

  // B1-B3 pcbnew's bulk edits (app/src/collab/bulk-edit-dialogs.ts)
  {
    const start = await saved(bob);
    const count = (t, re) => (t.match(re) ?? []).length;
    const onLayer = (t, layer) => t.split("\n\t(segment").slice(1).filter((s) => s.slice(0, s.indexOf("\n\t)")).includes(`(layer "${layer}")`)).length;
    const says = async (dialog) => {
      await dialog.locator(".bulk-count").filter({ hasText: /./ }).waitFor({ timeout: 10000 });
      return dialog.locator(".bulk-count").textContent();
    };
    const go = async (dialog, name) => {
      const s0 = await seqOf(alice);
      await dialog.getByRole("button", { name }).click();
      await nextSeq(alice, s0);
      await settled([alice, bob]);
      return { one: (await editsSince(bob, s0)) === 1, closed: !(await dialog.evaluate((d) => d.open)), after: await saved(bob) };
    };
    const undone = async () => {
      const s0 = await seqOf(alice);
      await ev(alice, () => window.sharedcopper.collab.session.undo());
      await nextSeq(alice, s0);
      await settled([alice, bob]);
      return (await saved(bob)) === start;
    };

    const pads = await openMenu(alice, "Remove Unused Pads…", "unused-pads");
    const note = await says(pads);
    const n = Number(/^([\d,]+) pads and vias will change/.exec(note)?.[1].replace(",", ""));
    const restore = pads.getByRole("button", { name: "Restore All Pads" });
    const nothingToRestore = await restore.isDisabled();
    await pads.screenshot({ path: join(out, "unused-pads.png") });
    const removed = await go(pads, "Remove Unused Pads");
    await openMenu(alice, "Remove Unused Pads…", "unused-pads");
    await alice.page.waitForFunction(() => /Nothing to remove/.test(document.querySelector("#unused-pads .bulk-count").textContent), null, { timeout: 10000 });
    const canRestore = !(await restore.isDisabled());
    await pads.getByRole("button", { name: "Cancel" }).click();
    step({
      name: "B1 Remove Unused Pads: says how many change, one group for Bob; then nothing to remove, and Restore All Pads is there; undone",
      ...checked({ n: n > 10, nothingToRestore, one: removed.one, closed: removed.closed, removed: count(removed.after, /\(remove_unused_layers yes\)/g) >= n, canRestore, undone: await undone() }),
      note,
    });

    const swap = await openMenu(alice, "Swap Layers…", "swap-layers");
    const still = await swap.getByRole("button", { name: "Swap Layers" }).isDisabled();
    await swap.locator(".props-menu-btn").first().click();
    await alice.page.getByRole("menuitem", { name: "bottom_copper" }).click();
    const other = await swap.locator(".props-menu-btn").last().textContent();
    await alice.page.waitForFunction(() => /will move/.test(document.querySelector("#swap-layers .bulk-count").textContent), null, { timeout: 10000 });
    await swap.screenshot({ path: join(out, "swap-layers.png") });
    const was = [onLayer(start, "F.Cu"), onLayer(start, "B.Cu")];
    const swapped = await go(swap, "Swap Layers");
    const now = [onLayer(swapped.after, "F.Cu"), onLayer(swapped.after, "B.Cu")];
    step({
      name: "B2 Swap Layers: B.Cu for F.Cu is a swap; the tracks trade layers for Bob, one group; undone",
      ...checked({ still, other: other === "top_copper", one: swapped.one, closed: swapped.closed, traded: was[0] !== was[1] && now[0] === was[1] && now[1] === was[0], undone: await undone() }),
      was,
      now,
    });

    const del = await openMenu(alice, "Global Deletions…", "global-deletions");
    const nothing = await says(del);
    const main = del.locator('button[type="submit"]');
    const off = await main.isDisabled();
    await del.locator('[data-option="tracks"]').click();
    await alice.page.waitForFunction(() => /^Delete [\d,]+ Items$/.test(document.querySelector('#global-deletions button[type="submit"]').textContent), null, { timeout: 10000 });
    await del.screenshot({ path: join(out, "global-deletions.png") });
    const label = await main.textContent();
    const deleted = await go(del, label);
    step({
      name: "B3 Global Deletions: nothing chosen at first; Tracks says how many, and Bob has none left, one group; undone",
      ...checked({
        nothing: nothing === "Choose what to delete." && off,
        label: Number(/[\d,]+/.exec(label)[0].replace(",", "")) === count(start, /\n\t\((segment|arc)/g),
        one: deleted.one,
        closed: deleted.closed,
        gone: !count(deleted.after, /\n\t\((segment|arc)/g) && count(deleted.after, /\n\t\(footprint/g) === count(start, /\n\t\(footprint/g),
        undone: await undone(),
      }),
      label,
    });
  }

  // M1 Embed 3D Models (app/src/models3d/embed-models.ts), with a library that has all of the models but one
  {
    const start = await saved(bob);
    const count = (t, re) => (t.match(re) ?? []).length;
    await alice.page.route(/\/api\/models3d\/.*file=1/, (route) => {
      const name = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop()).replace(/\.wrl$/, ".step");
      if (name.startsWith("TO-92")) return route.fulfill({ status: 404, json: { error: "not found" } });
      return route.fulfill({ body: `ISO-10303-21; /* ${name} */`, headers: { "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}` } });
    });
    const dialog = await openMenu(alice, "Embed 3D Models…", "embed-models");
    const note = () => alice.page.waitForFunction(() => /will be embedded|already/.test(document.querySelector("#embed-models .bulk-count").textContent), null, { timeout: 60000 }).then(() => dialog.locator(".bulk-count").textContent());
    const says = await note();
    const missing = await dialog.locator(".bulk-missing li").allTextContents();
    await dialog.screenshot({ path: join(out, "embed-models.png") });
    const links = (t) => count(t, /\(model "kicad-embed:\/\//g);
    const names = (t) => new Set([...t.matchAll(/\(model "([^"]+)"/g)].map((m) => m[1]));
    const s0 = await seqOf(alice);
    await dialog.getByRole("button", { name: "Embed 3D Models" }).click();
    await nextSeq(alice, s0);
    await settled([alice, bob]);
    const one = (await editsSince(bob, s0)) === 1;
    const after = await saved(bob);
    const left = [...names(after)].filter((n) => !n.startsWith("kicad-embed://"));
    await openMenu(alice, "Embed 3D Models…", "embed-models");
    await dialog.locator(".bulk-missing li").first().waitFor({ timeout: 60000 });
    const again = { none: await dialog.getByRole("button", { name: "Embed 3D Models" }).isDisabled(), says: await dialog.locator(".bulk-count").textContent() };
    await dialog.getByRole("button", { name: "Cancel" }).click();
    const s1 = await seqOf(alice);
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await nextSeq(alice, s1);
    await settled([alice, bob]);
    const files = names(start).size - 1;
    step({
      name: "M1 Embed 3D Models: says how many files and which one is missing; one group, Bob's board has them once each and its footprints use them; undone",
      ...checked({
        says: says.startsWith(`${files} model files (`) && / footprints\.$/.test(says),
        missing: missing.length === 1 && /^TO-92\.wrl/.test(missing[0]),
        one,
        files: count(after, /^\t\t\(file$/gm) - count(start, /^\t\t\(file$/gm) === files,
        used: links(after) === count(start, /\(model "/g) - count(start, /TO-92\.wrl"/g),
        left: left.length === 1 && /TO-92\.wrl$/.test(left[0]),
        again: again.none && again.says === "",
        undone: (await saved(bob)) === start,
      }),
      note: says,
      list: missing,
      again,
      left,
      counts: { files, embedded: count(after, /^\t\t\(file$/gm), links: links(after) },
    });
  }
  await bob.ctx.close();

  // P1 phone width
  {
    const phone = await open("Phone", board.url, { width: 390, height: 844 }, true);
    const fits = {};
    for (const [api, id] of [
      ["cleanup", "cleanup"],
      ["teardrops", "teardrops"],
    ]) {
      await ev(phone, (a) => window.sharedcopper.collab[a].open(), api);
      await phone.page.waitForFunction((a) => window.sharedcopper.collab[a].shown, api, { timeout: 30000 });
      await phone.page.waitForTimeout(400);
      fits[id] = await ev(
        phone,
        (i) => {
          const d = document.documentElement;
          const r = document.getElementById(i).getBoundingClientRect();
          return { client: d.clientWidth, scroll: d.scrollWidth, left: r.left, right: r.right };
        },
        id,
      );
      await phone.page.screenshot({ path: join(out, `${id}-phone.png`) });
      await ev(phone, (a) => window.sharedcopper.collab[a].close(), api);
    }
    for (const [api, id] of [["unusedPads", "unused-pads"], ["swapLayers", "swap-layers"], ["globalDeletions", "global-deletions"], ["embedModels", "embed-models"]]) {
      await ev(phone, (a) => window.sharedcopper.collab.bulkEdits[a].open(), api);
      await phone.page.waitForTimeout(400);
      fits[id] = await ev(phone, (i) => {
        const d = document.documentElement;
        const r = document.getElementById(i).getBoundingClientRect();
        return { client: d.clientWidth, scroll: d.scrollWidth, left: r.left, right: r.right };
      }, id);
      await phone.page.screenshot({ path: join(out, `${id}-phone.png`) });
      await phone.page.locator(`#${id}`).getByRole("button", { name: "Cancel" }).click();
    }
    const ok = (f) => f.scroll <= f.client && f.left >= 0 && f.right <= f.client + 1;
    step({ name: "P1 phone width (390 px): the dialogs fit", ...checked(Object.fromEntries(Object.entries(fits).map(([id, f]) => [id, ok(f)]))), fits });
    await phone.ctx.close();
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
