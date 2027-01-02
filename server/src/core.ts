// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Loads KiCad's wasm core (kicad-web-core.mjs, the same build the browsers run) into this process,
// with the same pinned configuration as the browser Worker and the M0 comparisons.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { withSpokenErrors } from "../../app/src/core-errors.ts";
import { coreModuleArgs } from "./core-log.ts";
import { LIBRARY_MODEL_VARS, LIBRARY_MODELS_DIR, MODEL_SCENES_DIR, THIRD_PARTY, THIRD_PARTY_VARS } from "./models.ts";

/** The Embind surface of kicad-web-core.mjs the server uses (core-harness/src/embind.cpp). */
export interface KiCadCore {
  FS: {
    mkdirTree(path: string): void;
    writeFile(path: string, data: string | Uint8Array): void;
    readFile(path: string): Uint8Array;
    unlink(path: string): void;
    rmdir(path: string): void;
  };
  init(configJson: string): number;
  version(): string;
  setEnv(name: string, value: string): void;
  /** The fonts in KICAD_WEB_FONT_DIRS, one face per line ("file	index	family	style"), as KICAD_WEB_FONT_INDEX reads them. */
  fontIndex(): string;
  loadBoardNamed(pcb: Uint8Array, pro: Uint8Array | null, stem: string): number;
  saveBoard(board: number): Uint8Array;
  /** saveBoard with the tracks in reload order: what every copy of the document saves. */
  collabSave(board: number): Uint8Array;
  /** New KIIDs for items whose KIID another item already has; how many. The same file gives the same ones each time. */
  boardReplaceDuplicateKiids(board: number): number;
  freeBoard(board: number): void;
  stats(board: number): string;
  runDrc(board: number, optsJson: string): string;
  /** Where the board's project is in the core's filesystem: its library table and libraries go there. */
  boardProjectDir(board: number): string;
  /** Drawing sheets (.kicad_wks) were written into the documents' folders. */
  drawingSheetFilesChanged(): void;
  /** The libraries the board's footprints name (core-harness/src/drc_libraries.h). */
  drcLibraryNeeds(board: number, sch: number, libRoot: string): string;
  /** A model file embedded in a footprint or the board (core-harness/src/board_scene.h): JSON {ok, data, error}. */
  boardEmbeddedModel(board: number, footprint: string, name: string): string;
  /** The DRC panel's report of the markers the board has (core-harness/src/pcb_drc.h). */
  pcbDrcRun(board: number, sch: number, optsJson: string): string;
  collabApply(board: number, opsJson: string, capture: boolean): string;
  collabStateOf(board: number, kiid: string): string;
  collabFingerprint(board: number, kiid: string): string;
  /** Items of a class ("*": every item an op can name): [{kiid, class, ref?, ...}] JSON. */
  listItems(board: number, cls: string, limit: number): string;
  itemInfo(board: number, kiid: string): string;
  /** A footprint with its pads and their nets (core-harness/src/footprints.h), or "null". */
  footprintInfo(board: number, kiidOrRef: string): string;
  /** What changed from one state of an item to another: [{name, before, after}] JSON. */
  itemChanges(board: number, before: string, after: string): string;
  /** The editor's edits (core-harness/src/embind.cpp; the browsers' core.worker.ts), each a capturing commit:
   *  `{ok, error?, ops}` JSON. Agents' edits run them on a copy of a board (DocSession.agentEdit). */
  editDelete(board: number, kiidsJson: string): string;
  editSetProps(board: number, kiid: string, valuesJson: string): string;
  editSetFields(board: number, changesJson: string): string;
  editFlip(board: number, kiidsJson: string): string;
  editMoveExact(board: number, kiidsJson: string, optsJson: string): string;
  boardSetItemProperties(board: number, json: string): string;
  /** Fill (or unfill) zones (KIIDs JSON, "[]": all) in a capturing commit: {ok, ops, ms, zones}. */
  zoneFill(board: number, kiidsJson: string, unfill: boolean): string;
  /** The board as a Specctra DSN design (core-harness/src/autoroute.h): {ok, dsn, ignoreClasses,
   *  routable, nets, report, ms} JSON. */
  autorouteExportDsn(board: number, optsJson: string): string;
  /** A router's session applied in one capturing commit: {ok, ops, added, removed, kept, skipped,
   *  unconnected, report, ms} JSON. */
  autorouteImportSes(board: number, ses: string, optsJson: string): string;
  /** The board's mechanical and copper geometry for an MCAD tool (core-harness/src/mcad.h; server/src/mcad/model.ts
   *  McadModel) as JSON {ok, ...}. */
  mcadExport(board: number, optsJson: string): string;
  /** An MCAD tool's changes in one capturing commit: {ok, ops, results, ms} JSON. */
  mcadApply(board: number, changesJson: string): string;
  /** KiCad's "Export for Older KiCad Version": {report (ExportReport JSON), data (file or null)}. */
  exportOlder(board: number, optsJson: string): { report: string; data: Uint8Array | null };
  /** Load a schematic hierarchy from its files (relative path -> bytes); throws KiCad's error. */
  schLoad(files: Record<string, Uint8Array>, root: string): number;
  /** The sheets in hierarchy order (projects.ts SheetInfo[] as JSON). */
  schSheets(sch: number): string;
  schFree(sch: number): void;
  /** An item's properties and fields (core-harness/src/sch_properties.cpp; the app's SchProperties). */
  schItemProperties(sch: number, kiid: string): string;
  /** Set (or add) a symbol's or sheet's field {name, text?, visible?}: {ok, ops}. */
  schEditSetField(sch: number, kiid: string, json: string): string;
  /** Schematic collaboration (core-harness/src/sch_collab.h), as collabApply for a board. */
  schCollabApply(sch: number, opsJson: string, capture: boolean): string;
  schCollabStateOf(sch: number, kiid: string): string;
  /** The top-level items of a sheet file ("": all): [{kiid, class, parent, ref?, ...}] JSON. */
  schListItems(sch: number, file: string, limit: number): string;
  /** A schematic's parts, and one's pins with their functions and nets (core-harness/src/sch_pins.h). */
  schParts(sch: number): string;
  schPartPins(sch: number, ref: string, field: string): string;
  schItemInfo(sch: number, kiid: string): string;
  schItemChanges(sch: number, before: string, after: string): string;
  /** Every sheet file as KiCad saves it now: JSON {"<path in the project>": text}. */
  schCollabSave(sch: number): string;
  /** New KIIDs for items whose KIID another item already has; how many. */
  schReplaceDuplicateKiids(sch: number): number;
  /** KiCad's Export for Older KiCad Version of the schematic now: report + {files}. @a boardProject is the
   *  project's board's .kicad_pro ("" without a board): its sections are the ones exported. */
  schExportOlder(sch: number, target: string, dryRun: boolean, force: boolean, boardProject: string): string;
  /** One .kicad_pro of the schematic's and the board's copies (core-harness/src/project_file.h); "" if
   *  either is not a JSON object. */
  projectFileWithBoard(schematicProject: string, boardProject: string): string;
  /** A .kicad_pro for an older KiCad (a board downloaded without a project): JSON report + {text}. */
  projectFileDowngrade(projectFile: string, target: string): string;
  /** A board's custom rules out of and into its .kicad_pro (core-harness/src/design_rules.h; rules.ts). */
  projectFileSplitRules(projectFile: string): string;
  projectFileWithRules(projectFile: string, rules: string): string;
  /** eeschema's ERC on the schematic now (core-harness/src/sch_erc.h): the report JSON. */
  schErcLibraryNeeds(sch: number, symbolRoot: string, footprintRoot: string): string;
  schErcRun(sch: number, optsJson: string): string;
  /** kicad-cli's `sch export bom` (its options) and `sch export python-bom` (core-harness/src/sch_fields_table.h). */
  schBomJob(sch: number, optionsJson: string): string;
  schBomXml(sch: number): string;
  /** kicad-cli's `pcb export <command>` with its options (core-harness/src/pcb_exports.h): JSON {ok, exitCode, report,
   *  error?, files: [{name, data (base64)}]}. The job may change the board: run it on a copy. */
  pcbExportJob(h: number, command: string, optionsJson: string): string;
  /** A job of a jobset on the board, or on the schematic: JSON {type, settings, libRoot?} / {..., symbolRoot?, footprintRoot?}
   *  -> as pcbExportJob. */
  pcbJobsetJob(h: number, sch: number, jobJson: string): string;
  schJobsetJob(sch: number, jobJson: string): string;
  /** An export's options as a jobset's job: JSON {ok, type, settings, error?}. */
  pcbJobsetSettings(h: number, command: string, optionsJson: string): string;
  schJobsetSettings(sch: number, kind: string, optionsJson: string): string;
  /** The models of a board's footprints as its 3D view finds them (core-harness/src/model_scenes.h): JSON {ok,
   *  error?, projectDir, models: [{reference, model, expanded, path, scene}]}. */
  pcbModels(h: number): string;
  /** kicad-cli's `sch export pdf|svg|dxf|ps|png` and `sch export netlist` (core-harness/src/sch_exports.h). */
  schPlotJob(sch: number, optionsJson: string): string;
  schNetlistJob(sch: number, optionsJson: string): string;
  /** A symbol library as a document (core-harness/src/sym_library.h): 0 when it can't be opened (symLibError()). */
  symLibLoad(json: string): number;
  /** Its changed files, items under the KIIDs the document @a live knows them by. */
  symLibLoadLike(live: number, json: string): number;
  symLibError(): string;
  symLibFree(lib: number): void;
  symLibSave(lib: number): string;
  /** Its files for an older KiCad ("": this one's format): {ok, files?, lossy, entries, error?} JSON. */
  symLibExport(lib: number, target: string, force: boolean): string;
  symLibApply(lib: number, opsJson: string, capture: boolean): string;
  symLibStateOf(lib: number, kiid: string): string;
  symLibItems(lib: number): string;
  /** An edit of whole symbols (new, duplicate, rename, delete, paste): {ok, ops, kiid?, error?} JSON. */
  symLibEdit(lib: number, editJson: string): string;
  /** A footprint library as a document (core-harness/src/fp_library.h), as a symbol library's. */
  fpLibLoad(json: string): number;
  fpLibLoadLike(live: number, json: string): number;
  fpLibError(): string;
  fpLibFree(lib: number): void;
  fpLibSave(lib: number): string;
  /** Its files for an older KiCad, given the files now (@a current: {name: text} JSON), of which the ones that hold their
   *  footprint as it is stay: {ok, files?, newer (the footprints only this KiCad can read), entries, error?} JSON. */
  fpLibExport(lib: number, target: string, current: string): string;
  fpLibApply(lib: number, opsJson: string, capture: boolean): string;
  fpLibStateOf(lib: number, kiid: string): string;
  fpLibItems(lib: number): string;
  fpLibEdit(lib: number, editJson: string): string;
  /** A drawing sheet as a document (core-harness/src/wks_document.h), as a symbol library's. */
  wksLoad(json: string): number;
  wksLoadLike(live: number, json: string): number;
  wksError(): string;
  wksFree(sheet: number): void;
  wksSave(sheet: number): string;
  /** Its file: {ok, files?, error?} JSON. */
  wksExport(sheet: number): string;
  wksApply(sheet: number, opsJson: string, capture: boolean): string;
  wksStateOf(sheet: number, kiid: string): string;
  wksItems(sheet: number): string;
  wksEdit(sheet: number, editJson: string): string;
  /** KiCad's library tables, @a kind symbol or footprint (core-harness/src/lib_tables.h): a table's rows, their text, and
   *  the row KiCad adds for a library at @a uri. */
  libTableRead(kind: string, text: string): string;
  libTableWrite(kind: string, rowsJson: string): string;
  libTableRowFor(kind: string, uri: string): string;
}

/** exportOlder's report (core-harness/src/harness.cpp ExportOlder). */
export interface ExportReport {
  ok: boolean;
  /** Target id ("10.0") and name ("KiCad 10.0"), and its board file version. */
  target: string;
  targetName: string;
  boardVersion: number;
  lossy: boolean;
  blocked: boolean;
  entries: { bucket: "keep" | "lower" | "drop" | "block"; feature: string; detail: string; count: number }[];
  error?: string;
  unsupportedToken?: string;
  ms: number;
}

export interface CoreOptions {
  /** Directory holding the core's .mjs and .wasm (kicad-web-core, kicad-web-core-mcad). */
  coreDir: string;
  /** Directory of .ttf/.otf files (the pinned font set), optional. */
  fontsDir?: string;
  threads?: number;
  /** KiCad's footprint libraries as scripts/fplib/ bundles them, optional: a job worker's DRC compares footprints with
   *  them. */
  fplibDir?: string;
  /** Its symbol libraries as scripts/symlib/ bundles them, optional: ERC compares symbols with them. */
  symlibDir?: string;
  /** Which build: kicad-web-core (the browsers'), or kicad-web-core-mcad (the same with OCCT and the 3D model
   *  exports: the job worker's). */
  build?: "kicad-web-core" | "kicad-web-core-mcad";
}

export async function loadCore(opts: CoreOptions): Promise<KiCadCore> {
  const mod = (await import(pathToFileURL(join(opts.coreDir, `${opts.build ?? "kicad-web-core"}.mjs`)).href)) as {
    default: (arg?: object) => Promise<KiCadCore>;
  };
  // KiCad's own asserts and wx log lines go to stderr; kept out of the server's log unless asked (core-log.ts)
  const core = withSpokenErrors(await mod.default(coreModuleArgs(opts.build ?? "kicad-web-core")));

  const cfg = "/home/web_user/.config/kicad";
  for (const dir of [cfg, `${cfg}/10.99`]) {
    core.FS.mkdirTree(dir);
    core.FS.writeFile(`${dir}/kicad_advanced`, `MaximumThreads=${opts.threads ?? 8}\n`);
    core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
    core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
  }

  if (opts.fontsDir && existsSync(opts.fontsDir)) {
    core.FS.mkdirTree("/fonts");
    for (const f of readdirSync(opts.fontsDir).filter((n) => /\.(ttf|otf)$/i.test(n)))
      core.FS.writeFile(`/fonts/${f}`, readFileSync(join(opts.fontsDir, f)));
    core.setEnv("KICAD_WEB_FONT_DIRS", "/fonts");
  }

  // 3D models (models.ts): KiCad's library models are in one folder, whatever version's variable a board names them
  // by, and the models' scenes in another
  for (const v of LIBRARY_MODEL_VARS) core.setEnv(v, LIBRARY_MODELS_DIR);
  for (const v of THIRD_PARTY_VARS) core.setEnv(v, `${LIBRARY_MODELS_DIR}/${THIRD_PARTY}`);
  core.setEnv("SHAREDCOPPER_3D_SCENES", MODEL_SCENES_DIR);
  // A fixed time in what KiCad writes the time of writing into (the STEP header: KiCad patch 0100), so the same board
  // makes the same file
  core.setEnv("SOURCE_DATE_EPOCH", "0");

  core.init("{}");
  return core;
}
