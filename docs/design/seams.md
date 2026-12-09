# Storage and hosting seams

The server is split along the seams the hosted service needs ([accounts-hosting-parts.md](../../plans/accounts-hosting-parts.md),
phase 1; the work: [hosting-phase1.md](../../plans/hosting-phase1.md)). Each seam is an interface with one real
backend today, the one a self-hosted server (one container, one data volume) runs, and a planned backend for the
hosted service on Cloudflare. Nothing above a seam knows which backend it has.

| Seam | Interface (file) | Today (self-host) | Hosted (planned) |
|---|---|---|---|
| Blobs | `BlobStore` (`server/src/blobs.ts`) | `FsBlobStore`: files under the data dir | R2 |
| Metadata | `MetaDb` over Drizzle (`server/src/db.ts`, `db/schema.ts`, `server/drizzle/`) | SQLite file `sharedcopper.db` (node:sqlite) | D1 (global rows), the document's Durable Object SQLite (per-document rows) |
| Accounts (global rows) | `AccountsDb` (`server/src/accounts-db.ts`, asynchronous) and better-auth's Drizzle adapter (`server/src/auth.ts`), on `MetaDb`'s database | The same SQLite file | D1 |
| Documents | `DocHost` (`server/src/doc-host.ts`) | `LocalDocHost`: a `DocSession` per open document, in-process | A Durable Object per document, driving a Container that runs this server |
| A document's history | `DocStorage`: `JournalStore`, `CheckpointStore`, `ProjectFileStore`, `VersionNameStore` (`server/src/journal.ts`) | Files in the document's directory; names in the Db | The document's Durable Object SQLite (checkpoints over 2 MB in R2) |
| Git remote | `GitBridge`, `GitProjectSource`, `GitCommitStore` (`server/src/git.ts`) | `FileGitBridge`: `git http-backend` over a bare repository on the volume; the commit mapping in the Db | The same bridge in the project's Container, the repository's packs in R2, the mapping in its Durable Object |
| Edge cache purge | `CachePurger` (`server/src/access.ts`) | `CloudflareCachePurger` (purge by Cache-Tag through Cloudflare's API, `CACHE_PURGE=cloudflare`), or `NoCachePurger` (`none`: no shared cache) | The same Cloudflare purge |

`server/src/data.ts` puts the self-host backends together (the server and the store-level tests use it).

## BlobStore

Whole files the server stores once and reads back whole, by key: `get`, `put` (atomic), `has`, `delete`, `list`
(by a directory-like prefix). Asynchronous, as object stores are. Keys are relative POSIX paths; the file backend
keeps each at that path under the data dir, so a document's blobs sit in its directory and move with it into the
trash.

| Key | What |
|---|---|
| `boards/<id>/upload.kicad_pcb`, `upload.kicad_pro` | A board's upload, as sent |
| `projects/<id>/blobs/<sha256>` | Every version of a project's files, content-addressed: the upload's and each import's (B3a) |

A project's file list (path → SHA-256) is metadata, so its files are immutable blobs. An import stores the new
versions first (a refused import leaves unused blobs, never a changed file), then changes the documents, the file
list and the import log in one go: a reader never sees a half-done import.

What is not a blob, and why:

- a document's journal, checkpoints, base and start-up snapshot, and a board's project file by seq: the
  `DocStorage` seam (B1). The session reads them synchronously, in the middle of rebuilds and plans; in the hosted
  design they live with the document (its Durable Object's SQLite), not in a shared store;
- the git repositories: `GitBridge` (B3b). git needs a directory; the hosted bridge restores it from R2 into its
  container;
- the trash: a deletion is a record (Db) and, on a volume, a move of the documents' directories
  (`server/src/trash.ts`); hosted, the objects stay where they are until the trash is emptied.

## Db

Drizzle's SQLite schema (`server/src/db/schema.ts`); `bun run db:generate` writes a migration into `server/drizzle/`
for a schema change, and the server applies them at start-up. The same SQL runs on D1.

| Table | Rows |
|---|---|
| `user`, `session`, `account`, `verification`, `organization`, `member`, `invitation`, `passkey`, `apikey` | Accounts: better-auth's (generated, `server/src/db/auth-schema.ts`) |
| `repos` | Repos (`/<org>/<repo>`): org, slug, visibility, default branch, mirror merge policy, `trash` (global rows: `AccountsDb`) |
| `repo_slug_redirects`, `repo_refs` | A repo's old names (renames, transfers) and its refs as git last had them (`AccountsDb`) |
| `signup_invites` | Sign-up invites (`SIGNUP=invite`): the code's SHA-256, uses left, expiry (`AccountsDb`) |
| `view_states` | Each user's view of a board or project (layers, panels, viewport), their own (`AccountsDb`) |
| `boards` | A board's metadata (`BoardMeta`), its repo; `trash`: the trash folder holding it, if deleted |
| `kicad_projects` | A KiCad project's metadata (`ProjectMeta` but its files): its repo and directory in it; `trash` |
| `project_files` | A project's files now: path, kind, bytes, SHA-256 (its blob), in the list's order |
| `imports`, `import_files` | A project's imports (B3a) and each file each one added, replaced or removed |
| `version_names` | Named versions, per document (a board's id, or `sch:<project>`) |
| `git_commits`, `git_push_pending` | The git remote's commit mapping (SHA ↔ document seqs) per repo and branch, a push imported before receive-pack moved the branch |
| `git_mirrors` | A repo's mirror (B3c) |
| `mcad_peers`, `mcad_ids`, `mcad_messages` | MCAD sync (IDX): linked tools, the id mapping, the exchanged messages |
| `trash` | Each deletion: its folder, when, what, which directories |

`MetaDb` is the repository: every statement is one of its methods, synchronous like node:sqlite and a Durable
Object's SQLite; `transaction()` makes several one (an import: file list, sheets, record). On D1, which is
asynchronous, the same Drizzle statements are awaited.

Driver: node:sqlite (built into Node, release candidate since Node 24.15; no native module), through Drizzle 1.0
(the line with a node:sqlite driver), both pinned.

**The repo model started over** (accounts phase 2, [repo-model.md](../../plans/repo-model.md) "clean slate"): one
migration makes the schema above, with no way in from what came before. A database with the old `projects` table,
or a data dir with documents but no database (from before hosting phase 1), stops the server saying so.

## DocHost

Opens a document on first use, routes its clients' messages, writes its snapshots, closes it:

- `acquire(id)` → a lease on the open document (`release()` when done); `withDoc()` for one call. HTTP requests,
  git syncs and pushes, imports and each WebSocket client hold one.
- `accept(ws)`: a client's WebSocket; its hello opens the document, its messages go to it in order.
- `peek(id)`: the document if open (lists and seqs never open one).
- `flush(id)`, `drop(id, what)`: before and after a deletion's move; `onClose(f)`: caches tied to an open document
  drop theirs (the git remote's last export).
- `recheck(match)`: access may have changed for the connections `match` picks (by document and user): each asks its
  `DocGate` again and is made watch-only, allowed to edit again, or closed (4403). main.ts's `accessChanged(scope)`
  (a user, an org, a repo, or everyone) is the one caller, from better-auth's hooks and the repo routes.

**Idle close**: a document with no lease, no client and no running job (DRC, ERC, fill, export) for `DOC_IDLE_S`
(600 s) is closed, its snapshot written first (if the snapshot fails it stays open), and reopens on its next use from
that snapshot and its journal, as at start-up. Clients reconnect and resume as after a restart; a closed document
forgets its last DRC and ERC report, as a restart does.

Hosted: a Durable Object per document takes its WebSocket and requests (Workers route `/collab` and the API by
document) and wakes a Container running this server with a `LocalDocHost` for that document; the Container sleeps
when its document is idle (Cloudflare bills a Container only while it runs).

## Document history (B1's seams)

`JournalStore` (the op journal), `CheckpointStore` (base, checkpoints, start-up snapshot), `ProjectFileStore` (a
board's project file by seq) and `VersionNameStore` (names), together `DocStorage`. Files in the document's
directory today (`journal.ts` has the layout and the Durable Object SQLite tables they map to); names moved to the
Db in phase 1 (`DbNameStore`).

## Git remote (B3b's seam)

`GitBridge` serves smart HTTP over a `GitProjectSource` (the project's state, history steps, trees and the import of
a push; it holds the documents open while it works) and a `GitCommitStore` (the mapping and the pending push; in the
Db now). The mapping belongs to its repository: a sync that finds no repository forgets the project's mapping and
makes the commits again from the history.
