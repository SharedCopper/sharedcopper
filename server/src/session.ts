// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One open document: the canonical board, or a project's schematic (model.ts), in the server's own
// copy of the core, the sequence number, the op journal, connected clients and their presence. Rules (docs/design/collab-protocol.md):
//
//  - every accepted op group gets the next seq; groups are all-or-nothing
//  - validation (in the core, CollabApply): an add needs an unused KIID (children included), a
//    modify/remove needs a live top-level item: an edit of something deleted meanwhile is rejected
//  - a modify whose item another client changed after the group's baseSeq is merged per property
//    (only the properties the op changed are applied, from its after-state) when the op's property
//    list is complete; otherwise the whole item is replaced (last writer wins per item)
//  - the broadcast carries the canonical result (the item as the server holds it after applying),
//    so every client converges on the server's state
//  - presence is relayed, never journaled
//  - a client that reconnects says where it was (hello.resume): if that point is in this history,
//    it gets the current state of what changed since and which of its unacknowledged groups were
//    already sequenced, instead of the whole board; a group's gid is sequenced at most once
//  - a deleted document tells its clients (`deleted`) and closes their sockets with CLOSE_DELETED
//  - a client whose access changes while connected (doc-host.ts recheck) is told: `access` when it may now only
//    watch (or edit again), `revoked` and its socket closed with CLOSE_NO_ACCESS when it may no longer read
//  - history (B1): the journal, checkpoints and version names live behind DocStorage (journal.ts)
//    and are read on demand; the session keeps only a window of recent groups in memory. Any seq is
//    rebuilt from the nearest checkpoint at or below it. A restore is the target seq's state applied
//    as one new group by the client that asked, so it is sequenced, broadcast and undone like any edit
//  - checkpoints (B1c): every group's cost (the time its ops take to apply) is measured when it is
//    accepted or first replayed and kept with the journal; a checkpoint is kept once the groups since
//    the last one cost checkpointReplayMs to replay, or checkpointEvery groups after it, whichever is
//    first, live or during a rebuild (old ranges get theirs the first time a rebuild passes there).
//    Measured costs also choose between walking a rebuilt version forward and loading another save

import { randomUUID } from "node:crypto";
import type { WebSocket } from "ws";
import type {
  ApplyOp,
  AutorouteOptions,
  AutorouteProgress,
  AutorouteResult,
  Box,
  CanonicalOp,
  CapturedOp,
  ClientMessage,
  DiffItem,
  DrcResult,
  ErcResult,
  HistoryPlan,
  AgentProposal,
  McadNotice,
  NetChange,
  OpSource,
  Peer,
  PlanConflict,
  PlanRequest,
  PresenceState,
  ResumeFrom,
  ServerMessage,
} from "../../app/src/collab/protocol.ts";
import type { ModuleFile } from "../../chips/check.ts";
import type { ExportReport, KiCadCore } from "./core.ts";
import { followsFrom } from "./derived.ts";
import { ItemHistory } from "./item-history.ts";
import { AUTO_FILL, FILL_AUTHOR, lowerFirst, OWN_SOURCE_WHATS, summaryOf, versionOf, type VersionInfo } from "./history.ts";
import type { BoardFiles, DrcJob, Jobs, JobsetEntry, JobsetJob, JobsetJobResult, PcbExportOptions, PcbExportResult, PinMapResult, SchematicFiles, SchExportKind, SchExportResult } from "./jobs.ts";
import { AutorouteCancelled, type BoardSwap, type Router, type SesImport } from "./router/router.ts";
import { checkpointAtOrBelow, MemoryProjectFileStore, MemoryProposalStore, type DocStorage, type JournalEntry, type ProjectFileStore, type ProposalStore, type StoredProposal, type VersionName } from "./journal.ts";
import { boardAmong, sheetsAmong } from "./compare-file.ts";
import { matchByPlace } from "./import.ts";
import { mergeProjectFile } from "./project-json.ts";
import { BoardModel, decodeSheets, encodeSheets, PROJECT_FILE_KIID, PROJECT_PIECE_KIIDS, SchematicModel, LibraryModel, type DocModel, type ItemSummary } from "./model.ts";
import type { DeletedItem } from "./trash.ts";

export type { JournalEntry } from "./journal.ts";

/** The WebSocket close code for a deleted document (the client stops reconnecting). The client's
 *  copy is in app/src/collab/session.ts (the protocol module is shared as types only). */
export const CLOSE_DELETED = 4410;

/** The WebSocket close code for a connection that may no longer read its document (removed from the org, signed
 *  out, the repo made private): the client stops reconnecting. The client's copy is in app/src/collab/session.ts. */
export const CLOSE_NO_ACCESS = 4403;

/** Groups kept in memory for the concurrency rule, resent-gid checks and resumes; older ones are
 *  read from the journal when needed. */
const RECENT_GROUPS = 2048;
/** Zones that edits left stale are filled once no edit has left any for this long, or this long after the first did. */
const FILL_QUIET_MS = 400;
const FILL_MAX_WAIT_MS = 3000;

type JobMessage = Extract<ServerMessage, { t: "job" }>;

/** The longest version name. */
export const MAX_NAME = 100;

/** A schematic item's properties and fields (the core's schItemProperties; the app's SchProperties). */
export interface SchItemProperties {
  ok: boolean;
  kiid: string;
  class: string;
  description: string;
  properties: { name: string; value: unknown }[];
  fields?: { name: string; text: string; visible: boolean; mandatory: boolean }[];
}

interface Client {
  ws: WebSocket;
  peer: Peer;
  presence: PresenceState;
  /** It may only watch: its ops are rejected (doc-host.ts), and a job it started commits nothing. */
  readOnly: boolean;
  /** Whether it may still edit, asked fresh (its session, its role) when a job it started is about to commit. */
  mayWrite: () => Promise<boolean>;
}

/** A group in the recent window: who changed which items. */
interface RecentGroup {
  seq: number;
  gid: string;
  clientId: string;
  kiids: string[];
}

const b64 = (u8: Uint8Array) => Buffer.from(u8).toString("base64");

/** How long and how many plans' result boards are kept (GET .../history/plans/<id>/board). */
const PLAN_KEEP_MS = 10 * 60_000;
const PLANS_KEPT = 8;
/** How long a version a plan rebuilt is kept for the next plan. */
const PLAN_SPARE_MS = 2 * 60_000;
/** The default for checkpointReplayMs: a checkpoint once the groups since the last cost this long
 *  to replay (ms). */
export const CHECKPOINT_REPLAY_MS = 1000;

/** Do two boxes [x, y, w, h] overlap (touching counts)? */
const intersects = (a: Box, b: Box) => a[0] <= b[0] + b[2] && b[0] <= a[0] + a[2] && a[1] <= b[1] + b[3] && b[1] <= a[1] + a[3];

const union = (a: Box | null, b: Box): Box => {
  if (!a) return [...b];
  const x0 = Math.min(a[0], b[0]);
  const y0 = Math.min(a[1], b[1]);
  return [x0, y0, Math.max(a[0] + a[2], b[0] + b[2]) - x0, Math.max(a[1] + a[3], b[1] + b[3]) - y0];
};

const labelled = (i: ItemSummary | null | undefined) => ({ type: i?.type ?? "", label: i?.label ?? "Item", ...(i?.sheet ? { sheet: i.sheet } : {}) });

/** An item a plan changes: @a before and @a after are the item on each side (null: not there). */
function diffItem(kiid: string, before: ItemSummary | null, after: ItemSummary | null): DiffItem {
  const d: DiffItem = { kiid, change: !before ? "added" : !after ? "removed" : "changed", ...labelled(after ?? before) };
  if (before?.bbox) d.before = before.bbox;
  if (after?.bbox) d.after = after.bbox;
  if (before?.net !== undefined) d.netBefore = before.net;
  if (after?.net !== undefined) d.netAfter = after.net;
  return d;
}

/** The same from @a before (the item as it was, or a board) to the board @a after, with whether it only follows from others. */
function diffBetween(m: DocModel, kiid: string, before: number | { state: { state: string } | null; info: ItemSummary | null }, after: number): DiffItem {
  const was = typeof before === "number" ? { state: m.stateOf(before, kiid), info: m.info(before, kiid) } : before;
  const d = diffItem(kiid, was.info, m.info(after, kiid));
  const follows = d.type === "ZONE" ? followsFrom(was.state?.state, m.stateOf(after, kiid)?.state) : undefined;
  return follows ? { ...d, follows } : d;
}

/** A document as it is saved, with a board's project file. */
export interface SavedDoc {
  data: Uint8Array;
  pro: Uint8Array | null;
}

/**
 * What another document (a copy of this one, or what this one is a copy of) has to bring into it: its saves, as this
 * document's project has them (its name in them), and what changed there in between.
 */
export interface TheirChanges {
  /** What the group names as its source: the document, and its version now. */
  source: OpSource;
  now: SavedDoc;
  /**
   * From where both had the same on: the items changed there since. After a merge there are two: what changed there
   * since that one, and (`undone`) what it took, which only comes again where it was undone here. An item that is there
   * as `unless` has it isn't a change of theirs.
   */
  since: { base: SavedDoc; kiids: Iterable<string>; undone?: boolean; unless?: SavedDoc }[];
  /** This document's version where they parted. */
  parted: number;
}

/** "restoring version 12", for errors. */
const planWhat = (src: OpSource | undefined, doc: string) => (src && src.doc !== doc ? lowerFirst(src.what) : src ? `${src.what.toLowerCase()} of version ${src.seqs?.join(", ") ?? src.seq}` : "the plan");

/** What the server broadcasts of a group it applied: each item as it holds it now. */
const canonicalOps = (ops: CapturedOp[]): CanonicalOp[] =>
  ops.map((o) => ({
    kind: o.kind,
    kiid: o.kiid,
    state: o.after,
    ...(o.parent ? { parent: o.parent } : {}),
    ...(o.kind === "add" && o.files ? { files: o.files } : {}),
  }));

/** The author of what the plugin @a via made for @a name, as an agent's edits have it: "Teardrop Helper · Ana". */
export function viaPlugin(via: unknown, name: string): string {
  const plugin = typeof via === "string" ? via.replace(/\p{C}/gu, "").trim().slice(0, 100) : "";
  return plugin ? `${plugin} · ${name}` : name;
}

/**
 * Several commits' captured ops as one group's: per item, its first before-state and its last after-state (an item
 * added and then removed is no change; one removed and added back is a modify).
 */
export function mergeCaptured(ops: CapturedOp[]): CapturedOp[] {
  const byKiid = new Map<string, CapturedOp>();
  for (const op of ops) {
    const prev = byKiid.get(op.kiid);
    if (!prev) {
      byKiid.set(op.kiid, { ...op });
      continue;
    }
    const kind: CapturedOp["kind"] | null =
      prev.kind === "add" ? (op.kind === "remove" ? null : "add") : op.kind === "remove" ? "remove" : prev.kind === "remove" && op.kind === "add" ? "modify" : prev.kind;
    if (!kind) {
      byKiid.delete(op.kiid);
      continue;
    }
    const props = kind === "modify" && prev.props && op.props ? [...new Set([...prev.props, ...op.props])] : undefined;
    byKiid.set(op.kiid, {
      kind,
      kiid: op.kiid,
      type: op.type,
      ...(prev.before ? { before: prev.before } : {}),
      ...(kind !== "remove" && op.after ? { after: op.after } : {}),
      ...(props ? { props } : {}),
    });
  }
  return [...byKiid.values()];
}

/** Who a check that nobody asked for is by. */
const SERVER = "server";

export class DocSession {
  readonly id: string;
  readonly name: string;
  seq = 0;
  private readonly core: KiCadCore;
  /** How the core loads, saves and edits this kind of document. */
  readonly model: DocModel;
  /** The document's handle in the core. */
  private readonly h: number;
  /** A board's project file as uploaded (null: none), and as it is now: the "project-file" item
   *  (B3a) changes it, and DRC, fills, exports and joiners use the current one. */
  private readonly uploadPro: Uint8Array | null;
  private proNow: Uint8Array | null;
  /** A board's project file after each group that changed it (journal.ts ProjectFileStore). */
  private readonly projectFiles: ProjectFileStore;
  private readonly clients = new Set<Client>();
  private readonly seqOf: (doc: string) => number | undefined;
  /** The journal (every accepted group since seq 0), the checkpoints any past seq is rebuilt from
   *  (save(seq)) and the version names. Loading a save is deterministic (every item has a KIID);
   *  loading the original file may not be (items without UUIDs get random ones). */
  private readonly storage: DocStorage;
  /** Agents' proposals (B5 review). */
  private readonly proposalStore: ProposalStore;
  /** A permanent checkpoint at most this many groups after the last one... */
  readonly checkpointEvery: number;
  /** ...and once the groups since the last one cost this long to replay (ms; 0: groups only). */
  readonly checkpointReplayMs: number;
  /** Measured in this process, to choose between replaying groups and loading a save: the groups'
   *  apply times (their sum and count), and the last load and save of the whole document (ms). */
  private readonly measured = { groupMs: 0, groups: 0, loadMs: 0, saveMs: 0 };
  /** The newest groups (seq > recentFrom), oldest first; older ones are read from the journal. */
  private readonly recent: RecentGroup[] = [];
  private recentFrom = 0;
  /** The gid of the group at seq (null at 0). */
  private lastGid: string | null = null;
  private readonly log: (msg: string) => void;
  private readonly jobs: Jobs;
  lastDrc: DrcResult | undefined;
  /** A schematic: the last ERC job's report. */
  lastErc: ErcResult | undefined;
  readonly stats = { groups: 0, rejected: 0, merged: 0, applyMs: [] as number[] };
  /** The seq of the last snapshot written (or started from). */
  private snapshotSeq = 0;
  /** The seq the document was opened from (its newest snapshot or checkpoint). */
  readonly startedFrom: number;
  /** When the last group was accepted (ms since the epoch), or 0. */
  lastChange = 0;
  /** Called after each accepted group (onChange). */
  private readonly changeListeners: ((seq: number) => void)[] = [];
  private readonly libraries: () => Promise<Pick<DrcJob, "libraries" | "orgLibraries">>;
  private readonly sheets: () => Promise<Record<string, Uint8Array>>;
  private readonly schematic: { seq(): number | undefined; files(): Promise<SchematicFiles | null> };
  /** Closed or deleted: the document is freed; late messages and job results are dropped. */
  private closed = false;
  /** Jobs running on the document now (DRC, ERC, fill, exports), and when the last one ended (ms
   *  since the epoch; 0: none yet): the host keeps a document open while it has jobs (doc-host.ts). */
  jobsRunning = 0;
  lastJobEnd = 0;
  /** The board's autoroute run (one at a time), and the last finished one's session (kept so its
   *  routes can be planned again against a newer seq, `autoroutePlan`). */
  private autorouteRun: { jid: string; by: string; abort: AbortController; progress: AutorouteProgress | null } | null = null;
  private autorouteDone: { jid: string; by: string; ses: string; routable: string[]; swaps: BoardSwap[]; from: number; router: string; warnings: string[]; last: AutorouteProgress | null; ms: number; at: number } | null = null;
  /** Recent plans' result boards (B1b), by plan id, oldest first. */
  private readonly plans = new Map<string, { data: Uint8Array; at: number }>();
  /** Which versions touched which items, once somebody asked. */
  private ofItems: ItemHistory | null = null;

  constructor(opts: {
    core: KiCadCore;
    /** A board (the default) or a project's schematic. */
    model?: DocModel;
    id: string;
    /** File stem: the board's name in the core and in downloads. */
    name: string;
    pro: Uint8Array | null;
    jobs: Jobs;
    /** The journal, checkpoints (seq 0: the canonical save every rebuild can start from) and names. */
    storage: DocStorage;
    /** A permanent checkpoint at most this many groups after the last one (default 200)... */
    checkpointEvery?: number;
    /** ...and once the groups since the last one cost this long to replay (ms; default
     *  CHECKPOINT_REPLAY_MS; 0: by the number of groups only). */
    checkpointReplayMs?: number;
    /** The library tables and libraries that DRC and ERC compare parts with, now, by path. A board: the footprint ones of
     *  its project and its organization. A schematic: its organization's (its project's are among its model's files). */
    libraries?: () => Promise<Pick<DrcJob, "libraries" | "orgLibraries">>;
    /** A board: its project's drawing sheets (.kicad_wks) now, by path. */
    sheets?: () => Promise<Record<string, Uint8Array>>;
    /** A board: its project's schematic, which DRC compares it with: its seq now (undefined: there is none), and its files. */
    schematic?: { seq(): number | undefined; files(): Promise<SchematicFiles | null> };
    /** The current seq of another open document, for groups that name their source (undefined if
     *  that document is unknown or not open). */
    seqOf?: (doc: string) => number | undefined;
    log?: (msg: string) => void;
  }) {
    this.seqOf = opts.seqOf ?? (() => undefined);
    this.libraries = opts.libraries ?? (async () => ({}));
    this.sheets = opts.sheets ?? (async () => ({}));
    this.schematic = opts.schematic ?? { seq: () => undefined, files: async () => null };
    this.core = opts.core;
    this.model = opts.model ?? new BoardModel(opts.core, opts.pro);
    this.id = opts.id;
    this.name = opts.name;
    this.jobs = opts.jobs;
    this.uploadPro = this.proNow = opts.pro;
    this.storage = opts.storage;
    this.proposalStore = opts.storage.proposals ?? new MemoryProposalStore();
    this.projectFiles = opts.storage.projectFiles ?? new MemoryProjectFileStore();
    this.checkpointEvery = Math.max(1, Math.floor(opts.checkpointEvery ?? 200));
    this.checkpointReplayMs = opts.checkpointReplayMs ?? CHECKPOINT_REPLAY_MS;
    if (!(this.checkpointReplayMs >= 0)) throw new Error(`checkpointReplayMs must be 0 or more (got ${opts.checkpointReplayMs})`);
    this.log = opts.log ?? console.log;

    // Start from the newest save the journal reaches (the start-up snapshot, else the newest
    // checkpoint), then replay the groups after it
    const { journal, checkpoints } = this.storage;
    const last = journal.last;
    // A project file recorded for a group the journal does not have (a crash between the two writes)
    for (const s of [...this.projectFiles.seqs()]) if (s > last) this.projectFiles.remove(s);
    const snap = checkpoints.latest();
    const cp = checkpointAtOrBelow(checkpoints.seqs(), last);
    const start = snap && snap.seq <= last && snap.seq >= cp ? { seq: snap.seq, data: snap.data() } : { seq: cp, data: checkpoints.read(cp) };
    this.proNow = this.proAt(start.seq);
    this.h = this.timedLoad(start.data, this.name, this.proNow);
    this.seq = start.seq;
    // Opened from a snapshot where the rule wants a checkpoint (a crash before it was kept, or a data
    // dir from before B1c): it is that checkpoint
    if (start.seq > 0 && !checkpoints.seqs().includes(start.seq) && this.checkpointRule(cp, start.seq, journal.costOf(cp, start.seq).ms))
      this.keepCheckpoint(start.seq, () => start.data);
    try {
      this.replay(this.h, start.seq, last, (e) => {
        this.seq = e.seq;
        this.lastGid = e.gid;
        if (this.changesProject(e.ops)) this.proNow = this.keepProjectFile(e.seq, this.h);
      });
    } catch (e) {
      this.model.free(this.h);
      throw e;
    }
    if (start.seq === last && last > 0) this.lastGid = journal.get(last)?.gid ?? null;
    this.recentFrom = this.seq;
    this.snapshotSeq = start.seq;
    this.startedFrom = start.seq;
  }

  /** A board's project file now (the upload's until a group changes it); null for a schematic, whose
   *  save holds its own. */
  get pro(): Uint8Array | null {
    return this.proNow;
  }

  /** Does a group of these ops set a board's project file (the whole file, or a piece the schematic's Setup
   *  shares: core-harness/src/project_pieces.h)? */
  private changesProject(ops: { kiid: string }[]) {
    return this.model.kind === "board" && ops.some((o) => o.kiid === PROJECT_FILE_KIID || PROJECT_PIECE_KIIDS.has(o.kiid));
  }

  /** A board's project file at @a seq: the newest one recorded at or below it, else the upload's. */
  private proAt(seq: number): Uint8Array | null {
    if (this.model.kind !== "board") return null;
    const at = checkpointAtOrBelow([0, ...this.projectFiles.seqs()], seq);
    return at > 0 ? this.projectFiles.read(at) : this.uploadPro;
  }

  /** Record the project file of the board in @a h as the one from @a seq on; returns it. */
  private keepProjectFile(seq: number, h: number) {
    const state = this.model.stateOf(h, PROJECT_FILE_KIID);
    if (!state) throw new Error(`${this.id}: no project file after seq ${seq}`);
    const data = Uint8Array.from(Buffer.from(state.state, "base64"));
    this.projectFiles.write(seq, data);
    return data;
  }

  /** The canonical save of a board file as first loaded, every item with its own KIID: the seq-0 base of a new document. */
  static baseOf(core: KiCadCore, pcb: Uint8Array, pro: Uint8Array | null, name: string): Uint8Array {
    const h = core.loadBoardNamed(pcb, pro, name);
    try {
      core.boardReplaceDuplicateKiids(h);
      return core.collabSave(h);
    } finally {
      core.freeBoard(h);
    }
  }

  /**
   * Apply the journal's groups after @a from up to @a to onto @a h, calling @a each after each one.
   * Each group's apply is timed, and its cost recorded if it had none (a group from before B1c). A
   * checkpoint is kept where the rule wants one and there is none yet, so documents from before
   * checkpoints (or before cost-based ones) get theirs the first time a rebuild passes there.
   */
  private replay(h: number, from: number, to: number, each?: (e: JournalEntry) => void) {
    const { journal, checkpoints } = this.storage;
    const have = new Set(checkpoints.seqs());
    let last = checkpointAtOrBelow(checkpoints.seqs(), from);
    let since = journal.costOf(last, from).ms;
    for (const e of journal.range(from, to)) {
      const t = performance.now();
      const r = JSON.parse(this.model.apply(h, JSON.stringify(e.ops), false)) as { ok: boolean; error?: string };
      const ms = performance.now() - t;
      if (!r.ok) throw new Error(`${this.id}: journal replay failed at seq ${e.seq}: ${r.error}`);
      this.noteGroup(ms);
      let cost = journal.cost(e.seq);
      if (cost === undefined) journal.setCost(e.seq, (cost = ms));
      each?.(e);
      since += cost;
      if (have.has(e.seq) || this.checkpointRule(last, e.seq, since)) {
        if (!have.has(e.seq)) this.keepCheckpoint(e.seq, () => this.timedSave(h));
        last = e.seq;
        since = 0;
      }
    }
  }

  /** Is a checkpoint due at @a seq, the last one being at @a last and the groups since costing @a ms? */
  private checkpointRule(last: number, seq: number, ms: number) {
    return seq - last >= this.checkpointEvery || (this.checkpointReplayMs > 0 && ms >= this.checkpointReplayMs);
  }

  private keepCheckpoint(seq: number, save: () => Uint8Array) {
    try {
      this.storage.checkpoints.write(seq, save());
    } catch (e) {
      this.log(`${this.id}: checkpoint at seq ${seq} failed: ${e}`);
    }
  }

  private noteGroup(ms: number) {
    this.measured.groupMs += ms;
    this.measured.groups++;
  }

  private timedLoad(data: Uint8Array, name: string, pro: Uint8Array | null) {
    const t = performance.now();
    const h = this.model.load(data, name, pro);
    this.measured.loadMs = performance.now() - t;
    return h;
  }

  private timedSave(h: number) {
    const t = performance.now();
    const data = this.model.save(h);
    this.measured.saveMs = performance.now() - t;
    return data;
  }

  /** The save a rebuild of @a seq starts from: the nearest checkpoint at or below it, or the start-up
   *  snapshot when that is nearer. */
  private rebuildBase(seq: number) {
    const cps = this.storage.checkpoints;
    const cp = checkpointAtOrBelow(cps.seqs(), seq);
    const snap = cps.latest();
    return snap && snap.seq <= seq && snap.seq > cp ? { seq: snap.seq, data: snap.data } : { seq: cp, data: () => cps.read(cp) };
  }

  /** About how long replaying the groups after @a after up to @a upTo takes (ms): their measured costs,
   *  and the mean of what this process measured for any group not measured yet. */
  private replayMs(after: number, upTo: number) {
    if (upTo <= after) return 0;
    const c = this.storage.journal.costOf(after, upTo);
    if (!c.unknown) return c.ms;
    const known = upTo - after - c.unknown;
    const mean = this.measured.groups ? this.measured.groupMs / this.measured.groups : known > 0 ? c.ms / known : 0;
    return c.ms + c.unknown * mean;
  }

  /** About how long a new handle on the document at @a seq takes (ms): a rebuild, or for the seq now,
   *  the cheaper of a rebuild and a copy (save and load). */
  private loadMs(seq: number) {
    const rebuild = this.measured.loadMs + this.replayMs(this.rebuildBase(seq).seq, seq);
    return seq === this.seq ? Math.min(rebuild, this.copyMs()) : rebuild;
  }

  private copyMs() {
    return (this.measured.saveMs || this.measured.loadMs) + this.measured.loadMs;
  }

  /** The document at @a seq in a new handle (the caller frees it): the nearest save at or below it,
   *  then the journal from there. */
  private rebuild(seq: number) {
    const base = this.rebuildBase(seq);
    const h = this.timedLoad(base.data(), `${this.name}-at-${seq}`, this.proAt(base.seq));
    try {
      this.replay(h, base.seq, seq);
    } catch (e) {
      this.model.free(h);
      throw e;
    }
    return h;
  }

  /** The document now in a new handle (the caller frees it): rebuilt from the nearest save when that
   *  is cheaper than saving and loading it. */
  private nowHandle(name: string) {
    if (this.closed) throw new Error(`${this.id} is closed`);
    return this.loadMs(this.seq) < this.copyMs() ? this.rebuild(this.seq) : this.copyNow(name);
  }

  /** The board as KiCad's formatter writes it now, if it changed since the last snapshot. */
  takeSnapshot(): { seq: number; data: Uint8Array } | null {
    if (this.seq === this.snapshotSeq) return null;
    const snap = { seq: this.seq, data: this.timedSave(this.h) };
    this.snapshotSeq = snap.seq;
    return snap;
  }

  /** Write the start-up snapshot if the document changed since the last one (false: it had not). */
  writeSnapshot() {
    const snap = this.takeSnapshot();
    if (!snap) return false;
    this.storage.checkpoints.writeLatest(snap.seq, snap.data);
    return true;
  }

  get groupsSinceSnapshot() {
    return this.seq - this.snapshotSeq;
  }

  get clientCount() {
    return this.clients.size;
  }

  /** Is anybody here who may change the document? */
  get hasEditors() {
    return [...this.clients].some((c) => !c.readOnly);
  }

  /** Has the document changed since its last DRC or ERC, or the schematic that its DRC compared it with? Never for one that
   *  has neither check. */
  get unchecked() {
    if (this.model instanceof BoardModel) return this.lastDrc?.seq !== this.seq || this.lastDrc.schematic !== this.schematic.seq();
    return this.model instanceof SchematicModel && this.lastErc?.seq !== this.seq;
  }

  /** A schematic as it is now, for a job. */
  schematicNow(): SchematicFiles {
    return this.schematicAt(this.seq);
  }

  /** A schematic as it was at @a seq, for a job. */
  schematicAt(seq: number): SchematicFiles {
    const { model } = this;
    if (!(model instanceof SchematicModel)) throw new Error("not a schematic");
    if (seq === this.seq) return { ...model.jobFiles(this.h), seq };
    if (!Number.isInteger(seq) || seq < 0 || seq > this.seq) throw Object.assign(new Error(`no seq ${seq} (document at ${this.seq})`), { status: 400 });
    const h = this.rebuild(seq);
    try {
      return { ...model.jobFiles(h), seq };
    } finally {
      model.free(h);
    }
  }

  /** A board as it is, or as it was at @a at (with the drawing sheets of now), for a job: with the zones filled that its
   *  last edits left to the server. */
  private async boardAt(at?: number) {
    await this.filled();
    let then = at;
    while (then !== undefined && then < this.seq && this.gidAt(then + 1)?.startsWith(AUTO_FILL)) then++;
    const { seq, data: pcb } = this.save(then);
    return { seq, pcb, pro: this.proAt(seq), stem: this.name, sheets: await this.sheets() };
  }

  /** The board's DRC or the schematic's ERC on @a jobs, without anybody having asked (checks.ts). */
  async check(jid: string, jobs: Pick<Jobs, "drc" | "erc">) {
    if (this.model instanceof BoardModel) await this.drc(jid, SERVER, jobs);
    else await this.erc(jid, SERVER, jobs);
  }

  /** A 3D model embedded in a footprint of the board, or in the board: its bytes, or null. */
  embeddedModel(footprint: string, name: string): Uint8Array | null {
    if (this.model.kind !== "board") return null;
    const r = JSON.parse(this.core.boardEmbeddedModel(this.h, footprint, name)) as { ok: boolean; data?: string };
    return r.ok ? Buffer.from(r.data!, "base64") : null;
  }

  /** "KiCad 10.0" compatibility of the board now (dry run of the export; does not modify it). */
  compatibility(target: string) {
    if (this.model.kind !== "board") throw new Error("only a board has a compatibility report");
    const r = this.core.exportOlder(this.h, JSON.stringify({ target, dryRun: true }));
    return JSON.parse(r.report) as ExportReport;
  }

  /**
   * A schematic document for an older KiCad (core sch_collab.h SchExportOlder: kicad-cli's `sch
   * downgrade` on the sheets as they are now): the report, and the sheet files and project file.
   */
  exportSchematic(target: string, dryRun: boolean, force: boolean, boardPro: Uint8Array | null) {
    if (this.model.kind !== "schematic") throw new Error("not a schematic");
    return JSON.parse(this.core.schExportOlder(this.h, target, dryRun, force, boardPro ? Buffer.from(boardPro).toString("utf8") : "")) as {
      ok: boolean;
      target: string;
      targetName: string;
      schVersion: number;
      lossy: boolean;
      blocked: boolean;
      entries: { bucket: string; feature: string; detail: string; count: number }[];
      error?: string;
      files: Record<string, string>;
    };
  }

  /**
   * The schematic at @a seq for an older KiCad (exportSchematic on a rebuild of that version; the git
   * remote's commits, git.ts). Never forced: a lossy export comes back `ok: false` with its report.
   */
  exportSchematicAt(seq: number, target: string, boardPro: Uint8Array | null) {
    if (this.model.kind !== "schematic") throw new Error("not a schematic");
    if (seq === this.seq) return this.exportSchematic(target, false, false, boardPro);
    if (!Number.isInteger(seq) || seq < 0 || seq > this.seq) throw new Error(`no seq ${seq} (document at ${this.seq})`);
    const h = this.rebuild(seq);
    try {
      return JSON.parse(this.core.schExportOlder(h, target, false, false, boardPro ? Buffer.from(boardPro).toString("utf8") : "")) as ReturnType<
        DocSession["exportSchematic"]
      >;
    } finally {
      this.model.free(h);
    }
  }

  /** A library's files for its project, which has @a now of them (LibraryModel.toFiles). */
  exportLibrary(now: Map<string, Uint8Array>) {
    if (this.closed) throw new Error(`${this.id} is closed`);
    if (!(this.model instanceof LibraryModel)) throw new Error("not a library");
    return this.model.toFiles(this.h, now);
  }

  /** A board's project file at @a seq (the upload's until a group changed it); null for a schematic. */
  projectFileAt(seq: number): Uint8Array | null {
    return this.proAt(seq);
  }

  /** Close: free the board (the session must not be used afterwards). */
  close() {
    this.end(1001, "document closed");
  }

  /**
   * The document was deleted (its files are in the trash): every client is told so (@a what: the
   * board, or the project that took it), its socket closed with CLOSE_DELETED so the page stops
   * reconnecting, and the document freed.
   */
  deleted(what: DeletedItem) {
    for (const c of this.clients) this.send(c, { t: "deleted", doc: this.id, what });
    this.end(CLOSE_DELETED, "document deleted");
  }

  private end(code: number, reason: string) {
    if (this.closed) return;
    this.closed = true;
    this.autorouteRun?.abort.abort();
    for (const c of this.clients) c.ws.close(code, reason);
    this.clients.clear();
    this.dropSpare();
    this.plans.clear();
    this.model.free(this.h);
  }

  /** The groups after @a after (up to the current seq), from the recent window and the journal. */
  private *groupsAfter(after: number): Iterable<RecentGroup> {
    if (after < this.recentFrom)
      for (const e of this.storage.journal.range(after, this.recentFrom))
        yield { seq: e.seq, gid: e.gid, clientId: e.clientId, kiids: e.ops.map((o) => o.kiid) };
    for (const g of this.recent) if (g.seq > after) yield g;
  }

  /** The gid of the group at @a seq (null at 0). */
  private gidAt(seq: number): string | null | undefined {
    if (seq === 0) return null;
    if (seq === this.seq) return this.lastGid;
    if (seq > this.recentFrom) return this.recent[seq - this.recentFrom - 1]?.gid;
    return this.storage.journal.get(seq)?.gid;
  }

  private send(c: Client, msg: ServerMessage) {
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(msg));
  }

  private broadcast(msg: ServerMessage, except?: Client) {
    const text = JSON.stringify(msg);
    for (const c of this.clients) if (c !== except && c.ws.readyState === c.ws.OPEN) c.ws.send(text);
  }

  /**
   * A client says hello. @a resume: where a reconnecting client was; if that point is in this
   * history the welcome brings it up to date instead of carrying the whole board. A connection of
   * the same clientId still open (a socket that died without closing) is replaced.
   */
  join(ws: WebSocket, peer: Peer, opts: { resume?: ResumeFrom; revision: string | null; readOnly?: boolean; mayWrite?: () => Promise<boolean> }): Client {
    if (this.closed) throw new Error(`${this.id} is closed`);
    for (const old of this.clients) {
      if (old.peer.clientId !== peer.clientId) continue;
      this.clients.delete(old);
      old.ws.close(4000, "replaced by a new connection");
    }
    const c: Client = { ws, peer, presence: {}, readOnly: !!opts.readOnly, mayWrite: opts.mayWrite ?? (async () => true) };
    const presence: Record<string, PresenceState> = {};
    for (const o of this.clients) presence[o.peer.clientId] = o.presence;
    const resume = opts.resume && this.resumable(opts.resume) ? this.catchUp(opts.resume) : undefined;
    this.send(c, {
      t: "welcome",
      doc: this.id,
      seq: this.seq,
      kind: this.model.kind,
      gid: this.lastGid,
      revision: opts.revision,
      board: resume ? undefined : b64(this.model.save(this.h)),
      resume,
      pro: this.pro ? b64(this.pro) : undefined,
      name: this.name,
      you: peer,
      ...(opts.readOnly ? { readOnly: true } : {}),
      ...(this.model.kind === "board" ? { autorouters: this.jobs.routers.infos } : {}),
      peers: [...this.clients].map((o) => o.peer),
      presence,
      lastDrc: this.lastDrc,
      lastErc: this.lastErc,
    });
    this.clients.add(c);
    this.broadcast({ t: "peer", event: "join", peer }, c);
    const run = this.autorouteRun;
    if (run) this.send(c, { t: "autoroute", jid: run.jid, by: run.by, status: "running", progress: run.progress ?? undefined });
    return c;
  }

  /** Is @a r a point in this document's history (the same group at the same seq)? */
  private resumable(r: ResumeFrom) {
    if (!Number.isInteger(r.seq) || r.seq < 0 || r.seq > this.seq || !Array.isArray(r.pending)) return false;
    return this.gidAt(r.seq) === r.gid;
  }

  /** Of groups a page that is gone made: those sequenced already, and those of another history of this document. */
  private known(groups: { gid: string; baseSeq: number; baseGid: string | null }[]) {
    const foreign = groups.filter((g) => !this.resumable({ seq: g.baseSeq, gid: g.baseGid, pending: [] })).map((g) => g.gid);
    const from = Math.min(this.seq, ...groups.filter((g) => !foreign.includes(g.gid)).map((g) => g.baseSeq));
    const sequenced = new Set([...this.groupsAfter(from)].map((g) => g.gid));
    return { accepted: groups.filter((g) => sequenced.has(g.gid)).map((g) => g.gid), foreign };
  }

  /** What a client at @a r needs to be at the current seq. */
  private catchUp(r: ResumeFrom) {
    const changed = new Set<string>();
    const sequenced = new Set<string>();
    for (const g of this.groupsAfter(r.seq)) {
      sequenced.add(g.gid);
      for (const k of g.kiids) changed.add(k);
    }
    const items: CanonicalOp[] = [];
    for (const kiid of changed) {
      const now = this.model.stateOf(this.h, kiid);
      items.push(
        now
          ? { kind: "modify", kiid, state: now.state, ...(now.parent ? { parent: now.parent } : {}), ...(now.files ? { files: now.files } : {}) }
          : { kind: "remove", kiid },
      );
    }
    return { accepted: r.pending.filter((g) => sequenced.has(g)), items };
  }

  leave(c: Client) {
    if (!this.clients.delete(c)) return;
    this.broadcast({ t: "peer", event: "leave", peer: c.peer });
  }

  /** Is @a c connected here (joined, and not left)? */
  has(c: Client) {
    return this.clients.has(c);
  }

  /**
   * @a c's access changed while connected: it may now only watch (@a readOnly), or edit again. It is told
   * (`access`), and an autoroute it started stops (its routes would come back as its own ops, now refused).
   */
  setReadOnly(c: Client, readOnly: boolean) {
    if (!this.clients.has(c) || c.readOnly === readOnly) return;
    c.readOnly = readOnly;
    this.send(c, { t: "access", readOnly });
    if (readOnly && this.autorouteRun?.by === c.peer.clientId) this.autorouteRun.abort.abort();
  }

  /**
   * @a c may no longer read this document: it is told why (`revoked`, @a reason for the page to show), leaves,
   * and its socket is closed with CLOSE_NO_ACCESS so the page stops reconnecting.
   */
  revoke(c: Client, reason: string) {
    c.readOnly = true;
    if (!this.clients.has(c)) return;
    if (this.autorouteRun?.by === c.peer.clientId) this.autorouteRun.abort.abort();
    this.send(c, { t: "revoked", reason });
    this.leave(c);
    // (A close reason is at most 123 bytes; the page shows the message's)
    c.ws.close(CLOSE_NO_ACCESS, "no access");
  }

  handle(c: Client, msg: ClientMessage) {
    // A message that crossed the deletion on the wire: its socket is closing
    if (this.closed) return;
    switch (msg.t) {
      case "ops":
        return this.applyGroup(c, msg);
      case "presence": {
        const { t: _t, ...state } = msg;
        Object.assign(c.presence, state);
        return this.broadcast({ t: "presence", clientId: c.peer.clientId, ...state }, c);
      }
      case "job":
        if (msg.kind === "erc" && this.model instanceof SchematicModel) return void this.runErcJob(c, msg.jid, this.model);
        if (this.model.kind !== "board" || msg.kind === "erc")
          return this.send(c, { t: "error", error: `no ${msg.kind} job for a ${this.model.kind}` });
        return void (msg.kind === "fill" ? this.runFillJob(c, msg.jid) : this.runJob(c, msg.jid));
      case "fillLater":
        if (!(this.model instanceof BoardModel) || c.readOnly || !Array.isArray(msg.zones)) return;
        return this.fillLater(c, msg.zones);
      case "autoroute":
      case "autorouteCancel":
      case "autoroutePlan":
        if (this.model.kind !== "board") return this.send(c, { t: "error", error: `no autoroute for a ${this.model.kind}` });
        if (msg.t === "autoroute") return void this.runAutoroute(c, msg.jid, msg.options ?? {});
        if (msg.t === "autorouteCancel") return this.cancelAutoroute(c, msg.jid);
        return void this.planAutoroute(c, msg.jid);
      case "save": {
        const { seq, data } = this.save(msg.seq ?? this.seq);
        return this.send(c, { t: "saved", rid: msg.rid, seq, data: b64(data) });
      }
      case "known":
        return this.send(c, { t: "known", rid: msg.rid, ...this.known(msg.groups) });
      case "ping":
        return this.send(c, { t: "pong", rid: msg.rid, sentAt: msg.sentAt, seq: this.seq });
      default:
        return this.send(c, { t: "error", error: `unexpected message ${(msg as { t: string }).t}` });
    }
  }

  /** Translate a client's captured ops into what the server applies (see the rules at the top).
   *  @a others: the items another client changed after the group's baseSeq. */
  private plan(ops: CapturedOp[], others: Set<string>) {
    const merged: string[] = [];
    const apply: ApplyOp[] = ops.map((op): ApplyOp => {
      if (op.kind === "remove") return { kind: "remove", kiid: op.kiid };
      if (!op.after) throw new Error(`${op.kind} ${op.kiid} without an after-state`);
      if (op.kind === "add")
        return { kind: "add", kiid: op.kiid, state: op.after, ...(op.parent ? { parent: op.parent } : {}), ...(op.files ? { files: op.files } : {}) };
      if (others.has(op.kiid) && op.complete && op.props?.length) {
        merged.push(op.kiid);
        return { kind: "props", kiid: op.kiid, state: op.after, props: op.props };
      }
      return { kind: "modify", kiid: op.kiid, state: op.after };
    });
    return { apply, merged };
  }

  private applyGroup(c: Client, msg: Extract<ClientMessage, { t: "ops" }>) {
    const t0 = performance.now();
    const baseSeq = Number.isInteger(msg.baseSeq) ? Math.max(0, Math.min(msg.baseSeq, this.seq)) : this.seq;
    // What others changed since the group's base (the concurrency rule), and whether it was already
    // sequenced (resent after a reconnect: the resume told the client so)
    const others = new Set<string>();
    for (const g of this.groupsAfter(baseSeq)) {
      if (g.gid === msg.gid) return;
      if (g.clientId !== c.peer.clientId) for (const k of g.kiids) others.add(k);
    }
    const reject = (error: string) => {
      this.stats.rejected++;
      this.send(c, { t: "reject", gid: msg.gid, seq: this.seq, error });
    };
    // A group computed from another document's state can only name a state that document has had;
    // a restore names one of this document's own seqs
    if (msg.source) {
      const own = msg.source.doc === this.id;
      const now = own ? this.seq : this.seqOf(msg.source.doc);
      const seqs = [msg.source.seq, ...(msg.source.seqs ?? [])];
      if (own && !OWN_SOURCE_WHATS.includes(msg.source.what)) return reject(`unknown history operation ${JSON.stringify(msg.source.what)}`);
      for (const s of seqs) {
        if (!Number.isInteger(s) || s < 0) return reject(`bad source seq ${s}`);
        if (now !== undefined && s > now) return reject(`${msg.source.doc} has no seq ${s} yet`);
      }
    }
    let planned: ReturnType<DocSession["plan"]>;
    try {
      planned = this.plan(msg.ops, others);
    } catch (e) {
      return reject(String(e));
    }
    const ta = performance.now();
    const r = JSON.parse(this.model.apply(this.h, JSON.stringify(planned.apply), true)) as {
      ok: boolean;
      error?: string;
      ops?: CapturedOp[];
    };
    const cost = performance.now() - ta;
    if (!r.ok) return reject(r.error ?? "rejected");
    const seq = this.seq + 1;
    const canonical = canonicalOps(r.ops ?? []);
    const entry: JournalEntry = {
      seq,
      gid: msg.gid,
      clientId: c.peer.clientId,
      author: viaPlugin(msg.via, c.peer.name),
      baseSeq: msg.baseSeq,
      at: Date.now(),
      ops: planned.apply,
      summary: summaryOf(this.id, msg.ops, { source: msg.source }),
    };
    if (msg.source) entry.source = msg.source;
    this.record(entry, canonical, cost);
    const applyMs = performance.now() - t0;
    this.stats.merged += planned.merged.length;
    this.stats.applyMs.push(applyMs);
    this.broadcast({
      t: "ops",
      seq,
      gid: msg.gid,
      clientId: c.peer.clientId,
      baseSeq: msg.baseSeq,
      ops: canonical,
      sentAt: msg.sentAt,
      applyMs,
      merged: planned.merged.length ? planned.merged : undefined,
      source: msg.source,
      author: entry.author,
      at: entry.at,
      summary: entry.summary,
    });
    this.checkpointDue();
  }

  /** An accepted group: journaled with its @a cost (ms to apply), in the recent window, the document at its seq. */
  private record(entry: JournalEntry, canonical: CanonicalOp[], cost: number) {
    this.storage.journal.append(entry, cost);
    this.noteGroup(cost);
    if (this.changesProject(canonical)) this.proNow = this.keepProjectFile(entry.seq, this.h);
    this.seq = entry.seq;
    this.lastGid = entry.gid;
    this.lastChange = entry.at;
    for (const f of this.changeListeners) f(entry.seq);
    this.recent.push({ seq: entry.seq, gid: entry.gid, clientId: entry.clientId, kiids: canonical.map((o) => o.kiid) });
    if (this.recent.length > RECENT_GROUPS) this.recentFrom = this.recent.shift()!.seq;
    this.stats.groups++;
  }

  /** A permanent checkpoint where the rule wants one (after the group is broadcast). It is also where
   *  the document opens from next (the newer of it and the snapshot), so no snapshot is due for it. */
  private checkpointDue() {
    const { journal, checkpoints } = this.storage;
    const last = checkpointAtOrBelow(checkpoints.seqs(), this.seq);
    if (last === this.seq || !this.checkpointRule(last, this.seq, journal.costOf(last, this.seq).ms)) return;
    this.keepCheckpoint(this.seq, () => this.timedSave(this.h));
    if (checkpoints.seqs().includes(this.seq)) this.snapshotSeq = this.seq;
  }

  /** Run a job on the document, counted in jobsRunning while it runs. */
  private async job<T>(f: () => Promise<T>): Promise<T> {
    this.jobsRunning++;
    try {
      return await f();
    } finally {
      this.jobsRunning--;
      this.lastJobEnd = Date.now();
    }
  }

  /** Full DRC as a job pinned to the current seq, on a job worker; the result goes to everyone. */
  private runJob(c: Client, jid: string) {
    // (Its failure went to everyone as the job's error)
    return this.drc(jid, c.peer.clientId).catch(() => {});
  }

  /** runJob for @a by (a client's id, or an agent's: mcp.ts): resolves with the result, or rejects with the error
   *  everyone was told. @a by SERVER: nobody asked, and the result says so. */
  drc(jid: string, by: string, jobs: Pick<Jobs, "drc"> = this.jobs): Promise<DrcResult> {
    if (!(this.model instanceof BoardModel)) return Promise.reject(new Error("DRC is for boards"));
    const auto = by === SERVER ? { auto: true as const } : {};
    return this.job(async () => {
      let seq = this.seq;
      this.broadcast({ t: "job", jid, kind: "drc", status: "running", by, seq, ...auto });
      try {
        const [libraries, sheets, schematic] = await Promise.all([this.libraries(), this.sheets(), this.schematic.files()]);
        if (this.closed) throw new Error("the board was closed");
        seq = this.seq;
        const result = { ...(await jobs.drc({ pcb: this.model.save(this.h), pro: this.pro, stem: this.name, seq, ...libraries, sheets, schematic })), ...auto };
        if (!this.lastDrc || result.seq >= this.lastDrc.seq) this.lastDrc = result;
        this.broadcast({ t: "job", jid, kind: "drc", status: "done", by, seq, result, ...auto });
        return result;
      } catch (e) {
        this.broadcast({ t: "job", jid, kind: "drc", status: "error", by, seq, error: String(e), ...auto });
        throw e;
      }
    });
  }

  /**
   * A board export as a job pinned to the current seq, on a job worker (the caller downloads it): kicad-cli's `pcb
   * export <command>` with its options (Gerbers, drill and position files, IPC-2581, ODB++, plots, ...).
   */
  async pcbExport(command: string, options: PcbExportOptions): Promise<PcbExportResult & { seq: number }> {
    return (await this.pcbExports([{ command, options }]))[0];
  }

  /** Several exports of the board as it is, or as it was at a seq (an earlier one has the drawing sheets of now), with
   *  the zones filled that its last edits left to the server. */
  async pcbExports(exports: { command: string; options: PcbExportOptions }[], at: { seq?: number; jobs?: Pick<Jobs, "pcbExport"> } = {}) {
    if (!(this.model instanceof BoardModel)) throw Object.assign(new Error("not a board"), { status: 400 });
    return this.job(async () => {
      const { seq, ...board } = await this.boardAt(at.seq);
      const jobs = at.jobs ?? this.jobs;
      const out: (PcbExportResult & { seq: number })[] = [];
      for (const { command, options } of exports) out.push({ ...(await jobs.pcbExport({ ...board, command, options })), seq });
      return out;
    });
  }

  /**
   * A schematic export as a job pinned to the current seq, on a job worker (the caller downloads it):
   * kicad-cli's `sch export bom` with its options ("bom"), `sch export python-bom` ("bomXml"), `sch export
   * pdf|svg|dxf|ps|png` ("plot") or `sch export netlist` ("netlist").
   */
  async schExport(kind: SchExportKind, options: Record<string, string | boolean | number>): Promise<SchExportResult & { seq: number }> {
    if (!(this.model instanceof SchematicModel)) throw Object.assign(new Error("not a schematic"), { status: 400 });
    const seq = this.seq;
    const files = this.model.jobFiles(this.h);
    const r = await this.job(() => this.jobs.schExport({ ...files, exportKind: kind, options }));
    return { ...r, seq };
  }

  /**
   * A job of a jobset (jobsets.ts) on the board or the schematic as it was at @a seq. For a board, @a schematic is what
   * its DRC compares it with, and @a models finds what its 3D jobs need.
   */
  jobsetJob(
    job: JobsetEntry,
    seq: number,
    more: { schematic?: SchematicFiles | null; models?: (board: BoardFiles) => Promise<Partial<JobsetJob["board"]>> } = {},
  ): Promise<JobsetJobResult> {
    const board = this.model instanceof BoardModel;
    if (!board && !(this.model instanceof SchematicModel)) throw new Error("not a board or a schematic");
    return this.job(async () => {
      const { libraries, orgLibraries } = job.type === "pcb_drc" || job.type === "sch_erc" ? await this.libraries() : {};
      if (this.closed) throw new Error("the document was closed");
      if (!board) return this.jobs.jobset({ job, schematic: this.schematicAt(seq), orgLibraries });
      const at = await this.boardAt(seq);
      return this.jobs.jobset({ job, board: { ...at, libraries, ...(await more.models?.(at)) }, schematic: more.schematic, orgLibraries });
    });
  }

  /** The pin map (pin-map.ts) of the chips on @a schematic; of a board: with what was on their pads at @a seq. */
  pinMap(schematic: SchematicFiles, modules: ModuleFile[], seq?: number): Promise<PinMapResult> {
    return this.job(async () => {
      const board = this.model instanceof BoardModel ? await this.boardAt(seq) : null;
      return this.jobs.pinMap({ schematic, board: board && { pcb: board.pcb, pro: board.pro, stem: board.stem }, modules });
    });
  }

  /** An export of the board or the schematic with its options (pcbExport(), schExport()) as a job of a jobset. */
  jobsetEntry(command: string, options: PcbExportOptions): Promise<JobsetEntry> {
    const { model } = this;
    if (model instanceof SchematicModel) return this.job(() => this.jobs.jobsetEntry({ command, options, schematic: this.schematicNow() }));
    return this.job(() => this.jobs.jobsetEntry({ command, options, board: this.snapshot() }));
  }

  /** eeschema's ERC as a job pinned to the current seq, on a job worker; the report goes to everyone. */
  private runErcJob(c: Client, jid: string, _model: SchematicModel) {
    // (Its failure went to everyone as the job's error)
    return this.erc(jid, c.peer.clientId).catch(() => {});
  }

  /** runErcJob for @a by (a client's id, or an agent's: mcp.ts): resolves with the report, or rejects with the
   *  error everyone was told. */
  erc(jid: string, by: string, jobs: Pick<Jobs, "erc"> = this.jobs): Promise<ErcResult> {
    const model = this.model;
    if (!(model instanceof SchematicModel)) return Promise.reject(new Error("ERC is for schematics"));
    const auto = by === SERVER ? { auto: true as const } : {};
    return this.job(async () => {
      let seq = this.seq;
      this.broadcast({ t: "job", jid, kind: "erc", status: "running", by, seq, ...auto });
      try {
        const { orgLibraries } = await this.libraries();
        if (this.closed) throw new Error("the schematic was closed");
        seq = this.seq;
        const erc = { ...(await jobs.erc({ ...model.jobFiles(this.h), orgLibraries, seq })), ...auto };
        if (!this.lastErc || erc.seq >= this.lastErc.seq) this.lastErc = erc;
        this.broadcast({ t: "job", jid, kind: "erc", status: "done", by, seq, erc, ...auto });
        return erc;
      } catch (e) {
        this.broadcast({ t: "job", jid, kind: "erc", status: "error", by, seq, error: String(e), ...auto });
        throw e;
      }
    });
  }

  /**
   * Zone fill as a job (report §3.4b; fills are derived data): KiCad's filler runs on a job worker
   * against a snapshot at the current seq and returns the zones' filled states. If nothing changed
   * meanwhile they are applied as one op group from the server, journaled and broadcast like any
   * edit, so every copy of the board gets the same fill; if the board moved on, the job runs again on
   * the newer snapshot (a few times, then gives up as stale).
   */
  private runFillJob(c: Client, jid: string) {
    return this.job(() => this.fillJob(c, jid));
  }

  private async fillJob(c: Client, jid: string) {
    const by = c.peer.clientId;
    for (let attempt = 0; attempt < 3; attempt++) {
      const seq = this.seq;
      this.broadcast({ t: "job", jid, kind: "fill", status: "running", by, seq });
      try {
        const r = await this.jobs.fill({ pcb: this.model.save(this.h), pro: this.pro, stem: this.name, seq });
        if (this.closed) return; // deleted meanwhile
        // The fill commits on its requester's authority: asked again now, as it may have changed during the run
        const may = !c.readOnly && (await c.mayWrite());
        if (this.closed) return;
        if (!may) {
          this.broadcast({ t: "job", jid, kind: "fill", status: "error", by, seq, error: "the zone fill was not applied: whoever ran it can no longer change this board" });
          return;
        }
        if (this.seq !== seq) continue; // someone edited the board meanwhile: fill the newer one
        const ops: ApplyOp[] = r.ops.flatMap((o) => (o.kind === "modify" && o.after ? [{ kind: "modify" as const, kiid: o.kiid, state: o.after }] : []));
        const applied = ops.length ? this.applyServerGroup(`fill-${jid}`, ops, FILL_AUTHOR) : { ok: true as const, seq };
        if (!applied.ok) throw new Error(applied.error);
        this.broadcast({ t: "job", jid, kind: "fill", status: "done", by, seq: applied.seq, fill: { seq, zones: r.zones, changed: ops.length, ms: r.ms } });
        return;
      } catch (e) {
        this.broadcast({ t: "job", jid, kind: "fill", status: "error", by, seq, error: String(e) });
        return;
      }
    }
    this.broadcast({ t: "job", jid, kind: "fill", status: "error", by, seq: this.seq, error: "the board kept changing during the fill; run it again" });
  }

  /** Zones that edits left stale for the server to fill, each with the page whose edit it was. */
  private readonly stale = new Map<string, Client>();
  private staleAt = { first: 0, last: 0 };
  private fillingStale = false;

  /** Are there zones that the server still has to fill after an edit? (A check would only find what that settles) */
  get filling() {
    return this.fillingStale;
  }

  /** @a c's edits left @a zones stale: their fill takes too long for a page (plans/b9-remote-compute.md). They are filled
   *  once no edit has left any for a moment, as an edit of whoever's edit it follows. */
  private fillLater(c: Client, zones: string[]) {
    for (const z of zones) if (typeof z === "string") this.stale.set(z, c);
    const now = Date.now();
    this.staleAt = { first: this.fillingStale && this.staleAt.first ? this.staleAt.first : now, last: now };
    if (this.fillingStale) return;
    this.fillingStale = true;
    const tell = (rest: Partial<JobMessage>) => this.broadcast({ t: "job", jid: "auto", kind: "fill", status: "done", by: SERVER, seq: this.seq, auto: true, ...rest });
    tell({ status: "running" });
    void this.job(async () => {
      let fill: JobMessage["fill"];
      while (this.stale.size && !this.closed) fill = (await this.fillStale()) ?? fill;
      if (!this.closed) tell({ fill });
    })
      .catch((e) => {
        this.stale.clear();
        const error = String((e as Error)?.message ?? e);
        this.log(`${this.id}: the zones an edit left weren't filled: ${error}`);
        tell({ status: "error", error });
      })
      .finally(() => (this.fillingStale = false));
  }

  /** Resolves when no edit's zones are left to fill. */
  async filled() {
    while (this.fillingStale && !this.closed) await new Promise((r) => setTimeout(r, 50));
  }

  private async fillStale(): Promise<JobMessage["fill"]> {
    for (;;) {
      const wait = Math.min(this.staleAt.last + FILL_QUIET_MS, this.staleAt.first + FILL_MAX_WAIT_MS) - Date.now();
      if (wait <= 0) break;
      await new Promise((r) => setTimeout(r, wait));
    }
    if (this.closed) return;
    const asked = new Map(this.stale);
    this.stale.clear();
    this.staleAt.first = Date.now();
    // (Whose edit it was may have lost their access since)
    const may = new Map<Client, boolean>();
    for (const c of new Set(asked.values())) may.set(c, !c.readOnly && (await c.mayWrite()));
    if (this.closed) return;
    const zones = [...asked].filter(([z, c]) => may.get(c) && this.model.stateOf(this.h, z)).map(([z]) => z);
    if (!zones.length) return;
    const from = this.seq;
    const r = await this.jobs.fill({ ...this.snapshot(), zones });
    if (this.closed) return;
    // What changed meanwhile left what it made stale to fill again; a zone it changed itself isn't put back as it was
    const since = new Set(this.recent.filter((g) => g.seq > from).flatMap((g) => g.kiids));
    if (this.recentFrom > from) for (const z of zones) since.add(z);
    const by = asked.get(zones[0])!;
    for (const z of zones) if (since.has(z) && !this.stale.has(z)) this.stale.set(z, asked.get(z)!);
    if (this.stale.size) this.staleAt.last = Date.now();
    const ops: ApplyOp[] = r.ops.flatMap((o) => (o.kind === "modify" && o.after && !since.has(o.kiid) ? [{ kind: "modify" as const, kiid: o.kiid, state: o.after }] : []));
    if (ops.length) {
      const applied = this.applyServerGroup(`${AUTO_FILL}${randomUUID()}`, ops, by.peer.name);
      if (!applied.ok) throw new Error(applied.error);
    }
    return { seq: from, zones: r.zones, changed: ops.length, ms: r.ms, kiids: zones };
  }

  // ---- Autoroute (plans/autoroute.md; router/router.ts)

  /** The board as a job sees it now. */
  private snapshot() {
    return { pcb: this.model.save(this.h), pro: this.pro, stem: this.name, seq: this.seq };
  }

  /**
   * Autoroute as a job: the router runs on a snapshot (minutes, outside the core) while everyone keeps
   * editing; its routes are then imported onto the board as it is by then, as ops against that seq.
   * Everyone sees the progress; the client that asked gets the result and applies it as one group of
   * its own (so everyone gets it, and one undo takes it back). Removes are limited to the tracks the
   * router was given, so a track someone drew meanwhile stays.
   */
  private runAutoroute(c: Client, jid: string, options: AutorouteOptions) {
    const by = c.peer.clientId;
    let router: Router;
    try {
      router = this.jobs.routers.pick(options);
    } catch (e) {
      return this.send(c, { t: "autoroute", jid, by, status: "error", error: (e as Error).message });
    }
    if (this.autorouteRun)
      return this.send(c, { t: "autoroute", jid, by, status: "error", error: `an autoroute (by ${this.peerName(this.autorouteRun.by)}) is already running on this board` });
    const run = { jid, by, abort: new AbortController(), progress: null as AutorouteProgress | null };
    this.autorouteRun = run;
    const progress = (p: AutorouteProgress) => {
      run.progress = p;
      if (!this.closed) this.broadcast({ t: "autoroute", jid, by, status: "running", progress: p });
    };
    return this.job(async () => {
      try {
        progress({ stage: "queued", message: "Waiting for the router" });
        const result = await this.jobs.autoroute(router, () => this.snapshot(), options, progress, run.abort.signal);
        if (this.closed) return;
        this.autorouteDone = { jid, by, ses: result.route.ses, routable: result.exported.routable, swaps: result.exported.swaps, from: result.from, router: router.name, warnings: result.warnings, last: result.route.last, ms: result.route.ms, at: Date.now() };
        const done = this.autorouteResult(result.imported);
        // The routes go to the client that asked (it applies them as its own group); the others get the summary
        for (const o of this.clients)
          this.send(o, { t: "autoroute", jid, by, status: "done", result: o.peer.clientId === by ? done : { ...done, ops: [] } });
      } catch (e) {
        if (this.closed) return;
        if (e instanceof AutorouteCancelled || run.abort.signal.aborted) this.broadcast({ t: "autoroute", jid, by, status: "cancelled" });
        else this.broadcast({ t: "autoroute", jid, by, status: "error", error: (e as Error)?.message ?? String(e) });
      } finally {
        if (this.autorouteRun === run) this.autorouteRun = null;
      }
    });
  }

  private cancelAutoroute(c: Client, jid: string) {
    if (this.autorouteRun?.jid === jid) this.autorouteRun.abort.abort();
    else this.send(c, { t: "autoroute", jid, by: c.peer.clientId, status: "error", error: "no such autoroute running" });
  }

  /** The finished run's routes again, imported onto the board now. */
  private planAutoroute(c: Client, jid: string) {
    const run = this.autorouteRun;
    if (run?.jid === jid) return this.send(c, { t: "autoroute", jid, by: run.by, status: "running", progress: run.progress ?? undefined });
    const done = this.autorouteDone;
    if (!done || done.jid !== jid) return this.send(c, { t: "autoroute", jid, by: c.peer.clientId, status: "error", error: "that autoroute's result is gone; run it again" });
    return this.job(async () => {
      try {
        const imported = await this.jobs.boardSide.importSes(this.snapshot(), done.ses, { routable: done.routable, swaps: done.swaps });
        if (this.closed) return;
        this.send(c, { t: "autoroute", jid, by: done.by, status: "done", result: this.autorouteResult(imported) });
      } catch (e) {
        if (!this.closed) this.send(c, { t: "autoroute", jid, by: done.by, status: "error", error: (e as Error)?.message ?? String(e) });
      }
    });
  }

  private autorouteResult(imported: SesImport): AutorouteResult {
    const done = this.autorouteDone!;
    const ops: ApplyOp[] = imported.ops.flatMap((o): ApplyOp[] =>
      o.kind === "remove" ? [{ kind: "remove", kiid: o.kiid }] : o.after ? [{ kind: o.kind, kiid: o.kiid, state: o.after }] : [],
    );
    return {
      at: imported.seq,
      ops,
      from: done.from,
      router: done.router,
      added: imported.added,
      removed: imported.removed,
      kept: imported.kept,
      skipped: imported.skipped,
      unconnected: imported.unconnected,
      swapped: imported.swapped,
      warnings: done.warnings,
      last: done.last,
      ms: done.ms,
    };
  }

  private peerName(clientId: string) {
    for (const c of this.clients) if (c.peer.clientId === clientId) return c.peer.name;
    return "someone";
  }

  /** Apply ops the server itself makes (job results, imported files) as one sequenced, journaled,
   *  broadcast group, labelled @a author in the history; @a source: what it was computed from. */
  private applyServerGroup(
    gid: string,
    ops: ApplyOp[],
    author: string,
    source?: OpSource,
  ): { ok: true; seq: number; summary: string } | { ok: false; error: string } {
    if (this.closed) return { ok: false, error: `${this.id} is closed` };
    const t0 = performance.now();
    const r = JSON.parse(this.model.apply(this.h, JSON.stringify(ops), true)) as { ok: boolean; error?: string; ops?: CapturedOp[] };
    const cost = performance.now() - t0;
    if (!r.ok) return { ok: false, error: r.error ?? "rejected" };
    const seq = this.seq + 1;
    const canonical = canonicalOps(r.ops ?? []);
    const entry: JournalEntry = {
      seq,
      gid,
      clientId: "server",
      author,
      baseSeq: seq - 1,
      at: Date.now(),
      ops,
      summary: summaryOf(this.id, r.ops ?? [], { fill: gid.startsWith("fill-"), source }),
    };
    if (source) entry.source = source;
    this.record(entry, canonical, cost);
    this.broadcast({
      t: "ops",
      seq,
      gid,
      clientId: "server",
      baseSeq: seq - 1,
      ops: canonical,
      sentAt: Date.now(),
      applyMs: performance.now() - t0,
      source,
      author,
      at: entry.at,
      summary: entry.summary,
    });
    this.checkpointDue();
    return { ok: true, seq, summary: entry.summary ?? "" };
  }

  // ---- Imports (B3a: projects.ts importFiles)

  /**
   * Apply an import's ops (computed against this document at @a at) as one server group by
   * @a author, naming what it came from (@a source, e.g. {doc: "import:<project>", seq: 3, what:
   * "Update files (ESP-XB2@9e93807)"}). Refused, nothing changed, when the document moved on since
   * @a at or the ops do not apply.
   */
  applyImport(at: number, ops: ApplyOp[], author: string, source: OpSource) {
    if (this.seq !== at) return { ok: false as const, error: `the document changed meanwhile (seq ${at} -> ${this.seq})` };
    return this.applyServerGroup(`import-${source.doc}-${source.seq}`, ops, author, source);
  }

  // ---- MCAD (plans/mcad-sync.md: mcad/exchange.ts)

  /** The board as a job sees it now (MCAD exports and change plans run on it). */
  boardSnapshot() {
    if (this.model.kind !== "board") throw new Error(`${this.id} is not a board`);
    if (this.closed) throw new Error(`${this.id} is closed`);
    return this.snapshot();
  }

  /**
   * Apply an MCAD tool's accepted changes (ops computed against this board at @a at) as one server group
   * by @a author, e.g. source {doc: "mcad:<peer>", seq: <message>, what: "MCAD changes (SolidWorks)"}.
   * Refused, nothing changed, when the board moved on since @a at (the exchange plans again). @a gid: the
   * group's id when the page that accepted named one (it takes the group onto its own undo stack:
   * CollabSession.adopt); it must not be one the document has sequenced.
   */
  applyMcad(at: number, ops: ApplyOp[], author: string, source: OpSource, gid?: string) {
    if (this.seq !== at) return { ok: false as const, error: `the board changed meanwhile (seq ${at} -> ${this.seq})`, moved: true };
    if (gid !== undefined && (!/^[\w-]{8,64}$/.test(gid) || this.recent.some((g) => g.gid === gid)))
      return { ok: false as const, error: `group id ${JSON.stringify(gid)} is malformed or already used` };
    return this.applyServerGroup(gid ?? `mcad-${source.doc}-${source.seq}-${randomUUID()}`, ops, author, source);
  }

  /** An MCAD event, to every page of the board (their MCAD panels update). */
  mcadNotice(n: McadNotice) {
    if (!this.closed) this.broadcast({ t: "mcad", ...n });
  }

  /**
   * What applying @a ops (computed against this board at @a at, e.g. an MCAD tool's changes) as one group
   * would do, as History's plans say it (planHistory): the diff, net changes, the result board for the
   * page's preview (GET .../history/plans/<id>/board). @a conflicts: what the caller left out, drawn as
   * such. Null when the board moved on since @a at (plan again).
   */
  planOps(at: number, ops: ApplyOp[], source: OpSource, conflicts: PlanConflict[]): HistoryPlan | null {
    if (this.closed) throw new Error(`${this.id} is closed`);
    if (this.seq !== at) return null;
    const t0 = performance.now();
    const m = this.model;
    const scratch = this.nowHandle(`${this.name}-plan`);
    try {
      const r = JSON.parse(m.apply(scratch, JSON.stringify(ops), true)) as { ok: boolean; error?: string; ops?: CapturedOp[] };
      if (!r.ok) throw new Error(`${source.what}: ${r.error}`);
      const planned = new Set(ops.map((o) => o.kiid));
      const diff: DiffItem[] = ops.map((o) => diffBetween(m, o.kiid, this.h, scratch));
      const netChanges = this.sideChanges(scratch, r.ops ?? [], planned, diff);
      const plan = this.finishPlan({ mode: "mcad", source, ops, diff, conflicts, netChanges, t0 });
      this.plans.set(plan.id, { data: m.save(scratch), at: Date.now() });
      plan.ms = +(performance.now() - t0).toFixed(1);
      this.forgetPlans();
      return plan;
    } finally {
      m.free(scratch);
    }
  }

  /**
   * Items a plan's commit on @a scratch changed that are not among its ops (@a planned): KiCad's commit
   * gave them another net (from the pads they end up on). Each goes into @a diff (side: true); their net
   * changes are returned.
   */
  private sideChanges(scratch: number, captured: CapturedOp[], planned: Set<string>, diff: DiffItem[]): NetChange[] {
    const m = this.model;
    const out: NetChange[] = [];
    for (const c of captured) {
      if (c.kind === "remove" || planned.has(c.kiid)) continue;
      const got = m.info(scratch, c.kiid);
      if (got?.net === undefined) continue;
      if (m.fingerprint(scratch, c.kiid) === m.fingerprint(this.h, c.kiid)) continue;
      const now = m.info(this.h, c.kiid);
      diff.push({ ...diffItem(c.kiid, now, got), side: true });
      if (now?.net !== undefined && now.net !== got.net) out.push({ kiid: c.kiid, label: got.label, expected: now.net, got: got.net });
    }
    return out;
  }

  /** The document now in a new handle of the core (the caller frees it with model.free). */
  copyNow(name = `${this.name}-copy`) {
    if (this.closed) throw new Error(`${this.id} is closed`);
    return this.timedLoad(this.timedSave(this.h), name, this.proNow);
  }

  /** What changed after @a base: each version (seq, who, when, what) and every item it touched. */
  changesSince(base: number) {
    const kiids = new Set<string>();
    const versions: { seq: number; author: string | null; at: number; summary: string }[] = [];
    for (const e of this.storage.journal.range(base, this.seq)) {
      for (const o of e.ops) kiids.add(o.kiid);
      versions.push({ seq: e.seq, author: e.author ?? null, at: e.at, summary: e.summary ?? summaryOf(this.id, e.ops, { source: e.source }) });
    }
    return { versions, kiids };
  }

  /** The project's files changed outside this document (an import): open pages reload them. */
  filesChanged(change: { import: number; files: string[]; by: string }) {
    if (!this.closed) this.broadcast({ t: "files", ...change });
  }

  /** The libraries of its organization changed: open pages read them again. */
  librariesChanged() {
    if (!this.closed) this.broadcast({ t: "libraries" });
  }

  /** The board as KiCad's formatter writes it now, or as it was at an earlier @a seq. */
  save(seq = this.seq): { seq: number; data: Uint8Array } {
    if (this.closed) throw new Error(`${this.id} is closed`);
    if (seq === this.seq) return { seq, data: this.model.save(this.h) };
    if (!Number.isInteger(seq) || seq < 0 || seq > this.seq) throw new Error(`no seq ${seq} (document at ${this.seq})`);
    const h = this.rebuild(seq);
    try {
      return { seq, data: this.model.save(h) };
    } finally {
      this.model.free(h);
    }
  }

  // ---- History (B1)

  /**
   * A page of the history, newest first: the versions before @a before (default: all, from the
   * current seq), at most @a limit; `next` is the `before` of the following page (null: this page
   * reaches seq 1). Every named version comes with each page.
   */
  history(before?: number, limit = 50) {
    const top = before === undefined || !Number.isFinite(before) ? this.seq : Math.max(0, Math.min(this.seq, Math.floor(before) - 1));
    const n = Math.max(1, Math.min(500, Math.floor(limit) || 50));
    const from = Math.max(0, top - n);
    const named = this.storage.names.list();
    const byName = new Map(named.map((v) => [v.seq, v]));
    const versions: VersionInfo[] = [];
    for (const e of this.storage.journal.range(from, top)) versions.push(versionOf(this.id, e, byName));
    versions.reverse();
    return { doc: this.id, seq: this.seq, versions, next: from > 0 ? from + 1 : null, names: named, checkpointEvery: this.checkpointEvery };
  }

  /**
   * The same of the versions that touched @a items, each saying what it did to them (item-history.ts). `uploaded`: the
   * page reaches the start, and some of them came with the document.
   */
  async itemHistory(items: string[], before?: number, limit = 50) {
    const tops = [...new Set(items.map((k) => this.model.topOf(this.h, k)))];
    const page = await this.itemsHistory.page(tops, before, Math.max(1, Math.min(500, Math.floor(limit) || 50)));
    const label = tops.length === 1 && !this.closed ? this.model.info(this.h, tops[0])?.label : undefined;
    return { doc: this.id, seq: this.seq, names: this.names(), checkpointEvery: this.checkpointEvery, ...page, items: { kiids: tops, ...(label ? { label } : {}) } };
  }

  private get itemsHistory() {
    return (this.ofItems ??= new ItemHistory({
      doc: this.id,
      journal: this.storage.journal,
      names: () => this.names(),
      changes: (was, now) => this.model.changes(this.h, was, now),
      uploaded: (kiid) => {
        const cur = this.cursor(0);
        try {
          return this.model.stateOf(cur.h, kiid)?.state ?? null;
        } finally {
          cur.keep();
        }
      },
      label: (kiid) => this.model.info(this.h, kiid)?.label,
      exists: (kiid) => this.model.stateOf(this.h, kiid) !== null,
    }));
  }

  /** The newest version made by a merge from document @a doc, with the version of that one it took. */
  lastMergeFrom(doc: string) {
    return this.itemsHistory.lastFrom(doc);
  }

  /** The versions after @a after up to @a upTo, oldest first, as the history lists them. */
  versions(after: number, upTo: number): VersionInfo[] {
    const byName = new Map(this.storage.names.list().map((v) => [v.seq, v]));
    const out: VersionInfo[] = [];
    for (const e of this.storage.journal.range(after, Math.min(upTo, this.seq))) out.push(versionOf(this.id, e, byName));
    return out;
  }

  names(): VersionName[] {
    return this.storage.names.list();
  }

  /** Name (or rename) version @a seq; everyone with the document open gets the new list. */
  nameVersion(seq: number, name: string, by: string) {
    if (!Number.isInteger(seq) || seq < 0 || seq > this.seq) throw Object.assign(new Error(`no seq ${seq} (document at ${this.seq})`), { status: 400 });
    const clean = name.replace(/\s+/g, " ").trim();
    if (!clean) throw Object.assign(new Error("a version name cannot be empty"), { status: 400 });
    if (clean.length > MAX_NAME) throw Object.assign(new Error(`a version name has at most ${MAX_NAME} characters`), { status: 400 });
    const v: VersionName = { seq, name: clean, by: by.trim().slice(0, 64) || "someone", at: Date.now() };
    this.storage.names.set(v);
    this.broadcast({ t: "names", names: this.names() });
    return v;
  }

  /** Remove version @a seq's name; false if it had none. */
  unnameVersion(seq: number) {
    const removed = this.storage.names.remove(seq);
    if (removed) this.broadcast({ t: "names", names: this.names() });
    return removed;
  }

  /** What restoring all of version @a target takes (B1): the whole-document restore of planHistory(). */
  restoreOps(target: number): { seq: number; target: number; ops: ApplyOp[] } {
    const p = this.planHistory({ mode: "restore", seq: target });
    return { seq: p.seq, target, ops: p.ops };
  }

  /**
   * The document against files someone has (nothing changes): the diff from them to now, as planHistory()'s `compare`
   * gives it from a version. @a name: what the plan calls them. planBoard() has the document they make.
   */
  compareFile(files: Map<string, Uint8Array>, name: string): HistoryPlan {
    if (this.closed) throw new Error(`${this.id} is closed`);
    const m = this.model;
    if (m.kind === "library") throw Object.assign(new Error("Only boards and schematics can be compared with a file."), { status: 400 });
    const t0 = performance.now();
    const live = m.kind === "schematic" ? decodeSheets(m.save(this.h)) : null;
    const data = live ? encodeSheets({ ...live, ...sheetsAmong(files, live, (m as SchematicModel).root) }) : boardAmong(files, this.name).data;
    let other = 0;
    try {
      try {
        other = m.load(data, this.name, this.proNow);
        // (as an import does: a copied sheet's items can have the ids of the ones they were copied from)
        if (live) this.core.schReplaceDuplicateKiids(other);
        else this.core.boardReplaceDuplicateKiids(other);
      } catch (e) {
        throw Object.assign(new Error(`KiCad couldn't read ${name}: ${String((e as Error).message ?? e).replace(/^\w+: /, "")}`), { status: 422 });
      }
      matchByPlace(m, this.h, other);
      const kiids = new Set([...m.items(other), ...m.items(this.h)].map((r) => r.kiid));
      const changed = [...kiids].filter((k) => m.fingerprint(other, k) !== m.fingerprint(this.h, k));
      const diff = changed.map((k) => diffBetween(m, k, other, this.h));
      const plan = this.finishPlan({ mode: "compare", file: name, ops: [], diff, conflicts: [], netChanges: [], t0 });
      this.plans.set(plan.id, { data: m.save(other), at: Date.now() });
      plan.ms = +(performance.now() - t0).toFixed(1);
      this.forgetPlans();
      return plan;
    } finally {
      if (other) m.free(other);
    }
  }

  /** The result board of a recent plan (what its group will make), or undefined once forgotten. */
  planBoard(id: string) {
    this.forgetPlans();
    return this.plans.get(id)?.data;
  }

  private forgetPlans() {
    const old = Date.now() - PLAN_KEEP_MS;
    for (const [id, p] of this.plans) if (p.at < old) this.plans.delete(id);
    while (this.plans.size > PLANS_KEPT) this.plans.delete(this.plans.keys().next().value!);
  }

  /** A handle on the document at @a seq that walks forward (goto) by replaying the journal, or
   *  loads a nearer save when that costs less (measured). The caller frees it. */
  private cursor(seq: number) {
    const load = (s: number) => (s === this.seq ? this.nowHandle(`${this.name}-at-${s}`) : this.rebuild(s));
    // The version the last plan rebuilt, if it is at or a little before this one
    const sp = this.takeSpare(seq);
    let h = sp ? sp.h : load(seq);
    let at = sp ? sp.at : seq;
    const goto = (t: number) => {
      if (t === at) return;
      if (t < at || this.replayMs(at, t) > this.loadMs(t)) {
        this.model.free(h);
        h = 0;
        h = load(t);
      } else this.replay(h, at, t);
      at = t;
    };
    goto(seq);
    return {
      get h() {
        return h;
      },
      get at() {
        return at;
      },
      goto,
      /** Keep it a little while for the next plan (instead of freeing it). */
      keep: () => {
        if (!h) return;
        this.keepSpare(h, at);
        h = 0;
      },
      /** Walked to the document's seq and handed over: a copy of the document now (the caller frees it). */
      takeNow: () => {
        goto(this.seq);
        const now = h;
        h = 0;
        return now;
      },
      free: () => {
        if (h) this.model.free(h);
        h = 0;
      },
    };
  }

  /**
   * A version rebuilt by the last plan, kept PLAN_SPARE_MS: the next plan usually needs it again (a
   * restore after its comparison, a replay planned again after Skip or Take, a plan made again because
   * the document moved on while the user looked).
   */
  private spare: { h: number; at: number; timer: NodeJS.Timeout } | null = null;

  private takeSpare(seq: number) {
    const sp = this.spare;
    if (!sp || sp.at > seq || this.replayMs(sp.at, seq) > this.loadMs(seq)) return null;
    clearTimeout(sp.timer);
    this.spare = null;
    return sp;
  }

  private keepSpare(h: number, at: number) {
    this.dropSpare();
    const timer = setTimeout(() => this.dropSpare(), PLAN_SPARE_MS);
    timer.unref();
    this.spare = { h, at, timer };
  }

  private dropSpare() {
    if (!this.spare) return;
    clearTimeout(this.spare.timer);
    this.model.free(this.spare.h);
    this.spare = null;
  }

  /** The items each group after @a after (to now) touched, in order. */
  private touchedAfter(after: number) {
    return [...this.groupsAfter(after)].map((g) => ({ seq: g.seq, kiids: g.kiids }));
  }

  /** The items the group at @a seq touched. */
  private touchedAt(seq: number): string[] {
    if (seq > this.recentFrom) return this.recent[seq - this.recentFrom - 1]?.kiids ?? [];
    return this.storage.journal.get(seq)?.ops.map((o) => o.kiid) ?? [];
  }

  /**
   * The history operations' one engine (B1, B1b; docs/design/collab-protocol.md "History"): restore
   * version N (all of it, an area or some items), revert one version, replay chosen versions, or
   * compare a version with now. Item states at the seqs it needs come from one rebuild walked forward;
   * only items the journal says changed can differ, and "the same" is the item's fingerprint. The ops
   * are checked to apply to the document now as one commit (the client applies them as one group in
   * one commit: KiCad's commit gives tracks the net of the pads they end up on, so op by op could
   * leave a track on a net it never had), and what that commit makes is the plan's result (its diff,
   * the nets KiCad's commit sets, and the board the page shows before the user confirms).
   */
  planHistory(req: PlanRequest, theirs?: TheirChanges): HistoryPlan {
    if (this.closed) throw new Error(`${this.id} is closed`);
    const t0 = performance.now();
    /** Where the time goes (ms): rebuilding the version, item states, the copy of now, the commit, the
     *  diff, the result's save. */
    const phases: Record<string, number> = {};
    let mark = t0;
    const lap = (k: string) => {
      const n = performance.now();
      phases[k] = +((phases[k] ?? 0) + n - mark).toFixed(1);
      mark = n;
    };
    const bad = (m: string) => Object.assign(new Error(m), { status: 400 });
    const seqOk = (s: unknown, min = 0): s is number => Number.isInteger(s) && (s as number) >= min && (s as number) <= this.seq;
    const { mode } = req;
    if (!["restore", "revert", "replay", "compare", "merge"].includes(mode) || (mode === "merge" && !theirs)) throw bad(`unknown mode ${JSON.stringify(mode)}`);
    const area = req.area;
    if (area !== undefined) {
      if (!Array.isArray(area) || area.length !== 4 || !area.every(Number.isFinite) || area[2] < 0 || area[3] < 0)
        throw bad("area is [x, y, width, height] in nm");
      if (this.model.kind !== "board") throw bad("an area restore is for boards");
    }
    if (req.kiids !== undefined && (!Array.isArray(req.kiids) || !req.kiids.every((k) => typeof k === "string"))) throw bad("kiids is a list of KIIDs");
    const only = req.kiids ? new Set(req.kiids.map((k) => this.model.topOf(this.h, k))) : null;
    const take = new Set(Array.isArray(req.take) ? req.take : []);
    const names = new Map(this.storage.names.list().map((n) => [n.seq, n]));
    const byOf = (seq: number | undefined): PlanConflict["by"] => {
      const e = seq === undefined ? undefined : this.storage.journal.get(seq);
      if (!e) return null;
      const v = versionOf(this.id, e, names);
      return { seq: e.seq, at: e.at, author: v.author, summary: v.summary };
    };
    const m = this.model;
    const fp = (h: number, kiid: string) => m.fingerprint(h, kiid);
    /** An item as it is on a handle: its state, fingerprint and summary. */
    const snap = (h: number, kiid: string) => ({ state: m.stateOf(h, kiid), fp: fp(h, kiid), info: m.info(h, kiid) });
    type Snap = ReturnType<typeof snap>;
    const inArea = (i: ItemSummary | null | undefined) => !!i?.bbox && intersects(i.bbox, area!);
    /** In the area (KiCad's bounding box at the version or now intersects it) and among the items asked. */
    const wanted = (kiid: string, then: ItemSummary | null | undefined) =>
      (!only || only.has(kiid)) && (!area || inArea(then) || inArea(m.info(this.h, kiid)));

    /** What each item should become (absent: removed), from the version it comes from. */
    const wants = new Map<string, Snap>();
    /** The version each item's wanted state is from. */
    const from = new Map<string, number>();
    /** merge: items both sides changed, each in other properties: those that change here. */
    const partly = new Map<string, string[]>();
    const conflicts: PlanConflict[] = [];
    /** compare: each changed item at version N. */
    const before = new Map<string, Snap>();
    let target: number | undefined;
    let seqs: number[] | undefined;
    let source: OpSource | undefined;
    const cursors: ReturnType<DocSession["cursor"]>[] = [];
    const scratches: number[] = [];
    /** Is @a now the zone @a was with only another fill, or a teardrop? */
    const filled = (was: Snap, now: Snap["state"]) => was.info?.type === "ZONE" && !!followsFrom(was.state?.state, now?.state);
    try {
      if (mode === "restore" || mode === "compare") {
        if (!seqOk(req.seq)) throw bad(`no seq ${req.seq} (document at ${this.seq})`);
        const n = req.seq;
        target = n;
        const changed = new Set<string>();
        for (const g of this.touchedAfter(n)) for (const k of g.kiids) changed.add(k);
        if (changed.size) {
          const then = this.cursor(n);
          cursors.push(then);
          lap("rebuild");
          for (const kiid of changed) {
            if (only && !only.has(kiid)) continue;
            if (fp(then.h, kiid) === fp(this.h, kiid)) continue;
            const s = snap(then.h, kiid);
            if (!wanted(kiid, s.info)) continue;
            if (mode === "compare") before.set(kiid, s);
            else {
              wants.set(kiid, s);
              from.set(kiid, n);
            }
          }
        }
        if (mode === "restore")
          source = { doc: this.id, seq: n, what: area ? "Restore area" : only ? "Restore selection" : "Restore" };
      } else if (mode === "revert") {
        const k = req.seqs?.[0];
        if (req.seqs?.length !== 1 || !seqOk(k, 1)) throw bad(`revert one version from 1 to ${this.seq}`);
        target = k;
        seqs = [k];
        const kiids = [...new Set(this.touchedAt(k))];
        const last = new Map<string, number>();
        for (const g of this.touchedAfter(k)) for (const x of g.kiids) last.set(x, g.seq);
        const cur = this.cursor(k - 1);
        cursors.push(cur);
        lap("rebuild");
        const was = new Map(kiids.map((x) => [x, snap(cur.h, x)]));
        cur.goto(k);
        for (const x of kiids) {
          const prior = was.get(x)!;
          if (!wanted(x, prior.info)) continue;
          const live = fp(this.h, x);
          if (live === prior.fp) continue; // already as it was before k
          const then = snap(cur.h, x);
          // (A later fill is nobody's change, and one that k made is made again after the revert)
          if (live === then.fp || filled(then, m.stateOf(this.h, x))) {
            wants.set(x, prior);
            from.set(x, k - 1);
          } else if (filled(prior, then.state)) continue;
          else conflicts.push({ kiid: x, ...labelled(prior.info ?? m.info(cur.h, x)), reason: live ? "changed" : "deleted", by: byOf(last.get(x)), taken: false });
        }
        source = { doc: this.id, seq: k, what: "Revert" };
      } else if (mode === "merge") {
        const open = (d: SavedDoc) => {
          const h = m.load(d.data, this.name, d.pro);
          scratches.push(h);
          return h;
        };
        const now = open(theirs!.now);
        /** Is there something in the sheet @a kiid now that wasn't there on @a h? (Its files are the sheet's, not items) */
        const holdsMore = (h: number, kiid: string) => {
          const [was, live] = [m.stateOf(h, kiid)?.files, m.stateOf(this.h, kiid)?.files];
          return !!was && !!live && Object.entries(live).some(([path, text]) => was[path] !== text);
        };
        /** Changed on both sides. */
        const both: { kiid: string; base: number; was: Snap; then: Snap }[] = [];
        const met = new Set<string>();
        for (const { base, kiids, undone, unless } of theirs!.since) {
          const list = [...kiids].filter((k) => !met.has(k));
          if (!list.length) continue;
          const h = open(base);
          const parted = unless && open(unless);
          lap("rebuild");
          for (const kiid of list) {
            met.add(kiid);
            const was = snap(h, kiid);
            const then = snap(now, kiid);
            if (parted !== undefined && then.fp === fp(parted, kiid)) continue;
            const live = fp(this.h, kiid);
            if (was.fp === then.fp || live === then.fp) continue;
            // (A zone's fill isn't anybody's change: what is merged is filled here)
            if (filled(was, then.state)) continue;
            if ((live === was.fp && (then.state || !holdsMore(h, kiid))) || filled(was, m.stateOf(this.h, kiid))) wants.set(kiid, then);
            else if (!undone) both.push({ kiid, base: h, was, then });
          }
        }
        const last = new Map<string, number>();
        if (both.length) for (const g of this.touchedAfter(theirs!.parted)) for (const k of g.kiids) last.set(k, g.seq);
        for (const { kiid, base, was, then } of both) {
          const live = m.stateOf(this.h, kiid);
          if (kiid === PROJECT_FILE_KIID && live && was.state && then.state) {
            const text = (s: { state: string }) => Buffer.from(s.state, "base64").toString("utf8");
            const merged = mergeProjectFile(text(was.state), text(then.state), text(live));
            if (merged !== null) {
              wants.set(kiid, { ...then, state: { ...then.state, state: Buffer.from(merged).toString("base64") } });
              continue;
            }
          } else if (live && was.state && then.state) {
            // Their edit as this document's editors would have sent it, made where it was (it keeps what others changed
            // when setting its properties is all it does)
            const r = JSON.parse(m.apply(base, JSON.stringify([{ kind: "modify", kiid, state: then.state.state }]), true)) as { ok: boolean; ops?: CapturedOp[] };
            const edit = r.ops?.find((o) => o.kiid === kiid);
            const between = (state: string) => new Set(m.changes(this.h, state, live.state).map((c) => c.name));
            const [here, open] = [between(was.state.state), between(then.state.state)];
            // (What both changed the same way is settled)
            const props = edit?.props?.filter((p) => open.has(p));
            if (r.ok && edit?.complete && props && !props.some((p) => here.has(p))) {
              if (props.length) {
                wants.set(kiid, then);
                partly.set(kiid, props);
              }
              continue;
            }
          }
          const taken = take.has(kiid);
          conflicts.push({ kiid, ...labelled(then.info ?? m.info(this.h, kiid) ?? was.info), reason: live ? "changed" : "deleted", by: byOf(last.get(kiid)), taken });
          if (taken) wants.set(kiid, then);
        }
        source = theirs!.source;
      } else {
        const list = [...new Set(req.seqs ?? [])].sort((a, b) => a - b);
        if (!list.length || !list.every((s) => seqOk(s, 1))) throw bad(`replay versions from 1 to ${this.seq}`);
        seqs = list;
        const chosen = new Set(list);
        const groups = this.touchedAfter(list[0] - 1);
        // Per item: the oldest and newest chosen version that touched it
        const first = new Map<string, number>();
        const newest = new Map<string, number>();
        for (const g of groups) {
          if (!chosen.has(g.seq)) continue;
          for (const x of g.kiids) {
            if (!first.has(x)) first.set(x, g.seq);
            newest.set(x, g.seq);
          }
        }
        // Unchosen versions that touched it: between its chosen ones, and the newest after its first
        const between = new Map<string, number>();
        const lastOther = new Map<string, number>();
        for (const g of groups) {
          if (chosen.has(g.seq)) continue;
          for (const x of g.kiids) {
            const f = first.get(x);
            if (f === undefined || g.seq < f) continue;
            lastOther.set(x, g.seq);
            if (g.seq < newest.get(x)!) between.set(x, g.seq);
          }
        }
        const base = new Map<string, Snap>();
        const goal = new Map<string, Snap>();
        const cur = this.cursor(list[0] - 1);
        cursors.push(cur);
        lap("rebuild");
        for (const q of list) {
          cur.goto(q - 1);
          for (const [x, f] of first) if (f === q) base.set(x, snap(cur.h, x));
          cur.goto(q);
          for (const [x, n] of newest) if (n === q) goal.set(x, snap(cur.h, x));
        }
        for (const [x, g] of goal) {
          if (!wanted(x, g.info)) continue;
          const live = fp(this.h, x);
          if (live === g.fp) continue; // already as replaying would make it
          const was = base.get(x)!;
          const b = between.get(x);
          const changedSince = live !== was.fp && !filled(was, m.stateOf(this.h, x));
          if ((b !== undefined || changedSince) && filled(was, g.state)) continue; // (filled again after the replay)
          if (b !== undefined || changedSince) {
            const taken = take.has(x);
            conflicts.push({
              kiid: x,
              ...labelled(g.info ?? m.info(this.h, x) ?? was.info),
              reason: b !== undefined ? "between" : live ? "changed" : "deleted",
              by: byOf(b ?? lastOther.get(x)),
              taken,
            });
            if (!taken) continue;
          }
          wants.set(x, g);
          from.set(x, newest.get(x)!);
        }
        source = { doc: this.id, seq: list[list.length - 1], what: "Replay", seqs: list };
      }

      // ---- compare: the diff of version N against now, no ops
      if (mode === "compare") {
        const diff: DiffItem[] = [...before].map(([kiid, s]) => diffBetween(m, kiid, s, this.h));
        lap("states");
        cursors[0]?.keep();
        return this.finishPlan({ mode, target, ops: [], diff, conflicts, netChanges: [], phases, t0 });
      }

      // ---- the ops: each item set to what it should become
      const opOf = (kiid: string, s: Snap, now: ReturnType<DocModel["stateOf"]>): ApplyOp | null => {
        const st = s.state;
        if (!st) return now ? { kind: "remove", kiid } : null;
        if (!now) return { kind: "add", kiid, state: st.state, ...(st.parent ? { parent: st.parent } : {}), ...(st.files ? { files: st.files } : {}) };
        const props = partly.get(kiid);
        return props ? { kind: "props", kiid, state: st.state, props } : { kind: "modify", kiid, state: st.state };
      };
      let ops = [...wants].flatMap(([kiid, s]) => opOf(kiid, s, m.stateOf(this.h, kiid)) ?? []);
      // A schematic sheet's add or remove carries its files, and with them the items in them: the
      // sheets go first, and an item a sheet already brings back (or takes away) is left out
      const carries = (o: ApplyOp) => "files" in o || !!m.stateOf(this.h, o.kiid)?.files;
      if (ops.some(carries)) {
        const sheets = ops.filter(carries);
        const s = m.load(m.save(this.h), `${this.name}-plan`);
        scratches.push(s);
        const r = JSON.parse(m.apply(s, JSON.stringify(sheets), false)) as { ok: boolean; error?: string };
        if (!r.ok) throw new Error(`${planWhat(source, this.id)}: ${r.error}`);
        const kept = new Set(sheets.map((o) => o.kiid));
        ops = [...sheets, ...ops.filter((o) => !kept.has(o.kiid) && opOf(o.kiid, wants.get(o.kiid)!, m.stateOf(s, o.kiid)))];
      }
      // ---- the ops must apply as one commit to the document as it is; what that commit makes
      lap("states");
      // A copy of the document now: the version walked forward when that costs less (measured) than
      // a rebuild from the nearest save or a copy (save and load); otherwise the version is kept for
      // the next plan
      const cur = cursors[0];
      let scratch: number;
      if (cur && this.replayMs(cur.at, this.seq) <= this.loadMs(this.seq)) scratch = cur.takeNow();
      else {
        scratch = this.nowHandle(`${this.name}-plan`);
        cur?.keep();
      }
      scratches.push(scratch);
      lap("copy");
      const r = JSON.parse(m.apply(scratch, JSON.stringify(ops), true)) as { ok: boolean; error?: string; ops?: CapturedOp[] };
      lap("apply");
      if (!r.ok) throw new Error(`${planWhat(source, this.id)}: ${r.error}`);
      const planned = new Set(ops.map((o) => o.kiid));
      const diff: DiffItem[] = ops.map((o) => diffBetween(m, o.kiid, this.h, scratch));
      const netChanges: NetChange[] = [];
      for (const c of r.ops ?? []) {
        if (c.kind === "remove" || !planned.has(c.kiid)) continue;
        const got = m.info(scratch, c.kiid);
        if (got?.net === undefined) continue;
        const asked = wants.get(c.kiid)?.info?.net;
        if (asked !== undefined && asked !== got.net) netChanges.push({ kiid: c.kiid, label: got.label, expected: asked, got: got.net, from: from.get(c.kiid) });
      }
      netChanges.push(...this.sideChanges(scratch, r.ops ?? [], planned, diff));
      lap("diff");
      const plan = this.finishPlan({ mode, target, seqs, source, ops, diff, conflicts, netChanges, phases, t0 });
      this.plans.set(plan.id, { data: m.save(scratch), at: Date.now() });
      lap("save");
      plan.ms = +(performance.now() - t0).toFixed(1);
      this.forgetPlans();
      return plan;
    } finally {
      for (const c of cursors) c.free();
      for (const s of scratches) m.free(s);
    }
  }

  private finishPlan(p: Omit<HistoryPlan, "id" | "doc" | "seq" | "counts" | "bbox" | "ms"> & { t0: number }): HistoryPlan {
    const { t0, ...rest } = p;
    const counts = { added: 0, removed: 0, changed: 0 };
    let bbox: Box | null = null;
    const made = p.diff.filter((d) => !d.follows);
    for (const d of made) counts[d.change]++;
    for (const d of made.length ? made : p.diff) for (const b of [d.before, d.after]) if (b) bbox = union(bbox, b);
    return { id: randomUUID(), doc: this.id, seq: this.seq, ...rest, counts, bbox, ms: +(performance.now() - t0).toFixed(1) };
  }

  /**
   * An agent's edit (mcp.ts): @a steps, each one of the core's edit calls (a capturing commit, `{ok, error?, ops}`
   * JSON), run in order on a copy of the board as it is now; what they change together is applied as one group by
   * @a author, journaled and broadcast like any edit; or only reported ("dryRun"); or kept for a person to accept
   * ("propose": @a proposal, the agent's account and note). All of it runs without yielding, so no other group lands
   * between the copy and the apply.
   */
  agentEdit(
    steps: ((core: KiCadCore, board: number) => string)[],
    author: string,
    mode: "apply" | "dryRun" | "propose",
    proposal?: { userId: string; note: string | null },
  ): { ok: true; seq: number; summary: string; changed: AgentProposal["changed"]; proposal?: string } | { ok: false; error: string } {
    if (this.closed) return { ok: false, error: `${this.id} is closed` };
    const copy = this.model.load(this.model.save(this.h), this.name, this.pro);
    let merged: CapturedOp[];
    try {
      const all: CapturedOp[] = [];
      for (const step of steps) {
        const r = JSON.parse(step(this.core, copy)) as { ok: boolean; error?: string; ops?: CapturedOp[] };
        if (!r.ok) return { ok: false, error: r.error ?? "the edit was refused" };
        all.push(...(r.ops ?? []));
      }
      merged = mergeCaptured(all);
    } finally {
      this.model.free(copy);
    }
    const changed = merged.map((o) => ({ kind: o.kind, kiid: o.kiid, type: o.type }));
    if (!merged.length) return { ok: true, seq: this.seq, summary: "nothing changed", changed };
    const summary = summaryOf(this.id, merged, {});
    if (mode === "dryRun") return { ok: true, seq: this.seq, summary, changed };
    const ops: ApplyOp[] = merged.map((o): ApplyOp => {
      if (o.kind === "remove") return { kind: "remove", kiid: o.kiid };
      if (!o.after) throw new Error(`${o.kind} ${o.kiid} without an after-state`);
      if (o.kind === "modify") return { kind: "modify", kiid: o.kiid, state: o.after };
      // (a schematic item goes in its sheet file; a new sheet brings its files)
      return { kind: "add", kiid: o.kiid, state: o.after, ...(o.parent ? { parent: o.parent } : {}), ...(o.files ? { files: o.files } : {}) };
    });
    if (mode === "propose") {
      if (!proposal) throw new Error("a proposal needs its account");
      const p: StoredProposal = {
        id: randomUUID(),
        author,
        userId: proposal.userId,
        note: proposal.note,
        baseSeq: this.seq,
        summary,
        changed,
        at: Date.now(),
        status: "pending",
        ops,
        base: Object.fromEntries(ops.map((o) => [o.kiid, this.model.fingerprint(this.h, o.kiid)])),
      };
      this.proposalStore.put(p);
      this.broadcast({ t: "proposals", id: p.id, status: p.status });
      return { ok: true, seq: this.seq, summary, changed, proposal: p.id };
    }
    const r = this.applyServerGroup(`agent-${randomUUID()}`, ops, author);
    return r.ok ? { ok: true, seq: r.seq, summary: r.summary, changed } : r;
  }

  /** Agents' proposals, newest first, without their ops (what pages and agents list). */
  proposals(): AgentProposal[] {
    return this.proposalStore
      .list()
      .map(({ ops: _ops, base: _base, ...p }) => p)
      .reverse();
  }

  /** Proposal @a id's items that changed since it was made (each a KIID; none: it still applies as made). */
  private proposalChanged(p: StoredProposal): string[] {
    return Object.entries(p.base)
      .filter(([kiid, fp]) => this.model.fingerprint(this.h, kiid) !== fp)
      .map(([kiid]) => kiid);
  }

  private pendingProposal(id: string): StoredProposal {
    const p = this.proposalStore.list().find((x) => x.id === id);
    if (!p) throw Object.assign(new Error(`no proposal ${id}`), { status: 404 });
    if (p.status !== "pending") throw Object.assign(new Error(`proposal ${id} was already ${p.status}`), { status: 409 });
    return p;
  }

  /** What accepting proposal @a id would do now, as History's plans say it (its preview: planOps). 409: items it
   *  touches changed since it was made. */
  planProposal(id: string): HistoryPlan {
    const p = this.pendingProposal(id);
    const stale = this.proposalChanged(p);
    if (stale.length) throw Object.assign(new Error(`${stale.length} of the items it changes changed since it was made: it can be proposed again`), { status: 409, stale });
    const plan = this.planOps(this.seq, p.ops, { doc: this.id, seq: p.baseSeq, what: `Proposal by ${p.author}` }, []);
    if (!plan) throw new Error("the board moved on while planning");
    return plan;
  }

  /**
   * Accept (one group, authored "<agent> (accepted by <by>)") or reject proposal @a id. 409 when it was answered
   * already, or (accepting) items it touches changed since it was made.
   */
  answerProposal(id: string, accept: boolean, by: string, reason?: string): AgentProposal {
    const p = this.pendingProposal(id);
    let seq: number | undefined;
    if (accept) {
      const stale = this.proposalChanged(p);
      if (stale.length) throw Object.assign(new Error(`${stale.length} of the items it changes changed since it was made: it can be proposed again`), { status: 409, stale });
      const r = this.applyServerGroup(`proposal-${p.id}`, p.ops, `${p.author} (accepted by ${by})`);
      if (!r.ok) throw Object.assign(new Error(`the proposal didn't apply: ${r.error}`), { status: 409 });
      seq = r.seq;
    }
    const decided: StoredProposal = { ...p, status: accept ? "accepted" : "rejected", decided: { by, at: Date.now(), ...(reason ? { reason } : {}), ...(seq !== undefined ? { seq } : {}) } };
    this.proposalStore.put(decided);
    this.broadcast({ t: "proposals", id: p.id, status: decided.status });
    const { ops: _ops, base: _base, ...out } = decided;
    return out;
  }

  /** Call @a f with the new seq after each accepted group (journaled, before it is broadcast). */
  onChange(f: (seq: number) => void) {
    this.changeListeners.push(f);
  }

  /** Every item an op can name, in the document's order (DocModel.items): what agents list (mcp.ts). */
  items() {
    return this.model.items(this.h);
  }

  /** A board item as the core describes it (core-harness/src/collab.cpp ItemInfo), or null if absent. */
  itemDetail(kiid: string): Record<string, unknown> | null {
    if (this.model.kind !== "board") throw new Error("item details are for boards");
    return JSON.parse(this.core.itemInfo(this.h, kiid)) as Record<string, unknown> | null;
  }

  /** A schematic item's properties and fields (the schematic inspector's), or null if it has none. */
  schProperties(kiid: string): SchItemProperties | null {
    if (this.model.kind !== "schematic") throw new Error("schematic properties are for schematics");
    const r = JSON.parse(this.core.schItemProperties(this.h, kiid)) as SchItemProperties;
    return r.ok ? r : null;
  }

  info() {
    const ms = [...this.stats.applyMs].sort((a, b) => a - b);
    return {
      id: this.id,
      name: this.name,
      seq: this.seq,
      lastChange: this.lastChange || null,
      clients: [...this.clients].map((c) => c.peer),
      groups: this.stats.groups,
      rejected: this.stats.rejected,
      merged: this.stats.merged,
      applyMsMedian: ms.length ? ms[Math.floor(ms.length / 2)] : null,
      applyMsMax: ms.length ? ms[ms.length - 1] : null,
    };
  }
}
