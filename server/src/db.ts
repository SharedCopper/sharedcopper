// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The server's metadata (hosting phase 1; docs/design/seams.md "Db"): boards and KiCad projects, a
// project's files (path -> blob) and imports, version names, the git remote's commit mapping per repo
// and branch, the repos' mirrors (B3c), and the trash's records, in SQL through Drizzle (schema:
// db/schema.ts, migrations: server/drizzle/). Repos themselves, and accounts, are global rows: the
// asynchronous repository in accounts-db.ts.
// One backend today, a SQLite file in the data directory (<data>/sharedcopper.db, node:sqlite);
// Cloudflare D1 takes the same schema and migrations.
//
// MetaDb is the repository: every statement the server runs is a method here, synchronous, as
// node:sqlite (and a Durable Object's SQLite) are. Callers that must change several tables together
// (an import) wrap the calls in transaction().
//
// A database from before the repo model (accounts phase 2: a clean slate, plans/repo-model.md) stops the
// server: see checkCleanSlate().

import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { and, asc, count, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { drizzle, type NodeSQLiteDatabase } from "drizzle-orm/node-sqlite";
import { migrate } from "drizzle-orm/node-sqlite/migrator";
import type { DeletedDoc, VersionName } from "../../app/src/collab/protocol.ts";
import * as t from "./db/schema.ts";
import type { GitCommitRecord } from "./git.ts";
import type { ImportRecord } from "./import.ts";
import type { FileKind, ProjectFile, ProjectMeta, SheetInfo } from "./projects.ts";
import type { BoardMeta } from "./store.ts";

/** The SQLite file in the data directory. */
export const DB_FILE = "sharedcopper.db";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));

/** A project file as the metadata keeps it: its blob's SHA-256 with it. */
export interface StoredFile extends ProjectFile {
  sha256: string;
}

/** A deletion, as trash.ts records it. */
export interface TrashRecord {
  folder: string;
  at: string;
  deleted: DeletedDoc[];
  dirs: string[];
}

type Row<T extends { $inferSelect: unknown }> = T["$inferSelect"];

/** A project's mirror as stored (git-mirror.ts reads it). */
export type MirrorRow = Row<typeof t.gitMirrors>;
export type McadPeerRow = Row<typeof t.mcadPeers>;
export type McadMessageRow = Row<typeof t.mcadMessages>;
export type ThumbnailChoiceRow = Row<typeof t.projectThumbnailChoices>;
export type ThumbnailRow = Row<typeof t.projectThumbnails>;

/** A row's nullable column as an optional field (absent when null), as the JSON files had it. */
const opt = <K extends string, V>(k: K, v: V | null): { [P in K]?: V } => (v === null ? {} : ({ [k]: v } as { [P in K]?: V }));

export class MetaDb {
  readonly path: string;
  private readonly client: DatabaseSync;
  private readonly d: NodeSQLiteDatabase;

  /** Open (or create) the database at @a path and bring its schema up to date. */
  constructor(path: string) {
    this.path = path;
    this.client = new DatabaseSync(path, { enableForeignKeyConstraints: true });
    // WAL: readers never wait for the writer; a crash loses no committed transaction
    this.client.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;");
    this.checkCleanSlate();
    this.d = drizzle({ client: this.client });
    migrate(this.d, { migrationsFolder: MIGRATIONS });
  }

  /** The repo model started the schema over (no migration from what came before it): a database with the
   *  old `projects` table is refused, rather than upgraded wrongly or half-read. */
  private checkCleanSlate() {
    const old = this.client.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'projects'").get();
    if (old) {
      this.client.close();
      throw new Error(
        `${this.path} is from before the repo model (accounts phase 2), which started over without a migration ` +
          "(plans/repo-model.md, \"clean slate\"): back up the data dir, then start with an empty one",
      );
    }
  }

  close() {
    this.client.close();
  }

  /** The Drizzle database, for better-auth's adapter and the asynchronous repository of global rows
   *  (accounts-db.ts), which D1 takes over in phase 4. */
  get drizzle() {
    return this.d;
  }

  private count(table: typeof t.boards | typeof t.projects | typeof t.imports, where: SQL) {
    return this.d.select({ n: count() }).from(table).where(where).get()!.n;
  }

  /** How deep in transaction() calls: an inner one joins the outer one. */
  private depth = 0;

  /** Run @a f (synchronous) in one transaction: all of its writes, or none. Called inside another,
   *  it is part of that one. */
  transaction<T>(f: () => T): T {
    if (this.depth) {
      this.depth++;
      try {
        return f();
      } finally {
        this.depth--;
      }
    }
    this.client.exec("BEGIN IMMEDIATE");
    this.depth = 1;
    try {
      const r = f();
      if (r instanceof Promise) throw new Error("a transaction runs synchronously");
      this.client.exec("COMMIT");
      return r;
    } catch (e) {
      this.client.exec("ROLLBACK");
      throw e;
    } finally {
      this.depth = 0;
    }
  }

  /** A copy of the database (VACUUM INTO): consistent while the server runs. */
  backup(to: string) {
    this.client.prepare("VACUUM INTO ?").run(to);
  }

  // ---- Boards

  private boardMeta(r: Row<typeof t.boards>): BoardMeta {
    return {
      id: r.id,
      name: r.name,
      ...opt("title", r.title),
      createdAt: r.createdAt,
      ...opt("uploadedBy", r.uploadedBy),
      fileVersion: r.fileVersion,
      generatorVersion: r.generatorVersion,
      hasPro: r.hasPro,
      bytes: r.bytes,
      repo: r.repoId,
      ...opt("project", r.project),
    };
  }

  addBoard(meta: BoardMeta, trash: string | null = null) {
    this.d
      .insert(t.boards)
      .values({
        id: meta.id,
        name: meta.name,
        title: meta.title ?? null,
        createdAt: meta.createdAt,
        uploadedBy: meta.uploadedBy ?? null,
        fileVersion: meta.fileVersion,
        generatorVersion: meta.generatorVersion,
        hasPro: meta.hasPro,
        bytes: meta.bytes,
        repoId: meta.repo,
        project: meta.project ?? null,
        trash,
      })
      .run();
  }

  /** A board that is not in the trash (with @a trashed, one that is, too). */
  board(id: string, trashed = false): BoardMeta | undefined {
    const r = this.d.select().from(t.boards).where(trashed ? eq(t.boards.id, id) : and(eq(t.boards.id, id), isNull(t.boards.trash))).get();
    return r && this.boardMeta(r);
  }

  /** Every board not in the trash, newest first. */
  boards(): BoardMeta[] {
    return this.d.select().from(t.boards).where(isNull(t.boards.trash)).orderBy(desc(t.boards.createdAt)).all().map((r) => this.boardMeta(r));
  }

  /** Board @a id, uploaded alone, is project @a project's now. */
  setBoardProject(id: string, project: string) {
    this.d.update(t.boards).set({ project }).where(eq(t.boards.id, id)).run();
  }

  setBoardHasPro(id: string) {
    this.d.update(t.boards).set({ hasPro: true }).where(eq(t.boards.id, id)).run();
  }

  boardCount() {
    return this.count(t.boards, isNull(t.boards.trash));
  }

  // ---- Projects

  private projectMeta(r: Row<typeof t.projects>, files: ProjectFile[]): ProjectMeta {
    return {
      id: r.id,
      repo: r.repoId,
      dirPath: r.dirPath,
      name: r.name,
      ...opt("title", r.title),
      createdAt: r.createdAt,
      ...opt("uploadedBy", r.uploadedBy),
      root: r.root,
      files,
      skipped: r.skipped,
      sheets: r.sheets as SheetInfo[],
      fileVersion: r.fileVersion,
      generatorVersion: r.generatorVersion,
      board: r.board,
    };
  }

  /** A project and its files, with their blobs. */
  addProject(meta: ProjectMeta, files: StoredFile[], trash: string | null = null) {
    this.transaction(() => {
      this.d
        .insert(t.projects)
        .values({
          id: meta.id,
          repoId: meta.repo,
          dirPath: meta.dirPath,
          name: meta.name,
          title: meta.title ?? null,
          createdAt: meta.createdAt,
          uploadedBy: meta.uploadedBy ?? null,
          root: meta.root,
          skipped: meta.skipped,
          sheets: meta.sheets,
          fileVersion: meta.fileVersion,
          generatorVersion: meta.generatorVersion,
          board: meta.board,
          trash,
        })
        .run();
      this.setProjectFiles(meta.id, files);
    });
  }

  /** A project that is not in the trash (with @a trashed, one that is, too). */
  project(id: string, trashed = false): ProjectMeta | undefined {
    const r = this.d.select().from(t.projects).where(trashed ? eq(t.projects.id, id) : and(eq(t.projects.id, id), isNull(t.projects.trash))).get();
    return r && this.projectMeta(r, this.projectFiles(id).map(({ sha256: _, ...f }) => f));
  }

  /** Every project not in the trash, newest first. */
  projects(): ProjectMeta[] {
    const rows = this.d.select().from(t.projects).where(isNull(t.projects.trash)).orderBy(desc(t.projects.createdAt)).all();
    const files = new Map<string, ProjectFile[]>();
    if (rows.length)
      for (const f of this.d
        .select()
        .from(t.projectFiles)
        .where(inArray(
          t.projectFiles.projectId,
          rows.map((r) => r.id),
        ))
        .orderBy(asc(t.projectFiles.projectId), asc(t.projectFiles.ord))
        .all()) {
        const list = files.get(f.projectId) ?? [];
        list.push({ path: f.path, bytes: f.bytes, kind: f.kind as FileKind });
        files.set(f.projectId, list);
      }
    return rows.map((r) => this.projectMeta(r, files.get(r.id) ?? []));
  }

  projectCount() {
    return this.count(t.projects, isNull(t.projects.trash));
  }

  /** The repo of project @a id (in the trash or not), or undefined if there is no such project. */
  projectRepo(id: string): string | undefined {
    return this.d.select({ repo: t.projects.repoId }).from(t.projects).where(eq(t.projects.id, id)).get()?.repo;
  }

  /** The KiCad projects of repo @a repo (in the trash or not), oldest first. */
  repoProjects(repo: string): string[] {
    return this.d.select({ id: t.projects.id }).from(t.projects).where(eq(t.projects.repoId, repo)).orderBy(asc(t.projects.createdAt)).all().map((r) => r.id);
  }

  /** What repo @a repo holds outside the trash (its pages' URLs come from it: app/src/repo-urls.ts): its
   *  KiCad projects, oldest first, and a board uploaded alone. */
  repoContent(repo: string): {
    projects: { id: string; dirPath: string; name: string; title: string | null; board: string | null }[];
    boards: { id: string; name: string; title: string | null }[];
  } {
    const projects = this.d
      .select({ id: t.projects.id, dirPath: t.projects.dirPath, name: t.projects.name, title: t.projects.title, board: t.projects.board })
      .from(t.projects)
      .where(and(eq(t.projects.repoId, repo), isNull(t.projects.trash)))
      .orderBy(asc(t.projects.createdAt))
      .all();
    const boards = this.d
      .select({ id: t.boards.id, name: t.boards.name, title: t.boards.title })
      .from(t.boards)
      .where(and(eq(t.boards.repoId, repo), isNull(t.boards.project), isNull(t.boards.trash)))
      .orderBy(asc(t.boards.createdAt))
      .all();
    return { projects, boards };
  }

  /** A project's files, in its list's order, with their blobs. */
  projectFiles(id: string): StoredFile[] {
    return this.d
      .select()
      .from(t.projectFiles)
      .where(eq(t.projectFiles.projectId, id))
      .orderBy(asc(t.projectFiles.ord))
      .all()
      .map((r) => ({ path: r.path, bytes: r.bytes, kind: r.kind as FileKind, sha256: r.sha256 }));
  }

  /** Replace a project's file list. */
  setProjectFiles(id: string, files: StoredFile[]) {
    this.d.delete(t.projectFiles).where(eq(t.projectFiles.projectId, id)).run();
    if (files.length)
      this.d
        .insert(t.projectFiles)
        .values(files.map((f, ord) => ({ projectId: id, path: f.path, ord, kind: f.kind, bytes: f.bytes, sha256: f.sha256 })))
        .run();
  }

  /** Project @a id has board @a board now. */
  setProjectBoard(id: string, board: string) {
    this.d.update(t.projects).set({ board }).where(eq(t.projects.id, id)).run();
  }

  setSheets(id: string, sheets: SheetInfo[]) {
    this.d.update(t.projects).set({ sheets }).where(eq(t.projects.id, id)).run();
  }

  // ---- Imports (B3a)

  imports(id: string): ImportRecord[] {
    const files = new Map<number, ImportRecord["files"]>();
    for (const f of this.d.select().from(t.importFiles).where(eq(t.importFiles.projectId, id)).orderBy(asc(t.importFiles.n), asc(t.importFiles.idx)).all()) {
      const list = files.get(f.n) ?? [];
      list.push({ path: f.path, kind: f.kind, action: f.action, ...opt("sha256", f.sha256), ...opt("bytes", f.bytes), ...opt("previous", f.previous) });
      files.set(f.n, list);
    }
    return this.d
      .select()
      .from(t.imports)
      .where(eq(t.imports.projectId, id))
      .orderBy(asc(t.imports.n))
      .all()
      .map((r) => ({
        n: r.n,
        at: r.at,
        author: r.author,
        source: r.source,
        base: r.base,
        force: r.force,
        files: files.get(r.n) ?? [],
        versions: r.versions,
        seqsBefore: r.seqsBefore,
      }));
  }

  importCount(id: string) {
    return this.count(t.imports, eq(t.imports.projectId, id));
  }

  addImport(id: string, r: ImportRecord) {
    this.transaction(() => {
      this.d
        .insert(t.imports)
        .values({ projectId: id, n: r.n, at: r.at, author: r.author, source: r.source, base: r.base, force: r.force, versions: r.versions, seqsBefore: r.seqsBefore })
        .run();
      if (r.files.length)
        this.d
          .insert(t.importFiles)
          .values(
            r.files.map((f, idx) => ({
              projectId: id,
              n: r.n,
              idx,
              path: f.path,
              kind: f.kind,
              action: f.action,
              sha256: f.sha256 ?? null,
              bytes: f.bytes ?? null,
              previous: f.previous ?? null,
            })),
          )
          .run();
    });
  }

  // ---- Version names (B1)

  names(doc: string): VersionName[] {
    return this.d
      .select()
      .from(t.versionNames)
      .where(eq(t.versionNames.doc, doc))
      .orderBy(desc(t.versionNames.seq))
      .all()
      .map((r) => ({ seq: r.seq, name: r.name, by: r.by, at: r.at }));
  }

  setName(doc: string, v: VersionName) {
    const row = { doc, seq: v.seq, name: v.name, by: v.by, at: v.at };
    this.d.insert(t.versionNames).values(row).onConflictDoUpdate({ target: [t.versionNames.doc, t.versionNames.seq], set: row }).run();
  }

  removeName(doc: string, seq: number) {
    return this.d.delete(t.versionNames).where(and(eq(t.versionNames.doc, doc), eq(t.versionNames.seq, seq))).run().changes > 0;
  }

  // ---- The git remote (B3b): per repo and branch

  private commitOf(r: Row<typeof t.gitCommits> | Row<typeof t.gitPushPending>): GitCommitRecord {
    return { sha: r.sha, state: { schematic: r.schematic, board: r.board, imports: r.imports }, kind: r.kind as GitCommitRecord["kind"], at: r.at };
  }

  private onBranch(table: typeof t.gitCommits | typeof t.gitPushPending, repo: string, branch: string) {
    return and(eq(table.repoId, repo), eq(table.branch, branch));
  }

  lastCommit(repo: string, branch: string): GitCommitRecord | null {
    const r = this.d.select().from(t.gitCommits).where(this.onBranch(t.gitCommits, repo, branch)).orderBy(desc(t.gitCommits.n)).limit(1).get();
    return r ? this.commitOf(r) : null;
  }

  commits(repo: string, branch: string): GitCommitRecord[] {
    return this.d.select().from(t.gitCommits).where(this.onBranch(t.gitCommits, repo, branch)).orderBy(asc(t.gitCommits.n)).all().map((r) => this.commitOf(r));
  }

  appendCommit(repo: string, branch: string, c: GitCommitRecord) {
    this.d
      .insert(t.gitCommits)
      .values({
        repoId: repo,
        branch,
        n: sql`(SELECT COALESCE(MAX(${t.gitCommits.n}), 0) + 1 FROM ${t.gitCommits} WHERE ${t.gitCommits.repoId} = ${repo} AND ${t.gitCommits.branch} = ${branch})`,
        sha: c.sha,
        schematic: c.state.schematic,
        board: c.state.board,
        imports: c.state.imports,
        kind: c.kind,
        at: c.at,
      })
      .run();
  }

  /** Forget a branch's commits (the repository is gone: they name commits that no longer exist). */
  clearCommits(repo: string, branch: string) {
    this.transaction(() => {
      this.d.delete(t.gitCommits).where(this.onBranch(t.gitCommits, repo, branch)).run();
      this.d.delete(t.gitPushPending).where(this.onBranch(t.gitPushPending, repo, branch)).run();
    });
  }

  pendingPush(repo: string, branch: string): GitCommitRecord | null {
    const r = this.d.select().from(t.gitPushPending).where(this.onBranch(t.gitPushPending, repo, branch)).get();
    return r ? this.commitOf(r) : null;
  }

  setPendingPush(repo: string, branch: string, c: GitCommitRecord | null) {
    if (!c) return void this.d.delete(t.gitPushPending).where(this.onBranch(t.gitPushPending, repo, branch)).run();
    const row = { repoId: repo, branch, sha: c.sha, schematic: c.state.schematic, board: c.state.board, imports: c.state.imports, kind: c.kind, at: c.at };
    this.d.insert(t.gitPushPending).values(row).onConflictDoUpdate({ target: [t.gitPushPending.repoId, t.gitPushPending.branch], set: row }).run();
  }

  // ---- Thumbnails (thumbnails.ts): per project

  thumbnailChoice(project: string): ThumbnailChoiceRow | undefined {
    return this.d.select().from(t.projectThumbnailChoices).where(eq(t.projectThumbnailChoices.projectId, project)).get();
  }

  setThumbnailChoice(row: ThumbnailChoiceRow) {
    this.d.insert(t.projectThumbnailChoices).values(row).onConflictDoUpdate({ target: t.projectThumbnailChoices.projectId, set: row }).run();
  }

  thumbnail(project: string, kind: string): ThumbnailRow | undefined {
    return this.d
      .select()
      .from(t.projectThumbnails)
      .where(and(eq(t.projectThumbnails.projectId, project), eq(t.projectThumbnails.kind, kind)))
      .get();
  }

  thumbnails(project: string): ThumbnailRow[] {
    return this.d.select().from(t.projectThumbnails).where(eq(t.projectThumbnails.projectId, project)).orderBy(asc(t.projectThumbnails.kind)).all();
  }

  setThumbnail(row: ThumbnailRow) {
    this.d
      .insert(t.projectThumbnails)
      .values(row)
      .onConflictDoUpdate({ target: [t.projectThumbnails.projectId, t.projectThumbnails.kind], set: row })
      .run();
  }

  // ---- Mirrors (B3c): per repo

  mirror(repo: string): MirrorRow | undefined {
    return this.d.select().from(t.gitMirrors).where(eq(t.gitMirrors.repoId, repo)).get();
  }

  mirrors(): MirrorRow[] {
    return this.d.select().from(t.gitMirrors).orderBy(asc(t.gitMirrors.repoId)).all();
  }

  /** Set a repo's mirror (a new one: its sync history starts over). */
  setMirror(row: MirrorRow) {
    this.d.insert(t.gitMirrors).values(row).onConflictDoUpdate({ target: t.gitMirrors.repoId, set: row }).run();
  }

  removeMirror(repo: string) {
    return this.d.delete(t.gitMirrors).where(eq(t.gitMirrors.repoId, repo)).run().changes > 0;
  }

  /** A GitHub App mirror's repository (owner/name) was renamed or transferred: keep its sync history. */
  setMirrorRepo(repo: string, fullName: string) {
    this.d.update(t.gitMirrors).set({ repo: fullName }).where(eq(t.gitMirrors.repoId, repo)).run();
  }

  setMirrorSync(repo: string, fields: Partial<Pick<MirrorRow, "lastAttempt" | "lastOk" | "status">>) {
    this.d.update(t.gitMirrors).set(fields).where(eq(t.gitMirrors.repoId, repo)).run();
  }

  // ---- MCAD peers (plans/mcad-sync.md)

  addMcadPeer(row: McadPeerRow) {
    this.d.insert(t.mcadPeers).values(row).run();
  }

  mcadPeer(id: string): McadPeerRow | undefined {
    return this.d.select().from(t.mcadPeers).where(eq(t.mcadPeers.id, id)).get();
  }

  mcadPeers(board: string): McadPeerRow[] {
    return this.d.select().from(t.mcadPeers).where(eq(t.mcadPeers.board, board)).orderBy(asc(t.mcadPeers.createdAt)).all();
  }

  setMcadPeer(id: string, fields: Partial<Pick<McadPeerRow, "name" | "lastSeen" | "syncedSeq" | "autoApply">>) {
    this.d.update(t.mcadPeers).set(fields).where(eq(t.mcadPeers.id, id)).run();
  }

  removeMcadPeer(id: string) {
    return this.d.delete(t.mcadPeers).where(eq(t.mcadPeers.id, id)).run().changes > 0;
  }

  /** A peer's identifiers, by object key. */
  mcadIds(peer: string): Map<string, { external: string; sequence: number }> {
    const rows = this.d.select().from(t.mcadIds).where(eq(t.mcadIds.peer, peer)).all();
    return new Map(rows.map(r => [r.object, { external: r.external, sequence: r.sequence }]));
  }

  /** Set (or, with null, forget) objects' identifiers in one transaction. */
  setMcadIds(peer: string, ids: Map<string, { external: string; sequence: number } | null>) {
    this.transaction(() => {
      for (const [object, v] of ids) {
        if (!v) {
          this.d.delete(t.mcadIds).where(and(eq(t.mcadIds.peer, peer), eq(t.mcadIds.object, object))).run();
          continue;
        }
        const row = { peer, object, ...v };
        this.d.insert(t.mcadIds).values(row).onConflictDoUpdate({ target: [t.mcadIds.peer, t.mcadIds.object], set: v }).run();
      }
    });
  }

  mcadMessages(peer: string): McadMessageRow[] {
    return this.d.select().from(t.mcadMessages).where(eq(t.mcadMessages.peer, peer)).orderBy(asc(t.mcadMessages.n)).all();
  }

  mcadMessage(peer: string, n: number): McadMessageRow | undefined {
    return this.d.select().from(t.mcadMessages).where(and(eq(t.mcadMessages.peer, peer), eq(t.mcadMessages.n, n))).get();
  }

  /** Append a message; its number is the next one. */
  addMcadMessage(row: Omit<McadMessageRow, "n">): number {
    return this.transaction(() => {
      const last = this.d.select({ n: sql<number>`max(${t.mcadMessages.n})` }).from(t.mcadMessages).where(eq(t.mcadMessages.peer, row.peer)).get();
      const n = Number(last?.n ?? 0) + 1; // node:sqlite gives max() as a BigInt
      this.d.insert(t.mcadMessages).values({ ...row, n }).run();
      return n;
    });
  }

  setMcadMessageStatus(peer: string, n: number, status: McadMessageRow["status"]) {
    this.d.update(t.mcadMessages).set({ status }).where(and(eq(t.mcadMessages.peer, peer), eq(t.mcadMessages.n, n))).run();
  }

  // ---- The trash

  addTrash(r: TrashRecord) {
    this.d.insert(t.trash).values(r).run();
  }

  trashRecords(): TrashRecord[] {
    return this.d.select().from(t.trash).orderBy(asc(t.trash.folder)).all();
  }

  trashRecord(folder: string): TrashRecord | undefined {
    return this.d.select().from(t.trash).where(eq(t.trash.folder, folder)).get();
  }

  removeTrash(folder: string) {
    this.d.delete(t.trash).where(eq(t.trash.folder, folder)).run();
  }

  /** Mark a board or project deleted (into trash folder @a folder) or, with null, restored. */
  setTrash(kind: DeletedDoc["kind"], id: string, folder: string | null) {
    const table = kind === "board" ? t.boards : t.projects;
    const r = this.d.update(table).set({ trash: folder }).where(eq(table.id, id)).run();
    if (r.changes !== 1) throw new Error(`no ${kind} ${id} to ${folder ? "delete" : "restore"}`);
  }

  /** The trash folder holding a board or project, if it is deleted. */
  trashOf(kind: DeletedDoc["kind"], id: string): string | null {
    const table = kind === "board" ? t.boards : t.projects;
    return this.d.select({ trash: table.trash }).from(table).where(eq(table.id, id)).get()?.trash ?? null;
  }

  /** Forget a board or project for good (its files are gone), with everything recorded about it. */
  purge(kind: DeletedDoc["kind"], id: string) {
    this.transaction(() => {
      if (kind === "board") {
        this.d.delete(t.boards).where(eq(t.boards.id, id)).run();
        this.d.delete(t.versionNames).where(eq(t.versionNames.doc, id)).run();
      } else {
        this.d.delete(t.projects).where(eq(t.projects.id, id)).run();
        this.d.delete(t.versionNames).where(eq(t.versionNames.doc, `sch:${id}`)).run();
      }
    });
  }
}
