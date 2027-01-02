// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The collaboration wire protocol between the browser and the document server (server/), JSON over
// one WebSocket per client. Shared by both sides (the server imports it as types only).
// Design and rules: docs/design/collab-protocol.md.

import type { RouterUse } from "../../../chips/options.ts";

/**
 * An item state, base64: a board item's google.protobuf.Any (BOARD_ITEM::Serialize()); a schematic
 * item's protobuf Any, or KiCad's s-expression of it for symbols and sheets (sch_collab.h).
 */
export type ItemState = string;

/**
 * One change to one top-level item, as the core captures it from a local commit
 * (core-harness/src/collab.cpp for a board, sch_collab.cpp for a schematic).
 */
export interface CapturedOp {
  kind: "add" | "modify" | "remove";
  kiid: string;
  /** KiCad class name, e.g. "FOOTPRINT", "PCB_TRACK", "SCH_SYMBOL". */
  type: string;
  /** Schematic: the sheet file the item is in (path in the project), where an add goes. */
  parent?: string;
  before?: ItemState;
  after?: ItemState;
  /** modify: KiCad property names that changed (merge-engine property differ). */
  props?: string[];
  /** modify: setting `props` on `before` reproduces `after` exactly. */
  complete?: boolean;
  /**
   * A schematic sheet's add: the sheet files it brings that the hierarchy did not have (a new
   * sheet's file); its remove: the files that left with it (to bring it back). Path in the project
   * -> base64 of the file as KiCad saves it.
   */
  files?: Record<string, string>;
}

/** An op as the server (or a client) applies it to a board (CollabApply). */
export type ApplyOp =
  | { kind: "add"; kiid: string; state: ItemState; parent?: string; files?: Record<string, string> }
  | { kind: "modify"; kiid: string; state: ItemState }
  | { kind: "props"; kiid: string; state: ItemState; props: string[] }
  | { kind: "remove"; kiid: string };

/** What the server broadcasts: the canonical result of an accepted group, per item. */
export interface CanonicalOp {
  kind: "add" | "modify" | "remove";
  kiid: string;
  /** add/modify: the item as the server holds it now. */
  state?: ItemState;
  /** Schematic: the item's sheet file. */
  parent?: string;
  /** Schematic: a sheet's files the copy may not have (CapturedOp.files). */
  files?: Record<string, string>;
}

export interface Peer {
  clientId: string;
  /** The account's name when signed in (the server sets it; the hello's name otherwise). */
  name: string;
  color: string;
  /** The account's user id; absent signed out, or on a server without accounts. */
  userId?: string;
}

export interface PresenceState {
  /** The page it is (a random id): a project's page is on its board and on its schematic, and is one person. */
  tab?: string;
  /** Which canvas they work on. */
  on?: "board" | "sch" | "3d" | "doc";
  /** What this document's canvas shows: its middle and size, nm; null while it isn't shown. */
  view?: { x: number; y: number; w: number; h: number } | null;
  /** The page (tab) whose view theirs follows (follow.ts). */
  follows?: string | null;
  /** A schematic: the sheet (KIID path) the rest is on. A library: the part (its KIID). */
  sheet?: string;
  /** A symbol library: which unit and body style of the symbol ("1/1"). */
  drawing?: string;
  /** Pointer position on the board (or the sheet), nm; in the 3D view also how far above the board's middle. */
  cursor?: { x: number; y: number; z?: number } | null;
  /** Selected top-level items, and their bounding boxes [x, y, w, h] in nm. */
  selection?: string[];
  boxes?: [number, number, number, number][];
  /** A drag in progress: the dragged items' bounding box at the start and the offset so far, nm. */
  drag?: { kiids: string[]; bbox: [number, number, number, number]; dx: number; dy: number } | null;
  /** A zone outline being drawn: corners so far plus the leader to the pointer, nm. */
  polygon?: { layerName: string; points: [number, number][]; leader: [number, number][] } | null;
  /** The area they keep to themselves (areas.ts): a box [x, y, w, h] in nm; a schematic's is on one sheet (KIID path). */
  area?: { sheet?: string; box: [number, number, number, number] } | null;
  /** A graphic shape being drawn (pcbnew's drawing tools): its outline as polylines, nm. */
  shape?: { layerName: string; lines: [number, number][][] } | null;
  /** A route or router drag in progress: the router's preview (heads and shoved items), nm. */
  route?: {
    net: string;
    layerName: string;
    tracks: { layer: number; width: number; pts: number[] }[];
    vias: { x: number; y: number; d: number }[];
  } | null;
}

export interface DrcMarker {
  type: string;
  severity: string;
  description: string;
  /** nm */
  x: number;
  y: number;
  items: string[];
}

export interface DrcResult {
  /** The document version the job ran on. */
  seq: number;
  violations: number;
  unconnected: number;
  markers: DrcMarker[];
  /** The unconnected items (kicad-cli's report lists them apart from the violations), as markers. */
  unconnectedItems?: DrcMarker[];
  /** Where the board and its project's schematic differ (parity), as markers. */
  schematicDifferences?: DrcMarker[];
  /** The seq of the schematic it was compared with; none: there is no schematic. */
  schematic?: number;
  /** The DRC panel's report of the same run (core-harness/src/pcb_drc.h): what a page shows as markers. */
  report?: PcbDrcReport;
  /** Time on the job worker, ms. */
  ms: number;
  /** Nobody asked for it: the server checks documents while people work on them (server/src/checks.ts). */
  auto?: true;
}

/** One violation as pcbnew's DRC dialog lists it (core-harness/src/pcb_drc.h). */
export interface DrcViolation {
  /** The exclusion's sort key (base64url): what excluding it names. */
  key: string;
  /** pcbnew's settings key, e.g. "clearance". */
  code: string;
  title: string;
  description: string;
  severity: "error" | "warning";
  excluded: boolean;
  comment: string;
  /** nm */
  x: number;
  y: number;
  layer: string;
  /** The custom rule it violates, or "". */
  rule: string;
  /** The plugin that found it. */
  by?: string;
  items: { kiid: string; description?: string }[];
  /** The marker's IPC-API protobuf (base64): how another copy shows it. */
  marker: string;
}

/** The DRC dialog's lists of the markers a copy has (core-harness/src/pcb_drc.h). */
export interface PcbDrcReport {
  ok: boolean;
  error?: string;
  errors: number;
  warnings: number;
  excluded: number;
  violations: DrcViolation[];
  unconnected: DrcViolation[];
  /** Schematic parity. */
  footprints: DrcViolation[];
  /** The checks set to Ignore. */
  ignored: { code: string; title: string }[];
  /** The parity tests ran (the page had the project's schematic and they were asked for). */
  parity?: boolean;
  parityError?: string;
  /** The custom rules do not compile: KiCad's message (nothing ran). */
  rulesError?: string;
  ms?: number;
}

/** One violation of eeschema's ERC (core-harness/src/sch_erc.h). */
export interface ErcViolation {
  /** The exclusion's sort key: what excluding it names. */
  key: string;
  /** eeschema's settings key, e.g. "pin_not_connected". */
  code: string;
  title: string;
  description: string;
  severity: "error" | "warning";
  excluded: boolean;
  comment: string;
  /** The plugin that found it. */
  by?: string;
  /** The sheet it is on (sheet path), its name and page. */
  sheet: string;
  sheetName: string;
  page: string;
  /** nm */
  x: number;
  y: number;
  items: { kiid: string; description?: string; sheet?: string }[];
  /** The marker's IPC-API protobuf (base64), to show it on another copy. */
  marker: string;
}

/** ERC's report: run on a page's copy, or as a server job on the document at `seq`. */
export interface ErcResult {
  /** The document version it ran on. */
  seq: number;
  errors: number;
  warnings: number;
  excluded: number;
  violations: ErcViolation[];
  /** ERC time, ms. */
  ms: number;
  /** As DrcResult's. */
  auto?: true;
}

/** GET /api/ai?doc=<id> (server/src/ai/http.ts, plans/ai-allowance.md): whether the AI assistant is on for this
 *  viewer and document, and what they've used of their allowance this month. */
export type AiStatus =
  | {
      on: false;
      /** off: the server has no AI; signed-out; no-doc: no such document or they can't read it; no-org: their account
       *  has no personal org to charge; org-off: the document's org turned the assistant off for its designs. */
      why: "off" | "signed-out" | "no-doc" | "no-org" | "org-off";
    }
  | {
      on: true;
      model: string;
      /** Their personal org's slug (its page's #usage shows the allowance). */
      org: string;
      /** This month, in credits (the use is fractional); a limit of null is none. */
      usedCredits: number;
      limitCredits: number | null;
      /** When the month resets, ms since the epoch. */
      resets: number;
      /** Paused for everyone until then: the server's AI budget for the month is spent. */
      paused: boolean;
      /** The page with the server's terms for credits, or null where it has none. */
      creditTerms: string | null;
      /** They saved their own API key: questions are made with it, and use no credits. */
      ownKey: boolean;
    };

/** A user's own API key for the assistant, as the pages may show it (server/src/ai/keys.ts). */
export interface AiKeyInfo {
  /** Its last four characters. */
  end: string;
  /** When it was saved, ms since the epoch. */
  added: number;
}

/** GET, PUT and DELETE /api/ai/key. */
export type AiKeyStatus = { on: false } | { on: true; key: AiKeyInfo | null };

/** POST /api/ai/chat's server-sent events (server/src/ai/agent.ts AiEvent, and `error`), by event name. */
export interface AiStreamEvents {
  conversation: { id: string };
  text: { text: string };
  tool: { name: string; input: unknown };
  tool_done: { name: string; ok: boolean };
  /** The credits this question has used so far (fractional). */
  used: { credits: number };
  /** turns: it took the most steps one question may; spend: the allowance or the server's budget ran out mid-answer. */
  done: { stop: "end" | "tool_use" | "max_tokens" | "refusal" | "other" | "turns" | "spend" | "gone" };
  /** key: something is wrong with the user's own API key. */
  error: { kind: "allowance" | "paused" | "busy" | "key" | "failed"; message: string; resets?: number };
}

/**
 * An agent's edit waiting for a person (plans/mcp-agents.md step 5; server/src/mcp.ts): what it would change, made
 * against the board at `baseSeq`; accepting applies it as one group if nothing it touches changed since.
 */
export interface AgentProposal {
  id: string;
  /** The agent: "<token name> · <account name>". */
  author: string;
  userId: string;
  /** What the agent said it's for (optional). */
  note: string | null;
  baseSeq: number;
  summary: string;
  changed: { kind: "add" | "modify" | "remove"; kiid: string; type: string }[];
  at: number;
  status: "pending" | "accepted" | "rejected";
  /** Who accepted or rejected it, when, why (a rejection's reason), and the seq it became (accepted). */
  decided?: { by: string; at: number; reason?: string; seq?: number };
}

/** A version someone named (B1). */
export interface VersionName {
  seq: number;
  name: string;
  by: string;
  at: number;
}

/** One version in a document's history (GET /api/boards/<id>/history). */
export interface VersionInfo {
  seq: number;
  /** ms since the epoch */
  at: number;
  /** The author's name at the time; null for groups from before B1 (then show clientId). */
  author: string | null;
  clientId: string;
  ops: number;
  summary: string;
  source?: OpSource;
  name?: string;
  /** It only filled the zones that the edit before it left. */
  follows?: true;
}

/** A page of a document's history, newest first. */
export interface HistoryPage {
  doc: string;
  seq: number;
  versions: VersionInfo[];
  /** `before` for the next (older) page; null when this page reaches the start. */
  next: number | null;
  names: VersionName[];
  checkpointEvery: number;
  /** Some items' history (?item=<kiid>&...): the items an op names for them, and one item's name as it is now. */
  items?: { kiids: string[]; label?: string };
}

/** A box on the board, nm: [x, y, width, height]. */
export type Box = [number, number, number, number];

/**
 * What to plan (POST /api/boards/<id>/history/plan, B1b): restore version `seq` (all of it, an `area`, or
 * the items `kiids`), revert version `seqs[0]`, replay the versions `seqs` (taking the conflicting items
 * in `take` anyway), compare version `seq` with now (no ops), or merge what changed in repository `repo` (a copy of this
 * one, or what this one is a copy of) since they parted. Docs: "History" in collab-protocol.md.
 */
export interface PlanRequest {
  mode: "restore" | "revert" | "replay" | "compare" | "merge";
  /** merge: the other repository's path. */
  repo?: string;
  seq?: number;
  seqs?: number[];
  area?: Box;
  kiids?: string[];
  take?: string[];
}

/** One item a plan changes (before: the board now, after: the result; compare: version N, then now). */
export interface DiffItem {
  kiid: string;
  change: "added" | "removed" | "changed";
  /** KiCad class name, e.g. "FOOTPRINT", "PCB_TRACK". */
  type: string;
  /** "R12", "Track · GND"; a setting's name ("Net classes", its type "SETTING"). */
  label: string;
  /** The sheet file it is on (a schematic's; what it's on now, or was on). */
  sheet?: string;
  /** KiCad's bounding box on each side, nm (absent on the side it does not exist). */
  before?: Box;
  after?: Box;
  /** A connected item's net on each side. */
  netBefore?: string;
  netAfter?: string;
  /** Not one of the plan's ops: KiCad's commit changes it (a track taking the net of its pads). */
  side?: boolean;
  /** It only follows from the other changes (server/src/derived.ts): a zone refilled, or a teardrop made again. Not
   *  among the plan's counts. */
  follows?: "fill" | "teardrop";
}

/** An item a revert skips, or a replay's or a merge's conflict (skipped unless taken). */
export interface PlanConflict {
  kiid: string;
  type: string;
  label: string;
  sheet?: string;
  /** "changed": a later version (or the live board) changed it; "deleted": it is gone now; "between": an
   *  unselected version between the replayed ones touched it. */
  reason: "changed" | "deleted" | "between";
  /** The newest version that did, if known. */
  by: { seq: number; at: number; author: string | null; summary: string } | null;
  /** Replay, merge: taken anyway (its op is in the plan). */
  taken: boolean;
}

/** A connected item whose net the plan's commit sets to something else than asked. */
export interface NetChange {
  kiid: string;
  label: string;
  /** The net it had in the version restored (or now, for an item the plan does not set). */
  expected: string;
  /** The net KiCad's commit gives it (from the pads it ends up on). */
  got: string;
  /** The version `expected` is from; absent: it is the item's net on the live board. */
  from?: number;
}

/** A plan: the ops (one group, applied in one commit) and what they change. */
export interface HistoryPlan {
  /** For the result board: GET .../history/plans/<id>/board (kept a few minutes). */
  id: string;
  /** "mcad": an MCAD tool's proposed changes (POST .../mcad/<peer>/review/plan), planned the same way. */
  mode: PlanRequest["mode"] | "mcad";
  /** A merge's: whether the changes come from a copy of this project, or from the original this one is a copy of. */
  from?: "copy" | "original";
  doc: string;
  /** The document's seq the plan was computed at (apply only there). */
  seq: number;
  /** The version restored or compared, or the one reverted. */
  target?: number;
  /** Compared with files instead of a version (POST .../history/compare): what they are called. */
  file?: string;
  seqs?: number[];
  /** What the group names as its source (absent for compare). */
  source?: OpSource;
  ops: ApplyOp[];
  diff: DiffItem[];
  counts: { added: number; removed: number; changed: number };
  conflicts: PlanConflict[];
  netChanges: NetChange[];
  /** The box around everything the plan changes (before and after), or null. */
  bbox: Box | null;
  /** Server time, ms, and where it went (rebuild, states, copy, apply, diff, save). */
  ms: number;
  phases?: Record<string, number>;
}

// ---- MCAD sync (plans/mcad-sync.md; server/src/mcad/; the board page's MCAD panel, docs/design/mcad-panel.md)

/** An MCAD tool linked to a board (GET /api/boards/<id>/mcad). */
export interface McadPeerInfo {
  id: string;
  board: string;
  /** "SolidWorks — Sam" */
  name: string;
  /** The exchange format: "idx-4.5", "idx-3.0". */
  format: string;
  /** "api": the tool calls the API itself with its link code (the SolidWorks add-in); "file": people carry its
   *  files to and from the board's page. */
  link: "api" | "file";
  createdAt: number;
  createdBy: string | null;
  /** When the tool last called (ms since the epoch), or null. */
  lastSeen: number | null;
  /** The board seq of the model the tool holds, or null before its baseline. */
  syncedSeq: number | null;
  /** Its proposals waiting for an answer. */
  waiting: number;
  /** Its changes to what it made itself (a copper area or keepout drawn in the MCAD tool) go in at once. */
  autoApply: boolean;
}

/** What an MCAD change does, in numbers (the review list's second line). Lengths in nm, angles in degrees. */
export interface McadDelta {
  dx?: number;
  dy?: number;
  drot?: number;
  /** A footprint flipped to this side. */
  flipped?: "top" | "bottom";
  /** The board outline: edges that differ. */
  edges?: number;
  /** Copper: its net (null: none) and layer. */
  net?: string | null;
  layer?: string;
}

/** One change of a proposal, as stored with the message and listed for review. */
export interface McadChangeLine {
  /** The proposer's change id. */
  id: string;
  /** "Move and rotate U3" */
  what: string;
  /** Whether it applied to the board when it arrived (the dry run), and why not. */
  ok?: boolean;
  error?: string;
  /** Answered: accepted or not. */
  accepted?: boolean;
  /** On the canvas: a new item, a removed one, or an edit (the diff colours). */
  change?: "added" | "removed" | "changed";
  delta?: McadDelta;
  /** The board items it changes (none for a new one) and the box around it before and after, nm. */
  kiids?: string[];
  bbox?: Box | null;
  /** Changes the tool sent together (a transaction): accepted or rejected together. */
  group?: string;
  /** What it changes, across proposals: a newer proposal's change of the same thing supersedes it. */
  object?: string;
}

/** A change in the review of a peer's waiting proposals: whether it applies to the board now. */
export interface McadReviewChange extends McadChangeLine {
  /** "<proposal n>:<change id>": what the review's answer names. */
  key: string;
  n: number;
  /** "<proposal n>:<group>" */
  group: string;
  ok: boolean;
  /** Why it doesn't apply now ("changed on the board since"). */
  why?: string;
}

/** A peer's waiting proposals, merged (GET /api/boards/<id>/mcad/<peer>/review). */
export interface McadReview {
  peer: McadPeerInfo;
  /** The board seq it was checked at. */
  seq: number;
  proposals: { n: number; at: number; by: string | null; comment?: string }[];
  changes: McadReviewChange[];
  /** What SharedCopper can't take (holes, pads, tracks, the stackup, new or deleted components): answered no. */
  refused: { key: string; n: number; id: string; what: string; why: string }[];
  /** Older changes of something a newer proposal changes again: answered "superseded". */
  superseded: { key: string; n: number; id: string; what: string }[];
}

/** Each linked tool's state against the board now (GET /api/boards/<id>/mcad/status). */
export interface McadPeerStatus {
  peer: string;
  /** null: it has no baseline yet. Otherwise what changed on the board since its model, one line each. */
  pending: string[] | null;
}

/** An MCAD event, to every page of the board (the panel and the badge update). */
export interface McadNotice {
  event: "proposal" | "answered" | "peers";
  peer: string;
  name: string;
  /** answered: who, how many changes went in and how many were answered no, and which proposals. */
  by?: string;
  accepted?: number;
  rejected?: number;
  proposals?: number[];
}

/** A deleted board or project (DELETE /api/boards/<id>, /api/projects/<id>), or a library whose file was removed from
 *  its project. */
export interface DeletedDoc {
  kind: "board" | "project" | "library";
  id: string;
  name: string;
  title: string | null;
}

// ---- client -> server

/**
 * A reconnecting client's position: the last seq it applied (and that group's gid, null at seq 0,
 * so a server with a different history is noticed), and the gids of its groups not yet
 * acknowledged (sent before the connection dropped, or made while it was down).
 */
export interface ResumeFrom {
  seq: number;
  gid: string | null;
  pending: string[];
}

/** The state of another document an op group was computed from: Update PCB from Schematic's
 *  group on the board names the schematic ("sch:<project id>") and its seq. A restore names the
 *  document itself, the seq it restores, and what: "Restore" (B1); B1b adds "Restore area", "Restore
 *  selection", "Revert" (seq: the version reverted) and "Replay" (seqs: the versions, seq: the newest). */
export interface OpSource {
  doc: string;
  seq: number;
  what: string;
  seqs?: number[];
}

/** The autorouters SharedCopper knows (server/src/router/): the stock Freerouting, and SharedCopper Router. */
export type AutorouterId = "freerouting" | "sharedcopper";

/** An autorouter this server has. */
export interface AutorouterInfo {
  id: AutorouterId;
  /** What a choice between routers calls it ("Freerouting"). */
  label: string;
  /** With its version ("Freerouting 2.6.0"). */
  name: string;
}

/**
 * Autorouting options (plans/autoroute.md; server/src/router/). Every key optional. A run that asks its
 * router for something it cannot do is an error (SharedCopper Router: `passes`, `keepExisting: false`,
 * `optimize: false`).
 */
export interface AutorouteOptions {
  /** Which router (default: the server's first, SharedCopper Router where it has it). One it does not have is an error. */
  router?: AutorouterId;
  /** Upper limit on the router's passes (Freerouting's autorouter max_passes; default 100). */
  passes?: number;
  /** Wall-clock budget of the run, seconds (default: Freerouting 15 minutes, SharedCopper Router 5; at most 2 hours). */
  timeLimit?: number;
  /** Route only these nets (names); default: every net. */
  nets?: string[];
  /** Keep the existing tracks and vias as they are and route only what is left. */
  keepExisting?: boolean;
  /** Run the router's optimizer after routing (default true). */
  optimize?: boolean;
  /** Pins whose nets the router may trade (SharedCopper Router only). The client that asks makes the schematic follow. */
  swaps?: AutorouteSwap[];
  /** Route without the board's custom rules if they do not parse (default: that is an error). */
  skipBrokenRules?: boolean;
}

/** Pins or whole units of a part whose nets the router may trade, by pad number (core-harness/src/project_swap.h):
 *  what a schematic's Swap field allows. The pads of its units are in matching order. */
export interface AutorouteSwap {
  name: string;
  /** The part's reference. */
  part: string;
  /** What changes on the schematic: single pins, or units of the symbol. */
  kind: "pins" | "units";
  units: string[][];
  /** A chip with a pin plan (its `units` are single pins): what is at its pins, and where else the chip could have each
   *  (chips/options.ts). A net goes only where its use can, and a unit without a net is a free pin. */
  uses?: RouterUse[];
}

/** What a run traded within one of its swaps: the nets that were at `from` are at `to` now, all at once. */
export interface AutorouteSwapped {
  name: string;
  part: string;
  kind: AutorouteSwap["kind"];
  moves: { from: string[]; to: string[]; nets: string[] }[];
}

/** Where an autoroute run is. */
export interface AutorouteProgress {
  /** "queued": it waits for its turn, or for memory. "paused": it started, and goes on later. */
  stage: "queued" | "paused" | "export" | "starting" | "fanout" | "route" | "optimize" | "import";
  message: string;
  pass?: number;
  unrouted?: number;
  violations?: number;
  score?: number;
}

/** A finished autoroute run: the routes as ops against seq `at`, for the client that asked to apply
 *  as one group of its own (one undo step), and what the run did. */
export interface AutorouteResult {
  at: number;
  ops: ApplyOp[];
  /** The seq the board was exported at. */
  from: number;
  router: string;
  added: number;
  removed: number;
  kept: number;
  /** Session items KiCad could not resolve. */
  skipped: number;
  /** Unconnected items after the routes (KiCad's ratsnest count). */
  unconnected: number;
  /** The nets it traded between pads: `ops` change them on the board, the schematic is to follow. */
  swapped: AutorouteSwapped[];
  /** The board's rules the routes may break, and why. */
  warnings: string[];
  last: AutorouteProgress | null;
  ms: number;
}

export type ClientMessage =
  | { t: "hello"; doc: string; clientId: string; name: string; color: string; resume?: ResumeFrom }
  /** One local commit. baseSeq: the last server seq this client had applied when it made it.
   *  source: the other document's state it was computed from (Update PCB from Schematic).
   *  via: the plugin that made it for this person. */
  | { t: "ops"; gid: string; baseSeq: number; ops: CapturedOp[]; sentAt: number; source?: OpSource; via?: string }
  | ({ t: "presence" } & PresenceState)
  | { t: "job"; jid: string; kind: "drc" | "fill" | "erc" }
  /** Zones that an edit of this page left to fill: in its browser that takes too long. */
  | { t: "fillLater"; zones: string[] }
  /** Autoroute the board on the server (one run per board at a time). */
  | { t: "autoroute"; jid: string; options: AutorouteOptions }
  | { t: "autorouteCancel"; jid: string }
  /** The run's routes again, against the board now (the result arrived while the board moved on). */
  | { t: "autoroutePlan"; jid: string }
  /** The board now, or rebuilt at an earlier seq (from the seq-0 save and the journal). */
  | { t: "save"; rid: string; seq?: number }
  /** Edits that an earlier page couldn't send (unsent.ts): which of them the server has. */
  | { t: "known"; rid: string; groups: { gid: string; baseSeq: number; baseGid: string | null }[] }
  | { t: "ping"; rid: string; sentAt: number };

// ---- server -> client

export type ServerMessage =
  | {
      t: "welcome";
      doc: string;
      /** What the document is: a board, or a project's schematic (doc "sch:<project>"). */
      kind?: "board" | "schematic" | "library";
      seq: number;
      /** The gid of the group sequenced at `seq` (null at seq 0). */
      gid: string | null;
      /** The server's build (source commit), if known: a change means the page is out of date. */
      revision: string | null;
      /**
       * The document as the server holds it at `seq` (KiCad's formatter), base64: the .kicad_pcb, or
       * a schematic's sheet files as JSON {"<path>": text}. Absent when the hello's resume point was
       * found: then `resume` brings the client up to `seq` instead.
       */
      board?: string;
      resume?: {
        /** Which of the client's pending gids the server had already sequenced. */
        accepted: string[];
        /** Every item changed after the client's seq, as the server holds it now (no state: removed). */
        items: CanonicalOp[];
      };
      pro?: string;
      name: string;
      you: Peer;
      /** This connection may only watch (the repo's viewer, or signed out on a public repo): its ops are
       *  rejected, and it runs no jobs. Changes while connected come as `access`. */
      readOnly?: boolean;
      /** A board: the autorouters this server has, the default first (none: autorouting is off). */
      autorouters?: AutorouterInfo[];
      peers: Peer[];
      presence: Record<string, PresenceState>;
      lastDrc?: DrcResult;
      /** A schematic: the last ERC job's report. */
      lastErc?: ErcResult;
    }
  | {
      t: "ops";
      seq: number;
      gid: string;
      clientId: string;
      baseSeq: number;
      ops: CanonicalOp[];
      /** Echoed from the client's message, for latency measurement. */
      sentAt: number;
      /** Server time to validate + apply, ms. */
      applyMs: number;
      /** Ops the server merged per property (concurrent edits of the same item). */
      merged?: string[];
      /** The other document's state the group was computed from, as the client sent it. */
      source?: OpSource;
      /** History (B1): who made it (their name at the time, or the server job), when (ms since
       *  the epoch), and what it did ("Moved 3 footprints"). */
      author?: string;
      at?: number;
      summary?: string;
    }
  | { t: "reject"; gid: string; seq: number; error: string }
  | ({ t: "presence"; clientId: string } & PresenceState)
  | { t: "peer"; event: "join" | "leave"; peer: Peer }
  | {
      t: "job";
      jid: string;
      kind: "drc" | "fill" | "erc";
      status: "running" | "done" | "error";
      by: string;
      seq: number;
      result?: DrcResult;
      /** An ERC job's report. */
      erc?: ErcResult;
      /** A fill job: the seq it filled, zones filled, how many changed, fill time on the worker. */
      fill?: { seq: number; zones: number; changed: number; ms: number; kiids?: string[] };
      error?: string;
      /** Nobody asked for it (DrcResult's auto). */
      auto?: true;
    }
  /** An autoroute run, to every client of the board; `result` (status done) is for `by` to apply. */
  | {
      t: "autoroute";
      jid: string;
      by: string;
      status: "running" | "done" | "error" | "cancelled";
      progress?: AutorouteProgress;
      result?: AutorouteResult;
      error?: string;
    }
  | { t: "saved"; rid: string; seq: number; data: string }
  /** accepted: gids sequenced already; foreign: gids made on another history of this document (it was reset). */
  | { t: "known"; rid: string; accepted: string[]; foreign: string[] }
  /** The document's named versions changed (B1): all of them, newest first. */
  | { t: "names"; names: VersionName[] }
  /**
   * The project's files outside the documents (libraries, library tables, settings) changed: import
   * `import` (B3a) by `by` replaced or removed `files`. A page reloads them (once its edits are on
   * the server), as its core read them when it opened.
   */
  | { t: "files"; import: number; files: string[]; by: string }
  /** The libraries of the document's organization changed: a page that uses them reads them again. */
  | { t: "libraries" }
  /** An MCAD tool's proposal arrived or was answered, or the board's linked tools changed. */
  | ({ t: "mcad" } & McadNotice)
  /** An agent's proposal arrived or was answered (B5 review): pages list them again (GET .../proposals). */
  | { t: "proposals"; id: string; status: AgentProposal["status"] }
  | { t: "pong"; rid: string; sentAt: number; seq: number }
  /**
   * The document was deleted (now, or before this hello): `what` is the board, or the project that
   * took it with it. The server then closes the socket with code 4410; the client must not reconnect.
   */
  | { t: "deleted"; doc: string; what: DeletedDoc }
  /** This connection's access changed (a role, the repo's visibility): it may now only watch (`readOnly`), or edit
   *  again. A watcher's ops are rejected, and it runs no jobs. */
  | { t: "access"; readOnly: boolean }
  /**
   * This connection may no longer read the document (removed from its organization, signed out, the repo made
   * private or moved): `reason` says why, for the page to show. The server then closes the socket with code 4403;
   * the client must not reconnect.
   */
  | { t: "revoked"; reason: string }
  | { t: "error"; error: string };
