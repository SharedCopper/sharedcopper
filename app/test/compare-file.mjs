// SPDX-License-Identifier: AGPL-3.0-or-later
// Compare with File… (app/src/collab/compare-file.ts, server/src/session.ts compareFile()) on KiCad's complex_hierarchy
// demo, with Alice (who edits and compares) and Bob:
//   F1  the project's own zip right after the upload: nothing differs, and the bar says so
//   F2  the board as it was uploaded, after a part moved and a track went: one changed, one removed from its side of the
//       comparison, the live board on the canvas; nothing is changed, and Bob sees nothing of it
//   F3  Back to live clears it
//   F4  a sheet under another name, after a value changed on it: it is found by its id, and the change is listed under
//       the sheet
//   F5  a zip of the whole project, its root sheet renamed, inside another directory: both documents, side by side
//   F6  a file of something else is refused with a reason, and so is one KiCad can't read; the page goes on
//   F7  someone who can only view it compares, too
// Usage: as library-editor.mjs
import { join } from "node:path";
import { testAccount } from "../../server/test/test-org.ts";
import { base, context, crashed, createDemo, dataDir, demo, ev, finish, out, pageErrors, PROJECT, renderer, runs, site, step, until, viewer, watch, zipSync } from "./library-harness.mjs";

async function open(name, o = {}, ctx) {
  const p = watch(name, await (ctx ?? (await context(name, o))).newPage());
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}&view=board`);
  await p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.project?.session?.connected, null, { timeout: 180000 });
  return p;
}
const seqs = (p) =>
  ev(p, async () => {
    const { collab, project } = window.sharedcopper;
    await Promise.all([collab.session.settled(20000), project.session.settled(20000)]);
    return [collab.session.serverSeq, project.session.serverSeq];
  });
/** Choose files as from the menu. */
async function choose(p, files) {
  await p.page.locator("#doc-menu-btn").click();
  const [chooser] = await Promise.all([p.page.waitForEvent("filechooser"), p.page.getByRole("menuitem", { name: "Compare with File…" }).click()]);
  await chooser.setFiles(files.map(([name, data]) => ({ name, mimeType: "application/octet-stream", buffer: Buffer.from(data) })));
}
const bar = (p, of) => p.page.locator(`${of === "sch" ? "#sch-canvas" : "#stage"} .history-bar:visible`);
/** What a canvas's bar says once the comparison is on it, and what the panel lists. */
async function compared(p, of) {
  await bar(p, of).locator(".history-bar-counts").waitFor({ timeout: 60000 });
  return ev(
    p,
    (of) => {
      const root = document.querySelector(of === "sch" ? "#sch-canvas" : "#stage");
      const history = (of === "sch" ? window.sharedcopper.project : window.sharedcopper.collab).history;
      const text = (e) => e?.textContent.trim().replace(/\s+/g, " ") ?? "";
      const { plan } = history.planView;
      return {
        title: text(root.querySelector(".history-bar strong")),
        counts: text(root.querySelector(".history-bar-counts")),
        buttons: [...root.querySelectorAll(".history-bar button")].map(text),
        diff: plan.diff.filter((d) => !d.follows).map((d) => `${d.change} ${d.label}${d.sheet ? ` (${d.sheet})` : ""}`),
        kiids: plan.diff.map((d) => d.kiid),
        ms: plan.ms,
        live: history.subject.shown === history.subject.live,
        shapes: history.lastDiff.shapes,
      };
    },
    of,
  );
}
const back = async (p, of) => {
  await bar(p, of).getByRole("button", { name: "Back to live" }).click();
  await until(async () => !(await bar(p, of).count()));
};
const status = (p) => ev(p, () => document.querySelector("#status").textContent);

let alice, bob;
try {
  await createDemo(PROJECT);
  const files = await demo();
  const board = Buffer.from(files[`${PROJECT}.kicad_pcb`]);
  const sheets = Object.keys(files).filter((f) => f.endsWith(".kicad_sch"));
  const root = `${PROJECT}.kicad_sch`;
  const sub = sheets.find((f) => f !== root);
  const zipOf = (entries) => zipSync(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, new Uint8Array(v)])));
  alice = await open("Alice");
  bob = await open("Bob");

  if (runs("F1")) {
    const before = await seqs(alice);
    const had = await ev(alice, () => window.sharedcopper.views.mode);
    await choose(alice, [[`${PROJECT}.zip`, zipOf(files)]]);
    const b = await compared(alice, "board");
    const sch = await ev(alice, () => window.sharedcopper.project.history.planView?.plan?.diff ?? null);
    await alice.page.screenshot({ path: join(out, "f1.png") });
    const mode = await ev(alice, () => window.sharedcopper.views.mode);
    step("F1 the project's own zip: nothing differs", { said: b.counts === "No differences", title: b.title === `Changes from ${PROJECT}.zip to live`, "the page stays": mode === had && !sch, unchanged: (await seqs(alice)).join() === before.join() }, { b, mode, sch });
    await back(alice, "board");
  }

  // ---- Alice moves a part, deletes a track, and changes a value on the sub-sheet
  const items = (p) => ev(p, async () => (await window.sharedcopper.collab.list("PCB_TRACK")).map((t) => t.kiid));
  const track = (await items(alice))[0];
  const part = await ev(alice, async () => (await window.sharedcopper.collab.list("FOOTPRINT")).find((f) => f.ref === "C201").kiid);
  await ev(
    alice,
    async ([part, track]) => {
      const { client, collab } = window.sharedcopper;
      await collab.session.edit(() => client.request("sharedcopper.edit.v1.Delete", { kiids: [track] }));
      await collab.moveBy([part], 5e6, 0);
    },
    [part, track],
  );
  const symbol = await ev(alice, async () => (await window.sharedcopper.project.findSymbols(["C201"]))[0].uuid);
  await ev(
    alice,
    (kiid) => window.sharedcopper.project.session.edit(() => window.sharedcopper.client.request("sharedcopper.schedit.v1.SetProps", { kiid, values: { Value: "33uF" } })),
    symbol,
  );

  if (runs("F2")) {
    const before = await seqs(alice);
    await choose(alice, [["from-mail.kicad_pcb", board]]);
    const b = await compared(alice, "board");
    await alice.page.screenshot({ path: join(out, "f2.png") });
    step(
      "F2 the board as it was: the part changed, the track removed",
      {
        title: b.title === "Changes from from-mail.kicad_pcb to live",
        part: b.diff.includes("changed C201"),
        track: b.kiids.includes(track) && b.diff.filter((d) => d.startsWith("removed ")).length === 1,
        "nothing else": b.diff.length === 2,
        "the live board is shown": b.live,
        drawn: b.shapes > 0,
        "only looking": b.buttons.join() === "Zoom to changes,Back to live",
        unchanged: (await seqs(alice)).join() === before.join() && !(await bar(bob, "board").count()),
      },
      { b },
    );
    await back(alice, "board");
    const shapes = await ev(alice, () => window.sharedcopper.collab.history.planView);
    step("F3 Back to live clears it", { "no comparison": shapes === null, "edits again": !!(await until(() => ev(alice, () => !window.sharedcopper.collab.session.locked), 5000)) });
  }

  if (runs("F4")) {
    await choose(alice, [["sent back.kicad_sch", files[sub]]]);
    const c = await compared(alice, "sch");
    await alice.page.screenshot({ path: join(out, "f4.png") });
    step(
      "F4 a sheet under another name is found by its id",
      {
        title: c.title === "Changes from sent back.kicad_sch to live",
        "the change, and only it": c.diff.length === 1 && c.kiids[0] === symbol && c.diff[0].startsWith("changed ") && c.diff[0].endsWith(`(${sub})`),
        "the live schematic is shown": c.live,
        "the schematic is on screen": await alice.page.locator("#sch-canvas").isVisible(),
        "listed under its sheet": (await alice.page.locator("#sch-history-body .history-places button").count()) === 1,
      },
      { c },
    );
    await back(alice, "sch");
  }

  if (runs("F5")) {
    // (another directory in the zip, KiCad's backup beside it, and the root sheet named otherwise)
    const other = { "old/backup.kicad_sch": files[root], [`old/${sub}`]: files[sub], "old/backup.kicad_pcb": board, "old/_autosave-backup.kicad_pcb": Buffer.from("junk") };
    await choose(alice, [["old.zip", zipOf(other)]]);
    const [b, c] = [await compared(alice, "board"), await compared(alice, "sch")];
    await alice.page.screenshot({ path: join(out, "f5.png") });
    step(
      "F5 a zip of the project: both documents, side by side",
      { board: b.diff.length === 2 && b.title.includes("old.zip"), schematic: c.diff.length === 1 && c.kiids[0] === symbol, split: await ev(alice, () => window.sharedcopper.views.mode === "split") },
      { b, c },
    );
    await back(alice, "board");
    await back(alice, "sch");
  }

  if (runs("F7")) {
    const vera = await open("Vera", {}, await viewer(testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer" })));
    await choose(vera, [["from-mail.kicad_pcb", board]]);
    const b = await compared(vera, "board");
    const nobody = await fetch(`${base}/api/projects/${site.projectId}/schematic/history/compare`, { method: "POST", body: new FormData(), headers: { cookie: "" } }).then((r) => r.status);
    step("F7 someone who can only view it compares, too", { compared: b.diff.length === 2, "not without an account": [401, 404].includes(nobody) }, { b, nobody });
  }

  if (runs("F6")) {
    const said = async (name, data, pattern) => {
      await choose(alice, [[name, data]]);
      await until(async () => pattern.test(await status(alice)), 20000);
      return status(alice);
    };
    const other = await said("other.kicad_sch", '(kicad_sch (version 20250114) (generator "eeschema") (uuid "11111111-2222-4333-8444-555555555555") (paper "A4"))', /Couldn't compare/);
    const broken = await said("broken.kicad_pcb", "(kicad_pcb (version 2025", /couldn't read/);
    const empty = await said("notes.zip", zipOf({ "readme.txt": Buffer.from("hello") }), /file was found/);
    step("F6 files of something else are refused with a reason", { other: other.includes("other.kicad_sch doesn't match a sheet of this schematic"), broken: broken.includes("KiCad couldn't read broken.kicad_pcb"), empty: empty.includes("No .kicad_pcb or .kicad_sch file was found"), "the page goes on": await ev(alice, () => window.sharedcopper.collab.session.connected) }, { other, broken, empty });
  }
  step("no page errors", { none: !pageErrors.length }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
