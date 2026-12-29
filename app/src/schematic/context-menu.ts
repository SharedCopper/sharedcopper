// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The schematic's right-click menu, for what is selected (the click selects what is under it first): a corner to add or
// remove, the moves and turns, what the Properties panel offers for the selection (inspector.ts), and the clipboard.

import type { CoreClient } from "../client";
import { PopupMenu, type MenuItem } from "../collab/menu";
import type { IconName } from "../icons";
import { shownKey } from "../shortcut-key";
import { selectionActions, type InspectorActions } from "./inspector";
import type { SchematicTools } from "./tools";

type Point = { x: number; y: number };

export interface SheetMenuDeps {
  core: CoreClient;
  tools: SchematicTools;
  readOnly(): boolean;
  selection: InspectorActions;
}

export class SheetContextMenu {
  readonly menu: PopupMenu;

  constructor(
    host: HTMLElement,
    private readonly d: SheetMenuDeps,
  ) {
    this.menu = new PopupMenu(host);
  }

  /** At @a world, which is at @a css on the canvas. */
  async open(world: Point, css: Point) {
    const { core, tools } = this.d;
    const editable = !this.d.readOnly();
    const some = tools.selection.length > 0;
    const items: MenuItem[] = [];
    const runs = new Map<string, () => unknown>();
    const add = (id: string, label: string, key: string, run: () => unknown, icon?: IconName, danger = false) => {
      runs.set(id, run);
      items.push({ id, label, key: key && shownKey(key), accel: "", icon, danger });
    };
    const line = () => {
      if (items.length && items.at(-1) !== "separator") items.push("separator");
    };
    if (editable) {
      const corners = await tools.cornersAt(world);
      if (corners.add) add("addCorner", "Create Corner", "", () => tools.corner("add", world), "plus");
      if (corners.remove) add("removeCorner", "Remove Corner", "", () => tools.corner("remove", world), "minus");
      line();
    }
    if (some && editable) {
      add("move", "Move", "M", () => tools.moveKey(false, tools.pointer), "move");
      add("drag", "Drag", "G", () => tools.moveKey(true, tools.pointer));
      add("rotateCcw", "Rotate Counterclockwise", "R", () => tools.rotate(false), "rotateCcw");
      add("rotateCw", "Rotate Clockwise", "Shift+R", () => tools.rotate(true));
      add("mirrorH", "Mirror Horizontally", "X", () => tools.mirror(false));
      add("mirrorV", "Mirror Vertically", "Y", () => tools.mirror(true));
      line();
      const a = await core.request("sharedcopper.schselect.v1.Actions", {});
      if (a.ok) for (const { id, label, key, run } of selectionActions(a, tools.selection, this.d.selection)) add(id, label, key ?? "", run);
      line();
    }
    if (some && editable) add("cut", "Cut", "Ctrl+X", () => tools.copy(true), "cut");
    if (some) add("copy", "Copy", "Ctrl+C", () => tools.copy(), "copy");
    if (editable) add("paste", "Paste", "Ctrl+V", () => tools.paste(), "paste");
    if (some && editable) {
      add("duplicate", "Duplicate", "Ctrl+D", () => tools.duplicate(), "duplicate");
      add("delete", "Delete", "Delete", () => tools.remove(), "trash", true);
    }
    if (items.length) this.menu.open({ at: css, label: "Edit", items, onChoose: (id) => void runs.get(id)!() });
  }
}
