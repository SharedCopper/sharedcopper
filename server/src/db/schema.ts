// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The server's metadata as SQL tables (hosting phase 1, docs/design/seams.md "Db"): Drizzle's SQLite
// schema, the same for the self-hosted server's SQLite file and for Cloudflare D1. Migrations are
// generated from it into server/drizzle/ (`bun run db:generate`) and applied at start-up (db.ts).
//
// Times are milliseconds since the epoch (UTC), as the JSON files had them, except the trash's `at`
// (an ISO string, as before). JSON columns hold what the files held, as written.

import { foreignKey, index, integer, primaryKey, real, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { DeletedDoc } from "../../../app/src/collab/protocol.ts";

/** Boards (each also a document: its journal, checkpoints and snapshot are its storage, journal.ts). */
export const boards = sqliteTable("boards", {
  id: text().primaryKey(),
  /** File stem: the board's name in KiCad and in downloads. */
  name: text().notNull(),
  title: text(),
  /** ms since the epoch; `real`: older data dirs may hold fractional times. */
  createdAt: real("created_at").notNull(),
  uploadedBy: text("uploaded_by"),
  fileVersion: integer("file_version"),
  generatorVersion: text("generator_version"),
  hasPro: integer("has_pro", { mode: "boolean" }).notNull(),
  bytes: integer().notNull(),
  /** The project it belongs to (projects.id), if any. */
  project: text(),
  /** The trash folder holding it (null: not deleted). */
  trash: text(),
});

/** Projects: a .kicad_pro, its sheet hierarchy, its board (boards.id) and files. */
export const projects = sqliteTable("projects", {
  id: text().primaryKey(),
  name: text().notNull(),
  title: text(),
  createdAt: real("created_at").notNull(),
  uploadedBy: text("uploaded_by"),
  /** The root sheet's file. */
  root: text().notNull(),
  /** Files the upload had that are not part of the project (JSON list of paths). */
  skipped: text({ mode: "json" }).$type<string[]>().notNull(),
  /** The sheet hierarchy as the core lists it (JSON, projects.ts SheetInfo[]). */
  sheets: text({ mode: "json" }).$type<unknown[]>().notNull(),
  fileVersion: integer("file_version"),
  generatorVersion: text("generator_version"),
  board: text(),
  trash: text(),
});

/** A project's files now: path -> the version's SHA-256 (its blob: projects/<id>/blobs/<sha256>). */
export const projectFiles = sqliteTable(
  "project_files",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    path: text().notNull(),
    /** Position in the project's file list. */
    ord: integer().notNull(),
    kind: text().notNull(),
    bytes: integer().notNull(),
    sha256: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.path] })],
);

/** A project's imports (B3a), n = 1, 2, ... */
export const imports = sqliteTable(
  "imports",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    n: integer().notNull(),
    at: real().notNull(),
    author: text().notNull(),
    source: text(),
    base: text({ mode: "json" }).$type<{ schematic?: number; board?: number }>().notNull(),
    force: integer({ mode: "boolean" }).notNull(),
    versions: text({ mode: "json" }).$type<{ schematic?: number; board?: number }>().notNull(),
    seqsBefore: text("seqs_before", { mode: "json" }).$type<{ schematic: number; board: number | null }>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.n] })],
);

/** Each file an import added, replaced or removed, in the import's order. */
export const importFiles = sqliteTable(
  "import_files",
  {
    projectId: text("project_id").notNull(),
    n: integer().notNull(),
    idx: integer().notNull(),
    path: text().notNull(),
    kind: text().notNull(),
    action: text().notNull().$type<"added" | "replaced" | "removed">(),
    sha256: text(),
    bytes: integer(),
    previous: text(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.n, t.idx] }),
    foreignKey({ columns: [t.projectId, t.n], foreignColumns: [imports.projectId, imports.n] }).onDelete("cascade"),
  ],
);

/** Named versions (B1), per document: a board's id, or "sch:<project id>". */
export const versionNames = sqliteTable(
  "version_names",
  {
    doc: text().notNull(),
    seq: integer().notNull(),
    name: text().notNull(),
    by: text().notNull(),
    at: real().notNull(),
  },
  (t) => [primaryKey({ columns: [t.doc, t.seq] })],
);

/** The git remote (B3b): each commit SharedCopper made or took, in order (n = 1, 2, ...), and the
 *  state it is; `master` follows the last. */
export const gitCommits = sqliteTable(
  "git_commits",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    n: integer().notNull(),
    sha: text().notNull(),
    schematic: integer().notNull(),
    board: integer(),
    imports: integer().notNull(),
    kind: text().notNull(),
    at: real().notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.n] }), index("git_commits_sha").on(t.projectId, t.sha)],
);

/** A push imported while receive-pack still had to move master (git.ts settlePending). */
export const gitPushPending = sqliteTable("git_push_pending", {
  projectId: text("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  sha: text().notNull(),
  schematic: integer().notNull(),
  board: integer(),
  imports: integer().notNull(),
  kind: text().notNull(),
  at: real().notNull(),
});

/** A project's mirror on GitHub or another git host (B3c, git-mirror.ts): where, and how its last sync went. */
export const gitMirrors = sqliteTable("git_mirrors", {
  projectId: text("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  /** "github-app" (repo) or "token" (url, username, secret). */
  kind: text().notNull().$type<"github-app" | "token">(),
  /** owner/name, for the GitHub App. */
  repo: text(),
  /** The remote's HTTPS URL, for a token. */
  url: text(),
  username: text(),
  /** The token, encrypted with the server's MIRROR_KEY_FILE (git-mirror.ts MirrorSecrets). */
  secret: text(),
  /** The mirror's branch that follows SharedCopper's master. */
  branch: text().notNull(),
  createdAt: real("created_at").notNull(),
  createdBy: text("created_by"),
  /** ms since the epoch: the last sync's start, and the last one that succeeded. */
  lastAttempt: real("last_attempt"),
  lastOk: real("last_ok"),
  /** The last sync's outcome (git-mirror.ts MirrorStatus). */
  status: text({ mode: "json" }).$type<unknown>(),
});

/** An MCAD tool linked to a board (plans/mcad-sync.md, server/src/mcad/): a SolidWorks add-in, or any tool that
 *  speaks the peer's format. */
export const mcadPeers = sqliteTable(
  "mcad_peers",
  {
    id: text().primaryKey(),
    board: text()
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    /** What the user calls it ("SolidWorks on Quasar"). */
    name: text().notNull(),
    /** The exchange format (mcad/format.ts McadFormat.id): "idx-4.5". */
    format: text().notNull(),
    createdAt: real("created_at").notNull(),
    createdBy: text("created_by"),
    lastSeen: real("last_seen"),
    /** The board seq of the model the peer holds (its last accepted baseline or change), null before any. */
    syncedSeq: integer("synced_seq"),
    /** A peer that calls the API itself (the SolidWorks add-in): the SHA-256 (hex) of its link code, which it
     *  sends on every call (Authorization: Bearer). Null: a file peer, whose files people carry to and from the
     *  board's page. */
    tokenHash: text("token_hash"),
  },
  (t) => [index("mcad_peers_board").on(t.board)],
);

/** Which object of the board an MCAD peer knows by which identifier (the format's, e.g. IDX's EDMDIdentifier), and
 *  how many times it changed: IDX's Sequence. Objects are keyed as mcad/diff.ts objectsOf keys them. */
export const mcadIds = sqliteTable(
  "mcad_ids",
  {
    peer: text()
      .notNull()
      .references(() => mcadPeers.id, { onDelete: "cascade" }),
    object: text().notNull(),
    /** The format's identifier, as the format writes it (JSON for a structured one). */
    external: text().notNull(),
    sequence: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.peer, t.object] }), index("mcad_ids_external").on(t.peer, t.external)],
);

/** Every message exchanged with an MCAD peer, in order (n = 1, 2, ...): baselines and change proposals each way,
 *  and the answers to proposals. The message itself is a blob (`boards/<id>/mcad/<peer>/<n>.<ext>`). */
export const mcadMessages = sqliteTable(
  "mcad_messages",
  {
    peer: text()
      .notNull()
      .references(() => mcadPeers.id, { onDelete: "cascade" }),
    n: integer().notNull(),
    /** "out": SharedCopper to the peer; "in": the peer to SharedCopper. */
    direction: text().notNull().$type<"in" | "out">(),
    kind: text().notNull().$type<"baseline" | "proposal" | "response">(),
    /** A proposal: "pending" until answered, then "answered". Others: "done". */
    status: text().notNull().$type<"pending" | "answered" | "done">(),
    /** The board seq the message was made at (in: the seq its changes were checked against). */
    seq: integer().notNull(),
    at: real().notNull(),
    by: text(),
    /** A response: the proposal it answers. */
    answers: integer(),
    /** What the message holds, for lists and the review panel (mcad/exchange.ts MessageSummary). */
    summary: text({ mode: "json" }).$type<unknown>().notNull(),
    blob: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.peer, t.n] })],
);

/** Deletions (trash.ts): one per folder of <data>/trash. */
export const trash = sqliteTable("trash", {
  folder: text().primaryKey(),
  /** ISO time (UTC). */
  at: text().notNull(),
  /** What was deleted: the item asked for first, then what went with it. */
  deleted: text({ mode: "json" }).$type<DeletedDoc[]>().notNull(),
  /** The directories moved, relative to the data dir, one per deleted item. */
  dirs: text({ mode: "json" }).$type<string[]>().notNull(),
});

/** The server's own state: what the start-up migration of a data dir did, and when. */
export const serverState = sqliteTable("server_state", {
  key: text().primaryKey(),
  value: text({ mode: "json" }).notNull(),
});
