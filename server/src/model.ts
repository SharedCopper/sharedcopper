// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a collaborative document is made of, for the session (session.ts): how the core loads it from
// a canonical save, saves it, applies op groups and frees it. One interface, three KiCad models: a
// board (one .kicad_pcb; core-harness/src/collab.h), a project's schematic (the whole sheet
// hierarchy; core-harness/src/sch_collab.h), and a library (core-harness/src/sym_library.h). The
// session's rules (seq, validation, journal, merge, broadcast, presence) are the same for all three
// (docs/design/collab-protocol.md).

import type { KiCadCore } from "./core.ts";
import { settingName, type ItemChange } from "./history.ts";
import type { LibraryPath } from "./library-docs.ts";

export type DocKind = "board" | "schematic" | "library";

export interface DocModel {
  readonly kind: DocKind;
  /** Load a canonical save (or the file as uploaded) into the core; returns a handle. A board's
   *  save holds no project settings: @a pro is its project file at that point (default: the
   *  upload's). */
  load(data: Uint8Array, name: string, pro?: Uint8Array | null): number;
  /** The document as every copy saves it (the canonical save). */
  save(h: number): Uint8Array;
  /** Apply ops atomically (core JSON in and out: {ok, ops} | {ok: false, error}). */
  apply(h: number, opsJson: string, capture: boolean): string;
  /** One item as the core holds it now (its parent sheet, for a schematic item), or null if absent. */
  /** `fp`: a hash of KiCad's s-expression of the item, what "the same item" means across handles (a
   *  board item's protobuf state also carries the id of the board it was loaded into). */
  stateOf(h: number, kiid: string): { state: string; fp?: string; parent?: string; files?: Record<string, string> } | null;
  /** Every item an op can name (not the pseudo items), in the document's order. */
  items(h: number): ItemRow[];
  /**
   * What tells two copies of an item apart (history, B1b): "" if absent. A board item's is KiCad's
   * s-expression of it, hashed: its protobuf state cannot be compared across separately loaded copies
   * (some footprint sub-items get a new UUID on every load).
   */
  fingerprint(h: number, kiid: string): string;
  /** The item as the history shows it: KiCad class, a label, its bounding box and net (boards). */
  info(h: number, kiid: string): ItemSummary | null;
  /** The item an op would name for @a kiid: a pad's footprint, a field's symbol; itself if it is one, or isn't there. */
  topOf(h: number, kiid: string): string;
  /** What changed from one state of an item to another (an op's states), as KiCad names its properties. */
  changes(h: number, before: string, after: string): ItemChange[];
  free(h: number): void;
}

/** An item as the history lists it (DiffItem's fields). */
export interface ItemSummary {
  type: string;
  label: string;
  /** KiCad's GetBoundingBox(), nm. */
  bbox?: [number, number, number, number];
  net?: string;
  /** The sheet file a schematic's item is on. */
  sheet?: string;
}

/** The core's itemInfo (core-harness/src/collab.cpp ItemInfo), as far as the history reads it. */
interface CoreItemInfo {
  type: string;
  class: string;
  reference?: string;
  net?: string;
  layer?: string;
  bbox: [number, number, number, number];
  /** A footprint's, of one of its parts. */
  parent?: string;
}

const labelOf = (i: CoreItemInfo) => {
  if (i.class === "FOOTPRINT") return i.reference || "Footprint";
  if (i.class === "ZONE") return `Zone${i.net ? ` · ${i.net}` : ""}${i.layer ? ` · ${i.layer}` : ""}`;
  return `${i.type}${i.net ? ` · ${i.net}` : ""}`;
};

/** An item as the core lists it: its KIID, KiCad class, sheet file (a schematic) and reference. */
export interface ItemRow {
  kiid: string;
  class: string;
  parent?: string;
  ref?: string;
  /** Position and box (nm). */
  x?: number;
  y?: number;
  bbox?: [number, number, number, number];
  /** A schematic symbol's unit's pins, and whether it's a power symbol (core-harness/src/sch_collab.h SchListItems). */
  pins?: number;
  power?: boolean;
}

/** The pseudo item holding the document's .kicad_pro (core-harness/src/project_file.h). */
export const PROJECT_FILE_KIID = "project-file";

/** Board Setup's pieces of a board's .kicad_pro (core-harness/src/board_setup.h); "net-settings" and
 *  "text-variables" are the schematic's too (project_pieces.h). */
export const PROJECT_PIECE_KIIDS = new Set([
  "net-settings",
  "text-variables",
  "board-mask-paste",
  "board-defaults",
  "board-formatting",
  "board-constraints",
  "board-sizes",
  "board-zones",
  "board-teardrops",
  "board-tuning",
  "board-severities",
  "board-drc-exclusions",
  "design-rules",
  "board-via-stacks",
  "board-tuning-profiles",
  "board-component-classes",
  "board-layer-pairs",
  "board-layer-presets",
  "board-viewports",
  // (the page's drawing sheet; its paper and title block are in the board file)
  "board-page",
  // (their net classes; their nets and pads are in the board file)
  "board-net-chains",
  "board-bom-presets",
]);

/** Board Setup's pieces kept in the board file (core-harness/src/board_file_setup.h), in the order the
 *  core applies them: an imported board's are compared and applied as its items are. */
export const BOARD_FILE_PIECE_KIIDS = ["board-stackup", "board-layers", "board-finish", "board-mask-paste", "board-drill-chart", "board-formatting", "board-zones", "board-embedded-files", "board-page", "board-net-chains", "board-origins", "board-variants"];

/** A board: the .kicad_pcb bytes, saved with the tracks in reload order (collabSave). */
export class BoardModel implements DocModel {
  readonly kind = "board" as const;
  private readonly core: KiCadCore;
  private readonly pro: Uint8Array | null;

  constructor(core: KiCadCore, pro: Uint8Array | null) {
    this.core = core;
    this.pro = pro;
  }

  load(data: Uint8Array, name: string, pro?: Uint8Array | null) {
    return this.core.loadBoardNamed(data, pro === undefined ? this.pro : pro, name);
  }

  save(h: number) {
    return this.core.collabSave(h);
  }

  apply(h: number, opsJson: string, capture: boolean) {
    return this.core.collabApply(h, opsJson, capture);
  }

  stateOf(h: number, kiid: string) {
    return JSON.parse(this.core.collabStateOf(h, kiid)) as { state: string; fp?: string } | null;
  }

  items(h: number) {
    return [
      ...BOARD_FILE_PIECE_KIIDS.map((kiid) => ({ kiid, class: "BOARD_SETUP" })),
      ...(JSON.parse(this.core.listItems(h, "*", 0)) as ItemRow[]),
    ];
  }

  fingerprint(h: number, kiid: string) {
    return this.core.collabFingerprint(h, kiid);
  }

  info(h: number, kiid: string): ItemSummary | null {
    const setting = settingName(kiid);
    if (setting) return { type: "SETTING", label: setting };
    const i = JSON.parse(this.core.itemInfo(h, kiid)) as CoreItemInfo | null;
    if (!i) return null;
    return { type: i.class, label: labelOf(i), bbox: i.bbox, ...(i.net !== undefined ? { net: i.net } : {}) };
  }

  topOf(h: number, kiid: string) {
    return (JSON.parse(this.core.itemInfo(h, kiid)) as CoreItemInfo | null)?.parent ?? kiid;
  }

  changes(h: number, before: string, after: string) {
    return JSON.parse(this.core.itemChanges(h, before, after)) as ItemChange[];
  }

  free(h: number) {
    this.core.freeBoard(h);
  }
}

const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder();

/** A schematic save: every sheet file of the hierarchy, {"<path in the project>": text}. */
export type SheetFiles = Record<string, string>;

export const encodeSheets = (files: SheetFiles) => utf8.encode(JSON.stringify(files));
export const decodeSheets = (data: Uint8Array) => JSON.parse(fromUtf8.decode(data)) as SheetFiles;

/**
 * A project's schematic: its sheet files (the document) loaded with the rest of the project KiCad
 * reads for it (the .kicad_pro, library tables, project libraries, settings), which change only
 * when files are imported (B3a: setProjectFiles). A save's sheet files (and its .kicad_pro) replace
 * the project's ones of the same path.
 */
export class SchematicModel implements DocModel {
  readonly kind = "schematic" as const;
  private readonly core: KiCadCore;
  /** The project's files, by path (not its board): as uploaded, or as last imported. */
  private projectFiles: Record<string, Uint8Array>;
  /** The root sheet's path. */
  readonly root: string;

  constructor(core: KiCadCore, projectFiles: Record<string, Uint8Array>, root: string) {
    this.core = core;
    this.projectFiles = projectFiles;
    this.root = root;
  }

  /** The project's files changed (an import): later loads and jobs read these. */
  setProjectFiles(files: Record<string, Uint8Array>) {
    this.projectFiles = files;
  }

  /** The project's files as this model loads them. */
  files() {
    return this.projectFiles;
  }

  /** Load a save (encodeSheets); an empty one ({}) loads the sheets as uploaded. */
  load(data: Uint8Array) {
    const files: Record<string, Uint8Array> = { ...this.projectFiles };
    for (const [path, text] of Object.entries(decodeSheets(data))) files[path] = utf8.encode(text);
    return this.core.schLoad(files, this.root);
  }

  save(h: number) {
    return utf8.encode(this.core.schCollabSave(h));
  }

  /** What a job loads for the document now: the project's files with the save's in place. */
  jobFiles(h: number) {
    const files: Record<string, Uint8Array> = { ...this.projectFiles };
    for (const [path, text] of Object.entries(decodeSheets(this.save(h)))) files[path] = utf8.encode(text);
    return { files, root: this.root };
  }

  apply(h: number, opsJson: string, capture: boolean) {
    return this.core.schCollabApply(h, opsJson, capture);
  }

  stateOf(h: number, kiid: string) {
    return JSON.parse(this.core.schCollabStateOf(h, kiid)) as { state: string; fp?: string; parent: string; files?: Record<string, string> } | null;
  }

  items(h: number) {
    return JSON.parse(this.core.schListItems(h, "", 0)) as ItemRow[];
  }

  /** The item's state (the core has no fingerprint for schematic items; symbols' s-expression states
   *  and the protobuf of the rest compare across loads, as sch-collab's smoke test checks). */
  fingerprint(h: number, kiid: string) {
    return this.stateOf(h, kiid)?.state ?? "";
  }

  info(h: number, kiid: string): ItemSummary | null {
    const setting = settingName(kiid);
    if (setting) return { type: "SETTING", label: setting };
    const i = JSON.parse(this.core.schItemInfo(h, kiid)) as { type: string; label: string; bbox: [number, number, number, number]; parent: string } | null;
    return i && { type: i.type, label: i.label, bbox: i.bbox, sheet: i.parent };
  }

  topOf(h: number, kiid: string) {
    return (JSON.parse(this.core.schItemInfo(h, kiid)) as { kiid?: string } | null)?.kiid ?? kiid;
  }

  changes(h: number, before: string, after: string) {
    return JSON.parse(this.core.schItemChanges(h, before, after)) as ItemChange[];
  }

  free(h: number) {
    this.core.schFree(h);
  }
}

/** Released KiCad's file format, which a library is written in when that loses nothing. */
const RELEASED = "10.0";

/** What a library's files are written as. */
export interface LibraryExport {
  files: Map<string, Uint8Array>;
  /** What keeps some of it in this KiCad's own format, which released KiCad can't open ([]: nothing, it opens). */
  newer: string[];
}

interface LibraryCalls {
  load: (json: string) => number;
  loadLike: (live: number, json: string) => number;
  error: () => string;
  free: (h: number) => void;
  save: (h: number) => string;
  apply: (h: number, opsJson: string, capture: boolean) => string;
  stateOf: (h: number, kiid: string) => string;
  items: (h: number) => string;
  edit: (h: number, json: string) => string;
}

/**
 * A library: one file, or a folder of them. Its save holds the files' text and the KIIDs that KiCad's files don't
 * have. What reads or writes the project's files is library-docs.ts.
 */
export abstract class LibraryModel implements DocModel {
  readonly kind = "library" as const;
  protected readonly core: KiCadCore;
  private readonly calls: LibraryCalls;

  constructor(core: KiCadCore, calls: LibraryCalls) {
    this.core = core;
    this.calls = calls;
  }

  /** What the core reads the library's files as. */
  protected json(files: Map<string, Uint8Array>): string {
    return JSON.stringify({ files: Object.fromEntries([...files].map(([name, data]) => [name, fromUtf8.decode(data)])) });
  }

  /** The library's files for the project, which has @a now: as released KiCad reads them, or in this KiCad's format
   *  where they use something released KiCad doesn't have. */
  abstract toFiles(h: number, now: Map<string, Uint8Array>): LibraryExport;

  private opened(h: number) {
    if (!h) throw new Error(this.calls.error());
    return h;
  }

  /** The library's files, by their names in it, as a new document; throws KiCad's message. */
  fromFiles(files: Map<string, Uint8Array>) {
    return this.opened(this.calls.load(this.json(files)));
  }

  /** The library's files as they are now, their items under the ids document @a live has for them. */
  fromFilesLike(live: number, files: Map<string, Uint8Array>) {
    return this.opened(this.calls.loadLike(live, this.json(files)));
  }

  load(data: Uint8Array) {
    return this.opened(this.calls.load(fromUtf8.decode(data)));
  }

  save(h: number) {
    return utf8.encode(this.calls.save(h));
  }

  apply(h: number, opsJson: string, capture: boolean) {
    return this.calls.apply(h, opsJson, capture);
  }

  stateOf(h: number, kiid: string) {
    return JSON.parse(this.calls.stateOf(h, kiid)) as { state: string; fp?: string; parent: string; files?: Record<string, string> } | null;
  }

  items(h: number) {
    return JSON.parse(this.calls.items(h)) as ItemRow[];
  }

  /** An edit of whole parts, as the library editor's list makes it; the part it made or changed is `kiid`. */
  edit(h: number, e: { op: "paste"; text: string } | { op: "rename"; kiid: string; name: string } | { op: "delete" | "copy"; kiid: string }) {
    return JSON.parse(this.calls.edit(h, JSON.stringify(e))) as { ok: boolean; error?: string; kiid?: string; text?: string };
  }

  fingerprint(h: number, kiid: string) {
    return this.stateOf(h, kiid)?.fp ?? "";
  }

  info(h: number, kiid: string): ItemSummary | null {
    const row = this.items(h).find((r) => r.kiid === kiid);
    return row ? { type: row.class, label: row.ref || row.class } : null;
  }

  topOf(_h: number, kiid: string) {
    return kiid;
  }

  /** (A library's editors have no list of one part's versions yet) */
  changes(): ItemChange[] {
    return [];
  }

  free(h: number) {
    this.calls.free(h);
  }
}

/** A symbol library: one .kicad_sym file, or a .kicad_symdir folder of them. */
class SymbolLibraryModel extends LibraryModel {
  private readonly folder: boolean;

  constructor(core: KiCadCore, folder: boolean) {
    super(core, {
      load: (json) => core.symLibLoad(json),
      loadLike: (live, json) => core.symLibLoadLike(live, json),
      error: () => core.symLibError(),
      free: (h) => core.symLibFree(h),
      save: (h) => core.symLibSave(h),
      apply: (h, ops, capture) => core.symLibApply(h, ops, capture),
      stateOf: (h, kiid) => core.symLibStateOf(h, kiid),
      items: (h) => core.symLibItems(h),
      edit: (h, json) => core.symLibEdit(h, json),
    });
    this.folder = folder;
  }

  protected override json(files: Map<string, Uint8Array>) {
    return JSON.stringify({ ...(JSON.parse(super.json(files)) as object), folder: this.folder });
  }

  toFiles(h: number): LibraryExport {
    type Report = { ok: boolean; files?: Record<string, string>; lossy: boolean; entries: { bucket: string; feature: string }[]; error?: string };
    let r = JSON.parse(this.core.symLibExport(h, RELEASED, false)) as Report;
    const newer = r.ok ? [] : r.entries.filter((e) => e.bucket !== "keep").map((e) => e.feature);
    // (An export that failed for another reason isn't one that lost something)
    if (!r.ok && !newer.length) throw new Error(`the library's export failed: ${r.error}`);
    if (!r.ok) r = JSON.parse(this.core.symLibExport(h, "", false)) as Report;
    if (!r.ok || !r.files) throw new Error(`the library's export failed: ${r.error}`);
    return { files: new Map(Object.entries(r.files).map(([name, text]) => [name, utf8.encode(text)])), newer };
  }
}

/** A footprint library: a .pretty folder, with a file for each footprint. One whose footprint didn't change stays as it
 *  is, byte for byte, and each is written for released KiCad on its own. */
class FootprintLibraryModel extends LibraryModel {
  constructor(core: KiCadCore) {
    super(core, {
      load: (json) => core.fpLibLoad(json),
      loadLike: (live, json) => core.fpLibLoadLike(live, json),
      error: () => core.fpLibError(),
      free: (h) => core.fpLibFree(h),
      save: (h) => core.fpLibSave(h),
      apply: (h, ops, capture) => core.fpLibApply(h, ops, capture),
      stateOf: (h, kiid) => core.fpLibStateOf(h, kiid),
      items: (h) => core.fpLibItems(h),
      edit: (h, json) => core.fpLibEdit(h, json),
    });
  }

  toFiles(h: number, now: Map<string, Uint8Array>): LibraryExport {
    const current = Object.fromEntries([...now].map(([name, data]) => [name, fromUtf8.decode(data)]));
    const r = JSON.parse(this.core.fpLibExport(h, RELEASED, JSON.stringify(current))) as {
      ok: boolean;
      files?: Record<string, string>;
      newer: string[];
      error?: string;
    };
    if (!r.ok || !r.files) throw new Error(`the library's export failed: ${r.error}`);
    return {
      // (The bytes of a file that stays, whatever a text made of them would be)
      files: new Map(Object.entries(r.files).map(([name, text]) => [name, text === current[name] ? now.get(name)! : utf8.encode(text)])),
      newer: r.newer,
    };
  }
}

/** A drawing sheet: one .kicad_wks file, whose format released KiCad has too. */
class DrawingSheetModel extends LibraryModel {
  constructor(core: KiCadCore) {
    super(core, {
      load: (json) => core.wksLoad(json),
      loadLike: (live, json) => core.wksLoadLike(live, json),
      error: () => core.wksError(),
      free: (h) => core.wksFree(h),
      save: (h) => core.wksSave(h),
      apply: (h, ops, capture) => core.wksApply(h, ops, capture),
      stateOf: (h, kiid) => core.wksStateOf(h, kiid),
      items: (h) => core.wksItems(h),
      edit: (h, json) => core.wksEdit(h, json),
    });
  }

  toFiles(h: number): LibraryExport {
    const r = JSON.parse(this.core.wksExport(h)) as { ok: boolean; files?: Record<string, string>; error?: string };
    if (!r.ok || !r.files) throw new Error(`the drawing sheet's export failed: ${r.error}`);
    return { files: new Map(Object.entries(r.files).map(([name, text]) => [name, utf8.encode(text)])), newer: [] };
  }
}

/** The model of a library (library-docs.ts libraryOf()). */
export function libraryModel(core: KiCadCore, library: LibraryPath): LibraryModel {
  switch (library.kind) {
    case "symbols":
      return new SymbolLibraryModel(core, library.folder);
    case "footprints":
      return new FootprintLibraryModel(core);
    case "sheets":
      return new DrawingSheetModel(core);
  }
}
