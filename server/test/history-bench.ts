// SPDX-License-Identifier: AGPL-3.0-or-later
//
// B1 history at the store level, under Node with the wasm core (no browser):
//
//  1. a board with many thousands of op groups, written by the server code of the commit before B1
//     (--legacy: its server/src), as a real data dir: moves, value edits, track deletes and re-adds
//     from two named peers
//  2. before (that code) and after (this one), on copies of the same data dir: open time, the JS
//     memory the open document holds, and the time to rebuild old versions; the upgraded store must
//     rebuild every sampled version byte-identically to the old code
//  3. checkpoints: the save at many seqs (every 53rd, each checkpoint and its neighbours) rebuilt from
//     the nearest checkpoint equals the save replayed from the base by this test itself
//  4. more groups with this code: authors and summaries recorded, checkpoints kept live; the history
//     paged newest first (every seq once, `next` right); old groups show their clientId
//  5. named versions: add, rename, remove, and they survive a restart
//  6. restore: an old version's ops applied as one client group; every changed item is back to its
//     state then, and the document survives a restart
//
//   node --expose-gc server/test/history-bench.ts --core <dir> --fonts <dir> --board <pcb> \
//     --legacy <old server/src> --out <dir> [--groups 6000] [--every 200]
// Writes <out>/results.json; exits 1 if any check fails.

import { createHash, randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import type { CapturedOp, ClientMessage, Peer } from "../../app/src/collab/protocol.ts";
import { loadCore, type KiCadCore } from "../src/core.ts";
import { openData } from "../src/data.ts";
import { DB_FILE, MetaDb } from "../src/db.ts";
import type { DocLease } from "../src/doc-host.ts";
import type { JobRunner } from "../src/jobs.ts";
import { Routers } from "../src/router/router.ts";
import { CHECKPOINT_REPLAY_MS, type DocSession } from "../src/session.ts";
import type { BoardMeta } from "../src/store.ts";
import { testRepo } from "./test-org.ts";

/** The board store of the server code before B1 (--legacy), as this test drives it. */
interface LegacyStore {
  create(input: { pcb: Uint8Array; pro: Uint8Array | null; fileName: string }): { id: string; name: string };
  session(id: string): DocSession | null;
  unload(id: string, what: unknown): void;
  close(): void;
}

const { values: opt } = parseArgs({
  options: {
    core: { type: "string" },
    fonts: { type: "string" },
    board: { type: "string" },
    legacy: { type: "string" },
    out: { type: "string" },
    groups: { type: "string", default: "6000" },
    every: { type: "string", default: "200" },
  },
});
for (const k of ["core", "board", "legacy", "out"] as const) if (!opt[k]) throw new Error(`--${k} is required`);
const out = opt.out!;
const N = Number(opt.groups);
const K = Number(opt.every);
mkdirSync(out, { recursive: true });
if (readdirSync(out).length) throw new Error(`${out} is not empty`);
const gc = (globalThis as { gc?: () => void }).gc;
if (!gc) throw new Error("run with node --expose-gc");

/** The rest of the core's Embind surface this test drives (the browser Worker's edit calls). */
type Core = KiCadCore & {
  listItems(h: number, cls: string, limit: number): string;
  editDragBegin(h: number, kiids: string): string;
  editDragMove(h: number, dx: number, dy: number): void;
  editDragEnd(h: number): string;
  editSetProps(h: number, kiid: string, values: string): string;
  editDelete(h: number, kiids: string): string;
};
const core = (await loadCore({ coreDir: opt.core!, fontsDir: opt.fonts, threads: 4 })) as Core;

const J = JSON.parse;
const sha = (u8: Uint8Array) => createHash("sha256").update(u8).digest("hex").slice(0, 16);
const results: Record<string, unknown> = { board: opt.board, groups: N, checkpointEvery: K, checks: [] as unknown[] };
const checks = results.checks as { name: string; ok: boolean; detail?: unknown }[];
const check = (name: string, ok: boolean, detail?: unknown) => {
  checks.push({ name, ok, ...(ok ? {} : { detail }) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(detail)}`}`);
};
const log = (msg: string) => console.log(`[${new Date().toISOString().slice(11, 19)}Z] ${msg}`);
const quiet = () => {};
const mem = () => {
  gc();
  gc();
  const m = process.memoryUsage();
  return { heapUsed: m.heapUsed, arrayBuffers: m.arrayBuffers };
};
const mb = (n: number) => +(n / 1048576).toFixed(2);
const jobs = { routers: new Routers() } as JobRunner;

// ---- A fake client: a WebSocket that keeps what the server sends, and a peer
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
type Joined = { ws: FakeWs; client: unknown; peer: Peer };
const joinAs = (s: DocSession, name: string): Joined => {
  const ws = fakeWs();
  const peer = { clientId: randomUUID(), name, color: "#888888" };
  const client = s.join(ws as never, peer, { revision: null });
  return { ws, client, peer };
};
/** Send one group as @a who and require that it is sequenced. */
function send(s: DocSession, who: Joined, ops: CapturedOp[], source?: { doc: string; seq: number; what: string }) {
  const before = s.seq;
  const msg: ClientMessage = { t: "ops", gid: randomUUID(), baseSeq: s.seq, ops, sentAt: Date.now(), ...(source ? { source } : {}) };
  s.handle(who.client as never, msg);
  if (s.seq !== before + 1) throw new Error(`group not sequenced at ${before}: ${JSON.stringify(who.ws.last)}`);
}

// ---- The edits: a client's copy of the board, driven like the page drives its core
class Editor {
  readonly h: number;
  private readonly fps: string[];
  private readonly tracks: string[];
  private deleted: { kiid: string; state: string } | null = null;
  private rnd: number;
  static runs = 0;
  private readonly run = ++Editor.runs;
  constructor(s: DocSession, pro: Uint8Array | null) {
    this.rnd = 12345 + this.run * 7919;
    this.h = core.loadBoardNamed(s.save().data, pro, `${s.name}-client`);
    this.fps = (J(core.listItems(this.h, "FOOTPRINT", 0)) as { kiid: string; locked: boolean }[]).filter((f) => !f.locked).map((f) => f.kiid);
    this.tracks = (J(core.listItems(this.h, "PCB_TRACK", 0)) as { kiid: string; locked: boolean }[]).filter((t) => !t.locked).map((t) => t.kiid);
    if (this.fps.length < 4 || this.tracks.length < 4) throw new Error("the board needs footprints and tracks");
  }
  private next(n: number) {
    this.rnd = (this.rnd * 1103515245 + 12345) % 2147483648;
    return this.rnd % n;
  }
  /** The ops of edit number @a i. */
  edit(i: number): CapturedOp[] {
    const r =
      i % 20 === 9 && !this.deleted
        ? (() => {
            const kiid = this.tracks[this.next(this.tracks.length)];
            const del = J(core.editDelete(this.h, JSON.stringify([kiid]))) as { ok: boolean; ops: CapturedOp[] };
            const op = del.ops?.find((o) => o.kiid === kiid);
            if (op?.before) this.deleted = { kiid, state: op.before };
            return del;
          })()
        : i % 20 === 19 && this.deleted
          ? (() => {
              const d = this.deleted!;
              this.deleted = null;
              return J(core.collabApply(this.h, JSON.stringify([{ kind: "add", kiid: d.kiid, state: d.state }]), true));
            })()
          : i % 10 === 8
            ? J(core.editSetProps(this.h, this.fps[this.next(this.fps.length)], JSON.stringify({ Value: `V${this.run}-${i}` })))
            : (() => {
                J(core.editDragBegin(this.h, JSON.stringify([this.fps[this.next(this.fps.length)]])));
                // Never by (0, 0): that is no edit
                const step = () => (this.next(10) + 1) * 254000 * (this.next(2) ? 1 : -1);
                core.editDragMove(this.h, step(), step());
                return J(core.editDragEnd(this.h));
              })();
    const res = r as { ok: boolean; ops?: CapturedOp[]; error?: string };
    if (!res.ok || !res.ops?.length) throw new Error(`edit ${i} made no ops: ${res.error}`);
    return res.ops;
  }
  free() {
    core.freeBoard(this.h);
  }
}

/** @a n groups on @a s from Alice and Bob, taking turns every 7. */
function generate(s: DocSession, pro: Uint8Array | null, n: number) {
  const ed = new Editor(s, pro);
  const people = [joinAs(s, "Alice"), joinAs(s, "Bob")];
  const t0 = performance.now();
  for (let i = 0; i < n; i++) {
    send(s, people[Math.floor(i / 7) % 2], ed.edit(i));
    if ((i + 1) % 1000 === 0) log(`${i + 1}/${n} groups (seq ${s.seq})`);
  }
  ed.free();
  return performance.now() - t0;
}

const pcb = readFileSync(opt.board!);
const proPath = opt.board!.replace(/\.kicad_pcb$/, ".kicad_pro");
const pro = existsSync(proPath) ? readFileSync(proPath) : null;

// ---- 1. The old server code writes the data dir
const legacyDir = join(out, "legacy-data");
const L = (await import(pathToFileURL(join(opt.legacy!, "store.ts")).href)) as { BoardStore: new (opts: unknown) => LegacyStore };
const legacyOpts = { core, jobs, snapshotEvery: 1e9, snapshotIntervalMs: 1e12, log: quiet };
// Its trash is never used here (no board is deleted)
let ls: LegacyStore | null = new L.BoardStore({ ...legacyOpts, dataDir: legacyDir, trash: null });
const meta = ls.create({ pcb, pro, fileName: opt.board!.replace(/^.*[\\/]/, "") });
const id = meta.id;
log(`generating ${N} groups with the old server code (board ${id})`);
const genMs = generate(ls.session(id)!, pro, N);
results.generateMs = Math.round(genMs);
ls.close(); // its start-up snapshot at N, as a shutdown writes it
ls = null;
const boardDir = (dataDir: string) => join(dataDir, "boards", id);
const journalBytes = statSync(join(boardDir(legacyDir), "journal.jsonl")).size;
results.journalMB = mb(journalBytes);
log(`journal: ${mb(journalBytes)} MB`);

// Two copies of the old data dir, untouched by what follows: one for the old code's measurements,
// one to upgrade
const beforeDir = join(out, "before-data");
const afterDir = join(out, "after-data");
cpSync(legacyDir, beforeDir, { recursive: true });
cpSync(legacyDir, afterDir, { recursive: true });
// This code has no way in for an old data dir's metadata (the repo model's clean slate, plans/repo-model.md):
// the board's meta.json goes into the database here, in a repo, and the journal is upgraded as before
{
  const db = new MetaDb(join(afterDir, DB_FILE));
  const repo = await testRepo(db);
  db.addBoard({ ...(JSON.parse(readFileSync(join(boardDir(afterDir), "meta.json"), "utf8")) as Omit<BoardMeta, "repo">), repo });
  db.close();
}

const samples = [...new Set([1, Math.round(N * 0.1), Math.round(N * 0.25), Math.round(N * 0.5), Math.round(N * 0.75), Math.round(N * 0.9), N - 1])];
const timed = <T>(fn: () => T): [T, number] => {
  const t = performance.now();
  const r = fn();
  return [r, +(performance.now() - t).toFixed(1)];
};
const timedAsync = async <T>(fn: () => Promise<T>): Promise<[T, number]> => {
  const t = performance.now();
  const r = await fn();
  return [r, +(performance.now() - t).toFixed(1)];
};
const what = { kind: "board" as const, id, name: meta.name, title: null };

// ---- 2a. Before: the old code opens the board and rebuilds old versions
{
  const store = new L.BoardStore({ ...legacyOpts, dataDir: beforeDir, trash: null });
  const m0 = mem();
  const [s, openMs] = timed(() => store.session(id)!);
  const m1 = mem();
  const rebuild: Record<number, { ms: number; sha: string }> = {};
  for (const q of samples) {
    const [r, ms] = timed(() => s.save(q));
    rebuild[q] = { ms, sha: sha(r.data) };
  }
  results.before = { openMs, heapMB: mb(m1.heapUsed - m0.heapUsed), arrayBuffersMB: mb(m1.arrayBuffers - m0.arrayBuffers), rebuild, nowSha: sha(s.save().data) };
  store.unload(id, what);
  log(`before: open ${openMs} ms, +${mb(m1.heapUsed - m0.heapUsed)} MB heap; rebuilds ${JSON.stringify(Object.values(rebuild).map((r) => r.ms))} ms`);
}

// ---- 2b. After: this code opens the same data (the upgrade: the journal indexed), rebuilds the
// same versions (the first rebuild past a checkpoint's place keeps it: at most K apart, B1c), then again
const storeOpts = { core, jobs, revision: null, snapshotEvery: 1e9, snapshotIntervalMs: 1e12, checkpointEvery: K, idleMs: 0, log: quiet };
/** This code's stores on @a dataDir (its database seeded above). */
async function openStore(dataDir: string) {
  const d = await openData({ ...storeOpts, dataDir });
  const leases: DocLease[] = [];
  return {
    /** The document, open, held until close(). */
    session: async (doc: string) => {
      const l = await d.host.acquire(doc);
      if (!l) throw new Error(`no document ${doc}`);
      leases.push(l);
      return l.doc;
    },
    /** Unload every document (no snapshot unless changed, as a host does) and close the store. */
    close: () => {
      for (const l of leases.splice(0)) l.release();
      d.host.closeIdle(Date.now(), 0);
      d.host.close();
      d.db!.close();
    },
  };
}
const before = results.before as { rebuild: Record<number, { sha: string }>; nowSha: string };
{
  const store = await openStore(afterDir);
  const m0 = mem();
  const [s, upgradeOpenMs] = await timedAsync(() => store.session(id));
  const m1 = mem();
  check("upgrade: opens at the old code's seq", s.seq === N, { seq: s.seq });
  check("upgrade: the board now equals the old code's", sha(s.save().data) === before.nowSha);
  check("upgrade: journal.idx written", statSync(join(boardDir(afterDir), "journal.idx")).size === N * 8);
  const first: Record<number, number> = {};
  const again: Record<number, number> = {};
  for (const q of samples) {
    const [r, ms] = timed(() => s.save(q));
    first[q] = ms;
    check(`rebuild of seq ${q} equals the old code's`, sha(r.data) === before.rebuild[q].sha);
  }
  for (const q of samples) again[q] = timed(() => s.save(q))[1];
  store.close();
  // Steady state: a second open (index on disk)
  const store2 = await openStore(afterDir);
  const m2 = mem();
  const [s2, openMs] = await timedAsync(() => store2.session(id));
  const m3 = mem();
  const nearCheckpoint = timed(() => s2.save(Math.floor(N / 2 / K) * K + 1))[1];
  results.after = {
    upgradeOpenMs,
    upgradeHeapMB: mb(m1.heapUsed - m0.heapUsed),
    openMs,
    heapMB: mb(m3.heapUsed - m2.heapUsed),
    arrayBuffersMB: mb(m3.arrayBuffers - m2.arrayBuffers),
    rebuildFirst: first,
    rebuild: again,
    rebuildOneAfterCheckpointMs: nearCheckpoint,
    checkpoints: readdirSync(join(boardDir(afterDir), "checkpoints")).length,
    checkpointMB: mb(readdirSync(join(boardDir(afterDir), "checkpoints")).reduce((n, f) => n + statSync(join(boardDir(afterDir), "checkpoints", f)).size, 0)),
  };
  store2.close();
  log(`after: open ${openMs} ms (upgrade ${upgradeOpenMs} ms), +${mb(m3.heapUsed - m2.heapUsed)} MB heap; rebuilds ${JSON.stringify(Object.values(again))} ms (first ${JSON.stringify(Object.values(first))})`);
}

// ---- 3. Checkpoint rebuilds equal replay from the base, at many seqs
{
  const store = await openStore(afterDir);
  const s = await store.session(id);
  const want = new Set<number>();
  for (let q = 0; q <= N; q += 53) want.add(q);
  for (const f of readdirSync(join(boardDir(afterDir), "checkpoints"))) {
    const q = Number(f.replace(/\..*$/, ""));
    for (const d of [-1, 0, 1]) if (q + d >= 0 && q + d <= N) want.add(q + d);
  }
  want.add(N);
  const h = core.loadBoardNamed(readFileSync(join(boardDir(afterDir), "base.kicad_pcb")), pro, meta.name);
  let compared = 0;
  const bad: number[] = [];
  const lines = readFileSync(join(boardDir(afterDir), "journal.jsonl"), "utf8").split("\n").filter(Boolean);
  for (let q = 0; q <= N; q++) {
    if (q > 0) {
      const e = J(lines[q - 1]) as { seq: number; ops: unknown[] };
      if (e.seq !== q) throw new Error(`journal line ${q} is seq ${e.seq}`);
      const r = J(core.collabApply(h, JSON.stringify(e.ops), false)) as { ok: boolean; error?: string };
      if (!r.ok) throw new Error(`replay from base failed at ${q}: ${r.error}`);
    }
    if (!want.has(q)) continue;
    compared++;
    if (sha(core.collabSave(h)) !== sha(s.save(q).data)) bad.push(q);
  }
  core.freeBoard(h);
  results.equivalence = { compared, mismatches: bad };
  check(`checkpoint rebuild == replay from base at ${compared} seqs`, bad.length === 0, { bad: bad.slice(0, 20) });
  store.close();
}

// ---- 4. More groups with this code; the history, paged
const M = 2 * K + 37;
{
  const store = await openStore(afterDir);
  const s = await store.session(id);
  generate(s, pro, M);
  const cps = [0, ...readdirSync(join(boardDir(afterDir), "checkpoints")).map((f) => Number(f.replace(/\..*$/, "")))].sort((a, b) => a - b);
  // B1c: at most K apart, and closer only where the groups between cost CHECKPOINT_REPLAY_MS to replay
  const raw = readFileSync(join(boardDir(afterDir), "journal.cost"));
  const costs = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
  const costOf = (a: number, b: number) => costs.slice(a, b).reduce((n, c) => n + (Number.isNaN(c) ? 0 : c), 0);
  const gaps = cps.slice(1).map((b, i) => ({ a: cps[i], b, ms: +costOf(cps[i], b).toFixed(1) }));
  const bad = gaps.filter((g) => g.b - g.a > K || (g.b - g.a < K && g.ms < CHECKPOINT_REPLAY_MS));
  check("checkpoints at most K apart, closer only by cost (backfilled and live)", !bad.length && cps[cps.length - 1] > N + M - K, { bad, last: cps[cps.length - 1] });
  check("journal.cost: one cost per group", costs.length === N + M, { costs: costs.length });
  results.checkpointGaps = { count: cps.length - 1, byCost: gaps.filter((g) => g.b - g.a < K).length };
  const seen: number[] = [];
  let before: number | undefined;
  let pages = 0;
  for (;;) {
    const page = s.history(before, 50);
    pages++;
    seen.push(...page.versions.map((v) => v.seq));
    if (page.next === null) break;
    before = page.next;
  }
  const all = Array.from({ length: N + M }, (_, i) => N + M - i);
  check(`history: ${pages} pages list seq ${N + M}..1 once each, newest first`, JSON.stringify(seen) === JSON.stringify(all), { first: seen.slice(0, 5), n: seen.length });
  const top = s.history(undefined, 10).versions;
  check("history: new groups have their author", top.every((v) => v.author === "Alice" || v.author === "Bob"), top.slice(0, 3));
  check("history: a move reads 'Moved 1 footprint'", top.some((v) => v.summary === "Moved 1 footprint"), top.map((v) => v.summary));
  const old = s.history(N + 1, 20).versions;
  check("history: groups from before B1 show no author but their clientId", old.every((v) => v.author === null && v.clientId.length > 0), old.slice(0, 2));
  check("history: old groups get a summary from their ops", old.every((v) => /^(Edited|Deleted|Routed|Placed|Added) \d+ \w/.test(v.summary)), old.map((v) => v.summary));
  results.summaries = [...new Set([...top, ...old].map((v) => v.summary))];
  const [, pageMs] = timed(() => s.history(Math.floor(N / 2), 50));
  results.historyPageMs = pageMs;

  // ---- 5. Named versions
  s.nameVersion(10, "First pass", "Alice");
  s.nameVersion(10, "First pass, renamed", "Bob");
  s.nameVersion(N, "Before the upgrade", "Alice");
  s.nameVersion(N + 5, "After the upgrade", "Bob");
  check("names: remove", s.unnameVersion(N) && !s.unnameVersion(N));
  let threw = false;
  try {
    s.nameVersion(N + M + 99, "Future", "Alice");
  } catch {
    threw = true;
  }
  check("names: a seq the document has not reached is refused", threw);

  // ---- 6. Restore an old version (before the upgrade) as one client group
  const target = N - 3;
  const [restore, restoreMs] = timed(() => s.restoreOps(target));
  results.restore = { target, ops: restore.ops.length, ms: restoreMs };
  const client = core.loadBoardNamed(s.save().data, pro, `${meta.name}-restorer`);
  // As the page does: every op in one commit, captured as one group
  const r = J(core.collabApply(client, JSON.stringify(restore.ops), true)) as { ok: boolean; ops: CapturedOp[]; error?: string };
  if (!r.ok) throw new Error(`client apply of the restore failed: ${r.error}`);
  const captured = r.ops;
  const carol = joinAs(s, "Carol");
  send(s, carol, captured, { doc: id, seq: target, what: "Restore" });
  check("restore: the client's copy equals the server's", sha(core.collabSave(client)) === sha(s.save().data));
  core.freeBoard(client);
  // Every item as it was at the target: the saved files hold the same top-level items (a restored
  // item can sit elsewhere in the board's lists, so the order may differ). Item states of two separate
  // loads cannot be compared: KiCad gives a few sub-items without a stored UUID a new one per load.
  const then = s.save(target).data;
  const now = s.save().data;
  const topItems = (data: Uint8Array) => {
    const list: string[] = [];
    for (const line of Buffer.from(data).toString("utf8").split("\n").slice(1)) {
      if (/^\t\(/.test(line) || !list.length) list.push(line);
      else list[list.length - 1] += "\n" + line;
    }
    return list.sort();
  };
  const [a, b] = [topItems(then), topItems(now)];
  const inB = new Set(b);
  const inA = new Set(a);
  const onlyThen = a.filter((x) => !inB.has(x));
  const onlyNow = b.filter((x) => !inA.has(x));
  check(`restore: the board holds the same ${a.length} top-level items as the version restored`, !onlyThen.length && !onlyNow.length, {
    onlyThen: onlyThen.slice(0, 2).map((x) => x.slice(0, 300)),
    onlyNow: onlyNow.slice(0, 2).map((x) => x.slice(0, 300)),
  });
  results.restoreSameBytes = sha(now) === sha(then);
  const v = s.history(undefined, 1).versions[0];
  check("restore: listed as one version by its author", v.author === "Carol" && v.summary === `Restored version ${target}`, v);
  const endSeq = s.seq;
  const endSha = sha(s.save().data);
  store.close();

  // ---- Restart: names, seq and board survive
  const store2 = await openStore(afterDir);
  const s2 = await store2.session(id);
  check("restart: same seq and board", s2.seq === endSeq && sha(s2.save().data) === endSha, { seq: s2.seq });
  const names = s2.names().map((n) => [n.seq, n.name, n.by]);
  check(
    "restart: named versions survive",
    JSON.stringify(names) === JSON.stringify([[N + 5, "After the upgrade", "Bob"], [10, "First pass, renamed", "Bob"]]),
    names,
  );
  store2.close();
}

// ---- A torn last line (a crash mid-append) is cut, and the index follows
{
  const j = join(boardDir(afterDir), "journal.jsonl");
  const size = statSync(j).size;
  writeFileSync(j, readFileSync(j).subarray(0, size), { flag: "w" });
  writeFileSync(j, '{"seq":999999,"gid":"torn', { flag: "a" });
  const store = await openStore(afterDir);
  const s = await store.session(id);
  check("torn line: cut on open, the document opens at its last whole group", s.seq === N + M + 1 && statSync(j).size === size, { seq: s.seq });
  store.close();
}

writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 2));
const failed = checks.filter((c) => !c.ok);
log(`${checks.length - failed.length}/${checks.length} checks passed; results in ${join(out, "results.json")}`);
process.exit(failed.length ? 1 : 0);
