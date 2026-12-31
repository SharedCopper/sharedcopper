// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A KiCad jobset (.kicad_jobset): a list of jobs (Gerbers, a BOM, DRC, ...) with their settings, and the destinations that
// get what they make. Reading and changing the file, and running it: each job once, by the server (server/src/
// jobsets.ts), then each destination's files from the jobs it wants, as KiCad's JOBS_RUNNER puts them together.

import { expandPath, type PathVariables } from "./paths.ts";

/** One job, as the file has it. */
export interface Job {
  id: string;
  type: string;
  /** What the person calls it ("": what KiCad calls its type). */
  description: string;
  settings: Record<string, unknown>;
}

/** Where a run's files go: on a desktop a folder or a zip, here a download either way. */
export interface Destination {
  id: string;
  type: string;
  description: string;
  /** The jobs that it gets the files of (none: every job). */
  only: string[];
  settings: Record<string, unknown>;
}

/** A jobset, with whatever else its file says. */
export interface Jobset {
  jobs: Job[];
  outputs: Destination[];
  [key: string]: unknown;
}

/** The versions of the documents that a run's jobs see. */
export interface JobsetAt {
  schematic: number;
  /** null: the project has no board. */
  board: number | null;
}

export interface JobLine {
  severity: string;
  text: string;
}

/** What the server answers for one job (POST /api/projects/<id>/job). */
export interface JobsetReply {
  ok: boolean;
  /** kicad-cli's: 5 is a check that failed for what it found, which has files all the same. */
  exitCode: number;
  /** Each file by its path among the outputs, its bytes as base64. */
  files: { name: string; data: string }[];
  report: JobLine[];
  error?: string;
  /** A rendering's 3D models, and whether it has them. */
  models?: { reference: string; model: string; loaded: boolean; reason?: string }[];
  at: JobsetAt;
}

export const JOBSET_EXT = ".kicad_jobset";
/** kicad-cli's exit code of a check that found something and was told to fail then. */
const VIOLATIONS = 5;

/** What the types are called in KiCad (its sources' REGISTER_JOB). */
const TYPES: Record<string, string> = {
  pcb_drc: "PCB: Perform DRC",
  pcb_export_3d: "PCB: Export 3D Model",
  pcb_export_bom: "PCB: Generate Bill of Materials",
  pcb_export_drill: "PCB: Export Drill Data",
  pcb_export_dxf: "PCB: Export DXF",
  pcb_export_gencad: "PCB: Export GenCAD",
  pcb_export_gerbers: "PCB: Export Gerbers",
  pcb_export_hyperlynx: "PCB: Export Hyperlynx",
  pcb_export_idf: "PCB: Export IDFv3",
  pcb_export_ipc2581: "PCB: Export IPC-2581",
  pcb_export_ipcd356: "PCB: Export IPC-D-356",
  pcb_export_odb: "PCB: Export ODB++",
  pcb_export_pdf: "PCB: Export PDF",
  pcb_export_png: "PCB: Export PNG",
  pcb_export_pos: "PCB: Export Position Data",
  pcb_export_ps: "PCB: Export Postscript",
  pcb_export_specctra_dsn: "PCB: Export Specctra DSN",
  pcb_export_stackup: "PCB: Export Stackup Table",
  pcb_export_stats: "PCB: Export Board Statistics",
  pcb_export_svg: "PCB: Export SVG",
  pcb_render: "PCB: Render",
  sch_erc: "Schematic: Perform ERC",
  sch_export_bom: "Schematic: Generate Bill of Materials",
  sch_export_netlist: "Schematic: Export Netlist",
  sch_export_plot_dxf: "Schematic: Export DXF",
  sch_export_plot_pdf: "Schematic: Export PDF",
  sch_export_plot_png: "Schematic: Export PNG",
  sch_export_plot_ps: "Schematic: Export Postscript",
  sch_export_plot_svg: "Schematic: Export SVG",
  special_archive: "Special: Archive Project",
  special_copyfiles: "Special: Copy Files",
  special_execute: "Special: Execute Command",
};

export const jobTypeName = (type: string) => TYPES[type] ?? type;
export const jobTitle = (job: Job) => job.description || jobTypeName(job.type);

// ---- The file

/** A jobset file. Throws for one that isn't. */
export function parseJobset(text: string): Jobset {
  const set = JSON.parse(text) as Jobset | null;
  if (!set || typeof set !== "object" || Array.isArray(set)) throw new Error("not a jobset");
  // (As KiCad reads it: what may be left out, and destinations of KiCad 9's development versions, which had no id)
  const { jobs = [], outputs = [] } = set;
  return {
    ...set,
    jobs: jobs.map((j) => ({ ...j, description: j.description ?? "", settings: j.settings ?? {} })),
    outputs: outputs.map((o) => ({ ...o, id: o.id ?? crypto.randomUUID(), only: o.only ?? [], description: o.description ?? "", settings: o.settings ?? {} })),
  };
}

/** The file of @a set, its keys in order as KiCad writes them. */
export function writeJobset(set: Jobset): string {
  const sorted = (_: string, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v;
  return `${JSON.stringify(set, sorted, 2)}\n`;
}

/** A jobset with no jobs, whose one destination is a zip named for the project. */
export const newJobset = (): Jobset => ({ jobs: [], outputs: [newDestination()], meta: { version: 1 } });

export const newDestination = (): Destination => ({
  id: crypto.randomUUID(),
  type: "archive",
  description: "",
  only: [],
  settings: { format: "zip", output_path: "${PROJECTNAME}.zip" },
});

/** @a set without job @a id. (A destination that wanted only this one keeps its id, and so has no jobs, as in KiCad:
 *  with none there it would want them all.) */
export const withoutJob = (set: Jobset, id: string): Jobset => ({
  ...set,
  jobs: set.jobs.filter((j) => j.id !== id),
  outputs: set.outputs.map((o) => {
    const only = o.only.filter((x) => x !== id);
    return only.length ? { ...o, only } : o;
  }),
});

/** @a set with job @a id @a by places further down (up: less than 0). */
export function withMovedJob(set: Jobset, id: string, by: number): Jobset {
  const jobs = [...set.jobs];
  const from = jobs.findIndex((j) => j.id === id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= jobs.length) return set;
  jobs.splice(to, 0, ...jobs.splice(from, 1));
  return { ...set, jobs };
}

/** The jobs that destination @a d gets the files of, in its order. */
export const jobsFor = (set: Jobset, d: Destination): Job[] => (d.only.length ? d.only.flatMap((id) => set.jobs.find((j) => j.id === id) ?? []) : set.jobs);

// ---- Running it

export interface JobRun {
  /** "left out": it can't run here (Execute Command), and nothing waits for it. "stopped": the run ended first. */
  state: "waiting" | "running" | "done" | "failed" | "left out" | "stopped";
  /** A check found something and was told to fail then: it failed, and its files are given all the same. */
  violations?: boolean;
  error?: string;
  report: JobLine[];
  files: { name: string; data: Uint8Array<ArrayBuffer> }[];
}

const NOT_HERE: Record<string, string> = { special_execute: "This job runs a command on your computer, so it's skipped here." };

function bytes(base64: string) {
  const text = atob(base64);
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

/** Run the jobs that @a destinations want, one after another and each once, all on the same versions of the project.
 *  @a runs says how each goes (@a changed: something in it did). */
export async function runJobset(
  set: Jobset,
  destinations: Destination[],
  runs: Map<string, JobRun>,
  send: (job: Job, at?: JobsetAt) => Promise<JobsetReply>,
  changed: () => void,
  signal: AbortSignal,
) {
  const wanted = new Set(destinations.flatMap((d) => jobsFor(set, d)));
  const jobs = set.jobs.filter((j) => wanted.has(j));
  runs.clear();
  for (const { id, type } of jobs) runs.set(id, { state: type in NOT_HERE ? "left out" : "waiting", error: NOT_HERE[type], report: [], files: [] });
  changed();
  let at: JobsetAt | undefined;
  for (const job of jobs) {
    const run = runs.get(job.id)!;
    if (run.state === "left out") continue;
    if (signal.aborted) run.state = "stopped";
    else {
      run.state = "running";
      changed();
      try {
        const r = await send(job, at);
        at ??= r.at;
        run.report = r.report;
        run.files = r.files.map((f) => ({ name: f.name, data: bytes(f.data) }));
        for (const m of r.models ?? []) if (!m.loaded) run.report.push({ severity: "warning", text: `${m.reference}: no 3D model ${m.model} (${m.reason ?? "not found"})` });
        run.violations = !r.ok && r.exitCode === VIOLATIONS;
        run.state = r.ok ? "done" : "failed";
        const errors = r.report.filter((l) => l.severity === "error").map((l) => l.text.trim());
        if (!r.ok && !run.violations) run.error = r.error || errors.join(" ") || "The job failed.";
      } catch (e) {
        run.state = signal.aborted ? "stopped" : "failed";
        if (!signal.aborted) run.error = (e as Error).message;
      }
    }
    changed();
  }
}

/** What destination @a d gets from its jobs' @a runs: files by their path, or why there are none. */
export function destinationFiles(set: Jobset, d: Destination, runs: ReadonlyMap<string, JobRun>): { files: Map<string, Uint8Array<ArrayBuffer>>; error?: string } {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const none = (error: string) => ({ files: new Map<string, Uint8Array<ArrayBuffer>>(), error });
  for (const job of jobsFor(set, d)) {
    const run = runs.get(job.id);
    if (!run || run.state === "waiting" || run.state === "running" || run.state === "stopped") return none("Not all of its jobs ran.");
    if (run.state === "failed" && !run.violations) return none(`${jobTitle(job)} failed.`);
    for (const { name, data } of run.files) {
      if (files.has(name) && job.type === "special_copyfiles" && job.settings.overwrite === false) return none(`${jobTitle(job)}: another job already made ${name}.`);
      files.set(name, data);
    }
  }
  return files.size ? { files } : none("none of its jobs made any.");
}

/** What destination @a d is called: without a name of its own, what its download is. */
export const destinationTitle = (d: Destination, vars: PathVariables) => d.description || `${downloadName(d, vars)}${d.type === "archive" ? ".zip" : ""}`;

/** The name of destination @a d's download: its own in the file (the last part of its path), without ".zip". */
export function downloadName(d: Destination, vars: PathVariables): string {
  const path = expandPath(String(d.settings.output_path ?? ""), vars);
  const last = path.split("/").filter((p) => p && p !== "." && p !== "..").pop() ?? "";
  const name = d.type === "archive" ? last.replace(/\.zip$/i, "") : last;
  return (name || d.description || vars.project).replace(/[\\/:*?"<>|]/g, "_");
}
