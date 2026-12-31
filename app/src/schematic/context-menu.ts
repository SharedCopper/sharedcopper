// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The schematic's right-click menu, for what is selected (the click selects what is under it first): a corner to add or
// remove, the moves and turns, the commands the core offers for the selection (core-harness/src/sch_commands.h), what the
// Properties panel offers for it (inspector.ts), and the clipboard. Someone who only watches has what changes nothing.

import type { CoreClient } from "../client";
import { HISTORY_ITEMS } from "../collab/history-panel";
import { PopupMenu, type MenuEntry, type MenuItem } from "../collab/menu";
import type { IconName } from "../icons";
import type { CommandId } from "../keys/commands";
import type { PasteAnnotations, SchBusMember, SchCommandName, SchOfferName } from "../protocol";
import { ALIGN_COMMANDS, linkActions, selectionActions, type InspectorActions } from "./inspector";
import type { NetChainQuery } from "./net-chains-panel";
import { PASTE_CHOICES, READING_COMMANDS, type SchematicTools } from "./tools";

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
  ["toDirectiveLabel", "Net Class Directive", "classLabel"],
  ["toText", "Text", "text"],
  ["toTextBox", "Text Box", "textBox"],
];

/** What is done with a table's cells, in the menu's groups; for a single row or column its own name. */
const TABLE: [SchCommandName, string, one?: string][][] = [
  [
    ["addRowAbove", "Insert Row Above"],
    ["addRowBelow", "Insert Row Below"],
    ["addColBefore", "Insert Column Left"],
    ["addColAfter", "Insert Column Right"],
  ],
  [
    ["mergeCells", "Merge Cells"],
    ["unmergeCells", "Unmerge Cells"],
  ],
  [
    ["selectRows", "Select Rows", "Select Row"],
    ["selectColumns", "Select Columns", "Select Column"],
    ["selectTable", "Select Table"],
    ["exportTableCsv", "Download as CSV"],
  ],
  [
    ["deleteRows", "Delete Rows", "Delete Row"],
    ["deleteColumns", "Delete Columns", "Delete Column"],
  ],
];

/** What is shown on this browser's sheets besides what a print has. */
export interface SheetView {
  hiddenPins: boolean;
  hiddenFields: boolean;
  directiveLabels: boolean;
  pinAltIcons: boolean;
  simExclusions: boolean;
  ercErrors: boolean;
  ercWarnings: boolean;
  ercExclusions: boolean;
}

/** As KiCad shows a sheet at first (eeschema_settings.cpp's appearance). */
export const DEFAULT_VIEW: Readonly<SheetView> = {
  hiddenPins: false,
  hiddenFields: false,
  directiveLabels: true,
  pinAltIcons: true,
  simExclusions: true,
  ercErrors: true,
  ercWarnings: true,
  ercExclusions: false,
};

const VIEW_CHOICES: ([keyof SheetView, string] | "separator")[] = [
  ["hiddenPins", "Show Hidden Pins"],
  ["hiddenFields", "Show Hidden Fields"],
  ["directiveLabels", "Show Directive Labels"],
  ["pinAltIcons", "Show Alternate Pin Icons"],
  ["simExclusions", "Mark Symbols Excluded from Simulation"],
  "separator",
  ["ercErrors", "Show ERC Errors"],
  ["ercWarnings", "Show ERC Warnings"],
  ["ercExclusions", "Show ERC Exclusions"],
];

/** The choices as a menu, each with its id from @a id. */
export const viewItems = (shown: SheetView, id: (what: keyof SheetView) => string = (what) => what): MenuItem[] =>
  VIEW_CHOICES.map((c) => (c === "separator" ? c : { id: id(c[0]), label: c[1], checked: shown[c[0]] }));

export interface SheetMenuDeps {
  core: CoreClient;
  tools: SchematicTools;
  readOnly(): boolean;
  selection: InspectorActions;
  view: { shown: SheetView; toggle(what: keyof SheetView): void };
  /** Download the sheet shown as a file (eeschema's Save Current Sheet Copy As). */
  downloadSheet(): void;
  /** Put a picture of the sheet shown on the clipboard (eeschema's Drawing to Clipboard). */
  copyImage(): void;
  /** Net chains: light one, make one (the Net Chains panel), or change its name and classes (Schematic Setup). */
  netChains: { highlight(name: string): void; create(query: NetChainQuery): void; edit(): void };
  /** Pick a version in the History panel, and restore these items to it. */
  restoreToVersion(kiids: string[]): void;
  /** List the versions that changed these items in the History panel. */
  showHistory(kiids: string[]): void;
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
    const entry = (id: string, label: string, run: () => unknown, icon?: IconName, cmd?: CommandId): MenuEntry => {
      runs.set(id, run);
      return { id, label, cmd, icon };
    };
    const add = (id: string, label: string, cmd: CommandId | "", run: () => unknown, icon?: IconName, danger = false) =>
      items.push({ ...entry(id, label, run, icon, cmd || undefined), danger });
    const line = () => {
      if (items.length && items.at(-1) !== "separator") items.push("separator");
    };
    const a = await core.request("sharedcopper.schselect.v1.Actions", {});
    const offers = (id: SchOfferName) => a.ok && a.commands.includes(id) && (editable || READING_COMMANDS.has(id));
    const command = (id: SchCommandName, label: string, icon?: IconName, cmd?: CommandId) => entry(id, label, () => tools.command(id), icon, cmd);
    const offer = (id: SchCommandName, label: string, icon?: IconName, cmd?: CommandId) => {
      if (offers(id)) items.push(command(id, label, icon, cmd));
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
      add("move", "Move", "sch.move", () => tools.moveKey("move", tools.pointer), "move");
      add("drag", "Drag", "sch.drag", () => tools.moveKey("drag", tools.pointer), "drag");
      add("rotateCcw", "Rotate Counterclockwise", "sch.rotateCcw", () => tools.rotate(false), "rotateCcw");
      add("rotateCw", "Rotate Clockwise", "sch.rotateCw", () => tools.rotate(true), "rotateCw");
      add("mirrorH", "Mirror Horizontally", "sch.mirrorH", () => tools.mirror(false), "mirrorH");
      add("mirrorV", "Mirror Vertically", "sch.mirrorV", () => tools.mirror(true), "mirrorV");
      line();
      if (offers("break")) add("break", "Break", "", () => tools.moveKey("break", world), "breakWire");
      if (offers("slice")) add("slice", "Slice", "", () => tools.moveKey("slice", world), "sliceWire");
      if (a.unfold) {
        const bus = tools.selection[0];
        const member = (m: SchBusMember): MenuEntry =>
          "members" in m
            ? { id: `bus:${m.label}`, label: m.label, submenu: m.members.map(member) }
            : entry(`unfold:${m.net}`, m.label, () => tools.drawing.startAt("wire", world, { unfold: { bus, net: m.net } }));
        submenu("unfold", "Unfold Bus", "unfoldBus", a.unfold.map(member));
      }
      if (offers("alignLeft")) {
        const aligns: MenuItem[] = ALIGN_COMMANDS.map(([id, label]) => command(id, label, id));
        aligns.splice(3, 0, "separator");
        submenu("align", "Align", "alignLeft", [...aligns, "separator", command("alignToGrid", "Grid", "alignGrid")]);
      } else offer("alignToGrid", "Align to Grid", "alignGrid");
      if (offers("justifyLeft")) {
        const now = JUSTIFY.find(([id]) => id.toLowerCase() === `justify${a.justify}`)?.[0];
        submenu("justify", "Justify", now ?? "justifyLeft", JUSTIFY.map(([id, label]) => ({ ...command(id, label, id), checked: id === now })));
      }
      submenu("changeTo", "Change To", "changeTo", CHANGE_TO.filter(([id]) => offers(id)).map(([id, label, icon]) => command(id, label, icon)));
      offer("autoplaceFields", "Autoplace Fields", "sparkles", "sch.autoplace");
      offer("increment", "Increase Number", "plus");
      offer("decrement", "Decrease Number", "minus");
      if (offers("placeSheetPin")) add("placeSheetPin", "Place Sheet Pin", "", () => tools.drawing.startAt("sheetPin", world, { sheet: tools.selection[0] }), "sheetPin");
      offer("placeSheetPins", "Place All Missing Sheet Pins", "syncPins");
      offer("cleanupSheetPins", "Remove Unmatched Sheet Pins", "syncPins");
    }
    if (offers("selectTable")) {
      const groups = TABLE.map((group) => group.filter(([id]) => offers(id)));
      const single = (id: SchCommandName) => a.cells?.[id.endsWith("Rows") ? "rows" : "cols"] === 1;
      submenu("table", "Table", "table", groups.filter((g) => g.length).flatMap((g, i): MenuItem[] => [
        ...(i ? (["separator"] as const) : []),
        ...g.map(([id, label, one]) =>
          id === "exportTableCsv" ? entry(id, label, () => tools.downloadTable()) : { ...command(id, one && single(id) ? one : label), danger: id.startsWith("delete") },
        ),
      ]));
      if (!editable) line();
    } else line();
    if (!editable) for (const { id, label, icon, cmd, run } of linkActions(a, this.d.selection)) add(id, label, cmd ?? "", run, icon);
    if (some && editable && a.ok) {
      for (const { id, label, icon, cmd, run } of selectionActions(a, tools.selection, this.d.selection)) add(id, label, cmd ?? "", run, icon);
      offer("lock", "Lock", "lock");
      offer("unlock", "Unlock", "unlock");
    }
    line();
    if (some && tools.selection.length <= HISTORY_ITEMS) add("item-history", "Show History", "", () => this.d.showHistory([...tools.selection]), "history");
    if (some && editable && a.ok) {
      add("restore-selection", "Restore Selection to Version…", "", () => this.d.restoreToVersion([...tools.selection]), "history");
      line();
    }
    offer("selectConnection", "Select Connection", "net", "sch.selectConnection");
    if (a.netChain) {
      const { chain, take, end, net, from, to } = a.netChain, { netChains } = this.d;
      const group = (...entries: (MenuEntry | false)[]) => entries.filter((e) => !!e);
      const groups = chain
        ? [
            group(entry("chain:highlight", `Highlight “${chain}”`, () => netChains.highlight(chain))),
            group(
              editable && end && entry("chain:start", "Start at This Pin", () => tools.setNetChainEnd(0, chain)),
              editable && end && entry("chain:end", "End at This Pin", () => tools.setNetChainEnd(1, chain)),
              editable && take && entry("chain:take", "Remove from Net Chain", () => tools.leaveNetChain(chain)),
              editable && entry("chain:edit", "Edit Name and Class…", () => netChains.edit()),
            ),
          ]
        : [group(editable && entry("chain:create", "Create Net Chain…", () => netChains.create(net ? { net } : { from, to })))];
      submenu("netChain", "Net Chain", "netChain", groups.filter((g) => g.length).flatMap((g, i) => (i ? ["separator" as const, ...g] : g)));
    }
    if (!some) add("selectAll", "Select All", "sch.selectAll", () => tools.command("selectAll"), "select");
    if (!some && offers("repeat")) add("repeat", "Repeat Last Item", "sch.repeat", () => tools.repeat(), "repeat");
    line();
    if (some && editable) add("cut", "Cut", "sch.cut", () => tools.copy(true), "cut");
    if (some) add("copy", "Copy", "sch.copy", () => tools.copy(), "copy");
    if (offers("copyAsText")) add("copyAsText", "Copy as Text", "sch.copyText", () => tools.copyAsText(), "text");
    if (editable) {
      add("paste", "Paste", "sch.paste", () => tools.paste(), "paste");
      submenu("pasteSpecial", "Paste Special", "pasteSpecial", PASTE_CHOICES.map(([id, label]) => entry(`paste-${id}`, label, () => tools.paste(undefined, id as PasteAnnotations))));
    }
    if (some && editable) {
      add("duplicate", "Duplicate", "sch.duplicate", () => tools.duplicate(), "duplicate");
      add("delete", "Delete", "sch.delete", () => tools.remove(), "trash", true);
    }
    if (!some) {
      line();
      const { shown, toggle } = this.d.view;
      submenu("view", "View", "eye", viewItems(shown, (what) => {
        runs.set(`view:${what}`, () => toggle(what));
        return `view:${what}`;
      }));
      add("copyImage", "Copy as Image", "", () => this.d.copyImage(), "image");
      add("downloadSheet", "Download This Sheet", "", () => this.d.downloadSheet(), "download");
    }
    if (items.at(-1) === "separator") items.pop();
    if (items.length) this.menu.open({ at: css, label: "Edit", items, onChoose: (id) => void runs.get(id)!() });
  }
}
