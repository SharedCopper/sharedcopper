// SPDX-License-Identifier: AGPL-3.0-or-later
// M12 c end to end: a footprint library as a live document (app/src/library/, server/src/library-docs.ts) with the
// document server (data dir) and headless Chromium pages: Alice and Bob in one library, Vera who may only view. The
// project is KiCad's complex_hierarchy demo with a library of the test's added (libs/Parts.pretty: a through-hole
// footprint, a surface-mount one, and one from an old KiCad).
//   T1  Open in Manage Footprint Libraries opens the library in a new tab: its footprints, one drawn, each as itself
//   T2  Bob opens it too: each sees where the other is
//   T3  new (with a name taken or no file's refused), duplicate, rename: both have the same document
//   T4  undo and redo are one's own
//   T5  a footprint deleted after asking, and back with one undo
//   T6  the edits reach the project's files on their own as one import; a file whose footprint nobody changed keeps
//       every byte; the board keeps its footprints
//   T7  files changed, added, and taken away outside come into the open document as one change
//   T8  git: the edits as a commit by their author, with only their files; a pushed file arrives in the open editors
//   T9  the server killed between the edit and its write-out: nothing lost, and written once after the start
//   T10 History: the versions, one restored for everyone, and undone
//   T11 a footprint copied, and pasted into the library
//   T12 Vera sees it all and can change nothing, in the page or through the socket
//   T13 KiCad's own libraries: read-only, a small and a big one; a library that isn't there says so
//   T14 Alice's own library opens from the dialog; an edit is in her file, and nobody else can open it
//   T15 phone width (390 px)
//   T16 a library's last footprint can't be deleted; the library deleted from the project: the open pages say so
//
//   node footprint-editor.mjs <library-editor.mjs's arguments>
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { testAccount } from "../../server/test/test-org.ts";
import {
  action, api, base, closed, context, converge, crashed, createProject, dataDir, demo, dialog, ev, fileOf, fill, finish, git,
  has, importLog, listed, openLibrary, out, pageErrors, pick, picture, ready, renderer, row, runs, settled, shown, site,
  sleep, start, status, step, stop, submit, until, unzipSync, upload, viewer, watch, WRITE_AFTER_MS, written, PROJECT,
} from "./library-harness.mjs";

const LIBRARY = "libs/Parts.pretty";

// ---- The library
const id = (n) => `(uuid "00000000-0000-4000-8000-${String(n).padStart(12, "0")}")`;
const font = "(effects (font (size 1 1) (thickness 0.15)))";
const fields = (name, n) => `(property "Reference" "REF**" (at 0 -3 0) (layer "F.SilkS") ${id(n)} ${font})
\t(property "Value" "${name}" (at 0 3 0) (layer "F.Fab") ${id(n + 1)} ${font})`;
/** A footprint of KiCad 9's: @a pads of @a type, 2.54 mm apart, and a line. */
const footprint = (name, description, type, pads, n) => `(footprint "${name}"
\t(version 20241229) (generator "pcbnew") (generator_version "9.0") (layer "F.Cu")
\t(descr "${description}")
\t(tags "smoke ${type}")
\t${fields(name, n)}
\t(attr ${type === "smd" ? "smd" : "through_hole"})
\t(fp_line (start -2 -2) (end 2 -2) (stroke (width 0.12) (type solid)) (layer "F.SilkS") ${id(n + 2)})
${Array.from({ length: pads }, (_, i) =>
  type === "smd"
    ? `\t(pad "${i + 1}" smd rect (at ${i * 2.54} 0) (size 1.2 1.6) (layers "F.Cu" "F.Mask" "F.Paste") ${id(n + 3 + i)})`
    : `\t(pad "${i + 1}" thru_hole circle (at ${i * 2.54} 0) (size 1.7 1.7) (drill 1) (layers "*.Cu" "*.Mask") ${id(n + 3 + i)})`,
).join("\n")}
)
`;
/** One as KiCad 6 wrote it: "tstamp"s, and texts for its fields. */
const OLD = `(footprint "OldPart" (version 20211014) (generator pcbnew) (layer "F.Cu")
  (tedit 5F1B2A3C)
  (descr "from an old KiCad")
  (attr smd)
  (fp_text reference "REF**" (at 0 -2) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))) (tstamp 11111111-0000-4000-8000-000000000001))
  (fp_text value "OldPart" (at 0 2) (layer "F.Fab") (effects (font (size 1 1) (thickness 0.15))) (tstamp 11111111-0000-4000-8000-000000000002))
  (pad "1" smd roundrect (at 0 0) (size 2 1) (layers "F.Cu" "F.Paste" "F.Mask") (roundrect_rratio 0.25) (tstamp 11111111-0000-4000-8000-000000000003))
)
`;
const FILES = {
  [`${LIBRARY}/Header.kicad_mod`]: footprint("Header", "a pin header", "tht", 4, 100),
  [`${LIBRARY}/Chip.kicad_mod`]: footprint("Chip", "a chip resistor", "smd", 2, 200),
  [`${LIBRARY}/OldPart.kicad_mod`]: OLD,
};
const inLibrary = async () =>
  (await api("")).files
    .map((f) => f.path)
    .filter((p) => p.startsWith(`${LIBRARY}/`))
    .map((p) => p.slice(LIBRARY.length + 1).replace(/\.kicad_mod$/, ""))
    .sort();
const part = (name) => fileOf(`${LIBRARY}/${name}.kicad_mod`);
/** What there is to do with a footprint of a library that's only read. */
const LOOKS = "Copy";
/** The project's page with Manage Footprint Libraries open. */
async function manageLibraries(ctx, name) {
  const project = watch(name, await ctx.newPage());
  await project.page.goto(`${base}${site.projectUrl}?name=Alice&renderer=${renderer}`);
  await project.page.waitForFunction(() => window.sharedcopper?.project?.pane?.view?.camera && window.sharedcopper.project.session, null, { timeout: 180000 });
  await project.page.click("#doc-menu-btn");
  await project.page.click('[role="menuitem"]:has-text("Manage Footprint Libraries")');
  return project;
}
const DIALOG = "#footprint-libraries-dialog";
/** What a socket of @a p's gets when it says hello to @a doc, and then what @a then sends. */
const socketTo = (p, doc, name, remove = null) =>
  ev(p, ([doc, name, remove]) =>
    new Promise((resolve) => {
      const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/collab`);
      const got = [];
      ws.onopen = () => ws.send(JSON.stringify({ t: "hello", doc, clientId: crypto.randomUUID(), name, color: "#888888" }));
      ws.onmessage = (m) => {
        const msg = JSON.parse(m.data);
        got.push(msg.t);
        if (msg.t === "welcome" && remove) ws.send(JSON.stringify({ t: "ops", gid: crypto.randomUUID(), baseSeq: msg.seq, ops: [{ kind: "remove", kiid: remove }], sentAt: Date.now() }));
        if (msg.t === "reject" || (msg.t === "welcome" && !remove)) ws.close();
      };
      ws.onclose = () => resolve(got);
      setTimeout(() => ws.close(), 10000);
    }), [doc, name, remove]);

try {
  const table = String((await demo())["fp-lib-table"]).replace(/\)\s*$/, `  (lib (name "Parts")(type "KiCad")(uri "\${KIPRJMOD}/${LIBRARY}")(options "")(descr ""))\n)\n`);
  await createProject(LIBRARY, { ...FILES, "fp-lib-table": table }, "sharedcopper.fplibdoc.v1");

  // T1 from the project's dialog
  const aliceCtx = await context("Alice");
  await aliceCtx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  let alice;
  {
    const project = await manageLibraries(aliceCtx, "Alice (project)");
    const link = project.page.locator(`${DIALOG} a.lib-open[aria-label^="Open Parts "]`);
    await link.waitFor({ state: "visible", timeout: 60000 });
    const label = await link.getAttribute("aria-label");
    await project.page.locator(DIALOG).screenshot({ path: join(out, "open-link.png") });
    const [tab] = await Promise.all([aliceCtx.waitForEvent("page"), link.click()]);
    site.libraryUrl = new URL(tab.url() === "about:blank" ? await link.getAttribute("href") : tab.url(), base).pathname;
    alice = watch("Alice", tab);
    // (The link carries no renderer: the page draws with the test's from its own address)
    await tab.goto(`${base}${site.libraryUrl}?name=Alice&renderer=${renderer}`);
    await ready(alice);
    await project.page.close();
    const names = await listed(alice);
    const first = await shown(alice);
    const pictures = {};
    const facts = {};
    for (const name of names) {
      await pick(alice, name);
      pictures[name] = await picture(alice);
      facts[name] = await alice.page.textContent("#part-info .lib-facts");
      await alice.page.screenshot({ path: join(out, `page-${name}.png`) });
    }
    await alice.page.fill("#part-filter", "tht");
    const filtered = await listed(alice);
    await alice.page.fill("#part-filter", "");
    step("T1 Open in the dialog opens the library: its footprints, one drawn, each as itself", {
      label: /footprint editor \(new tab\)/.test(label),
      url: site.libraryUrl.endsWith(`/-/footprints/${LIBRARY}`),
      title: (await alice.page.textContent("#library-name")) === "Parts",
      names: names.join() === "Chip,Header,OldPart",
      first: first === "Chip",
      drawn: new Set(Object.values(pictures)).size === names.length,
      facts: /Pads\s*4/.test(facts.Header) && /Through hole/.test(facts.Header) && /SMD/.test(facts.Chip) && /a chip resistor/.test(facts.Chip),
      filtered: filtered.join() === "Header",
      address: new URL(alice.page.url()).searchParams.get("footprint") === "OldPart",
      nothingWritten: (await written()).length === 0,
    }, { label, libraryUrl: site.libraryUrl, names, first, facts, filtered });
  }

  // T2 together
  const bob = await openLibrary("Bob", { url: `${site.libraryUrl}?footprint=Header` });
  {
    const opened = await shown(bob);
    const here = (p, name, who) =>
      p.page.waitForFunction(([n, w]) => [...document.querySelectorAll("#parts [role=option]")].some((r) => r.querySelector(".lib-part-name").textContent === n && r.querySelector(`.lib-part-peers [aria-label="${w} is here"]`)), [name, who], { timeout: 15000 }).then(() => true, () => false);
    const seen = await here(alice, "Header", "Bob");
    await pick(alice, "Chip");
    const moved = await here(bob, "Chip", "Alice");
    step("T2 Bob opens it at a footprint: each sees which footprint the other has open", {
      opened: opened === "Header",
      seen,
      moved,
      converged: await converge([alice, bob]),
    }, { opened });
  }

  // T3 whole footprints
  if (runs("T3")) {
    const refused = async (name) => {
      await fill(alice, "Name", name);
      await submit(alice);
      const says = await until(async () => {
        const text = await alice.page.textContent(`${dialog} .dlg-error`);
        return text !== last && text;
      }, 15000);
      return (last = says);
    };
    let last = "";
    await alice.page.click("#part-new");
    const asked = await alice.page.locator(`${dialog} label.field`).count();
    const taken = await refused("chip");
    await alice.page.locator(dialog).screenshot({ path: join(out, "new.png") });
    const bad = await refused("Sensor/A");
    await fill(alice, "Name", "Sensor-A");
    await submit(alice);
    await closed(alice);
    await has(bob, "Sensor-A");
    const added = await shown(alice);
    const fresh = await picture(alice);
    await alice.page.screenshot({ path: join(out, "page-new.png") });
    await pick(bob, "Header");
    await action(bob, "Duplicate");
    await has(alice, "Header_copy");
    const copied = await until(async () => (await shown(bob)) === "Header_copy");
    await pick(alice, "Chip");
    await action(alice, "Rename…");
    const note = await alice.page.textContent(dialog);
    await fill(alice, "Name", "Resistor");
    await submit(alice);
    await closed(alice);
    await has(bob, "Resistor");
    await pick(bob, "Resistor");
    const same = (await picture(alice)) === (await picture(bob));
    step("T3 new, duplicate, and rename reach everyone; a name in use, in any case, or that no file can have is refused", {
      asked: asked === 1,
      taken: /already has a footprint named Chip/.test(taken),
      bad: /These characters can't be in/.test(bad),
      added: added === "Sensor-A" && !!fresh,
      copied,
      note: /placed on boards.* keep the old name/.test(note),
      names: (await listed(bob)).join() === "Header,Header_copy,OldPart,Resistor,Sensor-A",
      same,
      converged: await converge([alice, bob]),
    }, { asked, taken, bad, added, note, names: await listed(bob) });
  }

  // T4 undo
  if (runs("T4")) {
    await bob.page.click("#fit");
    await bob.page.keyboard.press("Control+z");
    await has(alice, "Header_copy", false);
    const others = await listed(alice);
    await alice.page.click("#undo");
    await has(bob, "Chip");
    await alice.page.click("#redo");
    await has(bob, "Resistor");
    await bob.page.keyboard.press("Control+Shift+z");
    await has(alice, "Header_copy");
    step("T4 undo and redo are one's own", {
      others: others.join() === "Header,OldPart,Resistor,Sensor-A",
      names: (await listed(alice)).join() === "Header,Header_copy,OldPart,Resistor,Sensor-A",
      converged: await converge([alice, bob]),
    }, { others });
  }

  // T5 deleted
  if (runs("T5")) {
    await pick(bob, "Resistor");
    await pick(alice, "Resistor");
    const was = await picture(bob);
    await action(alice, "Delete…");
    const safe = await ev(alice, () => document.activeElement?.textContent);
    await action(alice, "Cancel");
    const kept = (await listed(alice)).includes("Resistor");
    await action(alice, "Delete…");
    await action(alice, "Delete");
    await has(bob, "Resistor", false);
    const says = await status(bob);
    const next = await until(async () => (await shown(bob)) !== null && (await shown(bob)) !== "Resistor");
    await alice.page.click("#undo");
    await has(bob, "Resistor");
    await pick(bob, "Resistor");
    step("T5 a footprint deleted, after asking, while someone else looks at it; one undo brings it back", {
      safe: safe === "Cancel",
      kept,
      says: /Resistor was deleted/.test(says),
      next,
      back: (await picture(bob)) === was,
      converged: await converge([alice, bob]),
    }, { safe, says });
  }

  // T6 the project's files
  if (runs("T6")) {
    const early = (await written()).length;
    const board = (await api("")).files.find((f) => f.path.endsWith(".kicad_pcb"));
    const t0 = Date.now();
    const log = await until(async () => (await written()).length > early && written(), WRITE_AFTER_MS + 25000);
    const waited = Date.now() - t0;
    const names = await inLibrary();
    const made = await part("Sensor-A");
    // A download has an edit made a moment ago
    await pick(alice, "Sensor-A");
    await action(alice, "Duplicate");
    await has(bob, "Sensor-A_copy");
    await settled(alice);
    const res = await fetch(`${base}/api/projects/${site.projectId}/download?format=native`);
    const zip = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const now = (await api("")).files.find((f) => f.path.endsWith(".kicad_pcb"));
    await writeFile(join(out, "Sensor-A.kicad_mod"), made);
    const lastWrite = (await written()).at(-1);
    step("T6 the edits are written to the project's files as one import, for KiCad 10, and before a download; what nobody changed keeps every byte", {
      written: Array.isArray(log) && log.length === early + 1,
      names: names.join() === "Header,Header_copy,OldPart,Resistor,Sensor-A",
      version: /\(version 20260206\)/.test(made) && /^\(footprint "Sensor-A"/.test(made),
      untouched: (await part("OldPart")) === OLD && (await part("Header")) === FILES[`${LIBRARY}/Header.kicad_mod`],
      renamed: /^\(footprint "Resistor"/.test(await part("Resistor")) && /"Value" "Chip"|"Value" "Resistor"/.test(await part("Resistor")),
      download: !!zip[`${PROJECT}/${LIBRARY}/Sensor-A_copy.kicad_mod`],
      author: lastWrite?.author === "Alice",
      board: JSON.stringify(now) === JSON.stringify(board),
      noReload: !(await Promise.all([alice, bob].map((p) => ev(p, () => window.__same !== true)))).some(Boolean),
      sameDocument: await converge([alice, bob]),
    }, { waited, names, made: made.slice(0, 300), log, lastWrite });
  }

  // T7 the files changed from outside, with an edit not written yet
  if (runs("T7")) {
    await pick(bob, "Sensor-A_copy");
    await action(bob, "Rename…");
    await fill(bob, "Name", "Bobs");
    await submit(bob);
    await closed(bob);
    await has(alice, "Bobs");
    await settled(bob);
    const n0 = (await importLog()).length;
    const was = await ev(alice, () => window.sharedcopperLibrary.editor.rows.map((r) => [r.name, r.kiid]));
    const sent = await upload(
      {
        [`${LIBRARY}/Header.kicad_mod`]: FILES[`${LIBRARY}/Header.kicad_mod`].replace("a pin header", "a pin header, changed"),
        [`${LIBRARY}/Imported.kicad_mod`]: footprint("Imported", "from a file", "smd", 3, 300),
      },
      [`${LIBRARY}/Header_copy.kicad_mod`],
    );
    await Promise.all([alice, bob].flatMap((p) => [has(p, "Imported"), has(p, "Header_copy", false)]));
    await pick(alice, "Header");
    const changed = await until(async () => /a pin header, changed/.test(await alice.page.textContent("#part-info")), 10000);
    const now = new Map(await ev(alice, () => window.sharedcopperLibrary.editor.rows.map((r) => [r.name, r.kiid])));
    const log = await importLog();
    step("T7 files changed, added, and removed come into the open document: Bob's edit was written first, and footprints keep their identity", {
      sent: sent.status === 200,
      changed,
      imports: log.length === n0 + 2 && log.at(-2).source === "Library edits" && log.at(-2).author === "Bob",
      theirs: (await listed(bob)).includes("Bobs"),
      same: was.every(([name, kiid]) => name === "Header_copy" || now.get(name) === kiid),
      converged: await converge([alice, bob]),
    }, { status: sent.status, body: sent.body, log: log.slice(n0) });
  }

  // T8 git
  if (runs("T8")) {
    await writeFile(join(out, "gitconfig"), "[init]\n\tdefaultBranch = master\n");
    await pick(alice, "Imported");
    await action(alice, "Rename…");
    await fill(alice, "Name", "ForGit");
    await submit(alice);
    await closed(alice);
    await settled(alice);
    const clone = join(out, "clone");
    await git(out, "clone", "-q", `${base}${site.projectUrl}.git`, clone);
    const inClone = (await readdir(join(clone, LIBRARY))).sort();
    const commits = (await git(clone, "log", "--format=%x01%an%x09%s", "--name-status", "--", LIBRARY)).split("\x01").map((c) => c.trim()).filter(Boolean);
    const old = await readFile(join(clone, LIBRARY, "OldPart.kicad_mod"), "utf8");
    const edits = commits.filter((c) => c.startsWith("Alice\t") && /ForGit/.test(c));
    await writeFile(join(clone, LIBRARY, "Pushed.kicad_mod"), footprint("Pushed", "from git", "tht", 2, 400));
    await rm(join(clone, LIBRARY, "Bobs.kicad_mod"));
    await git(clone, "add", "-A", LIBRARY);
    await git(clone, "commit", "-q", "-m", "A footprint from git");
    await git(clone, "push", "-q", "origin", "HEAD");
    const arrived = await Promise.all([alice, bob].flatMap((p) => [has(p, "Pushed"), has(p, "Bobs", false)])).then(() => true, () => false);
    // Nothing came back the other way: the editors' document is what was pushed
    await git(clone, "fetch", "-q");
    const ahead = (await git(clone, "log", "--format=%s", "HEAD..origin/HEAD", "--", LIBRARY)).trim();
    step("T8 git has the edits as a commit by their author with only the files they changed, and a push arrives in the open editors", {
      inClone: inClone.includes("ForGit.kicad_mod") && !inClone.includes("Imported.kicad_mod"),
      author: edits.length === 1,
      onlyTheirs: edits.length === 1 && !/OldPart|Header|Resistor/.test(edits[0]),
      untouched: old === OLD,
      arrived,
      settled: ahead === "",
      converged: await converge([alice, bob]),
    }, { inClone, commits, ahead });
  }

  // T9 the server dies before the write-out
  if (runs("T9")) {
    const n0 = (await written()).length;
    await pick(bob, "ForGit");
    await action(bob, "Duplicate");
    await has(alice, "ForGit_copy");
    await settled(bob);
    await stop("SIGKILL");
    const offline = await alice.page.waitForFunction(() => /Reconnecting/.test(document.getElementById("sync").textContent), null, { timeout: 30000 }).then(() => true, () => false);
    await start();
    const back = await Promise.all([alice, bob].map((p) => p.page.waitForFunction(() => window.sharedcopperLibrary?.session.connected, null, { timeout: 60000 }))).then(() => true, () => false);
    // (Killed before it was written, and written by the new server: once)
    const log = await until(async () => (await written()).length > n0 && written(), WRITE_AFTER_MS + 40000);
    await sleep(1500);
    step("T9 the server killed before the edit was written to the file: nothing lost, and written once after it starts", {
      offline,
      back,
      kept: (await listed(alice)).includes("ForGit_copy") && (await listed(bob)).includes("ForGit_copy"),
      once: Array.isArray(log) && (await written()).length === n0 + 1,
      file: (await inLibrary()).includes("ForGit_copy"),
      converged: await converge([alice, bob]),
    }, { n0, now: (await written()).length });
  }

  // T10 history
  if (runs("T10")) {
    await bob.page.click("#history summary");
    await bob.page.waitForSelector("#history .lib-version", { timeout: 30000 });
    const text = await bob.page.textContent("#history .lib-versions");
    await bob.page.locator("#history").screenshot({ path: join(out, "history.png") });
    const last = bob.page.locator("#history .lib-version").last();
    await last.locator('button[aria-label^="Restore the version"]').click();
    const asks = await bob.page.textContent("#history .lib-confirm");
    const before = await listed(alice);
    await bob.page.click('#history .lib-actions button:text-is("Restore")');
    const restored = await until(async () => (await listed(alice)).length !== before.length);
    const old = await listed(alice);
    await bob.page.click("#undo");
    const undone = await until(async () => (await listed(alice)).join() === before.join());
    step("T10 History lists the versions in words; an old one restored reaches everyone, and one undo takes it back", {
      words: /Added [A-Z]/.test(text) && /Renamed \S+ to \S+/.test(text) && !/1 footprint/.test(text) && !/ item/.test(text),
      authors: /Alice/.test(text) && /Bob/.test(text),
      asks: /for everyone/.test(asks),
      restored: restored === true && !old.includes("ForGit"),
      undone,
      converged: await converge([alice, bob]),
    }, { text: text.slice(0, 900), old, before });
  }

  // T11 the clipboard
  if (runs("T11")) {
    await row(alice, "Header").click();
    await alice.page.keyboard.press("Control+c");
    const copied = await until(async () => /Copied Header/.test(await status(alice)), 10000);
    const text = await ev(alice, () => navigator.clipboard.readText());
    await alice.page.keyboard.press("Control+v");
    const pasted = await has(bob, "Header_copy").then(() => true, () => false);
    // On the canvas too, where there's nothing of its own to paste into
    await alice.page.hover("#canvas");
    await alice.page.keyboard.press("Control+v");
    const again = await until(async () => (await listed(bob)).filter((n) => n.startsWith("Header_")).length === 2);
    const names = await listed(bob);
    await ev(alice, () => navigator.clipboard.writeText("nothing of KiCad's"));
    await row(alice, "Header").click();
    await alice.page.keyboard.press("Control+v");
    const refused = await until(async () => /no footprint on the clipboard/.test(await status(alice)), 10000);
    step("T11 a footprint copied as KiCad's text, and pasted under a name of its own", {
      copied,
      text: /^\(footprint "Header"/.test(text),
      pasted,
      again,
      refused,
      converged: await converge([alice, bob]),
    }, { names, text: text.slice(0, 200), status: await status(alice) });
  }

  // T12 a viewer
  if (runs("T12")) {
    const vera = testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer" });
    const ctx = await viewer(vera);
    const p = await openLibrary("Vera", { ctx });
    await pick(p, "Header");
    const controls = await ev(p, () => ({ badge: !document.getElementById("view-only").hidden, add: document.getElementById("part-new").hidden, undo: document.getElementById("undo").hidden, actions: [...document.querySelectorAll("#part-info .lib-actions button")].map((b) => b.textContent).join() }));
    const before = await listed(alice);
    const kiid = await ev(p, () => window.sharedcopperLibrary.editor.current.kiid);
    const edit = await ev(p, (kiid) => window.sharedcopperLibrary.editor.edit({ op: "delete", kiid }), kiid);
    // Past the page's own checks: the server must refuse too
    const socket = await socketTo(p, `lib:${site.projectId}/${LIBRARY}`, "Vera", kiid);
    const bad = await upload({ [`${LIBRARY}/Vera.kicad_mod`]: footprint("Vera", "", "smd", 1, 500) }, [], { headers: { cookie: vera.cookie } });
    await ctx.close();
    step("T12 a viewer sees the library and can't change it: in the page, through the socket, or with a file", {
      badge: controls.badge,
      controls: controls.add && controls.undo && controls.actions === LOOKS,
      edit: /read-only/.test(edit),
      socket: socket.includes("welcome") && socket.includes("reject"),
      upload: bad.status === 403,
      unchanged: (await listed(alice)).join() === before.join(),
      converged: await converge([alice, bob]),
    }, { controls, edit, socket, status: bad.status });
  }

  // T13 KiCad's own
  if (runs("T13")) {
    const root = site.libraryUrl.slice(0, site.libraryUrl.indexOf("/-/"));
    const look = async (query) => {
      const t0 = Date.now();
      const p = await openLibrary("Alice", { ctx: aliceCtx, url: `${root}/-/footprints?${query}` });
      return { p, ms: Date.now() - t0 };
    };
    const { p, ms } = await look("kicad=Resistor_SMD&footprint=R_0603_1608Metric");
    const at = await shown(p);
    const r = await picture(p);
    await p.page.screenshot({ path: join(out, "kicad.png") });
    await pick(p, "R_2512_6332Metric");
    const c = await picture(p);
    const controls = await ev(p, () => ({ badge: document.getElementById("official").hidden ? "" : document.getElementById("official").textContent, add: document.getElementById("part-new").hidden, actions: [...document.querySelectorAll("#part-info .lib-actions button")].map((b) => b.textContent).join(), history: document.getElementById("history").hidden }));
    await p.page.close();
    // One of the biggest
    const big = await look("kicad=Package_QFP");
    const count = (await listed(big.p)).length;
    await big.p.page.close();
    const missing = watch("Alice (missing)", await aliceCtx.newPage());
    await missing.page.goto(`${base}${root}/-/footprints?kicad=NoSuch`);
    await missing.page.waitForFunction(() => /Couldn't open/.test(document.getElementById("placeholder")?.textContent), null, { timeout: 60000 });
    const noKicad = await missing.page.textContent("#placeholder");
    const noFile = await aliceCtx.request.get(`${base}${root}/-/footprints/libs/NoSuch.pretty`);
    // (A symbol library's address with the footprints' page, too)
    const otherKind = await aliceCtx.request.get(`${base}${root}/-/footprints/complex_hierarchy.kicad_sym`);
    await missing.page.close();
    step("T13 KiCad's libraries open to look at: read-only, drawn, a big one too; a library that isn't there says so", {
      at: at === "R_0603_1608Metric",
      drawn: r !== c,
      controls: /read-only/.test(controls.badge) && controls.add && controls.actions === LOOKS && controls.history,
      big: count > 100 && big.ms < 60000,
      noKicad: /no footprint library named NoSuch/.test(noKicad),
      noFile: noFile.status() === 404 && otherKind.status() === 404,
    }, { at, ms, count, bigMs: big.ms, controls, noKicad, noFile: noFile.status(), otherKind: otherKind.status() });
  }

  // T14 one's own
  if (runs("T14")) {
    const MINE = "libs/Mine.pretty";
    const mineTable = `(fp_lib_table\n  (version 7)\n  (lib (name "Mine")(type "KiCad")(uri "\${SHAREDCOPPER_USER_LIBS}/${MINE}")(options "")(descr ""))\n)\n`;
    const saved = await ev(alice, async ([files]) => {
      const form = new FormData();
      for (const [path, text] of Object.entries(files)) form.append("files", new Blob([text]), path.split("/").pop());
      form.append("paths", JSON.stringify(Object.keys(files)));
      return (await fetch("/api/me/libraries", { method: "POST", body: form })).status;
    }, [{ "fp-lib-table": mineTable, [`${MINE}/Lone.kicad_mod`]: footprint("Lone", "a footprint of Alice's", "smd", 2, 600) }]);
    const project = await manageLibraries(aliceCtx, "Alice (own)");
    await project.page.click(`${DIALOG} [role=radio]:has-text("All My Projects")`);
    const link = project.page.locator(`${DIALOG} a.lib-open[aria-label^="Open Mine "]`);
    const href = await link.waitFor({ state: "visible", timeout: 60000 }).then(() => link.getAttribute("href"), () => null);
    await project.page.close();
    const mine = await openLibrary("Alice", { ctx: aliceCtx, url: href ?? "/settings/footprints/Mine.pretty" });
    await action(mine, "Duplicate");
    await has(mine, "Lone_copy");
    await settled(mine);
    const mineFiles = () => ev(mine, async () => (await (await fetch("/api/me/libraries?contents=1")).json()).files.map((f) => f.path));
    const file = await until(async () => (await mineFiles()).includes(`${MINE}/Lone_copy.kicad_mod`), WRITE_AFTER_MS + 25000);
    const { user } = await ev(mine, async () => (await fetch("/api/me/libraries")).json());
    await mine.page.close();
    const page = watch("Bob (not his)", await bob.ctx.newPage());
    await page.page.goto(`${base}/settings/footprints/Mine.pretty`);
    const says = await until(async () => /have a library named Mine\./.test(await page.page.textContent("#placeholder")), 60000);
    const socket = await socketTo(page, `ulib:${user}/${MINE}`, "Bob");
    await page.page.close();
    step("T14 Alice's own library opens from the dialog, and an edit reaches her file; nobody else can open it", {
      saved: saved === 200,
      href: href === "/settings/footprints/Mine.pretty",
      file,
      says,
      socket: !socket.includes("welcome"),
    }, { saved, href, socket });
  }

  // T15 phone width
  if (runs("T15")) {
    const phone = await openLibrary("Alice", { url: `${site.libraryUrl}?footprint=OldPart`, context: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } });
    const fit = await ev(phone, () => {
      const canvas = document.getElementById("canvas").getBoundingClientRect();
      const cut = [...document.querySelectorAll("header button, header a, #part-new, #part-filter, #part-paste, #part-info button")]
        .filter((e) => e.offsetParent && (e.getBoundingClientRect().right > innerWidth + 1 || e.getBoundingClientRect().left < -1))
        .map((e) => e.id || e.textContent);
      return { scroll: document.documentElement.scrollWidth, width: innerWidth, canvas: [canvas.width, canvas.height], cut };
    });
    await phone.page.screenshot({ path: join(out, "phone.png"), fullPage: true });
    await row(phone, "Header").scrollIntoViewIfNeeded();
    await row(phone, "Header").tap();
    const picked = await until(async () => (await shown(phone)) === "Header", 15000);
    await phone.ctx.close();
    step("T15 phone width: nothing is cut off, the canvas has room, and a tap picks a footprint", {
      scroll: fit.scroll <= fit.width + 1,
      canvas: fit.canvas[0] >= 300 && fit.canvas[1] >= 200,
      cut: fit.cut.length === 0,
      picked,
    }, fit);
  }

  // T16 the last footprint, and the library gone
  if (runs("T16")) {
    const remove = () =>
      ev(alice, async () => {
        const { editor } = window.sharedcopperLibrary;
        let error = "";
        while (!error && editor.rows.length) {
          const n = editor.rows.length;
          error = await editor.edit({ op: "delete", kiid: editor.rows[0].kiid });
          await editor.refresh();
          if (!error && editor.rows.length === n) return "nothing was deleted";
        }
        return error;
      });
    const error = await remove();
    const left = await listed(alice);
    const same = await converge([alice, bob]);
    // (The files of the others go first: the upload may only remove what's there)
    await until(async () => (await inLibrary()).length === 1);
    const sent = await upload({}, await api("").then(({ files }) => files.map((f) => f.path).filter((p) => p.startsWith(`${LIBRARY}/`))));
    const says = await Promise.all([alice, bob].map((p) => until(async () => /removed from the project/.test(await p.page.textContent("#placeholder")) && p.page.locator("#placeholder").isVisible(), 20000)));
    const editable = await ev(alice, () => window.sharedcopperLibrary.editor.editable);
    await alice.page.screenshot({ path: join(out, "deleted.png") });
    await sleep(WRITE_AFTER_MS + 2000);
    step("T16 the last footprint stays; the library deleted from the project: the open pages say so and stop editing, and it doesn't come back", {
      last: /at least one footprint/.test(error) && left.length === 1 && same,
      sent: sent.status === 200,
      says: says.every((s) => s === true),
      stopped: editable === false,
      stays: (await inLibrary()).length === 0,
    }, { error, left, status: sent.status, body: sent.body, says, editable });
  }
  step("no page had an uncaught error", { none: pageErrors.length === 0 }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
