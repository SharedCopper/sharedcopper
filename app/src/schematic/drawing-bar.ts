// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The schematic's drawing toolbar (eeschema's right-hand toolbar, as a row over the canvas): one
// button per tool, the active one pressed, each named in a tooltip with its key. While a tool is
// active a hint line under it says what a click does and offers what the keys do (Finish, Undo
// Segment, Cancel), with the line mode as a segmented control: that is the phone's way to them.

import { Segmented } from "../collab/controls";
import type { SchDrawResult, SchDrawToolName } from "../protocol";
import { DRAW_TOOLS, type SchematicDrawing } from "./drawing";

const ICONS: Record<string, string> = {
  "": `<path d="M3.5 2.5 12.5 8l-4 1.2L6.8 13z"/>`,
  wire: `<path d="M2 12h5V4h7" stroke="#008400"/><circle cx="2" cy="12" r="1.2" fill="currentColor"/>`,
  bus: `<path d="M2 12h5V4h7" stroke="#0000c2" stroke-width="2.6"/>`,
  busEntry: `<path d="M3 3v10" stroke="#0000c2" stroke-width="2.4"/><path d="M3.5 9.5 7 6h6" stroke="#008400"/>`,
  noConnect: `<path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke="#0000c2"/>`,
  junction: `<path d="M2 8h12M8 8v6" stroke="#008400"/><circle cx="8" cy="8" r="2.2" fill="#008400" stroke="none"/>`,
  label: `<path d="M2 12h12"/><text x="3" y="10" font-size="7" fill="currentColor" stroke="none" font-family="sans-serif">A</text>`,
  classLabel: `<path d="M8 13V6"/><circle cx="8" cy="4.5" r="2"/><path d="M5 13h6"/>`,
  globalLabel: `<path d="M2 5h8.5L14 8l-3.5 3H2z"/>`,
  hierLabel: `<path d="M2 8l3.5-3H14v6H5.5z"/>`,
  text: `<path d="M3.5 4V3h9v1M8 3v10M6 13h4"/>`,
  lines: `<path d="M2 12 14 4" stroke-dasharray="2.2 1.8"/>`,
  symbol: `<path d="M4 3.5v9l8-4.5z"/><path d="M1.5 8H4M12 8h2.5"/>`,
  power: `<path d="M8 14V6M4.5 6h7"/><path d="M8 2.5 5.5 6M8 2.5 10.5 6"/>`,
  sheet: `<rect x="2.5" y="3" width="11" height="10" rx="0.5"/><path d="M2.5 6.5h2M2.5 9.5h2"/>`,
};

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

let tipIds = 0;

/**
 * A tooltip of our own (no native title tooltips): opens shortly after the pointer comes over the
 * button or on keyboard focus, closes on leave, blur or Escape. On touch the button's action runs
 * and the hint line names the tool instead.
 */
export function attachTooltip(button: HTMLElement, text: string, host: HTMLElement) {
  const tip = document.createElement("div");
  tip.className = "tooltip";
  tip.id = `tip-${++tipIds}`;
  tip.setAttribute("role", "tooltip");
  tip.textContent = text;
  tip.hidden = true;
  host.append(tip);
  button.setAttribute("aria-describedby", tip.id);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const show = () => {
    tip.hidden = false;
    const b = button.getBoundingClientRect();
    const h = host.getBoundingClientRect();
    const w = tip.offsetWidth;
    const left = Math.max(4, Math.min(h.width - w - 4, b.left - h.left + b.width / 2 - w / 2));
    tip.style.left = `${left}px`;
    tip.style.top = `${b.bottom - h.top + 6}px`;
  };
  const hide = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    tip.hidden = true;
  };
  button.addEventListener("pointerenter", (e) => {
    if (e.pointerType !== "mouse") return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(show, 150);
  });
  button.addEventListener("pointerleave", hide);
  button.addEventListener("focus", () => {
    if (button.matches(":focus-visible")) show();
  });
  button.addEventListener("blur", hide);
  button.addEventListener("pointerdown", hide);
  button.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !tip.hidden) {
      e.stopPropagation();
      hide();
    }
  });
  return tip;
}

const EDIT_ICONS: Record<string, string> = {
  cut: `<circle cx="4.5" cy="12" r="2"/><circle cx="11.5" cy="12" r="2"/><path d="M6 10.6 11.5 2.5M10 10.6 4.5 2.5"/>`,
  copy: `<rect x="5.5" y="5.5" width="8" height="8" rx="1"/><path d="M10.5 3.5v-1h-8v8h1"/>`,
  paste: `<rect x="3" y="3.5" width="10" height="11" rx="1"/><path d="M6 3.5V2h4v1.5"/><path d="M5.5 8h5M5.5 11h5"/>`,
  duplicate: `<rect x="2.5" y="2.5" width="7" height="7" rx="1"/><rect x="6.5" y="6.5" width="7" height="7" rx="1"/>`,
  annotate: `<path d="M2.5 4.5h4M2.5 8h4M2.5 11.5h4"/><text x="8" y="12" font-size="8" fill="currentColor" stroke="none" font-family="sans-serif">R1</text>`,
  syncPins: `<rect x="5.5" y="2.5" width="8" height="11" rx="0.5"/><path d="M1.5 6h4M1.5 10h4"/><path d="M3 4.5 1.5 6 3 7.5"/>`,
  erc: `<path d="M8 2 14.5 13.5h-13z"/><path d="M8 6.5v3.5M8 11.6v.4"/>`,
  // eeschema's update_pcb_from_sch and update_sch_from_pcb: a board and an arrow between the two
  updatePcb: `<rect x="7.5" y="5.5" width="7" height="8" rx="0.5"/><path d="M9.5 8h3M9.5 11h3"/><path d="M1.5 4.5h5M5 3l1.5 1.5L5 6"/>`,
  updateSch: `<rect x="1.5" y="5.5" width="7" height="8" rx="0.5"/><path d="M3.5 8h3M3.5 11h3"/><path d="M14.5 4.5h-5M11 3 9.5 4.5 11 6"/>`,
  // eeschema's icon_cvpcb: a footprint (body and pads)
  assignFootprints: `<rect x="4.5" y="3.5" width="7" height="9" rx="0.5"/><path d="M2 5.5h2.5M2 8h2.5M2 10.5h2.5M11.5 5.5H14M11.5 8H14M11.5 10.5H14"/>`,
  // eeschema's spreadsheet icon (Symbol Fields Table): a grid with a header row
  fieldsTable: `<rect x="1.5" y="2.5" width="13" height="11" rx="0.5"/><path d="M1.5 5.5h13M1.5 8.5h13M1.5 11h13M5.5 2.5v11M10 2.5v11"/>`,
  // A capacitor, and a dashed link from it to an IC's pin
  decoupling: `<path d="M1.5 4.5h2M3.5 2v5M5 2v5M5 4.5h1"/><path d="M6.5 6.5 9.5 9.5" stroke-dasharray="1.6 1.4"/><rect x="9.5" y="9.5" width="5" height="5" rx="0.5"/>`,
  // A symbol and a circular arrow (eeschema's update_sch_from_lib-style icon)
  changeSymbols: `<path d="M2.5 3.5v6l5-3z"/><path d="M13.5 9.5a4 4 0 0 1-6.6 3"/><path d="M13.5 13V9.5H10"/>`,
  // Two stacked boards with a branch: design variants
  variants: `<rect x="1.5" y="2.5" width="8" height="6" rx="0.5"/><rect x="6.5" y="7.5" width="8" height="6" rx="0.5"/>`,
  // Schematic Setup: a sheet and a gear (eeschema's options icon)
  setup: `<circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6l1.4 1.4M11 11l1.4 1.4M3.6 12.4 5 11M11 5l1.4-1.4"/>`,
  // Find and Replace: a magnifier
  find: `<circle cx="6.5" cy="6.5" r="4"/><path d="M9.5 9.5l5 5"/>`,
  // Net Navigator: a net branching to three pins
  netNav: `<path d="M2 8h5M7 3v10M7 3h4M7 8h4M7 13h4"/><circle cx="12.5" cy="3" r="1.2"/><circle cx="12.5" cy="8" r="1.2"/><circle cx="12.5" cy="13" r="1.2"/>`,
  // Plot: a printer
  plot: `<path d="M4.5 6V2h7v4"/><rect x="2" y="6" width="12" height="5" rx="1"/><path d="M4.5 9.5h7V14h-7z"/>`,
  // Export Netlist: a sheet with a net leaving it
  netlist: `<path d="M3 1.5h6l3 3v6"/><path d="M9 1.5v3h3"/><path d="M3 1.5v13h5"/><path d="M8 12h6M11.5 9.5 14 12l-2.5 2.5"/>`,
};

export interface EditActions {
  cut(): void;
  copy(): void;
  paste(): void;
  duplicate(): void;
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
  find(): void;
  netNav(): void;
  plot(): void;
  netlist(): void;
}

/**
 * eeschema's edit actions next to the drawing tools (its top toolbar's): Cut, Copy, Paste and
 * Duplicate (with their keys), Annotate Schematic and Sync Sheet Pins. The phone's way to them.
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
      b.setAttribute("aria-label", label);
      if (key) b.setAttribute("aria-keyshortcuts", key.replace("Ctrl", mac ? "Meta" : "Control"));
      b.innerHTML = `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">${EDIT_ICONS[id]}</svg>`;
      // A paste from here starts where the pointer last was on the canvas and follows it from there
      b.addEventListener("click", () => actions[id]());
      const shown = mac ? key.replace("Ctrl+", "Cmd+") : key;
      attachTooltip(b, shown ? `${label} (${shown})` : label, tipHost);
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
      b.setAttribute("aria-label", t.label);
      if (t.key) b.setAttribute("aria-keyshortcuts", t.key.replace("Esc", "Escape").replace("Ctrl", "Control"));
      b.setAttribute("aria-pressed", String(t.tool === ""));
      b.innerHTML = `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">${ICONS[t.tool]}</svg>`;
      b.addEventListener("click", () => void this.drawing.setTool(t.tool));
      // Ctrl is Cmd on a Mac (the page reads either)
      const key = /Mac|iPhone|iPad/.test(navigator.platform) ? t.key.replace("Ctrl+", "Cmd+") : t.key;
      attachTooltip(b, key ? `${t.label} (${key})` : t.label, tipHost);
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
