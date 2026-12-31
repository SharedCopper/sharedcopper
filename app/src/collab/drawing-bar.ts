// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The board's drawing tools in the page: the toolbar's Draw menu (pcbnew's drawing toolbar, with each
// tool's key, then the length tuning tools and Place Vias) and, while a tool runs, a hint card over the canvas: what a
// click does now, the active layer and the line width (pcbnew's layer selection and Ctrl++ / Ctrl+-),
// the arc mode, and the tool's keys as buttons (Delete Last Point, Close Outline, Finish, Cancel). The
// phone's way to them. A tuning tool's card shows the net, its length against the target and whether
// it is tuned (pcbnew's tuning status), with the spacing and amplitude steps and the settings.

import { type IconName } from "../icons";
import { commandIn } from "../keys/keys";
import type { LayerInfo, PcbArcMode, PcbDrawResult, PcbDrawToolName, PcbTuningState } from "../protocol";
import {
  drawableLayers,
  isDimensionTool,
  isPadTool,
  isShapeEditTool,
  isTuneTool,
  LINE_ANGLE_TOOLS,
  PCB_ANCHOR_TOOL,
  PCB_DIMENSION_TOOLS,
  PCB_DRAW_TOOLS,
  PCB_PAD_TOOLS,
  PCB_POINT_TOOL,
  PCB_SUB_GRID_TOOL,
  PCB_SHAPE_EDIT_TOOLS,
  PCB_TUNE_TOOLS,
  PCB_VIA_STACK_TOOL,
  PCB_VIA_STITCH_TOOL,
  PCB_VIA_TOOL,
  type PcbDrawingTool,
} from "./drawing";
import { ARC_MODES } from "./arc-modes";
import { PCB_BARCODE_TOOL } from "./barcode-dialog";
import { PopupMenu, type MenuItem } from "./menu";
import { stepHint, type Hints } from "./shape-hints";
import { tapText } from "../fingers";

/** (The pad already follows the pointer.) */
const PAD_HINT: Hints = ["Click to place the pad[ ({fp.rotateCcw} rotates, {fp.flip} flips)]", "Click to place the pad[ ({fp.rotateCcw} rotates, {fp.flip} flips)]"];

const HINTS: Record<Exclude<PcbDrawToolName, "" | "arc" | "ellipseArc" | "bezier">, Hints> = {
  line: ["Click the start", "Click to place the next point; Esc stops the chain (drawn segments stay)"],
  rectangle: ["Click a corner", "Click the opposite corner"],
  circle: ["Click the center", "Click a point on the circle"],
  ellipse: ["Click a corner of the bounding box", "Click the opposite corner"],
  polygon: ["Click the first corner", "Click the next corner; double-click or click the first corner to close"],
  text: ["Click where the text goes (opens Text Properties)", "Click to place the text"],
  textBox: ["Click a corner", "Click the opposite corner (opens Text Box Properties)"],
  table: ["Click a corner", "Move to size the table, then click (opens Table Properties)"],
  image: ["Click to choose an image file", "Click to place the image"],
  importGraphics: ["Click to place the imported graphics", "Click to place the imported graphics"],
  alignedDimension: ["Click the first point to measure", "Click the second point, then click to place the dimension line"],
  orthogonalDimension: ["Click the first point to measure", "Click the second point, then click to place the dimension line"],
  centerDimension: ["Click the center", "Click to set the size of the center mark"],
  radialDimension: ["Click the center of the arc or circle", "Click a point on the arc or circle"],
  leader: ["Click where the arrow points", "Click to place the text (opens Dimension Properties)"],
  tuneSingle: ["Click a track where the pattern starts", "Click where the pattern ends"],
  tuneDiffPair: ["Click a track of a differential pair where the pattern starts", "Click where the pattern ends"],
  tuneSkew: ["Click the track of a differential pair to lengthen, where the pattern starts", "Click where the pattern ends"],
  pad: PAD_HINT,
  padTht: PAD_HINT,
  padSmd: PAD_HINT,
  padNpth: PAD_HINT,
  padPaste: PAD_HINT,
  point: ["Click to place a point that other items snap to", "Click to place a point that other items snap to"],
  subGrid: ["Click the center of the sub-grid", "Click a corner; the pointer's direction turns the grid"],
  anchor: ["Click where the footprint's anchor goes, the point that places it on a board", ""],
  trim: ["Click the part of a shape to remove, up to where other shapes cross it", ""],
  extend: ["Click near the end of a line or an arc to extend it to the next shape", ""],
  via: ["Click to place a via; it takes the net of any track, pad, or zone it lands on", "Choose the via's net"],
  viaStack: ["Click to place the stack; it takes the net of any track, pad, or zone it lands on", "Click to place the next via"],
  viaStitch: [
    "Click the first corner of the stitching area",
    "Click the next corner; double-click or click the first corner to close (opens Via Stitching Properties)",
  ],
};

/** The tools that draw lines (points to take back; a width to change but for the text box). */
const LINE_TOOLS = new Set<PcbDrawToolName>(["line", "arc", "rectangle", "circle", "ellipse", "ellipseArc", "bezier", "polygon", "textBox"]);

/** The Draw menu: the drawing tools, then the length tuning tools and Place Vias. */
export function toolMenuItems(active: PcbDrawToolName): MenuItem[] {
  const item = (t: { tool: string; label: string; icon: IconName }): MenuItem => ({
    id: t.tool,
    label: t.label,
    checked: t.tool === active,
    cmd: commandIn("board", t.tool),
    icon: t.icon,
  });
  return [
    ...PCB_DRAW_TOOLS.map(item),
    item(PCB_BARCODE_TOOL),
    // pcbnew's Import Graphics… (its dialog first: ui.ts opens it)
    item({ tool: "importGraphics", label: "Import Graphics…", icon: "importGraphics" }),
    "separator",
    ...PCB_SHAPE_EDIT_TOOLS.map(item),
    "separator",
    ...PCB_DIMENSION_TOOLS.map(item),
    "separator",
    ...PCB_TUNE_TOOLS.map(item),
    "separator",
    item(PCB_VIA_TOOL),
    item(PCB_VIA_STACK_TOOL),
    item(PCB_VIA_STITCH_TOOL),
    "separator",
    item(PCB_POINT_TOOL),
    item(PCB_SUB_GRID_TOOL),
  ];
}

const STATUS: Record<NonNullable<PcbTuningState["status"]>, string> = { short: "too short", long: "too long", tuned: "tuned" };

/** The tuning status as pcbnew's status item reads: the net, the length (or skew), the target, too short / too long / tuned. */
export function tuningStatus(t: PcbTuningState | undefined) {
  if (!t?.net) return "";
  if (!t.placing) return t.net;
  const fmt = (v: number) => (t.timeDomain ? `${+v.toFixed(2)} ps` : formatMm(v));
  const value = t.mode === "skew" ? t.skew : t.length;
  const parts = [t.net];
  if (value !== undefined) parts.push(`${t.mode === "skew" ? "skew " : ""}${fmt(value)}`);
  parts.push(t.target ? `target ${fmt(t.target.opt)} (${fmt(t.target.min)} to ${fmt(t.target.max)})${t.ruleTarget ? " from the rules" : ""}` : "no target");
  if (t.status) parts.push(STATUS[t.status]);
  return parts.join(" · ");
}

export class DrawingHint {
  readonly el: HTMLDivElement;
  private readonly text: HTMLSpanElement;
  private readonly layerBtn: HTMLButtonElement;
  private readonly widthText: HTMLSpanElement;
  private readonly narrower: HTMLButtonElement;
  private readonly wider: HTMLButtonElement;
  private readonly arcModeBtn: HTMLButtonElement;
  private readonly presetBtn: HTMLButtonElement;
  private readonly angles: HTMLElement;
  private readonly undoPoint: HTMLButtonElement;
  private readonly close: HTMLButtonElement;
  private readonly finish: HTMLButtonElement;
  private readonly cancel: HTMLButtonElement;
  private readonly widthGroup: HTMLSpanElement;
  private readonly status: HTMLSpanElement;
  private readonly tuneSteps: HTMLSpanElement;
  private readonly tuneSettings: HTMLButtonElement;
  private readonly arrows: HTMLButtonElement;
  private readonly turn: HTMLSpanElement;
  private readonly menu: PopupMenu;
  private layers: LayerInfo[] = [];

  constructor(
    private readonly drawing: PcbDrawingTool,
    host: HTMLElement,
    private readonly layerList: () => LayerInfo[],
    openTuningSettings: () => void = () => undefined,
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
    this.layerBtn.className = "props-menu-btn";
    this.narrower = button("−", () => void drawing.action("decWidth"), "Decrease Line Width");
    this.widthText = document.createElement("span");
    this.widthText.className = "draw-hint-width";
    this.wider = button("+", () => void drawing.action("incWidth"), "Increase Line Width");
    const width = document.createElement("span");
    width.className = "draw-hint-group";
    width.setAttribute("role", "group");
    width.setAttribute("aria-label", "Line width");
    width.append(this.narrower, this.widthText, this.wider);
    this.widthGroup = width;
    // The tuning tools: the status line, the spacing and amplitude steps (1 / 2, 3 / 4), the settings (Ctrl+L)
    this.status = document.createElement("span");
    this.status.className = "draw-hint-status";
    this.tuneSteps = document.createElement("span");
    this.tuneSteps.className = "draw-hint-group";
    this.tuneSteps.setAttribute("role", "group");
    this.tuneSteps.setAttribute("aria-label", "Meanders");
    const stepLabel = (text: string) => Object.assign(document.createElement("span"), { className: "draw-hint-width", textContent: text });
    this.tuneSteps.append(
      button("−", () => void drawing.action("spacingDecrease"), "Decrease Spacing"),
      stepLabel("Spacing"),
      button("+", () => void drawing.action("spacingIncrease"), "Increase Spacing"),
      button("−", () => void drawing.action("amplDecrease"), "Decrease Amplitude"),
      stepLabel("Amplitude"),
      button("+", () => void drawing.action("amplIncrease"), "Increase Amplitude"),
    );
    this.tuneSettings = button("Settings…", openTuningSettings, "Length Tuning Settings");
    // pcbnew's Switch Dimension Arrows (the dimension tools' context menu)
    this.arrows = button("Switch Arrows", () => void drawing.action("changeDimensionArrows"), "Switch Dimension Arrows");
    // What follows the pointer turns and flips (R, F): the phone's way
    this.turn = document.createElement("span");
    this.turn.className = "draw-hint-group";
    this.turn.append(
      button("Rotate", () => void drawing.action("rotateCcw"), "Rotate Counterclockwise"),
      button("Flip", () => void drawing.action("flip"), "Change Side / Flip"),
    );
    this.arcModeBtn = button("", () => this.openArcModes());
    this.arcModeBtn.setAttribute("aria-haspopup", "menu");
    this.arcModeBtn.className = "props-menu-btn";
    // Place Microvia Stack's preset (pcbnew's toolbar)
    this.presetBtn = button("", () => this.openPresets());
    this.presetBtn.setAttribute("aria-haspopup", "menu");
    this.presetBtn.className = "props-menu-btn";
    this.angles = drawing.angles.control();
    this.undoPoint = button("Delete Last Point", () => void drawing.action("deleteLastPoint"));
    this.close = button("Close Outline", () => void drawing.action("closeOutline"));
    this.finish = button("Finish", () => void drawing.action("finish"));
    this.cancel = button("Cancel", () => void drawing.action("cancel"));
    actions.append(this.layerBtn, this.presetBtn, width, this.angles, this.arcModeBtn, this.tuneSteps, this.tuneSettings, this.arrows, this.turn, this.undoPoint, this.close, this.finish, this.cancel);
    this.el.append(this.text, this.status, actions);
    host.append(this.el);
  }

  /** The drawing tool's state changed. */
  sync(s: PcbDrawResult) {
    this.el.hidden = !s.tool;
    if (!s.tool) {
      if (this.menu.isOpen) this.menu.cancel();
      return;
    }
    this.el.classList.toggle("compact", isShapeEditTool(s.tool));
    const busy = !!s.inProgress;
    const tuning = isTuneTool(s.tool);
    const label = [...PCB_DRAW_TOOLS, ...PCB_DIMENSION_TOOLS, ...PCB_TUNE_TOOLS, PCB_VIA_TOOL, PCB_VIA_STACK_TOOL, PCB_VIA_STITCH_TOOL, ...PCB_PAD_TOOLS, PCB_POINT_TOOL, PCB_SUB_GRID_TOOL, PCB_ANCHOR_TOOL, ...PCB_SHAPE_EDIT_TOOLS].find((t) => t.tool === s.tool)?.label ?? "";
    const step = stepHint(s.tool, { busy, step: s.step, arcMode: s.arcMode });
    const stairs = s.tool === "viaStack" && !!s.viaStack?.staggered;
    const hint = stairs && !busy ? "Click to place the first via; it takes the net of any track, pad, or zone it lands on" : step ? step + (busy && s.tool === "arc" ? `[; {${commandIn(this.drawing.editor, "arcPosture")!}} switches direction]` : "") : HINTS[s.tool as keyof typeof HINTS][busy ? 1 : 0];
    this.text.textContent = tapText(`${label}: ${hint}`);
    const via = s.preview?.via;
    const pad = s.preview?.pad;
    const hop = s.preview?.stack?.at(-1);
    this.status.textContent = tuning
      ? tuningStatus(s.tuning)
      : via
        ? `Via ${formatMm(via.size)}, drill ${formatMm(via.drill)}`
        : hop
          ? `${stairs ? `Via ${s.preview!.stack!.length}, ${hop.from} to ${hop.to}` : `${s.preview!.stack!.length} ${s.preview!.stack!.length === 1 ? "via" : "vias"}, ${s.preview!.stack![0].from} to ${hop.to}`}: ${formatMm(hop.size)}, drill ${formatMm(hop.drill)}`
        : pad
          ? [pad.number && `Pad ${pad.number}`, pad.back && "on the back"].filter(Boolean).join(", ")
          : "";
    this.status.hidden = !this.status.textContent;
    this.status.dataset.status = s.tuning?.placing ? (s.tuning.status ?? "") : "";
    this.turn.hidden = !isPadTool(s.tool);
    // (a pattern goes on its track's layer, with its width; a via through every layer; a pad on its own)
    this.layerBtn.hidden = tuning || isPadTool(s.tool) || s.tool === "via" || s.tool === "viaStack" || s.tool === "viaStitch" || s.tool === "subGrid" || s.tool === "anchor" || isShapeEditTool(s.tool);
    // (a text box's border is its dialog's; texts and tables have none)
    this.widthGroup.hidden = !LINE_TOOLS.has(s.tool) || s.tool === "textBox";
    this.tuneSteps.hidden = !(tuning && busy);
    this.tuneSettings.hidden = !tuning;
    // (a center mark's and a leader's arrows don't switch)
    this.arrows.hidden = !(busy && isDimensionTool(s.tool) && s.tool !== "centerDimension" && s.tool !== "leader");
    this.layerBtn.textContent = `Layer: ${s.layerName ?? ""}`;
    this.widthText.textContent = s.width !== undefined ? formatMm(s.width) : "";
    this.angles.hidden = !LINE_ANGLE_TOOLS.has(s.tool) || (s.tool === "viaStack" && !stairs);
    const stacks = s.tool === "viaStack" ? s.viaStack : undefined;
    this.presetBtn.hidden = !stacks;
    this.presetBtn.textContent = `Preset: ${stacks?.presets[stacks.preset]?.name ?? "None"}`;
    this.arcModeBtn.hidden = s.tool !== "arc";
    this.arcModeBtn.textContent = `Mode: ${ARC_MODES.find((m) => m.mode === s.arcMode)?.label ?? ""}`;
    this.undoPoint.hidden = !busy || !(LINE_TOOLS.has(s.tool) || s.tool === "viaStitch" || s.tool === "viaStack");
    this.undoPoint.textContent = s.tool === "viaStack" ? "Remove Last Via" : "Delete Last Point";
    this.close.hidden = !(busy && (s.tool === "polygon" || s.tool === "viaStitch"));
    this.finish.hidden = !(busy && (s.tool === "arc" || s.tool === "ellipseArc" || s.tool === "bezier"));
    this.cancel.textContent = busy && s.tool !== "via" && !isPadTool(s.tool) ? "Cancel" : "Done";
  }

  private openLayers() {
    this.layers = drawableLayers(this.layerList());
    const r = this.layerBtn.getBoundingClientRect();
    const current = this.drawing.state.layer;
    this.menu.open({
      at: { x: r.left, y: r.top },
      label: "Layer",
      returnFocus: this.layerBtn,
      items: this.layers.map((l) => ({ id: String(l.id), label: l.name, checked: l.id === current })),
      onChoose: (id) => void this.drawing.setLayer(Number(id)),
    });
  }

  private openPresets() {
    const r = this.presetBtn.getBoundingClientRect();
    this.menu.open({
      at: { x: r.left, y: r.top },
      label: "Microvia stack preset",
      returnFocus: this.presetBtn,
      items: this.drawing.stackPresetItems(),
      onChoose: (id) => void this.drawing.chooseStackPreset(id),
    });
  }

  private openArcModes() {
    const r = this.arcModeBtn.getBoundingClientRect();
    const current = this.drawing.state.arcMode;
    this.menu.open({
      at: { x: r.left, y: r.top },
      label: "Arc mode",
      returnFocus: this.arcModeBtn,
      items: ARC_MODES.map((m) => ({ id: m.mode, label: m.label, checked: m.mode === current })),
      onChoose: (id) => void this.drawing.action("arcMode", id as PcbArcMode),
    });
  }
}

/** A length in nm as mm, without trailing zeros. */
function formatMm(nm: number) {
  return `${(nm / 1e6).toFixed(4).replace(/\.?0+$/, "")} mm`;
}
