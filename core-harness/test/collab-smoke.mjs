// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of the collaboration API (core-harness/src/collab.cpp) under Node, no server and
// no browser: one core instance holds three copies of a board, "server", "a" and "b". Edits made
// on a and b go through the server copy exactly as the real server applies them, the canonical
// result is applied on the other copy, and at the end all three saved boards must be identical.
// Also prints the protobuf round-trip fidelity report for each board given.
//
//   [OUT=report.json] node collab-smoke.mjs <kicad-web-core.mjs> <board.kicad_pcb> [more boards for fidelity only]

import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const [modulePath, boardPath, ...moreBoards] = process.argv.slice(2);
const { default: create } = await import(pathToFileURL(modulePath).href);
const core = await create();
const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
  core.FS.writeFile(`${dir}/kicad_advanced`, `MaximumThreads=8\n`);
  core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}
core.init("{}");

const load = (path) => {
  const pro = path.replace(/\.kicad_pcb$/, ".kicad_pro");
  return core.loadBoard(readFileSync(path), existsSync(pro) ? readFileSync(pro) : null);
};
const sha = (u8) => createHash("sha256").update(u8).digest("hex").slice(0, 16);
const J = JSON.parse;
const out = { board: boardPath.split("/").pop(), checks: [], fidelity: {} };
// Item states are long base64 strings: keep them out of the report
const strip = (v) => JSON.parse(JSON.stringify(v ?? {}, (k, x) => (typeof x === "string" && x.length > 120 ? `<${x.length} chars>` : x)));
const check = (name, ok, extra) => {
  out.checks.push({ name, ...(ok ? {} : strip(extra)), ok: !!ok });
  if (!ok) console.error(`FAIL ${name}`, JSON.stringify(strip(extra)));
};
const time = (fn) => {
  const t = performance.now();
  const r = fn();
  return [r, performance.now() - t];
};

const S = load(boardPath), A = load(boardPath), B = load(boardPath);
const step = (s) => console.error(`step: ${s}`);
out.fidelity[out.board] = J(core.fidelityReport(S, 8));

let seq = 0;
/** What the server does with a client group: translate, apply with capture, broadcast. */
function serverApply(ops, { concurrent = false } = {}) {
  const sops = ops.map((op) => {
    if (op.kind === "remove") return { kind: "remove", kiid: op.kiid };
    if (op.kind === "add") return { kind: "add", kiid: op.kiid, state: op.after };
    if (concurrent && op.complete) return { kind: "props", kiid: op.kiid, state: op.after, props: op.props };
    return { kind: "modify", kiid: op.kiid, state: op.after };
  });
  const [r, ms] = time(() => J(core.collabApply(S, JSON.stringify(sops), true)));
  if (!r.ok) return { ok: false, error: r.error };
  seq++;
  return { ok: true, seq, ms, ops: r.ops.map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after })) };
}
function clientApply(h, canonical) {
  const [r, ms] = time(() => J(core.collabApply(h, JSON.stringify(canonical), false)));
  return { ...r, ms };
}
const saves = () => [S, A, B].map((h) => sha(core.collabSave(h)));
const converged = () => new Set(saves()).size === 1;

// Pick a footprint and a track from the board via the save + item info (stateOf needs a kiid):
// the fidelity report lists none, so find them from the s-expression of the saved file.
const text = new TextDecoder().decode(core.saveBoard(S));
const fpUuids = [...text.matchAll(/\n\t\(footprint "[^"]*"\n(?:\t\t\(.*\n)*?\t\t\(uuid "([0-9a-f-]+)"\)/g)].map((m) => m[1]);
const trackUuids = [...text.matchAll(/\n\t\(segment\n(?:\t\t\(.*\n)*?\t\t\(uuid "([0-9a-f-]+)"\)/g)].map((m) => m[1]);
check("found footprints and tracks", fpUuids.length > 2 && trackUuids.length > 2, { fps: fpUuids.length, tracks: trackUuids.length });
{
  // One item's state is the same bytes in every load of the board, so states can be compared between copies
  const kiids = J(core.listItems(S, "", 0)).map((i) => i.kiid).filter((k) => k && core.collabStateOf(S, k) !== "null");
  const other = kiids.filter((k) => core.collabStateOf(S, k) !== core.collabStateOf(A, k));
  check("every item's state is the same in two loads", kiids.length > 2 && !other.length, { items: kiids.length, differ: other.length, first: other[0] });
}
const [F1, F2] = fpUuids;
const [T1] = trackUuids;

// 1. A drags F1 by (1 mm, 2 mm)
let r = J(core.editDragBegin(A, JSON.stringify([F1])));
check("drag begin", r.ok, r);
core.editDragMove(A, 500000, 500000);
core.editDragMove(A, 1000000, 2000000);
let [ops, dragMs] = time(() => J(core.editDragEnd(A)));
check("drag end ops", ops.ok && ops.ops.length === 1 && ops.ops[0].kind === "modify", { ops: ops.ops?.map((o) => [o.kind, o.props, o.complete]) });
out.moveProps = ops.ops[0].props;
out.moveComplete = ops.ops[0].complete;
let s = serverApply(ops.ops);
check("server accepts move", s.ok, s);
// The echo of A's own op: does the server's state equal A's local state byte for byte?
const aState = J(core.collabStateOf(A, F1)).state;
out.echoEqualsLocal = aState === s.ops[0].state;
let b = clientApply(B, s.ops);
check("B applies move", b.ok, b);
if (!out.echoEqualsLocal) clientApply(A, s.ops);
check("converged after move", converged(), { saves: saves() });
out.timings = { dragEndMs: dragMs, serverApplyMs: s.ms, peerApplyMs: b.ms };

// 2. A deletes T1
ops = J(core.editDelete(A, JSON.stringify([T1])));
check("delete ops", ops.ok && ops.ops[0].kind === "remove" && ops.ops[0].before, ops);
s = serverApply(ops.ops);
b = clientApply(B, s.ops);
check("B applies delete", b.ok && core.collabStateOf(B, T1) === "null", b);
check("converged after delete", converged());

// 3. A edits F2's reference and value
ops = J(core.editSetProps(A, F2, JSON.stringify({ Reference: "U999", Value: "edited" })));
check("set props ops", ops.ok && ops.ops[0].kind === "modify", { props: ops.ops?.[0]?.props, complete: ops.ops?.[0]?.complete });
out.setProps = { props: ops.ops[0].props, complete: ops.ops[0].complete };
s = serverApply(ops.ops);
b = clientApply(B, s.ops);
check("B sees new reference", J(core.itemInfo(B, F2)).reference === "U999");
check("converged after set props", converged());

// 4. Concurrent: A moves F2 while B renames F2, both based on the same seq -> per-property merge
const aMove = (J(core.editDragBegin(A, JSON.stringify([F2]))), core.editDragMove(A, 3000000, 0), J(core.editDragEnd(A)));
const bRename = J(core.editSetProps(B, F2, JSON.stringify({ Reference: "U777" })));
const s1 = serverApply(aMove.ops); // first in
const s2 = serverApply(bRename.ops, { concurrent: true });
check("concurrent ops accepted", s1.ok && s2.ok, { s1: s1.error, s2: s2.error });
// A: own echo s1 (state may equal), then s2. B: s1 then own echo s2 (rebase: server state then its pending op)
clientApply(A, s1.ops); clientApply(A, s2.ops);
clientApply(B, s1.ops); clientApply(B, s2.ops);
const merged = J(core.itemInfo(S, F2));
check("merge keeps both", merged.reference === "U777" && Math.abs(merged.x - J(core.itemInfo(A, F2)).x) < 1, merged);
check("converged after concurrent merge", converged(), { saves: saves() });

// 5. One deletes what the other edits: A deletes F1, B moves F1 (based on the old seq)
const aDel = J(core.editDelete(A, JSON.stringify([F1])));
const bMove = (J(core.editDragBegin(B, JSON.stringify([F1]))), core.editDragMove(B, 0, 1000000), J(core.editDragEnd(B)));
const s3 = serverApply(aDel.ops);
const s4 = serverApply(bMove.ops, { concurrent: true });
check("edit of deleted item rejected", s3.ok && !s4.ok, { s4 });
// A already applied its delete; B applies the delete (server op) and its rejected move vanishes with it
clientApply(B, s3.ops);
check("converged after delete/edit conflict", converged());

// 6. Undo of A's delete (re-add from the before-state)
const undo = J(core.collabApply(A, JSON.stringify([{ kind: "add", kiid: F1, state: aDel.ops[0].before }]), true));
check("undo delete local", undo.ok, undo);
s = serverApply(undo.ops);
clientApply(B, s.ops);
check("converged after undo", converged(), { saves: saves() });

// 7. Undo after the other user modified the same item: A moved F2 (aMove); B then renamed it;
//    A's undo reverts only the props A touched (position), keeping B's name.
const before = aMove.ops[0];
const undo2 = J(core.collabApply(A, JSON.stringify([{ kind: before.complete ? "props" : "modify", kiid: F2, state: before.before, props: before.props }]), true));
s = serverApply(undo2.ops);
clientApply(B, s.ops);
const afterUndo = J(core.itemInfo(S, F2));
check("undo keeps other's rename", afterUndo.reference === "U777", afterUndo);
check("converged after undo of merged item", converged());

out.ok = out.checks.every((c) => c.ok);
out.finalSave = saves()[0];
for (const extra of moreBoards) {
  try {
    const h = load(extra);
    out.fidelity[extra.split("/").pop()] = J(core.fidelityReport(h, 4));
    core.freeBoard(h);
  } catch (e) {
    out.fidelity[extra.split("/").pop()] = { error: String(e) };
  }
}
// process.exit() can cut a piped stdout short: write the report to a file when asked
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(out, null, 1));
else console.log(JSON.stringify(out, null, 1));
process.exit(out.ok ? 0 : 1);
