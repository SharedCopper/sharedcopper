// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The message protocol between the UI thread and the core Worker.
//
// Every message is an Envelope: a numeric id (a request's id is echoed by its response; 0 means
// "no reply wanted" or an unsolicited event), a fully-qualified message type name and a payload.
// This is the shape of KiCad's IPC API envelope (kiapi.common.ApiRequest / ApiResponse: a header
// plus a google.protobuf.Any whose type_url names the message), so the same channel can later carry
// IPC-API protobuf messages: `type` becomes the Any type name (e.g.
// "kiapi.board.commands.GetItems") and `payload` its decoded message, next to our own
// "sharedcopper.*" messages. Names are versioned like protobuf packages.

import type { ApplyOp, AutorouteSwap, AutorouteSwapped, CapturedOp, ErcViolation, ItemState, OpSource, PcbDrcReport } from "./collab/protocol";
import type { GraphicsPreview } from "./convert-formats";
import type { GerberRequests } from "./gerber/types";
import type { LayerPreset } from "./layer-presets";
import type { Circuit, CircuitOptions, ModelEdit, PartModel, PartOf } from "../../plugins/api/src/circuit";
export type { OpSource } from "./collab/protocol";

export interface Envelope<T extends string = string, P = unknown> {
  id: number;
  type: T;
  payload: P;
  /** Set on a response when the request failed: what went wrong, for people, and where in the worker, for us. */
  error?: string;
  stack?: string;
}

/** A failed request's answer: the reason alone in its error, since dialogs show that. */
export const failure = (id: number, type: string, e: unknown): Envelope => {
  const { message, stack } = e as Partial<Error>;
  return { id, type, payload: null, error: message || String(e), ...(stack ? { stack } : {}) };
};

export interface BoardStats {
  [key: string]: unknown;
}

export interface LayerInfo {
  id: number;
  /** The board's name for the layer. */
  name: string;
  /** KiCad's standard name ("F.Cu"); objects use their display name. */
  canonical?: string;
  kind: "copper" | "tech" | "user" | "object";
  /** "#rrggbbaa" from the colour theme. */
  color: string;
  visible: boolean;
  /** Whether hovering the hidden layer can draw it faintly (sharedcopper.viewer.v1.PreviewLayer). */
  preview: boolean;
  /** An object: KiCad's name for it in a project file ("tracks"), and whether KiCad shows it by default. */
  object?: string;
  shownByDefault?: boolean;
}

/** An item a click would consider (KiCad's selection tool: core-harness/src/selection.h). */
export interface HitItem {
  type: string;
  uuid: string;
  /** KiCad class name ("PAD", "PCB_FIELD", "FOOTPRINT", ...). */
  class: string;
  /** KiCad's description of it (what pcbnew's clarification menu lists). */
  text: string;
  /** The top-level item (a pad's or field's footprint, else the item itself) and its type. */
  top: string;
  topType: string;
  /** KiCad class name of the top-level item ("PCB_TRACK", "FOOTPRINT", "ZONE", ...). */
  topClass: string;
  /** The group a click there selects in its place. */
  group?: string;
  layer: number;
  layerName: string;
  net: number;
  netName?: string;
  ref?: string;
  /** [x, y, w, h] in nm. */
  bbox: [number, number, number, number];
}

/**
 * Which canvas a viewer request is for: the board's, the schematic's (a project's sheets), or the symbol editor's
 * (one symbol of a library). Each has its own viewer in the core, its own camera and frames; requests without one
 * are the board's.
 */
export type Surface = "board" | "sch" | "symbol";

/** A symbol as the library's list shows it (sym_library.h SymLibSymbols()). */
export interface LibSymbolRow {
  kiid: string;
  name: string;
  /** The symbol it's derived from (its KIID), or "". */
  parent: string;
  description: string;
  keywords: string;
  units: number;
  /** Each unit's name, as KiCad shows it ("A", or a name of its own). */
  unitNames: string[];
  bodyStyles: number;
  bodyStyleNames: string[];
  power: boolean;
  pins: number;
}

/** An edit of whole symbols, as the symbol editor's library tree makes it. */
export type LibSymbolEdit =
  | { op: "new"; name: string; reference?: string; parent?: string }
  | { op: "duplicate" | "delete"; kiid: string }
  | { op: "rename"; kiid: string; name: string }
  /** As KiCad's clipboard text (EditResult's "text"), and from it. */
  | { op: "copy"; kiid: string }
  | { op: "paste"; text: string };

/** A footprint as the library's list shows it (fp_library.h FpLibFootprints()). */
export interface LibFootprintRow {
  kiid: string;
  name: string;
  description: string;
  keywords: string;
  pads: number;
  /** Surface mount, through hole, or neither ("": KiCad's Other). */
  type: "smd" | "tht" | "";
}

/** An edit of whole footprints, as the footprint editor's library tree makes it. */
export type LibFootprintEdit =
  | { op: "new"; name: string }
  /** One from its file's text, whose name must be free. */
  | { op: "add"; text: string }
  | { op: "duplicate" | "delete"; kiid: string }
  | { op: "rename"; kiid: string; name: string }
  /** As KiCad's clipboard text (EditResult's "text"), and from it. */
  | { op: "copy"; kiid: string }
  | { op: "paste"; text: string };

/** The symbol on the symbol editor's canvas ("": none), and its unit and body style. */
export interface LibSymbolShown {
  kiid: string;
  unit: number;
  bodyStyle: number;
}

export interface LibSymbolDisplay {
  pinTypes?: boolean;
  hiddenPins?: boolean;
  hiddenFields?: boolean;
  pinAltIcons?: boolean;
  /** A derived symbol's pins and graphics dimmed, as its parent's. */
  dimDerived?: boolean;
}

/** A column of the pin table or the pad table, as KiCad has them (core-harness/src/sym_pin_table.h, fp_pads.h). */
export interface TableColumn {
  label: string;
  kind: "text" | "choice" | "length" | "count";
  /** The texts a "choice" cell can have. */
  choices?: string[];
}

/** How the pin table makes its rows. */
export interface SymPinTableView {
  /** Pins with one name share a row. */
  group?: boolean;
  /** The sorting. */
  column?: number;
  ascending?: boolean;
  /** Only the pins of this unit and body style (0: any). */
  unit?: number;
  bodyStyle?: number;
  /** Only these pins (KIIDs; [] for all). */
  only?: string[];
  /** These pins in one row, whatever their names. */
  together?: string[];
}

/** A step of the pin table: it works on copies of the symbol's pins until "apply" (sym_pin_table.h). */
export type SymPinTableStep =
  | ({ op: "open"; kiid: string } & SymPinTableView)
  | ({ op: "view" } & SymPinTableView)
  | { op: "set"; cells: { pins: string[]; column: number; value: string }[] }
  | { op: "add" | "apply" | "close" }
  | { op: "remove"; pins: string[] }
  | { op: "import"; text: string; replace: boolean }
  | { op: "export"; shown: boolean };

export interface SymPinTable {
  ok: boolean;
  error?: string;
  /** What KiCad said about a value or a file. */
  message?: string;
  /** Each row's pins, and the text of each column. */
  rows: { pins: string[]; cells: string[] }[];
  /** All pins, their numbers in short, and the numbers used twice. */
  count: number;
  numbers: string;
  duplicates: string;
  columns?: TableColumn[];
  /** "add": the new pin. */
  added?: string;
  /** "import": pins have rows of their own now. */
  group?: boolean;
  csv?: string;
  /** "apply". */
  ops?: CapturedOp[];
}

/** A step of the pad table: it works on copies of the footprint's pads until "apply" (fp_pads.h). */
export type PadTableStep =
  | { op: "open"; kiid: string; column?: number; ascending?: boolean }
  | { op: "view"; column?: number; ascending?: boolean }
  | { op: "set"; cells: { pads: string[]; column: number; value: string }[] }
  | { op: "add" | "export" | "apply" | "close" }
  | { op: "remove"; pads: string[] }
  | { op: "import"; text: string; replace: boolean };

/** As the pin table (SymPinTable); each row is one pad, and `fixed` are the columns this pad doesn't take. */
export interface PadTable extends Omit<SymPinTable, "rows" | "group"> {
  rows: { pads: string[]; cells: string[]; fixed?: number[] }[];
}

/** A pad and where it is (nm). */
export interface PadAt {
  kiid: string;
  number: string;
  x: number;
  y: number;
}

/** A field in Symbol Properties. */
export interface SymPropertyField {
  /** "" for a field the symbol only inherits. */
  kiid: string;
  name: string;
  text: string;
  visible: boolean;
  nameShown: boolean;
  /** One of KiCad's own (reference, value, ...). */
  mandatory: boolean;
  /** The symbol whose field this shows while this one has none of its own, or "". */
  inheritedFrom: string;
}

export interface SymPinMap {
  name: string;
  footprint: string;
  /** Pads by pin number; a pin without one is on the pad of its own number. */
  pads: Record<string, string>;
}

/** A symbol as Symbol Properties shows it (core-harness/src/sym_properties.h). Lengths in nm. */
export interface SymProperties {
  name: string;
  parent: { kiid: string; name: string } | null;
  /** What a derived symbol could be derived from instead. */
  parents: { kiid: string; name: string }[];
  fields: SymPropertyField[];
  keywords: string;
  keywordsFrom: { name: string; text: string } | null;
  filters: string[];
  filtersFrom: string;
  units: number;
  /** By unit, for the ones that have a name of their own. */
  unitNames: Record<string, string>;
  interchangeable: boolean;
  bodyStyles: "single" | "demorgan" | "custom";
  bodyStyleNames: string[];
  power: "" | "global" | "local";
  excludeFromSim: boolean;
  excludeFromBOM: boolean;
  excludeFromBoard: boolean;
  excludeFromPosFiles: boolean;
  showPinNumbers: boolean;
  showPinNames: boolean;
  pinNamesInside: boolean;
  pinNameOffset: number;
  duplicatePinsAreJumpers: boolean;
  jumperGroups: string[];
  pins: { number: string; name: string; unit: number }[];
  pinMaps: SymPinMap[];
  pinMapsFrom: string;
  embedded: { embedded_fonts: boolean; files: Record<string, { type: string; size: number }> };
}

type SymFieldValues = Partial<Pick<SymPropertyField, "name" | "text" | "visible" | "nameShown">>;

/** Only what was changed: what someone else changed meanwhile stays. */
export type SymPropertyChanges = Partial<Omit<SymProperties, "parent" | "parents" | "fields" | "keywordsFrom" | "filtersFrom" | "pins" | "pinMapsFrom" | "embedded">> & {
  /** A KIID. */
  parent?: string;
  fields?: {
    /** Of its own, or one it inherits (by name), which becomes its own. */
    set?: (SymFieldValues & ({ kiid: string } | { inherited: string }))[];
    add?: SymFieldValues[];
    remove?: string[];
    /** The names of all fields but KiCad's own. */
    order?: string[];
  };
  embedded?: { fonts?: boolean; add?: { name: string; data: string }[]; remove?: string[] };
};

/** What Update Symbol Fields takes from the parent symbol. */
export interface SymFieldUpdate {
  fields: string[];
  removeExtra: boolean;
  text: boolean;
  emptyText: boolean;
  visibility: boolean;
  effects: boolean;
  positions: boolean;
}

/** A step about a symbol as a whole (sym_properties.h). */
export type SymPropertiesStep = { kiid: string } & (
  | { op: "get" | "inherited" | "flatten" }
  | { op: "set"; changes: SymPropertyChanges }
  | { op: "file"; name: string }
  | ({ op: "update" } & SymFieldUpdate)
  | { op: "check"; grid: number }
);

export interface SymPropertiesReply extends Partial<Omit<SymProperties, "parent" | "fields">> {
  ok: boolean;
  error?: string;
  /** Which of the changes was refused. */
  at?: string;
  ops?: CapturedOp[];
  /** "inherited": the parent's name. */
  parent?: SymProperties["parent"] | string;
  fields?: SymPropertyField[] | { name: string; mandatory: boolean }[];
  /** "file": base64. */
  data?: string;
  /** "check": what KiCad's Symbol Checker says. */
  messages?: { info: boolean; text: string }[];
}

export interface LayerChoice {
  id: number;
  name: string;
}

/** A field, as KiCad's Footprint Properties dialog edits it (lengths in nm, from the footprint's anchor). */
export interface FpPropertyField {
  /** "": a new one. */
  kiid: string;
  name: string;
  mandatory: boolean;
  text: string;
  visible: boolean;
  width: number;
  height: number;
  thickness: number;
  italic: boolean;
  layer: number;
  angle: number;
  upright: boolean;
  x: number;
  y: number;
  knockout: boolean;
  mirrored: boolean;
}

/** Offsets in mm, rotations in degrees, opacity from 0 to 1. */
export interface FpModel {
  file: string;
  show: boolean;
  opacity: number;
  offset: [number, number, number];
  scale: [number, number, number];
  rotation: [number, number, number];
}

/** An extruded 3D body: heights in nm, the rest as a model's. */
export interface FpBody extends Omit<FpModel, "file" | "opacity"> {
  height: number;
  standoff: number;
  layer: "auto" | "courtyard" | "fab" | "silkscreen" | "pads";
  /** "": the material's. */
  color: string;
  material: "plastic" | "matte" | "metal" | "copper";
}

/** KiCad's Footprint Properties dialog (core-harness/src/fp_properties.h). Lengths in nm; null: the board's own. */
export interface FpProperties {
  name: string;
  description: string;
  keywords: string;
  height: number;
  fields: FpPropertyField[];
  type: "tht" | "smd" | "";
  boardOnly: boolean;
  excludeFromPosFiles: boolean;
  excludeFromBOM: boolean;
  excludeFromSim: boolean;
  dnp: boolean;
  clearance: number | null;
  solderMaskMargin: number | null;
  solderPasteMargin: number | null;
  /** Percent. */
  solderPasteRatio: number | null;
  zoneConnection: "inherited" | "full" | "thermal" | "none";
  allowMissingCourtyard: boolean;
  allowSolderMaskBridges: boolean;
  netTieGroups: string[];
  duplicatePadsAreJumpers: boolean;
  jumperGroups: string[];
  pads: string[];
  privateLayers: number[];
  /** null: any number of copper layers. */
  stackup: { copper: number; user: number[] } | null;
  usedStackup: { copper: number; user: number[] };
  models: FpModel[];
  body: FpBody | null;
  embedded: SymProperties["embedded"];
  layers: LayerChoice[];
  userLayers: LayerChoice[];
}

/** Only what was changed: what someone else changed meanwhile stays. */
export type FpPropertyChanges = Partial<Omit<FpProperties, "fields" | "pads" | "usedStackup" | "embedded" | "layers" | "userLayers">> & {
  fields?: Partial<FpPropertyField>[];
  removedFields?: string[];
  embedded?: SymPropertyChanges["embedded"];
};

/** The 3D models of a footprint on the board, as their dialog has them (core-harness/src/fp_models.h). */
export type FootprintModels = Pick<FpProperties, "name" | "height" | "models" | "body" | "embedded"> & { reference: string };
export type FootprintModelChanges = Pick<FpPropertyChanges, "models" | "body" | "embedded">;

export interface FpCleanupOptions {
  /** Four lines that form a rectangle become one. */
  rectangles: boolean;
  /** Graphics of no size, and all but one of the same ones, go. */
  redundant: boolean;
  /** Graphics that overlap a pad become part of it. */
  pads: boolean;
}

export type FpPropertiesStep = { kiid: string } & (
  | { op: "get" | "check" }
  | { op: "set"; changes: FpPropertyChanges }
  | { op: "newField"; layer: number; count: number }
  | { op: "file"; name: string }
  | ({ op: "cleanup"; dryRun: boolean } & FpCleanupOptions)
);

/** What KiCad's Footprint Checker found. */
export interface FpViolation {
  severity: "error" | "warning";
  code: string;
  title: string;
  description: string;
  x: number;
  y: number;
  items: { kiid: string; description: string }[];
}

export interface FpPropertiesReply extends Partial<FpProperties> {
  ok: boolean;
  error?: string;
  /** Which of the changes was refused. */
  at?: string;
  ops?: CapturedOp[];
  /** "newField". */
  field?: FpPropertyField;
  /** "file": base64. */
  data?: string;
  /** "check". */
  violations?: FpViolation[];
  /** "cleanup": what it does, or would. */
  items?: { code: string; text: string; kiids: string[] }[];
}

/** A pin, as KiCad's Pin Properties dialog edits it; lengths in nm; orientation, type and shape by index. */
export interface SymPin {
  kiid: string;
  name: string;
  number: string;
  nameSize: number;
  numberSize: number;
  x: number;
  y: number;
  length: number;
  orientation: number;
  type: number;
  shape: number;
  allUnits: boolean;
  allBodyStyles: boolean;
  visible: boolean;
  alternates: { name: string; type: number; shape: number }[];
}

type SymAt = { x: number; y: number };
/** The item under the pointer picked from the clarification menu. */
type SymPick = { choice?: string; more?: boolean };

/** An edit of the selection, or of the item under the pointer (at x, y). */
export type SymEditEvent =
  | ({ op: "rotate"; clockwise: boolean } & Partial<SymAt> & SymPick)
  | ({ op: "mirror"; vertical: boolean } & Partial<SymAt> & SymPick)
  | ({ op: "swap" | "delete" | "align" | "stack" | "unstack" } & Partial<SymAt> & SymPick)
  | ({ op: "push"; what: "length" | "nameSize" | "numberSize" } & Partial<SymAt> & SymPick)
  | { op: "repeat" | "placeEnd" | "moveEnd"; anyway?: boolean }
  | { op: "setProperties"; kiid: string; values: Record<string, string | number | boolean> }
  | { op: "setPin"; kiid: string; values: Partial<SymPin> }
  | ({ op: "cut" } & Partial<SymAt> & SymPick)
  | ({ op: "anchor"; snap: boolean } & SymAt)
  | ({ op: "drawClick"; mods: number; double?: boolean } & SymAt)
  | { op: "drawKey"; key: SymDrawKey }
  | { op: "drawKey"; key: "mode"; mode: PcbArcMode }
  /** The text of the text box just drawn (without one, the box goes). */
  | { op: "drawText"; text?: string }
  | ({ op: "pointUp"; mods: number } & SymAt)
  | ({ op: "corner"; what: "add" | "remove" } & SymAt);

/** The symbol editor's tools that draw a shape click by click (KiCad's EE_GRAPHIC_TOOL). */
export type SymShapeTool = "rectangle" | "circle" | "ellipse" | "arc" | "ellipseArc" | "bezier" | "lines" | "polygon" | "textBox";

/** "back": the last point goes; "posture": an arc the other way round; "cycle": the next arc mode. */
export type SymDrawKey = "finish" | "back" | "posture" | "cycle" | "cancel";

/** What an arc's points keep when one is dragged (KiCad's arc editing mode). */
export type SymArcEditMode = "center" | "endpoints" | "angle";

/** One UI event of the symbol editor's tools (core-harness/src/sym_tools.h). */
/** What a click of the Delete Items tool deletes; without a kiid, nothing is there. */
export interface DeletableItem {
  ok: boolean;
  error?: string;
  kiid?: string;
  locked?: boolean;
}

export type SymToolEvent =
  | { op: "configure"; dragAction?: "select" | "dragSelected" | "dragAny"; filter?: Record<string, boolean>; syncPins?: boolean; /** Edit points show. */ editable?: boolean; /** In nm. */ grid?: number }
  | ({ op: "click" | "disambiguate" | "double" | "dragStart"; mods: number } & SymAt)
  | ({ op: "choose" } & SchSelectionChoice)
  | ({ op: "areaMove" | "areaEnd" } & SymAt)
  | { op: "cancel" | "get" | "moveCancel" | "placeCancel" }
  | { op: "set"; kiids: string[] }
  /** KiCad's Interactive Delete Tool, as sharedcopper.schselect.v1.Deletable. */
  | ({ op: "deletable"; take?: boolean } & Partial<SymAt>)
  | ({ op: "moveBegin" } & SymAt & SymPick)
  | { op: "properties" | "pin"; kiid: string }
  | ({ op: "newPin" } & SymAt)
  | ({ op: "placeBegin"; values: Partial<SymPin> } & SymAt)
  | ({ op: "placeText"; text: string } & SymAt)
  | ({ op: "drawTool"; tool: SymShapeTool | ""; mode?: PcbArcMode } & Partial<SymAt>)
  | ({ op: "copy" } & Partial<SymAt> & SymPick)
  /** graphics: Import Graphics' items, held by the drawing's origin; stay: left where they are (else: KiCad's Paste). */
  | ({ op: "paste"; text: string; graphics?: boolean; stay?: boolean } & SymAt)
  | ({ op: "duplicate" } & SymAt & SymPick)
  | ({ op: "pointMotion" | "pointDown" | "pointDrag"; mods: number } & SymAt)
  | { op: "pointCancel" }
  | { op: "arcEdit"; mode: SymArcEditMode }
  | SymEditEvent;

/** What the tools answer: always the selection, and what the event asked for. */
export interface SymToolReply extends SchSelectionResult {
  ops?: CapturedOp[];
  /** KiCad asks before it goes on (EditResult.question). */
  question?: string;
  /** Why KiCad didn't do it. */
  message?: string;
  action?: "properties" | "enterGroup" | "area" | "move" | "drag" | "none";
  mode?: "inside" | "touching";
  cleared?: string;
  /** "configure": KiCad's Synchronized Pins Mode, whether it can do anything on the symbol shown, and both. */
  syncPins?: boolean;
  syncable?: boolean;
  synchronized?: boolean;
  /** "configure": the canvas's grid, in nm. */
  grid?: number;
  /** The shape tool in use, whether a shape is under way, and whether a text box waits for its text. */
  tool?: SymShapeTool | "";
  drawing?: boolean;
  /** How many of the shape's points are placed. */
  step?: number;
  needsText?: boolean;
  arcMode?: PcbArcMode;
  /** "copy" and "cut": KiCad's clipboard text. */
  text?: string;
  /** "anchor": where the symbol's origin was put, before it became the origin. */
  at?: [number, number];
  /** "properties". */
  class?: string;
  properties?: SchProperty[];
  /** "pin" and "newPin". */
  pin?: SymPin;
  choices?: SymPinChoices;
  units?: number;
  bodyStyles?: number;
  /** The pin placed. */
  kiid?: string;
}

/** KiCad's names for a pin's orientations, electrical types and graphic styles. */
export interface SymPinChoices {
  orientations: string[];
  types: string[];
  shapes: string[];
}

/** A viewer request's target canvas (default "board"). */
export interface OnSurface {
  surface?: Surface;
}

/** A schematic sheet (core-harness/src/sch_viewer.h SchSheets). */
export interface SheetInfo {
  /** KIID path of the sheet instance: what identifies it in requests. */
  path: string;
  /** The sheet's name ("" for the root). */
  name: string;
  /** Its .kicad_sch file. */
  file: string;
  page: string;
  depth: number;
  /** The parent sheet's path ("" for the root). */
  parent: string;
  /** Symbols on it, power symbols left out. */
  symbols: number;
  pageMils: [number, number];
}

/** What is under a point of the schematic (core-harness/src/sch_viewer.h SchViewerHitTest). */
export interface SchHit {
  /** KiCad's friendly name of the item ("Symbol", "Pin", "Wire", "Label", ...), "" for none. */
  type: string;
  uuid?: string;
  /** [x, y, w, h] in nm. */
  bbox?: [number, number, number, number];
  /** The net eeschema's highlight takes there, or "". */
  net: string;
  /** The symbol of a symbol, its field or its pin. */
  symbol?: {
    /** Reference with the unit letter, as drawn (U3A); `reference` without it (U3). */
    ref: string;
    reference: string;
    value: string;
    libId: string;
    footprint: string;
    uuid: string;
    unit: number;
    power: boolean;
  };
  pin?: { number: string; name: string; type: string };
  field?: { name: string; text: string };
  text?: string;
  /** A sheet symbol: the sheet entering it shows. */
  sheet?: { path: string; name: string; file: string };
}

/** eeschema's selection after a step (core-harness/src/sch_selection.h). */
export interface SchSelectionResult {
  ok: boolean;
  error?: string;
  /** KIIDs (symbols, pins, fields, wires, labels...), sorted. */
  selection: string[];
  /** Their bounding boxes, nm. */
  boxes?: [number, number, number, number][];
  /** The grid they keep to, nm, where it isn't the editor's (symbols and wires: 50 mil). */
  grid?: number;
  /** eeschema's description of a lone selected item. */
  description?: string;
  /** The clarification menu: answer with Choose. */
  pending?: { candidates: { kiid: string; text: string; class: string }[]; more: boolean };
  /** The selection filter took everything at the point. */
  rejected?: string[];
  /** eeschema would start drawing here (a click on a pin end or a line end; `source`: the line to continue). */
  autostart?: { tool: "wire" | "bus" | "lines"; x: number; y: number; source?: string };
  /** The group entered (by a double click): clicks take its members one by one until it is left. */
  group?: EnteredGroup;
  /** How many of the selected items are groups, and how many others could go into one. */
  groups?: number;
  loose?: number;
  /** Something selected is in a group. */
  grouped?: boolean;
  points?: SchEditPoints;
}

/** The points to drag of what is selected, when it has any (KiCad's SCH_POINT_EDITOR). */
export interface SchEditPoints {
  at: [number, number][];
  /** The pointer is over one. */
  hovered: boolean;
  dragging: boolean;
  /** What can be done with a corner at the pointer. */
  corners: { add: boolean; remove: boolean };
  /** An arc's. */
  arcEditMode?: SymArcEditMode;
}

/** One UI event for them (core-harness/src/sch_points.h). */
export type SchPointEvent =
  | { event: "motion" | "down" | "drag" | "up" | "add" | "remove"; x: number; y: number; mods: number }
  | { event: "cancel" }
  | { event: "arcEdit"; mode: SymArcEditMode };

/** eeschema's drawing tools (core-harness/src/sch_drawing.h): "" is the selection tool. */
export type SchDrawToolName =
  | ""
  | "wire"
  | "bus"
  | "lines"
  | "noConnect"
  | "junction"
  | "busEntry"
  | "label"
  | "globalLabel"
  | "hierLabel"
  | "classLabel"
  | "text"
  | "symbol"
  | "power"
  | "sheet"
  | SchShapeToolName
  | "table"
  | "image"
  | "ruleArea"
  | "sheetPin";

/** Those that draw a shape click by click, each its own edit (KiCad's EE_GRAPHIC_TOOL). */
export type SchShapeToolName = Exclude<SymShapeTool, "lines">;

/** What eeschema's sheet dialog takes for a new hierarchical sheet (sch_drawing.h SchDrawSheetPlace). */
export interface SchSheetProps {
  name: string;
  /** Its file: a new one, or one the hierarchy has (then `link`, eeschema's "Link to this file?"). */
  file: string;
  link?: boolean;
  page?: string;
  /** A new sheet that starts as a design block's. */
  block?: DesignBlockPlacement;
}

/** The sheet dialog as it opens: the new sheet's name, file and page, and the sheet files the hierarchy has. */
export interface SchSheetDefaults {
  name: string;
  file: string;
  page: string;
  files: string[];
}

/** eeschema's Annotate dialog (core-harness/src/sch_hierarchy.h). */
export interface SchAnnotateOptions {
  scope: "all" | "sheet" | "selection";
  recursive: boolean;
  order: "x" | "y";
  method: "incremental" | "sheet100" | "sheet1000";
  startNumber: number;
  /** Reset existing annotations (else keep them). */
  reset: boolean;
  /** With reset: regroup the units of multi-unit symbols. */
  regroup: boolean;
  /** Reused sheets: each instance numbered separately, or each file once with the sheet's suffix
   *  (a project setting: its op joins the annotation's group). */
  reusedSheets: "separate" | "suffix";
}

/** eeschema's Increment Annotations From: "from" (R5) and every higher number of its prefix go "by" further. */
export interface SchIncrement {
  from: string;
  by: number;
  scope: "all" | "sheet";
}

export interface SchIncremented {
  /** Each reference once, in order: as it was, and as it is then. */
  changed: [string, string][];
  /** The new ones that another symbol has already. */
  taken: string[];
}

export interface SchAnnotateMessage {
  severity: "action" | "warning" | "error" | "info";
  text: string;
}

/** One sheet as eeschema's Sync Sheet Pins dialog lists it. */
export interface SchSheetPinLists {
  /** The sheet's sheet path (KIID path) and KIID. */
  path: string;
  sheet: string;
  name: string;
  file: string;
  matched: { name: string; shape: string; label: string; pin: string }[];
  labels: { kiid: string; name: string; shape: string }[];
  pins: { kiid: string; name: string; shape: string }[];
}

export interface SchSheetPinsRequest {
  path: string;
  action: "useLabel" | "usePin" | "removeLabel" | "removePin" | "addPins";
  label?: string;
  pin?: string;
  labels?: string[];
}

export type SchLabelShape = "input" | "output" | "bidirectional" | "tristate" | "passive" | "dot" | "round" | "diamond" | "rectangle";

/** What eeschema's label or text dialog takes for a new label or text. */
export interface SchLabelProps {
  text?: string;
  shape?: SchLabelShape;
  netclass?: string;
  /** A line chain started from a line's end continues that line (its KIID). */
  source?: string;
}

/** The symbol chooser's pick (the "symbol" and "power" tools). */
export interface SchSymbolPick {
  libPath: string;
  lib: string;
  name: string;
  unit?: number;
  bodyStyle?: number;
  /** Place another copy after each click (eeschema's "Keep symbol"). */
  keep?: boolean;
  /** Place every unit of a multi-unit symbol in turn. */
  allUnits?: boolean;
}

/** What the wire tool unfolds from a bus (then it ends), and the sheet whose missing pins the sheet pin tool places. */
export type SchDrawSource = { unfold: { bus: string; net: string } } | { sheet: string };

/** The image tool's file. */
export interface SchImagePick {
  image: string; // base64
  name: string;
}

/** The drawing tools' state after a step; `ops` when a commit was pushed. */
export interface SchDrawResult {
  ok: boolean;
  error?: string;
  tool: SchDrawToolName;
  /** A wire, bus or line chain in progress. */
  drawing: boolean;
  /** How many of a shape's points are placed. */
  step: number;
  /** A label or text follows the pointer until the click that places it. */
  placing: boolean;
  /** The label of a bus's member being unfolded follows the pointer: the first click places it. */
  unfolding?: boolean;
  /** The name of the sheet pin that follows the pointer. */
  pin?: string;
  lineMode: "free" | "90" | "45";
  ops?: CapturedOp[];
  /** eeschema's status text (why a junction was refused, an empty label). */
  message?: string;
  /** The arc tool's. */
  arcMode?: PcbArcMode;
  /** The label or text dialog to show first (SchDrawBegin without its properties); or what a finished text box or table
   *  waits for (the Props request). */
  needProps?: boolean;
  defaults?: SchLabelProps & { class?: string };
  /** The new table's properties. */
  dialog?: TextDialog;
  undone?: boolean;
  /** The symbol in hand (symbol tools). */
  symbol?: { libId: string; reference: string; unit: number };
}

/** ERC's markers on this page's copy, as eeschema's ERC dialog lists them (sch_erc.h). */
export interface SchErcReport {
  ok: boolean;
  error?: string;
  errors: number;
  warnings: number;
  excluded: number;
  violations: ErcViolation[];
  ms?: number;
}

/** The sheet tool's second click: the sheet dialog to show (its `defaults`). */
export type SchDrawSheetResult = Omit<SchDrawResult, "defaults"> & { defaults?: SchSheetDefaults };

export interface SchSelectionChoice {
  x: number;
  y: number;
  mods: number;
  kind: "click" | "disambiguate" | "double";
  /** A candidate's KIID, "all", or "" with `more` for the full list. */
  choice: string;
  more: boolean;
}

/** eeschema's selection preferences (sch_selection.h SchSelectionConfigure). */
export interface SchSelectionSettings {
  dragAction?: "select" | "dragSelected" | "dragAny";
  dragIsMove?: boolean;
  /** eeschema's "allow unconstrained pin swaps" preference (Swap Pins). */
  allowPinSwaps?: boolean;
  filter?: Record<string, boolean>;
  /** The points of what is selected show, to drag (for who can edit). */
  editPoints?: boolean;
}

/** A top-level schematic item (core-harness/src/sch_collab.h SchListItems); nm. */
export interface SchListedItem {
  kiid: string;
  class: string;
  /** Its sheet file. */
  parent: string;
  x: number;
  y: number;
  bbox: [number, number, number, number];
}

/** Where a symbol is placed (core-harness/src/sch_viewer.h SchFindSymbols). */
export interface SymbolPlace {
  ref: string;
  uuid: string;
  /** The sheet's path. */
  path: string;
  unit: number;
  bbox: [number, number, number, number];
}

export interface Camera {
  centerX: number;
  centerY: number;
  scale: number;
  nmPerPixel: number;
  width: number;
  height: number;
  /** Seen from behind: x grows to the left (the Gerber viewer). */
  mirrored?: boolean;
}

/** Core-side timings of one frame, ms. */
export interface FrameStats {
  total: number;
  update: number;
  draw: number;
  composite: number;
  convert: number;
  frames: number;
  backend?: Renderer;
  /** GPU canvas: the render loop step (uploads, passes, present) of `total`. */
  submit?: number;
  /** GPU canvas: the frame only moved the camera and reused the retained scene. */
  cameraOnly?: boolean;
}

/**
 * Which canvas draws the board: KiCad's software Cairo GAL into a pixel buffer, or KiCad's GPU
 * canvas (GAL_MODERN) on WebGPU.
 */
export type Renderer = "cairo" | "webgpu";

/**
 * A drawn frame: its image and the camera it was drawn with travel together, so the UI shows the
 * image and changes its CSS transform in the same rendering update.
 */
export interface FrameEvent {
  /** The canvas it was drawn for. */
  surface: Surface;
  /** Highest camera op sequence number this frame includes. */
  seq: number;
  /** The Worker's frame counter (FrameGpu refers to it). */
  frame: number;
  stats: FrameStats;
  /** Moving the frame out of the core, ms: Cairo's copy into ImageData + putImageData, then transferToImageBitmap. */
  blitMs: number;
  camera: Camera;
  /** The frame's image (transferred), for an ImageBitmapRenderingContext. */
  bitmap: ImageBitmap;
}

/** WebGPU: the GPU finished a frame (onSubmittedWorkDone). The frame was shown without waiting for this. */
export interface FrameGpuEvent {
  frame: number;
  /** From the end of the core's frame until the GPU finished it, ms. */
  gpuMs: number;
}

export type CameraOp = (
  | { op: "pan"; seq: number; dx: number; dy: number }
  | { op: "zoom"; seq: number; factor: number; x: number; y: number }
  | { op: "fit"; seq: number }
) &
  OnSurface;

/** pcbnew's object opacities (Appearance panel, kept in the project's .kicad_prl), 0..1. */
export interface ObjectOpacity {
  tracks: number;
  vias: number;
  pads: number;
  zones: number;
  images: number;
  shapes: number;
}

/** pcbnew's inactive layers display (high contrast mode). */
export type HighContrastMode = "normal" | "dimmed" | "hidden";

/** Ratsnest on all layers, or only between items on visible layers. */
export type RatsnestMode = "all" | "visible" | "selected";

/** pcbnew's net colors (NET_COLOR_MODE): on copper and the ratsnest, on the ratsnest only, or not at all. */
export type NetColorMode = "all" | "ratsnest" | "off";

/** Resolved canvas theme sent to the core viewer: "dark" (darkfield) or "light" (brightfield). */
export type CanvasTheme = "dark" | "light";

/** A color theme for a canvas: KiCad's JSON (color-theme.ts), and an id that no other colors have. */
export interface CanvasColors {
  id: string;
  colors: string;
}

export interface ViewerOptions {
  /** Schematic: draw as kicad-cli plots (eeschema's printing mode), for the plot comparison. */
  print?: boolean;
  isolateLayer?: number;
  background?: string;
  /** Canvas color theme ("dark" or "light"): PCB defaults to "dark", schematic to "light". */
  theme?: CanvasTheme | CanvasColors;
  drawingSheet?: boolean;
  ratsnest?: boolean;
  /** Schematic: the decoupling links overlay (core-harness/src/sch_decoupling.h; on by default). */
  decoupling?: boolean;
  /** Schematic: draw hidden pins and fields, faded (off by default). */
  hiddenPins?: boolean;
  hiddenFields?: boolean;
  /** Schematic: eeschema's other View choices (KiCad's defaults: all but ercExclusions). */
  directiveLabels?: boolean;
  pinAltIcons?: boolean;
  simExclusions?: boolean;
  ercErrors?: boolean;
  ercWarnings?: boolean;
  ercExclusions?: boolean;
  antialias?: "none" | "fast" | "good";
  opacity?: Partial<ObjectOpacity>;
  highContrast?: HighContrastMode;
  ratsnestMode?: RatsnestMode;
  /** Nets left out of the ratsnest, by name (pcbnew's Hide Net in Ratsnest). */
  hiddenNets?: string[];
  /** pcbnew's Net colors (the Display panel; .kicad_prl's net_color_mode). */
  netColorMode?: NetColorMode;
  /** Board: seen from the back (KiCad's Flip Board View). */
  flip?: boolean;
  /** Board: what is drawn as outlines. */
  outlines?: Partial<Outlines>;
  /** Board: what is written on the copper. */
  labels?: Partial<CopperLabels>;
  /** Board: whether zones show their fills, or only their outlines. */
  zoneFills?: boolean;
  /** Board: the angles its lines, polygons, and zones are drawn at. */
  lineAngles?: LineAngles;
  /** Board: what moved items and drawn points snap to besides the grid. */
  snap?: SnapOptions;
}

/** What is drawn as outlines instead of filled (KiCad's Sketch Tracks and the others). */
export interface Outlines {
  tracks: boolean;
  vias: boolean;
  pads: boolean;
  graphics: boolean;
  text: boolean;
}

/** What is written on the copper: pads' numbers, and the names of nets. */
export interface CopperLabels {
  padNumbers: boolean;
  padNets: boolean;
  trackNets: boolean;
}

/** What moves snap to: other items' points (pads and tracks are for the track tools even when false), on any layer
 *  instead of the active one, and lines through other items' edges and centers. */
export interface SnapOptions {
  pads: boolean;
  tracks: boolean;
  graphics: boolean;
  allLayers: boolean;
  guides: boolean;
}

/** Where a drag has its items for a pointer at (x, y): @a origin (a point, or "item": the item's position) jumps to the
 *  pointer; without one they keep their distance from it. @a pack: the footprints are put side by side first. */
export interface DragAim {
  x: number;
  y: number;
  origin?: [number, number] | "item";
  pack?: boolean;
}

/** A top-level item as the properties panel and the tests see it (core ItemInfo). */
export interface ItemInfo {
  kiid: string;
  type: string;
  class: string;
  x: number;
  y: number;
  layer: string;
  /** A zone: all its layers (a zone may be on several). */
  layers?: string[];
  locked: boolean;
  bbox: [number, number, number, number];
  reference?: string;
  value?: string;
  orientation?: number;
  net?: string;
  /** A footprint's pad, field or text: the footprint and its reference. */
  parent?: string;
  parentRef?: string;
  /** Pads. */
  number?: string;
  /** Fields and texts: the shown text. */
  text?: string;
  /** Tracks and arcs. */
  width?: number;
  /** Vias. */
  diameter?: number;
  drill?: number;
  microvia?: boolean;
  /** Groups: the name ("" for none), and how many items are in it. */
  name?: string;
  members?: number;
  /** Groups: the design block one is linked to ("Library:Block"). */
  block?: string;
  /** A via stitch, or one of its vias ("member"): the stitch, and whether it has exclusions. */
  stitch?: { kiid: string; member: boolean; hasExclusions: boolean };
  /** A microvia stack, or one of its vias or tracks ("member"): the stack. */
  viaStack?: { kiid: string; member: boolean };
}

export interface ListedItem {
  kiid: string;
  class: string;
  ref?: string;
  /** Pads: their footprint. */
  parent?: string;
  x: number;
  y: number;
  bbox: [number, number, number, number];
  locked: boolean;
}

/** pcbnew's selection filter boxes (PCB_SELECTION_FILTER_OPTIONS, KiCad 10.0's panel). */
export const FILTER_CATEGORIES = [
  "lockedItems",
  "footprints",
  "text",
  "tracks",
  "vias",
  "pads",
  "graphics",
  "zones",
  "keepouts",
  "dimensions",
  "points",
  "otherItems",
] as const;
export type FilterCategory = (typeof FILTER_CATEGORIES)[number];
export type SelectionFilter = Record<FilterCategory, boolean>;

/** pcbnew's left button drag preference (Preferences > Mouse and Touchpad). */
export type DragAction = "select" | "dragSelected" | "dragAny";

/** An entry of the selection clarification menu. */
export interface SelectionCandidate {
  kiid: string;
  /** KiCad's description, e.g. "Pad 3 [GND] of U1 on F.Cu". */
  text: string;
  class: string;
}

/** The core's selection after a step of KiCad's selection tool. */
export interface SelectionResult {
  ok: boolean;
  error?: string;
  /** KIIDs, in selection order. */
  selection: string[];
  /** KiCad's description of a lone selected item. */
  description?: string;
  /** More than one candidate is left: show the clarification menu, answer with Choose. */
  pending?: { candidates: SelectionCandidate[]; more: boolean };
  /** The selection filter took everything at the point (pcbnew flashes these boxes). */
  rejected?: FilterCategory[];
  /** The geometric constraint whose badge is selected (then no item is). */
  constraint?: ConstraintRow;
  /** The group entered (by a double click): clicks take its members one by one until it is left. */
  group?: EnteredGroup;
  /** Something selected is in a group. */
  grouped?: boolean;
}

export interface EnteredGroup {
  kiid: string;
  name: string;
}

/** What an edit takes from the selection (EDIT_TOOL's RequestSelection filters). */
export interface ActionItems {
  items?: string[];
  /** Taken from under the pointer because nothing was selected; cleared after the edit. */
  hover?: boolean;
  /** Locked items held the edit back (pcbnew: "Selection contains locked items"). */
  lockedFiltered?: boolean;
  /** Delete: pads became their footprints, nothing deleted this time. */
  promoted?: boolean;
}

/** "block": the items were saved as a design block, whose "library:name" is the group's name: they are linked to it. */
export type GroupAction = "group" | "ungroup" | "add" | "remove" | "block";

export type SelectionAction =
  | "move"
  | "drag"
  | "rotate"
  | "flip"
  | "delete"
  | "duplicate"
  | "copy"
  | "lock"
  /** The placement tools' requests (core-harness/src/placement.h). */
  | "align"
  | "distribute"
  | "moveExact"
  | "positionRelative"
  | "createArray"
  /** The commands on a selection (core-harness/src/board_commands.h). */
  | "swap"
  | "generators"
  | "mirror"
  | "tracks"
  | "breakTrack"
  | "lines"
  | "simplify"
  | "increment"
  | "copyAsText"
  | "heal"
  | "polygons"
  | "outset"
  | "convert"
  | "toLines"
  | "toArc"
  /** The footprints that Pack and Move takes. */
  | "pack";

/** The selection tool's own commands, on the selection or the item at a point; the two that unroute delete tracks. */
export type SelectionCommand =
  | "selectConnection"
  | "selectNet"
  | "deselectNet"
  | "selectNetChain"
  | "selectUnconnected"
  | "grabUnconnected"
  | "selectSameSheet"
  | "unrouteSelected"
  | "unrouteSegment";

/** How an outline is made from items (KiCad's Conversion Settings): lengths in nm. */
export interface OutlineSettings {
  strategy: "centerline" | "copyWidth" | "hull";
  gap: number;
  width: number;
  deleteOriginals: boolean;
}

export type GeneratorType = "tuning_pattern" | "via_stitch" | "via_stack";
export interface BoardGenerator {
  kiid: string;
  type: GeneratorType;
}

/** A command on items, with its dialog's values (core-harness/src/board_commands.h); lengths in nm. */
export type BoardCommandRequest = { items: string[] } & (
  | { command: "filletTracks" | "filletLines"; radius: number }
  | { command: "chamferLines"; setback: number }
  | { command: "dogboneCorners"; radius: number; slots: boolean }
  | { command: "healShapes" | "simplifyPolygons"; tolerance: number }
  /** A tuning pattern, via stitching, or a microvia stack, made anew: one for each request. */
  | { command: "rebuild" }
  | { command: "extendLines" | "mergePolygons" | "subtractPolygons" | "intersectPolygons" | "convertToArc" }
  | { command: "swap" | "trackLayer"; layer: number }
  | { command: "increment"; delta: 1 | -1 }
  | { command: "setCorner"; corner: number; x: number; y: number }
  | ({ command: "convertToPoly"; layer: number } & OutlineSettings)
  | { command: "convertToLines" | "convertToTracks"; layer: number; deleteOriginals: boolean }
  | {
      command: "outsetItems";
      distance: number;
      round: boolean;
      sourceLayers: boolean;
      sourceWidths: boolean;
      layer: number;
      width: number;
      grid?: number;
      deleteOriginals: boolean;
    }
);
export type BoardCommandName = BoardCommandRequest["command"];

/** A polygon's or zone's corners in nm; contours: where each outline or hole starts. */
export interface ItemCorners {
  ok: boolean;
  error?: string;
  corners: [number, number][];
  contours: { at: number; hole: boolean }[];
  locked: boolean;
}

/** message: why less was done than asked for; select: what to select now. */
export type BoardCommandResult = EditResult & { message?: string; select?: string[] };

export type ZonesFromItemsRequest = OutlineSettings & { items: string[]; settings: ZoneSettings };

/** A dialog's offset entry: Cartesian, or polar (KiCad's FromPolar; board coordinates, Y down). nm, degrees. */
export type OffsetEntry = { dx: number; dy: number; polar?: false } | { polar: true; r: number; angle: number };

/** pcbnew's Move Exactly rotation anchors (ROTATION_ANCHOR). */
export type RotationAnchor = "item" | "selection" | "localOrigin" | "auxOrigin";

export type MoveExactRequest = OffsetEntry & {
  kiids: string[];
  /** Degrees, counter-clockwise. */
  rotation: number;
  anchor?: RotationAnchor;
  localOrigin?: [number, number];
};

/** A Position Relative To reference (DIALOG_POSITION_RELATIVE's anchor types). */
export type RelativeReference =
  | { kind: "item"; kiid: string }
  | { kind: "point"; x: number; y: number }
  | { kind: "localOrigin"; x: number; y: number }
  | { kind: "gridOrigin" };

export interface PositionRelativeInfo {
  ok: boolean;
  error?: string;
  anchor: [number, number];
  reference: [number, number];
  referenceText: string;
  offset: [number, number];
  polar: { r: number; angle: number };
}

/** pcbnew's Create Array dialog, board editor (DIALOG_CREATE_ARRAY), nm and degrees. */
export interface ArrayRequest {
  kiids: string[];
  type: "grid" | "circular";
  grid?: { nx: number; ny: number; dx: number; dy: number; offsetX: number; offsetY: number; stagger: number; staggerRows: boolean; centred: boolean };
  circular?: { centerX: number; centerY: number; angle: number; fullCircle: boolean; offsetAngle: number; clockwise: boolean; count: number; rotateItems: boolean };
  arrange: boolean;
  reannotate: boolean;
  confirmStacked?: boolean;
}

/** An item as the placement tools see it (core-harness/src/placement.h PlacementBoxes), nm, degrees. */
export interface PlacementBox {
  kiid: string;
  top: string;
  box: [number, number, number, number];
  pos: [number, number];
  angle: number;
  locked: boolean;
  /** A footprint's reference. */
  ref: string | null;
}

/** pcbnew's Align actions (ALIGN_DISTRIBUTE_TOOL): the edge or centre items line up on. */
export type AlignMode = "left" | "centerX" | "right" | "top" | "centerY" | "bottom";

/** pcbnew's Distribute actions: spacing of bounding-box centres, or equal gaps between boxes. */
export type DistributeMode = "horizontalCenters" | "horizontalGaps" | "verticalCenters" | "verticalGaps";

/** The event a clarification menu answers (replayed with the choice). */
export interface SelectionChoice {
  x: number;
  y: number;
  mods: number;
  kind: "click" | "disambiguate" | "double" | "drag" | "action" | "command";
  action?: SelectionAction | SelectionCommand;
  /** A candidate's KIID, "all", or "" (with more: list every candidate). */
  choice: string;
  more?: boolean;
}

/** pcbnew's Find dialog options (core-harness/src/pcb_find.h); the five "Search …" options default to true. */
export interface PcbFindOptions {
  find: string;
  matchCase?: boolean;
  words?: boolean;
  wildcards?: boolean;
  references?: boolean;
  values?: boolean;
  texts?: boolean;
  markers?: boolean;
  nets?: boolean;
  hiddenFields?: boolean;
}

/** One hit of Find, in the dialog's order. */
export interface PcbFindHit {
  kind: "footprint" | "text" | "zone" | "marker" | "net";
  kiid?: string;
  net?: string;
  /** This copy's net code (a net hit). */
  code?: number;
  /** KiCad's description of the item. */
  text: string;
  x: number;
  y: number;
  bbox: [number, number, number, number];
}

/** A hit shown (PCB_SELECTION_TOOL::FindItem): the selection, and where to centre the view. */
/** What a picture of the board is made with (core-harness/src/board_render.h). */
export interface BoardRenderOptions {
  width: number;
  height: number;
  camera: { projection: "perspective" | "orthographic"; direction: { azimuth: number; polar: number }; target: [number, number, number]; distance: number };
  /** Half of the angle the picture's height takes in, radians. */
  halfAngle: number;
  shown: Record<"board" | "mask" | "silk" | "paste" | "tht" | "smd" | "other" | "dnp" | "notInPos", boolean>;
  clipSilk: boolean;
  /** KiCad's own smoothing of edges: not for a picture that is made larger, and scaled down. */
  antialias: boolean;
  /** One color is red, green, and blue, 0 to 1. */
  background: "transparent" | "gradient" | [number, number, number];
  shadows: boolean;
  reflections: boolean;
  textures: boolean;
  floor: boolean;
}

/** RGBA, the top row first. */
export interface BoardRenderImage {
  width: number;
  height: number;
  data: Uint8Array<ArrayBuffer>;
}

export type PcbFindShown = SelectionResult & { x?: number; y?: number; bbox?: [number, number, number, number] };

/** One net of the net inspector (core-harness/src/pcb_net_inspector.h); lengths in nm. */
export interface PcbNetRow {
  name: string;
  /** This copy's net code, for its highlight. */
  code: number;
  netclass: string;
  pads: number;
  vias: number;
  viaLength: number;
  trackLength: number;
  dieLength: number;
  totalLength: number;
  unrouted: number;
  layers: Record<string, number>;
}

/** Board Statistics (core-harness/src/pcb_inspect.h): the dialog's rows, texts in mm. */
export interface PcbBoardStats {
  ok: boolean;
  error?: string;
  components: { title: string; front: number; back: number; total: number }[];
  pads: { title: string; count: number; total?: boolean }[];
  vias: { title: string; count: number; total?: boolean }[];
  board: { title: string; value: string }[];
  drills: { count: number; shape: string; xSize: string; ySize: string; plated: string; source: string; startLayer: string; stopLayer: string }[];
  /** KiCad's text report (Generate Report File...) and its default file name. */
  report: string;
  fileName: string;
  /** KiCad's JSON report, as kicad-cli's `pcb export stats --format json`. */
  json: unknown;
}

/** pcbnew's geometric constraint types, as its files name them. */
export type ConstraintTypeName =
  | "parallel"
  | "perpendicular"
  | "equal_length"
  | "collinear"
  | "angular_dimension"
  | "tangent"
  | "horizontal"
  | "vertical"
  | "fixed_length"
  | "concentric"
  | "equal_radius"
  | "fixed_radius"
  | "arc_angle"
  | "coincident"
  | "point_on_line"
  | "midpoint"
  | "symmetric"
  | "fixed_position";

/** What pcbnew's constraint value dialog starts from: nm (a length or radius) or degrees. */
export interface ConstraintValue {
  type: ConstraintTypeName;
  label: string;
  value: number;
  /** It locks the geometry; else it reports it (a reference dimension). */
  driving: boolean;
  length: boolean;
}

/** A geometric constraint as the Constraints panel lists it. */
export interface ConstraintRow extends Partial<Pick<ConstraintValue, "value" | "driving" | "length">> {
  id: string;
  type: ConstraintTypeName;
  /** Its type with its value, e.g. "Fixed Length 10 mm". */
  label: string;
  /** Its items as KiCad describes them, and their KIIDs. */
  items: string[];
  members: string[];
  state: "ok" | "redundant" | "over" | "missing";
}

/** One call of pcbnew's constraint tool (core-harness/src/pcb_constraints.h says what each does). */
export type ConstraintCall =
  | { do: "state" | "stop" | "removeSelected" | "removeFromSelection" | "list" }
  | { do: "start"; type: ConstraintTypeName }
  | { do: "event"; type: "motion" | "click" | "cancel"; x: number; y: number; mods: number }
  | { do: "answer"; value?: number; driving?: boolean }
  | { do: "setValue"; id: string; value: number; driving: boolean }
  | { do: "remove"; id: string }
  | { do: "highlight"; id: string; member: number }
  | { do: "hover"; x: number; y: number }
  | { do: "show"; always: boolean }
  | { do: "auto"; on: boolean };

export interface ConstraintResult {
  ok: boolean;
  error?: string;
  /** The type whose items are being picked, how many are, and whether the next click takes a point. */
  picking: { type: ConstraintTypeName; picked: number; point: boolean } | null;
  /** A constraint waiting for its value ("answer"). */
  pending: ConstraintValue | null;
  /** The constraint whose badge is selected. */
  selected: ConstraintRow | null;
  /** What pcbnew's info bar says. */
  notice?: string;
  ops?: CapturedOp[];
  /** Always Show Geometric Constraints, and Automatic Constraints. */
  always: boolean;
  auto: boolean;
  /** The board has constraints. */
  any: boolean;
  /** "state": the types the selection can make, and whether one of its items is constrained. */
  fits?: ConstraintTypeName[];
  constrained?: boolean;
  rows?: ConstraintRow[];
  /** The board's selection, when the call changed it, and the box of what "highlight" selected (nm). */
  selection?: SelectionResult;
  box?: [number, number, number, number];
}

/** pcbnew's Measure tool: the ruler (nm), and its figures as KiCad writes them ("x: …", "y: …", "r: …", "θ: …"). */
export interface MeasureResult {
  ok: boolean;
  error?: string;
  active: boolean;
  /** A measurement is in progress (the end follows the pointer). */
  originSet: boolean;
  /** The ruler is shown. */
  visible: boolean;
  origin?: [number, number];
  end?: [number, number];
  strings?: string[];
}

/** A track under the pointer (core-harness/src/pcb_skew.h): the nets to highlight for it, and its pair's names. */
export interface PcbSkewHit {
  net: string;
  nets: number[];
  pair?: [string, string];
}

/** One of the two tracks of a skew, from the pad its signal starts at. */
export interface PcbSkewTrack {
  net: string;
  from: { ref: string; pad: string; x: number; y: number };
  to: { ref: string; pad: string; x: number; y: number };
  /** Its length (or time) from pad to pad. */
  total: number;
  /** Its pieces: x0, y0, x1, y1, width (nm), and how much more way (or time) than the other track the signal has behind
   *  it there (null: unknown), six numbers each. */
  segments: (number | null)[];
}

/** The skew along two tracks. */
export type PcbSkew =
  | { ok: false; error?: string }
  | {
      ok: true;
      /** The values are times, in fs / 1000, not lengths in nm. */
      delay: boolean;
      max: number;
      tracks: [PcbSkewTrack, PcbSkewTrack];
    };

/** An inspection report (core-harness/src/pcb_inspect.h): the dialog's pages, each KiCad's report lines (HTML). */
export interface InspectionReport {
  ok: boolean;
  error?: string;
  /** A clearance page for items sharing several copper layers has the layer chooser: each layer's lines. */
  pages?: { title: string; lines: string[]; layers?: { layer: number; name: string; lines: string[] }[] }[];
}

/** Board Statistics' options (the dialog's check boxes). */
export interface PcbBoardStatsOptions {
  excludeNoPads?: boolean;
  subtractHoles?: boolean;
  subtractHolesCopper?: boolean;
}

/** Result of an edit or apply in the core: the captured ops, or why it was refused. */
export interface EditResult {
  ok: boolean;
  error?: string;
  ops: CapturedOp[];
  /** The edit stands, but pcbnew warns about it (a geometric constraint it could not satisfy). */
  notice?: string;
  /** Not ok: KiCad asks first. Nothing changed; a move goes on until it's ended again (with the answer) or cancelled. */
  question?: string;
  /** The document state the edit was computed from, when it came from another document (Update PCB
   *  from Schematic: the schematic's seq). Travels with the op group and is kept in the journal. */
  source?: OpSource;
}

/** Who sends a plugin's request, and on what terms (core-harness/src/plugin_request.h). */
export interface PluginAsk {
  client: string;
  write: boolean;
  /** What a plugin that may not write is told. */
  why?: string;
  /** Its edits wait for review: all that it writes is kept until it's taken. */
  hold?: boolean;
  /** Something follows the person's pointer: nothing may be written now. */
  moving?: boolean;
  selection: string[];
  /** A board's own layers that are shown. */
  visible?: number[];
  sheet?: string;
  /** Its identifier and its name: whose a violation is. */
  plugin: string;
  name: string;
}

/** What a plugin found (core-harness/src/pcb_drc.h's PcbDrcFindings()), in place of what it found before. */
export interface PluginFindings {
  plugin: string;
  name: string;
  findings: { severity: "error" | "warning"; title: string; detail?: string; x?: number; y?: number; sheet?: string; items?: string[] }[];
}

/** The layer to work on now, and the board's own to show. */
export interface LayersWanted {
  active?: number;
  visible?: number[];
}

/** What came of a plugin's request. */
export interface PluginAnswer extends EditResult {
  /** KiCad's ApiResponse. */
  response: Uint8Array;
  /** It filled zones itself. */
  filled?: boolean;
  /** Changes of its commit that don't apply any more. */
  gone?: number;
  /** What to select now. */
  select?: string[];
  /** The person moves that with the pointer. */
  move?: boolean;
  layers?: LayersWanted;
  /** It may be for the project's other document. */
  unhandled: boolean;
  /** A commit of the plugin's is open. */
  open?: boolean;
  /** Changes held for review. */
  held?: number;
  /** Refused, because of what follows the pointer. */
  moving?: boolean;
  /** It put something into the rules checker's list. */
  findings?: boolean;
}

/** A line of a KiCad dialog's report panel (WX_HTML_REPORT_PANEL), in its order. */
export interface ReportLine {
  severity: "error" | "warning" | "action" | "info" | "exclusion" | "ignore" | "debug" | "undefined";
  text: string;
}

/** pcbnew's Update PCB from Schematic dialog's options (core-harness/src/project_sync.h). */
export interface UpdatePcbOptions {
  relink: boolean;
  deleteExtraFootprints: boolean;
  replaceFootprints: boolean;
  transferGroups: boolean;
  /** With transferGroups: new groups that come from a design block get its layout. */
  applyBlockLayouts: boolean;
  overrideLocks: boolean;
  updateFields: boolean;
  removeExtraFields: boolean;
  /** The answer to KiCad's "Error: duplicate sheet names. Continue?". */
  allowDuplicateSheetNames?: boolean;
}

/** What Import Netlist asks of them. */
export type NetlistOptions = Pick<UpdatePcbOptions, "relink" | "deleteExtraFootprints" | "replaceFootprints" | "transferGroups" | "overrideLocks">;

/** A netlist file's parts, and how many of them the board has. */
export type NetlistInfo = { ok: true; parts: number; byId: number; byReference: number; libs: LibraryNeed[] } | { ok: false; error: string };

/** An autorouter's session on the board: the tracks and vias it added, removed, and kept, the parts it moved, and how
 *  much of it the board has no place for. */
export interface SessionImport extends EditResult {
  added?: number;
  removed?: number;
  kept?: number;
  moved?: number;
  skipped?: number;
}

export interface UpdatePcbResult extends EditResult {
  dryRun?: boolean;
  options?: UpdatePcbOptions;
  report?: ReportLine[];
  errors?: number;
  warnings?: number;
  newFootprints?: number;
  /** KIIDs of the footprints added. */
  added?: string[];
  /** The schematic is not fully annotated (KiCad opens its Annotate dialog). */
  annotation?: boolean;
  /** Not fully annotated: each symbol not annotated ("Item not annotated: J6_A"), then KiCad's other annotation errors. */
  annotationErrors?: string[];
  duplicateSheetNames?: number;
}

/** eeschema's Update Schematic from PCB dialog's options. */
export interface UpdateSchematicOptions {
  relink: boolean;
  processFootprints: boolean;
  processValues: boolean;
  processReferences: boolean;
  processNetNames: boolean;
  processAttributes: boolean;
  processOtherFields: boolean;
  preferUnitSwaps: boolean;
  preferPinSwaps: boolean;
}

export interface UpdateSchematicResult extends EditResult {
  dryRun?: boolean;
  options?: UpdateSchematicOptions;
  report?: ReportLine[];
}

/** Reannotate by Position (core-harness/src/board_reannotate.h). Lengths in nm; a start of 0 goes on from the front. */
export interface ReannotateOptions {
  along?: "rows" | "columns";
  corner?: "topLeft" | "topRight" | "bottomLeft" | "bottomRight";
  by?: "footprint" | "reference";
  grid?: number;
  scope?: "all" | "front" | "back" | "selection";
  kiids?: string[];
  skipLocked?: boolean;
  /** Prefixes, or patterns that end in *, separated by spaces or commas. */
  skip?: string;
  frontStart?: number;
  backStart?: number;
  frontPrefix?: string;
  backPrefix?: string;
  removeFrontPrefix?: boolean;
  removeBackPrefix?: boolean;
}
export interface ReannotateResult extends EditResult {
  /** In the order the parts are numbered. */
  changes: { kiid: string; from: string; to: string; front: boolean }[];
  /** The parts in scope. */
  parts: number;
  /** Parts whose reference has no number. */
  bad: number;
  /** Parts on reused sheets that keep their reference, as the sheet's suffix can't be told. */
  unknownSuffix: number;
  /** Refused: references that more than one part would have. */
  duplicates?: string[];
  /** The schematic's own ops, and why it could not follow. */
  schOps?: CapturedOp[];
  schError?: string;
  /** Nets whose class changed with their name, or why the board's nets keep theirs. */
  notes?: string[];
}

/** A symbol in Assign Footprints' list (CvPcb's, core-harness/src/cvpcb.h). */
export interface CvpcbSymbol {
  ref: string;
  value: string;
  /** "Library:Footprint", or "" when none is assigned. */
  fpid: string;
  /** The library symbol's footprint filters (ki_fp_filters). */
  filters: string[];
  pinCount: number;
  /** False when the footprint list does not have the assigned footprint (CvPcb's warning). */
  known: boolean;
}

export interface CvpcbSymbols {
  ok: boolean;
  error?: string;
  /** Not fully annotated (KiCad: "Assigning footprints requires a fully annotated schematic."). */
  annotation?: boolean;
  /** Not fully annotated: each symbol not annotated ("Item not annotated: J6_A"), then KiCad's other annotation errors. */
  annotationErrors?: string[];
  duplicateSheetNames?: number;
  symbols?: CvpcbSymbol[];
  libraries?: { nickname: string; scope: LibraryScope; pinned: boolean }[];
  /** Footprints in the list (the official libraries and the project's). */
  footprints?: number;
  libraryErrors?: { library: string; error: string }[];
}

/** CvPcb's filter toggles. */
export interface CvpcbFilters {
  fpFilters: boolean;
  pinCount: boolean;
  library: boolean;
}

export interface CvpcbFootprintRequest {
  ref?: string;
  filters: CvpcbFilters;
  library?: string;
  pattern?: string;
  limit?: number;
}

export interface CvpcbFootprintList {
  ok: boolean;
  error?: string;
  total?: number;
  /** [library, name, numbered pad count, description] */
  footprints?: [string, string, number, string][];
}

/** A field in a BOM preset (KiCad's BOM_FIELD JSON). */
export interface BomField {
  name: string;
  label: string;
  show: boolean;
  group_by: boolean;
}

/** A BOM view preset (KiCad's BOM_PRESET JSON, as the .kicad_pro stores it). */
export interface BomPreset {
  name: string;
  fields_ordered: BomField[];
  sort_field: string;
  sort_asc: boolean;
  filter_string: string;
  filter_scope: "reference" | "visible" | "all";
  group_symbols: boolean;
  exclude_dnp: boolean;
  include_excluded_from_bom: boolean;
  /** One of KiCad's (read-only). */
  builtIn?: boolean;
}

/** A BOM format preset (KiCad's BOM_FMT_PRESET JSON). */
export interface BomFormat {
  name: string;
  field_delimiter: string;
  string_delimiter: string;
  ref_delimiter: string;
  ref_range_delimiter: string;
  keep_tabs: boolean;
  keep_line_breaks: boolean;
  include_byte_order_mark?: boolean;
  builtIn?: boolean;
}

export interface BomPresets {
  ok: boolean;
  error?: string;
  /** KiCad's built-in presets first, then the project's. */
  bom: BomPreset[];
  formats: BomFormat[];
  /** The view and format the project stores (KiCad's last used). */
  view: BomPreset;
  format: BomFormat;
  /** The project's BOM file name (e.g. "${PROJECTNAME}.csv"). */
  fileName: string;
}

/** What a library holds. */
export type LibraryPartKind = "symbol" | "footprint";

/** A column of a fields table (core-harness/src/fields_table.h). */
export interface FieldsColumn {
  name: string;
  label: string;
  show: boolean;
  group: boolean;
  readOnly: boolean;
  kind: "reference" | "value" | "footprint" | "datasheet" | "description" | "quantity" | "itemNumber" | "attribute" | "name" | "property" | "field";
  mandatory: boolean;
}

export interface FieldsRow {
  /** The row's items (sheet path + symbol KIID paths): how an edit names the row. */
  keys: string[];
  state: "single" | "group" | "groupExpanded" | "parent" | "parentExpanded" | "child";
  cells: string[];
  /** Column index -> the value with text variables resolved, where it differs. */
  resolved?: Record<string, string>;
  /** Columns with pending edits. */
  edited?: number[];
  readOnly?: number[];
}

export interface FieldsTable {
  ok: boolean;
  error?: string;
  index?: number;
  columns: FieldsColumn[];
  rows: FieldsRow[];
  /** The view as a BOM preset. */
  settings: BomPreset;
  /** Edits not applied yet. */
  edited: boolean;
  symbols: number;
  fieldCaseConflicts: number;
}

/** One of a fields table's actions (sch_fields_table.h SchFieldsTableDo). */
export type FieldsAction =
  | { set: { keys: string[]; field: string; value: string } }
  | { clear: { keys: string[]; field: string } }
  | { revert: { keys: string[] } }
  | { expand: { keys: string[] } }
  | { preset: BomPreset }
  | { show: [string, boolean] }
  | { groupBy: [string, boolean] }
  | { label: [string, string] }
  | { order: string[] }
  | { sort: [string, boolean] }
  | { groupSymbols: boolean }
  | { filter: string }
  | { filterScope: "reference" | "visible" | "all" }
  | { excludeDNP: boolean }
  | { includeExcludedFromBOM: boolean }
  | { addField: string }
  | { removeField: string }
  | { renameField: [string, string] }
  | { scope: { scope: FieldsScope; path?: string; items?: string[] } };

/** (A selection is a board's; related symbols are a library's.) */
export type FieldsScope = "all" | "selection" | "sheet" | "sheetRecursive" | "related";

/** A route or router drag in progress, as the core's router reports it (core-harness/src/router.h). */
export interface RoutePreview {
  /** Polylines: points as [x0, y0, x1, y1, ...] nm. */
  tracks: { layer: number; width: number; pts: number[] }[];
  vias: { x: number; y: number; d: number }[];
}

export interface RouterState {
  routing: boolean;
  dragging: boolean;
  mode: "walkaround" | "shove" | "highlight";
  freeAngle: boolean;
  /** Board layer id and name the route is on (idle: the active layer). */
  layer: number;
  layerName: string;
  net: string;
  width: number;
  widthSource: string;
  clearance: number;
  via: { diameter: number; drill: number };
  placingVia: boolean;
  start: [number, number];
  end: [number, number];
  failure?: string;
  preview?: RoutePreview;
  /** What a route is: one track (pcbnew's X) or a differential pair (6). */
  routeType: "single" | "diffPair";
  /** A pair: both its nets (routing), its width and gaps from the rules or the chosen preset. */
  nets?: string[];
  diffPair?: { width: number; gap: number; viaGap: number; widthSource: string; gapSource: string };
  /** A footprint the router drags (D): how far it has come from where it was, nm. */
  footprint?: { kiid: string; dx: number; dy: number };
  /** A Route Selected sequence is on (Shift+X / Shift+E / Shift+F): more of the selection to route. */
  routeSelected?: boolean;
  /** Spread Tracks is on: how many tracks move away from the one that is clicked, and whether there is no room for them. */
  spread?: boolean;
  spreadCount?: number;
  spreadBlocked?: boolean;
}

/** The switches of pcbnew's Interactive Router Settings. */
export type RouterSwitch =
  | "freeAngle"
  | "allowViolations"
  | "shoveVias"
  | "jumpOverObstacles"
  | "removeLoops"
  | "smartPads"
  | "autoPosture"
  | "fixAllSegments"
  | "smoothDragged"
  | "optimizeDragged"
  | "restrictAngles"
  | "keepPairs";

export interface RouterResult {
  ok: boolean;
  error?: string;
  state?: RouterState;
  /** Set when the call committed: the captured ops of the whole route or drag. */
  ops?: CapturedOp[];
  commits?: number;
  /** A staggered microvia stack was asked for: the route ended here, for the drawing tool's "viaStack" to go on. */
  stack?: ViaStackHandover;
  /** Optimize Tracks: how many lines changed, and how many tracks were left out (of a pair, with arcs, locked). */
  optimized?: { lines: number; pairs: number; arcs: number; locked: number };
}

/** Where a staggered microvia stack starts at a track's end (nm), and its layers (board layer ids). */
export interface ViaStackHandover {
  x: number;
  y: number;
  from: number;
  to: number;
}

export interface RouterInfo extends RouterResult {
  trackWidths: number[];
  trackWidthIndex: number;
  viaSizes: { diameter: number; drill: number }[];
  viaSizeIndex: number;
  /** Board Setup's microvia stack presets, and the current one. */
  viaStacks: { preset: number; presets: ViaStackChoice[] };
  layerPair: [number, number];
  copperLayers: { id: number; name: string }[];
  activeLayer: number;
  /** Board Setup's differential pair presets (index 0: the net class's). */
  diffPairs: { width: number; gap: number; viaGap: number }[];
  diffPairIndex: number;
  /** pcbnew's Select Track/Via Width menu: Use Starting Track Width and Use Custom Values checked. */
  useConnectedWidth: boolean;
  useCustom: boolean;
  /** Custom Track/Via Size (Q), nm. */
  custom: { track: number; via: number; drill: number };
  settings: Record<RouterSwitch, boolean>;
  /** Spread Tracks: the gap between the tracks, nm (0: as close as the rules allow). */
  spreadDistance: number;
}

export interface RouterConfig {
  mode?: RouterState["mode"];
  routeType?: RouterState["routeType"];
  diffPairIndex?: number;
  freeAngle?: boolean;
  trackWidthIndex?: number;
  viaSizeIndex?: number;
  layerPair?: [number, number];
  activeLayer?: number;
  /** pcbnew's toolbar toggle Automatically select track width (AutoTrackWidth), to the state given. */
  autoWidth?: boolean;
  /** Use Starting Track Width / Use Net Class Values (pcbnew's Select Track/Via Width menu). */
  sizes?: "connected" | "netclass";
  /** Use Custom Values: Custom Track/Via Size's values (nm), checked as pcbnew's dialog does. */
  custom?: { track: number; via: number; drill: number };
  /** W / Shift+W and ' / \ with nothing selected: the next or previous size (a pair's in diff pair mode). */
  step?: { what: "trackWidth" | "viaSize"; increase: boolean };
  settings?: Partial<Record<RouterSwitch, boolean>>;
  spreadDistance?: number;
}

/** Where a board's drill, position, and Gerber files can have 0, 0, and where its grid starts, nm. */
export interface BoardOrigins {
  drill: [number, number];
  grid: [number, number];
}

/** An unrouted connection (a ratsnest edge), nm. */
export interface RatsnestEdge {
  net: number;
  netName: string;
  a: [number, number];
  b: [number, number];
  aItem?: string;
  aTop?: string;
  aType?: string;
  aLayer?: number;
  bItem?: string;
  bTop?: string;
  bType?: string;
  bLayer?: number;
  length: number;
}

/**
 * Which part another one belongs to (core-harness/src/decoupling.h). A bypass capacitor's "Decouples"
 * field ("U1" or "U1:7") ends at a pad of the part on the capacitor's supply net; any other part's "Near"
 * field at the pad it names, the nearest on a net they share, or the part. nm.
 */
export interface DecouplingLink {
  /** The capacitor, or the part that goes near the other. */
  cap: string;
  capRef: string;
  kind: "decouples" | "near";
  /** The field as written. */
  claim: string;
  part: string | null;
  partRef: string | null;
  pad: string | null;
  net: string | null;
  /** How the pad was chosen: named in the field, a small capacitor's own pin, the nearest, or none. */
  pin: "field" | "matched" | "nearest" | "part";
  from: [number, number];
  to: [number, number];
  /** Why the link is not what the field asked (no such part or pad, no shared supply net). */
  problem?: string;
}

/**
 * A placement link on the schematic (core-harness/src/sch_decoupling.h): a symbol's "Decouples" or "Near"
 * field (else its footprint's) and the pin it ends at, as the board resolves it where the
 * board has the part, else on the schematic alone. Sheets are paths, points nm.
 */
export interface SchDecouplingLink {
  capRef: string;
  cap: string;
  capSheet: string;
  kind: "decouples" | "near";
  /** The claim ("U1" or "U1:7"). */
  claim: string;
  /** Where the claim is written: the symbol's field or (only) its footprint's. */
  source: "symbol" | "footprint";
  partRef: string | null;
  /** The part's unit that holds the pin (else its first unit). */
  part: string | null;
  partSheet: string | null;
  pin: string | null;
  net: string;
  how: "field" | "matched" | "nearest" | "part";
  from: [number, number];
  to: [number, number];
  /** Why the link is not what the claim asked (no such part or pin, no shared supply net). */
  problem?: string;
}

/** A part on the schematic: its reference, its library symbol's name, and its placed units. */
export interface SchPart {
  ref: string;
  value: string;
  symbol: string;
  uuids: string[];
}

/** What is on a part's pins, by pad number (core-harness/src/sch_pins.h). */
export interface SchPartPins {
  ok: boolean;
  error?: string;
  ref: string;
  /** The text of the field asked for, or "". */
  field: string;
  /** Why a plan can't be put onto the part, or "". */
  problem: string;
  /** `unit`: the symbol's unit it is on. `alt` is the function chosen of `alternates`, or ""; `net` is "" where nothing is
   *  connected. */
  pins: { number: string; unit: number; name: string; alt: string; alternates: string[]; net: string }[];
}

/** A pin plan to put onto a part: nets that change pins (a permutation), pin functions ("" for a pin's own name), and
 *  the field that holds the plan (an empty text takes it away). */
export interface SchPinPlan {
  ref: string;
  moves: { from: string; to: string }[];
  alts: Record<string, string>;
  field: { name: string; text: string };
}

/** A capacitor between a ground and a net that parts share, with those parts (for the suggester). */
export interface DecouplingCap {
  kiid: string;
  ref: string;
  value: string;
  /** Below 1 µF (goes next to one pin); null: the value states no capacitance. */
  small: boolean | null;
  /** As shown (KiCad's escapes undone). */
  supplyNet: string;
  supplyPad: string;
  groundPad: string;
  /** Its "Decouples" field now, if it has one. */
  claim: string | null;
  /** Parts with three or more pads on the supply net, and their pad numbers on it. */
  candidates: { ref: string; kiid: string; pads: string[] }[];
}

/** A part and its pads that are on a net, for the placement suggester (app/src/collab/near.ts). */
export interface PlacementPart {
  kiid: string;
  ref: string;
  value: string;
  /** Its fields now. */
  decouples: string | null;
  near: string | null;
  pads: PlacementPad[];
}
export interface PlacementPad {
  number: string;
  /** As shown. */
  net: string;
  ground: boolean;
  /** The symbol pin's name and electrical type ("" on a board that never had a schematic). */
  function: string;
  type: string;
}

/** Footprint fields to set (text) or remove (null or ""), per footprint; one commit. */
export interface FieldChange {
  kiid: string;
  fields: Record<string, string | null>;
}

/** A line of the ratsnest of what is being dragged, nm (net 0: within the moving items). */
export interface LocalRatsnestLine {
  net: number;
  a: [number, number];
  b: [number, number];
}

/** How a grid shows: not at all, or as KiCad draws it. */
export type GridStyle = "off" | "dots" | "lines" | "crosses";

/** Grids of their own for kinds of items (pcbnew's grid overrides), nm. */
export type GridOverrides = Partial<Record<"connected" | "wires" | "vias" | "text" | "graphics", [x: number, y: number]>>;

export interface GridSettings {
  overrides?: GridOverrides;
  size: [number, number];
  origin: [number, number];
  snap: boolean;
  visible: boolean;
}

/** Pointer position for the router: world nm, modifiers 1 Shift, 2 Ctrl, 4 Alt. */
export interface RouterPoint {
  x: number;
  y: number;
  mods?: number;
}

/** KiCad zone settings (core-harness/src/zones.h), nm. */
export interface ZoneSettings {
  net?: string;
  netCode?: number;
  layers?: number[];
  name?: string;
  priority?: number;
  clearance?: number;
  minWidth?: number;
  padConnection?: "thermal" | "solid" | "none" | "pth" | "inherited";
  thermalGap?: number;
  thermalSpokeWidth?: number;
  /** "thieving": copper stamps for even plating (no net, one layer). */
  fillMode?: "solid" | "hatch" | "thieving";
  locked?: boolean;
  cornerSmoothing?: "none" | "chamfer" | "fillet";
  cornerRadius?: number;
  /** How the outline is drawn ("invisible": as a file has it, not offered). */
  borderStyle?: "none" | "edge" | "full" | "invisible";
  borderPitch?: number;
  hatchThickness?: number;
  hatchGap?: number;
  /** Degrees. */
  hatchOrientation?: number;
  hatchSmoothingLevel?: number;
  hatchSmoothingValue?: number;
  /** The layers whose hatch is moved (all of them: the others' offsets go). */
  hatchOffsets?: { layer: number; x: number; y: number }[];
  thieving?: {
    pattern?: "dots" | "squares" | "hatch";
    elementSize?: number;
    gap?: number;
    lineWidth?: number;
    stagger?: boolean;
    orientation?: number;
  };
  islandRemoval?: "always" | "never" | "area";
  minIslandArea?: number;
  /** A rule area (pcbnew's Draw Rule Area): no net, not filled; what it keeps out. */
  ruleArea?: boolean;
  keepout?: { tracks?: boolean; vias?: boolean; pads?: boolean; zoneFills?: boolean; footprints?: boolean };
  /** A placement rule area: whose footprints it holds (a sheet's, a component class's or a group's). */
  placement?: { enabled?: boolean; sourceType?: ZonePlacementType; source?: string };
}

export type ZonePlacementType = "sheet" | "class" | "group" | "block";

/** A zone in the Zone Manager. Only "copper" ones have a priority among the others, highest first. */
export interface ZoneRow {
  kiid: string;
  kind: "copper" | "rule" | "thieving" | "teardrop" | "graphic";
  name: string;
  net: string;
  layers: number[];
  priority: number;
  filled: boolean;
  locked: boolean;
  placement?: { sourceType: ZonePlacementType; source: string };
}

/** A placement rule area that Generate Placement Rule Areas could make. */
export interface ZonePotentialArea {
  sourceType: ZonePlacementType;
  source: string;
  /** A sheet's file. */
  sheetFile: string;
  footprints: number;
  /** The board has an area for it. */
  exists: boolean;
}

export type Pt = [number, number];

export interface ZoneInfo {
  kiid: string;
  settings: ZoneSettings;
  filled: boolean;
  outline: Pt[];
  holes: Pt[][];
  outlines: number;
}

/** The zone outline being drawn: locked corners, the leader to the pointer, the closing line. */
export interface ZoneDrawState {
  ok: boolean;
  error?: string;
  warning?: string;
  drawing: boolean;
  points?: Pt[];
  leader?: Pt[];
  loop?: Pt[];
  mode?: LineAngles;
  /** Set when the zone was created: the ops (the zone, filled), and its KIID. */
  ops?: CapturedOp[];
  kiid?: string;
  /** A cutout: the zones it left (filled; kiid is the first, which the next cutout is taken from). */
  filled?: string[];
}

/** pcbnew's drawing tools (core-harness/src/pcb_drawing.h). */
export type PcbDrawToolName =
  | ""
  | "line"
  | "rectangle"
  | "circle"
  | "ellipse"
  | "arc"
  | "ellipseArc"
  | "bezier"
  | "polygon"
  | "text"
  | "textBox"
  | "table"
  /** pcbnew's Place Reference Images: a click asks for the image's file, then the image follows the pointer. */
  | "image"
  /** pcbnew's Import Graphics: the dialog's items follow the pointer until a click places them (or are placed at once). */
  | "importGraphics"
  /** pcbnew's dimension tools (Draw Aligned Dimensions, ... Draw Leaders). */
  | PcbDimensionToolName
  /** pcbnew's Place Vias (Ctrl+Shift+X). */
  | "via"
  /** pcbnew's Draw Via Stitch area: its outline, then its properties dialog. */
  | "viaStitch"
  /** pcbnew's Place Microvia Stack: one microvia per layer step, on one spot or stepping away. */
  | "viaStack"
  | PcbPadToolName
  /** KiCad's Place Point, and the footprint editor's Place the Footprint Anchor. */
  | "point"
  | "anchor"
  /** pcbnew's Place Sub-grid: its center, then a corner. */
  | "subGrid"
  /** pcbnew's Trim Shape and Extend Line or Arc. */
  | "trim"
  | "extend"
  | PcbTuneToolName;

/** The footprint editor's Add Pad (like the last pad, or the one selected), and its through-hole, SMD, NPTH, and paste
 *  aperture kinds. */
export type PcbPadToolName = "pad" | "padTht" | "padSmd" | "padNpth" | "padPaste";

export type PcbDimensionToolName = "alignedDimension" | "orthogonalDimension" | "centerDimension" | "radialDimension" | "leader";

/** pcbnew's length tuning tools: Tune Length of a Single Track (7), of a Differential Pair (8), Tune Skew (9). */
export type PcbTuneToolName = "tuneSingle" | "tuneDiffPair" | "tuneSkew";

export interface PcbTuningRange {
  min: number;
  opt: number;
  max: number;
}

/** The tuning tool's settings (pcbnew's Length Tuning Settings dialog); lengths in nm, a target null when unconstrained. */
export interface PcbTuningSettings {
  targetLength: PcbTuningRange | null;
  targetSkew: PcbTuningRange | null;
  spacing: number;
  minAmplitude: number;
  maxAmplitude: number;
  cornerStyle: "round" | "chamfer";
  /** % */
  cornerRadius: number;
  singleSided: boolean;
  /** The targets here win over the board's length and skew rules. */
  overrideRules: boolean;
  timeDomain: boolean;
}

/** A tuning tool's state: the track it would tune, or the pattern being placed with its tuning. */
export interface PcbTuningState {
  mode: "single" | "diffPair" | "skew";
  /** The track under the pointer (before the first click). */
  picked?: string;
  net?: string;
  settings?: PcbTuningSettings;
  /** The first click is made: the pattern follows the pointer. */
  placing?: boolean;
  /** The tuned length (nm, or ps in the time domain); the skew instead for Tune Skew. */
  length?: number;
  skew?: number;
  target?: PcbTuningRange;
  status?: "short" | "long" | "tuned";
  timeDomain?: boolean;
  /** The target is a length or skew rule's. */
  ruleTarget?: boolean;
  /** The tuned path, as the router's preview tracks. */
  tracks?: { layer: number; width: number; pts: number[] }[];
}

/** The Draw Arc actions' modes. */
/** KiCad's angle snap mode: multiples of 45°, only 90°, or any angle. */
export type LineAngles = "45" | "90" | "free";

export type PcbArcMode = "center" | "startEndMid" | "startEndCenter" | "tangent" | "startDirEnd";

export type PcbDrawAction =
  | "cancel"
  | "finish"
  | "deleteLastPoint"
  | "closeOutline"
  | "arcPosture"
  | "cycleArcMode"
  | "arcMode"
  | "incWidth"
  | "decWidth"
  | "spacingIncrease"
  | "spacingDecrease"
  | "amplIncrease"
  | "amplDecrease"
  /** The via size changed (Place Vias' via takes it). */
  | "trackViaSizeChanged"
  /** A dimension being drawn: its arrows inward or outward (pcbnew's Switch Dimension Arrows). */
  | "changeDimensionArrows"
  /** What follows the pointer (a pad to add) turns, or goes to the other side. */
  | "rotateCcw"
  | "rotateCw"
  | "flip";

export type PcbDrawEvent =
  | { type: "motion" | "click" | "double"; x: number; y: number; mods?: number }
  | { type: "action"; action: PcbDrawAction; arcMode?: PcbArcMode }
  /** The tuning tool's settings dialog's OK. */
  | { type: "tuning"; settings: Partial<Omit<PcbTuningSettings, "timeDomain">> }
  /** Place Vias' "Select Net:" menu closed: a code from the choices, or null (cancelled: the via is not placed). */
  | { type: "choose"; net: number | null }
  /** Place Reference Images' file dialog closed: the file's bytes (base64) and name, or null (cancelled). */
  | { type: "image"; data: string | null; name?: string };

export interface PcbDrawResult {
  ok: boolean;
  error?: string;
  tool: PcbDrawToolName;
  /** A shape's first point is placed. */
  inProgress?: boolean;
  /** How many of its points are placed. */
  step?: number;
  layer?: number;
  layerName?: string;
  /** The line width the shape gets, nm. */
  width?: number;
  arcMode?: PcbArcMode;
  /** The shape or outline being drawn, as polylines (nm); Place Vias' via, or the pad to add, that follows the pointer (nm). */
  preview?: { lines: Pt[][]; via?: { x: number; y: number; size: number; drill: number }; pad?: { x: number; y: number; number: string; back: boolean }; stack?: ViaStackHop[] };
  /** Place Microvia Stack: Board Setup's presets, the one it places ("preset"), and whether its vias step away. */
  viaStack?: { preset: number; presets: ViaStackChoice[]; staggered: boolean };
  /** The stack the router handed over is placed: the route goes on here. */
  resume?: { x: number; y: number; layer: number };
  /** Place Vias asks which net the via takes (pcbnew's "Select Net:" menu): the tool waits for a choose event. */
  choices?: { code: number; name: string }[];
  /** Place Reference Images asks for the image's file (pcbnew's file dialog): the tool waits for an image event. */
  wantsImage?: boolean;
  /** What the call committed (one group). */
  ops?: CapturedOp[];
  /** The ops undo this person's last group (pcbnew's Backspace after a committed line). */
  retract?: boolean;
  selection?: string[];
  /** pcbnew's info bar warning (the tuning tools: a track inside another pattern, no meanders needed). */
  message?: string;
  tuning?: PcbTuningState;
  /** The new text's, text box's, table's, leader's, via stitch's or microvia stack's properties dialog the tool waits with (sharedcopper.pcbdraw.v1.Dialog). */
  dialog?: TextDialog | ViaStitchDialog | ViaStackDialog | DimensionDialog;
  /** What the dialog showed and went on with. */
  warnings?: string[];
}

/** How the footprint editor pastes: as Duplicate does (without the fields), or as Duplicate and Increment does (pads take
 *  the next numbers). A board pastes the same in every mode. */
export type PasteMode = "" | "duplicate" | "increment";

export type LineStyleId = "solid" | "dash" | "dot" | "dashDot" | "dashDotDot";

/** DIALOG_TEXT_PROPERTIES' and DIALOG_TEXTBOX_PROPERTIES' controls (nm, degrees). */
export interface TextControls {
  text: string;
  locked: boolean;
  layer: number;
  knockout: boolean;
  /** null: a font that is not found (left as it is). */
  font: string | null;
  width: number;
  height: number;
  autoThickness: boolean;
  thickness: number;
  orientation: number;
  bold: boolean;
  italic: boolean;
  hAlign: "left" | "center" | "right";
  vAlign: "top" | "center" | "bottom";
  mirrored: boolean;
  /** Texts: the position (a footprint item's relative to it). */
  x?: number;
  y?: number;
  /** Footprint fields. */
  visible?: boolean;
  /** Footprint items. */
  keepUpright?: boolean;
  /** Text boxes. */
  border?: boolean;
  borderWidth?: number | null;
  borderStyle?: LineStyleId;
}

/** DIALOG_TABLE_PROPERTIES' controls (nm). */
export interface TableControls {
  /** Rows in the dialog's order (a back layer's columns mirrored). */
  cells: string[][];
  layer: number;
  locked: boolean;
  border: boolean;
  headerBorder: boolean;
  borderWidth: number | null;
  borderStyle: LineStyleId;
  rowSeparators: boolean;
  colSeparators: boolean;
  separatorsWidth: number | null;
  separatorsStyle: LineStyleId;
}

/** pcbnew's text, text box and table dialogs (core-harness/src/text_properties.h). */
export type TextDialog = {
  ok: boolean;
  error?: string;
  title: string;
  layers: { id: number; name: string }[];
  lineStyles?: { id: LineStyleId; label: string }[];
  /** What a border or separator turned on gets (nm). */
  defaultLineWidth?: number;
} & (
  | { kind: "text"; textLabel: string; multiLine: boolean; relative: boolean; status?: string; fonts: string[]; controls: TextControls }
  | { kind: "textbox"; fonts: string[]; controls: TextControls }
  | { kind: "table"; covered: boolean[][]; colWidths: number[]; rowHeights: number[]; controls: TableControls }
);

/** DIALOG_DIMENSION_PROPERTIES' controls (nm, degrees; core-harness/src/dimension_properties.h). */
export interface DimensionControls {
  /** The Value field (a leader's Text). */
  value: string;
  /** Aligned, orthogonal and radial dimensions. */
  valueMode?: DimensionValueMode;
  prefix: string;
  suffix: string;
  layer: number;
  unitsMode: "in" | "mils" | "mm" | "auto";
  /** 0: 1234, 1: 1234 mm, 2: 1234 (mm). */
  unitsFormat: number;
  /** The Precision choice's index (DIMENSION_PRECISIONS). */
  precision: number;
  suppressZeroes: boolean;
  /** null: a font that is not found (left as it is). */
  font: string | null;
  width: number;
  height: number;
  autoThickness: boolean;
  thickness: number;
  /** The text's position: only manual positioning uses it. */
  x: number;
  y: number;
  textPosition: "outside" | "inline" | "manual";
  keepAligned: boolean;
  orientation: number;
  bold: boolean;
  italic: boolean;
  hAlign: "left" | "center" | "right" | "";
  mirrored: boolean;
  lineThickness: number;
  arrowLength: number;
  extensionOffset: number;
  /** Aligned and orthogonal dimensions. */
  extensionOvershoot?: number;
  arrowDirection: "inward" | "outward";
  /** Leaders: 0 none, 1 rectangle, 2 circle. */
  textFrame?: number;
}

/** Driven: the value follows the geometry; driving: the geometry follows the value; arbitrary: the value is text. */
export type DimensionValueMode = "driven" | "driving" | "arbitrary";

/** pcbnew's Dimension Properties dialog. */
export interface DimensionDialog {
  ok: boolean;
  error?: string;
  kind: "dimension";
  type: "aligned" | "orthogonal" | "center" | "radial" | "leader";
  title: string;
  layers: { id: number; name: string }[];
  fonts: string[];
  /** The value modes offered (driving only when both ends are bound to geometry). */
  valueModes?: DimensionValueMode[];
  /** The Value field's units (a driving length is read in them). */
  units: "mm" | "in" | "mils";
  /** The measured value. */
  measured: string;
  /** The text the dialog's Preview shows. */
  preview: string;
  controls: DimensionControls;
}

/** The image editor's buttons (PANEL_IMAGE_EDITOR), in the order pressed. */
export type ReferenceImageEdit = "greyscale" | "invert" | { removeBackground: string };

/** What Import Graphics places (pcb_drawing.h's "import"): the items as pcbnew's clipboard text and the dialog's
 *  choices (tolerance in nm). */
export interface ImportedGraphics {
  text: string;
  group: boolean;
  fixDiscontinuities: boolean;
  tolerance: number;
  interactive: boolean;
}

/** DIALOG_IMPORT_GRAPHICS' settings for the importer module (core-harness/src/import_graphics.h; lengths in nm). */
export interface ImportGraphicsSettings {
  dxfUnits: number;
  lineWidth: number;
  scale: number;
  /** An image's own, where its height / width ratio isn't kept. */
  scaleY?: number;
  /** An image: what is darker than this (0 to 1) is traced, or with invert, what is lighter. */
  threshold?: number;
  invert?: boolean;
  x: number;
  y: number;
  /** What the items are for: a board's by default. */
  target?: "board" | "schematic" | "symbol" | "drawing-sheet";
  /** A schematic's items in one group (a board's are grouped as they are placed). */
  group?: boolean;
  origin?: [number, number];
  layerMode: "current" | "single" | "map";
  layer: number;
  layerMap?: Record<string, number>;
}

/** What the dialog reads of the file (GraphicsInfo()). */
export interface GraphicsInfo {
  ok: boolean;
  error?: string;
  kind: "dxf" | "svg" | "image";
  /** mm at scale 1 (0: no geometry) */
  width: number;
  height: number;
  units: string[];
  /** A DXF file's layers, with the layer pcbnew maps each to at first (-1: none). */
  sourceLayers: { name: string; auto: number }[];
}

/** Import Graphics' items (ImportGraphics()). */
export interface GraphicsImport {
  ok: boolean;
  error?: string;
  count: number;
  text: string;
  warnings: string;
}

/** DIALOG_REFERENCE_IMAGE_PROPERTIES' controls (nm, degrees; core-harness/src/reference_image_properties.h). */
export interface ImagePreviewRequest {
  kiid: string;
  threshold: number;
  invert: boolean;
  /** The room for it, in pixels. */
  width: number;
  height: number;
}

/** What Convert to Outlines made: its group, how many shapes, and what could not be traced. */
export interface ImageOutlines {
  kiids?: string[];
  count?: number;
  warnings?: string;
}

export interface ReferenceImageControls {
  x: number;
  y: number;
  rotation: number;
  /** 0..1 */
  opacity: number;
  layer: number;
  locked: boolean;
  scale: number;
  edits?: ReferenceImageEdit[];
  /** The person said yes to pcbnew's "very large" question. */
  confirmLarge?: boolean;
}

/** Reference Image Properties for a board's reference image. */
export type BarcodeKind = "code39" | "code128" | "dataMatrix" | "qr" | "microQr";

/** core-harness/src/barcode_properties.h: lengths in nm, the rotation in degrees. */
export interface BarcodeControls {
  text: string;
  kind: BarcodeKind;
  errorCorrection: "L" | "M" | "Q" | "H";
  layer: number;
  locked: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  showText: boolean;
  textSize: number;
  knockout: boolean;
  marginX: number;
  marginY: number;
}

export interface BarcodeDialog {
  ok: boolean;
  error?: string;
  /** (Then there is no Locked.) */
  footprintHolder: boolean;
  layers: { id: number; name: string }[];
  controls: BarcodeControls;
}

/** What KiCad makes of a board for its fabrication drawing (core-harness/src/board_tables.h). */
export type BoardTableKind = "characteristics" | "stackup" | "drillChart";

export interface BoardTableColumn {
  id: string;
  label: string;
  heading: string;
  align: "left" | "center" | "right";
  /** At least this wide (nm); 0: as wide as its text. */
  width: number;
  shown: boolean;
}

/** DIALOG_GENERATED_TABLE_PROPERTIES' controls (nm). */
export interface BoardTableControls {
  layer: number;
  locked: boolean;
  units: "mm" | "inch" | "mils";
  precision: number;
  columns: BoardTableColumn[];
  border: boolean;
  headerBorder: boolean;
  /** null: no line has a width. */
  borderWidth: number | null;
  rowSeparators: boolean;
  colSeparators: boolean;
  separatorsWidth: number | null;
  /** A drill chart's: which holes it counts, and the total under them. */
  totals?: boolean;
  filter?: { plated: boolean; nonPlated: boolean; vias: boolean; slots: boolean; backdrills: boolean; castellated: boolean };
}

export interface BoardTableDialog {
  ok: boolean;
  error?: string;
  type: "stackup" | "drillChart";
  layers: { id: number; name: string }[];
  /** The columns a new table has. */
  defaults: BoardTableColumn[];
  /** The width of the lines on the table's layer. */
  lineWidth: number;
  controls: BoardTableControls;
}

/** How a drill chart or a drill map marks a hole. */
export interface DrillSymbol {
  mark: "shape" | "letter" | "size_text";
  shape: number;
  letter: string;
  description: string;
}

/** Holes that share a symbol (Board Setup > Drill Chart says which do). */
export interface DrillSymbolGroup extends DrillSymbol {
  key: string;
  diameter: number;
  slot?: [number, number];
  plated: boolean;
  from: string;
  to: string;
  backdrill: boolean;
  operations: number;
  sites: number;
  /** The pads and vias. */
  items: string[];
}

export interface DrillSymbols {
  ok: boolean;
  error?: string;
  /** The symbols stay as they are when holes change; else they are given out anew. */
  frozen: boolean;
  groups: DrillSymbolGroup[];
  /** Each shape as an SVG path in a circle of radius 1000 about the origin. */
  shapes: string[];
}

export interface ReferenceImageDialog {
  ok: boolean;
  error?: string;
  kind: "referenceImage";
  title: string;
  /** The footprint editor's: no Locked. */
  footprintHolder: boolean;
  pixels: [number, number];
  ppi: number;
  /** The image's size at scale 1 (nm): Width and Height are the scale times these. */
  unitSize: [number, number];
  layers: { id: number; name: string }[];
  controls: ReferenceImageControls;
}

/** DIALOG_VIA_STITCH_PROPERTIES' controls (nm; core-harness/src/via_stitch.h). */
export interface ViaStitchControls {
  /** Net codes (0: no net). */
  net: number;
  guardedNet: number;
  /** The outline's first corner: a change moves the outline. */
  x: number;
  y: number;
  /** 0: pcbnew's default (twice the via, at least 2 mm). */
  pitch: number;
  mode: "stitch" | "guard";
  layout: "plain" | "staggered" | "poisson";
  seed: number;
  viaSize: number;
  viaDrill: number;
}

/** pcbnew's Via Stitching Properties dialog. */
export interface ViaStitchDialog {
  ok: boolean;
  error?: string;
  kind: "viaStitch";
  title: string;
  /** A placed stitch's (sharedcopper.edit.v1.ViaStitchProperties). */
  kiid?: string;
  controls: ViaStitchControls;
}

/** A microvia of the stack being placed (nm; layer names). */
export interface ViaStackHop {
  x: number;
  y: number;
  size: number;
  drill: number;
  from: string;
  to: string;
}

/** A microvia stack preset as Place Microvia Stack offers it (layer names); available: its layers are on this board. */
export interface ViaStackChoice {
  name: string;
  from: string;
  to: string;
  staggered: boolean;
  available: boolean;
}

/** DIALOG_MICROVIA_STACK's controls (nm, layer ids; core-harness/src/via_stack.h). */
export interface ViaStackControls {
  startLayer: number;
  endLayer: number;
  staggered: boolean;
  useNetclass: boolean;
  viaSize: number;
  viaDrill: number;
  filled: boolean;
  capped: boolean;
  /** A staggered stack's distance from one via to the next. */
  pitch: number;
}

/** pcbnew's Microvia Stack dialog. */
export interface ViaStackDialog {
  ok: boolean;
  error?: string;
  kind: "viaStack";
  title: string;
  /** A placed stack's (sharedcopper.edit.v1.ViaStackProperties). */
  kiid?: string;
  /** The preset the stack was placed from, or "". */
  preset: string;
  /** The diameter and hole its net class gives. */
  netclassVia: [number, number];
  controls: ViaStackControls;
}

/** The dialog's preview tile (nm, from 0 to extent). */
export interface ViaStitchPreview {
  ok: boolean;
  error?: string;
  extent: number;
  vias: Pt[];
  viaSize?: number;
  viaDrill?: number;
  /** Guard mode's sample guarded net: [x0, y0, x1, y1] segments. */
  tracks: [number, number, number, number][];
  trackWidth?: number;
}

/** pcbnew's point editor on the selected graphic shapes (core-harness/src/point_edit.h). */
export interface PointEditResult {
  ok: boolean;
  error?: string;
  /** Handles are shown. */
  active: boolean;
  /** A handle is under the pointer. */
  hovered: boolean;
  dragging: boolean;
  /** The handles (nm). */
  points: Pt[];
  /** The corner actions pcbnew's context menu offers at the pointer (zones, polygons and lines). */
  corners?: Record<PointEditCorner, boolean>;
  /** A zone's outline while it is dragged. */
  outline?: Pt[];
  /** A drag's commit (one group). */
  ops?: CapturedOp[];
}

/** pcbnew's Create Corner, Remove Corner and Chamfer Corner. */
export type PointEditCorner = "add" | "remove" | "chamfer";

export type PointEditEvent =
  | { type: "motion" | "down" | "drag" | "up"; x: number; y: number; mods?: number }
  | { type: "corner"; action: PointEditCorner; x: number; y: number; mods?: number }
  | { type: "cancel" };

/** A model file that a circuit names and the core doesn't have. */
export interface WantedFile {
  /** Where the core looks for it. */
  path: string;
  /** Its path in the project, or beside KiCad's symbol libraries. */
  name: string;
  library?: boolean;
}

/** The symbol libraries' search index (scripts/symlib/bundle.mjs). */
export interface SymIndex {
  version: string;
  source: string;
  license: string;
  libs: { name: string; count: number }[];
  /** [library, symbol, description, keywords, units, power, value, footprint] */
  symbols: [string, string, string, string, number, boolean, string, string][];
}

/** A library symbol as the chooser shows it (core-harness/src/sch_symbols.h). */
export interface SymbolPreview {
  ok: boolean;
  error?: string;
  lib: string;
  name: string;
  description: string;
  keywords: string;
  value: string;
  footprint: string;
  datasheet: string;
  units: number;
  unitNames: string[];
  bodyStyles: number;
  /** De Morgan's "Standard" / "Alternate", or the symbol's own body style names. */
  bodyStyleNames: string[];
  power: boolean;
  pins: number;
  /** eeschema's SVG plot of the unit and body style asked for. */
  svg: string;
}

/** An item's properties as eeschema's Properties panel lists them (core-harness/src/sch_properties.h). */
export interface SchProperty {
  name: string;
  group: string;
  type: "string" | "int" | "double" | "bool" | "enum" | "distance" | "angle";
  value: string | number | boolean;
  writeable: boolean;
  /** An enum's: what to set for each (a text property takes its name). */
  choices?: { label: string; value: number | string }[];
}

export interface SchProperties {
  ok: boolean;
  error?: string;
  kiid: string;
  class: string;
  description: string;
  properties: SchProperty[];
  fields?: { name: string; text: string; visible: boolean; mandatory: boolean }[];
  /** A symbol: which of a library's it is, its footprint filters, and how many pins it has. */
  symbol?: { lib: string; name: string; filters: string[]; pins: number };
  /** A symbol pin was asked for: its function and the functions it offers (its own name first). */
  pin?: { kiid: string; number: string; name: string; alt: string; functions: string[] };
}

/** What the selection's context menus offer (core-harness/src/sch_selection.h SchSelectionActions). */
export interface SchSelectionActions {
  ok: boolean;
  error?: string;
  swap: boolean;
  swapPins: boolean;
  swapPinLabels: boolean;
  swapUnitLabels: boolean;
  /** The Attributes menu's toggles, each checked when every item has it (absent: no menu). */
  attributes: Partial<Record<SchAttribute, boolean>>;
  /** One image: Convert to Outlines. */
  image: boolean;
  /** The one table selected, or that the selected cells are in ("": none): Table Properties. */
  table: string;
  /** A selection of symbols only: how many (Change / Update Symbol(s)). */
  symbols: number;
  /** The commands that would do something here (break and slice start a move, placeSheetPin is a drawing tool, and
   *  assignNetClass is of the nets that "netPatterns" gives). */
  commands: SchOfferName[];
  /** How all the selected texts are justified ("": not all the same way, or none can be). */
  justify: "left" | "center" | "right" | "";
  /** Table cells: how many rows and columns they span. */
  cells?: { rows: number; cols: number };
  /** One bus: what can be unfolded from it. */
  unfold?: SchBusMember[];
  /** One item: where its text or its fields lead. */
  links?: SchLink[];
  /** One symbol that has a datasheet. */
  datasheet?: boolean;
  /** One symbol, while a design variant is shown: the library symbol it has there ("": its own). */
  variantSymbol?: { variant: string; libId: string };
  /** An item whose net is in a net chain ("chain") or could be; `take`: the net can be taken out of it, `end`: this pin
   *  can be one of its ends. Pins or parts: `from` and `to`, what a new one could join. */
  netChain?: { chain: string; take: boolean; end: boolean; net?: string; from?: string; to?: string };
  /** One group that is linked to a design block. */
  block?: DesignBlockRef;
}

export type SchOfferName = SchCommandName | "break" | "slice" | "placeSheetPin" | "assignNetClass";

/** A pin at the end of a net chain: its symbol's reference and its number. */
export type SchNetChainEnd = [string, string];

export interface SchNetChain {
  name: string;
  from: SchNetChainEnd;
  to: SchNetChainEnd;
  /** How many nets it has. */
  nets: number;
  color?: string;
}

/** A net chain that could be made. */
export interface SchPotentialNetChain {
  /** To begin with. */
  name: string;
  from: SchNetChainEnd;
  to: SchNetChainEnd;
  /** Its nets that have names of their own; count: with the others. */
  nets: string[];
  count: number;
  /** Between two pins that no part joins. */
  manual?: true;
}

/** A net chain by its name, or one that could be made by its ends. */
export type SchNetChainRef = { chain: string } | { from: SchNetChainEnd; to: SchNetChainEnd };

/** A net of a bus, or a bus within it. */
export type SchBusMember = { label: string; net: string } | { label: string; members: { label: string; net: string }[] };

/** Where an item leads (core-harness/src/sch_links.h): one of these, or why it can't be opened. */
export interface SchLink {
  label: string;
  /** http, https, or ftp. */
  url?: string;
  /** The path of a sheet. */
  page?: string;
  /** The name of an embedded file: "linkFile" has it. */
  file?: string;
  message?: string;
}

/** What a move of the selection starts as: Move (M), Drag (G: wires follow), or a split of the selected wires. */
export type SchMoveKind = "move" | "drag" | "break" | "slice";

/** The schematic's menu commands (core-harness/src/sch_commands.h). */
export type SchCommandName =
  | "alignLeft"
  | "alignCenterX"
  | "alignRight"
  | "alignTop"
  | "alignCenterY"
  | "alignBottom"
  | "alignToGrid"
  | "justifyLeft"
  | "justifyCenter"
  | "justifyRight"
  | "autoplaceFields"
  | "toLabel"
  | "toGlobalLabel"
  | "toHierLabel"
  | "toDirectiveLabel"
  | "toText"
  | "toTextBox"
  | "increment"
  | "decrement"
  | "lock"
  | "unlock"
  | "placeSheetPins"
  | "cleanupSheetPins"
  | "addRowAbove"
  | "addRowBelow"
  | "addColBefore"
  | "addColAfter"
  | "deleteRows"
  | "deleteColumns"
  | "mergeCells"
  | "unmergeCells"
  | "selectConnection"
  | "selectRows"
  | "selectColumns"
  | "selectTable"
  | "selectAll"
  | "unselectAll"
  | "copyAsText"
  | "exportTableCsv"
  | "repeat";

/** What a command answers besides the selection. */
export interface SchCommandReply {
  message?: string;
  text?: string;
  follow?: boolean;
  patterns?: string[];
  link?: SchLink;
  file?: { name: string; data: string } | null;
}

/** Paste Special: what becomes of the pasted symbols' reference designators. */
export type PasteAnnotations = "unique" | "keep" | "remove";

export type SchAttribute = "excludeFromSim" | "excludeFromBOM" | "excludeFromBoard" | "excludeFromPosFiles" | "dnp";
export type SchSwapKind = "swap" | "swapPins" | "swapPinLabels" | "swapUnitLabels";

/** Change Symbols / Update Symbols from Library's choices (core-harness/src/sch_symbol_edits.h). */
export interface ChangeSymbolsRequest {
  mode: "update" | "change";
  match: "all" | "selected" | "reference" | "value" | "libId";
  reference?: string;
  value?: string;
  matchId?: string;
  newId?: string;
  /** The symbol the dialog was opened on. */
  kiid?: string;
  fields?: string[];
  options?: Partial<ChangeSymbolsOptions>;
}

export interface ChangeSymbolsOptions {
  removeExtraFields: boolean;
  resetEmptyFields: boolean;
  resetFieldText: boolean;
  resetFieldVisibilities: boolean;
  resetFieldEffects: boolean;
  resetFieldPositions: boolean;
  resetAttributes: boolean;
  resetPinTextVisibility: boolean;
  resetAlternatePin: boolean;
  resetPinMapOverrides: boolean;
  resetCustomPower: boolean;
}

export interface ChangeSymbolsInfo {
  ok: boolean;
  error?: string;
  symbol?: { kiid: string; reference: string; value: string; libId: string };
  options: ChangeSymbolsOptions;
  fields: { name: string; mandatory: boolean; checked: boolean }[];
  matches: { kiid: string; references: string[]; libId: string }[];
  libraries: LibraryNeed[];
}

/** A library symbol the schematic's symbols name (eeschema's Edit Symbol Library Links). */
export interface SymbolLink {
  /** "library:symbol" */
  libId: string;
  symbols: number;
  references: string[];
  /** Whether its library has it; left out while that still has to be fetched. */
  found?: boolean;
}

/** A library part that a schematic's symbols or a board's footprints are (core-harness/src/design_parts.h). */
export interface DesignPart {
  name: string;
  /** What they say it is now: "library:name", more than one if libraries have the same part. */
  from: string[];
  /** How many items use it. */
  count: number;
  /** The references of the ones that differ from it. */
  changed: string[];
  /** KiCad's clipboard text of it. */
  text: string;
}

/** `power`: the power symbols left out; `unnamed`: the footprints without a name. */
export type DesignParts = { ok: true; parts: DesignPart[]; power?: number; unnamed?: number } | { ok: false; error: string };
interface LinkPartsRequest {
  links: { from: string; to: string }[];
  /** Only these items. */
  selected?: string[];
}

/** A placed symbol or footprint beside its library's (Compare with Library). */
interface Comparison<Drawing> {
  ok: true;
  reference: string;
  lib: string;
  name: string;
  library?: LibraryNeed;
  /** Why there is nothing to compare it with. */
  missing?: string;
  same?: boolean;
  /** Only a symbol's fields differ: most have a value and a footprint of their own. */
  fieldsOnly?: boolean;
  /** What differs, in KiCad's words. */
  differences: ReportLine[];
  placed?: Drawing;
  saved?: Drawing;
}

/** The drawings are SVGs of one size. */
export type SymbolComparison = Comparison<string> | { ok: false; error: string };
export type FootprintComparison = Comparison<FootprintPreview> | { ok: false; error: string };

/** The design variants of a project or a board, and the one this browser shows ("" is KiCad's default). */
export interface DesignVariants {
  ok: boolean;
  error?: string;
  variants: { name: string; description?: string }[];
  current: string;
}

/** Schematic Setup's pages (core-harness/src/sch_setup.h): each page's settings as KiCad stores them,
 *  KiCad's defaults (Reset to Defaults), the Violation Severity rows and the Pin Conflicts Map's pin types. */
export type SchSetupPage =
  | "sch-formatting"
  | "annotation"
  | "field-templates"
  | "erc-severities"
  | "symbol-parity"
  | "erc-pin-map"
  // the Project and Schematic Data pages (M10 d2): the net settings and text variables are the board's too
  | "net-settings"
  | "bus-aliases"
  | "net-chains"
  | "text-variables"
  | "embedded-files"
  // The simulator's (no page has it)
  | "simulation";
/** The pieces of the project file the board shares (core-harness/src/project_pieces.h). */
export type SharedSetupPage = "net-settings" | "text-variables";
/** Board Setup's pages (M11 e; dialog_board_setup.cpp): the pieces of the board's project file
 *  (core-harness/src/board_setup.h), two of them shared with Schematic Setup, and of its board file
 *  (board_file_setup.h). */
export type BoardSetupPage =
  | SharedSetupPage
  | "board-layers"
  | "board-stackup"
  | "board-finish"
  | "board-mask-paste"
  | "board-drill-chart"
  | "board-via-stacks"
  | "board-tuning-profiles"
  | "board-component-classes"
  // the layer pair presets (M11 f5; no page of Board Setup: Set Layer Pair edits them)
  | "board-layer-pairs"
  // the Layers panel's saved presets and viewports (saved-views.ts)
  | "board-layer-presets"
  | "board-viewports"
  | "board-embedded-files"
  | "board-defaults"
  | "board-formatting"
  | "board-constraints"
  | "board-sizes"
  | "board-zones"
  | "board-teardrops"
  | "board-tuning"
  | "board-severities"
  | "design-rules";
/** A row of a Violation Severity page: a heading, or a check's settings key and title. */
export interface SeverityRow {
  key: string;
  title: string;
  heading?: boolean;
  /** ERC's pin conflicts check ("From Pin Conflicts Map" or "Ignore"). */
  pinMap?: boolean;
}
export interface RuleCheck {
  /** No error (warnings and notes allowed). */
  ok: boolean;
  messages: { severity: "error" | "warning" | "info"; text: string; line?: number; column?: number }[];
}
export interface BoardSetup {
  ok: boolean;
  error?: string;
  pages: Record<BoardSetupPage, Record<string, unknown>>;
  defaults: Partial<Record<BoardSetupPage, Record<string, unknown>>>;
  severities?: SeverityRow[];
  choices?: BoardSetupChoices;
}
/** The board-file pages' choices (core-harness/src/board_file_setup.h BoardFileChoices()). */
export interface BoardSetupChoices {
  finishes: string[];
  colors: Record<"silkscreen" | "soldermask" | "dielectric", { name: string; color: string }[]>;
  materials: Record<"silkscreen" | "soldermask" | "dielectric", { name: string; epsilon_r: number; loss_tangent: number }[]>;
  userLayers: { layer: string; name: string }[];
}
/** Several pages set as one edit: the page refused as `kiid`; the schematic's half as `schOps`. */
export interface BoardPagesResult extends EditResult {
  kiid?: BoardSetupPage;
  schOps?: CapturedOp[];
  schError?: string;
}
/** What a Board Setup change of the layers removes. */
export interface BoardRemovals {
  ok: boolean;
  error?: string;
  layers: { layer: string; items: number }[];
  items: number;
  /** Layers footprints keep items on (not removed, no longer shown). */
  footprintLayers: string[];
}
/** pcbnew's Properties panel over items (core-harness/src/item_properties.h): lengths in nm, angles in degrees. */
export interface BoardProperty {
  name: string;
  group: string;
  type: "string" | "bool" | "int" | "double" | "distance" | "area" | "angle" | "ratio" | "time" | "color" | "enum";
  writeable: boolean;
  /** Left out when the items differ; null for an override that is not set. */
  value?: string | number | boolean | null;
  mixed?: boolean;
  optional?: boolean;
  choices?: { label: string; value: number }[];
  /** A field or custom property that can be renamed and removed. */
  key?: boolean;
}
export interface BoardProperties {
  ok: boolean;
  error?: string;
  description: string;
  count: number;
  properties: BoardProperty[];
  /** The groups with an add button: "Fields" (footprints), "Custom Properties" (always). */
  add?: string[];
}
/** Find by Properties (core-harness/src/properties_tools.h): items like others, or those an expression is true for. */
export type PropertySearchRequest = ({ like: string[]; same?: string[]; different?: string[] } | { query: string; /** Only read it. */ check?: boolean }) & { select?: boolean; add?: boolean };
export type PropertySearchResult = Partial<SelectionResult> & {
  ok: boolean;
  /** How many match, and where they are. */
  count?: number;
  bbox?: [number, number, number, number];
  /** The search as an expression, and the properties one can't have. */
  query?: string;
  skipped?: string[];
};
/** What Match Properties can copy from an item. */
export interface MatchProperty {
  key: string;
  label: string;
  default: boolean;
}
/** The Properties panel's keys (item_properties.h BoardItemPropertyKey). */
export type PropertyKeyAction = "addField" | "addCustomProperty" | "removeField" | "removeCustomProperty" | "rename";
/** Edit Text and Graphics Properties (core-harness/src/global_edit.h): lengths in nm, layers by id. */
export interface TextAndGraphicsInfo {
  ok: boolean;
  error?: string;
  layers: { id: number; name: string }[];
  fonts: string[];
  defaults: { name: string; lineThickness: number; textWidth?: number; textHeight?: number; textThickness?: number; italic?: boolean; upright?: boolean }[];
}
/** Edit Track & Via Properties (core-harness/src/track_edit.h): lengths in nm, layers by id. */
export interface TracksAndViasInfo {
  ok: boolean;
  error?: string;
  layers: { id: number; name: string }[];
  /** The default net class first. */
  netclasses: string[];
  netclass: string;
  nets: string[];
  /** The board's pre-defined sizes (index 1 on: index 0 is the net class's). */
  trackWidths: { index: number; width: number }[];
  viaSizes: { index: number; diameter: number; drill: number }[];
  annularRings: string[];
  /** IPC-4761 via protection presets. */
  protections: { id: number; name: string }[];
}
export interface TracksAndViasRequest {
  scope: { tracks?: boolean; throughVias?: boolean; microVias?: boolean; blindVias?: boolean; buriedVias?: boolean };
  /** Each left out: not filtered by it. */
  filter: { net?: string; netclass?: string; layer?: number; trackWidth?: number; viaSize?: number; selected?: string[] };
  /** "rules": Set to net class / custom rule values. */
  action: "specified" | "rules";
  /** Each left out: left unchanged. */
  values: { trackWidthIndex?: number; viaSizeIndex?: number; annularRings?: number; protection?: number; layer?: number };
}
/** pcbnew's bulk edits (core-harness/src/bulk_edit.h); a dry run only counts. */
export interface UnusedPadsRequest {
  dryRun?: boolean;
  pads: boolean;
  vias: boolean;
  /** Pads stay on the outer layers. */
  keepOutside: boolean;
  /** Pads on all layers again. */
  restore?: boolean;
  selected?: string[];
}

export type DeletableItems = "tracks" | "vias" | "zones" | "teardrops" | "footprints" | "graphics" | "outline" | "text";

export interface GlobalDeletionsRequest {
  dryRun?: boolean;
  what: DeletableItems[];
  /** All of the board's items. */
  everything?: boolean;
  /** Locked ones too. */
  locked: boolean;
  /** Only what is on it. */
  layer?: number;
}

/** Cleanup Tracks & Vias (core-harness/src/cleanup_edit.h): the dialog's options, in its order. */
export interface CleanupOptions {
  shortCircuits?: boolean;
  redundantVias?: boolean;
  danglingVias?: boolean;
  mergeSegments?: boolean;
  unconnected?: boolean;
  tracksInPads?: boolean;
}
export interface CleanupRequest {
  /** True: only the list of changes. */
  dryRun: boolean;
  options: CleanupOptions;
  /** Each left out: not filtered by it. */
  filter: { net?: string; netclass?: string; layer?: number; selected?: string[] };
}
/** One change of the cleanup (a CLEANUP_ITEM): KiCad's text and the items it names. */
export interface CleanupChange {
  code: number;
  text: string;
  kiids: string[];
}
/** Edit Teardrops' targets: the board's design settings. */
export interface TeardropTargets {
  vias?: boolean;
  pthPads?: boolean;
  smdPads?: boolean;
  trackToTrack?: boolean;
  roundShapesOnly?: boolean;
}
export interface TeardropsInfo {
  ok: boolean;
  error?: string;
  targets: Required<TeardropTargets>;
  /** Teardrops from KiCad 6/7 (zones) on the board. */
  legacy: boolean;
}
export interface TeardropsRequest {
  targets: TeardropTargets;
  /** Each left out: not filtered by it; existing: only items with teardrops. */
  filter: { net?: string; netclass?: string; layer?: number; existing?: boolean; selected?: string[] };
  action: "add" | "specified" | "remove" | "removeAll";
  /** Each left out: left unchanged; percentages and nm. */
  values: {
    preferZoneConnection?: boolean;
    useNextTrack?: boolean;
    curvedEdges?: boolean;
    widthLimit?: number;
    lengthPercent?: number;
    heightPercent?: number;
    maxLength?: number;
    maxHeight?: number;
  };
}
export interface TextAndGraphicsScope {
  references?: boolean;
  values?: boolean;
  otherFields?: boolean;
  footprintTexts?: boolean;
  footprintGraphics?: boolean;
  footprintDimensions?: boolean;
  boardTexts?: boolean;
  boardGraphics?: boolean;
  boardDimensions?: boolean;
}
export interface TextAndGraphicsRequest {
  scope: TextAndGraphicsScope;
  /** Each left out: not filtered by it. */
  filter: { layer?: number; reference?: string; footprint?: string; selected?: string[] };
  action: "specified" | "defaults";
  /** Each left out: left unchanged. */
  values: {
    layer?: number;
    lineWidth?: number;
    textWidth?: number;
    textHeight?: number;
    thickness?: number;
    autoThickness?: boolean;
    bold?: boolean;
    italic?: boolean;
    keepUpright?: boolean;
    visible?: boolean;
    font?: string;
    centerOnFootprint?: boolean;
  };
}
/** One edit layer's controls of the Pad Properties dialog (core-harness/src/pad_properties.h): nm, percent. */
export interface PadLayerControls {
  layer: number;
  /** The dialog's pad shape choice (0 circular ... 8 custom with a rectangular base). */
  shape: number;
  sizeX: number;
  sizeY: number;
  offset: boolean;
  offsetX: number;
  offsetY: number;
  trapDelta: number;
  /** 0 horizontal, 1 vertical */
  trapAxis: number;
  cornerRatio: number;
  /** Derived from the ratio (a readout; a set takes the ratio). */
  cornerRadius: number;
  chamferRatio: number;
  chamfers: { topLeft: boolean; topRight: boolean; bottomLeft: boolean; bottomRight: boolean };
  primitives: number;
}
export interface PadPostMachining {
  /** 0 none, 1 countersink, 2 counterbore */
  mode: number;
  size: number;
  depth?: number;
  angle?: number;
}
/** DIALOG_PAD_PROPERTIES' controls: choices as its selection indexes, lengths in nm, angles in degrees. */
export interface PadControls {
  /** 0 through-hole, 1 SMD, 2 edge connector, 3 NPTH, 4 SMD aperture, 5 copper only */
  type: number;
  number: string;
  net: string;
  posX: number;
  posY: number;
  /** In its footprint, seen from the front. */
  orientation: number;
  padstackMode: "normal" | "frontInnerBack" | "custom";
  layers: PadLayerControls[];
  /** 0 round, 1 oblong */
  holeShape: number;
  holeX: number;
  holeY: number;
  padToDie: number | null;
  padToDieDelay: number | null;
  clearance: number | null;
  maskMargin: number | null;
  pasteMargin: number | null;
  /** Percent. */
  pasteRatio: number | null;
  spokeWidth: number | null;
  thermalGap: number | null;
  spokeAngle: number;
  teardrops: {
    enabled: boolean;
    useNextTrack: boolean;
    preferZoneConnection: boolean;
    maxLength: number;
    maxWidth: number;
    lengthPercent: number;
    widthPercent: number;
    trackWidthPercent: number;
    curvedEdges: boolean;
  };
  /** 0 from parent footprint, 1 solid, 2 thermal relief, 3 none */
  zoneConnection: number;
  /** 0 pad shape, 1 pad convex hull */
  customShapeInZone: number;
  fabProperty: number;
  /** 0 none, 1 top, 2 bottom, 3 top and bottom */
  backdrill: number;
  backdrillTop: { size: number; layer: number };
  backdrillBottom: { size: number; layer: number };
  postMachiningTop: PadPostMachining;
  postMachiningBottom: PadPostMachining;
  /** 0 none, 1 source, 2 sink */
  simType: number;
  copperLayers: number;
  techLayers: number[];
}
export interface PadDialogInfo {
  /** The pad is a library footprint's: it has no net. */
  inFootprintEditor?: boolean;
  parent?: string;
  flipped?: boolean;
  editLayers: Record<PadControls["padstackMode"], { layer: number; name: string }[]>;
  copperChoices: string[][];
  typeDefaults: { copperLayers: number; techLayers: number[] }[];
  techLayers: { layer: number; name: string }[];
  copperLayers: { layer: number; name: string }[];
  nets: string[];
  legacyTeardrops: boolean;
  /** Percent, by edit layer id. */
  ipcRatio: Record<string, number>;
}
export interface PadProperties {
  ok: boolean;
  error?: string;
  controls: PadControls;
  info: PadDialogInfo;
  errors: string[];
  warnings: string[];
}
/** Copy Pad Properties to Default: the buffer the page keeps (the pad's KiCad API message). */
export interface PadBuffer {
  pad: unknown;
}
export type PadSettingsRequest =
  | { action: "copy"; kiid: string }
  | { action: "paste"; kiids: string[]; buffer: PadBuffer }
  | {
      action: "push";
      kiid: string;
      sameFootprints: boolean;
      filters: { shape: boolean; size: boolean; layers: boolean; orientation: boolean; type: boolean };
    };
export interface SchSetup {
  ok: boolean;
  error?: string;
  pages: Record<SchSetupPage, Record<string, unknown>>;
  /** KiCad's defaults (none for the net chains and embedded files: Reset to Defaults is off there). */
  defaults: Partial<Record<SchSetupPage, Record<string, unknown>>>;
  severities: SeverityRow[];
  pinTypes: string[];
  /** The Net Chains page's member counts: each committed chain's nets. */
  chainNets: Record<string, number>;
}

/** A page's changes: JSON pointers into its state, each with its new value (null inside a parameter
 *  removes that key: a net class, a variable, a file). */
export interface SchSetupSetRequest {
  kiid: SchSetupPage;
  changes: Record<string, unknown>;
}

/** A page's paper: a standard size, or "User" with its own (mm). */
export type PagePaper = { type: string; portrait: boolean } | { type: "User"; width: number; height: number };
export type TitleBlockField = "title" | "date" | "rev" | "company" | `comment_${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`;
/** A page: a board's, or a sheet file's (core-harness/src/drawing_sheets.h PageJson()). */
export interface PageState {
  paper: PagePaper;
  title_block: Record<TitleBlockField, string>;
}
/** What Page Settings offers (core-harness/src/drawing_sheets.h PageChoices()). */
export interface PageChoices {
  /** Landscape, in mm. */
  papers: { type: string; width: number; height: number }[];
  /** A custom size's sides, in mm. */
  minSize: number;
  maxSize: number;
  /** The .kicad_wks files in the project, by path. */
  projectSheets: string[];
  /** The ones embedded in the board or schematic, by name. */
  embeddedSheets: string[];
  /** Why the default drawing sheet is shown instead of the one the project names, or "". */
  problem: string;
}
export interface BoardPageSettings extends PageChoices {
  ok: boolean;
  error?: string;
  state: PageState & { drawing_sheet: string };
}
export interface SchPageSettings extends PageChoices {
  ok: boolean;
  error?: string;
  /** Each sheet file's page, by its path in the project. */
  state: { sheets: Record<string, PageState>; drawing_sheet: string };
  /** The file of the sheet asked for. */
  page: string;
  /** Every sheet file, the root first. */
  pages: string[];
}
/** JSON pointers into the state, each with its new value; a drawing sheet to embed first (base64). */
export interface PageChanges {
  changes: Record<string, unknown>;
  embed?: { name: string; data: string };
}
/** A page to draw with a drawing sheet: the one named, or @a layout (a .kicad_wks file's text). */
export interface PagePreviewRequest {
  state: PageState;
  drawing_sheet: string;
  layout?: string;
  /** The drawing sheet as a file too. */
  file?: boolean;
}
export interface PagePreview {
  ok: boolean;
  error?: string;
  /** One color, "currentColor". */
  svg?: string;
  /** Why it shows the default drawing sheet instead, or "". */
  problem?: string;
  /** The drawing sheet's .kicad_wks text, when asked for. */
  file?: string;
}

/** The corner of a drawing sheet's page (inside its margins) that a point is measured from, inwards. */
export type SheetCorner = "lt" | "rt" | "lb" | "rb";
/** mm from its corner. */
export interface SheetPoint {
  x: number;
  y: number;
  corner: SheetCorner;
}
/**
 * An item of a drawing sheet (core-harness/src/wks_document.h): every key its type has, always. Lengths are mm; one of 0
 * in a text's or a line's size is the sheet's default.
 */
export interface SheetItemState {
  type: "line" | "rect" | "text" | "polygon" | "bitmap";
  name: string;
  comment: string;
  /** The pages it's on. */
  page: "all" | "first" | "later";
  start: SheetPoint;
  repeat: number;
  stepX: number;
  stepY: number;
  order: number;
  /** line, rect */
  end?: SheetPoint;
  /** line, rect, polygon, text */
  lineWidth?: number;
  /** text */
  text?: string;
  /** "": KiCad's */
  font?: string;
  width?: number;
  height?: number;
  bold?: boolean;
  italic?: boolean;
  h?: "left" | "center" | "right";
  v?: "top" | "center" | "bottom";
  /** "": the sheet's */
  color?: string;
  maxWidth?: number;
  maxHeight?: number;
  labelStep?: number;
  /** text, polygon: degrees */
  rotation?: number;
  points?: [number, number][][];
  /** bitmap: its file (base64), not in a drawing */
  data?: string;
  scale?: number;
}
/** The page's margins, and what an item's 0 stands for (mm). */
export interface SheetSetup {
  left: number;
  right: number;
  top: number;
  bottom: number;
  lineWidth: number;
  textWidth: number;
  textHeight: number;
  textThickness: number;
}
/** Some of an item's keys, or of the setup's (and some of a point's). */
export type SheetItemPatch = Partial<Omit<SheetItemState, "start" | "end">> & { start?: Partial<SheetPoint>; end?: Partial<SheetPoint> };
export type SheetPatches = Record<string, SheetItemPatch | Partial<SheetSetup>>;
/** The setup's id among the items. */
export const SHEET_SETUP = "sheet-setup";
export type SheetEdit = { op: "edit"; set?: SheetPatches; add?: SheetItemPatch[]; remove?: string[] };
/** The page a drawing sheet is drawn on. */
export interface SheetPage {
  page: PageState;
  pageNumber: string;
  pageCount: number;
  firstPage: boolean;
  fileName: string;
  sheetName: string;
  sheetPath: string;
  /** Texts as they are written, with their ${VARIABLES}. */
  edit: boolean;
  /** The project's text variables. */
  vars: Record<string, string>;
}
export interface SheetDrawRequest extends SheetPage {
  /** A preview: nothing changes. */
  set?: SheetPatches;
  add?: SheetItemPatch[];
  /** These items (and what is added) alone. */
  only?: string[];
  /** The images the page has already. */
  known?: string[];
}
/** One of an item's repeats as it is on the page, mm. */
export interface SheetItemCopy {
  n: number;
  x: number;
  y: number;
  box: [number, number, number, number];
  /** `width`: a stroke's; without it, filled. */
  paths: { d: string; width?: number; color?: string }[];
}
export interface SheetDrawnItem {
  /** One of `add`: "new-<n>". */
  kiid: string;
  /** (An image's without its data) */
  state: SheetItemState;
  image?: { key: string; width: number; height: number; ppi: number };
  /** On the page drawn. */
  shown: boolean;
  copies: SheetItemCopy[];
}
export interface SheetDrawing {
  ok: boolean;
  error?: string;
  page: { width: number; height: number };
  setup: SheetSetup;
  items: SheetDrawnItem[];
  images: Record<string, { type: string; data: string }>;
}
export interface SheetChoices {
  papers: PageChoices["papers"];
  minSize: number;
  maxSize: number;
  /** KiCad's text variables. */
  vars: string[];
  fonts: string[];
  /** KiCad's own drawing sheet's. */
  defaults: SheetSetup;
}

/** DIALOG_SCH_FIND's options (core-harness/src/sch_find.h). */
export interface SchFindOptions {
  matchCase?: boolean;
  wholeWords?: boolean;
  regex?: boolean;
  pins?: boolean;
  hiddenFields?: boolean;
  currentSheetOnly?: boolean;
  selectedOnly?: boolean;
  netNames?: boolean;
  replaceReferences?: boolean;
}

export interface SchFindRequest {
  find: string;
  replace?: string;
  options: SchFindOptions;
  /** The sheet shown (KIID path), for "Search the current sheet only". */
  sheet?: string;
}

/** A match: its sheet, the top-level item (a field's or pin's parent) and which part of it, KiCad's description. */
export interface SchFindMatch {
  sheet: string;
  page: string;
  kiid: string;
  sub: string;
  type: string;
  text: string;
  x: number;
  y: number;
  bbox: [number, number, number, number];
}

export interface SchNetNavigatorNet {
  ok: boolean;
  error?: string;
  net: string;
  sheets: { path: string; name: string; items: { kiid: string; text: string; x: number; y: number; bbox: [number, number, number, number] }[] }[];
}

export interface DesignVariantEditRequest {
  action: "add" | "delete" | "rename" | "copy" | "describe";
  name: string;
  newName?: string;
  description?: string;
}

export interface FpIndex {
  version: string;
  source: string;
  license: string;
  libs: { name: string; count: number }[];
  /** [library, footprint, description, keywords, pad count, "smd" | "tht" | "mixed" | ""] */
  footprints: [string, string, string, string, number, string][];
}

export type LibraryKind = "symbol" | "footprint";
/** What a library table lists: these, and design blocks, which KiCad has no official libraries of (and no editor). */
export type TableKind = LibraryKind | "block";

/** Whose library table a library is in: the project's or the user's own ("official": KiCad's, which the user's nests). */
export type LibraryScope = "project" | "org" | "user" | "official";

/** A library table's row, as KiCad's dialogs edit it (core-harness/src/lib_tables.h; the nickname as shown). */
export interface LibraryTableRow {
  nickname: string;
  uri: string;
  /** "KiCad", or "Table" for a nested table. */
  type: string;
  options: string;
  descr: string;
  enabled: boolean;
  visible: boolean;
}

/** What a row names here: nothing wrong when empty. */
export interface LibraryRowStatus {
  error?: string;
  /** The official library it is (the page knows which ones are served). */
  official?: string;
  /** Another table. */
  nested?: boolean;
}

/** What the tables make of the official libraries, for lists that have them from their index. */
export interface OfficialLibraries {
  /** KiCad's own table is on and shown. */
  stock: boolean;
  /** Names that mean no library here, or another one. */
  off: string[];
  /** Names not to list. */
  hidden: string[];
  /** Rows that give an official library a nickname (or list it without KiCad's table). */
  aliases: { nickname: string; official: string; hidden: boolean }[];
}

/** The project's and the user's own libraries, in their tables' order, with what's in them. */
export type LibraryCatalog<Content> = {
  ok: boolean;
  error?: string;
  libs: ({
    nickname: string;
    scope: "project" | "org" | "user";
    /** As its table writes it. */
    uri: string;
    /** Why it can't be used (missing, unreadable, outside the project). */
    error?: string;
  } & Content)[];
  official: OfficialLibraries;
  /** The pinned libraries' nicknames: those the project's file pins, and the user's own (libraries.ts, PINNED). */
  pinned: { project: string[]; user: string[] };
  /** Tables that can't be read. */
  tableErrors: string[];
};

/** Footprints: [name, description, keywords, pad count, "smd" | "tht" | "mixed" | ""] */
export type FootprintCatalog = LibraryCatalog<{ footprints: [string, string, string, number, string][] }>;
/** Symbols: [name, description, keywords, units, power] */
export type SymbolCatalog = LibraryCatalog<{ hidden: boolean; symbols: [string, string, string, number, boolean][] }>;

/** The project's and the user's own design blocks: [name, description, keywords, has a sheet, has a layout, its fields] */
export interface DesignBlockCatalog {
  ok: boolean;
  error?: string;
  libs: { nickname: string; scope: "project" | "org" | "user"; uri: string; error?: string; blocks: DesignBlockRow[] }[];
  /** Tables that can't be read. */
  tableErrors: string[];
}
export type DesignBlockRow = [string, string, string, boolean, boolean, Record<string, string>];

/** A design block of the project's or the user's own libraries. */
export interface DesignBlockRef {
  lib: string;
  name: string;
}

/** How a design block goes in (core-harness/src/design_blocks.h). */
export interface DesignBlockPlacement extends DesignBlockRef {
  /** As one group, linked to the block. */
  group: boolean;
  /** Its symbols keep their references, even where the schematic has them already. */
  keepAnnotations?: boolean;
}

/** What a design block says about itself: the fields go on the sheet it is placed as, in this order. */
export interface DesignBlockInfo {
  name: string;
  description: string;
  keywords: string;
  fields: [string, string][];
}

/** The text of a block's file made from a selection (or everything), the name it suggests, and the block a group that
 *  was saved is linked to. */
export type DesignBlockText = { ok: boolean; error?: string; text?: string; name?: string; block?: DesignBlockRef; fields?: [string, string][] };

/** What Repeat Layout copies (core-harness/src/layout_channels.h); `anchor`: the footprint that the copies are aligned by. */
export interface RepeatLayoutOptions {
  placement: boolean;
  routing: boolean;
  connectedOnly: boolean;
  other: boolean;
  group: boolean;
  locked: boolean;
  anchor: string | null;
}

/** A circuit that Repeat Layout could copy to: `error` and `reasons` say why it can't, `missing` what it lacks. */
export interface RepeatChannel {
  id: string;
  name: string;
  parts: string[];
  refs: string[];
  ok: boolean;
  on: boolean;
  linked: boolean;
  error: string;
  reasons: string[];
  missing: string[];
}

export interface RepeatLayoutResult extends EditResult {
  from: "selection" | "area";
  name: string;
  parts: { kiid: string; ref: string }[];
  options: RepeatLayoutOptions;
  link: boolean;
  channels: RepeatChannel[];
  /** The copied footprints' new group. */
  created?: string;
}

/** pcbnew's Append Board (core-harness/src/pcb_design_blocks.h): what the other board holds, and how it goes with this. */
export interface AppendPreview extends LayoutPreview {
  items: number;
  copperLayersHere: number;
  /** The references both boards use. */
  sameReferences: string[];
}

/** What a block's layout looks like (nm), as FootprintPreview's shapes. */
export interface LayoutPreview {
  ok: boolean;
  error?: string;
  bbox: [number, number, number, number];
  layers: Record<string, number[][]>;
  footprints: number;
  copperLayers: number;
}

/** What a block's sheet looks like: an SVG in mm, and where on it the block is. */
export interface SheetPreview {
  ok: boolean;
  error?: string;
  svg: string;
  bbox: [number, number, number, number];
  symbols: number;
}

/** A library a command names: in the core, an official one to fetch, or missing (@a error says why). */
export interface LibraryNeed {
  nickname: string;
  available: boolean;
  official?: string;
  error?: string;
}

/** Where a part, or something in it, is: "here" is the open library, "file" the other copy. */
export type LibraryPartStatus = "here" | "file" | "changed";

/** A property that differs, with KiCad's text of its values. */
export interface LibraryChange {
  name: string;
  here: string;
  file: string;
}

/** What differs between two copies of a library. A changed part that lists nothing differs in a detail that has no name. */
export interface LibraryComparison {
  /** How many parts are the same in both. */
  same: number;
  parts: { name: string; status: LibraryPartStatus; changes: LibraryChange[]; items: { type: string; key?: string; status: LibraryPartStatus; changes: LibraryChange[] }[] }[];
}

/** A part in each copy: a symbol's SVG, or a footprint's shapes. */
export interface LibraryPartPictures {
  here?: string | FootprintPreview;
  file?: string | FootprintPreview;
  unitNames?: string[];
  bodyStyleNames?: string[];
}

/** A library footprint's shapes for the chooser's preview (core-harness/src/footprints.h), nm. */
export interface FootprintPreview {
  ok: boolean;
  error?: string;
  lib: string;
  name: string;
  descr: string;
  tags: string;
  pads: number;
  bbox: [number, number, number, number];
  /** Polygon outlines per layer class: [x0, y0, x1, y1, ...]. */
  layers: Record<string, number[][]>;
}

/** The shapes of a footprint that isn't in a library yet, from its file's text. */
export type TextPreview = Pick<FootprintPreview, "pads" | "bbox" | "layers"> & { ok: true } | { ok: false; error: string };

/** A microwave shape's sizes (nm, degrees), for pcbnew's microwave tools (core-harness/src/microwave.h). */
export interface MicrowaveShape {
  shape: "gap" | "stub" | "arcStub" | "polygon" | "inductor";
  /** The track's; without it, the board's current track width. */
  width?: number;
  /** A gap's width, a stub's length, an arc stub's radius. */
  size?: number;
  angle?: number;
  /** A polygon's shape description file, as text, and its size in place of the file's own. */
  file?: string;
  scale?: [number, number];
  type?: "normal" | "symmetrical" | "mirrored";
  /** An inductor's ends, the length of its track, and its value. */
  start?: [number, number];
  end?: [number, number];
  length?: number;
  value?: string;
}

/** What a shape looks like, or why there is none. */
export interface MicrowaveShapeInfo {
  ok: boolean;
  error?: string;
  width: number;
  scale?: [number, number];
  preview?: Pick<FootprintPreview, "bbox" | "layers">;
}

/**
 * The "update/reset" options of pcbnew's Change Footprints / Update Footprints dialogs (KiCad's
 * FOOTPRINT_EXCHANGE_OPTIONS). Each one left out takes the dialog's initial value for the mode.
 */
export interface FootprintExchangeOptions {
  matchPadPositions: boolean;
  removeExtraTexts: boolean;
  resetTextLayers: boolean;
  resetTextEffects: boolean;
  resetTextPositions: boolean;
  resetTextContent: boolean;
  resetFabricationAttrs: boolean;
  resetClearanceOverrides: boolean;
  reset3DModels: boolean;
  resetTransform: boolean;
}

/**
 * Which footprints to change or update (core-harness/src/footprints.h EditExchangeFootprints): an
 * explicit list, or one of the dialog's match modes ("all" in update mode only).
 */
export type FootprintExchangeRequest = {
  mode?: "change" | "update";
  options?: Partial<FootprintExchangeOptions>;
} & (
  | {
      /** Each footprint by reference or KIID, and (change mode) its library footprint "Library:Name". */
      exchanges: (({ ref: string } | { kiid: string }) & { libId?: string })[];
    }
  | {
      match: { by: "all" | "selected" | "reference" | "value" | "libId"; spec?: string; current?: string };
      /** The library footprint, "Library:Name" (change mode). */
      libId?: string;
    }
);

/** A footprint's text or field, positions relative to the footprint (nm, degrees). */
export interface FootprintText {
  name?: string;
  text: string;
  layer: string;
  visible: boolean;
  x: number;
  y: number;
  angle: number;
  size: [number, number];
  thickness: number;
  mirrored: boolean;
  keepUpright: boolean;
  uuid: string;
}

/** A board footprint in detail (footprints.h FootprintInfo). */
export interface FootprintDetails {
  kiid: string;
  libId: string;
  ref: string;
  value: string;
  x: number;
  y: number;
  orientation: number;
  layer: string;
  locked: boolean;
  attributes: number;
  zoneConnection: "inherited" | "none" | "thermal" | "solid" | "thermal_pth";
  clearance: number | null;
  solderMaskMargin: number | null;
  solderPasteMargin: number | null;
  solderPasteRatio: number | null;
  path: string;
  models: string[];
  pads: {
    number: string;
    uuid: string;
    net: string;
    x: number;
    y: number;
    copper: boolean;
    zoneConnection: FootprintDetails["zoneConnection"];
    clearance: number | null;
  }[];
  fields: (FootprintText & { name: string })[];
  texts: FootprintText[];
}

/** One footprint changed or updated, with the dialog's report line. */
export interface FootprintExchanged {
  ref: string;
  kiid: string;
  from: string;
  to: string;
  message: string;
  severity: "error" | "warning" | "info" | "action" | "other";
  updated: boolean;
  shifted: boolean;
  padChanges: { moved: number; added: number; removed: number };
  before: FootprintDetails;
  after?: FootprintDetails;
}

export interface FootprintExchangeResult extends EditResult {
  mode?: "change" | "update";
  /** The options as applied (the dialog's defaults plus the request's). */
  options?: FootprintExchangeOptions;
  results?: FootprintExchanged[];
}

/** Requests: type -> [request payload, response payload]. */
/** The request for an item's state, by the kind of document. */
export type StateOfRequest = `sharedcopper.${"collab" | "schcollab" | "symlibdoc" | "fplibdoc" | "sheetdoc"}.v1.StateOf`;

export interface Requests extends GerberRequests {
  "sharedcopper.core.v1.Init": [
    {
      coreUrl: string;
      /** The core's .wasm, fetched by the Worker with LoadProgress events. Without it the module finds its own (Node). */
      wasmUrl?: string;
      fontsUrl?: string;
      threads?: number;
      /** Test hook: the render loop reports the GPU device lost at this present (KICAD_RHI_LOSE_DEVICE). */
      loseGpuAt?: number;
    },
    { version: string; moduleMs: number; initMs: number; fonts: number; crossOriginIsolated: boolean },
  ];
  "sharedcopper.board.v1.Open": [
    { name: string; pcb: ArrayBuffer; pro?: ArrayBuffer },
    { board: number; loadMs: number; stats: BoardStats },
  ];
  "sharedcopper.board.v1.Close": [{ board: number }, Record<string, never>];
  /**
   * History (B1): load a version of the board (its canonical save at that seq) beside the live board,
   * without making it the board edits and collaboration go to. Attach the board surface to it to show
   * it; free it with CloseVersion once the live board is shown again.
   */
  "sharedcopper.board.v1.OpenVersion": [{ name: string; pcb: ArrayBuffer; pro?: ArrayBuffer }, { board: number; loadMs: number }];
  "sharedcopper.board.v1.CloseVersion": [{ board: number }, Record<string, never>];
  /**
   * Draw the board at this size (device pixels) with the renderer asked for (default "cairo"), into a
   * canvas the Worker owns; every frame comes back as a Frame event carrying its image. WebGPU falls
   * back to Cairo when the browser has none or the GPU canvas fails (`fallback` says why). A viewer
   * that was attached before keeps its camera, layer toggles, highlight and selection, and camera ops
   * sent while it attaches apply to the new viewer. `board`: on the "sch" surface, a version of the schematic (0: the
   * live one).
   */
  "sharedcopper.viewer.v1.Attach": [
    { board: number; width: number; height: number; renderer?: Renderer; theme?: CanvasTheme | CanvasColors } & OnSurface,
    { viewer: number; layers: LayerInfo[]; camera: Camera; renderer: Renderer; gpu?: string; fallback?: string },
  ];
  "sharedcopper.viewer.v1.Resize": [{ width: number; height: number } & OnSurface, Record<string, never>];
  /** KiCad's own layer presets. */
  "sharedcopper.viewer.v1.LayerPresets": [Record<string, never>, { presets: LayerPreset[] }];
  "sharedcopper.viewer.v1.Layers": [OnSurface, { layers: LayerInfo[] }];
  "sharedcopper.viewer.v1.SetLayerVisible": [{ layer: number; visible: boolean } & OnSurface, Record<string, never>];
  /**
   * Draw a hidden layer faintly (-1: none), for the layer list's hover. Only the drawing changes: the
   * layer stays hidden for selection. Showing or hiding that layer ends the preview.
   */
  "sharedcopper.viewer.v1.PreviewLayer": [{ layer: number } & OnSurface, Record<string, never>];
  "sharedcopper.viewer.v1.HitTest": [{ x: number; y: number }, { item: HitItem | null }];
  /** pcbnew's net highlight (no nets: none). `chain`: with all the nets of the first one's net chain, in `color` (the
   *  schematic's: a board file has none). The reply's chain: the first net's ("": it is in none). */
  "sharedcopper.viewer.v1.HighlightNet": [{ nets: number[]; chain?: boolean; color?: string }, { chain: string; nets: number[] }];
  /**
   * History (B1b): the visual diff on the board canvas, as KiCad's diff viewer draws one (core viewer.h
   * ViewerShowDiff): the board shown is the board after, `before` the board before (removed items are
   * drawn from it as ghosts). before 0 clears it. bbox: around every shape, nm. On the "sch" surface: schematics, and
   * the changes on the sheet shown, for every sheet shown while it's on.
   */
  "sharedcopper.viewer.v1.ShowDiff": [
    { before: number; added?: string[]; removed?: string[]; changed?: string[]; conflict?: string[] } & OnSurface,
    { shapes: number; bbox: [number, number, number, number] | null; ms: number },
  ];
  "sharedcopper.viewer.v1.Configure": [ViewerOptions & OnSurface, Record<string, never>];
  /** Put world (x0, y0) nm at the top-left corner at nmPerPixel, at width x height pixels. */
  "sharedcopper.viewer.v1.SetViewport": [
    { x0: number; y0: number; nmPerPixel: number; width: number; height: number } & OnSurface,
    { camera: Camera },
  ];
  /**
   * Answers once the surface's frame for everything answered before it has been sent (at once when
   * none is due). The Frame event comes before this answer, so the UI has it by then.
   */
  "sharedcopper.viewer.v1.WhenDrawn": [OnSurface, Record<string, never>];

  /**
   * Load a project's schematic hierarchy (eeschema's engine) from its files: relative path -> bytes
   * (the .kicad_sch sheets, the .kicad_pro, project libraries and settings); root is the root sheet's
   * path. Replaces the schematic loaded before. Attach the "sch" surface to draw it.
   */
  "sharedcopper.sch.v1.Open": [
    { files: Record<string, ArrayBuffer>; root: string },
    { sch: number; sheets: SheetInfo[]; loadMs: number },
  ];
  "sharedcopper.sch.v1.Close": [Record<string, never>, Record<string, never>];
  /**
   * History: load a version of the schematic (its sheet files, as the server keeps them) beside the live one, with the
   * project's other files as they are now. Attach the "sch" surface to it (`board`) to show it; the requests that look
   * (ShowSheet, HitTest, HighlightNet, Select, FindSymbols, NetSheets) are then about it. Free it with CloseVersion once
   * the live schematic is shown again.
   */
  "sharedcopper.sch.v1.OpenVersion": [{ sheets: ArrayBuffer }, { sch: number; sheets: SheetInfo[]; loadMs: number }];
  "sharedcopper.sch.v1.CloseVersion": [{ sch: number }, Record<string, never>];
  /** Show another sheet on the schematic canvas, zoomed to fit (eeschema's Enter/Leave Sheet). */
  "sharedcopper.sch.v1.ShowSheet": [{ path: string }, { sheet: SheetInfo; camera: Camera }];
  /** What is under a canvas point (device pixels) of the schematic canvas. */
  /** For shapes and images, nm (what connects keeps to 50 mil, and text to 10). */
  "sharedcopper.sch.v1.SetGrid": [{ size: number }, Record<string, never>];
  "sharedcopper.sch.v1.HitTest": [{ x: number; y: number }, { item: SchHit | null }];
  /** Highlight a net by name on the schematic ("" clears), as eeschema's net highlight. */
  "sharedcopper.sch.v1.HighlightNet": [{ net: string }, { chain: string }];
  /** All the nets of a net chain at once, the pins at its ends ringed: `ends` says where they are. */
  "sharedcopper.sch.v1.HighlightChain": [SchNetChainRef, { ok: boolean; error?: string; nets: string[]; color?: string; ends: { sheet: string; bbox: [number, number, number, number] }[] }];
  /** Draw these symbols (UUIDs on the sheet shown) as selected: the cross-probe target. */
  "sharedcopper.sch.v1.Select": [{ uuids: string[] }, Record<string, never>];
  /** Where symbols with these references are placed, one entry per unit, in hierarchy order. */
  "sharedcopper.sch.v1.FindSymbols": [{ refs: string[] }, { symbols: SymbolPlace[] }];
  /** The sheets a net is drawn on, in hierarchy order. */
  "sharedcopper.sch.v1.NetSheets": [{ net: string }, { sheets: string[] }];
  /** The decoupling links on the schematic (the symbols' "Decouples" fields, else the footprints'). */
  "sharedcopper.sch.v1.DecouplingLinks": [Record<string, never>, { links: SchDecouplingLink[] }];
  /** The parts on the schematic (no power symbols). */
  "sharedcopper.sch.v1.Parts": [Record<string, never>, { parts: SchPart[] }];
  /** What is on a part's pins, and the text of its field `field`. */
  "sharedcopper.sch.v1.PartPins": [{ ref: string; field: string }, SchPartPins];

  /** The board as KiCad's formatter writes it (kicad-cli `pcb upgrade` semantics), tracks in reload
   *  order (what every copy of a shared document saves). `board`: another board the core has loaded
   *  (a version from the history), instead of the live one. */
  "sharedcopper.board.v1.Save": [{ board?: number }, { data: ArrayBuffer }];
  "sharedcopper.board.v1.Origins": [Record<string, never>, BoardOrigins];
  "sharedcopper.board.v1.List": [{ class: string; limit?: number }, { items: ListedItem[] }];

  /** Apply ops through a commit (remote ops: capture false; undo/redo: capture true). */
  "sharedcopper.collab.v1.Apply": [{ ops: ApplyOp[]; capture: boolean }, EditResult];
  /** An earlier edit made again on the board as it is now, with its teardrops anew, and its fills (@a filled) and those
   *  it leaves stale: without what it changed on items that are @a gone. */
  "sharedcopper.collab.v1.Redo": [{ ops: CapturedOp[] }, EditResult & { gone?: number; filled?: boolean }];
  /** A plugin's request (an ApiRequest) on a document that is open here. */
  "sharedcopper.plugin.v1.Request": [{ document: "board" | "schematic"; request: Uint8Array; ask: PluginAsk }, PluginAnswer];
  /** What a plugin wrote on the board that is held for review, and what it said about it; it's no longer held. */
  "sharedcopper.plugin.v1.Take": [{ client: string }, { ops: ApplyOp[]; gone: number; messages: string[] }];
  "sharedcopper.plugin.v1.Forget": [{ client: string }, Record<string, never>];
  /** The open schematic's circuit for a simulator (core-harness/src/sch_simulation.h), once every model file that it
   *  names is there: `files`, by the path in the core that it was wanted at, are written first. */
  "sharedcopper.sim.v1.Circuit": [{ options: CircuitOptions & { absent?: string[] }; files: Record<string, ArrayBuffer> }, { wants: WantedFile[] } | (Circuit & { wants?: undefined })];
  /** The simulation model of a part, as it would be with `edit` (core-harness/src/sch_simulation.h). */
  "sharedcopper.sim.v1.Model": [{ options: PartOf & { edit?: ModelEdit; absent?: string[] }; files: Record<string, ArrayBuffer> }, { wants: WantedFile[] } | (PartModel & { wants?: undefined })];
  /** Many of a document's items at once: what `of` says of each. */
  "sharedcopper.collab.v1.StatesOf": [{ of: StateOfRequest; kiids: string[] }, { states: { state: ItemState | null; rounded?: boolean }[] }];
  /** `rounded`: applying the state may give an item a nanometer off from this one (a footprint at an odd angle). */
  "sharedcopper.collab.v1.StateOf": [{ kiid: string }, { state: ItemState | null; rounded?: boolean; parent?: string }];

  /** The same for the open schematic (core-harness/src/sch_collab.h): one document, all its sheets. */
  "sharedcopper.schcollab.v1.Apply": [{ ops: ApplyOp[]; capture: boolean }, EditResult];
  "sharedcopper.schcollab.v1.StateOf": [{ kiid: string }, { state: ItemState | null; parent?: string }];
  /** Every sheet file of the open schematic as KiCad saves it now ({"<path>": text}). */
  "sharedcopper.schcollab.v1.Save": [Record<string, never>, { files: Record<string, string> }];
  /** The schematic's items (top level), sorted by sheet file and KIID; "" for every file. */
  "sharedcopper.schcollab.v1.List": [{ file?: string; limit?: number }, { items: SchListedItem[] }];
  /**
   * A symbol library as a document (core-harness/src/sym_library.h). Open: from a document's canonical save (its
   * ids and all), or from the library's files (a library to look at: `folder` is a .kicad_symdir). Replaces the one
   * opened before. Attach the "symbol" surface to draw a symbol of it.
   */
  "sharedcopper.symlibdoc.v1.Open": [{ save: string } | { files: Record<string, string>; folder: boolean }, { symbols: LibSymbolRow[]; loadMs: number }];
  "sharedcopper.symlibdoc.v1.Close": [Record<string, never>, Record<string, never>];
  /** Apply ops, and an item's state, as collab.v1's. */
  "sharedcopper.symlibdoc.v1.Apply": [{ ops: ApplyOp[]; capture: boolean }, EditResult];
  "sharedcopper.symlibdoc.v1.StateOf": [{ kiid: string }, { state: ItemState | null; parent?: string }];
  /** The document's canonical save, as the server's copy saves it. */
  "sharedcopper.symlibdoc.v1.Save": [Record<string, never>, { save: string }];
  /** The symbols, by name. */
  "sharedcopper.symlibdoc.v1.Symbols": [Record<string, never>, { symbols: LibSymbolRow[] }];
  /** An edit of whole symbols; `kiid`: the symbol to show after it. */
  "sharedcopper.symlibdoc.v1.Edit": [LibSymbolEdit, EditResult & { kiid?: string; text?: string }];
  /** Show a symbol ("" for none), and which unit and body style of it (from 1). Zooms to fit another symbol. */
  "sharedcopper.symlibdoc.v1.Show": [LibSymbolShown, { shown: LibSymbolShown }];
  /** The symbol editor's View menu; KiCad's defaults are all on but `pinAltIcons`. */
  "sharedcopper.symlibdoc.v1.SetDisplay": [LibSymbolDisplay, Record<string, never>];
  /**
   * The open library (symlibdoc's or fplibdoc's) against another copy of it, from files (core-harness/src/lib_compare.h).
   * Again: once more, after an edit. Part: a part as it is in each, both in one box.
   */
  "sharedcopper.libcompare.v1.Open": [{ files: Record<string, string>; folder: boolean }, LibraryComparison];
  "sharedcopper.libcompare.v1.Again": [Record<string, never>, LibraryComparison];
  "sharedcopper.libcompare.v1.Part": [{ name: string; unit: number; bodyStyle: number }, LibraryPartPictures];
  "sharedcopper.libcompare.v1.Close": [Record<string, never>, Record<string, never>];
  /** A part of the open library as a picture: a symbol's SVG (KiCad's own), or a footprint's shapes. */
  "sharedcopper.libdoc.v1.Picture": [{ name: string; unit: number; bodyStyle: number }, { picture?: string | FootprintPreview }];
  /** A drawing sheet as a document (core-harness/src/wks_document.h), as symlibdoc's. */
  "sharedcopper.sheetdoc.v1.Open": [{ save: string } | { files: Record<string, string> }, Record<string, never>];
  "sharedcopper.sheetdoc.v1.Apply": [{ ops: ApplyOp[]; capture: boolean }, EditResult];
  "sharedcopper.sheetdoc.v1.StateOf": [{ kiid: string }, { state: ItemState | null; parent?: string }];
  "sharedcopper.sheetdoc.v1.Save": [Record<string, never>, { save: string }];
  /** One commit; `kiids`: what it added. `invalid`: the pointer refused ("/<key>"). */
  "sharedcopper.sheetdoc.v1.Edit": [SheetEdit, EditResult & { kiids?: string[]; invalid?: string }];
  /** KiCad's clipboard text of these items. */
  "sharedcopper.sheetdoc.v1.Copy": [{ kiids: string[] }, { text: string }];
  /** The items of a drawing sheet's text (the clipboard's, a file's), to add. */
  "sharedcopper.sheetdoc.v1.Read": [{ text: string }, { ok: boolean; error?: string; items?: SheetItemState[] }];
  "sharedcopper.sheetdoc.v1.Draw": [SheetDrawRequest, SheetDrawing];
  "sharedcopper.sheetdoc.v1.Choices": [Record<string, never>, SheetChoices];
  /**
   * A footprint library as a document (core-harness/src/fp_library.h), as symlibdoc's Open. The footprint shown is on
   * a board of its own, `board`, which becomes the open board: attach the "board" surface to draw it, and the board's
   * tools work on it.
   */
  "sharedcopper.fplibdoc.v1.Open": [{ save: string } | { files: Record<string, string> }, { footprints: LibFootprintRow[]; board: number; loadMs: number }];
  "sharedcopper.fplibdoc.v1.Close": [Record<string, never>, Record<string, never>];
  "sharedcopper.fplibdoc.v1.Apply": [{ ops: ApplyOp[]; capture: boolean }, EditResult];
  "sharedcopper.fplibdoc.v1.StateOf": [{ kiid: string }, { state: ItemState | null; parent?: string; files?: Record<string, string> }];
  "sharedcopper.fplibdoc.v1.Save": [Record<string, never>, { save: string }];
  /** The footprints, by name. */
  "sharedcopper.fplibdoc.v1.Footprints": [Record<string, never>, { footprints: LibFootprintRow[] }];
  /** An edit of whole footprints; `kiid`: the footprint to show after it. */
  "sharedcopper.fplibdoc.v1.Edit": [LibFootprintEdit, EditResult & { kiid?: string; text?: string }];
  /** Show a footprint ("" for none), and zoom to fit it. */
  "sharedcopper.fplibdoc.v1.TextPreview": [{ text: string }, { preview: TextPreview }];
  "sharedcopper.fplibdoc.v1.Show": [{ kiid: string }, Record<string, never>];
  /** The pad table of the footprint shown (core-harness/src/fp_pads.h). */
  "sharedcopper.fplibdoc.v1.PadTable": [PadTableStep, PadTable];
  /** Renumber Pads: the pads the pointer passed over going from one point to another (nm), in its order. */
  "sharedcopper.fplibdoc.v1.PadsAlong": [{ from: Pt; to: Pt }, { ok: boolean; error?: string; pads?: PadAt[] }];
  /** Give pads their new numbers, in the order they were numbered: one edit. */
  "sharedcopper.fplibdoc.v1.RenumberPads": [{ numbers: [kiid: string, number: string][] }, EditResult];
  /**
   * Edit Pad as Graphic Shapes: `kiid`'s pad begins it (its shape becomes graphics); without one, Finish Pad Edit (what
   * touches it becomes its shape). `pad`: the one being edited after it, `layer`: the copper layer its shapes are on.
   */
  "sharedcopper.fplibdoc.v1.EditPad": [{ kiid?: string }, EditResult & { pad?: string; layer?: number }];
  /** The pad being edited as shapes ("": none): someone else's change may have ended it. */
  "sharedcopper.fplibdoc.v1.EditedPad": [Record<string, never>, { pad: string }];
  /** Footprint Properties, the Footprint Checker, and Cleanup Graphics, on the footprint shown. */
  "sharedcopper.fplibdoc.v1.Properties": [FpPropertiesStep, FpPropertiesReply];
  /** One UI event of the symbol editor's tools, on the symbol shown. */
  "sharedcopper.symtool.v1.Event": [SymToolEvent, SymToolReply];
  /** The same for an event that edits. */
  "sharedcopper.symtool.v1.Edit": [SymEditEvent, SymToolReply & EditResult];
  "sharedcopper.symtool.v1.PinTable": [SymPinTableStep, SymPinTable];
  /** Symbol Properties, Update Symbol Fields, Flatten Symbol, and the Symbol Checker. */
  "sharedcopper.symlibdoc.v1.Properties": [SymPropertiesStep, SymPropertiesReply];
  /** Set properties of a schematic item by KiCad property name (sch_collab.h). */
  "sharedcopper.schedit.v1.SetProps": [{ kiid: string; values: Record<string, string | number | boolean> }, EditResult];

  /**
   * The schematic's tools (core-harness/src/sch_selection.h): eeschema's selection tool one UI event
   * at a time on the sheet shown (points nm; mods 1 Shift, 2 Ctrl, 4 Alt), its move tool (M moves,
   * G drags with the wires following; the pointer's moves are the MoveTo notification), and its edit
   * tool's rotate, mirror and delete. Edits return their ops with the selection after them.
   */
  "sharedcopper.schselect.v1.Configure": [SchSelectionSettings, SchSelectionResult & SchSelectionSettings];
  "sharedcopper.schselect.v1.Click": [{ x: number; y: number; mods: number }, SchSelectionResult];
  "sharedcopper.schselect.v1.Disambiguate": [{ x: number; y: number; mods: number }, SchSelectionResult];
  "sharedcopper.schselect.v1.Choose": [SchSelectionChoice, SchSelectionResult];
  "sharedcopper.schselect.v1.DoubleClick": [
    { x: number; y: number; mods: number },
    SchSelectionResult & { action?: "properties" | "enterSheet" | "enterGroup"; sheet?: string },
  ];
  "sharedcopper.schselect.v1.DragStart": [
    { x: number; y: number; mods: number },
    SchSelectionResult & { action?: "area" | "move" | "drag" | "tableCells" | "none" },
  ];
  "sharedcopper.schselect.v1.AreaMove": [{ x: number; y: number }, SchSelectionResult & { mode?: "inside" | "touching" }];
  "sharedcopper.schselect.v1.AreaEnd": [{ x: number; y: number }, SchSelectionResult];
  /** The whole outline drawn so far (x, y, x, y, ...), instead of AreaMove and AreaEnd. */
  "sharedcopper.schselect.v1.Lasso": [{ points: number[]; end: boolean }, SchSelectionResult];
  "sharedcopper.schselect.v1.Cancel": [Record<string, never>, SchSelectionResult & { cleared?: string }];
  "sharedcopper.schselect.v1.Set": [{ kiids: string[] }, SchSelectionResult];
  /** eeschema's Interactive Delete Tool: what a click there deletes, bright until the next call; {}: nothing is. With
   *  "take" it is selected instead, for the Delete that follows. */
  "sharedcopper.schselect.v1.Deletable": [{ x?: number; y?: number; take?: boolean }, DeletableItem];
  "sharedcopper.schselect.v1.Get": [Record<string, never>, SchSelectionResult];
  /** Enter the selected group, as a double click on it does; leave it, and it is selected. */
  "sharedcopper.schselect.v1.EnterGroup": [Record<string, never>, SchSelectionResult];
  "sharedcopper.schselect.v1.LeaveGroup": [Record<string, never>, SchSelectionResult];
  /** M / G; where the item under the pointer is ambiguous the reply has `pending` (eeschema's
   *  clarification menu) and nothing moves: again with `choice` (a candidate's KIID, "all", or ""
   *  with `more`), as sharedcopper.schselect.v1.Choose. */
  "sharedcopper.schedit.v1.MoveBegin": [
    { kind: SchMoveKind; x: number; y: number; choice?: string; more?: boolean },
    SchSelectionResult & { items?: string[]; error?: string },
  ];
  "sharedcopper.schedit.v1.MoveEnd": [Record<string, never>, EditResult & SchSelectionResult];
  "sharedcopper.schedit.v1.MoveCancel": [Record<string, never>, Record<string, never>];
  "sharedcopper.schedit.v1.Rotate": [{ clockwise: boolean; x: number; y: number }, EditResult & SchSelectionResult];
  "sharedcopper.schedit.v1.Mirror": [{ vertical: boolean; x: number; y: number }, EditResult & SchSelectionResult];
  "sharedcopper.schedit.v1.Delete": [{ x: number; y: number }, EditResult & SchSelectionResult];
  /** As sharedcopper.edit.v1.Group, on the sheet shown (core-harness/src/sch_groups.h). */
  "sharedcopper.schedit.v1.Group": [{ action: GroupAction; kiids: string[]; name?: string }, EditResult & { kiids?: string[] }];
  /** As sharedcopper.edit.v1.ImagePreview and ImageToOutlines, for an image on the sheet shown. */
  "sharedcopper.schedit.v1.ImagePreview": [ImagePreviewRequest, GraphicsPreview];
  "sharedcopper.schedit.v1.ImageToOutlines": [{ kiid: string; threshold: number; invert: boolean }, EditResult & ImageOutlines];
  /** eeschema's Swap / Swap Pins / Swap Pin Labels / Swap Unit Labels on the selection; `message` is
   *  eeschema's info-bar reason when it refuses. During a move, Swap swaps the moving items. */
  "sharedcopper.schedit.v1.Swap": [
    { kind: SchSwapKind; x: number; y: number },
    EditResult & SchSelectionResult & { message?: string; moving?: boolean },
  ];
  /** The Attributes menu's toggles on the selection (for the variant this browser views). */
  "sharedcopper.schedit.v1.ToggleAttribute": [{ name: SchAttribute; x: number; y: number }, EditResult & SchSelectionResult];
  "sharedcopper.schselect.v1.Actions": [Record<string, never>, SchSelectionActions];
  /** A menu command on the selection, or on what is under the pointer (core-harness/src/sch_commands.h). `message`: why
   *  nothing was done. `text`: what "copyAsText" or "exportTableCsv" makes. `follow`: "repeat" is of a symbol, which
   *  "repeatSymbol" starts to move. `patterns`: "netPatterns", which take the selection's nets into a net class.
   *  `link`: "datasheet", of the symbol selected or under the pointer. `file`: "linkFile", what a link names. */
  "sharedcopper.schedit.v1.Command": [
    { command: SchCommandName | "repeatSymbol" | "netPatterns" | "datasheet" | "linkFile"; x: number; y: number; name?: string },
    EditResult & SchSelectionResult & SchCommandReply,
  ];
  /** The points of what is selected; "up", "add", and "remove" have ops. */
  "sharedcopper.schselect.v1.Points": [SchPointEvent, SchSelectionResult & EditResult];
  /** eeschema's Table Properties dialog, of a table on the sheet shown, or of the one a cell is in. */
  "sharedcopper.schedit.v1.TableProperties": [{ kiid: string }, TextDialog];
  "sharedcopper.schedit.v1.SetTableProperties": [{ kiid: string; controls: TableControls }, EditResult];
  /** A symbol pin's alternate function ("" or the pin's own name: its default). */
  "sharedcopper.schedit.v1.SetPinAlt": [{ kiid: string; alt: string }, EditResult];
  /** Put a pin plan onto a part (the pin planner), all as one step. */
  "sharedcopper.schedit.v1.PlanPins": [SchPinPlan, EditResult];
  /** Change Symbols / Update Symbols from Library: the dialog's state for its choices (the libraries
   *  it needs; the official ones not yet in the core are fetched first), then the change (one group). */
  "sharedcopper.schchange.v1.Info": [ChangeSymbolsRequest, ChangeSymbolsInfo];
  "sharedcopper.schchange.v1.Apply": [ChangeSymbolsRequest, EditResult & { processed?: number; messages?: ReportLine[] }];
  /** eeschema's Edit Symbol Library Links: the library symbols in use, and other ones for them (one group). */
  "sharedcopper.schchange.v1.Links": [Record<string, never>, { ok: true; links: SymbolLink[]; libraries: LibraryNeed[] } | { ok: false; error: string }];
  "sharedcopper.schchange.v1.EditLinks": [{ links: { from: string; to: string }[]; updateFields: boolean }, EditResult & { processed?: number; messages?: ReportLine[] }];
  /** Save Symbols to Library: the library symbols in use; then the library they come from now (one group). */
  "sharedcopper.schchange.v1.Parts": [{ power?: boolean; selected?: string[] }, DesignParts];
  "sharedcopper.schchange.v1.LinkParts": [LinkPartsRequest, EditResult & { count?: number }];
  /** eeschema's Compare Symbol with Library. */
  "sharedcopper.schchange.v1.Compare": [{ kiid: string }, SymbolComparison];
  /** Design variants: the project's (an op group per change) and the one this browser views (not an op). */
  /** pcbnew's Footprint Fields Table (core-harness/src/board_fields_table.h); its presets are the piece "board-bom-presets". */
  "sharedcopper.boardfields.v1.Open": [{ preset?: BomPreset | null; scope?: FieldsScope; path?: string; items?: string[] }, FieldsTable];
  "sharedcopper.boardfields.v1.View": [Record<string, never>, FieldsTable];
  "sharedcopper.boardfields.v1.Do": [{ do: FieldsAction[] }, FieldsTable];
  "sharedcopper.boardfields.v1.Apply": [Record<string, never>, EditResult & { changed?: boolean }];
  "sharedcopper.boardfields.v1.Export": [{ format: BomFormat }, { ok: boolean; error?: string; text: string }];
  "sharedcopper.boardfields.v1.Close": [Record<string, never>, Record<string, never>];
  "sharedcopper.boardfields.v1.Presets": [Record<string, never>, BomPresets];
  /** The fields tables of the library that is open (core-harness/src/lib_fields_table.h). Their presets are the user's own, "own". */
  "sharedcopper.libfields.v1.Open": [{ kind: LibraryPartKind; preset?: BomPreset | null; scope?: FieldsScope; items?: string[] }, FieldsTable];
  "sharedcopper.libfields.v1.View": [{ kind: LibraryPartKind }, FieldsTable];
  "sharedcopper.libfields.v1.Do": [{ kind: LibraryPartKind; do: FieldsAction[] }, FieldsTable];
  "sharedcopper.libfields.v1.Apply": [{ kind: LibraryPartKind }, EditResult & { changed?: boolean }];
  "sharedcopper.libfields.v1.Export": [{ kind: LibraryPartKind; format: BomFormat }, { ok: boolean; error?: string; text: string }];
  "sharedcopper.libfields.v1.Close": [{ kind: LibraryPartKind }, Record<string, never>];
  "sharedcopper.libfields.v1.Presets": [{ kind: LibraryPartKind; own: unknown }, BomPresets];
  "sharedcopper.libfields.v1.SavePreset": [{ own: unknown; change: Record<string, unknown> }, { ok: boolean; error?: string; own?: unknown }];
  "sharedcopper.boardvariant.v1.List": [Record<string, never>, DesignVariants];
  "sharedcopper.boardvariant.v1.Edit": [DesignVariantEditRequest, EditResult & Partial<DesignVariants>];
  /** Shows the variant "name" ("" the default) in this browser: no edit. */
  "sharedcopper.boardvariant.v1.SetCurrent": [{ name: string }, DesignVariants];
  "sharedcopper.schvariant.v1.List": [Record<string, never>, DesignVariants];
  /** The library symbol ("lib:name") that a symbol has in the variant that is shown; "": its own again. */
  "sharedcopper.schvariant.v1.SetSymbol": [{ kiid: string; libId: string }, EditResult & { issues?: string[] }];
  "sharedcopper.schvariant.v1.Edit": [DesignVariantEditRequest, EditResult & Partial<DesignVariants>];
  "sharedcopper.schvariant.v1.SetCurrent": [{ name: string }, DesignVariants];
  /** Schematic Setup: every page, and a page's changes (one op group; `invalid`: the pointer refused). */
  "sharedcopper.schsetup.v1.Get": [Record<string, never>, SchSetup];
  "sharedcopper.schsetup.v1.Set": [SchSetupSetRequest, EditResult & { state?: Record<string, unknown>; invalid?: string }];
  /** Embedded Files' Add (the file's bytes as base64; a file of that name is replaced) and a file's bytes. */
  "sharedcopper.schsetup.v1.EmbedFile": [{ name: string; data: string }, EditResult & { state?: Record<string, unknown> }];
  "sharedcopper.schsetup.v1.EmbeddedFile": [{ name: string }, { ok: boolean; error?: string; name?: string; data?: string }];
  /** Page Settings: the board's page, and the schematic's (the sheet's at @a sheet); a change is one op group, and a
   *  preview changes nothing. */
  "sharedcopper.page.v1.Get": [Record<string, never>, BoardPageSettings];
  "sharedcopper.page.v1.Apply": [PageChanges, EditResult & { invalid?: string }];
  "sharedcopper.page.v1.Preview": [PagePreviewRequest, PagePreview];
  "sharedcopper.schpage.v1.Get": [{ sheet: string }, SchPageSettings];
  "sharedcopper.schpage.v1.Apply": [PageChanges, EditResult & { invalid?: string }];
  "sharedcopper.schpage.v1.Preview": [PagePreviewRequest & { sheet: string }, PagePreview];
  /** Find and Replace (every match; one match replaced; Replace All) and the net navigator (nets, a net's items). */
  "sharedcopper.schfind.v1.Find": [SchFindRequest, { ok: boolean; error?: string; matches: SchFindMatch[]; message?: string }];
  "sharedcopper.schfind.v1.Replace": [SchFindRequest & { match: SchFindMatch }, EditResult & { replaced?: boolean }];
  "sharedcopper.schfind.v1.ReplaceAll": [SchFindRequest, EditResult & { count?: number }];
  "sharedcopper.schfind.v1.Nets": [Record<string, never>, { ok: boolean; error?: string; nets: string[] }];
  "sharedcopper.schfind.v1.Net": [{ net: string }, SchNetNavigatorNet];
  /** The hierarchy navigator's Rename and Edit Page Number on a sub-sheet (one edit each). */
  "sharedcopper.schfind.v1.SheetRename": [{ path: string; name: string }, EditResult];
  "sharedcopper.schfind.v1.SheetPage": [{ path: string; page: string }, EditResult];
  /** Net chains (core-harness/src/sch_net_chains.h): the schematic's, and the ones that could be made: at a part or a net, or
   *  between two parts or pins ("R1", "R1.2"; `problem`: why there is none). Making one; the selected item's net out of
   *  its chain (the parts that join it block); the selected pin as the chain's first (0) or other (1) end. */
  "sharedcopper.schchains.v1.List": [{ from?: string; to?: string; net?: string }, { ok: boolean; error?: string; chains: SchNetChain[]; potentials: SchPotentialNetChain[]; problem?: string }];
  "sharedcopper.schchains.v1.Create": [{ name: string; from: SchNetChainEnd; to: SchNetChainEnd; manual?: boolean }, EditResult];
  // (left: whether there is still a chain without the net)
  "sharedcopper.schchains.v1.Take": [Record<string, never>, EditResult & { count?: number; left?: boolean }];
  "sharedcopper.schchains.v1.SetEnd": [{ end: 0 | 1 }, EditResult];
  /** Board Setup: every page of the board's (the pieces it shares with the schematic, KiCad's defaults), and a
   *  page's changes (one op group on the board; `invalid`: the pointer refused). */
  "sharedcopper.boardsetup.v1.Get": [Record<string, never>, BoardSetup];
  /** Another board's settings, from its files' text. */
  "sharedcopper.boardsetup.v1.Of": [{ pcb: string; pro: string | null }, BoardSetup];
  /** Several pages' changes as one edit, all or none; the ones in `follow` go to the open schematic too. */
  "sharedcopper.boardsetup.v1.SetPages": [{ pages: { kiid: BoardSetupPage; changes: Record<string, unknown> }[]; follow: BoardSetupPage[] }, BoardPagesResult];
  /** KiCad's "Check rule syntax" on custom rules for the open board (core-harness/src/design_rules.h). */
  "sharedcopper.boardsetup.v1.CheckRules": [{ rules: string }, RuleCheck];
  "sharedcopper.boardsetup.v1.Set": [{ kiid: BoardSetupPage | "board-bom-presets"; changes: Record<string, unknown> }, EditResult & { invalid?: string; state?: Record<string, unknown> }];
  "sharedcopper.boardsetup.v1.EmbedFile": [{ name: string; data: string }, EditResult & { invalid?: string }];
  "sharedcopper.boardsetup.v1.EmbeddedFile": [{ name: string }, { ok: boolean; error?: string; name?: string; data?: string }];
  "sharedcopper.boardsetup.v1.Removals": [{ kiid: BoardSetupPage; changes: Record<string, unknown> }, BoardRemovals];
  "sharedcopper.boardsetup.v1.Stackup": [
    { state: Record<string, unknown>; copper_layers: number },
    { ok: boolean; error?: string; layers?: Record<string, unknown>; report?: string },
  ];
  "sharedcopper.schdraw.v1.Tool": [{ tool: SchDrawToolName }, SchDrawResult];
  "sharedcopper.schdraw.v1.Configure": [{ lineMode?: "free" | "90" | "45"; arcMode?: PcbArcMode }, SchDrawResult];
  "sharedcopper.schdraw.v1.Begin": [{ x: number; y: number; snap: boolean; props?: SchLabelProps | SchSymbolPick | SchImagePick | SchDrawSource }, SchDrawResult];
  "sharedcopper.schdraw.v1.Click": [{ x: number; y: number; snap: boolean; double: boolean }, SchDrawResult];
  /** What a finished text box or table waits for; null drops it. Not ok: the table goes on waiting. */
  "sharedcopper.schdraw.v1.Props": [{ text: string } | { controls: TableControls } | null, SchDrawResult];
  "sharedcopper.schdraw.v1.Finish": [Record<string, never>, SchDrawResult];
  "sharedcopper.schdraw.v1.UndoSegment": [Record<string, never>, SchDrawResult];
  "sharedcopper.schdraw.v1.Posture": [Record<string, never>, SchDrawResult];
  "sharedcopper.schdraw.v1.Cancel": [Record<string, never>, SchDrawResult];
  "sharedcopper.schdraw.v1.Transform": [{ rotate: boolean; ccwOrVertical: boolean }, SchDrawResult];
  /** The sheet tool: the sheet in hand placed with what the sheet dialog took (sch_drawing.h). */
  "sharedcopper.schdraw.v1.SheetPlace": [SchSheetProps, SchDrawResult];
  /**
   * eeschema's clipboard (core-harness/src/sch_clipboard.h): KiCad's clipboard text of the selection
   * (or the item under the point); Cut deletes it too; Paste and Duplicate start a move of what they
   * pasted (MoveTo / MoveEnd / MoveCancel).
   */
  "sharedcopper.schclip.v1.Copy": [{ x: number; y: number }, SchSelectionResult & { text?: string; error?: string }];
  "sharedcopper.schclip.v1.Cut": [{ x: number; y: number }, EditResult & SchSelectionResult & { text?: string }];
  "sharedcopper.schclip.v1.Paste": [
    { text: string; x: number; y: number; annotations?: PasteAnnotations },
    SchSelectionResult & { items?: string[]; messages?: string[]; sheetsPasted?: boolean; error?: string },
  ];
  /** Import Graphics' items pasted: held by the drawing's origin, or left where they are. */
  "sharedcopper.schclip.v1.Graphics": [
    { text: string; x: number; y: number; byOrigin: boolean },
    SchSelectionResult & { items?: string[]; messages?: string[]; error?: string },
  ];
  /** A design block's sheet placed as Paste places its text. */
  "sharedcopper.schclip.v1.Block": [DesignBlockPlacement & { x: number; y: number }, SchSelectionResult & { items?: string[]; messages?: string[]; error?: string }];
  "sharedcopper.schclip.v1.Duplicate": [{ x: number; y: number }, SchSelectionResult & { items?: string[]; error?: string }];
  /** eeschema's Annotate Schematic (core-harness/src/sch_hierarchy.h). */
  "sharedcopper.schannotate.v1.Defaults": [Record<string, never>, SchAnnotateOptions];
  "sharedcopper.schannotate.v1.Annotate": [Partial<SchAnnotateOptions>, EditResult & SchSelectionResult & { messages: SchAnnotateMessage[] }];
  "sharedcopper.schannotate.v1.Increment": [SchIncrement, EditResult & SchSelectionResult & SchIncremented];
  "sharedcopper.schannotate.v1.CountIncrement": [SchIncrement, SchIncremented & { ok: boolean; error?: string }];
  "sharedcopper.schannotate.v1.Clear": [Partial<SchAnnotateOptions>, EditResult & SchSelectionResult & { messages: SchAnnotateMessage[] }];
  /** pcbnew's Update PCB from Schematic and eeschema's Update Schematic from PCB on the project's
   *  board and schematic (core-harness/src/project_sync.h). A dry run is the dialog's preview. */
  "sharedcopper.board.v1.NetlistInfo": [{ text: string }, NetlistInfo];
  "sharedcopper.board.v1.ImportNetlist": [{ text: string; options: Partial<NetlistOptions>; dryRun: boolean }, UpdatePcbResult];
  "sharedcopper.board.v1.ImportSession": [{ text: string }, SessionImport];
  "sharedcopper.project.v1.UpdatePcbDefaults": [Record<string, never>, UpdatePcbOptions];
  "sharedcopper.project.v1.FootprintLibs": [Record<string, never>, { ok: boolean; error?: string; annotation?: boolean; annotationErrors?: string[]; libs?: LibraryNeed[] }];
  "sharedcopper.project.v1.UpdatePcb": [{ options: Partial<UpdatePcbOptions>; dryRun: boolean }, UpdatePcbResult];
  "sharedcopper.project.v1.UpdateSchematicDefaults": [Record<string, never>, UpdateSchematicOptions];
  "sharedcopper.project.v1.UpdateSchematic": [{ options: Partial<UpdateSchematicOptions>; dryRun: boolean }, UpdateSchematicResult];
  /** pcbnew's Geographical Reannotate; with `follow`, the schematic's references too (its ops as `schOps`). */
  "sharedcopper.project.v1.Reannotate": [{ options: ReannotateOptions; dryRun: boolean; follow: boolean }, ReannotateResult];
  /** Pin swaps by the autorouter (core-harness/src/project_swap.h): what the schematic's Swap fields allow (or of `swaps`,
   *  for chips whose pins are planned, those whose nets the board and the schematic agree on), and the
   *  schematic following `swapped`, whose routes are on the board as `ops` (`ops` back: with its nets' new names). */
  "sharedcopper.project.v1.Swaps": [{ swaps?: AutorouteSwap[] }, { ok: boolean; error?: string; swaps?: AutorouteSwap[]; notes?: string[] }];
  "sharedcopper.project.v1.FollowSwaps": [
    { swapped: AutorouteSwapped[]; ops: CapturedOp[] },
    { ok: true; ops: CapturedOp[]; schOps: CapturedOp[]; notes: string[] } | { ok: false; error: string },
  ];
  /** Re-linking's step on the board after Update Schematic from PCB (MAIL_PCB_UPDATE_LINKS). */
  "sharedcopper.project.v1.RelinkFootprints": [Record<string, never>, EditResult & { report?: ReportLine[] }];
  /** Assign Footprints (CvPcb's model, core-harness/src/cvpcb.h): the official libraries' footprint
   *  info (fp-info.json) into the core once, the symbol list, the filtered footprint list, a
   *  footprint's preview (from the project's library or the official one) and Apply (one op group). */
  "sharedcopper.cvpcb.v1.Load": [{ url: string }, { count: number; cached: boolean }];
  "sharedcopper.cvpcb.v1.Symbols": [{ allowDuplicateSheetNames?: boolean }, CvpcbSymbols];
  "sharedcopper.cvpcb.v1.Footprints": [CvpcbFootprintRequest, CvpcbFootprintList];
  "sharedcopper.cvpcb.v1.Assign": [{ assignments: { ref: string; fpid: string }[] }, EditResult & { changed?: boolean }];
  /** eeschema's Symbol Fields Table (core-harness/src/sch_fields_table.h): open it (a view preset, a
   *  scope), the table as it is now, its actions, Apply (one op group), the Export tab's text, close;
   *  the BOM presets, saving or deleting one of the project's (one op on its presets item). */
  "sharedcopper.fields.v1.Open": [{ preset?: BomPreset | null; scope?: FieldsScope; path?: string }, FieldsTable];
  "sharedcopper.fields.v1.View": [Record<string, never>, FieldsTable];
  "sharedcopper.fields.v1.Do": [{ do: FieldsAction[] }, FieldsTable];
  "sharedcopper.fields.v1.Apply": [Record<string, never>, EditResult & { changed?: boolean }];
  "sharedcopper.fields.v1.Export": [{ format: BomFormat }, { ok: boolean; error?: string; text: string }];
  "sharedcopper.fields.v1.Close": [Record<string, never>, Record<string, never>];
  "sharedcopper.fields.v1.Presets": [Record<string, never>, BomPresets];
  "sharedcopper.fields.v1.SavePreset": [
    { bom: BomPreset } | { format: BomFormat } | { deleteBom: string } | { deleteFormat: string },
    EditResult,
  ];
  /** eeschema's Sync Sheet Pins: every sheet's lists (or one sheet's), and the dialog's actions. */
  "sharedcopper.schsheet.v1.Pins": [{ path?: string }, { sheets: SchSheetPinLists[] }];
  "sharedcopper.schsheet.v1.Sync": [SchSheetPinsRequest, EditResult];
  /** The sheets of the hierarchy now (they change as sheets are added, pasted or removed). */
  "sharedcopper.sch.v1.Sheets": [Record<string, never>, { sheets: SheetInfo[] }];
  /**
   * eeschema's ERC (core-harness/src/sch_erc.h): Run on this page's copy (markers on the sheets),
   * the markers now as a report, a server job's report shown, the markers removed, and a violation
   * excluded or included again (an op on the project's exclusion set).
   */
  /** With the project's simulation models, by their paths in it (they aren't loaded with the sheets). */
  "sharedcopper.scherc.v1.Libraries": [Record<string, never>, { ok: boolean; symbols?: LibraryNeed[]; footprints?: LibraryNeed[] }];
  "sharedcopper.scherc.v1.Run": [{ models?: Record<string, ArrayBuffer> }, SchErcReport];
  "sharedcopper.scherc.v1.Report": [Record<string, never>, SchErcReport];
  "sharedcopper.scherc.v1.Show": [{ report: { violations: ErcViolation[] } }, SchErcReport];
  "sharedcopper.scherc.v1.Findings": [PluginFindings, SchErcReport & { added: string[] }];
  "sharedcopper.scherc.v1.Clear": [Record<string, never>, Record<string, never>];
  "sharedcopper.scherc.v1.Exclude": [{ key: string; exclude: boolean; comment?: string }, SchErcReport & EditResult];
  /** The libraries the board's footprints name: the official ones that aren't here yet are fetched before a run. */
  "sharedcopper.pcbdrc.v1.Libraries": [Record<string, never>, { ok: boolean; libs?: LibraryNeed[] }];
  "sharedcopper.pcbdrc.v1.Run": [{ allTrackErrors?: boolean; parity?: boolean }, PcbDrcReport];
  "sharedcopper.pcbdrc.v1.Report": [Record<string, never>, PcbDrcReport];
  "sharedcopper.pcbdrc.v1.Show": [{ report: PcbDrcReport }, PcbDrcReport];
  "sharedcopper.pcbdrc.v1.Findings": [PluginFindings, PcbDrcReport & { added: string[] }];
  "sharedcopper.pcbdrc.v1.Clear": [Record<string, never>, Record<string, never>];
  "sharedcopper.pcbdrc.v1.Exclude": [{ keys: string[]; exclude: boolean; comment?: string }, PcbDrcReport & EditResult];
  "sharedcopper.pcbdrc.v1.SaveReport": [{ format: "text" | "json" }, { ok: boolean; text?: string; error?: string }];
  "sharedcopper.pcbfind.v1.Find": [PcbFindOptions, { ok: boolean; error?: string; hits: PcbFindHit[] }];
  "sharedcopper.pcbfind.v1.Show": [{ kiid?: string; net?: string | string[] }, PcbFindShown];
  "sharedcopper.pcbfind.v1.ByProperties": [PropertySearchRequest, PropertySearchResult];
  /** What can follow "A." in an expression. */
  "sharedcopper.pcbfind.v1.Names": [Record<string, never>, { ok: boolean; properties: string[]; functions: string[] }];
  "sharedcopper.pcbnets.v1.List": [Record<string, never>, { ok: boolean; error?: string; copperLayers: number; nets: PcbNetRow[] }];
  "sharedcopper.pcbnets.v1.Rename": [{ net: string; name: string }, EditResult & { name?: string }];
  "sharedcopper.pcbnets.v1.Delete": [{ net: string }, EditResult & { items?: number }];
  "sharedcopper.pcbinspect.v1.Statistics": [PcbBoardStatsOptions, PcbBoardStats];
  "sharedcopper.pcbinspect.v1.Clearance": [{ a: string; b: string; layer?: number }, InspectionReport];
  "sharedcopper.pcbinspect.v1.Constraints": [{ item: string; layer?: number }, InspectionReport];
  "sharedcopper.pcbinspect.v1.DrcItem": [{ key: string; layer?: number }, InspectionReport];
  "sharedcopper.pcbinspect.v1.DrcCodes": [Record<string, never>, Record<string, "clearance" | "constraints">];
  /** What a 3D view of the board draws (core-harness/src/board_scene.h; read by app/src/view3d/scene.ts). */
  "sharedcopper.board3d.v1.Scene": [{ layers?: string[]; clipSilk?: boolean }, { data: ArrayBuffer }];
  /** The same of one footprint alone, its front up, with these models and this body in place of its own; in a library, of
   *  the footprint shown (core-harness/src/fp_models.h). */
  "sharedcopper.board3d.v1.FootprintScene": [{ kiid: string; models?: FpModel[]; body?: FpBody | null }, { data: ArrayBuffer }];
  "sharedcopper.board3d.v1.FootprintModels": [{ kiid: string }, FootprintModels];
  /** A file embedded in the footprint, else in the board, as base64. */
  "sharedcopper.board3d.v1.FootprintFile": [{ kiid: string; name: string }, { data: string }];
  "sharedcopper.edit.v1.FootprintModels": [{ kiid: string; changes: FootprintModelChanges }, EditResult & { at?: string }];
  /** KiCad's raytracer (core-harness/src/board_render.h; used by app/src/view3d/render.ts): one picture at a time. */
  "sharedcopper.board3d.v1.RenderStart": [{ options: BoardRenderOptions; models: { key: string; data: ArrayBuffer }[] }, Record<string, never>];
  /** A step of it (under a second), with the picture so far: every @a every th pixel (0: none), all of them when it is done. */
  "sharedcopper.board3d.v1.RenderStep": [{ every: number }, { progress: number; done: boolean; image: BoardRenderImage | null }];
  "sharedcopper.board3d.v1.RenderEnd": [Record<string, never>, Record<string, never>];
  /** pcbnew's geometric constraint tool, one call at a time. */
  "sharedcopper.constraints.v1.Do": [ConstraintCall, ConstraintResult];
  /** pcbnew's Measure tool (core-harness/src/pcb_measure.h): the ruler, local to this page. */
  /** The track under a point: one of a pair with its pair; `after`: another than this net's, and none of a pair. */
  "sharedcopper.pcbskew.v1.At": [{ x: number; y: number; reach: number; layer: number; after?: string }, { ok: boolean; hit?: PcbSkewHit | null }];
  /** The skew along `a`'s track and its pair's, or `b`'s; `turned`: the signal starts at the other end. */
  "sharedcopper.pcbskew.v1.Get": [{ a: { net: string; x: number; y: number }; b?: { net: string; x: number; y: number }; turned?: boolean }, PcbSkew];
  "sharedcopper.pcbmeasure.v1.Start": [{ units?: "mm" | "in" | "mils" }, MeasureResult];
  "sharedcopper.pcbmeasure.v1.Event": [{ type: "motion" | "click" | "down" | "up" | "cancel"; x: number; y: number; mods: number }, MeasureResult];
  "sharedcopper.pcbmeasure.v1.Stop": [Record<string, never>, MeasureResult];
  "sharedcopper.collab.v1.Fingerprint": [{ kiid: string }, { fp: string }];

  /** With @a aim the items follow a pointer (edit.v1.DragTo); without it they go by offsets (edit.v1.DragMove). bbox: the
   *  packed footprints' box. */
  "sharedcopper.edit.v1.DragBegin": [{ kiids: string[]; aim?: DragAim }, { ok: boolean; error?: string; bbox?: [number, number, number, number] }];
  /** R / F while the items follow the pointer (pcbnew's move): turn or flip them about the point it holds them by, in
   *  the drag's commit; bbox is their box less the drag's offset (nm). */
  "sharedcopper.edit.v1.DragRotate": [{ degrees: number }, { ok: boolean; error?: string; bbox?: [number, number, number, number] }];
  "sharedcopper.edit.v1.DragFlip": [Record<string, never>, { ok: boolean; error?: string; bbox?: [number, number, number, number] }];
  "sharedcopper.edit.v1.DragEnd": [Record<string, never>, EditResult];
  "sharedcopper.edit.v1.DragCancel": [Record<string, never>, Record<string, never>];
  "sharedcopper.edit.v1.Delete": [{ kiids: string[] }, EditResult];
  /** Set KiCad properties by name, e.g. {Reference: "R7"}. */
  "sharedcopper.edit.v1.SetProps": [{ kiid: string; values: Record<string, string | number | boolean> }, EditResult];
  "sharedcopper.edit.v1.ItemInfo": [{ kiid: string }, { info: ItemInfo | null }];
  "sharedcopper.edit.v1.Properties": [{ kiids: string[] }, BoardProperties];
  "sharedcopper.edit.v1.SetProperties": [{ kiids: string[]; values: Record<string, string | number | boolean | null> }, EditResult];
  /** Add, remove or rename a footprint field or a custom property on the items. */
  "sharedcopper.edit.v1.PropertyKey": [{ kiids: string[]; action: PropertyKeyAction; name: string; newName?: string }, EditResult];
  "sharedcopper.edit.v1.TextAndGraphicsInfo": [Record<string, never>, TextAndGraphicsInfo];
  "sharedcopper.edit.v1.PadProperties": [{ kiid: string }, PadProperties];
  /** pcbnew's text, text box and table dialogs (Properties…, E): one commit. */
  "sharedcopper.edit.v1.TextProperties": [{ kiid: string }, TextDialog];
  "sharedcopper.edit.v1.SetTextProperties": [{ kiid: string; controls: TextControls | TableControls }, EditResult & { warnings?: string[] }];
  /** pcbnew's Dimension Properties dialog (Properties…, E): one commit; with preview, nothing changes (the text the dialog's Preview shows). */
  "sharedcopper.edit.v1.DimensionProperties": [{ kiid: string }, DimensionDialog];
  "sharedcopper.edit.v1.SetDimensionProperties": [{ kiid: string; controls: DimensionControls; preview?: boolean }, EditResult & { preview?: string }];
  /** pcbnew's Barcode Properties dialog, of a barcode or of a new one at a point (nm). */
  "sharedcopper.edit.v1.BarcodeProperties": [{ kiid: string } | { x: number; y: number; layer: number }, BarcodeDialog];
  /** What the dialog's controls draw: an SVG path (nm) around the barcode's middle, and its box. */
  "sharedcopper.edit.v1.BarcodePreview": [{ controls: BarcodeControls }, { ok: boolean; error?: string; path?: string; box?: [number, number, number, number] }];
  /** The dialog's OK: one commit; without a KIID it adds the barcode. */
  "sharedcopper.edit.v1.SetBarcodeProperties": [{ kiid?: string; controls: BarcodeControls }, EditResult & { kiid?: string }];
  /** A new table follows the pointer from (x, y) as a paste does; "layer": the one it is on, for drawings or comments. */
  "sharedcopper.edit.v1.PlaceBoardTable": [
    { kind: BoardTableKind; layer: number; units: "mm" | "in" | "mils"; x: number; y: number },
    { ok: boolean; error?: string; kiids?: string[]; layer?: number },
  ];
  "sharedcopper.edit.v1.AddDrillMap": [{ layer: number }, EditResult & { kiid?: string; layer?: number }];
  "sharedcopper.edit.v1.BoardTableProperties": [{ kiid: string }, BoardTableDialog];
  "sharedcopper.edit.v1.SetBoardTableProperties": [{ kiid: string; controls: BoardTableControls }, EditResult];
  "sharedcopper.edit.v1.DrillSymbols": [Record<string, never>, DrillSymbols];
  "sharedcopper.edit.v1.ReferenceImageProperties": [{ kiid: string }, ReferenceImageDialog];
  /** "confirm": pcbnew's "very large" question (nothing changed): asked again with confirmLarge. */
  /** The image as Convert to Outlines will trace it (core-harness/src/image_preview.h). */
  "sharedcopper.edit.v1.ImagePreview": [ImagePreviewRequest, GraphicsPreview];
  /** pcbnew's Convert to Outlines: the image becomes a group of filled shapes on the layer. */
  "sharedcopper.edit.v1.ImageToOutlines": [{ kiid: string; threshold: number; invert: boolean; layer: number }, EditResult & ImageOutlines];
  "sharedcopper.edit.v1.SetReferenceImageProperties": [{ kiid: string; controls: ReferenceImageControls }, EditResult & { confirm?: string }];
  /** With orig (the controls the dialog opened with), only what differs from it is applied: others' changes since then stay. */
  "sharedcopper.edit.v1.SetPadProperties": [
    { kiid: string; controls: PadControls; orig?: PadControls; check?: boolean },
    EditResult & { errors?: string[]; warnings?: string[]; controls?: PadControls; info?: PadDialogInfo },
  ];
  "sharedcopper.edit.v1.PadSettings": [PadSettingsRequest, EditResult & { buffer?: PadBuffer; count?: number }];
  /** Edit Text and Graphics Properties: one commit; count is the items the scope and filters picked. */
  "sharedcopper.edit.v1.EditTextAndGraphics": [TextAndGraphicsRequest, EditResult & { count?: number }];
  "sharedcopper.edit.v1.TracksAndViasInfo": [Record<string, never>, TracksAndViasInfo];
  /** Edit Track & Via Properties: one commit; count is the tracks and vias the scope and filters picked. */
  "sharedcopper.edit.v1.EditTracksAndVias": [TracksAndViasRequest, EditResult & { count?: number }];
  /** Cleanup Tracks & Vias: a dry run lists the changes; else one commit. */
  "sharedcopper.edit.v1.CleanupTracksAndVias": [CleanupRequest, EditResult & { items?: CleanupChange[] }];
  /** Remove Unused Pads, or the pads on all layers again: one commit; count is the pads and vias that change. */
  "sharedcopper.edit.v1.RemoveUnusedPads": [UnusedPadsRequest, EditResult & { count?: number }];
  /** Swap Layers: what is on a copper layer goes to another ([from, to]); one commit. */
  "sharedcopper.edit.v1.SwapLayers": [{ dryRun?: boolean; layers: [number, number][] }, EditResult & { count?: number }];
  /** Global Deletions: one commit; left is the locked items that stay. */
  "sharedcopper.edit.v1.GlobalDeletions": [GlobalDeletionsRequest, EditResult & { count?: number; left?: number }];
  /** Embed 3D Models: a dry run lists the models that aren't embedded; else these files go into the board, and count is the footprints that use them. */
  "sharedcopper.edit.v1.EmbedModels": [
    { dryRun: true } | { models: { file: string; parts: { name: string; data: string }[] }[] },
    EditResult & { count?: number; models?: { file: string; footprints: string[] }[] },
  ];
  "sharedcopper.edit.v1.TeardropsInfo": [Record<string, never>, TeardropsInfo];
  /** Edit Teardrops: one commit (the targets' design settings with it); count is the pads and vias picked. */
  "sharedcopper.edit.v1.EditTeardrops": [TeardropsRequest, EditResult & { count?: number }];
  "sharedcopper.edit.v1.ViaStitchPreview": [{ controls: Partial<ViaStitchControls> }, ViaStitchPreview];
  /** The dialog of a via stitch (or of one of its vias). */
  "sharedcopper.edit.v1.ViaStitchProperties": [{ kiid: string }, ViaStitchDialog];
  "sharedcopper.edit.v1.SetViaStitchProperties": [{ kiid: string; controls: Partial<ViaStitchControls> }, EditResult];
  /** pcbnew's Microvia Stack dialog on a placed stack (or a via or track of it), its OK, and Create Stack from Selection. */
  "sharedcopper.edit.v1.ViaStackProperties": [{ kiid: string }, ViaStackDialog];
  "sharedcopper.edit.v1.SetViaStackProperties": [{ kiid: string; controls: Partial<ViaStackControls> }, EditResult];
  "sharedcopper.edit.v1.CreateViaStack": [{ kiids: string[] }, EditResult & { kiid?: string }];
  /** Exclude From Stitching (stitch vias). */
  "sharedcopper.edit.v1.ExcludeStitchVias": [{ kiids: string[] }, EditResult];
  /** Clear Via Stitching Exclusions (stitches). */
  "sharedcopper.edit.v1.ClearStitchExclusions": [{ kiids: string[] }, EditResult];
  /** Copy Courtyard to Edge.Cuts (core-harness/src/footprints.h BoardOutlineFromCourtyards): footprint KIIDs */
  "sharedcopper.edit.v1.OutlineFromCourtyards": [{ kiids: string[] }, EditResult & { count?: number }];
  /** W / Shift+W, ' / \ on selected tracks and vias (only): one commit. */
  "sharedcopper.edit.v1.StepTrackViaSize": [
    { items: string[]; what: "trackWidth" | "viaSize"; increase: boolean },
    EditResult & { changed?: number; complexPadstacks?: number },
  ];
  /** Editing basics (core-harness/src/basics.h). */
  "sharedcopper.edit.v1.Rotate": [{ kiids: string[]; degrees: number }, EditResult];
  "sharedcopper.edit.v1.Flip": [{ kiids: string[] }, EditResult];
  /** pcbnew's Mirror; message: what it left out (footprints are flipped, not mirrored). */
  "sharedcopper.edit.v1.Mirror": [{ kiids: string[]; vertical: boolean }, EditResult & { message?: string }];
  /** The same about the line through two points. */
  "sharedcopper.edit.v1.MirrorLine": [{ kiids: string[]; from: [number, number]; to: [number, number] }, EditResult & { message?: string }];
  /** A point picked on the board, as KiCad's picker has it: on the grid or on what shows there (mods: 1 Shift, no
   *  snapping to items; 2 Ctrl, off the grid). It shows until PickEnd. With @a from, a line shows from there (@a angle45:
   *  with Ctrl at a multiple of 45°). */
  "sharedcopper.edit.v1.PickPoint": [
    { x: number; y: number; mods: number; from?: [number, number]; angle45?: boolean },
    { ok: boolean; error?: string; x: number; y: number },
  ];
  "sharedcopper.edit.v1.PickEnd": [Record<string, never>, Record<string, never>];
  /** Where a new footprint goes for a pointer there (mods: 2 Ctrl, off the grid): the grid's point, a sub-grid's
   *  included. @a angle: of the sub-grid it is turned for so far (degrees). The answer's is of the one there, and `turn`
   *  is what turns the footprint with it. `subGrids`: whether the board has any. */
  "sharedcopper.edit.v1.GridPoint": [
    { x: number; y: number; mods: number; angle: number },
    { ok: boolean; error?: string; x: number; y: number; angle: number; turn: number; subGrids: boolean },
  ];
  "sharedcopper.edit.v1.Corners": [{ kiid: string }, ItemCorners];
  /** pcbnew's Copy as Text: what the items say, a line for each. */
  "sharedcopper.edit.v1.ItemsText": [{ kiids: string[] }, { ok: boolean; error?: string; text: string }];
  /** Which commands fit the selection: BoardCommandName's, SelectionCommand's, and the menus' others. */
  "sharedcopper.edit.v1.MatchInfo": [{ kiid: string }, { ok: boolean; error?: string; kind: string; properties: MatchProperty[] }];
  "sharedcopper.edit.v1.MatchTargets": [{ source: string } & ({ x: number; y: number } | { from: [number, number]; to: [number, number] }), { ok: boolean; items?: string[]; text?: string }];
  "sharedcopper.edit.v1.MatchApply": [{ source: string; targets: string[]; keys: string[] }, EditResult & { changed?: number; message?: string }];
  "sharedcopper.edit.v1.CommandState": [Record<string, never>, { ok: boolean; error?: string; commands?: string[] }];
  "sharedcopper.edit.v1.Command": [BoardCommandRequest, BoardCommandResult];
  /** The board's tuning patterns, via stitching, and microvia stacks. */
  "sharedcopper.edit.v1.Generators": [Record<string, never>, { ok: boolean; items: BoardGenerator[] }];
  /** The ops of edits made one after the other, as one edit's. */
  "sharedcopper.edit.v1.MergeOps": [{ groups: CapturedOp[][] }, EditResult];
  /** pcbnew's Set Terminal Pad: a pad becomes its net chain's first end (0) or its other one (1). */
  "sharedcopper.edit.v1.NetChainEnd": [{ kiid: string; end: 0 | 1 }, EditResult];
  /** pcbnew's Toggle Lock, Lock and Unlock (BOARD_EDITOR_CONTROL::modifyLockSelected): one commit. Toggle
   *  unlocks when any item is locked; locked and count say what it did. */
  "sharedcopper.edit.v1.Lock": [{ kiids: string[]; mode: "toggle" | "lock" | "unlock" }, EditResult & { locked?: boolean; count?: number }];
  /** Groups (core-harness/src/groups.h): make one of the items, take the groups among them apart, add the items
   *  to the one group among them, or take them out of theirs. kiids: what to select after it. */
  /** Repeat Layout on a selection. Without `options` and `link`: what KiCad starts with. `off`: channels left out. */
  "sharedcopper.edit.v1.RepeatLayout": [
    { kiids: string[]; loose?: boolean; off?: string[]; link?: boolean; options?: RepeatLayoutOptions },
    RepeatLayoutResult,
  ];
  /** What a selection has for it: footprints, placement rule areas, and linked layouts. */
  "sharedcopper.edit.v1.LinkedLayouts": [{ kiids: string[] }, { parts: number; areas: number; linked: number }];
  "sharedcopper.edit.v1.UpdateLinkedLayouts": [{ kiids: string[] }, EditResult & { updated?: number; skipped?: string[] }];
  "sharedcopper.edit.v1.UnlinkLayouts": [{ kiids: string[] }, EditResult];
  /** The footprints with the ones next to them that repeat with them: one step, or as far as it goes. */
  "sharedcopper.select.v1.Repeating": [{ kiids: string[]; largest: boolean }, { ok: boolean; error?: string; kiids?: string[] }];
  "sharedcopper.edit.v1.Group": [{ action: GroupAction; kiids: string[]; name?: string }, EditResult & { kiids?: string[] }];
  /** @a from: the point that a paste puts at the pointer (else the middle of the items). */
  "sharedcopper.edit.v1.Copy": [{ kiids: string[]; from?: [number, number] }, { ok: boolean; error?: string; text: string; count: number }];
  "sharedcopper.edit.v1.Paste": [{ text: string; x: number; y: number; mode?: PasteMode }, EditResult & { kiids?: string[] }];
  /** Paste, the copy then following the pointer as a drag (edit.v1.DragTo / DragEnd / DragCancel): pcbnew's paste. */
  "sharedcopper.edit.v1.PasteDrag": [{ text: string; x: number; y: number; mode?: PasteMode }, { ok: boolean; error?: string; kiids?: string[]; notice?: string }];
  /** A design block's layout placed as PasteDrag places a copy (core-harness/src/pcb_design_blocks.h). */
  /** Give the groups among @a kiids the layouts of the design blocks they are linked to. */
  "sharedcopper.edit.v1.Origin": [{ which: keyof BoardOrigins; x: number; y: number }, EditResult];
  "sharedcopper.edit.v1.ApplyBlockLayout": [{ kiids: string[] }, EditResult & { kiids?: string[] }];
  /** Append Board: @a text is another board's file. */
  "sharedcopper.board.v1.AppendPreview": [{ text: string }, AppendPreview];
  "sharedcopper.edit.v1.AppendDrag": [
    { text: string; name: string; group: boolean; x: number; y: number },
    { ok: boolean; error?: string; kiids?: string[]; notice?: string },
  ];
  "sharedcopper.edit.v1.BlockDrag": [DesignBlockPlacement & { x: number; y: number }, { ok: boolean; error?: string; kiids?: string[]; notice?: string }];
  /**
   * pcbnew's Align / Distribute on KiCad's code (core-harness/src/placement.h), on the items
   * select.v1.ForAction "align" / "distribute" returned; (x, y) is the cursor, which picks the target.
   */
  "sharedcopper.edit.v1.Align": [{ kiids: string[]; mode: AlignMode; x: number; y: number }, EditResult & { moved?: number }];
  /** pcbnew's Auto-Place Footprints: those selected, or (without kiids) all that are off the board. */
  "sharedcopper.edit.v1.Autoplace": [{ kiids?: string[] }, EditResult & { placed?: number }];
  "sharedcopper.edit.v1.Distribute": [{ kiids: string[]; mode: DistributeMode }, EditResult];
  /** The boxes the placement tools measure (a footprint's without its texts), for tests. */
  "sharedcopper.edit.v1.PlacementBoxes": [{ kiids: string[] }, { items: (PlacementBox | null)[] }];
  /** pcbnew's Move Exactly, Position Relative To and Create Array on KiCad's code (placement.h). */
  "sharedcopper.edit.v1.MoveExact": [MoveExactRequest, EditResult];
  "sharedcopper.edit.v1.PositionRelative": [OffsetEntry & { kiids: string[]; reference: RelativeReference }, EditResult];
  "sharedcopper.edit.v1.PositionRelativeInfo": [{ kiids: string[]; reference: RelativeReference }, PositionRelativeInfo];
  /** Refused with `stacked` (the number of positions) when copies would stack, unless confirmStacked. */
  "sharedcopper.edit.v1.CreateArray": [ArrayRequest, EditResult & { select?: string[]; stacked?: number }];
  /** KiCad's polar conversions (degrees). */
  "sharedcopper.edit.v1.Polar": [
    { toPolar: [number, number] } | { fromPolar: [number, number] },
    { r?: number; angle?: number; x?: number; y?: number; ok?: boolean; error?: string },
  ];

  /**
   * Selection: KiCad's PCB_SELECTION_TOOL in the core, one UI event per request (selection.h). World
   * nm; mods: 1 Shift, 2 Ctrl (Cmd on macOS), 4 Alt.
   */
  "sharedcopper.select.v1.Configure": [
    { platform?: "windows" | "mac" | "linux"; dragAction?: DragAction; filter?: Partial<SelectionFilter> },
    SelectionResult & { platform: string; dragAction: DragAction; filter: SelectionFilter },
  ];
  "sharedcopper.select.v1.Click": [{ x: number; y: number; mods: number }, SelectionResult];
  "sharedcopper.select.v1.Disambiguate": [{ x: number; y: number; mods: number }, SelectionResult & { skipped?: boolean }];
  "sharedcopper.select.v1.Choose": [SelectionChoice, SelectionResult & ActionItems & { properties?: boolean; ops?: CapturedOp[] }];
  "sharedcopper.select.v1.Command": [{ command: SelectionCommand; x: number; y: number }, SelectionResult & { ops?: CapturedOp[] }];
  "sharedcopper.select.v1.Brighten": [{ kiids: string[] }, SelectionResult];
  /** pcbnew's Interactive Delete Tool: what a click there deletes, bright until the next call; {}: nothing is. */
  "sharedcopper.select.v1.Deletable": [{ x?: number; y?: number }, DeletableItem];
  "sharedcopper.select.v1.DoubleClick": [{ x: number; y: number; mods: number }, SelectionResult & { properties?: boolean }];
  "sharedcopper.select.v1.DragStart": [
    { x: number; y: number; mods: number },
    SelectionResult & ActionItems & { action?: "area" | "move" | "drag45" | "dragFree" },
  ];
  "sharedcopper.select.v1.AreaMove": [
    { x: number; y: number },
    SelectionResult & { mode: "inside" | "touching"; additive: boolean; subtractive: boolean },
  ];
  "sharedcopper.select.v1.AreaEnd": [{ x: number; y: number }, SelectionResult];
  /** A lasso in place of the box: the outline so far (x, y, ...). One of fewer than three points takes nothing, and has no mode. */
  "sharedcopper.select.v1.Lasso": [
    { points: number[]; end: boolean },
    SelectionResult & { mode?: "inside" | "touching"; additive?: boolean; subtractive?: boolean },
  ];
  "sharedcopper.select.v1.Cancel": [Record<string, never>, SelectionResult & { cleared: "selection" | "group" | "highlight" | "" }];
  /** Enter the selected group, as a double click does; leaving selects it. */
  "sharedcopper.select.v1.EnterGroup": [Record<string, never>, SelectionResult];
  "sharedcopper.select.v1.LeaveGroup": [Record<string, never>, SelectionResult];
  "sharedcopper.select.v1.Set": [{ kiids: string[] }, SelectionResult];
  "sharedcopper.select.v1.Get": [Record<string, never>, SelectionResult];
  /** Altium's Tab: the selection's connected tracks on its own layers, else across vias (to pads). */
  "sharedcopper.select.v1.ExpandConnection": [Record<string, never>, SelectionResult & { grew: boolean }];
  "sharedcopper.select.v1.ForAction": [{ action: SelectionAction; x: number; y: number }, SelectionResult & ActionItems];
  "sharedcopper.select.v1.EndAction": [Record<string, never>, SelectionResult];
  /** What a click at the point would consider, best first (changes nothing). */
  "sharedcopper.select.v1.Candidates": [{ x: number; y: number }, { items: HitItem[] }];

  "sharedcopper.board.v1.Ratsnest": [{ limit?: number }, { edges: RatsnestEdge[] }];
  /** What a drag shows: the moving ratsnest and the net highlight; and the nets the ratsnest hides (tests). */
  "sharedcopper.board.v1.MoveFeedback": [
    Record<string, never>,
    { lines: LocalRatsnestLine[]; highlight: { enabled: boolean; nets: number[]; hidden: number[] } },
  ];
  /** The decoupling links as drawn, and the capacitors the schematic suggester can link. */
  "sharedcopper.board.v1.DecouplingLinks": [Record<string, never>, { links: DecouplingLink[] }];
  "sharedcopper.board.v1.DecouplingCandidates": [Record<string, never>, { caps: DecouplingCap[] }];
  /** Every part with its pads that are on a net, for the placement suggester. */
  "sharedcopper.board.v1.PlacementParts": [Record<string, never>, { parts: PlacementPart[] }];
  "sharedcopper.edit.v1.SetFields": [{ changes: FieldChange[] }, EditResult];
  "sharedcopper.viewer.v1.SetGrid": [GridSettings, Record<string, never>];
  "sharedcopper.viewer.v1.SetActiveLayer": [{ layer: number }, Record<string, never>];

  /** The interactive router (KiCad's PNS router in the core; router.h). */
  "sharedcopper.router.v1.Start": [RouterPoint & { layer: number }, RouterResult];
  "sharedcopper.router.v1.Move": [RouterPoint, RouterResult];
  "sharedcopper.router.v1.Click": [RouterPoint, RouterResult];
  "sharedcopper.router.v1.Finish": [Record<string, never>, RouterResult];
  "sharedcopper.router.v1.Cancel": [Record<string, never>, RouterResult];
  "sharedcopper.router.v1.UndoSegment": [Record<string, never>, RouterResult];
  /** Ctrl+E, pcbnew's Route From Other End: commit, then route on from the net's nearest unrouted end. */
  "sharedcopper.router.v1.ContinueFromEnd": [Record<string, never>, RouterResult];
  /** F, pcbnew's Attempt Finish: route on to the net's nearest unrouted end and finish there. */
  "sharedcopper.router.v1.AttemptFinish": [Record<string, never>, RouterResult];
  /**
   * pcbnew's Route Selected (kind route, Shift+X), from the other end (otherEnd, Shift+E) or Attempt Finish
   * Selected (autoroute, Shift+F): the items' unrouted anchors (a footprint's pads), one after another. Answers
   * with a route for the user (state.routing), or finished routes' ops (state.routeSelected: more to come).
   */
  "sharedcopper.router.v1.RouteSelected": [{ kiids: string[]; kind: "route" | "otherEnd" | "autoroute" }, RouterResult];
  /** Route Selected's next anchor, after a route ended or ops were answered. */
  "sharedcopper.router.v1.RouteSelectedNext": [Record<string, never>, RouterResult];
  /** Cancel Current Item: this route ends as Esc would end it, the sequence goes on. */
  "sharedcopper.router.v1.RouteSelectedSkip": [Record<string, never>, RouterResult];
  /** pcbnew's Optimize Selected Track(s): each track's whole line made simpler, as one change. */
  "sharedcopper.router.v1.OptimizeSelected": [{ kiids: string[] }, RouterResult & EditResult];
  /**
   * pcbnew's Spread Tracks: from now on (state.spread) Start is on the track that these move away from, Move goes along
   * it, and Click makes the change. Cancel ends it before or after the start.
   */
  "sharedcopper.router.v1.SpreadTracks": [{ kiids: string[] }, RouterResult];
  /** layer: a board layer id, -2 next or -3 previous copper layer. */
  "sharedcopper.router.v1.SwitchLayer": [{ layer: number }, RouterResult];
  /** type: 0 through, 1 blind/buried, 2 micro. */
  "sharedcopper.router.v1.PlaceVia": [{ type: number }, RouterResult];
  /** A microvia stack at the track's end; preset: one of RouterInfo's viaStacks (without: the current one). */
  "sharedcopper.router.v1.PlaceViaStack": [{ preset?: number }, RouterResult];
  "sharedcopper.router.v1.FlipPosture": [Record<string, never>, RouterResult];
  "sharedcopper.router.v1.Configure": [RouterConfig, RouterResult];
  "sharedcopper.router.v1.Info": [Record<string, never>, RouterInfo];
  /** kiids: the items to drag (D on a selection: tracks and vias, or one footprint); else what is at the point. */
  "sharedcopper.router.v1.DragBegin": [RouterPoint & { freeAngle?: boolean; kiids?: string[] }, RouterResult];
  "sharedcopper.router.v1.DragMove": [RouterPoint, RouterResult];
  /** pcbnew's Break Track: in two at the point of it nearest to (x, y). */
  "sharedcopper.router.v1.BreakTrack": [RouterPoint & { kiid: string }, RouterResult];
  "sharedcopper.router.v1.DragEnd": [RouterPoint, RouterResult];
  "sharedcopper.router.v1.DragCancel": [Record<string, never>, RouterResult];

  /** Zones (core-harness/src/zones.h). */
  "sharedcopper.board.v1.Nets": [Record<string, never>, { nets: { code: number; name: string; netclass: string }[] }];
  "sharedcopper.zone.v1.Defaults": [{ layer: number }, { settings: ZoneSettings }];
  "sharedcopper.zone.v1.Info": [{ kiid: string }, { info: ZoneInfo | null }];
  "sharedcopper.pcbdraw.v1.Tool": [
    { tool: PcbDrawToolName; arcMode?: PcbArcMode; at?: Pt; layerPair?: [number, number]; import?: ImportedGraphics; preset?: number; handover?: ViaStackHandover },
    PcbDrawResult,
  ];
  "sharedcopper.pcbdraw.v1.Event": [PcbDrawEvent, PcbDrawResult];
  "sharedcopper.pcbdraw.v1.Layer": [{ layer: number }, PcbDrawResult];
  "sharedcopper.pcbdraw.v1.State": [Record<string, never>, PcbDrawResult];
  /** Import Graphics' From: choices (nm) and the layers its layer box lists. */
  "sharedcopper.pcbdraw.v1.ImportGraphicsSetup": [
    Record<string, never>,
    { ok: boolean; error?: string; origins: Record<"page" | "aux" | "grid", [number, number]>; layers: { id: number; name: string }[] },
  ];
  /** The dialog the drawing tool waits with: OK with its controls (an error keeps it open) or Cancel. */
  "sharedcopper.pcbdraw.v1.Dialog": [{ ok: boolean; controls?: TextControls | TableControls | Partial<ViaStitchControls> | Partial<ViaStackControls> | DimensionControls }, PcbDrawResult];
  "sharedcopper.pointedit.v1.Begin": [Record<string, never>, PointEditResult];
  "sharedcopper.pointedit.v1.Event": [PointEditEvent, PointEditResult];
  "sharedcopper.pointedit.v1.End": [Record<string, never>, Record<string, never>];
  /** settings.cutout: pcbnew's Add Zone Cutout, the outline is taken out of that zone. settings.similar: its
   *  Add a Similar Zone, the new zone has that one's settings. */
  "sharedcopper.zone.v1.DrawBegin": [
    { x: number; y: number; settings: ZoneSettings & { mode?: LineAngles; cutout?: string; similar?: string } },
    ZoneDrawState,
  ];
  "sharedcopper.zone.v1.DrawMove": [RouterPoint, ZoneDrawState];
  "sharedcopper.zone.v1.DrawClick": [RouterPoint, ZoneDrawState];
  "sharedcopper.zone.v1.DrawUndo": [Record<string, never>, ZoneDrawState];
  "sharedcopper.zone.v1.DrawFinish": [Record<string, never>, ZoneDrawState];
  "sharedcopper.zone.v1.DrawCancel": [Record<string, never>, ZoneDrawState];
  "sharedcopper.zone.v1.DrawMode": [{ mode: LineAngles }, ZoneDrawState];
  "sharedcopper.zone.v1.SetSettings": [{ kiid: string; settings: ZoneSettings; refill: boolean }, EditResult];
  "sharedcopper.zone.v1.SetOutline": [{ kiid: string; outline: Pt[]; holes?: Pt[][]; refill: boolean }, EditResult];
  "sharedcopper.zone.v1.Fill": [{ kiids: string[]; unfill?: boolean }, EditResult & { ms?: number; zones?: number }];
  /** About how long that fill (kiids: none is all) takes here, going by @a costs, what zones took before, or the size of
   *  the fills they have. */
  "sharedcopper.zone.v1.FillCost": [{ kiids: string[]; costs: Record<string, number> }, { ok: boolean; error?: string; ms?: number }];
  /** The Zone Manager's zones, its order first. */
  "sharedcopper.zone.v1.List": [Record<string, never>, { ok: boolean; error?: string; zones: ZoneRow[] }];
  /** pcbnew's Zone Priority menu: above or below the zones it overlaps. */
  "sharedcopper.zone.v1.Priority": [{ kiid: string; move: "top" | "raise" | "lower" | "bottom" }, EditResult];
  /** The Zone Manager's moves, among the zones its filters show. */
  "sharedcopper.zone.v1.Reorder": [{ kiid: string; move: "up" | "down" | "top" | "bottom"; among: string[] }, EditResult];
  "sharedcopper.zone.v1.AutoPriorities": [Record<string, never>, EditResult];
  /** Merge Zones: into the first (kiid); skipped: why others were left out. */
  "sharedcopper.zone.v1.Merge": [{ kiids: string[] }, EditResult & { kiid?: string; skipped?: string[] }];
  /** Duplicate Zone onto Layer: a copy with these settings, not filled. */
  /** Create from Selection: zones, or rule areas, with outlines made from the items. The new ones are filled. */
  "sharedcopper.zone.v1.FromItems": [ZonesFromItemsRequest, BoardCommandResult & { filled?: string[] }];
  "sharedcopper.zone.v1.Duplicate": [{ kiid: string; settings: ZoneSettings }, EditResult & { kiid?: string }];
  "sharedcopper.zone.v1.PlacementSources": [
    Record<string, never>,
    { ok: boolean; error?: string; sheets: string[]; classes: string[]; groups: string[] },
  ];
  /** pcbnew's Generate Placement Rule Areas: what it could make, and making some (kiids). */
  "sharedcopper.zone.v1.PotentialAreas": [Record<string, never>, { ok: boolean; error?: string; areas: ZonePotentialArea[] }];
  "sharedcopper.zone.v1.GenerateAreas": [
    { areas: { sourceType: ZonePlacementType; source: string }[]; replaceExisting: boolean; groupItems: boolean },
    EditResult & { kiids?: string[] },
  ];
  /** pcbnew's "Automatically refill zones": the zones a local edit's @a ops left stale (but @a except),
   *  filled and merged with them into one op group. Not if that would take longer than @a limit ms (as FillCost has
   *  it): `later` has them then. */
  "sharedcopper.zone.v1.RefillStale": [
    { ops: CapturedOp[]; except?: string[]; limit?: number; costs?: Record<string, number> },
    EditResult & { refilled?: number; zones?: string[]; ms?: number; later?: string[] },
  ];

  /** Footprint libraries (core-harness/src/footprints.h): a library's bundle into the virtual FS. */
  "sharedcopper.fplib.v1.Ensure": [{ url: string; lib: string }, { count: number; cached: boolean }];
  "sharedcopper.symlib.v1.Ensure": [{ url: string; lib: string }, { count: number; cached: boolean }];
  "sharedcopper.symlib.v1.Preview": [{ lib: string; name: string; unit?: number; bodyStyle?: number }, { preview: SymbolPreview }];
  "sharedcopper.schprops.v1.Get": [{ kiid: string }, SchProperties];
  "sharedcopper.schedit.v1.SetField": [{ kiid: string; field: { name: string; text?: string; visible?: boolean } }, EditResult];
  /**
   * Library tables and own libraries (core-harness/src/lib_tables.h; libraries.ts). Files: library files into the core,
   * the open project's, the user's, or KiCad's own table of a kind's official libraries. Read, Write: a table's text and
   * its rows (Write refuses what KiCad's dialogs refuse: the row and why). Status: what each row names. Check: an
   * uploaded library can be read. RowFor: the row KiCad adds for a library's path. Find: the library a nickname means.
   */
  "sharedcopper.libs.v1.Files": [{ scope: "project" | "org" | "user" | LibraryKind; files: Record<string, ArrayBuffer>; remove: string[] }, Record<string, never>];
  "sharedcopper.libs.v1.Read": [{ kind: TableKind; text: string }, { ok: boolean; error?: string; rows?: LibraryTableRow[] }];
  "sharedcopper.libs.v1.Write": [{ kind: TableKind; rows: LibraryTableRow[] }, { ok: boolean; error?: string; row?: number; text?: string }];
  "sharedcopper.libs.v1.Status": [{ kind: TableKind; rows: LibraryTableRow[] }, { ok: boolean; error?: string; rows?: LibraryRowStatus[] }];
  "sharedcopper.libs.v1.Check": [{ kind: TableKind; files: Record<string, ArrayBuffer>; library: string }, { ok: boolean; error?: string }];
  "sharedcopper.libs.v1.RowFor": [{ kind: TableKind; uri: string }, { ok: boolean; error?: string; row: LibraryTableRow }];
  "sharedcopper.libs.v1.Find": [{ kind: TableKind; nickname: string }, { ok: boolean; error?: string; path?: string; uri?: string; scope?: LibraryScope; official?: string }];
  "sharedcopper.libs.v1.DesignBlocks": [Record<string, never>, DesignBlockCatalog];
  /**
   * Design blocks (core-harness/src/design_blocks.h). Meta: the text of a block's .json (refused with why, as KiCad's
   * dialog). Layout, Sheet: the text of a block's board or sheet file from the items (none: everything on the board, or
   * the sheet shown). The previews draw a block of the libraries.
   */
  "sharedcopper.blocks.v1.Meta": [DesignBlockInfo, { ok: boolean; error?: string; text?: string }];
  "sharedcopper.blocks.v1.Layout": [{ kiids: string[] }, DesignBlockText];
  "sharedcopper.blocks.v1.Sheet": [{ kiids: string[] }, DesignBlockText];
  "sharedcopper.blocks.v1.LayoutPreview": [DesignBlockRef, LayoutPreview];
  "sharedcopper.blocks.v1.SheetPreview": [DesignBlockRef, SheetPreview];
  "sharedcopper.libs.v1.Footprints": [Record<string, never>, FootprintCatalog];
  "sharedcopper.libs.v1.Symbols": [Record<string, never>, SymbolCatalog];
  /** What the own libraries' symbols say about footprints: [name, pins, footprint filters, Footprint field, derived, [pin map, its footprint]s] */
  "sharedcopper.libs.v1.SymbolUses": [Record<string, never>, { ok: boolean; libs: { nickname: string; hidden: boolean; symbols: [string, number, string[], string, boolean, [string, string][]][] }[] }];
  /** A footprint's preview, from the library its nickname means (an official one must be ensured). */
  "sharedcopper.fplib.v1.Preview": [{ lib: string; name: string }, { preview: FootprintPreview }];
  "sharedcopper.edit.v1.AddFootprint": [
    { lib: string; name: string; x: number; y: number; rotation?: number; side?: "front" | "back" },
    EditResult & { kiid?: string },
  ];
  "sharedcopper.board.v1.MicrowaveShape": [MicrowaveShape, MicrowaveShapeInfo];
  /** Place one, as AddFootprint (an inductor is where its ends are). */
  "sharedcopper.edit.v1.AddMicrowaveShape": [MicrowaveShape & { x?: number; y?: number; rotation?: number; side?: "front" | "back" }, EditResult & { kiid?: string }];
  /** pcbnew's Update Footprint from Library on one footprint (its library must be ensured). */
  "sharedcopper.edit.v1.UpdateFootprint": [{ kiid: string }, FootprintExchangeResult];
  /**
   * pcbnew's Change Footprints / Update Footprints: every footprint the request names in one commit
   * (one op group, one undo step). The libraries it uses must be ensured first (fplib.v1.Ensure).
   */
  "sharedcopper.edit.v1.ExchangeFootprints": [FootprintExchangeRequest, FootprintExchangeResult];
  /** A footprint in detail, by KIID or reference. */
  "sharedcopper.edit.v1.FootprintInfo": [{ kiid: string } | { ref: string }, { info: FootprintDetails | null }];
  /** pcbnew's Compare Footprint with Library. */
  "sharedcopper.edit.v1.CompareFootprint": [{ kiid: string }, FootprintComparison];
  /** Save Footprints to Library: the library footprints in use; then the library they come from now (one group). */
  "sharedcopper.edit.v1.FootprintParts": [{ selected?: string[] }, DesignParts];
  "sharedcopper.edit.v1.LinkFootprints": [LinkPartsRequest, EditResult & { count?: number }];
  "sharedcopper.edit.v1.FootprintLibId": [{ kiid: string }, { id: { lib: string; name: string } | null }];

  /** Render now (synchronously) and return the RGBA frame; for tests and exports. */
  "sharedcopper.viewer.v1.Snapshot": [
    OnSurface,
    { width: number; height: number; rgba: ArrayBuffer; stats: FrameStats; wallMs: number },
  ];
}

/** Fire-and-forget messages (id 0): camera ops, applied in order and coalesced into frames. */
export interface Notifications {
  "sharedcopper.viewer.v1.Camera": CameraOp;
  /** How far from an item the pointer in use finds it, in CSS pixels (a finger reaches further than a mouse), and how
   *  many of the canvas's pixels are one of those. */
  "sharedcopper.viewer.v1.PointerReach": { density: number; reach: number };
  /** Move the dragged items to this total offset from the drag start (nm); drawn with the next frame. */
  "sharedcopper.edit.v1.DragMove": { dx: number; dy: number };
  /** The pointer that the dragged items follow is at (x, y) (nm; mods: 1 Shift, no snapping to items; 2 Ctrl, off the
   *  grid); DragAt says where that puts them. */
  "sharedcopper.edit.v1.DragTo": { x: number; y: number; mods: number };
  /** The schematic's move or drag (sharedcopper.schedit.v1.MoveBegin) follows the pointer (nm); snapped
   *  to the grid unless `snap` is false (Shift). */
  "sharedcopper.schedit.v1.MoveTo": { x: number; y: number; snap: boolean };
  /** The active drawing tool's pointer (nm): segments, a label or a flag follow it. */
  "sharedcopper.schdraw.v1.Motion": { x: number; y: number; snap: boolean };
  /** The symbol editor's moving items, or its new pin, follow the pointer (nm). */
  "sharedcopper.symtool.v1.Follow": { op: "moveTo" | "placeTo"; x: number; y: number; snap: boolean } | { op: "drawMotion"; x: number; y: number; mods: number };
}

/** Unsolicited messages from the Worker. */
/** A download so far, in bytes as sent (a compressed file's are worked out from how much of it is unpacked).
 *  @a total null: the server didn't say. */
export interface DownloadProgress {
  received: number;
  total: number | null;
}

export interface Events {
  "sharedcopper.viewer.v1.Frame": FrameEvent;
  "sharedcopper.viewer.v1.FrameGpu": FrameGpuEvent;
  /** The GPU canvas stopped drawing (device lost): attach a new canvas, which falls back to Cairo. */
  "sharedcopper.viewer.v1.RendererLost": { reason: string; surface: Surface };
  /** The core's download during Init. */
  "sharedcopper.core.v1.LoadProgress": DownloadProgress;
  "sharedcopper.core.v1.Log": { level: "info" | "warn" | "error"; text: string };
  /** Where a move's items are (nm from where they began) after a DragTo, or after a DragMove when geometric constraints
   *  may hold them short of it. `bbox`: the items' box less that offset, when they turned with a sub-grid. */
  "sharedcopper.edit.v1.DragAt": { dx: number; dy: number; bbox?: [number, number, number, number] };
}

export type RequestType = keyof Requests;
export type RequestOf<T extends RequestType> = Requests[T][0];
export type ResponseOf<T extends RequestType> = Requests[T][1];
