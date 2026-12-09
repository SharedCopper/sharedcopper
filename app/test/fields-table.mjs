// SPDX-License-Identifier: AGPL-3.0-or-later
// M10 c end to end: the Symbol Fields Table and BOM export (core-harness/src/sch_fields_table.h) with the
// document server (data dir) and headless Chromium pages (Alice, Bob) on one project (KiCad's
// complex_hierarchy demo).
//   F1  the edit actions open the Symbol Fields Table: KiCad's Default Editing view (grouped), the built-in
//       view and format presets; nothing sent
//   F2  the view: a preset, Group symbols off, sorting by a column header, the filter; nothing sent
//   F3  cell edits (a group row's value for every member, DNP, a new field) stay in the table, marked as
//       edited; nothing sent; Bob's table is open with an edit of his own
//   F4  Apply: one op group; Bob's schematic and open table have Alice's values, his own edit still pending
//   F5  undo of Apply is one step everywhere; redo brings it back
//   F6  a preset saved by Alice is in the project file and Bob's chips (one op); Bob deletes it
//   F7  the Export tab: TSV and CSV previews, Download BOM; the server's export (kicad-cli's sch export
//       bom) equals the preview; the XML for BOM scripts (page and server)
//   F8  phone width (390 px): the panel fits; taps edit a cell and apply
// Then the project downloaded for KiCad 10.0 is written to <out>/kicad10/ for
// scripts/compare/sch-v10-check.sh.
//
//   node fields-table.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --fplib <dir> --symlib <dir>
//                         --app <dist> --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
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
const port = Number(opt("port", "8778"));
const serverPath = opt("server");
const { zipSync, unzipSync } = createRequire(serverPath)("fflate");
const PROJECT = "complex_hierarchy";

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const dataDir = join(out, "data");

async function walk(dir) {
  const files = {};
  async function go(d) {
    for (const name of await readdir(d)) {
      const p = join(d, name);
      if ((await stat(p)).isDirectory()) await go(p);
      else files[relative(dir, p).split("\\").join("/")] = await readFile(p);
    }
  }
  await go(dir);
  return files;
}

const server = spawn(
  process.execPath,
  withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--fplib", opt("fplib"), ...(opt("symlib") ? ["--symlib", opt("symlib")] : []), "--app", opt("app"), "--port", String(port), "--data", dataDir]),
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
result.browser = `chromium ${browser.version()}`;
const step = (s) => {
  const ok = s.ok === true; // a check that came out undefined or null fails
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${ok ? "" : " " + JSON.stringify(s).slice(0, 2000)}`);
};
const logs = [];
let projectId = "";
/** The project's page (the upload's url: /<org>/<repo>). */
let projectUrl = "";
let boardId = "";

async function open(name, viewport = { width: 1400, height: 900 }, touch = false) {
  const ctx = await browser.newContext(signedIn({ viewport, deviceScaleFactor: 1, hasTouch: touch, isMobile: touch }, name));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  page.on("console", (m) => /error|warn/i.test(m.type()) && logs.push(`${name} ${m.type()}: ${m.text()}`));
  await page.goto(`${base}${projectUrl}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.project?.pane?.view?.camera && window.sharedcopper.project.session && window.sharedcopper.collab?.session, null, { timeout: 180000 });
  await page.waitForTimeout(300);
  return { ctx, page, name };
}

const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const schServer = async () => (await (await fetch(`${base}/api/projects/${projectId}/schematic`)).json());
const boardServer = async () => (await (await fetch(`${base}/api/boards/${boardId}`)).json());
const boardSeq = async () => (await boardServer()).seq;
const journal = async () =>
  (await readFile(join(dataDir, "boards", boardId, "journal.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

/** A rectangle's corners in one order, as core-harness/src/project_sync_script.cpp normalizes them. */
function normalizeRects(text) {
  const lines = text.split("\n");
  for (let i = 0; i + 2 < lines.length; i++) {
    if (!lines[i].includes("(fp_rect")) continue;
    const s = /^(\s*)\(start (\S+) (\S+)\)/.exec(lines[i + 1]);
    const e = /^(\s*)\(end (\S+) (\S+)\)/.exec(lines[i + 2]);
    if (!s || !e) continue;
    const [x0, y0, x1, y1] = [s[2], s[3], e[2], e[3]].map(Number);
    lines[i + 1] = `${s[1]}(start ${Math.min(x0, x1)} ${Math.min(y0, y1)})`;
    lines[i + 2] = `${e[1]}(end ${Math.max(x0, x1)} ${Math.max(y0, y1)})`;
  }
  return lines.join("\n");
}

/** Every page applied the server's latest groups (board and schematic) and agrees with it. */
async function converge(pages) {
  const t = Date.now();
  let last = null;
  while (Date.now() - t < 30000) {
    await Promise.all(pages.map((p) => ev(p, () => Promise.all([window.sharedcopper.project.session.settled(20000), window.sharedcopper.collab.session.settled(20000)]))));
    const srv = await schServer();
    const bseq = await boardSeq();
    const seqs = await Promise.all(pages.map((p) => ev(p, () => [window.sharedcopper.project.session.serverSeq, window.sharedcopper.collab.session.serverSeq])));
    if (seqs.every(([s, b]) => s === srv.seq && b === bseq)) {
      const sheets = await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.project.save())));
      const boards = await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.collab.boardHash())));
      const serverBoard = await ev(pages[0], () => window.sharedcopper.collab.serverHash());
      const schAgree = sheets.every((f) => JSON.stringify(f) === JSON.stringify(srv.files));
      let boardAgree = boards.every((h) => JSON.stringify(h.hash ?? h) === JSON.stringify(serverBoard.hash ?? serverBoard));
      let rectOrderOnly = false;
      if (!boardAgree) {
        // A rotated footprint's rectangles come back from an op with their corners swapped (same
        // geometry; ISSUES.md "Protobuf round trip"): the page that made the update writes them in
        // the library's order until it reloads. Equal but for that is the same board.
        const texts = await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.collab.boardText())));
        const serverText = new TextDecoder().decode(Uint8Array.from(atob(await ev(pages[0], async () => {
          const { data } = await window.sharedcopper.collab.session.serverSave();
          let s = "";
          for (const b of data) s += String.fromCharCode(b);
          return btoa(s);
        })), (c) => c.charCodeAt(0)));
        const want = normalizeRects(serverText);
        rectOrderOnly = boardAgree = texts.every((t) => normalizeRects(t) === want);
      }
      last = { schSeq: srv.seq, boardSeq: bseq, schAgree, boardAgree, rectOrderOnly };
      if (schAgree && boardAgree) return { converged: true, ...last };
    } else last = { schSeq: srv.seq, boardSeq: bseq, seqs };
    await new Promise((r) => setTimeout(r, 200));
  }
  return { converged: false, ...last };
}

const panelOf = (p) => ev(p, () => {
  const f = window.sharedcopper.project.fieldsTable;
  const t = f.table;
  return {
    shown: f.shown,
    ok: t?.ok,
    error: t?.error,
    columns: t?.columns ?? null,
    rows: t?.rows ?? null,
    settings: t?.settings ?? null,
    edited: t?.edited,
    symbols: t?.symbols,
    presets: f.presets ? { bom: f.presets.bom.map((x) => [x.name, !!x.builtIn]), formats: f.presets.formats.map((x) => [x.name, !!x.builtIn]) } : null,
    preview: f.preview,
    status: document.querySelector("#sch-fields .dlg-note")?.textContent ?? "",
    headers: [...document.querySelectorAll("#sch-fields .ft-grid th")].map((th) => th.textContent),
    gridRows: document.querySelectorAll("#sch-fields .ft-grid tbody tr").length,
  };
});
const col = (s, name) => s.columns.findIndex((c) => c.name === name);
/** A symbol's field in the page's save (the collaborative save: KiCad's s-expression on one line). */
const fieldOf = (p, ref, field) =>
  ev(p, async ([r, f]) => {
    const files = await window.sharedcopper.project.save();
    for (const text of Object.values(files)) {
      for (const chunk of text.split(/\(symbol\s*\(lib_id /).slice(1)) {
        if (chunk.includes(`(reference "${r}")`) || chunk.includes(`"Reference" "${r}"`)) {
          const m = new RegExp(`\\(property\\s+"${f.replace(/[$^{}]/g, "\\$&")}"\\s+"([^"]*)"`).exec(chunk);
          if (f === "dnp") return /\(dnp yes\)/.test(chunk);
          return m ? m[1] : null;
        }
      }
    }
    return undefined;
  }, [ref, field]);
const waitTable = (p) => p.page.waitForFunction(() => window.sharedcopper.project.fieldsTable.table?.ok, null, { timeout: 90000 });
const cell = (p, keys, colIndex) => p.page.locator(`#sch-fields tr[data-keys="${keys.join("|")}"] td[data-col="${colIndex}"]`);
async function editCell(p, keys, colIndex, value, tap = false) {
  const c = cell(p, keys, colIndex);
  await c.scrollIntoViewIfNeeded();
  if (tap) {
    await c.tap();
    await c.tap();
  } else await c.dblclick();
  const input = p.page.locator("#sch-fields .ft-editor");
  await input.fill(value);
  await input.press("Enter");
  await p.page.waitForFunction(([k, ci, v]) => {
    const t = window.sharedcopper.project.fieldsTable.table;
    const r = t?.rows.find((x) => x.keys.join("|") === k);
    return r && (r.cells[ci] === v || (r.edited ?? []).includes(ci));
  }, [keys.join("|"), colIndex, value], { timeout: 30000 });
}
const chip = (p, name) => p.page.locator("#sch-fields .ft-chips [role=radio]", { hasText: name }).first();
const tableSettled = (p) => p.page.waitForTimeout(400);
const checked = (checks) => ({ ok: Object.values(checks).every((v) => v === true), failedChecks: Object.keys(checks).filter((k) => checks[k] !== true) });
const refOf = (s, row) => row.cells[col(s, "Reference")];
const firstRef = (s, row) => refOf(s, row).split(/[,-]/)[0].trim();

try {
  // Upload complex_hierarchy (board + schematic) as a zip
  const files = await walk(join(demos, PROJECT));
  const zip = zipSync(Object.fromEntries(Object.entries(files).map(([p, d]) => [`${PROJECT}/${p}`, d])));
  const form = new FormData();
  form.append("zip", new Blob([zip]), `${PROJECT}.zip`);
  form.append("by", "Alice");
  form.set("org", TEST_ORG);
  const up = await fetch(`${base}/api/projects`, { method: "POST", body: form });
  const meta = await up.json();
  if (!up.ok) throw new Error(`upload failed: ${JSON.stringify(meta)}`);
  projectId = meta.id;
  projectUrl = meta.url;
  boardId = meta.board;

  const alice = await open("Alice");
  const bob = await open("Bob");
  for (const p of [alice, bob]) await ev(p, () => window.sharedcopper.project.setMode("sch"));
  for (const p of [alice, bob]) await ev(p, () => localStorage.removeItem("sharedcopper.fields.view"));

  // F1 the edit actions open the Symbol Fields Table with the project's stored view (as KiCad's dialog
  // opens), the built-in presets; nothing sent
  let s0;
  {
    const seq0 = (await schServer()).seq;
    await alice.page.locator('#sch-draw [data-action="fieldsTable"]').click();
    await waitTable(alice);
    s0 = await panelOf(alice);
    const shown = s0.columns.filter((c) => c.show).map((c) => c.name);
    const stored = s0.settings.fields_ordered.filter((f) => f.show).map((f) => f.name);
    const total = s0.rows.reduce((n, r) => n + (Number(r.cells[col(s0, "${QUANTITY}")]) || 0), 0);
    step({
      name: "F1 the edit actions open the Symbol Fields Table with the project's stored view, KiCad's built-in presets; nothing sent",
      ok: s0.shown && s0.ok && s0.symbols > 10 && s0.rows.length > 1 && s0.gridRows === s0.rows.length &&
        ["Reference", "Value", "Footprint"].every((l) => shown.includes(l)) && [...shown].sort().join() === [...stored].sort().join() &&
        s0.headers.length === shown.length && s0.presets?.bom.filter(([, b]) => b).map(([n]) => n).join() === "Default Editing,Grouped By Value,Grouped By Value and Footprint,Attributes" &&
        s0.presets.formats.filter(([, b]) => b).map(([n]) => n).join() === "CSV,TSV,Semicolons" && total > 0 && (await schServer()).seq === seq0,
      rows: s0.rows.length,
      symbols: s0.symbols,
      shown,
      headers: s0.headers,
      presets: s0.presets,
    });
  }

  // F2 the view: a preset, Group symbols off, a sort, the filter; nothing sent
  {
    const seq0 = (await schServer()).seq;
    await chip(alice, "Grouped By Value").click();
    await tableSettled(alice);
    const byValue = await panelOf(alice);
    await alice.page.locator("#sch-fields [role=switch]", { hasText: "Group symbols" }).click();
    await tableSettled(alice);
    const ungrouped = await panelOf(alice);
    await alice.page.locator("#sch-fields .ft-sort", { hasText: "Value" }).click();
    await tableSettled(alice);
    await alice.page.locator("#sch-fields .ft-sort", { hasText: "Value" }).click();
    await tableSettled(alice);
    const sorted = await panelOf(alice);
    await alice.page.locator("#sch-fields .ft-filter").fill("C");
    await alice.page.waitForTimeout(700);
    const filtered = await panelOf(alice);
    await alice.page.locator("#sch-fields .ft-filter").fill("");
    await alice.page.waitForTimeout(700);
    await alice.page.locator("#sch-fields [role=switch]", { hasText: "Group symbols" }).click();
    await chip(alice, "Default Editing").click();
    await tableSettled(alice);
    const back = await panelOf(alice);
    const vi = col(sorted, "Value");
    const values = sorted.rows.map((r) => r.cells[vi]);
    step({
      name: "F2 the view: a preset, Group symbols off, sorting by a column, the filter; nothing sent",
      // (KiCad sorts values in its natural order, StrNumCmp: the check only needs them descending end to end)
      ...checked({
        preset: byValue.columns.filter((c) => c.show).map((c) => c.label).join() === "Reference,Value,Datasheet,Footprint,Qty,DNP" && byValue.settings.group_symbols === true,
        ungrouped: ungrouped.rows.length > byValue.rows.length && ungrouped.settings.group_symbols === false,
        sorted: sorted.settings.sort_field === "Value" && sorted.settings.sort_asc === false && values[0].localeCompare(values[values.length - 1], "en", { numeric: true }) >= 0,
      }),
      shownByValue: byValue.columns.filter((c) => c.show).map((c) => c.label),
      rows: [byValue.rows.length, ungrouped.rows.length, filtered.rows.length, back.rows.length],
      firstValues: values.slice(0, 4),
    });
    step({
      name: "F2b the filter narrows the rows; back to Default Editing; nothing sent",
      ...checked({
        filtered: filtered.rows.length > 0 && filtered.rows.length < ungrouped.rows.length && filtered.rows.every((r) => /C/i.test(r.cells.join(" "))),
        defaultEditing: back.columns.some((c) => c.name === "${EXCLUDE_FROM_SIM}" && c.show) && back.settings.group_symbols === true,
        nothingSent: (await schServer()).seq === seq0,
      }),
      rows: [filtered.rows.length, back.rows.length, s0.rows.length],
    });
  }

  // F3 cell edits: a group row's value (every member), DNP, a new field; kept in the table, nothing sent.
  // Bob's table is open meanwhile with an edit of his own.
  let target;
  let members = [];
  let dnpRow;
  {
    await bob.page.locator('#sch-draw [data-action="fieldsTable"]').click();
    await waitTable(bob);
    const sb = await panelOf(bob);
    const bobRow = sb.rows[sb.rows.length - 1];
    await editCell(bob, bobRow.keys, col(sb, "Datasheet"), "https://example.com/bob.pdf");
    const seq0 = (await schServer()).seq;
    const s = await panelOf(alice);
    target = s.rows.find((r) => r.state === "group" && Number(r.cells[col(s, "${QUANTITY}")]) >= 2) ?? s.rows[0];
    members = target.keys;
    await editCell(alice, target.keys, col(s, "Value"), "SC-TEST");
    const s2 = await panelOf(alice);
    dnpRow = s2.rows.find((r) => r.keys.join() !== target.keys.join() && r.keys.length === 1) ?? s2.rows[1];
    await cell(alice, dnpRow.keys, col(s2, "${DNP}")).click();
    await tableSettled(alice);
    await alice.page.locator("#sch-fields button", { hasText: "Add Field…" }).click();
    await alice.page.locator("#sch-fields .ft-confirm input").fill("MPN");
    await alice.page.locator("#sch-fields .ft-confirm .primary-btn").click();
    await tableSettled(alice);
    const s3 = await panelOf(alice);
    const dnpNow = s3.rows.find((r) => r.keys.join() === dnpRow.keys.join());
    const mpnRow = s3.rows.find((r) => r.keys.join() === dnpRow.keys.join());
    await editCell(alice, mpnRow.keys, col(s3, "MPN"), "ABC-123");
    const s4 = await panelOf(alice);
    const edited = await ev(alice, () => document.querySelectorAll("#sch-fields td.ft-edited").length);
    const tgt = s4.rows.find((r) => r.keys.join() === target.keys.join());
    step({
      name: "F3 cell edits: a group row's value, DNP, a new field (MPN); marked as edited, nothing sent; Bob's table has his own edit",
      ok: !!tgt && tgt.cells[col(s4, "Value")] === "SC-TEST" && dnpNow?.cells[col(s3, "${DNP}")] === "1" && col(s4, "MPN") >= 0 &&
        s4.columns[col(s4, "MPN")].show && s4.edited === true && edited >= 3 && (await panelOf(bob)).edited === true && (await schServer()).seq === seq0,
      target: target.keys.length,
      edited,
      status: s4.status,
    });
  }

  // F4 Apply: one op group; Bob's schematic has the values; his table shows them and keeps his edit
  const refs = [];
  {
    const s = await panelOf(alice);
    const seq0 = (await schServer()).seq;
    refs.push(firstRef(s, s.rows.find((x) => x.keys.join() === members.join())));
    const dnpRef = firstRef(s, s.rows.find((r) => r.keys.join() === dnpRow.keys.join()));
    await alice.page.locator("#sch-fields .ft-actions .primary-btn", { hasText: "Apply" }).click();
    await alice.page.waitForFunction(() => window.sharedcopper.project.fieldsTable.table?.edited === false, null, { timeout: 30000 });
    const c = await converge([alice, bob]);
    await bob.page.waitForTimeout(800);
    const bobValue = await fieldOf(bob, refs[0], "Value");
    const bobMpn = await fieldOf(bob, dnpRef, "MPN");
    const bobDnp = await fieldOf(bob, dnpRef, "dnp");
    const sb = await panelOf(bob);
    const bobSees = sb.rows.find((r) => r.cells[col(sb, "Value")] === "SC-TEST");
    refs.push(dnpRef);
    step({
      name: "F4 Apply is one op group on the schematic; Bob's schematic and open table have Alice's values, and his own edit is still pending",
      ok: c.converged && (await schServer()).seq === seq0 + 1 && bobValue === "SC-TEST" && bobMpn === "ABC-123" && bobDnp === true && !!bobSees &&
        sb.edited === true && sb.rows.some((r) => r.cells[col(sb, "Datasheet")] === "https://example.com/bob.pdf"),
      bob: { bobValue, bobMpn, bobDnp, edited: sb.edited },
      refs,
      ...c,
    });
  }

  // F5 undo of Apply is one step everywhere; redo brings it back
  {
    await ev(alice, () => window.sharedcopper.project.session.undo());
    const c = await converge([alice, bob]);
    const undone = [await fieldOf(bob, refs[0], "Value"), await fieldOf(bob, refs[1], "MPN"), await fieldOf(bob, refs[1], "dnp")];
    await ev(alice, () => window.sharedcopper.project.session.redo());
    const c2 = await converge([alice, bob]);
    const redone = [await fieldOf(bob, refs[0], "Value"), await fieldOf(bob, refs[1], "MPN"), await fieldOf(bob, refs[1], "dnp")];
    step({
      name: "F5 undo of Apply is one step everywhere; redo brings it back",
      ok: c.converged && c2.converged && undone[0] !== "SC-TEST" && undone[1] == null && undone[2] === false && redone[0] === "SC-TEST" && redone[1] === "ABC-123" && redone[2] === true,
      undone,
      redone,
    });
  }

  // F6 the project's own presets: Alice saves one (one op on the project file), Bob gets it and deletes it
  {
    const seq0 = (await schServer()).seq;
    await chip(alice, "Grouped By Value").click();
    await tableSettled(alice);
    await alice.page.locator("#sch-fields .ft-sort", { hasText: "Value" }).click();
    await tableSettled(alice);
    const note = await ev(alice, () => document.querySelector("#sch-fields .ft-note")?.textContent);
    const saved = (await panelOf(alice)).settings;
    await alice.page.locator("#sch-fields button", { hasText: "Save Preset…" }).first().click();
    await alice.page.locator("#sch-fields .ft-confirm input").fill("Team View");
    await alice.page.locator("#sch-fields .ft-confirm .primary-btn").click();
    await alice.page.waitForFunction(() => window.sharedcopper.project.fieldsTable.presets?.bom.some((p) => p.name === "Team View"), null, { timeout: 30000 });
    const c = await converge([alice, bob]);
    await bob.page.waitForFunction(() => window.sharedcopper.project.fieldsTable.presets?.bom.some((p) => p.name === "Team View"), null, { timeout: 30000 });
    await chip(bob, "Team View").click();
    await tableSettled(bob);
    const sb = await panelOf(bob);
    const pro = (await schServer()).files[`${PROJECT}.kicad_pro`] ?? "";
    await bob.page.locator("#sch-fields .ft-actions button", { hasText: "Delete Preset" }).first().click();
    await bob.page.locator("#sch-fields .ft-confirm .primary-btn").click();
    await bob.page.waitForFunction(() => !window.sharedcopper.project.fieldsTable.presets?.bom.some((p) => p.name === "Team View"), null, { timeout: 30000 });
    const c2 = await converge([alice, bob]);
    await alice.page.waitForFunction(() => !window.sharedcopper.project.fieldsTable.presets?.bom.some((p) => p.name === "Team View"), null, { timeout: 30000 });
    step({
      name: "F6 a preset saved by Alice is in the project file and Bob's chips (one op); Bob applies it, deletes it, and Alice's chips follow",
      ...checked({
        unsaved: note === "(unsaved)",
        converged: c.converged && c2.converged,
        twoOps: (await schServer()).seq === seq0 + 2,
        bobView: sb.settings.sort_field === "Value" && sb.settings.sort_asc === saved.sort_asc && JSON.stringify(sb.settings.fields_ordered) === JSON.stringify(saved.fields_ordered),
        inProject: /"Team View"/.test(pro),
        deleted: !/"Team View"/.test((await schServer()).files[`${PROJECT}.kicad_pro`] ?? ""),
      }),
      note,
      bobView: sb.settings && { sort: [sb.settings.sort_field, sb.settings.sort_asc] },
    });
  }

  // F7 the Export tab: a format preset, the preview, the download; the server's kicad-cli export
  {
    await chip(alice, "Grouped By Value").click();
    await tableSettled(alice);
    await alice.page.locator("#sch-fields .segmented [role=radio]", { hasText: "Export" }).click();
    await chip(alice, "TSV").click();
    await alice.page.waitForFunction(() => window.sharedcopper.project.fieldsTable.preview.includes("\t"), null, { timeout: 30000 });
    const tsv = (await panelOf(alice)).preview;
    await chip(alice, "CSV").click();
    await alice.page.waitForFunction(() => !window.sharedcopper.project.fieldsTable.preview.includes("\t"), null, { timeout: 30000 });
    const csv = (await panelOf(alice)).preview;
    const [dl] = await Promise.all([alice.page.waitForEvent("download"), alice.page.locator("#sch-fields button", { hasText: "Download BOM" }).click()]);
    const downloaded = await readFile(await dl.path(), "utf8");
    const job = await fetch(`${base}/api/projects/${projectId}/export/bom?preset=${encodeURIComponent("Grouped By Value")}&format-preset=CSV`);
    const jobText = await job.text();
    const xml = await fetch(`${base}/api/projects/${projectId}/export/bom-xml`);
    const xmlText = await xml.text();
    const bad = await fetch(`${base}/api/projects/${projectId}/export/bom?preset=Nope`);
    const badBody = await bad.json().catch(() => ({}));
    const [dx] = await Promise.all([alice.page.waitForEvent("download"), alice.page.locator("#sch-fields button", { hasText: "Download XML for BOM Scripts" }).click()]);
    const xmlPage = await readFile(await dx.path(), "utf8");
    const norm = (t) => t.replace(/<date>[^<]*<\/date>/, "").replace(/<source>[^<]*<\/source>/, "").replace(/<tool>[^<]*<\/tool>/, "");
    step({
      name: "F7 the Export tab: TSV and CSV previews, Download BOM is the preview; the server's export (kicad-cli's sch export bom, same preset) equals it; the XML for BOM scripts",
      ...checked({
        tsv: tsv.split("\n")[0].includes("\t"),
        csv: csv.startsWith('"') && csv.includes("SC-TEST"),
        download: downloaded === csv && dl.suggestedFilename() === `${PROJECT}.csv`,
        job: job.ok && !!job.headers.get("content-disposition")?.includes(`${PROJECT}.csv`),
        jobEqualsPreview: jobText === csv,
        xml: xml.ok && xmlText.includes("<export") && xmlText.includes("SC-TEST"),
        xmlPage: norm(xmlPage) === norm(xmlText) && dx.suggestedFilename() === `${PROJECT}-bom.xml`,
        refused: bad.status === 422 && /not found/.test(JSON.stringify(badBody)),
      }),
      firstDiff: (() => {
        const a = jobText.split("\n"), b = csv.split("\n");
        const i = a.findIndex((l, j) => l !== b[j]);
        return i < 0 ? null : { line: i, job: a[i], page: b[i], lines: [a.length, b.length] };
      })(),
      xmlDiff: (() => {
        const a = norm(xmlPage).split("\n"), b = norm(xmlText).split("\n");
        const i = a.findIndex((l, j) => l !== b[j]);
        return i < 0 ? null : { line: i, page: a[i], server: b[i] };
      })(),
      lines: csv.split("\n").length,
      head: csv.split("\n").slice(0, 2),
      jobHead: jobText.split("\n").slice(0, 2),
      bad: badBody,
    });
    await alice.page.locator("#sch-fields .segmented [role=radio]", { hasText: "Edit" }).click();
  }

  // F8 phone width: the panel fits; a tap edits a cell, a tap applies
  {
    const phone = await open("Phone", { width: 390, height: 844 }, true);
    await ev(phone, () => window.sharedcopper.project.setMode("sch"));
    await phone.page.locator('#sch-draw [data-action="fieldsTable"]').tap();
    await waitTable(phone);
    const s = await panelOf(phone);
    const row = s.rows.find((r) => r.cells[col(s, "Value")] === "SC-TEST") ?? s.rows[0];
    await editCell(phone, row.keys, col(s, "Value"), "SC-PHONE", true);
    const seq0 = (await schServer()).seq;
    await phone.page.locator("#sch-fields .ft-actions .primary-btn", { hasText: "Apply" }).tap();
    await phone.page.waitForFunction(() => window.sharedcopper.project.fieldsTable.table?.edited === false, null, { timeout: 30000 });
    const c = await converge([alice, bob, phone]);
    const fit = await ev(phone, () => {
      const d = document.documentElement;
      const r = document.getElementById("sch-fields").getBoundingClientRect();
      return { client: d.clientWidth, scroll: d.scrollWidth, left: r.left, right: r.right };
    });
    step({
      name: "F8 phone width: the Symbol Fields Table fits the screen; a tap edits a cell and a tap applies it",
      ok: c.converged && (await schServer()).seq === seq0 + 1 && (await fieldOf(alice, refs[0], "Value")) === "SC-PHONE" &&
        fit.scroll <= fit.client && fit.left >= 0 && fit.right <= fit.client + 1,
      fit,
      ...c,
    });
    await phone.ctx.close();
  }

  // The project for KiCad 10.0 (its sheets), for the round trip
  {
    const res = await fetch(`${base}/api/projects/${projectId}/download?format=kicad10&force=1`);
    const z = res.ok ? unzipSync(new Uint8Array(await res.arrayBuffer())) : {};
    const dir = join(out, "kicad10");
    for (const [n, d] of Object.entries(z)) {
      const p = join(dir, n.replace(new RegExp(`^${PROJECT}/`), ""));
      await mkdir(join(p, ".."), { recursive: true });
      await writeFile(p, d);
    }
    const sheets = Object.entries(z).filter(([n]) => n.endsWith(".kicad_sch")).map(([, d]) => new TextDecoder().decode(d));
    step({
      name: "the project downloaded for KiCad 10.0 has the edits",
      ok: res.ok && sheets.some((t) => t.includes('"SC-PHONE"')) && sheets.some((t) => t.includes('"ABC-123"')),
      files: Object.keys(z),
    });
  }
  await alice.ctx.close();
  await bob.ctx.close();
} catch (e) {
  step({ name: "exception", ok: false, error: String(e?.stack || e) });
}

result.logs = logs.slice(0, 200);
result.serverLog = serverLog.join("").split("\n").slice(-80);
await writeFile(join(out, `results-${renderer}.json`), JSON.stringify(result, null, 2));
await browser.close();
server.kill("SIGTERM");
const failed = result.steps.filter((s) => !s.ok);
console.error(`${result.steps.length - failed.length}/${result.steps.length} steps passed (${renderer})`);
process.exit(failed.length ? 1 : 0);
