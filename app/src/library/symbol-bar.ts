// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The symbol editor's tools as a toolbar over the canvas (KiCad's right-hand toolbar, in its order), and, while one is
// in use, a hint over the canvas's bottom edge: what a click does now, the arc's mode, and the tool's keys as buttons
// (the phone's way to them).

import { ARC_HINTS, ARC_MODES } from "../collab/arc-modes";
import { PopupMenu } from "../collab/menu";
import { h } from "../pages/ui";
import type { PcbArcMode } from "../protocol";
import type { SymbolTool, SymbolTools } from "./symbol-tools";
import { ToolBar, type BarTool } from "./tool-bar";

/** What a click does with the tool: before anything is drawn, and once something is. */
type Hints = [idle: string, busy: string];

const IMPORT: BarTool<SymbolTool | "importGraphics"> = {
  tool: "importGraphics",
  label: "Import Graphics…",
  key: "Ctrl+Shift+F",
  icon: "importGraphics",
};

export const SYMBOL_TOOLS: (BarTool<SymbolTool> & { hints: Hints })[] = [
  { tool: "", label: "Select", key: "Esc", icon: "select", hints: ["", ""] },
  { tool: "pin", label: "Draw Pins", key: "P", icon: "pin", hints: ["Click where a new pin goes", "Click to place the pin (R rotates, X and Y mirror)"] },
  { tool: "text", label: "Draw Text", icon: "text", hints: ["Click to add text", "Click to place the text (R rotates)"] },
  { tool: "textBox", label: "Draw Text Boxes", icon: "textBox", hints: ["Click a corner", "Click the opposite corner, then enter the text"] },
  { tool: "rectangle", label: "Draw Rectangles", icon: "rectangle", hints: ["Click a corner", "Click the opposite corner"] },
  { tool: "circle", label: "Draw Circles", icon: "circle", hints: ["Click the center", "Click a point on the circle"] },
  { tool: "ellipse", label: "Draw Ellipses", icon: "ellipse", hints: ["Click a corner of the bounding box", "Click the opposite corner"] },
  { tool: "arc", label: "Draw Arcs", icon: "arc", hints: ["", ""] },
  { tool: "ellipseArc", label: "Draw Elliptical Arcs", icon: "ellipseArc", hints: ["Click a corner of the bounding box", "Click the opposite corner, then set the start and end angles"] },
  { tool: "bezier", label: "Draw Bézier Curves", icon: "bezier", hints: ["Click the start", "Click the first control point, the end, and then the second control point"] },
  { tool: "lines", label: "Draw Lines", icon: "line", hints: ["Click the start", "Click the next point; double-click or press End to finish"] },
  { tool: "polygon", label: "Draw Polygons", icon: "polygon", hints: ["Click the first corner", "Click the next corner; double-click or press End to close the outline"] },
  { tool: "anchor", label: "Move Symbol Anchor", icon: "anchor", hints: ["Click the new anchor, the point that places the symbol on a schematic", ""] },
];

/** The bar's groups, by the tool each starts with. */
const GROUPS: SymbolTool[] = ["", "pin", "text", "rectangle", "anchor"];
const grouped = () => {
  const at = GROUPS.map((g) => SYMBOL_TOOLS.findIndex((t) => t.tool === g));
  return at.map((from, i): BarTool<SymbolTool | "importGraphics">[] => {
    const tools = SYMBOL_TOOLS.slice(from, at[i + 1]);
    return GROUPS[i] === "rectangle" ? [...tools, IMPORT] : tools;
  });
};

/** Drawn point by point, until the user says it ends. */
const POINTS = new Set<SymbolTool>(["lines", "polygon"]);

/** Drawn in steps, of which KiCad takes back the last one. */
const STEPS = new Set<SymbolTool>(["arc", "ellipseArc", "bezier"]);

export class SymbolBar {
  private readonly bar: ToolBar<SymbolTool | "importGraphics">;
  private readonly text = h("span", { className: "draw-hint-text" });
  private readonly arcMode: HTMLButtonElement;
  private readonly direction: HTMLButtonElement;
  private readonly back: HTMLButtonElement;
  private readonly finish: HTMLButtonElement;
  private readonly cancel: HTMLButtonElement;
  private readonly menu = new PopupMenu(document.body);

  constructor(
    private readonly tools: SymbolTools,
    bar: HTMLElement,
    private readonly hint: HTMLElement,
    tipHost: HTMLElement,
    importGraphics: () => void,
  ) {
    this.bar = new ToolBar(bar, grouped(), tipHost, (tool) => (tool === "importGraphics" ? importGraphics() : void tools.setTool(tool)));

    const action = (text: string, run: () => void) => h("button", { type: "button", text, onclick: run });
    this.arcMode = action("", () => this.openArcModes());
    this.arcMode.setAttribute("aria-haspopup", "menu");
    this.direction = action("Switch Direction", () => void tools.drawKey("posture"));
    this.back = action("Delete Last Point", () => void tools.drawKey("back"));
    this.finish = action("Finish", () => void tools.drawKey("finish"));
    this.cancel = action("Cancel", () => void tools.escape());
    hint.setAttribute("aria-live", "polite");
    hint.append(this.text, h("div", { className: "draw-hint-actions" }, this.arcMode, this.direction, this.back, this.finish, this.cancel));
    this.sync();
  }

  /** The tool in use, or what it is drawing, changed. */
  sync() {
    const { tool, busy, arcMode } = this.tools;
    this.bar.sync(tool);
    this.hint.hidden = !tool;
    if (!tool) {
      if (this.menu.isOpen) this.menu.cancel();
      return;
    }
    const { label, hints } = SYMBOL_TOOLS.find((t) => t.tool === tool)!;
    const arc = tool === "arc";
    this.text.textContent = `${label}: ${arc ? ARC_HINTS[arcMode] : busy && hints[1] ? hints[1] : hints[0]}`;
    this.arcMode.hidden = !arc;
    this.arcMode.textContent = `Mode: ${ARC_MODES.find((m) => m.mode === arcMode)?.label ?? ""}`;
    this.direction.hidden = !(arc && busy);
    this.back.hidden = !(STEPS.has(tool) && busy);
    this.finish.hidden = !(POINTS.has(tool) && busy);
    this.cancel.textContent = busy ? "Cancel" : "Done";
  }

  private openArcModes() {
    const r = this.arcMode.getBoundingClientRect();
    this.menu.open({
      at: { x: r.left, y: r.top },
      above: true,
      label: "Arc mode",
      returnFocus: this.arcMode,
      items: ARC_MODES.map((m) => ({ id: m.mode, label: m.label + (m.mode === this.tools.arcMode ? " ✓" : ""), accel: "" })),
      onChoose: (id) => void this.tools.setArcMode(id as PcbArcMode),
    });
  }
}
