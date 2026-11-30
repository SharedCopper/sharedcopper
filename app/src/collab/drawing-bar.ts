// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The board's drawing tools in the page: the toolbar's Draw menu (pcbnew's drawing toolbar, with each
// tool's key) and, while a tool runs, a hint card over the canvas: what a click does now, the active
// layer and the line width (pcbnew's layer selection and Ctrl++ / Ctrl+-), the arc mode, and the
// tool's keys as buttons (Delete Last Point, Close Outline, Finish, Cancel). The phone's way to them.

import type { LayerInfo, PcbArcMode, PcbDrawResult, PcbDrawToolName } from "../protocol";
import { drawableLayers, PCB_ARC_MODES, PCB_DRAW_TOOLS, type PcbDrawingTool } from "./drawing";
import { PopupMenu, type MenuItem } from "./menu";

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);

/** A tool's key as this platform shows it. */
export function shownKey(key: string) {
  return IS_MAC ? key.replace("Ctrl+", "Cmd+") : key;
}

const ARC_HINTS: Record<PcbArcMode, string> = {
  center: "Click the center, then the start, then the end",
  startEndMid: "Click the start, then the end, then a point on the arc",
  startEndCenter: "Click the start, then the end, then the center",
  tangent: "Click an endpoint of a line or arc to continue from, then click the arc's end",
  startDirEnd: "Click the start, then a point in the arc's starting direction, then the end",
};

const HINTS: Record<Exclude<PcbDrawToolName, "" | "arc">, [string, string]> = {
  line: ["Click the start", "Click to place the next point; Esc stops the chain (drawn segments stay)"],
  rectangle: ["Click a corner", "Click the opposite corner"],
  circle: ["Click the center", "Click a point on the circle"],
  ellipse: ["Click a corner of the bounding box", "Click the opposite corner"],
  ellipseArc: ["Click a corner of the bounding box", "Click the opposite corner, then set the start and end angles"],
  bezier: ["Click the start", "Click the first control point, the end, and then the second control point"],
  polygon: ["Click the first corner", "Click the next corner; double-click or click the first corner to close"],
};

export function toolMenuItems(active: PcbDrawToolName): MenuItem[] {
  return PCB_DRAW_TOOLS.map((t) => ({
    id: t.tool,
    label: t.label + (t.tool === active ? " ✓" : ""),
    key: t.key ? shownKey(t.key) : undefined,
    accel: "",
    icon: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">${t.icon}</svg>`,
  }));
}

export class DrawingHint {
  readonly el: HTMLDivElement;
  private readonly text: HTMLSpanElement;
  private readonly layerBtn: HTMLButtonElement;
  private readonly widthText: HTMLSpanElement;
  private readonly narrower: HTMLButtonElement;
  private readonly wider: HTMLButtonElement;
  private readonly arcModeBtn: HTMLButtonElement;
  private readonly undoPoint: HTMLButtonElement;
  private readonly close: HTMLButtonElement;
  private readonly finish: HTMLButtonElement;
  private readonly cancel: HTMLButtonElement;
  private readonly menu: PopupMenu;
  private layers: LayerInfo[] = [];

  constructor(
    private readonly drawing: PcbDrawingTool,
    host: HTMLElement,
    private readonly layerList: () => LayerInfo[],
  ) {
    this.el = document.createElement("div");
    this.el.className = "sch-draw-hint board-draw-hint";
    this.el.setAttribute("aria-live", "polite");
    this.el.hidden = true;
    this.text = document.createElement("span");
    this.text.className = "draw-hint-text";
    const actions = document.createElement("div");
    actions.className = "draw-hint-actions";
    const button = (label: string, run: () => void, aria?: string) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      if (aria) b.setAttribute("aria-label", aria);
      b.addEventListener("click", run);
      return b;
    };
    this.menu = new PopupMenu(document.body);
    this.layerBtn = button("", () => this.openLayers());
    this.layerBtn.setAttribute("aria-haspopup", "menu");
    this.narrower = button("−", () => void drawing.action("decWidth"), "Decrease Line Width");
    this.widthText = document.createElement("span");
    this.widthText.className = "draw-hint-width";
    this.wider = button("+", () => void drawing.action("incWidth"), "Increase Line Width");
    const width = document.createElement("span");
    width.className = "draw-hint-group";
    width.setAttribute("role", "group");
    width.setAttribute("aria-label", "Line width");
    width.append(this.narrower, this.widthText, this.wider);
    this.arcModeBtn = button("", () => this.openArcModes());
    this.arcModeBtn.setAttribute("aria-haspopup", "menu");
    this.undoPoint = button("Delete Last Point", () => void drawing.action("deleteLastPoint"));
    this.close = button("Close Outline", () => void drawing.action("closeOutline"));
    this.finish = button("Finish", () => void drawing.action("finish"));
    this.cancel = button("Cancel", () => void drawing.action("cancel"));
    actions.append(this.layerBtn, width, this.arcModeBtn, this.undoPoint, this.close, this.finish, this.cancel);
    this.el.append(this.text, actions);
    host.append(this.el);
  }

  /** The drawing tool's state changed. */
  sync(s: PcbDrawResult) {
    this.el.hidden = !s.tool;
    if (!s.tool) {
      if (this.menu.isOpen) this.menu.cancel();
      return;
    }
    const busy = !!s.inProgress;
    const label = PCB_DRAW_TOOLS.find((t) => t.tool === s.tool)?.label ?? "";
    const hint =
      s.tool === "arc" ? `${ARC_HINTS[s.arcMode ?? "center"]}${busy ? "; / switches direction" : ""}` : HINTS[s.tool][busy ? 1 : 0];
    this.text.textContent = `${label}: ${hint}`;
    this.layerBtn.textContent = `Layer: ${s.layerName ?? ""}`;
    this.widthText.textContent = s.width !== undefined ? formatMm(s.width) : "";
    this.arcModeBtn.hidden = s.tool !== "arc";
    this.arcModeBtn.textContent = `Mode: ${PCB_ARC_MODES.find((m) => m.mode === s.arcMode)?.label ?? ""}`;
    this.undoPoint.hidden = !busy;
    this.close.hidden = !(busy && s.tool === "polygon");
    this.finish.hidden = !(busy && (s.tool === "arc" || s.tool === "ellipseArc" || s.tool === "bezier"));
    this.cancel.textContent = busy ? "Cancel" : "Done";
  }

  private openLayers() {
    this.layers = drawableLayers(this.layerList());
    const r = this.layerBtn.getBoundingClientRect();
    const current = this.drawing.state.layer;
    this.menu.open({
      at: { x: r.left, y: r.top },
      label: "Layer",
      returnFocus: this.layerBtn,
      items: this.layers.map((l) => ({ id: String(l.id), label: l.name + (l.id === current ? " ✓" : ""), accel: "" })),
      onChoose: (id) => void this.drawing.setLayer(Number(id)),
    });
  }

  private openArcModes() {
    const r = this.arcModeBtn.getBoundingClientRect();
    const current = this.drawing.state.arcMode;
    this.menu.open({
      at: { x: r.left, y: r.top },
      label: "Arc mode",
      returnFocus: this.arcModeBtn,
      items: PCB_ARC_MODES.map((m) => ({ id: m.mode, label: m.label + (m.mode === current ? " ✓" : ""), accel: "" })),
      onChoose: (id) => void this.drawing.action("arcMode", id as PcbArcMode),
    });
  }
}

/** A length in nm as mm, without trailing zeros. */
function formatMm(nm: number) {
  return `${(nm / 1e6).toFixed(4).replace(/\.?0+$/, "")} mm`;
}
