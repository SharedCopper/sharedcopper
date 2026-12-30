// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Files made from an older version of a project, imported into the live one (server/src/projects.ts importFiles() with a
// `base`; plans/merge-files.md), on KiCad's complex_hierarchy demo: what each side changed stays, what both changed is a
// conflict that nobody settles but the caller, sheets, the project file, the board, and the files that aren't documents.
//
//   node server/test/merge-files-test.ts --core <dir> --fonts <dir> --demo <complex_hierarchy dir> --out <empty dir>
//                                                                                          exits 1 if any check fails

import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import type { ApplyOp, CapturedOp } from "../../app/src/collab/protocol.ts";
import { loadCore, type KiCadCore } from "../src/core.ts";
import { openData } from "../src/data.ts";
import { ImportError, type ImportInput, type ImportResult } from "../src/import.ts";
import type { JobRunner } from "../src/jobs.ts";
import { decodeSheets, PROJECT_FILE_KIID } from "../src/model.ts";
import { mergeProjectFile } from "../src/project-json.ts";
import { SCH_DOC_PREFIX } from "../src/projects.ts";
import type { DocSession } from "../src/session.ts";
import { testRepo } from "./test-org.ts";

const { values: opt } = parseArgs({ options: { core: { type: "string" }, fonts: { type: "string" }, demo: { type: "string" }, out: { type: "string" } } });
for (const k of ["core", "demo", "out"] as const) if (!opt[k]) throw new Error(`--${k} is required`);
mkdirSync(opt.out!, { recursive: true });
if (readdirSync(opt.out!).length) throw new Error(`${opt.out} is not empty`);

type Core = KiCadCore & { editSetProps(h: number, kiid: string, json: string): string; listItems(h: number, cls: string, limit: number): string };
const core = (await loadCore({ coreDir: opt.core!, fontsDir: opt.fonts, threads: 4 })) as Core;
const J = JSON.parse;
let failed = 0;
const check = (name: string, pass: boolean, detail?: unknown) => {
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass ? "" : `: ${JSON.stringify(detail)?.slice(0, 1500)}`}`);
  if (!pass) failed++;
};

const NAME = "complex_hierarchy";
const [ROOT, PRO, PCB] = ["kicad_sch", "kicad_pro", "kicad_pcb"].map((x) => `${NAME}.${x}`);
const bytes = (s: string) => new TextEncoder().encode(s);
const demo = new Map<string, Uint8Array>();
(function walk(dir: string) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else demo.set(relative(opt.demo!, p).split("\\").join("/"), readFileSync(p));
  }
})(opt.demo!);

const data = await openData({ core, jobs: {} as JobRunner, revision: null, snapshotEvery: 1e9, snapshotIntervalMs: 1e12, checkpointEvery: 200, idleMs: 0, log: () => {}, dataDir: opt.out! });
const projects = data.projects!;
const meta = await projects.create({ files: demo, uploadedBy: "test", repo: await testRepo(data.db!) });
const { id } = meta;
const sch = (await data.host.acquire(`${SCH_DOC_PREFIX}${id}`))!.doc;
const board = (await data.host.acquire(meta.board!))!.doc;

const applied = (o: CapturedOp): ApplyOp =>
  o.kind === "remove"
    ? { kind: "remove", kiid: o.kiid }
    : o.kind === "add"
      ? { kind: "add", kiid: o.kiid, state: o.after!, ...(o.parent ? { parent: o.parent } : {}), ...(o.files ? { files: o.files } : {}) }
      : { kind: "modify", kiid: o.kiid, state: o.after! };
let edits = 0;
/** An edit of somebody's here: @a ops, or what @a fn does to a copy of the document in the core. */
function edit(doc: DocSession, fn: ApplyOp[] | ((h: number) => string)) {
  let ops = fn as ApplyOp[];
  if (typeof fn === "function") {
    const h = doc.copyNow();
    const r = J(fn(h)) as { ok: boolean; ops?: CapturedOp[]; error?: string };
    doc.model.free(h);
    if (!r.ok || !r.ops?.length) throw new Error(`an edit made nothing: ${r.error}`);
    ops = r.ops.map(applied);
  }
  const done = doc.applyImport(doc.seq, ops, "Bob", { doc: `edit:${++edits}`, seq: 0, what: "Edit" });
  if (!done.ok) throw new Error(done.error);
  return doc.seq;
}
/** @a doc's files as of version @a seq, with @a fn done to them, as desktop KiCad would save them. */
function made(doc: DocSession, seq: number, fn: (h: number) => void): Map<string, Uint8Array> {
  const h = doc.model.load(doc.save(seq).data, "desktop", doc.projectFileAt(seq));
  fn(h);
  const saved = doc.model.save(h);
  doc.model.free(h);
  return doc === board ? new Map([[PCB, saved]]) : new Map(Object.entries(decodeSheets(saved)).filter(([p]) => p.endsWith(".kicad_sch")).map(([p, t]) => [p, bytes(t)]));
}
const field = (h: number, kiid: string, name: string, text: string) => core.schEditSetField(h, kiid, JSON.stringify({ name, text }));
const live = (doc: DocSession) => (doc as unknown as { h: number }).h;
const drop = (doc: DocSession, h: number, kiid: string) => {
  const r = J(doc.model.apply(h, JSON.stringify([{ kind: "remove", kiid }]), false)) as { ok: boolean; error?: string };
  if (!r.ok) throw new Error(r.error);
};

const bring = (input: Partial<ImportInput>) => projects.importFiles(id, { files: new Map(), author: "Alice", ...input });
async function refused(input: Partial<ImportInput>): Promise<ImportError | null> {
  try {
    await bring(input);
    return null;
  } catch (e) {
    if (e instanceof ImportError) return e;
    throw e;
  }
}
type Row = { kiid: string; class: string; ref?: string };
const rows = (path: string) => J(core.schListItems(live(sch), path, 0)) as Row[];
const symbolsOf = (path: string) => rows(path).filter((i) => i.class === "SCH_SYMBOL" && i.ref && !i.ref.startsWith("#"));
/** A symbol's fields as the live schematic has them. */
const fields = (kiid: string) => Object.fromEntries((J(core.schItemProperties(live(sch), JSON.stringify([kiid]))) as { fields?: { name: string; text: string }[] }).fields?.map((f) => [f.name, f.text]) ?? []);
const has = (doc: DocSession, ...texts: string[]) => {
  const t = Buffer.from(doc.save().data).toString("utf8");
  return texts.every((x) => t.includes(x));
};
void fields;

const [a, b, c, d] = symbolsOf(ROOT);
{
  const was = JSON.stringify({ a: 1, net: { classes: [{ name: "Default", clearance: 0.2 }], x: 1 }, gone: 3 });
  const m = (theirs: object, here: object) => mergeProjectFile(was, JSON.stringify(theirs), JSON.stringify(here));
  const base = J(was) as { a: number; net: { classes: object[]; x: number }; gone: number };
  const { gone: _, ...less } = base;
  check("project file: each setting on its own", JSON.stringify(J(m({ ...base, a: 2 }, { ...less, net: { ...base.net, x: 5 } })!)) === JSON.stringify({ a: 2, net: { ...base.net, x: 5 } }), m({ ...base, a: 2 }, less));
  check("project file: the same setting", m({ ...base, a: 2 }, { ...base, a: 3 }) === null && m(less, { ...base, gone: 4 }) === null);
  check("project file: the same change", m({ ...base, a: 2 }, { ...base, a: 2 }) !== null);
}
{
  // Here since version 0: a another value, d gone. The files, from version 0: b another value, c gone, a another field
  edit(sch, (h) => field(h, a.kiid, "Value", "A here"));
  edit(sch, [{ kind: "remove", kiid: d.kiid }]);
  const at = sch.seq;
  const files = made(sch, 0, (h) => {
    field(h, b.kiid, "Value", "B files");
    field(h, a.kiid, "Datasheet", "A files");
    drop(sch, h, c.kiid);
  });
  const dry = await bring({ files, base: { schematic: 0 }, dryRun: true });
  const s = dry.documents.schematic!;
  check("older files: only what they change", s.modified === 2 && s.removed === 1 && !s.added && !dry.conflicts && s.newer.length === 2, { ...s, changes: s.changes });
  const done = await bring({ files, base: { schematic: 0 } });
  const left = symbolsOf(ROOT).map((x) => x.kiid);
  check("older files: what changed here since stays", done.versions.schematic === at + 1 && has(sch, "A here", "A files", "B files") && !left.includes(d.kiid) && !left.includes(c.kiid), [done.versions, left.length]);
  const again = await bring({ files, base: { schematic: 0 }, dryRun: true });
  check("the same files again: nothing", !again.documents.schematic!.ops && !again.conflicts, [again.documents.schematic!.changes, again.conflicts]);
  const plain = await bring({ files, dryRun: true });
  check("without a base, they are all of it", plain.documents.schematic!.added === 1 && plain.documents.schematic!.newer.length === 0, plain.documents.schematic!.changes);
}
{
  // Both changed a's value
  const base = sch.seq;
  edit(sch, (h) => field(h, a.kiid, "Value", "A mine"));
  const files = made(sch, base, (h) => {
    field(h, a.kiid, "Value", "A theirs");
    field(h, b.kiid, "Value", "B theirs");
  });
  const before = [sch.seq, projects.imports(id).length];
  const no = await refused({ files, base: { schematic: base } });
  const conflicts = (no?.body.conflicts as ImportResult["conflicts"])?.schematic;
  check(
    "both changed the same: refused, naming it, and nothing changed",
    no?.status === 409 && no.message.includes(`both changed ${a.ref} since`) && conflicts?.length === 1 && conflicts[0].by?.author === "Bob" && before.join() === [sch.seq, projects.imports(id).length].join(),
    [no?.message, conflicts],
  );
  const dry = await bring({ files, base: { schematic: base }, dryRun: true });
  check("a dry run says what would conflict", dry.conflicts?.schematic?.[0].kiid === a.kiid && dry.documents.schematic!.modified === 1, [dry.conflicts, dry.documents.schematic!.changes]);
  await bring({ files, base: { schematic: base }, take: [] });
  check("kept as it is here, the rest is in", has(sch, "A mine", "B theirs") && !has(sch, "A theirs"));
  await bring({ files, base: { schematic: base }, take: [a.kiid] });
  check("or as the files have it", has(sch, "A theirs"));
}
{
  // A sheet that the files leave out, with something on it changed here
  const base = sch.seq;
  const sheet = rows(ROOT).find((i) => i.class === "SCH_SHEET")!;
  const inside = Object.keys(decodeSheets(sch.save().data)).find((p) => p.endsWith(".kicad_sch") && p !== ROOT)!;
  const others = rows(ROOT).filter((i) => i.class === "SCH_SHEET");
  const files = made(sch, base, (h) => others.forEach((x) => drop(sch, h, x.kiid)));
  files.delete(inside);
  const free = await bring({ files, base: { schematic: base }, dryRun: true });
  check("a sheet the files leave out goes", !free.conflicts && free.documents.schematic!.removed >= others.length, [free.conflicts, free.documents.schematic!.changes]);
  edit(sch, (h) => field(h, symbolsOf(inside)[0].kiid, "Value", "On the sheet"));
  const both = await bring({ files, base: { schematic: base }, dryRun: true });
  check("not when what is on it changed here", !!both.conflicts?.schematic?.some((x) => x.type === "SCH_SHEET"), [sheet.kiid, both.conflicts]);
  await bring({ files, base: { schematic: base }, take: [] });
  check("then it stays, with that", has(sch, "On the sheet") && projects.meta(id).sheets.length > 1, projects.meta(id).sheets);
}
{
  // The board: a part's value here, another's in the file; then the design rules on both sides
  const parts = (J(core.listItems(live(board), "FOOTPRINT", 0)) as { kiid: string; ref?: string }[]).filter((i) => i.ref);
  const [x, y] = parts;
  const value = (h: number, kiid: string, v: string) => core.editSetProps(h, kiid, JSON.stringify({ Value: v }));
  edit(board, (h) => value(h, x.kiid, "X here"));
  const done = await bring({ files: made(board, 0, (h) => void value(h, y.kiid, "Y file")), base: { board: 0 } });
  check("the board: both", has(board, "X here", "Y file") && done.documents.board!.modified === 1, done.documents.board!.changes);

  const rules = (text: string, change: (r: Record<string, number>, p: { [k: string]: never }) => void) => {
    const p = J(text) as { board: { design_settings: { rules: Record<string, number> } } };
    change(p.board.design_settings.rules, p as never);
    return JSON.stringify(p, null, 2);
  };
  const rulesNow = () => (J(Buffer.from(board.pro!).toString("utf8")) as { board: { design_settings: { rules: Record<string, number> } } }).board.design_settings.rules;
  const state = (text: string) => [{ kind: "modify" as const, kiid: PROJECT_FILE_KIID, state: Buffer.from(text).toString("base64") }];
  const [bAt, sAt] = [board.seq, sch.seq];
  const download = projects.sheetFiles(sch, board.projectFileAt(bAt), sAt)[PRO];
  edit(board, state(rules(Buffer.from(board.pro!).toString("utf8"), (r) => (r.min_clearance = 0.11))));
  const same = await bring({ files: new Map([[PRO, bytes(download)]]), base: { schematic: sAt, board: bAt }, dryRun: true });
  check("a .kicad_pro as it was downloaded is no change", !same.documents.board?.ops && !same.documents.schematic?.ops && !same.conflicts, [same.documents, same.conflicts]);
  await bring({ files: new Map([[PRO, bytes(rules(download, (r) => (r.min_track_width = 0.13)))]]), base: { schematic: sAt, board: bAt } });
  check("design rules: each on its own", rulesNow().min_clearance === 0.11 && rulesNow().min_track_width === 0.13, rulesNow());
  const no = await refused({ files: new Map([[PRO, bytes(rules(download, (r) => (r.min_clearance = 0.3)))]]), base: { schematic: sAt, board: bAt } });
  check("the same rule: refused", no?.status === 409 && (no.body.conflicts as ImportResult["conflicts"])?.board?.length === 1 && rulesNow().min_clearance === 0.11, no?.body.conflicts);
}
{
  // The other files: a library that both changed
  const [lib, other] = ["Parts.kicad_sym", "More.kicad_sym"];
  const text = (n: number) => bytes(`(kicad_symbol_lib\n\t(version 20241209)\n\t(generator "test ${n}")\n\t(generator_version "9.0")\n)\n`);
  const at = async (p: string) => Buffer.from((await projects.file(id, p)) ?? []).toString();
  await bring({ files: new Map([[lib, text(1)], [other, text(1)]]) });
  const imports = projects.imports(id).length;
  await bring({ files: new Map([[lib, text(2)]]), author: "Bob" });
  const theirs = { files: new Map([[lib, text(3)], [other, text(3)]]), base: { imports } };
  const no = await refused(theirs);
  const conflict = (no?.body.conflicts as ImportResult["conflicts"])?.files;
  check("a library that both changed: refused", no?.status === 409 && no.message.includes(lib) && conflict?.length === 1 && conflict[0].by.author === "Bob", [no?.message, conflict]);
  await bring({ ...theirs, take: [] });
  check("kept, and the other one in", (await at(lib)).includes("test 2") && (await at(other)).includes("test 3"));
  await bring({ ...theirs, take: [lib] });
  check("or taken", (await at(lib)).includes("test 3"));
  const bad = await refused({ ...theirs, base: { imports: 99 } });
  check("a base that isn't there", bad?.status === 400, bad?.message);
}
{
  // Files saved for KiCad 10, with one change: that one alone
  const at = sch.seq;
  const r = sch.exportSchematicAt(at, "10.0", null);
  if (!r.ok) throw new Error(r.error);
  const s = symbolsOf(ROOT)[0];
  const value = [...Buffer.from(sch.save().data).toString("utf8").matchAll(/B theirs/g)].length;
  edit(sch, (h) => field(h, s.kiid, "Datasheet", "Newer here"));
  const files = new Map(Object.entries(r.files).map(([p, t]) => [p, bytes(p === ROOT ? t.replace('"B theirs"', '"B in KiCad 10"') : t)]));
  const dry = await bring({ files, base: { schematic: at, board: board.seq }, dryRun: true });
  check("KiCad 10's format changes nothing else", value > 0 && dry.documents.schematic!.ops === 1 && !dry.conflicts, [value, dry.documents.schematic!.changes, dry.conflicts]);
}
{
  // force: the files as they are
  const files = made(sch, 0, () => {});
  await bring({ files, base: { schematic: 0 }, force: true });
  check("force: the version the files are", Buffer.compare(Buffer.from(decodeSheets(sch.save().data)[ROOT]), Buffer.from(files.get(ROOT)!)) === 0);
}
data.host.close();
data.db!.close();
console.log(failed ? `${failed} checks failed` : "all checks passed");
process.exit(failed ? 1 : 0);
