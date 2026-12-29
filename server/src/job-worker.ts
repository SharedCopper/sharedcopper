// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Job worker thread (jobs.ts): its own copy of the core; runs one job at a time on a snapshot of a
// document (the board as KiCad saved it at the job's seq) and replies with the result tagged with
// that seq. A job that aborts the core is answered as fatal, and the runner moves on to a new worker.

import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import type { DrcMarker, DrcResult, ErcResult, PcbDrcReport } from "../../app/src/collab/protocol.ts";
import { coreModuleArgs } from "./core-log.ts";
import { loadCore, type CoreOptions, type ExportReport, type KiCadCore } from "./core.ts";
import {
  jobFailure,
  type BoardFiles,
  type DrcJob,
  type PcbExportJob,
  type PcbExportOptions,
  type PcbModelJob,
  type PcbModelResult,
  type PcbModelsResult,
  type PcbRenderJob,
  type PcbRenderResult,
} from "./jobs.ts";
import { LIBRARY_MODELS_DIR, MODEL_SCENES_DIR } from "./models.ts";
import { mcadApplyOn, mcadExportOn } from "./mcad/board-side.ts";
import type { McadChange, McadExportOptions } from "./mcad/model.ts";
import { exportDsnOn, importSesOn } from "./router/board-side.ts";
import type { ExportOptions, ImportOptions } from "./router/router.ts";

interface DrcReport {
  summary: { violations: number; unconnected: number; timings_ms?: Record<string, number>; error?: string };
  report: {
    coordinate_units?: string;
    violations?: DrcReportItem[];
    unconnected_items?: DrcReportItem[];
  };
}

interface DrcReportItem {
  type: string;
  severity: string;
  description: string;
  pos?: { x: number; y: number };
  items?: { uuid: string; pos?: { x: number; y: number } }[];
}

let core: Promise<KiCadCore> | null = null;
const getCore = () => (core ??= loadCore(workerData as CoreOptions));

/** The models module (kicad-web-models: KiCad's 3D model loaders and OCCT, core-harness/src/models_embind.cpp),
 *  loaded with the first 3D render. */
interface KiCadModels {
  FS: KiCadCore["FS"];
  /** JSON {ok, scene (the file name written in outDir), error?}. */
  convert(modelPath: string, outDir: string): string;
}

let models: Promise<KiCadModels> | null = null;
const getModels = () =>
  (models ??= (async () => {
    const mod = (await import(pathToFileURL(join((workerData as CoreOptions).coreDir, "kicad-web-models.mjs")).href)) as {
      default: (arg?: object) => Promise<KiCadModels>;
    };
    return mod.default(coreModuleArgs("kicad-web-models"));
  })());

/** Where a DRC job's official footprints are, one folder a library. */
const FPLIB_ROOT = "/fplib";
/** The ones that are there ("library/footprint"): they stay for the next job. */
const placed = new Set<string>();

/** Each DRC job's organization's libraries are in a folder of their own, which goes with the job: the next one may be of
 *  another organization. */
let orgDirs = 0;

/** The footprints that board @a h's footprints are compared with: the project's libraries beside it, its organization's
 *  in @a orgDir, and the ones it names of KiCad's official libraries (only those: a whole library is megabytes). */
function drcLibraries(c: KiCadCore, h: number, orgDir: string, job: Pick<DrcJob, "pcb" | "libraries" | "orgLibraries">) {
  const put = (dir: string, files: Record<string, Uint8Array> = {}) => {
    for (const [path, data] of Object.entries(files)) {
      c.FS.mkdirTree(posix.dirname(`${dir}/${path}`));
      c.FS.writeFile(`${dir}/${path}`, data);
    }
  };
  put(c.boardProjectDir(h), job.libraries);
  put(orgDir, job.orgLibraries);
  const { fplibDir } = workerData as CoreOptions;
  if (!fplibDir) return;
  const named = new Map<string, Set<string>>();
  for (const [, lib, name] of new TextDecoder().decode(job.pcb).matchAll(/\(footprint "((?:[^":\\]|\\.)+):((?:[^"\\]|\\.)+)"/g))
    named.set(lib, (named.get(lib) ?? new Set()).add(name.replace(/\\(.)/g, "$1")));
  const { libs = [] } = JSON.parse(c.drcLibraryNeeds(h, 0, FPLIB_ROOT)) as { libs?: { nickname: string; official?: string }[] };
  for (const { nickname, official } of libs) {
    const file = official && join(fplibDir, "libs", `${official}.json`);
    const names = [...(named.get(nickname) ?? [])].filter((n) => !placed.has(`${official}/${n}`));
    if (!file || !names.length || !existsSync(file)) continue;
    const { footprints } = JSON.parse(readFileSync(file, "utf8")) as { footprints: Record<string, string> };
    c.FS.mkdirTree(`${FPLIB_ROOT}/${official}.pretty`);
    for (const n of names) {
      if (footprints[n] !== undefined) c.FS.writeFile(`${FPLIB_ROOT}/${official}.pretty/${n}.kicad_mod`, footprints[n]);
      placed.add(`${official}/${n}`);
    }
  }
}

function drc(c: KiCadCore, job: DrcJob): DrcResult {
  const t = performance.now();
  const h = c.loadBoardNamed(job.pcb, job.pro, job.stem);
  const orgDir = `/orglibs-${++orgDirs}`;
  c.setEnv("SHAREDCOPPER_ORG_LIBS", orgDir);
  try {
    drcLibraries(c, h, orgDir, job);
    putSheets(c, h, job.sheets);
    const r = JSON.parse(c.runDrc(h, JSON.stringify({ libRoot: FPLIB_ROOT }))) as DrcReport;
    if (r.summary.error) throw new Error(r.summary.error);
    // The report is kicad-cli's JSON (`pcb drc --format json --units mm`): positions in mm
    const scale = r.report.coordinate_units === "in" ? 25.4e6 : r.report.coordinate_units === "mils" ? 25.4e3 : 1e6;
    const marker = (v: DrcReportItem): DrcMarker => {
      const pos = v.pos ?? v.items?.[0]?.pos ?? { x: 0, y: 0 };
      return {
        type: v.type,
        severity: v.severity,
        description: v.description,
        x: Math.round(pos.x * scale),
        y: Math.round(pos.y * scale),
        items: (v.items ?? []).map((i) => i.uuid),
      };
    };
    return {
      seq: job.seq,
      violations: r.summary.violations,
      unconnected: r.summary.unconnected,
      markers: (r.report.violations ?? []).map(marker),
      unconnectedItems: (r.report.unconnected_items ?? []).map(marker),
      // The DRC panel's lists of the same markers (pcb_drc.h): pages show them in their own copies
      report: JSON.parse(c.pcbDrcReport(h)) as PcbDrcReport,
      ms: performance.now() - t,
    };
  } finally {
    c.freeBoard(h);
    const files = Object.keys(job.orgLibraries ?? {});
    for (const path of files) c.FS.unlink(`${orgDir}/${path}`);
    const dirs = new Set(files.flatMap((path) => path.split("/").map((_, i, all) => all.slice(0, i).join("/"))));
    for (const dir of [...dirs].sort((a, b) => b.length - a.length)) c.FS.rmdir(dir ? `${orgDir}/${dir}` : orgDir);
    c.setEnv("SHAREDCOPPER_ORG_LIBS", "");
  }
}

function fill(c: KiCadCore, job: { pcb: Uint8Array; pro: Uint8Array | null; stem: string; seq: number }) {
  const h = c.loadBoardNamed(job.pcb, job.pro, job.stem);
  try {
    const r = JSON.parse(c.zoneFill(h, "[]", false)) as { ok: boolean; error?: string; ops: unknown[]; ms: number; zones: number };
    if (!r.ok) throw new Error(r.error ?? "fill failed");
    return { seq: job.seq, ops: r.ops, ms: r.ms, zones: r.zones };
  } finally {
    c.freeBoard(h);
  }
}

/** eeschema's ERC (core-harness/src/sch_erc.h) on the schematic as the snapshot has it. */
function erc(c: KiCadCore, job: { files: Record<string, Uint8Array>; root: string; seq: number }): ErcResult {
  const h = c.schLoad(job.files, job.root);
  try {
    const r = JSON.parse(c.schErcRun(h)) as Omit<ErcResult, "seq"> & { ok: boolean; error?: string };
    if (!r.ok) throw new Error(r.error ?? "ERC failed");
    return { seq: job.seq, errors: r.errors, warnings: r.warnings, excluded: r.excluded, violations: r.violations, ms: r.ms };
  } finally {
    c.schFree(h);
  }
}

/** kicad-cli's BOM exports (core-harness/src/sch_fields_table.h) on the schematic as the snapshot has it. */
function schExport(c: KiCadCore, job: { files: Record<string, Uint8Array>; root: string; kind: string; options: Record<string, unknown> }) {
  const h = c.schLoad(job.files, job.root);
  try {
    if (job.kind === "bom") return JSON.parse(c.schBomJob(h, JSON.stringify(job.options ?? {}))) as unknown;
    if (job.kind === "bomXml") return JSON.parse(c.schBomXml(h)) as unknown;
    // plots and netlists (core-harness/src/sch_exports.h)
    if (job.kind === "plot") return JSON.parse(c.schPlotJob(h, JSON.stringify(job.options ?? {}))) as unknown;
    if (job.kind === "netlist") return JSON.parse(c.schNetlistJob(h, JSON.stringify(job.options ?? {}))) as unknown;
    throw new Error(`unknown export ${job.kind}`);
  } finally {
    c.schFree(h);
  }
}

/** kicad-cli's `pcb export <command>` (core-harness/src/pcb_exports.h) on the board as the snapshot has it. */
function pcbExport(c: KiCadCore, job: Omit<PcbExportJob, "options"> & { options: unknown }) {
  const h = c.loadBoardNamed(job.pcb, job.pro, job.stem);
  try {
    putSheets(c, h, job.sheets);
    return JSON.parse(c.pcbExportJob(h, job.command, JSON.stringify(job.options ?? {}))) as unknown;
  } finally {
    c.freeBoard(h);
  }
}

function boardModels(c: KiCadCore, h: number): PcbModelsResult {
  const r = JSON.parse(c.pcbModels(h)) as PcbModelsResult & { ok: boolean; error?: string };
  if (!r.ok) throw new Error(r.error ?? "pcbModels failed");
  return { projectDir: r.projectDir, models: r.models };
}

function pcbModels(c: KiCadCore, job: BoardFiles): PcbModelsResult {
  const h = c.loadBoardNamed(job.pcb, job.pro, job.stem);
  try {
    return boardModels(c, h);
  } finally {
    c.freeBoard(h);
  }
}

/** A file written into a module's filesystem, its folders made. */
function put(fs: KiCadCore["FS"], path: string, data: Uint8Array) {
  fs.mkdirTree(posix.dirname(path));
  fs.writeFile(path, data);
}

/** The project's drawing sheets beside its board @a h, which may name one. */
function putSheets(c: KiCadCore, h: number, sheets: Record<string, Uint8Array> = {}) {
  const dir = c.boardProjectDir(h);
  for (const [path, data] of Object.entries(sheets)) put(c.FS, `${dir}/${path}`, data);
  if (Object.keys(sheets).length) c.drawingSheetFilesChanged();
}

/** 3D views of the board (kicad-cli's `pcb render`): the job's model files and scenes put where the core looks, the
 *  missing scenes made with the models module, then each view rendered. Synchronous on the core, so no other job
 *  runs on it in between; every file it wrote is removed after. */
function pcbRender(c: KiCadCore, m: KiCadModels, job: PcbRenderJob): PcbRenderResult {
  const h = c.loadBoardNamed(job.pcb, job.pro, job.stem);
  const written: string[] = [];
  const write = (path: string, data: Uint8Array) => {
    put(c.FS, path, data);
    written.push(path);
  };
  try {
    const { projectDir } = boardModels(c, h);
    // (In the board's folder, which freeBoard removes with them)
    for (const [rel, data] of Object.entries(job.projectFiles)) put(c.FS, projectDir + rel, data);
    for (const [rel, data] of Object.entries(job.libraryFiles)) write(`${LIBRARY_MODELS_DIR}/${rel}`, data);
    for (const [name, data] of Object.entries(job.scenes)) write(`${MODEL_SCENES_DIR}/${name}`, data);

    // The models as the core finds them now, and a scene for each file that has none yet
    const { models: listed } = boardModels(c, h);
    const have = new Set(Object.keys(job.scenes));
    const sceneErrors = new Map<string, string>();
    const newScenes: Record<string, Uint8Array> = {};
    const t0 = performance.now();
    m.FS.mkdirTree("/out");
    for (const model of listed) {
      if (!model.path || !model.scene || have.has(model.scene) || sceneErrors.has(model.scene)) continue;
      const src = `/in/${posix.basename(model.path)}`;
      put(m.FS, src, c.FS.readFile(model.path));
      try {
        const r = JSON.parse(m.convert(src, "/out")) as { ok: boolean; scene?: string; error?: string };
        if (!r.ok || !r.scene) {
          sceneErrors.set(model.scene, r.error ?? "couldn't be read");
          continue;
        }
        if (r.scene !== model.scene) throw new Error(`models module named ${model.path}'s scene ${r.scene}, the core ${model.scene}`);
        const scene = m.FS.readFile(`/out/${r.scene}`);
        m.FS.unlink(`/out/${r.scene}`);
        write(`${MODEL_SCENES_DIR}/${r.scene}`, scene);
        newScenes[r.scene] = scene;
        have.add(r.scene);
      } finally {
        m.FS.unlink(src);
      }
    }
    const t1 = performance.now();

    const views: PcbRenderResult["views"] = {};
    for (const [view, options] of Object.entries(job.views)) {
      const r = JSON.parse(c.pcbExportJob(h, "render", JSON.stringify(options))) as {
        ok: boolean;
        error?: string;
        files: { name: string; data: string }[];
        report: { severity: string; text: string }[];
      };
      const png = r.files.find((f) => f.name.toLowerCase().endsWith(".png"));
      if (r.ok && png) views[view] = { png: new Uint8Array(Buffer.from(png.data, "base64")) };
      else views[view] = { error: r.error ?? r.report.find((l) => l.severity === "error")?.text ?? "no image" };
    }

    return {
      views,
      models: listed.map((model) => {
        const loaded = !!model.path && have.has(model.scene);
        const reason = loaded ? undefined : model.path ? (sceneErrors.get(model.scene) ?? "couldn't be read") : "not found";
        return { reference: model.reference, model: model.model, loaded, ...(reason ? { reason } : {}) };
      }),
      newScenes,
      ms: { convert: t1 - t0, render: performance.now() - t1 },
    };
  } finally {
    c.freeBoard(h);
    for (const path of written) c.FS.unlink(path);
  }
}

/** A board's 3D model files (kicad-cli's `pcb export step`, `stl`, ...: KiCad's STEP exporter, in this core with OCCT):
 *  the job's model files put where KiCad's path resolver finds them, as kicad-cli reads them, then each export.
 *  Every file it wrote is removed after. */
function pcbModel(c: KiCadCore, job: PcbModelJob): PcbModelResult {
  const h = c.loadBoardNamed(job.pcb, job.pro, job.stem);
  const written: string[] = [];
  const write = (path: string, data: Uint8Array) => {
    put(c.FS, path, data);
    written.push(path);
  };
  try {
    const { projectDir } = boardModels(c, h);
    // (In the board's folder, which freeBoard removes with them)
    for (const [rel, data] of Object.entries(job.projectFiles)) put(c.FS, projectDir + rel, data);
    for (const [rel, data] of Object.entries(job.libraryFiles)) write(`${LIBRARY_MODELS_DIR}/${rel}`, data);

    const result: PcbModelResult = { files: {}, report: {}, ms: {} };
    const exportOne = (command: string, options: PcbExportOptions) => {
      const r = JSON.parse(c.pcbExportJob(h, command, JSON.stringify(options))) as {
        ok: boolean;
        error?: string;
        files: { name: string; data: string }[];
        report: { severity: string; text: string }[];
      };
      // One file per export (kicad-cli's 3D commands write the board's name with the format's extension)
      if (r.ok && r.files.length === 1) return { data: new Uint8Array(Buffer.from(r.files[0].data, "base64")), report: r.report };
      return { error: r.error ?? r.report.find((l) => l.severity === "error")?.text ?? (r.ok ? `${r.files.length} files written` : "no file"), report: r.report };
    };
    for (const [name, { command, options, fit }] of Object.entries(job.exports)) {
      const t = performance.now();
      let made = exportOne(command, options);
      // Too large: smaller exports in turn, until one fits (ModelFit)
      if (fit && made.data && made.data.length > fit.maxBytes)
        for (const [i, more] of fit.smaller.entries()) {
          const smaller = exportOne(command, { ...options, ...more });
          if (smaller.data && smaller.data.length <= fit.maxBytes) {
            made = smaller;
            (result.smaller ??= {})[name] = i;
            break;
          }
        }
      result.ms[name] = performance.now() - t;
      result.report[name] = made.report;
      result.files[name] = made.data ? { data: made.data } : { error: made.error };
    }
    return result;
  } finally {
    c.freeBoard(h);
    for (const path of written) c.FS.unlink(path);
  }
}

function exportOlder(c: KiCadCore, job: { pcb: Uint8Array; pro: Uint8Array | null; stem: string; target: string; force: boolean }) {
  const h = c.loadBoardNamed(job.pcb, job.pro, job.stem);
  try {
    const r = c.exportOlder(h, JSON.stringify({ target: job.target, force: job.force }));
    return { report: JSON.parse(r.report) as ExportReport, data: r.data };
  } finally {
    c.freeBoard(h);
  }
}

type JobMessage = {
  id: number;
  kind: string;
  pcb: Uint8Array;
  pro: Uint8Array | null;
  stem: string;
  seq: number;
  target: string;
  force: boolean;
  files: Record<string, Uint8Array>;
  root: string;
  exportKind: string;
  command: string;
  options: Record<string, unknown>;
  ses: string;
  routeOptions: ExportOptions & ImportOptions;
  mcadOptions: McadExportOptions;
  changes: McadChange[];
};

parentPort!.on("message", async (msg: JobMessage) => {
  // Each answer says how long the job ran here (quotas.ts job minutes), from when the core was ready
  let t0 = performance.now();
  const post = (reply: object, transfer: ArrayBuffer[] = []) => parentPort!.postMessage({ ...reply, ms: performance.now() - t0 }, transfer);
  try {
    const c = await getCore();
    t0 = performance.now();
    if (msg.kind === "warm") return;
    if (msg.kind === "drc") return post({ id: msg.id, ok: true, result: drc(c, msg) });
    if (msg.kind === "fill") return post({ id: msg.id, ok: true, result: fill(c, msg) });
    if (msg.kind === "erc") return post({ id: msg.id, ok: true, result: erc(c, msg) });
    if (msg.kind === "autorouteExport") return post({ id: msg.id, ok: true, result: exportDsnOn(c, msg, msg.routeOptions) });
    if (msg.kind === "autorouteImport") {
      const result = importSesOn(c, msg, msg.ses, msg.routeOptions);
      return post({ id: msg.id, ok: true, result }, result.pcb ? [result.pcb.buffer as ArrayBuffer] : []);
    }
    if (msg.kind === "mcadExport") return post({ id: msg.id, ok: true, result: mcadExportOn(c, msg, msg.mcadOptions) });
    if (msg.kind === "mcadApply") return post({ id: msg.id, ok: true, result: mcadApplyOn(c, msg, msg.changes) });
    if (msg.kind === "schExport")
      return post({ id: msg.id, ok: true, result: schExport(c, { ...msg, kind: msg.exportKind }) });
    if (msg.kind === "pcbModels") return post({ id: msg.id, ok: true, result: pcbModels(c, msg) });
    if (msg.kind === "pcbRender") {
      // The models module loads before the job touches the core: another job may run on it while this one waits
      const m = await getModels();
      return post({ id: msg.id, ok: true, result: pcbRender(c, m, msg as unknown as PcbRenderJob) });
    }
    if (msg.kind === "pcbExport") return post({ id: msg.id, ok: true, result: pcbExport(c, msg) });
    if (msg.kind === "pcbModel") {
      const result = pcbModel(c, msg as unknown as PcbModelJob);
      const transfer = Object.values(result.files).flatMap((f) => (f.data ? [f.data.buffer as ArrayBuffer] : []));
      return post({ id: msg.id, ok: true, result }, transfer);
    }
    if (msg.kind === "export") {
      const result = exportOlder(c, msg);
      return post({ id: msg.id, ok: true, result }, result.data ? [result.data.buffer as ArrayBuffer] : []);
    }
    throw new Error(`unknown job kind ${msg.kind}`);
  } catch (e) {
    post(jobFailure(msg.id, e));
  }
});
