// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's drawing tools on the board: lines (Ctrl+Shift+L), arcs (Ctrl+Shift+A, in each of pcbnew's
// arc modes), rectangles, circles (Ctrl+Shift+C), ellipses, elliptical arcs, Bézier curves
// (Ctrl+Shift+B), graphic polygons (Ctrl+Shift+P), texts (Ctrl+Shift+T), text boxes and tables. The tools run in
// the core
// (core-harness/src/pcb_drawing.h): what a click places, the angle snap (Ctrl frees it and leaves the
// grid, or constrains a rectangle, circle or ellipse to 45°), magnetic snapping (Shift turns it off), line
// chaining, tangent arcs, the auto constraints and each commit are pcbnew's. This side passes the
// pointer, the clicks and the keys (Esc cancels the shape and then the tool, End finishes, Backspace
// takes back the last point, / switches the arc's direction, Alt+/ cycles the arc mode, Ctrl++ and
// Ctrl+- change the line width), and shows the hint card with the same actions as buttons.
//
// While a shape is in progress others' edits wait (the session's drag), as during a move: the shape
// being drawn and the items it snaps to stay put. A line pushed mid-chain goes out at once, and
// Backspace after it takes it back (pcbnew pops it from the undo list).
//
// The length tuning tools run here too (pcbnew's PlaceTuningPattern(), a DRAWING_TOOL mode): Tune Length
// of a Single Track (7), of a Differential Pair (8), Tune Skew of a Differential Pair (9). The track under
// the pointer is picked, a click starts the pattern there, the pointer stretches it along the track, a
// second click commits it; 1 / 2 step the spacing, 3 / 4 the amplitude, Ctrl+L opens the settings
// (the target length or skew). Collaborators see the tuned path as a route in progress.
//
// A new text, text box or table opens its properties dialog where pcbnew opens it (the text's first click, the
// text box's second, the table's second): the tool waits, and the dialog's OK (its controls) or Cancel goes back
// to it. After OK a text follows the pointer until a click places it.
//
// The dimension tools (M11 c4) run here too (pcbnew's DrawDimension()): Draw Aligned Dimensions, Draw Orthogonal
// Dimensions (Ctrl+Shift+H), Draw Center Dimensions, Draw Radial Dimensions and Draw Leaders. A click sets the
// origin, the next the end, and for aligned and orthogonal dimensions a third the height; a new leader opens its
// Dimension Properties dialog after it is committed (its OK is an edit of its own, as pcbnew's).
//
// Place Vias (Ctrl+Shift+X) runs here too: a via in the current via size follows the pointer, snapping to
// tracks, pads and graphics, and each click places one on the net of what it lands on (pcbnew's DrawVia()). Where
// it lands on several nets' zone fills and nothing else, pcbnew's "Select Net:" menu opens at the pointer; while it
// is open others' edits wait.
//
// The footprint editor's Add Pad tools run here too (pcbnew's PAD_TOOL::PlacePad()): the new pad follows the pointer, R
// and F turn and flip it, and each click places one with the next number.

import type { CoreClient } from "../client";
import { type IconName } from "../icons";
import type { CommandId } from "../keys/commands";
import { keys } from "../keys/keys";
import type {
  DimensionControls,
  DimensionDialog,
  LayerInfo,
  ImportedGraphics,
  PcbArcMode,
  PcbDimensionToolName,
  PcbDrawAction,
  PcbDrawResult,
  PcbDrawToolName,
  PcbPadToolName,
  PcbTuneToolName,
  PcbTuningSettings,
  TableControls,
  TextControls,
  TextDialog,
  ViaStackControls,
  ViaStackDialog,
  ViaStitchControls,
  ViaStitchDialog,
  ViaStackChoice,
  ViaStackHandover,
} from "../protocol";
import type { ToolHandler } from "../view";
import { ARC_MODES } from "./arc-modes";
import { base64Of, pickImageFile } from "./image-file";
import type { LineAngleSetting } from "./line-angles";
import { PopupMenu, type MenuItem } from "./menu";
import { modsOf, MoveQueue } from "./route";
import type { ToolSession } from "./session";

type Point = { x: number; y: number };

/** pcbnew's names for the tools (pcb_actions.cpp). */
export const PCB_DRAW_TOOLS: { tool: Exclude<PcbDrawToolName, "">; label: string; icon: IconName }[] = [
  { tool: "line", label: "Draw Lines", icon: "line" },
  { tool: "arc", label: "Draw Arcs", icon: "arc" },
  { tool: "rectangle", label: "Draw Rectangles", icon: "rectangle" },
  { tool: "circle", label: "Draw Circles", icon: "circle" },
  { tool: "polygon", label: "Draw Polygons", icon: "polygon" },
  { tool: "bezier", label: "Draw Bezier Curve", icon: "bezier" },
  { tool: "ellipse", label: "Draw Ellipse", icon: "ellipse" },
  { tool: "ellipseArc", label: "Draw Elliptical Arcs", icon: "ellipseArc" },
  { tool: "text", label: "Draw Text", icon: "text" },
  { tool: "textBox", label: "Draw Text Boxes", icon: "textBox" },
  { tool: "table", label: "Draw Tables", icon: "table" },
  { tool: "image", label: "Place Reference Images", icon: "image" },
];

/** pcbnew's dimension tools (pcb_actions.cpp), in its Draw menu's order. */
export const PCB_DIMENSION_TOOLS: { tool: PcbDimensionToolName; label: string; icon: IconName }[] = [
  { tool: "alignedDimension", label: "Draw Aligned Dimensions", icon: "alignedDimension" },
  { tool: "orthogonalDimension", label: "Draw Orthogonal Dimensions", icon: "orthogonalDimension" },
  { tool: "centerDimension", label: "Draw Center Dimensions", icon: "centerDimension" },
  { tool: "radialDimension", label: "Draw Radial Dimensions", icon: "radialDimension" },
  { tool: "leader", label: "Draw Leaders", icon: "leader" },
];

export const isDimensionTool = (tool: PcbDrawToolName): tool is PcbDimensionToolName => PCB_DIMENSION_TOOLS.some((t) => t.tool === tool);

/** What the length tuning tools' keys do while a pattern is placed. */
const TUNE_ACTIONS: Partial<Record<CommandId, PcbDrawAction>> = {
  "board.spacingUp": "spacingIncrease",
  "board.spacingDown": "spacingDecrease",
  "board.amplitudeUp": "amplIncrease",
  "board.amplitudeDown": "amplDecrease",
};

/** pcbnew's length tuning tools (pcb_actions.cpp). */
export const PCB_TUNE_TOOLS: { tool: PcbTuneToolName; label: string; icon: IconName }[] = [
  { tool: "tuneSingle", label: "Tune Length of a Single Track", icon: "tuneSingle" },
  { tool: "tuneDiffPair", label: "Tune Length of a Differential Pair", icon: "tuneDiffPair" },
  { tool: "tuneSkew", label: "Tune Skew of a Differential Pair", icon: "tuneSkew" },
];

export const isTuneTool = (tool: PcbDrawToolName): tool is PcbTuneToolName => tool.startsWith("tune");

/** pcbnew's Draw Via Stitch area: an outline (as a polygon's), then its Via Stitching Properties dialog. */
export const PCB_VIA_STITCH_TOOL = {
  tool: "viaStitch" as const,
  label: "Draw Via Stitch Area",
  icon: "viaStitch" as const,
};

/** pcbnew's Place Microvia Stack: with one of Board Setup's presets, or what its dialog says when there are none. */
export const PCB_VIA_STACK_TOOL = {
  tool: "viaStack" as const,
  label: "Place Microvia Stacks",
  icon: "viaStack" as const,
};

/** pcbnew's Place Vias (pcb_actions.cpp's drawVia). */
export const PCB_VIA_TOOL = {
  tool: "via" as const,
  label: "Place Vias",
  icon: "via" as const,
};

/** The footprint editor's pad tools, in the order of KiCad's toolbar. */
export const PCB_PAD_TOOLS: { tool: PcbPadToolName; label: string; icon: IconName }[] = [
  { tool: "pad", label: "Add Pad", icon: "pad" },
  { tool: "padTht", label: "Add Through-Hole Pad", icon: "padTht" },
  { tool: "padSmd", label: "Add SMD Pad", icon: "padSmd" },
  { tool: "padNpth", label: "Add NPTH Pad", icon: "padNpth" },
  { tool: "padPaste", label: "Add Paste Aperture Pad", icon: "padPaste" },
];

/** The microvia stack presets as menu choices, "preset:<index>". */
export function viaStackItems(stacks: { preset: number; presets: ViaStackChoice[] } | undefined): MenuItem[] {
  return (stacks?.presets ?? []).map((p, i) => ({
    id: `preset:${i}`,
    label: `${p.name} (${p.from} to ${p.to}, ${p.staggered ? "staggered" : "stacked"})`,
    checked: i === stacks!.preset,
    disabled: !p.available,
  }));
}

/** The tools whose sides are lines, and a microvia stack's steps: they are drawn at the angles of line-angles.ts. */
export const LINE_ANGLE_TOOLS: ReadonlySet<PcbDrawToolName> = new Set(["line", "polygon", "viaStack"]);

/** pcbnew's Trim Shape and Extend Line or Arc: they change the shape under the pointer, one click after another. */
export const PCB_SHAPE_EDIT_TOOLS: { tool: "trim" | "extend"; label: string; icon: IconName }[] = [
  { tool: "trim", label: "Trim Shape", icon: "trim" },
  { tool: "extend", label: "Extend Line or Arc", icon: "extend" },
];

export const isShapeEditTool = (tool: PcbDrawToolName) => PCB_SHAPE_EDIT_TOOLS.some((t) => t.tool === tool);

/** KiCad's Place Point, and the footprint editor's Place the Footprint Anchor. */
export const PCB_POINT_TOOL = { tool: "point" as const, label: "Place Point", icon: "point" as const };
/** pcbnew's Place Sub-grid: a grid of its own on part of the board. */
export const PCB_SUB_GRID_TOOL = { tool: "subGrid" as const, label: "Place Sub-Grid", icon: "subGrid" as const };
export const PCB_ANCHOR_TOOL = {
  tool: "anchor" as const,
  label: "Place the Footprint Anchor",
  icon: "anchor" as const,
};

export const isPadTool = (tool: PcbDrawToolName): tool is PcbPadToolName => PCB_PAD_TOOLS.some((t) => t.tool === tool);

export interface PcbDrawingEvents {
  /** The tool or what it is drawing changed. */
  onState?(s: PcbDrawResult): void;
  onMessage?(text: string): void;
  /** pcbnew selects what it drew. */
  onSelection?(kiids: string[]): void;
  /** Ctrl+L, or the context menu's Length Tuning Settings: the tuning tool's settings dialog. */
  onTuningSettings?(): void;
  /** Place Sub-Grid placed one: its spacing is what comes next. */
  onSubGrid?(kiid: string): void;
  /** Edit Presets…, from Place Microvia Stack: Board Setup's page. */
  onStackPresets?(): void;
  /** The microvia stack at a track's end is placed: the route goes on at its last via. */
  onResumeRoute?(at: { x: number; y: number; layer: number }): void;
  /** The board is seen from the back. */
  flippedView?(): boolean;
  /**
   * A new item's properties dialog: show it until @a submit takes its controls ("" when done, else
   * the error to show) or it is cancelled (false).
   */
  onDialog?(
    dialog: TextDialog | ViaStitchDialog | ViaStackDialog | DimensionDialog,
    submit: (controls: TextControls | TableControls | Partial<ViaStitchControls> | Partial<ViaStackControls> | DimensionControls) => Promise<string>,
  ): Promise<boolean>;
}

export class PcbDrawingTool implements ToolHandler {
  state: PcbDrawResult = { ok: true, tool: "" };
  /** The current layer pair (layer ids; layer-pairs.ts): Place Vias' blind and micro vias go between them. */
  layerPair?: [number, number];
  /** The context menu while drawing (tests read its labels). */
  readonly menu: PopupMenu;
  /** The tool asked for, until the core has it. */
  private starting: PcbDrawToolName = "";
  private held = false;
  private secondPress = false;
  private pointer: Point = { x: 0, y: 0 };
  private readonly motions: MoveQueue;
  private queue: Promise<unknown> = Promise.resolve();
  private dialogOpen = false;
  /** Place Reference Images' file picker is open. */
  private picking = false;
  /** Where the last click was, in CSS pixels (Place Vias' net menu opens there). */
  private lastCss: Point = { x: 0, y: 0 };

  constructor(
    private readonly core: CoreClient,
    /** Whose keys it has: the board editor's or the footprint editor's. */
    readonly editor: "board" | "fp",
    private readonly session: ToolSession,
    host: HTMLElement,
    readonly angles: LineAngleSetting,
    private readonly events: PcbDrawingEvents = {},
  ) {
    // (what is being drawn follows at once)
    angles.onChange(() => this.active && this.motions.push({ ...this.pointer, mods: 0 }));
    this.menu = new PopupMenu(host);
    this.motions = new MoveQueue(async (p) => {
      if (!this.active) return;
      this.publish(await this.core.request("sharedcopper.pcbdraw.v1.Event", { type: "motion", x: p.x, y: p.y, mods: p.mods ?? 0 }));
    });
  }

  get active() {
    return this.state.tool !== "";
  }

  /** The tool in use, from the moment it is asked for. */
  get tool() {
    return this.starting || this.state.tool;
  }

  get inProgress() {
    return !!this.state.inProgress;
  }

  /** A shape being drawn: the view auto-pans, as DRAWING_TOOL does between its clicks. */
  autoPan() {
    return this.inProgress;
  }

  /**
   * Start @a tool (""; none): from the toolbar, or with @a at from its hotkey with the pointer there
   * (pcbnew takes that as the first point). What was in progress is dropped.
   */
  setTool(tool: PcbDrawToolName, opts: { arcMode?: PcbArcMode; at?: Point; import?: ImportedGraphics; preset?: number; handover?: ViaStackHandover } = {}) {
    this.starting = tool;
    return this.serial(async () => {
      this.motions.clear();
      await this.motions.flush();
      const r = await this.call(() =>
        this.core.request("sharedcopper.pcbdraw.v1.Tool", {
          tool,
          arcMode: opts.arcMode,
          layerPair: tool === "via" ? this.layerPair : undefined,
          at: opts.at ? [opts.at.x, opts.at.y] : undefined,
          import: opts.import,
          preset: opts.preset,
          handover: opts.handover,
        }),
      );
      if (this.starting === tool) this.starting = "";
      if (tool && !r.ok) this.events.onMessage?.(r.error ?? "The tool did not start.");
      // A tuning tool from its key picks the track under the pointer at once
      else if (r.ok && opts.at && isTuneTool(tool)) this.motions.push({ ...opts.at, mods: 0 });
      return r;
    });
  }

  /** The tuning tool's settings dialog's OK: for the pattern being placed and the next ones. */
  tuningSettings(settings: Partial<Omit<PcbTuningSettings, "timeDomain">>) {
    return this.serial(async () => {
      this.motions.clear();
      await this.motions.flush();
      return this.call(() => this.core.request("sharedcopper.pcbdraw.v1.Event", { type: "tuning", settings }));
    });
  }

  /** Make @a layer the active layer (the shape in progress moves to it). */
  setLayer(layer: number) {
    return this.serial(() => this.call(() => this.core.request("sharedcopper.pcbdraw.v1.Layer", { layer })));
  }

  /** One of the tool's actions (the keys, the hint card's buttons, the context menu). */
  action(action: PcbDrawAction, arcMode?: PcbArcMode) {
    return this.serial(async () => {
      this.motions.clear();
      await this.motions.flush();
      // (turned as seen, in a flipped view too)
      if (this.events.flippedView?.()) action = action === "rotateCcw" ? "rotateCw" : action === "rotateCw" ? "rotateCcw" : action;
      const r = await this.call(() => this.core.request("sharedcopper.pcbdraw.v1.Event", { type: "action", action, arcMode }));
      // A mode or posture change shows at once (pcbnew posts a refresh)
      if (r.tool && (action === "arcMode" || action === "cycleArcMode" || action === "arcPosture")) this.motions.push({ ...this.pointer, mods: 0 });
      return r;
    });
  }

  press(_world: Point, _css: Point, e: PointerEvent) {
    // The second press of a double click is not a click of its own (wx reports a double click)
    this.secondPress = e.detail >= 2;
    return Promise.resolve(false);
  }

  dragMove() {}

  dragEnd() {}

  hover(world: Point, e: PointerEvent) {
    this.pointer = world;
    if (this.active) this.motions.push({ x: world.x, y: world.y, mods: modsOf(e) });
  }

  click(world: Point, css: Point, e: PointerEvent) {
    if (this.secondPress) return;
    this.lastCss = css;
    void this.pointerEvent("click", world, modsOf(e));
  }

  doubleClick(world: Point, e: MouseEvent) {
    void this.pointerEvent("double", world, modsOf(e));
  }

  contextMenu(_world: Point, css: Point) {
    const { state: s, editor } = this;
    const items: MenuItem[] = [{ id: "cancel", label: "Cancel", cmd: "fixed.esc" }, "separator"];
    if (isTuneTool(s.tool)) {
      // DRAWING_TOOL's tuning menu: the spacing and amplitude steps, the settings
      const placing = !!s.tuning?.placing;
      items.push(
        { id: "spacingIncrease", label: "Increase Spacing", cmd: "board.spacingUp", disabled: !placing },
        { id: "spacingDecrease", label: "Decrease Spacing", cmd: "board.spacingDown", disabled: !placing },
        { id: "amplIncrease", label: "Increase Amplitude", cmd: "board.amplitudeUp", disabled: !placing },
        { id: "amplDecrease", label: "Decrease Amplitude", cmd: "board.amplitudeDown", disabled: !placing },
        "separator",
        { id: "settings", label: "Length Tuning Settings…", cmd: "board.tuningSettings" },
      );
      this.menu.open({
        at: css,
        label: "Length Tuning",
        items,
        onChoose: (id) => {
          if (id === "settings") this.events.onTuningSettings?.();
          else void this.action(id as PcbDrawAction);
        },
      });
      return;
    }
    if (s.tool === "via") {
      // (PCB_TOOL_BASE's menu: Cancel)
      this.menu.open({ at: css, label: "Place Vias", items: [items[0]], onChoose: () => void this.action("cancel") });
      return;
    }
    if (s.tool === "viaStack") {
      items.push(...this.stackPresetItems(), "separator");
      if (s.viaStack?.staggered) items.push(...this.angles.menuItems(), "separator", { id: "deleteLastPoint", label: "Remove Last Via", cmd: `${editor}.drawUndo`, disabled: !s.inProgress });
      this.menu.open({
        at: css,
        label: "Microvia Stack",
        items,
        onChoose: (id) => {
          if (!this.angles.choose(id) && !this.chooseStackPreset(id)) void this.action(id as PcbDrawAction);
        },
      });
      return;
    }
    if (s.tool === "point" || s.tool === "subGrid" || s.tool === "anchor" || isShapeEditTool(s.tool)) {
      this.menu.open({ at: css, label: "Tool", items: [items[0]], onChoose: () => void this.action("cancel") });
      return;
    }
    if (isPadTool(s.tool)) {
      items.push(
        { id: "rotateCcw", label: "Rotate Counterclockwise", cmd: `${editor}.rotateCcw` },
        { id: "rotateCw", label: "Rotate Clockwise", cmd: `${editor}.rotateCw` },
        { id: "flip", label: "Change Side / Flip", cmd: `${editor}.flip` },
      );
      this.menu.open({ at: css, label: "Add Pad", items, onChoose: (id) => void this.action(id as PcbDrawAction) });
      return;
    }
    if (isDimensionTool(s.tool)) {
      // (DRAWING_TOOL's menu in dimension mode: Cancel, Switch Dimension Arrows)
      items.push({ id: "changeDimensionArrows", label: "Switch Dimension Arrows", disabled: !s.inProgress });
      this.menu.open({ at: css, label: "Dimensions", items, onChoose: (id) => void this.action(id as PcbDrawAction) });
      return;
    }
    if (LINE_ANGLE_TOOLS.has(s.tool)) items.push(...this.angles.menuItems(), "separator");
    if (s.tool === "polygon") items.push({ id: "closeOutline", label: "Close Outline", disabled: !s.inProgress });
    items.push({ id: "deleteLastPoint", label: "Delete Last Point", cmd: `${editor}.drawUndo`, disabled: !s.inProgress });
    if (s.tool === "arc" || s.tool === "ellipseArc" || s.tool === "bezier") items.push({ id: "finish", label: "Finish", cmd: `${editor}.drawFinish`, disabled: !s.inProgress });
    if (s.tool === "arc") {
      items.push({ id: "arcPosture", label: "Switch Arc Posture", cmd: `${editor}.arcPosture` });
      items.push("separator");
      for (const m of ARC_MODES) items.push({ id: `arc:${m.mode}`, label: `Draw Arc: ${m.label}`, checked: s.arcMode === m.mode });
      items.push({ id: "cycleArcMode", label: "Cycle Arc Drawing Mode", cmd: `${editor}.arcMode` });
    }
    this.menu.open({
      at: css,
      label: "Drawing",
      items,
      onChoose: (id) => {
        if (this.angles.choose(id)) return;
        if (id.startsWith("arc:")) void this.action("arcMode", id.slice(4) as PcbArcMode);
        else void this.action(id as PcbDrawAction);
      },
    });
  }

  /** Place Microvia Stack's presets, to choose from. */
  stackPresetItems(): MenuItem[] {
    return [...viaStackItems(this.state.viaStack), { id: "presets", label: "Edit Presets…" }];
  }

  /** One of stackPresetItems(): the tool goes on with that preset. False if @a id is not one. */
  chooseStackPreset(id: string) {
    if (id === "presets") this.events.onStackPresets?.();
    else if (id.startsWith("preset:")) void this.setTool("viaStack", { preset: Number(id.slice(7)) }).then(() => this.motions.push({ ...this.pointer, mods: 0 }));
    else return false;
    return true;
  }

  /** pcbnew's keys while a drawing tool runs; true if the key was the tool's. */
  key(e: KeyboardEvent): boolean {
    if (!this.active) return false;
    const { editor } = this;
    if (isTuneTool(this.state.tool) && keys.is(e, "board.tuningSettings")) {
      e.preventDefault();
      this.events.onTuningSettings?.();
      return true;
    }
    if (LINE_ANGLE_TOOLS.has(this.state.tool) && keys.is(e, `${editor}.lineAngle`)) {
      e.preventDefault();
      void this.angles.next();
      return true;
    }
    const actions: Partial<Record<CommandId, PcbDrawAction>> = isTuneTool(this.state.tool)
      ? TUNE_ACTIONS
      : isPadTool(this.state.tool)
        ? { [`${editor}.rotateCcw`]: "rotateCcw", [`${editor}.rotateCw`]: "rotateCw", [`${editor}.flip`]: "flip" }
        : {
            [`${editor}.drawFinish`]: "finish",
            [`${editor}.drawUndo`]: "deleteLastPoint",
            [`${editor}.arcMode`]: "cycleArcMode",
            [`${editor}.arcPosture`]: "arcPosture",
            [`${editor}.lineWidthUp`]: "incWidth",
            [`${editor}.lineWidthDown`]: "decWidth",
          };
    const id = keys.which(e, Object.keys(actions) as CommandId[]);
    const action = e.key === "Escape" ? "cancel" : id && actions[id];
    if (!action) return false;
    e.preventDefault();
    void this.action(action);
    return true;
  }

  /** Resolves once every pointer move and call made so far is done (tests). */
  idle() {
    return this.serial(async () => {
      await this.motions.flush();
      return this.state;
    });
  }

  /** The tool ends (another tool, or the page leaves the board). */
  stop() {
    return this.tool ? this.setTool("") : Promise.resolve(this.state);
  }

  private pointerEvent(type: "click" | "double", world: Point, mods: number) {
    this.pointer = world;
    return this.serial(() =>
      this.motions.step(async () => {
        if (!this.active) return this.state;
        // Where the pointer is first (a tap has no hover), then the click there
        await this.core.request("sharedcopper.pcbdraw.v1.Event", { type: "motion", x: world.x, y: world.y, mods });
        return this.call(() => this.core.request("sharedcopper.pcbdraw.v1.Event", { type, x: world.x, y: world.y, mods }));
      }),
    );
  }

  /**
   * One call into the tool, in the session's order: while a shape is in progress others' edits
   * wait; what the call committed goes out as one group (a retraction takes the last one back).
   */
  private async call(fn: () => Promise<PcbDrawResult>): Promise<PcbDrawResult> {
    let r!: PcbDrawResult;
    if (!this.held) {
      await this.session.beginDrag(async () => {
        r = await fn();
        return r.inProgress && !r.ops?.length ? { ok: true } : { ok: false, error: "nothing in progress" };
      });
      if (r.inProgress && !r.ops?.length) this.held = true;
      else if (r.ops?.length) {
        const ops = r.ops;
        await this.session.edit(async () => ({ ok: true, ops }));
        if (r.inProgress) {
          await this.session.beginDrag(async () => ({ ok: true }));
          this.held = true;
        }
      }
    } else {
      r = await fn();
      if (r.ops?.length) {
        const ops = r.ops;
        this.held = false;
        await this.session.endDrag(async () => ({ ok: true, ops }), r.retract ? "retract" : "edit");
        if (r.inProgress) {
          await this.session.beginDrag(async () => ({ ok: true }));
          this.held = true;
        }
      } else if (!r.inProgress) {
        this.held = false;
        await this.session.endDrag(async () => ({}) as Record<string, never>);
      }
    }
    this.publish(r);
    if (r.selection && r.ops?.length) this.events.onSelection?.(r.selection);
    if (!r.ok && r.error && r.tool && !this.dialogOpen) this.events.onMessage?.(r.error);
    if (r.message) this.events.onMessage?.(r.message);
    const placed = r.tool === "subGrid" && r.ops?.find((op) => op.kind === "add")?.kiid;
    if (placed) this.events.onSubGrid?.(placed);
    if (r.resume) this.events.onResumeRoute?.(r.resume);
    // (outside this call's turn: the dialog's answer is a call of its own)
    if (r.dialog && !this.dialogOpen) void this.showDialog(r.dialog);
    if (r.choices?.length && !this.menu.isOpen) this.showNetChoice(r.choices);
    if (r.wantsImage && !this.picking) this.pickImage();
    return r;
  }

  /**
   * Place Reference Images' "Choose Image" (pcbnew's file dialog on the click): the file's bytes, or the
   * picker's cancel, go to the tool. (Opened within the click's user activation.)
   */
  private pickImage() {
    this.picking = true;
    void pickImageFile().then(async (file) => {
      const data = file && (await base64Of(file).catch(() => null));
      await this.serial(() => {
        // (Not before: the answer to a move that was still waiting asks for the image too, and opened a second picker)
        this.picking = false;
        return this.call(() => this.core.request("sharedcopper.pcbdraw.v1.Event", { type: "image", data, name: file?.name }));
      });
    });
  }

  /** Place Reference Images' file picker is open (tests). */
  get pickingImage() {
    return this.picking;
  }

  /** Place Vias' "Select Net:" menu (pcbnew numbers the first nine): the choice, or its cancel, goes to the tool. */
  private showNetChoice(choices: { code: number; name: string }[]) {
    const answer = (net: number | null) =>
      void this.serial(() => this.call(() => this.core.request("sharedcopper.pcbdraw.v1.Event", { type: "choose", net })));
    this.menu.open({
      at: this.lastCss,
      label: "Select Net",
      header: "Select Net:",
      items: choices.map((c, i) => ({ id: String(c.code), label: c.name, key: i < 9 ? String(i + 1) : undefined })),
      onChoose: (id) => answer(Number(id)),
      onCancel: () => answer(null),
    });
  }

  /** The net choice Place Vias waits with, if any (tests). */
  get netChoices() {
    return this.menu.isOpen && this.state.choices?.length ? this.state.choices : null;
  }

  /** The dialog the tool waits with: its OK goes to the tool (an error keeps it open), or Cancel. */
  private async showDialog(dialog: TextDialog | ViaStitchDialog | ViaStackDialog | DimensionDialog) {
    this.dialogOpen = true;
    try {
      const done = this.events.onDialog
        ? await this.events.onDialog(dialog, async (controls) => {
            const r = await this.serial(() => this.call(() => this.core.request("sharedcopper.pcbdraw.v1.Dialog", { ok: true, controls })));
            if (r.warnings?.length) this.events.onMessage?.(r.warnings.join(" ").replace(/\n/g, " "));
            return r.ok ? "" : (r.error ?? "The dialog's values were refused.");
          })
        : false;
      if (!done) await this.serial(() => this.call(() => this.core.request("sharedcopper.pcbdraw.v1.Dialog", { ok: false })));
    } finally {
      this.dialogOpen = false;
    }
  }

  /** A dialog the tool waits with is open (tests). */
  get waitingForDialog() {
    return this.dialogOpen;
  }

  private publish(r: PcbDrawResult) {
    if (r.tool !== undefined) this.state = r;
    this.events.onState?.(this.state);
    // (Place Vias' via, a microvia stack, and a pad to add follow the pointer before any click)
    const shape = (r.inProgress || r.preview?.via || r.preview?.stack || r.preview?.pad) && r.preview ? { layerName: r.layerName ?? "", lines: r.preview.lines } : null;
    // A tuning pattern being placed: its tuned path, as a route in progress
    const tuned = r.inProgress && r.tuning?.tracks?.length ? r.tuning : null;
    const route = tuned ? { net: tuned.net ?? "", layerName: r.layerName ?? "", tracks: tuned.tracks!, vias: [] } : null;
    this.session.presence({ shape, route });
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => undefined);
    return p;
  }
}

/** The layers a graphic can go on (the board's, not the object layers), for the layer menu. */
export function drawableLayers(layers: LayerInfo[]) {
  return layers.filter((l) => l.kind !== "object");
}
