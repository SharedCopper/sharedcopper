// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A project as the git remote sees it (B3b; git.ts GitProjectSource): its state now, its history as
// steps (git-plan.ts), the files of any state as KiCad lays them out (for KiCad 10.0, as the project
// download), and a push imported through B3a (projects.ts importFiles) as one version per document.

import { GitError, type GitProjectSource, type PushInput, type PushOutcome } from "./git.ts";
import { sameState, timeline, uploadCommit, type GitImport, type GitState, type GitStep, type GitVersion } from "./git-plan.ts";
import { ImportError, type ImportResult } from "./import.ts";
import type { JobRunner } from "./jobs.ts";
import { isLeftover, kindOf, type ProjectStore } from "./projects.ts";
import type { DocSession } from "./session.ts";
import type { BoardStore } from "./store.ts";

/** The KiCad version a clone's files are saved for (the project download's default). */
export const GIT_TARGET = "10.0";
const TARGET_NAME = `KiCad ${GIT_TARGET}`;

const utf8 = new TextEncoder();

/** "schematic version 13 by Alice (Moved 2 symbols)" */
const versionLine = (doc: string, v: { seq: number; author: string | null; summary: string }) =>
  `${doc} version ${v.seq} by ${v.author ?? "someone"} (${v.summary})`;

export class ProjectGitSource implements GitProjectSource {
  private readonly projects: ProjectStore;
  private readonly boards: BoardStore;
  private readonly jobs: JobRunner;
  /** The last export of each document of each project, for consecutive commits of the same seq. */
  private readonly exported = new Map<string, { seq: number; files: Map<string, Uint8Array> }>();

  constructor(opts: { projects: ProjectStore; boards: BoardStore; jobs: JobRunner }) {
    this.projects = opts.projects;
    this.boards = opts.boards;
    this.jobs = opts.jobs;
  }

  has(id: string) {
    return this.projects.has(id);
  }

  dir(id: string) {
    return this.projects.dirOf(id);
  }

  private docs(id: string) {
    const meta = this.projects.meta(id);
    const sch = this.projects.schSession(id);
    if (!sch) throw new Error(`project ${id} has no schematic`);
    const board = meta.board ? this.boards.session(meta.board) : null;
    if (meta.board && !board) throw new Error(`project ${id}: its board ${meta.board} is missing`);
    return { meta, sch, board };
  }

  state(id: string): GitState {
    const { sch, board } = this.docs(id);
    return { schematic: sch.seq, board: board?.seq ?? null, imports: this.projects.imports(id).length };
  }

  initial(id: string) {
    const { meta, sch, board } = this.docs(id);
    const state: GitState = { schematic: 0, board: board ? 0 : null, imports: 0 };
    const name = sch.names().find((n) => n.seq === 0)?.name ?? board?.names().find((n) => n.seq === 0)?.name;
    return { state, plan: uploadCommit({ state, at: meta.createdAt, by: meta.uploadedBy, title: meta.title || meta.name, name }) };
  }

  steps(id: string, from: GitState, to: GitState): GitStep[] {
    const { sch, board } = this.docs(id);
    const versions = (s: DocSession | null, doc: GitVersion["doc"], a: number | null, b: number | null): GitVersion[] =>
      s && a !== null && b !== null
        ? s.versions(a, b).map((v) => ({ doc, seq: v.seq, at: v.at, author: v.author, summary: v.summary, ...(v.name ? { name: v.name } : {}) }))
        : [];
    const imports: GitImport[] = this.projects
      .imports(id)
      .filter((r) => r.n > from.imports && r.n <= to.imports)
      .map((r) => ({ n: r.n, at: r.at, author: r.author, source: r.source, versions: r.versions, seqsBefore: r.seqsBefore, files: r.files.map((f) => ({ path: f.path, action: f.action })) }));
    return timeline(from, versions(sch, "schematic", from.schematic, to.schematic), versions(board, "board", from.board, to.board), imports);
  }

  /** Each document's files at a seq, saved for KiCad 10.0 (the last one kept). */
  private async exportDoc(id: string, doc: "schematic" | "board", s: DocSession, seq: number): Promise<Map<string, Uint8Array>> {
    const key = `${id}:${doc}`;
    const hit = this.exported.get(key);
    if (hit?.seq === seq) return hit.files;
    const files = new Map<string, Uint8Array>();
    if (doc === "schematic") {
      const r = s.exportSchematicAt(seq, GIT_TARGET);
      if (!r.ok) {
        const lost = r.entries.map((e) => `${e.feature}${e.count > 1 ? ` (${e.count})` : ""}`).join(", ");
        throw new GitError(`schematic version ${seq} can't be saved for ${TARGET_NAME}${lost ? ` without losing ${lost}` : `: ${r.error ?? "the export failed"}`}. Download it with force from the project page instead.`);
      }
      for (const [path, text] of Object.entries(r.files)) files.set(path, utf8.encode(text));
    } else {
      const saved = s.save(seq);
      const r = await this.jobs.exportOlder({ pcb: saved.data, pro: s.projectFileAt(seq), stem: s.name, target: GIT_TARGET, force: false });
      if (!r.report.ok || !r.data)
        throw new GitError(`PCB version ${seq} can't be saved for ${TARGET_NAME}: ${r.report.error ?? "the export refused it"}. Download it with force from the project page instead.`);
      files.set(`${this.projects.meta(id).name}.kicad_pcb`, r.data);
    }
    this.exported.set(key, { seq, files });
    return files;
  }

  async tree(id: string, state: GitState) {
    const { sch, board } = this.docs(id);
    const tree = new Map(this.projects.filesAt(id, state.imports));
    for (const [p, d] of await this.exportDoc(id, "schematic", sch, state.schematic)) tree.set(p, d);
    if (board && state.board !== null) for (const [p, d] of await this.exportDoc(id, "board", board, state.board)) tree.set(p, d);
    return tree;
  }

  /** Everything after @a state, one line per version (for "pull first"). */
  private newer(id: string, state: GitState) {
    const { sch, board } = this.docs(id);
    const lines = sch.versions(state.schematic, sch.seq).map((v) => versionLine("schematic", v));
    if (board && state.board !== null) lines.push(...board.versions(state.board, board.seq).map((v) => versionLine("PCB", v)));
    const imports = this.projects.imports(id).filter((r) => r.n > state.imports && !r.versions.schematic && !r.versions.board);
    lines.push(...imports.map((r) => `files updated by ${r.author}${r.source ? ` (${r.source})` : ""}`));
    return lines;
  }

  importPush(id: string, push: PushInput): PushOutcome {
    const { meta } = this.docs(id);
    const reject = (...lines: string[]): PushOutcome => ({ ok: false, lines });
    const sha = push.sha.slice(0, 12);

    // The push must start from the live state: anything newer is the pusher's to pull first
    const live = this.state(id);
    if (!sameState(live, push.base)) {
      const lines = this.newer(id, push.base);
      return reject(
        "SharedCopper has changes you don't have yet:",
        ...lines.slice(0, 5).map((l) => `  ${l}`),
        ...(lines.length > 5 ? [`  ...and ${lines.length - 5} more`] : []),
        "Pull them (git pull), then push again.",
      );
    }

    // Every changed path must be a file of the project that B3a keeps at that path
    const problems: string[] = [];
    const removedFiles: string[] = [];
    for (const path of [...push.changed.keys(), ...push.removed]) {
      const kind = kindOf(path);
      const removed = !push.changed.has(path);
      if (!kind || isLeftover(path)) problems.push(`${path}: not part of the KiCad project. SharedCopper keeps only the project file, its schematic sheets, PCB, libraries, library tables, and settings.`);
      else if (kind === "project" && path !== `${meta.name}.kicad_pro`) problems.push(`${path}: this project's file is ${meta.name}.kicad_pro.`);
      else if (kind === "board" && (path !== `${meta.name}.kicad_pcb` || !meta.board))
        problems.push(meta.board ? `${path}: this project's PCB is ${meta.name}.kicad_pcb.` : `${path}: this project has no PCB, and a push can't add one yet.`);
      else if (removed && (kind === "project" || kind === "board")) problems.push(`${path}: the project needs this file. It can't be deleted.`);
      else if (removed && kind !== "schematic") removedFiles.push(path);
    }
    if (problems.length) return reject("SharedCopper can't take this push:", ...problems.map((p) => `  ${p}`), "Change the commit, then push again.");

    // The project's files after the import must be exactly the pushed tree's
    const pushed = new Set(push.paths);
    const check = (result: ImportResult | null) => {
      const expected = new Set(push.oldPaths);
      if (result?.sheets) {
        for (const p of [...expected]) if (kindOf(p) === "schematic") expected.delete(p);
        for (const p of result.sheets) expected.add(p);
      }
      for (const f of result?.files ?? []) {
        if (f.action === "added") expected.add(f.path);
        else if (f.action === "removed") expected.delete(f.path);
      }
      const lines: string[] = [];
      for (const p of [...pushed].filter((p) => !expected.has(p)).sort())
        lines.push(kindOf(p) === "schematic" ? `${p}: no sheet of the schematic uses this file. Add a sheet that uses it, or leave it out.` : `${p}: SharedCopper can't keep this file at this path.`);
      for (const p of [...expected].filter((p) => !pushed.has(p)).sort())
        lines.push(kindOf(p) === "schematic" ? `${p}: deleted, but a sheet of the schematic still uses it. Delete that sheet too.` : `${p}: deleted, but the project still has it.`);
      if (lines.length) throw new ImportError(422, ["SharedCopper can't take this push:", ...lines.map((l) => `  ${l}`), ...(result?.warnings.length ? ["SharedCopper said:", ...result.warnings.map((w) => `  ${w}`)] : []), "Change the commit, then push again."].join("\n"));
    };

    const nothing = !push.changed.size && !removedFiles.length;
    if (nothing) {
      // A commit that changes no file (or only deletes sheets, which needs a sheet edit as well)
      try {
        check(null);
      } catch (e) {
        return reject(...(e as ImportError).message.split("\n"));
      }
      return { ok: true, state: live, lines: [`SharedCopper: ${sha} changes no file; nothing to import.`] };
    }

    let result: ImportResult;
    try {
      result = this.projects.importFiles(id, {
        files: push.changed,
        remove: removedFiles,
        base: { schematic: push.base.schematic, ...(push.base.board !== null ? { board: push.base.board } : {}) },
        source: `git push ${sha}`,
        author: push.author,
        accept: check,
      });
    } catch (e) {
      if (!(e instanceof ImportError)) throw e;
      if (e.status === 409) return reject("SharedCopper has changes you don't have yet.", "Pull them (git pull), then push again.");
      const lines = e.message.split("\n");
      return reject(...(lines[0].startsWith("SharedCopper") ? lines : [`SharedCopper can't import this push as edits: ${e.message}`, "Change the commit, then push again."]));
    }
    const made = [
      ...(result.versions.schematic !== undefined ? [`schematic version ${result.versions.schematic}`] : []),
      ...(result.versions.board !== undefined ? [`PCB version ${result.versions.board}`] : []),
    ];
    const files = result.files.filter((f) => f.action !== "unchanged").length;
    if (files) made.push(`${files} library or settings file${files === 1 ? "" : "s"} updated`);
    return {
      ok: true,
      state: this.state(id),
      lines: [`SharedCopper: imported ${sha}: ${made.join(", ")}.`, ...result.warnings.map((w) => `  note: ${w}`)],
    };
  }
}
