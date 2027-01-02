// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A project as the git remote sees it (B3b; git.ts GitProjectSource): its state now, its history as
// steps (git-plan.ts), the files of any state as KiCad lays them out (for KiCad 10.0, as the project
// download), and a push imported through B3a (projects.ts importFiles) as one version per document.
// Each call holds its documents open (doc-host.ts leases) while it runs.

import { createHash } from "node:crypto";
import { posix } from "node:path";
import { MODULES_DIR } from "../../chips/check.ts";
import { header, type PinMap } from "../../chips/pinmap.ts";
import type { KiCadCore } from "./core.ts";
import type { DocHost, DocLease } from "./doc-host.ts";
import { type CommitFiles, GitError, type GitName, type GitProjectSource, type GitRenders, type PreviousRenders, type PushInput, type PushOutcome } from "./git.ts";
import { copperLayersOf, MODEL_FILES, modelFileName, PIN_MAP_FILES, RENDER_3D_VERSION, RENDER_FILES, stableSvg, statMm, type BoardSummary, type CoarserModel, type ModelsSummary } from "./git-readme.ts";
import { addsBoard, sameState, timeline, uploadCommit, type GitImport, type GitState, type GitStep, type GitVersion } from "./git-plan.ts";
import { ImportError, type ImportResult } from "./import.ts";
import type { JobRunner, PcbExportOptions } from "./jobs.ts";
import type { ItemRow } from "./model.ts";
import type { BoardRenderer, ModelExports, RenderViews } from "./models.ts";
import { chipFiles } from "./project-chips.ts";
import { kindOf, SCH_DOC_PREFIX, type ProjectMeta, type ProjectStore } from "./projects.ts";
import { splitRules } from "./rules.ts";
import type { DocSession } from "./session.ts";

/** The KiCad version a clone's files are saved for (the project download's default). */
export const GIT_TARGET = "10.0";
const TARGET_NAME = `KiCad ${GIT_TARGET}`;

const utf8 = new TextEncoder();
/** Where a version KiCad 10.0 can't hold is still available (the project list's download links). */
const NATIVE = `Download it with "Zip (Nightly)" on the project list instead.`;

/** The 3D views (kicad-cli's `pcb render`): from above each side, turned to show the board's corner, without
 *  KiCad's floor and post-processing, on a transparent background. Angles are positive: kicad-cli's parser takes
 *  a value starting with "-" for an option ("Unknown argument: -45,0,45"). */
export const ISO_VIEWS: RenderViews = {
  [RENDER_FILES.isoFront]: { side: "top", rotate: "315,0,45", width: 1200, height: 900, quality: "basic", background: "transparent" },
  [RENDER_FILES.isoBack]: { side: "bottom", rotate: "315,0,315", width: 1200, height: 900, quality: "basic", background: "transparent" },
};
/** A side of the board as the renders and the project thumbnails (thumbnails.ts) plot it (`pcb export svg`): the
 *  board's area only, the back seen from behind. */
export const SIDE_PLOTS = {
  front: { "mode-single": true, "fit-page-to-board": true, "exclude-drawing-sheet": true, layers: "Edge.Cuts,F.SilkS,F.Mask,F.Cu" },
  back: { "mode-single": true, "fit-page-to-board": true, "exclude-drawing-sheet": true, layers: "Edge.Cuts,B.SilkS,B.Mask,B.Cu", mirror: true },
} satisfies Record<string, PcbExportOptions>;
/** The 3D views' entry in the render index's inputs. */
const ISO_INPUTS = "3d";
/** The 3D model files' entry in the render index's inputs. */
const MODEL_INPUTS = "model";
/** The copper, silkscreen and solder mask, as kicad-cli's `pcb export` options. */
const DETAIL = { "include-tracks": true, "include-pads": true, "include-zones": true, "include-silkscreen": true, "include-soldermask": true };
/** The board's 3D model files (git-readme.ts RENDERS_BRANCH, plans/pcb-3d-export-b3d3.md), as kicad-cli's `pcb export`
 *  commands: STEP with the parts' bodies, for mechanical CAD; STL with the copper, silkscreen and solder mask too, for
 *  hosts' 3D viewers. A VRML model is read as its STEP sibling (subst-models). */
const MODEL_EXPORTS: ModelExports = {
  [MODEL_FILES.step]: { command: "step", options: { "subst-models": true } },
  [MODEL_FILES.stl]: { command: "stl", options: { "subst-models": true, ...DETAIL } },
};
/** The viewing STL, when it's over the renders branch's file limit, is exported again with each of these in turn until
 *  one fits: a coarser mesh (KiCad patch 0103's --mesh-deflection and --mesh-angle; KiCad's own are 0.14 mm and 30°),
 *  then also without the copper, silkscreen and solder mask. When none fits, the first goes to SharedCopper's store.
 *  On the ESP-XB2 head board (2.78 MB) the first step saves 36%; 2 mm and 90° only 4% more, and the second 75%
 *  (plans/pcb-3d-export-b3d3.md Findings). */
const SMALLER: Record<string, Omit<CoarserModel, "limitBytes">[]> = {
  [MODEL_FILES.stl]: [
    { deflectionMm: 0.5, angleDeg: 60, detail: true },
    { deflectionMm: 0.5, angleDeg: 60, detail: false },
  ],
};
const smallerOptions = (s: Omit<CoarserModel, "limitBytes">): PcbExportOptions => ({
  "mesh-deflection": s.deflectionMm,
  "mesh-angle": s.angleDeg,
  ...(s.detail ? {} : Object.fromEntries(Object.keys(DETAIL).map((k) => [k, false]))),
});
/** MODEL_EXPORTS, with the files in SMALLER made to fit @a maxBytes. */
const modelExports = (maxBytes: number): ModelExports =>
  Object.fromEntries(
    Object.entries(MODEL_EXPORTS).map(([name, e]) => [name, SMALLER[name] ? { ...e, fit: { maxBytes, smaller: SMALLER[name].map(smallerOptions) } } : e]),
  );
const FIX = "Fix the files above, commit, and push again.";

/** "a, b, and c" */
const listText = (items: string[]) => (items.length < 3 ? items.join(" and ") : `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`);

/** "schematic version 13 by Alice (Moved 2 symbols)" */
const versionLine = (doc: string, v: { seq: number; author: string | null; summary: string }) =>
  `${doc} version ${v.seq} by ${v.author ?? "someone"} (${v.summary})`;

/** A project's documents, open. */
interface Docs {
  meta: ProjectMeta;
  sch: DocSession;
  board: DocSession | null;
}

export class ProjectGitSource implements GitProjectSource {
  private readonly projects: ProjectStore;
  private readonly host: DocHost;
  private readonly jobs: JobRunner;
  private readonly core: KiCadCore;
  /** The 3D views' renderer (null: this server draws none). */
  private readonly renderer: BoardRenderer | null;
  /** The last export of each document (by its id), for consecutive commits of the same seq; dropped
   *  when the document closes. */
  private readonly exported = new Map<string, { seq: number; proKey: string; files: Map<string, Uint8Array> }>();

  constructor(opts: { projects: ProjectStore; host: DocHost; jobs: JobRunner; core: KiCadCore; renderer?: BoardRenderer | null }) {
    this.core = opts.core;
    this.renderer = opts.renderer ?? null;
    this.projects = opts.projects;
    this.host = opts.host;
    this.jobs = opts.jobs;
    this.host.onClose((doc) => this.exported.delete(doc));
  }

  has(id: string) {
    return this.projects.has(id);
  }

  dir(id: string) {
    return this.projects.dirOf(id);
  }

  title(id: string) {
    const meta = this.projects.meta(id);
    return meta.title || meta.name;
  }

  /**
   * B3d's renders (git-readme.ts) of a state, from its files as a commit has them (@a tree, KiCad 10.0, and @a other,
   * the commit's files outside the project: the board's own 3D models):
   * the PCB's front and back (`pcb export svg`, the board's area only) and its statistics (`pcb export
   * stats`), its 3D views (models.ts BoardRenderer: `pcb render` with the footprints' models), and the
   * schematic's root sheet (`sch export svg`), each a job on a snapshot. A render that fails is left out, with why.
   * The 3D views (seconds each) are kept from @a previous when drawn from the same inputs; the rest is quick.
   * The pin map for the firmware (chips/pinmap.ts) goes with them.
   * With the 3D views, the board's 3D model files (MODEL_EXPORTS: KiCad's STEP and STL exporters), kept the same way;
   * the viewing STL is made to fit @a maxFileBytes (SMALLER).
   */
  async render(id: string, state: GitState, tree: Map<string, Uint8Array>, other: CommitFiles, previous: PreviousRenders, maxFileBytes: number): Promise<GitRenders> {
    const meta = this.projects.meta(id);
    const files = new Map<string, Uint8Array>();
    const errors: string[] = [];
    const modelErrors: string[] = [];
    const reason = (r: { error?: string; report: { severity: string; text: string }[] }) =>
      r.error ?? (r.report.filter((l) => l.severity === "error").map((l) => l.text.trim()).join(" ") || "no file");
    const svg = (data: string) => utf8.encode(stableSvg(Buffer.from(data, "base64").toString("utf8")));
    let board: BoardSummary | null = null;
    let models: ModelsSummary | undefined;
    let retry = false;
    const inputs: Record<string, string> = {};
    const kept: string[] = [];
    const coarser: Record<string, CoarserModel> = {};
    const pcb = tree.get(`${meta.name}.kicad_pcb`);
    if (state.board !== null && pcb) {
      const job = (command: string, options: PcbExportOptions) => this.jobs.pcbExport({ pcb, pro: tree.get(`${meta.name}.kicad_pro`) ?? null, stem: meta.name, command, options });
      for (const [name, side, options] of [
        [RENDER_FILES.front, "front", SIDE_PLOTS.front],
        [RENDER_FILES.back, "back", SIDE_PLOTS.back],
      ] as const) {
        const r = await job("svg", options);
        if (r.ok && r.files.length) files.set(name, svg(r.files[0].data));
        else errors.push(`the PCB's ${side}: ${reason(r)}`);
      }
      board = { copperLayers: copperLayersOf(Buffer.from(pcb).toString("utf8")), widthMm: null, heightMm: null, thicknessMm: null, footprints: null };
      const stats = await job("stats", { format: "json", units: "mm" });
      if (stats.ok && stats.files.length) {
        const s = JSON.parse(Buffer.from(stats.files[0].data, "base64").toString("utf8")) as {
          board?: Record<string, unknown>;
          components?: { total?: { front: number; back: number; total: number } };
        };
        board.widthMm = statMm(s.board?.width);
        board.heightMm = statMm(s.board?.height);
        board.thicknessMm = statMm(s.board?.board_thickness);
        const t = s.components?.total;
        board.footprints = t ? { front: t.front, back: t.back, total: t.total } : null;
      } else errors.push(`the board summary: ${reason(stats)}`);
      if (this.renderer) {
        const found = await this.renderer.prepareBoard({ pcb, pro: tree.get(`${meta.name}.kicad_pro`) ?? null, stem: meta.name }, async (path) => tree.get(path) ?? other(path));
        const prepared = found.views(ISO_VIEWS);
        // The base commit's views when they were drawn from the same inputs (a commit that changes only the schematic)
        const old = previous.index;
        const oldModels = old && old.version >= RENDER_3D_VERSION && !old.retry && old.inputs?.[ISO_INPUTS] === prepared.inputs ? old.summary.models : undefined;
        const oldViews = oldModels ? await Promise.all(Object.keys(ISO_VIEWS).map(async (name) => [name, await previous.file(name)] as const)) : [];
        if (oldModels && oldViews.every(([, png]) => png)) {
          for (const [name, png] of oldViews) files.set(name, png!);
          models = oldModels;
          kept.push(...Object.keys(ISO_VIEWS));
        } else {
          const r = await prepared.draw();
          for (const [name, png] of r.images) files.set(name, png);
          const whys = new Set(r.failed.values());
          if (r.failed.size > 1 && whys.size === 1) errors.push(`the PCB's 3D views: ${[...whys][0]}`);
          else for (const [name, why] of r.failed) errors.push(`the PCB's ${name === RENDER_FILES.isoBack ? "back" : "front"} 3D view: ${why}`);
          models = r.models;
          retry = r.retry;
        }
        if (!retry) inputs[ISO_INPUTS] = prepared.inputs;

        // The 3D model files, kept the same way (with why one is missing)
        const exports = modelExports(maxFileBytes);
        const preparedModel = found.model(exports);
        const oldFiles = old && old.version >= RENDER_3D_VERSION && old.inputs?.[MODEL_INPUTS] === preparedModel.inputs ? Object.keys(exports).filter((name) => old.files[name] !== undefined) : null;
        const oldModel = oldFiles ? await Promise.all(oldFiles.map(async (name) => [name, await previous.file(name)] as const)) : [];
        if (oldFiles && oldModel.every(([, data]) => data)) {
          for (const [name, data] of oldModel) files.set(name, data!);
          modelErrors.push(...(old!.modelErrors ?? []));
          for (const name of oldFiles) if (old!.coarser?.[name]) coarser[name] = old!.coarser[name];
          kept.push(...oldFiles);
          inputs[MODEL_INPUTS] = preparedModel.inputs;
        } else {
          const r = await preparedModel.make();
          for (const [name, data] of r.files) files.set(name, data);
          for (const [name, i] of r.smaller) coarser[name] = { limitBytes: maxFileBytes, ...SMALLER[name][i] };
          // A library out of reach is said once, by the views
          if (!(r.retry && retry)) for (const [name, why] of r.failed) modelErrors.push(`Couldn't export ${modelFileName(name)}: ${why}`);
          if (!r.retry) inputs[MODEL_INPUTS] = preparedModel.inputs;
          retry ||= r.retry;
        }
      }
    }
    const sheets = [...tree.keys()].filter((p) => kindOf(p) === "schematic");
    const schFiles: Record<string, Uint8Array> = {};
    for (const [p, d] of tree) if (kindOf(p) === "schematic" || p === `${meta.name}.kicad_pro`) schFiles[p] = d;
    const sch = await this.jobs.schExport({ files: schFiles, root: meta.root, exportKind: "plot", options: { format: "svg", pages: "1" } });
    const page = sch.ok ? sch.files?.[0] : undefined;
    if (page) files.set(RENDER_FILES.schematic, svg(page.data));
    else errors.push(`the schematic: ${reason(sch)}`);
    try {
      const r = await this.jobs.pinMap({
        schematic: { files: schFiles, root: meta.root, seq: state.schematic },
        board: state.board !== null && pcb ? { pcb, pro: tree.get(`${meta.name}.kicad_pro`) ?? null, stem: meta.name } : null,
        modules: await chipFiles(await other.list(MODULES_DIR), other),
      });
      if ("unusable" in r) errors.push(`the pin map: ${r.unusable}`);
      else if (r.chips.length) {
        const { chips } = r;
        const map: PinMap = { format: "sharedcopper-pin-map", version: 1, project: this.title(id), revision: { schematic: state.schematic, board: state.board }, chips };
        files.set(PIN_MAP_FILES.header, utf8.encode(header(map)));
        files.set(PIN_MAP_FILES.json, utf8.encode(`${JSON.stringify(map, null, 2)}\n`));
      }
    } catch (e) {
      errors.push(`the pin map: ${(e as Error).message}`);
    }
    return {
      files,
      summary: { board, ...(models ? { models } : {}), sheets: sheets.length },
      errors,
      modelErrors,
      ...(retry ? { retry } : {}),
      inputs,
      kept,
      ...(Object.keys(coarser).length ? { coarser } : {}),
    };
  }

  /** Run @a f with the project's documents open. */
  private async withDocs<T>(id: string, f: (d: Docs) => T | Promise<T>): Promise<T> {
    const meta = this.projects.meta(id);
    const leases: DocLease[] = [];
    try {
      const sch = await this.host.acquire(`${SCH_DOC_PREFIX}${id}`);
      if (!sch) throw new Error(`project ${id} has no schematic`);
      leases.push(sch);
      let board: DocLease | null = null;
      if (meta.board) {
        board = await this.host.acquire(meta.board);
        if (!board) throw new Error(`project ${id}: its board ${meta.board} is missing`);
        leases.push(board);
      }
      return await f({ meta, sch: sch.doc, board: board?.doc ?? null });
    } finally {
      for (const l of leases) l.release();
    }
  }

  private stateOf(id: string, d: Docs): GitState {
    return { schematic: d.sch.seq, board: d.board?.seq ?? null, imports: this.projects.importCount(id) };
  }

  /** The project's state now. (Libraries being edited are written first: their files are part of it.) */
  async state(id: string) {
    await this.projects.settleLibraries(id);
    return this.withDocs(id, (d) => this.stateOf(id, d));
  }

  /** The project now, for its thumbnail (thumbnails.ts): its state, the schematic's symbols at that state (the core's
   *  item rows of class SCH_SYMBOL), and its files there (tree()). */
  async snapshot(id: string): Promise<{ state: GitState; symbols: ItemRow[]; tree: Map<string, Uint8Array> }> {
    const { state, symbols } = await this.withDocs(id, (d) => ({ state: this.stateOf(id, d), symbols: d.sch.items().filter((i) => i.class === "SCH_SYMBOL") }));
    return { state, symbols, tree: await this.tree(id, state) };
  }

  initial(id: string) {
    return this.withDocs(id, ({ meta, sch, board }) => {
      const state: GitState = { schematic: 0, board: board && !this.projects.imports(id).some((r) => addsBoard(r.files)) ? 0 : null, imports: 0 };
      const name = sch.names().find((n) => n.seq === 0)?.name ?? board?.names().find((n) => n.seq === 0)?.name;
      return { state, plan: uploadCommit({ state, at: meta.createdAt, by: meta.uploadedBy, title: meta.title || meta.name, name }) };
    });
  }

  steps(id: string, from: GitState, to: GitState): Promise<GitStep[]> {
    return this.withDocs(id, ({ sch, board }) => {
      const versions = (s: DocSession | null, doc: GitVersion["doc"], a: number | null, b: number | null): GitVersion[] =>
        s && a !== null && b !== null
          ? s.versions(a, b).map((v) => ({ doc, seq: v.seq, at: v.at, author: v.author, summary: v.summary, ...(v.name ? { name: v.name } : {}) }))
          : [];
      const imports: GitImport[] = this.projects
        .imports(id)
        .filter((r) => r.n > from.imports && r.n <= to.imports)
        .map((r) => ({ n: r.n, at: r.at, author: r.author, source: r.source, versions: r.versions, seqsBefore: r.seqsBefore, files: r.files.map((f) => ({ path: f.path, action: f.action })) }));
      return timeline(from, versions(sch, "schematic", from.schematic, to.schematic), versions(board, "board", from.board ?? 0, to.board), imports);
    });
  }

  /** The project as it was at every version and import, from its upload on, and when each was made. */
  private async timeline(id: string): Promise<{ state: GitState; at: number }[]> {
    const first = await this.initial(id);
    return [{ state: first.state, at: first.plan.at }, ...(await this.steps(id, first.state, await this.state(id)))];
  }

  /** The project as it was when version @a seq of its @a doc was made, and when that was. Null: there's no such version. */
  async stateAt(id: string, doc: GitVersion["doc"], seq: number): Promise<{ state: GitState; at: number } | null> {
    const then = (await this.timeline(id)).find((s) => s.state[doc] === seq);
    return then ? { state: then.state, at: then.at } : null;
  }

  /** What files brought into the project may have been made from (Update Files…): the project as it is now, and at each
   *  of its named versions, the newest first. */
  async bases(id: string) {
    const steps = await this.timeline(id);
    const names = (await this.names(id)).flatMap(({ doc, seq, name }) => {
      const then = steps.find((s) => s.state[doc] === seq);
      return then ? [{ doc, seq, name, state: then.state, at: then.at }] : [];
    });
    return { now: steps.at(-1)!.state, names: names.sort((a, b) => b.at - a.at) };
  }

  /** The project now, and as it was when each of its named versions got its name, the newest first: with a named board, the
   *  schematic as it was then. That may be later than the board's version: what a chip's pins are planned for changes the
   *  schematic alone. */
  async whenNamed(id: string) {
    const steps = await this.timeline(id);
    const names = (await this.names(id)).flatMap(({ doc, seq, name, at }) => {
      const all = steps.filter((s) => s.state[doc] === seq);
      const then = all.filter((s) => s.at <= at).at(-1) ?? all[0];
      return then ? [{ doc, name, state: then.state, at: then.at }] : [];
    });
    return { now: steps.at(-1)!.state, names: names.sort((a, b) => b.at - a.at) };
  }

  /** The project's files at @a state, in this KiCad's own format, and which of them are its sheets (Make a Copy). */
  async files(id: string, state: GitState): Promise<{ files: Map<string, Uint8Array>; sheets: Set<string> }> {
    const files = new Map(await this.projects.filesAt(id, state.imports));
    return this.withDocs(id, ({ meta, sch, board }) => {
      const boardPro = board && state.board !== null ? board.projectFileAt(state.board) : null;
      const sheets = this.projects.sheetFiles(sch, boardPro, state.schematic);
      for (const [p, text] of Object.entries(sheets)) files.set(p, utf8.encode(text));
      if (board && state.board !== null) files.set(`${meta.name}.kicad_pcb`, board.save(state.board).data);
      this.customRules(files, meta, boardPro);
      return { files, sheets: new Set(Object.keys(sheets).filter((p) => p.endsWith(".kicad_sch"))) };
    });
  }

  /** The custom rules the board holds (rules.ts) as <name>.kicad_dru. */
  private customRules(files: Map<string, Uint8Array>, meta: ProjectMeta, boardPro: Uint8Array | null) {
    const rules = boardPro ? splitRules(this.core, boardPro).rules : null;
    const dru = `${meta.name}.kicad_dru`;
    if (rules) files.set(dru, utf8.encode(rules));
    else if (rules === "") files.delete(dru);
  }

  models(id: string, state: GitState): Set<string> {
    return this.projects.modelsAt(id, state.imports);
  }

  names(id: string): Promise<GitName[]> {
    return this.withDocs(id, ({ sch, board }) => [
      ...sch.names().map((n) => ({ doc: "schematic" as const, ...n })),
      ...(board?.names().map((n) => ({ doc: "board" as const, ...n })) ?? []),
    ]);
  }

  /** Each document's files at a seq, saved for KiCad 10.0 (the last one kept). A schematic's .kicad_pro takes
   *  the board's sections from @a boardPro (the board's project file at the state's board version). */
  private async exportDoc(meta: ProjectMeta, doc: "schematic" | "board", s: DocSession, seq: number, boardPro: Uint8Array | null = null): Promise<Map<string, Uint8Array>> {
    const proKey = boardPro ? createHash("sha256").update(boardPro).digest("hex") : "";
    const hit = this.exported.get(s.id);
    if (hit?.seq === seq && hit.proKey === proKey) return hit.files;
    const files = new Map<string, Uint8Array>();
    if (doc === "schematic") {
      const r = s.exportSchematicAt(seq, GIT_TARGET, boardPro);
      if (!r.ok) {
        const lost = r.entries.map((e) => `${e.feature}${e.count > 1 ? ` (${e.count})` : ""}`).join(", ");
        throw new GitError(`SharedCopper can't export schematic version ${seq} for ${TARGET_NAME}${lost ? ` without losing ${lost}` : `: ${r.error ?? "the export failed"}`}. ${NATIVE}`);
      }
      for (const [path, text] of Object.entries(r.files)) files.set(path, utf8.encode(text));
    } else {
      const saved = s.save(seq);
      const r = await this.jobs.exportOlder({ pcb: saved.data, pro: s.projectFileAt(seq), stem: s.name, target: GIT_TARGET, force: false });
      if (!r.report.ok || !r.data)
        throw new GitError(`SharedCopper can't export PCB version ${seq} for ${TARGET_NAME}: ${r.report.error ?? "the export refused it"}. ${NATIVE}`);
      files.set(`${meta.name}.kicad_pcb`, r.data);
    }
    // Kept only while the document is open (its close drops the entry)
    if (this.host.peek(s.id) === s) this.exported.set(s.id, { seq, proKey, files });
    return files;
  }

  async tree(id: string, state: GitState) {
    const tree = new Map(await this.projects.filesAt(id, state.imports));
    return this.withDocs(id, async ({ meta, sch, board }) => {
      const boardPro = board && state.board !== null ? board.projectFileAt(state.board) : null;
      for (const [p, d] of await this.exportDoc(meta, "schematic", sch, state.schematic, boardPro)) tree.set(p, d);
      if (board && state.board !== null) for (const [p, d] of await this.exportDoc(meta, "board", board, state.board)) tree.set(p, d);
      this.customRules(tree, meta, boardPro);
      return tree;
    });
  }

  /** The project's state right after import @a n. */
  private importedState(id: string, n: number): GitState {
    const { versions, seqsBefore, files } = this.projects.imports(id).find((r) => r.n === n)!;
    return { schematic: versions.schematic ?? seqsBefore.schematic, board: versions.board ?? seqsBefore.board ?? (addsBoard(files) ? 0 : null), imports: n };
  }

  importOf(id: string, state: GitState) {
    const r = this.projects.imports(id).find((x) => x.n === state.imports);
    if (!r || !sameState(this.importedState(id, r.n), state)) return null;
    return { before: { ...r.seqsBefore, imports: r.n - 1 }, at: r.at, author: r.author, source: r.source };
  }

  /** Everything after @a state, one line per version. */
  private newer(id: string, { sch, board }: Docs, state: GitState) {
    const lines = sch.versions(state.schematic, sch.seq).map((v) => versionLine("schematic", v));
    if (board && state.board !== null) lines.push(...board.versions(state.board, board.seq).map((v) => versionLine("PCB", v)));
    const imports = this.projects.imports(id).filter((r) => r.n > state.imports && !r.versions.schematic && !r.versions.board);
    lines.push(...imports.map((r) => `files updated by ${r.author}${r.source ? ` (${r.source})` : ""}`));
    return lines;
  }

  async importPush(id: string, push: PushInput): Promise<PushOutcome> {
    await this.projects.settleLibraries(id);
    return this.withDocs(id, (d) => this.importPushNow(id, d, push));
  }

  private async importPushNow(id: string, d: Docs, push: PushInput): Promise<PushOutcome> {
    const { meta } = d;
    const reject = (...lines: string[]) => ({ ok: false as const, lines });
    const sha = push.sha.slice(0, 12);

    // What changed here since the state the push builds on is merged with it (projects.ts importNow). One that changes
    // only other files (README.md, docs/: B3d) is taken whatever the live state, as a commit of the state it builds on
    // (the live edits become a commit on top of it)
    const others = push.opaque.length
      ? [`  kept as they are: ${push.opaque.slice(0, 5).join(", ")}${push.opaque.length > 5 ? `, and ${push.opaque.length - 5} more` : ""}`]
      : [];

    // Every changed project path must be a file of the project that B3a keeps at that path
    const problems: string[] = [];
    const removedFiles: string[] = [];
    for (const path of [...push.changed.keys(), ...push.removed]) {
      const kind = kindOf(path);
      const removed = !push.changed.has(path);
      if (kind === "project" && path !== `${meta.name}.kicad_pro`) problems.push(`${path}: wrong project file; this project uses ${meta.name}.kicad_pro.`);
      else if (kind === "board" && path !== `${meta.name}.kicad_pcb`) problems.push(`${path}: wrong PCB file; this project uses ${meta.name}.kicad_pcb.`);
      else if (removed && (kind === "project" || kind === "board")) problems.push(`${path}: required project file; can't be deleted.`);
      else if (removed && kind !== "schematic") removedFiles.push(path);
    }
    if (problems.length)
      return reject(
        "SharedCopper can't accept this push:",
        ...problems.map((p) => `  ${p}`),
        FIX,
      );

    // The project's files after the import must be exactly the pushed tree's
    const pushed = new Set(push.paths);
    // (Gone here too, since)
    const here = (p: string) => meta.files.some((f) => f.path === p);
    const gone = removedFiles.filter((p) => !here(p));
    const remove = removedFiles.filter(here);
    const check = (result: ImportResult | null) => {
      const expected = new Set(push.oldPaths);
      for (const p of gone) expected.delete(p);
      if (result?.sheets) {
        for (const p of [...expected]) if (kindOf(p) === "schematic") expected.delete(p);
        for (const p of result.sheets) expected.add(p);
      }
      for (const f of result?.files ?? []) {
        if (f.action === "removed") expected.delete(f.path);
        else expected.add(f.path);
      }
      const lines: string[] = [];
      const unexpected = [...pushed].filter((p) => !expected.has(p)).sort();
      const missing = [...expected].filter((p) => !pushed.has(p)).sort();
      for (const p of unexpected) {
        // A file B3a keeps elsewhere: one sent by its name alone is the project's one file of that name
        const there = missing.find((e) => posix.basename(e) === posix.basename(p));
        lines.push(
          kindOf(p) === "schematic" ? `${p}: unused schematic file. Reference it from a sheet or remove it.`
          : there ? `${p}: this project keeps ${posix.basename(p)} at ${there}. Move it there.`
          : `${p}: SharedCopper can't keep a file at this path. Remove it.`,
        );
      }
      for (const p of missing.filter((m) => !unexpected.some((u) => posix.basename(u) === posix.basename(m))))
        lines.push(kindOf(p) === "schematic" ? `${p}: deleted, but still referenced by a schematic sheet. Restore it or remove that sheet.` : `${p}: git push can't delete this file. Restore it.`);
      if (lines.length)
        throw new ImportError(422, ["SharedCopper can't accept this push:", ...lines.map((l) => `  ${l}`), ...(result?.warnings ?? []).map((w) => `  warning: ${w}`), FIX].join("\n"));
    };

    const nothing = !push.changed.size && !remove.length;
    if (nothing) {
      // A commit that changes no file (or only deletes sheets, which needs a sheet edit as well)
      try {
        check(null);
      } catch (e) {
        return reject(...(e as ImportError).message.split("\n"));
      }
      return {
        ok: true,
        state: push.base,
        lines: push.opaque.length ? [`SharedCopper: ${sha} changes only files outside the KiCad project; nothing to import.`, ...others] : [`SharedCopper: ${sha} has no file changes; nothing to import.`],
      };
    }

    let result: ImportResult;
    let newer: string[] = [];
    // (Not a mirror's commits: nobody waits for an answer to those in a terminal)
    const git = push.via === "git push";
    try {
      result = await this.projects.importFiles(id, {
        files: push.changed,
        remove,
        base: { schematic: push.base.schematic, ...(push.base.board !== null ? { board: push.base.board } : {}), imports: push.base.imports },
        source: `${push.via} ${sha}`,
        author: push.author,
        accept: (r) => {
          check(r);
          // (Nothing can change until the import is in)
          newer = this.newer(id, d, push.base);
        },
      });
    } catch (e) {
      if (!(e instanceof ImportError)) throw e;
      const conflicts = e.status === 409 ? (e.body.conflicts as ImportResult["conflicts"]) : null;
      if (conflicts) {
        const lines = [
          ...[...(conflicts.schematic ?? []).map((c) => ["schematic", c] as const), ...(conflicts.board ?? []).map((c) => ["PCB", c] as const)].map(
            ([doc, c]) => `${c.label}: ${c.by ? versionLine(doc, c.by) : `${c.reason} in the ${doc}`}`,
          ),
          ...(conflicts.files ?? []).map((f) => `${f.path}: updated by ${f.by.author}`),
        ];
        const shown = lines.slice(0, 5).map((l) => `  ${l}`);
        return { ...reject("SharedCopper has newer changes to the same items:", ...shown, ...(lines.length > 5 ? [`  and ${lines.length - 5} more`] : []), ...(git ? ["Run git pull, resolve any conflicts, and push again."] : [])), conflict: true };
      }
      const lines = e.message.split("\n");
      return reject(...(lines[0].startsWith("SharedCopper") ? lines : [`SharedCopper can't import this push: ${e.message}${/[.?!]$/.test(e.message) ? "" : "."}`, "Fix the files, commit, and push again."]));
    }
    const made = [
      ...(result.versions.schematic !== undefined ? [`schematic version ${result.versions.schematic}`] : []),
      ...(result.versions.board !== undefined ? [`PCB version ${result.versions.board}`] : []),
    ];
    const newBoard = addsBoard(result.files);
    if (newBoard) made.push("a PCB");
    const files = result.files.filter((f) => f.action !== "unchanged" && f.kind !== "board").length;
    if (files) made.push(`${files} library, settings, or 3D model file${files === 1 ? "" : "s"}`);
    return {
      ok: true,
      state: this.importedState(id, result.import!),
      lines: [
        `SharedCopper: imported ${sha}: ${listText(made)}.`,
        ...(newer.length ? [git ? "SharedCopper: merged with changes made since your last pull:" : "SharedCopper: merged with changes made here since:", ...newer.slice(0, 5).map((l) => `  ${l}`), ...(newer.length > 5 ? [`  and ${newer.length - 5} more`] : []), ...(git ? ["Run git pull to update your local copy."] : [])] : []),
        ...result.warnings.map((w) => `  warning: ${w}`),
        ...others,
      ],
    };
  }
}
