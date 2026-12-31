// SPDX-License-Identifier: AGPL-3.0-or-later
// Project Files end to end (P6 c; app/src/pages/files.ts), with the document server (data dir) and headless Chromium
// pages, on KiCad's complex_hierarchy demo with a footprint library and files pushed with git. Alice is an owner, Vera a
// viewer of an organization of its own, Bob isn't in it.
//   F1  Project Files on the project page's ⋯ menu lists KiCad's files and the repository's others, each with what it is
//   F2  a folder opens in place, with an address of its own (Back, a reload, and the path above the list work)
//   F3  each file opens where it's edited (a footprint in its library's editor), and downloads as it is now
//   F4  files added to the folder shown: at once when nothing is replaced, KiCad's into the project and others into git
//   F5  the project's own folder with a changed sheet and a changed document: what would change is shown first; Cancel
//       changes nothing, Update files changes the live schematic
//   F6  Delete asks in its row (Esc keeps the file); a folder's last file takes the page back up; sheets have no Delete
//   F7  a drop anywhere on the page, a folder in it, goes to the folder shown
//   F8  a viewer sees and downloads, and can't change anything, through the API too; others are told there's nothing here
//   F10 Update Files… on the project page says the same of the same files: a changed sheet, and a project file as downloaded
//       that is no change
//   F11 a library saved while a project opens is taken in: the page doesn't load again
//   F9  on a phone: every row's actions are there, and nothing is wider than the screen
//
//   node project-files.mjs <library-editor.mjs's arguments>
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { testAccount, testSession } from "../../server/test/test-org.ts";
import { api, base, context, crashed, createProject, dataDir, ev, finish, git, out, pageErrors, renderer, runs, site, step, until, unzipSync, viewer, watch } from "./library-harness.mjs";

const ORG = "bench";
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
const pad = (name, x = 1) => `(footprint "${name}" (version 20241229) (generator "pcbnew") (generator_version "9.0") (layer "F.Cu")
  (property "Reference" "REF**" (at 0 -2 0) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))))
  (property "Value" "${name}" (at 0 2 0) (layer "F.Fab") (effects (font (size 1 1) (thickness 0.15))))
  (attr smd)
  (pad "1" smd rect (at -${x} 0) (size 1 1) (layers "F.Cu" "F.Mask" "F.Paste"))
  (pad "2" smd rect (at ${x} 0) (size 1 1) (layers "F.Cu" "F.Mask" "F.Paste"))
)
`;

// ---- The page
const files = (folder = "") => `${site.projectUrl}/-/files${folder ? `/${folder}` : ""}`;
const loaded = (p) => p.page.waitForSelector('#page[aria-busy="false"]', { timeout: 60000 });
async function openFiles(name, folder, ctx) {
  const p = watch(name, await ctx.newPage());
  await p.page.goto(`${base}${files(folder)}`);
  await loaded(p);
  return p;
}
/** The rows: name -> what it is, its size, and its actions. */
const rows = (p) =>
  ev(p, () =>
    Object.fromEntries(
      [...document.querySelectorAll(".file-row")].map((r) => [
        r.querySelector(".row-main").firstElementChild.firstChild.textContent,
        { sub: r.querySelector(".row-sub").textContent, to: r.querySelector(".row-main a")?.getAttribute("href") ?? null, actions: [...r.querySelectorAll(".file-actions > *")].map((a) => a.textContent) },
      ]),
    ),
  );
const row = (p, path) => p.page.locator(`.file-row[data-path="${path}"]`);
const status = (p) => p.page.textContent(".files-card .form-status");
const says = (p, re) => until(async () => re.test(await status(p)), 60000);
const heading = (p) => p.page.textContent(".files-card h2");
const pick = (p, list) => p.page.locator('input[type=file]:not([webkitdirectory])').setInputFiles(list.map(([name, text]) => ({ name, mimeType: "application/octet-stream", buffer: Buffer.from(text) })));
const list = async () => (await api("/files")).files;
const paths = async () => (await list()).map((f) => f.path);
/** A sheet as it is now. */
const sheet = async (path) => (await fetch(`${base}/api/projects/${site.projectId}/download?format=kicad10&path=${encodeURIComponent(path)}`)).text();

try {
  const { cookie } = testSession();
  const made = await fetch(`${base}/api/auth/organization/create`, { method: "POST", headers: { cookie, origin: base, "content-type": "application/json" }, body: JSON.stringify({ name: "Bench", slug: ORG }) });
  if (!made.ok) throw new Error(`the organization: HTTP ${made.status} ${await made.text()}`);
  testSession("Alice");
  testAccount(dataDir, { login: "alice", name: "Alice", role: "owner", in: ORG });
  const vera = testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer", in: ORG });
  await createProject("lib/Bench.pretty", { "lib/Bench.pretty/R2.kicad_mod": pad("R2"), "lib/Bench.pretty/R10.kicad_mod": pad("R10") }, "sharedcopper.fplibdoc.v1", ORG);
  const alice = await context("Alice");

  // Files outside the project, pushed with git
  const clone = join(out, "clone");
  await git(out, "clone", "-q", `${base}${site.projectUrl}.git`, clone);
  await mkdir(join(clone, "docs"));
  await writeFile(join(clone, "docs", "bring-up.md"), "Power first.\n");
  await writeFile(join(clone, "README.md"), "# Bench\n");
  await git(clone, "add", "docs/bring-up.md", "README.md");
  await git(clone, "commit", "-q", "-m", "Notes");
  await git(clone, "push", "-q", "origin", "HEAD:master");

  if (runs("F1")) {
    const p = watch("Alice", await alice.newPage());
    await p.page.goto(`${base}${site.projectUrl}?renderer=${renderer}`);
    await p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected, null, { timeout: 180000 });
    await p.page.click("#doc-menu-btn");
    await Promise.all([p.page.waitForURL((u) => u.pathname.endsWith("/-/files"), { timeout: 60000 }), p.page.click('.popup-menu [role=menuitem][data-label="Project Files"]')]);
    await loaded(p);
    const r = await rows(p);
    await shot(p, "f1-files");
    step("F1 Project Files on the ⋯ menu: KiCad's files and the repository's others, each with what it is", {
      folders: Object.keys(r).slice(0, 4).join() === "complex_hierarchy.pretty,docs,lib,ampli_ht.kicad_sch",
      counts: /^Folder·1 file$/.test(r.docs?.sub) && /^Folder·2 files$/.test(r.lib?.sub),
      root: /^Main schematic sheet·\d+ KB$/.test(r["complex_hierarchy.kicad_sch"]?.sub),
      sheet: /^Schematic sheet·/.test(r["ampli_ht.kicad_sch"]?.sub),
      board: r["complex_hierarchy.kicad_pcb"]?.sub === "Board",
      other: r["README.md"]?.sub === "MD file·8 B",
      actions: r["README.md"]?.actions.join() === "Download,Delete" && r["ampli_ht.kicad_sch"]?.actions.join() === "Download" && r["complex_hierarchy.kicad_pcb"]?.actions.join() === "Download",
      title: (await p.page.title()).startsWith("Files · "),
    }, { rows: r });
    await p.page.close();
  }

  if (runs("F2")) {
    const p = await openFiles("Alice", "", alice);
    await ev(p, () => void (window.__same = true));
    await row(p, "lib").locator("a").first().click();
    const lib = { at: new URL(p.page.url()).pathname, rows: await rows(p), heading: await heading(p) };
    await row(p, "lib/Bench.pretty").locator(".row-main a").click();
    const pretty = { at: new URL(p.page.url()).pathname, names: Object.keys(await rows(p)), heading: await heading(p), editor: await p.page.getAttribute(".files-card .card-head a.btn", "href") };
    await shot(p, "f2-library");
    await p.page.goBack();
    const back = { at: new URL(p.page.url()).pathname, heading: await heading(p) };
    await p.page.goForward();
    await p.page.click('.crumbs a:text-is("Files")');
    const top = { at: new URL(p.page.url()).pathname, readme: "README.md" in (await rows(p)) };
    const same = await ev(p, () => window.__same === true);
    await p.page.goto(`${base}${files("lib/Bench.pretty")}`);
    await loaded(p);
    step("F2 a folder opens in place and has its own address: Back, a reload, and the path above the list", {
      lib: lib.at === files("lib") && lib.heading === "lib" && lib.rows["Bench.pretty"]?.sub === "Footprint library·2 files",
      editorAction: lib.rows["Bench.pretty"]?.actions.join() === "Open in Footprint Editor,Delete",
      pretty: pretty.at === files("lib/Bench.pretty") && pretty.names.join() === "R2.kicad_mod,R10.kicad_mod" && pretty.editor === `${site.projectUrl}/-/footprints/lib/Bench.pretty`,
      back: back.at === files("lib") && back.heading === "lib",
      top: top.at === files() && top.readme,
      noReload: same,
      reloaded: Object.keys(await rows(p)).join() === "R2.kicad_mod,R10.kicad_mod",
    }, { lib, pretty, back, top });
    await p.page.close();
  }

  if (runs("F3")) {
    const p = await openFiles("Alice", "lib/Bench.pretty", alice);
    await p.page.click('.row-main a:text-is("R10.kicad_mod")');
    await p.page.waitForFunction(() => window.sharedcopperLibrary?.editor.current?.name, null, { timeout: 180000 });
    const part = await ev(p, () => window.sharedcopperLibrary.editor.current.name);
    await p.page.goto(`${base}${files()}`);
    await loaded(p);
    const r = await rows(p);
    const download = async (path) => {
      await row(p, path).hover();
      const [d] = await Promise.all([p.page.waitForEvent("download"), row(p, path).locator('a:text-is("Download")').click()]);
      return { name: d.suggestedFilename(), text: await readFile(await d.path(), "utf8") };
    };
    const [sch, pcb, pro, readme] = [await download("ampli_ht.kicad_sch"), await download("complex_hierarchy.kicad_pcb"), await download("complex_hierarchy.kicad_pro"), await download("README.md")];
    const zip = unzipSync(new Uint8Array(await (await fetch(`${base}/api/projects/${site.projectId}/download?format=kicad10`)).arrayBuffer()));
    const zipped = (path) => Buffer.from(zip[`complex_hierarchy/${path}`] ?? []).toString("utf8");
    const [tab] = await Promise.all([p.page.context().waitForEvent("page"), p.page.click('.row-main a:has-text("README.md")')]);
    await tab.waitForLoadState();
    const raw = await tab.textContent("body");
    await tab.close();
    step("F3 each file opens where it's edited and downloads as it is now", {
      part: part === "R10",
      links: r["ampli_ht.kicad_sch"].to === `${site.projectUrl}?sheet=ampli_ht.kicad_sch` && r["complex_hierarchy.kicad_pro"].to === site.projectUrl && r["complex_hierarchy.kicad_pcb"].to === `${site.projectUrl}/-/board`,
      sheet: sch.name === "ampli_ht.kicad_sch" && sch.text.startsWith("(kicad_sch") && sch.text === zipped("ampli_ht.kicad_sch"),
      board: pcb.name === "complex_hierarchy.kicad_pcb" && pcb.text.startsWith("(kicad_pcb"),
      project: pro.name === "complex_hierarchy.kicad_pro" && pro.text === zipped("complex_hierarchy.kicad_pro"),
      other: readme.name === "README.md" && readme.text === "# Bench\n",
      raw: raw.trim() === "# Bench",
    }, { part, sizes: [sch, pcb, pro, readme].map((d) => [d.name, d.text.length]), raw });
    await p.page.close();
  }

  if (runs("F4")) {
    const p = await openFiles("Alice", "lib/Bench.pretty", alice);
    await pick(p, [["L1.kicad_mod", pad("L1", 2)]]);
    const added = await says(p, /^Added 1 file\.$/);
    const inLib = Object.keys(await rows(p));
    await p.page.click('.crumbs a:text-is("Files")');
    await row(p, "docs").locator(".row-main a").click();
    await pick(p, [["test plan.md", "1. Look.\n"], ["pinout.csv", "1,GND\n"]]);
    const two = await says(p, /^Added 2 files\.$/);
    const inDocs = Object.keys(await rows(p));
    await pick(p, [["pinout.csv", "1,GND\n"]]);
    const again = await says(p, /already here, just as it is/);
    await git(clone, "pull", "-q", "origin", "master");
    const log = (await git(clone, "log", "-1", "--format=%an|%s", "--", "docs/pinout.csv")).trim();
    step("F4 added to the folder shown: a footprint into the project, other files into git", {
      added, two, again,
      inLib: inLib.join() === "L1.kicad_mod,R2.kicad_mod,R10.kicad_mod",
      inDocs: inDocs.join() === "bring-up.md,pinout.csv,test plan.md",
      git: (await readFile(join(clone, "docs", "test plan.md"), "utf8")).trim() === "1. Look." && log.startsWith("Alice|"),
      imported: (await api("/imports")).at(-1).files.some((f) => f.path === "lib/Bench.pretty/L1.kicad_mod"),
    }, { inLib, inDocs, log, status: await status(p) });
    await p.page.close();
  }

  if (runs("F5")) {
    const p = await openFiles("Alice", "", alice);
    // The project's folder as someone has it on disk, with one value and one document changed
    const own = join(out, "on-disk", "complex_hierarchy");
    const text = await sheet("ampli_ht.kicad_sch");
    const value = /\(property "Value" "([^"]+)"/g;
    const values = [...text.matchAll(value)].map((m) => m[1]);
    const resistor = values.find((v) => /^\d+K$/i.test(v));
    await mkdir(join(own, "docs"), { recursive: true });
    await writeFile(join(own, "complex_hierarchy.kicad_pro"), await sheet("complex_hierarchy.kicad_pro"));
    // (in the placed symbols, not the sheet's copy of the library)
    const placed = text.indexOf("(lib_id ");
    await writeFile(join(own, "ampli_ht.kicad_sch"), text.slice(0, placed) + text.slice(placed).replace(`(property "Value" "${resistor}"`, '(property "Value" "4K75"'));
    await writeFile(join(own, "docs", "bring-up.md"), "Power last.\n");
    const folder = p.page.locator("input[webkitdirectory]");
    await folder.setInputFiles(own);
    await p.page.waitForSelector(".files-review:not([hidden])", { timeout: 60000 });
    const plan = await p.page.locator(".files-review").innerText();
    await shot(p, "f5-review");
    await p.page.click('.files-review button:text-is("Cancel")');
    const kept = !(await sheet("ampli_ht.kicad_sch")).includes('"4K75"');
    await folder.setInputFiles(own);
    await p.page.waitForSelector(".files-review:not([hidden])", { timeout: 60000 });
    await p.page.click('.files-review button:text-is("Update files")');
    const done = await says(p, /^Replaced 1 file and updated the schematic\.$/);
    step("F5 the project's own folder with changes: shown first; Cancel changes nothing, Update files the live schematic", {
      plan: /Schematic\s+Edits 1 symbol/.test(plan) && /Replace docs\/bring-up\.md/.test(plan) && !/kicad_pro/.test(plan) && !/complex_hierarchy\//.test(plan),
      kept,
      done,
      live: (await sheet("ampli_ht.kicad_sch")).includes('"4K75"'),
      document: (await (await fetch(`${base}${site.projectUrl}/-/raw/master/docs/bring-up.md`, { headers: { cookie } })).text()) === "Power last.\n",
      noCopy: !(await paths()).some((f) => f.startsWith("complex_hierarchy/")),
    }, { resistor, plan, status: await status(p) });
    await p.page.close();
  }

  if (runs("F6")) {
    const p = await openFiles("Alice", "lib/Bench.pretty", alice);
    const del = async (path) => {
      await row(p, path).hover();
      await row(p, path).locator('button:text-is("Delete")').click();
    };
    await del("lib/Bench.pretty/R2.kicad_mod");
    const asked = await p.page.textContent(".confirm-text");
    const safe = await ev(p, () => document.activeElement.textContent);
    await shot(p, "f6-delete");
    await p.page.keyboard.press("Escape");
    const kept = (await paths()).includes("lib/Bench.pretty/R2.kicad_mod") && (await p.page.locator(".confirm").count()) === 0;
    await del("lib/Bench.pretty/R2.kicad_mod");
    await p.page.click('.confirm button:text-is("Delete")');
    const one = await says(p, /^Deleted R2\.kicad_mod\.$/);
    // A folder of the repository's, then the folder it leaves empty isn't there anymore
    await p.page.goto(`${base}${files()}`);
    await loaded(p);
    await pick(p, [["notes.txt", "x\n"]]);
    await says(p, /^Added/);
    await del("docs");
    const whole = await p.page.textContent(".confirm-text");
    await p.page.click('.confirm button:text-is("Delete")');
    const folder = await says(p, /^Deleted docs\.$/);
    await del("notes.txt");
    await p.page.click('.confirm button:text-is("Delete")');
    await says(p, /^Deleted notes\.txt\.$/);
    const left = await paths();
    await p.page.goto(`${base}${files("lib/Bench.pretty")}`);
    await loaded(p);
    for (const path of left.filter((f) => f.startsWith("lib/Bench.pretty/"))) {
      await del(path);
      await p.page.click('.confirm button:text-is("Delete")');
      await until(async () => !(await row(p, path).count()));
    }
    const up = { at: new URL(p.page.url()).pathname, heading: await heading(p) };
    await git(clone, "pull", "-q", "origin", "master");
    step("F6 Delete asks in the row; a folder goes with its files, and its last file takes the page back up", {
      asked: asked === "Delete R2.kicad_mod? Footprints already placed stay.",
      safe: safe === "Cancel",
      kept,
      one,
      whole: /^Delete docs( and the \d files in it)?\?$/.test(whole),
      folder,
      gone: !left.some((f) => /^docs\/|^notes\.txt$|R2\.kicad_mod$/.test(f)) && left.includes("README.md"),
      git: (await git(clone, "ls-files")).split("\n").every((f) => !/^docs\/|notes\.txt/.test(f)),
      up: up.at === files() && up.heading !== "Bench.pretty",
    }, { asked, whole, left, up });
    await p.page.close();
  }

  if (runs("F7")) {
    const p = await openFiles("Alice", "", alice);
    // (A synthetic drag: its files have no folders, as a drop of files alone)
    const drag = (type) =>
      ev(p, (t) => {
        window.__dt ??= (() => {
          const d = new DataTransfer();
          d.items.add(new File(["void setup() {}\n"], "main.c"));
          return d;
        })();
        document.querySelector("h1").dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: window.__dt }));
      }, type);
    await drag("dragenter");
    const over = { shown: await p.page.isVisible(".files-drop"), text: await p.page.textContent(".files-drop span") };
    await shot(p, "f7-drop");
    await drag("dragleave");
    const left = !(await p.page.isVisible(".files-drop"));
    await drag("dragenter");
    await drag("drop");
    const dropped = await says(p, /^Added 1 file\.$/);
    step("F7 a drop anywhere on the page adds to the folder shown", {
      over: over.shown && over.text === "Add to the project",
      left,
      dropped,
      hidden: !(await p.page.isVisible(".files-drop")),
      there: (await paths()).includes("main.c"),
    }, { over, status: await status(p) });
    await p.page.close();
  }

  if (runs("F8")) {
    const ctx = await viewer(vera);
    const p = await openFiles("Vera", "", ctx);
    const r = await rows(p);
    const adding = await p.page.locator("#add-files, input[type=file], .files-hint").count();
    await shot(p, "f8-viewer");
    const form = new FormData();
    form.append("files", new Blob(["x"]), "x.txt");
    form.append("paths", '["x.txt"]');
    form.append("exact", "1");
    const refused = (await fetch(`${base}/api/projects/${site.projectId}/files`, { method: "POST", body: form, headers: { cookie: vera.cookie } })).status;
    const bobs = await fetch(`${base}${files()}`, { headers: { cookie: testSession("Bob").cookie } });
    const lists = await fetch(`${base}/api/projects/${site.projectId}/files`, { headers: { cookie: testSession("Bob").cookie } });
    step("F8 a viewer looks and downloads, and changes nothing; others are told there's nothing here", {
      looks: Object.keys(r).includes("README.md") && Object.values(r).every((x) => !x.actions.includes("Delete")) && r["README.md"].actions.join() === "Download",
      adding: adding === 0,
      refused: refused === 403,
      bob: bobs.status === 404 && lists.status === 404,
    }, { refused, bobs: bobs.status, lists: lists.status });
    await ctx.close();
  }

  if (runs("F10")) {
    const p = watch("Alice", await alice.newPage());
    await p.page.goto(`${base}${site.projectUrl}?renderer=${renderer}`);
    await p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected, null, { timeout: 180000 });
    const text = await sheet("ampli_ht.kicad_sch");
    const placed = text.indexOf("(lib_id ");
    const changed = text.slice(0, placed) + text.slice(placed).replace(/\(property "Value" "[^"]*K"/i, '(property "Value" "1K21"');
    const choose = (list) => p.page.locator("#update-files-dialog input[type=file]:not([webkitdirectory])").setInputFiles(list.map(([name, t]) => ({ name, mimeType: "application/octet-stream", buffer: Buffer.from(t) })));
    const preview = (re) => until(async () => re.test(await p.page.innerText("#update-files-dialog .update-preview")), 60000);
    await p.page.click("#doc-menu-btn");
    await p.page.click('.popup-menu [role=menuitem][data-label="Update Files…"]');
    const pro = await sheet("complex_hierarchy.kicad_pro");
    await choose([["complex_hierarchy.kicad_pro", pro]]);
    const same = await preview(/already match the project/);
    await choose([["complex_hierarchy.kicad_pro", pro], ["ampli_ht.kicad_sch", changed]]);
    const plan = await preview(/Edits 1 symbol/);
    const text2 = await p.page.innerText("#update-files-dialog .update-preview");
    await p.page.click('#update-files-dialog button[type=submit]:text-is("Update Files")');
    const done = await preview(/^Files updated: schematic version \d+\.$/);
    step("F10 Update Files… says the same: the project file as downloaded is no change, a changed sheet is one", {
      same, plan, done,
      only: !/kicad_pro/.test(text2),
      live: (await sheet("ampli_ht.kicad_sch")).includes('"1K21"'),
    }, { text2, now: await p.page.innerText("#update-files-dialog .update-preview") });
    await p.page.close();
  }

  if (runs("F11")) {
    const p = watch("Alice", await alice.newPage());
    let loads = 0;
    p.page.on("load", () => (loads += p.page.url() === "about:blank" ? 0 : 1));
    let asked;
    const waits = new Promise((r) => (asked = r));
    let go;
    const held = new Promise((r) => (go = r));
    // The board is open, and the schematic's files are on their way
    await p.page.route("**/api/projects/*/files/**", async (route) => {
      asked();
      await held;
      await route.continue();
    });
    await p.page.goto(`${base}${site.projectUrl}?renderer=${renderer}`);
    await waits;
    const form = new FormData();
    form.append("files", new Blob([pad("R2", 2)]), "R2.kicad_mod");
    form.append("paths", '["lib/Bench.pretty/R2.kicad_mod"]');
    form.append("exact", "1");
    const saved = (await fetch(`${base}/api/projects/${site.projectId}/files`, { method: "POST", body: form, headers: { cookie } })).status;
    // (What the server tells the page is there before the page goes on)
    await p.page.waitForTimeout(1000);
    go();
    await p.page.waitForFunction(() => window.sharedcopper?.project?.session?.connected, null, { timeout: 60000 });
    const said = await until(async () => /updated the project's libraries/.test(await p.page.textContent("#status")), 20000);
    await p.page.waitForTimeout(1500);
    const reason = await ev(p, () => window.sharedcopper.collab?.session?.reloadReason ?? null);
    step("F11 a library saved while a project opens is taken in: the page doesn't load again", { saved: saved === 200, once: loads === 1, reason: reason === null }, { saved, loads, reason, said });
    await p.page.close();
  }

  if (runs("F9")) {
    const ctx = await context("Alice", { viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
    const p = await openFiles("Alice", "", ctx);
    const s = await ev(p, () => ({
      wide: document.documentElement.scrollWidth,
      actions: [...document.querySelectorAll(".file-actions > *")].map((a) => getComputedStyle(a).opacity),
    }));
    await shot(p, "f9-phone");
    step("F9 on a phone: every row's actions show, and nothing is wider than the screen", { wide: s.wide <= 390, actions: s.actions.length > 3 && s.actions.every((o) => o === "1") }, s);
    await ctx.close();
  }

  step("no page error", { none: pageErrors.length === 0 }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
