// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The schematic's right-click menu, for what is selected (the click selects what is under it first): a corner to add or
// remove, the moves and turns, the commands the core offers for the selection (core-harness/src/sch_commands.h), what the
// Properties panel offers for it (inspector.ts), and the clipboard. Someone who only watches has what changes nothing.

import type { CoreClient } from "../client";
import { PopupMenu, type MenuEntry, type MenuItem } from "../collab/menu";
import type { IconName } from "../icons";
import { shownKey } from "../shortcut-key";
import type { PasteAnnotations, SchCommandName } from "../protocol";
import { ALIGN_COMMANDS, selectionActions, type InspectorActions } from "./inspector";
import { PASTE_CHOICES, READING_COMMANDS, REPEAT_KEY, type SchematicTools } from "./tools";

type Point = { x: number; y: number };

const JUSTIFY: [SchCommandName & IconName, string][] = [
  ["justifyLeft", "Left"],
  ["justifyCenter", "Center"],
  ["justifyRight", "Right"],
];

/** eeschema's Change To menu. */
const CHANGE_TO: [SchCommandName, string, IconName][] = [
  ["toLabel", "Label", "label"],
  ["toGlobalLabel", "Global Label", "globalLabel"],
  ["toHierLabel", "Hierarchical Label", "hierLabel"],
  ["toDirectiveLabel", "Directive Label", "classLabel"],
  ["toText", "Text", "text"],
  ["toTextBox", "Text Box", "textBox"],
];

/** What is done with a table's cells, in the menu's groups. */
const TABLE: [SchCommandName, string][][] = [
  [
    ["addRowAbove", "Insert Row Above"],
    ["addRowBelow", "Insert Row Below"],
    ["addColBefore", "Insert Column Before"],
    ["addColAfter", "Insert Column After"],
  ],
  [
    ["mergeCells", "Merge Cells"],
    ["unmergeCells", "Unmerge Cells"],
  ],
  [
    ["selectRows", "Select Rows"],
    ["selectColumns", "Select Columns"],
    ["selectTable", "Select Table"],
  ],
  [["exportTableCsv", "Download as CSV"]],
  [
    ["deleteRows", "Delete Rows"],
    ["deleteColumns", "Delete Columns"],
  ],
];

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
    const entry = (id: string, label: string, run: () => unknown, icon?: IconName, key = ""): MenuEntry => {
      runs.set(id, run);
      return { id, label, key: key && shownKey(key), accel: "", icon };
    };
    const add = (id: string, label: string, key: string, run: () => unknown, icon?: IconName, danger = false) =>
      items.push({ ...entry(id, label, run, icon, key), danger });
    const line = () => {
      if (items.length && items.at(-1) !== "separator") items.push("separator");
    };
    const a = await core.request("sharedcopper.schselect.v1.Actions", {});
    const offers = (id: SchCommandName | "break" | "slice") => a.ok && a.commands.includes(id) && (editable || READING_COMMANDS.has(id));
    const command = (id: SchCommandName, label: string, icon?: IconName, key = "") => entry(id, label, () => tools.command(id), icon, key);
    const offer = (id: SchCommandName, label: string, icon?: IconName, key = "") => {
      if (offers(id)) items.push(command(id, label, icon, key));
    };
    const submenu = (id: string, label: string, icon: IconName, entries: MenuItem[]) => {
      if (entries.length) items.push({ id, label, icon, submenu: entries });
    };
    if (editable) {
      const corners = await tools.cornersAt(world);
      if (corners.add) add("addCorner", "Create Corner", "", () => tools.corner("add", world), "plus");
      if (corners.remove) add("removeCorner", "Remove Corner", "", () => tools.corner("remove", world), "minus");
      line();
    }
    if (some && editable) {
      add("move", "Move", "M", () => tools.moveKey("move", tools.pointer), "move");
      add("drag", "Drag", "G", () => tools.moveKey("drag", tools.pointer), "drag");
      if (offers("break")) add("break", "Break Wire", "", () => tools.moveKey("break", world), "breakWire");
      if (offers("slice")) add("slice", "Slice Wire", "", () => tools.moveKey("slice", world), "sliceWire");
      add("rotateCcw", "Rotate Counterclockwise", "R", () => tools.rotate(false), "rotateCcw");
      add("rotateCw", "Rotate Clockwise", "Shift+R", () => tools.rotate(true), "rotateCw");
      add("mirrorH", "Mirror Horizontally", "X", () => tools.mirror(false), "mirrorH");
      add("mirrorV", "Mirror Vertically", "Y", () => tools.mirror(true), "mirrorV");
      line();
      if (offers("alignLeft")) {
        const aligns: MenuItem[] = ALIGN_COMMANDS.map(([id, label]) => command(id, label, id));
        aligns.splice(3, 0, "separator");
        submenu("align", "Align", "alignLeft", [...aligns, "separator", command("alignToGrid", "Align to Grid", "alignGrid")]);
      } else offer("alignToGrid", "Align to Grid", "alignGrid");
      if (offers("justifyLeft")) {
        const now = JUSTIFY.find(([id]) => id.toLowerCase() === `justify${a.justify}`)?.[0];
        submenu("justify", "Justify", now ?? "justifyLeft", JUSTIFY.map(([id, label]) => ({ ...command(id, label, id), checked: id === now })));
      }
      submenu("changeTo", "Change To", "swap", CHANGE_TO.filter(([id]) => offers(id)).map(([id, label, icon]) => command(id, label, icon)));
      offer("autoplaceFields", "Autoplace Fields", "sparkles", "O");
      offer("increment", "Increase Number", "plus");
      offer("decrement", "Decrease Number", "minus");
      offer("placeSheetPins", "Place Missing Sheet Pins", "syncPins");
      offer("cleanupSheetPins", "Remove Unmatched Sheet Pins", "syncPins");
    }
    if (offers("selectTable")) {
      const groups = TABLE.map((group) => group.filter(([id]) => offers(id)));
      submenu("table", "Table", "table", groups.filter((g) => g.length).flatMap((g, i): MenuItem[] => [
        ...(i ? (["separator"] as const) : []),
        ...g.map(([id, label]) =>
          id === "exportTableCsv" ? entry(id, label, () => tools.downloadTable(), "download") : { ...command(id, label), danger: id.startsWith("delete") },
        ),
      ]));
    }
    line();
    if (some && editable && a.ok) {
      for (const { id, label, key, run } of selectionActions(a, tools.selection, this.d.selection)) add(id, label, key ?? "", run);
      offer("lock", "Lock", "lock");
      offer("unlock", "Unlock", "unlock");
      line();
    }
    offer("selectConnection", "Select Connection", "net", "Ctrl+4");
    if (!some) add("selectAll", "Select All", "Ctrl+A", () => tools.command("selectAll"), "select");
    if (!some && offers("repeat")) add("repeat", "Repeat Last Item", REPEAT_KEY, () => tools.repeat(), "repeat");
    line();
    if (some && editable) add("cut", "Cut", "Ctrl+X", () => tools.copy(true), "cut");
    if (some) add("copy", "Copy", "Ctrl+C", () => tools.copy(), "copy");
    if (offers("copyAsText")) add("copyAsText", "Copy as Text", "Ctrl+Shift+C", () => tools.copyAsText(), "text");
    if (editable) {
      add("paste", "Paste", "Ctrl+V", () => tools.paste(), "paste");
      submenu("pasteSpecial", "Paste Special", "paste", PASTE_CHOICES.map(([id, label]) => entry(`paste-${id}`, label, () => tools.paste(undefined, id as PasteAnnotations))));
    }
    if (some && editable) {
      add("duplicate", "Duplicate", "Ctrl+D", () => tools.duplicate(), "duplicate");
      add("delete", "Delete", "Delete", () => tools.remove(), "trash", true);
    }
    if (items.at(-1) === "separator") items.pop();
    if (items.length) this.menu.open({ at: css, label: "Edit", items, onChoose: (id) => void runs.get(id)!() });
  }
}
