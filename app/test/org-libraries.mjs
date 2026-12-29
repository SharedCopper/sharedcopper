// SPDX-License-Identifier: AGPL-3.0-or-later
// M12 f end to end: an organization's libraries (server/src/owned-libs.ts), with the document server (data dir) and
// headless Chromium pages, in a project (KiCad's complex_hierarchy demo) of the organization Team Lab. Alice is an editor
// there, Vera a viewer, and Bob isn't in it.
//   O1  Alice adds a symbol library for the organization in the project's dialog: Vera, who has the project open, has it
//       at once, without a reload; it isn't a file of the project's
//   O2  one nickname in all three tables: the project's, then the organization's, then the user's own; the dialog says so
//   O3  someone else saved the organization's table meanwhile: nothing is saved over it unasked
//   O4  who may do what: Vera sees the table and can't change it, in the dialog or through the API; Bob and whoever is
//       signed out have none of it
//   O5  the library's own page, from the dialog's link: Alice's edit is on Vera's page, who can only look, and soon in the
//       project's chooser; Bob is told there is no such library
//   O6  Save a Copy into a new library of the organization's
//   O7  a project of nobody's organization (Alice's in "test"): no tab for one, and none of its libraries
//
//   node org-libraries.mjs <library-editor.mjs's arguments>
import { join } from "node:path";
import { TEST_ORG, testAccount, testSession } from "../../server/test/test-org.ts";
import { api, base, context, crashed, createProject, dataDir, ev, finish, has, listed, openLibrary, out, pageErrors, ready, renderer, row, runs, settled, site, step, until, viewer, watch } from "./library-harness.mjs";

const OWN = "complex_hierarchy";
const ORG = "team-lab";
const DIALOG = "#symbol-libraries-dialog";
const LIBRARIES = `${base}/api/orgs/${ORG}/libraries`;
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });

/** A library with one symbol, X: its width tells one library's from another's. */
const symbolLib = (width) => `(kicad_symbol_lib (version 20241209) (generator "kicad_symbol_editor") (generator_version "9.0")
  (symbol "X" (exclude_from_sim no) (in_bom yes) (on_board yes)
    (property "Reference" "U" (at 0 5.08 0) (effects (font (size 1.27 1.27))))
    (property "Value" "X" (at 0 -5.08 0) (effects (font (size 1.27 1.27))))
    (property "Footprint" "" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))
    (property "Datasheet" "" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))
    (property "Description" "library test part ${width}" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))
    (symbol "X_0_1" (rectangle (start 0 0) (end ${width * 2.54} 2.54) (stroke (width 0) (type default)) (fill (type none))))
    (symbol "X_1_1" (pin passive line (at -2.54 0 0) (length 2.54) (name "A" (effects (font (size 1.27 1.27)))) (number "1" (effects (font (size 1.27 1.27))))))
    (embedded_fonts no)))
`;
const symFile = (name, text) => ({ name, mimeType: "application/octet-stream", buffer: Buffer.from(text) });

// ---- The dialog
const opened = (p) => p.page.waitForSelector(`${DIALOG}[open] [role=radio]`, { timeout: 60000 });
const closed = (p) => p.page.waitForSelector(`${DIALOG}:not([open])`, { state: "attached", timeout: 30000 });
async function manage(p, side) {
  await p.page.click("#doc-menu-btn");
  await p.page.click('[role="menuitem"]:has-text("Manage Symbol Libraries")');
  await opened(p);
  if (side) await tab(p, side);
}
const tab = (p, side) => p.page.click(`${DIALOG} [role=radio][data-value=${side}]`);
const cancel = async (p) => {
  await p.page.click(`${DIALOG} button:text-is("Cancel")`);
  await closed(p);
};
const save = (p) => p.page.click(`${DIALOG} button[type=submit]`);
const add = (p, files) => p.page.locator(`${DIALOG} input[type=file]:not([webkitdirectory])`).setInputFiles(files);
const note = (p) => p.page.textContent(`${DIALOG} .dlg-note`);
const rows = (p) =>
  ev(p, (d) => Object.fromEntries([...document.querySelectorAll(`${d} .lib-row[data-row]`)].map((r) => [r.querySelector(".lib-nickname input").value, r.querySelector(".lib-state").textContent])), DIALOG);
const says = (p, nickname, re) => until(async () => re.test((await rows(p))[nickname] ?? ""), 30000);

/** What the symbol chooser lists for @a query, opened and cancelled as a user does; the description of the first. */
async function symbolsFor(p, query) {
  const chooser = "#sch-symbol-chooser";
  await ev(p, () => void (window.__pick = window.sharedcopper.project.chooser.choose(false)));
  await p.page.waitForSelector(`${chooser}[open]`, { timeout: 60000 });
  await p.page.fill(`${chooser} input[type=search]`, query);
  await p.page.waitForTimeout(350); // (the search runs after a pause in typing)
  const found = await ev(p, (c) => [...document.querySelectorAll(`${c} [role=option] .sym-name`)].map((e) => e.textContent), chooser);
  const info = await p.page.textContent(`${chooser} .fp-info`);
  await p.page.click(`${chooser} button:text-is("Cancel")`); // (Escape first clears the search)
  await p.page.waitForSelector(`${chooser}:not([open])`, { state: "attached" });
  return { found, info };
}

async function openProject(name, ctx) {
  const p = watch(name, await ctx.newPage());
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}`);
  await p.page.waitForFunction(() => window.sharedcopper?.project?.pane?.view?.camera && window.sharedcopper.project.session && window.sharedcopper.collab?.session, null, { timeout: 180000 });
  await ev(p, () => {
    window.sharedcopper.project.setMode("sch");
    window.__same = true; // (gone after a reload)
  });
  return p;
}
const reloaded = async (...pages) => (await Promise.all(pages.map((p) => ev(p, () => window.__same !== true)))).some(Boolean);

/** Library files saved through the API as @a cookie: the answer's status. */
async function post(cookie, files, url = LIBRARIES) {
  const form = new FormData();
  for (const [path, text] of Object.entries(files)) form.append("files", new Blob([text]), path.split("/").pop());
  form.append("paths", JSON.stringify(Object.keys(files)));
  return (await fetch(url, { method: "POST", body: form, headers: { cookie } })).status;
}
const filesOf = async (cookie, query = "") => {
  const res = await fetch(`${LIBRARIES}${query}`, { headers: { cookie } });
  return { status: res.status, body: await res.json() };
};

try {
  // ---- The organization, its people, and its project
  const { cookie } = testSession();
  const made = await fetch(`${base}/api/auth/organization/create`, {
    method: "POST",
    headers: { cookie, origin: base, "content-type": "application/json" },
    body: JSON.stringify({ name: "Team Lab", slug: ORG }),
  });
  if (!made.ok) throw new Error(`the organization: HTTP ${made.status} ${await made.text()}`);
  const bob = testSession("Bob");
  testSession("Alice"); // (an editor of "test" as well)
  const alice = testAccount(dataDir, { login: "alice", name: "Alice", role: "editor", in: ORG });
  const vera = testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer", in: ORG });
  await createProject(`${OWN}.kicad_sym`, {}, "sharedcopper.symlibdoc.v1", ORG);
  const [aliceCtx, veraCtx] = [await viewer(alice), await viewer(vera)];
  const [a, v] = await Promise.all([openProject("Alice", aliceCtx), openProject("Vera", veraCtx)]);
  const LIB = `/${ORG}/-/symbols/Team.kicad_sym`;

  if (runs("O1")) {
    await symbolsFor(v, "Device:R"); // (she uses libraries already)
    const before = (await api("")).files.length;
    await manage(a);
    const tabs = await a.page.locator(`${DIALOG} [role=radio]`).allTextContents();
    const about = [await note(a)];
    await tab(a, "org");
    about.push(await note(a));
    const none = await rows(a);
    await add(a, [symFile("Team.kicad_sym", symbolLib(3))]);
    const uploads = await says(a, "Team", /Uploads when you save/);
    await shot(a, "o1-dialog");
    await save(a);
    await closed(a);
    const { found, info } = (await until(async () => ((s) => s.found.length && s)(await symbolsFor(v, "Team:X")), 30000)) || { found: [], info: "" };
    const { body } = await filesOf(alice.cookie, "?contents=1");
    const table = body.files.find((f) => f.path === "sym-lib-table")?.text ?? "";
    step("O1 a library added for the organization: Vera has it at once, without a reload, and it's no file of the project's", {
      tabs: tabs.join() === "This Project,Team Lab,All My Projects",
      about: /in Team Lab or All My Projects/.test(about[0]) && /everyone in Team Lab/.test(about[1]),
      empty: Object.keys(none).length === 0,
      uploads,
      hers: found.join() === "Team:X · organization" && info.includes("library test part 3"),
      table: table.includes("${SHAREDCOPPER_ORG_LIBS}/libs/Team.kicad_sym") && !table.includes("KICAD10"),
      stored: body.files.some((f) => f.path === "libs/Team.kicad_sym") && body.name === "Team Lab" && body.write === true,
      notTheProjects: (await api("")).files.length === before,
      noReload: !(await reloaded(a, v)),
    }, { tabs, about, none, found, info, table });
  }

  if (runs("O2")) {
    // "Both" in the organization's and Alice's own, "All" in every table
    await manage(a, "org");
    await add(a, [symFile("Both.kicad_sym", symbolLib(5)), symFile("All.kicad_sym", symbolLib(5))]);
    await says(a, "All", /Uploads when you save/);
    await tab(a, "user");
    await add(a, [symFile("Both.kicad_sym", symbolLib(7)), symFile("All.kicad_sym", symbolLib(7))]);
    await says(a, "All", /Uploads when you save/);
    await tab(a, "project");
    await add(a, [symFile("All.kicad_sym", symbolLib(9))]);
    await says(a, "All", /Uploads when you save/);
    await save(a);
    await closed(a);
    await manage(a, "org");
    await says(a, "All", /Overridden/);
    const overOrg = await rows(a);
    await tab(a, "user");
    await says(a, "All", /Overridden/);
    const overOwn = await rows(a);
    await cancel(a);
    const [both, all] = [await symbolsFor(a, "Both:X"), await symbolsFor(a, "All:X")];
    const hers = (await until(async () => ((s) => s.found.length && s)(await symbolsFor(v, "Both:X")), 30000)) || null;
    step("O2 one nickname in every table: the project's, then the organization's, then the user's own; the dialog says which", {
      own: /in Team Lab\.$/.test(overOwn.Both) && /in This Project\.$/.test(overOwn.All),
      org: /in This Project\.$/.test(overOrg.All) && !/Overridden/.test(overOrg.Both),
      both: both.found.join() === "Both:X · organization" && both.info.includes("library test part 5"),
      all: all.found.join() === "All:X · project" && all.info.includes("library test part 9"),
      vera: !!hers && hers.info.includes("library test part 5"),
    }, { overOwn, overOrg, both, all, hers });
  }

  if (runs("O3")) {
    await manage(a, "org");
    const last = a.page.locator(`${DIALOG} .lib-row[data-row]`).last();
    await last.locator(".lib-more summary").click();
    await last.locator(".lib-more input").first().fill("Alice's words");
    const { body } = await filesOf(alice.cookie, "?contents=1&path=sym-lib-table");
    const only = body.files.filter((f) => f.text !== undefined).map((f) => f.path);
    const theirs = body.files.find((f) => f.path === "sym-lib-table").text.replace(/\n\)\s*$/, '\n  (lib (name "Later")(type "KiCad")(uri "${SHAREDCOPPER_ORG_LIBS}/libs/Later.kicad_sym")(options "")(descr ""))\n)\n');
    const status = await post(cookie, { "sym-lib-table": theirs, "libs/Later.kicad_sym": symbolLib(4) });
    await save(a);
    const question = await a.page.waitForSelector(`${DIALOG} .dlg-question`, { timeout: 30000 }).then((q) => q.textContent());
    await shot(a, "o3-refused");
    const kept = !(await filesOf(alice.cookie, "?contents=1")).body.files.find((f) => f.path === "sym-lib-table").text.includes("Alice's words");
    await a.page.click(`${DIALOG} button:has-text("Discard Mine")`);
    const now = await until(async () => "Later" in (await rows(a)), 30000);
    await cancel(a);
    step("O3 someone else saved the organization's table meanwhile: the question, and their version", {
      status: status === 200,
      only: only.join() === "sym-lib-table",
      question: question.startsWith("Someone else saved Team Lab's library table while you were editing it."),
      kept,
      now,
    }, { status, only, question });
  }

  if (runs("O4")) {
    await manage(v, "org");
    const locked = await ev(v, (d) => ({ inputs: [...document.querySelectorAll(`${d} .lib-row input`)].every((i) => i.disabled), tools: document.querySelector(`${d} .lib-tools`).hidden }), DIALOG);
    const about = await note(v);
    await shot(v, "o4-viewer");
    await cancel(v);
    const before = (await filesOf(alice.cookie)).body.files.length;
    const change = { "libs/No.kicad_sym": symbolLib(2) };
    const statuses = {
      veraReads: (await filesOf(vera.cookie)).body.write,
      veraSaves: await post(vera.cookie, change),
      bobReads: (await filesOf(bob.cookie)).status,
      bobSaves: await post(bob.cookie, change),
      outReads: (await filesOf("")).status,
      outSaves: await post("", change),
      personal: (await fetch(`${base}/api/orgs/${TEST_ORG}/libraries`, { headers: { cookie } })).status,
      outside: await post(alice.cookie, { "../x.kicad_sym": symbolLib(2) }),
    };
    step("O4 a viewer sees the organization's table and can't change it; nobody outside it has any of it", {
      locked: locked.inputs && locked.tools && about === "You can use Team Lab's libraries but not change them.",
      statuses: JSON.stringify(Object.values(statuses)) === "[false,403,404,404,401,401,404,400]",
      nothing: (await filesOf(alice.cookie)).body.files.length === before,
    }, { locked, about, statuses });
  }

  if (runs("O5")) {
    if (!(await filesOf(alice.cookie)).body.files.some((f) => f.path === "libs/Team.kicad_sym")) {
      const table = `(sym_lib_table\n  (version 7)\n  (lib (name "Team")(type "KiCad")(uri "\${SHAREDCOPPER_ORG_LIBS}/libs/Team.kicad_sym")(options "")(descr ""))\n)\n`;
      await post(alice.cookie, { "sym-lib-table": table, "libs/Team.kicad_sym": symbolLib(3) });
    }
    await manage(a, "org");
    const link = a.page.locator(`${DIALOG} a.lib-open[aria-label^="Open Team "]`);
    const href = await link.waitFor({ state: "visible", timeout: 30000 }).then(() => link.getAttribute("href"), () => null);
    await cancel(a);
    const [lib, hers] = await Promise.all([openLibrary("Alice", { ctx: aliceCtx, url: LIB }), openLibrary("Vera", { ctx: veraCtx, url: LIB })]);
    const crumbs = await lib.page.textContent("#repo-crumbs");
    const names = await listed(lib);
    const error = await ev(lib, () => window.sharedcopperLibrary.editor.edit({ op: "new", name: "Fresh", reference: "U" }));
    const seen = await has(hers, "Fresh").then(() => true, () => false);
    const editable = [await ev(lib, () => window.sharedcopperLibrary.editor.editable), await ev(hers, () => window.sharedcopperLibrary.editor.editable)];
    await settled(lib);
    await shot(lib, "o5-library");
    const listedThere = await until(async () => (await symbolsFor(v, "Team:Fresh")).found.length === 1, 45000);
    const history = await (await fetch(`${LIBRARIES}/history?path=libs/Team.kicad_sym`, { headers: { cookie: vera.cookie } })).json();
    const nobodys = (await fetch(`${LIBRARIES}/history?path=libs/Team.kicad_sym`, { headers: { cookie: bob.cookie } })).status;
    const outside = watch("Bob", await (await viewer(bob)).newPage());
    await outside.page.goto(`${base}${LIB}`);
    const told = await until(async () => /aren't a member of the organization/.test(await outside.page.textContent("#placeholder")), 60000);
    await shot(outside, "o5-not-a-member");
    for (const p of [lib, hers, outside]) await p.page.close();
    step("O5 the library's page: Alice's edit is on Vera's, who can only look, and soon in the chooser; Bob has no such library", {
      href: href === LIB,
      crumbs: crumbs.includes("Team Lab"),
      names: names.join() === "X",
      edited: !error && seen,
      editable: editable.join() === "true,false",
      listedThere,
      history: history.versions?.[0]?.author === "Alice" && nobodys === 404,
      told,
    }, { href, crumbs, names, error, editable, history: JSON.stringify(history).slice(0, 400), nobodys });
  }

  if (runs("O6")) {
    const COPY = "#save-copy";
    const lib = await openLibrary("Alice", { ctx: aliceCtx, url: `${site.projectUrl}/-/symbols/${OWN}.kicad_sym` });
    await row(lib, "LM358N").click();
    await lib.page.waitForFunction(() => window.sharedcopperLibrary.editor.current.name === "LM358N");
    await lib.page.click('#part-info .lib-actions button:text-is("Save a Copy…")');
    await lib.page.waitForSelector(`${COPY}[open]`, { timeout: 30000 });
    await lib.page.click(`${COPY} [role=option]:has(.sym-name:text-is("New library…"))`);
    const places = await lib.page.locator(`${COPY} [role=radio]`).allTextContents();
    await lib.page.click(`${COPY} [role=radio]:text-is("Team Lab")`);
    await lib.page.locator(`${COPY} label.field`, { hasText: "Library name" }).locator("input").fill("Shared copies");
    await shot(lib, "o6-save-a-copy");
    await lib.page.click(`${COPY} button[type=submit]`);
    await lib.page.waitForURL((u) => decodeURIComponent(u.pathname).endsWith("Shared copies.kicad_sym"), { timeout: 30000 });
    await ready(lib);
    const at = decodeURIComponent(new URL(lib.page.url()).pathname);
    const { files } = (await filesOf(alice.cookie, "?contents=1")).body;
    const table = files.find((f) => f.path === "sym-lib-table").text;
    const found = await until(async () => (await symbolsFor(v, "Shared copies:LM358N")).found.length === 1, 30000);
    await lib.page.close();
    step("O6 Save a Copy into a new library of the organization's, in its table, and in everyone's choosers", {
      places: places.join() === "This Project,Team Lab,All My Projects",
      at: at === `/${ORG}/-/symbols/Shared copies.kicad_sym`,
      file: !!files.find((f) => f.path === "libs/Shared copies.kicad_sym")?.text.includes('(symbol "LM358N"'),
      table: table.includes("${SHAREDCOPPER_ORG_LIBS}/libs/Shared copies.kicad_sym"),
      found,
    }, { places, at, table });
  }

  if (runs("O7")) {
    const team = { ...site };
    await createProject(`${OWN}.kicad_sym`, {}, "sharedcopper.symlibdoc.v1");
    const other = await openProject("Alice", await context("Alice"));
    await manage(other);
    const tabs = await other.page.locator(`${DIALOG} [role=radio]`).allTextContents();
    await cancel(other);
    const { found } = await symbolsFor(other, "Team:X");
    await other.page.close();
    Object.assign(site, team);
    step("O7 a project in a person's own space: no organization's tab, and none of its libraries", { tabs: tabs.join() === "This Project,All My Projects", found: found.length === 0 }, { tabs, found });
  }
  step("no page had an error", { none: pageErrors.length === 0 }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
