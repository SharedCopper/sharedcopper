// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Update PCB from Schematic (and Update Footprints from Library, and DRC) on a live SharedCopper
// project, from a terminal, through the normal collaboration path (B3a): this joins the project's
// schematic and board like a browser (the app's CollabSession and core Worker code hosted in Node,
// as scripts/exchange/ does), runs pcbnew's own Update PCB from Schematic in its core on the
// schematic as the server holds it, sends the result as one op group on the board (naming the
// schematic's seq, as the page does), waits for the server's echo, then does the same for Update
// Footprints, then asks the server for a DRC and prints what it found.
//
//   node scripts/project/update-pcb.ts --project https://host/<org>/<repo>[/<project path>] --core <dir> \
//     [--name "..."] [--dry-run] [--options '{"deleteExtraFootprints": false}'] \
//     [--update-footprints J2,U1] [--drc] [--expect-board-seq N] [--expect-sch-seq N] [--out <dir>]
//
// --core: a directory with kicad-web-core.mjs/.wasm (a build, or the server's /core/).
// SHAREDCOPPER_TOKEN: a token of the account to act as (an API key: an editor of the project's org).
// --dry-run: KiCad's report of what would change; nothing is sent.
// --options: overrides of the dialog's options (default: pcbnew's Update PCB from Schematic defaults).
// --update-footprints: footprints (references) to update from their library (the project's own
//   libraries first, as pcbnew's project table), pcbnew's Update Footprints defaults.
// --expect-*-seq: refuse unless the documents are at those seqs. --out: the board before and after,
//   the reports and DRC as JSON.
// Checks: the server accepted every group; footprints that were on the board before keep their
// position, rotation and side, and every track and via is unchanged, unless a footprint was updated
// on purpose (its pads may move its tracks' ends: reported, not refused); the server's board, as
// KiCad reads it, has the same footprints, tracks and vias as this copy (other bytes alone are a
// note: KiCad's save isn't a fixed point for every board). Exit status 0 only if every check holds.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CollabSession } from "../../app/src/collab/session.ts";
import { documentAt } from "../../app/src/repo-urls.ts";
import type { FootprintExchangeResult, ListedItem, UpdatePcbOptions } from "../../app/src/protocol.ts";
import { coreModuleUrl, nodeCoreClient } from "../exchange/node-core.ts";

const { values } = parseArgs({
  options: {
    project: { type: "string" },
    core: { type: "string" },
    name: { type: "string", default: "SharedCopper Update PCB" },
    color: { type: "string", default: "#2f7ad8" },
    options: { type: "string" },
    "update-footprints": { type: "string" },
    drc: { type: "boolean", default: false },
    "expect-board-seq": { type: "string" },
    "expect-sch-seq": { type: "string" },
    "dry-run": { type: "boolean", default: false },
    out: { type: "string" },
    threads: { type: "string", default: "8" },
  },
});

function fail(msg: string): never {
  console.error(`error: ${msg}`);
  process.exit(2);
}

if (!values.project || !values.core) fail("--project and --core are required");
const projectUrl = new URL(values.project);
const origin = projectUrl.origin;
// The account it acts as (a server with accounts refuses the signed out)
const token = process.env.SHAREDCOPPER_TOKEN;
const authHeaders: Record<string, string> | undefined = token ? { authorization: `Bearer ${token}` } : undefined;
const target = await documentAt(projectUrl, getJson).catch((e: Error) => fail(e.message));
if (target.kind !== "project") fail(`not a project's page (https://host/<org>/<repo>[/<project path>]): ${values.project}`);
const id = target.id;
const dryRun = values["dry-run"];
const out = values.out;
if (out) mkdirSync(out, { recursive: true });
const t0 = performance.now();
const log = (text: string) => console.log(`[${((performance.now() - t0) / 1000).toFixed(1)}s] ${text}`);
const fromB64 = (s: string) => Uint8Array.from(Buffer.from(s, "base64"));
const problems: string[] = [];
const notes: string[] = [];

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(new URL(path, origin), { headers: authHeaders });
  if (!res.ok) fail(`GET ${path}: HTTP ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

interface Project {
  id: string;
  name: string;
  root: string;
  board: string | null;
  files: { path: string; kind: string }[];
}
const project = await getJson<Project>(`/api/projects/${id}`);
if (!project.board) fail(`project ${id} has no PCB`);

// ---- the core, the schematic and the board, as the project page opens them (app/src/schematic/project.ts)
const client = await nodeCoreClient();
const init = await client.request("sharedcopper.core.v1.Init", {
  coreUrl: coreModuleUrl(values.core),
  fontsUrl: new URL("/fonts/", origin).href,
  threads: Number(values.threads),
});
log(`core ${init.version}, ${init.fonts} fonts`);
const ws = `${origin.replace(/^http/, "ws")}/collab`;

const files: Record<string, ArrayBuffer> = {};
await Promise.all(
  project.files
    .filter((f) => f.kind !== "board" && f.kind !== "schematic")
    .map(async (f) => {
      const res = await fetch(new URL(`/api/projects/${id}/files/${f.path.split("/").map(encodeURIComponent).join("/")}`, origin), { headers: authHeaders });
      if (!res.ok) fail(`${f.path}: HTTP ${res.status}`);
      files[f.path] = await res.arrayBuffer();
    }),
);
const sch = new CollabSession(client, { doc: `sch:${id}`, name: values.name, color: values.color, kind: "schematic", headers: authHeaders });
const schWelcome = await sch.connect(ws);
if (!schWelcome.board) fail("the schematic's welcome has no sheets");
await sch.exclusive(async () => {
  const sheets = JSON.parse(Buffer.from(schWelcome.board!, "base64").toString("utf8")) as Record<string, string>;
  for (const [p, text] of Object.entries(sheets)) files[p] = new TextEncoder().encode(text).buffer as ArrayBuffer;
  await client.request("sharedcopper.sch.v1.Open", { files, root: project.root });
});
log(`joined the schematic of ${project.name} at seq ${schWelcome.seq}`);

const board = new CollabSession(client, { doc: project.board, name: values.name, color: values.color, headers: authHeaders });
const welcome = await board.connect(ws);
const before = fromB64(welcome.board!);
await board.exclusive(async () => {
  await client.request("sharedcopper.board.v1.Open", {
    name: `${welcome.name}.kicad_pcb`,
    pcb: before.slice().buffer,
    pro: welcome.pro ? fromB64(welcome.pro).slice().buffer : undefined,
  });
});
log(`joined the board ${welcome.name} (${project.board}) at seq ${welcome.seq}; ${welcome.peers.length} other(s) connected`);
if (out) writeFileSync(join(out, "before.kicad_pcb"), before);
for (const [what, expect, seq] of [
  ["board", values["expect-board-seq"], welcome.seq],
  ["schematic", values["expect-sch-seq"], schWelcome.seq],
] as const) {
  if (expect !== undefined && seq !== Number(expect)) fail(`the ${what} is at seq ${seq}, not ${expect}; nothing changed`);
}

/** Every footprint and track as they are now: positions and boxes (a rotation or flip changes the box). */
async function layout() {
  const fps = new Map<string, ListedItem>();
  const tracks = new Map<string, string>();
  const { items } = await client.request("sharedcopper.board.v1.List", { class: "" });
  for (const it of items) {
    if (it.class === "FOOTPRINT") fps.set(it.kiid, it);
    else tracks.set(it.kiid, JSON.stringify([it.class, it.x, it.y, it.bbox]));
  }
  return { fps, tracks };
}
const layoutBefore = await layout();

/** The core's annotation errors (each symbol not annotated, then KiCad's other messages), one per line, the first few. */
function annotationErrors(errors: string[] = [], shown = 20) {
  const more = errors.length - shown;
  return [...errors.slice(0, shown), ...(more > 0 ? [`and ${more} more`] : [])].map(e => `\n  ${e}`).join("");
}

// ---- the official libraries the symbols name, in the core before the updater asks for them
const libs = await client.request("sharedcopper.project.v1.FootprintLibs", {});
if (!libs.ok || !libs.libs)
  fail(
    libs.annotation
      ? `the schematic is not fully annotated: ${libs.error} Annotate it in KiCad (Tools > Annotate Schematic) and send the files again. A reference counts as annotated only when it ends in a number ("J6" is, "J6_A" and "J?" are not).${annotationErrors(libs.annotationErrors)}`
      : `the project's footprint libraries: ${libs.error}`,
  );
for (const l of libs.libs.filter((x) => !x.available)) {
  const url = l.official ? new URL(`/fplib/libs/${encodeURIComponent(l.official)}.json`, origin) : null;
  if (!url || !(await fetch(url, { method: "HEAD" })).ok) {
    notes.push(l.error ? `${l.error} Its footprints stay missing.` : `library ${l.nickname} is not on the server (its footprints stay missing)`);
    continue;
  }
  await client.request("sharedcopper.fplib.v1.Ensure", { url: url.href, lib: l.official! });
}
log(`libraries: ${libs.libs.map((l) => `${l.nickname}${l.official ? "" : " (project)"}`).join(", ")}`);

const report = (title: string, lines: { severity: string; text: string }[]) => {
  console.log(`  ${title}:`);
  for (const l of lines) if (l.severity !== "info" || lines.length < 60) console.log(`    [${l.severity}] ${l.text}`);
};

// ---- Update PCB from Schematic: the dry run, then (unless --dry-run) the update, as one group
const defaults = await client.request("sharedcopper.project.v1.UpdatePcbDefaults", {});
const options: Partial<UpdatePcbOptions> = { ...defaults, ...(values.options ? (JSON.parse(values.options) as Partial<UpdatePcbOptions>) : {}) };
log(`Update PCB from Schematic, options ${JSON.stringify(options)}`);
const preview = await client.request("sharedcopper.project.v1.UpdatePcb", { options, dryRun: true });
if (!preview.ok) fail(`Update PCB refused: ${preview.error}${preview.annotation ? ` (annotate the schematic first)${annotationErrors(preview.annotationErrors)}` : ""}`);
report("Changes to be applied (dry run)", preview.report ?? []);
const result: Record<string, unknown> = { project: id, boardSeqBefore: welcome.seq, schSeq: schWelcome.seq, options, preview };
// A footprint KiCad would add for a reference the board already has: the board's footprints are not
// linked to the schematic's symbols (their paths are not the symbols'), and the update would place
// a second copy of each. pcbnew's "Re-link footprints to schematic symbols based on their reference
// designators" links them first.
const onBoard = new Set([...layoutBefore.fps.values()].map((f) => f.ref));
const again = (preview.report ?? []).flatMap((l) => /^Add (\S+) \(footprint /.exec(l.text)?.[1] ?? []).filter((ref) => onBoard.has(ref));
if (again.length && !options.relink)
  fail(
    `Update PCB would add ${again.length} footprint(s) the board already has (${again.slice(0, 8).join(", ")}${again.length > 8 ? ", ..." : ""}): ` +
      `they are not linked to the schematic's symbols. Run again with --options '{"relink": true}' (pcbnew's "Re-link footprints to schematic symbols based on their reference designators"); nothing changed`,
  );

if (!dryRun) {
  if (!(await sch.settled(30000))) fail("the schematic did not settle");
  const r = await sch.exclusive(() =>
    board.edit(async () => {
      const u = await client.request("sharedcopper.project.v1.UpdatePcb", { options, dryRun: false });
      return u.ok ? { ...u, source: { doc: `sch:${id}`, seq: sch.serverSeq, what: "Update PCB from Schematic" } } : u;
    }),
  );
  if (!r.ok) fail(`Update PCB failed: ${r.error}`);
  if (!(await board.settled(60000))) problems.push("the server did not confirm Update PCB within 60 s");
  log(`Update PCB: ${r.ops.length} op(s); board at seq ${board.serverSeq}`);
  result.update = { ops: r.ops.length, seq: board.serverSeq };
}

// ---- Update Footprints from Library on the footprints asked for
const refs = (values["update-footprints"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
if (refs.length) {
  const request = { mode: "update" as const, exchanges: refs.map((ref) => ({ ref })) };
  const ex = dryRun
    ? await client.request("sharedcopper.edit.v1.ExchangeFootprints", request)
    : ((await board.edit(() => client.request("sharedcopper.edit.v1.ExchangeFootprints", request))) as FootprintExchangeResult);
  if (!ex.ok) fail(`Update Footprints failed: ${ex.error}`);
  for (const x of ex.results ?? []) {
    console.log(`  [${x.severity}] ${x.message}`);
    const p = x.padChanges;
    if (p.moved || p.added || p.removed) notes.push(`${x.ref}: pads moved ${p.moved}, added ${p.added}, removed ${p.removed}`);
  }
  if (!dryRun && !(await board.settled(60000))) problems.push("the server did not confirm Update Footprints within 60 s");
  result.updateFootprints = ex.results;
  log(`Update Footprints on ${refs.join(", ")}: ${ex.ops.length} op(s)`);
}

// ---- What moved: every footprint that was there keeps its place, every track and via stays
const layoutAfter = await layout();
for (const [kiid, a] of layoutBefore.fps) {
  const b = layoutAfter.fps.get(kiid);
  if (!b) {
    problems.push(`footprint ${a.ref} (${kiid}) is gone`);
    continue;
  }
  if (a.x !== b.x || a.y !== b.y) problems.push(`footprint ${a.ref} moved: (${a.x}, ${a.y}) -> (${b.x}, ${b.y})`);
  else if (!refs.includes(a.ref ?? "") && JSON.stringify(a.bbox) !== JSON.stringify(b.bbox)) notes.push(`footprint ${a.ref}: box ${a.bbox} -> ${b.bbox}`);
}
const added = [...layoutAfter.fps.values()].filter((f) => !layoutBefore.fps.has(f.kiid)).map((f) => f.ref ?? f.kiid);
for (const [kiid, t] of layoutBefore.tracks) {
  const u = layoutAfter.tracks.get(kiid);
  if (!u) problems.push(`track/via ${kiid} is gone`);
  else if (u !== t) problems.push(`track/via ${kiid} changed: ${t} -> ${u}`);
}
if (layoutAfter.tracks.size !== layoutBefore.tracks.size) problems.push(`${layoutBefore.tracks.size} tracks and vias before, ${layoutAfter.tracks.size} after`);
log(`footprints: ${layoutBefore.fps.size} before, ${layoutAfter.fps.size} after (new: ${added.join(", ") || "none"}); tracks and vias: ${layoutAfter.tracks.size}`);
result.layout = { footprintsBefore: layoutBefore.fps.size, footprintsAfter: layoutAfter.fps.size, added, tracks: layoutAfter.tracks.size };

/** How board @a b's footprints, tracks and vias differ from @a a's (layout()). */
function layoutDiffers(a: Awaited<ReturnType<typeof layout>>, b: Awaited<ReturnType<typeof layout>>) {
  const diffs: string[] = [];
  for (const [kiid, f] of a.fps) {
    const g = b.fps.get(kiid);
    if (!g) diffs.push(`footprint ${f.ref} (${kiid}) missing`);
    else if (f.x !== g.x || f.y !== g.y || JSON.stringify(f.bbox) !== JSON.stringify(g.bbox)) diffs.push(`footprint ${f.ref}: (${f.x}, ${f.y}) ${f.bbox} vs (${g.x}, ${g.y}) ${g.bbox}`);
  }
  for (const [kiid, g] of b.fps) if (!a.fps.has(kiid)) diffs.push(`footprint ${g.ref} (${kiid}) extra`);
  for (const [kiid, t] of a.tracks) if (b.tracks.get(kiid) !== t) diffs.push(`track/via ${kiid}: ${t} vs ${b.tracks.get(kiid) ?? "missing"}`);
  for (const kiid of b.tracks.keys()) if (!a.tracks.has(kiid)) diffs.push(`track/via ${kiid} extra`);
  return diffs;
}

// The server's board against this copy, at the end: the same footprints, tracks and vias as KiCad reads them. Their
// bytes may differ where the boards don't (KiCad's save isn't a fixed point for every board): a note
let serverBoard: { seq: number; data: Uint8Array; sameBytes: boolean } | null = null;
if (!dryRun) {
  if (board.rejected.length) problems.push(`rejected by the server: ${board.rejected.map((r) => r.error).join("; ")}`);
  const server = await board.serverSave();
  const local = new Uint8Array((await client.request("sharedcopper.board.v1.Save", {})).data);
  const sameBytes = Buffer.compare(Buffer.from(server.data), Buffer.from(local)) === 0;
  serverBoard = { seq: server.seq, data: new Uint8Array(server.data), sameBytes };
  if (out && !sameBytes) writeFileSync(join(out, "local.kicad_pcb"), local);
  if (out) writeFileSync(join(out, "after.kicad_pcb"), server.data);
  result.boardSeq = server.seq;
}

// ---- DRC on the server, with the project's design rules as the board holds them
if (values.drc) {
  if (!board.runDrc()) fail("could not start DRC");
  const t = performance.now();
  while ((board.job?.status ?? "running") === "running" && performance.now() - t < 300_000) await new Promise((r) => setTimeout(r, 200));
  if (board.job?.status !== "done" || !board.drc) problems.push(`DRC: ${board.job?.error ?? "no result"}`);
  else {
    const byType = new Map<string, number>();
    for (const m of board.drc.markers) byType.set(m.type, (byType.get(m.type) ?? 0) + 1);
    log(`DRC at seq ${board.drc.seq}: ${board.drc.violations} violation(s), ${board.drc.unconnected} unconnected`);
    for (const [type, n] of [...byType].sort((a, b) => b[1] - a[1])) console.log(`    ${n} ${type}`);
    result.drc = { seq: board.drc.seq, violations: board.drc.violations, unconnected: board.drc.unconnected, byType: Object.fromEntries(byType) };
  }
}

if (serverBoard) {
  const s = serverBoard;
  await board.exclusive(async () => {
    await client.request("sharedcopper.board.v1.Open", {
      name: `${welcome.name}.kicad_pcb`,
      pcb: s.data.slice().buffer,
      pro: welcome.pro ? fromB64(welcome.pro).slice().buffer : undefined,
    });
  });
  const diffs = layoutDiffers(layoutAfter, await layout());
  log(`the server's board (seq ${s.seq}) as KiCad reads it: ${diffs.length ? `${diffs.length} difference(s)` : "the same footprints, tracks and vias"}${s.sameBytes ? "" : " (other bytes)"}`);
  if (diffs.length) problems.push(`the server's board (seq ${s.seq}) differs from this copy: ${diffs.slice(0, 10).join("; ")}${diffs.length > 10 ? `; and ${diffs.length - 10} more` : ""}`);
  else if (!s.sameBytes) notes.push(`the server's board (seq ${s.seq}) saves to other bytes than this copy (KiCad's save is not a fixed point for this board), with the same footprints, tracks and vias${out ? ": after.kicad_pcb, local.kicad_pcb" : ""}`);
}

result.problems = problems;
result.notes = notes;
if (out) writeFileSync(join(out, "result.json"), JSON.stringify(result, null, 1));
for (const n of notes) console.log(`  note: ${n}`);
for (const p of problems) console.log(`  PROBLEM: ${p}`);
console.log(JSON.stringify({ ok: !problems.length, dryRun, project: id, boardSeqBefore: welcome.seq, boardSeq: board.serverSeq, added: added.length, problems: problems.length }));
process.exit(problems.length ? 1 : 0);
