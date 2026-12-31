// SPDX-License-Identifier: AGPL-3.0-or-later
// What a plugin does to the design (app/src/plugins/design.ts, plugins/api/src/design.ts), with a plugin of its own
// (plugins/api/test/design-plugin.ts), on two people's pages of one project.
//   G1  it reads the board and the schematic, whichever of them is on screen, and what is selected; it selects
//   G2  an edit of several requests: the other page sees it whole; one undo takes it back; the history names the plugin and
//       the person; one that throws leaves nothing
//   G3  while its edit is open nobody sees it, the other page's edits come in, and what they deleted stays deleted
//   G4  without the permission it reads or writes nothing, somebody who may only view gets no edit through, and what isn't
//       for plugins is refused
//   G5  its edit waits for a drag to end
//   G6  the project has edits reviewed: all it does is one proposal, which it sees done and nobody else does; accepted, it is
//       there; a schematic's is refused
//   G7  it changes very much: the person is asked, and can go on or stop it
//   G8  the schematic: an edit on the sheet that is on screen
//   G9  a plugin that is closed while its edit is open leaves nothing
//   G10 a layer: over the board and on it in 3D, with its card, which hides it and removes it; it is told of others' edits,
//       and draws again; one on a sheet is only there
//   G11 layers with too much on them: the oldest goes, and what isn't right is refused
//   G12 what it finds is in the DRC panel, with its name: gone to, excluded for everyone, replaced; KiCad's own command
//   G13 a plugin that checks runs with DRC and ERC, without a window
//   G14 the guide's example (plugins/example), as plugins/pack.mjs makes it: it finds thin tracks, selects them, and widens
//       them as one edit
// Usage: as library-editor.mjs
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { testAccount } from "../../server/test/test-org.ts";
import { base, context, crashed, createProject, dataDir, ev, finish, out, pageErrors, renderer, runs, site, sleep, step, until, viewer, watch } from "./library-harness.mjs";

const PANEL = ".plugin-panel";
const root = resolve(fileURLToPath(import.meta.url), "../../..");

/** design-plugin.ts as one script, as plugin-bundles.ts makes them. */
async function bundle() {
  const { rolldown } = createRequire(join(root, "app/package.json"))("rolldown");
  const made = await rolldown({
    input: join(root, "plugins/api/test/design-plugin.ts"),
    platform: "browser",
    resolve: { alias: { "@sharedcopper/plugin/design": join(root, "plugins/api/src/design.ts"), "@sharedcopper/plugin": join(root, "plugins/api/src/index.ts") } },
  });
  const { output } = await made.generate({ format: "iife", codeSplitting: false });
  await made.close();
  return output[0].code;
}

async function open(name, o = {}) {
  const ctx = o.ctx ?? (await context(name, o));
  const p = watch(name, await ctx.newPage());
  p.said = [];
  await p.page.exposeFunction("said", (t) => p.said.push(t));
  await p.page.addInitScript(() =>
    addEventListener("DOMContentLoaded", () => {
      const el = document.getElementById("status");
      if (el) new MutationObserver(() => window.said(el.textContent)).observe(el, { childList: true, characterData: true, subtree: true });
    }),
  );
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}&view=board`);
  await p.page.waitForFunction(() => window.sharedcopper?.plugins && window.sharedcopper.collab?.session?.connected && window.sharedcopper.project?.session?.connected, null, { timeout: 180000 });
  await show(p, "board");
  return p;
}
const show = (p, view) => p.page.click(`#view-switch [data-mode="${view}"]`);
const ALL = ["design:read", "design:write"];
const start = (p, action, { permissions = ALL, id = "test.design" } = {}) =>
  ev(p, ([action, script, permissions, id]) => void window.sharedcopper.plugins.run({ key: id, version: "1", manifest: { identifier: id, name: "Test Plugin", description: "", runtime: "web", main: "main.js", permissions, actions: [], checks: [] }, allowed: permissions, script: async () => script }, action), [action, script, permissions, id]);
const saying = (p) => ev(p, () => document.querySelector(".plugin-panel .pv-text")?.textContent ?? "");
const said = async (p, action, before, ms = 40000) => {
  const t = await until(async () => {
    const now = await saying(p);
    return now !== before && now.startsWith(`{"name":"${action}"`) && now;
  }, ms);
  return t ? JSON.parse(t) : { error: "said nothing" };
};
const run = async (p, action, o) => {
  const before = await saying(p);
  await start(p, action, o);
  return said(p, action, before);
};
const close = async (p) => {
  while (await p.page.locator(PANEL).count()) await p.page.locator(`${PANEL} > header button`).last().click();
};
const alive = (p, id = "test.design") => ev(p, (id) => window.sharedcopper.plugins.running.has(id), id);
const tracks = (p) => ev(p, async () => (await window.sharedcopper.collab.list("PCB_TRACK")).length);
const has = (p, kiid) => ev(p, async (k) => !!(await window.sharedcopper.collab.info(k)), kiid);
const settled = (...pages) => Promise.all(pages.flatMap((p) => ["collab", "project"].map((k) => ev(p, (k) => window.sharedcopper[k].session.settled(20000), k))));
const same = (...pages) => until(async () => {
  await settled(...pages);
  const all = await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.collab.boardHash())));
  return new Set(all).size === 1;
}, 15000);
const undo = (p) => ev(p, () => window.sharedcopper.collab.session.undo());
const canUndo = (p) => ev(p, () => window.sharedcopper.collab.session.undoStack.length);
const authors = async (p, which = "collab") => {
  const doc = await ev(p, (w) => window.sharedcopper[w].session.doc, which);
  const path = which === "collab" ? `/api/boards/${encodeURIComponent(doc)}/history` : `/api/projects/${encodeURIComponent(site.projectId)}/schematic/history`;
  const { versions } = await ev(p, async (path) => (await fetch(path)).json(), path);
  return versions.toSorted((a, b) => b.seq - a.seq).map((v) => v.author);
};

const script = await bundle();
try {
  await createProject("libs/None.kicad_sym", { "libs/None.kicad_sym": '(kicad_symbol_lib (version 20251024) (generator "kicad_symbol_editor") (generator_version "10.0"))\n' }, "");
  const [alice, bob] = await Promise.all([open("Alice"), open("Bob", { viewport: { width: 1200, height: 900 } })]);
  const had = await tracks(alice);
  const fresh = await ev(alice, () => window.sharedcopper.collab.boardHash());

  if (runs("G1")) {
    const footprints = await ev(alice, async () => (await window.sharedcopper.collab.list("FOOTPRINT")).length);
    const r = await run(alice, "read");
    await show(alice, "sch");
    const there = await run(alice, "read");
    await show(alice, "board");
    const s = await run(alice, "select");
    const page = await ev(alice, () => window.sharedcopper.collab.tool.selection);
    await ev(alice, (k) => window.sharedcopper.collab.select([k]), s.wanted?.[1]);
    const one = await run(alice, "selection");
    step(
      "G1 a plugin reads what is open, and selects",
      {
        board: r.footprints === footprints && footprints > 0 && r.tracks === had && r.mixed === had && r.nets > 1 && r.onNet > 0 && /\.kicad_pcb$/.test(r.board),
        schematic: r.sheets > 0 && r.symbols > 0 && r.schematicNets > 0,
        "nothing for what isn't there": r.nothing === 0,
        "the same with the schematic on screen": JSON.stringify({ ...there, run: 0 }) === JSON.stringify({ ...r, run: 0 }),
        selects: s.got?.length === 2 && [...s.wanted].sort().join() === [...s.got].sort().join() && [...page].sort().join() === [...s.wanted].sort().join(),
        "knows the selection": one.got?.join() === s.wanted?.[1],
        "changed nothing": (await ev(alice, () => window.sharedcopper.collab.boardHash())) === fresh && (await canUndo(alice)) === 0,
      },
      { r, there, s, page, one, footprints, had },
    );
    await close(alice);
  }

  if (runs("G2")) {
    const r = await run(alice, "edit");
    const theirs = await until(async () => (await tracks(bob)) === had + 2, 10000);
    const equal = await same(alice, bob);
    const [author] = await authors(alice);
    const steps = await canUndo(alice);
    await undo(alice);
    const back = (await tracks(alice)) === had && (await until(async () => (await tracks(bob)) === had, 10000));
    const f = await run(alice, "fails");
    step(
      "G2 an edit of several requests is one",
      {
        does: r.before === had && r.within === had + 2 && r.after === had + 2 && r.width?.join() === "500000,250000",
        theirs: !!theirs,
        equal,
        author: author === "Test Plugin · Alice",
        "one undo": steps === 1 && !!back,
        "one that throws leaves nothing": f.why === "changed its mind" && f.after === f.before && (await canUndo(alice)) === 0,
      },
      { r, f, author, steps, had },
    );
    await close(alice);
  }

  if (runs("G3")) {
    const { made } = await run(alice, "edit");
    await until(async () => (await tracks(bob)) === had + 2, 10000);
    const b = await run(alice, "begin");
    await sleep(500);
    const unseen = (await tracks(alice)) === had + 2 && (await tracks(bob)) === had + 2;
    await ev(bob, (k) => window.sharedcopper.collab.select([k]), made[0]);
    await bob.page.keyboard.press("Delete");
    const gone = await until(async () => !(await has(alice, made[0])), 10000);
    const c = await run(alice, "commit");
    const after = await until(async () => (await tracks(bob)) === had + 2, 10000);
    const wide = await ev(bob, async (k) => (await window.sharedcopper.collab.info(k))?.width ?? null, made[1]);
    const equal = await same(alice, bob);
    const stays = !(await has(bob, made[0]));
    await undo(alice);
    await undo(alice);
    await settled(alice);
    step("G3 while its edit is open", { within: b.within === had + 3, unseen, "his edit comes in": !!gone, lands: c.after === had + 2 && !!after, "what he deleted stays deleted": stays, equal }, { b, c, wide, made, now: await tracks(alice) });
    await close(alice);
    // (As it was, for the next)
    await until(async () => (await tracks(bob)) === (await tracks(alice)), 5000);
  }

  if (runs("G4")) {
    const none = await run(alice, "read", { permissions: [], id: "test.none" });
    await close(alice);
    const reads = await run(alice, "read", { permissions: ["design:read"], id: "test.reads" });
    const writes = await run(alice, "one", { permissions: ["design:read"], id: "test.reads" });
    await close(alice);
    const other = await run(alice, "refused");
    await close(alice);
    const vera = await open("Vera", { ctx: await viewer(testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer" })) });
    const sees = await run(vera, "read");
    const may = await run(vera, "one");
    await vera.ctx.close();
    step(
      "G4 what it may not do",
      {
        "no permission": none.code === "not-allowed" && /design:read/.test(none.error),
        "only reading": reads.footprints > 0 && writes.code === "bad-request" && /may not change/.test(writes.error),
        "saving is done already": other.save === "done",
        "what KiCad doesn't take": /^bad-request/.test(other.layer),
        "a viewer": sees.footprints > 0 && may.code === "bad-request" && /only view/.test(may.error),
      },
      { none, writes, other, may },
    );
  }

  if (runs("G5")) {
    const before = await tracks(bob);
    const part = await ev(alice, async () => {
      const [f] = await window.sharedcopper.collab.list("FOOTPRINT");
      const { bbox } = await window.sharedcopper.collab.info(f.kiid);
      const el = document.getElementById("stage");
      await window.sharedcopper.collab.view.showViewport({ cx: bbox[0] + bbox[2] / 2, cy: bbox[1] + bbox[3] / 2, nmPerCssPixel: (Math.max(bbox[2], bbox[3]) * 4) / Math.min(el.clientWidth, el.clientHeight) });
      await window.sharedcopper.collab.select([f.kiid]);
      return { kiid: f.kiid, bbox };
    });
    const at = await ev(alice, ([x, y, w, h]) => window.sharedcopper.collab.toClient(x + w / 2, y + h / 2), part.bbox);
    const [mx, my] = [at.x, at.y];
    await alice.page.mouse.move(mx, my);
    await alice.page.mouse.down();
    await alice.page.mouse.move(mx + 40, my + 30, { steps: 5 });
    const moving = await until(() => ev(alice, () => window.sharedcopper.collab.session.dragging), 5000);
    const was = await saying(alice);
    await start(alice, "one");
    await sleep(1500);
    const waits = (await tracks(bob)) === before && (await saying(alice)) === was;
    await alice.page.mouse.move(mx + 60, my + 40, { steps: 3 });
    await alice.page.mouse.up();
    const r = await said(alice, "one", was);
    const lands = await until(async () => (await tracks(bob)) === before + 1, 10000);
    const moved = await ev(alice, async (k) => (await window.sharedcopper.collab.info(k)).bbox, part.kiid);
    step("G5 it waits for a drag to end", { moving: !!moving, waits, lands: r.made?.length === 1 && !!lands, moved: Math.abs(moved[0] - part.bbox[0]) > 1000, equal: await same(alice, bob) }, { r, part, moved });
    await undo(alice);
    await undo(alice);
    await settled(alice);
    await close(alice);
  }

  if (runs("G6")) {
    const repo = await ev(alice, () => `/api/repos/${location.pathname.split("/").slice(1, 3).join("/")}`);
    // (Its owner says so)
    const { cookie } = testAccount(dataDir, { login: "olga", name: "Olga", role: "owner" });
    const review = (agentReview) => fetch(base + repo, { method: "PATCH", headers: { cookie, origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ settings: { agentReview } }) });
    const on = await review("review");
    const before = await tracks(alice);
    const steps = await canUndo(alice);
    const r = await run(alice, "loose");
    const proposed = await until(() => bob.page.locator("#proposals-body .proposal-card").count(), 15000);
    await sleep(2500);
    const cards = await bob.page.locator("#proposals-body .proposal-card").allInnerTexts();
    const unseen = (await tracks(alice)) === before && (await tracks(bob)) === before && (await canUndo(alice)) === steps;
    const told = await until(async () => alice.said.some((t) => /waiting for review/.test(t)), 5000);
    const e = await run(alice, "edit");
    const two = await until(async () => (await bob.page.locator("#proposals-body .proposal-card").count()) === 2, 15000);
    const note = await bob.page.locator("#proposals-body .proposal-note").allInnerTexts();
    await bob.page.locator("#proposals-body .proposal-card").first().locator("button", { hasText: /^Accept$/ }).click();
    const lands = await until(async () => (await tracks(alice)) === before + 3, 10000);
    const [author] = await authors(alice);
    const t = await run(alice, "text");
    // (The same plugin, still running, goes by how it is set now)
    const off = await review(null);
    const free = await run(alice, "one");
    const direct = await until(async () => (await tracks(bob)) === before + 4, 10000);
    await undo(alice);
    await bob.page.locator("#proposals-body .proposal-card").first().locator("button", { hasText: /^Reject/ }).click();
    await bob.page.locator("#proposals-body .proposal-card").first().locator("button", { hasText: /^Reject$/ }).click();
    step(
      "G6 where edits wait for review",
      {
        set: on.status === 200 && off.status === 200,
        "the plugin sees them done": r.after === r.before + 3 && e.after === e.before + 2,
        "one proposal": !!proposed && cards.length === 1 && cards[0].includes("Test Plugin · Alice"),
        "nobody else does": unseen,
        told: !!told,
        "another, with what it is for": !!two && note.some((n) => n.includes("Three tracks")),
        accepted: !!lands && /^Test Plugin · Alice \(accepted by Bob\)$/.test(author),
        "no longer, once it is off": free.made?.length === 1 && !!direct,
        "not a schematic's": t.code === "bad-request" && /review/.test(t.error),
      },
      { r, e, cards, note, author, t, free, on: on.status, said: alice.said.slice(-4) },
    );
    await close(alice);
  }

  if (runs("G7")) {
    // (One that starts anew counts from 0)
    await until(async () => !(await alive(alice)), 5000);
    const before = await tracks(alice);
    const asks = (p) => until(() => ev(p, () => document.querySelector('.plugin-panel[data-state="asks"] .plugin-panel-message')?.innerText), 60000);
    const was = await saying(alice);
    await start(alice, "many");
    const first = await asks(alice);
    const waits = (await tracks(alice)) - before;
    await alice.page.screenshot({ path: join(out, "many.png") });
    await alice.page.locator(`${PANEL} button`, { hasText: "Continue" }).click();
    const r = await said(alice, "many", was, 60000);
    const all = (await tracks(alice)) - before;
    await start(alice, "many");
    const again = await asks(alice);
    await alice.page.locator(`${PANEL} button`, { hasText: "Stop" }).click();
    const stopped = await until(() => ev(alice, () => document.querySelector('.plugin-panel[data-state="ended"] .plugin-panel-message')?.innerText), 8000);
    await close(alice);
    // (The steps after it find the board as it was)
    for (let i = 0; i < 4 && (await tracks(alice)) > before; i++) await undo(alice);
    step("G7 very many changes", { asks: /has changed 5,200 items/.test(first || ""), waits: waits === 5200, "goes on": r.n === 10400 && all === 10400, "asks again": !!again, stopped: /was stopped/.test(stopped || "") }, { first, waits, r, all, again, stopped });
  }

  if (runs("G8")) {
    await show(alice, "sch");
    const r = await run(alice, "text");
    const theirs = (p) => ev(p, async (k) => (await window.sharedcopper.project.session.states([{ kiid: k }])).get(k).state !== null, r.id);
    const seen = await until(() => theirs(bob), 10000);
    const [author] = await authors(alice, "project");
    await ev(alice, () => window.sharedcopper.project.session.undo());
    const back = await until(async () => !(await theirs(bob)), 10000);
    step("G8 on the schematic", { made: !!r.id, "the other sees it": !!seen, author: author === "Test Plugin · Alice", undone: !!back }, { r, author });
    await show(alice, "board");
    await close(alice);
  }

  if (runs("G9")) {
    const before = await tracks(alice);
    const b = await run(alice, "begin");
    await close(alice);
    // (It has a moment to open another panel before it ends)
    await sleep(2500);
    const r = await run(alice, "edit");
    step("G9 closed while its edit is open", { began: b.within === before + 1, "nothing is left": r.before === before, "the next one can begin": r.after === before + 2, equal: await same(alice, bob) }, { b, r });
    await close(alice);
  }

  const cards = (p) => ev(p, () => [...document.querySelectorAll(".plugin-layer")].filter((c) => c.checkVisibility()).map((c) => ({ text: c.innerText.replace(/\s+/g, " ").trim(), stage: c.closest(".plugin-layers").parentElement.id })));
  const sheets = (p) => ev(p, () => window.sharedcopper.get3d()?.view?.sheets.children.length);
  /** The overlay's color at a point of the board (nm). */
  const ink = (p, x, y) =>
    ev(p, ([x, y]) => {
      const c = document.querySelector("#stage .overlay-canvas");
      const at = window.sharedcopper.collab.view.worldToCss(x, y);
      const k = c.width / c.getBoundingClientRect().width;
      return [...c.getContext("2d").getImageData(Math.round(at.x * k), Math.round(at.y * k), 1, 1).data];
    }, [x, y]);

  if (runs("G10")) {
    const [x, y] = await ev(alice, async () => {
      const [f] = await window.sharedcopper.collab.list("FOOTPRINT");
      const { x, y } = await window.sharedcopper.collab.info(f.kiid);
      await window.sharedcopper.collab.view.showViewport({ cx: x, cy: y, nmPerCssPixel: 50000 });
      return [x, y];
    });
    await start(alice, "layer");
    const card = await until(async () => (await cards(alice))[0], 20000);
    const alone = await until(async () => !(await alice.page.locator(PANEL).count()), 5000);
    await sleep(300);
    const warm = [x + 8e6, y - 1.5e6];
    const [low, high, dot] = [await ink(alice, x - 9e6, y - 2e6), await ink(alice, ...warm), await ink(alice, x - 1.2e6, y + 1e6)];
    await alice.page.screenshot({ path: join(out, "layer.png") });
    await sleep(2000);
    const stays = await alive(alice);
    // Somebody else's edits
    const mine = await run(bob, "one");
    const again = await until(async () => /101/.test((await cards(alice))[0]?.text), 10000);
    await undo(bob);
    const twice = await until(async () => /102/.test((await cards(alice))[0]?.text), 10000);
    await alice.page.locator(".plugin-layer button").first().click();
    await sleep(200);
    const hidden = await ink(alice, ...warm);
    await alice.page.locator(".plugin-layer button").first().click();
    // On the board in 3D
    await show(alice, "3d");
    // (Firefox in the gate's container has no WebGL 2: no board there to lie on)
    const no3d = !(await ev(alice, () => !!document.createElement("canvas").getContext("webgl2")));
    const lie = no3d ? "no WebGL 2" : await until(() => sheets(alice), 60000);
    const there = (await cards(alice))[0]?.stage;
    await sleep(1500);
    await alice.page.screenshot({ path: join(out, "layer-3d.png") });
    await alice.page.locator(".plugin-layer button").last().click();
    const ends = await until(async () => !(await alive(alice)), 5000);
    const clear = no3d || (await until(async () => (await sheets(alice)) === 0, 3000));
    // On a sheet
    await show(alice, "sch");
    await start(alice, "sheet");
    const notes = await until(async () => (await cards(alice))[0], 20000);
    await sleep(300);
    await alice.page.screenshot({ path: join(out, "layer-sheet.png") });
    const from = await ev(alice, async () => {
      const { pane } = window.sharedcopper.project;
      const here = pane.current.path;
      const next = pane.sheets.find((s) => s.path !== here);
      if (next) await pane.showSheet(next.path);
      return next && here;
    });
    const elsewhere = from && (await until(async () => !(await cards(alice)).length, 5000));
    if (from) await ev(alice, (s) => window.sharedcopper.project.pane.showSheet(s), from);
    const back = await until(async () => (await cards(alice)).length === 1, 5000);
    await alice.page.locator(".plugin-layer button").last().click();
    await until(async () => !(await alive(alice)), 5000);
    await show(alice, "board");
    step(
      "G10 a layer over the board",
      {
        card: /Temperature Test Plugin/.test(card?.text) && /20.*100/.test(card?.text) && card.stage === "stage",
        "no window": !!alone,
        "its colors": low[3] > 0 && high[3] > 0 && low.join() !== high.join() && dot[0] > dot[1] + 40,
        "it stays": stays,
        "told of edits": !!mine.made && !!again && !!twice,
        hides: hidden[3] === 0,
        "on the board in 3D": (no3d || lie === 2) && !!there && there !== "stage",
        "removed, it ends": !!ends && !!clear,
        "on a sheet": /Notes/.test(notes?.text) && !!notes.stage && notes.stage !== "stage" && !!back,
        "on that one only": !from || !!elsewhere,
      },
      { card, low, high, dot, hidden, lie, there, notes, from },
    );
    await close(bob);
  }

  if (runs("G11")) {
    const r = await run(alice, "crowd");
    const left = (await cards(alice)).map((c) => c.text[0]).join("");
    step("G11 too much", { "the oldest goes": left === "BC" && r.gone?.join() === "a", refused: /^bad-request.*100,?000/.test(r.much) && /^bad-request/.test(r.bad) }, { r, left });
    while (await alice.page.locator(".plugin-layer").count()) await alice.page.locator(".plugin-layer button").last().click();
    await close(alice);
    await until(async () => !(await alive(alice)), 5000);
  }

  /** What plugins found, as a panel lists it. */
  const rows = (p, panel = "#drc-panel") =>
    ev(p, (panel) => [...document.querySelectorAll(`${panel} .erc-row`)].filter((r) => r.querySelector(".erc-by")).map((r) => ({ text: r.innerText.replace(/\s+/g, " ").trim(), excluded: r.classList.contains("erc-excluded") })), panel);
  const some = (p, n, panel, ms = 20000) => until(async () => (await rows(p, panel)).length === n && rows(p, panel), ms);
  const gone = (p) => until(async () => !(await alive(p)), 5000);

  if (runs("G12")) {
    await start(alice, "check");
    const found = await some(alice, 2);
    const shown = await alice.page.locator("#drc-panel").isVisible();
    const status = await alice.page.locator("#drc-panel .erc-status").innerText();
    await alice.page.screenshot({ path: join(out, "findings.png") });
    const row = alice.page.locator("#drc-panel .erc-row", { hasText: "Too hot" });
    await ev(alice, () => window.sharedcopper.collab.select([]));
    await row.locator(".erc-go").click();
    const selected = await until(() => ev(alice, () => window.sharedcopper.collab.tool.selection.length > 0), 5000);
    await row.locator(".drc-more").click();
    const menu = await alice.page.locator(".popup-menu").innerText();
    await alice.page.locator('.popup-menu [data-label="Exclude this violation"]').click();
    const excluded = await until(async () => (await rows(alice)).some((r) => r.excluded && /Too hot/.test(r.text)), 8000);
    await gone(alice);
    await settled(alice, bob);
    await start(bob, "check");
    const his = await until(async () => (await rows(bob)).some((r) => r.excluded && /Too hot/.test(r.text)), 20000);
    // (The same plugin, still running, finds two things and then one)
    await start(alice, "told");
    await start(alice, "check");
    await sleep(1500);
    const again = (await rows(alice)).length;
    await start(alice, "check");
    const fewer = await some(alice, 1);
    const saved = await ev(alice, async () => (await window.sharedcopper.client.request("sharedcopper.pcbdrc.v1.SaveReport", { format: "text" })).text);
    const i = await run(alice, "inject");
    const injected = await rows(alice);
    step(
      "G12 what it finds",
      {
        "in the panel": !!found && found.some((r) => /Too hot.*91 °C; at most 85 °C/.test(r.text)) && found.every((r) => /Found by Test Plugin/.test(r.text)) && shown,
        "without a DRC of their own": /Plugins found 2|checked automatically/.test(status),
        "goes to its item": !!selected,
        "no severity of KiCad's": /Exclude this/.test(menu) && !/Change severity/.test(menu),
        "excluded, for everyone": !!excluded && !!his,
        replaced: again === 2 && !!fewer,
        "in the saved report": /Too hot/.test(saved),
        "KiCad's command": !!i.marker && injected.some((r) => /From KiCad's API/.test(r.text)),
      },
      { found, status, menu, again, fewer, i, injected, saved: saved?.slice(0, 600) },
    );
    await close(alice);
    await close(bob);
    await gone(alice);
    await gone(bob);
  }

  if (runs("G13")) {
    await ev(alice, async (script) => {
      const action = (identifier, name, scope) => ({ identifier, name, description: name, scopes: [scope] });
      const { list } = window.sharedcopper.plugins;
      const manifest = { identifier: "test.checks", name: "Test Checks", description: "Checks", runtime: { type: "web" }, actions: [action("check", "Check", "pcb"), action("checkSheet", "Check Sheet", "schematic")] };
      const own = { main: "main.js", permissions: ["design:read"], checks: ["check", "checkSheet"] };
      const files = { "plugin.json": JSON.stringify({ ...manifest, sharedcopper: own }), "main.js": script };
      await list.turn(await list.install({ manifest: { ...manifest, ...own }, version: "1", files: new Map(Object.entries(files).map(([path, t]) => [path, new TextEncoder().encode(t)])) }), true);
      window.windows = 0;
      new MutationObserver((l) => (window.windows += l.flatMap((m) => [...m.addedNodes]).filter((n) => n.classList?.contains("plugin-panel")).length)).observe(document.body, { childList: true, subtree: true });
    }, script);
    if (!(await alice.page.locator("#drc-panel").isVisible())) await alice.page.click("#drc");
    await alice.page.locator("#drc-panel button", { hasText: "Run DRC" }).click();
    const by = async (panel) => (await rows(alice, panel)).filter((r) => /Found by Test Checks/.test(r.text));
    const found = await until(async () => (await by()).length === 2, 90000);
    const status = await until(async () => {
      const t = await alice.page.locator("#drc-panel .erc-status").innerText();
      return /version/.test(t) && t;
    }, 10000);
    await show(alice, "sch");
    await ev(alice, () => window.sharedcopper.project.ercPanel.show());
    await alice.page.locator("#sch-erc button", { hasText: "Run ERC" }).click();
    const sheet = await until(async () => (await by("#sch-erc")).length === 1 && by("#sch-erc"), 60000);
    await alice.page.screenshot({ path: join(out, "findings-sheet.png") });
    const windows = await ev(alice, () => window.windows);
    const ends = await until(async () => !(await alive(alice, "test.checks")), 5000);
    step("G13 it checks with DRC and ERC", { board: !!found && /error/.test(status || ""), schematic: /No datasheet/.test(sheet?.[0]?.text), "without a window": windows === 0, ends: !!ends }, { status, sheet, windows });
    await show(alice, "board");
  }

  if (runs("G14")) {
    execFileSync(process.execPath, ["pack.mjs", "example"], { cwd: join(root, "plugins") });
    const had = await tracks(alice);
    const menu = (label) => alice.page.locator(".popup-menu [role=menuitem]", { hasText: label }).click();
    await alice.page.click("#doc-menu-btn");
    await menu("Plugins…");
    await alice.page.locator(".plugins-install input[webkitdirectory]").setInputFiles(join(root, "plugins/example/dist"));
    await alice.page.locator(".plugin-ask button", { hasText: "Turn on" }).click();
    await until(async () => /turned on/.test(await alice.page.locator(".plugins-status").innerText()), 5000);
    await alice.page.locator(".plugins-dialog .dialog-head button").click();
    await alice.page.click("#doc-menu-btn");
    await menu("Thin Tracks");
    const says = (re) => until(async () => re.test(await saying(alice)) && saying(alice), 15000);
    const first = await says(/thinner/);
    await alice.page.locator(PANEL).getByRole("textbox", { name: "Thinner than" }).fill("5 mm");
    const all = await says(new RegExp(`^${had} tracks`));
    const press = (label) => alice.page.locator(`${PANEL} button`, { hasText: label }).click();
    await press("Select");
    const count = () => ev(alice, () => window.sharedcopper.collab.tool.selection.length);
    await until(async () => (await count()) === had, 5000);
    const selected = await count();
    const before = await canUndo(alice);
    await press("Widen");
    const none = await says(/^0 tracks/);
    const edits = (await canUndo(alice)) - before;
    const undone = await undo(alice);
    const back = await says(new RegExp(`^${had} tracks`));
    const now = await saying(alice);
    await close(alice);
    step("G14 the guide's example", { runs: !!first, finds: had > 1 && !!all, selects: selected === had, widens: !!none, "one edit": edits === 1 && !!back }, { first, all, had, selected, none, edits, undone, back, now });
  }

  step("no page errors", { none: !pageErrors.length }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
