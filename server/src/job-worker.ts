// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Job worker thread (jobs.ts): its own copy of the core; runs one job at a time on a snapshot of a
// document (the board as KiCad saved it at the job's seq) and replies with the result tagged with
// that seq. A job that aborts the core is answered as fatal, and the runner moves on to a new worker.

import { existsSync, readFileSync } from "node:fs";
import { constants, setPriority } from "node:os";
import { join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import type { DrcMarker, DrcResult, DrcViolation, ErcResult, PcbDrcReport } from "../../app/src/collab/protocol.ts";
import { withSpokenErrors } from "../../app/src/core-errors.ts";
import { coreModuleArgs } from "./core-log.ts";
import { loadCore, type CoreOptions, type ExportReport, type KiCadCore } from "./core.ts";
import {
  jobFailure,
  type BoardFiles,
  type DrcJob,
  type ErcJob,
  type JobsetEntry,
  type JobsetEntryJob,
  type JobsetJob,
  type JobsetJobResult,
  type JobWorkerOptions,
  type PcbExportJob,
  type PcbExportOptions,
  type PcbModelJob,
  type PcbModelResult,
  type PcbModelsResult,
  type PcbRenderJob,
  type PcbRenderResult,
  type PinMapJob,
} from "./jobs.ts";
import { LIBRARY_MODELS_DIR, MODEL_SCENES_DIR } from "./models.ts";
import { pinMapOn } from "./pin-map.ts";
import { mcadApplyOn, mcadExportOn } from "./mcad/board-side.ts";
import type { McadChange, McadExportOptions } from "./mcad/model.ts";
import { exportDsnOn, importSesOn } from "./router/board-side.ts";
import type { ExportOptions, ImportOptions } from "./router/router.ts";

let core: Promise<KiCadCore> | null = null;
const options = workerData as JobWorkerOptions;
// (On Linux a priority is a thread's, and the threads it starts inherit it. Elsewhere it's the whole process's: left alone)
if (options.background && process.platform === "linux") setPriority(constants.priority.PRIORITY_LOW);
const getCore = () => (core ??= loadCore(options));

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
    return withSpokenErrors(await mod.default(coreModuleArgs("kicad-web-models")));
  })());

/** Where a check's official libraries are, one folder a library. */
const LIB_ROOT = { symbol: "/symlib", footprint: "/fplib" } as const;
/** The items that were looked for there ("footprint/library/item"): they stay for the next job. */
const placed = new Set<string>();

/** Each check's organization's libraries are in a folder of their own, which goes with the job: the next one may be of
 *  another organization. */
let orgDirs = 0;

function putFiles(c: KiCadCore, dir: string, files: Record<string, Uint8Array> = {}) {
  for (const [path, data] of Object.entries(files)) {
    c.FS.mkdirTree(posix.dirname(`${dir}/${path}`));
    c.FS.writeFile(`${dir}/${path}`, data);
  }
}

/** @a run with the libraries @a files of an organization in the core. */
function withOrgLibraries<T>(c: KiCadCore, files: Record<string, Uint8Array> = {}, run: () => T): T {
  const orgDir = `/orglibs-${++orgDirs}`;
  c.setEnv("SHAREDCOPPER_ORG_LIBS", orgDir);
  try {
    putFiles(c, orgDir, files);
    return run();
  } finally {
    const paths = Object.keys(files);
    for (const path of paths) c.FS.unlink(`${orgDir}/${path}`);
    const dirs = new Set(paths.flatMap((path) => path.split("/").map((_, i, all) => all.slice(0, i).join("/"))));
    for (const dir of [...dirs].sort((a, b) => b.length - a.length)) c.FS.rmdir(dir ? `${orgDir}/${dir}` : orgDir);
    c.setEnv("SHAREDCOPPER_ORG_LIBS", "");
  }
}

/** The items @a names of KiCad's official library @a lib into the core, with the symbols that they are derived from (only
 *  those: a whole library is megabytes). */
function putOfficial(c: KiCadCore, kind: "symbol" | "footprint", lib: string, names: Iterable<string>) {
  const { symlibDir, fplibDir } = workerData as CoreOptions;
  const bundles = kind === "symbol" ? symlibDir : fplibDir;
  const file = bundles && join(bundles, "libs", `${lib}.json`);
  const key = (name: string) => `${kind}/${lib}/${name}`;
  const todo = [...names].filter((n) => !placed.has(key(n)));
  if (!file || !todo.length || !existsSync(file)) return;
  const data = JSON.parse(readFileSync(file, "utf8")) as { symbols?: Record<string, string>; footprints?: Record<string, string> };
  const items = (kind === "symbol" ? data.symbols : data.footprints) ?? {};
  const dir = `${LIB_ROOT[kind]}/${lib}${kind === "symbol" ? ".kicad_symdir" : ".pretty"}`;
  c.FS.mkdirTree(dir);
  for (const n of todo) {
    if (placed.has(key(n))) continue;
    placed.add(key(n));
    if (!Object.hasOwn(items, n)) continue;
    c.FS.writeFile(`${dir}/${n}${kind === "symbol" ? ".kicad_sym" : ".kicad_mod"}`, items[n]);
    const parent = kind === "symbol" && /\(extends "([^"]+)"/.exec(items[n]);
    if (parent) todo.push(parent[1]);
  }
}

/** The official footprints that board @a h's are compared with. */
function drcLibraries(c: KiCadCore, h: number, sch: number, pcb: Uint8Array) {
  const named = new Map<string, Set<string>>();
  for (const [, lib, name] of new TextDecoder().decode(pcb).matchAll(/\(footprint "((?:[^":\\]|\\.)+):((?:[^"\\]|\\.)+)"/g))
    named.set(lib, (named.get(lib) ?? new Set()).add(name.replace(/\\(.)/g, "$1")));
  const { libs = [] } = JSON.parse(c.drcLibraryNeeds(h, sch, LIB_ROOT.footprint)) as { libs?: { nickname: string; official?: string }[] };
  for (const { nickname, official } of libs) if (official) putOfficial(c, "footprint", official, named.get(nickname) ?? []);
}

/** pcbnew's DRC (core-harness/src/pcb_drc.h) on the board as the snapshot has it: what a page's Run DRC does. */
function drc(c: KiCadCore, job: DrcJob): DrcResult {
  const t = performance.now();
  const h = c.loadBoardNamed(job.pcb, job.pro, job.stem);
  const sch = job.schematic ? c.schLoad(job.schematic.files, job.schematic.root) : 0;
  try {
    putFiles(c, c.boardProjectDir(h), job.libraries);
    putSheets(c, h, job.sheets);
    const report = withOrgLibraries(c, job.orgLibraries, () => {
      drcLibraries(c, h, sch, job.pcb);
      return JSON.parse(c.pcbDrcRun(h, sch, JSON.stringify({ parity: !!sch, libRoot: LIB_ROOT.footprint }))) as PcbDrcReport;
    });
    if (!report.ok) throw new Error(report.error ?? "DRC failed");
    if (report.rulesError) throw new Error(report.rulesError);
    const markers = (list: DrcViolation[]) =>
      list.filter((v) => !v.excluded).map((v): DrcMarker => ({ type: v.code, severity: v.severity, description: v.description, x: v.x, y: v.y, items: v.items.map((i) => i.kiid) }));
    const [violations, unconnected] = [markers(report.violations), markers(report.unconnected)];
    return {
      seq: job.seq,
      ...(job.schematic ? { schematic: job.schematic.seq } : {}),
      violations: violations.length,
      unconnected: unconnected.length,
      markers: violations,
      unconnectedItems: unconnected,
      schematicDifferences: markers(report.footprints),
      report,
      ms: performance.now() - t,
    };
  } finally {
    c.freeBoard(h);
    if (sch) c.schFree(sch);
  }
}

function fill(c: KiCadCore, job: { pcb: Uint8Array; pro: Uint8Array | null; stem: string; seq: number; zones?: string[] }) {
  const h = c.loadBoardNamed(job.pcb, job.pro, job.stem);
  try {
    const r = JSON.parse(c.zoneFill(h, JSON.stringify(job.zones ?? []), false)) as { ok: boolean; error?: string; ops: unknown[]; ms: number; zones: number };
    if (!r.ok) throw new Error(r.error ?? "fill failed");
    return { seq: job.seq, ops: r.ops, ms: r.ms, zones: r.zones };
  } finally {
    c.freeBoard(h);
  }
}

/** The official symbols and footprints that schematic @a h's are compared with. */
function ercLibraries(c: KiCadCore, h: number) {
  type Need = { official?: string; items: string[] };
  const needs = JSON.parse(c.schErcLibraryNeeds(h, LIB_ROOT.symbol, LIB_ROOT.footprint)) as { symbols?: Need[]; footprints?: Need[] };
  for (const { official, items } of needs.symbols ?? []) if (official) putOfficial(c, "symbol", official, items);
  for (const { official, items } of needs.footprints ?? []) if (official) putOfficial(c, "footprint", official, items);
}

/** eeschema's ERC (core-harness/src/sch_erc.h) on the schematic as the snapshot has it. */
function erc(c: KiCadCore, job: ErcJob): ErcResult {
  const h = c.schLoad(job.files, job.root);
  try {
    const r = withOrgLibraries(c, job.orgLibraries, () => {
      ercLibraries(c, h);
      const report = c.schErcRun(h, JSON.stringify({ symbolRoot: LIB_ROOT.symbol, footprintRoot: LIB_ROOT.footprint }));
      return JSON.parse(report) as Omit<ErcResult, "seq"> & { ok: boolean; error?: string };
    });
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

/** Files that a job writes outside its board's folder, which it removes after. */
function scratchFiles(c: KiCadCore) {
  const written: string[] = [];
  return {
    write: (path: string, data: Uint8Array) => {
      put(c.FS, path, data);
      written.push(path);
    },
    remove: () => {
      for (const path of written) c.FS.unlink(path);
    },
  };
}

type Scratch = ReturnType<typeof scratchFiles>;

/** The files that board @a h's 3D models are in, where the core looks for them. */
function putModels(c: KiCadCore, h: number, job: { projectFiles?: Record<string, Uint8Array>; libraryFiles?: Record<string, Uint8Array> }, scratch: Scratch) {
  const { projectDir } = boardModels(c, h);
  // (In the board's folder, which freeBoard removes with them)
  for (const [rel, data] of Object.entries(job.projectFiles ?? {})) put(c.FS, projectDir + rel, data);
  for (const [rel, data] of Object.entries(job.libraryFiles ?? {})) scratch.write(`${LIBRARY_MODELS_DIR}/${rel}`, data);
}

/** The scenes of board @a h's models (putModels()): the kept ones @a scenes, and a new one for each file that has none
 *  yet, made with the models module @a m. */
function putScenes(c: KiCadCore, m: KiCadModels, h: number, scenes: Record<string, Uint8Array>, scratch: Scratch) {
  for (const [name, data] of Object.entries(scenes)) scratch.write(`${MODEL_SCENES_DIR}/${name}`, data);
  const { models: listed } = boardModels(c, h);
  const have = new Set(Object.keys(scenes));
  const sceneErrors = new Map<string, string>();
  const newScenes: Record<string, Uint8Array> = {};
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
      scratch.write(`${MODEL_SCENES_DIR}/${r.scene}`, scene);
      newScenes[r.scene] = scene;
      have.add(r.scene);
    } finally {
      m.FS.unlink(src);
    }
  }
  const models = listed.map((model) => {
    const loaded = !!model.path && have.has(model.scene);
    const reason = loaded ? undefined : model.path ? (sceneErrors.get(model.scene) ?? "couldn't be read") : "not found";
    return { reference: model.reference, model: model.model, loaded, ...(reason ? { reason } : {}) };
  });
  return { models, newScenes };
}

/** 3D views of the board (kicad-cli's `pcb render`): the job's model files and scenes put where the core looks, the
 *  missing scenes made with the models module, then each view rendered. Synchronous on the core, so no other job
 *  runs on it in between; every file it wrote is removed after. */
function pcbRender(c: KiCadCore, m: KiCadModels, job: PcbRenderJob): PcbRenderResult {
  const h = c.loadBoardNamed(job.pcb, job.pro, job.stem);
  const scratch = scratchFiles(c);
  try {
    putModels(c, h, job, scratch);
    const t0 = performance.now();
    const { models: shown, newScenes } = putScenes(c, m, h, job.scenes, scratch);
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
      models: shown,
      newScenes,
      ms: { convert: t1 - t0, render: performance.now() - t1 },
    };
  } finally {
    c.freeBoard(h);
    scratch.remove();
  }
}

/** A board's 3D model files (kicad-cli's `pcb export step`, `stl`, ...: KiCad's STEP exporter, in this core with OCCT):
 *  the job's model files put where KiCad's path resolver finds them, as kicad-cli reads them, then each export.
 *  Every file it wrote is removed after. */
function pcbModel(c: KiCadCore, job: PcbModelJob): PcbModelResult {
  const h = c.loadBoardNamed(job.pcb, job.pro, job.stem);
  const scratch = scratchFiles(c);
  try {
    putModels(c, h, job, scratch);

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
    scratch.remove();
  }
}

/** A job of a jobset (core-harness/src/pcb_exports.h PcbJobsetJob(), sch_exports.h SchJobsetJob()) on the snapshot, with
 *  what its type needs: a check's libraries, and the board's 3D models (@a m: a rendering reads them as scenes). */
function jobsetJob(c: KiCadCore, m: KiCadModels | null, job: JobsetJob): JobsetJobResult {
  const { board } = job;
  const { type, settings } = job.job;
  const sch = job.schematic ? c.schLoad(job.schematic.files, job.schematic.root) : 0;
  try {
    if (!board)
      return withOrgLibraries(c, job.orgLibraries, () => {
        if (type === "sch_erc") ercLibraries(c, sch);
        const roots = { symbolRoot: LIB_ROOT.symbol, footprintRoot: LIB_ROOT.footprint };
        return JSON.parse(c.schJobsetJob(sch, JSON.stringify({ type, settings, ...roots }))) as JobsetJobResult;
      });
    const h = c.loadBoardNamed(board.pcb, board.pro, board.stem);
    const scratch = scratchFiles(c);
    try {
      putFiles(c, c.boardProjectDir(h), board.libraries);
      putSheets(c, h, board.sheets);
      putModels(c, h, board, scratch);
      const scenes = m && putScenes(c, m, h, board.scenes ?? {}, scratch);
      const result = withOrgLibraries(c, job.orgLibraries, () => {
        if (type === "pcb_drc") drcLibraries(c, h, sch, board.pcb);
        return JSON.parse(c.pcbJobsetJob(h, sch, JSON.stringify({ type, settings, libRoot: LIB_ROOT.footprint }))) as JobsetJobResult;
      });
      return { ...result, ...scenes };
    } finally {
      c.freeBoard(h);
      scratch.remove();
    }
  } finally {
    if (sch) c.schFree(sch);
  }
}

/** An export's options as a job of a jobset (PcbJobsetSettings(), SchJobsetSettings() there). */
function jobsetEntry(c: KiCadCore, { command, options, board, schematic }: JobsetEntryJob): JobsetEntry {
  const h = board ? c.loadBoardNamed(board.pcb, board.pro, board.stem) : c.schLoad(schematic!.files, schematic!.root);
  try {
    const opts = JSON.stringify(options);
    const r = JSON.parse(board ? c.pcbJobsetSettings(h, command, opts) : c.schJobsetSettings(h, command, opts)) as JobsetEntry & { ok: boolean; error?: string };
    if (!r.ok) throw new Error(r.error ?? "KiCad has no such job");
    return { type: r.type, settings: r.settings };
  } finally {
    if (board) c.freeBoard(h);
    else c.schFree(h);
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
    if (msg.kind === "jobset" || msg.kind === "jobset3d") {
      const job = msg as unknown as JobsetJob;
      const m = job.job.type === "pcb_render" ? await getModels() : null;
      return post({ id: msg.id, ok: true, result: jobsetJob(c, m, job) });
    }
    if (msg.kind === "jobsetEntry") return post({ id: msg.id, ok: true, result: jobsetEntry(c, msg as unknown as JobsetEntryJob) });
    if (msg.kind === "pinMap") return post({ id: msg.id, ok: true, result: await pinMapOn(c, msg as unknown as PinMapJob) });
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
