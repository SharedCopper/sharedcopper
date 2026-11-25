// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Where a document's history lives (B1): the op journal, the checkpoints rebuilds start from, and the
// names people give versions. Three small interfaces, so the session (session.ts) never touches a
// file, with one backend today (files in the document's directory, below) and an in-memory one for
// documents that have no directory (`--doc` without `--journal`, tests).
//
// They follow the hosted design (plans/accounts-hosting-parts.md: a Durable Object per document,
// its journal in DO SQLite): each method is one indexed SQLite statement there, and synchronous like
// the DO's `ctx.storage.sql`:
//
//   journal     (seq INTEGER PRIMARY KEY, gid TEXT UNIQUE, client_id TEXT, author TEXT,
//                base_seq INTEGER, at INTEGER, ops TEXT, source TEXT, summary TEXT)
//                append = INSERT; get = WHERE seq = ?; range = WHERE seq > ? AND seq <= ? ORDER BY seq
//   checkpoints (seq INTEGER PRIMARY KEY, data BLOB)   (seq 0: the base; the latest start-up
//                snapshot is the row with the highest seq; saves over SQLite's 2 MB row limit are
//                chunked, or kept in R2 through BlobStore with the key in the row)
//   names       (seq INTEGER PRIMARY KEY, name TEXT, by TEXT, at INTEGER)
//
// Nothing here holds a document's whole history in memory: the file journal keeps an index of line
// offsets (8 bytes per group, also on disk as journal.idx) and reads ranges on demand.
//
// File layout (in the document's directory, next to its meta.json):
//
//   journal.jsonl              one JSON line per accepted op group, seq 1..n (the source of truth;
//                              format unchanged since M2, so older data dirs open as they are)
//   journal.idx                the byte offset of each line, float64 LE (rebuilt from the journal
//                              when missing or behind, e.g. a data dir from before B1)
//   <base file>                the canonical save at seq 0 (base.kicad_pcb, sch/base.json)
//   checkpoints/<seq>.<ext>    permanent canonical saves every CHECKPOINT_EVERY groups
//   snapshot.json + snapshot-<seq>.<ext>   the newest save (start-up shortcut; replaced each time)
//   names.json                 named versions

import { appendFileSync, closeSync, existsSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ApplyOp, OpSource, VersionName } from "../../app/src/collab/protocol.ts";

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
  /** Append the next group (its seq must be last + 1). */
  append(entry: JournalEntry): void;
  get(seq: number): JournalEntry | undefined;
  /** The groups with after < seq <= upTo, in order, read as they are iterated. */
  range(after: number, upTo: number): Iterable<JournalEntry>;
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

/** Everything the session keeps of a document besides the document itself. */
export interface DocStorage {
  journal: JournalStore;
  checkpoints: CheckpointStore;
  names: VersionNameStore;
  /** A board's project files by seq (absent: a store in memory). */
  projectFiles?: ProjectFileStore;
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

function writeAtomic(path: string, data: string | Uint8Array) {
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
  private offsets = new Float64Array(1024);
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
    const log = opts.log ?? console.log;
    if (opts.restart && existsSync(path) && statSync(path).size) {
      this.cutTornTail(log);
      appendFileSync(path, JSON.stringify(opts.restart) + "\n");
      this.size = statSync(path).size;
      writeAtomic(this.idxPath, new Uint8Array(0));
      return;
    }
    this.open(log);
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
    }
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

  append(entry: JournalEntry) {
    if (entry.seq !== this.n + 1) throw new Error(`${this.path}: append seq ${entry.seq} after ${this.n}`);
    const line = Buffer.from(JSON.stringify(entry) + "\n", "utf8");
    appendFileSync(this.path, line);
    const off = new Float64Array([this.size]);
    this.push(this.size);
    this.size += line.length;
    appendFileSync(this.idxPath, new Uint8Array(off.buffer));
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

  /** @a ext: ".kicad_pcb" (a board) or ".json" (a schematic's sheet files); @a baseFile: the seq-0 save. */
  constructor(dir: string, opts: { ext: string; baseFile: string }) {
    this.dir = dir;
    this.ext = opts.ext;
    this.baseFile = opts.baseFile;
    const cps = join(dir, "checkpoints");
    const re = new RegExp(`^(\\d+)${opts.ext.replace(/\./g, "\\.")}$`);
    this.list = [0];
    if (existsSync(cps))
      for (const f of readdirSync(cps)) {
        const m = re.exec(f);
        if (m && Number(m[1]) > 0) this.list.push(Number(m[1]));
      }
    this.list.sort((a, b) => a - b);
  }

  seqs() {
    return this.list;
  }

  read(seq: number) {
    return readFileSync(seq === 0 ? join(this.dir, this.baseFile) : join(this.dir, "checkpoints", `${seq}${this.ext}`));
  }

  write(seq: number, data: Uint8Array) {
    if (seq <= 0 || this.list.includes(seq)) return;
    mkdirSync(join(this.dir, "checkpoints"), { recursive: true });
    writeAtomic(join(this.dir, "checkpoints", `${seq}${this.ext}`), data);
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

/** names.json in the document's directory. */
export class FileNameStore implements VersionNameStore {
  private readonly path: string;
  private names: VersionName[];

  constructor(path: string) {
    this.path = path;
    this.names = existsSync(path) ? ((JSON.parse(readFileSync(path, "utf8")) as { names: VersionName[] }).names ?? []) : [];
  }

  list() {
    return [...this.names].sort((a, b) => b.seq - a.seq);
  }

  set(v: VersionName) {
    this.names = [...this.names.filter((n) => n.seq !== v.seq), v];
    writeAtomic(this.path, JSON.stringify({ names: this.names }, null, 2));
  }

  remove(seq: number) {
    const before = this.names.length;
    this.names = this.names.filter((n) => n.seq !== seq);
    if (this.names.length === before) return false;
    writeAtomic(this.path, JSON.stringify({ names: this.names }, null, 2));
    return true;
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

/** A document directory's storage (layout at the top). */
export function fileDocStorage(dir: string, opts: { ext: string; baseFile: string; log?: (msg: string) => void }): DocStorage {
  return {
    journal: new FileJournalStore(join(dir, "journal.jsonl"), { log: opts.log }),
    checkpoints: new FileCheckpointStore(dir, opts),
    names: new FileNameStore(join(dir, "names.json")),
    projectFiles: new FileProjectFileStore(join(dir, "project-files")),
  };
}

// ---- Memory (documents without a directory; tests)

export class MemoryJournalStore implements JournalStore {
  private readonly entries: JournalEntry[] = [];

  get last() {
    return this.entries.length;
  }

  append(entry: JournalEntry) {
    if (entry.seq !== this.entries.length + 1) throw new Error(`append seq ${entry.seq} after ${this.entries.length}`);
    this.entries.push(entry);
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
