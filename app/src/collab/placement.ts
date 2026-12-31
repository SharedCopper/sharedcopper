// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's placement actions on the selection: Align/Distribute (ALIGN_DISTRIBUTE_TOOL), and the menu
// entries of the placement dialogs (placement-dialogs.ts: Move Exactly, Position Relative To, Create
// Array). What each action takes from the selection is KiCad's RequestSelection() with the tool's own
// client filter (select.v1.ForAction), and the work is KiCad's code in the core
// (core-harness/src/placement.h, KiCad patches 0034 and 0035). Each action is one commit, so one op
// group for the collaboration session and one undo step.

import type { CoreClient } from "../client";
import { type IconName } from "../icons";
import type { AlignMode, DistributeMode } from "../protocol";
import { plural } from "./history-report";
import type { MenuItem } from "./menu";
import type { CollabSession } from "./session";
import type { SelectMoveTool } from "./tools";

type Point = { x: number; y: number };

const MODE_ICONS = {
  left: "alignLeft",
  centerX: "alignCenterX",
  right: "alignRight",
  top: "alignTop",
  centerY: "alignCenterY",
  bottom: "alignBottom",
  horizontalCenters: "distributeCentersX",
  horizontalGaps: "distributeGapsX",
  verticalCenters: "distributeCentersY",
  verticalGaps: "distributeGapsY",
} as const satisfies Record<string, IconName>;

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
  ALIGN_ACTIONS.slice(0, 3).forEach(([m, label]) => items.push({ id: `align-${m}`, label, icon: MODE_ICONS[m] }));
  items.push("separator");
  ALIGN_ACTIONS.slice(3).forEach(([m, label]) => items.push({ id: `align-${m}`, label, icon: MODE_ICONS[m] }));
  if (selected >= 3) {
    items.push("separator");
    DISTRIBUTE_ACTIONS.forEach(([m, label]) => items.push({ id: `distribute-${m}`, label, icon: MODE_ICONS[m] }));
  }
  return items;
}

/** pcbnew's Position submenu (EDIT_TOOL's makePositioningToolsMenu), the entries implemented here. */
export function positionMenuItems(): MenuItem[] {
  return [
    { id: "move-exact", label: "Move Exactly…", cmd: "board.moveExactly", icon: "moveExact" },
    { id: "position-relative", label: "Position Relative To…", cmd: "board.positionRelative", icon: "positionRelative" },
    { id: "set-offset", label: "Set Offset Between Points…", icon: "measure" },
  ];
}

/** The placement dialogs (placement-dialogs.ts), set by the page. */
export interface PlacementDialogs {
  moveExact: { open(): Promise<void> };
  positionRelative: { open(): Promise<void> };
  setOffset: { open(): Promise<void> };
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
    const dialog = ({ "move-exact": "moveExact", "position-relative": "positionRelative", "set-offset": "setOffset", "create-array": "createArray" } as const)[id];
    if (dialog) {
      if (!this.dialogs) return false;
      await this.dialogs[dialog].open();
      return true;
    }
    const align = /^align-(\w+)$/.exec(id);
    if (align && ALIGN_ACTIONS.some(([m]) => m === align[1])) {
      await this.align(align[1] as AlignMode, at);
      return true;
    }
    if (id === "auto-place" || id === "auto-place-off") {
      await this.autoPlace(id === "auto-place-off");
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
    // (left and right as seen: ALIGN_DISTRIBUTE_TOOL::AlignLeft())
    const side = tool.flippedView && (mode === "left" || mode === "right") ? (mode === "left" ? "right" : "left") : mode;
    const r = await session.edit(() => client.request("sharedcopper.edit.v1.Align", { kiids, mode: side, x: cursor.x, y: cursor.y }));
    const label = ALIGN_ACTIONS.find(([m]) => m === mode)?.[1] ?? "Align";
    if (!r.ok) this.deps.status(`Can't align: ${r.error}`);
    else this.deps.status(r.ops.length ? `${label}: ${r.ops.length} item${r.ops.length === 1 ? "" : "s"} moved` : `${label}: nothing to move`);
    await tool.endAction(!!a.hover);
    return r;
  }

  /** pcbnew's Auto-Place Footprints: the selected ones, or all that are @a off the board. */
  async autoPlace(off: boolean) {
    const { tool, session, client, status } = this.deps;
    const kiids = tool.selection;
    status("Placing footprints…");
    const r = await session.edit(() => client.request("sharedcopper.edit.v1.Autoplace", off ? {} : { kiids }));
    if (!r.ok) status(`Can't auto-place footprints: ${r.error}`);
    else if (r.placed) status(`Placed ${plural(r.placed, "footprint")}`);
    else status(off ? "No footprints to place: all are already on the board or locked" : "No footprints to place: select one or more unlocked footprints");
    await tool.refresh();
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
