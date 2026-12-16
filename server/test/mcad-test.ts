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
//  5. the review panel's side (docs/design/mcad-panel.md): link codes (an add-in's calls need its code, a file peer's
//     don't); two waiting proposals merged, the older change of a footprint both move superseded; each change's
//     numbers, items and box; the ME's note; a change of a footprint the board moved since skipped; the preview (a
//     History plan of the checked change); answers naming the wrong proposals or a superseded change refused; the
//     answer: one group, both proposals answered (superseded, skipped), every page told
//  6. live sync: a listening peer hears board changes (at most once a second), its answers, and being unlinked
//     (also over HTTP, as server-sent events); a proposal changing only what the peer made goes in at once (on by
//     default, per peer), one that also changes anything else waits for review; a change the peer refused isn't
//     offered again until the board changes it again or the peer asks again; an unlinked peer's code gets 410
//  7. a restart: the peer, its messages, and its identifiers are still there
//
//   node server/test/mcad-test.ts --core <dir> [--fonts <dir>] --board <file.kicad_pcb> --out <dir>
// --board: a board with unlocked footprints and at least one net (scripts/mcad-test.sh uses a KiCad demo).
// Writes <out>/results.json and the messages; exits 1 if any check fails.

import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import type { ApplyOp, CapturedOp, McadNotice } from "../../app/src/collab/protocol.ts";
import { loadCore } from "../src/core.ts";
import { openData } from "../src/data.ts";
import { withDoc } from "../src/doc-host.ts";
import { JobRunner } from "../src/jobs.ts";
import { mcadApi, mcadPeerCall } from "../src/mcad/api.ts";
import { diffModels } from "../src/mcad/diff.ts";
import { docHostDocs, McadError, McadExchange, type McadPeerEvent } from "../src/mcad/exchange.ts";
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
/** What every page of the board heard (session.mcadNotice). */
const notices: McadNotice[] = [];

async function openStores() {
  const d = await openData({ dataDir, core, jobs, revision: null, snapshotEvery: 1e9, snapshotIntervalMs: 1e12, checkpointEvery: 2, idleMs: 0, log: (m) => serverLog.push(m) });
  const exchange = new McadExchange(d.db!, d.blobs!, docHostDocs(d.host), jobs.mcad, (_board, n) => notices.push(n));
  d.host.onChange((board, seq) => exchange.boardChanged(board, seq)); // as main.ts wires it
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
  if (movable.length < 4) throw new Error("the board needs four unlocked footprints");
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

  // ---- 5. the review panel's side
  const status = async (fn: () => unknown) => {
    try {
      await fn();
      return 200;
    } catch (e) {
      return e instanceof McadError ? e.status : String(e);
    }
  };
  check("link: an add-in peer got a link code", typeof peer.token === "string" && peer.token.length >= 32 && peer.link === "api");
  check(
    "link code: the add-in's calls need it (none 401, wrong 403, right ok)",
    (await status(() => s.exchange.authorize(board, peer.id, null))) === 401 &&
      (await status(() => s.exchange.authorize(board, peer.id, "nope"))) === 403 &&
      (await status(() => s.exchange.authorize(board, peer.id, peer.token!))) === 200,
  );
  const req = (method: string, code?: string) => ({ method, headers: code ? { authorization: `Bearer ${code}` } : {} }) as IncomingMessage;
  const route = (method: string, rest: string[], code?: string) => mcadPeerCall(s.exchange, req(method, code), board, [peer.id, ...rest]);
  check(
    "link code: routes the add-in's own calls (POSTs always, reading its messages only with its code)",
    route("POST", ["pull"]) && route("POST", ["proposals"]) && !route("POST", ["review", "answer"]) &&
      route("GET", ["messages"], peer.token!) && route("GET", ["messages", "3"], peer.token!) &&
      !route("GET", ["messages"]) && !route("GET", ["messages"], "nope") && !route("GET", ["review"], peer.token!),
  );
  const filePeer = s.exchange.addPeer(board, "CircuitWorks", "idx-3.0", "Alice");
  check("link: a file peer has no code; the page's calls go through", !filePeer.token && filePeer.link === "file" && (await status(() => s.exchange.authorize(board, filePeer.id, null))) === 200);
  const listed = JSON.stringify(s.exchange.peers(board));
  check("peers: no link codes listed", !listed.includes(peer.token!) && !listed.includes("tokenHash"));
  s.exchange.removePeer(board, filePeer.id);

  const [, , pA, pB] = movable;
  const m5 = (await exportNow()).model;
  const write = (edit: (m: McadModel) => void, comment?: string) => {
    const e: McadModel = structuredClone(m5);
    edit(e);
    const ctx = { board: { id: board, name: meta.name }, by: "Sam", at: Date.now(), created: meta.createdAt, ids: new Map(s.db!.mcadIds(peer.id)), ...(comment ? { comment } : {}) };
    return f.writeProposal(diffModels(m5, e), ctx).text;
  };
  const moveIn = (m: McadModel, kiid: string, dx: number) => {
    m.components.find((x) => x.kiid === kiid)!.x += dx;
  };
  notices.length = 0;
  const p1 = await s.exchange.propose(
    board,
    peer.id,
    write((m) => {
      moveIn(m, pA.kiid, 1 * MM);
      moveIn(m, pB.kiid, 1 * MM);
    }, "Shifted parts to clear the boss"),
  );
  await new Promise((r) => setTimeout(r, 5)); // another ModifiedDateTime: another proposal id
  const p2 = await s.exchange.propose(board, peer.id, write((m) => moveIn(m, pA.kiid, 2 * MM)));
  check("notices: each proposal told the board's pages", notices.filter((n) => n.event === "proposal").length === 2, notices);
  const r1 = await s.exchange.review(board, peer.id);
  const a2 = r1.changes.find((c) => c.n === p2.n && c.kiids?.includes(pA.kiid));
  const b1 = r1.changes.find((c) => c.n === p1.n && c.kiids?.includes(pB.kiid));
  check(
    "review: two proposals merged; the older move of the part both move is superseded",
    r1.proposals.length === 2 && r1.changes.length === 2 && !!a2 && !!b1 && r1.superseded.length === 1 && r1.superseded[0].n === p1.n && r1.peer.waiting === 2,
    { changes: r1.changes.map((c) => [c.key, c.what]), superseded: r1.superseded },
  );
  check("review: the change's numbers, items and box", a2?.delta?.dx === 2 * MM && !a2.delta.dy && a2.change === "changed" && !!a2.bbox && a2.bbox[2] > 0 && b1?.delta?.dx === 1 * MM, { a2, b1 });
  check("review: the ME's note", r1.proposals.find((x) => x.n === p1.n)?.comment === "Shifted parts to clear the boss" && !r1.proposals.find((x) => x.n === p2.n)?.comment, r1.proposals);
  check("review: both apply now", r1.changes.every((c) => c.ok), r1.changes.map((c) => [c.key, c.ok, c.why]));

  // The board moves B meanwhile: its change is skipped
  await withDoc(s.host, board, async (doc) => {
    const snap = doc.boardSnapshot();
    const plan = await jobs.mcad.apply(snap, [{ id: "m", op: "place", kiid: pB.kiid, y: pB.y + 1 * MM }]);
    return doc.applyMcad(snap.seq, plan.ops.map(applyOpOf), "Bob", { doc: "test", seq: 0, what: "Move" });
  });
  const r2 = await s.exchange.review(board, peer.id);
  const b1now = r2.changes.find((c) => c.key === b1?.key);
  check("review: a change of a part the board moved since is skipped", b1now?.ok === false && b1now.why === "changed on the board since" && r2.changes.find((c) => c.key === a2?.key)?.ok === true, r2.changes);

  const ns = [p1.n, p2.n];
  const plan = await s.exchange.plan(board, peer.id, [a2!.key], ns);
  const seq5 = (await exportNow()).seq;
  check(
    "preview: a History plan of the checked change",
    plan.mode === "mcad" && plan.seq === seq5 && plan.ops.length > 0 && plan.diff.some((d) => d.kiid === pA.kiid && d.change === "changed") && plan.source?.what === "MCAD changes (SolidWorks)",
    { mode: plan.mode, ops: plan.ops.length, diff: plan.diff.map((d) => [d.change, d.label]), source: plan.source },
  );
  const planBoard = await withDoc(s.host, board, (doc) => doc.planBoard(plan.id));
  check("preview: its result board is kept for the page", !!planBoard?.length);
  check("answer: naming other proposals than those waiting is refused (409)", (await status(() => s.exchange.answerReview(board, peer.id, [a2!.key], [p2.n], "Alice"))) === 409);
  check("answer: a superseded change can't be accepted (400)", (await status(() => s.exchange.answerReview(board, peer.id, [r1.superseded[0].key], ns, "Alice"))) === 400);

  notices.length = 0;
  const done = await s.exchange.answerReview(board, peer.id, [a2!.key, b1!.key], ns, "Alice", randomUUID());
  check("answer: the change that applies goes in as one group", done.seq === seq5 + 1 && done.accepted === 1 && done.rejected === 2, done);
  const entry = await withDoc(s.host, board, (doc) => doc.history(undefined, 1).versions[0]);
  check("answer: Alice's group, named MCAD changes (SolidWorks)", entry?.author === "Alice" && /^MCAD changes \(SolidWorks\)/.test(entry.summary), entry);
  const after5 = (await exportNow()).model;
  check("answer: the part is where the newest proposal put it", after5.components.find((x) => x.kiid === pA.kiid)!.x === m5.components.find((x) => x.kiid === pA.kiid)!.x + 2 * MM);
  const msgs = s.exchange.messages(board, peer.id);
  const answers = msgs.filter((m) => m.direction === "out" && m.kind === "response" && ns.includes(m.answers ?? -1));
  check("answer: both proposals answered", answers.length === 2 && msgs.filter((m) => ns.includes(m.n)).every((m) => m.status === "answered") && s.exchange.peerInfo(board, peer.id).waiting === 0);
  const back1 = f.readAnswer((await s.exchange.messageText(board, peer.id, answers.find((m) => m.answers === p1.n)!.n)).text);
  check(
    "answer: the older proposal's changes answered no, saying why (superseded, skipped)",
    [...back1.accepted.values()].every((v) => !v) &&
      back1.comments?.get(`component:${pA.kiid}`) === "superseded by a newer change" &&
      back1.comments?.get(`component:${pB.kiid}`) === "changed on the board since",
    { accepted: Object.fromEntries(back1.accepted), comments: Object.fromEntries(back1.comments ?? []) },
  );
  check("notices: the answer told the board's pages who and how many", notices.some((n) => n.event === "answered" && n.by === "Alice" && n.accepted === 1 && n.rejected === 2), notices);

  // ---- 6. live sync (plans/mcad-sync.md step 6): events, and what the peer made goes in at once
  const heard: McadPeerEvent[] = [];
  const stopListening = s.exchange.listen(board, peer.id, (e) => heard.push(e));
  const hello = await s.exchange.hello(board, peer.id);
  check("live: hello has the board's seq, the peer's model and its waiting proposals", hello.seq === (await exportNow()).seq && hello.model === s.exchange.peerInfo(board, peer.id).syncedSeq && hello.waiting === 0, hello);
  check("live: routes the add-in's event stream only with its code", route("GET", ["events"], peer.token!) && !route("GET", ["events"]) && !route("GET", ["events"], "nope"));
  // Three quick board edits: the first heard at once, the rest as one, a second later, with the last seq
  const moveB = (dy: number) =>
    withDoc(s.host, board, async (doc) => {
      const snap = doc.boardSnapshot();
      const now = (await jobs.mcad.export(snap)).components.find((x) => x.kiid === pB.kiid)!;
      const p = await jobs.mcad.apply(snap, [{ id: "m", op: "place", kiid: pB.kiid, y: now.y + dy }]);
      return doc.applyMcad(snap.seq, p.ops.map(applyOpOf), "Bob", { doc: "test", seq: 0, what: "Move" });
    });
  for (let i = 0; i < 3; i++) await moveB(MM);
  const boardNow = (await exportNow()).seq;
  const soon = heard.filter((e) => e.event === "board").length;
  await new Promise((r) => setTimeout(r, 1300));
  const boards = heard.filter((e) => e.event === "board");
  check("live: board changes are heard at most once a second, the last with the board's seq", soon === 1 && boards.length === 2 && boards[1].event === "board" && boards[1].seq === boardNow, { soon, boards, boardNow });

  // The peer's own copper area (made in step 3): a change of only it goes in at once
  const m6 = (await exportNow()).model;
  const writeOn = (base: McadModel, edit: (m: McadModel) => void) => {
    const e: McadModel = structuredClone(base);
    edit(e);
    return f.writeProposal(diffModels(base, e), { board: { id: board, name: meta.name }, by: "Sam", at: Date.now(), created: meta.createdAt, ids: new Map(s.db!.mcadIds(peer.id)) }).text;
  };
  const shift = (m: McadModel, kiid: string, dx: number) => {
    const a = m.copper.find((x) => x.kiid === kiid) as ShapeCopper;
    a.region = a.region.map((r) => ({ outer: r.outer.map((v) => [v[0] + dx, ...v.slice(1)] as typeof v), holes: r.holes }));
  };
  heard.length = 0;
  const seq6 = (await exportNow()).seq;
  const auto1 = await s.exchange.propose(board, peer.id, writeOn(m6, (m) => shift(m, newArea[0].kiid, MM)));
  check("auto-apply: a change of the peer's own copper area goes in at once", auto1.applied?.accepted === 1 && auto1.applied.rejected === 0 && auto1.applied.seq === seq6 + 1 && s.exchange.peerInfo(board, peer.id).waiting === 0, auto1);
  const entry6 = await withDoc(s.host, board, (doc) => doc.history(undefined, 1).versions[0]);
  check("auto-apply: the group is the peer's, named MCAD changes", entry6?.author === "SolidWorks" && /^MCAD changes \(SolidWorks\)/.test(entry6.summary), entry6);
  check("live: the peer hears its proposal answered", heard.some((e) => e.event === "answer" && e.n === auto1.n && e.accepted === 1 && e.rejected === 0), heard);
  const area6 = (await exportNow()).model.copper.find((x) => x.kiid === newArea[0].kiid) as ShapeCopper | undefined;
  const was = m6.copper.find((x) => x.kiid === newArea[0].kiid) as ShapeCopper;
  check("auto-apply: the area moved", !!area6 && Math.abs(area6.region[0].outer[0][0] - was.region[0].outer[0][0] - MM) <= 1, { now: area6?.region[0].outer[0], was: was.region[0].outer[0] });

  // A new area of the peer's goes in at once too, and is the peer's from then on
  const m7 = (await exportNow()).model;
  const another: ShapeCopper = { ...area, kiid: randomUUID(), region: square(11 * MM) };
  const auto2 = await s.exchange.propose(board, peer.id, writeOn(m7, (m) => m.copper.push(another)));
  const made7 = (await exportNow()).model.copper.filter((x) => x.class === "PCB_SHAPE" && x.net === net && !m7.copper.some((p) => p.kiid === x.kiid));
  check("auto-apply: a new copper area goes in at once", auto2.applied?.accepted === 1 && made7.length === 1, { applied: auto2.applied, made: made7.map((x) => x.kiid) });

  // Anything else in the same proposal: it all waits for review
  const m8 = (await exportNow()).model;
  const mixed = await s.exchange.propose(board, peer.id, writeOn(m8, (m) => {
    shift(m, newArea[0].kiid, MM);
    moveIn(m, pA.kiid, 1 * MM);
  }));
  check("auto-apply: a proposal that also moves a part waits for review whole", !mixed.applied && s.exchange.peerInfo(board, peer.id).waiting === 1, mixed);
  await s.exchange.answerReview(board, peer.id, [], [mixed.n], "Alice");

  // Switched off: the peer's own things wait too
  check("auto-apply: on by default, and switched off per peer", s.exchange.peerInfo(board, peer.id).autoApply === true && s.exchange.setPeer(board, peer.id, { autoApply: false }).autoApply === false);
  const m9 = (await exportNow()).model;
  const off = await s.exchange.propose(board, peer.id, writeOn(m9, (m) => shift(m, newArea[0].kiid, MM)));
  check("auto-apply: off, the peer's own area's change waits for review", !off.applied && s.exchange.peerInfo(board, peer.id).waiting === 1, off);
  await s.exchange.answerReview(board, peer.id, [], [off.n], "Alice");
  s.exchange.setPeer(board, peer.id, { autoApply: true });
  stopListening();

  // A change the peer refused (a part held by mates) isn't offered again until the board changes it again, or the
  // peer asks again (its Pull button)
  const answerPull = async (p: { text: string } | null, yes: boolean) => {
    if (!p) return null;
    const read = f.readProposal(p.text, byExternal(), (await exportNow()).model);
    const all = [...read.changes.map((c) => c.change.id), ...read.refused.map((r) => r.id)];
    const text = f.writeAnswer({ proposal: read.id, accepted: new Map(all.map((id) => [id, yes])) }, read, { board: { id: board, name: meta.name }, by: "SolidWorks", at: Date.now(), created: meta.createdAt, ids: new Map() });
    return s.exchange.peerAnswer(board, peer.id, text);
  };
  const objectsIn = async (p: { text: string } | null) => {
    if (!p) return [];
    const read = f.readProposal(p.text, byExternal(), (await exportNow()).model);
    return [...read.changes.map((c) => c.object), ...read.refused.map((r) => r.what)];
  };
  const synced = await s.exchange.pull(board, peer.id, "Alice");
  const syncedObjects = await objectsIn(synced);
  const took = await answerPull(synced, true);
  await moveB(MM);
  const offered = await s.exchange.pull(board, peer.id, "Alice");
  const offeredObjects = await objectsIn(offered);
  const no = await answerPull(offered, false);
  check("refused: the peer says no to the part's move", !!offered && offeredObjects.includes(`component:${pB.kiid}`) && no?.accepted === 0 && no.rejected === offered.changes, { offered: offeredObjects, no });
  check("refused: the next pull leaves it out", (await s.exchange.pull(board, peer.id, "Alice")) === null);
  // Asked again: every change it refused so far comes back, the part's move among them
  const again = await s.exchange.pull(board, peer.id, "Alice", true);
  const againObjects = await objectsIn(again);
  check("refused: asked again, it is offered again", offeredObjects.every((o) => againObjects.includes(o)), { again: againObjects, offered: offeredObjects, synced: syncedObjects, took });
  await answerPull(again, false);
  await moveB(MM);
  const moved2 = await s.exchange.pull(board, peer.id, "Alice");
  const moved2Objects = await objectsIn(moved2);
  check("refused: the board moving the part again offers it again", moved2Objects.includes(`component:${pB.kiid}`), { now: moved2Objects, offered: offeredObjects });
  await answerPull(moved2, true);
  const left = await s.exchange.pull(board, peer.id, "Alice", true);
  check("refused: taken, nothing left to offer (even asked again)", left === null, await objectsIn(left));

  // The event stream over HTTP: hello first, then a board change, then unlinked ends it
  const live = s.exchange.addPeer(board, "SolidWorks (live)", FORMAT, "Alice");
  const json = (res: ServerResponse, code: number, body: unknown) => res.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  const http = createServer((rq, rs) => void mcadApi(s.exchange, json, rq, rs, board, new URL(rq.url!, "http://x").pathname.split("/").filter(Boolean), new URLSearchParams(), null));
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  const port = (http.address() as AddressInfo).port;
  const stream = await fetch(`http://127.0.0.1:${port}/${live.id}/events`, { headers: { authorization: `Bearer ${live.token}` } });
  const reader = stream.body!.getReader();
  let text = "";
  const until = async (re: RegExp) => {
    const end = Date.now() + 5000;
    while (!re.test(text) && Date.now() < end) {
      const r = await Promise.race([reader.read(), new Promise<null>((ok) => setTimeout(() => ok(null), end - Date.now()))]);
      if (!r || r.done) break;
      text += new TextDecoder().decode(r.value);
    }
    return re.test(text);
  };
  check("events: a text/event-stream that starts with hello", stream.status === 200 && /^text\/event-stream/.test(stream.headers.get("content-type") ?? "") && (await until(/^event: hello\ndata: \{"seq":\d+,"model":null,"waiting":0\}\n\n/)), text);
  await new Promise((r) => setTimeout(r, 1100)); // past the last board event's second
  await moveB(MM);
  check("events: a board change arrives", await until(/event: board\ndata: \{"seq":\d+\}\n\n/), text);
  s.exchange.removePeer(board, live.id);
  check("events: unlinked, and the stream ends", (await until(/event: unlinked\ndata: \{\}\n\n/)) && (await reader.read()).done, text);
  // Its link code afterwards: 410, not the board's access (which would be 401 on a private board)
  const goneAt = (method: string, what: string, code: string) => mcadPeerCall(s.exchange, req(method, code), board, [live.id, what]);
  check("unlinked: its code's calls are still the peer's (not an API key's)", goneAt("GET", "events", live.token!) && goneAt("POST", "pull", live.token!) && !goneAt("GET", "events", "scp_key"));
  const gone = await fetch(`http://127.0.0.1:${port}/${live.id}/events`, { headers: { authorization: `Bearer ${live.token}` } });
  const gonePull = await fetch(`http://127.0.0.1:${port}/${live.id}/pull`, { method: "POST", headers: { authorization: `Bearer ${live.token}` } });
  check("unlinked: its code gets 410 Gone", gone.status === 410 && gonePull.status === 410 && /link the board again/.test(((await gone.json()) as { error: string }).error), [gone.status, gonePull.status]);
  http.close();

  // ---- 7. a restart
  const messages = s.exchange.messages(board, peer.id).length;
  const idCount = s.db!.mcadIds(peer.id).size;
  s.close();
  s = await openStores();
  check("restart: the peer is still there", s.exchange.peers(board).some((p) => p.id === peer.id));
  check("restart: its messages and identifiers too", s.exchange.messages(board, peer.id).length === messages && s.db!.mcadIds(peer.id).size === idCount, { messages, ids: idCount });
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
