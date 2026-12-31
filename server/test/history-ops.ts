// SPDX-License-Identifier: AGPL-3.0-or-later
//
// B1b history operations at the store level, under Node with the wasm core (no browser): the one
// engine behind restore an area or a selection, revert, replay and compare (DocSession.planHistory),
// checked on a fresh copy of a board, then timed on big histories:
//
//  1. area restore: a footprint moved out of the area comes back, a track deleted in it is recreated,
//     a track pasted into it is deleted, a footprint moved elsewhere stays where it went; applied as one
//     client group; the plan's diff equals what the group changed (compare with the version before it)
//  2. selection restore: only the items asked
//  3. revert with a conflicting later edit: the later edit's item is skipped and reported (who, which
//     version), the other goes back
//  4. replay after a restore: an unselected version between the chosen ones is a conflict; skipped, the
//     rest replays; taken, the item gets its state after the newest chosen version
//  5. DRC after a partial restore: restoring one of two joined tracks leaves it dangling, and the
//     operation's DRC report (app/src/collab/history-report.ts) says so
//  6. timings: compare, area restore, selection restore, revert and replay on --groups-data (a copy of
//     history-bench's 6000-group data dir) and on --vme (KiCad's vme-wren, --vme-groups edits)
//  7. cost-based checkpoints (B1c), on vme-wren's history: every group's cost recorded; checkpoints at
//     most 200 groups apart and closer where the groups between cost CHECKPOINT_REPLAY_MS, each at the
//     first group past it; rebuilds byte-identical to replaying the journal from the base (each
//     checkpoint and its neighbours, every 25th seq); costs surviving a restart and the rule counting
//     across it; open times (from the snapshot, and without one against B1b's checkpoints); a data dir
//     from before B1c (no costs, plain checkpoints every 200) upgraded: a rebuild measures the groups it
//     replays and keeps checkpoints by cost there; disk use
//
//   node server/test/history-ops.ts --core <dir> --fonts <dir> --board <pcb> --out <dir>
//     [--groups-data <history-bench after-data dir>] [--vme <vme-wren.kicad_pcb>] [--vme-groups 300]
// Writes <out>/results.json; exits 1 if any check fails.

import { createHash, randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Box, CapturedOp, ClientMessage, DrcMarker, DrcResult, HistoryPlan, OpSource, Peer, PlanRequest } from "../../app/src/collab/protocol.ts";
import { loadCore, type KiCadCore } from "../src/core.ts";
import type { JobRunner } from "../src/jobs.ts";
import { Routers } from "../src/router/router.ts";
import { FileCheckpointStore } from "../src/journal.ts";
import { openData } from "../src/data.ts";
import { testRepo } from "./test-org.ts";
import type { DocLease } from "../src/doc-host.ts";
import { CHECKPOINT_REPLAY_MS, type DocSession } from "../src/session.ts";

const { values: opt } = parseArgs({
  options: {
    core: { type: "string" },
    fonts: { type: "string" },
    board: { type: "string" },
    out: { type: "string" },
    "groups-data": { type: "string" },
    vme: { type: "string" },
    "vme-groups": { type: "string", default: "300" },
  },
});
for (const k of ["core", "board", "out"] as const) if (!opt[k]) throw new Error(`--${k} is required`);
const out = opt.out!;
mkdirSync(out, { recursive: true });
if (readdirSync(out).length) throw new Error(`${out} is not empty`);

type Core = KiCadCore & {
  listItems(h: number, cls: string, limit: number): string;
  editDragBegin(h: number, kiids: string): string;
  editDragMove(h: number, dx: number, dy: number): void;
  editDragEnd(h: number): string;
  editSetProps(h: number, kiid: string, values: string): string;
  editDelete(h: number, kiids: string): string;
  editCopy(h: number, kiids: string): string;
  editPaste(h: number, text: string, x: number, y: number, mode: string): string;
};
const core = (await loadCore({ coreDir: opt.core!, fontsDir: opt.fonts, threads: 4 })) as Core;
const J = JSON.parse;
const results: Record<string, unknown> = { board: opt.board, checks: [] as unknown[], timings: {} as Record<string, unknown> };
const checks = results.checks as { name: string; ok: boolean; detail?: unknown }[];
const check = (name: string, ok: boolean, detail?: unknown) => {
  checks.push({ name, ok, ...(ok ? {} : { detail }) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(detail)}`}`);
};
const log = (msg: string) => console.log(`[${new Date().toISOString().slice(11, 19)}Z] ${msg}`);
const quiet = () => {};
const jobs = { routers: new Routers() } as JobRunner;
const storeOpts = { core, jobs, revision: null, snapshotEvery: 1e9, snapshotIntervalMs: 1e12, checkpointEvery: 200, idleMs: 0, log: quiet };
/** The server's stores on @a dataDir (data.ts), documents held open until close(). */
async function openStore(dataDir: string, checkpointReplayMs?: number) {
  const d = await openData({ ...storeOpts, checkpointReplayMs, dataDir });
  const leases: DocLease[] = [];
  return {
    create: async (input: { pcb: Uint8Array; pro: Uint8Array | null; fileName: string }) => d.boards!.create({ ...input, repo: await testRepo(d.db!) }),
    session: async (doc: string) => {
      const l = await d.host.acquire(doc);
      if (!l) throw new Error(`no document ${doc}`);
      leases.push(l);
      return l.doc;
    },
    /** Write the snapshot of a document's unsnapshotted edits. */
    flush: (doc: string) => d.host.flush(doc),
    /** Unload every document (a changed one's snapshot first, as the host does) and close. */
    close: () => {
      for (const l of leases.splice(0)) l.release();
      d.host.closeIdle(Date.now(), 0);
      d.host.close();
      d.db!.close();
    },
  };
}
type Store = Awaited<ReturnType<typeof openStore>>;
const mm = 1_000_000;

// ---- Peers: a fake WebSocket each, and their own copy of the board (as a page's core)
interface FakeWs {
  readyState: number;
  OPEN: number;
  last: { t: string; error?: string } | null;
  send(text: string): void;
  close(): void;
}
const fakeWs = (): FakeWs => ({
  readyState: 1,
  OPEN: 1,
  last: null,
  send(text: string) {
    const m = J(text) as { t: string };
    if (m.t === "ops" || m.t === "reject") this.last = m;
  },
  close() {},
});
class Peer_ {
  readonly ws = fakeWs();
  readonly peer: Peer;
  readonly client: unknown;
  readonly s: DocSession;
  constructor(s: DocSession, name: string) {
    this.s = s;
    this.peer = { clientId: randomUUID(), name, color: "#888888" };
    this.client = s.join(this.ws as never, this.peer, { revision: null });
  }
  /** Send one group and require that it is sequenced. */
  send(ops: CapturedOp[], source?: OpSource) {
    const before = this.s.seq;
    const msg: ClientMessage = { t: "ops", gid: randomUUID(), baseSeq: this.s.seq, ops, sentAt: Date.now(), ...(source ? { source } : {}) };
    this.s.handle(this.client as never, msg);
    if (this.s.seq !== before + 1) throw new Error(`group not sequenced at ${before}: ${JSON.stringify(this.ws.last)}`);
    return this.s.seq;
  }
}

/** A page's core copy of the document now; every edit goes through it, then to the server. */
class Page {
  h: number;
  readonly s: DocSession;
  readonly pro: Uint8Array | null;
  constructor(s: DocSession, pro: Uint8Array | null) {
    this.s = s;
    this.pro = pro;
    this.h = core.loadBoardNamed(s.save().data, pro, `${s.name}-page-${randomUUID().slice(0, 6)}`);
  }
  /** Catch up with the server (this page's copy is reloaded). */
  sync() {
    core.freeBoard(this.h);
    this.h = core.loadBoardNamed(this.s.save().data, this.pro, `${this.s.name}-page`);
  }
  ops(r: { ok: boolean; ops?: CapturedOp[]; error?: string }, what: string) {
    if (!r.ok || !r.ops?.length) throw new Error(`${what} made no ops: ${r.error}`);
    return r.ops;
  }
  move(kiids: string[], dx: number, dy: number) {
    J(core.editDragBegin(this.h, JSON.stringify(kiids)));
    core.editDragMove(this.h, dx, dy);
    return this.ops(J(core.editDragEnd(this.h)), `move ${kiids}`);
  }
  setValue(kiid: string, v: string) {
    return this.ops(J(core.editSetProps(this.h, kiid, JSON.stringify({ Value: v }))), "value");
  }
  remove(kiids: string[]) {
    return this.ops(J(core.editDelete(this.h, JSON.stringify(kiids))), "delete");
  }
  paste(kiids: string[], x: number, y: number) {
    const c = J(core.editCopy(this.h, JSON.stringify(kiids))) as { ok: boolean; text: string };
    const r = J(core.editPaste(this.h, c.text, x, y, "")) as { ok: boolean; ops: CapturedOp[]; kiids: string[] };
    return { ops: this.ops(r, "paste"), kiids: r.kiids };
  }
  /** Apply a plan's ops in one commit, as the page does (session.applyHistory). */
  apply(plan: HistoryPlan) {
    return this.ops(J(core.collabApply(this.h, JSON.stringify(plan.ops), true)), "plan");
  }
  free() {
    core.freeBoard(this.h);
  }
}

interface Item {
  kiid: string;
  class: string;
  x: number;
  y: number;
  bbox: Box;
  locked: boolean;
}
const items = (h: number, cls: string) => J(core.listItems(h, cls, 0)) as Item[];
const fp = (s: DocSession, kiid: string) => core.collabFingerprint((s as unknown as { h: number }).h, kiid);
const intersects = (a: Box, b: Box) => a[0] <= b[0] + b[2] && b[0] <= a[0] + a[2] && a[1] <= b[1] + b[3] && b[1] <= a[1] + a[3];
const timedAsync = async <T>(fn: () => Promise<T>): Promise<[T, number]> => {
  const t = performance.now();
  const r = await fn();
  return [r, +(performance.now() - t).toFixed(1)];
};
const timed = <T>(fn: () => T): [T, number] => {
  const t = performance.now();
  const r = fn();
  return [r, +(performance.now() - t).toFixed(1)];
};
/** The plan's diff as sorted "change:kiid" strings. */
const diffSet = (p: HistoryPlan) => p.diff.map((d) => `${d.change}:${d.kiid}`).sort();
/** The fingerprint of every item in @a kiids on a handle loaded from version @a seq's save. */
function fpsAt(s: DocSession, seq: number, kiids: string[], pro: Uint8Array | null) {
  const h = core.loadBoardNamed(s.save(seq).data, pro, `${s.name}-at-${seq}`);
  try {
    return Object.fromEntries(kiids.map((k) => [k, core.collabFingerprint(h, k)]));
  } finally {
    core.freeBoard(h);
  }
}
const nowFps = (s: DocSession, kiids: string[]) => Object.fromEntries(kiids.map((k) => [k, fp(s, k)]));

const pcb = readFileSync(opt.board!);
const proPath = opt.board!.replace(/\.kicad_pcb$/, ".kicad_pro");
const pro = existsSync(proPath) ? readFileSync(proPath) : null;
const dataDir = join(out, "data");
const store = await openStore(dataDir);
const meta = await store.create({ pcb, pro, fileName: opt.board!.replace(/^.*[\\/]/, "") });
const s = await store.session(meta.id);
const alice = new Peer_(s, "Alice");
const bob = new Peer_(s, "Bob");
const page = new Page(s, pro);
/** Each edit: on the page's copy, sent as one group, then the copy caught up (canonical states). */
const edit = (who: Peer_, ops: CapturedOp[], source?: OpSource) => {
  const seq = who.send(ops, source);
  page.sync();
  return seq;
};
const plan = (req: PlanRequest) => s.planHistory(req);

try {
  const fps = items(page.h, "FOOTPRINT").filter((f) => !f.locked);
  const tracks = items(page.h, "PCB_TRACK").filter((t) => !t.locked && t.class === "PCB_TRACK");
  if (fps.length < 8 || tracks.length < 8) throw new Error("the board needs footprints and tracks");

  // ---- 1. Area restore
  {
    // F: a footprint with a track to one of its pads (D); G: a footprint far from it
    const F = fps.find((f) => tracks.some((t) => intersects(t.bbox, f.bbox)))!;
    const area: Box = F.bbox;
    const D = tracks.find((t) => intersects(t.bbox, area))!;
    const G = fps.find((g) => g !== F && !intersects(g.bbox, [area[0] - 20 * mm, area[1] - 20 * mm, area[2] + 40 * mm, area[3] + 40 * mm]))!;
    const other = tracks.find((t) => !intersects(t.bbox, area))!;
    const N = s.seq;
    const atN = fpsAt(s, N, [F.kiid, D.kiid, G.kiid], pro);
    // Alice moves F out of the area; Bob deletes D; Alice pastes a track into the area; Bob moves G
    edit(alice, page.move([F.kiid], area[2] + 10 * mm, 0));
    edit(bob, page.remove([D.kiid]));
    const pasted = page.paste([other.kiid], area[0] + area[2] / 2, area[1] + area[3] / 2);
    const X = pasted.kiids[0];
    edit(alice, pasted.ops);
    edit(bob, page.move([G.kiid], 0, 5 * mm));
    const [p, ms] = timed(() => plan({ mode: "restore", seq: N, area }));
    (results.timings as Record<string, unknown>).smallAreaRestoreMs = ms;
    const byKiid = new Map(p.diff.map((d) => [d.kiid, d.change]));
    check("area restore: the footprint moved out of the area comes back (changed)", byKiid.get(F.kiid) === "changed", p.diff);
    check("area restore: the track deleted in the area is recreated (added)", byKiid.get(D.kiid) === "added", p.diff);
    check("area restore: the track pasted into the area is deleted (removed)", byKiid.get(X) === "removed", p.diff);
    check("area restore: the footprint moved elsewhere is left alone", !byKiid.has(G.kiid), p.diff);
    check("area restore: the counts are the diff's", p.counts.added === 1 && p.counts.removed === 1 && p.counts.changed === p.diff.filter((d) => d.change === "changed").length, p.counts);
    check("area restore: the source names the area", p.source?.what === "Restore area" && p.source.seq === N, p.source);
    const before = s.seq;
    edit(alice, page.apply(p), p.source);
    const now = nowFps(s, [F.kiid, D.kiid, G.kiid]);
    // A footprint by its place (KiCad's position, orientation, side, box): a rotated footprint's
    // rectangles come back from an op with their corners in another order (ISSUES.md, "Protobuf round
    // trip"), which changes its fingerprint but not its geometry
    const place = (h: number, k: string) => {
      const i = J(core.itemInfo(h, k)) as { x: number; y: number; orientation?: number; layer: string; bbox: Box } | null;
      return i && JSON.stringify([i.x, i.y, i.orientation, i.layer, i.bbox]);
    };
    const hN = core.loadBoardNamed(s.save(N).data, pro, "at-N");
    const fBack = place((s as unknown as { h: number }).h, F.kiid) === place(hN, F.kiid);
    core.freeBoard(hN);
    check("area restore applied: F and D as at the version, X gone, G still moved", fBack && now[D.kiid] === atN[D.kiid] && fp(s, X) === "" && now[G.kiid] !== atN[G.kiid], { now, atN, fBack });
    results.areaRestoreFootprintSameFingerprint = now[F.kiid] === atN[F.kiid];
    // The diff counts match the actual changes: what the group changed (compare with the version before it)
    const actual = plan({ mode: "compare", seq: before });
    check("area restore: the plan's diff is exactly what the group changed", JSON.stringify(diffSet(actual)) === JSON.stringify(diffSet(p)), { plan: diffSet(p), actual: diffSet(actual) });
    const v = s.history(undefined, 1).versions[0];
    check("area restore: listed as 'Restored an area to version N'", v.summary === `Restored an area to version ${N}` && v.author === "Alice", v);
    results.areaRestore = { N, ops: p.ops.length, diff: p.diff.length, counts: p.counts, ms };
  }

  // ---- 2. Selection restore: only the items asked
  {
    const [A, B] = fps.slice(2, 4);
    const N = s.seq;
    const atN = fpsAt(s, N, [A.kiid, B.kiid], pro);
    edit(alice, page.move([A.kiid, B.kiid], 3 * mm, 3 * mm));
    const p = plan({ mode: "restore", seq: N, kiids: [A.kiid] });
    check("selection restore: only the selected item", JSON.stringify(diffSet(p)) === JSON.stringify([`changed:${A.kiid}`]), diffSet(p));
    edit(alice, page.apply(p), p.source);
    check("selection restore applied: A back, B still moved", fp(s, A.kiid) === atN[A.kiid] && fp(s, B.kiid) !== atN[B.kiid]);
    check("selection restore: listed as 'Restored a selection to version N'", s.history(undefined, 1).versions[0].summary === `Restored a selection to version ${N}`);
  }

  // ---- 3. Revert with a conflicting later edit
  {
    const [F1, F2] = fps.slice(4, 6);
    const before = fpsAt(s, s.seq, [F1.kiid, F2.kiid], pro);
    const k = edit(alice, page.move([F1.kiid, F2.kiid], -2 * mm, 0));
    const later = edit(bob, page.move([F2.kiid], 0, -4 * mm));
    const bobs = fp(s, F2.kiid);
    const p = plan({ mode: "revert", seqs: [k] });
    const c = p.conflicts[0];
    check("revert: the item changed since is skipped, the other reverted", JSON.stringify(diffSet(p)) === JSON.stringify([`changed:${F1.kiid}`]) && p.conflicts.length === 1 && c.kiid === F2.kiid, { diff: diffSet(p), conflicts: p.conflicts });
    check("revert: the skip is reported with the version, author and time that changed it", c?.reason === "changed" && c.by?.seq === later && c.by.author === "Bob" && typeof c.by.at === "number" && !c.taken, c);
    edit(alice, page.apply(p), p.source);
    check("revert applied: F1 as before the version, F2 keeps Bob's edit", fp(s, F1.kiid) === before[F1.kiid] && fp(s, F2.kiid) === bobs);
    check("revert: listed as 'Reverted changes from version k'", s.history(undefined, 1).versions[0].summary === `Reverted changes from version ${k}`);
  }

  // ---- 4. Replay after a restore, with a conflict: skip, then take
  {
    const [F3, F4] = fps.slice(6, 8);
    const B0 = s.seq;
    const v1 = edit(alice, page.move([F3.kiid], 1 * mm, 1 * mm));
    edit(bob, page.setValue(F3.kiid, "BOB-REPLAY"));
    const v3 = edit(alice, page.move([F3.kiid, F4.kiid], 2 * mm, 0));
    const atV3 = fpsAt(s, v3, [F3.kiid, F4.kiid], pro);
    const atB0 = fpsAt(s, B0, [F3.kiid, F4.kiid], pro);
    const r = plan({ mode: "restore", seq: B0 });
    edit(alice, page.apply(r), r.source);
    const p = plan({ mode: "replay", seqs: [v1, v3] });
    const c = p.conflicts.find((x) => x.kiid === F3.kiid);
    check("replay: an item an unselected version between them touched is a conflict", c?.reason === "between" && c.by?.seq === v1 + 1 && c.by.author === "Bob" && !c.taken, p.conflicts);
    check("replay (skip): the rest replays", JSON.stringify(diffSet(p)) === JSON.stringify([`changed:${F4.kiid}`]), diffSet(p));
    const pt = plan({ mode: "replay", seqs: [v1, v3], take: [F3.kiid] });
    check("replay (take): the conflicting item is in the plan, marked taken", diffSet(pt).includes(`changed:${F3.kiid}`) && pt.conflicts.find((x) => x.kiid === F3.kiid)?.taken === true, { diff: diffSet(pt), conflicts: pt.conflicts });
    edit(alice, page.apply(p), p.source);
    check("replay (skip) applied: F4 as after v3, F3 as restored", fp(s, F4.kiid) === atV3[F4.kiid] && fp(s, F3.kiid) === atB0[F3.kiid]);
    check("replay: listed as 'Replayed changes from versions v1 and v3'", s.history(undefined, 1).versions[0].summary === `Replayed changes from versions ${v1} and ${v3}`);
    const p2 = plan({ mode: "replay", seqs: [v1, v3], take: [F3.kiid] });
    check("replay (take) after the skip: only the taken item is left to do", JSON.stringify(diffSet(p2)) === JSON.stringify([`changed:${F3.kiid}`]), diffSet(p2));
    edit(alice, page.apply(p2), p2.source);
    check("replay (take) applied: F3 as after v3 (with the value from the version between)", fp(s, F3.kiid) === atV3[F3.kiid]);
  }

  // ---- 5. DRC after a partial restore: one of two joined tracks comes back alone, dangling
  {
    // Two joined tracks, T and T2: with T2 deleted, KiCad's DRC finds T dangling (checked on a copy).
    // A small area at the corner of T's box farthest from T2's box takes T and not T2.
    const all = items(page.h, "PCB_TRACK").filter((t) => t.class === "PCB_TRACK" && !t.locked);
    const corners = (b: Box): [number, number][] => [
      [b[0], b[1]],
      [b[0] + b[2], b[1]],
      [b[0], b[1] + b[3]],
      [b[0] + b[2], b[1] + b[3]],
    ];
    const pairs: { T: Item; T2: Item; area: Box }[] = [];
    for (const T of all) {
      for (const T2 of all) {
        if (T === T2 || !intersects(T.bbox, T2.bbox)) continue;
        const c2: [number, number] = [T2.bbox[0] + T2.bbox[2] / 2, T2.bbox[1] + T2.bbox[3] / 2];
        const [fx, fy] = corners(T.bbox).sort((a, b) => Math.hypot(b[0] - c2[0], b[1] - c2[1]) - Math.hypot(a[0] - c2[0], a[1] - c2[1]))[0];
        const area: Box = [fx - 0.05 * mm, fy - 0.05 * mm, 0.1 * mm, 0.1 * mm];
        if (!intersects(area, T2.bbox)) pairs.push({ T, T2, area });
      }
    }
    let found: { T: Item; T2: Item; area: Box } | null = null;
    for (const pair of pairs.slice(0, 40)) {
      const scratch = core.loadBoardNamed(s.save().data, pro, "dangling-probe");
      J(core.editDelete(scratch, JSON.stringify([pair.T2.kiid])));
      const data = core.collabSave(scratch);
      core.freeBoard(scratch);
      if (runDrc(data, pro, 0).markers.some((m) => m.type === "track_dangling" && m.items.includes(pair.T.kiid))) {
        found = pair;
        break;
      }
    }
    if (!found) check("DRC after a partial restore: found two joined tracks to split", false);
    else {
      const { T, T2, area } = found;
      const N = s.seq;
      edit(bob, page.remove([T.kiid, T2.kiid]));
      const p = plan({ mode: "restore", seq: N, area });
      check("partial restore: only the track in the area comes back", JSON.stringify(diffSet(p)) === JSON.stringify([`added:${T.kiid}`]), diffSet(p));
      edit(alice, page.apply(p), p.source);
      const drc = runDrc(s.save().data, pro, s.seq);
      // What the page's report counts as the operation's (app/src/collab/history-report.ts opDrcReport):
      // markers of items it changed; here the restored track
      const dangling = drc.markers.filter((m) => m.type === "track_dangling" && m.items.some((k) => p.diff.some((d) => d.kiid === k)));
      check("DRC after the partial restore reports the dangling track it created", dangling.some((m) => m.items.includes(T.kiid)), { dangling, types: [...new Set(drc.markers.map((m) => m.type))] });
      results.partialRestoreDrc = { dangling: dangling.length, drcMs: Math.round(drc.ms), T: T.kiid, T2: T2.kiid, area };
    }
  }
} catch (e) {
  check(`scenario error: ${(e as Error).stack ?? e}`, false);
}
page.free();
store.close();

/** DRC as the server's job worker runs it (server/src/job-worker.ts drc). */
function runDrc(data: Uint8Array, proFile: Uint8Array | null, seq: number): DrcResult {
  const t = performance.now();
  const h = core.loadBoardNamed(data, proFile, "drc");
  try {
    type Item = { type: string; severity: string; description: string; pos?: { x: number; y: number }; items?: { uuid: string; pos?: { x: number; y: number } }[] };
    const r = J(core.runDrc(h, "{}")) as { summary: { violations: number; unconnected: number }; report: { violations?: Item[]; unconnected_items?: Item[] } };
    const marker = (v: Item): DrcMarker => {
      const pos = v.pos ?? v.items?.[0]?.pos ?? { x: 0, y: 0 };
      return { type: v.type, severity: v.severity, description: v.description, x: Math.round(pos.x * 1e6), y: Math.round(pos.y * 1e6), items: (v.items ?? []).map((i) => i.uuid) };
    };
    return {
      seq,
      violations: r.summary.violations,
      unconnected: r.summary.unconnected,
      markers: (r.report.violations ?? []).map(marker),
      unconnectedItems: (r.report.unconnected_items ?? []).map(marker),
      ms: performance.now() - t,
    };
  } finally {
    core.freeBoard(h);
  }
}

// ---- 6. Timings on big histories
/** Plan timings on a document @a s at seq S: compare and restore an area (a quarter of the board) and
 *  a selection to versions back in its history, revert one version, replay three. */
function timePlans(label: string, s2: DocSession, h: number) {
  const S = s2.seq;
  const all = items(h, "FOOTPRINT");
  const xs = all.map((f) => f.bbox[0]);
  const ys = all.map((f) => f.bbox[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const quarter: Box = [x0, y0, (x1 - x0) / 2, (y1 - y0) / 2];
  const t: Record<string, unknown> = { seq: S, footprints: all.length };
  // Cold: no version kept from an earlier plan; warm: the same version planned again right after
  const cold = <T>(fn: () => T) => {
    (s2 as unknown as { dropSpare(): void }).dropSpare();
    return timed(fn);
  };
  for (const back of [10, Math.min(150, Math.floor(S / 2)), Math.floor(S / 2)].filter((b, i, a) => b > 0 && b < S && a.indexOf(b) === i)) {
    const N = S - back;
    const [c, cms] = cold(() => s2.planHistory({ mode: "compare", seq: N }));
    const [a, ams] = cold(() => s2.planHistory({ mode: "restore", seq: N, area: quarter }));
    const [, awarm] = timed(() => s2.planHistory({ mode: "restore", seq: N, area: quarter }));
    const [w, wms] = cold(() => s2.planHistory({ mode: "restore", seq: N }));
    const [sel, sms] = cold(() => s2.planHistory({ mode: "restore", seq: N, kiids: all.slice(0, 5).map((f) => f.kiid) }));
    t[`${back} back`] = {
      compare: { ms: cms, diff: c.diff.length, counts: c.counts, phases: c.phases },
      areaRestore: { ms: ams, warmMs: awarm, ops: a.ops.length, phases: a.phases },
      wholeRestore: { ms: wms, ops: w.ops.length, phases: w.phases },
      selectionRestore: { ms: sms, ops: sel.ops.length, phases: sel.phases },
    };
    log(`${label}, ${back} groups back: compare ${cms} ms (${c.diff.length} items) ${JSON.stringify(c.phases)}, area restore ${ams} ms (warm ${awarm}; ${a.ops.length} ops) ${JSON.stringify(a.phases)}, whole ${wms} ms, selection ${sms} ms`);
  }
  const [rv, rms] = cold(() => s2.planHistory({ mode: "revert", seqs: [S - 10] }));
  const [rp, pms] = cold(() => s2.planHistory({ mode: "replay", seqs: [S - 30, S - 20, S - 10] }));
  t.revert = { ms: rms, ops: rv.ops.length, conflicts: rv.conflicts.length };
  t.replay = { ms: pms, ops: rp.ops.length, conflicts: rp.conflicts.length };
  log(`${label}: revert ${rms} ms, replay of 3 ${pms} ms`);
  return t;
}

if (opt["groups-data"]) {
  const src = opt["groups-data"];
  const dir = join(out, "groups-data");
  cpSync(src, dir, { recursive: true });
  const id = readdirSync(join(dir, "boards"))[0];
  const st = await openStore(dir);
  const s2 = await st.session(id);
  const h = core.loadBoardNamed(s2.save().data, pro, "bench-page");
  (results.timings as Record<string, unknown>).groups6000 = timePlans(`${s2.seq}-group board`, s2, h);
  core.freeBoard(h);
  st.close();
}

if (opt.vme) {
  const vpcb = readFileSync(opt.vme);
  const vpro = existsSync(opt.vme.replace(/\.kicad_pcb$/, ".kicad_pro")) ? readFileSync(opt.vme.replace(/\.kicad_pcb$/, ".kicad_pro")) : null;
  const dir = join(out, "vme-data");
  const st = await openStore(dir);
  const m = await st.create({ pcb: vpcb, pro: vpro, fileName: "vme-wren.kicad_pcb" });
  const s2 = await st.session(m.id);
  const pg = new Page(s2, vpro);
  const who = [new Peer_(s2, "Alice"), new Peer_(s2, "Bob")];
  const fpl = items(pg.h, "FOOTPRINT").filter((f) => !f.locked);
  const n = Number(opt["vme-groups"]);
  const t0 = performance.now();
  for (let i = 0; i < n; i++) {
    const f = fpl[(i * 7919) % fpl.length];
    const ops = i % 10 === 8 ? pg.setValue(f.kiid, `V-${i}`) : pg.move([f.kiid], ((i % 5) - 2) * 254000 || 254000, (((i * 3) % 5) - 2) * 254000 || -254000);
    who[Math.floor(i / 7) % 2].send(ops);
  }
  log(`vme-wren: ${n} groups in ${Math.round(performance.now() - t0)} ms`);
  (results.timings as Record<string, unknown>).vmeWren = timePlans("vme-wren", s2, pg.h);
  await checkpointsB1c(st, m.id, dir, vpro, who);
  pg.free();
}

// ---- 7. Cost-based checkpoints (B1c), on vme-wren's history
/** The checkpoints of a board directory, ascending, 0 first. */
function checkpointsOf(bdir: string) {
  const cps = existsSync(join(bdir, "checkpoints")) ? readdirSync(join(bdir, "checkpoints")).map((f) => Number(f.replace(/\..*$/, ""))) : [];
  return [0, ...cps].sort((a, b) => a - b);
}
function costsOf(bdir: string) {
  const raw = readFileSync(join(bdir, "journal.cost"));
  return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
}
function sumOf(costs: Float32Array, a: number, b: number) {
  return costs.slice(a, b).reduce((n, c) => n + (Number.isNaN(c) ? 0 : c), 0);
}
function sha(d: Uint8Array) {
  return createHash("sha256").update(d).digest("hex");
}

/**
 * The rule on a board directory's checkpoints: at most 200 groups apart, closer only where the groups
 * between cost CHECKPOINT_REPLAY_MS, and (@a first: every cost known when they were placed) each at the
 * first group where the cost since the last one reached it.
 */
function checkRule(what: string, bdir: string, upTo: number, first: boolean) {
  const cps = checkpointsOf(bdir).filter((q) => q <= upTo);
  const costs = costsOf(bdir);
  const gaps = cps.slice(1).map((b, i) => ({ a: cps[i], b, ms: +sumOf(costs, cps[i], b).toFixed(1), before: +sumOf(costs, cps[i], b - 1).toFixed(1) }));
  const bad = gaps.filter((g) => g.b - g.a > 200 || (g.b - g.a < 200 && g.ms < CHECKPOINT_REPLAY_MS) || (first && g.b - g.a < 200 && g.before >= CHECKPOINT_REPLAY_MS));
  check(`${what}: checkpoints at most 200 groups apart, closer only by cost${first ? ", each at the first group past it" : ""}`, !bad.length && upTo - cps[cps.length - 1] <= 200, { bad, cps });
  return { cps, gaps };
}

async function checkpointsB1c(st: Store, id: string, dataDir: string, vpro: Uint8Array | null, who: Peer_[]) {
  const t: Record<string, unknown> = {};
  (results.timings as Record<string, unknown>).checkpoints = t;
  const bdir = join(dataDir, "boards", id);
  let s = await st.session(id);
  const n = s.seq;
  // Costs: one per group, all measured
  const costs = costsOf(bdir);
  check("B1c: journal.cost holds a measured cost for every group", costs.length === n && costs.every((c) => c > 0), { length: costs.length, n });
  t.groupMs = { median: +[...costs].sort((a, b) => a - b)[costs.length >> 1].toFixed(1), total: +sumOf(costs, 0, n).toFixed(0) };
  const { cps, gaps } = checkRule("B1c live", bdir, n, true);
  check("B1c: checkpoints appear by cost (some closer than 200 groups)", gaps.some((g) => g.b - g.a < 200), gaps);
  const files = readdirSync(join(bdir, "checkpoints"));
  check("B1c: checkpoints are gzip files", files.every((f) => f.endsWith(".kicad_pcb.gz")), files);
  const bytes = files.reduce((k, f) => k + statSync(join(bdir, "checkpoints", f)).size, 0);
  const plain = s.save(cps[1]).data.length;
  t.disk = { checkpoints: cps.length - 1, bytes, perCheckpoint: Math.round(bytes / (cps.length - 1)), uncompressed: plain, journalBytes: statSync(join(bdir, "journal.jsonl")).size };
  t.gaps = gaps;
  log(`B1c: ${cps.length - 1} checkpoints at ${cps.slice(1).join(", ")}; ${(bytes / 1e6).toFixed(2)} MB (${(plain / 1e6).toFixed(2)} MB each uncompressed); journal ${(statSync(join(bdir, "journal.jsonl")).size / 1e6).toFixed(2)} MB`);

  // Rebuilds: byte-identical to replaying the journal from the base, at each checkpoint and its
  // neighbours and every 25th seq; the time of each
  const want = new Set<number>([n]);
  for (const q of cps) for (const d of [-1, 0, 1]) if (q + d >= 0 && q + d <= n) want.add(q + d);
  for (let q = 0; q <= n; q += 25) want.add(q);
  const h = core.loadBoardNamed(readFileSync(join(bdir, "base.kicad_pcb")), vpro, "vme-replay");
  const lines = readFileSync(join(bdir, "journal.jsonl"), "utf8").split("\n").filter(Boolean);
  const bad: number[] = [];
  const rebuildMs: Record<number, number> = {};
  let compared = 0;
  for (let q = 0; q <= n; q++) {
    if (q > 0) {
      const r = J(core.collabApply(h, JSON.stringify((J(lines[q - 1]) as { ops: unknown[] }).ops), false)) as { ok: boolean; error?: string };
      if (!r.ok) throw new Error(`replay from base failed at ${q}: ${r.error}`);
    }
    if (!want.has(q)) continue;
    compared++;
    const [r, ms] = timed(() => s.save(q));
    if (q < n) rebuildMs[q] = ms;
    if (sha(core.collabSave(h)) !== sha(r.data)) bad.push(q);
  }
  core.freeBoard(h);
  check(`B1c: rebuild == replay from the base at ${compared} seqs`, !bad.length, { bad });
  const worst = Object.entries(rebuildMs).sort((a, b) => b[1] - a[1])[0];
  t.rebuild = { compared, worstSeq: Number(worst[0]), worstMs: worst[1], ms: rebuildMs };
  log(`B1c: rebuilds ${compared} seqs, the slowest ${worst[1]} ms (seq ${worst[0]})`);

  // A restart: the costs survive, and the rule goes on counting from before it
  st.flush(id);
  st.close();
  const st2 = await openStore(dataDir);
  const [s2, openMs] = await timedAsync(() => st2.session(id));
  s = s2;
  check("B1c: the costs survive a restart", sha(new Uint8Array(costsOf(bdir).buffer)) === sha(new Uint8Array(costs.buffer)));
  const pg2 = new Page(s, vpro);
  const who2 = who.map((w) => new Peer_(s, w.peer.name));
  const fpl = items(pg2.h, "FOOTPRINT").filter((f) => !f.locked);
  // How long a group takes to sequence, and the ones that kept a checkpoint (its save, compressed)
  const sendMs: number[] = [];
  const keptMs: number[] = [];
  for (let i = 0; i < 60; i++) {
    const f = fpl[(i * 104729) % fpl.length];
    const ops = pg2.move([f.kiid], 254000, -254000);
    const had = checkpointsOf(bdir).length;
    const [, ms] = timed(() => who2[i % 2].send(ops));
    (checkpointsOf(bdir).length > had ? keptMs : sendMs).push(ms);
  }
  pg2.free();
  const median = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1];
  t.live = { groupMedianMs: median(sendMs), checkpointGroupMs: keptMs };
  log(`B1c: a group takes ${median(sendMs)} ms to sequence (median), one that keeps a checkpoint ${keptMs.join(", ")} ms`);
  checkRule("B1c after a restart", bdir, s.seq, true);
  check("B1c: a checkpoint after the restart, counted from before it", checkpointsOf(bdir).some((q) => q > n), checkpointsOf(bdir));
  const n2 = s.seq;
  const q = n2 - 10;
  const shaN = sha(s.save(n2).data);
  const shaQ = sha(s.save(q).data);
  const snapshot = s.save(n2).data;
  const at200 = s.save(200).data;
  st2.flush(id);
  st2.close();
  // Opening: from the snapshot, and after a crash (no snapshot: the newest checkpoint and the groups after it)
  const reopen = async (dir: string, replayMs?: number) => {
    const st3 = await openStore(dir, replayMs);
    const [s3, ms] = await timedAsync(() => st3.session(id));
    const seq = s3.seq;
    st3.close();
    return { ms, seq };
  };
  const noSnapshot = (dir: string) => {
    const b = join(dir, "boards", id);
    for (const f of readdirSync(b)) if (/^snapshot/.test(f)) unlinkSync(join(b, f));
  };

  // A data dir from before B1c: no journal.cost, a plain checkpoint at seq 200 only (as B1b kept)
  const oldDir = join(out, "vme-old");
  cpSync(dataDir, oldDir, { recursive: true });
  const ob = join(oldDir, "boards", id);
  unlinkSync(join(ob, "journal.cost"));
  for (const f of readdirSync(join(ob, "checkpoints"))) unlinkSync(join(ob, "checkpoints", f));
  writeFileSync(join(ob, "checkpoints", "200.kicad_pcb"), at200);
  // Its start-up snapshot at the newest seq (the last checkpoint may have stood in for one)
  new FileCheckpointStore(ob, { ext: ".kicad_pcb", baseFile: "base.kicad_pcb" }).writeLatest(n2, snapshot);
  const crashDir = join(out, "vme-old-crash");
  cpSync(oldDir, crashDir, { recursive: true });
  noSnapshot(crashDir);
  const crashBefore = await reopen(crashDir, 0); // as B1b: a checkpoint every 200 groups, nothing by cost
  const crashNew = join(out, "vme-crash");
  cpSync(dataDir, crashNew, { recursive: true });
  noSnapshot(crashNew);
  const crashAfter = await reopen(crashNew);
  const snapAfter = await reopen(dataDir);
  check("B1c: opens at its seq (snapshot, and without one)", crashBefore.seq === n2 && crashAfter.seq === n2 && snapAfter.seq === n2, { crashBefore, crashAfter, snapAfter });
  t.open = { afterRestartMs: openMs, snapshotMs: snapAfter.ms, noSnapshotB1bMs: crashBefore.ms, noSnapshotMs: crashAfter.ms };
  log(`B1c: open ${snapAfter.ms} ms from the snapshot; without one ${crashAfter.ms} ms (B1b's checkpoints: ${crashBefore.ms} ms)`);

  // The upgrade: the old data dir opens, its costs unknown; a rebuild measures them and keeps
  // checkpoints by cost in the range it replays; the plain checkpoints still load
  const st4 = await openStore(oldDir);
  const s4 = await st4.session(id);
  check("B1c upgrade: journal.cost made, nothing measured", costsOf(ob).length === n2 && costsOf(ob).every((c) => Number.isNaN(c)), { length: costsOf(ob).length });
  const fresh = sha(s4.save(n2).data);
  const [r1, firstMs] = timed(() => s4.save(q));
  const [r2, againMs] = timed(() => s4.save(q));
  const plainCps = readdirSync(join(ob, "checkpoints")).filter((f) => f.endsWith(".kicad_pcb"));
  check("B1c upgrade: a rebuild keeps checkpoints by cost in the range it replays", checkpointsOf(ob).some((c) => c > 200 && c < q && c % 200 !== 0), checkpointsOf(ob));
  check("B1c upgrade: the rebuild equals the new data dir's", sha(r1.data) === sha(r2.data) && sha(r1.data) === shaQ && fresh === shaN);
  check("B1c upgrade: costs measured for the groups it replayed", costsOf(ob).slice(200, q).every((c) => c > 0));
  checkRule("B1c upgrade", ob, q, false);
  t.upgrade = { rebuildSeq: q, firstMs, againMs, plainCheckpoints: plainCps.length, checkpoints: checkpointsOf(ob) };
  log(`B1c upgrade: rebuild of seq ${q} ${firstMs} ms the first time (keeping checkpoints), then ${againMs} ms`);
  st4.close();
}

writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 2));
const failed = checks.filter((c) => !c.ok);
log(`${checks.length - failed.length}/${checks.length} checks passed; results in ${join(out, "results.json")}`);
process.exit(failed.length ? 1 : 0);
