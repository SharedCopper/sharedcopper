// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Contextual help (plans/app-docs.md): each dialog and panel links its section of the user guide
// (docs/guide/, served at /docs). The topics are listed here, in one place, so a unit test
// (test/unit/guide.test.ts) can check every one lands on a page and a heading the guide has.

import { iconSvg } from "./icons";

/** Each topic's page and heading anchor in the guide. */
export const HELP = {
  "fab-outputs": "board-editor#fabrication-outputs",
  order: "board-editor#ordering-boards",
  "import-netlist": "board-editor#importing-a-netlist",
  "pad-properties": "board-editor#pad-properties",
  placement: "board-editor#placement-tools",
  moving: "board-editor#move",
  editSelection: "board-editor#change-what-is-selected",
  tuning: "board-editor#length-tuning",
  "via-stitching": "board-editor#via-stitching",
  "microwave-shapes": "board-editor#microwave-shapes",
  "via-stacks": "board-editor#microvia-stacks",
  "text-graphics": "board-editor#edit-text-and-graphics-properties",
  "footprint-fields": "board-editor#footprint-fields-table",
  "track-via": "board-editor#edit-track-and-via-properties",
  "track-via-sizes": "board-editor#track-and-via-sizes",
  grids: "board-editor#grids",
  "item-grids": "board-editor#item-grids",
  routerSettings: "board-editor#router-settings",
  "saved-views": "board-editor#presets-and-viewports",
  "layer-pairs": "board-editor#layer-pairs",
  "net-colors": "board-editor#net-colors-and-the-ratsnest",
  teardrops: "board-editor#edit-teardrops",
  cleanup: "board-editor#cleanup-tracks-and-vias",
  bulkEdits: "board-editor#unused-pads-swapped-layers-and-global-deletions",
  embedModels: "board-editor#embed-every-3d-model",
  reannotate: "board-editor#numbering-parts-by-position",
  "append-board": "board-editor#adding-another-board",
  "import-settings": "board-editor#settings-from-another-board",
  "board-setup": "board-editor#board-setup",
  "page-settings": "board-editor#page-settings",
  "preview-page": "drawing-sheets#try-it-on-another-page",
  drc: "board-editor#design-rule-check-drc",
  boardFind: "board-editor#find",
  matchProperties: "board-editor#match-properties",
  netInspector: "board-editor#net-inspector",
  trackSkew: "board-editor#track-skew",
  zones: "board-editor#zone-properties",
  zoneManager: "board-editor#zone-manager",
  placementAreas: "board-editor#placement-rule-areas",
  "repeat-layout": "board-editor#repeating-a-layout",
  barcode: "board-editor#barcodes",
  boardTables: "board-editor#board-information-and-drill-charts",
  drillSymbols: "board-editor#drill-symbols",
  constraints: "board-editor#geometric-constraints",
  boardVariants: "board-editor#design-variants",
  boardStatistics: "board-editor#board-statistics",
  inspection: "board-editor#clearance-and-constraints-resolution",
  mcad: "board-editor#mcad-sync",
  "render-image": "board-editor#images-of-the-board",
  "export-3d": "board-editor#export-3d",
  jobsets: "projects#jobsets",
  "gerber-position": "gerber-viewer#layers",
  "gerber-drill": "gerber-viewer#drill-file-format",
  "gerber-image": "gerber-viewer#save-a-layer-as-an-image",
  "gerber-compare": "gerber-viewer#compare-two-layers",
  "gerber-board": "gerber-viewer#make-a-board-from-gerber-files",
  history: "history",
  libraries: "libraries#manage-libraries",
  "footprint-wizard": "libraries#make-a-footprint-with-the-wizard",
  "compare-library": "libraries#compare-a-library-with-a-file",
  "find-symbols": "libraries#find-the-symbols-that-can-use-a-footprint",
  "library-fields": "libraries#edit-every-parts-fields-in-a-table",
  "save-to-library": "libraries#save-a-designs-parts",
  "symbol-pins": "libraries#edit-pins",
  "footprint-pads": "libraries#edit-pads",
  "symbol-properties": "libraries#symbol-properties",
  "footprint-properties": "libraries#footprint-properties",
  "footprint-models": "board-editor#a-parts-3d-models",
  "footprint-checks": "libraries#check-a-footprint-and-clean-up-its-graphics",
  "derived-symbols": "libraries#derived-symbols",
  "convert-formats": "projects#supported-files",
  "update-files": "projects#updating-files-edited-in-desktop-kicad",
  "add-schematic": "projects#adding-the-board-or-the-schematic-later",
  annotate: "schematic-editor#annotate-schematic",
  erc: "schematic-editor#electrical-rules-checker-erc-and-exclusions",
  "symbol-fields": "schematic-editor#symbol-fields-table-and-bom-export",
  "sheet-pins": "schematic-editor#hierarchical-sheets-and-sync-sheet-pins",
  "change-symbols": "schematic-editor#update-symbols-from-library-and-change-symbols",
  "compare-symbol": "schematic-editor#comparing-a-symbol-with-its-library",
  "compare-footprint": "board-editor#updating-and-changing-footprints",
  variants: "schematic-editor#design-variants",
  "schematic-setup": "schematic-editor#schematic-setup",
  textMarkup: "schematic-editor#bus-names-markup-and-variables",
  find: "schematic-editor#find-and-replace-and-net-navigator",
  "net-chains": "schematic-editor#net-chains",
  plots: "schematic-editor#plots-and-netlists",
  "update-pcb": "sync#update-pcb-from-schematic",
  "update-schematic": "sync#update-schematic-from-pcb",
  "assign-footprints": "sync#assign-footprints",
  "pin-planner": "schematic-editor#pin-planner",
  decoupling: "sync#placement-links-across-schematic-and-board",
  proposals: "agents#review-an-agents-edits",
} as const;

export type HelpTopic = keyof typeof HELP;

/** The guide's URL for @a topic. */
export const helpUrl = (topic: HelpTopic) => `/docs/${HELP[topic]}`;

/**
 * A help button for a dialog's or panel's heading: opens @a topic's section of the guide in a new tab (the
 * live session stays open). @a name is what it's help for, read out by screen readers.
 */
export function helpLink(topic: HelpTopic, name: string): HTMLAnchorElement {
  const a = document.createElement("a");
  a.className = "icon-btn help-btn";
  a.href = helpUrl(topic);
  a.target = "_blank";
  a.rel = "noopener";
  a.setAttribute("aria-label", `Guide for ${name} (opens in a new tab)`);
  a.innerHTML = iconSvg("help");
  return a;
}
