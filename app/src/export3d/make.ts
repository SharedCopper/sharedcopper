// SPDX-License-Identifier: AGPL-3.0-or-later
// A board as a 3D file, made by KiCad's STEP exporter in the core with OpenCASCADE (kicad-web-core-mcad, whose exports
// are kicad-cli's: core-harness/src/pcb_exports_3d.cpp). The models its parts name are fetched first and put where the
// exporter looks for them; the ones embedded in the board it reads itself.

import { extension, isVrml, withExtension, type FetchedModel } from "../view3d/model-file";
import { modelSource, type ModelPlace } from "../view3d/model-source";
import { zipFiles } from "../zip";
import { isMesh, isWhole, originText, type Command3D } from "./options";

/** The part of the core used here. */
export interface Core3D {
  FS: { mkdirTree(path: string): void; writeFile(path: string, data: string | Uint8Array): void };
  setEnv(name: string, value: string): void;
  init(json: string): void;
  loadBoardNamed(pcb: Uint8Array, pro: Uint8Array | null, stem: string): number;
  freeBoard(board: number): void;
  boardSetCurrentVariant(board: number, name: string): string;
  pcbModels(board: number): string;
  pcbHideModels(board: number, footprints: string): void;
  pcbExportJob(board: number, command: string, options: string): string;
}

export interface Export3DJob extends Command3D {
  pcb: Uint8Array;
  pro: Uint8Array | null;
  /** The file's name, without its extension. */
  name: string;
  /** The design variant ("" the default). */
  variant: string;
  place: ModelPlace;
}

/** A model that isn't in the file, and why. */
export interface MissingModel {
  file: string;
  why: string;
  references: string[];
}

export interface Exported3D {
  name: string;
  data: Uint8Array;
  missing: MissingModel[];
  /** What else KiCad had to say. */
  notes: string[];
}

export type Export3DProgress = { stage: "models"; done: number; total: number } | { stage: "making" };

/** Where the core finds KiCad's library, and the variables boards name it by (server/src/models.ts). */
const LIBRARY_DIR = "/models3d";
const LIBRARY_VARS = [...[6, 7, 8, 9, 10, 11].map((v) => `KICAD${v}_3DMODEL_DIR`), "KISYS3DMOD"];
const THIRD_PARTY_VARS = [6, 7, 8, 9, 10, 11].map((v) => `KICAD${v}_3RD_PARTY`);
/** What the exporter is shown of a VRML file whose STEP file it is to read. */
const VRML_STUB = "#VRML V2.0 utf8\n";
/** Model files fetched at a time. */
const AT_ONCE = 8;

interface Listed {
  ok: boolean;
  error?: string;
  projectDir: string;
  center: [number, number];
  drillOrigin: [number, number];
  gridOrigin: [number, number];
  models: { footprint: string; reference: string; model: string; path: string }[];
}

/** Before the core's init(): what the exporter needs besides the fonts (fonts.ts). */
export function prepareCore(core: Core3D, threads: number, now: number) {
  const config = "/home/web_user/.config/kicad";
  for (const dir of [config, `${config}/10.99`]) {
    core.FS.mkdirTree(dir);
    core.FS.writeFile(`${dir}/kicad_advanced`, `MaximumThreads=${threads}\n`);
    core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
    core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
  }
  for (const v of LIBRARY_VARS) core.setEnv(v, LIBRARY_DIR);
  for (const v of THIRD_PARTY_VARS) core.setEnv(v, `${LIBRARY_DIR}/3rd-party`);
  // (When a STEP file says it was written)
  core.setEnv("SOURCE_DATE_EPOCH", String(Math.floor(now / 1000)));
}

/** KiCad's component filter, as its exporter reads it: names with * and ?, between commas or spaces. */
export function componentFilter(text: string): (reference: string) => boolean {
  const patterns = text
    .split(/[,\s]+/)
    .filter(Boolean)
    .map((p) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`));
  return patterns.length ? (r) => patterns.some((p) => p.test(r)) : () => true;
}

const dirname = (path: string) => path.slice(0, path.lastIndexOf("/"));

/** Makes the file. @a fetchModel gets the model file at one of modelSource()'s URLs. */
export async function export3d(core: Core3D, job: Export3DJob, fetchModel: (url: string) => Promise<FetchedModel>, progress: (p: Export3DProgress) => void): Promise<Exported3D> {
  const mesh = isMesh(job.command);
  const whole = isWhole(job.command);
  const options = { ...job.options };
  const board = core.loadBoardNamed(job.pcb, job.pro, job.name.replace(/[^A-Za-z0-9._ -]/g, "_") || "board");
  try {
    if (job.variant) {
      const shown = JSON.parse(core.boardSetCurrentVariant(board, job.variant)) as { ok: boolean; error?: string };
      if (!shown.ok) throw new Error(shown.error);
      // (KiCad's STEP exporter goes by its option; those of VRML and IDF files by what the board shows)
      if (!whole) options.variant = job.variant;
    }
    const listed = JSON.parse(core.pcbModels(board)) as Listed;
    if (!listed.ok) throw new Error(listed.error ?? "the board's models couldn't be listed");
    if (job.origin) {
      const [x, y] = { center: listed.center, drill: listed.drillOrigin, grid: listed.gridOrigin }[job.origin];
      options["user-origin"] = originText(x, y);
    }

    let models = options["no-components"] || options["explicit-height"] ? [] : listed.models;
    if (job.only) {
      const only = new Set(job.only);
      models = models.filter((m) => only.has(m.footprint));
      const names = [...new Set(models.map((m) => m.reference))].filter(Boolean).join(",");
      // (An empty filter would take every part)
      if (names) options["component-filter"] = names;
      else options["no-components"] = true;
    } else if (options["component-filter"]) {
      const wanted = componentFilter(String(options["component-filter"]));
      models = models.filter((m) => wanted(m.reference));
    }
    if (job.command === "vrml") {
      // (Its exporter takes every part's models that the board shows)
      const taken = new Set(models.map((m) => m.footprint));
      const others = new Set(listed.models.map((m) => m.footprint).filter((f) => !taken.has(f)));
      if (others.size) core.pcbHideModels(board, JSON.stringify([...others]));
      delete options["no-components"];
      delete options["component-filter"];
    }

    // The models the core doesn't have yet, each file once
    const problems = new Map<string, string>();
    const wanted = new Map<string, () => Promise<void>>();
    const put = (file: string, data: string | Uint8Array) => {
      core.FS.mkdirTree(dirname(file));
      core.FS.writeFile(file, data);
    };
    for (const { model, path } of models) {
      if (path || wanted.has(model) || problems.has(model)) continue;
      const source = modelSource(model, job.place);
      if ("problem" in source || !source.path) {
        problems.set(model, "problem" in source ? source.problem : "The model isn't embedded in the board");
        continue;
      }
      const to = `${source.library ? `${LIBRARY_DIR}/` : listed.projectDir}${source.path}`;
      wanted.set(model, async () => {
        // A project's VRML model may have its STEP file beside it (the server looks for a library's itself)
        const own = !mesh && !source.library && isVrml(to);
        let got = await fetchModel(own ? withExtension(source.url, ".step") : source.url);
        if (own && "problem" in got) got = await fetchModel(withExtension(source.url, ".stp"));
        if (own && "problem" in got) got = await fetchModel(source.url);
        if ("problem" in got) problems.set(model, got.problem);
        else if (!mesh && isVrml(got.name)) problems.set(model, `STEP, BREP, and XAO files can't hold VRML models. ${source.library ? "Its library has no STEP file of it, so give the footprint another model" : "Add a STEP file of the same name beside it with Update Files…"}, or export a mesh, such as GLB`);
        else if (whole) put(to, got.data); // (KiCad's loaders go by what a file holds)
        else {
          const file = withExtension(to, extension(got.name));
          put(file, got.data);
          if (file !== to) put(to, VRML_STUB);
        }
      });
    }
    let done = 0;
    const total = wanted.size;
    const queue = [...wanted.values()];
    if (total) progress({ stage: "models", done, total });
    await Promise.all(
      Array.from({ length: Math.min(AT_ONCE, total) }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          await next();
          progress({ stage: "models", done: ++done, total });
        }
      }),
    );

    progress({ stage: "making" });
    const r = JSON.parse(core.pcbExportJob(board, job.command, JSON.stringify(options))) as {
      ok: boolean;
      error?: string;
      files: { name: string; data: string }[];
      report: { severity: string; text: string }[];
    };
    const said = readReport(r.report, models, problems, [`${LIBRARY_DIR}/`, listed.projectDir]);
    // (These exporters say nothing about a model that isn't there)
    if (whole) said.missing = [...problems].map(([file, why]) => ({ file, why, references: [...new Set(models.filter((m) => m.model === file).map((m) => m.reference))] }));
    if (!r.ok || r.files.length !== (job.command === "idf" ? 2 : 1)) throw new Error(said.errors.join(" ") || r.error || "KiCad's exporter made no file.");
    const [bytes, ...others] = r.files.map((f) => Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0)));
    // (An IDF board file and its library belong together)
    if (others.length) return { name: `${job.name}-IDF.zip`, data: zipFiles([bytes, ...others].map((data, i) => ({ name: r.files[i].name, data }))), missing: said.missing, notes: [...said.errors, ...said.notes] };
    // (A plot of the board is a PDF file of its name too)
    const stem = job.command === "3dpdf" ? `${job.name}-3D` : job.name;
    return { name: `${stem}${extension(r.files[0].name)}`, data: bytes, missing: said.missing, notes: [...said.errors, ...said.notes] };
  } finally {
    core.freeBoard(board);
  }
}

/** What the exporter reported: the models it left out, with why they aren't there, its errors, and the rest. */
export function readReport(report: { severity: string; text: string }[], models: { reference: string; model: string }[], problems: Map<string, string>, folders: string[]) {
  const missing = new Map<string, MissingModel>();
  const errors = new Set<string>();
  const notes = new Set<string>();
  for (const { severity, text } of report) {
    if (severity !== "warning" && severity !== "error") continue;
    const m = /^\s*Could not add 3D model for (.*)\.\n([\s\S]*)$/.exec(text);
    const gone = m ? models.filter((x) => x.reference === m[1] && problems.has(x.model)) : [];
    for (const { model, reference } of gone) {
      const entry = missing.get(model) ?? { file: model, why: problems.get(model)!, references: [] };
      if (!entry.references.includes(reference)) entry.references.push(reference);
      missing.set(model, entry);
    }
    if (gone.length) continue;
    // (Without its asterisks, and the folders that are only in here)
    let line = (m ? `${m[1]}: ${m[2]}` : text).replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
    for (const f of folders) line = line.split(f).join("");
    if (line) (severity === "error" ? errors : notes).add(line);
  }
  return { missing: [...missing.values()], errors: [...errors], notes: [...notes] };
}
