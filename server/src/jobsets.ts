// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The jobs of a project's jobsets (.kicad_jobset; plans/jobsets.md): one at a time, on the project as it was at one
// version, which the page asks for and puts together (app/src/jobsets/). The board's and the schematic's run in KiCad's
// core on the documents' job worker, Copy Files and Archive Project here (jobset-files.ts).

import { zipSync } from "fflate";
import type { JobsetAt, JobsetReply } from "../../app/src/jobsets/jobset.ts";
import { GitError } from "./git.ts";
import type { ProjectGitSource } from "./git-source.ts";
import { expandPath, textVariables, type PathVariables } from "../../app/src/jobsets/paths.ts";
import { filesToArchive, planCopy } from "./jobset-files.ts";
import { JOBSET_3D, type JobsetEntry } from "./jobs.ts";
import type { BoardRenderer } from "./models.ts";
import { SCH_DOC_PREFIX, type ProjectMeta, type ProjectStore } from "./projects.ts";
import type { DocHost } from "./doc-host.ts";
import type { DocSession } from "./session.ts";

/** Files of a project's repository beside KiCad's: their paths, and one's contents. */
export interface RepositoryFiles {
  list(project: string): Promise<string[]>;
  read(project: string, path: string): Promise<Uint8Array | null>;
}

const failed = (error: string) => ({ ok: false, exitCode: 1, files: [], report: [], error });

/** A name for a file that a job writes, as the settings have it ("" or none: @a fallback), or null when it isn't one. */
function outputName(settings: Record<string, unknown>, vars: PathVariables, fallback: string) {
  const name = expandPath(String(settings.output_filename || fallback), vars);
  return name.startsWith("/") || name.split("/").includes("..") ? null : name;
}

export class JobsetJobs {
  private readonly projects: ProjectStore;
  private readonly host: DocHost;
  private readonly source: ProjectGitSource;
  private readonly renderer: BoardRenderer | null;
  private readonly others: RepositoryFiles;

  constructor(opts: { projects: ProjectStore; host: DocHost; source: ProjectGitSource; renderer: BoardRenderer | null; others: RepositoryFiles }) {
    this.projects = opts.projects;
    this.host = opts.host;
    this.source = opts.source;
    this.renderer = opts.renderer;
    this.others = opts.others;
  }

  /** Run @a job on project @a meta as it is, or as it was at @a at (what an earlier job of the same run was given). */
  async run(meta: ProjectMeta, job: JobsetEntry, at?: JobsetAt): Promise<JobsetReply> {
    const { board: boardId } = meta;
    let when = at;
    if (!when) {
      // (The zones that the last edits left to fill come first, so every job sees them filled)
      if (boardId) await this.on(boardId, (doc) => doc.filled());
      const { schematic, board } = await this.source.state(meta.id);
      when = { schematic, board };
    }
    const { schematic, board } = when;
    const reply = (r: Omit<JobsetReply, "at">): JobsetReply => ({ ...r, at: when });

    if (job.type.startsWith("special_")) return reply(await this.special(meta, job, when));
    if (job.type.startsWith("sch_")) {
      const { newScenes: _, ...r } = await this.on(SCH_DOC_PREFIX + meta.id, (doc) => doc.jobsetJob(job, schematic));
      return reply(r);
    }
    if (!boardId || board === null) return reply(failed("This project has no board."));
    const files = job.type === "pcb_drc" ? await this.on(SCH_DOC_PREFIX + meta.id, async (doc) => doc.schematicAt(schematic)) : null;
    const { renderer } = this;
    if (JOBSET_3D.has(job.type) && !renderer) return reply(failed("3D exports aren't set up on this server."));
    const repoFile = async (path: string) => (await this.projects.file(meta.id, path)) ?? this.others.read(meta.id, path);
    const { newScenes, ...r } = await this.on(boardId, (doc) =>
      doc.jobsetJob(job, board, { schematic: files, models: JOBSET_3D.has(job.type) ? (b) => renderer!.forJob(b, repoFile, job.type === "pcb_render") : undefined }),
    );
    if (newScenes) renderer?.keepScenes(newScenes);
    return reply(r);
  }

  private async on<T>(id: string, f: (doc: DocSession) => Promise<T>): Promise<T> {
    const lease = await this.host.acquire(id);
    if (!lease) throw Object.assign(new Error("no such project"), { status: 404 });
    try {
      return await f(lease.doc);
    } finally {
      lease.release();
    }
  }

  /** A job on the project's files, which are the download's: KiCad's own saved for the KiCad of now. */
  private async special(meta: ProjectMeta, job: JobsetEntry, at: JobsetAt): Promise<Omit<JobsetReply, "at">> {
    if (job.type !== "special_copyfiles" && job.type !== "special_archive") return failed("This job runs a command on your computer, so it doesn't run here.");
    let own: Map<string, Uint8Array>;
    try {
      own = await this.source.tree(meta.id, { ...at, imports: this.projects.importCount(meta.id) });
    } catch (e) {
      if (e instanceof GitError) return failed(e.message);
      throw e;
    }
    const paths = [...new Set([...own.keys(), ...(await this.others.list(meta.id))])].sort();
    const read = async (path: string) => own.get(path) ?? (await this.others.read(meta.id, path));
    const vars = { project: meta.name, text: textVariables(own.get(`${meta.name}.kicad_pro`)) };
    const files: JobsetReply["files"] = [];
    const add = (name: string, data: Uint8Array) => files.push({ name, data: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64") });

    if (job.type === "special_archive") {
      const name = outputName(job.settings, vars, "${PROJECTNAME}.zip");
      if (name === null) return failed("Its file must stay inside the download: no leading / and no ..");
      const zip: Record<string, Uint8Array> = {};
      for (const path of filesToArchive(paths, job.settings.include_extra_files !== false)) {
        const data = await read(path);
        if (data) zip[path] = data;
      }
      add(name, zipSync(zip, { level: 6 }));
    } else {
      const plan = planCopy(paths, job.settings, vars);
      if (plan.error) return failed(plan.error);
      for (const { name, from } of plan.copies) {
        const data = await read(from);
        if (data) add(name, data);
      }
    }
    return { ok: true, exitCode: 0, files, report: [] };
  }
}
