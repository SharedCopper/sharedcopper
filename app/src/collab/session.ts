// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The client end of live collaboration (docs/design/collab-protocol.md):
//
//  - local edits run in the core first (optimistic, 0 ms) and are sent as one op group per commit,
//    tagged with the last server seq applied here (baseSeq)
//  - server op groups are applied through the core (no local undo entry); items this client has
//    pending edits on are rebased: set to the server's state, then the pending edits re-applied
//    on top (per property when the edit's property list is complete)
//  - a rejected group is rolled back to the last server-confirmed state of its items
//  - undo/redo cover this client's own groups only, as inverse ops against the current state
//  - presence (cursor, selection, drag preview) and job results are relayed by the server
//  - the connection heals itself: a heartbeat finds a dead socket, the session reconnects (with
//    backoff, and at once when the tab comes back or the network does) and resumes where it was:
//    the server sends what changed since, and which of the groups sent before the drop it already
//    has. The rest are resent in order, when others changed something made again first, on the document as it is now
//    (remake()). Nothing is sent until that resume is applied.
//  - what waits for the connection is kept in this browser too (unsent.ts), so a page that is closed or crashes
//    meanwhile leaves it to the next one on the document: keepUnsent() puts it on top and sends it
//  - a deleted document (`deleted`, or a close with CLOSE_DELETED) ends the session: no reconnect
//  - so does access taken away while connected (`revoked`, or a close with CLOSE_NO_ACCESS); access cut to
//    watching (`access`, or the welcome's readOnly) leaves it connected, watch-only (readOnly)
//  - history (B1): every sequenced group is a version (onVersion); named versions arrive as `names`;
//    a restore is a version's state applied here in one commit and sent as this client's own group
//  - a group the server applies for this client (accepted MCAD changes: adopt) goes on its undo stack as
//    if it were its own: one undo takes it back
//
// Every core interaction goes through one queue, so server messages, local edits and undo never
// interleave inside the core.
//
// One session per document: a board (the core's board, sharedcopper.collab.v1.*), a project's
// schematic (the core's schematic, sharedcopper.schcollab.v1.*: every sheet of the project in one
// document, each op naming its sheet file as "parent"), or a library of symbols or footprints
// (sharedcopper.symlibdoc.v1.*, sharedcopper.fplibdoc.v1.*: an item's parent is its symbol or footprint), or a drawing
// sheet (sharedcopper.sheetdoc.v1.*). The rules are the same.

import type { ChipModules } from "../chip-modules";
import type { CoreClient } from "../client";
import { followPlans, joined, plansOf } from "./swapped-plans";
import type { EditResult, OpSource } from "../protocol";
import type {
  ApplyOp,
  AgentProposal,
  CapturedOp,
  ClientMessage,
  DeletedDoc,
  AutorouteOptions,
  AutorouteProgress,
  AutorouteResult,
  AutorouterInfo,
  AutorouteSwap,
  DrcResult,
  ErcResult,
  McadNotice,
  Peer,
  PresenceState,
  ServerMessage,
  VersionInfo,
  VersionName,
} from "./protocol";

/** What a page whose board (or project) was deleted says. (Here, not in delete-doc.ts: this module
 *  runs under Node too, in the exchange CLI, and keeps to type-only imports.) */
export const deletedNotice = (kind: "board" | "project" | "library") =>
  kind === "library" ? "This library was removed from the project." : `This ${kind} was deleted. An admin can restore it.`;

const edits = (n: number) => (n === 1 ? "1 edit" : `${n} edits`);

type Welcome = Extract<ServerMessage, { t: "welcome" }>;

/** The server closes a deleted document's sockets with this code (server/src/session.ts CLOSE_DELETED). */
export const CLOSE_DELETED = 4410;

/** The server closes a connection that may no longer read its document with this code (server/src/session.ts
 *  CLOSE_NO_ACCESS). */
export const CLOSE_NO_ACCESS = 4403;

/** What the page says when its access was taken away and the server gave no reason. */
const NO_ACCESS_TEXT = "You no longer have access to this document.";

/** connect() fails with this when the document was deleted (or this page may no longer read it): its message is
 *  what the page shows. */
export class DocumentDeletedError extends Error {}

/** Heartbeat period, and how long a ping may go unanswered before the socket counts as dead. */
const PING_EVERY_MS = 15_000;
const PING_TIMEOUT_MS = 10_000;
/** How often the others hear of a moving cursor, a drag, or a shape being drawn, at most. */
const PRESENCE_MS = 30;
/** A refill of zones after an edit that takes longer than this is the server's to do: nothing else happens on the page
 *  meanwhile. */
const FILL_HERE_MS = 250;
/** The same for a fill that somebody asked for. */
const FILL_ASKED_MS = 1000;
/** How the gid of the server's automatic fills begins (server/src/history.ts). */
const AUTO_FILL = "fill-auto-";
/** Reconnect backoff: first retry, ceiling. */
const RETRY_FIRST_MS = 500;
const RETRY_MAX_MS = 10_000;

/** What an import changed in the document's project. */
interface FilesChange {
  import: number;
  files: string[];
  by: string;
}

export interface PendingGroup {
  gid: string;
  baseSeq: number;
  /** The gid of the group at baseSeq: is it still the same history? */
  baseGid: string | null;
  ops: CapturedOp[];
  sentAt: number;
  /**
   * Where the group came from, so a rejection can drop it from the right stack. "retract": it takes
   * this client's last group back, and that group leaves the undo stack (pcbnew's drawing tool
   * popping the line it just committed).
   */
  origin: "edit" | "undo" | "redo" | "retract";
  /** Another document's state the group was computed from (Update PCB from Schematic). */
  source?: OpSource;
  /** The plugin that made it. */
  via?: string;
}

export interface RemotePeer extends Peer {
  presence: PresenceState;
}

export interface LatencySample {
  seq: number;
  kind: "peer" | "ack";
  /** commit on the sender -> applied in this client's core (peer) / server echo received (ack), ms */
  ms: number;
  /** server validate + apply time, ms */
  serverMs: number;
  /** time to apply in this client's core, ms */
  applyMs: number;
  ops: number;
}

export interface JobState {
  jid: string;
  status: "running" | "done" | "error";
  by: string;
  seq: number;
  error?: string;
}

type Listener = () => void;

const uid = () => crypto.randomUUID();

/**
 * An op's sheet file, for an add, and the sheet files a sheet brings with it (schematic documents;
 * boards have neither).
 */
const parentOf = (op: { parent?: string; files?: Record<string, string> }) => ({
  ...(op.parent ? { parent: op.parent } : {}),
  ...(op.files ? { files: op.files } : {}),
});

/** What the canvas's tools need of a session: a library to look at stands in for one with edits that are refused. */
export type ToolSession = Pick<CollabSession, "edit" | "beginDrag" | "endDrag" | "presence">;

/** The project file's pseudo item (core-harness/src/project_file.h): the board's design rules and net classes. */
export const PROJECT_FILE_KIID = "project-file";

/** A document's edits the server doesn't have, kept where a page that is gone can't lose them (unsent.ts). */
export interface UnsentStore {
  keep(groups: PendingGroup[]): Promise<void>;
  drop(gids: string[]): Promise<void>;
  /** How many groups pages that are gone left. */
  waiting(): Promise<number>;
  /** Those groups, in order: this page's to send from now on. */
  adopt(): Promise<PendingGroup[]>;
}

/** An item as the server has it (null: absent). */
interface ServerItem {
  state: string | null;
  parent?: string;
  files?: Record<string, string>;
}

/** An edit whose echo takes this long is kept (UnsentStore), as one made offline is at once. */
const KEEP_AFTER_MS = 1500;

/** Ops that change the board's project settings: the whole file, or one of Board Setup's pieces
 *  (core-harness/src/board_setup.h: "board-...", and the net classes and text variables it shares with
 *  Schematic Setup). */
const touchesProject = (ops: { kiid: string }[]) =>
  ops.some((o) => o.kiid === PROJECT_FILE_KIID || o.kiid === "net-settings" || o.kiid === "text-variables" || o.kiid === "design-rules" || o.kiid.startsWith("board-"));

/** The core requests of a document kind. */
const API = {
  board: { apply: "sharedcopper.collab.v1.Apply", stateOf: "sharedcopper.collab.v1.StateOf" },
  schematic: { apply: "sharedcopper.schcollab.v1.Apply", stateOf: "sharedcopper.schcollab.v1.StateOf" },
  symbols: { apply: "sharedcopper.symlibdoc.v1.Apply", stateOf: "sharedcopper.symlibdoc.v1.StateOf" },
  footprints: { apply: "sharedcopper.fplibdoc.v1.Apply", stateOf: "sharedcopper.fplibdoc.v1.StateOf" },
  "drawing-sheet": { apply: "sharedcopper.sheetdoc.v1.Apply", stateOf: "sharedcopper.sheetdoc.v1.StateOf" },
} as const;

/** Inverse of an op, against whatever the item is now (see "Undo" in the design doc). */
function inverse(op: CapturedOp, exists: boolean): ApplyOp | null {
  switch (op.kind) {
    case "add":
      return exists ? { kind: "remove", kiid: op.kiid } : null;
    case "remove":
      return !exists && op.before ? { kind: "add", kiid: op.kiid, state: op.before, ...parentOf(op) } : null;
    case "modify":
      if (!exists || !op.before) return null;
      // Only the properties this op changed go back, so other users' later edits of other
      // properties of the same item survive; without a complete property list, the whole item.
      return op.complete && op.props?.length
        ? { kind: "props", kiid: op.kiid, state: op.before, props: op.props }
        : { kind: "modify", kiid: op.kiid, state: op.before };
  }
}

/** @a op once more, on an item that is @a local now (null: absent): only the properties it changed, when it lists them. */
function again(op: CapturedOp, local: string | null): ApplyOp | null {
  const { kiid } = op;
  if (op.kind === "remove") return local !== null ? { kind: "remove", kiid } : null;
  if (!op.after) return null;
  if (op.kind === "add") return local === null ? { kind: "add", kiid, state: op.after, ...parentOf(op) } : null;
  if (local === null) return null;
  return op.complete && op.props?.length ? { kind: "props", kiid, state: op.after, props: op.props } : { kind: "modify", kiid, state: op.after };
}

/**
 * One edit of two documents: an autoroute that traded nets between pins, and the schematic that followed. A
 * group on each, undone and redone together: `board` and `schematic` are the groups as they are on their undo (or
 * redo) stacks now.
 */
interface Pair {
  /** What the edit did, for messages ("pin swaps"). */
  what: string;
  board: { session: CollabSession; ops: CapturedOp[] };
  schematic: { session: CollabSession; ops: CapturedOp[] };
}

/** Work on two documents at once waits here, one piece at a time: two that took the documents' queues in opposite
 *  order would wait for each other for ever. */
let acrossQueue: Promise<unknown> = Promise.resolve();

/** Run @a fn, which takes the queues of two sessions (not to be nested). */
export function acrossDocuments<T>(fn: () => Promise<T>): Promise<T> {
  const p = acrossQueue.then(fn);
  acrossQueue = p.catch(() => undefined);
  return p;
}

/** Run @a fn with both sessions' queues held (nothing the server sends either is applied meanwhile). */
export function exclusiveBoth<T>(a: CollabSession, b: CollabSession, fn: () => Promise<T>): Promise<T> {
  return acrossDocuments(() => a.exclusive(() => b.exclusive(fn)));
}

/** See CollabSession.guard. */
export type Held = (ops: CapturedOp[] | null) => string | null;

export class CollabSession {
  readonly clientId = uid();
  readonly doc: string;
  /** Which of the core's documents this session edits. */
  readonly kind: keyof typeof API;
  private readonly api: (typeof API)[keyof typeof API];
  readonly name: string;
  readonly color: string;
  /** Node only (scripts): the WebSocket's upgrade headers, e.g. Authorization: Bearer <token> (a page's
   *  browser sends its session cookie itself). */
  private readonly headers: Record<string, string> | undefined;
  serverSeq = 0;
  /** The gid of the group at serverSeq (null at seq 0): with the seq, where a resume starts. */
  private serverGid: string | null = null;
  /** Joined and up to date with the server (the welcome applied); edits are sent only then. */
  connected = false;
  /** Why the connection is down, for the status bar. */
  lastError: string | null = null;
  /**
   * The page must reload: "updated" (the server runs a different build than the one this page
   * started with; reload once nothing is pending), "files" (someone imported project files, such
   * as libraries, that this page's core read when it opened; reload once nothing is pending) or
   * "reset" (the server's history of this document is not the one this page has, so it cannot
   * catch up).
   */
  reloadReason: "updated" | "files" | "reset" | null = null;
  /** Takes an import that changed only libraries into this page (project.ts); null: it changed more, so the page reloads. */
  private takeLibraryFiles: ((change: FilesChange) => Promise<void> | null) | null = null;
  /** What changed before the page could take it (holdFiles). */
  private heldFiles: FilesChange[] | null = null;

  set libraryFiles(take: (change: FilesChange) => Promise<void> | null) {
    this.takeLibraryFiles = take;
    const held = this.heldFiles ?? [];
    this.heldFiles = null;
    for (const change of held) this.filesChanged(change);
  }

  /** The page is still opening the document's project: changes to its files wait until libraryFiles is set. */
  holdFiles() {
    this.heldFiles = [];
  }
  /** The libraries of the document's organization changed (libraries.ts). */
  onOrgLibraries: (() => void) | null = null;
  /** The import that changed the project's files (B3a), when reloadReason is "files". */
  filesChange: FilesChange | null = null;
  /**
   * Set when the document was deleted on the server, with what was deleted (the board, or the
   * project that took it; null when only the close code said so). The session is over: it never
   * reconnects.
   */
  deleted: { what: DeletedDoc | null } | null = null;
  /** Set when this page may no longer read the document (removed from its organization, signed out, the repo
   *  made private): why, for the page. The session is over: it never reconnects. */
  revoked: string | null = null;
  /** This page may only watch (the repo's viewer, or signed out on a public repo): the server refuses its edits.
   *  It changes while connected (a role changed). */
  readOnly = false;
  /** Set while the canvas shows a version from the history, not the live document: why the user can't edit now. (Edits
   *  others make still come in, and so does a history operation of this page's: applyHistory().) */
  viewing: (() => string) | null = null;
  /** The user can't edit now. */
  get locked() {
    return this.readOnly || this.viewing !== null;
  }
  /**
   * What others keep to themselves (areas.ts), asked before each change to the document. Its answer, null when they keep
   * nothing, says once the change is made (its ops; null: a drag that begins) why it can't stand, or null.
   */
  guard: ((at?: { x: number; y: number }) => Promise<Held | null>) | null = null;
  /** The same for the drag in progress, unless its beginning was asked about. */
  private dragHeld: Held | null = null;
  /** The server build this page started with. */
  private revision: string | null = null;
  peers = new Map<string, RemotePeer>();
  drc: DrcResult | null = null;
  job: JobState | null = null;
  fillJob: (JobState & { fill?: { seq: number; zones: number; changed: number; ms: number } }) | null = null;
  /** A schematic: the last ERC job's report (the server's), and the job in progress. */
  erc: ErcResult | null = null;
  ercJob: JobState | null = null;
  /** The server checks the document now, by itself (server/src/checks.ts): `drc` or `erc` gets the result, with its `auto`. */
  checking = false;
  /** The board's autoroute run (anyone's) as the server reports it. A run of this client's applies
   *  its routes as one group of its own when it finishes (`applied`: how many ops). */
  autorouteJob: {
    jid: string;
    by: string;
    status: "running" | "done" | "error" | "cancelled";
    progress?: AutorouteProgress;
    result?: AutorouteResult;
    error?: string;
    applied?: number;
  } | null = null;
  /** The autorouters the server has, the default first. */
  autorouters: AutorouterInfo[] = [];
  /** A board: its project's schematic, when the page has it open: it follows the pins an autoroute swaps. */
  schematic: CollabSession | null = null;
  /** A schematic: the chip modules its project has of its own. */
  chips: ChipModules | null = null;
  /** What this client's last autoroute has to say beyond the job: parts whose pins it could not swap, net classes
   *  that changed with a net's name. */
  autorouteNotes: string[] = [];
  /** Groups of the undo and redo stacks that are half of an edit of two documents. */
  private readonly pairs = new Map<CapturedOp[], Pair>();
  /** Times this client asked for its run's routes again (the board moved on before they applied). */
  private autorouteReplans = 0;
  /** Everything measured, for the status bar and the tests. */
  readonly latencies: LatencySample[] = [];
  readonly log: string[] = [];
  readonly rejected: { gid: string; error: string }[] = [];
  /** The ops of this client's last local commit (tests). */
  lastOps: CapturedOp[] = [];
  /** The document's named versions, newest first, as the server last sent them (B1). */
  names: VersionName[] = [];
  private readonly versionListeners = new Set<(v: VersionInfo) => void>();
  private readonly mcadListeners = new Set<(n: McadNotice) => void>();
  private readonly proposalListeners = new Set<(id: string, status: AgentProposal["status"]) => void>();
  /** Server groups this client asked for (their gids), to take onto its undo stack when they arrive. */
  private readonly adopted = new Set<string>();
  private readonly projectFileListeners = new Set<Listener>();

  private ws: WebSocket | null = null;
  private url = "";
  private welcomed = false;
  private retries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private openedAt = 0;
  /** Last message from the server, and when the outstanding heartbeat ping went out (0: none). */
  private lastRx = 0;
  private pingAt = 0;
  /** This client's presence as last sent, to restore it after a reconnect. */
  private readonly myPresence: PresenceState = {};
  /** What preview() changed on this copy. */
  private previewed: CapturedOp[] = [];
  /** What changed in it and hasn't gone out yet. */
  private presenceDue: PresenceState | null = null;
  private presenceSentAt = -Infinity;
  private presenceTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly core: CoreClient;
  private queue: Promise<unknown> = Promise.resolve();
  private pending: PendingGroup[] = [];
  private unsent: UnsentStore | null = null;
  /** Groups the store has. */
  private readonly kept = new Set<string>();
  private keepTimer: ReturnType<typeof setTimeout> | undefined;
  /** What was made without a connection, on its way to the server: all of it, what isn't answered yet, and why some
   *  failed. `earlier`: by a page before this one. */
  private returning: { earlier: boolean; count: number; left: Set<string>; failed: string[] } | null = null;
  /** Server-confirmed state of each item a pending group touches (null: absent), and its sheet file. */
  private readonly confirmed = new Map<string, string | null>();
  private readonly parents = new Map<string, string>();
  /** A removed sheet's sheet files as they were (to restore it whole). */
  private readonly confirmedFiles = new Map<string, Record<string, string>>();
  private readonly undoStack: CapturedOp[][] = [];
  private readonly redoStack: CapturedOp[][] = [];
  /** How often something other than this page's own edits changed the document here, and how often it had when each group on
   *  the stacks was made: a group with nothing since goes back exactly as it was, zone fills included. */
  private others = 0;
  private readonly madeAt = new WeakMap<CapturedOp[], number>();
  private readonly listeners = new Set<Listener>();
  private dragging = false;
  private deferred: ServerMessage[] = [];
  /** Test hook: hold outgoing op groups (to make two clients' edits concurrent on purpose). */
  private holding = false;
  private held: ClientMessage[] = [];
  /** Test hook: no reconnecting (setOffline). */
  private offline = false;
  private welcomeResolve: ((w: Welcome) => void) | null = null;
  private welcomeReject: ((e: Error) => void) | null = null;
  private readonly waiters = new Map<string, (m: ServerMessage) => void>();

  constructor(core: CoreClient, opts: { doc: string; name: string; color: string; kind?: keyof typeof API; headers?: Record<string, string> }) {
    this.core = core;
    this.headers = opts.headers;
    this.doc = opts.doc;
    this.kind = opts.kind ?? "board";
    this.api = API[this.kind];
    this.name = opts.name;
    this.color = opts.color;
  }

  /**
   * Connect and wait for the server's snapshot of the document. From then on the session keeps
   * itself connected (see the top of the file). Rejects if the server refuses the document.
   */
  connect(url: string): Promise<Welcome> {
    this.url = url;
    const p = new Promise<Welcome>((resolve, reject) => {
      this.welcomeResolve = resolve;
      this.welcomeReject = reject;
    });
    setInterval(() => this.heartbeat(), PING_EVERY_MS);
    // Back from sleep, a hidden tab or a network change: check (or reconnect) now, not at the next tick
    const wake = () => (this.ws ? this.probe() : this.reconnectNow());
    // Pages only: the session also runs under Node (scripts/exchange/, node-core.ts), which has neither
    if (typeof window !== "undefined") window.addEventListener("online", wake);
    if (typeof document !== "undefined")
      document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && wake());
    this.open();
    return p;
  }

  private open() {
    // (Node's WebSocket takes headers in its second argument; a browser's never gets any)
    const ws = this.headers ? new WebSocket(this.url, { headers: this.headers } as unknown as string[]) : new WebSocket(this.url);
    this.ws = ws;
    this.openedAt = Date.now();
    this.pingAt = 0;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.lastRx = Date.now();
      this.sendNow({
        t: "hello",
        doc: this.doc,
        clientId: this.clientId,
        name: this.name,
        color: this.color,
        resume: this.welcomed ? { seq: this.serverSeq, gid: this.serverGid, pending: this.pending.map((g) => g.gid) } : undefined,
      });
    };
    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      this.lastRx = Date.now();
      this.receive(JSON.parse(String(e.data)) as ServerMessage);
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      if (e.code === CLOSE_DELETED) this.gone(null);
      else if (e.code === CLOSE_NO_ACCESS) this.revoke(null);
      else this.dropped(`closed (${e.code}${e.reason ? ` ${e.reason}` : ""})`);
    };
  }

  /** The session is over (the document deleted, or access taken away): it never reconnects. */
  get ended() {
    return this.deleted !== null || this.revoked !== null;
  }

  /** The document was deleted: let go of the socket, stop reconnecting, fail a connect in progress. */
  private gone(what: DeletedDoc | null) {
    if (this.deleted) {
      this.deleted.what ??= what;
      return;
    }
    if (this.revoked !== null) return;
    this.deleted = { what };
    this.stop("deleted", `${what ? `${what.kind} ${what.id}` : this.doc} was deleted on the server`);
  }

  /** This page may no longer read the document (@a reason, or null when only the close code said so): as gone(). */
  private revoke(reason: string | null) {
    if (this.ended) return;
    this.revoked = reason ?? NO_ACCESS_TEXT;
    this.readOnly = true;
    this.stop("no access", `access to ${this.doc} was taken away: ${this.revoked}`);
  }

  private stop(error: string, note: string) {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.release();
    this.connected = false;
    this.lastError = error;
    this.note(note);
    if (this.welcomeReject) {
      this.welcomeReject(new DocumentDeletedError(this.endedText()));
      this.welcomeResolve = this.welcomeReject = null;
    }
    this.changed();
  }

  /** Why the session ended, for the page: the deletion, or the access taken away. */
  endedText() {
    return this.revoked ?? this.deletedText();
  }

  /** "This board was deleted. …" (or the project that took it), for the page. */
  deletedText() {
    if (this.doc.startsWith("ulib:")) return "This library was removed from your libraries.";
    // (unless its project was)
    if (this.kind === "drawing-sheet" && this.deleted?.what?.kind !== "project") return "This drawing sheet was removed from the project.";
    return deletedNotice(this.deleted?.what?.kind ?? (this.kind === "schematic" ? "project" : this.kind === "board" ? "board" : "library"));
  }

  /** Let go of the socket (closing it if it isn't), without reacting to anything it still does. */
  private release() {
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    ws.onclose = ws.onmessage = ws.onopen = null;
    if (ws.readyState !== WebSocket.CLOSED) ws.close();
  }

  /** The socket is gone (or given up on): show it and schedule a reconnect, backing off. */
  private dropped(why: string) {
    if (this.ended) return;
    this.release();
    this.connected = false;
    this.lastError = why;
    this.keepPending();
    this.note(`connection lost: ${why}`);
    this.changed();
    const ms = Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** this.retries++) * (0.75 + Math.random() * 0.5);
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (!this.ws && !this.offline && !this.ended) this.open();
    }, ms);
  }

  private reconnectNow() {
    if (this.ws || !this.url || this.offline || this.ended || this.reloadReason === "reset") return;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.retries = 0;
    this.open();
  }

  /** Ping now and give up on the socket if nothing comes back soon. */
  private probe() {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (!this.pingAt || this.lastRx >= this.pingAt) {
      this.pingAt = Date.now();
      this.sendNow({ t: "ping", rid: uid(), sentAt: this.pingAt });
    }
    setTimeout(() => this.heartbeat(), PING_TIMEOUT_MS);
  }

  /**
   * Every PING_EVERY_MS (or later: background tabs throttle timers): a socket that has not answered
   * the previous ping within PING_TIMEOUT_MS, or never opened, is dead; otherwise ping again.
   * Judged by the outstanding ping, not by the time since the last message, so a throttled tab
   * is not mistaken for a dead connection.
   */
  private heartbeat() {
    const ws = this.ws;
    if (!ws) return;
    const now = Date.now();
    if (ws.readyState === WebSocket.CONNECTING) {
      if (now - this.openedAt > PING_EVERY_MS + PING_TIMEOUT_MS) this.dropped("connecting timed out");
      return;
    }
    if (ws.readyState !== WebSocket.OPEN) return;
    if (this.pingAt && this.lastRx < this.pingAt) {
      if (now - this.pingAt >= PING_TIMEOUT_MS) this.dropped("no reply to ping");
      return;
    }
    this.pingAt = now;
    this.sendNow({ t: "ping", rid: uid(), sentAt: now });
  }

  private filesChanged(change: FilesChange) {
    const reload = (why: string) => {
      this.note(`import ${change.import} by ${change.by} changed ${change.files.length} project file(s)${why}: reloading once settled`);
      this.reloadReason ??= "files";
      this.filesChange = change;
      this.changed();
    };
    // Libraries: into the core as they are, when the page has the project open (libraries.ts)
    const taken = this.takeLibraryFiles?.(change);
    if (taken) void taken.catch((e) => reload(` (${e})`));
    // Settings this page's core read when it opened (B3a): reload them
    else reload("");
  }

  /**
   * When this page can't continue (reloadReason), reload it: after a server update once the edits
   * made here are on the server, after a reset at once. The view comes back from the view-state store.
   * When its document was deleted, or its access taken away, say so (through @a deleted, the page's notice) and
   * stay (a reload would only fail).
   */
  reloadWhenNeeded(status: (text: string) => void, deleted: (text: string) => void = status) {
    let reloading = false;
    this.onChange(async () => {
      if (this.ended) {
        deleted(this.endedText());
        return;
      }
      if (!this.reloadReason || reloading) return;
      reloading = true;
      status(
        this.reloadReason === "updated"
          ? "SharedCopper was updated: reloading…"
          : this.reloadReason === "files"
            ? this.filesChange?.by
              ? `${this.filesChange.by} updated project files: reloading…`
              : "Project files updated: reloading…"
            : "This document was reset on the server: reloading…",
      );
      if (this.reloadReason !== "reset") await this.settled(60_000);
      location.reload();
    });
  }

  /** Every group the server sequences from now on, as a version of the history (B1). */
  onVersion(l: (v: VersionInfo) => void) {
    this.versionListeners.add(l);
    return () => this.versionListeners.delete(l);
  }

  /** MCAD events (a proposal arrived or was answered, the linked tools changed): the MCAD panel. */
  onMcad(l: (n: McadNotice) => void) {
    this.mcadListeners.add(l);
    return () => this.mcadListeners.delete(l);
  }

  /** An agent proposed an edit, or someone answered one (B5 review): the Proposals panel. */
  onProposals(l: (id: string, status: AgentProposal["status"]) => void) {
    this.proposalListeners.add(l);
    return () => this.proposalListeners.delete(l);
  }

  /**
   * The server is about to apply a group of ops for this client (accepted MCAD changes), named @a gid: when it
   * arrives it goes on this client's undo stack, as its own groups do. drop() when the server won't.
   */
  adopt(gid: string) {
    this.adopted.add(gid);
    return { drop: () => this.adopted.delete(gid) };
  }

  /**
   * The project file changed in this page's core: a peer's op, this client's undo or redo, a restore
   * or a rebase set it (design rules, net classes, the track width and via presets), or this page's own
   * Schematic Setup change of the pieces the board shares.
   */
  onProjectFile(l: Listener) {
    this.projectFileListeners.add(l);
    return () => this.projectFileListeners.delete(l);
  }

  /** A local edit stands, but pcbnew warns about it (EditResult.notice). */
  onNotice: ((text: string) => void) | null = null;
  /** Edits made without a connection couldn't be saved. */
  onLost: ((text: string) => void) | null = null;

  onChange(l: Listener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private changed() {
    for (const l of this.listeners) l();
  }

  private note(text: string) {
    this.log.push(`${new Date().toISOString()} ${text}`);
    if (this.log.length > 200) this.log.shift();
  }

  private sendNow(msg: ClientMessage) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  /** An op group: sent only while up to date with the server; otherwise it stays pending and the
   *  resume after the reconnect sends it, in order. */
  private send(msg: Extract<ClientMessage, { t: "ops" }>) {
    if (!this.connected) return;
    if (this.holding) this.held.push(msg);
    else this.sendNow(msg);
  }

  /** Apply @a ops in the core; tells the project file's listeners when they set it. */
  private async applyCore(ops: ApplyOp[], capture: boolean) {
    const r = await this.core.request(this.api.apply, { ops, capture });
    if (r.ok && touchesProject(ops)) for (const l of this.projectFileListeners) l();
    return r;
  }

  /** Serialize all core work. */
  private run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch((e) => this.note(`error: ${e}`));
    return p;
  }

  /** Run core work in this session's queue: nothing the server sends is applied before it is done
   *  (e.g. loading the document the welcome carried). */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    return this.run(fn);
  }

  get pendingCount() {
    return this.pending.length;
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  // ---------------------------------------------------------------------------------------------
  // Local edits

  /**
   * Record a local commit (ops the core captured) and send it. @a origin "edit" clears the redo
   * stack, as any editor does.
   */
  /** What the server has of the items @a ops changed, as far as it isn't known yet. */
  private confirm(ops: CapturedOp[]) {
    for (const op of ops) {
      if (!this.confirmed.has(op.kiid)) this.confirmed.set(op.kiid, op.kind === "add" ? null : (op.before ?? null));
      if (op.parent) this.parents.set(op.kiid, op.parent);
      // A removed sheet's files, to bring it back whole if the server refuses the removal
      if (op.kind === "remove" && op.files && !this.confirmedFiles.has(op.kiid)) this.confirmedFiles.set(op.kiid, op.files);
    }
  }

  /** Send @a ops as one group (pending until the echo); returns its gid. */
  private commitLocal(ops: CapturedOp[], origin: PendingGroup["origin"], source?: OpSource, via?: string): string | undefined {
    if (!ops.length) return undefined;
    this.lastOps = ops;
    this.confirm(ops);
    const group: PendingGroup = { gid: uid(), baseSeq: this.serverSeq, baseGid: this.serverGid, ops, sentAt: Date.now(), origin, source, via };
    this.pending.push(group);
    this.keepSoon();
    if (origin === "redo" || origin === "edit") this.undoStack.push(ops);
    if (origin === "edit") this.clearRedo();
    if (origin === "undo") this.redoStack.push(ops);
    if (origin === "retract") this.undoStack.pop();
    this.madeAt.set(ops, this.others);
    if (this.toFill.size) this.leftBy.push(ops);
    this.send({ t: "ops", gid: group.gid, baseSeq: group.baseSeq, ops, sentAt: group.sentAt, source, via });
    this.sendFills();
    this.note(`${origin}: sent ${ops.map((o) => `${o.kind} ${o.type} ${o.kiid.slice(-8)}${o.props ? ` [${o.props.join(", ")}]` : ""}`).join("; ")} at base ${group.baseSeq}`);
    this.changed();
    return group.gid;
  }

  /**
   * pcbnew's "Automatically refill zones" (a board page sets it from the user's preference): the
   * zones a local edit leaves stale are filled by this copy and go out in the edit's own group, so
   * one undo takes back both and the other clients get the fills with the edit. Where that would hold the page up
   * (FILL_HERE_MS), the edit goes out at once and the server fills them.
   */
  autoRefill = false;
  /** What a zone's fill took last, ms. */
  private readonly fillCosts: Record<string, number> = {};
  /** The zones the last edits left for the server to fill, until it was told. */
  private readonly toFill = new Set<string>();
  /** Those it was told of, until it's done (told again after a reconnect: it may have been restarted). */
  private readonly filling = new Set<string>();
  /** The groups that left them (null: a fill that was asked for). */
  private leftBy: (CapturedOp[] | null)[] = [];

  private fillTook(zones: string[], ms: number) {
    for (const z of zones) this.fillCosts[z] = ms / zones.length;
  }

  /** Would filling @a zones (none: all) hold this page up for long? Then the server should, if there is one. */
  async fillIsSlow(zones: string[]) {
    if (!this.connected) return false;
    const r = await this.core.request("sharedcopper.zone.v1.FillCost", { kiids: zones, costs: this.fillCosts });
    return this.connected && (r.ms ?? 0) > FILL_ASKED_MS;
  }

  /** The server fills @a zones, as after an edit that left them stale. */
  fillLater(zones: string[]) {
    for (const z of zones) this.toFill.add(z);
    this.leftBy.push(null);
    this.sendFills();
  }

  /**
   * The group that an automatic fill by the server belongs to: the one edit that left it, if nothing happened since. One
   * undo then takes back both, as when the page fills. @a gid: the fill's.
   */
  private takeFill(gid: string): CapturedOp[] | null {
    if (!gid.startsWith(AUTO_FILL)) return null;
    const [edit, ...more] = this.leftBy;
    this.leftBy = [];
    if (!edit || more.length || this.pending.length || this.madeAt.get(edit) !== this.others) return null;
    return edit === this.undoStack.at(-1) || edit === this.redoStack.at(-1) ? edit : null;
  }

  private sendFills() {
    if (!this.toFill.size || !this.connected || this.holding) return;
    this.sendNow({ t: "fillLater", zones: [...this.toFill] });
    for (const z of this.toFill) this.filling.add(z);
    this.toFill.clear();
  }

  /** @a ops with the fills of the zones they left stale merged in (@a except: zones the edit filled
   *  itself; false: an edit that is itself a fill). */
  private async refill(ops: CapturedOp[], except?: string[] | false): Promise<CapturedOp[]> {
    if (!this.autoRefill || this.kind !== "board" || except === false || !ops.length) return ops;
    const r = await this.core.request("sharedcopper.zone.v1.RefillStale", { ops, except, ...(this.connected ? { limit: FILL_HERE_MS, costs: this.fillCosts } : {}) });
    if (!r.ok) {
      // The edit stands (it is applied already); its zones stay as they were, as after a failed B
      console.warn(`automatic zone refill failed: ${r.error}`);
      this.note(`automatic zone refill failed: ${r.error}`);
      return ops;
    }
    if (r.later) {
      for (const z of r.later) this.toFill.add(z);
      this.note(`${r.later.length} zone(s) left for the server to fill`);
    }
    if (r.refilled) {
      this.fillTook(r.zones ?? [], r.ms ?? 0);
      this.note(`refilled ${r.refilled} zone(s) in ${Math.round(r.ms ?? 0)} ms`);
    }
    return r.ops;
  }

  /** Take back what somebody keeps to themselves: @a r, refused then. */
  private async heed<R extends EditResult>(held: Held | null | undefined, r: R): Promise<R> {
    const why = r.ok && r.ops.length ? held?.(r.ops) : null;
    if (!why) return r;
    const undone = await this.takeBack(r.ops);
    return { ...r, ok: false, ops: [], error: undone.ok ? why : `${why} The change could not be taken back. Reload the page.` };
  }

  /** Make an edit that the guard refused after all, on the document as it is now. */
  anyway(ops: CapturedOp[]) {
    return this.edit(() => this.madeAgain(ops), { refill: false });
  }

  /**
   * Run a core edit that returns captured ops, and commit them (its result as the core gave it). @a opts.refill: see
   * refill(). @a opts.at: it changes what is selected, or else what is at this point (for the guard).
   */
  edit<R extends EditResult>(fn: () => Promise<R>, opts: { refill?: string[] | false; at?: { x: number; y: number } } = {}): Promise<R> {
    if (this.viewing) return Promise.resolve({ ok: false, ops: [] as CapturedOp[], error: this.viewing() } as R);
    return this.run(async () => {
      const held = await this.guard?.(opts.at);
      const r = await this.heed(held, await fn());
      if (r.ok) r.ops = await this.refill(r.ops, opts.refill);
      if (r.ok) this.commitLocal(r.ops, "edit", r.source);
      else this.note(`edit refused: ${r.error}`);
      if (r.ok && r.notice) this.onNotice?.(r.notice);
      // (this page's own change of the project settings: Schematic Setup's net classes on the board)
      if (r.ok && touchesProject(r.ops)) for (const l of this.projectFileListeners) l();
      return r;
    });
  }

  /**
   * A plugin's request to the core, which may be an edit (plugins/design.ts). @a via: its name, for the history. @a fn is
   * told whether something follows the pointer, or a dialog shows what it would do: nothing may be written then. (Areas
   * that others reserved are about what a person has selected, so they don't stop it, as they don't stop an agent.)
   */
  pluginRequest<R extends EditResult & { filled?: boolean }>(via: string, fn: (moving: boolean) => Promise<R>): Promise<R> {
    return this.run(async () => {
      const r = await fn(this.dragging);
      if (!r.ok || !r.ops.length) return r;
      r.ops = await this.refill(r.ops, r.filled ? false : undefined);
      this.commitLocal(r.ops, "edit", undefined, via);
      if (touchesProject(r.ops)) for (const l of this.projectFileListeners) l();
      return r;
    });
  }

  /**
   * A drag holds back server ops (applied when it ends) so the dragged items stay put. @a letGo: ends it in the core, for
   * a drag of what somebody keeps to themselves (it doesn't begin then; without this it's taken back when it ends).
   */
  beginDrag(fn: () => Promise<{ ok: boolean; error?: string }>, letGo?: () => Promise<unknown>) {
    if (this.viewing) return Promise.resolve({ ok: false, error: this.viewing() });
    return this.run(async () => {
      let r = await fn();
      // (Asked now: the beginning may select what is under the pointer)
      const held = r.ok ? await this.guard?.() : null;
      this.dragHeld = letGo ? null : (held ?? null);
      const why = letGo ? held?.(null) : null;
      if (why) {
        await letGo!();
        r = { ok: false, error: why };
      }
      if (r.ok) this.dragging = true;
      else this.note(`drag refused: ${r.error}`);
      return r;
    });
  }

  endDrag(fn: () => Promise<EditResult | Record<string, never>>, origin: "edit" | "retract" = "edit") {
    return this.run(async () => {
      let r = await fn();
      // (KiCad asks something first: the move goes on)
      if ("question" in r && r.question) return r;
      if ("ops" in r) r = await this.heed(this.dragHeld, r as EditResult);
      this.dragHeld = null;
      this.dragging = false;
      if ("ops" in r && r.ok && origin === "edit") r.ops = await this.refill(r.ops);
      if ("ops" in r && r.ok) this.commitLocal(r.ops, origin);
      if ("ops" in r && r.ok && r.notice) this.onNotice?.(r.notice);
      // (another board placed on this one brought its layers)
      if ("ops" in r && r.ok && touchesProject(r.ops)) for (const l of this.projectFileListeners) l();
      if ("ops" in r && (!r.ok || !r.ops.length)) this.note(`drag ended without a change${r.error ? `: ${r.error}` : ""}`);
      const deferred = this.deferred;
      this.deferred = [];
      for (const m of deferred) await this.handle(m);
      return r;
    });
  }

  /**
   * An edit that a dialog shows on the board while it is open: only this copy has it until endPreview(). Another one
   * takes its place. Meanwhile the server's edits wait, as during a drag.
   */
  preview<R extends EditResult>(fn: () => Promise<R>): Promise<R> {
    return this.run(async () => {
      this.dragging = true;
      const was = this.previewed;
      this.previewed = [];
      if (was.length) await this.dropPreview(was);
      const r = await fn();
      if (r.ok) this.previewed = r.ops;
      return r;
    });
  }

  /** The preview becomes an edit (@a keep), or goes away. */
  endPreview(keep: boolean) {
    return this.endDrag(async (): Promise<EditResult | Record<string, never>> => {
      const ops = this.previewed;
      this.previewed = [];
      if (keep) return { ok: true, ops };
      if (ops.length) await this.dropPreview(ops);
      return {};
    });
  }

  private async dropPreview(ops: CapturedOp[]) {
    const r = await this.takeBack(ops);
    if (r.ok) return;
    this.note(`a preview could not be taken back: ${r.error}`);
    this.onNotice?.("The preview could not be removed from the board. Reload the page: nothing of it was saved.");
  }

  undo() {
    return this.unwind("undo");
  }

  redo() {
    return this.unwind("redo");
  }

  /** Undo or redo this client's last group; half of an edit of two documents, with its other half. */
  private async unwind(origin: "undo" | "redo"): Promise<boolean> {
    for (;;) {
      const r = await this.run(async () => {
        const stack = this.stackOf(origin);
        return this.pairs.get(stack[stack.length - 1]) ?? (await this.invert(stack, origin));
      });
      if (typeof r === "boolean") return r;
      const done = await this.unwindPair(r, origin);
      if (done !== null) return done;
    }
  }

  private stackOf(origin: "undo" | "redo") {
    return origin === "undo" ? this.undoStack : this.redoStack;
  }

  private clearRedo() {
    for (const ops of this.redoStack) {
      const pair = this.pairs.get(ops);
      if (!pair) continue;
      this.pairs.delete(ops);
      // The other half can't be done again alone, nor what was undone before it
      const { session, ops: theirs } = pair.board.session === this ? pair.schematic : pair.board;
      session.pairs.delete(theirs);
      const at = session.redoStack.indexOf(theirs);
      if (at < 0) continue;
      for (const dropped of session.redoStack.splice(0, at + 1)) session.pairs.delete(dropped);
      session.changed();
    }
    this.redoStack.length = 0;
  }

  /** Undo or redo both halves of @a pair, or neither. Null: it is not the last group here any more. */
  private unwindPair(pair: Pair, origin: "undo" | "redo"): Promise<boolean | null> {
    const halves = [pair.board, pair.schematic];
    return exclusiveBoth(pair.board.session, pair.schematic.session, async () => {
      const last = (h: Pair["board"]) => h.session.stackOf(origin).at(-1) === h.ops;
      const mine = halves.find((h) => h.session === this)!;
      const other = halves.find((h) => h.session !== this)!;
      if (this.pairs.get(mine.ops) !== pair || !last(mine)) return null;
      const refuse = (why: string) => {
        this.note(`${origin} refused: ${why}`);
        this.onNotice?.(why);
        return false;
      };
      const there = other.session.kind === "schematic" ? "schematic" : "board";
      if (!last(other))
        return refuse(`Can't ${origin}: this also ${origin === "undo" ? "reverts" : "repeats"} ${pair.what} on the ${there}, which you edited afterward. ${origin === "undo" ? "Undo" : "Redo"} those ${there} edits first.`);
      if (halves.some((h) => h.session.dragging || h.session.readOnly || h.session.ended)) return refuse(`Can't ${origin} the ${pair.what}: the board and the schematic must both be editable.`);
      const back = origin === "undo" ? "redo" : "undo";
      for (const [i, h] of halves.entries()) {
        const { session } = h;
        const was = h.ops;
        const stack = session.stackOf(origin);
        if (await session.invert(stack, origin)) {
          // (its inverse went on the other stack)
          h.ops = session.stackOf(back).at(-1)!;
          session.pairs.delete(was);
          session.pairs.set(h.ops, pair);
          continue;
        }
        // (as any group that can't be undone, it is off the stack: so is the other half, put back if it went through)
        const rest = halves[1 - i];
        pair.board.session.pairs.delete(pair.board.ops);
        pair.schematic.session.pairs.delete(pair.schematic.ops);
        if (i === 1 && !(await rest.session.invert(rest.session.stackOf(back), back)))
          return refuse(`The schematic could not ${origin} the ${pair.what}, but the board did. Update one from the other.`);
        rest.session.stackOf(origin).pop();
        rest.session.changed();
        return refuse(`Couldn't ${origin} the ${pair.what} on the ${session.kind}, so nothing changed.`);
      }
      return true;
    });
  }

  /** The server refused this half of @a pair (it is taken back here already): the other half goes too. */
  private async dropOtherHalf(pair: Pair) {
    const other = pair.board.session === this ? pair.schematic : pair.board;
    const { session } = other;
    await session.run(async () => {
      if (session.pairs.get(other.ops) !== pair) return;
      session.pairs.delete(other.ops);
      for (const origin of ["undo", "redo"] as const) {
        const stack = session.stackOf(origin);
        if (stack.at(-1) !== other.ops || !(await session.invert(stack, origin))) continue;
        // (neither to be done again: the other document would not follow)
        session.stackOf(origin === "undo" ? "redo" : "undo").pop();
        session.onNotice?.(`The server rejected the ${pair.what} on the ${this.kind}, so the ${session.kind} changes were reverted.`);
        session.changed();
        return;
      }
      session.onNotice?.(`The server rejected the ${pair.what} on the ${this.kind}. Update it from the ${session.kind}.`);
    });
  }

  private async invert(stack: CapturedOp[][], origin: "undo" | "redo") {
    const ops = stack.pop();
    if (!ops) return false;
    const apply: ApplyOp[] = [];
    const now = await this.states(ops);
    // (An item the group added goes as it is now, with the fill it got since: that's how it comes back)
    const added = new Set(ops.filter((op) => op.kind === "add").map((op) => op.kiid));
    for (const op of [...ops].reverse()) {
      if (op.kind === "modify" && added.has(op.kiid)) continue;
      const inv = inverse(op, now.get(op.kiid)!.state !== null);
      if (inv) apply.push(inv);
      else this.note(`${origin}: nothing to do for ${op.kind} ${op.kiid} (changed by someone else)`);
    }
    if (!apply.length) return false;
    const r = await this.applyCore(apply, true);
    if (!r.ok) {
      this.note(`${origin} failed: ${r.error}`);
      return false;
    }
    // With other changes since, the fills in the group were made for the board as it was then. (Undoing a fill, or a zone's
    // own change, is only that)
    const others = this.madeAt.get(ops) !== this.others;
    const own = r.ops.every((o) => o.type === "ZONE") ? r.ops.map((o) => o.kiid) : undefined;
    this.commitLocal(others ? await this.refill(r.ops, own) : r.ops, origin);
    return true;
  }

  // ---------------------------------------------------------------------------------------------
  // Presence, jobs, saves

  /** Tell the others: at most every PRESENCE_MS, and the last state always goes out. The end of something (a drag,
   *  a shape) goes out at once, so that it doesn't arrive after the edit it became. */
  presence(state: PresenceState) {
    const ended = (Object.keys(state) as (keyof PresenceState)[]).some((k) => state[k] === null && this.myPresence[k]);
    Object.assign(this.myPresence, state);
    Object.assign((this.presenceDue ??= {}), state);
    const wait = ended ? 0 : this.presenceSentAt + PRESENCE_MS - performance.now();
    if (wait <= 0) this.sendPresence();
    else this.presenceTimer ??= setTimeout(() => this.sendPresence(), wait);
  }

  private sendPresence() {
    if (this.presenceTimer) clearTimeout(this.presenceTimer);
    this.presenceTimer = null;
    const due = this.presenceDue;
    this.presenceDue = null;
    if (!due || !this.connected) return;
    this.presenceSentAt = performance.now();
    this.sendNow({ t: "presence", ...due });
  }

  /** Start a job on the server; false (and nothing sent) while not connected. */
  private startJob(kind: "drc" | "fill" | "erc") {
    if (!this.connected) {
      this.note(`${kind} not started: not connected`);
      return false;
    }
    this.sendNow({ t: "job", jid: uid(), kind });
    return true;
  }

  runDrc() {
    return this.startJob("drc");
  }

  /** Fill every zone as a job on the server; the fills arrive as an op group from the server. */
  fillOnServer() {
    return this.startJob("fill");
  }

  /**
   * Autoroute the board on the server (plans/autoroute.md): everyone sees the progress; the routes
   * come back to this client, which applies them as one group of its own (one undo step). False
   * (nothing sent) while not connected or while a run is going. @a swaps: what the schematic lets the router
   * trade; it follows what was traded, in the same undo step. @a notes: see autorouteNotes.
   */
  autoroute(options: AutorouteOptions, swaps: AutorouteSwap[] = [], notes: string[] = []) {
    if (!this.connected) {
      this.note("autoroute not started: not connected");
      return false;
    }
    if (this.autorouteJob?.status === "running") return false;
    const jid = uid();
    this.autorouteReplans = 0;
    this.autorouteNotes = [...notes];
    this.autorouteJob = { jid, by: this.clientId, status: "running", progress: { stage: "queued", message: "Starting" } };
    this.sendNow({ t: "autoroute", jid, options: swaps.length ? { ...options, swaps } : options });
    this.changed();
    return true;
  }

  /** Stop the board's autoroute run (anyone's). */
  cancelAutoroute() {
    const job = this.autorouteJob;
    if (job?.status === "running" && this.connected) this.sendNow({ t: "autorouteCancel", jid: job.jid });
  }

  /** A finished run of this client's: its routes in one commit, or (the board moved on) ask again. */
  private async applyAutoroute(jid: string, result: AutorouteResult) {
    // (pcbnew's Specctra import commit refills the zones the routes touch too)
    const r = await (result.swapped.length
      ? this.applySwapped(result)
      : this.applyHistory({ doc: this.doc, seq: result.from, what: "Autoroute" }, result.at, result.ops, { refill: true }));
    const job = this.autorouteJob;
    if (job?.jid !== jid) return;
    if (r.ok) job.applied = r.ops;
    else if (r.stale && this.autorouteReplans++ < 5) {
      job.status = "running";
      job.progress = { stage: "import", message: "The board changed meanwhile: applying the routes again" };
      await this.settled();
      if (this.connected) this.sendNow({ t: "autoroutePlan", jid });
    } else {
      job.status = "error";
      job.error = r.error;
    }
    this.changed();
  }

  /** Routes that traded nets between pins: on the board, and the schematic follows, as one undo step; or neither. */
  private async applySwapped(result: AutorouteResult): ReturnType<CollabSession["applyHistory"]> {
    const { schematic } = this;
    if (!schematic) return { ok: false, error: "the router swapped pins, and the schematic is not open to follow" };
    await schematic.settled();
    return exclusiveBoth<Awaited<ReturnType<CollabSession["applyHistory"]>>>(this, schematic, async () => {
      if (!this.connected || !schematic.connected) return { ok: false, error: "not connected to the server" };
      if (schematic.readOnly) return { ok: false, error: "the router swapped pins, and you can't edit the schematic" };
      if (this.serverSeq !== result.at || this.pending.length || this.dragging || schematic.pending.length || schematic.dragging)
        return { ok: false, stale: true, error: "the board or the schematic changed meanwhile" };
      const routed = await this.applyCore(result.ops, true);
      if (!routed.ok) return { ok: false, error: routed.error ?? "the autoroute did not apply" };
      // (Chips whose pins are planned: the plan follows its nets)
      const plans = await plansOf(this.core, schematic.chips, result.swapped).catch((e: unknown) => {
        this.autorouteNotes.push(`Couldn't read the pin plans, so they don't follow the swap (${e}): check them in the Pin Planner`);
        return new Map<never, never>();
      });
      const r = await this.core
        .request("sharedcopper.project.v1.FollowSwaps", { swapped: result.swapped, ops: routed.ops })
        .catch((e: unknown) => ({ ok: false as const, error: String(e) }));
      if (!r.ok) {
        const undone = await this.takeBack(routed.ops);
        if (!undone.ok)
          return { ok: false, error: `couldn't apply the pin swaps to the schematic (${r.error}), and the routes could not be taken back (${undone.error}): reload the page` };
        return { ok: false, error: `couldn't apply the pin swaps to the schematic, so neither the board nor the schematic changed: ${r.error}` };
      }
      this.autorouteNotes.push(...r.notes);
      const followed = await followPlans(this.core, plans, result.swapped);
      this.autorouteNotes.push(...followed.notes);
      const schOps = joined(r.schOps, followed.ops);
      const ops = await this.refill(r.ops);
      const gid = this.commitLocal(ops, "edit", { doc: this.doc, seq: result.from, what: "Autoroute" });
      schematic.commitLocal(schOps, "edit", { doc: this.doc, seq: result.from, what: "Autoroute pin swaps" });
      this.pairUp("pin swaps", ops, schematic, schOps);
      return { ok: true, ops: ops.length, gid };
    });
  }

  /** What the items of @a ops are now (null: absent), by KIID. */
  private async states(ops: { kiid: string }[]) {
    const kiids = [...new Set(ops.map((o) => o.kiid))];
    const { states } = kiids.length ? await this.core.request("sharedcopper.collab.v1.StatesOf", { of: this.api.stateOf, kiids }) : { states: [] };
    return new Map(kiids.map((kiid, i) => [kiid, states[i]]));
  }

  /** Take back @a ops, which only this copy has. */
  private async takeBack(ops: CapturedOp[]) {
    const back: ApplyOp[] = [];
    const now = await this.states(ops);
    for (const op of [...ops].reverse()) {
      const inv = inverse(op, now.get(op.kiid)!.state !== null);
      if (inv) back.push(inv);
    }
    return this.applyCore(back, false);
  }

  /** Two groups just committed are one edit: they are undone and done again together. */
  private pairUp(what: string, ops: CapturedOp[], schematic: CollabSession, schOps: CapturedOp[]) {
    const pair: Pair = { what, board: { session: this, ops }, schematic: { session: schematic, ops: schOps } };
    this.pairs.set(ops, pair);
    schematic.pairs.set(schOps, pair);
  }

  /**
   * An edit of the board that the schematic follows (`schOps`): one undo step of both. If one of them can't
   * (`schError`; or no `ok`, with the schematic's half done), the other's half is taken back. @a what: the edit in
   * messages; @a source: what the schematic's history says it came from (null: the user edited the schematic).
   */
  editBoth<R extends EditResult & { schOps?: CapturedOp[]; schError?: string }>(what: string, source: string | null, fn: () => Promise<R>): Promise<R> {
    const { schematic } = this;
    if (!schematic) return this.edit(fn);
    return exclusiveBoth(this, schematic, async () => {
      const refuse = (r: R, error: string): R => ({ ...r, ok: false, error, ops: [] });
      const r = await fn();
      if (!r.ok) {
        const undone = r.schOps?.length ? await schematic.takeBack(r.schOps) : { ok: true };
        return undone.ok ? r : refuse(r, `The board could not follow (${r.error}), and the schematic's changes could not be taken back. Reload the page.`);
      }
      if (r.schError) {
        const undone = await this.takeBack(r.ops);
        return refuse(r, undone.ok ? `The schematic could not follow, so nothing changed: ${r.schError}` : `The schematic could not follow (${r.schError}), and the board's changes could not be taken back. Reload the page.`);
      }
      const from: OpSource | undefined = source === null ? undefined : { doc: this.doc, seq: this.serverSeq, what: source };
      if (r.ops.length) r.ops = await this.refill(r.ops);
      this.commitLocal(r.ops, "edit");
      if (touchesProject(r.ops)) for (const l of this.projectFileListeners) l();
      if (!r.schOps?.length) return r;
      schematic.commitLocal(r.schOps, "edit", from);
      if (r.ops.length) this.pairUp(what, r.ops, schematic, r.schOps);
      return r;
    });
  }

  /** A run that never started: @a error in its place. */
  autorouteRefused(error: string) {
    this.autorouteJob = { jid: uid(), by: this.clientId, status: "error", error };
    this.autorouteNotes = [];
    this.changed();
  }

  /** A schematic's ERC as a job on the server, on the document at its current seq. */
  runErcOnServer() {
    return this.startJob("erc");
  }

  /** The board as the server holds it now (KiCad's formatter), with its seq. */
  serverSave(): Promise<{ seq: number; data: Uint8Array }> {
    if (!this.connected) return Promise.reject(new Error("not connected to the server"));
    const rid = uid();
    return new Promise((resolve) => {
      this.waiters.set(rid, (m) => {
        if (m.t === "saved") resolve({ seq: m.seq, data: Uint8Array.from(atob(m.data), (c) => c.charCodeAt(0)) });
      });
      this.sendNow({ t: "save", rid });
    });
  }

  /**
   * Restore a version (B1): @a ops, what the server says brings the document from seq @a at back to
   * version @a target (GET .../history/<target>/restore), applied in one commit and sent as one group
   * of this client's, so everyone gets it and one undo takes it back. "stale" when the document moved
   * on since @a at, or edits of this client are still on their way: ask the server again.
   */
  restore(target: number, at: number, ops: ApplyOp[]) {
    return this.applyHistory({ doc: this.doc, seq: target, what: "Restore" }, at, ops);
  }

  /**
   * Apply what the server planned for a history operation (B1, B1b: a restore of all of a version, an
   * area or a selection, a revert, a replay, a merge): @a ops, computed against seq @a at, in one commit, sent
   * as one group of this client's with @a source, so everyone gets it and one undo takes it back.
   * "stale" when the document moved on since @a at, or edits of this client are still on their way:
   * plan again. `gid`: the group sent (its seq arrives with the echo). @a opts.refill: fill the zones
   * the ops leave stale into the group (autoroute, a merge, a revert; restores bring their own fills).
   */
  applyHistory(
    source: OpSource,
    at: number,
    ops: ApplyOp[],
    opts: { refill?: boolean } = {},
  ): Promise<{ ok: true; ops: number; gid?: string } | { ok: false; stale?: boolean; error: string }> {
    return this.run(async () => {
      if (!this.connected) return { ok: false as const, error: "not connected to the server" };
      if (this.serverSeq !== at || this.pending.length) return { ok: false as const, stale: true, error: "the document changed meanwhile" };
      if (!ops.length) return { ok: true as const, ops: 0 };
      const r = await this.applyCore(ops, true);
      if (!r.ok) return { ok: false as const, error: r.error ?? `the ${source.what.toLowerCase()} did not apply` };
      const group = opts.refill ? await this.refill(r.ops) : r.ops;
      const gid = this.commitLocal(group, "edit", source);
      return { ok: true as const, ops: group.length, gid };
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Edits the server doesn't have, kept in this browser (unsent.ts)

  /** Would closing this page now lose edits? (Connected, they are on their way.) */
  get losable() {
    return !this.connected && !this.ended && this.pending.some((g) => !this.kept.has(g.gid));
  }

  private keepSoon() {
    if (!this.unsent) return;
    if (!this.connected) this.keepPending();
    else
      this.keepTimer ??= setTimeout(() => {
        this.keepTimer = undefined;
        this.keepPending(KEEP_AFTER_MS);
      }, KEEP_AFTER_MS);
  }

  /** Keep the pending groups older than @a olderThan ms. */
  private keepPending(olderThan = 0) {
    const store = this.unsent;
    if (!store || this.ended) return;
    const groups = this.pending.filter((g) => !this.kept.has(g.gid));
    const due = groups.filter((g) => Date.now() - g.sentAt >= olderThan);
    if (due.length < groups.length) this.keepSoon();
    if (!due.length) return;
    store.keep(due).then(
      () => {
        for (const g of due) this.kept.add(g.gid);
        // (Those the server answered for meanwhile)
        this.dropKept(due.filter((g) => !this.pending.includes(g)).map((g) => g.gid));
      },
      (e) => this.note(`could not keep ${due.length} unsent group(s): ${e}`),
    );
  }

  /** The server answered for @a gids: they need no keeping. */
  private dropKept(gids: Iterable<string>) {
    const drop = [...gids].filter((g) => this.kept.delete(g));
    if (drop.length) this.unsent?.drop(drop).catch((e) => this.note(`could not forget ${drop.length} sent group(s): ${e}`));
  }

  /**
   * Keep in @a store what the server doesn't have yet, and send what earlier pages left there: on top of the document
   * as it is now (which is in the core by now), as this page's own edits, which its undo takes back.
   */
  async keepUnsent(store: UnsentStore) {
    this.unsent = store;
    this.keepSoon();
    const waiting = await store.waiting();
    if (!waiting) return;
    if (this.readOnly) {
      this.onLost?.(`${edits(waiting)} you made here couldn't be saved: you can only view this now.`);
      return;
    }
    await this.run(async () => {
      const groups = await store.adopt();
      if (!groups.length) return;
      for (const g of groups) this.kept.add(g.gid);
      const known = await this.ask({ t: "known", rid: uid(), groups: groups.map(({ gid, baseSeq, baseGid }) => ({ gid, baseSeq, baseGid })) });
      // (They stay kept, for the next page)
      if (known?.t !== "known") throw new Error("the server didn't say which of the edits made earlier it has");
      this.dropKept([...known.accepted, ...known.foreign]);
      if (known.foreign.length)
        this.onLost?.(`${edits(known.foreign.length)} from last time couldn't be saved: the document was replaced on the server.`);
      const rest = groups.filter((g) => !known.accepted.includes(g.gid) && !known.foreign.includes(g.gid));
      if (!rest.length) return;
      this.expect(rest, true);
      for (const g of rest) {
        if (g.origin === "edit" || g.origin === "redo") this.undoStack.push(g.ops);
        else this.undoStack.pop();
        if (g.origin === "edit") this.clearRedo();
        if (g.origin === "undo") this.redoStack.push(g.ops);
        await this.remake(g);
      }
      this.note(`${rest.length} group(s) of an earlier page: made again and sent`);
      this.changed();
    });
  }

  /**
   * Make @a g, an edit of an earlier state of the document, again on what it is now, and send that: only what the user
   * changed, so what others did meanwhile stays, and what follows from it (a board's teardrops and zone fills) comes
   * from the board as it is. What it changed on items that are gone is left out; without anything left it's refused.
   * @a ops: the part of it to make again.
   */
  private async remake(g: PendingGroup, ops = g.ops) {
    const r = await this.madeAgain(ops);
    const error = !r.ok ? (r.error ?? "it was refused") : !r.ops.length && r.gone ? "what it changed was deleted." : null;
    if (error !== null) {
      this.refused(g, error);
      return;
    }
    // (The undo and redo stacks know the group by its ops)
    g.ops.length = 0;
    for (const op of r.ops) g.ops.push(op);
    if (!g.ops.length) {
      // Others did the same
      this.dropFromStack(g);
      this.dropKept([g.gid]);
      this.answered(g.gid);
      return;
    }
    g.baseSeq = this.serverSeq;
    g.baseGid = this.serverGid;
    this.confirm(g.ops);
    this.pending.push(g);
    if (this.unsent && this.kept.has(g.gid)) this.unsent.keep([g]).catch((e) => this.note(`could not keep a group made again: ${e}`));
    this.send({ t: "ops", gid: g.gid, baseSeq: g.baseSeq, ops: g.ops, sentAt: Date.now(), source: g.source, via: g.via });
  }

  private async madeAgain(ops: CapturedOp[]): Promise<EditResult & { gone?: number }> {
    if (this.kind === "board") {
      const r = await this.core.request("sharedcopper.collab.v1.Redo", { ops });
      if (r.ok && !r.filled) r.ops = await this.refill(r.ops);
      if (r.ok && touchesProject(r.ops)) for (const l of this.projectFileListeners) l();
      return r;
    }
    const now = await this.states(ops);
    // A wire that was broken for the edit is in pieces: with the wire gone, a piece or a junction of it is only litter
    if (ops.some((op) => op.kind === "modify" && op.type === "SCH_LINE" && now.get(op.kiid)!.state === null) && ops.some((op) => op.kind === "add" && (op.type === "SCH_LINE" || op.type === "SCH_JUNCTION")))
      return { ok: true, ops: [], gone: 1 };
    let gone = 0;
    const plan = ops.flatMap((op): ApplyOp[] => {
      const local = now.get(op.kiid)!.state;
      if (op.kind === "add" && local !== null && op.after) return [{ kind: "modify", kiid: op.kiid, state: op.after }];
      const apply = again(op, local);
      if (!apply && op.kind === "modify") gone++;
      return apply ? [apply] : [];
    });
    return { ...(plan.length ? await this.applyCore(plan, true) : { ok: true, ops: [] }), gone };
  }

  /** @a groups are on their way after a time without a connection: say how it went (failures only, for this page's own). */
  private expect(groups: PendingGroup[], earlier: boolean) {
    this.returning = groups.length ? { earlier, count: groups.length, left: new Set(groups.map((g) => g.gid)), failed: [] } : null;
  }

  /** One of those was answered (@a error: refused); once all are, say so. */
  private answered(gid: string, error?: string) {
    const r = this.returning;
    if (!r?.left.delete(gid)) return;
    if (error) r.failed.push(error);
    if (r.left.size) return;
    this.returning = null;
    const saved = r.count - r.failed.length;
    const when = r.earlier ? "from last time" : "made offline";
    if (saved && (r.earlier || r.failed.length)) this.onNotice?.(`Saved ${edits(saved)} ${when}.`);
    if (r.failed.length) this.onLost?.(`${edits(r.failed.length)} ${when} couldn't be saved: ${r.failed[0]}`);
  }

  /** Send @a msg and wait for its answer; null when none comes. */
  private ask(msg: Extract<ClientMessage, { rid: string }>, timeoutMs = 15000) {
    return new Promise<ServerMessage | null>((resolve) => {
      const timer = setTimeout(() => {
        this.waiters.delete(msg.rid);
        resolve(null);
      }, timeoutMs);
      this.waiters.set(msg.rid, (m) => {
        clearTimeout(timer);
        resolve(m);
      });
      this.sendNow(msg);
    });
  }

  /** Resolves when everything queued so far has been applied and nothing of ours is pending, the zones that the server
   *  fills after our edits included. */
  async settled(timeoutMs = 10000) {
    const t = performance.now();
    while (performance.now() - t < timeoutMs) {
      await this.queue;
      if (!this.pending.length && !this.held.length && !this.dragging && !this.filling.size && !(this.connected && this.toFill.size)) return true;
      await new Promise((r) => setTimeout(r, 10));
    }
    return false;
  }

  hold(on: boolean) {
    this.holding = on;
    if (!on) {
      const held = this.held;
      this.held = [];
      for (const m of held) this.sendNow(m);
      this.sendFills();
    }
  }

  /** Test hook: go offline (drop the connection and stay down) until called with false. */
  setOffline(on: boolean) {
    this.offline = on;
    if (on) this.dropped("offline (test)");
    else this.reconnectNow();
  }

  // ---------------------------------------------------------------------------------------------
  // Server messages

  private receive(msg: ServerMessage) {
    switch (msg.t) {
      case "welcome":
        this.readOnly = !!msg.readOnly;
        this.autorouters = msg.autorouters ?? [];
        if (this.welcomed) {
          // A reconnect: catch up in turn with everything else that touches the core
          void this.run(() => (this.dragging ? (this.deferred.push(msg), Promise.resolve()) : this.handle(msg)));
          return;
        }
        this.welcomed = true;
        this.serverSeq = msg.seq;
        this.serverGid = msg.gid;
        this.revision = msg.revision;
        this.drc = msg.lastDrc ?? null;
        this.erc = msg.lastErc ?? null;
        this.setPeers(msg);
        this.live();
        this.welcomeResolve?.(msg);
        this.welcomeResolve = this.welcomeReject = null;
        this.changed();
        return;
      case "presence": {
        const p = this.peers.get(msg.clientId);
        if (p) {
          const { t: _t, clientId: _c, ...state } = msg;
          Object.assign(p.presence, state);
          this.changed();
        }
        return;
      }
      case "peer":
        if (msg.event === "join") this.peers.set(msg.peer.clientId, { ...msg.peer, presence: {} });
        else this.peers.delete(msg.peer.clientId);
        this.changed();
        return;
      case "job":
        if (msg.auto && msg.kind !== "fill") {
          this.checking = msg.status === "running";
          if (msg.result) this.drc = msg.result;
          if (msg.erc) this.erc = msg.erc;
          this.changed();
          return;
        }
        if (msg.kind === "erc") {
          this.ercJob = { jid: msg.jid, status: msg.status, by: msg.by, seq: msg.seq, error: msg.error };
          if (msg.status === "done" && msg.erc) this.erc = msg.erc;
          this.changed();
          return;
        }
        if (msg.kind === "fill") {
          if (msg.fill?.kiids) this.fillTook(msg.fill.kiids, msg.fill.ms);
          if (msg.auto && msg.status !== "running") {
            this.filling.clear();
            // (after what it filled, which is on the queue)
            void this.run(async () => void (this.leftBy = []));
          }
          this.fillJob = { jid: msg.jid, status: msg.status, by: msg.by, seq: msg.seq, error: msg.error, fill: msg.fill };
          this.changed();
          return;
        }
        this.job = { jid: msg.jid, status: msg.status, by: msg.by, seq: msg.seq, error: msg.error };
        if (msg.status === "done" && msg.result) this.drc = msg.result;
        this.changed();
        return;
      case "autoroute": {
        const { t: _t, ...job } = msg;
        this.autorouteJob = job;
        if (msg.status === "done" && msg.by === this.clientId && msg.result) void this.applyAutoroute(msg.jid, msg.result);
        this.changed();
        return;
      }
      case "saved":
      case "known":
      case "pong":
        this.waiters.get(msg.rid)?.(msg);
        this.waiters.delete(msg.rid);
        return;
      case "deleted":
        this.gone(msg.what);
        return;
      case "access":
        this.readOnly = msg.readOnly;
        this.note(msg.readOnly ? "access changed: view only" : "access changed: editing allowed");
        this.changed();
        return;
      case "revoked":
        this.revoke(msg.reason);
        return;
      case "names":
        this.names = msg.names;
        this.changed();
        return;
      case "mcad": {
        const { t: _t, ...notice } = msg;
        for (const l of this.mcadListeners) l(notice);
        return;
      }
      case "proposals":
        for (const l of this.proposalListeners) l(msg.id, msg.status);
        return;
      case "libraries":
        this.onOrgLibraries?.();
        return;
      case "files": {
        const change = { import: msg.import, files: msg.files, by: msg.by };
        if (this.heldFiles) this.heldFiles.push(change);
        else this.filesChanged(change);
        return;
      }
      case "error":
        this.note(`server error: ${msg.error}`);
        if (this.connected) return;
        if (this.welcomeReject) {
          // Refused before the first welcome (no such document): fail the connect
          this.welcomeReject(new Error(msg.error));
          this.welcomeResolve = this.welcomeReject = null;
          this.release();
          return;
        }
        // Refused on a reconnect: show it and keep trying
        this.dropped(`server: ${msg.error}`);
        return;
      case "ops":
        for (const l of this.versionListeners)
          l({
            seq: msg.seq,
            at: msg.at ?? Date.now(),
            author: msg.author ?? null,
            clientId: msg.clientId,
            ops: msg.ops.length,
            summary: msg.summary ?? "",
            ...(msg.source ? { source: msg.source } : {}),
            ...(msg.gid.startsWith(AUTO_FILL) ? { follows: true } : {}),
          });
        void this.run(() => (this.dragging ? (this.deferred.push(msg), Promise.resolve()) : this.handle(msg)));
        return;
      case "reject":
        void this.run(() => (this.dragging ? (this.deferred.push(msg), Promise.resolve()) : this.handle(msg)));
        return;
    }
  }

  private async handle(msg: ServerMessage) {
    if (msg.t === "ops") await this.applyServerOps(msg);
    else if (msg.t === "reject") await this.rejectGroup(msg.gid, msg.error);
    else if (msg.t === "welcome") await this.resume(msg);
    this.changed();
  }

  private setPeers(msg: Welcome) {
    this.peers.clear();
    for (const p of msg.peers) this.peers.set(p.clientId, { ...p, presence: msg.presence[p.clientId] ?? {} });
  }

  /** Up to date with the server: edits flow again. */
  private live() {
    this.connected = true;
    this.lastError = null;
    this.retries = 0;
  }

  /**
   * The welcome after a reconnect: apply what changed while this client was away, forget the
   * groups the server already had, resend the rest (in order, with their original baseSeq, so
   * concurrent edits merge as they would have), and restore this client's presence.
   */
  private async resume(msg: Welcome) {
    if (msg.revision && this.revision && msg.revision !== this.revision && !this.reloadReason) {
      this.reloadReason = "updated";
      this.note(`server updated (${this.revision.slice(0, 12)} -> ${msg.revision.slice(0, 12)}): reloading once settled`);
    }
    if (!msg.resume) {
      // The server's history of this document is not the one this page has (its data was reset)
      this.reloadReason = "reset";
      this.lastError = "the document was reset on the server";
      this.note(`cannot resume at seq ${this.serverSeq} (server at ${msg.seq}): reloading`);
      clearTimeout(this.retryTimer);
      this.release();
      return;
    }
    const accepted = new Set(msg.resume.accepted);
    this.pending = this.pending.filter((g) => !accepted.has(g.gid));
    this.dropKept(accepted);
    for (const gid of accepted) this.answered(gid);
    // Others changed something: this copy becomes the server's, and what waits is made again on that
    const waiting = msg.resume.items.length ? this.pending : [];
    if (msg.resume.items.length) {
      const to = new Map<string, ServerItem>();
      for (const [kiid, state] of this.confirmed) to.set(kiid, { state, parent: this.parents.get(kiid), files: this.confirmedFiles.get(kiid) });
      for (const op of msg.resume.items) to.set(op.kiid, { state: op.kind === "remove" ? null : (op.state ?? null), parent: op.parent, files: op.files });
      this.pending = [];
      this.forgetSettled();
      await this.setAll(to);
    }
    this.note(
      `resumed at seq ${msg.seq} (was ${this.serverSeq}): ${msg.resume.items.length} item(s) updated, ` +
        `${accepted.size} group(s) already sequenced, ${this.pending.length} resent, ${waiting.length} made again`,
    );
    this.serverSeq = msg.seq;
    this.serverGid = msg.gid;
    this.drc = msg.lastDrc ?? this.drc;
    this.erc = msg.lastErc ?? this.erc;
    // A job still running reports to this connection too; one that finished meanwhile is in the welcome
    this.checking = false;
    if (this.job?.status === "running") this.job = null;
    if (this.ercJob?.status === "running") this.ercJob = null;
    if (this.fillJob?.status === "running") this.fillJob = null;
    // An autoroute run reports to this connection too; one of ours that finished meanwhile: ask for its routes
    const run = this.autorouteJob;
    if (run?.status === "running") this.autorouteJob = run.by === this.clientId ? run : null;
    this.setPeers(msg);
    this.live();
    if (run?.status === "running" && run.by === this.clientId) this.sendNow({ t: "autoroutePlan", jid: run.jid });
    this.expect([...this.pending, ...waiting], false);
    for (const g of this.pending) this.send({ t: "ops", gid: g.gid, baseSeq: g.baseSeq, ops: g.ops, sentAt: g.sentAt, source: g.source, via: g.via });
    for (const g of waiting) await this.remake(g);
    for (const z of this.filling) this.toFill.add(z);
    this.sendFills();
    if (Object.keys(this.myPresence).length) this.sendNow({ t: "presence", ...this.myPresence });
  }

  /** Pending ops (in order) that touch @a kiid. */
  private pendingOn(kiid: string): CapturedOp[] {
    return this.pending.flatMap((g) => g.ops.filter((o) => o.kiid === kiid));
  }

  /** Set many items as setTo() does, in one commit. */
  private async setAll(to: Map<string, ServerItem>) {
    const now = await this.states([...to.keys()].map((kiid) => ({ kiid })));
    const ops: ApplyOp[] = [];
    for (const [kiid, { state, parent, files }] of to) {
      const { state: local, rounded } = now.get(kiid)!;
      if (local === state && !rounded) continue;
      if (state === null) ops.push({ kind: "remove", kiid });
      else if (local === null) ops.push({ kind: "add", kiid, state, ...parentOf({ parent, files }) });
      else ops.push({ kind: "modify", kiid, state });
    }
    if (!ops.length) return;
    this.others++;
    const r = await this.applyCore(ops, false);
    if (r.ok) return;
    this.note(`the server's items did not apply (${r.error}); applying one by one`);
    for (const [kiid, { state, parent, files }] of to) await this.setTo(kiid, state, parent, files);
  }

  /** Set an item to a given state (null: absent), whatever it is locally now. */
  private async setTo(kiid: string, state: string | null, parent?: string, files?: Record<string, string>) {
    const { state: local, rounded } = (await this.states([{ kiid }])).get(kiid)!;
    if (local === state && !rounded) return;
    const op: ApplyOp | null =
      state === null
        ? local === null ? null : { kind: "remove", kiid }
        : local === null ? { kind: "add", kiid, state, ...parentOf({ parent, files }) } : { kind: "modify", kiid, state };
    if (!op) return;
    const r = await this.applyCore([op], false);
    if (!r.ok) this.note(`setTo ${kiid} failed: ${r.error}`);
  }

  /** The items @a kiids as the server has them (@a to; one that isn't in it: as it is here), and then this client's pending
   *  edits of them again: a commit for the first, and one for each edit, however many items there are. */
  private async rebase(to: Map<string, ServerItem>, kiids: Iterable<string> = to.keys()) {
    await this.setAll(to);
    const items = new Set([...kiids].filter((kiid) => this.pendingOn(kiid).length));
    if (!items.size) return;
    const now = await this.states([...items].map((kiid) => ({ kiid })));
    const here = new Map([...items].map((kiid) => [kiid, now.get(kiid)!.state]));
    for (const g of this.pending) {
      const ops: ApplyOp[] = [];
      for (const op of g.ops) {
        const apply = items.has(op.kiid) ? again(op, here.get(op.kiid)!) : null;
        if (!apply) continue;
        ops.push(apply);
        here.set(op.kiid, op.kind === "remove" ? null : op.after!);
      }
      if (!ops.length) continue;
      const r = await this.applyCore(ops, false);
      if (r.ok) continue;
      this.note(`rebase of ${ops.length} item(s) failed (${r.error}); one by one`);
      for (const op of ops) {
        const one = await this.applyCore([op], false);
        if (!one.ok) this.note(`rebase of ${op.kind} ${op.kiid} failed: ${one.error}`);
      }
    }
  }

  private async applyServerOps(msg: Extract<ServerMessage, { t: "ops" }>) {
    const t = performance.now();
    const own = msg.clientId === this.clientId;
    // A group the server applied for this client: its undo takes it back, as for the client's own
    const adopt = this.adopted.delete(msg.gid);
    const filled = own ? null : this.takeFill(msg.gid);
    const taken: CapturedOp[] = [];
    // What this client made each item of its own group
    const made = new Map<string, string | null>();
    if (own) {
      const i = this.pending.findIndex((g) => g.gid === msg.gid);
      for (const op of i >= 0 ? this.pending.splice(i, 1)[0].ops : []) made.set(op.kiid, op.kind === "remove" ? null : (op.after ?? null));
      this.dropKept([msg.gid]);
      this.answered(msg.gid);
    }
    this.serverSeq = msg.seq;
    this.serverGid = msg.gid;

    const direct: ApplyOp[] = [];
    const rebase = new Map<string, ServerItem>();
    for (const op of msg.ops) {
      const state = op.kind === "remove" ? null : (op.state ?? null);
      // An item this client has edits on the way for: what the group changed it from is the server's state
      if (adopt && this.pendingOn(op.kiid).length) {
        const was = this.confirmed.get(op.kiid) ?? null;
        taken.push({ kind: was === null ? "add" : state === null ? "remove" : "modify", kiid: op.kiid, type: "", ...(was !== null ? { before: was } : {}), ...(state !== null ? { after: state } : {}) });
      }
      if (this.confirmed.has(op.kiid)) this.confirmed.set(op.kiid, state);
      if (this.pendingOn(op.kiid).length || own) {
        // (Changed again since, and the server made of it what this client did: what is here has both)
        if (!(this.pendingOn(op.kiid).length && made.get(op.kiid) === state)) rebase.set(op.kiid, { state, parent: op.parent, files: op.files });
      }
      else if (op.kind === "remove") direct.push({ kind: "remove", kiid: op.kiid });
      else if (op.state && op.kind === "add") direct.push({ kind: "add", kiid: op.kiid, state: op.state, ...parentOf(op) });
      else if (op.state) direct.push({ kind: "modify", kiid: op.kiid, state: op.state });
    }

    // Untouched items: apply the server's result as is, in one commit
    if (direct.length) {
      const r = await this.applyCore(direct, adopt || !!filled);
      if (r.ok && adopt) taken.push(...r.ops);
      if (r.ok && filled) filled.push(...r.ops);
      else this.others++;
      if (!r.ok) {
        this.note(`server ops did not apply (${r.error}); applying one by one`);
        for (const op of msg.ops)
          if (!this.pendingOn(op.kiid).length) await this.setTo(op.kiid, op.kind === "remove" ? null : (op.state ?? null), op.parent, op.files);
      }
    }

    // Our own echo, or items we have pending edits on: server state, then our pending edits. (The echo of an edit is
    // nearly always what is here already, unless it had to be rounded: then this copy takes it as the others do.)
    await this.rebase(rebase);

    if (adopt && taken.length) {
      this.undoStack.push(taken);
      this.clearRedo();
    }
    this.forgetSettled();
    const applyMs = performance.now() - t;
    this.latencies.push({
      seq: msg.seq,
      kind: own ? "ack" : "peer",
      ms: Date.now() - msg.sentAt,
      serverMs: msg.applyMs,
      applyMs,
      ops: msg.ops.length,
    });
    if (msg.merged?.length) this.note(`seq ${msg.seq}: server merged ${msg.merged.length} op(s) per property`);
  }

  private async rejectGroup(gid: string, error: string) {
    const i = this.pending.findIndex((g) => g.gid === gid);
    if (i < 0) return;
    const [group] = this.pending.splice(i, 1);
    this.others++;
    // Someone else deleted (or made again, as every edit of a board does with the teardrops it touches) an item of it before
    // the server had it: what is left of it can still be done
    const outrun = group.ops.some((op) => this.confirmed.has(op.kiid) && (op.kind === "add") === (this.confirmed.get(op.kiid) !== null));
    if (!outrun) this.refused(group, error);
    // Items back to the server's state + our other edits
    const kiids = new Set(group.ops.map((o) => o.kiid));
    const back = [...kiids].filter((kiid) => this.confirmed.has(kiid));
    await this.rebase(new Map(back.map((kiid) => [kiid, { state: this.confirmed.get(kiid) ?? null, parent: this.parents.get(kiid), files: this.confirmedFiles.get(kiid) }])), kiids);
    if (outrun) {
      this.note(`made again, since the server refused it: ${error}`);
      await this.remake(group, group.ops.flatMap((op) => this.notDoneSince(op)));
      this.changed();
    }
    this.forgetSettled();
  }

  /** What is left of @a op after our own edits still pending, which came later: what they set stays theirs. */
  private notDoneSince(op: CapturedOp): CapturedOp[] {
    const later = this.pendingOn(op.kiid);
    if (op.kind !== "modify" || !later.length) return [op];
    if (!op.complete || !later.every((l) => l.kind === "modify" && l.complete)) return [];
    const set = new Set(later.flatMap((l) => l.props ?? []));
    const props = (op.props ?? []).filter((p) => !set.has(p));
    return props.length ? [{ ...op, props }] : [];
  }

  /** The edit @a group never happened (@a error): off the undo and redo stacks, with its other half on another document. */
  private refused(group: PendingGroup, error: string) {
    const { gid } = group;
    this.rejected.push({ gid, error });
    this.note(`rejected: ${error}`);
    this.dropKept([gid]);
    this.answered(gid, error);
    this.dropFromStack(group);
    const pair = this.pairs.get(group.ops);
    if (!pair) return;
    this.pairs.delete(group.ops);
    void this.dropOtherHalf(pair);
  }

  private dropFromStack(group: PendingGroup) {
    const stack = group.origin === "undo" ? this.redoStack : this.undoStack;
    const at = stack.lastIndexOf(group.ops);
    if (at >= 0) stack.splice(at, 1);
  }

  /** Drop confirmed states nothing pending refers to any more. */
  private forgetSettled() {
    for (const kiid of [...this.confirmed.keys()])
      if (!this.pendingOn(kiid).length) {
        this.confirmed.delete(kiid);
        this.parents.delete(kiid);
        this.confirmedFiles.delete(kiid);
      }
  }
}
