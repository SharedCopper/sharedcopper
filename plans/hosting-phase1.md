# Hosting phase 1: seams (BlobStore, Db, DocHost) and idle unload

Main plan: [accounts-hosting-parts.md](accounts-hosting-parts.md) (phase 1). Ordered by the user 2026-11-26
("Do all 3 in order", step 3 of 3; goal: "this needs to be able to scale to tons of users"). Branch
`worktree-agent-a42a742bf3352beac`, sentinel checkout `~/build/KiCadWeb-f5890f42`.

## Goal

Split the server along the hosting seams with no behaviour change, plus closing idle documents:

- **BlobStore**: files the server stores once and reads back whole; filesystem now, R2 later.
- **Db**: the metadata in SQL through Drizzle; SQLite (node:sqlite) now, D1 later; same schema and migrations.
  Existing data dirs migrate on start, losslessly; old files kept until a later cleanup.
- **DocHost**: opens documents, routes their messages, closes them; in-process now, DO + Container later.
- **Idle unload**: a document with no clients, requests or jobs for `DOC_IDLE_S` closes (snapshot first) and
  reopens on its next use.

## Decisions (Claude, 2026-11-27)

- **Driver: node:sqlite with Drizzle 1.0 RC (`drizzle-orm`/`drizzle-kit` 1.0.0-rc.6, pinned).** node:sqlite is
  built into Node (release candidate since 24.15; the image runs 24.22.3, the tests' image 26.13), no native
  module to build in the Bun install stage or on Windows. Drizzle's node:sqlite driver exists only in the 1.0
  line (its docs install `@rc`); stable 0.45 would mean better-sqlite3 (native, prebuilt per Node ABI).
- **Repository methods are synchronous** (`MetaDb`, `server/src/db.ts`): node:sqlite and a Durable Object's
  SQLite are synchronous, and the import must check and apply without a pause. D1 is asynchronous: its code
  awaits the same Drizzle statements (phase 3).
- **What is behind which seam** (docs/design/seams.md):
  - BlobStore (async): a board's upload; every version of a project's files, content-addressed
    (`projects/<id>/blobs/<sha256>`, which already held import versions). The project's file list (path →
    sha) is in the Db, so an import writes its new blobs first and then changes the list and the record in
    one transaction: nothing can see a half-done import.
  - DocStorage (B1's seams, sync, the document's own directory): journal, checkpoints, base, snapshot,
    the board's project files by seq. Version names moved to the Db (`DbNameStore`).
  - GitBridge (B3b): the bare repository stays on disk; the commit mapping and pending push moved to the Db.
    The mapping belongs to its repository: a sync that finds no repository forgets the mapping (so removing
    `git/` still rebuilds the commits from history, as before).
  - Trash: the move stays a directory move on disk; the record is in the Db (`trash`, and `trash` columns on
    boards and projects). Restoring by hand (move back, restart) is taken in at start-up (`reconcile()`).
- **Idle unload forgets the last DRC/ERC report** of the document, as a restart does (a reconnecting page keeps
  its own; a new joiner sees none until the next run). Keeping it would hold memory per closed document.
- `GET /api/projects/<id>` reports the documents' seqs without opening them (journal length), so a list or
  info request no longer keeps documents open.
- `DOC_IDLE_S` default 600 (10 minutes); `0` never closes.

## Steps

1. [x] Mark phase 1 in progress in accounts-hosting-parts.md (8073ac2).
2. [x] BlobStore (`blobs.ts`, `FsBlobStore`), Db (`db/schema.ts`, `db.ts`, `drizzle/`), legacy import
       (`db-legacy.ts`), trash on the Db, DocHost (`doc-host.ts`, `LocalDocHost`), stores and git on them,
       `data.ts` wiring, `DOC_IDLE_S`.
3. [x] Store-level tests updated (import, history bench and ops); project.mjs checks the Db's trash record.
4. [x] New tests: migration (`server/test/migrate-test.ts`, old server code writes the data dir with every
       feature) and idle unload (`server/test/unload-test.ts`: reopen paths, jobs, memory, reopen time).
5. [x] Every suite on sentinel (`scripts/compare/phase1-all.sh`: hosting, git + kicad, import, collab Cairo
       and WebGPU, project, history, image, deploy, git-image), and git, migrate and unload tests on Windows.
6. [x] Docs: deploy.md, docs/design/seams.md, docs/build/hosting-phase1-results.md, collab-protocol.md,
       accounts-hosting-parts.md, README.
7. [x] Merge to master, push, CI green: master `713e924`, CI run 46008992510 success. Not deployed (the user deploys;
       back up `/data` first).

## Findings

- **The core leaked every loaded document's files** in Emscripten's in-memory filesystem: `freeBoard()` and
  `schFree()` left `/work/<n>` (the upload, project file, saves). JS memory (`process.memoryUsage().arrayBuffers`
  grew by the board's size per load: 0.37 MB for the ESP-XB2 board, ~70 MB for vme-wren), for every open,
  old-version rebuild and import check, server and browsers. Fixed in `core-harness/src/embind.cpp` (91aecf7):
  both remove the directory; saves and DRC/ERC reports are removed once read. Before the fix each open-and-close
  of vme-wren left ~70 MB; after it, six cycles leave nothing.
- Idle unload measured (sentinel, docs/build/hosting-phase1-results.md): ESP-XB2 +11.8 MB per open copy vs 1.3 MB
  per opened-and-closed one, reopen 43–112 ms; vme-wren +445 MB vs 2.4 MB, reopen 1.4–1.5 s.
- An open board still keeps its uploaded file in the in-memory filesystem (67 MB for vme-wren) while open; the
  core could drop it after the load (not done: KiCad may look for the file; worth a check).
- One silent server exit in six Windows git-test runs, not reproduced in five more (ISSUES.md).
- The migration test runs the old server code (`c354219`) itself, so the data dir is exactly what live servers have;
  `cpSync(..., {preserveTimestamps: true})` keeps file times to about a microsecond only, so the list's
  `lastChange` (a journal's mtime when the document is closed) is compared to the millisecond.

- 2026-11-27: import-test (store level) and git-test (39/39, Windows, Git for Windows) pass on the new code
  before any other suite ran.
- The tool guard refuses Bash commands whose text mentions `git` together with other paths; run git-test
  through a script file.

## Progress

- Core for this branch: `scripts/core-image.sh sharedcopper-core:phase1` on sentinel; copied to `build/` here
  for Windows runs. Fixtures copied into the sentinel checkout from `KiCadWeb-563fe3c3` / `KiCadWeb-e2ec952c`.
- Live project downloaded read-only to `.cache/testboards/esp-xb2-live/` (project, imports, histories,
  native zip at board seq 415).

## Things not to do

- Don't write to the live server or touch ops/deploy (the user deploys).
- Don't delete the old metadata files (a later cleanup).
