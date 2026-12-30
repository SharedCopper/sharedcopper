// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The server's metadata as SQL tables (hosting phase 1, docs/design/seams.md "Db"): Drizzle's SQLite
// schema, the same for the self-hosted server's SQLite file and for Cloudflare D1. Migrations are
// generated from it into server/drizzle/ (`bun run db:generate`) and applied at start-up (db.ts).
//
// The repo model (plans/repo-model.md, accounts phase 2 step 3): Org (better-auth's organization) ->
// Repo -> KiCad project (0..N; one today) -> documents (its schematic, its board). A board uploaded alone
// is wrapped in a repo of its own. Started clean (no migration from the schema before it).
//
// Times are milliseconds since the epoch (UTC), except the trash's `at` (an ISO string) and better-auth's
// columns (its own). JSON columns hold what the server wrote, as written.

import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, primaryKey, real, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import type { JobKind } from "../../../app/src/account-types.ts";
import type { DeletedDoc } from "../../../app/src/collab/protocol.ts";

/** Accounts (auth.ts): better-auth's users, sessions, sign-in accounts, organizations, members, invitations,
 *  passkeys and API keys, generated (`bun run auth:schema`). */
export * from "./auth-schema.ts";
import { apikey, oauthClient, organization, user } from "./auth-schema.ts";

/** A folder's settings (plans/orgs-and-folders.md): one typed record per folder, which features add their own keys
 *  to (B5's agent review: plans/mcp-agents.md). Each key is optional: unset inherits from the folder above. Repos
 *  (repos.settings) and API tokens (tokenSettings) keep the same record; an org's are its own columns (auth.ts). */
export interface FolderSettings {
  /** "review": agents' edits here wait for an editor to accept them (plans/mcp-agents.md step 5a). Strictest wins:
   *  review at any level (the token, the repo, a folder it's in, the org) makes an agent's edit a proposal. */
  agentReview?: "review";
  /** "off": the server doesn't check the repo's boards and schematics by itself while people work on them (checks.ts).
   *  A repo's setting alone. */
  checks?: "off";
}

/** Folders (plans/orgs-and-folders.md): an org's groups of repos and folders, nested (GitLab's subgroups), in the
 *  path: /<org>/<folder>[/<folder>...]/<repo>. A folder and a repo can't share a slug under the same parent. A
 *  folder may have members of its own (folderMembers), whose roles reach everything inside it. Global rows. */
export const folders = sqliteTable(
  "folders",
  {
    id: text().primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** The folder it's in (null: the org's top level). A folder is deleted only empty. */
    parentId: text("parent_id").references((): AnySQLiteColumn => folders.id, { onDelete: "restrict" }),
    /** Its path segment (slugs.ts), unique under its parent among folders and repos. */
    slug: text().notNull(),
    name: text().notNull(),
    /** FolderSettings, as written (null: none set). */
    settings: text({ mode: "json" }).$type<FolderSettings>(),
    /** ms since the epoch */
    createdAt: real("created_at").notNull(),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  },
  // (NULL parents are distinct in a unique index: the top level's slugs are kept unique by the empty string)
  (t) => [uniqueIndex("folders_parent_slug").on(t.orgId, sql`coalesce(${t.parentId}, '')`, t.slug)],
);

/** A folder's own members: their role reaches the folder and everything inside it, and only ever raises what
 *  their org role (if any) gives (access.ts). Someone outside the org may be a folder's member. */
export const folderMembers = sqliteTable(
  "folder_members",
  {
    folderId: text("folder_id")
      .notNull()
      .references(() => folders.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text().notNull().$type<"owner" | "editor" | "viewer">(),
    /** ms since the epoch */
    createdAt: real("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.folderId, t.userId] }), index("folder_members_user").on(t.userId), check("folder_members_role", sql`${t.role} in ('owner', 'editor', 'viewer')`)],
);

/** An API token's settings (its owner's, Settings -> API tokens): FolderSettings for what the token does, e.g. an
 *  agent's edits always for review. A row only once one is set. */
export const tokenSettings = sqliteTable("token_settings", {
  keyId: text("key_id")
    .primaryKey()
    .references(() => apikey.id, { onDelete: "cascade" }),
  settings: text({ mode: "json" }).notNull().$type<FolderSettings>(),
});

/** A person's settings for an app they let act for them over OAuth (an MCP client: Settings -> Connected apps),
 *  as tokenSettings are a token's. Kept when they disconnect it, so reconnecting doesn't turn its review off. */
export const appSettings = sqliteTable(
  "app_settings",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    settings: text({ mode: "json" }).notNull().$type<FolderSettings>(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.clientId] })],
);

/** Repos (/<org>[/<folder>...]/<repo>): what an org owns, shares and syncs with git. Global rows (accounts-db.ts's
 *  asynchronous repository; D1 when hosted). */
/** What a repo is a copy of: another's project (or its board alone), at these versions. The copy's own begin at 0. */
export interface CopiedFrom {
  repo: string;
  /** The project's id, or the board's alone. */
  id: string;
  schematic: number | null;
  board: number | null;
}

export const repos = sqliteTable(
  "repos",
  {
    id: text().primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "restrict" }),
    /** The folder it's in (null: the org's top level). */
    folderId: text("folder_id").references(() => folders.id, { onDelete: "restrict" }),
    /** Its path segment (slugs.ts), unique under its parent among folders and repos. */
    slug: text().notNull(),
    name: text().notNull(),
    description: text(),
    visibility: text().notNull().$type<"public" | "private">(),
    defaultBranch: text("default_branch").notNull(),
    /** How a mirror's commits that touch other paths than SharedCopper's are taken in (B3c). */
    mirrorMergePolicy: text("mirror_merge_policy").notNull().$type<"auto-disjoint" | "ff-only">(),
    /** The repo's parsed sharedcopper.yaml, if it has one. */
    manifest: text({ mode: "json" }).$type<unknown>(),
    createdAt: real("created_at").notNull(),
    /** The user who made it (null: that account was deleted). */
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    /** The trash folder holding it (null: not deleted). */
    trash: text(),
    /** FolderSettings for this repo, as written (null: none set). */
    settings: text({ mode: "json" }).$type<FolderSettings>(),
    /** What it was copied from (null: nothing). */
    copiedFrom: text("copied_from", { mode: "json" }).$type<CopiedFrom>(),
  },
  (t) => [uniqueIndex("repos_parent_slug").on(t.orgId, sql`coalesce(${t.folderId}, '')`, t.slug)],
);

/** A repo's own members: their role reaches this repo alone, and only ever raises what their org and folder roles give
 *  (access.ts). Someone outside the org may be one: by its owners, or by a share link. */
export const repoMembers = sqliteTable(
  "repo_members",
  {
    repoId: text("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text().notNull().$type<"editor" | "viewer">(),
    /** ms since the epoch */
    createdAt: real("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.repoId, t.userId] }), index("repo_members_user").on(t.userId), check("repo_members_role", sql`${t.role} in ('editor', 'viewer')`)],
);

/** Share links: a code opens /join/<code>, where someone signed in becomes a member of the repo. Only the code's
 *  SHA-256 is kept. */
export const repoLinks = sqliteTable(
  "repo_links",
  {
    id: text().primaryKey(),
    repoId: text("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "cascade" }),
    /** SHA-256 of the code, hex. */
    codeHash: text("code_hash").notNull().unique(),
    role: text().notNull().$type<"editor" | "viewer">(),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    /** ms since the epoch; null: it doesn't expire. */
    createdAt: real("created_at").notNull(),
    expiresAt: real("expires_at"),
    /** How many people may join with it (null: any number), and how many have. */
    maxUses: integer("max_uses"),
    uses: integer().notNull().default(0),
  },
  (t) => [index("repo_links_repo").on(t.repoId), check("repo_links_role", sql`${t.role} in ('editor', 'viewer')`)],
);

/** Sign-up invites (SIGNUP=invite, auth.ts): a code opens /join/<code>, and a sign-up through an HTTP endpoint
 *  (an OAuth/OIDC callback, a passkey sign-up) needs one with uses left. Only the code's SHA-256 is kept. */
export const signupInvites = sqliteTable("signup_invites", {
  id: text().primaryKey(),
  /** SHA-256 of the code, hex. */
  codeHash: text("code_hash").notNull().unique(),
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  /** ms since the epoch */
  createdAt: real("created_at").notNull(),
  expiresAt: real("expires_at").notNull(),
  usesLeft: integer("uses_left").notNull(),
  note: text(),
});

/** Each user's view of a board or a project (app/src/viewstate.ts: layers, panels, viewport...), the user's own:
 *  never shared, never sent over /collab. Global rows (they follow the user, not the document). */
export const viewStates = sqliteTable(
  "view_states",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** A board's id, or "project:<id>" (viewstate.ts ViewStateKey.board). */
    key: text().notNull(),
    state: text({ mode: "json" }).$type<unknown>().notNull(),
    /** ms since the epoch */
    updatedAt: real("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);

/** Each user's own library tables and libraries (owned-libs.ts): the files, their content in the blob store. */
export const userLibraryFiles = sqliteTable(
  "user_library_files",
  {
    ownerId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    path: text().notNull(),
    sha256: text().notNull(),
    bytes: integer().notNull(),
    /** ms since the epoch */
    updatedAt: real("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.path] })],
);

/** An organization's own library tables and libraries (owned-libs.ts), as userLibraryFiles is a user's; the contents are
 *  blobs under orgs/<id>/. */
export const orgLibraryFiles = sqliteTable(
  "org_library_files",
  {
    ownerId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    path: text().notNull(),
    sha256: text().notNull(),
    bytes: integer().notNull(),
    /** ms since the epoch */
    updatedAt: real("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.path] })],
);

/** An org's other names: /<slug>/... answers as the org's main slug (accounts-db.ts orgAliases). Org slugs and
 *  aliases are one namespace. */
export const orgSlugAliases = sqliteTable("org_slug_aliases", {
  slug: text().primaryKey(),
  orgId: text("org_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  createdAt: real("created_at").notNull(),
}, (t) => [index("org_slug_aliases_org").on(t.orgId)]);

/** An owner's request for another name for their org, until a server admin approves it (an alias then) or declines
 *  it. It doesn't hold the name. */
export const orgAliasRequests = sqliteTable(
  "org_alias_requests",
  {
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    slug: text().notNull(),
    requestedBy: text("requested_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: real("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.slug] })],
);

/** Old paths (a rename or a move of a repo or a folder), as GitLab's redirect routes: `<org>[/<folder>...]/<slug>`
 *  redirects (301/308) to the repo or folder now there, and a path under an old folder path to the same path under
 *  its new one (the longest old path a request starts with). */
export const routeRedirects = sqliteTable(
  "route_redirects",
  {
    /** The old path, without slashes at either end. */
    path: text().primaryKey(),
    repoId: text("repo_id").references(() => repos.id, { onDelete: "cascade" }),
    folderId: text("folder_id").references(() => folders.id, { onDelete: "cascade" }),
    createdAt: real("created_at").notNull(),
  },
  (t) => [check("route_redirects_one_target", sql`(${t.repoId} is null) <> (${t.folderId} is null)`)],
);

/** A repo's branches and tags as git last had them: URL routing reads refs here, not from git. */
export const repoRefs = sqliteTable(
  "repo_refs",
  {
    repoId: text("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "cascade" }),
    /** The full ref name, e.g. refs/heads/master. */
    refName: text("ref_name").notNull(),
    sha: text().notNull(),
    kind: text().notNull().$type<"branch" | "tag">(),
  },
  (t) => [primaryKey({ columns: [t.repoId, t.refName] })],
);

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
  /** Its repo: its project's, or its own when uploaded alone. */
  repoId: text("repo_id")
    .notNull()
    .references(() => repos.id, { onDelete: "cascade" }),
  /** The project it belongs to (kicad_projects.id), if any. */
  project: text(),
  /** The trash folder holding it (null: not deleted). */
  trash: text(),
});

/** KiCad projects: a .kicad_pro in a repo, its sheet hierarchy, its board (boards.id) and files. */
export const projects = sqliteTable("kicad_projects", {
  id: text().primaryKey(),
  repoId: text("repo_id")
    .notNull()
    .references(() => repos.id, { onDelete: "cascade" }),
  /** Its directory in the repo ("" for the root). */
  dirPath: text("dir_path").notNull(),
  /** The .kicad_pro's stem. */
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

/** The git remote (B3b): each commit SharedCopper made or took on a branch of a repo, in order
 *  (n = 1, 2, ...), and the state it is; the branch follows the last. */
export const gitCommits = sqliteTable(
  "git_commits",
  {
    repoId: text("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "cascade" }),
    branch: text().notNull(),
    n: integer().notNull(),
    sha: text().notNull(),
    schematic: integer().notNull(),
    board: integer(),
    imports: integer().notNull(),
    kind: text().notNull(),
    at: real().notNull(),
  },
  (t) => [primaryKey({ columns: [t.repoId, t.branch, t.n] }), index("git_commits_sha").on(t.repoId, t.sha)],
);

/** A push imported while receive-pack still had to move its branch (git.ts settlePending). */
export const gitPushPending = sqliteTable(
  "git_push_pending",
  {
    repoId: text("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "cascade" }),
    branch: text().notNull(),
    sha: text().notNull(),
    schematic: integer().notNull(),
    board: integer(),
    imports: integer().notNull(),
    kind: text().notNull(),
    at: real().notNull(),
  },
  (t) => [primaryKey({ columns: [t.repoId, t.branch] })],
);

/** A project's thumbnail choice (thumbnails.ts, plans/project-thumbnails.md): what its lists show, and the image
 *  its owners uploaded (blob projects/<id>/thumbnails/upload-<sha256>). No row: the default ("auto"). */
export const projectThumbnailChoices = sqliteTable("project_thumbnail_choices", {
  projectId: text("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  /** app/src/thumbnail-kinds.ts ThumbnailKind */
  kind: text().notNull(),
  imageSha256: text("image_sha256"),
  imageType: text("image_type"),
  at: real().notNull(),
  by: text(),
});

/** The thumbnails drawn for a project (thumbnails.ts): the latest of each kind asked for, which may show another
 *  kind (a fallback: `shows`), drawn from the project's state then (`schematic`, `board` seqs). The PNG is the
 *  blob projects/<id>/thumbnails/<sha256>.png. */
export const projectThumbnails = sqliteTable(
  "project_thumbnails",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    kind: text().notNull(),
    shows: text().notNull(),
    /** thumbnails.ts THUMBNAIL_VERSION when drawn */
    version: integer().notNull(),
    sha256: text().notNull(),
    schematic: integer().notNull(),
    board: integer(),
    at: real().notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.kind] })],
);

/** A repo's mirror on GitHub or another git host (B3c, git-mirror.ts): where, and how its last sync went. */
export const gitMirrors = sqliteTable("git_mirrors", {
  repoId: text("repo_id")
    .primaryKey()
    .references(() => repos.id, { onDelete: "cascade" }),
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
    /** The peer's changes to what it made itself (a copper area or keepout drawn in the MCAD tool) go into the
     *  board at once, without review (plans/mcad-sync.md step 6). */
    autoApply: integer("auto_apply", { mode: "boolean" }).notNull().default(true),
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

/** Feedback sent from the app's Send feedback dialog (feedback.ts, plans/app-feedback.md): read by the server's
 *  admins; screenshots and an attached file are blobs (`feedback/<id>/...`). With the sender's opt-in, a copy goes
 *  to the SharedCopper developers (FEEDBACK_UPSTREAM_URL): the upstream columns are that copy's outbox. */
export const feedback = sqliteTable(
  "feedback",
  {
    /** UUIDv7 (time-ordered). */
    id: text().primaryKey(),
    /** The sender (null: that account was deleted). */
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    kind: text().notNull().$type<"bug" | "idea" | "question" | "other">(),
    text: text().notNull(),
    /** The page it was sent from (path and query). */
    page: text().notNull(),
    /** What the sender pointed at (feedback.ts FeedbackPick[]). */
    picks: text({ mode: "json" }).$type<unknown[]>().notNull(),
    /** The details the sender chose to include, by section (app, browser, graphics, errors, collab). */
    metadata: text({ mode: "json" }).$type<Record<string, unknown>>().notNull(),
    /** Each screenshot's blob name (`screenshot-<n>.webp|png`), in order. */
    screenshots: text({ mode: "json" }).$type<string[]>().notNull(),
    /** The attached board/schematic file's name and size, if any (blob `feedback/<id>/file/<name>`). */
    fileName: text("file_name"),
    fileSize: integer("file_size"),
    /** ms since the epoch */
    createdAt: real("created_at").notNull(),
    status: text().notNull().$type<"new" | "read" | "done">(),
    /** The copy for the developers: none (not asked for), pending, sent, failed (gave up: upstreamError says why). */
    upstream: text().notNull().$type<"none" | "pending" | "sent" | "failed">(),
    /** The sender let the developers reply: their email goes with the copy. */
    upstreamReply: integer("upstream_reply", { mode: "boolean" }).notNull(),
    upstreamAttempts: integer("upstream_attempts").notNull(),
    /** ms since the epoch: when to try again (pending), or when it was sent or given up. */
    upstreamNext: real("upstream_next"),
    upstreamError: text("upstream_error"),
    /** The receiver's id for the copy. */
    upstreamId: text("upstream_id"),
  },
  (t) => [index("feedback_created").on(t.createdAt), index("feedback_upstream").on(t.upstream, t.upstreamNext), index("feedback_user").on(t.userId, t.createdAt)],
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

/** A server admin's quota limits for one org (quotas.ts), over the server's QUOTAS: each key set replaces that quota's
 *  limit there (a number, or null: no limit); a key left out keeps the server's. */
export const orgQuotaOverrides = sqliteTable("org_quota_overrides", {
  orgId: text("org_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  /** app/src/account-types.ts QuotaLimits, partial, as written */
  limits: text({ mode: "json" }).notNull().$type<Record<string, number | null>>(),
  /** ms since the epoch */
  at: real().notNull(),
  by: text().references(() => user.id, { onDelete: "set null" }),
});

/** The time an org's jobs ran on the server's workers (quotas.ts job minutes), per calendar month (UTC). */
export const jobTime = sqliteTable(
  "job_time",
  {
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** "YYYY-MM" (UTC) */
    month: text().notNull(),
    ms: real().notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.month] })],
);

/** job_time by what the jobs were (account-types.ts JobKind). */
export const jobTimeKinds = sqliteTable(
  "job_time_kinds",
  {
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    month: text().notNull(),
    kind: text().$type<JobKind>().notNull(),
    ms: real().notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.month, t.kind] })],
);

/** The credits an org's AI use took (ai/meter.ts; the ai-credits quota), per calendar month (UTC). */
export const aiCredits = sqliteTable(
  "ai_credits",
  {
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** "YYYY-MM" (UTC) */
    month: text().notNull(),
    /** Credits × 1,000 */
    milliCredits: integer("milli_credits").notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.month] })],
);

/** Every call to the AI provider (ai/meter.ts): who, for what, the tokens, the credits it took, and the provider's price
 *  for it, for the pool and for reconciling with the provider's bill. Kept when the user or org goes (their ids are set null), as a bill's lines are. */
export const aiCalls = sqliteTable(
  "ai_calls",
  {
    id: integer().primaryKey({ autoIncrement: true }),
    /** ms since the epoch */
    at: real().notNull(),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    /** The org charged (the user's personal org). */
    orgId: text("org_id").references(() => organization.id, { onDelete: "set null" }),
    /** The document it was about, as the server names it (a board's id, or sch:<project>). */
    doc: text(),
    /** The feature that made it ("design-review"). */
    feature: text().notNull(),
    /** The conversation it was part of. */
    conversation: text(),
    /** The model the request named, and each model that ran (a refusal's fallback adds one), comma-separated. */
    model: text().notNull(),
    served: text().notNull(),
    inputTokens: integer("input_tokens").notNull(),
    outputTokens: integer("output_tokens").notNull(),
    cacheWriteTokens: integer("cache_write_tokens").notNull(),
    cacheReadTokens: integer("cache_read_tokens").notNull(),
    /** What the provider bills us for it: US dollars × 1,000,000 */
    micros: integer().notNull(),
    /** What its org was charged: credits × 1,000, at the credit of the time (AI's credit=). */
    milliCredits: integer("milli_credits").notNull().default(0),
    /** The provider's id for the response. */
    providerId: text("provider_id"),
    /** Made with the user's own API key (ai/keys.ts): billed to them by the provider, so no credits and not the pool's. */
    ownKey: integer("own_key", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [index("ai_calls_at").on(t.at), index("ai_calls_org").on(t.orgId, t.at)],
);

/** Users' own API keys for the assistant (ai/keys.ts), encrypted. */
export const aiUserKeys = sqliteTable("ai_user_keys", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  sealed: text().notNull(),
  /** Its last four characters, to tell it by. */
  end: text().notNull(),
  /** When it was saved, ms since the epoch */
  at: real().notNull(),
});

/** A user's acceptance of the server's terms (terms.ts; TERMS_DIR): one row per pair of documents they accepted, kept
 *  as the record of it. The pair is named by the documents' effective dates. */
export const termsAcceptances = sqliteTable(
  "terms_acceptances",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** The Terms of Service's effective date (YYYY-MM-DD). */
    terms: text().notNull(),
    /** The Privacy Policy's effective date (YYYY-MM-DD). */
    privacy: text().notNull(),
    /** ms since the epoch */
    at: real().notNull(),
    /** Where it came from: the client's address (X-Forwarded-For's first, as better-auth's sessions; else the
     *  socket's) and its User-Agent. Null in rows from before they were kept. */
    ip: text(),
    userAgent: text("user_agent"),
    /** Signed with a passkey (terms.ts): its credential id, the statement whose SHA-256 was the challenge
     *  ({accept: {terms, privacy}, user, at, nonce}), and the authenticator's response (WebAuthn
     *  AuthenticationResponseJSON: authenticatorData, clientDataJSON, signature), which the passkey's public key
     *  verifies. Null when accepted without one. */
    passkey: text(),
    statement: text(),
    assertion: text(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.terms, t.privacy] })],
);
