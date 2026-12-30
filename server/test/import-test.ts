// SPDX-License-Identifier: AGPL-3.0-or-later
//
// B3a, importing files into a project, at the store level under Node with the wasm core (no browser):
//
//  1. the ESP-XB2 head as live (its board after 99 SharedCopper edits) gets the files of a desktop
//     commit: a schematic with new parts, the symbol library, a changed footprint and a .kicad_pro
//     with new design rules. The dry run says what would change and changes nothing; the import is
//     one schematic group and one board group (the project file, so the rules reach the board),
//     labelled with the author and source; both sessions' clients converge on the broadcast; the
//     result saves as the imported files load; the libraries are replaced and recorded
//  2. the board's rules: DRC (the job worker) with the new project file finds what the old one did
//     not; after a restart the board still has the new rules, and a rebuild before the import has the
//     old ones (the project file store)
//  3. undo: restoring the versions before the import, as one group each, gives the documents back
//     (sheets, and the board's project file)
//  4. an import whose base is older than the schematic merges with what changed since; the same item changed
//     on both sides is a 409 that lists it, until `take` or force; `expect` refuses one made from a file that
//     changed since
//  5. a board file: one board group (a footprint's value changed in the file), merged when its base is older
//  6. sheets: removing a sheet from a hierarchy and adding it back (KiCad's complex_hierarchy demo)
//  7. 3D models: kept from an upload, added, replaced, and removed by imports without touching the documents; one that is
//     too large is skipped; which ones the project had after each import (for git)
//
//   node server/test/import-test.ts --core <dir> --fonts <dir> --fixture <dir> --demos <dir> --out <dir>
// --fixture: live/ (the project) and new/ (the files to import), .cache/testboards/esp-xb2-import.
// Writes <out>/results.json; exits 1 if any check fails.

import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import type { CanonicalOp, CapturedOp, ClientMessage } from "../../app/src/collab/protocol.ts";
import { sha256 } from "../src/blobs.ts";
import { loadCore, type KiCadCore } from "../src/core.ts";
import { ImportError, type ImportInput, type ImportResult } from "../src/import.ts";
import { JobRunner } from "../src/jobs.ts";
import { decodeSheets, PROJECT_FILE_KIID, type SchematicModel } from "../src/model.ts";
import { openData } from "../src/data.ts";
import { testRepo } from "./test-org.ts";
import type { DocHost } from "../src/doc-host.ts";
import { MAX_MODEL_BYTES, type ProjectStore } from "../src/projects.ts";
import type { DocSession } from "../src/session.ts";

const { values: opt } = parseArgs({
  options: {
    core: { type: "string" },
    fonts: { type: "string" },
    fixture: { type: "string" },
    demos: { type: "string" },
    out: { type: "string" },
  },
});
for (const k of ["core", "fixture", "out"] as const) if (!opt[k]) throw new Error(`--${k} is required`);
const out = opt.out!;
mkdirSync(out, { recursive: true });
if (readdirSync(out).length) throw new Error(`${out} is not empty`);

type Core = KiCadCore & {
  editSetProps(h: number, kiid: string, json: string): string;
};
const coreOptions = { coreDir: opt.core!, fontsDir: opt.fonts, threads: 4 };
const core = (await loadCore(coreOptions)) as Core;
const jobs = new JobRunner(coreOptions);
const J = JSON.parse;
const results: Record<string, unknown> = { checks: [] as unknown[] };
const checks = results.checks as { name: string; ok: boolean; detail?: unknown }[];
const check = (name: string, ok: boolean, detail?: unknown) => {
  checks.push({ name, ok, ...(detail !== undefined ? { detail } : {}) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail !== undefined ? ` ${JSON.stringify(detail).slice(0, 600)}` : ""}`);
};
const log = (msg: string) => console.log(`[${new Date().toISOString().slice(11, 19)}Z] ${msg}`);
const serverLog: string[] = [];
const keep = (msg: string) => serverLog.push(msg);

/** Every file under @a dir by its path relative to it. */
function readTree(dir: string, prefix = "") {
  const files = new Map<string, Uint8Array>();
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else files.set(prefix + relative(dir, p).split("\\").join("/"), new Uint8Array(readFileSync(p)));
    }
  };
  walk(dir);
  return files;
}

const dataDir = join(out, "data");
/** The data dir's stores (data.ts), as the server opens them; idle documents stay open. */
async function openStores() {
  const d = await openData({ dataDir, core, jobs, revision: null, snapshotEvery: 1e9, snapshotIntervalMs: 1e12, checkpointEvery: 2, idleMs: 0, log: keep });
  const close = () => {
    d.host.close();
    d.db!.close();
  };
  return { boards: d.boards!, projects: d.projects!, host: d.host, close, repo: () => testRepo(d.db!) };
}
/** A document, open (its lease is the test's for good). */
const open = async (host: DocHost, id: string) => {
  const l = await host.acquire(id);
  if (!l) throw new Error(`no document ${id}`);
  return l.doc;
};

// ---- A client: a socket that keeps what the server sends, and a copy of the document in the core
interface Client {
  msgs: { t: string; [k: string]: unknown }[];
  client: unknown;
  peer: { clientId: string; name: string; color: string };
  h: number;
}
function join_(s: DocSession, name: string): Client {
  const msgs: Client["msgs"] = [];
  const ws = { readyState: 1, OPEN: 1, send: (t: string) => msgs.push(J(t)), close() {} };
  const peer = { clientId: randomUUID(), name, color: "#888888" };
  const client = s.join(ws as never, peer, { revision: null });
  const save = s.save().data;
  const h = s.model.load(save, `${s.name}-${name}`, s.pro);
  return { msgs, client, peer, h };
}
/** Apply what the server broadcast since the last call to the client's copy, as the page does. */
function catchUp(s: DocSession, c: Client) {
  for (const m of c.msgs.splice(0)) {
    if (m.t !== "ops") continue;
    const ops = (m.ops as CanonicalOp[]).map((o) =>
      o.kind === "remove" ? { kind: "remove", kiid: o.kiid } : { kind: s.model.stateOf(c.h, o.kiid) ? "modify" : "add", kiid: o.kiid, state: o.state, ...(o.parent ? { parent: o.parent } : {}), ...(o.files ? { files: o.files } : {}) },
    );
    const r = J(s.model.apply(c.h, JSON.stringify(ops), false)) as { ok: boolean; error?: string };
    if (!r.ok) throw new Error(`${c.peer.name}: the broadcast does not apply: ${r.error}`);
  }
}
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
/** Send a restore of @a target as @a c's own group (what the page's History does). */
function restore(s: DocSession, c: Client, target: number) {
  const r = s.restoreOps(target);
  const before = s.seq;
  const cap = J(s.model.apply(c.h, JSON.stringify(r.ops), true)) as { ok: boolean; ops: CapturedOp[]; error?: string };
  if (!cap.ok) throw new Error(`restore ${target} does not apply on the client: ${cap.error}`);
  const msg: ClientMessage = { t: "ops", gid: randomUUID(), baseSeq: s.seq, ops: cap.ops, sentAt: Date.now(), source: { doc: s.id, seq: target, what: "Restore" } };
  s.handle(c.client as never, msg);
  if (s.seq !== before + 1) throw new Error(`restore ${target} not sequenced: ${JSON.stringify(c.msgs.at(-1))}`);
  c.msgs.splice(0); // its own echo: the copy already has it
  return r.ops.length;
}
async function importOrError(projects: ProjectStore, id: string, input: ImportInput): Promise<ImportResult | ImportError> {
  try {
    return await projects.importFiles(id, input);
  } catch (e) {
    if (e instanceof ImportError) return e;
    throw e;
  }
}
const proRules = (text: Uint8Array | string) =>
  (J(typeof text === "string" ? text : Buffer.from(text).toString("utf8")) as { board: { design_settings: { rules: Record<string, number> } } }).board.design_settings.rules;

let status = 0;
try {
  const live = readTree(join(opt.fixture!, "live"), "esp-xb2-head/");
  const incoming = readTree(join(opt.fixture!, "new"));

  // ---- 0. a schematic opened before the first board keeps its project (the first calls into this
  // core): a board's project made active used to unload the schematic's ("function signature
  // mismatch" on its next save, ISSUES.md "Production: schematic saves ... fail")
  {
    const files: Record<string, Uint8Array> = {};
    for (const [p, d] of live) if (!p.endsWith(".kicad_pcb")) files[p.slice("esp-xb2-head/".length)] = d;
    const hs = core.schLoad(files, "esp-xb2-head.kicad_sch");
    const hb = core.loadBoardNamed(live.get("esp-xb2-head/esp-xb2-head.kicad_pcb")!, files["esp-xb2-head.kicad_pro"], "first-board");
    let saved = "";
    try {
      saved = core.schCollabSave(hs);
    } catch (e) {
      saved = `throws: ${e}`;
    }
    check("a schematic opened before the first board still saves", saved.startsWith("{"), saved.slice(0, 120));
    core.freeBoard(hb);
    core.schFree(hs);
  }
  let { boards, projects, host, close, repo } = await openStores();

  // ---- 1. the project as live, then the dry run
  const meta = await projects.create({ files: live, title: "ESP-XB2 head (copy)", uploadedBy: "test", repo: await repo() });
  const id = meta.id;
  let sch = await open(host, `sch:${id}`);
  let board = await open(host, meta.board!);
  const schBefore = sch.save().data;
  const boardBefore = board.save().data;
  const proBefore = board.pro!;
  const hb0 = board.copyNow("count");
  const footprintsBefore = (J(core.listItems(hb0, "FOOTPRINT", 0)) as unknown[]).length;
  board.model.free(hb0);
  const alice = join_(sch, "Alice");
  const bob = join_(sch, "Bob");
  const aliceBoard = join_(board, "Alice");
  const bobBoard = join_(board, "Bob");
  log(`project ${id}: schematic at ${sch.seq}, board at ${board.seq} (${footprintsBefore} footprints)`);

  const input: ImportInput = { files: incoming, base: { schematic: 0, board: 0 }, source: "ESP-XB2@9e93807", author: "ESP-XB2 thread" };
  const dry = await projects.importFiles(id, { ...input, dryRun: true });
  results.dryRun = { ...dry, documents: Object.fromEntries(Object.entries(dry.documents).map(([k, d]) => [k, { ...d, changes: d.changes.length }])) };
  const s = dry.documents.schematic!;
  const want = ["U8", "C33", "C34", "C35", "C36", "R45", "D9"];
  check("dry run: the new parts are added to the schematic", want.every((r) => s.named.added.includes(r)), { added: s.named.added, modified: s.named.modified, removed: s.named.removed, summary: s.summary });
  check("dry run: the schematic would be exactly the imported files", s.exact, s.differs);
  check("dry run: the PCB gets the project settings (one op)", dry.documents.board?.ops === 1 && dry.documents.board.projectSettings, dry.documents.board);
  check(
    "dry run: the symbol library and Castellated_1x1 would be replaced",
    ["lib/ESP-XB2.kicad_sym", "lib/ESP-XB2.pretty/Castellated_1x1.kicad_mod"].every((p) => dry.files.find((f) => f.path === p)?.action === "replaced"),
    dry.files,
  );
  check(
    "dry run: nothing changed",
    sch.seq === 0 && board.seq === 0 && same(sch.save().data, schBefore) && same(board.pro!, proBefore) && projects.imports(id).length === 0 && !alice.msgs.some((m) => m.t === "ops"),
  );

  // ---- the import
  const done = await projects.importFiles(id, input);
  results.import = { ...done, documents: Object.fromEntries(Object.entries(done.documents).map(([k, d]) => [k, { ...d, changes: d.changes.length }])) };
  check("import: one schematic version and one board version", done.versions.schematic === 1 && done.versions.board === 1 && sch.seq === 1 && board.seq === 1, done.versions);
  const hs = sch.history().versions[0];
  const hb = board.history().versions[0];
  check(
    "import: the history names the author and the source",
    hs.author === "ESP-XB2 thread" && hs.summary.startsWith("Update files (ESP-XB2@9e93807): ") && hb.author === "ESP-XB2 thread" && hb.summary === "Update files (ESP-XB2@9e93807): changed the project settings",
    { schematic: hs, board: hb },
  );
  const target = await projects.importFiles(id, { ...input, base: undefined, dryRun: true });
  check("import: importing the same files again changes nothing", !target.documents.schematic?.ops && !target.documents.board?.ops && target.files.every((f) => f.action === "unchanged"), target.documents);
  const rules = proRules(board.pro!);
  check("import: the board's design rules are the imported ones", rules.min_clearance === 0.09 && rules.min_track_width === 0.09 && proRules(proBefore).min_clearance === 0.15, rules);
  check("clients: pages are told to reload the project's files", [alice, bob, aliceBoard, bobBoard].every((c) => c.msgs.some((m) => m.t === "files")));
  for (const [c, s_] of [[alice, sch], [bob, sch], [aliceBoard, board], [bobBoard, board]] as const) catchUp(s_, c);
  check("clients: both schematic copies converge on the server's", same(sch.model.save(alice.h), sch.save().data) && same(sch.model.save(bob.h), sch.save().data));
  check(
    "clients: both board copies converge, with the new rules",
    same(board.model.save(aliceBoard.h), board.save().data) &&
      [aliceBoard, bobBoard].every((c) => proRules(Buffer.from(board.model.stateOf(c.h, PROJECT_FILE_KIID)!.state, "base64")).min_clearance === 0.09),
  );
  const imp = projects.imports(id);
  const rec = imp[0];
  check(
    "import log: one entry with the files' versions",
    imp.length === 1 && rec.source === "ESP-XB2@9e93807" && rec.files.some((f) => f.path === "lib/ESP-XB2.kicad_sym" && f.action === "replaced" && !!f.sha256 && !!f.previous) &&
      !!(await projects.blob(id, rec.files.find((f) => f.path === "lib/ESP-XB2.kicad_sym")!.previous!)),
    rec,
  );
  check("files: the project's library is the imported one", same((await projects.file(id, "lib/ESP-XB2.kicad_sym"))!, incoming.get("lib/ESP-XB2.kicad_sym")!));

  // ---- 2. DRC with the new rules; restart
  const drcOld = await jobs.drc({ pcb: boardBefore, pro: proBefore, stem: board.name, seq: 0 });
  const drcNew = await jobs.drc({ pcb: board.save().data, pro: board.pro, stem: board.name, seq: board.seq });
  results.drc = { before: { violations: drcOld.violations, unconnected: drcOld.unconnected }, after: { violations: drcNew.violations, unconnected: drcNew.unconnected } };
  check("DRC runs with the board's project file now", drcNew.seq === board.seq, results.drc);
  close();
  ({ boards, projects, host, close, repo } = await openStores());
  sch = await open(host, `sch:${id}`);
  board = await open(host, meta.board!);
  check("restart: the board keeps the imported rules", proRules(board.pro!).min_clearance === 0.09);
  const back = board.restoreOps(0);
  const proOp = back.ops.find((o) => o.kiid === PROJECT_FILE_KIID);
  check("restart: the board before the import is rebuilt with the old rules", !!proOp && "state" in proOp && proRules(Buffer.from(proOp.state, "base64")).min_clearance === 0.15, back.ops.length);

  // ---- 3. undo: restore the versions before the import
  const a2 = join_(sch, "Alice");
  const ab2 = join_(board, "Alice");
  const nSch = restore(sch, a2, 0);
  const nBoard = restore(board, ab2, 0);
  check("undo: the schematic is back as it was before the import", same(sch.save().data, schBefore), { ops: nSch });
  check("undo: the board is back, with the old rules", same(board.save().data, boardBefore) && proRules(board.pro!).min_clearance === 0.15, { ops: nBoard });

  // ---- 4. files made from an older version (server/test/merge-files-test.ts has the merges), then force
  const undone = await projects.importFiles(id, { ...input, base: { schematic: 1, board: 1 }, dryRun: true });
  check(
    "older base: what was imported and undone since isn't brought back",
    !undone.documents.schematic?.ops && !undone.documents.board?.ops && !undone.conflicts && !!undone.documents.schematic?.newer.some((v) => v.seq === 2),
    { conflicts: undone.conflicts, newer: undone.documents.schematic?.newer },
  );
  const forced = await importOrError(projects, id, { ...input, base: { schematic: 1, board: 1 }, force: true });
  check("older base: with force the import goes in", !(forced instanceof ImportError) && forced.versions.schematic === 3 && proRules(board.pro!).min_clearance === 0.09, forced instanceof ImportError ? forced.body : forced.versions);

  // `expect` (a library table's save): a file that isn't as its editor last saw it refuses the import, even forced
  const table = { files: new Map([["fp-lib-table", new TextEncoder().encode("(fp_lib_table\n  (version 7)\n)\n")]]), author: "Bob", force: true };
  const listed = async (p: string) => {
    const d = await projects.file(id, p);
    return d ? sha256(d) : null;
  };
  const tableNow = await listed("fp-lib-table");
  const logged = projects.imports(id).length;
  const moved = await importOrError(projects, id, { ...table, expect: { "fp-lib-table": "0".repeat(64) } });
  check(
    "expect: a library table changed since is refused (409), and nothing is imported",
    moved instanceof ImportError && moved.status === 409 && J(JSON.stringify(moved.body.changed)).join() === "fp-lib-table" && (await listed("fp-lib-table")) === tableNow && projects.imports(id).length === logged,
    moved instanceof ImportError ? moved.body : "accepted",
  );
  const saved = await importOrError(projects, id, { ...table, expect: { "fp-lib-table": tableNow } });
  check("expect: the table as its editor last saw it: saved", !(saved instanceof ImportError) && (await listed("fp-lib-table")) === sha256(table.files.get("fp-lib-table")!), saved instanceof ImportError ? saved.body : saved.files);
  const putBack: ImportInput = { files: new Map<string, Uint8Array>(), remove: ["fp-lib-table"], expect: { "fp-lib-table": sha256(table.files.get("fp-lib-table")!) } };
  if (tableNow) putBack.files.set("fp-lib-table", (await projects.blob(id, tableNow))!), (putBack.remove = []);
  check("expect: the table as it was, put back", !((await importOrError(projects, id, putBack)) instanceof ImportError) && (await listed("fp-lib-table")) === tableNow);

  // ---- 5. a board file
  const copy = board.copyNow("edit");
  const fp = (J(core.listItems(copy, "FOOTPRINT", 0)) as { kiid: string; ref: string }[]).find((f) => !!f.ref)!;
  const edited = J(core.editSetProps(copy, fp.kiid, JSON.stringify({ Value: "IMPORTED" }))) as { ok: boolean };
  const pcb = board.model.save(copy);
  board.model.free(copy);
  const pcbIn = { files: new Map([["esp-xb2-head.kicad_pcb", pcb]]), base: { board: board.seq }, source: "desktop", author: "Bob" };
  const bdry = await projects.importFiles(id, { ...pcbIn, dryRun: true });
  check(`board file: the dry run is one modify of ${fp.ref}`, edited.ok && bdry.documents.board?.ops === 1 && bdry.documents.board.named.modified.join() === fp.ref && bdry.documents.board.exact, bdry.documents.board);
  const bseq = board.seq;
  const bdone = await projects.importFiles(id, pcbIn);
  check("board file: one board group, the board as the file", bdone.versions.board === bseq + 1 && same(board.save().data, pcb), bdone.versions);
  const again = await projects.importFiles(id, { ...pcbIn, base: { board: bseq }, dryRun: true });
  check("board file: again from its base, nothing", !again.documents.board?.ops && !again.conflicts, again.documents.board);

  // ---- 6. sheets: remove one from a hierarchy, add it back
  if (opt.demos) {
    const demo = readTree(join(opt.demos, "complex_hierarchy"), "complex_hierarchy/");
    const pm = await projects.create({ files: demo, uploadedBy: "test", repo: await repo() });
    const ds = await open(host, `sch:${pm.id}`);
    const orig = decodeSheets(ds.save().data);
    const sheetsBefore = projects.meta(pm.id).sheets.length;
    const h = ds.copyNow("sheet-edit");
    const sheetsList = J(core.schListItems(h, pm.root, 0)) as { kiid: string; class: string; ref?: string }[];
    const sheet = sheetsList.find((i) => i.class === "SCH_SHEET")!;
    const r = J(ds.model.apply(h, JSON.stringify([{ kind: "remove", kiid: sheet.kiid }]), false)) as { ok: boolean };
    const without = decodeSheets(ds.model.save(h));
    ds.model.free(h);
    const enc = new TextEncoder();
    const rm = await projects.importFiles(pm.id, { files: new Map([[pm.root, enc.encode(without[pm.root])]]), author: "test" });
    const rmPlan = rm.documents.schematic!;
    check("sheets: importing a root sheet without a sheet removes it (and its file's items)", r.ok && rmPlan.removed >= 1 && rmPlan.named.removed.includes(sheet.ref!) && projects.meta(pm.id).sheets.length < sheetsBefore, { removed: rmPlan.named.removed, ops: rmPlan.ops, exact: rmPlan.exact });
    const files = new Map(Object.entries(orig).map(([p, t]) => [p, enc.encode(t)]));
    const add = await projects.importFiles(pm.id, { files, author: "test" });
    const addPlan = add.documents.schematic!;
    const now = decodeSheets(ds.save().data);
    check(
      "sheets: importing the hierarchy again adds the sheet back with its file",
      addPlan.named.added.includes(sheet.ref!) && addPlan.exact && JSON.stringify(Object.keys(now).sort()) === JSON.stringify(Object.keys(orig).sort()) && Object.keys(orig).every((p) => now[p] === orig[p]),
      { added: addPlan.named.added, ops: addPlan.ops, exact: addPlan.exact, differs: addPlan.differs },
    );

    // ---- 7. 3D models
    const withModel = await projects.create({ files: new Map([...demo, ["complex_hierarchy/3d/a.step", enc.encode("a1")]]), uploadedBy: "test", repo: await repo() });
    const models = () => projects.meta(withModel.id).files.filter((f) => f.kind === "model").map((f) => f.path);
    const text = async (p: string) => Buffer.from((await projects.file(withModel.id, p)) ?? []).toString();
    check("models: an upload's are kept", models().join() === "3d/a.step" && (await text("3d/a.step")) === "a1" && !withModel.skipped.some((p) => p.endsWith(".step")), models());
    const dm = await open(host, `sch:${withModel.id}`);
    const seqBefore = dm.seq;
    const big = new Uint8Array(MAX_MODEL_BYTES + 1);
    const more = await projects.importFiles(withModel.id, { files: new Map([["3d/a.step", enc.encode("a2")], ["3d/b.wrl", enc.encode("b1")], ["3d/big.step", big]]), author: "test" });
    check(
      "models: an import replaces and adds them, and leaves the documents alone",
      models().sort().join() === "3d/a.step,3d/b.wrl" && (await text("3d/a.step")) === "a2" && dm.seq === seqBefore && !more.versions.schematic && more.warnings.some((w) => w.includes("3d/big.step") && w.includes("50 MB")),
      { models: models(), seq: [seqBefore, dm.seq], warnings: more.warnings },
    );
    await projects.importFiles(withModel.id, { files: new Map(), remove: ["3d/a.step"], author: "test" });
    const at = [0, 1, 2].map((n) => [...projects.modelsAt(withModel.id, n)].sort().join());
    check("models: an import removes one; which there were after each import", models().join() === "3d/b.wrl" && at.join(" | ") === "3d/a.step | 3d/a.step,3d/b.wrl | 3d/b.wrl", { models: models(), at });

    // ---- 8. simulation models: as the 3D ones, and the schematic has them, for its ERC and its SPICE netlist
    const kinds = () => projects.meta(withModel.id).files.filter((f) => f.kind === "simulation").map((f) => f.path).sort().join();
    const sim = await projects.importFiles(withModel.id, { files: new Map([["spice/count.lib", enc.encode('.model c d_state(state_file="count.in")')], ["spice/count.in", enc.encode("0 0s")], ["spice/plain.txt", enc.encode("x")], ["old.lib", enc.encode("EESchema-LIBRARY Version 2.4")]]), author: "test" });
    const has = () => {
      const copy = dm.copyNow("sim");
      const { files } = (dm.model as SchematicModel).jobFiles(copy);
      dm.model.free(copy);
      return Object.keys(files).filter((p) => p.startsWith("spice/")).sort().join();
    };
    check(
      "simulation models: an import adds them with the data they name, and leaves the documents alone",
      kinds() === "spice/count.in,spice/count.lib" && dm.seq === seqBefore && !sim.versions.schematic && sim.warnings.filter((w) => w.startsWith("skipped")).length === 2,
      { kinds: kinds(), seq: [seqBefore, dm.seq], warnings: sim.warnings },
    );
    check("simulation models: the schematic's jobs have them", has() === "spice/count.in,spice/count.lib", has());
    // (Its data alone, now: it is one because the project has it)
    await projects.importFiles(withModel.id, { files: new Map([["spice/count.in", enc.encode("0 1s")]]), author: "test" });
    check("simulation models: a replaced one", (await text("spice/count.in")) === "0 1s" && kinds() === "spice/count.in,spice/count.lib");
  }

  void boards;
  close();
} catch (e) {
  check("no exception", false, String((e as Error).stack ?? e));
}
await jobs.close();
status = checks.every((c) => c.ok) ? 0 : 1;
results.ok = status === 0;
results.serverLog = serverLog.slice(-40);
writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 1));
console.log(JSON.stringify({ ok: results.ok, failed: checks.filter((c) => !c.ok).map((c) => c.name) }));
process.exit(status);
