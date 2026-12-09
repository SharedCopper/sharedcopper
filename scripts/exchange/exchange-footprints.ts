// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Change footprints on a live SharedCopper board, as pcbnew's Edit > Change Footprints does, through
// the normal collaboration path: this joins the board like a browser (the app's CollabSession and
// core Worker code, hosted in Node by node-core.ts), runs KiCad's exchange code in its core
// (sharedcopper.edit.v1.ExchangeFootprints: one commit, so one op group, one undo step), sends it, waits
// for the server's echo, then checks the result and prints the new seq.
//
//   node scripts/exchange/exchange-footprints.ts --board https://host/<org>/<repo>[/-/board[/<project path>]] --core <dir> \
//     --changes changes.json [--name "..."] [--options '{"resetTextLayers": false}'] \
//     [--expect-seq N] [--dry-run] [--out <dir>]
//
// changes.json: [{"ref": "R1", "libId": "Resistor_SMD:R_0201_0603Metric",
//                 "zoneConnection"?: "inherited" | "solid" | ...   (checked after, if given)}]
// --core: a directory with kicad-web-core.mjs/.wasm (a build with ExchangeFootprints).
// SHAREDCOPPER_TOKEN: a token of the account to act as (an API key: an editor of the board's org).
// --options: overrides of the dialog's update/reset options (default: pcbnew's Change Footprints
//   defaults). --expect-seq: refuse unless the board is at that seq. --dry-run: exchange in the local
//   copy only, check, send nothing. --out: before/after boards (and the board's project, as the
//   server sent it), the full result as JSON.
// Checks: every footprint keeps its position, rotation, side, lock, reference and value, and each
// copper pad its net (by pad number); the library id is the requested one; the server accepted the
// group; the server's board equals this copy byte for byte, and so does a fresh download.
// Exit status 0 only if everything holds.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CollabSession } from "../../app/src/collab/session.ts";
import { documentAt } from "../../app/src/repo-urls.ts";
import type { FootprintDetails, FootprintExchanged, FootprintExchangeOptions } from "../../app/src/protocol.ts";
import { coreModuleUrl, nodeCoreClient } from "./node-core.ts";

interface Change {
  ref: string;
  libId: string;
  zoneConnection?: FootprintDetails["zoneConnection"];
}

const { values } = parseArgs({
  options: {
    board: { type: "string" },
    core: { type: "string" },
    changes: { type: "string" },
    name: { type: "string", default: "SharedCopper footprint exchange" },
    color: { type: "string", default: "#7a5af8" },
    options: { type: "string" },
    "expect-seq": { type: "string" },
    "dry-run": { type: "boolean", default: false },
    out: { type: "string" },
    threads: { type: "string", default: "8" },
  },
});

function fail(msg: string): never {
  console.error(`error: ${msg}`);
  process.exit(2);
}

if (!values.board || !values.core || !values.changes) fail("--board, --core and --changes are required");
const boardUrl = new URL(values.board);
const origin = boardUrl.origin;
// SHAREDCOPPER_TOKEN: the account it acts as (a server with accounts refuses the signed out)
const token = process.env.SHAREDCOPPER_TOKEN;
const authHeaders: Record<string, string> | undefined = token ? { authorization: `Bearer ${token}` } : undefined;
// A board's page: a board alone, a project's board alone (/-/board), or /?doc=<id>
const target = await documentAt(boardUrl, async <T>(path: string) => {
  const res = await fetch(new URL(path, origin), { headers: authHeaders });
  if (!res.ok) fail(`GET ${path}: HTTP ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}).catch((e: Error) => fail(e.message));
if (target.kind !== "board") fail(`not a board's page (a project's board alone is at /<org>/<repo>/-/board[/<project path>]): ${values.board}`);
const doc = target.id;
const changes = JSON.parse(readFileSync(values.changes, "utf8")) as Change[];
if (!Array.isArray(changes) || !changes.length || changes.some((c) => !c.ref || !c.libId)) fail("--changes must be a list of {ref, libId}");
const options = values.options ? (JSON.parse(values.options) as Partial<FootprintExchangeOptions>) : undefined;
const out = values.out;
if (out) mkdirSync(out, { recursive: true });
const t0 = performance.now();
const log = (text: string) => console.log(`[${((performance.now() - t0) / 1000).toFixed(1)}s] ${text}`);
const fromB64 = (s: string) => Uint8Array.from(Buffer.from(s, "base64"));

// ---- join the board, as the editor page does (app/src/collab/ui.ts)
const client = await nodeCoreClient();
const init = await client.request("sharedcopper.core.v1.Init", {
  coreUrl: coreModuleUrl(values.core),
  fontsUrl: new URL("/fonts/", origin).href,
  threads: Number(values.threads),
});
log(`core ${init.version}, ${init.fonts} fonts`);

const session = new CollabSession(client, { doc, name: values.name, color: values.color, headers: authHeaders });
const welcome = await session.connect(`${origin.replace(/^http/, "ws")}/collab`);
log(`joined ${welcome.name} (${doc}) at seq ${welcome.seq} as "${values.name}"; ${welcome.peers.length} other(s) connected`);
if (values["expect-seq"] !== undefined && welcome.seq !== Number(values["expect-seq"])) {
  fail(`the board is at seq ${welcome.seq}, not ${values["expect-seq"]}; nothing changed`);
}
const before = fromB64(welcome.board);
if (out) writeFileSync(join(out, "before.kicad_pcb"), before);
if (out && welcome.pro) writeFileSync(join(out, "before.kicad_pro"), fromB64(welcome.pro));
await client.request("sharedcopper.board.v1.Open", {
  name: `${welcome.name}.kicad_pcb`,
  pcb: before.slice().buffer,
  pro: welcome.pro ? fromB64(welcome.pro).slice().buffer : undefined,
});

// ---- the libraries the changes use, from the server (as the footprint chooser fetches them)
for (const lib of new Set(changes.map((c) => c.libId.split(":")[0]))) {
  const r = await client.request("sharedcopper.fplib.v1.Ensure", { url: new URL(`/fplib/libs/${encodeURIComponent(lib)}.json`, origin).href, lib });
  log(`library ${lib}: ${r.count} footprints`);
}

// ---- the exchange: one commit in the core, sent as one op group (unless --dry-run)
const request = { mode: "change" as const, exchanges: changes.map((c) => ({ ref: c.ref, libId: c.libId })), options };
const result = values["dry-run"]
  ? await client.request("sharedcopper.edit.v1.ExchangeFootprints", request)
  : await session.edit(() => client.request("sharedcopper.edit.v1.ExchangeFootprints", request));
if (!result.ok) fail(`the exchange was refused: ${result.error}`);
log(`exchanged ${result.results?.length} footprint(s) in one commit: ${result.ops.length} op(s)`);
log(`options: ${JSON.stringify(result.options)}`);
for (const r of result.results ?? []) console.log(`  [${r.severity}] ${r.message}`);

// ---- checks
const problems: string[] = [];
const notes: string[] = [];
const byRef = new Map((result.results ?? []).map((r) => [r.ref, r]));
for (const c of changes) {
  const r = byRef.get(c.ref);
  if (!r) {
    problems.push(`${c.ref}: not exchanged`);
    continue;
  }
  checkOne(c, r);
}
if (byRef.size !== changes.length) problems.push(`${byRef.size} footprints exchanged for ${changes.length} requested`);

function checkOne(c: Change, r: FootprintExchanged) {
  const a = r.before;
  const b = r.after;
  if (!b) return problems.push(`${c.ref}: no footprint after the exchange`);
  if (b.libId !== c.libId) problems.push(`${c.ref}: library id ${b.libId}, wanted ${c.libId}`);
  if (b.kiid !== a.kiid) problems.push(`${c.ref}: KIID ${a.kiid} -> ${b.kiid}`);
  for (const k of ["x", "y", "orientation", "layer", "locked", "ref", "value", "path"] as const) {
    if (a[k] !== b[k]) problems.push(`${c.ref}: ${k} ${a[k]} -> ${b[k]}`);
  }
  const netOf = (d: FootprintDetails) => new Map(d.pads.filter((p) => p.copper && p.number).map((p) => [p.number, p.net]));
  const na = netOf(a);
  const nb = netOf(b);
  for (const [num, net] of na) {
    if (!nb.has(num)) problems.push(`${c.ref}: pad ${num} (${net}) is gone`);
    else if (nb.get(num) !== net) problems.push(`${c.ref}: pad ${num} net ${net} -> ${nb.get(num)}`);
  }
  for (const [num, net] of nb) if (!na.has(num)) notes.push(`${c.ref}: new pad ${num} (${net || "no net"})`);
  // Pads KiCad matched keep their KIIDs (tracks and the ratsnest refer to them)
  const uuidOf = (d: FootprintDetails) => new Map(d.pads.filter((p) => p.copper && p.number).map((p) => [p.number, p.uuid]));
  const ua = uuidOf(a);
  for (const [num, uuid] of uuidOf(b)) if (ua.has(num) && ua.get(num) !== uuid) problems.push(`${c.ref}: pad ${num} got a new KIID`);
  if (c.zoneConnection && b.zoneConnection !== c.zoneConnection) problems.push(`${c.ref}: zone connection ${b.zoneConnection}, wanted ${c.zoneConnection}`);
  if (a.zoneConnection !== b.zoneConnection) notes.push(`${c.ref}: zone connection ${a.zoneConnection} -> ${b.zoneConnection}`);
  // What pcbnew's options reset: reported, not refused
  const fa = new Map(a.fields.map((f) => [f.name, f]));
  for (const f of b.fields) {
    const o = fa.get(f.name);
    if (!o) {
      notes.push(`${c.ref}: new field ${f.name} = "${f.text}"`);
      continue;
    }
    fa.delete(f.name);
    const d: string[] = [];
    if (o.text !== f.text) d.push(`text "${o.text}" -> "${f.text}"`);
    if (o.layer !== f.layer) d.push(`layer ${o.layer} -> ${f.layer}`);
    if (o.visible !== f.visible) d.push(`${f.visible ? "shown" : "hidden"}`);
    if (o.x !== f.x || o.y !== f.y) d.push(`at (${o.x}, ${o.y}) -> (${f.x}, ${f.y}) nm`);
    if (o.size[0] !== f.size[0] || o.size[1] !== f.size[1]) d.push(`size ${o.size.join("x")} -> ${f.size.join("x")} nm`);
    if (d.length) notes.push(`${c.ref}: field ${f.name}: ${d.join(", ")}`);
  }
  for (const name of fa.keys()) problems.push(`${c.ref}: field ${name} is gone`);
}

let newSeq = welcome.seq;
if (!values["dry-run"]) {
  // The server's echo, then: no rejection, server board == this copy == a fresh download
  if (!(await session.settled(60000))) problems.push("the server did not confirm the group within 60 s");
  if (session.rejected.length) problems.push(`rejected by the server: ${session.rejected.map((r) => r.error).join("; ")}`);
  newSeq = session.serverSeq;
  const server = await session.serverSave();
  const local = new Uint8Array((await client.request("sharedcopper.board.v1.Save", {})).data);
  if (Buffer.compare(Buffer.from(server.data), Buffer.from(local)) !== 0) problems.push(`the server's board (seq ${server.seq}) differs from this copy`);
  const res = await fetch(new URL(`/api/boards/${doc}/download?format=native`, origin), { headers: authHeaders });
  const downloaded = new Uint8Array(await res.arrayBuffer());
  const dlSeq = Number(res.headers.get("x-sharedcopper-seq"));
  if (!res.ok) problems.push(`download: HTTP ${res.status}`);
  else if (dlSeq === server.seq && Buffer.compare(Buffer.from(downloaded), Buffer.from(server.data)) !== 0) problems.push("the download differs from the server's board");
  else if (dlSeq !== server.seq) notes.push(`the download is at seq ${dlSeq} (someone edited since ${server.seq}); not compared`);
  for (const r of result.results ?? []) {
    const { info } = await client.request("sharedcopper.edit.v1.FootprintInfo", { kiid: r.kiid });
    if (JSON.stringify(info) !== JSON.stringify(r.after)) problems.push(`${r.ref}: differs after the server's echo`);
  }
  if (out) {
    writeFileSync(join(out, "after.kicad_pcb"), server.data);
    writeFileSync(join(out, "download.kicad_pcb"), downloaded);
  }
  log(`server confirmed: seq ${welcome.seq} -> ${newSeq}; download at seq ${dlSeq}`);
} else if (out) {
  writeFileSync(join(out, "after.kicad_pcb"), new Uint8Array((await client.request("sharedcopper.board.v1.Save", {})).data));
}
if (out) writeFileSync(join(out, "result.json"), JSON.stringify({ welcomeSeq: welcome.seq, newSeq, problems, notes, result }, null, 1));

for (const n of notes) console.log(`  note: ${n}`);
for (const p of problems) console.log(`  PROBLEM: ${p}`);
console.log(
  JSON.stringify({ ok: !problems.length, dryRun: values["dry-run"], board: doc, seqBefore: welcome.seq, seq: newSeq, exchanged: result.results?.length ?? 0, problems: problems.length }),
);
process.exit(problems.length ? 1 : 0);
