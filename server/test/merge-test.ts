// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Merging a copy of a project with the one it was made from (server/src/merge.ts, and `merge` in
// server/src/session.ts planHistory()), on KiCad's complex_hierarchy demo and a copy of it with another name: deleted on
// one side or both, changed alike, both sides of one symbol, a sheet with what is on it, a net class, a zone's fill, a
// merge taken back, and merges that go both ways. (In the browser: app/test/merge-copy.mjs.)
//
//   node server/test/merge-test.ts --core <dir> --fonts <dir> --demo <complex_hierarchy dir> --out <empty dir>
//                                                                                          exits 1 if any check fails

import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import type { ApplyOp, CapturedOp, HistoryPlan } from "../../app/src/collab/protocol.ts";
import { copiedFiles } from "../src/copy-project.ts";
import { loadCore, type KiCadCore } from "../src/core.ts";
import { openData } from "../src/data.ts";
import type { JobRunner } from "../src/jobs.ts";
import { theirChanges, type MergeSide } from "../src/merge.ts";
import { decodeSheets } from "../src/model.ts";
import { SCH_DOC_PREFIX } from "../src/projects.ts";
import type { DocSession } from "../src/session.ts";
import { testRepo } from "./test-org.ts";

const { values: opt } = parseArgs({ options: { core: { type: "string" }, fonts: { type: "string" }, demo: { type: "string" }, out: { type: "string" } } });
for (const k of ["core", "demo", "out"] as const) if (!opt[k]) throw new Error(`--${k} is required`);
mkdirSync(opt.out!, { recursive: true });
if (readdirSync(opt.out!).length) throw new Error(`${opt.out} is not empty`);

type Core = KiCadCore & {
  editSetProps(h: number, kiid: string, json: string): string;
  editDelete(h: number, kiids: string): string;
  zoneFill(h: number, kiids: string, unfill: boolean): string;
  listItems(h: number, cls: string, limit: number): string;
};
const core = (await loadCore({ coreDir: opt.core!, fontsDir: opt.fonts, threads: 4 })) as Core;
const J = JSON.parse;
let failed = 0;
const check = (name: string, pass: boolean, detail?: unknown) => {
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass ? "" : `: ${JSON.stringify(detail)?.slice(0, 1500)}`}`);
  if (!pass) failed++;
};

const NAME = "complex_hierarchy";
const demo = new Map<string, Uint8Array>();
(function walk(dir: string) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else demo.set(relative(opt.demo!, p).split("\\").join("/"), readFileSync(p));
  }
})(opt.demo!);

const data = await openData({ core, jobs: {} as JobRunner, revision: null, snapshotEvery: 1e9, snapshotIntervalMs: 1e12, checkpointEvery: 200, idleMs: 0, log: () => {}, dataDir: opt.out! });

/** A project's two documents, open. */
interface Side {
  name: string;
  sch: DocSession;
  board: DocSession;
}
async function made(files: Map<string, Uint8Array>, name: string): Promise<Side> {
  const meta = await data.projects!.create({ files, uploadedBy: "test", repo: await testRepo(data.db!) });
  const open = async (id: string) => (await data.host.acquire(id))!.doc;
  return { name, sch: await open(`${SCH_DOC_PREFIX}${meta.id}`), board: await open(meta.board!) };
}
/** A copy of @a of, as it is now (what main.ts copyApi makes). */
function copyOf(of: Side, name: string) {
  const files = new Map(demo);
  for (const [path, text] of Object.entries(decodeSheets(of.sch.save().data))) files.set(path, Buffer.from(text));
  files.set(`${of.name}.kicad_pcb`, of.board.save().data);
  return made(copiedFiles(files, new Set([...files.keys()].filter((p) => p.endsWith(".kicad_sch"))), [], of.name, name), name);
}

const applied = (o: CapturedOp): ApplyOp =>
  o.kind === "remove"
    ? { kind: "remove", kiid: o.kiid }
    : o.kind === "add"
      ? { kind: "add", kiid: o.kiid, state: o.after!, ...(o.parent ? { parent: o.parent } : {}), ...(o.files ? { files: o.files } : {}) }
      : { kind: "modify", kiid: o.kiid, state: o.after! };
let edits = 0;
/** An edit of somebody's: @a ops, or what @a fn does to a copy of the document in the core. */
function edit(doc: DocSession, fn: ApplyOp[] | ((h: number) => string)) {
  let ops = fn as ApplyOp[];
  if (typeof fn === "function") {
    const h = doc.model.load(doc.save().data, "page", doc.projectFileAt(doc.seq));
    const r = J(fn(h)) as { ok: boolean; ops?: CapturedOp[]; error?: string };
    doc.model.free(h);
    if (!r.ok || !r.ops?.length) throw new Error(`an edit made nothing: ${r.error}`);
    ops = r.ops.map(applied);
  }
  const done = doc.applyImport(doc.seq, ops, "Somebody", { doc: `edit:${++edits}`, seq: 0, what: "Edit" });
  if (!done.ok) throw new Error(done.error);
  return doc.seq;
}
const setField = (doc: DocSession, kiid: string, name: string, text: string) => edit(doc, (h) => core.schEditSetField(h, kiid, JSON.stringify({ name, text })));
const remove = (doc: DocSession, ...kiids: string[]) => edit(doc, kiids.map((kiid) => ({ kind: "remove" as const, kiid })));

/** What @a theirs has for @a mine. */
async function merge(mine: MergeSide, theirs: MergeSide, take: string[] = []) {
  return mine.doc.planHistory({ mode: "merge", repo: "test/other", take }, await theirChanges(mine, theirs, theirs.project));
}
function apply(doc: DocSession, plan: HistoryPlan) {
  const r = doc.applyImport(plan.seq, plan.ops, "Merger", plan.source!);
  if (!r.ok) throw new Error(r.error);
}
const said = (p: HistoryPlan) => p.diff.filter((d) => !d.follows).map((d) => `${d.change} ${d.label}`).sort();
const text = (doc: DocSession) => Buffer.from(doc.save().data).toString("utf8");

const original = await made(demo, NAME);
const copy = await copyOf(original, "Branch");
const root = `${NAME}.kicad_sch`;
const symbols = (J(core.schListItems((original.sch as unknown as { h: number }).h, root, 0)) as { kiid: string; class: string; ref?: string }[]).filter((i) => i.class === "SCH_SYMBOL" && i.ref && !i.ref.startsWith("#"));
const [a, b, c, d, e, f] = symbols;
const [S, T] = [
  { doc: original.sch, parted: 0, project: NAME },
  { doc: copy.sch, parted: 0, project: "Branch" },
];

{
  const p = await merge(S, T);
  check("nothing changed: nothing to merge, whatever the copy's name is", !p.ops.length && !p.conflicts.length, [p.ops, p.conflicts]);
}
{
  // In the copy: a gone, b gone, c gone, d another value, e a value and f one. Here: b too, c another value, d gone, e the
  // same value as there, f another field
  remove(copy.sch, a.kiid, b.kiid, c.kiid);
  for (const [x, v] of [[d, "D copy"], [e, "Both"], [f, "F copy"]] as const) setField(copy.sch, x.kiid, "Value", v);
  remove(original.sch, b.kiid, d.kiid);
  setField(original.sch, c.kiid, "Value", "C here");
  setField(original.sch, e.kiid, "Value", "Both");
  setField(original.sch, f.kiid, "Datasheet", "F here");
  const p = await merge(S, T);
  check("deleted there alone, and both sides of one symbol", said(p).join() === [`changed ${f.ref}`, `removed ${a.ref}`].sort().join(), said(p));
  check(
    "deleted on one side and changed on the other",
    p.conflicts.map((x) => `${x.label} ${x.reason} ${x.by?.seq}`).sort().join() === [`${c.ref} changed 2`, `${d.ref} deleted 1`].sort().join(),
    p.conflicts,
  );
  const all = await merge(S, T, [c.kiid, d.kiid]);
  check("taken", said(all).join() === [`changed ${f.ref}`, `removed ${a.ref}`, `removed ${c.ref}`, `added ${d.ref}`].sort().join(), said(all));
  const before = text(original.sch);
  apply(original.sch, all);
  check("both fields of the one", ["F copy", "F here"].every((v) => text(original.sch).includes(v)));
  check("the project's name is this one's", !text(original.sch).includes("Branch"));
  const again = await merge(S, T);
  check("merged: nothing more", !again.ops.length && !again.conflicts.length, [said(again), again.conflicts]);

  // Taken back here: it is offered again
  const back = original.sch.planHistory({ mode: "restore", seq: original.sch.seq - 1 });
  apply(original.sch, back);
  check("a merge taken back", text(original.sch) === before);
  const offered = await merge(S, T);
  check("comes again", said(offered).includes(`removed ${a.ref}`), [said(offered), offered.conflicts]);
  apply(original.sch, all.seq === original.sch.seq ? all : await merge(S, T));
}
{
  // The other way: the copy gets what the original had more; then only what is new goes either way
  const p = await merge(T, S);
  check("into the copy: no conflict", !p.conflicts.length && said(p).some((x) => x === `changed ${f.ref}`), [said(p), p.conflicts]);
  apply(copy.sch, p);
  const [here, there] = [await merge(S, T), await merge(T, S)];
  check("then neither has anything for the other", ![here, there].some((x) => x.ops.length || x.conflicts.length), [said(here), here.conflicts, said(there), there.conflicts]);
  // (What the copy got isn't its own: changed here since, it's no conflict)
  setField(original.sch, f.kiid, "Value", "F later");
  const later = await merge(S, T);
  check("what came from here isn't a change of the copy's", !later.ops.length && !later.conflicts.length, [said(later), later.conflicts]);
  // The copy goes back to before it took this one's changes: that isn't a change to undo them here
  apply(copy.sch, copy.sch.planHistory({ mode: "restore", seq: copy.sch.seq - 1 }));
  const kept = await merge(S, T);
  check("the copy taking its merge back changes nothing here", !kept.diff.some((x) => x.label === f.ref), [said(kept), kept.conflicts]);
}
{
  // A sheet with all that's on it, new since the copy was made: gone when it was, and back
  const sheet = (J(core.schListItems((original.sch as unknown as { h: number }).h, root, 0)) as { kiid: string; class: string }[]).find((i) => i.class === "SCH_SHEET")!;
  const gone = remove(original.sch, sheet.kiid);
  const without = await copyOf(original, "Without");
  apply(original.sch, original.sch.planHistory({ mode: "restore", seq: gone - 1 }));
  const [mine, theirs] = [
    { doc: without.sch, parted: 0, project: "Without" },
    { doc: original.sch, parted: gone, project: NAME },
  ];
  const p = await merge(mine, theirs);
  check("a sheet more", p.diff.filter((x) => x.change === "added").length === 1 && !p.conflicts.length, [said(p), p.conflicts]);
  apply(without.sch, p);
  const instances = text(without.sch).split('(project \\"Without\\"').length;
  check("with what is on it, in this project's name", !text(without.sch).includes(`(project \\"${NAME}\\"`) && instances === text(original.sch).split(`(project \\"${NAME}\\"`).length, instances);
  const setup = JSON.stringify(J(decodeSheets(copy.sch.save().data)["Branch.kicad_pro"]).meta?.filename);
  check("the project file's own name stays", setup === '"Branch.kicad_pro"', setup);
}
{
  // The board: a zone filled again there and here isn't a change to merge
  const list = (h: number, cls: string) => J(core.listItems(h, cls, 0)) as { kiid: string; ref?: string; x: number }[];
  const h = (original.board as unknown as { h: number }).h;
  const [x, y] = list(h, "FOOTPRINT").filter((i) => i.ref);
  const [M, C] = [
    { doc: original.board, parted: 0, project: NAME },
    { doc: copy.board, parted: 0, project: "Branch" },
  ];
  const value = (doc: DocSession, kiid: string, v: string) => edit(doc, (n) => core.editSetProps(n, kiid, JSON.stringify({ Value: v })));
  /** Fill the zones, or empty them. */
  const pour = (doc: DocSession, unfill: boolean) => edit(doc, (n) => core.zoneFill(n, JSON.stringify(list(n, "ZONE").map((z) => z.kiid)), unfill));
  value(copy.board, x.kiid, "X copy");
  value(original.board, y.kiid, "Y here");
  pour(copy.board, true);
  pour(original.board, false);
  const p = await merge(M, C);
  check("a part's value, and no zone", said(p).join() === `changed ${x.ref}` && !p.conflicts.length, [said(p), p.conflicts]);
  apply(original.board, p);
  remove(copy.board, y.kiid);
  const gone = await merge(M, C);
  check("a part deleted there and changed here", gone.conflicts.length === 1 && gone.conflicts[0].kiid === y.kiid && !gone.ops.length, [said(gone), gone.conflicts]);
}
data.host.close();
data.db!.close();
console.log(failed ? `${failed} checks failed` : "all checks passed");
process.exit(failed ? 1 : 0);
