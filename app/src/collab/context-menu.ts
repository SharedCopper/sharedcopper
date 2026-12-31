// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Right-click context menus for the board canvas: adapts to the active tool (Select, Route, Zone,
// Place Footprint) and to what is under the cursor / currently selected. Uses PopupMenu so menus
// stay inside the canvas bounds and work with keyboard navigation.

import type { CoreClient } from "../client";
import type { DesignBlockRef, HitItem, ItemInfo, PointEditCorner } from "../protocol";
import type { BoardView } from "../view";
import { BARCODE_CLASS } from "./barcode-dialog";
import { BOARD_TABLE_CLASSES, DRILL_SYMBOL_CLASSES } from "./board-table-dialogs";
import type { BoardCommands, CommandMenus } from "./board-commands";
import { constraintMenu, type ConstraintTool } from "./constraints";
import { HISTORY_ITEMS } from "./history-panel";
import type { PlaceTool } from "./footprints";
import { viaStackItems } from "./drawing";
import { PopupMenu, type MenuEntry, type MenuItem } from "./menu";
import { rotationAngle } from "./rotation";
import { groupingMenu, runGrouping } from "./groups";
import { alignMenuItems, type PlacementActions, positionMenuItems } from "./placement";
import type { RouteTool } from "./route";
import type { SelectMoveTool } from "./tools";
import type { ZoneDrawTool } from "./zone";

type Point = { x: number; y: number };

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
  /** Mirror, Swap, and the Select, Routing, Modify Shapes, and Create from Selection menus (board-commands.ts). */
  commands: BoardCommands;
  /** pcbnew's geometric constraints (constraints.ts): the Constraints submenu. */
  constraints: ConstraintTool;
  setTool(name: "select" | "route" | "zone" | "place"): void;
  focusProperties(): void;
  /** pcbnew's Set Layer Pair... (layer-pairs.ts). */
  setLayerPair(): void;
  routerSettings(): void;
  /** pcbnew's Properties of a text, footprint field, text box or table: its dialog (text-dialog.ts). */
  openTextProperties(kiid: string): void;
  /** pcbnew's Properties of a dimension: its Dimension Properties dialog (dimension-dialog.ts). */
  openDimensionProperties(kiid: string): void;
  /** pcbnew's Properties of a reference image: its Reference Image Properties dialog (image-dialog.ts). */
  openImageProperties(kiid: string): void;
  /** pcbnew's Properties of a barcode (barcode-dialog.ts). */
  openBarcodeProperties(kiid: string): void;
  /** pcbnew's Properties of a stackup table or a drill chart, and its Drill Groups (board-table-dialogs.ts). */
  openBoardTableProperties(kiid: string): void;
  openDrillSymbols(): void;
  /** pcbnew's Convert to Outlines… on an image. */
  imageToOutlines(kiid: string): void;
  /** Copy Courtyard to Edge.Cuts: the footprints' courtyard shapes copied onto Edge.Cuts (a board outline) */
  outlineFromCourtyards(kiids: string[]): void;
  /** pcbnew's microvia stacks (via-stack-dialog.ts): a stack's Properties, Create Stack from Selection. */
  viaStack: {
    open(kiid: string): void;
    create(kiids: string[]): void;
  };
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
  /** Save the selection as a design block (design-block-dialogs.ts). */
  /** @a into: the block to update. */
  saveDesignBlock(into?: DesignBlockRef): void;
  placeDesignBlock(block: DesignBlockRef): void;
  openChangeFootprint(target: ItemInfo | ItemInfo[]): void;
  openFootprintModels(kiid: string): void;
  updateFootprint(kiid: string): void;
  compareFootprint(kiid: string): void;
  /** The link to the selected footprint in its library's editor, or null. */
  libraryPage(): HTMLAnchorElement | null;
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
  /** List the versions that changed these items in the History panel. */
  showHistory(kiids: string[]): void;
}

const SAVE_BLOCK = { id: "save-block", label: "Save as Design Block…", icon: "designBlock" } satisfies MenuItem;

/** What a design block's group, or a selection, has to do with blocks. */
function blockItems(selected: ItemInfo[]): MenuItem[] {
  if (!selected.some((i) => i.block)) return [SAVE_BLOCK];
  const one = selected.length === 1 ? linkedBlock(selected[0]) : null;
  return [
    {
      id: "block-menu",
      label: "Design Block",
      icon: "designBlock",
      submenu: [
        { id: "apply-block", label: "Apply Layout" },
        ...(one ? [{ id: "place-block", label: `Place Another “${one.name}”` }, { id: "update-block", label: `Update “${one.name}”…` }] : []),
        { id: "save-block", label: SAVE_BLOCK.label },
      ],
    },
  ];
}

/** The block a group is linked to. */
function linkedBlock({ block }: ItemInfo): DesignBlockRef | null {
  const at = block?.indexOf(":") ?? -1;
  return at < 0 ? null : { lib: block!.slice(0, at), name: block!.slice(at + 1) };
}

/** The top-level items of a selection: a pad or a field selected on its own is its footprint. */
const topsOf = (selected: ItemInfo[]) => [...new Set(selected.map((i) => i.parent ?? i.kiid))];

/** The menus' history entries: the last box selection's area, and the selection (top-level items). */
function historyItems(tool: SelectMoveTool, selected: ItemInfo[]): MenuItem[] {
  const items: MenuItem[] = [];
  if (selected.length && topsOf(selected).length <= HISTORY_ITEMS) items.push({ id: "item-history", label: "Show History", icon: "history" });
  if (tool.lastArea) items.push({ id: "restore-area", label: "Restore Area to Version…", icon: "history" });
  if (selected.length) items.push({ id: "restore-selection", label: "Restore Selection to Version…", icon: "history" });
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
  if (item.class === "PCB_GROUP") {
    return `${item.name ? `Group “${item.name}”` : "Group"} · ${item.members} item${item.members === 1 ? "" : "s"}`;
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

  /** The selection's menu, over the bottom of the canvas (touch-bar.ts). */
  openSelection() {
    const { tool, view } = this.deps;
    return this.openSelect(tool.pointer, view.lowerMiddle(), true);
  }

  /** @a ofSelection: whatever is at @a world. */
  async openSelect(world: Point, css: Point, ofSelection = false) {
    const { client, tool, view } = this.deps;
    tool.menu.cancel();
    await tool.settledSelection();
    const { items: candidates } = await client.request("sharedcopper.select.v1.Candidates", { x: world.x, y: world.y });

    // A right-click on something that isn't selected selects it (the top candidate). A right-click
    // inside the last box selection's area keeps that area for "Restore Area to Version…" (on a board
    // under a filled zone, the click lands on the zone).
    const inside = ([x, y, w, h]: [number, number, number, number]) => world.x >= x && world.x <= x + w && world.y >= y && world.y <= y + h;
    const inArea = tool.lastArea && inside(tool.lastArea) ? tool.lastArea : null;
    // (a track under a selected part or over a selected pad, or a text over a selected image, is the candidate: the
    // selection stays anyway)
    const hitInSelection =
      candidates.some((c: HitItem) => [c.uuid, c.top, c.group].some((id) => id && tool.selection.includes(id))) ||
      tool.selectedItems.some((i) => (i.class === "FOOTPRINT" || i.class === "PAD" || i.class === "PCB_GROUP" || i.class === REFERENCE_IMAGE_CLASS) && inside(i.bbox));
    if (candidates.length > 0 && !hitInSelection && !ofSelection) {
      await tool.select([candidates[0].group ?? candidates[0].uuid]);
      await tool.settledSelection();
      tool.lastArea = inArea;
    }

    // (which constraints the selection can make, and which commands fit it)
    const [commands] = await Promise.all([this.deps.commands.menus(), this.deps.constraints.refresh()]);
    const selected = tool.selectedItems;
    const onEmpty = candidates.length === 0 && !ofSelection;

    if (onEmpty) {
      this.openBoardMenu(world, css, selected.length > 0);
      return;
    }

    if (selected.length > 1) {
      this.openMultiMenu(world, css, selected, candidates.length > 1, commands);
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
      { id: "props", label: "Properties…", cmd: "board.properties", icon: "sliders" },
    ];

    if (item.class === REFERENCE_IMAGE_CLASS) items.push({ id: "image-outlines", label: "Convert to Outlines…", icon: "polygon", disabled: item.locked });

    if (DRILL_SYMBOL_CLASSES.has(item.class)) items.push({ id: "drill-symbols", label: "Drill Symbols…", icon: "drillMap" });

    // pcbnew's point editor entries: what it can do to the corner or edge under the pointer
    const corners = isZone || item.class === "PCB_SHAPE" ? await tool.pointEditor?.probe(world) : null;
    if (corners?.add) items.push("separator", { id: "corner:add", label: "Create Corner", cmd: "board.addCorner", icon: "outline" });
    if (corners?.remove) items.push({ id: "corner:remove", label: "Remove Corner", icon: "outline" });
    if (corners?.chamfer) items.push({ id: "corner:chamfer", label: "Chamfer Corner", icon: "outline" });

    if (item.stitch?.member) {
      // PCB_VIA_STITCH's child context menu
      items.push({ id: "stitch-exclude", label: "Exclude From Stitching", icon: "trash" });
    } else if (item.stitch?.hasExclusions) {
      // VIA_STITCH_TOOL's entry in the selection menu
      items.push({ id: "stitch-clear", label: "Clear Via Stitching Exclusions", icon: "refresh" });
    }

    if (item.class === "PAD") {
      // PAD_TOOL's menu (pcbnew's pad context menu)
      items.push(
        { id: "pad-copy", label: "Copy Pad Properties to Default", icon: "copy" },
        { id: "pad-paste", label: "Paste Default Pad Properties to Selected", icon: "paste", disabled: !this.deps.pads.canPaste() || item.locked },
        { id: "pad-push", label: "Push Pad Properties to Other Pads…", icon: "sliders", disabled: item.locked },
      );
    }

    if (item.parent) {
      items.push({
        id: "select-parent",
        label: `Select Footprint ${item.parentRef || ""}`.trim(),
        icon: "footprint",
      });
    }

    if (canEdit) {
      items.push(
        "separator",
        ...commands.move,
        { id: "rot-ccw", label: `Rotate ${rotationAngle()}° CCW`, cmd: "board.rotateCcw", icon: "rotateCcw", disabled: item.locked },
        { id: "rot-cw", label: `Rotate ${rotationAngle()}° CW`, cmd: "board.rotateCw", icon: "rotateCw", disabled: item.locked },
        { id: "flip", label: "Flip to Other Side", cmd: "board.flip", icon: "flip", disabled: item.locked },
        ...commands.transform,
      );
    }
    // pcbnew's Position submenu and Create Array (one item: no Align/Distribute)
    items.push(
      "separator",
      { id: "position-menu", label: "Position", icon: "moveExact", submenu: positionMenuItems() },
      { id: "create-array", label: "Create Array…", cmd: "board.createArray", icon: "array" },
      ...groupingMenu(tool, "board"),
      ...(isTop ? blockItems([item]) : []),
      ...commands.layout,
      ...commands.shape,
    );
    if (isTop) {
      items.push({
        id: "lock",
        label: item.locked ? "Unlock" : "Lock",
        cmd: "board.lock",
        icon: item.locked ? "unlock" : "lock",
      });
    }

    if (isFootprint) {
      items.push(
        "separator",
        { id: "change-fp", label: "Change Footprint…", icon: "swap", disabled: item.locked },
        { id: "update-fp", label: "Update from Library", icon: "refresh", disabled: item.locked },
        { id: "compare-fp", label: "Compare with Library…", icon: "compare" },
        { id: "fp-models", label: "3D Models…", icon: "model" },
        { id: "open-lib-fp", label: "Open in Footprint Editor", cmd: "board.openFootprint", icon: "edit", disabled: !this.deps.libraryPage() },
        { id: "courtyard-outline", label: "Copy Courtyard to Edge.Cuts", icon: "outline" },
      );
    }

    if (commands.tracks.length) items.push("separator", ...commands.tracks);
    if (item.net) {
      const hidden = this.deps.isNetHidden(item.net);
      items.push(
        "separator",
        {
          id: "highlight-net",
          label: `Highlight Net “${item.net}”`,
          cmd: "board.highlightNet",
          icon: "net",
        },
        ...commands.chain,
        { id: hidden ? "show-net" : "hide-net", label: `${hidden ? "Show" : "Hide"} Net in Ratsnest`, icon: "net" },
      );
    } else if (view.highlightedNet) {
      items.push("separator", { id: "clear-highlight", label: "Clear Net Highlight", cmd: "fixed.esc", icon: "net" });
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
          icon: "zone",
          submenu: [
            { id: "zone-fill", label: "Fill Selected Zone", disabled: !filled },
            { id: "zone-unfill", label: "Unfill Selected Zone", disabled: !filled },
            { id: "fill-zones", label: "Fill All Zones", cmd: "board.fillZones" },
            { id: "unfill-zones", label: "Unfill All Zones", cmd: "board.unfillZones" },
            "separator",
            { id: "zone-duplicate", label: "Duplicate Zone onto Layer…" },
            { id: "zone-cutout", label: "Add a Zone Cutout", cmd: "board.cutout" },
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
                icon: "layers" as const,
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
      { id: "duplicate", label: "Duplicate", cmd: "board.duplicate", icon: "duplicate" },
      { id: "copy", label: "Copy", cmd: "board.copy", icon: "copy" },
      ...commands.copy,
      { id: "paste", label: "Paste Here", cmd: "board.paste", icon: "paste" },
      { id: "delete", label: "Delete", cmd: "board.delete", danger: true, icon: "trash", disabled: item.locked },
      ...commands.remove,
    );

    items.push(...historyItems(tool, selected));

    if (candidates.length > 1) {
      items.push("separator", {
        id: "clarify",
        label: `Select Other (${candidates.length})…`,
        icon: "clarify",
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

  private openMultiMenu(world: Point, css: Point, selected: ItemInfo[], hasMore: boolean, commands: CommandMenus) {
    const fps = selected.filter((i) => i.class === "FOOTPRINT");
    const top = selected.filter((i) => !i.parent);
    const anyLocked = top.some((i) => i.locked);
    const items: MenuItem[] = [
      ...commands.move,
      { id: "rot-ccw", label: `Rotate ${rotationAngle()}° CCW`, cmd: "board.rotateCcw", icon: "rotateCcw" },
      { id: "rot-cw", label: `Rotate ${rotationAngle()}° CW`, cmd: "board.rotateCw", icon: "rotateCw" },
      { id: "flip", label: "Flip to Other Side", cmd: "board.flip", icon: "flip" },
      ...commands.transform,
    ];
    if (top.length) {
      items.push({
        id: "lock",
        label: anyLocked ? "Unlock Selection" : "Lock Selection",
        cmd: "board.lock",
        icon: anyLocked ? "unlock" : "lock",
      });
    }
    // pcbnew's Align/Distribute submenu (ALIGN_DISTRIBUTE_TOOL::Init: more than one item selected)
    // and Position submenu
    items.push(
      "separator",
      { id: "align-menu", label: "Align/Distribute", icon: "alignLeft", submenu: alignMenuItems(selected.length) },
      { id: "position-menu", label: "Position", icon: "moveExact", submenu: positionMenuItems() },
      { id: "create-array", label: "Create Array…", cmd: "board.createArray", icon: "array" },
      ...groupingMenu(this.deps.tool, "board"),
      ...blockItems(top),
      ...commands.layout,
      ...commands.shape,
    );
    if (commands.tracks.length) items.push("separator", ...commands.tracks);
    if (selected.filter((i) => i.microvia && !i.viaStack).length > 1) items.push("separator", { id: "stack-create", label: "Create Microvia Stack", icon: "viaStack" });
    if (selected.some((i) => i.stitch?.member)) items.push("separator", { id: "stitch-exclude-multi", label: "Exclude From Stitching", icon: "trash" });
    if (selected.some((i) => !i.stitch?.member && i.stitch?.hasExclusions))
      items.push("separator", { id: "stitch-clear-multi", label: "Clear Via Stitching Exclusions", icon: "refresh" });
    const zones = selected.filter((i) => i.class === "ZONE");
    if (zones.length) {
      items.push("separator", {
        id: "zones-menu",
        label: "Zones",
        icon: "zone",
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
        icon: "paste",
        disabled: !this.deps.pads.canPaste(),
      });
    }
    if (fps.length) {
      items.push(
        "separator",
        { id: "change-fp-multi", label: `Change ${fps.length} Footprint${fps.length === 1 ? "" : "s"}…`, icon: "swap" },
        { id: "courtyard-outline-multi", label: `Copy Courtyard${fps.length === 1 ? "" : "s"} to Edge.Cuts`, icon: "outline" },
      );
    }
    items.push(
      "separator",
      constraintMenu(this.deps.constraints.state, true),
      "separator",
      { id: "duplicate", label: "Duplicate", cmd: "board.duplicate", icon: "duplicate" },
      { id: "copy", label: "Copy", cmd: "board.copy", icon: "copy" },
      ...commands.copy,
      { id: "delete", label: "Delete Selection", cmd: "board.delete", danger: true, icon: "trash" },
      ...commands.remove,
      ...historyItems(this.deps.tool, selected),
      "separator",
      { id: "clear-sel", label: "Clear Selection", cmd: "fixed.esc", icon: "close" },
    );
    if (hasMore) {
      items.push({ id: "clarify", label: "Select Other…", icon: "clarify" });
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
      { id: "paste", label: "Paste Here", cmd: "board.paste", icon: "paste" },
      "separator",
      { id: "add-fp", label: "Add Footprint…", cmd: "board.addFootprint", icon: "footprint" },
      { id: "cmd:getFootprint", label: "Get and Move Footprint…", cmd: "board.getFootprint", icon: "position" },
      { id: "tool-route", label: "Route Track", cmd: "board.route", icon: "route" },
      { id: "tool-zone", label: "Draw Filled Zone", cmd: "board.zone", icon: "zone" },
      "separator",
      { id: "fill-zones", label: "Fill All Zones", cmd: "board.fillZones", icon: "zone" },
      { id: "unfill-zones", label: "Unfill All Zones", cmd: "board.unfillZones", icon: "zone" },
    ];
    if (this.deps.view.highlightedNet) {
      items.push({ id: "clear-highlight", label: "Clear Net Highlight", cmd: "fixed.esc", icon: "net" });
    }
    items.push("separator", constraintMenu(this.deps.constraints.state, true));
    items.push("separator", { id: "fit", label: "Zoom to Fit", cmd: "view.fit", icon: "fit" });
    if (hasSelection) {
      items.push({ id: "clear-sel", label: "Clear Selection", cmd: "fixed.esc", icon: "close" });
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
    const check = (on: boolean) => (on ? { icon: "check" as const } : {});
    const netclass = !info.useCustom && !info.useConnectedWidth && info.trackWidthIndex === 0 && info.viaSizeIndex === 0;
    const items: MenuItem[] = [
      { id: "sizes:connected", label: "Use Starting Track Width", ...check(info.useConnectedWidth) },
      { id: "sizes:netclass", label: "Use Net Class Values", ...check(netclass) },
      { id: "sizes:custom", label: "Use Custom Values…", cmd: "board.customSizes", ...check(info.useCustom) },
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
    return { id: "sizes", label: "Select Track/Via Width", icon: "route", submenu: items };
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

  /** The Route tool's menu while tracks are spread. */
  private openSpread(css: Point) {
    const { route } = this.deps;
    this.menu.open({
      at: css,
      label: "Spread Tracks actions",
      header: "Spread Tracks",
      items: [
        ...(route.routing ? [{ id: "finish", label: "Finish Here", cmd: "board.finishRoute" as const, icon: "check" as const }] : []),
        { id: "more", label: "Widen the Gap", cmd: "board.spreadMore", icon: "plus" },
        { id: "less", label: "Narrow the Gap", cmd: "board.spreadLess", icon: "minus" },
        "separator",
        { id: "cancel", label: "Cancel Spreading", cmd: "fixed.esc", danger: true, icon: "close" },
      ],
      onChoose: (id) => void (id === "finish" ? route.finish() : id === "cancel" ? route.cancel() : route.stepSpread(id === "more")),
    });
  }

  openRoute(world: Point, css: Point) {
    const { route, view } = this.deps;
    if (route.state?.spread) return this.openSpread(css);
    const active = route.routing;
    const sizes = this.sizesSubmenu();
    const stacks = viaStackItems(route.info?.viaStacks) as MenuEntry[];
    const items: MenuItem[] = active
      ? [
          { id: "finish", label: "Finish Route", cmd: "board.finishRoute", icon: "check" },
          { id: "undo-seg", label: "Undo Last Segment", cmd: "board.undoSegment", icon: "undo" },
          { id: "other-end", label: "Route From Other End", cmd: "board.otherEnd", icon: "route" },
          { id: "attempt-finish", label: "Attempt Finish", cmd: "board.attemptFinish", icon: "check" },
          ...(route.state?.routeSelected ? [{ id: "skip", label: "Cancel Current Item", icon: "close" as const }] : []),
          "separator",
          { id: "via", label: "Place Through Via", cmd: "board.throughVia", icon: "via" },
          ...(stacks.length > 1
            ? [{ id: "via-stack", label: "Place Microvia Stack", icon: "viaStack" as const, submenu: stacks }]
            : stacks.length
              ? [{ id: "preset:0", label: "Place Microvia Stack", cmd: "board.viaStack" as const, icon: "viaStack" as const, disabled: stacks[0].disabled }]
              : []),
          { id: "posture", label: "Flip Track Posture", cmd: "board.posture", icon: "swap" },
          { id: "next-layer", label: "Switch Layer", cmd: "board.layerNext", icon: "layers" },
          { id: "layer-pair", label: "Set Layer Pair…", icon: "layers" },
          ...(sizes ? [sizes] : []),
          { id: "settings", label: "Router Settings…", cmd: "board.routerSettings", icon: "settings" },
          "separator",
          { id: "cancel", label: "Cancel Route", cmd: "fixed.esc", danger: true, icon: "close" },
        ]
      : [
          { id: "start", label: "Start Track Here", icon: "route" },
          { id: "next-layer", label: "Switch Active Layer", cmd: "board.layerNext", icon: "layers" },
          { id: "layer-pair", label: "Set Layer Pair…", icon: "layers" },
          ...(sizes ? [sizes] : []),
          { id: "settings", label: "Router Settings…", cmd: "board.routerSettings", icon: "settings" },
          "separator",
          { id: "select-tool", label: "Return to Select Tool", cmd: "fixed.esc", icon: "close" },
          { id: "fit", label: "Zoom to Fit", cmd: "view.fit", icon: "fit" },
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
        else if (id.startsWith("preset:")) void route.placeViaStack(Number(id.slice(7)));
        else if (id === "posture") void route.flipPosture();
        else if (id === "next-layer") void route.switchLayer(-2);
        else if (id === "layer-pair") this.deps.setLayerPair();
        else if (id === "settings") this.deps.routerSettings();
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
          { id: "finish", label: zoneTool.cutoutOf ? "Close Cutout" : "Close & Fill Zone", cmd: "board.zoneFinish", icon: "check" },
          { id: "undo-corner", label: "Delete Last Point", cmd: "board.zoneUndo", icon: "undo" },
          "separator",
          ...zoneTool.angles.menuItems(),
          "separator",
          { id: "cancel", label: zoneTool.cutoutOf ? "Cancel Cutout" : "Cancel Zone", cmd: "fixed.esc", danger: true, icon: "close" },
        ]
      : [
          { id: "fill-zones", label: "Fill All Zones", cmd: "board.fillZones", icon: "zone" },
          { id: "unfill-zones", label: "Unfill All Zones", cmd: "board.unfillZones", icon: "zone" },
          "separator",
          { id: "select-tool", label: "Return to Select Tool", cmd: "fixed.esc", icon: "close" },
          { id: "fit", label: "Zoom to Fit", cmd: "view.fit", icon: "fit" },
        ];

    this.menu.open({
      at: css,
      label: "Zone actions",
      header: zoneTool.cutoutOf ? (drawing ? "Drawing Zone Cutout" : "Zone Cutout Tool") : zoneTool.similarTo && !drawing ? "Similar Zone Tool" : drawing ? "Drawing Zone" : "Filled Zone Tool",
      items,
      onChoose: (id) => {
        if (id === "finish") void zoneTool.finish();
        else if (id === "undo-corner") void zoneTool.undoCorner();
        else if (zoneTool.angles.choose(id)) return;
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
        { id: "rot-ccw", label: `Rotate ${rotationAngle()}° CCW`, cmd: "board.rotateCcw", icon: "rotateCcw" },
        { id: "rot-cw", label: `Rotate ${rotationAngle()}° CW`, cmd: "board.rotateCw", icon: "rotateCw" },
        { id: "flip", label: p.back ? "Move to Front (F.Cu)" : "Move to Back (B.Cu)", cmd: "board.flip", icon: "flip" },
        "separator",
        { id: "cancel", label: "Cancel Placement", cmd: "fixed.esc", danger: true, icon: "close" },
      ],
      onChoose: (id) => {
        if (!placeTool.pending) return;
        if (id === "rot-ccw") placeTool.rotate(rotationAngle());
        else if (id === "rot-cw") placeTool.rotate(-rotationAngle());
        else if (id === "flip") placeTool.flip();
        else if (id === "cancel") placeTool.cancel();
      },
    });
  }

  private async runSelectAction(id: string, world: Point, css: Point, target: ItemInfo | ItemInfo[] | null) {
    const { tool, view } = this.deps;
    if (this.deps.constraints.choose(id) || runGrouping(tool, id)) return;
    switch (id) {
      case "apply-block":
        void tool.applyBlockLayout();
        return;
      case "save-block":
        this.deps.saveDesignBlock();
        return;
      case "place-block":
      case "update-block": {
        const block = tool.selectedItems.map(linkedBlock).find((b) => b);
        if (block) this.deps[id === "place-block" ? "placeDesignBlock" : "saveDesignBlock"](block);
        return;
      }
      case "props":
        // pcbnew: a pad's Properties is its Pad Properties dialog
        if (target && !Array.isArray(target) && target.class === "PAD") this.deps.pads.open(target.kiid);
        else if (target && !Array.isArray(target) && TEXT_CLASSES.has(target.class)) this.deps.openTextProperties(target.kiid);
        else if (target && !Array.isArray(target) && DIMENSION_CLASSES.has(target.class)) this.deps.openDimensionProperties(target.kiid);
        else if (target && !Array.isArray(target) && target.class === REFERENCE_IMAGE_CLASS) this.deps.openImageProperties(target.kiid);
        else if (target && !Array.isArray(target) && target.class === BARCODE_CLASS) this.deps.openBarcodeProperties(target.kiid);
        else if (target && !Array.isArray(target) && BOARD_TABLE_CLASSES.has(target.class)) this.deps.openBoardTableProperties(target.kiid);
        // A via stitch's (or one of its vias'): Via Stitching Properties
        else if (target && !Array.isArray(target) && target.stitch) this.deps.stitch.open(target.stitch.kiid);
        else if (target && !Array.isArray(target) && target.viaStack) this.deps.viaStack.open(target.viaStack.kiid);
        else if (target && !Array.isArray(target) && target.class === "ZONE") this.deps.zones.properties(target.kiid);
        else this.deps.focusProperties();
        return;
      case "drill-symbols":
        this.deps.openDrillSymbols();
        return;
      case "image-outlines":
        if (target && !Array.isArray(target)) this.deps.imageToOutlines(target.kiid);
        return;
      case "stack-create":
        if (Array.isArray(target)) this.deps.viaStack.create(target.map((i) => i.kiid));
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
        this.deps.restoreToVersion({ kiids: topsOf(tool.selectedItems) });
        return;
      case "item-history":
        this.deps.showHistory(topsOf(tool.selectedItems));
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
      case "compare-fp":
        if (target && !Array.isArray(target)) this.deps.compareFootprint(target.kiid);
        return;
      case "fp-models":
        if (target && !Array.isArray(target)) this.deps.openFootprintModels(target.kiid);
        return;
      case "open-lib-fp":
        this.deps.libraryPage()?.click();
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
        if (!(await this.deps.commands.run(id, world))) await this.deps.placement.run(id, world);
        return;
    }
  }
}
