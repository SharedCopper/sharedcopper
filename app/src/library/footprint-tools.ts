// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The footprint editor's tools on the canvas: the board's (collab/), at work on the one footprint of the core's footprint
// board, whose items can be picked, moved, and edited by themselves there. One tool is in use at a time; "" is the
// selection tool.

import type { CoreClient } from "../client";
import { PcbDrawingTool, PCB_PAD_TOOLS } from "../collab/drawing";
import { DrawingHint } from "../collab/drawing-bar";
import { MeasureTool } from "../collab/measure";
import { PopupMenu, type MenuItem } from "../collab/menu";
import { PadActions, PadDialog } from "../collab/pad-dialog";
import { PointEditor } from "../collab/point-edit";
import type { PresenceState } from "../collab/protocol";
import type { CollabSession, ToolSession } from "../collab/session";
import { paintSelectionBox, platformName, SelectMoveTool, setMoveGrid } from "../collab/tools";
import { h } from "../pages/ui";
import type { EditResult, ItemInfo, PasteMode, PcbPadToolName } from "../protocol";
import { shownKey } from "../shortcut-key";
import type { BoardView } from "../view";
import { RenumberPads } from "./renumber-pads";
import { ToolBar, type BarTool } from "./tool-bar";

const MM = 1e6;
const MIL = 25_400;

/** KiCad's grids for boards and footprints, in nm. */
export const GRIDS: { label: string; nm: number }[] = [
  ...[5, 2.5, 1, 0.5, 0.25, 0.2, 0.1, 0.05, 0.025, 0.01].map((mm) => ({ label: `${mm} mm`, nm: Math.round(mm * MM) })),
  ...[100, 50, 25, 20, 10, 5, 2.5, 2, 1].map((mil) => ({ label: `${mil} mil`, nm: Math.round(mil * MIL) })),
];

export type FootprintTool = "" | PcbPadToolName | "renumber" | "measure";

const TOOLS: BarTool<FootprintTool>[][] = [
  [{ tool: "", label: "Select", key: "Esc", icon: `<path d="M3.5 2.5 12.5 8l-4 1.2L6.8 13z"/>` }],
  PCB_PAD_TOOLS.map(({ tool, label, icon }) => ({ tool, label, icon })),
  [{ tool: "measure", label: "Measure Tool", key: "Ctrl+Shift+M", icon: `<path d="M1.5 11 11 1.5l3.5 3.5L5 14.5z"/><path d="m4 8.5 1.5 1.5M6.5 6l2 2M9 3.5l1.5 1.5"/>` }],
];

const isPad = (tool: FootprintTool) => PCB_PAD_TOOLS.some((t) => t.tool === tool);

/** What KiCad's clipboard has when items of a footprint, or of a board, were copied: this footprint takes them. A whole
 *  footprint goes in the library. */
const ITEMS = /^\s*\((kicad_pcb\b|footprint\s+"clipboard:)/;

export interface FootprintToolsDeps {
  client: CoreClient;
  view: BoardView;
  /** null: a library to look at. */
  session: CollabSession | null;
  stage: HTMLElement;
  /** Under the canvas: the canvas's element, the toolbar's, and the hint's. */
  canvas: HTMLElement;
  bar: HTMLElement;
  hint: HTMLElement;
  painters: ((ctx: CanvasRenderingContext2D) => void)[];
  /** A footprint is shown, and it can be edited. */
  editable(): boolean;
  presence(state: PresenceState, often?: boolean): void;
  redraw(): void;
  status(text: string): void;
  onSelection(items: ItemInfo[]): void;
  onGrid(label: string): void;
  onTool(tool: FootprintTool): void;
  /** The selection's properties, for the keyboard. */
  focusProperties(): void;
  padTable(): void;
}

export class FootprintTools {
  tool: FootprintTool = "";
  grid = 0;
  readonly select: SelectMoveTool;
  readonly drawing: PcbDrawingTool;
  readonly measure: MeasureTool;
  readonly renumber: RenumberPads;
  readonly padDialog: PadDialog;
  readonly pads: PadActions;
  private readonly points: PointEditor;
  private readonly bar: ToolBar<FootprintTool>;
  private readonly menu: PopupMenu;
  private readonly hintText = h("span", { className: "draw-hint-text" });
  private readonly cancelRenumber = h("button", { type: "button", text: "Cancel", onclick: () => this.renumber.cancel() });
  /** The pointer is over the canvas. */
  private over = false;

  constructor(private readonly d: FootprintToolsDeps) {
    const { client, view, session, status, stage } = d;
    const refused = { ok: false as const, error: "This library is read-only." };
    const presence: ToolSession["presence"] = (s) => d.presence(s);
    // (What can't be edited can still be picked and measured)
    const edits: ToolSession = {
      edit: async (fn) => (d.editable() ? session!.edit(fn) : ({ ...refused, ops: [] } as EditResult as Awaited<ReturnType<typeof fn>>)),
      beginDrag: async (fn) => (d.editable() ? session!.beginDrag(fn) : refused),
      endDrag: (...a) => session!.endDrag(...a),
      presence,
    };
    this.select = new SelectMoveTool(client, view, edits, d.canvas, {
      onSelection: (_kiids, _info, items) => d.onSelection(items),
      onDescribe: status,
      onMessage: status,
      onBox: d.redraw,
      onProperties: () => void this.properties(),
      onHover: (w) => d.presence({ cursor: { x: Math.round(w.x), y: Math.round(w.y) } }, true),
      onContextMenu: (world, css) => void this.openMenu(world, css).catch((e) => status(String(e))),
    });
    this.menu = new PopupMenu(d.canvas);
    this.points = new PointEditor(client, edits);
    // (The drawing tool's own calls go through whether or not they are edits: it isn't in use where nothing can be edited)
    this.drawing = new PcbDrawingTool(client, { ...edits, beginDrag: (fn) => session!.beginDrag(fn) }, d.canvas, {
      onState: (s) => {
        hint.sync(s);
        // Esc with nothing in progress ends KiCad's tool: back to selecting
        if (!s.tool && isPad(this.tool)) this.use("");
      },
      onMessage: status,
      onSelection: () => void this.select.refresh(),
    });
    const hint = new DrawingHint(this.drawing, stage, () => view.layers);
    this.measure = new MeasureTool(client, { onEnd: () => this.tool === "measure" && this.use(""), onMessage: status });
    this.renumber = new RenumberPads({
      client,
      view,
      session: edits,
      status,
      onChange: () => this.syncHint(),
      onEnd: () => {
        d.redraw();
        if (this.tool === "renumber") this.use("");
      },
    });
    const pads = { client, session: edits, status, footprintEditor: true };
    this.padDialog = new PadDialog(pads);
    this.pads = new PadActions(pads);
    this.bar = new ToolBar(d.bar, TOOLS, stage, (t) => void this.setTool(t));
    d.hint.setAttribute("aria-live", "polite");
    d.hint.append(this.hintText, h("div", { className: "draw-hint-actions" }, this.cancelRenumber, h("button", { type: "button", text: "Done", onclick: () => void this.done() })));
    d.painters.push(
      (ctx) => this.select.box && paintSelectionBox(ctx, view, this.select.box, stage.dataset.theme === "light"),
      (ctx) => this.renumber.paint(ctx),
    );
    d.canvas.addEventListener("pointerenter", () => (this.over = true));
    d.canvas.addEventListener("pointerleave", () => (this.over = false));
    view.tool = this.select;
  }

  /** Before the first footprint is shown. */
  async init(grid: number) {
    await this.d.client.request("sharedcopper.select.v1.Configure", { platform: platformName() });
    await this.setGrid(grid);
  }

  // ---- The tool in use

  /** Start @a tool, or with "" go back to selecting. The one in use ends as in KiCad: a renumbering under way is done. */
  async setTool(tool: FootprintTool) {
    if (tool === this.tool && tool !== "renumber") return;
    if (tool && tool !== "measure" && !this.d.editable()) return;
    if (tool === "renumber") {
      await this.end();
      if (!(await this.renumber.ask()) || !this.d.editable()) return;
      this.use("renumber");
      return this.renumber.start();
    }
    await this.end();
    this.use(tool);
    if (tool === "measure") await this.measure.start();
    else if (tool) await this.drawing.setTool(tool);
  }

  private async end() {
    const was = this.tool;
    if (this.select.keyboardDragging) await this.select.cancel();
    if (!was) return;
    if (was === "measure") await this.measure.stop();
    else if (was === "renumber") await this.renumber.finish();
    else await this.drawing.stop();
    this.use("");
  }

  private use(tool: FootprintTool) {
    this.tool = tool;
    this.d.view.tool = tool === "" ? this.select : tool === "measure" ? this.measure : tool === "renumber" ? this.renumber : this.drawing;
    this.sync();
  }

  /** The hint's Done. */
  private async done() {
    if (this.tool === "renumber") await this.renumber.finish();
    else await this.setTool("");
  }

  private sync() {
    const editable = this.d.editable();
    this.bar.sync(this.tool, (t) => t === "" || t === "measure" || editable);
    this.d.onTool(this.tool);
    this.syncHint();
  }

  private syncHint() {
    const { hint } = this.d;
    const renumber = this.tool === "renumber";
    hint.hidden = !(renumber || this.tool === "measure");
    this.cancelRenumber.hidden = !renumber;
    this.hintText.textContent = renumber
      ? `Renumber Pads: Click pads or drag over them. Next: ${this.renumber.next}. Click a numbered pad again to free its number.`
      : "Measure Tool: Click or drag. Hold Shift for 45° steps. Esc clears the ruler.";
    this.d.redraw();
  }

  /** Another footprint is shown, or it changed, or whether it can be edited did. */
  async refresh() {
    const editable = this.d.editable();
    this.select.pointEditor = editable ? this.points : null;
    if (!editable && this.tool && this.tool !== "measure") {
      if (this.tool === "renumber") this.renumber.cancel();
      else await this.setTool("");
    }
    this.sync();
    await this.select.refresh();
  }

  /** Another footprint is on the canvas: what was under way on the one before is over. */
  shown() {
    this.renumber.cancel();
    if (isPad(this.tool)) void this.setTool("");
  }

  async setGrid(nm: number) {
    this.grid = nm;
    setMoveGrid(nm);
    await this.d.client.request("sharedcopper.viewer.v1.SetGrid", { size: [nm, nm], origin: [0, 0], snap: true, visible: true });
    this.d.onGrid(GRIDS.find((g) => g.nm === nm)?.label ?? "");
  }

  private async nextGrid(by: 1 | -1) {
    const i = GRIDS.findIndex((g) => g.nm === this.grid);
    const next = GRIDS[(i + by + GRIDS.length) % GRIDS.length];
    await this.setGrid(next.nm);
  }

  // ---- What is selected

  /** E, a double click: a pad's dialog, or else the panel. */
  async properties() {
    const { selectedItems: items } = this.select;
    if (items.length === 1 && items[0].class === "PAD" && this.d.editable()) await this.padDialog.open(items[0].kiid);
    else if (items.length) this.d.focusProperties();
  }

  /** The selected pads. */
  private get padIds() {
    return this.select.selectedItems.filter((i) => i.class === "PAD").map((i) => i.kiid);
  }

  /** What can be done with the selected pads, besides what every item takes. */
  actions(): [label: string, run: () => unknown][] {
    const ids = this.padIds;
    if (!ids.length || !this.d.editable()) return [];
    const one = this.select.selection.length === 1;
    const paste: [string, () => unknown][] = this.pads.buffer ? [["Paste Default Pad Properties to Selected", () => this.pads.paste(ids)]] : [];
    if (!one) return paste;
    return [
      ["Pad Properties…", () => this.padDialog.open(ids[0])],
      // (The panel's Paste comes with something to paste)
      ["Copy Pad Properties to Default", () => this.pads.copy(ids[0]).then(() => this.select.refresh())],
      ...paste,
      ["Push Pad Properties to Other Pads…", () => this.pads.openPush(ids[0])],
    ];
  }

  /** Paste @a text (the browser's paste event's) where the pointer is. False: it's a whole footprint, or nothing. */
  async paste(text: string): Promise<boolean> {
    if (!ITEMS.test(text)) return false;
    await this.setTool("");
    await this.select.paste(this.place(), text);
    return true;
  }

  private async duplicate(mode: PasteMode) {
    await this.select.duplicateSelection(mode);
  }

  /** The pointer, or with it elsewhere the canvas's middle. */
  private place() {
    const { width, height } = this.d.canvas.getBoundingClientRect();
    return this.over ? this.select.pointer : (this.d.view.worldAt(width / 2, height / 2) ?? this.select.pointer);
  }

  // ---- Keyboard (KiCad's keys)

  /** A key while no dialog or entry has the keyboard; true if taken. */
  key(e: KeyboardEvent): boolean {
    const mod = e.ctrlKey || e.metaKey;
    const plain = !mod && !e.altKey;
    const k = e.key.toLowerCase();
    if (this.menu.isOpen || this.select.menu.isOpen || this.drawing.menu.isOpen) return false;
    if (mod && e.shiftKey && !e.altKey && k === "m") {
      void this.setTool("measure");
      return true;
    }
    if (plain && k === "n") {
      void this.nextGrid(e.shiftKey ? -1 : 1);
      return true;
    }
    if (this.tool) {
      const it = this.tool === "measure" ? this.measure : this.tool === "renumber" ? this.renumber : this.drawing;
      // (The selection's keys do nothing meanwhile)
      return it.key(e) || k === "delete" || k === "backspace";
    }

    const { select } = this;
    if (e.key === "Escape") {
      void select.cancel();
      return true;
    }
    const undoes = mod && (k === "z" || k === "y");
    const editable = this.d.editable();
    const some = select.selection.length > 0 || this.over;
    if (plain && k === "r") {
      if (editable && some) void select.rotateSelection(e.shiftKey ? -90 : 90);
      return true;
    }
    if (plain && k === "f" && !e.shiftKey) {
      if (editable && some) void select.flipSelection();
      return true;
    }
    // (No undo of a move under way: Esc)
    if (select.keyboardDragging) return undoes;
    if (mod && !e.altKey) {
      if (k === "c" && !e.shiftKey) {
        // (With nothing to copy on the canvas, the footprint itself)
        if (!some) return false;
        void select.copySelection();
        return true;
      }
      if (!editable || !some) return false;
      if (k === "x" && !e.shiftKey) void select.cutSelection();
      else if (k === "d") void this.duplicate(e.shiftKey ? "increment" : "duplicate");
      else return false;
      return true;
    }
    if (!plain || e.shiftKey) return false;
    if (k === "e") {
      void this.propertiesHere();
      return true;
    }
    if (!editable || !some) return false;
    if (k === "m") void select.moveFromKeyboard();
    else if (k === "delete" || k === "backspace") void select.deleteAtPointer();
    else return false;
    return true;
  }

  /** E: the selected item's properties, or those of the item under the pointer. */
  private async propertiesHere() {
    if (!this.select.selection.length && this.over) await this.pickAt(this.select.pointer);
    await this.select.settledSelection();
    await this.properties();
  }

  // ---- KiCad's context menu

  /** Select what is at @a at, unless it is selected already. False: nothing is there. */
  private async pickAt(at: { x: number; y: number }) {
    const { items } = await this.d.client.request("sharedcopper.select.v1.Candidates", { x: at.x, y: at.y });
    if (items.length && !items.some((c) => this.select.selection.includes(c.uuid))) await this.select.select([items[0].uuid]);
    await this.select.settledSelection();
    return items.length;
  }

  private async openMenu(world: { x: number; y: number }, css: { x: number; y: number }) {
    const { select } = this;
    select.menu.cancel();
    const there = await this.pickAt(world);
    if (!there && select.selection.length) await select.select([]);
    const editable = this.d.editable();
    const some = select.selection.length > 0;
    const items: MenuItem[] = [];
    const runs = new Map<string, () => unknown>();
    const add = (label: string, key: string, run: () => unknown, o: { danger?: boolean; submenu?: MenuItem[] } = {}) => {
      runs.set(label, run);
      items.push({ id: label, label, key: key && shownKey(key), accel: "", ...o });
    };
    const line = () => {
      if (items.length && items.at(-1) !== "separator") items.push("separator");
    };
    if (there > 1) {
      add("Select Other…", "", () => select.openClarificationAt(world, css));
      line();
    }
    if (some && editable) {
      add("Move", "M", () => select.moveFromKeyboard());
      add("Rotate Counterclockwise", "R", () => select.rotateSelection(90));
      add("Rotate Clockwise", "Shift+R", () => select.rotateSelection(-90));
      add("Change Side / Flip", "F", () => select.flipSelection());
      line();
      for (const [label, run] of this.actions()) add(label, label === "Pad Properties…" ? "E" : "", run);
      line();
      add("Cut", "Ctrl+X", () => select.cutSelection());
    }
    if (some) add("Copy", "Ctrl+C", () => select.copySelection());
    if (editable) {
      add("Paste", "Ctrl+V", () => this.pasteFromMenu(world));
      if (some) {
        add("Duplicate", "Ctrl+D", () => this.duplicate("duplicate"));
        if (this.padIds.length) add("Duplicate and Increment", "Ctrl+Shift+D", () => this.duplicate("increment"));
        add("Delete", "Delete", () => select.deleteSelection(), { danger: true });
      }
      if (!some) {
        line();
        for (const t of PCB_PAD_TOOLS.slice(0, 1)) add(t.label, "", () => this.setTool(t.tool));
        add("Pad Table…", "", () => this.d.padTable());
        add("Renumber Pads…", "", () => this.setTool("renumber"));
      }
    }
    if (items.length) this.menu.open({ at: css, label: "Edit", items, onChoose: (id) => void runs.get(id)?.() });
  }

  private async pasteFromMenu(at: { x: number; y: number }) {
    const r = await this.select.paste(at);
    if (!r) this.d.status("Nothing to paste");
  }
}
