// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's placement actions on the selection: Align/Distribute (ALIGN_DISTRIBUTE_TOOL), and the menu
// entries of the placement dialogs (placement-dialogs.ts: Move Exactly, Position Relative To, Create
// Array). What each action takes from the selection is KiCad's RequestSelection() with the tool's own
// client filter (select.v1.ForAction), and the work is KiCad's code in the core
// (core-harness/src/placement.h, KiCad patches 0034 and 0035). Each action is one commit, so one op
// group for the collaboration session and one undo step.

import type { CoreClient } from "../client";
import type { AlignMode, DistributeMode } from "../protocol";
import type { MenuItem } from "./menu";
import type { CollabSession } from "./session";
import type { SelectMoveTool } from "./tools";

type Point = { x: number; y: number };

const svg = (body: string) =>
  `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">${body}</svg>`;

/** Icons in the style of pcbnew's align_items_* bitmaps: a guide line and two bars. */
export const PLACEMENT_ICONS = {
  align: svg(`<path d="M2.5 2v12"/><rect x="4.5" y="4" width="8" height="3" rx="0.8"/><rect x="4.5" y="9" width="5" height="3" rx="0.8"/>`),
  left: svg(`<path d="M2.5 2v12"/><rect x="4.5" y="4" width="8" height="3" rx="0.8"/><rect x="4.5" y="9" width="5" height="3" rx="0.8"/>`),
  centerX: svg(`<path d="M8 2v12" stroke-dasharray="1.6 1.4"/><rect x="3" y="4" width="10" height="3" rx="0.8"/><rect x="5" y="9" width="6" height="3" rx="0.8"/>`),
  right: svg(`<path d="M13.5 2v12"/><rect x="3.5" y="4" width="8" height="3" rx="0.8"/><rect x="6.5" y="9" width="5" height="3" rx="0.8"/>`),
  top: svg(`<path d="M2 2.5h12"/><rect x="4" y="4.5" width="3" height="8" rx="0.8"/><rect x="9" y="4.5" width="3" height="5" rx="0.8"/>`),
  centerY: svg(`<path d="M2 8h12" stroke-dasharray="1.6 1.4"/><rect x="4" y="3" width="3" height="10" rx="0.8"/><rect x="9" y="5" width="3" height="6" rx="0.8"/>`),
  bottom: svg(`<path d="M2 13.5h12"/><rect x="4" y="3.5" width="3" height="8" rx="0.8"/><rect x="9" y="6.5" width="3" height="5" rx="0.8"/>`),
  horizontalCenters: svg(`<path d="M3 2v12M8 2v12M13 2v12" stroke-dasharray="1.4 1.4"/><rect x="1.8" y="6" width="2.4" height="4" rx="0.6"/><rect x="6.5" y="5" width="3" height="6" rx="0.6"/><rect x="11.8" y="6.5" width="2.4" height="3" rx="0.6"/>`),
  horizontalGaps: svg(`<rect x="1.5" y="5" width="3" height="6" rx="0.6"/><rect x="6.5" y="5" width="3" height="6" rx="0.6"/><rect x="11.5" y="5" width="3" height="6" rx="0.6"/><path d="M4.8 13h1.4M9.8 13h1.4"/>`),
  verticalCenters: svg(`<path d="M2 3h12M2 8h12M2 13h12" stroke-dasharray="1.4 1.4"/><rect x="6" y="1.8" width="4" height="2.4" rx="0.6"/><rect x="5" y="6.5" width="6" height="3" rx="0.6"/><rect x="6.5" y="11.8" width="3" height="2.4" rx="0.6"/>`),
  position: svg(`<path d="M8 1.5v13M1.5 8h13"/><path d="M8 1.5 6.5 3M8 1.5 9.5 3M14.5 8 13 6.5M14.5 8 13 9.5"/><circle cx="8" cy="8" r="2"/>`),
  array: svg(`<rect x="2" y="2" width="3.5" height="3.5" rx="0.6"/><rect x="10.5" y="2" width="3.5" height="3.5" rx="0.6"/><rect x="2" y="10.5" width="3.5" height="3.5" rx="0.6"/><rect x="10.5" y="10.5" width="3.5" height="3.5" rx="0.6"/>`),
  moveExact: svg(`<path d="M2.5 13.5 12 4"/><path d="M8 3.5h4.5V8"/><path d="M2.5 9v4.5H7" stroke-dasharray="1.4 1.4"/>`),
  relative: svg(`<circle cx="3.5" cy="12.5" r="1.6"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="0.8"/><path d="M5 11 9.5 6.5" stroke-dasharray="1.4 1.4"/>`),
  verticalGaps: svg(`<rect x="5" y="1.5" width="6" height="3" rx="0.6"/><rect x="5" y="6.5" width="6" height="3" rx="0.6"/><rect x="5" y="11.5" width="6" height="3" rx="0.6"/><path d="M13 4.8v1.4M13 9.8v1.4"/>`),
};

/** pcbnew's align actions (PCB_ACTIONS::align*), in its Align/Distribute menu's order. */
export const ALIGN_ACTIONS: [AlignMode, string][] = [
  ["left", "Align to Left"],
  ["centerX", "Align to Horizontal Center"],
  ["right", "Align to Right"],
  ["top", "Align to Top"],
  ["centerY", "Align to Vertical Center"],
  ["bottom", "Align to Bottom"],
];

/** pcbnew's distribute actions (PCB_ACTIONS::distribute*), in the menu's order. */
export const DISTRIBUTE_ACTIONS: [DistributeMode, string][] = [
  ["horizontalCenters", "Distribute Horizontally by Centers"],
  ["horizontalGaps", "Distribute Horizontally with Even Gaps"],
  ["verticalCenters", "Distribute Vertically by Centers"],
  ["verticalGaps", "Distribute Vertically with Even Gaps"],
];

/**
 * The Align/Distribute submenu's entries as ALIGN_DISTRIBUTE_TOOL::Init() builds them: the align
 * actions with two or more items selected, the distribute actions with three or more.
 */
export function alignMenuItems(selected: number): MenuItem[] {
  const items: MenuItem[] = [];
  if (selected < 2) return items;
  ALIGN_ACTIONS.slice(0, 3).forEach(([m, label]) => items.push({ id: `align-${m}`, label, icon: PLACEMENT_ICONS[m] }));
  items.push("separator");
  ALIGN_ACTIONS.slice(3).forEach(([m, label]) => items.push({ id: `align-${m}`, label, icon: PLACEMENT_ICONS[m] }));
  if (selected >= 3) {
    items.push("separator");
    DISTRIBUTE_ACTIONS.forEach(([m, label]) => items.push({ id: `distribute-${m}`, label, icon: PLACEMENT_ICONS[m] }));
  }
  return items;
}

/** pcbnew's Position submenu (EDIT_TOOL's makePositioningToolsMenu), the entries implemented here. */
export function positionMenuItems(): MenuItem[] {
  return [
    { id: "move-exact", label: "Move Exactly…", key: "Shift+M", accel: "", icon: PLACEMENT_ICONS.moveExact },
    { id: "position-relative", label: "Position Relative To…", key: "Shift+P", accel: "", icon: PLACEMENT_ICONS.relative },
  ];
}

/** The placement dialogs (placement-dialogs.ts), set by the page. */
export interface PlacementDialogs {
  moveExact: { open(): Promise<void> };
  positionRelative: { open(): Promise<void> };
  createArray: { open(): Promise<void> };
}

export interface PlacementDeps {
  client: CoreClient;
  session: CollabSession;
  tool: SelectMoveTool;
  status(text: string): void;
}

export class PlacementActions {
  dialogs: PlacementDialogs | null = null;

  constructor(private readonly deps: PlacementDeps) {}

  /**
   * A menu entry id from alignMenuItems(), positionMenuItems() or "create-array": run it. Returns
   * false for ids that are not ours.
   */
  async run(id: string, at?: Point): Promise<boolean> {
    if (at) this.deps.tool.pointer = at;
    if (id === "move-exact" || id === "position-relative" || id === "create-array") {
      const d = this.dialogs;
      if (!d) return false;
      await (id === "move-exact" ? d.moveExact : id === "position-relative" ? d.positionRelative : d.createArray).open();
      return true;
    }
    const align = /^align-(\w+)$/.exec(id);
    if (align && ALIGN_ACTIONS.some(([m]) => m === align[1])) {
      await this.align(align[1] as AlignMode, at);
      return true;
    }
    const dist = /^distribute-(\w+)$/.exec(id);
    if (dist && DISTRIBUTE_ACTIONS.some(([m]) => m === dist[1])) {
      await this.distribute(dist[1] as DistributeMode);
      return true;
    }
    return false;
  }

  /**
   * pcbnew's Align to Left/…/Bottom. The target is a locked item (the one under the cursor if several
   * are), else the item under the cursor (@a at, default the pointer), else the outermost one.
   */
  async align(mode: AlignMode, at?: Point) {
    const { tool, session, client } = this.deps;
    if (at) tool.pointer = at;
    const cursor = tool.pointer;
    const a = await tool.forAction("align");
    if (!a?.items?.length) return null;
    const kiids = a.items;
    const r = await session.edit(() => client.request("sharedcopper.edit.v1.Align", { kiids, mode, x: cursor.x, y: cursor.y }));
    const label = ALIGN_ACTIONS.find(([m]) => m === mode)?.[1] ?? "Align";
    if (!r.ok) this.deps.status(`Can't align: ${r.error}`);
    else this.deps.status(r.ops.length ? `${label}: ${r.ops.length} item${r.ops.length === 1 ? "" : "s"} moved` : `${label}: nothing to move`);
    await tool.endAction(!!a.hover);
    return r;
  }

  /** pcbnew's Distribute actions: three or more unlocked items between the outer two. */
  async distribute(mode: DistributeMode) {
    const { tool, session, client } = this.deps;
    const a = await tool.forAction("distribute");
    if (!a) return null;
    if ((a.items?.length ?? 0) < 3) {
      if (!a.lockedFiltered) this.deps.status("Distribute needs three or more unlocked items");
      await tool.endAction(!!a.hover);
      return null;
    }
    const kiids = a.items!;
    const r = await session.edit(() => client.request("sharedcopper.edit.v1.Distribute", { kiids, mode }));
    const label = DISTRIBUTE_ACTIONS.find(([m]) => m === mode)?.[1] ?? "Distribute";
    if (!r.ok) this.deps.status(`Can't distribute: ${r.error}`);
    else this.deps.status(r.ops.length ? `${label}: ${r.ops.length} item${r.ops.length === 1 ? "" : "s"} moved` : `${label}: already even`);
    await tool.endAction(!!a.hover);
    return r;
  }
}
