// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The places in the editors that a link can open: a tool, a panel, a dialog, or a setting, each with an id. /go/<id>
// (pages/go.ts) goes to the project used last and opens it there (open.ts). The ⋯ menu's entries are places too, so
// their labels are here. docs/guide/links.md is for the people who write such links.
//
// A link can come from anyone, so opening a place never changes a design: a tool is chosen, a panel or a dialog opens,
// and anything that would do something at once (Fill all, a switch) is only pointed out where it is.
//
// The server loads this file as it is, to answer 404 for a place there isn't: it imports only data.

import { GROUPS, type CommandGroup, type CommandId, type CommandRow } from "../keys/commands.ts";

/** What has to be on screen: an editor of a project, or any of them. */
export type PlaceView = "board" | "sch" | "3d" | "any";

/** How it opens. */
export type PlaceOpen =
  /** An entry of the ⋯ menu (main.ts, menuPlaces()). */
  | { menu: MenuPlaceId }
  /** An entry of the board's Draw or Arrange menu. */
  | { draw: string }
  | { arrange: string }
  /** A button of the schematic's bar (schematic/drawing-bar.ts EditActions), or one of its tools. */
  | { bar: string }
  | { schTool: string }
  /** A page of a setup panel. */
  | { setup: "board" | "sch"; page: string }
  /** A plugin that comes with the app: its identifier, and the action's. */
  | { plugin: string; action: string }
  /** What the command's key does: only for commands that choose a tool or open something. */
  | { cmd: CommandId }
  /** Press a button, which opens something. */
  | { press: string }
  /** Show where it is, and light it up. */
  | { show: string };

export interface Place {
  id: string;
  /** Its name, as the app shows it. */
  label: string;
  view: PlaceView;
  /** It changes the design, so someone who can only view the project can't use it. */
  edit: boolean;
  /** It's only for people who are signed in. */
  account?: true;
  open: PlaceOpen;
}

/** A page of its own, in no project. */
export interface PagePlace {
  id: string;
  label: string;
  page: string;
}

// ---- The ⋯ menu: [label, view, needs edit access]
const MENU = {
  "board-setup": ["Board Setup…", "board", false],
  "page-settings": ["Page Settings…", "board", false],
  find: ["Find…", "board", false],
  "net-inspector": ["Net Inspector", "board", false],
  "zone-manager": ["Zone Manager", "board", false],
  constraints: ["Geometric Constraints", "board", false],
  "board-variants": ["Design Variants", "board", false],
  "board-fields": ["Footprint Fields Table", "board", false],
  "board-stats": ["Board Statistics", "board", false],
  "inspect-clearance": ["Clearance Resolution", "board", false],
  "inspect-constraints": ["Constraints Resolution", "board", false],
  "track-skew": ["Track Skew", "board", false],
  measure: ["Measure Tool", "board", false],
  "track-via": ["Edit Track & Via Properties…", "board", true],
  teardrops: ["Edit Teardrops…", "board", true],
  cleanup: ["Cleanup Tracks & Vias…", "board", true],
  "unused-pads": ["Remove Unused Pads…", "board", true],
  "swap-layers": ["Swap Layers…", "board", true],
  "global-deletions": ["Global Deletions…", "board", true],
  "embed-models": ["Embed 3D Models…", "board", true],
  "text-graphics": ["Edit Text and Graphics Properties…", "board", true],
  reannotate: ["Reannotate by Position…", "board", true],
  "placement-areas": ["Generate Placement Rule Areas…", "board", true],
  order: ["Order Boards…", "board", false],
  "fab-outputs": ["Fabrication Outputs…", "board", false],
  "export-3d": ["Export 3D…", "board", false],
  jobsets: ["Jobsets…", "any", false],
  mcad: ["Link MCAD tool…", "board", true],
  "symbol-libraries": ["Manage Symbol Libraries…", "any", false],
  "footprint-libraries": ["Manage Footprint Libraries…", "any", false],
  "block-libraries": ["Manage Design Block Libraries…", "any", false],
  "save-symbols": ["Save Symbols to Library…", "sch", false],
  "save-footprints": ["Save Footprints to Library…", "board", false],
  plugins: ["Plugins…", "any", false],
  share: ["Share & access…", "any", false],
  "update-files": ["Update Files…", "any", true],
} as const satisfies Record<string, readonly [string, PlaceView, boolean]>;

export type MenuPlaceId = keyof typeof MENU;

// ---- The ⋯ menu's entries that no link opens: they do something at once, need a selection or a file first, or leave
const MENU_ONLY = {
  rebuild: "Rebuild Patterns and Stitching",
  "repeat:layout": "Repeat Layout…",
  "import-netlist": "Import Netlist…",
  "import-session": "Import Specctra Session…",
  "browse-symbols": "Symbol Library Browser",
  "browse-footprints": "Footprint Library Browser",
  "project-files": "Project Files",
  "repo-settings": "Repository settings",
  "project-file": "Download Project File",
  "add-schematic": "Add a Schematic…",
  copy: "Make a Copy",
  "compare-file": "Compare with File…",
} as const;

export type MenuEntryId = MenuPlaceId | keyof typeof MENU_ONLY;

export const menuLabel = (id: MenuEntryId): string => (id in MENU ? MENU[id as MenuPlaceId][0] : MENU_ONLY[id as keyof typeof MENU_ONLY]);

// ---- The setup panels' pages
const BOARD_SETUP = {
  "net-classes": ["net-settings", "Net Classes"],
  "text-variables": ["text-variables", "Text Variables"],
  layers: ["board-layers", "Board Editor Layers"],
  stackup: ["board-stackup", "Physical Stackup"],
  finish: ["board-finish", "Board Finish"],
  "drill-chart": ["board-drill-chart", "Drill Chart"],
  defaults: ["board-defaults", "Defaults"],
  formatting: ["board-formatting", "Formatting"],
  constraints: ["board-constraints", "Constraints"],
  "mask-paste": ["board-mask-paste", "Solder Mask/Paste"],
  sizes: ["board-sizes", "Pre-defined Sizes"],
  "microvia-stacks": ["board-via-stacks", "Microvia Stacks"],
  zones: ["board-zones", "Zones"],
  teardrops: ["board-teardrops", "Teardrops"],
  "length-tuning": ["board-tuning", "Length-tuning Patterns"],
  "tuning-profiles": ["board-tuning-profiles", "Tuning Profiles"],
  "component-classes": ["board-component-classes", "Component Classes"],
  rules: ["design-rules", "Custom Rules"],
  severities: ["board-severities", "Violation Severity"],
  "embedded-files": ["board-embedded-files", "Embedded Files"],
} as const;

const SCH_SETUP = {
  formatting: ["sch-formatting", "Formatting"],
  annotation: ["annotation", "Annotation"],
  "field-templates": ["field-templates", "Field Name Templates"],
  severities: ["erc-severities", "Violation Severity"],
  "symbol-parity": ["symbol-parity", "Compare Symbol with Library"],
  "pin-map": ["erc-pin-map", "Pin Conflicts Map"],
  "net-classes": ["net-settings", "Net Classes"],
  "bus-aliases": ["bus-aliases", "Bus Alias Definitions"],
  "net-chains": ["net-chains", "Net Chains"],
  "text-variables": ["text-variables", "Text Variables"],
  "embedded-files": ["embedded-files", "Embedded Files"],
} as const;

// ---- The board's Draw and Arrange menus: the entries that are no command
const DRAW: Record<string, string> = {
  rectangle: "Draw Rectangles",
  ellipse: "Draw Ellipse",
  ellipseArc: "Draw Elliptical Arcs",
  textBox: "Draw Text Boxes",
  table: "Draw Tables",
  image: "Place Reference Images",
  alignedDimension: "Draw Aligned Dimensions",
  centerDimension: "Draw Center Dimensions",
  radialDimension: "Draw Radial Dimensions",
  leader: "Draw Leaders",
  viaStitch: "Draw Via Stitch Area",
  viaStack: "Place Microvia Stacks",
  trim: "Trim Shape",
  extend: "Extend Line or Arc",
  point: "Place Point",
  subGrid: "Place Sub-Grid",
  barcode: "Add Barcode",
  "design-block": "Design Block…",
  "append-board": "Append Board…",
};

// ---- The schematic's bar: the buttons that open something, and the tools that are no command
const BAR = {
  "design-block": ["designBlock", "Place Design Block", true],
  annotate: ["annotate", "Annotate Schematic", true],
  "sync-pins": ["syncPins", "Sync Sheet Pins", true],
  erc: ["erc", "Electrical Rules Checker", true],
  "update-pcb": ["updatePcb", "Update PCB from Schematic", true],
  "update-sch": ["updateSch", "Update Schematic from PCB", true],
  "assign-footprints": ["assignFootprints", "Assign Footprints", true],
  fields: ["fieldsTable", "Symbol Fields Table", true],
  "placement-links": ["decoupling", "Placement Links", true],
  "pin-planner": ["pinPlanner", "Pin Planner", true],
  "change-symbols": ["changeSymbols", "Update Symbols from Library", true],
  variants: ["variants", "Design Variants", true],
  "page-settings": ["pageSettings", "Page Settings", true],
  nets: ["netNav", "Net Navigator", true],
  view: ["view", "View", true],
  plot: ["plot", "Plot", true],
  netlist: ["netlist", "Export Netlist", true],
} as const;

const SCH_TOOLS: Record<string, string> = {
  classLabel: "Place Net Class Directives",
  ruleArea: "Draw Rule Areas",
  textBox: "Draw Text Boxes",
  table: "Draw Tables",
  rectangle: "Draw Rectangles",
  circle: "Draw Circles",
  ellipse: "Draw Ellipse",
  arc: "Draw Arcs",
  ellipseArc: "Draw Elliptical Arcs",
  bezier: "Draw Bezier Curve",
  polygon: "Draw Polygons",
  image: "Place Images",
};

// ---- Commands whose key only chooses a tool or opens something
const RUN: readonly CommandId[] = [
  "app.shortcuts",
  "board.route", "board.routePair", "board.zone", "board.addFootprint", "board.importGraphics", "board.deleteItems", "board.ruleArea", "board.getFootprint", "board.routerSettings",
  "sch.importGraphics", "sch.deleteItems", "sch.find",
];

// ---- The drawing tools that have a key. It starts at the pointer, and may place something there at once (a no-connect
// flag, a via), so a link chooses the tool as its button does.
const KEYED: readonly CommandId[] = [
  "board.line", "board.arc", "board.circle", "board.polygon", "board.bezier", "board.text", "board.orthogonalDimension", "board.via", "board.tuneSingle", "board.tuneDiffPair", "board.tuneSkew",
  "sch.wire", "sch.bus", "sch.lines", "sch.busEntry", "sch.noConnect", "sch.junction", "sch.label", "sch.globalLabel", "sch.hierLabel", "sch.text", "sch.symbol", "sch.power", "sch.sheet",
];

// ---- Commands whose control is pointed out: what they do, they do at once
const SHOW: readonly CommandId[] = [
  "view.fit", "edit.undo", "edit.redo",
  "board.fillZones", "board.unfillZones", "board.fillOnServer", "board.refillZones", "board.cycleLayerPair", "board.widthNext", "board.viaSizeNext", "board.customSizes",
  "board.layerNext", "board.routerMode", "board.autoWidth", "board.polar", "board.gridNext", "board.itemGrids", "board.gridStyle", "board.inactiveLayers",
  "board.flipView", "board.layersAll", "board.layersFront", "board.layersBack", "board.layerPresets", "board.viewports", "board.ratsnest", "board.netColors", "board.zoneDisplay",
  "board.outlines.tracks", "board.outlines.vias", "board.outlines.pads", "board.outlines.graphics", "board.outlines.text", "board.labels.padNumbers", "board.labels.padNets",
  "board.labels.trackNets", "board.opacityPreset", "board.leftDrag", "board.rotationAngle", "board.snap.pads", "board.snap.tracks", "board.snap.graphics",
  "board.snap.allLayers", "board.snap.guides", "board.filter.all", "board.filter.lockedItems", "board.filter.footprints", "board.filter.text", "board.filter.tracks",
  "board.filter.vias", "board.filter.pads", "board.filter.graphics", "board.filter.zones", "board.filter.keepouts", "board.filter.dimensions", "board.filter.points",
  "board.filter.otherItems",
  "3d.tht", "3d.smd", "3d.other", "3d.notInPos", "3d.dnp", "3d.missing", "3d.boxes", "3d.board", "3d.mask", "3d.silk", "3d.paste", "3d.clipSilk", "3d.projection", "3d.gridNext",
  "sch.gridNext", "sch.filter.all", "sch.filter.ruleAreas", "sch.filter.symbols", "sch.filter.pins", "sch.filter.wires", "sch.filter.labels", "sch.filter.graphics",
  "sch.filter.images", "sch.filter.text", "sch.filter.otherItems", "sch.filter.lockedItems",
];

/** Of SHOW, the ones only for people who can edit. */
const SHOW_EDIT: ReadonlySet<string> = new Set(["edit.undo", "edit.redo", "board.fillZones", "board.unfillZones", "board.fillOnServer", "board.refillZones", "board.cycleLayerPair", "board.widthNext", "board.viaSizeNext", "board.customSizes", "board.layerNext", "board.routerMode", "board.autoWidth"]);
/** Of RUN, the ones that change nothing. */
const RUN_VIEW: ReadonlySet<string> = new Set(["app.shortcuts"]);

const viewOf = (id: string): PlaceView => (id.startsWith("board.") ? "board" : id.startsWith("sch.") ? "sch" : id.startsWith("3d.") ? "3d" : "any");
const actions = new Map((GROUPS as readonly CommandGroup[]).flatMap((g) => Object.entries<CommandRow>(g.commands).map(([id, [, action]]) => [id, action] as const)));

const rows: Place[] = [
  { id: "board", label: "Board editor", view: "board", edit: false, open: { show: "#view-switch [data-mode=board]" } },
  { id: "schematic", label: "Schematic editor", view: "sch", edit: false, open: { show: "#view-switch [data-mode=sch]" } },
  { id: "3d", label: "3D view", view: "3d", edit: false, open: { show: '#view-switch [data-mode="3d"]' } },
  { id: "split", label: "Split view", view: "any", edit: false, open: { show: "#view-switch [data-mode=split]" } },
  ...(Object.entries(MENU) as [MenuPlaceId, readonly [string, PlaceView, boolean]][]).map(([id, [label, view, edit]]) => ({ id, label, view, edit, open: { menu: id } })),
  ...Object.entries(BOARD_SETUP).map(([id, [page, label]]) => ({ id: `board-setup/${id}`, label: `Board Setup: ${label}`, view: "board" as const, edit: false, open: { setup: "board" as const, page } })),
  { id: "sch-setup", label: "Schematic Setup", view: "sch", edit: true, open: { setup: "sch", page: "sch-formatting" } },
  ...Object.entries(SCH_SETUP).map(([id, [page, label]]) => ({ id: `sch-setup/${id}`, label: `Schematic Setup: ${label}`, view: "sch" as const, edit: true, open: { setup: "sch" as const, page } })),
  ...Object.entries(DRAW).map(([id, label]) => ({ id: `draw/${id}`, label, view: "board" as const, edit: true, open: { draw: id } })),
  { id: "arrange", label: "Arrange", view: "board", edit: true, open: { press: "#arrange-btn" } },
  { id: "arrange/placement-links", label: "Placement Links…", view: "board", edit: true, open: { arrange: "placement-links" } },
  ...Object.entries(BAR).map(([id, [bar, label, edit]]) => ({ id: `sch/${id}`, label, view: "sch" as const, edit, open: { bar } })),
  ...Object.entries(SCH_TOOLS).map(([id, label]) => ({ id: `sch/draw/${id}`, label, view: "sch" as const, edit: true, open: { schTool: id } })),
  { id: "calculator", label: "Calculator", view: "any", edit: false, open: { plugin: "com.sharedcopper.calculator", action: "calculator" } },
  { id: "simulator", label: "Simulator", view: "sch", edit: false, open: { plugin: "com.sharedcopper.simulator", action: "simulator" } },
  { id: "drc", label: "Design Rule Check", view: "board", edit: false, open: { press: "#drc" } },
  { id: "autoroute", label: "Autoroute", view: "board", edit: true, open: { press: "#autoroute" } },
  { id: "export", label: "Export", view: "board", edit: false, open: { show: ".download" } },
  { id: "settings", label: "Settings", view: "any", edit: false, open: { press: "#settings-btn" } },
  { id: "renderer", label: "Renderer", view: "any", edit: false, open: { show: "#renderer" } },
  { id: "color-themes", label: "Color Themes…", view: "any", edit: false, open: { press: "#color-themes" } },
  { id: "pointers", label: "Tool pointers", view: "any", edit: false, open: { show: "#tool-pointers" } },
  { id: "crosshair", label: "Crosshair", view: "any", edit: false, open: { show: "#crosshair-field" } },
  { id: "feedback", label: "Feedback", view: "any", edit: false, account: true, open: { press: "#feedback-btn" } },
  { id: "inspector", label: "Inspector", view: "board", edit: false, open: { show: "#inspector-card" } },
  { id: "routing", label: "Routing & Grid", view: "board", edit: false, open: { show: "#route-panel" } },
  { id: "layers", label: "Layers", view: "board", edit: false, open: { show: "#layers-panel" } },
  { id: "display", label: "Display", view: "board", edit: false, open: { show: "#display-panel" } },
  { id: "selection-filter", label: "Selection Filter", view: "board", edit: false, open: { show: "#selection-panel" } },
  { id: "history", label: "History", view: "any", edit: false, open: { show: "#history-panel" } },
  { id: "assistant", label: "Assistant", view: "board", edit: false, account: true, open: { show: "#assistant-panel" } },
  { id: "sheets", label: "Sheets", view: "sch", edit: false, open: { show: "#sheets-panel" } },
  { id: "lasso", label: "Lasso Select", view: "board", edit: true, open: { press: "#tool-lasso" } },
  ...RUN.map((id) => ({ id, label: actions.get(id)!, view: viewOf(id), edit: !RUN_VIEW.has(id), open: { cmd: id } })),
  ...KEYED.map((id) => {
    const [view, tool] = id.split(".") as ["board" | "sch", string];
    return { id, label: actions.get(id)!, view, edit: true, open: view === "board" ? { draw: tool } : { schTool: tool } };
  }),
  ...SHOW.map((id) => ({ id, label: actions.get(id)!, view: viewOf(id), edit: SHOW_EDIT.has(id), open: { show: `[data-cmd="${id}"]` } })),
];

export const PLACES: readonly Place[] = rows;

/** Pages of their own, in no project. */
export const PAGES: readonly PagePlace[] = [
  { id: "gerbers", label: "Gerber viewer", page: "/gerbers" },
  { id: "new", label: "New repository", page: "/new" },
  { id: "account", label: "Account settings", page: "/settings" },
  { id: "repositories", label: "Repositories", page: "/" },
];

const BY_ID = new Map<string, Place | PagePlace>([...PLACES, ...PAGES].map((p) => [p.id, p]));

/** The place @a id, or null: there's none. */
export const placeOf = (id: string): Place | PagePlace | null => BY_ID.get(id) ?? null;

/** The link to a place. */
export const placeUrl = (id: string) => `/go/${id}`;
