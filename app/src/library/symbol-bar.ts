// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The symbol editor's tools as a toolbar over the canvas (KiCad's right-hand toolbar, in its order), and, while one is
// in use, a hint over the canvas's bottom edge: what a click does now, the arc's mode, and the tool's keys as buttons
// (the phone's way to them).

import { ARC_HINTS, ARC_MODES } from "../collab/arc-modes";
import { PopupMenu } from "../collab/menu";
import { h } from "../pages/ui";
import type { PcbArcMode } from "../protocol";
import { attachTooltip } from "../schematic/drawing-bar";
import type { SymbolTool, SymbolTools } from "./symbol-tools";

/** What a click does with the tool: before anything is drawn, and once something is. */
type Hints = [idle: string, busy: string];

export const SYMBOL_TOOLS: { tool: SymbolTool; label: string; key?: string; icon: string; hints: Hints }[] = [
  { tool: "", label: "Select", key: "Esc", icon: `<path d="M3.5 2.5 12.5 8l-4 1.2L6.8 13z"/>`, hints: ["", ""] },
  { tool: "pin", label: "Draw Pins", key: "P", icon: `<path d="M14 8H5.5"/><circle cx="3.5" cy="8" r="2"/><path d="M10 5.5v-3M8.5 4h3"/>`, hints: ["Click where a new pin goes", "Click to place the pin (R rotates, X and Y mirror)"] },
  { tool: "text", label: "Draw Text", icon: `<path d="M3.5 4V3h9v1M8 3v10M6 13h4"/>`, hints: ["Click to add text", "Click to place the text (R rotates)"] },
  { tool: "textBox", label: "Draw Text Boxes", icon: `<rect x="1.5" y="2.5" width="13" height="11"/><path d="M5 6V5.5h6V6M8 5.5v5M7 10.5h2"/>`, hints: ["Click a corner", "Click the opposite corner, then enter the text"] },
  { tool: "rectangle", label: "Draw Rectangles", icon: `<rect x="2" y="3.5" width="12" height="9"/>`, hints: ["Click a corner", "Click the opposite corner"] },
  { tool: "circle", label: "Draw Circles", icon: `<circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r=".6" fill="currentColor"/>`, hints: ["Click the center", "Click a point on the circle"] },
  { tool: "ellipse", label: "Draw Ellipses", icon: `<ellipse cx="8" cy="8" rx="6.5" ry="4"/>`, hints: ["Click a corner of the bounding box", "Click the opposite corner"] },
  { tool: "arc", label: "Draw Arcs", icon: `<path d="M2.5 12.5a10 10 0 0 1 10-10"/><circle cx="2.5" cy="12.5" r="1.2"/><circle cx="12.5" cy="2.5" r="1.2"/>`, hints: ["", ""] },
  { tool: "ellipseArc", label: "Draw Elliptical Arcs", icon: `<path d="M1.5 9.5C2 4.5 14 3 14.5 7.5"/><circle cx="1.8" cy="10" r="1.2"/><circle cx="14.2" cy="8.5" r="1.2"/>`, hints: ["Click a corner of the bounding box", "Click the opposite corner, then set the start and end angles"] },
  { tool: "bezier", label: "Draw Bézier Curves", icon: `<path d="M2 12.5C4 2 12 14 14 3.5"/><circle cx="2" cy="12.5" r="1"/><circle cx="14" cy="3.5" r="1"/>`, hints: ["Click the start", "Click the first control point, the end, and then the second control point"] },
  { tool: "lines", label: "Draw Lines", icon: `<path d="M2 12.5 6 5l4 5 4-7"/>`, hints: ["Click the start", "Click the next point; double-click or press End to finish"] },
  { tool: "polygon", label: "Draw Polygons", icon: `<path d="M8 2 14 6.5 11.5 13.5h-7L2 6.5z"/>`, hints: ["Click the first corner", "Click the next corner; double-click or press End to close the outline"] },
  { tool: "anchor", label: "Move Symbol Anchor", icon: `<path d="M8 1.5v13M1.5 8h13"/><circle cx="8" cy="8" r="3"/>`, hints: ["Click the new anchor, the point that places the symbol on a schematic", ""] },
];

/** Drawn point by point, until the user says it ends. */
const POINTS = new Set<SymbolTool>(["lines", "polygon"]);

/** Drawn in steps, of which KiCad takes back the last one. */
const STEPS = new Set<SymbolTool>(["arc", "ellipseArc", "bezier"]);

export class SymbolBar {
  private readonly buttons = new Map<SymbolTool, HTMLButtonElement>();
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
  ) {
    for (const t of SYMBOL_TOOLS) {
      const b = h("button", { type: "button", className: "icon-btn draw-btn", "aria-label": t.label, "data-tool": t.tool, onclick: () => void tools.setTool(t.tool) });
      if (t.key) b.setAttribute("aria-keyshortcuts", t.key.replace("Esc", "Escape"));
      b.innerHTML = `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">${t.icon}</svg>`;
      attachTooltip(b, t.key ? `${t.label} (${t.key})` : t.label, tipHost);
      this.buttons.set(t.tool, b);
      bar.append(b);
    }
    // One tab stop; the arrows go along the toolbar
    bar.addEventListener("keydown", (e) => {
      const list = [...this.buttons.values()];
      const i = list.indexOf(document.activeElement as HTMLButtonElement);
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (i < 0 || !step) return;
      e.preventDefault();
      const next = list[(i + step + list.length) % list.length];
      for (const b of list) b.tabIndex = b === next ? 0 : -1;
      next.focus();
    });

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
    for (const [t, b] of this.buttons) {
      b.setAttribute("aria-pressed", String(t === tool));
      b.tabIndex = t === tool ? 0 : -1;
    }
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
