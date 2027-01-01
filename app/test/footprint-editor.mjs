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
//   P1  Add SMD Pad and Add Through-Hole Pad: pads with the next numbers where the clicks are, turned with R
//   P2  a pad dragged (the others see it on the way), moved with M, turned, and flipped; a box; Delete; undo
//   P3  Pad Properties, and the panel, on one pad at the same time: both changes stay; Push Pad Properties
//   P4  the clipboard: pads into another footprint, Cut, and Duplicate and Increment
//   P5  the pad table: cells, a pad added and one deleted, CSV out and in, someone else's edit meanwhile; one undo
//   P6  Renumber Pads: clicks, a number given back, a drag, Esc, and Enter
//   P7  the grid (N) and the Measure Tool; a pad resized by a corner
//   K1  the pointer shows the tool, what a click does to the selection, a move, and a corner
//   G1  lines, a rectangle on another layer picked in the layers panel, and a circle by its key; a layer hidden
//   G2  text with its dialog, changed again with E; a dimension from the toolbar's menu
//   G3  graphics imported from a file, and a reference image
//   G4  a rule area: its dialog, its outline, and its properties changed
//   G5  a pad edited as graphic shapes: its new shape, an undo that ends it, and another footprint picked meanwhile
//   G6  the anchor: everything moves the other way
//   G7  the menu's commands: two lines with a round corner, mirrored; a rule area in a rectangle's place; two pads
//       swapped (Alt+S)
//   G8  Trim Shape: a line cut off at the one that crosses it
//   G9  the lasso around a pad, and that pad's number up; a rule area at right angles, a corner of it in the table; a
//       barcode
//   G10 Flip View: a pad picked where it is seen, and turned as seen; pads as outlines, and without their numbers; for Alice alone
//   D1  Footprint Properties, and someone else's change meanwhile; what is refused
//   D2  3D models, one embedded, with their offsets; an extruded body
//   D3  net ties, jumper groups, a stackup, and private layers
//   D4  the Footprint Checker goes to what it lists, and follows changes
//   D5  Cleanup Graphics: four lines are a rectangle
//   T12 Vera sees it all and can change nothing, in the page or through the socket
//   T13 KiCad's own libraries: read-only, a small and a big one; a library that isn't there says so
//   T14 Alice's own library opens from the dialog; an edit is in her file, and soon in another tab's Add Footprint, whose
//       link opens the footprint; nobody else can open it
//   T17 a new version of her library's files comes into the open document, and History has both; removed, the page says so
//   T15 phone width (390 px); a pad placed and one selected by touch
//   T16 a library's last footprint can't be deleted; the library deleted from the project: the open pages say so
//
//   node footprint-editor.mjs <library-editor.mjs's arguments>
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { testAccount } from "../../server/test/test-org.ts";
import {
  action, allowClipboard, api, at, clipboardText, engine, putOnClipboard, base, clickAt, closed, context, converge, crashed, createProject, dataDir, demo, dialog, dragBetween, ev, fileOf, fill, finish, git,
  has, importLog, listed, MM, moveTo, openLibrary, out, pageErrors, pick, picture, pointerIs, ready, renderer, row, runs, settled, shown, site,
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
const LOOKS = "Footprint Properties…,Footprint Checker,Find Symbols…,Copy,Save a Copy…,Export Image…";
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

// ---- Pads
/** KiCad's text as lists of lists and strings. */
function parse(text) {
  const stack = [[]];
  for (const [token, quoted] of text.matchAll(/\(|\)|"((?:[^"\\]|\\.)*)"|[^\s()"]+/g)) {
    if (token === "(") stack.push([]);
    else if (token === ")") stack.at(-2).push(stack.pop());
    else stack.at(-1).push(quoted ?? token);
  }
  return stack[0][0];
}
const all = (list, key) => list.filter((e) => Array.isArray(e) && e[0] === key);
/** The pads of the footprint @a name in @a p's own copy of the library, by number (mm, y down). */
const padsOf = async (p, name) => {
  const save = await ev(p, () =>
    window.sharedcopperLibrary.session.exclusive(async () => (await window.sharedcopperLibrary.client.request("sharedcopper.fplibdoc.v1.Save", {})).save),
  );
  const file = parse(JSON.parse(save).files[`${name}.kicad_mod`] ?? "()");
  return (file[0] === "footprint" ? file : (all(file, "footprint")[0] ?? [])).slice(1).filter((e) => e[0] === "pad")
    .map((pad) => {
      const [, number, type, shape] = pad;
      const values = (key) => all(pad, key)[0]?.slice(1) ?? [];
      const [x, y, angle = 0] = values("at").map(Number);
      return { number, type, shape, x, y, angle, size: values("size").map(Number), layers: values("layers") };
    })
    .sort((a, b) => a.number.localeCompare(b.number, "en", { numeric: true }) || a.x - b.x || a.y - b.y);
};
const padIn = async (p, name, number) => (await padsOf(p, name)).find((x) => x.number === number);
const numbers = async (p, name) => (await padsOf(p, name)).map((x) => x.number).join();
/** Each pad's number and place: "1 -1,0; 2 1,0". */
const places = async (p, name) => (await padsOf(p, name)).map((x) => `${x.number} ${x.x},${x.y}`).join("; ");
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const selects = (p, n) => until(() => ev(p, (k) => window.sharedcopperLibrary.tools.select.selection.length === k, n), 10000);
const deselect = (p) => ev(p, () => window.sharedcopperLibrary.tools.select.cancel());
const toolIs = (p, tool) => until(async () => (await ev(p, () => window.sharedcopperLibrary.tools.tool)) === tool, 10000);
/** Something follows @a p's pointer, or nothing does. */
const moving = (p, yes) => until(() => ev(p, (y) => !!window.sharedcopperLibrary.tools.select.keyboardDragging === y, yes), 10000);
async function pickPad(p, name, number) {
  const pad = await padIn(p, name, number);
  await deselect(p);
  await clickAt(p, pad.x, pad.y);
  if (!(await selects(p, 1))) {
    const state = await ev(p, () => ({ selection: window.sharedcopperLibrary.tools.select.selection, moving: window.sharedcopperLibrary.tools.select.keyboardDragging, menu: document.querySelector('[role="menu"]')?.textContent }));
    throw new Error(`${p.name}: pad ${number} of ${name} wasn't selected: ${JSON.stringify({ pad, pads: await places(p, name), ...state })}`);
  }
  return pad;
}
/** A property of the selection, typed into the panel. */
async function property(p, name, value) {
  const input = p.page.locator(`#item-info input[data-prop="${name}"]`);
  await input.fill(value);
  await input.press("Enter");
}
/** A footprint of @a count pads, pasted into the library, and shown to everyone in @a pages. */
async function makeFootprint(pages, name, type, count, n) {
  const error = await ev(pages[0], (text) => window.sharedcopperLibrary.editor.edit({ op: "paste", text }), footprint(name, "pads to edit", type, count, n));
  if (error) throw new Error(`${name}: ${error}`);
  for (const p of pages) {
    await has(p, name);
    await pick(p, name);
  }
}
/** The items of a kind ("fp_line") in the footprint @a name, in @a p's own copy: each as its values by key, sorted. */
const itemsOf = async (p, name, kind) => {
  const save = await ev(p, () =>
    window.sharedcopperLibrary.session.exclusive(async () => (await window.sharedcopperLibrary.client.request("sharedcopper.fplibdoc.v1.Save", {})).save),
  );
  const file = parse(JSON.parse(save).files[`${name}.kicad_mod`] ?? "()");
  const list = file[0] === "footprint" ? file : (all(file, "footprint")[0] ?? []);
  return all(list, kind)
    .map((e) => ({ text: e.slice(1).filter((x) => typeof x === "string").at(-1) ?? "", ...Object.fromEntries(e.filter(Array.isArray).map(([k, ...v]) => [k, v.length === 1 ? v[0] : v])) }))
    .sort((a, b) => JSON.stringify([a.start, a.at, a.layer]).localeCompare(JSON.stringify([b.start, b.at, b.layer])));
};
const count = async (p, name, kind) => (await itemsOf(p, name, kind)).length;
const counts = (p, name, kind, n) => until(async () => (await count(p, name, kind)) === n);
/** The layer new graphics go on, by the panel. */
const activeLayer = (p) => ev(p, () => document.querySelector('#layers .lib-layer-name[aria-pressed="true"]')?.textContent);
const pickLayer = async (p, name) => {
  await p.page.click(`#layers button.lib-layer-name:has(span:text-is("${name}"))`);
  return until(async () => (await activeLayer(p)) === name, 10000);
};
const drawingIs = (p, busy) => until(() => ev(p, (b) => !!window.sharedcopperLibrary.tools.drawing.state.inProgress === b, busy), 10000);
/** Back to selecting, whatever is in use. */
async function selecting(p) {
  for (let i = 0; i < 4 && (await ev(p, () => window.sharedcopperLibrary.tools.tool)) !== ""; i++) {
    await p.page.keyboard.press("Escape");
    await ev(p, () => window.sharedcopperLibrary.tools.drawing.idle());
  }
  return toolIs(p, "");
}
const TEXT = "#text-props";
const AREA = "#zone-props";
const IMPORT = "#import-gfx";
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="4mm" height="2mm" viewBox="0 0 4 2"><path d="M0 0H4V2H0Z" fill="none" stroke="black" stroke-width="0.1"/></svg>`;
/** 100 x 60 pixels, a checkerboard. */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAGQAAAA8CAIAAAAfXYiZAAAAgUlEQVR42u3YMQ0AMAgEQORUUxVXSXXUAelGCEdYf7ntP256a5/kp2UDFixYsGDBggULFqxyLBz/WViwYMGCBQsWLFiw6rFw6IawYMGCBQsWLFiwbPC6ISxYsGDBggULFixYNnjdEBYsWLBgwYIFCxYsHLohLFiwYMGCBQsWrEbZB0hHs9OiXkD2AAAAAElFTkSuQmCC";
const PAD = "#pad-properties";
const CLEANUP = "#cleanup-graphics";
const PROPS = "#footprint-properties";
const props = (p) => p.page.locator(PROPS);
const radio = (p, group, name) => props(p).getByRole("radiogroup", { name: group }).getByRole("radio", { name, exact: true }).click();
const propsPage = (p, page) => radio(p, "Pages", page);
const textbox = (p, name) => props(p).getByRole("textbox", { name, exact: true });
const propsError = (p) => props(p).locator(".dlg-error").textContent();
async function openProps(p, page) {
  await action(p, "Footprint Properties…");
  await opened(p, PROPS);
  if (page) await propsPage(p, page);
}
async function okProps(p) {
  await p.page.click(`${PROPS} button[type=submit]`);
  await shut(p, PROPS);
}
/** What Footprint Properties reads of a footprint. */
const readProps = (p, name) =>
  ev(p, async (n) => {
    const { editor, client, session } = window.sharedcopperLibrary;
    const { kiid } = editor.rows.find((r) => r.name === n);
    return session.exclusive(() => client.request("sharedcopper.fplibdoc.v1.Properties", { op: "get", kiid }));
  }, name);
const TABLE = "#pad-table";
const RENUMBER = "#renumber-pads";
const opened = (p, id) => p.page.waitForSelector(`${id}[open]`, { timeout: 15000 });
const shut = (p, id) => p.page.waitForFunction((i) => !document.querySelector(`${i}[open]`), id, { timeout: 15000 });
const drawButton = (name) => `#canvas-draw [aria-label="${name}"]`;
const toolButton = (name) => `#canvas-tools button:text-is("${name}")`;
/** The toolbar over the canvas, and what is beside it. */
const barOf = (p) => ev(p, () => [...document.querySelectorAll("#canvas-draw button")].filter((b) => b.offsetParent).map((b) => b.ariaLabel).join());
const besideOf = (p) => ev(p, () => [...document.querySelectorAll("#canvas-tools > *")].filter((e) => e.offsetParent).map((e) => e.textContent).join());
const hint = (p) => ev(p, () => [...document.querySelectorAll(".draw-hint-text")].filter((e) => e.offsetParent).map((e) => e.textContent).join(" "));

try {
  const table = String((await demo())["fp-lib-table"]).replace(/\)\s*$/, `  (lib (name "Parts")(type "KiCad")(uri "\${KIPRJMOD}/${LIBRARY}")(options "")(descr ""))\n)\n`);
  await createProject(LIBRARY, { ...FILES, "fp-lib-table": table }, "sharedcopper.fplibdoc.v1");

  // T1 from the project's dialog
  const aliceCtx = await context("Alice");
  await allowClipboard(aliceCtx);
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
    const text = await clipboardText(alice);
    await alice.page.keyboard.press("Control+v");
    const pasted = await has(bob, "Header_copy").then(() => true, () => false);
    // On the canvas too, where there's nothing of its own to paste into
    await alice.page.hover("#canvas");
    await alice.page.keyboard.press("Control+v");
    const again = await until(async () => (await listed(bob)).filter((n) => n.startsWith("Header_")).length === 2);
    const names = await listed(bob);
    await putOnClipboard(alice, "nothing of KiCad's");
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

  // P1 pads placed
  if (runs("P1")) {
    await alice.page.click("#part-new");
    await fill(alice, "Name", "Pads");
    await submit(alice);
    await closed(alice);
    await has(bob, "Pads");
    await pick(bob, "Pads");
    await until(async () => (await shown(alice)) === "Pads");
    const bar = await barOf(alice);
    const beside = await besideOf(alice);
    await alice.page.click(drawButton("Add SMD Pad"));
    const on = await alice.page.getAttribute(drawButton("Add SMD Pad"), "aria-pressed");
    await moveTo(alice, -1, 0);
    const says = await until(async () => /Add SMD Pad: Click to place the pad/.test(await hint(alice)) && hint(alice), 10000);
    const early = (await padsOf(bob, "Pads")).length;
    await clickAt(alice, -1, 0);
    const one = await until(async () => (await places(bob, "Pads")) === "1 -1,0");
    // The next one follows the pointer, turned
    await moveTo(alice, 1, 0);
    await alice.page.keyboard.press("r");
    await clickAt(alice, 1, 0);
    const two = await until(async () => (await places(bob, "Pads")) === "1 -1,0; 2 1,0");
    await alice.page.screenshot({ path: join(out, "add-pads.png") });
    await alice.page.keyboard.press("Escape");
    const off = (await toolIs(alice, "")) && (await hint(alice)) === "";
    await alice.page.click(drawButton("Add Through-Hole Pad"));
    await clickAt(alice, 0, 1);
    await until(async () => (await numbers(bob, "Pads")) === "1,2,3");
    await alice.page.keyboard.press("Escape");
    await toolIs(alice, "");
    const pads = await padsOf(bob, "Pads");
    const facts = await until(async () => /Pads\s*3/.test(await bob.page.textContent("#part-info .lib-facts")), 10000);
    await alice.page.click("#undo");
    const undone = await until(async () => (await numbers(bob, "Pads")) === "1,2");
    await alice.page.click("#redo");
    await until(async () => (await numbers(bob, "Pads")) === "1,2,3");
    step("P1 pads go where the clicks are, with the next numbers; R turns the one that follows the pointer; undo", {
      bar: bar.startsWith("Select,Lasso Select,Add Pad,Add Through-Hole Pad,Add SMD Pad,Add NPTH Pad,Add Paste Aperture Pad,Draw Rule Areas,Draw Lines,") && bar.endsWith(",Measure Tool"),
      beside: beside === "Pad Table…,Renumber Pads…,Grid: 0.5 mm",
      on: on === "true",
      says: !!says,
      early: early === 0,
      one,
      two,
      off,
      smd: pads[0]?.type === "smd" && pads[0].layers.includes("F.Cu") && !pads[0].layers.includes("B.Cu"),
      turned: pads[1]?.angle === 90 && pads[0].angle === 0,
      tht: pads[2]?.type === "thru_hole" && pads[2].layers.includes("*.Cu"),
      facts,
      undone,
      converged: await converge([alice, bob]),
    }, { bar, beside, says, pads });
  }

  // P2 select and move
  if (runs("P2")) {
    await makeFootprint([alice, bob], "Move", "smd", 3, 700);
    const before = await pickPad(bob, "Move", "1");
    const panel = await until(async () => (await bob.page.locator("#item-info").isVisible()) && bob.page.textContent("#item-info"), 10000);
    // 1 mm left and 1.5 mm down, and a little: it lands on the grid
    let seen = false;
    await dragBetween(bob, [0, 0], [-1.05, 1.45], async () => {
      seen = await until(() => ev(alice, () => [...window.sharedcopperLibrary.session.peers.values()].some((q) => q.presence.drag?.kiids.length === 1)), 10000);
    });
    const dragged = await until(async () => /^1 -1,1\.5;/.test(await places(alice, "Move")));
    const at1 = await padIn(alice, "Move", "1");
    // M, then Esc: back where it was. M and R, then a click
    await bob.page.keyboard.press("m");
    await moving(bob, true);
    await moveTo(bob, 1, 1);
    await bob.page.keyboard.press("Escape");
    await moving(bob, false);
    const kept = same(await padIn(bob, "Move", "1"), at1);
    await moveTo(bob, -1, 1.5);
    await bob.page.keyboard.press("m");
    await moving(bob, true);
    await moveTo(bob, 0, 1);
    await bob.page.keyboard.press("r");
    await clickAt(bob, 0, 1);
    await moving(bob, false);
    await until(async () => (await padIn(alice, "Move", "1")).angle === 90);
    const turned = await padIn(alice, "Move", "1");
    await bob.page.keyboard.press("f");
    const flipped = await until(async () => (await padIn(alice, "Move", "1")).layers.includes("B.Cu"));
    await bob.page.keyboard.press("Control+z");
    const back = await until(async () => same(await padIn(alice, "Move", "1"), turned));
    // A box around the other two, and Delete
    await deselect(bob);
    await dragBetween(bob, [1.4, -1.2], [6, 1.2]);
    const boxed = await selects(bob, 2);
    const many = await until(async () => /^2 items/.test(await bob.page.textContent("#item-info")), 10000);
    await bob.page.screenshot({ path: join(out, "pads-selected.png") });
    await bob.page.keyboard.press("Delete");
    const gone = await until(async () => (await numbers(alice, "Move")) === "1");
    await bob.page.keyboard.press("Control+z");
    const again = await until(async () => (await numbers(alice, "Move")) === "1,2,3");
    // Held still for a while, and dragged then: a pad, and a box
    await deselect(bob);
    const third = await padIn(alice, "Move", "3");
    await dragBetween(bob, [third.x, third.y], [third.x + 1, third.y], undefined, 800);
    const held = await until(async () => Math.abs((await padIn(alice, "Move", "3")).x - third.x - 1) <= 0.25, 10000);
    await bob.page.keyboard.press("Control+z");
    const putBack = await until(async () => (await padIn(alice, "Move", "3")).x === third.x);
    await deselect(bob);
    await dragBetween(bob, [1.4, -1.2], [6, 1.2], undefined, 800);
    const heldBox = await selects(bob, 2);
    step("P2 a pad dragged lands on the grid, and the others see it on the way; M, R, F, and Esc; a box and Delete; undo", {
      panel: /Pad Properties…/.test(panel) && /Pad Number/.test(panel) && !/Net/.test(panel),
      seen,
      dragged,
      kept,
      turned: turned.x === 0 && turned.y === 1,
      flipped,
      back,
      boxed,
      many,
      gone,
      again,
      held,
      putBack,
      heldBox,
      converged: await converge([alice, bob]),
    }, { panel: String(panel).slice(0, 500), before, at1, turned });
  }

  // P3 one pad's properties, from both sides
  if (runs("P3")) {
    await makeFootprint([alice, bob], "Both", "smd", 2, 750);
    await deselect(alice);
    const c = await at(alice, 0, 0);
    await alice.page.mouse.dblclick(c.x, c.y);
    await opened(alice, PAD);
    const text = await alice.page.textContent(PAD);
    await alice.page.locator(PAD).screenshot({ path: join(out, "pad-properties.png") });
    // Bob, in the panel meanwhile
    await pickPad(bob, "Both", "1");
    await property(bob, "Size X", "2");
    const theirs = await until(async () => (await padIn(alice, "Both", "1")).size[0] === 2);
    await alice.page.fill(`${PAD} [data-control=number]`, "A1");
    await alice.page.locator(`${PAD} [data-control=number]`).blur();
    await alice.page.click(`${PAD} button[type=submit]`);
    await shut(alice, PAD);
    await until(async () => !!(await padIn(bob, "Both", "A1")));
    const now = await padIn(bob, "Both", "A1");
    // What only a board has isn't offered
    await alice.page.mouse.click(c.x, c.y, { button: "right" });
    const menu = await until(() => ev(alice, () => [...document.querySelectorAll("[role=menu] [role=menuitem]")].map((e) => e.textContent).join()), 10000);
    await alice.page.screenshot({ path: join(out, "pad-menu.png") });
    await alice.page.click('[role=menuitem]:has-text("Push Pad Properties to Other Pads")');
    const push = await until(async () => (await alice.page.locator("dialog[open]").count()) === 1 && alice.page.textContent("dialog[open]"), 10000);
    await alice.page.locator("dialog[open]").screenshot({ path: join(out, "push-pad.png") });
    // (The size is what differs)
    await alice.page.click('dialog[open] [role=switch]:has-text("different size")');
    await alice.page.click('dialog[open] button:has-text("Change Pads on Current Footprint")');
    await until(async () => (await alice.page.locator("dialog[open]").count()) === 0, 10000);
    const pushed = await until(async () => (await padsOf(bob, "Both")).every((p) => p.size[0] === 2));
    step("P3 Pad Properties and someone else's change of the same pad: both stay; Push Pad Properties", {
      noNet: !/Net name/.test(text),
      theirs,
      both: now?.size[0] === 2 && now.number === "A1",
      menu: /Pad Properties…/.test(menu) && /Duplicate and Increment/.test(menu),
      push: !/Identical/.test(push),
      pushed,
      converged: await converge([alice, bob]),
    }, { now, menu, push, pads: await padsOf(bob, "Both") });
  }

  // P4 the clipboard
  if (runs("P4")) {
    await makeFootprint([alice, bob], "From", "smd", 2, 800);
    await makeFootprint([alice, bob], "Into", "smd", 1, 850);
    await pick(alice, "From");
    await deselect(alice);
    await dragBetween(alice, [-1.2, -1.3], [4, 1.3]);
    await selects(alice, 2);
    await alice.page.keyboard.press("Control+c");
    const text = await until(async () => {
      const t = await clipboardText(alice);
      return t.includes("(pad ") && t;
    }, 10000);
    await pick(alice, "Into");
    await moveTo(alice, 0, 1);
    await alice.page.keyboard.press("Control+v");
    const follows = await moving(alice, true);
    // (Clear of the canvas's edge, where the view pans)
    await clickAt(alice, 0, 1.5);
    const pasted = await until(async () => (await padsOf(bob, "Into")).length === 3);
    const into = await places(bob, "Into");
    await pickPad(alice, "Into", "1");
    await alice.page.keyboard.press("Control+Shift+d");
    await moving(alice, true);
    await clickAt(alice, -2, 0);
    const duplicated = await until(async () => (await padsOf(bob, "Into")).length === 4);
    const incremented = await numbers(bob, "Into");
    await pickPad(alice, "Into", "1");
    await alice.page.keyboard.press("Control+x");
    const cut = await until(async () => (await padsOf(bob, "Into")).length === 3);
    for (let i = 0; i < 3; i++) await alice.page.click("#undo");
    const back = await until(async () => (await padsOf(bob, "Into")).length === 1);
    step("P4 pads copied into another footprint follow the pointer until a click; Duplicate and Increment, and Cut; undo", {
      text: /^\(footprint "clipboard:|^\(kicad_pcb/.test(text),
      follows,
      pasted,
      duplicated,
      incremented: new Set(incremented.split(",")).size >= 3,
      cut,
      back,
      library: !(await listed(bob)).some((n) => /clipboard/.test(n)),
      converged: await converge([alice, bob]),
    }, { text: String(text).slice(0, 200), into, incremented });
  }

  // P5 the pad table
  if (runs("P5")) {
    await makeFootprint([alice, bob], "Table", "tht", 3, 900);
    const page = alice.page;
    const cell = (number, col) => page.locator(`${TABLE} tbody tr`, { has: page.locator(`td[data-col="0"]:text-is("${number}")`) }).locator(`td[data-col="${col}"]`);
    const reads = (number, col, text) => until(async () => (await cell(number, col).textContent()) === text, 10000);
    const rows = (n) => until(async () => (await page.locator(`${TABLE} tbody tr`).count()) === n, 10000);
    const enter = async (text) => {
      await page.locator(`${TABLE} input.ft-editor`).fill(text);
      await page.keyboard.press("Enter");
    };
    const openTable = async () => {
      await page.click(toolButton("Pad Table…"));
      await opened(alice, TABLE);
    };
    const ok = async () => {
      await page.click(`${TABLE} button[type=submit]`);
      await shut(alice, TABLE);
    };
    await openTable();
    const three = await rows(3);
    const head = await page.locator(`${TABLE} thead button`).allTextContents();
    await cell("2", 5).dblclick();
    await enter("2.2");
    const typed = await reads("2", 5, "2.2 mm");
    await cell("2", 2).focus();
    await page.keyboard.press("Enter");
    await page.click(`${TABLE} [role="menuitem"]:has-text("Oval")`);
    const chosen = await reads("2", 2, "Oval");
    // Meanwhile Bob moves the same pad
    await pickPad(bob, "Table", "2");
    await property(bob, "Position Y", "1");
    const theirs = await until(async () => (await padIn(alice, "Table", "2")).y === 1);
    const bobSays = [await status(bob), await bob.page.textContent("#item-info"), await bob.page.locator('#item-info input[data-prop="Position Y"]').inputValue(), await places(bob, "Table")];
    await page.click(`${TABLE} button:text-is("Add Pad")`);
    await enter("9");
    const added = await rows(4);
    await page.click(`${TABLE} [aria-label="Select pad 3"]`);
    await page.click(`${TABLE} button:text-is("Delete Pad")`);
    await rows(3);
    const summary = await page.locator(`${TABLE} .dlg-note`).first().textContent();
    await page.locator(TABLE).screenshot({ path: join(out, "pad-table.png") });
    const untouched = (await numbers(bob, "Table")) === "1,2,3";
    await ok();
    const applied = await until(async () => (await numbers(bob, "Table")) === "1,2,9");
    const merged = await padIn(bob, "Table", "2");
    // Out as CSV, and back in changed
    await openTable();
    await page.click(`${TABLE} summary:has-text("Import and export")`);
    const [download] = await Promise.all([page.waitForEvent("download"), page.click(`${TABLE} button:text-is("Download CSV")`)]);
    await download.saveAs(join(out, "Table.csv"));
    const csv = await readFile(join(out, "Table.csv"), "utf8");
    await page.click(`${TABLE} [role=switch]:has-text("Replace all pads")`);
    await page.setInputFiles(`${TABLE} input[type=file]`, { name: "Table.csv", mimeType: "text/csv", buffer: Buffer.from(csv.replace(/^("?)9("?),/m, "$1B7$2,")) });
    const says = await until(async () => {
      const notes = (await page.locator(`${TABLE} .dlg-note`).allTextContents()).join(" ");
      return /imported/.test(notes) && notes;
    });
    await page.locator(TABLE).screenshot({ path: join(out, "pad-table-csv.png") });
    await ok();
    const imported = await until(async () => (await numbers(bob, "Table")) === "1,2,B7");
    await page.click("#undo");
    const one = await until(async () => (await numbers(bob, "Table")) === "1,2,9");
    await page.click("#undo");
    const all = await until(async () => (await numbers(bob, "Table")) === "1,2,3");
    step("P5 the pad table: nothing changes until OK, which is one undo; someone else's edits stay; CSV out and in", {
      three,
      typed,
      chosen,
      theirs,
      added,
      summary: /3 pads/.test(summary) && /No duplicates/.test(summary),
      untouched,
      applied,
      merged: merged?.shape === "oval" && merged.size[0] === 2.2 && merged.y === 1,
      csv: csv.trim().split(/\r?\n/).length === 4,
      says: /3 pads imported/.test(says),
      imported,
      one,
      all,
      converged: await converge([alice, bob]),
    }, { bobSays, head, summary, merged, csv, says, now: await padsOf(bob, "Table") });
  }

  // P6 Renumber Pads
  if (runs("P6")) {
    await makeFootprint([alice, bob], "Number", "tht", 4, 950);
    const X = [0, 2.54, 5.08, 7.62];
    const box = (name) => alice.page.locator(RENUMBER).getByRole("textbox", { name, exact: true });
    const begin = async (prefix, first, by) => {
      await alice.page.click(toolButton("Renumber Pads…"));
      await opened(alice, RENUMBER);
      await box("Pad name prefix").fill(prefix);
      await box("First pad number").fill(first);
      await box("Numbering step").fill(by);
      await alice.page.click(`${RENUMBER} button[type=submit]`);
    };
    const next = (n) => until(async () => (await hint(alice)).includes(`Next: ${n}.`), 10000);
    await begin("P", "1", "0");
    const refused = await until(() => alice.page.textContent(`${RENUMBER} .dlg-error`));
    await alice.page.locator(RENUMBER).screenshot({ path: join(out, "renumber.png") });
    await box("Numbering step").fill("2");
    await alice.page.click(`${RENUMBER} button[type=submit]`);
    await shut(alice, RENUMBER);
    const p1 = await next("P1");
    await clickAt(alice, X[3], 0);
    const p3 = await next("P3");
    await clickAt(alice, X[2], 0);
    const p5 = await next("P5");
    // The first gives its number back, and the next pad gets it
    await clickAt(alice, X[3], 0);
    const freed = await next("P1");
    await clickAt(alice, X[0], 0);
    await next("P5");
    await alice.page.screenshot({ path: join(out, "renumbering.png") });
    const untouched = (await places(bob, "Number")) === "1 0,0; 2 2.54,0; 3 5.08,0; 4 7.62,0";
    await alice.page.keyboard.press("Enter");
    const done = await until(async () => (await places(bob, "Number")) === "2 2.54,0; 4 7.62,0; P1 0,0; P3 5.08,0");
    const off = await toolIs(alice, "");
    // A drag over them all, from the right; Esc leaves them, Done doesn't
    const over = async () => {
      await begin("", "1", "1");
      await next("1");
      await dragBetween(alice, [8.4, 0], [-0.6, 0]);
      return next("5");
    };
    const dragged = await over();
    await alice.page.keyboard.press("Escape");
    await toolIs(alice, "");
    const left = (await numbers(alice, "Number")) === "2,4,P1,P3";
    await over();
    await alice.page.click('#draw-hint button:text-is("Done")');
    const reversed = await until(async () => (await places(bob, "Number")) === "1 7.62,0; 2 5.08,0; 3 2.54,0; 4 0,0");
    await alice.page.click("#undo");
    const undone = await until(async () => (await numbers(bob, "Number")) === "2,4,P1,P3");
    step("P6 Renumber Pads: the pads clicked or dragged over get the numbers in that order, as one edit; a second click frees one; Esc", {
      refused: refused === "The numbering step must be 1 or more.",
      counts: p1 && p3 && p5,
      freed,
      untouched,
      done,
      off,
      dragged,
      left,
      reversed,
      undone,
      converged: await converge([alice, bob]),
    }, { refused, now: await places(bob, "Number") });
  }

  // K1 the pointer
  if (runs("K1")) {
    await makeFootprint([alice, bob], "Pointer", "smd", 1, 1900);
    const checks = {};
    const { keyboard, mouse } = alice.page;
    await moveTo(alice, -1.5, 1.5);
    checks.select = await pointerIs(alice, "select");
    for (const [key, name] of [["Shift", "add"], [engine === "webkit" ? "Meta" : "Control", "toggle"]]) {
      await keyboard.down(key);
      checks[key] = await pointerIs(alice, name);
      await keyboard.up(key);
    }
    for (const [tool, name] of [["line", "draw"], ["textBox", "text"], ["alignedDimension", "measure"], ["ruleArea", "zone"], ["measure", "measure"], ["pad", "cross"], ["anchor", "cross"]]) {
      await ev(alice, (t) => window.sharedcopperLibrary.tools.setTool(t), tool);
      checks[tool] = await pointerIs(alice, name);
      await ev(alice, () => window.sharedcopperLibrary.tools.setTool(""));
      checks[`${tool} over`] = await pointerIs(alice, "select");
    }
    await keyboard.down("Shift");
    await mouse.down();
    await moveTo(alice, -1.2, 1.2);
    checks["Shift box"] = await pointerIs(alice, "add");
    await mouse.up();
    await keyboard.up("Shift");
    await mouse.down({ button: "middle" });
    await moveTo(alice, -0.9, 1.5);
    checks.pan = await pointerIs(alice, "grabbing");
    await mouse.up({ button: "middle" });
    checks["pan over"] = await pointerIs(alice, "select");
    await pickPad(alice, "Pointer", "1");
    await until(() => ev(alice, () => window.sharedcopperLibrary.tools.select.pointEditor?.state.active), 10000);
    await moveTo(alice, 0.6, 0.8);
    checks.corner = await pointerIs(alice, "move");
    await moveTo(alice, 0, 0);
    checks["off it"] = await pointerIs(alice, "select");
    await keyboard.press("m");
    checks.M = await pointerIs(alice, "move");
    await keyboard.press("Escape");
    checks["M, Esc"] = await pointerIs(alice, "select");
    step("K1 the pointer shows the tool, what a click does to the selection, a move, and a corner", checks, { checks });
  }

  // P7 the grid, the ruler, and a pad's corners
  if (runs("P7")) {
    await makeFootprint([alice, bob], "Size", "smd", 1, 1000);
    const grid = () => alice.page.locator("#canvas-tools button[aria-haspopup=menu]").textContent();
    const g0 = await grid();
    await alice.page.hover("#canvas");
    await alice.page.keyboard.press("n");
    const g1 = await until(async () => (await grid()) !== g0 && grid(), 10000);
    await alice.page.keyboard.press("Shift+N");
    const g2 = await until(async () => (await grid()) === g0, 10000);
    // A size of one's own, from the menu, and out of the list again
    const gridMenu = async (item) => {
      await alice.page.locator("#canvas-tools button[aria-haspopup=menu]").click();
      await alice.page.locator('.popup-menu [role^="menuitem"]', { hasText: item }).click();
    };
    const custom = alice.page.locator("#custom-grid");
    await gridMenu("Custom…");
    await custom.getByLabel("Horizontal spacing").fill("0.8");
    await custom.getByRole("button", { name: "Use Grid" }).click();
    const g3 = await until(async () => (await grid()) === "Grid: 0.8 mm", 10000);
    await gridMenu("Custom…");
    await custom.locator('[data-grid="800000"]').click();
    await custom.getByRole("button", { name: "Cancel" }).click();
    await gridMenu(/^0\.5 mm/);
    const g4 = await until(async () => (await grid()) === g0, 10000);
    // The corner of a 1.2 x 1.6 pad, out by the grid
    await pickPad(alice, "Size", "1");
    const handles = await until(async () => {
      const { points } = await ev(alice, () => window.sharedcopperLibrary.tools.select.pointEditor?.state ?? { points: [] });
      return points.length >= 4 && points.length;
    }, 10000);
    await alice.page.screenshot({ path: join(out, "pad-handles.png") });
    await moveTo(alice, 0.6, 0.8);
    await until(() => ev(alice, () => window.sharedcopperLibrary.tools.select.pointEditor.hovered), 10000);
    await dragBetween(alice, [0.6, 0.8], [1, 1.5]);
    const resized = await until(async () => (await padIn(bob, "Size", "1")).size.join() !== "1.2,1.6");
    const pad = await padIn(bob, "Size", "1");
    await alice.page.keyboard.press("Control+z");
    const back = await until(async () => (await padIn(bob, "Size", "1")).size.join() === "1.2,1.6");
    await alice.page.keyboard.press("Control+Shift+M");
    const ruler = await toolIs(alice, "measure");
    const says = await hint(alice);
    await dragBetween(alice, [-1, -1], [1, 1]);
    await alice.page.screenshot({ path: join(out, "measure.png") });
    await alice.page.keyboard.press("Escape");
    await alice.page.keyboard.press("Escape");
    const off = await toolIs(alice, "");
    step("P7 N switches the grid, and Custom… adds a size; a pad is resized by its corner; the Measure Tool measures and changes nothing", {
      grid: g0 === "Grid: 0.5 mm" && g1 === "Grid: 0.25 mm" && g2,
      ownGrid: g3 && g4,
      handles: handles === 4,
      resized,
      back,
      ruler,
      says: /Measure Tool/.test(says),
      off,
      pads: (await numbers(bob, "Size")) === "1",
      converged: await converge([alice, bob]),
    }, { g0, g1, handles, pad, says });
  }

  // G1 shapes and layers
  if (runs("G1")) {
    await makeFootprint([alice, bob], "Draw", "smd", 2, 1100);
    const layer = await activeLayer(alice);
    await alice.page.click(drawButton("Draw Lines"));
    await clickAt(alice, -2, -2);
    await drawingIs(alice, true);
    const says = await hint(alice);
    await clickAt(alice, 2, -2);
    const one = await counts(bob, "Draw", "fp_line", 1);
    await clickAt(alice, 2, 2);
    await counts(bob, "Draw", "fp_line", 2);
    await alice.page.screenshot({ path: join(out, "draw-lines.png") });
    const off = await selecting(alice);
    const lines = await itemsOf(bob, "Draw", "fp_line");
    // On another layer
    const fab = await pickLayer(alice, "F.Fab");
    await alice.page.click(drawButton("Draw Rectangles"));
    await clickAt(alice, -1.5, -1.5);
    await drawingIs(alice, true);
    await clickAt(alice, 1.5, 1.5);
    await counts(bob, "Draw", "fp_rect", 1);
    await selecting(alice);
    const [rect] = await itemsOf(bob, "Draw", "fp_rect");
    // By its key, the pointer is the center
    await moveTo(alice, 0, 0);
    await alice.page.keyboard.press("Control+Shift+C");
    await toolIs(alice, "circle");
    await drawingIs(alice, true);
    await clickAt(alice, 0.5, 0);
    await counts(bob, "Draw", "fp_circle", 1);
    await selecting(alice);
    await alice.page.keyboard.press("Control+z");
    const undone = await counts(bob, "Draw", "fp_circle", 0);
    // Hidden here, and only here
    await deselect(alice);
    await alice.page.hover("#part-filter");
    await settled(alice);
    const all = await picture(alice);
    const theirs = await picture(bob);
    await alice.page.click('#layers [aria-label="Show F.Silkscreen"]');
    const hidden = await until(async () => (await picture(alice)) !== all, 10000);
    await alice.page.screenshot({ path: join(out, "layers.png") });
    const same = (await picture(bob)) === theirs;
    await alice.page.click('#layers [aria-label="Show F.Silkscreen"]');
    const back = await until(async () => (await picture(alice)) === all, 10000);
    await pickLayer(alice, "F.Silkscreen");
    step("G1 lines, and a rectangle on the layer picked in the panel; a tool by its key; undo; a layer hidden for this person only", {
      layer: layer === "F.Silkscreen",
      says: /Draw Lines: Click to place the next point/.test(says),
      one,
      off,
      lines: lines.length === 2 && lines.every((l) => l.layer === "F.SilkS") && lines.some((l) => l.start.join() === "-2,-2" && l.end.join() === "2,-2"),
      fab: fab && rect?.layer === "F.Fab" && rect.start.join() === "-1.5,-1.5" && rect.end.join() === "1.5,1.5",
      undone,
      free: (await count(bob, "Draw", "constraint")) === 0,
      hidden,
      same,
      back,
      converged: await converge([alice, bob]),
    }, { layer, says, lines, rect });
  }

  // G2 text and dimensions
  if (runs("G2")) {
    await makeFootprint([alice, bob], "Text", "smd", 2, 1200);
    await alice.page.click(drawButton("Draw Text"));
    await clickAt(alice, 1, 1.5);
    await opened(alice, TEXT);
    await alice.page.locator(TEXT).screenshot({ path: join(out, "text-properties.png") });
    await alice.page.fill(`${TEXT} .tp-text`, "Pin 1 is up");
    await alice.page.click(`${TEXT} button[type=submit]`);
    await shut(alice, TEXT);
    await clickAt(alice, 1, 1.5);
    const placed = await until(async () => (await itemsOf(bob, "Text", "fp_text")).some((t) => t.at.slice(0, 2).join() === "1,1.5"));
    await selecting(alice);
    await deselect(alice);
    await clickAt(alice, 1, 1.5);
    await selects(alice, 1);
    await alice.page.keyboard.press("e");
    await opened(alice, TEXT);
    const was = await alice.page.inputValue(`${TEXT} .tp-text`);
    await alice.page.fill(`${TEXT} .tp-text`, "Pin 2 is up");
    await alice.page.click(`${TEXT} button[type=submit]`);
    await shut(alice, TEXT);
    const text = () => itemsOf(bob, "Text", "fp_text").then((t) => JSON.stringify(t));
    const changed = await until(async () => (await text()).includes("Pin 2 is up"));
    // A dimension, in the toolbar's menu
    await deselect(alice);
    await alice.page.click(drawButton("Draw Dimensions"));
    const menu = await until(() => ev(alice, () => [...document.querySelectorAll("[role=menu] [role=menuitem]")].map((e) => e.dataset.label).join()), 10000);
    await alice.page.click('[role=menuitem]:has-text("Draw Orthogonal Dimensions")');
    await toolIs(alice, "orthogonalDimension");
    await clickAt(alice, -1, -1);
    await drawingIs(alice, true);
    await clickAt(alice, 1, -1);
    await clickAt(alice, 1, -2.5);
    const measured = await counts(bob, "Text", "dimension", 1);
    await alice.page.screenshot({ path: join(out, "dimension.png") });
    const pressed = await alice.page.getAttribute(drawButton("Draw Dimensions"), "aria-pressed");
    const off = await selecting(alice);
    step("G2 a text's dialog opens before it is placed, and again with E; a dimension from the toolbar's menu", {
      placed,
      was: was === "Pin 1 is up",
      changed,
      menu: menu.split(",").length === 5,
      measured,
      pressed: pressed === "true",
      off,
      converged: await converge([alice, bob]),
    }, { menu, texts: await text() });
  }

  // G3 files
  if (runs("G3")) {
    await makeFootprint([alice, bob], "Files", "smd", 1, 1300);
    await alice.page.click(drawButton("Import Graphics…"));
    await opened(alice, IMPORT);
    const chooser = alice.page.waitForEvent("filechooser", { timeout: 30000 });
    await alice.page.locator(`${IMPORT} button`, { hasText: "Choose File" }).click();
    await (await chooser).setFiles({ name: "logo.svg", mimeType: "image/svg+xml", buffer: Buffer.from(SVG) });
    await alice.page.waitForFunction((d) => document.querySelector(`${d} input[data-control="width"]`)?.value, IMPORT, { timeout: 120000 });
    await alice.page.locator(IMPORT).screenshot({ path: join(out, "import-graphics.png") });
    await alice.page.click(`${IMPORT} button[type=submit]`);
    await shut(alice, IMPORT);
    await toolIs(alice, "importGraphics");
    await clickAt(alice, 2, 2);
    const shapes = async () => (await Promise.all(["fp_line", "fp_poly", "fp_rect"].map((k) => count(bob, "Files", k)))).reduce((a, b) => a + b);
    const imported = await until(async () => (await shapes()) > 0);
    await selecting(alice);
    let pickers = 0;
    alice.page.on("filechooser", () => pickers++);
    const image = alice.page.waitForEvent("filechooser", { timeout: 30000 });
    await alice.page.click(drawButton("Place Reference Images"));
    await clickAt(alice, -2, -2);
    await (await image).setFiles({ name: "photo.png", mimeType: "image/png", buffer: Buffer.from(PNG, "base64") });
    await drawingIs(alice, true);
    await clickAt(alice, -2, -2);
    const pictured = await counts(bob, "Files", "image", 1);
    await alice.page.screenshot({ path: join(out, "import-image.png") });
    const off = await selecting(alice);
    // Convert to Outlines, from the panel
    const polys = await count(bob, "Files", "fp_poly");
    await clickAt(alice, -2, -2);
    await alice.page.getByRole("button", { name: "Convert to Outlines…" }).click();
    await opened(alice, "#image-outlines");
    await alice.page.locator("#image-outlines").screenshot({ path: join(out, "image-outlines.png") });
    await alice.page.click("#image-outlines button[type=submit]");
    await shut(alice, "#image-outlines");
    const outlined = (await counts(bob, "Files", "image", 0)) && (await count(bob, "Files", "fp_poly")) > polys;
    step("G3 graphics from an SVG file, a reference image, and its outlines", {
      imported,
      pictured,
      outlined,
      once: pickers === 1,
      off,
      converged: await converge([alice, bob]),
    }, { shapes: await shapes(), pickers });
  }

  // G4 a rule area
  if (runs("G4")) {
    await makeFootprint([alice, bob], "Area", "smd", 1, 1400);
    const chip = (name) => `${AREA} .chip:text-is("${name}")`;
    await pickLayer(alice, "F.Cu");
    await alice.page.keyboard.press("Control+Shift+K");
    await toolIs(alice, "ruleArea");
    const says = await hint(alice);
    await clickAt(alice, 1, 0.5);
    await opened(alice, AREA);
    await alice.page.locator(AREA).screenshot({ path: join(out, "rule-area.png") });
    const on = await ev(alice, (d) => [...document.querySelectorAll(`${d} .chip[aria-checked="true"]`)].map((c) => c.textContent), AREA);
    const placement = await alice.page.locator(`${AREA} fieldset:has-text("Placement")`).isVisible();
    await alice.page.click(chip("Inner layers"));
    await alice.page.click(`${AREA} button[type=submit]`);
    await shut(alice, AREA);
    await until(async () => /Click the next corner/.test(await hint(alice)), 10000);
    // (The hint is over the canvas's lower edge)
    await clickAt(alice, 2.5, 1);
    await clickAt(alice, 2.5, 1.5);
    await alice.page.screenshot({ path: join(out, "rule-area-outline.png") });
    await alice.page.click('#draw-hint button:text-is("Close Outline")');
    const added = await counts(bob, "Area", "zone", 1);
    const [zone] = await itemsOf(bob, "Area", "zone");
    const off = await selecting(alice);
    // Its properties: another name
    await deselect(alice);
    await clickAt(alice, 2.5, 1.25);
    await selects(alice, 1);
    await alice.page.keyboard.press("e");
    await opened(alice, AREA);
    await alice.page.fill("#zone-props-name", "Antenna");
    await alice.page.click(chip("Inner layers"));
    await alice.page.click(`${AREA} button[type=submit]`);
    await shut(alice, AREA);
    const named = await until(async () => (await itemsOf(bob, "Area", "zone"))[0]?.name === "Antenna");
    const [then] = await itemsOf(bob, "Area", "zone");
    await alice.page.keyboard.press("Control+z");
    await alice.page.keyboard.press("Control+z");
    const undone = await counts(bob, "Area", "zone", 0);
    await pickLayer(alice, "F.Silkscreen");
    step("G4 a rule area asks what it keeps out, then its outline is drawn; its properties change; undo", {
      says: /Draw Rule Areas: Click the first corner/.test(says),
      on: on.includes("F.Cu") && !on.includes("B.Cu"),
      placement: !placement,
      added,
      keeps: !!zone?.keepout,
      layers: [zone?.layers].flat().join() === "F.Cu,In*.Cu" || [zone?.layers].flat().length === 31,
      off,
      named,
      copper: then?.layer === "F.Cu" || [then?.layers].flat().join() === "F.Cu",
      undone,
      converged: await converge([alice, bob]),
    }, { says, on, zone, then });
  }

  // G5 a pad as shapes
  if (runs("G5")) {
    await makeFootprint([alice, bob], "Shapes", "smd", 2, 1500);
    const editing = (yes) => until(() => ev(alice, (y) => !!window.sharedcopperLibrary.tools.editedPad === y, yes), 10000);
    const pad = await pickPad(alice, "Shapes", "1");
    const all = await picture(alice);
    await alice.page.keyboard.press("Control+e");
    const on = await editing(true);
    const says = await hint(alice);
    const layer = await activeLayer(alice);
    await alice.page.click(drawButton("Draw Rectangles"));
    await clickAt(alice, pad.x, pad.y);
    await drawingIs(alice, true);
    await clickAt(alice, pad.x - 1.5, pad.y - 2);
    const drawn = await counts(bob, "Shapes", "fp_rect", 1);
    await selecting(alice);
    await alice.page.screenshot({ path: join(out, "pad-shapes.png") });
    const dimmed = (await picture(alice)) !== all;
    // Someone else's change goes on meanwhile
    await pickPad(bob, "Shapes", "2");
    await property(bob, "Pad Number", "B2");
    await until(async () => !!(await padIn(alice, "Shapes", "B2")));
    const still = await editing(true);
    await alice.page.click('#draw-hint button:text-is("Finish Pad Edit")');
    const off = await editing(false);
    const merged = await until(async () => (await padIn(bob, "Shapes", "1")).shape === "custom");
    const none = await counts(bob, "Shapes", "fp_rect", 0);
    // Begun again, and undone: over
    await pickPad(alice, "Shapes", "1");
    await alice.page.click('#item-info button:text-is("Edit Pad as Graphic Shapes")');
    await editing(true);
    const exploded = await until(async () => (await padIn(bob, "Shapes", "1")).shape !== "custom");
    const parts = async (p) => (await itemsOf(p, "Shapes", "fp_rect")).concat(await itemsOf(p, "Shapes", "fp_poly"), await itemsOf(p, "Shapes", "fp_line"));
    const pieces = [await parts(alice), await parts(bob)];
    await alice.page.keyboard.press("Control+z");
    const ended = await editing(false);
    const custom = await until(async () => (await padIn(bob, "Shapes", "1")).shape === "custom");
    // Begun again, and another footprint picked: finished
    await pickPad(alice, "Shapes", "1");
    await alice.page.keyboard.press("Control+e");
    await editing(true);
    await until(async () => (await padIn(bob, "Shapes", "1")).shape !== "custom");
    await pick(alice, "Header");
    const finished = await until(async () => (await padIn(bob, "Shapes", "1")).shape === "custom");
    const left = await editing(false);
    const after = { status: await status(alice), mine: await padsOf(alice, "Shapes"), rects: await itemsOf(alice, "Shapes", "fp_rect") };
    await pick(alice, "Shapes");
    await pickLayer(alice, "F.Silkscreen");
    step("G5 a pad edited as graphic shapes gets what touches it; an undo ends that, and so does another footprint, which finishes it", {
      on,
      says: /Editing a pad as graphic shapes/.test(says),
      layer: layer === "F.Cu",
      drawn,
      dimmed,
      still,
      off,
      merged,
      none,
      exploded,
      ended,
      custom,
      finished,
      left,
      converged: await converge([alice, bob]),
    }, { says, layer, pieces, after, pads: await padsOf(bob, "Shapes") });
  }

  // G6 the anchor
  if (runs("G6")) {
    await makeFootprint([alice, bob], "Anchor", "smd", 2, 1600);
    const before = await padsOf(alice, "Anchor");
    await alice.page.click(drawButton("Place the Footprint Anchor"));
    const says = await until(async () => (await hint(alice)) || null, 10000);
    await clickAt(alice, 1, 0.5);
    const moved = await until(async () => same((await padsOf(bob, "Anchor")).map((p) => [p.x, p.y]), before.map((p) => [p.x - 1, p.y - 0.5])));
    const off = await toolIs(alice, "");
    await alice.page.keyboard.press("Control+z");
    const back = await until(async () => same(await padsOf(bob, "Anchor"), before));
    step("G6 the anchor goes where the click is: everything else moves the other way; undo", {
      says: /anchor/.test(says),
      moved,
      off,
      back,
      converged: await converge([alice, bob]),
    }, { says, before, pads: await padsOf(bob, "Anchor") });
  }

  // G7 the commands on what is selected
  if (runs("G7")) {
    await makeFootprint([alice, bob], "Commands", "smd", 2, 1650);
    const page = alice.page;
    // (The footprint has a line to (2, -2))
    await page.click(drawButton("Draw Lines"));
    await clickAt(alice, 2, -2);
    await drawingIs(alice, true);
    await clickAt(alice, 2, 2);
    await counts(bob, "Commands", "fp_line", 2);
    await selecting(alice);
    const choose = async (x, y, menu, command) => {
      const c = await at(alice, x, y);
      await page.mouse.click(c.x, c.y, { button: "right" });
      if (menu) await page.click(`[role="menu"] [data-id="cmd:${menu}"]`);
      await page.click(`[role="menu"] [data-id="cmd:${command}"]`);
    };
    // Both lines, each by a click
    const pickLines = async () => {
      await deselect(alice);
      await clickAt(alice, -1, -2);
      await selects(alice, 1);
      const c = await at(alice, 2, 1.5);
      await page.keyboard.down("Shift");
      await page.mouse.click(c.x, c.y);
      await page.keyboard.up("Shift");
      return await selects(alice, 2);
    };
    const both = await pickLines();
    await choose(-1, -2, "shape-menu", "filletLines");
    await opened(alice, "#command-filletLines");
    const radius = page.locator("#command-filletLines").getByLabel("Radius", { exact: true });
    await radius.fill("0.5");
    await radius.blur();
    await page.click('#command-filletLines button[type="submit"]');
    await shut(alice, "#command-filletLines").catch(async () => {
      throw new Error(`Fillet Lines: ${await page.textContent("#command-filletLines .dlg-error")} ${JSON.stringify(await ev(alice, () => window.sharedcopperLibrary.tools.select.selectedItems))}`);
    });
    const round = await counts(bob, "Commands", "fp_arc", 1);
    await pickLines();
    const before = (await itemsOf(bob, "Commands", "fp_line")).map((l) => [l.start, l.end].join());
    await choose(-1, -2, "", "mirror:h");
    const mirrored = await until(async () => {
      const now = (await itemsOf(bob, "Commands", "fp_line")).map((l) => [l.start, l.end].join());
      return now.length === 2 && now.every((l) => !before.includes(l));
    });
    // A rectangle that becomes a rule area
    await page.click(drawButton("Draw Rectangles"));
    await clickAt(alice, -1, 1);
    await drawingIs(alice, true);
    await clickAt(alice, 1, 2);
    const drawn = await counts(bob, "Commands", "fp_rect", 1);
    await selecting(alice);
    await deselect(alice);
    await clickAt(alice, -1, 1.5);
    await selects(alice, 1);
    await choose(-1, 1.5, "create-menu", "convertToRuleArea");
    await until(async () => (await page.locator("dialog[open]").count()) === 1, 10000);
    const area = await page.locator("dialog[open]").textContent();
    await page.screenshot({ path: join(out, "create-rule-area.png") });
    await page.click('dialog[open] button[type="submit"]');
    await until(async () => (await page.locator("dialog[open]").count()) === 0, 10000);
    const made = await counts(bob, "Commands", "zone", 1);
    const replaced = await counts(bob, "Commands", "fp_rect", 0);
    // The pads change places
    const pads = (await padsOf(bob, "Commands")).map((p) => [p.number, p.x]);
    await pickPad(alice, "Commands", "1");
    const second = (await padsOf(alice, "Commands"))[1];
    const c = await at(alice, second.x, second.y);
    await page.keyboard.down("Shift");
    await page.mouse.click(c.x, c.y);
    await page.keyboard.up("Shift");
    await selects(alice, 2);
    await page.keyboard.press("Alt+s");
    const swapped = await until(async () => same((await padsOf(bob, "Commands")).map((p) => [p.number, p.x]).sort(), [[pads[0][0], pads[1][1]], [pads[1][0], pads[0][1]]].sort()));
    step("G7 the menu's commands: Fillet Lines, Mirror, and Create Rule Area; Alt+S swaps two pads", {
      both,
      round,
      mirrored,
      drawn,
      area: /Create Rule Area/.test(area),
      made,
      replaced,
      swapped,
      converged: await converge([alice, bob]),
    }, { before, lines: await itemsOf(bob, "Commands", "fp_line"), area: String(area).slice(0, 300), pads: await padsOf(bob, "Commands") });
  }

  // G8 Trim Shape, from the menu of a line
  if (runs("G8")) {
    await makeFootprint([alice, bob], "Trimmed", "smd", 2, 1750);
    const page = alice.page;
    await page.click(drawButton("Draw Lines"));
    await clickAt(alice, 0, -3);
    await drawingIs(alice, true);
    await clickAt(alice, 0, -1);
    await counts(bob, "Trimmed", "fp_line", 2);
    await selecting(alice);
    await deselect(alice);
    await clickAt(alice, -1, -2);
    await selects(alice, 1);
    const c = await at(alice, -1, -2);
    await page.mouse.click(c.x, c.y, { button: "right" });
    await page.click('[role="menu"] [data-id="cmd:shape-menu"]');
    await page.click('[role="menu"] [data-id="cmd:trim"]');
    const cleared = await selects(alice, 0);
    await moveTo(alice, 1, -2);
    await page.screenshot({ path: join(out, "trim.png") });
    await clickAt(alice, 1, -2);
    const ends = (l) => [l.start, l.end].map((p) => p.map(Number).join()).sort().join(" ");
    const trimmed = await until(async () => (await itemsOf(bob, "Trimmed", "fp_line")).map(ends).includes("-2,-2 0,-2"));
    await selecting(alice);
    step("G8 Trim Shape: a line is cut off at the one that crosses it", { cleared, trimmed, converged: await converge([alice, bob]) }, { lines: await itemsOf(bob, "Trimmed", "fp_line") });
  }

  // G9 the board's newer tools: the lasso, line angles, Edit Corners, barcodes, and numbers
  if (runs("G9")) {
    await makeFootprint([alice, bob], "Newer", "smd", 3, 1800);
    const page = alice.page;
    const menu = async (x, y, ...commands) => {
      const c = await at(alice, x, y);
      await page.mouse.click(c.x, c.y, { button: "right" });
      for (const command of commands) await page.click(`[role="menu"] [data-id="cmd:${command}"]`);
    };
    // Clockwise around the third pad
    await deselect(alice);
    await page.click(drawButton("Lasso Select"));
    const path = [];
    for (const [x, y] of [[4.2, -1.2], [5.9, -1.2], [5.9, 1], [4.2, 1], [4.2, -1]]) path.push(await at(alice, x, y));
    await page.mouse.move(path[0].x, path[0].y);
    await page.mouse.down();
    for (const q of path.slice(1)) await page.mouse.move(q.x, q.y, { steps: 6 });
    await page.screenshot({ path: join(out, "lasso.png") });
    await page.mouse.up();
    const lassoed = await selects(alice, 1);
    const stays = (await page.getAttribute(drawButton("Lasso Select"), "aria-pressed")) === "true";
    await menu(5.08, 0, "increment");
    const numbered = await until(async () => (await numbers(bob, "Newer")) === "1,2,4");
    await page.click(drawButton("Select"));
    await deselect(alice);
    // A rule area whose sides are at right angles
    await pickLayer(alice, "F.Cu");
    await page.click(drawButton("Draw Rule Areas"));
    await toolIs(alice, "ruleArea");
    await page.locator('#draw-hint [role="radio"]', { hasText: "90°" }).click();
    await clickAt(alice, -1.8, -1.4);
    await opened(alice, AREA);
    await page.click(`${AREA} button[type=submit]`);
    await shut(alice, AREA);
    await until(async () => /Click the next corner/.test(await hint(alice)), 10000);
    await clickAt(alice, -0.9, -1.2);
    await clickAt(alice, -1.1, 0.8);
    await page.screenshot({ path: join(out, "rule-area-90.png") });
    await page.click('#draw-hint button:text-is("Close Outline")');
    const added = await counts(bob, "Newer", "zone", 1);
    await selecting(alice);
    await pickLayer(alice, "F.Silkscreen");
    // Its corners, in the table
    const entry = (corner, axis) => page.locator(`#item-info .corners input[aria-label="Corner ${corner} ${axis}, mm"]`);
    await deselect(alice);
    await clickAt(alice, -1.4, -1.4);
    await selects(alice, 1);
    await menu(-1.4, -1.4, "shape-menu", "editCorners");
    await entry(1, "X").waitFor();
    const focused = await until(() => page.evaluate(() => document.activeElement?.getAttribute("aria-label") === "Corner 1 X, mm"), 5000);
    const corners = async () => (await page.locator("#item-info .corners input").evaluateAll((all) => all.map((i) => Number(i.value)))).reduce((a, v, i) => (i % 2 ? (a.at(-1).push(v), a) : [...a, [v]]), []);
    const were = await corners();
    const square = were.every((p, i) => i === were.length - 1 || p[0] === were[i + 1][0] || p[1] === were[i + 1][1]);
    await entry(2, "Y").fill("-1.7");
    await entry(2, "Y").press("Enter");
    const moved = await until(async () => JSON.stringify((await itemsOf(bob, "Newer", "zone"))[0]).includes('"-1.7"'));
    await page.screenshot({ path: join(out, "corners.png") });
    await page.evaluate(() => document.activeElement?.blur());
    await deselect(alice);
    // A barcode
    const dialog = page.locator("#barcode-props");
    await page.click(drawButton("Add Barcode"));
    await until(async () => /center of the barcode/.test(await page.locator(".step-hint:not([hidden])").textContent()), 10000);
    await clickAt(alice, 1.2, 0.9);
    await dialog.waitFor();
    await dialog.locator('[data-control="text"]').fill("SC-0042");
    await dialog.locator("button[type=submit]").click();
    await dialog.waitFor({ state: "hidden" });
    const coded = await counts(bob, "Newer", "barcode", 1);
    const picked = await selects(alice, 1);
    await page.screenshot({ path: join(out, "barcode.png") });
    step("G9 the lasso, a pad's number up, a rule area at right angles, its corners in a table, and a barcode", {
      lassoed,
      stays,
      numbered,
      added,
      focused,
      square: were.length >= 3 && square,
      moved,
      coded,
      picked,
      converged: await converge([alice, bob]),
    }, { were, pads: await numbers(bob, "Newer"), zone: await itemsOf(bob, "Newer", "zone") });
  }

  // G10 the footprint from the back
  if (runs("G10")) {
    await makeFootprint([alice, bob], "Flipped", "smd", 3, 1800);
    const page = alice.page;
    const mirrored = (p) => ev(p, () => window.sharedcopperLibrary.view.mirrored);
    await page.locator(".lib-layer-view .chip", { hasText: "Flip View" }).click();
    const flipped = await until(() => mirrored(alice), 5000);
    const chip = page.locator(".statusbar .status-toggle", { hasText: "Flipped view" });
    const said = await chip.isVisible();
    const sides = [(await at(alice, 0, 0)).x, (await at(alice, 5.08, 0)).x];
    await pickPad(alice, "Flipped", "3");
    await page.keyboard.press("r");
    // (counterclockwise as seen is clockwise on the board)
    const angle = async () => (await itemsOf(bob, "Flipped", "pad")).map((e) => Number(e.at[2] ?? 0)).filter((a) => a)[0];
    const turned = await until(async () => (await angle()) === 270);
    await page.locator(".outline-chips .chip", { hasText: "Pads" }).click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(out, "flipped.png") });
    const outlined = (await page.locator(".outline-chips .chip", { hasText: "Pads" }).getAttribute("aria-pressed")) === "true";
    await page.locator(".outline-chips .chip", { hasText: "Pads" }).click();
    // Pad numbers off, and on again
    const numbers = page.locator(".label-chips .chip", { hasText: "Pad numbers" });
    const look = async () => {
      await page.mouse.move(5, 5);
      await page.waitForTimeout(300);
      return page.locator("#stage").screenshot();
    };
    const numbered = await look();
    await numbers.click();
    const plain = await look();
    await page.screenshot({ path: join(out, "no-pad-numbers.png") });
    await numbers.click();
    const unnumbered = !plain.equals(numbered) && (await look()).equals(numbered);
    await chip.click();
    const back = (await until(async () => !(await mirrored(alice)), 5000)) && !(await chip.isVisible());
    step("G10 Flip View: a pad picked and turned as seen, pads as outlines, and pads without numbers, for one person", { flipped, said, sides: sides[0] > sides[1], turned, outlined, unnumbered, bob: !(await mirrored(bob)), back, converged: await converge([alice, bob]) }, { sides, angle: await angle() });
  }

  // D1 Footprint Properties, by two people at once
  if (runs("D1")) {
    await makeFootprint([alice, bob], "Props", "smd", 2, 1700);
    const was = await readProps(bob, "Props");
    await openProps(alice);
    await textbox(alice, "Name").fill("Header");
    await alice.page.click(`${PROPS} button[type=submit]`);
    const taken = await until(async () => (await propsError(alice)) || null, 10000);
    await props(alice).screenshot({ path: join(out, "footprint-properties.png") });
    // Bob's keywords, while Alice's dialog is open
    await openProps(bob);
    await textbox(bob, "Keywords").fill("sensor analog");
    await okProps(bob);
    await until(async () => (await readProps(alice, "Props")).keywords === "sensor analog");
    await textbox(alice, "Name").fill("Props");
    await textbox(alice, "Description").fill("a sensor");
    await radio(alice, "Component type", "Through hole");
    await propsPage(alice, "Clearances");
    await textbox(alice, "Pad clearance").fill("wide");
    await propsPage(alice, "Fields");
    await alice.page.click(`${PROPS} button[type=submit]`);
    // (An entry that isn't right takes its page back)
    const wrong = await until(async () => /Pad clearance/.test(await propsError(alice)) && (await textbox(alice, "Pad clearance").isVisible()) && propsError(alice), 10000);
    await textbox(alice, "Pad clearance").fill("10 mil");
    await textbox(alice, "Solder paste clearance ratio").fill("-5");
    await radio(alice, "Pad connection to zones", "Solid");
    await props(alice).screenshot({ path: join(out, "footprint-clearances.png") });
    await propsPage(alice, "Fields");
    await props(alice).getByRole("button", { name: "Add Field" }).click();
    await textbox(alice, "Field name").fill("MPN");
    await props(alice).locator('input[aria-label$=": value"]').last().fill("AB-1");
    await props(alice).getByRole("button", { name: "Reference: details" }).click();
    await props(alice).getByRole("group", { name: "Reference: details" }).getByRole("textbox", { name: "Height", exact: true }).fill("2");
    await props(alice).screenshot({ path: join(out, "footprint-fields.png") });
    await okProps(alice);
    const now = (await until(async () => {
      const r = await readProps(bob, "Props");
      return r.description === "a sensor" && r;
    })) || (await readProps(bob, "Props"));
    const fieldNow = (name) => now.fields.find((f) => f.name === name);
    await alice.page.keyboard.press("Control+z");
    const back = await until(async () => same(await readProps(bob, "Props"), { ...was, keywords: "sensor analog" }));
    // Nothing changed: no edit
    await settled(alice);
    const seq = await ev(alice, () => window.sharedcopperLibrary.session.serverSeq);
    await openProps(alice);
    await okProps(alice);
    await settled(alice);
    step("D1 Footprint Properties: a name in use and a bad length are refused; one's changes and someone else's meanwhile stay; one undo", {
      taken: /Header/.test(taken),
      wrong: !!wrong,
      theirs: now.keywords === "sensor analog",
      mine: now.type === "tht" && now.clearance === 254000 && now.solderPasteRatio === -5 && now.zoneConnection === "full" && now.solderMaskMargin === null,
      fields: fieldNow("MPN")?.text === "AB-1" && fieldNow("Reference")?.height === 2 * MM && fieldNow("Reference")?.width === MM,
      back,
      nothing: (await ev(alice, () => window.sharedcopperLibrary.session.serverSeq)) === seq,
      converged: await converge([alice, bob]),
    }, { taken, wrong, now });
  }

  // D2 3D models, one of them embedded, and an extruded body
  if (runs("D2")) {
    await makeFootprint([alice, bob], "Model", "smd", 2, 1800);
    const group = (name) => props(alice).getByRole("group", { name, exact: true });
    const entry = (g, name) => g.getByRole("textbox", { name, exact: true });
    await openProps(alice, "3D Models");
    await props(alice).locator('input[type=file][accept*=".step"]').setInputFiles({ name: "part.step", mimeType: "model/step", buffer: Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n") });
    const first = group("Model 1");
    await first.waitFor({ state: "visible", timeout: 10000 });
    const named = await entry(first, "Model 1").inputValue();
    await entry(first, "Offset X").fill("1.5");
    await entry(first, "Offset Z").fill("20 mil");
    await entry(first, "Scale Z").fill("2");
    await entry(first, "Rotation Z").fill("-90");
    await entry(first, "Opacity").fill("50");
    await props(alice).getByRole("button", { name: "Add by Path" }).click();
    await entry(group("Model 2"), "Model 2").fill("${KICAD10_3DMODEL_DIR}/Package_SO.3dshapes/SOIC-8.step");
    // In 3D beside them, with what can't be shown said
    const shown = await until(() => ev(alice, () => document.querySelector("#footprint-properties .preview-3d canvas")?.width > 0));
    const why = await until(async () => /^Not shown\. /.test(await first.locator(".fp-model-why").textContent()));
    await props(alice).screenshot({ path: join(out, "footprint-models.png") });
    await okProps(alice);
    const models = (await until(async () => {
      const r = await readProps(bob, "Model");
      return r.models.length === 2 && r;
    })) || (await readProps(bob, "Model"));
    const text = await itemsOf(bob, "Model", "model");
    // The embedded file goes with the last model that uses it; a body instead of the models
    await openProps(alice, "3D Models");
    await props(alice).getByRole("button", { name: "Remove Model 1" }).click();
    await props(alice).getByRole("button", { name: "Remove Model 1" }).click();
    await props(alice).getByRole("switch", { name: "Extrude a body from the footprint" }).click();
    await textbox(alice, "Overall height").fill("1.2");
    await textbox(alice, "Standoff height").fill("0.1");
    await radio(alice, "Material", "Metal");
    await props(alice).screenshot({ path: join(out, "footprint-body.png") });
    await okProps(alice);
    const body = (await until(async () => {
      const r = await readProps(bob, "Model");
      return r.body && r;
    })) || (await readProps(bob, "Model"));
    await alice.page.keyboard.press("Control+z");
    const back = await until(async () => same(await readProps(bob, "Model"), models));
    const m = models.models[0] ?? {};
    step("D2 3D models: a file embedded with its offset, scale, rotation, and opacity; the file goes with it; an extruded body; undo", {
      named: named === "kicad-embed://part.step",
      shown,
      why,
      // (KiCad's dialogs turn the other way than its files do)
      placed: Math.abs(m.offset?.[0] - 1.5) < 1e-6 && Math.abs(m.offset?.[2] - 0.508) < 1e-6 && m.scale?.[2] === 2 && m.rotation?.[2] === 90 && m.opacity === 0.5,
      second: /SOIC-8\.step$/.test(models.models[1]?.file),
      embedded: Object.keys(models.embedded.files).join() === "part.step",
      inFile: text.length === 2,
      body: body.body?.height === 1.2 * MM && body.body?.standoff === 0.1 * MM && body.body?.material === "metal" && body.models.length === 0,
      gone: Object.keys(body.embedded.files).length === 0,
      back,
      converged: await converge([alice, bob]),
    }, { named, models: models.models, body: body.body, text });
  }

  // D3 layers and pad groups
  if (runs("D3")) {
    await makeFootprint([alice, bob], "Layers", "smd", 2, 1900);
    await openProps(alice, "Pads");
    await props(alice).getByRole("button", { name: "Add Net Tie" }).click();
    await textbox(alice, "Net Tie 1").fill("1, 2");
    await props(alice).getByRole("button", { name: "Add Jumper Group" }).click();
    await textbox(alice, "Jumper Group 1").fill("1, 9");
    await propsPage(alice, "Layers");
    await alice.page.click(`${PROPS} button[type=submit]`);
    const refused = await until(async () => /9/.test(await propsError(alice)) && (await textbox(alice, "Jumper Group 1").isVisible()) && propsError(alice), 10000);
    await props(alice).screenshot({ path: join(out, "footprint-pads.png") });
    await textbox(alice, "Jumper Group 1").fill("1, 2");
    await propsPage(alice, "Layers");
    await props(alice).getByRole("switch", { name: "Use custom stackup" }).click();
    await props(alice).getByRole("combobox", { name: "Copper layers" }).fill("4");
    await alice.page.keyboard.press("Tab");
    await props(alice).getByRole("button", { name: "Add Private Layer" }).click();
    await props(alice).screenshot({ path: join(out, "footprint-layers.png") });
    await okProps(alice);
    const now = (await until(async () => {
      const r = await readProps(bob, "Layers");
      return r.stackup && r;
    })) || (await readProps(bob, "Layers"));
    await alice.page.keyboard.press("Control+z");
    const back = await until(async () => (await readProps(bob, "Layers")).stackup === null);
    step("D3 pad groups and layers: a group with a pad that isn't there is refused; a net tie, a stackup, and a private layer; undo", {
      refused: !!refused,
      groups: same(now.netTieGroups, ["1, 2"]) && same(now.jumperGroups, ["1, 2"]),
      stackup: now.stackup?.copper === 4,
      private: now.privateLayers?.length === 1,
      back,
      converged: await converge([alice, bob]),
    }, { refused, now });
  }

  // D4 the Footprint Checker
  if (runs("D4")) {
    await makeFootprint([alice, bob], "Check", "smd", 2, 2000);
    const found = (p) => ev(p, () => window.sharedcopperLibrary.checker.violations.map((v) => v.code).join());
    const says = (p) => p.page.textContent("#fp-check [role=status]");
    await action(alice, "Footprint Checker");
    await until(async () => (await says(alice)) || null, 10000);
    const before = { says: await says(alice), found: await found(alice) };
    // Someone else puts one pad over the other: the list follows
    await pickPad(bob, "Check", "2");
    await property(bob, "Position X", "0.5");
    const shorted = await until(async () => /shorting_items/.test(await found(alice)) && found(alice));
    await alice.page.locator("#fp-check .lib-violation", { hasText: /short/i }).first().click();
    const selected = await selects(alice, 2);
    const marked = await ev(alice, () => window.sharedcopperLibrary.checker.at?.code);
    await alice.page.screenshot({ path: join(out, "footprint-checker.png") });
    // (Ctrl+Z in the panel's entry is the entry's own)
    await bob.page.click("#undo");
    const after = await until(async () => (await found(alice)) === before.found && says(alice));
    const unmarked = await until(() => ev(alice, () => window.sharedcopperLibrary.checker.at === null), 10000);
    await alice.page.click('#fp-check [aria-label="Close the Footprint Checker"]');
    step("D4 the Footprint Checker lists what is wrong, goes to it, and follows someone else's changes", {
      shorted: !!shorted,
      selected,
      marked: marked === "shorting_items",
      after: after === before.says && unmarked,
      closed: !(await alice.page.locator("#fp-check").isVisible()),
      converged: await converge([alice, bob]),
    }, { before, shorted, marked, after });
  }

  // D5 Cleanup Graphics
  if (runs("D5")) {
    await makeFootprint([alice, bob], "Cleanup", "smd", 2, 2100);
    // A square of lines, on the fabrication layer
    await pickLayer(alice, "F.Fab");
    const corners = [[-1.5, -1.5], [1.5, -1.5], [1.5, 1.5], [-1.5, 1.5]];
    for (let i = 0; i < 4; i++) {
      await alice.page.click(drawButton("Draw Lines"));
      await clickAt(alice, ...corners[i]);
      await drawingIs(alice, true);
      await clickAt(alice, ...corners[(i + 1) % 4]);
      await counts(bob, "Cleanup", "fp_line", 2 + i);
      await selecting(alice);
    }
    const lines = await count(bob, "Cleanup", "fp_line");
    await action(alice, "Cleanup Graphics…");
    await opened(alice, CLEANUP);
    const cleanup = alice.page.locator(CLEANUP);
    const ok = cleanup.locator("button[type=submit]");
    const idle = await ok.isDisabled();
    await cleanup.getByRole("switch", { name: "Merge lines into rectangles" }).click();
    const found = await until(async () => (await cleanup.locator("li").count()) === 1 && cleanup.locator("li").textContent(), 10000);
    await cleanup.screenshot({ path: join(out, "cleanup-graphics.png") });
    await ok.click();
    await shut(alice, CLEANUP);
    const merged = (await counts(bob, "Cleanup", "fp_rect", 1)) && (await count(bob, "Cleanup", "fp_line"));
    await alice.page.keyboard.press("Control+z");
    const back = await counts(bob, "Cleanup", "fp_line", 5);
    await pickLayer(alice, "F.Silkscreen");
    step("D5 Cleanup Graphics shows what it would do, and makes a rectangle of four lines; undo", {
      lines: lines === 5,
      idle,
      found: !!found,
      merged: merged === 1,
      back,
      converged: await converge([alice, bob]),
    }, { found, lines, merged });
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
    // A pad can be looked at, and measured, but not changed
    const pads = { bar: await barOf(p), beside: await besideOf(p) };
    await pickPad(p, "Header", "1");
    await until(() => p.page.locator("#item-info").isVisible(), 10000);
    pads.panel = await ev(p, () => [...document.querySelectorAll("#item-info input")].filter((i) => !i.readOnly && !i.disabled).length + document.querySelectorAll("#item-info .props-actions button").length);
    await p.page.keyboard.press("Delete");
    await dragBetween(p, [0, 0], [1, 1]);
    await p.page.screenshot({ path: join(out, "viewer.png") });
    pads.same = (await places(p, "Header")) === (await places(alice, "Header"));
    // Past the page's own checks: the server must refuse too
    const socket = await socketTo(p, `lib:${site.projectId}/${LIBRARY}`, "Vera", kiid);
    const bad = await upload({ [`${LIBRARY}/Vera.kicad_mod`]: footprint("Vera", "", "smd", 1, 500) }, [], { headers: { cookie: vera.cookie } });
    await ctx.close();
    step("T12 a viewer sees the library and can't change it: in the page, through the socket, or with a file", {
      badge: controls.badge,
      controls: controls.add && controls.undo && controls.actions === LOOKS,
      pads: pads.bar === "Select,Lasso Select,Measure Tool" && pads.beside === "Pad Table…,Grid: 0.5 mm" && pads.panel === 0 && pads.same,
      edit: /read-only/.test(edit),
      socket: socket.includes("welcome") && socket.includes("reject"),
      upload: bad.status === 403,
      unchanged: (await listed(alice)).join() === before.join(),
      converged: await converge([alice, bob]),
    }, { controls, pads, edit, socket, status: bad.status });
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
  const MINE = "libs/Mine.pretty";
  /** Alice's own library files, as Manage Footprint Libraries saves them. */
  const saveMine = (files, removed = []) =>
    ev(alice, async ([files, removed]) => {
      const form = new FormData();
      for (const [path, text] of Object.entries(files)) form.append("files", new Blob([text]), path.split("/").pop());
      form.append("paths", JSON.stringify(Object.keys(files)));
      if (removed.length) form.append("remove", JSON.stringify(removed));
      return (await fetch("/api/me/libraries", { method: "POST", body: form })).status;
    }, [files, removed]);
  if (runs("T14") || runs("T17")) {
    const mineTable = `(fp_lib_table\n  (version 7)\n  (lib (name "KiCad")(type "Table")(uri "\${KICAD10_TEMPLATE_DIR}/fp-lib-table")(options "")(descr ""))\n  (lib (name "Mine")(type "KiCad")(uri "\${SHAREDCOPPER_USER_LIBS}/${MINE}")(options "")(descr ""))\n)\n`;
    const saved = await saveMine({ "fp-lib-table": mineTable, [`${MINE}/Lone.kicad_mod`]: footprint("Lone", "a footprint of Alice's", "smd", 2, 600) });
    const project = await manageLibraries(aliceCtx, "Alice (own)");
    await project.page.click(`${DIALOG} [role=radio]:has-text("All My Projects")`);
    const link = project.page.locator(`${DIALOG} a.lib-open[aria-label^="Open Mine "]`);
    const href = await link.waitFor({ state: "visible", timeout: 60000 }).then(() => link.getAttribute("href"), () => null);
    await project.page.click(`${DIALOG} button:text-is("Cancel")`);
    // What Add Footprint has in that tab, and where its link goes
    const find = async (query) => {
      await project.page.click("#add-footprint");
      await project.page.waitForSelector("#fp-chooser[open]", { timeout: 60000 });
      await project.page.fill("#fp-search", query);
      const there = await project.page.waitForFunction((q) => document.querySelector("#fp-results [role=option]")?.dataset.id === q, query, { timeout: 3000 }).then(() => true, () => false);
      let goes = null;
      if (there) {
        await project.page.click(`#fp-results [data-id="${query}"]`);
        const open = project.page.locator(`#fp-open[aria-label*="${query}"]`);
        goes = await open.waitFor({ state: "visible", timeout: 20000 }).then(() => open.getAttribute("href"), () => null);
        await project.page.locator("#fp-chooser").screenshot({ path: join(out, `chooser-${query.replace(/\W/g, "-")}.png`) });
      }
      await project.page.click('#fp-chooser button:text-is("Cancel")');
      return there && goes;
    };
    const before = await find("Mine:Lone_copy");
    const mine = await openLibrary("Alice", { ctx: aliceCtx, url: href ?? "/settings/footprints/Mine.pretty" });
    await action(mine, "Duplicate");
    await has(mine, "Lone_copy");
    await settled(mine);
    const mineFiles = () => ev(mine, async () => (await (await fetch("/api/me/libraries?contents=1")).json()).files.map((f) => f.path));
    const file = await until(async () => (await mineFiles()).includes(`${MINE}/Lone_copy.kicad_mod`), WRITE_AFTER_MS + 25000);
    const chooser = await until(() => find("Mine:Lone_copy"), 30000);
    const theirs = await find("Parts:Header");
    const kicad = await find("Resistor_SMD:R_0402_1005Metric");
    await project.page.close();
    const { id: user } = await ev(mine, async () => (await fetch("/api/me/libraries")).json());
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
      before: before === false,
      chooser: chooser === "/settings/footprints/Mine.pretty?footprint=Lone_copy",
      project: theirs === `${site.libraryUrl}?footprint=Header`,
      kicad: /\/-\/footprints\?kicad=Resistor_SMD&footprint=R_0402_1005Metric$/.test(kicad),
      says,
      socket: !socket.includes("welcome"),
    }, { saved, href, before, chooser, theirs, kicad, socket });
  }

  // T17 her library's files, changed another way
  if (runs("T17")) {
    const mine = await openLibrary("Alice", { ctx: aliceCtx, url: "/settings/footprints/Mine.pretty" });
    // An edit that isn't in the files yet, then a new version of them: the edit is in the history
    await pick(mine, "Lone");
    await action(mine, "Duplicate");
    await settled(mine);
    const had = await listed(mine);
    const status = await saveMine({ [`${MINE}/Lone.kicad_mod`]: footprint("Lone", "changed", "smd", 3, 600), [`${MINE}/Added.kicad_mod`]: footprint("Added", "a new file", "tht", 1, 700) });
    const taken = await until(async () => (await listed(mine)).includes("Added") && (await ev(mine, () => window.sharedcopperLibrary.editor.rows.find((r) => r.name === "Lone").description)) === "changed");
    await mine.page.click("#history summary");
    const versions = await until(async () => {
      const list = await mine.page.locator("#history .lib-version").allTextContents();
      return list.length > 1 && list;
    });
    // Removed, as Manage Footprint Libraries does
    const files = await ev(mine, async () => (await (await fetch("/api/me/libraries?contents=1")).json()).files.map((f) => f.path));
    await saveMine({}, files.filter((f) => f.startsWith(`${MINE}/`)));
    const gone = await until(async () => /library was removed/.test(await mine.page.textContent("#placeholder")), 20000);
    await mine.page.close();
    step("T17 a new version of one's own library comes into the open document, and History has both; removed, the page says so", {
      saved: status === 200,
      taken,
      history: !!versions,
      gone,
    }, { had, status, versions, files });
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
    // The pad tools, by touch
    await phone.page.locator(drawButton("Add Through-Hole Pad")).tap();
    await toolIs(phone, "padTht");
    const wide = () =>
      ev(phone, () =>
        [...document.querySelectorAll(".sch-draw-hint button, #draw-hint button, #item-info input, #item-info button")]
          .filter((e) => e.offsetParent && (e.getBoundingClientRect().right > innerWidth + 1 || e.getBoundingClientRect().left < -1))
          .map((e) => e.ariaLabel || e.textContent || e.id),
      );
    const before = (await padsOf(phone, "Header")).length;
    const spot = await at(phone, 6, -2); // (clear of the hint)
    await phone.page.touchscreen.tap(spot.x, spot.y);
    const placed = await until(async () => (await padsOf(phone, "Header")).length === before + 1);
    fit.cut.push(...(await wide()));
    // The tools over the canvas are one row, which scrolls: its end is within reach
    const reach = await ev(phone, () => {
      const bar = document.querySelector(".lib-canvas-bar");
      bar.scrollLeft = bar.scrollWidth;
      const { left, right } = [...bar.querySelectorAll("#canvas-tools button")].filter((e) => e.offsetParent).at(-1).getBoundingClientRect();
      bar.scrollLeft = 0;
      return left >= 0 && right <= innerWidth + 1;
    });
    await phone.page.screenshot({ path: join(out, "phone-pad.png") });
    await phone.page.locator('.board-draw-hint button:text-is("Done")').tap();
    const done = await toolIs(phone, "");
    const pad = await at(phone, 0, 0);
    await phone.page.touchscreen.tap(pad.x, pad.y);
    const selected = await selects(phone, 1);
    await until(() => phone.page.locator("#item-info").isVisible(), 10000);
    fit.cut.push(...(await wide()));
    await phone.page.screenshot({ path: join(out, "phone-selected.png"), fullPage: true });
    await phone.ctx.close();
    step("T15 phone width: nothing is cut off, the canvas has room, and a tap picks a footprint", {
      scroll: fit.scroll <= fit.width + 1,
      canvas: fit.canvas[0] >= 300 && fit.canvas[1] >= 200,
      cut: fit.cut.length === 0,
      reach,
      picked,
      placed,
      done,
      selected,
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
