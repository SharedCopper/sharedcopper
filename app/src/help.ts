// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Contextual help (plans/app-docs.md): each dialog and panel links its section of the user guide
// (docs/guide/, served at /docs). The topics are listed here, in one place, so a unit test
// (test/unit/guide.test.ts) can check every one lands on a page and a heading the guide has.

/** Each topic's page and heading anchor in the guide. */
export const HELP = {
  "fab-outputs": "board-editor#fabrication-outputs",
  "pad-properties": "board-editor#pad-properties",
  placement: "board-editor#placement-tools",
  tuning: "board-editor#length-tuning",
  "via-stitching": "board-editor#via-stitching",
  "text-graphics": "board-editor#edit-text-and-graphics-properties",
  "track-via": "board-editor#edit-track-and-via-properties",
  "track-via-sizes": "board-editor#track-and-via-sizes",
  "layer-pairs": "board-editor#layer-pairs",
  "net-colors": "board-editor#net-colors-and-the-ratsnest",
  teardrops: "board-editor#edit-teardrops",
  cleanup: "board-editor#cleanup-tracks-and-vias",
  "board-setup": "board-editor#board-setup",
  drc: "board-editor#design-rule-check-drc",
  boardFind: "board-editor#find",
  netInspector: "board-editor#net-inspector",
  zones: "board-editor#zone-properties",
  zoneManager: "board-editor#zone-manager",
  placementAreas: "board-editor#placement-rule-areas",
  constraints: "board-editor#geometric-constraints",
  boardStatistics: "board-editor#board-statistics",
  inspection: "board-editor#clearance-and-constraints-resolution",
  mcad: "board-editor#mcad-sync",
  history: "history",
  libraries: "libraries#manage-libraries",
  "symbol-pins": "libraries#edit-pins",
  "footprint-pads": "libraries#edit-pads",
  "symbol-properties": "libraries#symbol-properties",
  "footprint-properties": "libraries#footprint-properties",
  "footprint-checks": "libraries#check-a-footprint-and-clean-up-its-graphics",
  "derived-symbols": "libraries#derived-symbols",
  "update-files": "projects#updating-files-edited-in-desktop-kicad",
  annotate: "schematic-editor#annotate-schematic",
  erc: "schematic-editor#electrical-rules-checker-erc-and-exclusions",
  "symbol-fields": "schematic-editor#symbol-fields-table-and-bom-export",
  "sheet-pins": "schematic-editor#hierarchical-sheets-and-sync-sheet-pins",
  "change-symbols": "schematic-editor#update-symbols-from-library-and-change-symbols",
  variants: "schematic-editor#design-variants",
  "schematic-setup": "schematic-editor#schematic-setup",
  find: "schematic-editor#find-and-replace-and-net-navigator",
  plots: "schematic-editor#plots-and-netlists",
  "update-pcb": "sync#update-pcb-from-schematic",
  "update-schematic": "sync#update-schematic-from-pcb",
  "assign-footprints": "sync#assign-footprints",
  decoupling: "sync#decoupling-links-across-schematic-and-board",
  proposals: "agents#review-an-agents-edits",
} as const;

export type HelpTopic = keyof typeof HELP;

/** The guide's URL for @a topic. */
export const helpUrl = (topic: HelpTopic) => `/docs/${HELP[topic]}`;

const ICON = `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M6.2 6.2a1.9 1.9 0 0 1 3.6.8c0 1.3-1.8 1.6-1.8 2.8"/><circle cx="8" cy="11.6" r=".35" fill="currentColor"/></svg>`;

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
  a.innerHTML = ICON;
  return a;
}
