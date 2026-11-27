// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A data directory from before hosting phase 1, taken into the metadata database (db.ts) once, at
// the first start of a server that has one: each board's and project's meta.json, a project's files
// (files/<path>, into its blobs: projects/<id>/blobs/<sha256>), imports.jsonl, names.json of every
// document, the git remote's commits.jsonl and push-pending.json, and the trash's deleted.json files
// (with the boards and projects in each trash folder, recorded as deleted). Nothing is changed or
// removed: the old files stay where they are (a later cleanup removes them), but are not read again.
//
// Lossless or nothing: every record is read back from the database and compared with what the files
// held, field by field, inside the same transaction; a difference (a field the database has no
// column for, say) stops the server at start-up with what differs, and nothing is written but blobs
// (content-addressed copies of files/, harmless). A line that does not parse is an error too, except
// a torn last line of commits.jsonl (a crash while appending, which the bridge always ignored).

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { VersionName } from "../../app/src/collab/protocol.ts";
import { putAddressed, type BlobStore } from "./blobs.ts";
import type { MetaDb, StoredFile, TrashRecord } from "./db.ts";
import type { GitCommitRecord } from "./git.ts";
import type { ImportRecord } from "./import.ts";
import type { ProjectMeta } from "./projects.ts";
import type { BoardMeta } from "./store.ts";
import type { DeletedItem } from "./trash.ts";

/** The server state key that says the data dir's files were taken in (and what was). */
export const LEGACY_KEY = "legacy-import";

const ID_RE = /^[a-z0-9]{6,32}$/;

/** JSON with its object keys sorted, for comparing records. */
const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));

const readJson = <T>(path: string): T => {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch (e) {
    throw new Error(`${path}: ${(e as Error).message}`);
  }
};

/** The lines of a .jsonl file, parsed; @a tornTail: a last line that does not parse is skipped. */
function readJsonl<T>(path: string, log: (msg: string) => void, tornTail = false): T[] {
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, "utf8").split("\n");
  const out: T[] = [];
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch (e) {
      const last = lines.slice(i + 1).every((l) => !l.trim());
      if (tornTail && last) {
        log(`${path}: its last line is torn (a crash while appending): not a record`);
        continue;
      }
      throw new Error(`${path}, line ${i + 1}: ${(e as Error).message}`);
    }
  }
  return out;
}

const dirs = (path: string) => (existsSync(path) ? readdirSync(path).filter((n) => ID_RE.test(n) && statSync(join(path, n)).isDirectory()) : []);

/** What one location (the data dir, or a trash folder mirroring it) holds. */
interface Found {
  /** The trash folder (null: the data dir itself). */
  trash: string | null;
  /** The location, relative to the data dir ("" or "trash/<folder>"). */
  rel: string;
}

/** What the import did. */
export interface LegacyImport {
  at: string;
  boards: number;
  projects: number;
  files: number;
  imports: number;
  names: number;
  commits: number;
  trash: number;
  ms: number;
}

/**
 * Take a data dir's metadata files into @a db, once (a no-op when the database says it was done, or
 * for a new data dir). Blobs for the projects' files go to @a blobs (rooted at the data dir).
 */
export async function importLegacy(dataDir: string, db: MetaDb, blobs: BlobStore, log: (msg: string) => void): Promise<LegacyImport | null> {
  if (db.state(LEGACY_KEY)) return null;
  const t0 = performance.now();

  // ---- Read everything (and store the projects' files as blobs) first
  const places: Found[] = [{ trash: null, rel: "" }];
  const trashRecords: TrashRecord[] = [];
  const trashDir = join(dataDir, "trash");
  if (existsSync(trashDir))
    for (const folder of readdirSync(trashDir).sort()) {
      const file = join(trashDir, folder, "deleted.json");
      if (!existsSync(file)) continue;
      const r = readJson<{ at: string; deleted: DeletedItem[] }>(file);
      trashRecords.push({ folder, at: r.at, deleted: r.deleted, dirs: r.deleted.map((d) => `${d.kind === "board" ? "boards" : "projects"}/${d.id}`) });
      places.push({ trash: folder, rel: `trash/${folder}` });
    }

  const boards: { meta: BoardMeta; trash: string | null }[] = [];
  const projects: { meta: ProjectMeta; files: StoredFile[]; trash: string | null }[] = [];
  const names = new Map<string, VersionName[]>();
  const importsOf = new Map<string, ImportRecord[]>();
  const commitsOf = new Map<string, GitCommitRecord[]>();
  const pendingOf = new Map<string, GitCommitRecord>();
  const seen = new Set<string>();
  const readNames = (doc: string, path: string) => {
    if (existsSync(path)) names.set(doc, readJson<{ names?: VersionName[] }>(path).names ?? []);
  };

  for (const place of places) {
    const root = join(dataDir, place.rel);
    for (const id of dirs(join(root, "boards"))) {
      const d = join(root, "boards", id);
      if (!existsSync(join(d, "meta.json")) || seen.has(`board:${id}`)) continue;
      seen.add(`board:${id}`);
      boards.push({ meta: readJson<BoardMeta>(join(d, "meta.json")), trash: place.trash });
      readNames(id, join(d, "names.json"));
    }
    for (const id of dirs(join(root, "projects"))) {
      const d = join(root, "projects", id);
      if (!existsSync(join(d, "meta.json")) || seen.has(`project:${id}`)) continue;
      seen.add(`project:${id}`);
      const meta = readJson<ProjectMeta>(join(d, "meta.json"));
      const files: StoredFile[] = [];
      for (const f of meta.files) {
        const path = join(d, "files", ...f.path.split("/"));
        if (!existsSync(path)) throw new Error(`project ${id}: ${f.path} is in its meta.json but not in ${join(d, "files")}`);
        const blobDir = `${place.rel ? `${place.rel}/` : ""}projects/${id}/blobs`;
        files.push({ ...f, sha256: await putAddressed(blobs, blobDir, readFileSync(path)) });
      }
      projects.push({ meta, files, trash: place.trash });
      readNames(`sch:${id}`, join(d, "sch", "names.json"));
      importsOf.set(id, readJsonl<ImportRecord>(join(d, "imports.jsonl"), log));
      commitsOf.set(id, readJsonl<GitCommitRecord>(join(d, "git", "commits.jsonl"), log, true));
      if (existsSync(join(d, "git", "push-pending.json"))) pendingOf.set(id, readJson<GitCommitRecord>(join(d, "git", "push-pending.json")));
    }
  }

  // ---- Then into the database, in one transaction, each record read back and compared
  const differs: string[] = [];
  const same = (what: string, a: unknown, b: unknown) => {
    if (canon(a) !== canon(b)) differs.push(`${what}:\n  file:     ${canon(a).slice(0, 600)}\n  database: ${canon(b).slice(0, 600)}`);
  };
  const result: LegacyImport = { at: new Date().toISOString(), boards: boards.length, projects: projects.length, files: 0, imports: 0, names: 0, commits: 0, trash: trashRecords.length, ms: 0 };
  db.transaction(() => {
    for (const b of boards) {
      db.addBoard(b.meta, b.trash);
      same(`board ${b.meta.id} (meta.json)`, b.meta, db.board(b.meta.id, true));
    }
    for (const p of projects) {
      db.addProject(p.meta, p.files, p.trash);
      same(`project ${p.meta.id} (meta.json)`, p.meta, db.project(p.meta.id, true));
      same(`project ${p.meta.id}'s files' blobs`, p.files, db.projectFiles(p.meta.id));
      result.files += p.files.length;
      const imports = importsOf.get(p.meta.id) ?? [];
      for (const r of imports) db.addImport(p.meta.id, r);
      same(`project ${p.meta.id} (imports.jsonl)`, imports, db.imports(p.meta.id));
      result.imports += imports.length;
      const commits = commitsOf.get(p.meta.id) ?? [];
      for (const c of commits) db.appendCommit(p.meta.id, c);
      same(`project ${p.meta.id} (git/commits.jsonl)`, commits, db.commits(p.meta.id));
      result.commits += commits.length;
      const pending = pendingOf.get(p.meta.id);
      if (pending) {
        db.setPendingPush(p.meta.id, pending);
        same(`project ${p.meta.id} (git/push-pending.json)`, pending, db.pendingPush(p.meta.id));
      }
    }
    for (const [doc, list] of names) {
      for (const v of list) db.setName(doc, v);
      same(`${doc} (names.json)`, [...list].sort((a, b) => b.seq - a.seq), db.names(doc));
      result.names += list.length;
    }
    for (const r of trashRecords) {
      db.addTrash(r);
      same(`trash/${r.folder} (deleted.json)`, r, db.trashRecord(r.folder));
    }
    if (differs.length) throw new Error(`the data dir's metadata files do not fit the database (nothing was taken in; the server stops):\n${differs.join("\n")}`);
    result.ms = Math.round(performance.now() - t0);
    db.setState(LEGACY_KEY, result);
  });
  log(
    `data dir: took in the metadata files (kept, no longer read): ${result.boards} board(s), ${result.projects} project(s) ` +
      `(${result.files} files), ${result.imports} import(s), ${result.names} version name(s), ${result.commits} git commit(s), ` +
      `${result.trash} trash folder(s), in ${result.ms} ms`,
  );
  return result;
}
