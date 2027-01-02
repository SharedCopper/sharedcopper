// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The footprint editor's tools on the canvas: the board's (collab/), at work on the one footprint of the core's footprint
// board, whose items can be picked, moved, and edited by themselves there. One tool is in use at a time; "" is the
// selection tool.

import { ArrowKeys } from "../arrows";
import type { CoreClient } from "../client";
import { BoardCommandDialogs } from "../collab/board-command-dialogs";
import { BoardCommands, COPY_WITH_REFERENCE, selectedLayer } from "../collab/board-commands";
import { LineAngleSetting } from "../collab/line-angles";
import { DIMENSION_CLASSES, REFERENCE_IMAGE_CLASS, TEXT_CLASSES } from "../collab/context-menu";
import { DimensionPropertiesDialog } from "../collab/dimension-dialog";
import { drawableLayers, isShapeEditTool, PcbDrawingTool, PCB_ANCHOR_TOOL, PCB_DIMENSION_TOOLS, PCB_DRAW_TOOLS, PCB_PAD_TOOLS, PCB_POINT_TOOL, PCB_SHAPE_EDIT_TOOLS } from "../collab/drawing";
import { DrawingHint } from "../collab/drawing-bar";
import { groupingKey, groupingMenu, insideGroup, runGrouping } from "../collab/groups";
import { BARCODE_CLASS, BarcodePropertiesDialog, PCB_BARCODE_TOOL } from "../collab/barcode-dialog";
import { ReferenceImagePropertiesDialog } from "../collab/image-dialog";
import { ImportGraphicsDialog } from "../collab/import-dialog";
import { DELETE_HINT, DeleteItems } from "../collab/delete-items";
import { MeasureTool } from "../collab/measure";
import { OutlinesDialog } from "../collab/outlines-dialog";
import { PopupMenu, type MenuItem } from "../collab/menu";
import { PadActions, PadDialog } from "../collab/pad-dialog";
import { PointEditor } from "../collab/point-edit";
import { PointPicker, StepHint } from "../collab/point-picker";
import type { PresenceState } from "../collab/protocol";
import type { CollabSession, ToolSession } from "../collab/session";
import { TextPropertiesDialog } from "../collab/text-dialog";
import { LASSO_HINT, paintSelectionBox, platformName, SelectMoveTool } from "../collab/tools";
import { ZoneDrawTool } from "../collab/zone";
import { ZonePropertiesDialog } from "../collab/zone-dialog";
import { type IconName } from "../icons";
import type { CommandId } from "../keys/commands";
import { showChange } from "../keys/controls";
import { commandIn, keys } from "../keys/keys";
import { h } from "../pages/ui";
import { ToolPointer } from "../pointers/pointer";
import { boardPointer } from "../pointers/when";
import type { DimensionDialog, EditResult, ImportedGraphics, ItemInfo, PasteMode, PcbDrawToolName, PcbTuneToolName, TextDialog, ZoneSettings } from "../protocol";
import type { ThemeController } from "../theme";
import { CANCEL, forSelection, inHand, TouchBar } from "../touch-bar";
import type { BoardView } from "../view";
import { RenumberPads } from "./renumber-pads";
import { ToolBar, type BarTool, type ToolFlyout } from "../collab/tool-bar";
import { tapText } from "../fingers";
import { customGrids, gridKey, gridLabel, gridOf, type GridSize } from "../grids";

const MM = 1e6;
const MIL = 25_400;

/** KiCad's grids for boards and footprints, in nm. */
export const GRIDS: { label: string; nm: number }[] = [
  ...[5, 2.5, 1, 0.5, 0.25, 0.2, 0.1, 0.05, 0.025, 0.01].map((mm) => ({ label: `${mm} mm`, nm: Math.round(mm * MM) })),
  ...[100, 50, 25, 20, 10, 5, 2.5, 2, 1].map((mil) => ({ label: `${mil} mil`, nm: Math.round(mil * MIL) })),
];

/** The drawing tool's (collab/drawing.ts), and the ones that are tools of their own. */
export type FootprintTool = Exclude<PcbDrawToolName, "via" | "viaStitch" | "viaStack" | "subGrid" | PcbTuneToolName> | "ruleArea" | "renumber" | "measure" | "deleteItems" | "barcode";
/** The one in use: adding a barcode is one click and a dialog, not a tool that stays. */
type ToolInUse = Exclude<FootprintTool, "barcode">;

const tools = (of: { tool: string; label: string; icon: IconName }[]) => of as BarTool<FootprintTool>[];

const RULE_AREA: BarTool<FootprintTool> = {
  tool: "ruleArea",
  label: "Draw Rule Areas",
  icon: "ruleArea",
};
const IMPORT: BarTool<FootprintTool> = {
  tool: "importGraphics",
  label: "Import Graphics…",
  icon: "importGraphics",
};
const CURVES: string[] = ["bezier", "ellipse", "ellipseArc"];
const GRAPHICS: (BarTool<FootprintTool> | ToolFlyout<FootprintTool>)[] = [
  ...tools(PCB_DRAW_TOOLS.filter((t) => !CURVES.includes(t.tool))),
  { label: "Draw Curves", of: tools(PCB_DRAW_TOOLS.filter((t) => CURVES.includes(t.tool))) },
  ...tools([PCB_BARCODE_TOOL, PCB_POINT_TOOL]),
];

/** The toolbar's: "lasso" is the selection tool too. */
type BarToolName = FootprintTool | "lasso";

const TOOLS: (BarTool<BarToolName> | ToolFlyout<BarToolName>)[][] = [
  [
    { tool: "", label: "Select", icon: "select" },
    { tool: "lasso", label: "Lasso Select", icon: "lasso" },
  ],
  [...tools(PCB_PAD_TOOLS), RULE_AREA],
  [...GRAPHICS, { label: "Modify Shapes", of: tools(PCB_SHAPE_EDIT_TOOLS) }, { label: "Draw Dimensions", of: tools(PCB_DIMENSION_TOOLS) }, IMPORT],
  tools([PCB_ANCHOR_TOOL]),
  [
    { tool: "deleteItems", label: "Delete Items", icon: "eraser" },
    { tool: "measure", label: "Measure Tool", icon: "measure" },
  ],
];

/** The tools whose commands start them, and may as well while another is in use. */
const KEYED_TOOLS = ["line", "arc", "circle", "polygon", "bezier", "text", "orthogonalDimension", "ruleArea", "importGraphics", "anchor", "deleteItems", "measure"] as const satisfies FootprintTool[];

/** One of the drawing tool's. */
const isDrawn = (tool: ToolInUse): tool is Exclude<ToolInUse, "" | "ruleArea" | "renumber" | "measure" | "deleteItems"> =>
  !["", "ruleArea", "renumber", "measure", "deleteItems"].includes(tool);

/** The rest are for the pointer what these tools of the board's are (pointers/when.ts); renumbering picks pads. */
const POINTER_TOOLS = { "": "select", ruleArea: "zone", measure: "measure", deleteItems: "deleteItems", renumber: "constrain" } as const;

/** F.Silkscreen: where KiCad's footprint editor draws at first. */
export const SILKSCREEN = 5;

/** What KiCad's clipboard has when items of a footprint, or of a board, were copied: this footprint takes them. A whole
 *  footprint goes in the library. */
const ITEMS = /^\s*\((kicad_pcb\b|footprint\s+"clipboard:)/;

export interface FootprintToolsDeps {
  client: CoreClient;
  view: BoardView;
  /** null: a library to look at. */
  session: CollabSession | null;
  themes: ThemeController;
  stage: HTMLElement;
  /** Under the canvas: the canvas's element, the toolbar's, and the hint's. */
  canvas: HTMLElement;
  bar: HTMLElement;
  hint: HTMLElement;
  painters: ((ctx: CanvasRenderingContext2D) => void)[];
  /** A footprint is shown, and it can be edited. */
  editable(): boolean;
  presence(state: PresenceState): void;
  redraw(): void;
  status(text: string): void;
  onSelection(items: ItemInfo[]): void;
  onGrid(label: string): void;
  onTool(tool: FootprintTool): void;
  /** New graphics go on @a layer. */
  onLayer(layer: number): void;
  /** The selection's properties, for the keyboard. */
  focusProperties(): void;
  /** The corners table of the selected polygon. */
  editCorners(): void;
  padTable(): void;
}

export class FootprintTools {
  tool: ToolInUse = "";
  grid: GridSize = [0, 0];
  private lastGrid: GridSize | null = null;
  readonly select: SelectMoveTool;
  readonly drawing: PcbDrawingTool;
  readonly measure: MeasureTool;
  readonly deleteItems: DeleteItems;
  readonly renumber: RenumberPads;
  readonly padDialog: PadDialog;
  readonly pads: PadActions;
  readonly ruleArea: ZoneDrawTool;
  readonly textDialog: TextPropertiesDialog;
  readonly dimensionDialog: DimensionPropertiesDialog;
  readonly imageDialog: ReferenceImagePropertiesDialog;
  readonly barcodeDialog: BarcodePropertiesDialog;
  readonly outlinesDialog: OutlinesDialog;
  private readonly angles: LineAngleSetting;
  private readonly angleChoice: HTMLElement;
  readonly importDialog: ImportGraphicsDialog;
  readonly zoneDialog: ZonePropertiesDialog;
  /** Mirror, Swap, Modify Shapes, and Create from Selection. */
  readonly commands: BoardCommands;
  /** What the pointer over the canvas shows. */
  readonly toolPointer: ToolPointer;
  /** The pad being edited as graphic shapes, or "". */
  editedPad = "";
  /** What the next rule area is like: the last one. */
  private areaSettings: ZoneSettings | null = null;
  private readonly edits: ToolSession;
  private readonly points: PointEditor;
  /** What a command that asks for points wants clicked, in place of the tool's hint. */
  private readonly steps: StepHint;
  private readonly picker: PointPicker;
  private readonly arrows: ArrowKeys;
  private readonly bar: ToolBar<BarToolName>;
  private readonly menu: PopupMenu;
  private readonly hintText = h("span", { className: "draw-hint-text" });
  private readonly hintActions = h("div", { className: "draw-hint-actions" });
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
    this.edits = edits;
    this.select = new SelectMoveTool(client, view, edits, d.canvas, {
      onSelection: (_kiids, _info, items) => {
        d.onSelection(items);
        this.toolPointer?.refresh();
      },
      onDescribe: status,
      onMessage: status,
      onBox: () => {
        d.redraw();
        this.toolPointer?.refresh();
      },
      onHold: () => this.toolPointer?.refresh(),
      onGroup: () => this.syncHint(),
      onProperties: () => void this.properties(),
      onHover: (w) => d.presence({ cursor: { x: Math.round(w.x), y: Math.round(w.y) } }),
      onContextMenu: (world, css) => void this.openMenu(world, css).catch((e) => status(String(e))),
    });
    this.arrows = new ArrowKeys({
      view,
      grid: () => this.grid,
      mode: () => {
        if (this.tool || this.picker.picking || this.select.keyboardDragging) return "pointer";
        return this.select.selection.length && d.editable() ? "nudge" : "pan";
      },
      selection: this.select.nudged,
    });
    this.menu = new PopupMenu(d.canvas);
    this.points = new PointEditor(client, edits, () => this.toolPointer?.refresh());
    this.steps = new StepHint(d.canvas, () => {
      this.syncHint();
      this.toolPointer?.refresh();
    });
    this.picker = new PointPicker(client, view, this.steps);
    // (The drawing tool's own calls go through whether or not they are edits: it isn't in use where nothing can be edited)
    this.angles = new LineAngleSetting(client);
    this.angleChoice = this.angles.control();
    this.drawing = new PcbDrawingTool(client, "fp", { ...edits, beginDrag: (fn) => session!.beginDrag(fn) }, d.canvas, this.angles, {
      onState: (s) => {
        hint.sync(s);
        this.toolPointer?.refresh();
        if (s.layer !== undefined) d.onLayer(s.layer);
        // Esc with nothing in progress ends KiCad's tool: back to selecting
        if (!s.tool && isDrawn(this.tool)) this.use("");
      },
      flippedView: () => view.mirrored,
      onMessage: status,
      onSelection: () => void this.select.refresh(),
      onDialog: (dialog, submit) =>
        dialog.kind === "dimension" ? this.dimensionDialog.ask(dialog as DimensionDialog, submit) : this.textDialog.ask(dialog as TextDialog, submit),
    });
    const hint = new DrawingHint(this.drawing, stage, () => view.layers);
    this.measure = new MeasureTool(client, "fp", { onEnd: () => this.tool === "measure" && this.use(""), onMessage: status });
    this.deleteItems = new DeleteItems({
      deletable: (at) => client.request("sharedcopper.select.v1.Deletable", at ? { x: at.x, y: at.y } : {}),
      remove: async (kiid) => {
        const r = await edits.edit(() => client.request("sharedcopper.edit.v1.Delete", { kiids: [kiid] }));
        return r.ok ? undefined : `Can't delete: ${r.error}`;
      },
      status,
    });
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
    const dialogs = { client, session: edits, status };
    this.textDialog = new TextPropertiesDialog(dialogs);
    this.dimensionDialog = new DimensionPropertiesDialog(dialogs);
    this.imageDialog = new ReferenceImagePropertiesDialog(dialogs);
    this.barcodeDialog = new BarcodePropertiesDialog({
      ...dialogs,
      pick: (kind, prompt) => this.picker.pick(kind, prompt),
      activeLayer: async () => (await client.request("sharedcopper.pcbdraw.v1.State", {})).layer ?? SILKSCREEN,
      select: (kiids) => this.select.select(kiids),
    });
    this.outlinesDialog = new OutlinesDialog("board", { ...dialogs, select: (kiids) => this.select.select(kiids) });
    this.importDialog = new ImportGraphicsDialog({
      target: "board",
      client,
      status,
      activeLayer: async () => (await client.request("sharedcopper.pcbdraw.v1.State", {})).layer ?? SILKSCREEN,
      place: async (graphics) => {
        await this.start("importGraphics", { at: this.place(), import: graphics });
        return this.drawing.state.ok ? "" : (this.drawing.state.error ?? "Could not place the graphics.");
      },
    });
    // (A rule area can keep things off any layer; a copper zone, which some footprints have, is on copper)
    this.zoneDialog = new ZonePropertiesDialog({
      client,
      layers: (s) => view.layers.filter((l) => (s.ruleArea ? l.kind !== "object" : l.kind === "copper")),
      footprintEditor: true,
    });
    const layers = () => drawableLayers(view.layers);
    const copperLayers = () => view.layers.filter((l) => l.kind === "copper");
    const activeLayer = () => this.drawing.state.layer ?? SILKSCREEN;
    this.commands = new BoardCommands({
      editor: "fp",
      client,
      session: edits,
      tool: this.select,
      picker: this.picker,
      hint: this.steps,
      status,
      copperLayers,
      activeLayer,
      startTool: (name) => void this.setTool(name),
      editCorners: () => d.editCorners(),
      dialogs: new BoardCommandDialogs({
        zoneDialog: this.zoneDialog,
        layers,
        copperLayers,
        activeLayer,
        selectedLayer: () => selectedLayer(this.select.selectedItems, layers()),
        newZone: () => this.newArea(),
        footprintEditor: true,
      }),
    });
    this.ruleArea = new ZoneDrawTool(client, view, { ...edits, color: session?.color ?? "" }, this.angles, {
      newZoneSettings: () => this.askArea(),
      onState: (_s, message) => {
        if (message) status(message);
        this.syncHint();
      },
      onCreated: () => status("Rule area added"),
      onContextMenu: (_world, css) => this.areaMenu(css),
    });
    const pads = { ...dialogs, footprintEditor: true };
    this.padDialog = new PadDialog(pads);
    this.pads = new PadActions(pads);
    this.bar = new ToolBar(d.bar, "fp", TOOLS, stage, (t) => {
      if (!t || t === "lasso") this.select.lasso = !!t;
      void this.setTool(t === "lasso" ? "" : t).then(() => this.sync());
    });
    d.hint.setAttribute("aria-live", "polite");
    d.hint.append(this.hintText, this.angleChoice, this.hintActions);
    d.painters.push(
      (ctx) => this.select.box && paintSelectionBox(ctx, view, this.select.box, stage.dataset.theme === "light"),
      (ctx) => this.renumber.paint(ctx),
      (ctx) => this.ruleArea.paint(ctx),
    );
    d.canvas.addEventListener("pointerenter", () => (this.over = true));
    d.canvas.addEventListener("pointerleave", () => (this.over = false));
    view.tool = this.select;
    this.toolPointer = new ToolPointer(d.canvas, d.themes, "pcb", (mods) => {
      const { tool, select, points, drawing } = this;
      return boardPointer({
        mods,
        box: select.box && select.boxMods,
        holding: select.holding,
        tool: isDrawn(tool) ? "draw" : POINTER_TOOLS[tool as keyof typeof POINTER_TOOLS],
        draw: drawing.tool,
        drawing: drawing.inProgress,
        handle: points.hovered || points.dragging,
        picking: this.picker.picking,
        readOnly: false,
        panning: view.panning,
      });
    });
    view.onPanning = () => this.toolPointer.refresh();
    const touchBar = new TouchBar(d.canvas, () => {
      if (!d.editable() || this.tool || this.picker.picking) return null;
      if (this.select.keyboardDragging) return [...inHand("fp", ["rotateCcw", "flip"]), CANCEL];
      if (!this.select.selection.length) return null;
      return forSelection("fp", ["rotateCcw", "flip"], () => this.openMenu(this.select.pointer, view.lowerMiddle(), true));
    });
    this.toolPointer.onRefresh = () => touchBar.refresh();
  }

  /** Before the first footprint is shown. */
  async init(grid: number) {
    await this.d.client.request("sharedcopper.select.v1.Configure", { platform: platformName() });
    // (KiCad's footprint editor's own defaults)
    await this.d.client.request("sharedcopper.viewer.v1.Configure", { snap: { pads: true, tracks: false, graphics: true, allLayers: false, guides: false } });
    await this.angles.init();
    await this.setGrid([grid, grid]);
    await this.setLayer(SILKSCREEN);
  }

  /** Make @a layer the active one: new graphics go on it, and what is being drawn moves to it. */
  async setLayer(layer: number) {
    if (this.d.session) return void (await this.drawing.setLayer(layer));
    await this.d.client.request("sharedcopper.pcbdraw.v1.Layer", { layer });
    this.d.onLayer(layer);
  }

  // ---- The tool in use

  /** Start @a tool, or with "" go back to selecting. The one in use ends as in KiCad: a renumbering under way is done.
   *  @a at: where the pointer is, a drawing tool's first point when its key starts it. */
  async setTool(tool: FootprintTool, at?: { x: number; y: number }) {
    if (tool === this.tool && tool !== "renumber" && tool !== "importGraphics") return;
    if (tool && tool !== "measure" && !this.d.editable()) return;
    if (tool === "importGraphics") return this.importDialog.open();
    if (tool === "barcode") {
      await this.end();
      return this.barcodeDialog.add();
    }
    if (tool === "renumber") {
      await this.end();
      if (!(await this.renumber.ask()) || !this.d.editable()) return;
      this.use("renumber");
      return this.renumber.start();
    }
    // (The anchor goes where a click says)
    await this.start(tool, { at: tool === "anchor" ? undefined : at });
  }

  private async start(tool: ToolInUse, opts: { at?: { x: number; y: number }; import?: ImportedGraphics }) {
    await this.end();
    this.use(tool);
    if (tool === "measure") await this.measure.start();
    else if (tool === "deleteItems") await this.select.select([]);
    else if (isDrawn(tool)) {
      if (isShapeEditTool(tool)) await this.select.select([]);
      await this.drawing.setTool(tool, opts);
    }
  }

  private async end() {
    const was = this.tool;
    this.picker.cancel();
    if (this.select.keyboardDragging) await this.select.cancel();
    if (!was) return;
    if (was === "measure") await this.measure.stop();
    else if (was === "deleteItems") await this.deleteItems.stop();
    else if (was === "renumber") await this.renumber.finish();
    else if (was === "ruleArea") await this.ruleArea.cancel();
    else await this.drawing.stop();
    this.use("");
  }

  private use(tool: ToolInUse) {
    this.tool = tool;
    this.d.view.tool = tool === "" ? this.select : isDrawn(tool) ? this.drawing : this[tool];
    this.sync();
  }

  /** The hint's Done. */
  private async done() {
    if (!this.tool) {
      this.select.lasso = false;
      this.sync();
    } else if (this.tool === "renumber") await this.renumber.finish();
    else await this.setTool("");
  }

  private sync() {
    const editable = this.d.editable();
    this.bar.sync(this.tool || (this.select.lasso ? "lasso" : ""), (t) => t === "" || t === "lasso" || t === "measure" || editable);
    this.d.onTool(this.tool);
    this.toolPointer.refresh();
    this.syncHint();
  }

  /** The hint over the canvas: what the tool in use does now, and its keys as buttons (the drawing tool has its own). */
  private hint(): { text: string; actions: Record<string, () => unknown> } | null {
    const done = { Done: () => this.done() };
    const closes = (this.ruleArea.state?.points?.length ?? 0) > 2;
    switch (this.tool) {
      case "renumber":
        return {
          text: `Renumber Pads: Click pads or drag over them. Next: ${this.renumber.next}. Click a numbered pad again to free its number.`,
          actions: { Cancel: () => this.renumber.cancel(), ...done },
        };
      case "deleteItems":
        return { text: DELETE_HINT, actions: done };
      case "measure":
        return { text: "Measure Tool: Click or drag. Hold Shift for 45° steps. Esc clears the ruler.", actions: done };
      case "ruleArea":
        if (!this.ruleArea.drawing) return { text: "Draw Rule Areas: Click the first corner (opens Rule Area Properties)", actions: done };
        return {
          text: `Draw Rule Areas: Click the next corner${closes ? "; to finish, double-click[, press {fp.drawFinish},] or click the first corner" : ""}`,
          actions: {
            "Delete Last Point": () => this.ruleArea.undoCorner(),
            ...(closes && { "Close Outline": () => this.ruleArea.finish() }),
            Cancel: () => this.ruleArea.cancel(),
          },
        };
      case "":
        if (this.select.group) return { text: insideGroup(this.select.group), actions: { "Leave Group": () => this.select.leaveGroup() } };
        if (!this.editedPad) return this.select.lasso ? { text: LASSO_HINT, actions: done } : null;
        return {
          text: "Editing a pad as graphic shapes. Draw, move, or delete copper shapes. Shapes that touch the pad become part of it.",
          actions: { "Finish Pad Edit": () => this.editPad() },
        };
      default:
        return null;
    }
  }

  private syncHint() {
    const now = this.steps?.shown ? null : this.hint();
    this.d.hint.hidden = !now;
    this.angleChoice.hidden = this.tool !== "ruleArea";
    if (now) {
      const text = tapText(now.text);
      if (this.hintText.textContent !== text) this.hintText.textContent = text;
      // (The same buttons stay, one of them may have the keyboard)
      const labels = Object.keys(now.actions);
      if ([...this.hintActions.children].map((b) => b.textContent).join() !== labels.join()) {
        this.hintActions.replaceChildren(...labels.map((text) => h("button", { type: "button", text, onclick: () => void this.hint()?.actions[text]?.() })));
      }
    }
    this.d.redraw();
  }

  /** Another footprint is shown, or it changed, or whether it can be edited did. */
  async refresh() {
    const editable = this.d.editable();
    this.select.pointEditor = editable ? this.points : null;
    await this.syncEditedPad((await this.d.client.request("sharedcopper.fplibdoc.v1.EditedPad", {})).pad);
    if (!editable && this.tool && this.tool !== "measure") {
      if (this.tool === "renumber") this.renumber.cancel();
      else await this.setTool("");
    }
    this.sync();
    await this.select.refresh();
  }

  /** Another footprint is on the canvas: what was under way on the one before is over. */
  shown() {
    this.picker.cancel();
    this.renumber.cancel();
    if (this.tool && this.tool !== "measure") void this.setTool("");
  }

  /** Another footprint is about to be shown: a pad being edited as shapes gets them. */
  async leave() {
    if (this.editedPad && this.d.editable()) await this.editPad();
  }

  async setGrid(g: GridSize) {
    // (the first is the editor's own start)
    if (this.grid[0] && gridKey(g) !== gridKey(this.grid)) this.lastGrid = this.grid;
    this.grid = g;
    await this.d.client.request("sharedcopper.viewer.v1.SetGrid", { size: g, origin: [0, 0], snap: true, visible: true });
    this.d.onGrid(this.grids().find((o) => o.key === gridKey(g))?.label ?? gridLabel(g));
  }

  /** KiCad's sizes, and the user's own. */
  grids() {
    return [...GRIDS.map((g) => ({ key: String(g.nm), label: g.label })), ...customGrids().map((g) => ({ key: gridKey(g), label: gridLabel(g) }))];
  }

  private async nextGrid(by: 1 | -1) {
    const all = this.grids();
    const i = all.findIndex((g) => g.key === gridKey(this.grid));
    // (one just taken out of the list is in no place there: from the start, or the end)
    const next = all[i < 0 ? (by > 0 ? 0 : all.length - 1) : (i + by + all.length) % all.length];
    await this.setGrid(gridOf(next.key)!);
  }

  // ---- What is selected

  /** The selected item's own dialog, if it has one: what the menu calls it, and how it opens. */
  private get dialog(): [label: string, open: (kiid: string) => Promise<unknown>] | null {
    const { selectedItems: items } = this.select;
    if (items.length !== 1 || !this.d.editable()) return null;
    const { class: c } = items[0];
    if (c === "PAD") return ["Pad Properties…", (k) => this.padDialog.open(k)];
    if (c === "PCB_TEXTBOX") return ["Text Box Properties…", (k) => this.textDialog.open(k)];
    if (c === "PCB_TABLE" || c === "PCB_TABLECELL") return ["Table Properties…", (k) => this.textDialog.open(k)];
    if (TEXT_CLASSES.has(c)) return ["Text Properties…", (k) => this.textDialog.open(k)];
    if (DIMENSION_CLASSES.has(c)) return ["Dimension Properties…", (k) => this.dimensionDialog.open(k)];
    if (c === REFERENCE_IMAGE_CLASS) return ["Reference Image Properties…", (k) => this.imageDialog.open(k)];
    if (c === BARCODE_CLASS) return ["Barcode Properties…", (k) => this.barcodeDialog.open(k)];
    if (c === "ZONE") return ["Rule Area Properties…", (k) => this.openArea(k)];
    return null;
  }

  /** E, a double click: the item's dialog, or else the panel. */
  async properties() {
    const { dialog, select } = this;
    if (dialog) await dialog[1](select.selectedItems[0].kiid);
    else if (select.selectedItems.length) this.d.focusProperties();
  }

  // ---- Rule areas

  /** What a new rule area starts with: the last one's settings. */
  private async newArea(): Promise<ZoneSettings> {
    const { settings } = await this.d.client.request("sharedcopper.zone.v1.Defaults", { layer: this.drawing.state.layer ?? SILKSCREEN });
    return { ...settings, ruleArea: true, ...this.areaSettings };
  }

  /** A new rule area's settings, before its first corner (KiCad's order). */
  private async askArea(): Promise<ZoneSettings | null> {
    let chosen: ZoneSettings | null = null;
    await this.zoneDialog.ask(await this.newArea(), async (s) => {
      chosen = s;
      return "";
    });
    if (chosen) this.areaSettings = { ...(chosen as ZoneSettings), name: "" };
    return chosen;
  }

  private async openArea(kiid: string) {
    const { client } = this.d;
    const { info } = await client.request("sharedcopper.zone.v1.Info", { kiid });
    if (!info) return;
    await this.zoneDialog.ask(info.settings, async (settings) => {
      const r = await this.edits.edit(() => client.request("sharedcopper.zone.v1.SetSettings", { kiid, settings, refill: false }));
      return r.ok ? "" : (r.error ?? "Could not change the area.");
    });
  }

  private areaMenu(at: { x: number; y: number }) {
    const actions = this.hint()?.actions ?? {};
    this.menu.open({
      at,
      label: "Rule Area",
      items: [...Object.keys(actions).map((id) => ({ id, label: id })), "separator", ...this.angles.menuItems()],
      onChoose: (id) => void (this.angles.choose(id) || actions[id]?.()),
    });
  }

  // ---- A pad as graphic shapes

  /** Edit Pad as Graphic Shapes, or without @a kiid Finish Pad Edit. */
  async editPad(kiid?: string) {
    await this.setTool("");
    const r = await this.edits.edit(() => this.d.client.request("sharedcopper.fplibdoc.v1.EditPad", kiid ? { kiid } : {}));
    if (!r.ok) this.d.status(r.error ?? "Could not edit the pad.");
    else if (kiid && r.layer !== undefined) await this.setLayer(r.layer);
    await this.syncEditedPad(r.pad ?? "");
    await this.select.refresh();
  }

  /** @a pad is the one being edited now (an undo, or someone else's edit, may have ended it). The rest is dimmed meanwhile. */
  private async syncEditedPad(pad: string) {
    if (pad === this.editedPad) return;
    this.editedPad = pad;
    this.sync();
    await this.d.client.request("sharedcopper.viewer.v1.Configure", { surface: "board", highContrast: pad ? "dimmed" : "normal" });
  }

  /** The selected pads. */
  private get padIds() {
    return this.select.selectedItems.filter((i) => i.class === "PAD").map((i) => i.kiid);
  }

  /** What can be done with what is selected, besides what every item takes. */
  actions(): [label: string, run: () => unknown][] {
    const ids = this.padIds;
    if (!this.d.editable()) return [];
    const { dialog } = this;
    if (!ids.length) {
      const { selectedItems: items } = this.select;
      const image = items.length === 1 && items[0].class === REFERENCE_IMAGE_CLASS ? items[0].kiid : null;
      return [
        ...(dialog ? [[dialog[0], () => this.properties()] as [string, () => unknown]] : []),
        ...(image ? [["Convert to Outlines…", () => this.outlinesDialog.open(image)] as [string, () => unknown]] : []),
      ];
    }
    const one = this.select.selection.length === 1;
    const paste: [string, () => unknown][] = this.pads.buffer ? [["Paste Default Pad Properties to Selected", () => this.pads.paste(ids)]] : [];
    if (!one) return paste;
    return [
      ["Pad Properties…", () => this.padDialog.open(ids[0])],
      ...(this.editedPad ? [] : ([["Edit Pad as Graphic Shapes", () => this.editPad(ids[0])]] as [string, () => unknown][])),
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
    const deletes = keys.is(e, "fp.delete");
    if (this.menu.isOpen || this.select.menu.isOpen || this.drawing.menu.isOpen) return false;
    // (Enter ends Renumber Pads)
    if (!(this.tool === "renumber" && e.key === "Enter") && this.arrows.key(e)) return true;
    if (this.picker.picking) {
      if (e.key === "Escape") this.picker.cancel();
      // (The selection's keys do nothing meanwhile)
      return e.key === "Escape" || deletes;
    }
    const starts = KEYED_TOOLS.find((t) => keys.is(e, `fp.${t}`));
    if (starts) {
      void this.setTool(starts, keys.atPointer(e) ? this.place() : undefined);
      return true;
    }
    if (keys.is(e, "fp.padEdit")) {
      void this.toggleEditPad();
      return true;
    }
    if (keys.is(e, "fp.gridLast")) {
      if (this.lastGrid) void this.setGrid(this.lastGrid).then(() => showChange("fp.gridNext"));
      return true;
    }
    if (keys.is(e, "fp.gridNext") || keys.is(e, "fp.gridPrevious")) {
      void this.nextGrid(keys.is(e, "fp.gridNext") ? 1 : -1).then(() => showChange("fp.gridNext"));
      return true;
    }
    if (this.tool) {
      const it = isDrawn(this.tool) ? this.drawing : this[this.tool];
      if ("key" in it && it.key(e)) return true;
      if (e.key === "Escape") void this.setTool("");
      // (The selection's keys do nothing meanwhile)
      return e.key === "Escape" || deletes;
    }

    const { select } = this;
    if (e.key === "Escape") {
      // (with nothing selected, Esc ends the lasso, as it ends the other tools)
      if (select.lasso && !select.selection.length && !select.group) void this.done();
      else void select.cancel();
      return true;
    }
    const editable = this.d.editable();
    const some = select.selection.length > 0 || this.over;
    const turn = keys.which(e, ["fp.rotateCcw", "fp.rotateCw", "fp.flip"]);
    if (turn) {
      if (editable && some) void (turn === "fp.flip" ? select.flipSelection() : select.rotateSelection(turn === "fp.rotateCw" ? -90 : 90));
      return true;
    }
    if (keys.is(e, "fp.swap")) {
      if (editable) void this.commands.command("swap");
      return true;
    }
    if (select.keyboardDragging) {
      const skips = e.key === "Tab" && this.steps.shown;
      if (skips) void select.skip();
      // (No undo of a move under way: Esc)
      return skips || keys.is(e, "edit.undo") || keys.is(e, "edit.redo");
    }
    if (keys.is(e, "fp.copy")) {
      // (With nothing to copy on the canvas, the footprint itself)
      if (!some) return false;
      void select.copySelection();
      return true;
    }
    if (keys.is(e, "fp.properties")) {
      void this.propertiesHere();
      return true;
    }
    if (!editable || !some) return false;
    if (groupingKey(select, e, "fp")) return true;
    if (keys.is(e, "fp.cut")) void select.cutSelection();
    else if (keys.is(e, "fp.duplicate")) void this.duplicate("duplicate");
    else if (keys.is(e, "fp.duplicateIncrement")) void this.duplicate("increment");
    else if (keys.is(e, "fp.move")) void select.moveFromKeyboard();
    else if (deletes) void select.deleteAtPointer();
    else return false;
    return true;
  }

  /** E: the selected item's properties, or those of the item under the pointer. */
  private async propertiesHere() {
    if (!this.select.selection.length && this.over) await this.pickAt(this.select.pointer);
    await this.select.settledSelection();
    await this.properties();
  }

  /** Ctrl+E: edit the selected pad (or the one under the pointer) as shapes, or finish that. */
  private async toggleEditPad() {
    if (!this.d.editable()) return;
    if (this.editedPad) return this.editPad();
    if (!this.select.selection.length && this.over) await this.pickAt(this.select.pointer);
    await this.select.settledSelection();
    const { selectedItems: items } = this.select;
    if (items.length === 1 && items[0].class === "PAD") await this.editPad(items[0].kiid);
    else this.d.status("Select a pad to edit as graphic shapes.");
  }

  // ---- KiCad's context menu

  /** Select what is at @a at, unless it is selected already. False: nothing is there. */
  private async pickAt(at: { x: number; y: number }) {
    const { items } = await this.d.client.request("sharedcopper.select.v1.Candidates", { x: at.x, y: at.y });
    const { selection } = this.select;
    if (items.length && !items.some((c) => selection.includes(c.group ?? c.uuid))) await this.select.select([items[0].group ?? items[0].uuid]);
    await this.select.settledSelection();
    return items.length;
  }

  private async openMenu(world: { x: number; y: number }, css: { x: number; y: number }, ofSelection = false) {
    const { select } = this;
    select.menu.cancel();
    const there = ofSelection ? 1 : await this.pickAt(world);
    if (!there && select.selection.length) await select.select([]);
    const editable = this.d.editable();
    const some = select.selection.length > 0;
    const commands = some && editable ? await this.commands.menus() : null;
    const items: MenuItem[] = [];
    const runs = new Map<string, () => unknown>();
    const add = (label: string, cmd: CommandId | "" | undefined, run: () => unknown, o: { danger?: boolean; submenu?: MenuItem[] } = {}) => {
      runs.set(label, run);
      items.push({ id: label, label, cmd: cmd || undefined, ...o });
    };
    const line = () => {
      if (items.length && items.at(-1) !== "separator") items.push("separator");
    };
    if (there > 1) {
      add("Select Other…", "", () => select.openClarificationAt(world, css));
      line();
    }
    if (some && editable) {
      items.push(...commands!.move);
      add("Rotate Counterclockwise", "fp.rotateCcw", () => select.rotateSelection(90));
      add("Rotate Clockwise", "fp.rotateCw", () => select.rotateSelection(-90));
      add("Change Side / Flip", "fp.flip", () => select.flipSelection());
      items.push(...commands!.transform);
      line();
      const own = this.dialog?.[0];
      for (const [label, run] of this.actions()) add(label, label === own ? "fp.properties" : label.startsWith("Edit Pad") ? "fp.padEdit" : "", run);
      line();
      items.push(...groupingMenu(select, "fp"), ...commands!.shape);
      line();
      add("Cut", "fp.cut", () => select.cutSelection());
    }
    if (some) {
      add("Copy", "fp.copy", () => select.copySelection());
      items.push(...(commands?.copy ?? [COPY_WITH_REFERENCE]));
    }
    if (editable) {
      add("Paste", "fp.paste", () => this.pasteFromMenu(world));
      if (some) {
        add("Duplicate", "fp.duplicate", () => this.duplicate("duplicate"));
        if (this.padIds.length) add("Duplicate and Increment", "fp.duplicateIncrement", () => this.duplicate("increment"));
        add("Delete", "fp.delete", () => select.deleteSelection(), { danger: true });
      }
      if (!some) {
        line();
        for (const t of PCB_PAD_TOOLS.slice(0, 1)) add(t.label, "", () => this.setTool(t.tool));
        const place = (label: string, of: BarTool<FootprintTool>[]) => {
          for (const t of of) runs.set(t.label, () => this.setTool(t.tool));
          items.push({ id: label, label, submenu: of.map((t) => ({ id: t.label, label: t.label, cmd: commandIn("fp", t.tool) })) });
        };
        place("Draw", [...tools(PCB_DRAW_TOOLS), ...tools([PCB_BARCODE_TOOL, PCB_POINT_TOOL]), RULE_AREA, IMPORT]);
        place("Draw Dimensions", tools(PCB_DIMENSION_TOOLS));
        add(PCB_ANCHOR_TOOL.label, "fp.anchor", () => this.setTool("anchor"));
        line();
        add("Pad Table…", "", () => this.d.padTable());
        add("Renumber Pads…", "", () => this.setTool("renumber"));
      }
    }
    if (this.editedPad && editable) {
      line();
      add("Finish Pad Edit", "fp.padEdit", () => this.editPad());
    }
    if (items.length) this.menu.open({ at: css, label: "Edit", items, onChoose: (id) => void (runGrouping(select, id) || (runs.get(id) ?? (() => this.commands.run(id, world)))()) });
  }

  private async pasteFromMenu(at: { x: number; y: number }) {
    await this.select.paste(at);
  }
}
