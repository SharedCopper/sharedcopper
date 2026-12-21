// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Where a document's history lives (B1): the op journal, the checkpoints rebuilds start from, and the
// names people give versions; with each group, what replaying it costs (B1c: the time its ops took to
// apply, which decides where checkpoints go). Three small interfaces, so the session (session.ts) never touches a
// file, with one backend today (files in the document's directory, below) and an in-memory one for
// documents that have no directory (`--doc` without `--journal`, tests).
//
// They follow the hosted design (plans/accounts-hosting-parts.md: a Durable Object per document,
// its journal in DO SQLite): each method is one indexed SQLite statement there, and synchronous like
// the DO's `ctx.storage.sql`:
//
//   journal     (seq INTEGER PRIMARY KEY, gid TEXT UNIQUE, client_id TEXT, author TEXT,
//                base_seq INTEGER, at INTEGER, ops TEXT, source TEXT, summary TEXT, apply_ms REAL)
//                append = INSERT; get = WHERE seq = ?; range = WHERE seq > ? AND seq <= ? ORDER BY seq;
//                cost = SELECT apply_ms WHERE seq = ?; setCost = UPDATE SET apply_ms = ? WHERE seq = ?;
//                costOf = SELECT TOTAL(apply_ms), COUNT(*) - COUNT(apply_ms) WHERE seq > ? AND seq <= ?
//   checkpoints (seq INTEGER PRIMARY KEY, data BLOB)   (seq 0: the base; the latest start-up
//                snapshot is the row with the highest seq; data gzip-compressed; saves still over
//                SQLite's 2 MB row limit are chunked, or kept in R2 through BlobStore with the key in
//                the row)
//   names       (seq INTEGER PRIMARY KEY, name TEXT, by TEXT, at INTEGER)
//
// Nothing here holds a document's whole history in memory: the file journal keeps an index of line
// offsets (8 bytes per group, also on disk as journal.idx) and the groups' costs (4 bytes each, on
// disk as journal.cost), and reads ranges on demand.
//
// File layout (in the document's directory):
//
//   journal.jsonl              one JSON line per accepted op group, seq 1..n (the source of truth;
//                              format unchanged since M2, so older data dirs open as they are)
//   journal.idx                the byte offset of each line, float64 LE (rebuilt from the journal
//                              when missing or behind, e.g. a data dir from before B1)
//   journal.cost               each group's cost (ms to apply its ops), float32 LE, NaN where not
//                              measured yet (groups from before B1c, until a rebuild replays them)
//   <base file>                the canonical save at seq 0 (base.kicad_pcb, sch/base.json)
//   checkpoints/<seq>.<ext>.gz permanent canonical saves, gzip-compressed (B1c), where the session's
//                              rule puts them (session.ts: at most CHECKPOINT_EVERY groups apart, and
//                              once the groups since the last cost CHECKPOINT_REPLAY_MS to replay);
//   checkpoints/<seq>.<ext>    the same, uncompressed, as written before B1c
//   snapshot.json + snapshot-<seq>.<ext>   the newest save (start-up shortcut; replaced each time)
//
// Version names are metadata: they are in the server's database (db.ts; DbNameStore below).

import { appendFileSync, closeSync, existsSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { AgentProposal, ApplyOp, OpSource, VersionName } from "../../app/src/collab/protocol.ts";
import type { MetaDb } from "./db.ts";

/** One accepted op group, as journaled (one line of journal.jsonl). */
export interface JournalEntry {
  seq: number;
  gid: string;
  clientId: string;
  /** Who made it: the peer's display name at the time, or "Automatic" for a job's group.
   *  Absent in entries written before B1 (the history shows the clientId). */
  author?: string;
  baseSeq: number;
  at: number;
  ops: ApplyOp[];
  /** Another document's state the group was computed from (Update PCB from Schematic: the
   *  project's schematic and its seq), or this document's own earlier seq (a restore). */
  source?: OpSource;
  /** What the group did, from its captured ops ("Moved 3 footprints"). Absent before B1: the
   *  history derives it from the ops then (history.ts). */
  summary?: string;
}

export interface JournalStore {
  /** The newest seq (0: no groups yet). */
  readonly last: number;
  /** Append the next group (its seq must be last + 1), with its cost if measured. */
  append(entry: JournalEntry, costMs?: number): void;
  get(seq: number): JournalEntry | undefined;
  /** The groups with after < seq <= upTo, in order, read as they are iterated. */
  range(after: number, upTo: number): Iterable<JournalEntry>;
  /** What replaying group @a seq costs (B1c): the ms its ops took to apply, measured when it was
   *  accepted or first replayed; undefined if not measured yet (groups from before B1c). */
  cost(seq: number): number | undefined;
  /** Record group @a seq's cost. */
  setCost(seq: number, ms: number): void;
  /** The groups with after < seq <= upTo: their measured costs summed, and how many have none. */
  costOf(after: number, upTo: number): { ms: number; unknown: number };
}

export interface CheckpointStore {
  /** The seqs with a permanent checkpoint, ascending; 0 (the base) is always first. */
  seqs(): readonly number[];
  /** A checkpoint's canonical save (seq 0: the base). */
  read(seq: number): Uint8Array;
  /** Keep a canonical save at @a seq for good. */
  write(seq: number, data: Uint8Array): void;
  /** The newest start-up snapshot's seq, if any, and a way to read it. */
  latest(): { seq: number; data: () => Uint8Array } | undefined;
  /** Replace the start-up snapshot. */
  writeLatest(seq: number, data: Uint8Array): void;
}

/** A version someone named. Any user can name, rename or unname any seq. */
export type { VersionName };

export interface VersionNameStore {
  list(): VersionName[];
  /** Add or rename. */
  set(v: VersionName): void;
  remove(seq: number): boolean;
}

/**
 * A board's project file (.kicad_pro) after each group that changed it (B3a: the "project-file"
 * item). A board's canonical save is its .kicad_pcb, which holds no design rules or net classes, so
 * a rebuild at seq N loads its checkpoint with the project file as it was at N: the newest entry at
 * or below N, else the upload's. Entries are derived from the journal (the group's op holds the same
 * text): the session writes one when it records such a group, and again when it replays one.
 */
export interface ProjectFileStore {
  /** The seqs with an entry, ascending. */
  seqs(): readonly number[];
  read(seq: number): Uint8Array;
  /** Write (or replace) the entry at @a seq. */
  write(seq: number, data: Uint8Array): void;
  remove(seq: number): void;
}

/** An agent's proposal as kept (AgentProposal, with what it applies and what it was made against). */
export interface StoredProposal extends AgentProposal {
  ops: ApplyOp[];
  /** Each item it touches as it was when proposed (model.fingerprint; "" absent): accepting needs them unchanged. */
  base: Record<string, string>;
}

/** A document's agent proposals (B5 review), newest last. */
export interface ProposalStore {
  list(): StoredProposal[];
  /** Add or replace (by id). */
  put(p: StoredProposal): void;
}

/** Everything the session keeps of a document besides the document itself. */
export interface DocStorage {
  journal: JournalStore;
  checkpoints: CheckpointStore;
  names: VersionNameStore;
  /** Agents' proposals (absent: a store in memory). */
  proposals?: ProposalStore;
  /** A board's project files by seq (absent: a store in memory). */
  projectFiles?: ProjectFileStore;
}

/** costOf() over costs indexed by seq - 1 (NaN: not measured), @a n of them. */
function sumCosts(costs: ArrayLike<number>, n: number, after: number, upTo: number) {
  let ms = 0;
  let unknown = 0;
  for (let i = Math.max(0, after); i < Math.min(upTo, n); i++) {
    const c = costs[i];
    if (Number.isNaN(c)) unknown++;
    else ms += c;
  }
  return { ms, unknown };
}

/** The largest checkpoint seq <= @a seq (binary search over ascending seqs). */
export function checkpointAtOrBelow(seqs: readonly number[], seq: number) {
  let lo = 0;
  let hi = seqs.length - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (seqs[mid] <= seq) {
      best = seqs[mid];
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best;
}

export function writeAtomic(path: string, data: string | Uint8Array) {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

// ---- Files

/** Reading budget per chunk of a range (several groups per read, never one huge read). */
const RANGE_CHUNK_BYTES = 8 << 20;
const NL = 0x0a;

/**
 * journal.jsonl with its offset index. On open: a torn last line (a crash mid-append) is cut off; the
 * index is checked against the journal and extended (or rebuilt) from it; a restart marker (`--doc`
 * runs without `--resume`) begins a new history, as it always did.
 */
export class FileJournalStore implements JournalStore {
  readonly path: string;
  private readonly idxPath: string;
  private readonly costPath: string;
  private offsets = new Float64Array(1024);
  /** Each group's cost by seq - 1 (NaN: not measured), as long as offsets. */
  private costs = new Float32Array(1024).fill(NaN);
  private n = 0;
  /** Bytes of the journal up to the end of its last complete line. */
  private size = 0;

  /**
   * @a restart: begin a new history (a `--doc` run without `--resume`): a restart marker is appended
   * and the index emptied, so a later resume replays only what follows it.
   */
  constructor(path: string, opts: { restart?: Record<string, unknown>; log?: (msg: string) => void } = {}) {
    this.path = path;
    this.idxPath = path.replace(/\.jsonl$/, "") + ".idx";
    this.costPath = path.replace(/\.jsonl$/, "") + ".cost";
    const log = opts.log ?? console.log;
    if (opts.restart && existsSync(path) && statSync(path).size) {
      this.cutTornTail(log);
      appendFileSync(path, JSON.stringify(opts.restart) + "\n");
      this.size = statSync(path).size;
      writeAtomic(this.idxPath, new Uint8Array(0));
      writeAtomic(this.costPath, new Uint8Array(0));
      return;
    }
    this.open(log);
    this.openCosts();
  }

  /**
   * journal.cost, made as long as the journal: cut where it runs past it (the journal lost a torn
   * line, or a restart began a new history) and padded with NaN where it falls short (a data dir from
   * before B1c, or a crash between the journal's append and the cost's).
   */
  private openCosts() {
    if (existsSync(this.costPath)) {
      const raw = readFileSync(this.costPath);
      const have = Math.min(Math.floor(raw.length / 4), this.n);
      this.costs.set(new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + have * 4)));
      if (raw.length === this.n * 4) return;
    }
    writeAtomic(this.costPath, new Uint8Array(this.costs.buffer, 0, this.n * 4));
  }

  get last() {
    return this.n;
  }

  /** Cut a torn last line (no newline: the process died mid-append); returns the journal's size. */
  private cutTornTail(log: (msg: string) => void) {
    const total = statSync(this.path).size;
    if (!total) return 0;
    const fd = openSync(this.path, "r+");
    try {
      const buf = Buffer.alloc(Math.min(total, 1 << 16));
      let end = total;
      // Find the last newline, reading backwards
      while (end > 0) {
        const start = Math.max(0, end - buf.length);
        const len = end - start;
        readSync(fd, buf, 0, len, start);
        const i = buf.subarray(0, len).lastIndexOf(NL);
        if (i >= 0) {
          const keep = start + i + 1;
          if (keep !== total) {
            ftruncateSync(fd, keep);
            log(`${this.path}: cut a torn last line (${total - keep} bytes, a crash mid-append)`);
          }
          return keep;
        }
        end = start;
      }
      ftruncateSync(fd, 0);
      log(`${this.path}: cut a torn only line (${total} bytes)`);
      return 0;
    } finally {
      closeSync(fd);
    }
  }

  private push(offset: number) {
    if (this.n === this.offsets.length) {
      const grown = new Float64Array(this.offsets.length * 2);
      grown.set(this.offsets);
      this.offsets = grown;
      const costs = new Float32Array(grown.length).fill(NaN);
      costs.set(this.costs);
      this.costs = costs;
    }
    this.costs[this.n] = NaN;
    this.offsets[this.n++] = offset;
  }

  private open(log: (msg: string) => void) {
    if (!existsSync(this.path)) {
      if (existsSync(this.idxPath)) writeAtomic(this.idxPath, new Uint8Array(0));
      return;
    }
    this.size = this.cutTornTail(log);
    // The index as far as it agrees with the journal
    let scanFrom = 0;
    if (existsSync(this.idxPath)) {
      const raw = readFileSync(this.idxPath);
      const count = Math.floor(raw.length / 8);
      const view = new DataView(raw.buffer, raw.byteOffset, count * 8);
      for (let i = 0; i < count; i++) {
        const off = view.getFloat64(i * 8, true);
        if (!(off >= 0 && off < this.size) || (i > 0 && off <= this.offsets[i - 1])) break;
        this.push(off);
      }
      // The last indexed line must be that seq; otherwise the index is not this journal's
      if (this.n) {
        const lastLine = this.readLine(this.n - 1);
        let ok = false;
        try {
          ok = (JSON.parse(lastLine.text) as { seq?: number }).seq === this.n;
        } catch {
          ok = false;
        }
        if (ok) scanFrom = lastLine.end;
        else this.n = 0;
      }
    }
    const indexed = this.n;
    this.scan(scanFrom);
    if (this.n !== indexed || !existsSync(this.idxPath) || statSync(this.idxPath).size !== this.n * 8) {
      writeAtomic(this.idxPath, new Uint8Array(this.offsets.buffer, 0, this.n * 8));
      if (this.n !== indexed) log(`${this.path}: indexed ${this.n - indexed} group(s) (${this.n} in all)`);
    }
  }

  /** Index the lines from byte @a from to the end of the journal. */
  private scan(from: number) {
    const fd = openSync(this.path, "r");
    try {
      const buf = Buffer.alloc(RANGE_CHUNK_BYTES);
      let pos = from;
      let carry: Buffer | null = null;
      let lineStart = from;
      while (pos < this.size) {
        const len = readSync(fd, buf, 0, Math.min(buf.length, this.size - pos), pos);
        let chunk = buf.subarray(0, len);
        if (carry) chunk = Buffer.concat([carry, chunk]);
        const chunkStart = pos - (carry?.length ?? 0);
        let i = 0;
        for (;;) {
          const nl = chunk.indexOf(NL, i);
          if (nl < 0) break;
          this.line(chunk.subarray(i, nl), lineStart);
          i = nl + 1;
          lineStart = chunkStart + i;
        }
        // A line longer than what is left of the chunk continues in the next read
        carry = i < chunk.length ? Buffer.from(chunk.subarray(i)) : null;
        pos += len;
      }
    } finally {
      closeSync(fd);
    }
  }

  /** One line found by the scan: a group (indexed), or a restart marker (a new history begins). */
  private line(text: Buffer, offset: number) {
    if (!text.length) return;
    const head = text.subarray(0, 24).toString("latin1");
    const m = /^\{"seq":(\d+),/.exec(head);
    let seq: number | null = m ? Number(m[1]) : null;
    if (seq === null) {
      const e = JSON.parse(text.toString("utf8")) as { seq?: number };
      seq = typeof e.seq === "number" ? e.seq : null;
    }
    if (seq === null) {
      this.n = 0; // restart marker
      return;
    }
    if (seq !== this.n + 1) throw new Error(`${this.path}: seq ${seq} after ${this.n} at byte ${offset}`);
    this.push(offset);
  }

  private endOf(i: number) {
    return i + 1 < this.n ? this.offsets[i + 1] : this.size;
  }

  /** Line @a i (seq i + 1) and where it ends (after its newline). */
  private readLine(i: number) {
    const start = this.offsets[i];
    let end = this.endOf(i);
    const fd = openSync(this.path, "r");
    try {
      if (i + 1 >= this.n) {
        // The last indexed line during open: its end is not known yet
        const buf = Buffer.alloc(1 << 16);
        let pos = start;
        const parts: Buffer[] = [];
        for (;;) {
          const len = readSync(fd, buf, 0, Math.min(buf.length, this.size - pos), pos);
          if (!len) break;
          const nl = buf.subarray(0, len).indexOf(NL);
          if (nl >= 0) {
            parts.push(Buffer.from(buf.subarray(0, nl)));
            pos += nl + 1;
            break;
          }
          parts.push(Buffer.from(buf.subarray(0, len)));
          pos += len;
        }
        end = pos;
        return { text: Buffer.concat(parts).toString("utf8"), end };
      }
      const buf = Buffer.alloc(end - start);
      readSync(fd, buf, 0, buf.length, start);
      return { text: buf.toString("utf8"), end };
    } finally {
      closeSync(fd);
    }
  }

  append(entry: JournalEntry, costMs?: number) {
    if (entry.seq !== this.n + 1) throw new Error(`${this.path}: append seq ${entry.seq} after ${this.n}`);
    const line = Buffer.from(JSON.stringify(entry) + "\n", "utf8");
    appendFileSync(this.path, line);
    const off = new Float64Array([this.size]);
    this.push(this.size);
    this.size += line.length;
    appendFileSync(this.idxPath, new Uint8Array(off.buffer));
    this.costs[this.n - 1] = costMs ?? NaN;
    appendFileSync(this.costPath, new Uint8Array(this.costs.buffer, (this.n - 1) * 4, 4));
  }

  cost(seq: number) {
    if (!Number.isInteger(seq) || seq < 1 || seq > this.n) return undefined;
    const c = this.costs[seq - 1];
    return Number.isNaN(c) ? undefined : c;
  }

  setCost(seq: number, ms: number) {
    if (!Number.isInteger(seq) || seq < 1 || seq > this.n) throw new Error(`${this.path}: no seq ${seq} to cost`);
    this.costs[seq - 1] = ms;
    const fd = openSync(this.costPath, "r+");
    try {
      writeSync(fd, new Uint8Array(this.costs.buffer, (seq - 1) * 4, 4), 0, 4, (seq - 1) * 4);
    } finally {
      closeSync(fd);
    }
  }

  costOf(after: number, upTo: number) {
    return sumCosts(this.costs, this.n, after, upTo);
  }

  get(seq: number): JournalEntry | undefined {
    if (!Number.isInteger(seq) || seq < 1 || seq > this.n) return undefined;
    return this.parse(this.readLine(seq - 1).text, seq);
  }

  private parse(text: string, seq: number) {
    const e = JSON.parse(text) as JournalEntry;
    if (e.seq !== seq) throw new Error(`${this.path}: expected seq ${seq}, read ${e.seq}`);
    return e;
  }

  *range(after: number, upTo: number): Iterable<JournalEntry> {
    let i = Math.max(0, after);
    const last = Math.min(upTo, this.n);
    if (i >= last) return;
    const fd = openSync(this.path, "r");
    try {
      while (i < last) {
        // Whole lines, as many as fit the chunk budget (at least one)
        const start = this.offsets[i];
        let j = i + 1;
        while (j < last && this.endOf(j) - start <= RANGE_CHUNK_BYTES) j++;
        const end = this.endOf(j - 1);
        const buf = Buffer.alloc(end - start);
        readSync(fd, buf, 0, buf.length, start);
        for (let k = i; k < j; k++) {
          const a = this.offsets[k] - start;
          const b = this.endOf(k) - start - 1; // without the newline
          yield this.parse(buf.toString("utf8", a, b), k + 1);
        }
        i = j;
      }
    } finally {
      closeSync(fd);
    }
  }
}

/** Checkpoints and the start-up snapshot as files in the document's directory (layout at the top). */
export class FileCheckpointStore implements CheckpointStore {
  private readonly dir: string;
  private readonly ext: string;
  private readonly baseFile: string;
  private readonly list: number[];
  /** The checkpoints written before B1c, uncompressed. */
  private readonly plain = new Set<number>();

  /** @a ext: ".kicad_pcb" (a board) or ".json" (a schematic's sheet files); @a baseFile: the seq-0 save. */
  constructor(dir: string, opts: { ext: string; baseFile: string }) {
    this.dir = dir;
    this.ext = opts.ext;
    this.baseFile = opts.baseFile;
    const cps = join(dir, "checkpoints");
    const re = new RegExp(`^(\\d+)${opts.ext.replace(/\./g, "\\.")}(\\.gz)?$`);
    const seqs = new Set<number>();
    if (existsSync(cps))
      for (const f of readdirSync(cps)) {
        const m = re.exec(f);
        if (!m || !(Number(m[1]) > 0)) continue;
        seqs.add(Number(m[1]));
        if (!m[2]) this.plain.add(Number(m[1]));
      }
    this.list = [0, ...[...seqs].sort((a, b) => a - b)];
  }

  seqs() {
    return this.list;
  }

  private file(seq: number) {
    return join(this.dir, "checkpoints", `${seq}${this.ext}${this.plain.has(seq) ? "" : ".gz"}`);
  }

  read(seq: number) {
    if (seq === 0) return readFileSync(join(this.dir, this.baseFile));
    const data = readFileSync(this.file(seq));
    return this.plain.has(seq) ? data : gunzipSync(data);
  }

  write(seq: number, data: Uint8Array) {
    if (seq <= 0 || this.list.includes(seq)) return;
    mkdirSync(join(this.dir, "checkpoints"), { recursive: true });
    // Level 1: on vme-wren's 70.6 MB save, 0.4 s and 3.05x (level 6: 0.9 s, 3.36x); the save is written
    // while the group's sender waits (docs/build/b1b-results.md, B1c)
    writeAtomic(this.file(seq), gzipSync(data, { level: 1 }));
    this.list.push(seq);
    this.list.sort((a, b) => a - b);
  }

  latest() {
    const meta = join(this.dir, "snapshot.json");
    if (!existsSync(meta)) return undefined;
    const { seq, file } = JSON.parse(readFileSync(meta, "utf8")) as { seq: number; file: string };
    const path = join(this.dir, file);
    return existsSync(path) ? { seq, data: () => readFileSync(path) } : undefined;
  }

  writeLatest(seq: number, data: Uint8Array) {
    const file = `snapshot-${seq}${this.ext}`;
    writeAtomic(join(this.dir, file), data);
    writeAtomic(join(this.dir, "snapshot.json"), JSON.stringify({ seq, file, at: Date.now() }));
    const re = new RegExp(`^snapshot-\\d+${this.ext.replace(/\./g, "\\.")}$`);
    for (const f of readdirSync(this.dir)) if (re.test(f) && f !== file) unlinkSync(join(this.dir, f));
  }
}

/** A document's names in the server's metadata database (db.ts: version_names). */
export class DbNameStore implements VersionNameStore {
  private readonly db: MetaDb;
  private readonly doc: string;

  constructor(db: MetaDb, doc: string) {
    this.db = db;
    this.doc = doc;
  }

  list() {
    return this.db.names(this.doc);
  }

  set(v: VersionName) {
    this.db.setName(this.doc, v);
  }

  remove(seq: number) {
    return this.db.removeName(this.doc, seq);
  }
}

/** project-files/<seq>.kicad_pro in the document's directory. */
export class FileProjectFileStore implements ProjectFileStore {
  private readonly dir: string;
  private readonly list: number[] = [];

  constructor(dir: string) {
    this.dir = dir;
    if (existsSync(dir))
      for (const f of readdirSync(dir)) {
        const m = /^(\d+)\.kicad_pro$/.exec(f);
        if (m) this.list.push(Number(m[1]));
      }
    this.list.sort((a, b) => a - b);
  }

  seqs() {
    return this.list;
  }

  read(seq: number) {
    return readFileSync(join(this.dir, `${seq}.kicad_pro`));
  }

  write(seq: number, data: Uint8Array) {
    mkdirSync(this.dir, { recursive: true });
    writeAtomic(join(this.dir, `${seq}.kicad_pro`), data);
    if (!this.list.includes(seq)) {
      this.list.push(seq);
      this.list.sort((a, b) => a - b);
    }
  }

  remove(seq: number) {
    const i = this.list.indexOf(seq);
    if (i < 0) return;
    unlinkSync(join(this.dir, `${seq}.kicad_pro`));
    this.list.splice(i, 1);
  }
}

/** A document directory's storage (layout at the top), with its version names in @a names. */
export function fileDocStorage(dir: string, opts: { ext: string; baseFile: string; names: VersionNameStore; log?: (msg: string) => void }): DocStorage {
  return {
    journal: new FileJournalStore(join(dir, "journal.jsonl"), { log: opts.log }),
    checkpoints: new FileCheckpointStore(dir, opts),
    names: opts.names,
    projectFiles: new FileProjectFileStore(join(dir, "project-files")),
    proposals: new FileProposalStore(join(dir, "proposals.json")),
  };
}

/** Proposals answered more than this long ago are dropped (their result is in the history). */
const KEEP_ANSWERED_MS = 30 * 24 * 3600 * 1000;

/** A document directory's proposals: one JSON file, rewritten atomically. */
export class FileProposalStore implements ProposalStore {
  private readonly path: string;
  private items: StoredProposal[] | null = null;

  constructor(path: string) {
    this.path = path;
  }

  list() {
    this.items ??= existsSync(this.path) ? (JSON.parse(readFileSync(this.path, "utf8")) as StoredProposal[]) : [];
    return this.items;
  }

  put(p: StoredProposal) {
    const now = Date.now();
    const items = this.list().filter((x) => x.id !== p.id && !(x.decided && now - x.decided.at > KEEP_ANSWERED_MS));
    items.push(p);
    this.items = items;
    writeAtomic(this.path, JSON.stringify(items));
  }
}

export class MemoryProposalStore implements ProposalStore {
  private items: StoredProposal[] = [];

  list() {
    return this.items;
  }

  put(p: StoredProposal) {
    this.items = [...this.items.filter((x) => x.id !== p.id), p];
  }
}

/** Write a new document's seq-0 base (its checkpoint 0) into its directory. */
export function writeFileDocBase(dir: string, baseFile: string, data: Uint8Array) {
  mkdirSync(dir, { recursive: true });
  writeAtomic(join(dir, baseFile), data);
}

/** Whether a document directory has its base yet. */
export const hasFileDocBase = (dir: string, baseFile: string) => existsSync(join(dir, baseFile));

/** The newest seq of a document's journal (0: none yet), without opening the document. */
export const fileJournalLast = (dir: string, log?: (msg: string) => void) =>
  existsSync(join(dir, "journal.jsonl")) ? new FileJournalStore(join(dir, "journal.jsonl"), { log }).last : 0;

/** When a document's journal was last written (ms), or null: nothing in it yet. */
export const fileJournalChanged = (dir: string) => {
  const st = statSync(join(dir, "journal.jsonl"), { throwIfNoEntry: false });
  return st?.size ? st.mtimeMs : null;
};

// ---- Memory (documents without a directory; tests)

export class MemoryJournalStore implements JournalStore {
  private readonly entries: JournalEntry[] = [];
  private readonly costs: number[] = [];

  get last() {
    return this.entries.length;
  }

  append(entry: JournalEntry, costMs?: number) {
    if (entry.seq !== this.entries.length + 1) throw new Error(`append seq ${entry.seq} after ${this.entries.length}`);
    this.entries.push(entry);
    this.costs.push(costMs ?? NaN);
  }

  cost(seq: number) {
    const c = this.costs[seq - 1];
    return c === undefined || Number.isNaN(c) ? undefined : c;
  }

  setCost(seq: number, ms: number) {
    if (!Number.isInteger(seq) || seq < 1 || seq > this.entries.length) throw new Error(`no seq ${seq} to cost`);
    this.costs[seq - 1] = ms;
  }

  costOf(after: number, upTo: number) {
    return sumCosts(this.costs, this.costs.length, after, upTo);
  }

  get(seq: number) {
    return this.entries[seq - 1];
  }

  *range(after: number, upTo: number) {
    for (let s = Math.max(0, after) + 1; s <= Math.min(upTo, this.entries.length); s++) yield this.entries[s - 1];
  }
}

export class MemoryCheckpointStore implements CheckpointStore {
  private readonly saves = new Map<number, Uint8Array>();
  private readonly list = [0];
  private snap: { seq: number; data: Uint8Array } | undefined;

  constructor(base: Uint8Array) {
    this.saves.set(0, base);
  }

  seqs() {
    return this.list;
  }

  read(seq: number) {
    const d = this.saves.get(seq);
    if (!d) throw new Error(`no checkpoint at seq ${seq}`);
    return d;
  }

  write(seq: number, data: Uint8Array) {
    if (seq <= 0 || this.saves.has(seq)) return;
    this.saves.set(seq, data);
    this.list.push(seq);
    this.list.sort((a, b) => a - b);
  }

  latest() {
    const snap = this.snap;
    return snap && { seq: snap.seq, data: () => snap.data };
  }

  writeLatest(seq: number, data: Uint8Array) {
    this.snap = { seq, data };
  }
}

export class MemoryProjectFileStore implements ProjectFileStore {
  private readonly files = new Map<number, Uint8Array>();

  seqs() {
    return [...this.files.keys()].sort((a, b) => a - b);
  }

  read(seq: number) {
    const d = this.files.get(seq);
    if (!d) throw new Error(`no project file at seq ${seq}`);
    return d;
  }

  write(seq: number, data: Uint8Array) {
    this.files.set(seq, data);
  }

  remove(seq: number) {
    this.files.delete(seq);
  }
}

export class MemoryNameStore implements VersionNameStore {
  private names: VersionName[] = [];

  list() {
    return [...this.names].sort((a, b) => b.seq - a.seq);
  }

  set(v: VersionName) {
    this.names = [...this.names.filter((n) => n.seq !== v.seq), v];
  }

  remove(seq: number) {
    const before = this.names.length;
    this.names = this.names.filter((n) => n.seq !== seq);
    return this.names.length !== before;
  }
}
