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
// Usage: as library-editor.mjs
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
  ev(p, ([action, script, permissions, id]) => void window.sharedcopper.plugins.run({ manifest: { identifier: id, name: "Test Plugin", description: "", runtime: "web", main: "main.js", permissions, actions: [] }, allowed: permissions, script: async () => script }, action), [action, script, permissions, id]);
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
        "saving isn't for plugins": /^bad-request/.test(other.save),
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
    const off = await review(null);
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
        "not a schematic's": t.code === "bad-request" && /review/.test(t.error),
      },
      { r, e, cards, note, author, t, on: on.status, said: alice.said.slice(-4) },
    );
    await close(alice);
  }

  if (runs("G7")) {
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

  step("no page errors", { none: !pageErrors.length }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
