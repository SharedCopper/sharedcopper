// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Right-click context menus for the board canvas: adapts to the active tool (Select, Route, Zone,
// Place Footprint) and to what is under the cursor / currently selected. Uses PopupMenu so menus
// stay inside the canvas bounds and work with keyboard navigation.

import type { CoreClient } from "../client";
import type { HitItem, ItemInfo, PointEditCorner } from "../protocol";
import type { BoardView } from "../view";
import { constraintMenu, type ConstraintTool } from "./constraints";
import type { PlaceTool } from "./footprints";
import { PopupMenu, type MenuItem } from "./menu";
import { rotationAngle } from "./rotation";
import { alignMenuItems, PLACEMENT_ICONS, type PlacementActions, positionMenuItems } from "./placement";
import type { RouteTool } from "./route";
import { platformName, type SelectMoveTool } from "./tools";
import type { ZoneDrawTool } from "./zone";

type Point = { x: number; y: number };

/** The menus' icons (the page's document menu uses `del` too). */
export const IC = {
  props: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2.5 4h11M2.5 8h11M2.5 12h11"/><circle cx="5.5" cy="4" r="1.5" fill="var(--panel)"/><circle cx="10.5" cy="8" r="1.5" fill="var(--panel)"/><circle cx="6.5" cy="12" r="1.5" fill="var(--panel)"/></svg>`,
  rotCCW: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3.5 6.5A5 5 0 1 1 4.8 11.5"/><path d="M3.5 3v3.5H7"/></svg>`,
  rotCW: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M12.5 6.5A5 5 0 1 0 11.2 11.5"/><path d="M12.5 3v3.5H9"/></svg>`,
  flip: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M8 2v12" stroke-dasharray="2 2"/><path d="M2.5 11.5 6 4.5v7z"/><path d="M13.5 11.5 10 4.5v7z" opacity="0.5"/></svg>`,
  lock: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>`,
  unlock: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 4.6-1.3"/></svg>`,
  swap: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 5.5h10M10.5 3 13 5.5 10.5 8M13 10.5H3M5.5 8 3 10.5 5.5 13"/></svg>`,
  refresh: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M13 8a5 5 0 1 1-1.3-3.4"/><path d="M13 2.8v2.7h-2.7"/></svg>`,
  net: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="3.5" cy="8" r="1.8"/><circle cx="12.5" cy="8" r="1.8"/><path d="M5.3 8h5.4"/></svg>`,
  copy: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="5.5" y="5.5" width="7.5" height="8" rx="1.2"/><path d="M10.5 5.5V3.7A1.2 1.2 0 0 0 9.3 2.5H3.7A1.2 1.2 0 0 0 2.5 3.7v6.6a1.2 1.2 0 0 0 1.2 1.2h1.8"/></svg>`,
  dup: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2.5" y="2.5" width="7" height="7" rx="1.2"/><rect x="6.5" y="6.5" width="7" height="7" rx="1.2" fill="var(--panel)"/></svg>`,
  paste: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3.5" y="3.5" width="9" height="10.5" rx="1.4"/><path d="M6 3.5V2.5h4v1"/></svg>`,
  del: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/></svg>`,
  route: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="3.5" cy="12.5" r="1.7"/><circle cx="12.5" cy="3.5" r="1.7"/><path d="M4.8 11.2 8 8h2.5l1-1"/></svg>`,
  zone: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><polygon points="3,4 12,3 13.5,12 4.5,13" fill="currentColor" fill-opacity="0.16"/></svg>`,
  fp: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="4.5" y="4.5" width="7" height="7" rx="1"/><path d="M2 6.5h2.5M2 9.5h2.5M11.5 6.5H14M11.5 9.5H14"/></svg>`,
  fit: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/></svg>`,
  check: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 8.5 6.5 12 13 4.5"/></svg>`,
  cancel: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M4 4l8 8M12 4l-8 8"/></svg>`,
  via: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="4.5"/><circle cx="8" cy="8" r="1.8"/></svg>`,
  layers: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M8 2.5 14 6 8 9.5 2 6z"/><path d="M2 9.5 8 13l6-3.5"/></svg>`,
  clarify: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="4" cy="4.5" r="1"/><path d="M7 4.5h6"/><circle cx="4" cy="8" r="1"/><path d="M7 8h6"/><circle cx="4" cy="11.5" r="1"/><path d="M7 11.5h6"/></svg>`,
  undo: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M4.5 6.5H10a3.5 3.5 0 1 1 0 7H7"/><path d="M6.5 4 4 6.5 6.5 9"/></svg>`,
  outline: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2.5" y="2.5" width="11" height="11" rx="1"/><rect x="5.5" y="5.5" width="5" height="5" stroke-dasharray="1.5 1.5"/></svg>`,
  history: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2.8 8a5.2 5.2 0 1 0 1.5-3.7"/><path d="M2.5 2.5v2.6h2.6"/><path d="M8 5v3.2l2 1.3"/></svg>`,
};

/** The items whose Properties is a text dialog in pcbnew (PCB_EDIT_FRAME::OnEditItemRequest(); a table cell: its
 *  table's, as Edit Table…). */
export const TEXT_CLASSES = new Set(["PCB_TEXT", "PCB_FIELD", "PCB_TEXTBOX", "PCB_TABLE", "PCB_TABLECELL"]);

/** The items whose Properties is pcbnew's Dimension Properties dialog. */
export const DIMENSION_CLASSES = new Set(["PCB_DIM_ALIGNED", "PCB_DIM_ORTHOGONAL", "PCB_DIM_CENTER", "PCB_DIM_RADIAL", "PCB_DIM_LEADER"]);

/** A reference image: its Properties is pcbnew's Reference Image Properties dialog. */
export const REFERENCE_IMAGE_CLASS = "PCB_REFERENCE_IMAGE";

export interface ContextMenuDeps {
  client: CoreClient;
  view: BoardView;
  stage: HTMLElement;
  tool: SelectMoveTool;
  route: RouteTool;
  zoneTool: ZoneDrawTool;
  placeTool: PlaceTool;
  placement: PlacementActions;
  /** pcbnew's geometric constraints (constraints.ts): the Constraints submenu. */
  constraints: ConstraintTool;
  setTool(name: "select" | "route" | "zone" | "place"): void;
  focusProperties(): void;
  /** pcbnew's Set Layer Pair... (layer-pairs.ts). */
  setLayerPair(): void;
  /** pcbnew's Properties of a text, footprint field, text box or table: its dialog (text-dialog.ts). */
  openTextProperties(kiid: string): void;
  /** pcbnew's Properties of a dimension: its Dimension Properties dialog (dimension-dialog.ts). */
  openDimensionProperties(kiid: string): void;
  /** pcbnew's Properties of a reference image: its Reference Image Properties dialog (image-dialog.ts). */
  openImageProperties(kiid: string): void;
  /** Copy Courtyard to Edge.Cuts: the footprints' courtyard shapes copied onto Edge.Cuts (a board outline) */
  outlineFromCourtyards(kiids: string[]): void;
  /** pcbnew's via stitch actions (via-stitch-dialog.ts): its Properties, Exclude From Stitching, Clear Via Stitching Exclusions. */
  stitch: {
    open(kiid: string): void;
    exclude(vias: string[]): void;
    clear(stitches: string[]): void;
  };
  /** pcbnew's pad actions (pad-dialog.ts): Pad Properties, copy, paste and push. */
  pads: {
    open(kiid: string): void;
    copy(kiid: string): void;
    paste(kiids: string[]): void;
    canPaste(): boolean;
    push(kiid: string): void;
  };
  openAddFootprint(): void;
  openChangeFootprint(target: ItemInfo | ItemInfo[]): void;
  updateFootprint(kiid: string): void;
  fillZones(unfill?: boolean): void;
  /** pcbnew's Zones and Zone Priority menus. */
  zones: {
    properties(kiid: string): void;
    fill(kiids: string[], unfill: boolean): void;
    merge(kiids: string[]): void;
    duplicate(kiid: string): void;
    /** Add Zone Cutout (Shift+C) on this zone. */
    cutout(kiid: string): void;
    similar(kiid: string): void;
    priority(kiid: string, move: "top" | "raise" | "lower" | "bottom"): void;
    manager(): void;
  };
  /** pcbnew's Create Corner, Remove Corner and Chamfer Corner on the selected zone, polygon or line. */
  editCorner(action: PointEditCorner, at: Point): void;
  highlightNetByName(name: string): Promise<void>;
  /** Whether a net is left out of the ratsnest (the Display panel's hidden nets). */
  isNetHidden(name: string): boolean;
  setNetHidden(name: string, hidden: boolean): Promise<void>;
  /**
   * History (B1b): pick a version in the History panel and restore only the area of the last box
   * selection, or the items selected, to it.
   */
  restoreToVersion(what: { area: [number, number, number, number] } | { kiids: string[] }): void;
}

/** The menus' history entries: the last box selection's area, and the selection (top-level items). */
function historyItems(tool: SelectMoveTool, selected: ItemInfo[]): MenuItem[] {
  const items: MenuItem[] = [];
  if (tool.lastArea) items.push({ id: "restore-area", label: "Restore Area to Version…", icon: IC.history });
  if (selected.length) items.push({ id: "restore-selection", label: "Restore Selection to Version…", icon: IC.history });
  return items.length ? ["separator", ...items] : [];
}

const zonesOf = (target: ItemInfo | ItemInfo[] | null) =>
  (Array.isArray(target) ? target : target ? [target] : []).filter((i) => i.class === "ZONE").map((i) => i.kiid);

function titleOf(item: ItemInfo): string {
  if (item.class === "FOOTPRINT") {
    const val = item.value ? ` (${item.value})` : "";
    return `Footprint ${item.reference || item.kiid.slice(-6)}${val}`;
  }
  if (item.class === "PAD") {
    const parent = item.parentRef ? ` of ${item.parentRef}` : "";
    const net = item.net ? ` · ${item.net}` : "";
    return `Pad ${item.number ?? ""}${parent}${net}`.trim();
  }
  if (item.class === "PCB_TRACK" || item.class === "PCB_ARC") {
    return `${item.type}${item.net ? ` · ${item.net}` : ""}`;
  }
  if (item.class === "PCB_VIA") {
    return `Via${item.net ? ` · ${item.net}` : ""}`;
  }
  if (item.class === "ZONE") {
    return `Zone${item.net ? ` · ${item.net}` : ""} · ${item.layer}`;
  }
  if (item.class === "PCB_FIELD" || item.class === "PCB_TEXT") {
    const parent = item.parentRef ? ` (${item.parentRef})` : "";
    return `${item.type}${parent}`;
  }
  return `${item.type} · ${item.layer}`;
}

export class BoardContextMenu {
  readonly menu: PopupMenu;

  constructor(private readonly deps: ContextMenuDeps) {
    this.menu = new PopupMenu(deps.stage);
  }

  get isOpen() {
    return this.menu.isOpen;
  }

  close() {
    this.menu.close();
  }

  async openSelect(world: Point, css: Point) {
    const { client, tool, view } = this.deps;
    tool.menu.cancel();
    const { items: candidates } = await client.request("sharedcopper.select.v1.Candidates", { x: world.x, y: world.y });

    // If right-clicking an unselected item, select the top candidate (like KiCad pcbnew). A right-click
    // inside the last box selection's area keeps that area for "Restore Area to Version…" (on a board
    // under a filled zone, the click lands on the zone).
    const a = tool.lastArea;
    const inArea = a && world.x >= a[0] && world.x <= a[0] + a[2] && world.y >= a[1] && world.y <= a[1] + a[3] ? a : null;
    const hitInSelection = candidates.some((c: HitItem) => tool.selection.includes(c.uuid) || tool.selection.includes(c.top));
    if (candidates.length > 0 && !hitInSelection) {
      await tool.select([candidates[0].uuid]);
      await tool.settledSelection();
      tool.lastArea = inArea;
    }

    // (which constraints the selection can make)
    await this.deps.constraints.refresh();
    const selected = tool.selectedItems;
    const onEmpty = candidates.length === 0;

    if (onEmpty) {
      this.openBoardMenu(world, css, selected.length > 0);
      return;
    }

    if (selected.length > 1) {
      this.openMultiMenu(world, css, selected, candidates.length > 1);
      return;
    }

    const item = selected[0];
    if (!item) {
      this.openBoardMenu(world, css, false);
      return;
    }

    const isFootprint = item.class === "FOOTPRINT";
    const isZone = item.class === "ZONE";
    const isTop = !item.parent;
    const canEdit = item.class !== "PAD";
    const items: MenuItem[] = [
      { id: "props", label: "Properties…", key: "E", icon: IC.props },
    ];

    // pcbnew's point editor entries: what it can do to the corner or edge under the pointer
    const corners = isZone || item.class === "PCB_SHAPE" ? await tool.pointEditor?.probe(world) : null;
    if (corners?.add) items.push("separator", { id: "corner:add", label: "Create Corner", key: platformName() === "mac" ? "F1" : "Ins", accel: "", icon: IC.outline });
    if (corners?.remove) items.push({ id: "corner:remove", label: "Remove Corner", icon: IC.outline });
    if (corners?.chamfer) items.push({ id: "corner:chamfer", label: "Chamfer Corner", icon: IC.outline });

    if (item.stitch?.member) {
      // PCB_VIA_STITCH's child context menu
      items.push({ id: "stitch-exclude", label: "Exclude From Stitching", icon: IC.del });
    } else if (item.stitch?.hasExclusions) {
      // VIA_STITCH_TOOL's entry in the selection menu
      items.push({ id: "stitch-clear", label: "Clear Via Stitching Exclusions", icon: IC.refresh });
    }

    if (item.class === "PAD") {
      // PAD_TOOL's menu (pcbnew's pad context menu)
      items.push(
        { id: "pad-copy", label: "Copy Pad Properties to Default", icon: IC.copy },
        { id: "pad-paste", label: "Paste Default Pad Properties to Selected", icon: IC.paste, disabled: !this.deps.pads.canPaste() || item.locked },
        { id: "pad-push", label: "Push Pad Properties to Other Pads…", icon: IC.props, disabled: item.locked },
      );
    }

    if (item.parent) {
      items.push({
        id: "select-parent",
        label: `Select Footprint ${item.parentRef || ""}`.trim(),
        icon: IC.fp,
      });
    }

    if (canEdit) {
      items.push(
        "separator",
        { id: "rot-ccw", label: `Rotate ${rotationAngle()}° CCW`, key: "R", icon: IC.rotCCW, disabled: item.locked },
        { id: "rot-cw", label: `Rotate ${rotationAngle()}° CW`, key: "Shift+R", accel: "", icon: IC.rotCW, disabled: item.locked },
        { id: "flip", label: "Flip / Change Side", key: "F", icon: IC.flip, disabled: item.locked },
      );
    }
    // pcbnew's Position submenu and Create Array (one item: no Align/Distribute)
    items.push(
      "separator",
      { id: "position-menu", label: "Position", icon: PLACEMENT_ICONS.position, submenu: positionMenuItems() },
      { id: "create-array", label: "Create Array…", key: "Ctrl+T", accel: "", icon: PLACEMENT_ICONS.array },
    );
    if (isTop) {
      items.push({
        id: "lock",
        label: item.locked ? "Unlock" : "Lock",
        key: "L",
        icon: item.locked ? IC.unlock : IC.lock,
      });
    }

    if (isFootprint) {
      items.push(
        "separator",
        { id: "change-fp", label: "Change Footprint…", icon: IC.swap, disabled: item.locked },
        { id: "update-fp", label: "Update from Library", icon: IC.refresh, disabled: item.locked },
        { id: "courtyard-outline", label: "Copy Courtyard to Edge.Cuts", icon: IC.outline },
      );
    }

    if (item.net) {
      const hidden = this.deps.isNetHidden(item.net);
      items.push(
        "separator",
        {
          id: "highlight-net",
          label: `Highlight Net “${item.net}”`,
          key: "`",
          icon: IC.net,
        },
        { id: hidden ? "show-net" : "hide-net", label: `${hidden ? "Show" : "Hide"} Net in Ratsnest`, icon: IC.net },
      );
    } else if (view.highlightedNet) {
      items.push("separator", { id: "clear-highlight", label: "Clear Net Highlight", key: "Esc", accel: "", icon: IC.net });
    }

    if (isZone) {
      const settings = (await client.request("sharedcopper.zone.v1.Info", { kiid: item.kiid })).info?.settings;
      const filled = !!settings && !settings.ruleArea;
      const ordered = filled && settings.fillMode !== "thieving";
      items.push(
        "separator",
        {
          id: "zones-menu",
          label: "Zones",
          icon: IC.zone,
          submenu: [
            { id: "zone-fill", label: "Fill Selected Zone", disabled: !filled },
            { id: "zone-unfill", label: "Unfill Selected Zone", disabled: !filled },
            { id: "fill-zones", label: "Fill All Zones", key: "B" },
            { id: "unfill-zones", label: "Unfill All Zones", key: "Ctrl+B", accel: "" },
            "separator",
            { id: "zone-duplicate", label: "Duplicate Zone onto Layer…" },
            { id: "zone-cutout", label: "Add a Zone Cutout", key: "Shift+C", accel: "" },
            { id: "zone-similar", label: "Add a Similar Zone" },
            "separator",
            { id: "zone-manager", label: "Zone Manager" },
          ],
        },
        ...(ordered
          ? [
              {
                id: "zone-priority-menu",
                label: "Zone Priority",
                icon: IC.layers,
                submenu: [
                  { id: "zone-priority:top", label: "Move to Top" },
                  { id: "zone-priority:raise", label: "Raise" },
                  { id: "zone-priority:lower", label: "Lower" },
                  { id: "zone-priority:bottom", label: "Move to Bottom" },
                ],
              },
            ]
          : []),
      );
    }

    items.push(
      "separator",
      constraintMenu(this.deps.constraints.state, true),
      "separator",
      { id: "duplicate", label: "Duplicate", key: "Ctrl+D", accel: "", icon: IC.dup },
      { id: "copy", label: "Copy", key: "Ctrl+C", accel: "", icon: IC.copy },
      { id: "paste", label: "Paste Here", key: "Ctrl+V", accel: "", icon: IC.paste },
      { id: "delete", label: "Delete", key: "Del", accel: "", danger: true, icon: IC.del, disabled: item.locked },
    );

    items.push(...historyItems(tool, selected));

    if (candidates.length > 1) {
      items.push("separator", {
        id: "clarify",
        label: `Select Other (${candidates.length})…`,
        icon: IC.clarify,
      });
    }

    this.menu.open({
      at: css,
      label: "Item actions",
      header: titleOf(item),
      items,
      onChoose: (id) => void this.runSelectAction(id, world, css, item),
    });
  }

  private openMultiMenu(world: Point, css: Point, selected: ItemInfo[], hasMore: boolean) {
    const fps = selected.filter((i) => i.class === "FOOTPRINT");
    const top = selected.filter((i) => !i.parent);
    const anyLocked = top.some((i) => i.locked);
    const items: MenuItem[] = [
      { id: "rot-ccw", label: `Rotate ${rotationAngle()}° CCW`, key: "R", icon: IC.rotCCW },
      { id: "rot-cw", label: `Rotate ${rotationAngle()}° CW`, key: "Shift+R", accel: "", icon: IC.rotCW },
      { id: "flip", label: "Flip / Change Side", key: "F", icon: IC.flip },
    ];
    if (top.length) {
      items.push({
        id: "lock",
        label: anyLocked ? "Unlock Selection" : "Lock Selection",
        key: "L",
        icon: anyLocked ? IC.unlock : IC.lock,
      });
    }
    // pcbnew's Align/Distribute submenu (ALIGN_DISTRIBUTE_TOOL::Init: more than one item selected)
    // and Position submenu
    items.push(
      "separator",
      { id: "align-menu", label: "Align/Distribute", icon: PLACEMENT_ICONS.align, submenu: alignMenuItems(selected.length) },
      { id: "position-menu", label: "Position", icon: PLACEMENT_ICONS.position, submenu: positionMenuItems() },
      { id: "create-array", label: "Create Array…", key: "Ctrl+T", accel: "", icon: PLACEMENT_ICONS.array },
    );
    if (selected.some((i) => i.stitch?.member)) items.push("separator", { id: "stitch-exclude-multi", label: "Exclude From Stitching", icon: IC.del });
    if (selected.some((i) => !i.stitch?.member && i.stitch?.hasExclusions))
      items.push("separator", { id: "stitch-clear-multi", label: "Clear Via Stitching Exclusions", icon: IC.refresh });
    const zones = selected.filter((i) => i.class === "ZONE");
    if (zones.length) {
      items.push("separator", {
        id: "zones-menu",
        label: "Zones",
        icon: IC.zone,
        submenu: [
          { id: "zone-fill", label: zones.length > 1 ? "Fill Selected Zones" : "Fill Selected Zone" },
          { id: "zone-unfill", label: zones.length > 1 ? "Unfill Selected Zones" : "Unfill Selected Zone" },
          ...(zones.length > 1 ? [{ id: "zone-merge", label: "Merge Zones" }] : []),
          "separator",
          { id: "zone-manager", label: "Zone Manager" },
        ],
      });
    }
    const pads = selected.filter((i) => i.class === "PAD");
    if (pads.length) {
      items.push("separator", {
        id: "pad-paste-multi",
        label: "Paste Default Pad Properties to Selected",
        icon: IC.paste,
        disabled: !this.deps.pads.canPaste(),
      });
    }
    if (fps.length) {
      items.push(
        "separator",
        { id: "change-fp-multi", label: `Change ${fps.length} Footprint${fps.length === 1 ? "" : "s"}…`, icon: IC.swap },
        { id: "courtyard-outline-multi", label: `Copy Courtyard${fps.length === 1 ? "" : "s"} to Edge.Cuts`, icon: IC.outline },
      );
    }
    items.push(
      "separator",
      constraintMenu(this.deps.constraints.state, true),
      "separator",
      { id: "duplicate", label: "Duplicate", key: "Ctrl+D", accel: "", icon: IC.dup },
      { id: "copy", label: "Copy", key: "Ctrl+C", accel: "", icon: IC.copy },
      { id: "delete", label: "Delete Selection", key: "Del", accel: "", danger: true, icon: IC.del },
      ...historyItems(this.deps.tool, selected),
      "separator",
      { id: "clear-sel", label: "Clear Selection", key: "Esc", accel: "", icon: IC.cancel },
    );
    if (hasMore) {
      items.push({ id: "clarify", label: "Select Other…", icon: IC.clarify });
    }

    this.menu.open({
      at: css,
      label: "Selection actions",
      header: `${selected.length} items selected`,
      items,
      onChoose: (id) => void this.runSelectAction(id, world, css, selected),
    });
  }

  private openBoardMenu(world: Point, css: Point, hasSelection: boolean) {
    const items: MenuItem[] = [
      { id: "paste", label: "Paste Here", key: "Ctrl+V", accel: "", icon: IC.paste },
      "separator",
      { id: "add-fp", label: "Add Footprint…", key: "A", icon: IC.fp },
      { id: "tool-route", label: "Route Track", key: "X", icon: IC.route },
      { id: "tool-zone", label: "Draw Filled Zone", key: "Z", icon: IC.zone },
      "separator",
      { id: "fill-zones", label: "Fill All Zones", key: "B", icon: IC.zone },
      { id: "unfill-zones", label: "Unfill All Zones", key: "Ctrl+B", accel: "", icon: IC.zone },
    ];
    if (this.deps.view.highlightedNet) {
      items.push({ id: "clear-highlight", label: "Clear Net Highlight", key: "Esc", accel: "", icon: IC.net });
    }
    items.push("separator", constraintMenu(this.deps.constraints.state, true));
    items.push("separator", { id: "fit", label: "Zoom to Fit", key: "Home", accel: "", icon: IC.fit });
    if (hasSelection) {
      items.push({ id: "clear-sel", label: "Clear Selection", key: "Esc", accel: "", icon: IC.cancel });
    }
    // A box that selected nothing (everything there was deleted, say) can still be restored
    items.push(...historyItems(this.deps.tool, this.deps.tool.selectedItems));

    this.menu.open({
      at: css,
      label: "Board actions",
      header: "Board",
      items,
      onChoose: (id) => void this.runSelectAction(id, world, css, null),
    });
  }

  /**
   * ROUTER_TOOL's TRACK_WIDTH_MENU (Select Track/Via Width): Use Starting Track Width, Use Net Class Values, Use Custom
   * Values…, then the board's pre-defined widths and vias, the one in use checked.
   */
  private sizesSubmenu(): MenuItem | null {
    const info = this.deps.route.info;
    if (!info?.ok) return null;
    const mm = (nm: number) => `${+(nm / 1e6).toFixed(4)} mm`;
    const check = (on: boolean) => (on ? { icon: IC.check } : {});
    const netclass = !info.useCustom && !info.useConnectedWidth && info.trackWidthIndex === 0 && info.viaSizeIndex === 0;
    const items: MenuItem[] = [
      { id: "sizes:connected", label: "Use Starting Track Width", ...check(info.useConnectedWidth) },
      { id: "sizes:netclass", label: "Use Net Class Values", ...check(netclass) },
      { id: "sizes:custom", label: "Use Custom Values…", key: "Q", ...check(info.useCustom) },
    ];
    const widths = info.trackWidths.slice(1);
    if (widths.length) items.push("separator");
    widths.forEach((w, i) =>
      items.push({ id: `width:${i + 1}`, label: `Track ${mm(w)}`, ...check(!info.useCustom && !info.useConnectedWidth && info.trackWidthIndex === i + 1) }),
    );
    const vias = info.viaSizes.slice(1);
    if (vias.length) items.push("separator");
    vias.forEach((v, i) =>
      items.push({
        id: `via:${i + 1}`,
        label: v.drill > 0 ? `Via ${mm(v.diameter)}, hole ${mm(v.drill)}` : `Via ${mm(v.diameter)}`,
        ...check(!info.useCustom && info.viaSizeIndex === i + 1),
      }),
    );
    return { id: "sizes", label: "Select Track/Via Width", icon: IC.route, submenu: items };
  }

  /** A Select Track/Via Width entry was chosen (true), else false. */
  private chooseSize(id: string) {
    const { route } = this.deps;
    if (id === "sizes:connected") void route.configure({ sizes: "connected" });
    else if (id === "sizes:netclass") void route.configure({ sizes: "netclass" });
    else if (id === "sizes:custom") route.customSizes();
    else if (id.startsWith("width:")) void route.configure({ trackWidthIndex: Number(id.slice(6)) });
    else if (id.startsWith("via:")) void route.configure({ viaSizeIndex: Number(id.slice(4)) });
    else return false;
    return true;
  }

  openRoute(world: Point, css: Point) {
    const { route, view } = this.deps;
    const active = route.routing;
    const sizes = this.sizesSubmenu();
    const items: MenuItem[] = active
      ? [
          { id: "finish", label: "Finish Route", key: "End", accel: "", icon: IC.check },
          { id: "undo-seg", label: "Undo Last Segment", key: "Bksp", accel: "", icon: IC.undo },
          { id: "other-end", label: "Route From Other End", key: "Ctrl+E", accel: "", icon: IC.route },
          { id: "attempt-finish", label: "Attempt Finish", key: "F", icon: IC.check },
          ...(route.state?.routeSelected ? [{ id: "skip", label: "Cancel Current Item", icon: IC.cancel }] : []),
          "separator",
          { id: "via", label: "Place Through Via", key: "V", icon: IC.via },
          { id: "posture", label: "Flip Track Posture", key: "/", icon: IC.swap },
          { id: "next-layer", label: "Switch Layer", key: "+", icon: IC.layers },
          { id: "layer-pair", label: "Set Layer Pair…", icon: IC.layers },
          ...(sizes ? [sizes] : []),
          "separator",
          { id: "cancel", label: "Cancel Route", key: "Esc", accel: "", danger: true, icon: IC.cancel },
        ]
      : [
          { id: "start", label: "Start Track Here", icon: IC.route },
          { id: "next-layer", label: "Switch Active Layer", key: "+", icon: IC.layers },
          { id: "layer-pair", label: "Set Layer Pair…", icon: IC.layers },
          ...(sizes ? [sizes] : []),
          "separator",
          { id: "select-tool", label: "Return to Select Tool", key: "Esc", accel: "", icon: IC.cancel },
          { id: "fit", label: "Zoom to Fit", key: "Home", accel: "", icon: IC.fit },
        ];

    this.menu.open({
      at: css,
      label: "Routing actions",
      header: active ? `Routing ${route.state?.net || "track"}` : "Route Track",
      items,
      onChoose: (id) => {
        if (this.chooseSize(id)) return;
        if (id === "finish") void route.finish();
        else if (id === "undo-seg") void route.undoSegment();
        else if (id === "other-end") void route.continueFromEnd();
        else if (id === "attempt-finish") void route.attemptFinish();
        else if (id === "skip") void route.skipCurrent();
        else if (id === "via") void route.placeVia(0);
        else if (id === "posture") void route.flipPosture();
        else if (id === "next-layer") void route.switchLayer(-2);
        else if (id === "layer-pair") this.deps.setLayerPair();
        else if (id === "cancel") void route.cancel();
        else if (id === "start") void route.clickAt({ x: world.x, y: world.y, mods: 0 });
        else if (id === "select-tool") this.deps.setTool("select");
        else if (id === "fit") view.fit();
      },
    });
  }

  openZone(_world: Point, css: Point) {
    const { zoneTool, view } = this.deps;
    const drawing = zoneTool.drawing;
    const items: MenuItem[] = drawing
      ? [
          { id: "finish", label: zoneTool.cutoutOf ? "Close Cutout" : "Close & Fill Zone", key: "End", accel: "", icon: IC.check },
          { id: "undo-corner", label: "Undo Last Corner", key: "Bksp", accel: "", icon: IC.undo },
          { id: "toggle-mode", label: `Switch to ${zoneTool.mode === "free" ? "45°" : "Free"} Angle`, key: "/", icon: IC.swap },
          "separator",
          { id: "cancel", label: zoneTool.cutoutOf ? "Cancel Cutout" : "Cancel Zone", key: "Esc", accel: "", danger: true, icon: IC.cancel },
        ]
      : [
          { id: "fill-zones", label: "Fill All Zones", key: "B", icon: IC.zone },
          { id: "unfill-zones", label: "Unfill All Zones", key: "Ctrl+B", accel: "", icon: IC.zone },
          "separator",
          { id: "select-tool", label: "Return to Select Tool", key: "Esc", accel: "", icon: IC.cancel },
          { id: "fit", label: "Zoom to Fit", key: "Home", accel: "", icon: IC.fit },
        ];

    this.menu.open({
      at: css,
      label: "Zone actions",
      header: zoneTool.cutoutOf ? (drawing ? "Drawing Zone Cutout" : "Zone Cutout Tool") : zoneTool.similarTo && !drawing ? "Similar Zone Tool" : drawing ? "Drawing Zone" : "Filled Zone Tool",
      items,
      onChoose: (id) => {
        if (id === "finish") void zoneTool.finish();
        else if (id === "undo-corner") void zoneTool.undoCorner();
        else if (id === "toggle-mode") void zoneTool.toggleMode();
        else if (id === "cancel") void zoneTool.cancel();
        else if (id === "fill-zones") this.deps.fillZones(false);
        else if (id === "unfill-zones") this.deps.fillZones(true);
        else if (id === "select-tool") this.deps.setTool("select");
        else if (id === "fit") view.fit();
      },
    });
  }

  openPlace(_world: Point, css: Point) {
    const { placeTool } = this.deps;
    const p = placeTool.pending;
    if (!p) return;
    this.menu.open({
      at: css,
      label: "Footprint placement",
      header: `Place ${p.name}`,
      items: [
        { id: "rot-ccw", label: `Rotate ${rotationAngle()}° CCW`, key: "R", icon: IC.rotCCW },
        { id: "rot-cw", label: `Rotate ${rotationAngle()}° CW`, key: "Shift+R", accel: "", icon: IC.rotCW },
        { id: "flip", label: p.back ? "Move to Front (F.Cu)" : "Move to Back (B.Cu)", key: "F", icon: IC.flip },
        "separator",
        { id: "cancel", label: "Cancel Placement", key: "Esc", accel: "", danger: true, icon: IC.cancel },
      ],
      onChoose: (id) => {
        if (!placeTool.pending) return;
        if (id === "rot-ccw") placeTool.pending.rotation = (placeTool.pending.rotation + rotationAngle()) % 360;
        else if (id === "rot-cw") placeTool.pending.rotation = (placeTool.pending.rotation + 360 - rotationAngle()) % 360;
        else if (id === "flip") placeTool.pending.back = !placeTool.pending.back;
        else if (id === "cancel") placeTool.cancel();
      },
    });
  }

  private async runSelectAction(id: string, world: Point, css: Point, target: ItemInfo | ItemInfo[] | null) {
    const { tool, view } = this.deps;
    if (this.deps.constraints.choose(id)) return;
    switch (id) {
      case "props":
        // pcbnew: a pad's Properties is its Pad Properties dialog
        if (target && !Array.isArray(target) && target.class === "PAD") this.deps.pads.open(target.kiid);
        else if (target && !Array.isArray(target) && TEXT_CLASSES.has(target.class)) this.deps.openTextProperties(target.kiid);
        else if (target && !Array.isArray(target) && DIMENSION_CLASSES.has(target.class)) this.deps.openDimensionProperties(target.kiid);
        else if (target && !Array.isArray(target) && target.class === REFERENCE_IMAGE_CLASS) this.deps.openImageProperties(target.kiid);
        // A via stitch's (or one of its vias'): Via Stitching Properties
        else if (target && !Array.isArray(target) && target.stitch) this.deps.stitch.open(target.stitch.kiid);
        else if (target && !Array.isArray(target) && target.class === "ZONE") this.deps.zones.properties(target.kiid);
        else this.deps.focusProperties();
        return;
      case "stitch-exclude":
      case "stitch-exclude-multi":
        this.deps.stitch.exclude((Array.isArray(target) ? target : target ? [target] : []).filter((i) => i.stitch?.member).map((i) => i.kiid));
        return;
      case "stitch-clear":
      case "stitch-clear-multi":
        this.deps.stitch.clear([
          ...new Set((Array.isArray(target) ? target : target ? [target] : []).filter((i) => !i.stitch?.member && i.stitch?.hasExclusions).map((i) => i.kiid)),
        ]);
        return;
      case "pad-copy":
        if (target && !Array.isArray(target)) this.deps.pads.copy(target.kiid);
        return;
      case "pad-paste":
        if (target && !Array.isArray(target)) this.deps.pads.paste([target.kiid]);
        return;
      case "pad-paste-multi":
        if (Array.isArray(target)) this.deps.pads.paste(target.filter((i) => i.class === "PAD").map((i) => i.kiid));
        return;
      case "pad-push":
        if (target && !Array.isArray(target)) this.deps.pads.push(target.kiid);
        return;
      case "restore-area":
        if (tool.lastArea) this.deps.restoreToVersion({ area: tool.lastArea });
        return;
      case "restore-selection":
        // Top-level items: a pad or a field selected on its own restores its footprint
        this.deps.restoreToVersion({ kiids: [...new Set(tool.selectedItems.map((i) => i.parent ?? i.kiid))] });
        return;
      case "select-parent":
        if (target && !Array.isArray(target) && target.parent) await tool.select([target.parent]);
        return;
      case "rot-ccw":
        await tool.rotateSelection(rotationAngle());
        return;
      case "rot-cw":
        await tool.rotateSelection(-rotationAngle());
        return;
      case "flip":
        await tool.flipSelection();
        return;
      case "lock":
        await tool.toggleLock();
        return;
      case "change-fp":
        if (target && !Array.isArray(target)) this.deps.openChangeFootprint(target);
        return;
      case "change-fp-multi":
        if (Array.isArray(target)) this.deps.openChangeFootprint(target.filter((i) => i.class === "FOOTPRINT"));
        return;
      case "update-fp":
        if (target && !Array.isArray(target)) this.deps.updateFootprint(target.kiid);
        return;
      case "courtyard-outline":
        if (target && !Array.isArray(target)) this.deps.outlineFromCourtyards([target.kiid]);
        return;
      case "courtyard-outline-multi":
        if (Array.isArray(target)) this.deps.outlineFromCourtyards(target.filter((i) => i.class === "FOOTPRINT").map((i) => i.kiid));
        return;
      case "highlight-net":
        if (target && !Array.isArray(target) && target.net) await this.deps.highlightNetByName(target.net);
        return;
      case "clear-highlight":
        await view.highlightNet(0);
        return;
      case "hide-net":
      case "show-net":
        if (target && !Array.isArray(target) && target.net) await this.deps.setNetHidden(target.net, id === "hide-net");
        return;
      case "fill-zones":
        this.deps.fillZones(false);
        return;
      case "zone-cutout":
        if (target && !Array.isArray(target)) this.deps.zones.cutout(target.kiid);
        return;
      case "zone-fill":
      case "zone-unfill":
        this.deps.zones.fill(zonesOf(target), id === "zone-unfill");
        return;
      case "zone-merge":
        this.deps.zones.merge(zonesOf(target));
        return;
      case "zone-duplicate":
        if (target && !Array.isArray(target)) this.deps.zones.duplicate(target.kiid);
        return;
      case "zone-similar":
        if (target && !Array.isArray(target)) this.deps.zones.similar(target.kiid);
        return;
      case "zone-priority:top":
      case "zone-priority:raise":
      case "zone-priority:lower":
      case "zone-priority:bottom":
        if (target && !Array.isArray(target)) this.deps.zones.priority(target.kiid, id.slice(14) as "top" | "raise" | "lower" | "bottom");
        return;
      case "zone-manager":
        this.deps.zones.manager();
        return;
      case "corner:add":
      case "corner:remove":
      case "corner:chamfer":
        this.deps.editCorner(id.slice(7) as PointEditCorner, world);
        return;
      case "unfill-zones":
        this.deps.fillZones(true);
        return;
      case "duplicate":
        await tool.duplicateSelection();
        return;
      case "copy":
        await tool.copySelection();
        return;
      case "paste":
        await tool.paste(world);
        return;
      case "delete":
        await tool.deleteSelection();
        return;
      case "clarify":
        await tool.openClarificationAt(world, css);
        return;
      case "add-fp":
        this.deps.openAddFootprint();
        return;
      case "tool-route":
        this.deps.setTool("route");
        return;
      case "tool-zone":
        this.deps.setTool("zone");
        return;
      case "fit":
        view.fit();
        return;
      case "clear-sel":
        await tool.cancel();
        return;
      default:
        await this.deps.placement.run(id, world);
        return;
    }
  }
}
