// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The schematic's drawing toolbar (eeschema's right-hand toolbar, as a row over the canvas): one
// button per tool, the active one pressed, each named in a tooltip with its key. While a tool is
// active a hint line under it says what a click does and offers what the keys do (Finish, Undo
// Segment, Cancel), with the line mode as a segmented control: that is the phone's way to them.

import { Segmented } from "../collab/controls";
import { iconSvg, type IconName } from "../icons";
import type { SchDrawResult, SchDrawToolName } from "../protocol";
import { shownKey } from "../shortcut-key";
import { attachTooltip } from "../tooltip";
import { DRAW_TOOLS, type SchematicDrawing } from "./drawing";

/** (The other tools' icons have the tool's name.) */
const toolIcon = (tool: SchDrawToolName): IconName => (tool === "" ? "select" : tool === "lines" ? "line" : tool);

/** The tools and actions a group starts with: a line before each. */
const GROUPS: ReadonlySet<string> = new Set(["wire", "label", "text", "symbol", "annotate", "updatePcb", "assignFootprints", "find", "plot"]);

const HINTS: Partial<Record<SchDrawToolName, [string, string]>> = {
  wire: ["Click to start a wire", "Click to add a corner; to finish, double-click, press End, or click a pin, wire, or label"],
  bus: ["Click to start a bus", "Click to add a corner; to finish, double-click, press End, or click a bus"],
  lines: ["Click to start a line", "Click to add a corner; double-click or press End to finish"],
  busEntry: ["Click to place a bus entry (R rotates, X and Y mirror)", ""],
  noConnect: ["Click a pin to flag it as not connected (click again to remove)", ""],
  junction: ["Click where wires or pins meet to place a junction", ""],
  label: ["Click to add a label", "Click to place (R rotates)"],
  globalLabel: ["Click to add a global label", "Click to place (R rotates)"],
  hierLabel: ["Click to add a hierarchical label", "Click to place (R rotates)"],
  classLabel: ["Click to add a net class directive", "Click to place (R rotates)"],
  text: ["Click to add text", "Click to place (R rotates)"],
  symbol: ["Click to choose a symbol", "Click to place (R rotates, X and Y mirror)"],
  power: ["Click to choose a power symbol", "Click to place (R rotates, X and Y mirror)"],
  sheet: ["Click to place the first corner", "Click to place the opposite corner"],
};

const EDIT_ICONS: Record<keyof EditActions, IconName> = {
  cut: "cut",
  copy: "copy",
  paste: "paste",
  duplicate: "duplicate",
  designBlock: "designBlock",
  importGraphics: "importGraphics",
  annotate: "annotate",
  syncPins: "syncPins",
  erc: "rulesCheck",
  updatePcb: "updatePcb",
  updateSch: "updateSch",
  assignFootprints: "footprint",
  fieldsTable: "table",
  decoupling: "decoupling",
  changeSymbols: "changeSymbols",
  variants: "variants",
  setup: "sliders",
  pageSettings: "pageSettings",
  find: "search",
  netNav: "netNav",
  plot: "plot",
  netlist: "netlist",
};

export interface EditActions {
  cut(): void;
  copy(): void;
  paste(): void;
  duplicate(): void;
  designBlock(): void;
  importGraphics(): void;
  annotate(): void;
  syncPins(): void;
  erc(): void;
  updatePcb(): void;
  updateSch(): void;
  assignFootprints(): void;
  fieldsTable(): void;
  decoupling(): void;
  changeSymbols(): void;
  variants(): void;
  setup(): void;
  pageSettings(): void;
  find(): void;
  netNav(): void;
  plot(): void;
  netlist(): void;
}

/**
 * eeschema's edit actions next to the drawing tools (its top toolbar's): Cut, Copy, Paste and
 * Duplicate (with their keys), Place Design Block, Annotate Schematic and Sync Sheet Pins. The phone's way to them.
 */
export class EditBar {
  readonly el: HTMLDivElement;

  constructor(bar: HTMLElement, tipHost: HTMLElement, actions: EditActions) {
    this.el = document.createElement("div");
    this.el.className = "edit-actions";
    this.el.setAttribute("role", "group");
    this.el.setAttribute("aria-label", "Edit");
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    const items: [keyof EditActions, string, string][] = [
      ["cut", "Cut", "Ctrl+X"],
      ["copy", "Copy", "Ctrl+C"],
      ["paste", "Paste", "Ctrl+V"],
      ["duplicate", "Duplicate", "Ctrl+D"],
      ["designBlock", "Place Design Block", ""],
      ["importGraphics", "Import Graphics", "Ctrl+Shift+F"],
      ["annotate", "Annotate Schematic", ""],
      ["syncPins", "Sync Sheet Pins", ""],
      ["erc", "Electrical Rules Checker", ""],
      ["updatePcb", "Update PCB from Schematic", "F8"],
      ["updateSch", "Update Schematic from PCB", ""],
      ["assignFootprints", "Assign Footprints", ""],
      ["fieldsTable", "Symbol Fields Table", ""],
      ["decoupling", "Decoupling Links", ""],
      ["changeSymbols", "Update Symbols from Library", ""],
      ["variants", "Design Variants", ""],
      ["setup", "Schematic Setup", ""],
      ["pageSettings", "Page Settings", ""],
      ["find", "Find and Replace", "Ctrl+F"],
      ["netNav", "Net Navigator", ""],
      ["plot", "Plot", ""],
      ["netlist", "Export Netlist", ""],
    ];
    for (const [id, label, key] of items) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "icon-btn draw-btn";
      b.dataset.action = id;
      b.classList.toggle("group-start", GROUPS.has(id));
      b.setAttribute("aria-label", label);
      if (key) b.setAttribute("aria-keyshortcuts", key.replace("Ctrl", mac ? "Meta" : "Control"));
      b.innerHTML = iconSvg(EDIT_ICONS[id]);
      // A paste from here starts where the pointer last was on the canvas and follows it from there
      b.addEventListener("click", () => actions[id]());
      attachTooltip(b, key ? `${label} (${shownKey(key)})` : label, tipHost);
      this.el.append(b);
    }
    bar.append(this.el);
  }
}

export class DrawingBar {
  private readonly buttons = new Map<SchDrawToolName, HTMLButtonElement>();
  private readonly hintText: HTMLSpanElement;
  private readonly actions: HTMLDivElement;
  private readonly finish: HTMLButtonElement;
  private readonly undoSegment: HTMLButtonElement;
  private readonly cancel: HTMLButtonElement;
  private readonly lineMode: Segmented<"free" | "90" | "45">;

  constructor(
    private readonly drawing: SchematicDrawing,
    bar: HTMLElement,
    private readonly hint: HTMLElement,
    tipHost: HTMLElement,
  ) {
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "Draw");
    for (const t of DRAW_TOOLS) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "icon-btn draw-btn";
      b.dataset.tool = t.tool;
      b.classList.toggle("group-start", GROUPS.has(t.tool));
      b.setAttribute("aria-label", t.label);
      if (t.key) b.setAttribute("aria-keyshortcuts", t.key.replace("Esc", "Escape").replace("Ctrl", "Control"));
      b.setAttribute("aria-pressed", String(t.tool === ""));
      b.innerHTML = iconSvg(toolIcon(t.tool));
      b.addEventListener("click", () => void this.drawing.setTool(t.tool));
      attachTooltip(b, t.key ? `${t.label} (${shownKey(t.key)})` : t.label, tipHost);
      this.buttons.set(t.tool, b);
      bar.append(b);
    }
    // Roving focus along the toolbar (arrow keys), one tab stop
    bar.addEventListener("keydown", (e) => {
      const list = [...this.buttons.values()];
      const i = list.indexOf(document.activeElement as HTMLButtonElement);
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (i < 0 || !step) return;
      e.preventDefault();
      const next = list[(i + step + list.length) % list.length];
      for (const b of list) b.tabIndex = -1;
      next.tabIndex = 0;
      next.focus();
    });

    this.hintText = document.createElement("span");
    this.hintText.className = "draw-hint-text";
    this.actions = document.createElement("div");
    this.actions.className = "draw-hint-actions";
    const action = (label: string, run: () => void) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.addEventListener("click", run);
      return b;
    };
    this.finish = action("Finish", () => void this.drawing.key(new KeyboardEvent("keydown", { key: "End" })));
    this.undoSegment = action("Undo Segment", () => void this.drawing.key(new KeyboardEvent("keydown", { key: "Backspace" })));
    this.cancel = action("Cancel", () => void this.drawing.cancel());
    this.lineMode = new Segmented<"free" | "90" | "45">(
      "Line mode",
      [
        ["free", "Free"],
        ["90", "90°"],
        ["45", "45°"],
      ],
      "90",
      (m) => void this.drawing.setLineMode(m),
    );
    this.lineMode.el.classList.add("compact");
    this.actions.append(this.lineMode.el, this.undoSegment, this.finish, this.cancel);
    this.hint.append(this.hintText, this.actions);
    this.hint.hidden = true;
    this.sync(drawing.state);
  }

  /** The drawing tools' state changed. */
  sync(s: SchDrawResult) {
    for (const [tool, b] of this.buttons) {
      b.setAttribute("aria-pressed", String(tool === s.tool));
      b.tabIndex = tool === s.tool ? 0 : -1;
    }
    this.lineMode.set(s.lineMode);
    const lines = s.tool === "wire" || s.tool === "bus" || s.tool === "lines";
    this.hint.hidden = !s.tool;
    const [idle, busy] = HINTS[s.tool] ?? ["", ""];
    const name = DRAW_TOOLS.find((t) => t.tool === s.tool)?.label ?? "";
    this.hintText.textContent = s.tool ? `${name}: ${(s.drawing || s.placing) && busy ? busy : idle}` : "";
    this.lineMode.el.hidden = !lines;
    this.finish.hidden = !s.drawing;
    this.undoSegment.hidden = !s.drawing;
    this.cancel.textContent = s.drawing || s.placing ? "Cancel" : "Done";
  }
}
