// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The ECAD-MCAD exchange (plans/mcad-sync.md): each MCAD peer linked to a board, what it holds, and the messages
// both ways. Format-independent: a peer's format (format.ts) writes and reads the messages.
//
// - A peer holds a model: the objects it last took from a baseline or accepted from a proposal (`acked`, a blob).
// - SharedCopper -> peer: a baseline (the whole board), then proposals of what changed since `acked` (diff.ts).
//   The peer answers per change; accepted changes become part of `acked`, rejected ones stay out. A rejected
//   change is remembered (`refused`) and left out of later proposals while the board's object is as it was refused
//   (so a live peer isn't asked again at every board change); the board changing it again, or a pull `again`
//   (the peer's Pull button), offers it again.
// - Peer -> SharedCopper: a proposal is read into core changes (model.ts McadChange) and checked on the board now
//   (a dry run: which changes apply), with each change's numbers, items and box for the review (lines.ts).
//   Someone with the board open accepts or rejects each change; the accepted ones go in as one server group
//   (session.applyMcad), journaled and broadcast like an import, and the peer gets the answer. What the board
//   made of an accepted change (a zone's arcs as corners, say) is not put in `acked`: the next proposal to the
//   peer sends the board's version, which the peer takes as the object's new state.
// - The review panel (docs/design/mcad-panel.md) sees a peer's waiting proposals merged: for something more than
//   one of them changes, the newest wins and the older change is answered "superseded". A change applies only
//   if the dry run on the board now says so and the board hasn't changed its items since the proposal came
//   ("skipped" until answered no). Its preview is a History plan of the checked changes (session.planOps).
// - Links: a peer that calls the API itself (the SolidWorks add-in) gets a link code when it is linked, shown
//   once; its calls carry it (authorize). A file peer's files go through the board's pages instead.
// - Every page of the board hears of proposals arriving and being answered, and of changes to the peers
//   (`notify`: session.mcadNotice).
// - Live sync (plans/mcad-sync.md step 6): a peer listening (`listen`, the API's event stream) hears that the board
//   changed (`board`, at most one a second: it pulls), that its proposals were answered, and that it was unlinked.
// - What a peer made itself (a copper area or keepout drawn in the MCAD tool) is the peer's: with the peer's
//   `autoApply` on, a proposal that changes only such things goes in at once, answered by the peer's own name,
//   without review. A proposal that also changes anything else waits for review whole.

import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type {
  ApplyOp,
  CapturedOp,
  HistoryPlan,
  McadChangeLine,
  McadNotice,
  McadPeerInfo,
  McadPeerStatus,
  McadReview,
  McadReviewChange,
  OpSource,
  PlanConflict,
} from "../../../app/src/collab/protocol.ts";
import type { BlobStore } from "../blobs.ts";
import type { McadMessageRow, McadPeerRow, MetaDb } from "../db.ts";
import { withDoc, type DocHost } from "../doc-host.ts";
import type { DocSession } from "../session.ts";
import type { McadApplyResult } from "./board-side.ts";
import { diffObjects, objectsOf, type McadObject, type ObjectChange } from "./diff.ts";
import { formatOf, type Answer, type ExternalId, type ReadChange, type ReadProposal, type WriteContext } from "./format.ts";
import { changeLine, pendingText } from "./lines.ts";
import type { McadChange, McadChangeResult, McadExportOptions, McadModel } from "./model.ts";
import type { BoardSnapshot } from "../router/router.ts";

/** The core work the exchange needs, on some core (Jobs.mcad on the server, a core in process in tests). */
export interface McadBoardSide {
  export(board: BoardSnapshot, options?: McadExportOptions): Promise<McadModel>;
  apply(board: BoardSnapshot, changes: McadChange[]): Promise<McadApplyResult>;
}

// The exchange's other sides are narrow on purpose (plans/mcad-sync.md step 7): besides this server, a companion
// next to KiCad desktop could host it, with the open board (KiCad's IPC API) as its McadDoc, a local database as its
// McadDb, and a folder as its BlobStore, serving the same API (api.ts) on loopback to the same MCAD add-ins.

/** What the exchange does with an open board: read it, plan and apply changes as one undoable group. */
export type McadDoc = Pick<DocSession, "seq" | "name" | "boardSnapshot" | "applyMcad" | "changesSince" | "planOps">;

/** The boards the exchange can open: @a f runs with board @a board held (null: no such board). */
export interface McadDocs {
  withDoc<T>(board: string, f: (doc: McadDoc) => T | Promise<T>): Promise<T | null>;
}

/** The server's boards (DocHost) as McadDocs. */
export const docHostDocs = (host: DocHost): McadDocs => ({ withDoc: (board, f) => withDoc(host, board, f) });

/** What the exchange keeps in the database: its peers, their messages and identifiers, and the boards' names. */
export type McadDb = Pick<
  MetaDb,
  | "board"
  | "mcadPeer"
  | "mcadPeers"
  | "addMcadPeer"
  | "setMcadPeer"
  | "removeMcadPeer"
  | "mcadIds"
  | "setMcadIds"
  | "mcadMessage"
  | "mcadMessages"
  | "addMcadMessage"
  | "setMcadMessageStatus"
>;

/** What a stored message holds, for lists and the review panel. */
export interface MessageSummary {
  /** Proposals: one line per change (lines.ts). */
  changes?: McadChangeLine[];
  /** Changes the format read but SharedCopper can't apply (answered "rejected"). */
  refused?: { id: string; what: string; why: string }[];
  /** The proposal's own id in the format (IDX: the message's identifier). */
  proposal?: string;
  /** The person's note on a proposal from the peer. */
  comment?: string;
  objects?: number;
}

/** What a listening peer hears (the API sends each as a server-sent event of that name). */
export type McadPeerEvent =
  | { event: "board"; seq: number }
  | { event: "answer"; n: number; accepted: number; rejected: number }
  | { event: "unlinked" };

/** A board change reaches listening peers at most this often (ms). */
const BOARD_EVENT_MS = 1000;

export class McadError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const enc = new TextEncoder();
const dec = new TextDecoder();
/** Plans that lose the race with a live edit are made again this many times. */
const APPLY_TRIES = 5;
/** Why a change is skipped (docs/design/mcad-panel.md: "Skipped: changed on the board since"). */
const STALE = "changed on the board since";
const TOGETHER = "sent together with a change that doesn't apply";
const SUPERSEDED = "superseded by a newer change";
/** Reviews kept per peer (one per state of its proposals and the board). */
const REVIEWS_KEPT = 4;

type Objects = Map<string, McadObject>;

/** A waiting proposal, read. */
interface Pending {
  row: McadMessageRow;
  read: ReadProposal;
  lines: Map<string, McadChangeLine>;
}

/** A change of a waiting proposal, as the review and the answer see it. */
interface Entry {
  /** "<n>:<change id>" */
  key: string;
  /** "<n>:<group>" */
  group: string;
  p: Pending;
  rc: ReadChange;
  line: McadChangeLine;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest();
/** Whether @a token hashes to @a hash (a peer's stored link code), in constant time. */
function codeMatches(hash: string, token: string) {
  const want = Buffer.from(hash, "hex");
  const got = sha256(token);
  return want.length === got.length && timingSafeEqual(want, got);
}

export class McadExchange {
  private readonly db: McadDb;
  private readonly blobs: BlobStore;
  private readonly docs: McadDocs;
  private readonly side: McadBoardSide;
  private readonly notify: (board: string, n: McadNotice) => void;
  /** Recent reviews, by peer: the review of the same proposals at the same board seq is the same. */
  private readonly reviews = new Map<string, { key: string; review: McadReview }[]>();
  /** The last status of each board's peers, at a board seq. */
  private readonly statuses = new Map<string, { seq: number; status: McadPeerStatus[] }>();
  /** Listening peers' callbacks, by peer id. */
  private readonly listeners = new Map<string, Set<(e: McadPeerEvent) => void>>();
  /** Per board with listeners: when its last `board` event went out, and the seq of one waiting to go. */
  private readonly boardEvents = new Map<string, { sent: number; timer: ReturnType<typeof setTimeout> | null; seq: number }>();

  constructor(db: McadDb, blobs: BlobStore, docs: McadDocs, side: McadBoardSide, notify: (board: string, n: McadNotice) => void = () => {}) {
    this.db = db;
    this.blobs = blobs;
    this.docs = docs;
    this.side = side;
    this.notify = notify;
  }

  // ---- Peers

  /**
   * Link a peer. @a link "api": it calls the API itself and gets a link code (`token`, returned only here) that
   * its calls must carry; "file": its files go through the board's pages. Default: "api" for IDX 4.5 (our
   * SolidWorks add-in), "file" otherwise.
   */
  addPeer(board: string, name: string, format: string, by: string | null, link?: "api" | "file"): McadPeerInfo & { token?: string } {
    formatOf(format); // throws for an unknown one
    if (!this.db.board(board)) throw new McadError(404, "no such board");
    const kind = link ?? (format === "idx-4.5" ? "api" : "file");
    const token = kind === "api" ? randomBytes(24).toString("base64url") : undefined;
    const row: McadPeerRow = {
      id: randomUUID(),
      board,
      name,
      format,
      createdAt: Date.now(),
      createdBy: by,
      lastSeen: null,
      syncedSeq: null,
      tokenHash: token ? sha256(token).toString("hex") : null,
      autoApply: true,
    };
    this.db.addMcadPeer(row);
    this.statuses.delete(board);
    this.notify(board, { event: "peers", peer: row.id, name });
    return { ...this.info(row), ...(token ? { token } : {}) };
  }

  /** The board's peers, as pages see them (never their link codes). */
  peers(board: string): McadPeerInfo[] {
    return this.db.mcadPeers(board).map((p) => this.info(p));
  }

  peerInfo(board: string, id: string): McadPeerInfo {
    return this.info(this.peer(board, id));
  }

  peer(board: string, id: string): McadPeerRow {
    const p = this.db.mcadPeer(id);
    if (!p || p.board !== board) throw new McadError(404, "no such MCAD peer on this board");
    return p;
  }

  /** Whether peer @a id of @a board exists and has a link code (an "api" peer: its own calls carry the code,
   *  which stands in for an account; main.ts). */
  hasLinkCode(board: string, id: string): boolean {
    const p = this.db.mcadPeer(id);
    return !!p && p.board === board && !!p.tokenHash;
  }

  /**
   * A call of the peer's own (baseline, pull, answer, proposals): a peer with a link code must send it
   * (@a token, from Authorization: Bearer). A file peer's calls come from the board's pages.
   */
  authorize(board: string, id: string, token: string | null) {
    const p = this.peer(board, id);
    if (!p.tokenHash) return p;
    if (!token) throw new McadError(401, "this MCAD tool must send its link code (Authorization: Bearer <code>)");
    if (!codeMatches(p.tokenHash, token)) throw new McadError(403, "wrong link code for this MCAD tool");
    return p;
  }

  /** Whether board @a board has no peer @a id (never had, or it was unlinked). */
  isGone(board: string, id: string): boolean {
    const p = this.db.mcadPeer(id);
    return !p || p.board !== board;
  }

  /** Whether @a token is peer @a id's link code (false for a file peer, an unknown peer, or no token). */
  isLinkCode(board: string, id: string, token: string | null): boolean {
    const p = this.db.mcadPeer(id);
    return !!p && p.board === board && !!p.tokenHash && !!token && codeMatches(p.tokenHash, token);
  }

  /** Change a peer's name and whether its own things' changes go in at once (`autoApply`). */
  setPeer(board: string, id: string, fields: { name?: string; autoApply?: boolean }) {
    const p = this.peer(board, id);
    this.db.setMcadPeer(p.id, fields);
    this.notify(board, { event: "peers", peer: p.id, name: fields.name ?? p.name });
    return this.peerInfo(board, id);
  }

  removePeer(board: string, id: string) {
    const p = this.peer(board, id);
    this.db.removeMcadPeer(id);
    this.reviews.delete(p.id);
    this.statuses.delete(board);
    this.notify(board, { event: "peers", peer: p.id, name: p.name });
    this.emit(p.id, { event: "unlinked" });
    this.listeners.delete(p.id);
  }

  // ---- Live sync: listening peers

  /** What a peer hears first: the board's seq, the seq of the peer's model, its proposals waiting. */
  async hello(board: string, peer: string) {
    const p = this.touch(board, peer);
    const seq = await this.docs.withDoc(board, (doc) => doc.seq);
    if (seq === null) throw new McadError(404, "no such board");
    return { seq, model: p.syncedSeq, waiting: this.info(p).waiting };
  }

  /** Hear peer @a peer's events (@a f) until the returned function is called. */
  listen(board: string, peer: string, f: (e: McadPeerEvent) => void) {
    const p = this.peer(board, peer);
    let set = this.listeners.get(p.id);
    if (!set) this.listeners.set(p.id, (set = new Set()));
    set.add(f);
    return () => {
      set.delete(f);
      if (!set.size && this.listeners.get(p.id) === set) this.listeners.delete(p.id);
    };
  }

  /** Board @a board is at @a seq now (DocHost.onChange): its listening peers hear it, at most once a second. */
  boardChanged(board: string, seq: number) {
    if (!this.db.mcadPeers(board).some((p) => this.listeners.has(p.id))) return;
    const now = Date.now();
    const b = this.boardEvents.get(board) ?? { sent: 0, timer: null, seq };
    b.seq = seq;
    this.boardEvents.set(board, b);
    if (b.timer) return;
    const send = () => {
      b.timer = null;
      b.sent = Date.now();
      for (const p of this.db.mcadPeers(board)) this.emit(p.id, { event: "board", seq: b.seq });
    };
    const wait = b.sent + BOARD_EVENT_MS - now;
    if (wait <= 0) send();
    else b.timer = setTimeout(send, wait);
  }

  /** Stop the timers (the server is closing). */
  close() {
    for (const b of this.boardEvents.values()) if (b.timer) clearTimeout(b.timer);
    this.boardEvents.clear();
  }

  private emit(peer: string, e: McadPeerEvent) {
    for (const f of this.listeners.get(peer) ?? []) {
      try {
        f(e);
      } catch (err) {
        console.error(`MCAD peer ${peer}: a listener failed on ${e.event}:`, err);
      }
    }
  }

  messages(board: string, peer: string): McadMessageRow[] {
    return this.db.mcadMessages(this.peer(board, peer).id);
  }

  async messageText(board: string, peer: string, n: number): Promise<{ row: McadMessageRow; text: string; mime: string }> {
    const p = this.peer(board, peer);
    const row = this.db.mcadMessage(p.id, n);
    if (!row) throw new McadError(404, "no such message");
    const data = await this.blobs.get(row.blob);
    if (!data) throw new Error(`message ${n} of MCAD peer ${p.id}: blob ${row.blob} is missing`);
    return { row, text: dec.decode(data), mime: formatOf(p.format).mime };
  }

  /**
   * Each peer against the board now: no baseline yet, or what changed on the board since its model (the
   * footprints' pads and holes, which move with them, are not listed apart).
   */
  async status(board: string): Promise<McadPeerStatus[]> {
    const peers = this.db.mcadPeers(board);
    const seq = await this.docs.withDoc(board, (doc) => doc.seq);
    if (seq === null) throw new McadError(404, "no such board");
    const cached = this.statuses.get(board);
    if (cached?.seq === seq && cached.status.length === peers.length && cached.status.every((s, i) => s.peer === peers[i].id)) return cached.status;
    let now: Objects | null = null;
    const out: McadPeerStatus[] = [];
    for (const p of peers) {
      const acked = await this.acked(p);
      if (!acked) {
        out.push({ peer: p.id, pending: null });
        continue;
      }
      if (p.syncedSeq === seq) {
        out.push({ peer: p.id, pending: [] });
        continue;
      }
      now ??= objectsOf((await this.exportNow(board)).model);
      const changes = diffObjects(acked, now);
      const moved = new Set(changes.filter((c) => c.now.kind === "component").map((c) => c.now.key));
      const own = (c: ObjectChange) =>
        (c.now.kind === "hole" && !!c.now.value.owner && moved.has(c.now.value.owner)) ||
        (c.now.kind === "copper" && c.now.value.class === "PAD" && moved.has(c.now.value.owner));
      out.push({ peer: p.id, pending: changes.filter((c) => !own(c)).map(pendingText) });
    }
    this.statuses.set(board, { seq, status: out });
    return out;
  }

  // ---- SharedCopper -> peer

  /** The whole board for the peer, which takes it as its model. */
  async baseline(board: string, peer: string, by: string) {
    const p = this.touch(board, peer);
    const f = formatOf(p.format);
    const { model, seq, name } = await this.exportNow(board);
    const ctx = this.context(p, name, by, model);
    const text = f.writeBaseline(model, ctx);
    const objects = objectsOf(model);
    const n = await this.store(p, { direction: "out", kind: "baseline", status: "done", seq, by, answers: null, summary: { objects: objects.size } satisfies MessageSummary }, f.ext, text);
    await this.setAcked(p, objects);
    await this.setRefused(p, new Map());
    this.db.setMcadIds(p.id, ctx.ids);
    this.db.setMcadPeer(p.id, { syncedSeq: seq });
    this.peersChanged(p);
    return { n, seq, text, mime: f.mime };
  }

  /**
   * What changed on the board since the peer's model, as a proposal; null when nothing did. A proposal still
   * unanswered is answered "not taken" first (the peer asked for a newer one). A change the peer refused is left out
   * while the board's object is as it was refused, unless @a again (it is offered again).
   */
  async pull(board: string, peer: string, by: string, again = false) {
    const p = this.touch(board, peer);
    const f = formatOf(p.format);
    const acked = await this.acked(p);
    if (!acked) throw new McadError(409, "the peer has no baseline yet: fetch one first");
    const { model, seq, name } = await this.exportNow(board);
    const now = objectsOf(model);
    const ids = this.db.mcadIds(p.id);
    const all = diffObjects(acked, now).map((c) => (c.change === "added" && ids.has(objectKey(c.now)) ? { ...c, change: "modified" as const } : c));
    // Refusals of objects the board has changed since (or changed back) no longer hold
    const refused = await this.refused(p);
    const still = new Map(again ? [] : all.flatMap((c) => (refused.get(objectKey(c.now)) === refusal(c) ? [[objectKey(c.now), refusal(c)] as const] : [])));
    if (still.size !== refused.size) await this.setRefused(p, still);
    const changes = all.filter((c) => !still.has(objectKey(c.now)));
    for (const m of this.db.mcadMessages(p.id)) if (m.direction === "out" && m.kind === "proposal" && m.status === "pending") this.db.setMcadMessageStatus(p.id, m.n, "answered");
    this.peersChanged(p);
    if (!changes.length) return null;
    const ctx = this.context(p, name, by, model);
    const { id, text } = f.writeProposal(changes, ctx);
    const summary: MessageSummary = { proposal: id, changes: changes.map((c) => ({ id: objectKey(c.now), what: describe(c) })) };
    const n = await this.store(p, { direction: "out", kind: "proposal", status: "pending", seq, by, answers: null, summary }, f.ext, text);
    // What was offered, object by object, and the identifiers the objects get if accepted: the answer takes exactly
    // the accepted ones into `acked` and the identifier table (a rejected object keeps its old identifier)
    const offered = Object.fromEntries(changes.map((c) => [objectKey(c.now), ctx.ids.get(objectKey(c.now)) ?? null]));
    await this.blobs.put(this.key(p, `${n}.offer.json`), enc.encode(JSON.stringify({ changes, ids: offered })));
    return { n, seq, text, mime: f.mime, changes: changes.length };
  }

  /** The peer's answer to our newest proposal. */
  async peerAnswer(board: string, peer: string, text: string) {
    const p = this.touch(board, peer);
    const f = formatOf(p.format);
    const answer = f.readAnswer(text);
    const proposal = this.ourProposal(p, answer.proposal);
    if (!proposal) throw new McadError(404, `no proposal "${answer.proposal}" was sent to this peer`);
    if (proposal.status !== "pending") throw new McadError(409, `proposal ${proposal.n} was already answered or replaced by a newer one`);
    const offer = JSON.parse(dec.decode((await this.blobs.get(this.key(p, `${proposal.n}.offer.json`)))!)) as { changes: ObjectChange[]; ids: Record<string, ExternalId | null> };
    const offered = offer.changes;
    const acked = (await this.acked(p))!;
    const refused = await this.refused(p);
    const ids = new Map<string, ExternalId | null>();
    let taken = 0;
    // An object is answered by our key, or (one the peer made, under its own identifier) by the identifier we offered
    const yes = (key: string) => answer.accepted.get(key) ?? (offer.ids[key] ? answer.byIdentifier?.get(offer.ids[key]!.external) : undefined);
    for (const c of offered) {
      const key = objectKey(c.now);
      if (yes(key) !== true) {
        refused.set(key, refusal(c));
        continue;
      }
      refused.delete(key);
      taken++;
      if (c.change === "removed") acked.delete(key);
      else acked.set(key, c.now);
      ids.set(key, c.change === "removed" ? null : (offer.ids[key] ?? null));
    }
    await this.setAcked(p, acked);
    await this.setRefused(p, refused);
    this.db.setMcadIds(p.id, ids);
    const summary = { ...(proposal.summary as MessageSummary) };
    summary.changes = summary.changes?.map((c) => ({ ...c, accepted: yes(c.id) === true }));
    const n = await this.store(p, { direction: "in", kind: "response", status: "done", seq: proposal.seq, by: p.name, answers: proposal.n, summary }, f.ext, text);
    this.db.setMcadMessageStatus(p.id, proposal.n, "answered");
    if (taken === offered.length) this.db.setMcadPeer(p.id, { syncedSeq: proposal.seq });
    this.peersChanged(p);
    return { n, accepted: taken, rejected: offered.length - taken };
  }

  // ---- Peer -> SharedCopper

  /** A peer's proposal: read, checked against the board now, and kept for review. */
  async propose(board: string, peer: string, text: string) {
    const p = this.touch(board, peer);
    const f = formatOf(p.format);
    const { model, snapshot } = await this.exportNow(board, true);
    const byExternal = new Map([...this.db.mcadIds(p.id)].map(([object, id]) => [id.external, object]));
    const read = f.readProposal(text, byExternal, model);
    const dry = read.changes.length ? await this.side.apply(snapshot!, read.changes.map((c) => c.change)) : { results: [], ops: [], seq: snapshot!.seq };
    const results = new Map(dry.results.map((r) => [r.id, r]));
    const summary: MessageSummary = {
      proposal: read.id,
      changes: read.changes.map((c) => ({ ...changeLine(c, model), ok: results.get(c.change.id)?.ok ?? false, error: results.get(c.change.id)?.error })),
      refused: read.refused,
      ...(read.comment ? { comment: read.comment } : {}),
    };
    const n = await this.store(p, { direction: "in", kind: "proposal", status: "pending", seq: snapshot!.seq, by: p.name, answers: null, summary }, f.ext, text);
    await this.blobs.put(this.key(p, `${n}.read.json`), enc.encode(JSON.stringify(read)));
    this.notify(board, { event: "proposal", peer: p.id, name: p.name, proposals: [n] });
    if (p.autoApply && read.changes.length && (await this.ownsAll(p, read))) {
      // The peer's own things only: in at once, answered by the peer (the answer is at GET /messages, as always)
      const pending = await this.read(p, this.db.mcadMessage(p.id, n)!);
      const r = await this.settle(board, p, [pending], new Set(read.changes.map((c) => `${n}:${c.change.id}`)), p.name);
      return { n, summary, applied: { seq: r.seq, accepted: r.accepted.length, rejected: r.total - r.accepted.length } };
    }
    return { n, summary };
  }

  /** Whether every change of @a read is to something peer @a p made (or makes now): a copper area or keepout. */
  private async ownsAll(p: McadPeerRow, read: ReadProposal) {
    const owned = await this.owned(p);
    return read.changes.every(({ change, object }) => {
      if ((change.op === "copper" || change.op === "keepout") && !change.kiid) return true; // a new one
      return !!object && owned.has(object) && (change.op === "copper" || change.op === "keepout" || change.op === "remove");
    });
  }

  /** A file the board's page uploads for a file peer: the peer's answer to one of our proposals, or its own. */
  async receive(board: string, peer: string, text: string) {
    const p = this.peer(board, peer);
    let answers: McadMessageRow | undefined;
    try {
      answers = this.ourProposal(p, formatOf(p.format).readAnswer(text).proposal);
    } catch {
      answers = undefined; // not an answer this format can read: a proposal, then
    }
    if (answers) return { kind: "answer" as const, ...(await this.peerAnswer(board, peer, text)) };
    return { kind: "proposal" as const, ...(await this.propose(board, peer, text)) };
  }

  /**
   * Answer a peer's proposal @a n: the changes in @a accept (change ids) go into the board as one group by @a by
   * (those that still apply), the rest are rejected. The answer is stored for the peer to fetch.
   */
  async answer(board: string, peer: string, n: number, accept: string[], by: string) {
    const p = this.peer(board, peer);
    const row = this.db.mcadMessage(p.id, n);
    if (!row || row.direction !== "in" || row.kind !== "proposal") throw new McadError(404, "no such proposal from this peer");
    if (row.status !== "pending") throw new McadError(409, "that proposal was already answered");
    const pending = await this.read(p, row);
    for (const id of accept) if (!pending.read.changes.some((c) => c.change.id === id)) throw new McadError(400, `the proposal has no change "${id}"`);
    const r = await this.settle(board, p, [pending], new Set(accept.map((id) => `${n}:${id}`)), by);
    const out = r.answered[0];
    return { n: out.n, seq: r.seq, accepted: r.accepted.map((k) => k.slice(k.indexOf(":") + 1)), text: out.text, mime: r.mime };
  }

  // ---- The review panel: a peer's waiting proposals, merged

  /** The peer's waiting proposals, merged, each change checked against the board now. */
  async review(board: string, peer: string): Promise<McadReview> {
    const p = this.peer(board, peer);
    const pending = await this.pending(p);
    const seq = await this.docs.withDoc(board, (doc) => doc.seq);
    if (seq === null) throw new McadError(404, "no such board");
    const key = `${pending.map((x) => x.row.n).join(",")}@${seq}`;
    const kept = this.reviews.get(p.id) ?? [];
    const hit = kept.find((r) => r.key === key);
    if (hit) return { ...hit.review, peer: this.info(p) };
    const { live, superseded } = merge(pending);
    const checked = live.length ? await this.check(board, live) : { seq, results: new Map<string, { ok: boolean; why?: string }>() };
    const review: McadReview = {
      peer: this.info(p),
      seq: checked.seq,
      proposals: pending.map((x) => ({ n: x.row.n, at: x.row.at, by: x.row.by, ...((x.row.summary as MessageSummary).comment ? { comment: (x.row.summary as MessageSummary).comment } : {}) })),
      changes: live.map((e): McadReviewChange => {
        const r = checked.results.get(e.key) ?? { ok: false, why: "not checked" };
        return { ...e.line, key: e.key, n: e.p.row.n, group: e.group, ok: r.ok, ...(r.why ? { why: r.why } : {}) };
      }),
      refused: pending.flatMap((x) => x.read.refused.map((r) => ({ key: `${x.row.n}:${r.id}`, n: x.row.n, id: r.id, what: r.what, why: r.why }))),
      superseded: superseded.map((e) => ({ key: e.key, n: e.p.row.n, id: e.rc.change.id, what: e.rc.what })),
    };
    if (checked.seq === seq) this.reviews.set(p.id, [{ key, review }, ...kept].slice(0, REVIEWS_KEPT));
    return review;
  }

  /**
   * What accepting @a accept (review keys) of the peer's waiting proposals @a proposals would do: a History plan
   * (ops, diff, counts, the result board, the checked changes that don't apply as conflicts).
   */
  async plan(board: string, peer: string, accept: string[], proposals: number[]): Promise<HistoryPlan> {
    const p = this.peer(board, peer);
    const pending = await this.pendingAre(p, proposals);
    const { chosen } = this.choose(pending, new Set(accept));
    const source = this.source(p, pending);
    for (let i = 0; i < APPLY_TRIES; i++) {
      const plan = await this.docs.withDoc(board, async (doc) => {
        const planned = await this.planOn(doc, chosen);
        const conflicts: PlanConflict[] = [];
        for (const r of planned.results) {
          const e = chosen.find((x) => x.key === r.id);
          if (r.ok || !e?.line.kiids?.length) continue;
          conflicts.push({ kiid: e.line.kiids[0], type: "", label: e.line.what, reason: "changed", by: null, taken: false });
        }
        return doc.planOps(planned.snap.seq, planned.ops, source, conflicts);
      });
      if (plan) return plan;
    }
    throw new McadError(409, "the board kept changing; try again");
  }

  /**
   * Answer the peer's waiting proposals @a proposals (all of them: 409 if that is not the list now, so nobody
   * answers a proposal they haven't seen): @a accept (review keys) go into the board as one group by @a by,
   * named @a gid when the page asks (it takes the group onto its undo stack); everything else is answered no.
   */
  async answerReview(board: string, peer: string, accept: string[], proposals: number[], by: string, gid?: string) {
    const p = this.peer(board, peer);
    const pending = await this.pendingAre(p, proposals);
    const r = await this.settle(board, p, pending, new Set(accept), by, gid);
    return { seq: r.seq, accepted: r.accepted.length, rejected: r.total - r.accepted.length, proposals: pending.map((x) => x.row.n) };
  }

  // ---- Internals

  private info(p: McadPeerRow): McadPeerInfo {
    const waiting = this.db.mcadMessages(p.id).filter((m) => m.direction === "in" && m.kind === "proposal" && m.status === "pending").length;
    return {
      id: p.id,
      board: p.board,
      name: p.name,
      format: p.format,
      link: p.tokenHash ? "api" : "file",
      createdAt: p.createdAt,
      createdBy: p.createdBy,
      lastSeen: p.lastSeen,
      syncedSeq: p.syncedSeq,
      waiting,
      autoApply: p.autoApply,
    };
  }

  private peersChanged(p: McadPeerRow) {
    this.statuses.delete(p.board);
    this.notify(p.board, { event: "peers", peer: p.id, name: p.name });
  }

  /** Our proposal a peer's answer names. */
  private ourProposal(p: McadPeerRow, id: string) {
    return this.db
      .mcadMessages(p.id)
      .filter((m) => m.direction === "out" && m.kind === "proposal")
      .find((m) => (m.summary as MessageSummary).proposal === id);
  }

  private async read(p: McadPeerRow, row: McadMessageRow): Promise<Pending> {
    const read = JSON.parse(dec.decode((await this.blobs.get(this.key(p, `${row.n}.read.json`)))!)) as ReadProposal;
    const lines = new Map(((row.summary as MessageSummary).changes ?? []).map((l) => [l.id, l]));
    return { row, read, lines };
  }

  /** The peer's waiting proposals, oldest first. */
  private async pending(p: McadPeerRow) {
    const rows = this.db.mcadMessages(p.id).filter((m) => m.direction === "in" && m.kind === "proposal" && m.status === "pending");
    return Promise.all(rows.map((r) => this.read(p, r)));
  }

  /** The waiting proposals, which must be exactly @a ns. */
  private async pendingAre(p: McadPeerRow, ns: number[]) {
    const pending = await this.pending(p);
    const want = [...new Set(ns)].sort((a, b) => a - b);
    if (!pending.length) throw new McadError(409, "nothing is waiting from this MCAD tool: it was answered meanwhile");
    if (want.join(",") !== pending.map((x) => x.row.n).join(",")) throw new McadError(409, "the MCAD tool's proposal changed meanwhile: review it again");
    return pending;
  }

  /** The changes @a accept names, checked: whole transactions, nothing superseded or unknown. */
  private choose(pending: Pending[], accept: Set<string>) {
    const { live, superseded } = merge(pending);
    const known = new Set([...live, ...superseded].map((e) => e.key));
    for (const k of accept) {
      if (!known.has(k)) throw new McadError(400, `the proposal has no change "${k}"`);
      if (superseded.some((e) => e.key === k)) throw new McadError(400, `change "${k}" is superseded by a newer one`);
    }
    for (const e of live)
      if (accept.has(e.key)) {
        const partners = live.filter((o) => o.group === e.group);
        if (partners.some((o) => !accept.has(o.key)))
          throw new McadError(400, `change "${e.key}" comes with ${partners.length - 1} other change(s) the peer sent together: accept all of them or none`);
      }
    return { live, superseded, chosen: live.filter((e) => accept.has(e.key)) };
  }

  private source(p: McadPeerRow, pending: Pending[]): OpSource {
    const ns = pending.map((x) => x.row.n);
    return { doc: `mcad:${p.id}`, seq: ns[ns.length - 1], what: `MCAD changes (${p.name})`, ...(ns.length > 1 ? { seqs: ns } : {}) };
  }

  /**
   * The ops that put @a chosen into the board now, on @a doc's snapshot: a change whose items the board changed
   * since its proposal is skipped, and a transaction with a change that doesn't apply goes out whole. Every
   * chosen change has a result (by key).
   */
  private async planOn(doc: McadDoc, chosen: Entry[]) {
    const snap = doc.boardSnapshot();
    const changed = new Map<number, Set<string>>();
    for (const e of chosen) if (!changed.has(e.p.row.seq)) changed.set(e.p.row.seq, doc.changesSince(e.p.row.seq).kiids);
    const failed: McadChangeResult[] = [];
    let todo = chosen;
    const out = (groups: Set<string>) => {
      for (const e of todo) if (groups.has(e.group) && !failed.some((f) => f.id === e.key)) failed.push({ id: e.key, ok: false, error: TOGETHER });
      todo = todo.filter((e) => !groups.has(e.group));
    };
    const stale = chosen.filter((e) => e.line.kiids?.some((k) => changed.get(e.p.row.seq)!.has(k)));
    for (const e of stale) failed.push({ id: e.key, ok: false, error: STALE });
    out(new Set(stale.map((e) => e.group)));
    const run = () => (todo.length ? this.side.apply(snap, todo.map((e) => ({ ...e.rc.change, id: e.key }) as McadChange)) : Promise.resolve({ seq: snap.seq, ops: [], results: [] } as McadApplyResult));
    let plan = await run();
    for (;;) {
      const bad = todo.filter((e) => !plan.results.find((r) => r.id === e.key)?.ok);
      if (!bad.length) break;
      for (const e of bad) failed.push(plan.results.find((r) => r.id === e.key) ?? { id: e.key, ok: false, error: "not applied" });
      out(new Set(bad.map((e) => e.group)));
      plan = await run();
    }
    return { snap, ops: plan.ops.map(applyOpOf), results: [...plan.results, ...failed] };
  }

  /** Which of @a live apply to the board now (planOn's rules, all at once), and why not. */
  private async check(board: string, live: Entry[]) {
    const r = await this.docs.withDoc(board, async (doc) => {
      const planned = await this.planOn(doc, live);
      return { seq: planned.snap.seq, results: new Map(planned.results.map((x) => [x.id, { ok: x.ok, ...(x.ok ? {} : { why: x.error ?? "doesn't apply" }) }])) };
    });
    if (!r) throw new McadError(404, "no such board");
    return r;
  }

  /**
   * Answer @a pending (the proposals of peer @a p): the changes @a accept names (review keys) go into the board as
   * one group by @a by (those that still apply), the rest are answered no (superseded ones saying so), each
   * proposal's answer stored for the peer.
   */
  private async settle(board: string, p: McadPeerRow, pending: Pending[], accept: Set<string>, by: string, gid?: string) {
    const f = formatOf(p.format);
    const { live, superseded, chosen } = this.choose(pending, accept);
    const source = this.source(p, pending);

    let applied: { seq: number; results: McadChangeResult[] } | null = null;
    if (chosen.length) {
      for (let i = 0; !applied && i < APPLY_TRIES; i++) {
        const r = await this.docs.withDoc(board, async (doc) => {
          const planned = await this.planOn(doc, chosen);
          if (!planned.ops.length) return { seq: planned.snap.seq, results: planned.results };
          const done = doc.applyMcad(planned.snap.seq, planned.ops, by, source, gid);
          if (!done.ok) {
            if ("moved" in done && done.moved) return null; // a live edit came first: plan again
            throw new McadError(409, done.error);
          }
          return { seq: done.seq, results: planned.results };
        });
        if (r === null && i === APPLY_TRIES - 1) throw new McadError(409, "the board kept changing; try again");
        applied = r;
      }
    }
    const results = new Map((applied?.results ?? []).map((r) => [r.id, r]));
    const ok = (e: Entry) => accept.has(e.key) && results.get(e.key)?.ok === true;
    const gone = new Set(superseded.map((e) => e.key));

    // New objects: the peer's identifiers now name the board's new items
    const ids = new Map<string, ExternalId | null>();
    const known = this.db.mcadIds(p.id);
    const owned = await this.owned(p);
    let ownedChanged = false;
    for (const e of live) {
      if (ok(e) && e.rc.change.op === "remove" && e.rc.object) ownedChanged = owned.delete(e.rc.object) || ownedChanged;
      const r = results.get(e.key);
      if (!ok(e) || !r?.kiids?.length) continue;
      // A new item is the board's (its KIID), whatever the peer called it; it is the peer's to change (autoApply)
      const made = (e.rc.change.op === "copper" || e.rc.change.op === "keepout") && !e.rc.change.kiid;
      const object = made ? newObjectKey(e.rc.change, r.kiids[0]) : e.rc.object;
      if (object) ids.set(object, { external: e.rc.external, sequence: e.rc.sequence ?? (known.get(object)?.sequence ?? 0) + 1 });
      if (made && object) {
        owned.add(object);
        ownedChanged = true;
      }
    }
    this.db.setMcadIds(p.id, ids);
    if (ownedChanged) await this.setOwned(p, owned);

    const name = this.db.board(board)?.name ?? board;
    const answered: { n: number; answers: number; text: string }[] = [];
    const heard: McadPeerEvent[] = [];
    let total = 0;
    for (const x of pending) {
      const n = x.row.n;
      const answer: Answer = { proposal: x.read.id, accepted: new Map(), comments: new Map() };
      for (const c of x.read.changes) {
        const key = `${n}:${c.change.id}`;
        const e = live.find((l) => l.key === key);
        const yes = !!e && ok(e);
        answer.accepted.set(c.change.id, yes);
        if (gone.has(key)) answer.comments!.set(c.change.id, SUPERSEDED);
        else if (accept.has(key) && !yes) answer.comments!.set(c.change.id, results.get(key)?.error ?? "not applied");
      }
      // A transaction is answered whole
      for (const c of x.read.changes)
        if (!answer.accepted.get(c.change.id))
          for (const o of x.read.changes) if (o.group === c.group && answer.accepted.get(o.change.id)) answer.accepted.set(o.change.id, false);
      for (const r of x.read.refused) {
        answer.accepted.set(r.id, false);
        answer.comments!.set(r.id, r.why);
      }
      total += answer.accepted.size;
      const text = f.writeAnswer(answer, x.read, this.context(p, name, by));
      const summary = { ...(x.row.summary as MessageSummary) };
      summary.changes = summary.changes?.map((c) => ({ ...c, accepted: answer.accepted.get(c.id) === true }));
      const out = await this.store(p, { direction: "out", kind: "response", status: "done", seq: applied?.seq ?? x.row.seq, by, answers: n, summary }, f.ext, text);
      this.db.setMcadMessageStatus(p.id, n, "answered");
      answered.push({ n: out, answers: n, text });
      const yes = [...answer.accepted.values()].filter(Boolean).length;
      heard.push({ event: "answer", n, accepted: yes, rejected: answer.accepted.size - yes });
    }
    const accepted = live.filter(ok).map((e) => e.key);
    this.reviews.delete(p.id);
    this.notify(board, { event: "answered", peer: p.id, name: p.name, by, accepted: accepted.length, rejected: total - accepted.length, proposals: pending.map((x) => x.row.n) });
    for (const e of heard) this.emit(p.id, e);
    return { seq: applied?.seq ?? null, accepted, total, answered, mime: f.mime };
  }

  private touch(board: string, peer: string) {
    const p = this.peer(board, peer);
    this.db.setMcadPeer(p.id, { lastSeen: Date.now() });
    return p;
  }

  private context(p: McadPeerRow, name: string, by: string, model?: McadModel): WriteContext {
    const created = this.db.board(p.board)?.createdAt ?? p.createdAt;
    return { board: { id: p.board, name }, by, at: Date.now(), created, ids: this.db.mcadIds(p.id), ...(model ? { model } : {}) };
  }

  private async exportNow(board: string, keepSnapshot = false) {
    const r = await this.docs.withDoc(board, (doc) => ({ snapshot: doc.boardSnapshot(), name: doc.name }));
    if (!r) throw new McadError(404, "no such board");
    const model = await this.side.export(r.snapshot);
    return { model, seq: r.snapshot.seq, name: r.name, snapshot: keepSnapshot ? r.snapshot : null };
  }

  private key(p: McadPeerRow, file: string) {
    return `boards/${p.board}/mcad/${p.id}/${file}`;
  }

  private async store(p: McadPeerRow, row: Omit<McadMessageRow, "n" | "peer" | "at" | "blob">, ext: string, text: string) {
    // The blob first, under a name of its own; the row then points at it (a crash leaves an unused blob, never a
    // row without its message)
    const blob = this.key(p, `${randomUUID()}.${ext}`);
    await this.blobs.put(blob, enc.encode(text));
    return this.db.addMcadMessage({ ...row, peer: p.id, at: Date.now(), blob });
  }

  private async acked(p: McadPeerRow): Promise<Objects | null> {
    const data = await this.blobs.get(this.key(p, "acked.json"));
    if (!data) return null;
    return new Map(Object.entries(JSON.parse(dec.decode(data)) as Record<string, McadObject>));
  }

  private async setAcked(p: McadPeerRow, objects: Objects) {
    await this.blobs.put(this.key(p, "acked.json"), enc.encode(JSON.stringify(Object.fromEntries(objects))));
  }

  /** The objects (keys) peer @a p made itself. */
  private async owned(p: McadPeerRow): Promise<Set<string>> {
    const data = await this.blobs.get(this.key(p, "owned.json"));
    return new Set(data ? (JSON.parse(dec.decode(data)) as string[]) : []);
  }

  private async setOwned(p: McadPeerRow, objects: Set<string>) {
    await this.blobs.put(this.key(p, "owned.json"), enc.encode(JSON.stringify([...objects].sort())));
  }

  /** The changes peer @a p refused: object key -> the change as refused (`refusal`). */
  private async refused(p: McadPeerRow): Promise<Map<string, string>> {
    const data = await this.blobs.get(this.key(p, "refused.json"));
    return new Map(data ? Object.entries(JSON.parse(dec.decode(data)) as Record<string, string>) : []);
  }

  private async setRefused(p: McadPeerRow, refused: Map<string, string>) {
    await this.blobs.put(this.key(p, "refused.json"), enc.encode(JSON.stringify(Object.fromEntries(refused))));
  }
}

/** A change as the peer refused it: the same text while the board's object stays as it was. */
const refusal = (c: ObjectChange) => JSON.stringify([c.change, c.now]);

/**
 * A peer's waiting proposals as one: every change keyed "<n>:<id>"; for something more than one proposal
 * changes, the newest proposal's change wins and the older ones are superseded (with their whole transaction:
 * the peer sends a transaction to be taken whole).
 */
function merge(pending: Pending[]) {
  const all: Entry[] = pending.flatMap((p) =>
    p.read.changes.map((rc) => {
      const line = p.lines.get(rc.change.id) ?? { id: rc.change.id, what: rc.what };
      return { key: `${p.row.n}:${rc.change.id}`, group: `${p.row.n}:${rc.group}`, p, rc, line };
    }),
  );
  const what = (e: Entry) => e.line.object ?? e.rc.object ?? `peer:${e.rc.external}`;
  const newest = new Map<string, number>();
  for (const e of all) newest.set(what(e), Math.max(newest.get(what(e)) ?? 0, e.p.row.n));
  const old = new Set(all.filter((e) => newest.get(what(e))! > e.p.row.n).map((e) => e.group));
  return { live: all.filter((e) => !old.has(e.group)), superseded: all.filter((e) => old.has(e.group)) };
}

/** The key objectsOf gives an object. */
export function objectKey(o: McadObject) {
  return o.kind === "board" ? "board" : `${o.kind}:${o.key}`;
}

/** The object a new item made by @a change is, from its first KIID. */
function newObjectKey(change: McadChange, kiid: string): string | null {
  if (change.op === "copper") return change.layer ? `copper:${kiid}@${change.layer}` : null;
  if (change.op === "keepout") return `keepout:${kiid}`;
  return null;
}

/** A captured op as the session applies it (the state after). */
function applyOpOf(op: CapturedOp): ApplyOp {
  if (op.kind === "remove") return { kind: "remove", kiid: op.kiid };
  return { kind: op.kind, kiid: op.kiid, state: op.after! };
}

function describe(c: ObjectChange): string {
  const verb = c.change === "added" ? "New" : c.change === "removed" ? "Removed" : "Changed";
  const o = c.now;
  switch (o.kind) {
    case "board":
      return `${verb} board shape`;
    case "component":
      return `${verb} ${o.value.ref}`;
    case "hole":
      return `${verb} ${o.value.kind} hole`;
    case "copper":
      return `${verb} ${o.value.class === "ZONE" ? "zone" : o.value.class === "PCB_SHAPE" ? "copper area" : o.value.class.replace(/^PCB_/, "").toLowerCase()} on ${o.value.layer}`;
    case "keepout":
      return `${verb} keepout${o.value.name ? ` ${o.value.name}` : ""}`;
  }
}
