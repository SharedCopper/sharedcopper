// SPDX-License-Identifier: AGPL-3.0-or-later
//
// ECAD-MCAD sync at the store level (plans/mcad-sync.md), under Node with the wasm core on the job worker, as the
// server runs it, with a peer that speaks IDX 4.5 (server/src/mcad/idx.ts):
//
//  1. a peer on a board, its baseline (every object gets an identifier); a pull right after has nothing to send
//  2. an ECAD edit (a footprint moved, as a server group): the pull proposes exactly that component; the peer's
//     answer accepts it and the next pull is empty again
//  3. the peer's proposal (written as an MCAD tool would, against its model): a footprint moved and rotated, a new
//     copper area on a net, and one on a net the board doesn't have. The dry run says which apply; answering
//     "accept all" puts the two that apply into the board as one group by the person who answered, sourced
//     mcad:<peer>; the bad one is answered rejected with the reason; the answer reads back the same
//  4. the next pull sends the board's own version of what was accepted (the peer takes it as the object's state)
//  5. a restart: the peer, its messages, and its identifiers are still there
//
//   node server/test/mcad-test.ts --core <dir> [--fonts <dir>] --board <file.kicad_pcb> --out <dir>
// --board: a board with unlocked footprints and at least one net (scripts/mcad-test.sh uses a KiCad demo).
// Writes <out>/results.json and the messages; exits 1 if any check fails.

import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import type { ApplyOp, CapturedOp } from "../../app/src/collab/protocol.ts";
import { loadCore } from "../src/core.ts";
import { openData } from "../src/data.ts";
import { withDoc } from "../src/doc-host.ts";
import { JobRunner } from "../src/jobs.ts";
import { diffModels } from "../src/mcad/diff.ts";
import { McadExchange } from "../src/mcad/exchange.ts";
import { formatOf } from "../src/mcad/format.ts";
import "../src/mcad/idx.ts";
import type { McadModel, ShapeCopper } from "../src/mcad/model.ts";
import { testRepo } from "./test-org.ts";

const { values: opt } = parseArgs({
  options: { core: { type: "string" }, fonts: { type: "string" }, board: { type: "string" }, out: { type: "string" } },
});
for (const k of ["core", "board", "out"] as const) if (!opt[k]) throw new Error(`--${k} is required`);
const out = opt.out!;
mkdirSync(out, { recursive: true });
if (readdirSync(out).length) throw new Error(`${out} is not empty`);

const coreOptions = { coreDir: opt.core!, fontsDir: opt.fonts, threads: 4 };
const core = await loadCore(coreOptions);
const jobs = new JobRunner(coreOptions);
const results: Record<string, unknown> = { checks: [] as unknown[] };
const checks = results.checks as { name: string; ok: boolean; detail?: unknown }[];
const check = (name: string, ok: boolean, detail?: unknown) => {
  checks.push({ name, ok, ...(detail !== undefined ? { detail } : {}) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail !== undefined ? ` ${JSON.stringify(detail).slice(0, 600)}` : ""}`);
};
const serverLog: string[] = [];
const dataDir = join(out, "data");
const FORMAT = "idx-4.5";
const f = formatOf(FORMAT);
const MM = 1e6;

async function openStores() {
  const d = await openData({ dataDir, core, jobs, revision: null, snapshotEvery: 1e9, snapshotIntervalMs: 1e12, checkpointEvery: 2, idleMs: 0, log: (m) => serverLog.push(m) });
  const exchange = new McadExchange(d.db!, d.blobs!, d.host, jobs.mcad);
  const close = () => {
    d.host.close();
    d.db!.close();
  };
  return { ...d, exchange, close };
}
const applyOpOf = (op: CapturedOp): ApplyOp => (op.kind === "remove" ? { kind: "remove", kiid: op.kiid } : { kind: op.kind, kiid: op.kiid, state: op.after! });
const save = (name: string, text: string) => writeFileSync(join(out, name), text);

let status = 0;
try {
  let s = await openStores();
  const meta = await s.boards!.create({ pcb: new Uint8Array(readFileSync(opt.board!)), pro: null, fileName: basename(opt.board!), uploadedBy: "test", repo: await testRepo(s.db!) });
  const board = meta.id;
  /** Our identifier table, by the peer's names (what the exchange reads a peer's message with). */
  const byExternal = () => new Map([...s.db!.mcadIds(peer.id)].map(([object, id]) => [id.external, object]));
  const exportNow = async () => (await withDoc(s.host, board, async (doc) => ({ model: await jobs.mcad.export(doc.boardSnapshot()), seq: doc.seq })))!;

  // ---- 1. a peer and its baseline
  const peer = s.exchange.addPeer(board, "SolidWorks", FORMAT, "Alice");
  const base = await s.exchange.baseline(board, peer.id, "Alice");
  save("1-baseline.idx", base.text);
  const first = await exportNow();
  const ids = s.db!.mcadIds(peer.id);
  check("baseline: every component has an identifier", first.model.components.every((c) => ids.has(`component:${c.kiid}`)), { components: first.model.components.length, ids: ids.size });
  check("baseline: a pull right after has nothing to send", (await s.exchange.pull(board, peer.id, "Alice")) === null);

  // ---- 2. an ECAD edit, pulled and accepted
  const movable = first.model.components.filter((c) => !c.locked);
  if (movable.length < 2) throw new Error("the board needs two unlocked footprints");
  const [ecadMoved, mcadMoved] = movable;
  const moved = await withDoc(s.host, board, async (doc) => {
    const snap = doc.boardSnapshot();
    const plan = await jobs.mcad.apply(snap, [{ id: "m", op: "place", kiid: ecadMoved.kiid, x: ecadMoved.x + 2 * MM }]);
    return doc.applyMcad(snap.seq, plan.ops.map(applyOpOf), "Bob", { doc: "test", seq: 0, what: "Move" });
  });
  check("ECAD edit: a footprint moved as one group", !!moved?.ok, moved);
  const pull = await s.exchange.pull(board, peer.id, "Alice");
  save("2-pull.idx", pull?.text ?? "");
  // The footprint, and its pads' holes and copper, which move with it
  if (pull) {
    // The peer accepts: its answer, as an MCAD tool writes one
    // Read as SharedCopper would read it from a peer: the footprint is a placement, its holes are read-only
    const read = f.readProposal(pull.text, byExternal(), first.model);
    check(
      "pull: proposes the moved footprint and its pads, nothing else",
      read.changes.length === 1 && read.changes[0].change.op === "place" && read.changes[0].object === `component:${ecadMoved.kiid}` && read.refused.every((r) => /hole:|copper:/.test(r.id)) && pull.changes === 1 + read.refused.length,
      { changes: read.changes.map((c) => c.what), refused: read.refused.map((r) => r.what), offered: pull.changes },
    );
    // The peer takes all of it
    const all = [...read.changes.map((c) => c.change.id), ...read.refused.map((r) => r.id)];
    const peerAnswer = f.writeAnswer({ proposal: read.id, accepted: new Map(all.map((id) => [id, true])) }, read, { board: { id: board, name: meta.name }, by: "SolidWorks", at: Date.now(), created: meta.createdAt, ids: new Map() });
    save("2-peer-answer.idx", peerAnswer);
    const taken = await s.exchange.peerAnswer(board, peer.id, peerAnswer);
    check("the peer's answer: all accepted", taken.accepted === pull.changes && taken.rejected === 0, taken);
    check("pull after the answer: nothing to send", (await s.exchange.pull(board, peer.id, "Alice")) === null);
  }

  // ---- 3. the peer's proposal
  const peerModel = (await exportNow()).model;
  const edited: McadModel = structuredClone(peerModel);
  const c = edited.components.find((x) => x.kiid === mcadMoved.kiid)!;
  c.x += 3 * MM;
  c.y -= 1 * MM;
  c.rot = ((c.rot + 90 + 180) % 360) - 180;
  const net = peerModel.copper.find((x) => x.net)?.net ?? peerModel.holes.find((h) => h.net)?.net;
  if (!net) throw new Error("the board needs a net");
  const outline = peerModel.board.outline[0]?.outer;
  if (!outline) throw new Error("the board needs an outline");
  const [x0, y0] = [Math.min(...outline.map((v) => v[0])), Math.min(...outline.map((v) => v[1]))];
  const square = (dx: number): ShapeCopper["region"] => [{ outer: [[x0 + dx, y0 + MM], [x0 + dx + 4 * MM, y0 + MM], [x0 + dx + 4 * MM, y0 + 5 * MM], [x0 + dx, y0 + 5 * MM]], holes: [] }];
  const area: ShapeCopper = { kiid: randomUUID(), class: "PCB_SHAPE", layer: "F.Cu", net, editable: true, kind: "POLY", region: square(1 * MM) };
  const bad: ShapeCopper = { ...area, kiid: randomUUID(), net: "NO_SUCH_NET", region: square(6 * MM) };
  edited.copper.push(area, bad);
  const peerText = f.writeProposal(diffModels(peerModel, edited), { board: { id: board, name: meta.name }, by: "SolidWorks", at: Date.now(), created: meta.createdAt, ids: new Map(s.db!.mcadIds(peer.id)) }).text;
  save("3-peer-proposal.idx", peerText);
  const proposed = await s.exchange.propose(board, peer.id, peerText);
  const lines = proposed.summary.changes ?? [];
  check("proposal: three changes read, none refused", lines.length === 3 && !proposed.summary.refused?.length, proposed.summary);
  check("dry run: the move and the area apply, the unknown net does not", lines.filter((l) => l.ok).length === 2 && lines.some((l) => !l.ok && /net/i.test(l.error ?? "")), lines);

  const seqBefore = (await exportNow()).seq;
  const answered = await s.exchange.answer(board, peer.id, proposed.n, lines.map((l) => l.id), "Alice");
  save("3-answer.idx", answered.text);
  check("answer: the two that apply are accepted, as one group", answered.accepted.length === 2 && answered.seq === seqBefore + 1, { accepted: answered.accepted, seq: answered.seq, before: seqBefore });
  const group = await withDoc(s.host, board, (doc) => doc.changesSince(seqBefore).versions);
  check("the group is Alice's, sourced from the peer", group?.length === 1 && group[0].author === "Alice", group);
  const after = (await exportNow()).model;
  const c2 = after.components.find((x) => x.kiid === mcadMoved.kiid)!;
  check("the footprint is where the peer put it", Math.abs(c2.x - c.x) <= 1 && Math.abs(c2.y - c.y) <= 1 && Math.abs(((c2.rot - c.rot + 540) % 360) - 180) < 1e-6, { want: [c.x, c.y, c.rot], got: [c2.x, c2.y, c2.rot] });
  const newArea = after.copper.filter((x) => x.class === "PCB_SHAPE" && x.layer === "F.Cu" && x.net === net && !peerModel.copper.some((p) => p.kiid === x.kiid));
  check("the new copper area is on the board, on its net", newArea.length === 1, newArea.map((x) => x.kiid));
  check("no copper on an unknown net", !after.copper.some((x) => x.net === "NO_SUCH_NET"));
  const back = f.readAnswer(answered.text);
  check("the answer reads back: two accepted, one rejected", [...back.accepted.values()].filter(Boolean).length === 2 && [...back.accepted.values()].filter((v) => !v).length === 1, Object.fromEntries(back.accepted));
  const ids3 = s.db!.mcadIds(peer.id);
  check("the new area has the peer's identifier", newArea.length === 1 && ids3.has(`copper:${newArea[0].kiid}@F.Cu`));

  // ---- 4. the board's version of what was accepted goes back to the peer
  const pull4 = await s.exchange.pull(board, peer.id, "Alice");
  save("4-pull.idx", pull4?.text ?? "");
  const read4 = pull4 ? f.readProposal(pull4.text, byExternal(), peerModel) : null;
  const objects4 = new Set(read4?.changes.map((x) => x.object) ?? []);
  check("pull: sends the moved footprint and the new area back", objects4.has(`component:${mcadMoved.kiid}`) && newArea.length === 1 && objects4.has(`copper:${newArea[0].kiid}@F.Cu`), { changes: read4?.changes.map((x) => [x.object, x.what]), refused: read4?.refused });

  // ---- 5. a restart
  const messages = s.exchange.messages(board, peer.id).length;
  s.close();
  s = await openStores();
  check("restart: the peer is still there", s.exchange.peers(board).some((p) => p.id === peer.id));
  check("restart: its messages and identifiers too", s.exchange.messages(board, peer.id).length === messages && s.db!.mcadIds(peer.id).size === ids3.size, { messages, ids: ids3.size });
  s.close();
} catch (e) {
  check("the test ran to the end", false, String((e as Error)?.stack ?? e));
}
if (checks.some((x) => !x.ok)) status = 1;
results.passed = checks.filter((x) => x.ok).length;
results.failed = checks.filter((x) => !x.ok).length;
writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 2));
writeFileSync(join(out, "server.log"), serverLog.join("\n"));
console.log(`RESULT ${results.passed} passed, ${results.failed} failed`);
await jobs.close();
process.exit(status);
