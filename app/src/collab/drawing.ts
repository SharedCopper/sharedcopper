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
  ViaStitchControls,
  ViaStitchDialog,
} from "../protocol";
import type { ToolHandler } from "../view";
import { ARC_MODES } from "./arc-modes";
import { PopupMenu, type MenuItem } from "./menu";
import { modsOf, MoveQueue } from "./route";
import type { ToolSession } from "./session";

type Point = { x: number; y: number };

/** pcbnew's names for the tools and their keys (pcb_actions.cpp). */
export const PCB_DRAW_TOOLS: { tool: Exclude<PcbDrawToolName, "">; label: string; key: string; icon: string }[] = [
  { tool: "line", label: "Draw Lines", key: "Ctrl+Shift+L", icon: `<path d="M2.5 13.5 13.5 2.5"/>` },
  { tool: "arc", label: "Draw Arcs", key: "Ctrl+Shift+A", icon: `<path d="M3 13A10 10 0 0 1 13 3"/>` },
  { tool: "rectangle", label: "Draw Rectangles", key: "", icon: `<rect x="2.5" y="4" width="11" height="8"/>` },
  { tool: "circle", label: "Draw Circles", key: "Ctrl+Shift+C", icon: `<circle cx="8" cy="8" r="5.5"/>` },
  { tool: "polygon", label: "Draw Polygons", key: "Ctrl+Shift+P", icon: `<path d="M3 4.5 11 2.5l2.5 7-6 4-5-3z"/>` },
  { tool: "bezier", label: "Draw Bezier Curve", key: "Ctrl+Shift+B", icon: `<path d="M2.5 12.5C4 3 12 13 13.5 3.5"/>` },
  { tool: "ellipse", label: "Draw Ellipse", key: "", icon: `<ellipse cx="8" cy="8" rx="6" ry="3.8"/>` },
  { tool: "ellipseArc", label: "Draw Elliptical Arcs", key: "", icon: `<path d="M2 8a6 3.8 0 0 1 12 0"/>` },
  { tool: "text", label: "Draw Text", key: "Ctrl+Shift+T", icon: `<path d="M3.5 4V2.5h9V4M8 2.5v11M6 13.5h4"/>` },
  { tool: "textBox", label: "Draw Text Boxes", key: "", icon: `<rect x="1.5" y="2.5" width="13" height="11"/><path d="M5 5.5h6M8 5.5v5"/>` },
  { tool: "table", label: "Draw Tables", key: "", icon: `<rect x="1.5" y="2.5" width="13" height="11"/><path d="M1.5 6.5h13M1.5 10h13M6 2.5v11"/>` },
  { tool: "image", label: "Place Reference Images", key: "", icon: `<rect x="1.5" y="2.5" width="13" height="11"/><path d="m1.5 11 4-4 3 3 2-2 4 4"/><circle cx="11" cy="5.5" r="1"/>` },
];

/** The image files pcbnew's "Choose Image" lists (FILEEXT::ImageFileWildcard()) that the core's wxWidgets reads. */
const IMAGE_ACCEPT = ".png,.jpg,.jpeg,.bmp";

/** A file's bytes as base64. */
function base64Of(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** pcbnew's dimension tools and their keys (pcb_actions.cpp), in its Draw menu's order. */
export const PCB_DIMENSION_TOOLS: { tool: PcbDimensionToolName; label: string; key: string; icon: string }[] = [
  { tool: "alignedDimension", label: "Draw Aligned Dimensions", key: "", icon: `<path d="M2 13 13 2M4.5 14.5 1.5 11.5M14.5 4.5 11.5 1.5M5 8l3-3"/>` },
  { tool: "orthogonalDimension", label: "Draw Orthogonal Dimensions", key: "Ctrl+Shift+H", icon: `<path d="M2 5h12M2 2.5v5M14 2.5v5M4 5l-2 0M5 9.5h6"/>` },
  { tool: "centerDimension", label: "Draw Center Dimensions", key: "", icon: `<path d="M8 1.5v13M1.5 8h13"/><circle cx="8" cy="8" r="1.5"/>` },
  { tool: "radialDimension", label: "Draw Radial Dimensions", key: "", icon: `<circle cx="6.5" cy="9.5" r="5"/><path d="M6.5 9.5 14.5 1.5"/>` },
  { tool: "leader", label: "Draw Leaders", key: "", icon: `<path d="M2 14 8 6h6.5M2 14l1-3.5M2 14l3.5-1"/>` },
];

export const isDimensionTool = (tool: PcbDrawToolName): tool is PcbDimensionToolName => PCB_DIMENSION_TOOLS.some((t) => t.tool === tool);

/** pcbnew's length tuning tools and their keys (pcb_actions.cpp). */
export const PCB_TUNE_TOOLS: { tool: PcbTuneToolName; label: string; key: string; icon: string }[] = [
  { tool: "tuneSingle", label: "Tune Length of a Single Track", key: "7", icon: `<path d="M1.5 11h3V5h3v6h3V5h3v6h1"/>` },
  { tool: "tuneDiffPair", label: "Tune Length of a Differential Pair", key: "8", icon: `<path d="M1.5 9.5h3v-5h3v5h3v-5h3v5h1M1.5 13h14"/>` },
  { tool: "tuneSkew", label: "Tune Skew of a Differential Pair", key: "9", icon: `<path d="M1.5 9.5h3v-5h3v5h3v-5h3v5h1M1.5 13h14M1.5 2.5h14"/>` },
];

export const isTuneTool = (tool: PcbDrawToolName): tool is PcbTuneToolName => tool.startsWith("tune");

/** pcbnew's Place Vias (pcb_actions.cpp's drawVia). */
/** pcbnew's Draw Via Stitch area: an outline (as a polygon's), then its Via Stitching Properties dialog. */
export const PCB_VIA_STITCH_TOOL = {
  tool: "viaStitch" as const,
  label: "Draw Via Stitch Area",
  key: "",
  icon: `<path d="M2.5 2.5h11v11h-11z"/><circle cx="5.5" cy="5.5" r="1"/><circle cx="10.5" cy="5.5" r="1"/><circle cx="5.5" cy="10.5" r="1"/><circle cx="10.5" cy="10.5" r="1"/>`,
};

export const PCB_VIA_TOOL = {
  tool: "via" as const,
  label: "Place Vias",
  key: "Ctrl+Shift+X",
  icon: `<circle cx="8" cy="8" r="4.5"/><circle cx="8" cy="8" r="1.8"/>`,
};

/** The footprint editor's pad tools, in the order of KiCad's toolbar. */
export const PCB_PAD_TOOLS: { tool: PcbPadToolName; label: string; key: string; icon: string }[] = [
  { tool: "pad", label: "Add Pad", key: "", icon: `<rect x="1.5" y="5" width="8" height="8" rx="2"/><path d="M12.5 1.5v5M10 4h5"/>` },
  { tool: "padTht", label: "Add Through-Hole Pad", key: "", icon: `<circle cx="8" cy="8" r="5.8"/><circle cx="8" cy="8" r="2.4"/>` },
  { tool: "padSmd", label: "Add SMD Pad", key: "", icon: `<rect x="3" y="4.5" width="10" height="7" rx="1.6" fill="currentColor"/>` },
  { tool: "padNpth", label: "Add NPTH Pad", key: "", icon: `<circle cx="8" cy="8" r="5.2" stroke-dasharray="2.4 1.7"/>` },
  { tool: "padPaste", label: "Add Paste Aperture Pad", key: "", icon: `<rect x="3" y="4.5" width="10" height="7" rx="1.6" stroke-dasharray="2.4 1.7"/>` },
];

/** KiCad's Place Point, and the footprint editor's Place the Footprint Anchor. */
export const PCB_POINT_TOOL = { tool: "point" as const, label: "Place Point", key: "", icon: `<path d="M8 2.5v11M2.5 8h11"/><circle cx="8" cy="8" r="2.5"/>` };
export const PCB_ANCHOR_TOOL = {
  tool: "anchor" as const,
  label: "Place the Footprint Anchor",
  key: "Ctrl+Shift+N",
  icon: `<circle cx="8" cy="3.5" r="1.8"/><path d="M8 5.3V14M5 7.5h6M2.5 9.5C3 12.5 5.5 14 8 14s5-1.5 5.5-4.5"/>`,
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
  /**
   * A new item's properties dialog: show it until @a submit takes its controls ("" when done, else
   * the error to show) or it is cancelled (false).
   */
  onDialog?(
    dialog: TextDialog | ViaStitchDialog | DimensionDialog,
    submit: (controls: TextControls | TableControls | Partial<ViaStitchControls> | DimensionControls) => Promise<string>,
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
  private lastPresence = 0;
  private dialogOpen = false;
  /** Place Reference Images' file picker is open. */
  private picking = false;
  /** Where the last click was, in CSS pixels (Place Vias' net menu opens there). */
  private lastCss: Point = { x: 0, y: 0 };

  constructor(
    private readonly core: CoreClient,
    private readonly session: ToolSession,
    host: HTMLElement,
    private readonly events: PcbDrawingEvents = {},
  ) {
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
  setTool(tool: PcbDrawToolName, opts: { arcMode?: PcbArcMode; at?: Point; import?: ImportedGraphics } = {}) {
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
    const s = this.state;
    const items: MenuItem[] = [{ id: "cancel", label: "Cancel", key: "Esc" }, "separator"];
    if (isTuneTool(s.tool)) {
      // DRAWING_TOOL's tuning menu: the spacing and amplitude steps, the settings
      const placing = !!s.tuning?.placing;
      items.push(
        { id: "spacingIncrease", label: "Increase Spacing", key: "1", disabled: !placing },
        { id: "spacingDecrease", label: "Decrease Spacing", key: "2", disabled: !placing },
        { id: "amplIncrease", label: "Increase Amplitude", key: "3", disabled: !placing },
        { id: "amplDecrease", label: "Decrease Amplitude", key: "4", disabled: !placing },
        "separator",
        { id: "settings", label: "Length Tuning Settings…", key: "Ctrl+L" },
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
    if (s.tool === "point" || s.tool === "anchor") {
      this.menu.open({ at: css, label: "Place", items: [items[0]], onChoose: () => void this.action("cancel") });
      return;
    }
    if (isPadTool(s.tool)) {
      items.push(
        { id: "rotateCcw", label: "Rotate Counterclockwise", key: "R" },
        { id: "rotateCw", label: "Rotate Clockwise", key: "Shift+R" },
        { id: "flip", label: "Change Side / Flip", key: "F" },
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
    if (s.tool === "polygon") items.push({ id: "closeOutline", label: "Close Outline", disabled: !s.inProgress });
    items.push({ id: "deleteLastPoint", label: "Delete Last Point", key: "Backspace", disabled: !s.inProgress });
    if (s.tool === "arc" || s.tool === "ellipseArc" || s.tool === "bezier") items.push({ id: "finish", label: "Finish", key: "End", disabled: !s.inProgress });
    if (s.tool === "arc") {
      items.push({ id: "arcPosture", label: "Switch Arc Posture", key: "/" });
      items.push("separator");
      for (const m of ARC_MODES) items.push({ id: `arc:${m.mode}`, label: `Draw Arc: ${m.label}${s.arcMode === m.mode ? " ✓" : ""}` });
      items.push({ id: "cycleArcMode", label: "Cycle Arc Drawing Mode", key: "Alt+/" });
    }
    this.menu.open({
      at: css,
      label: "Drawing",
      items,
      onChoose: (id) => {
        if (id.startsWith("arc:")) void this.action("arcMode", id.slice(4) as PcbArcMode);
        else void this.action(id as PcbDrawAction);
      },
    });
  }

  /** pcbnew's keys while a drawing tool runs; true if the key was the tool's. */
  key(e: KeyboardEvent): boolean {
    if (!this.active) return false;
    const mod = e.ctrlKey || e.metaKey;
    let action: PcbDrawAction | null = null;
    if (isTuneTool(this.state.tool)) {
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        this.events.onTuningSettings?.();
        return true;
      }
      const steps: Record<string, PcbDrawAction> = { "1": "spacingIncrease", "2": "spacingDecrease", "3": "amplIncrease", "4": "amplDecrease" };
      if (e.key === "Escape") action = "cancel";
      else if (!mod && !e.altKey && steps[e.key]) action = steps[e.key];
      if (!action) return false;
      e.preventDefault();
      void this.action(action);
      return true;
    }
    if (isPadTool(this.state.tool)) {
      const k = e.key.toLowerCase();
      if (e.key === "Escape") action = "cancel";
      else if (mod || e.altKey) return false;
      else if (k === "r") action = e.shiftKey ? "rotateCw" : "rotateCcw";
      else if (k === "f" && !e.shiftKey) action = "flip";
      if (!action) return false;
      e.preventDefault();
      void this.action(action);
      return true;
    }
    if (e.key === "Escape") action = "cancel";
    else if (e.key === "End") action = "finish";
    else if (e.key === "Backspace" || e.key === "Delete") action = "deleteLastPoint";
    // (Alt+/ by e.code too: macOS's Option changes e.key)
    else if ((e.key === "/" || e.code === "Slash") && e.altKey) action = "cycleArcMode";
    else if (e.key === "/" && !mod) action = "arcPosture";
    else if (mod && (e.key === "+" || e.key === "=")) action = "incWidth";
    else if (mod && e.key === "-") action = "decWidth";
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
    return this.serial(async () => {
      this.motions.clear();
      await this.motions.flush();
      if (!this.active) return this.state;
      // Where the pointer is first (a tap has no hover), then the click there
      await this.core.request("sharedcopper.pcbdraw.v1.Event", { type: "motion", x: world.x, y: world.y, mods });
      return this.call(() => this.core.request("sharedcopper.pcbdraw.v1.Event", { type, x: world.x, y: world.y, mods }));
    });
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
    const input = Object.assign(document.createElement("input"), { type: "file", accept: IMAGE_ACCEPT });
    let answered = false;
    const answer = (data: string | null, name?: string) => {
      if (answered) return;
      answered = true;
      void this.serial(() => {
        // (Not before: the answer to a move that was still waiting asks for the image too, and opened a second picker)
        this.picking = false;
        return this.call(() => this.core.request("sharedcopper.pcbdraw.v1.Event", { type: "image", data, name }));
      });
    };
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) return answer(null);
      base64Of(file).then(
        (data) => answer(data, file.name),
        () => answer(null),
      );
    });
    input.addEventListener("cancel", () => answer(null));
    input.click();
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
  private async showDialog(dialog: TextDialog | ViaStitchDialog | DimensionDialog) {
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
    const now = performance.now();
    // (Place Vias' via and a pad to add follow the pointer before any click)
    const shape = (r.inProgress || r.preview?.via || r.preview?.pad) && r.preview ? { layerName: r.layerName ?? "", lines: r.preview.lines } : null;
    // A tuning pattern being placed: its tuned path, as a route in progress
    const tuned = r.inProgress && r.tuning?.tracks?.length ? r.tuning : null;
    const route = tuned ? { net: tuned.net ?? "", layerName: r.layerName ?? "", tracks: tuned.tracks!, vias: [] } : null;
    if ((!shape && !route) || now - this.lastPresence > 30) {
      this.lastPresence = now;
      this.session.presence({ shape, route });
    }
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
