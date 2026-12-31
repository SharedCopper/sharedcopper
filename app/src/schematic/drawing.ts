// SPDX-License-Identifier: AGPL-3.0-or-later
//
// eeschema's drawing tools on the schematic: wires (W), buses (B), graphic lines (I), labels (L),
// global labels (Ctrl+L), hierarchical labels (H), net class directives, text (T), no-connect flags
// (Q), junctions (J) and wire-to-bus entries (Z). The tools themselves run in the core
// (core-harness/src/sch_drawing.h): where corners go in each line mode, where a wire ends, which
// junctions appear and which wires break or merge are eeschema's. This side passes the pointer, the
// clicks and the keys (End or a double click finishes, Backspace takes back a segment, / switches the
// corner, Shift+Space cycles the line mode, R / X / Y turn a label or bus entry before it is placed,
// Esc drops what is in progress and then the tool), and shows the label and text dialog eeschema
// opens before a label follows the pointer.
//
// Shapes and text boxes are drawn click by click (KiCad's EE_GRAPHIC_TOOL), each an edit of its own once it's done;
// others' edits go on meanwhile. A text box then asks for its text, and a table for its cells and lines. An image comes
// from the file picker, or dropped or pasted on the canvas.
//
// A wire chain or a label being placed holds back other people's edits until it is done (the
// session's drag), as a move does: the items in progress are not in the sheet yet.

import type { CoreClient } from "../client";
import type { CollabSession } from "../collab/session";
import { ARC_MODES } from "../collab/arc-modes";
import { Segmented } from "../collab/controls";
import { base64Of, pickImageFile } from "../collab/image-file";
import { MoveQueue } from "../collab/route";
import { TextPropertiesDialog } from "../collab/text-dialog";
import type { CommandId } from "../keys/commands";
import { keys } from "../keys/keys";
import { helpLink } from "../help";
import { askText } from "../library/text-dialog";
import { h } from "../pages/ui";
import type {
  DesignBlockPlacement,
  PcbArcMode,
  SchDrawResult,
  SchDrawSheetResult,
  SchDrawSource,
  SchDrawToolName,
  SchImagePick,
  SchLabelProps,
  SchLabelShape,
  SchShapeToolName,
  SchSheetDefaults,
  SchSheetProps,
  SchSymbolPick,
  TableControls,
} from "../protocol";

type Point = { x: number; y: number };

export interface DrawingEvents {
  /** The active tool or what is in progress changed (the toolbar follows). */
  onState?(s: SchDrawResult): void;
  onMessage?(text: string): void;
}

/** eeschema's names for the tools, their keys and the label each placement makes. */
export const DRAW_TOOLS: { tool: SchDrawToolName; label: string }[] = [
  { tool: "", label: "Select" },
  { tool: "wire", label: "Wire" },
  { tool: "bus", label: "Bus" },
  { tool: "busEntry", label: "Bus Entry" },
  { tool: "noConnect", label: "No Connect" },
  { tool: "junction", label: "Junction" },
  { tool: "label", label: "Label" },
  { tool: "classLabel", label: "Net Class Directive" },
  { tool: "ruleArea", label: "Rule Area" },
  { tool: "globalLabel", label: "Global Label" },
  { tool: "hierLabel", label: "Hierarchical Label" },
  { tool: "text", label: "Text" },
  { tool: "textBox", label: "Text Box" },
  { tool: "table", label: "Table" },
  { tool: "lines", label: "Lines" },
  { tool: "rectangle", label: "Rectangle" },
  { tool: "circle", label: "Circle" },
  { tool: "ellipse", label: "Ellipse" },
  { tool: "arc", label: "Arc" },
  { tool: "ellipseArc", label: "Elliptical Arc" },
  { tool: "bezier", label: "Bézier Curve" },
  { tool: "polygon", label: "Polygon" },
  { tool: "image", label: "Image" },
  { tool: "symbol", label: "Symbol" },
  { tool: "power", label: "Power Symbol" },
  { tool: "sheet", label: "Hierarchical Sheet" },
  { tool: "sheetPin", label: "Sheet Pin" },
];

/** Tools whose first click (or key) brings an item to place: a dialog or the chooser first. */
const LABEL_TOOLS: SchDrawToolName[] = ["label", "globalLabel", "hierLabel", "classLabel", "text", "symbol", "power"];

/** Drawn corner by corner, until End or a double click. */
export const isChain = (tool: SchDrawToolName) => tool === "wire" || tool === "bus" || tool === "lines" || tool === "ruleArea";

const SHAPE_TOOLS: readonly SchDrawToolName[] = ["rectangle", "circle", "ellipse", "arc", "ellipseArc", "bezier", "polygon", "textBox"] satisfies SchShapeToolName[];

/** Drawn click by click, each shape an edit of its own. */
export const isShape = (tool: SchDrawToolName): tool is SchShapeToolName => SHAPE_TOOLS.includes(tool);

/** The sheet dialog's defaults for a design block's sheet: its name, and a file the project doesn't have. */
export function blockSheet(name: string, defaults: SchSheetDefaults): SchSheetDefaults {
  const taken = new Set(defaults.files.map((f) => f.toLowerCase()));
  let file = `${name}.kicad_sch`;
  for (let n = 2; taken.has(file.toLowerCase()); n++) file = `${name}_${n}.kicad_sch`;
  return { ...defaults, name, file };
}

/** The keys that turn what is placed: whether they rotate it, and which way (counterclockwise, or mirrored vertically). */
const TURNS: readonly (readonly [id: CommandId, rotate: boolean, ccwOrVertical: boolean])[] = [
  ["sch.rotateCcw", true, true],
  ["sch.rotateCw", true, false],
  ["sch.mirrorH", false, false],
  ["sch.mirrorV", false, true],
];

export class SchematicDrawing {
  state: SchDrawResult = { ok: true, tool: "", drawing: false, step: 0, placing: false, lineMode: "90" };
  /** The last pointer position on the canvas (world nm). */
  pointer: Point = { x: 0, y: 0 };
  /** The label dialog (tests fill it in). */
  readonly dialog: LabelDialog;
  /** The sheet dialog (tests fill it in). */
  readonly sheetDialog: SheetDialog;
  /** eeschema's Table Properties. */
  readonly tableDialog: TextPropertiesDialog;
  /** eeschema's symbol chooser (power symbols only for P): the pick, or null (the page sets it). */
  chooseSymbol: ((power: boolean) => Promise<SchSymbolPick | null>) | null = null;
  /** The design block the next sheet starts as (placeBlockSheet()). */
  private block: { block: DesignBlockPlacement; keep: boolean } | null = null;
  /** Labels entered together: they follow the pointer one after another, and this one does now. */
  list: { at: number; all: SchLabelProps[] } | null = null;
  /** The session holds back others' edits while a line chain or a label is in progress. */
  private held = false;
  private readonly motions: MoveQueue;
  private snap = true;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly core: CoreClient,
    private readonly session: CollabSession,
    private readonly events: DrawingEvents = {},
  ) {
    this.dialog = new LabelDialog();
    this.sheetDialog = new SheetDialog();
    this.tableDialog = new TextPropertiesDialog({ client: core, session, status: (text) => this.events.onMessage?.(text), sheet: true });
    this.motions = new MoveQueue(async (p) => {
      this.core.notify("sharedcopper.schdraw.v1.Motion", { x: p.x, y: p.y, snap: this.snap });
    });
  }

  get active() {
    return this.state.tool !== "";
  }

  /** Make @a tool the active one ("" the selection tool); what was in progress is dropped. */
  setTool(tool: SchDrawToolName) {
    return this.serial(async () => {
      this.motions.clear();
      await this.motions.flush();
      const r = await this.core.request("sharedcopper.schdraw.v1.Tool", { tool });
      await this.release();
      this.block = null;
      this.list = null;
      this.once = false;
      this.publish(r);
      if (tool) this.core.notify("sharedcopper.schdraw.v1.Motion", { x: this.pointer.x, y: this.pointer.y, snap: true });
      return r;
    });
  }

  /** eeschema's line mode (Shift+Space cycles free, 90°, 45°). */
  setLineMode(lineMode: "free" | "90" | "45") {
    return this.serial(async () => this.publish(await this.core.request("sharedcopper.schdraw.v1.Configure", { lineMode })));
  }

  /** What the clicks of an arc are. */
  setArcMode(arcMode: PcbArcMode) {
    return this.serial(() => this.shape(() => this.core.request("sharedcopper.schdraw.v1.Configure", { arcMode })));
  }

  hover(world: Point, shift: boolean) {
    this.pointer = world;
    this.snap = !shift;
    if (this.active) this.motions.push(world);
  }

  /** A click (or a tap): start, add a corner, place, or end on a pin, wire or label. */
  click(world: Point, shift: boolean, double = false) {
    this.pointer = world;
    this.snap = !shift;
    return this.serial(() =>
      this.motions.step(async () => {
        // Where the pointer is first (a tap has no hover), then the click there
        this.core.notify("sharedcopper.schdraw.v1.Motion", { x: world.x, y: world.y, snap: !shift });
        const s = this.state;
        const at = { x: world.x, y: world.y, snap: !shift };
        if (isShape(s.tool)) {
          // (Both its clicks came before a double click, the second at the point the first one set)
          if (double && !(s.drawing && s.tool === "polygon")) return;
          await this.shape(() => this.core.request("sharedcopper.schdraw.v1.Click", { ...at, double }));
          return;
        }
        if (s.tool === "table" || s.tool === "image") {
          if (double) return;
          if (!s.placing) await (s.tool === "table" ? this.begin(world, !shift) : this.chooseImage(world, !shift));
          else if (s.tool === "table") await this.placeTable(world, !shift);
          else await this.after(await this.core.request("sharedcopper.schdraw.v1.Click", { ...at, double: false }));
          return;
        }
        const lines = isChain(s.tool);
        if (lines && !s.drawing) {
          if (!double) await this.begin(world, !shift);
          return;
        }
        if ((LABEL_TOOLS.includes(s.tool) || s.tool === "sheet") && !s.placing) {
          if (!double) await this.begin(world, !shift);
          return;
        }
        if (s.tool === "sheet") {
          await this.placeSheet(world, !shift);
          return;
        }
        if (lines || s.placing) {
          const r = await this.core.request("sharedcopper.schdraw.v1.Click", { x: world.x, y: world.y, snap: !shift, double });
          await this.after(r);
          return;
        }
        // No-connect flags, junctions, bus entries: one edit per click
        await this.session.edit(async () => {
          const r = await this.core.request("sharedcopper.schdraw.v1.Click", { x: world.x, y: world.y, snap: !shift, double });
          this.publish(r);
          if (r.message) this.events.onMessage?.(r.message);
          return { ok: r.ok, error: r.error, ops: r.ops ?? [] };
        });
      }),
    );
  }

  /** The tool's hotkey where the pointer is: eeschema starts drawing there at once. */
  async startAt(tool: SchDrawToolName, at: Point, props?: SchLabelProps | SchDrawSource) {
    await this.setTool(tool);
    if (isChain(tool) || tool === "sheet" || tool === "sheetPin" || LABEL_TOOLS.includes(tool))
      await this.serial(() => this.begin(at, true, props));
  }

  /** The sheet tool, for a sheet that starts as the design block @a block's: where it goes, then its dialog. @a keep:
   *  another one after each. */
  async placeBlockSheet(block: DesignBlockPlacement, keep: boolean) {
    await this.setTool("sheet");
    this.block = { block, keep };
  }

  /** An image file dropped at @a at: it is placed there. Or pasted: it follows the pointer from there until a click. */
  async placeImage(file: File, at: Point, drop: boolean) {
    await this.setTool("image");
    return this.serial(async () => {
      this.once = true;
      await this.beginImage(file, at, !drop);
      if (!this.state.placing) await this.leave();
      else if (drop) await this.after(await this.core.request("sharedcopper.schdraw.v1.Click", { x: at.x, y: at.y, snap: false, double: false }));
    });
  }

  /** A key while a drawing tool is active; true if taken. */
  key(e: KeyboardEvent): boolean {
    const s = this.state;
    if (keys.is(e, "sch.lineMode")) {
      const next = s.lineMode === "free" ? "90" : s.lineMode === "90" ? "45" : "free";
      void this.setLineMode(next);
      return true;
    }
    if (!this.active) return false;
    if (e.key === "Escape") {
      void this.cancel();
      return true;
    }
    if (s.drawing && keys.is(e, "sch.finish")) void this.finish();
    else if (s.drawing && keys.is(e, "sch.undoSegment")) void this.undoSegment();
    else if (s.tool === "arc" && keys.is(e, "sch.arcMode")) {
      const i = ARC_MODES.findIndex((m) => m.mode === s.arcMode);
      void this.setArcMode(ARC_MODES[(i + 1) % ARC_MODES.length].mode);
    } else if (s.drawing && keys.is(e, "sch.posture")) void this.switchPosture();
    // (KiCad's Ctrl+Z drops the shape under way, not what was drawn before)
    else if (s.drawing && isShape(s.tool) && keys.is(e, "edit.undo")) void this.cancel();
    else {
      const turns = s.placing || s.tool === "busEntry" ? TURNS : s.unfolding ? TURNS.slice(0, 2) : [];
      const turn = turns.find(([id]) => keys.is(e, id));
      if (!turn) return false;
      const [, rotate, ccwOrVertical] = turn;
      void this.serial(async () => this.publish(await this.core.request("sharedcopper.schdraw.v1.Transform", { rotate, ccwOrVertical })));
    }
    return true;
  }

  /** What is drawn ends where it is. */
  finish() {
    const finish = () => this.core.request("sharedcopper.schdraw.v1.Finish", {});
    return this.serial(async () => (isShape(this.state.tool) ? this.shape(finish) : this.after(await finish())));
  }

  /** Take back the last segment, or the last step of a shape. */
  undoSegment() {
    return this.serial(async () => this.publish(await this.core.request("sharedcopper.schdraw.v1.UndoSegment", {})));
  }

  /** The corner the other way, or the arc the other way around. */
  switchPosture() {
    return this.serial(async () => this.publish(await this.core.request("sharedcopper.schdraw.v1.Posture", {})));
  }

  /** Esc: drop what is in progress, else end the tool. */
  cancel() {
    return this.serial(async () => {
      this.motions.clear();
      await this.motions.flush();
      const r = await this.core.request("sharedcopper.schdraw.v1.Cancel", {});
      await this.release();
      this.list = null;
      this.publish(r);
      // (A pasted image ends the tool with it)
      if (this.once && r.tool) await this.leave();
      return r;
    });
  }

  // ---- Internals

  /** The tool ends with the image that was dropped or pasted. */
  private once = false;

  /** Back to the Select tool, within a serial step. */
  private async leave() {
    this.once = false;
    this.publish(await this.core.request("sharedcopper.schdraw.v1.Tool", { tool: "" }));
  }

  /** One step of a shape tool: the shape it finished, if it did, is one edit. A text box asks for its text first. */
  private async shape(step: () => Promise<SchDrawResult>) {
    let r!: SchDrawResult;
    const run = (request: () => Promise<SchDrawResult>) =>
      this.session.edit(async () => {
        r = await request();
        this.publish(r);
        return { ok: r.ok, error: r.error, ops: r.ops ?? [] };
      });
    await run(step);
    if (r.needProps) {
      const text = await askText("New Text Box");
      await run(() => this.core.request("sharedcopper.schdraw.v1.Props", text === null ? null : { text }));
    }
    if (!r.ok && r.error) this.events.onMessage?.(r.error);
  }

  /** The table tool's second click: its size, then its properties; Cancel drops it. */
  private async placeTable(world: Point, snap: boolean) {
    const r = await this.core.request("sharedcopper.schdraw.v1.Click", { x: world.x, y: world.y, snap, double: false });
    this.publish(r);
    if (!r.needProps || !r.dialog) return;
    let placed: SchDrawResult | null = null;
    await this.tableDialog.ask(r.dialog, async (controls) => {
      const p = await this.core.request("sharedcopper.schdraw.v1.Props", { controls: controls as TableControls });
      if (p.ok) placed = p;
      return p.ok ? "" : (p.error ?? "Couldn't place the table. Close this and draw it again.");
    });
    await this.after(placed ?? (await this.core.request("sharedcopper.schdraw.v1.Props", null)));
  }

  /** The image tool's first click: which file; then it follows the pointer. */
  private async chooseImage(at: Point, snap: boolean) {
    const file = await pickImageFile();
    if (file) await this.beginImage(file, at, snap);
  }

  private async beginImage(file: File, at: Point, snap: boolean) {
    const image = await base64Of(file).catch(() => null);
    if (image === null) this.events.onMessage?.(`Couldn't read ${file.name}. Choose a PNG, JPEG, or BMP image.`);
    else await this.begin(at, snap, { image, name: file.name });
  }

  /**
   * The sheet tool's second click: the sheet takes its size there, then eeschema's sheet dialog;
   * what the dialog refuses keeps it open with the reason (a file the hierarchy has offers to link
   * the sheet to it, as eeschema asks), Cancel drops the sheet.
   */
  private async placeSheet(world: Point, snap: boolean) {
    const r = (await this.core.request("sharedcopper.schdraw.v1.Click", { x: world.x, y: world.y, snap, double: false })) as SchDrawSheetResult;
    this.publish(r as SchDrawResult);
    if (!r.needProps || !r.defaults) return;
    let error = "";
    let props: SchSheetProps | null = null;
    const block = this.block?.block;
    const defaults = block ? blockSheet(block.name, r.defaults) : r.defaults;
    for (;;) {
      props = await this.sheetDialog.ask(defaults, props, error);
      if (!props) {
        const c = await this.core.request("sharedcopper.schdraw.v1.Cancel", {});
        await this.release();
        this.publish(c);
        return;
      }
      const placed = await this.core.request("sharedcopper.schdraw.v1.SheetPlace", block ? { ...props, block } : props);
      if (placed.ok) {
        await this.after(placed);
        if (this.block && !this.block.keep) void this.setTool("");
        return;
      }
      error = placed.error ?? "The sheet cannot be placed.";
    }
  }

  private async begin(at: Point, snap: boolean, props?: SchLabelProps | SchSymbolPick | SchImagePick | SchDrawSource) {
    // In the session's queue: others' edits wait from here until the chain or the label is done
    const start = async (p: Point, q?: typeof props) => {
      let r!: SchDrawResult;
      await this.session.beginDrag(async () => {
        r = await this.core.request("sharedcopper.schdraw.v1.Begin", { x: p.x, y: p.y, snap, props: q });
        return r.drawing || r.placing ? { ok: true } : { ok: false, error: r.needProps ? "the label's properties first" : (r.error ?? "nothing started") };
      });
      this.held = r.drawing || r.placing;
      return r;
    };
    let r = await start(at, props);
    const tool = this.state.tool;
    if (r.needProps && (tool === "symbol" || tool === "power")) {
      // eeschema's symbol chooser first; then the symbol follows the pointer
      const pick = (await this.chooseSymbol?.(tool === "power")) ?? null;
      if (!pick) {
        this.publish(r);
        return;
      }
      r = await start(at, pick);
    } else if (r.needProps) {
      // eeschema's label (or text) dialog first; then the label follows the pointer
      const text = tool === "text" ? await askText("Add Text") : null;
      const entered = tool === "text" ? (text === null ? null : [{ text }]) : await this.dialog.ask(tool, r.defaults ?? {});
      if (!entered) {
        this.publish(r);
        return;
      }
      this.list = entered.length > 1 ? { at: 0, all: entered } : null;
      r = await start(at, { ...entered[0], source: props && "source" in props ? props.source : undefined });
      if (!r.placing) this.list = null;
      if (r.message && !r.placing) this.events.onMessage?.(r.message);
    }
    this.publish(r);
    if (!r.ok && r.error) this.events.onMessage?.(r.error);
    else if (tool === "sheetPin" && r.message) this.events.onMessage?.(r.message);
  }

  /** After a click or End: when the chain or the label is done, its ops go out as one edit. */
  private async after(r: SchDrawResult) {
    this.publish(r);
    if (r.message) this.events.onMessage?.(r.message);
    if (r.drawing || r.placing) {
      // A placement that goes on (the next unit, another copy): this click's commit goes out now,
      // and others' edits wait again for the next one
      if (this.held && r.ops?.length) {
        await this.session.endDrag(async () => ({ ok: r.ok, error: r.error, ops: r.ops ?? [] }));
        await this.session.beginDrag(async () => ({ ok: true }));
      }
      return;
    }
    if (this.held) {
      this.held = false;
      await this.session.endDrag(async () => ({ ok: r.ok, error: r.error, ops: r.ops ?? [] }));
    }
    if (this.once) await this.leave();
    const { list } = this;
    if (!list) return;
    if (r.ok && ++list.at < list.all.length) await this.begin(this.pointer, this.snap, list.all[list.at]);
    else this.list = null;
  }

  private async release() {
    if (!this.held) return;
    this.held = false;
    await this.session.endDrag(async () => ({}) as Record<string, never>);
  }

  private publish(r: SchDrawResult) {
    if (r.ok) this.state = r;
    this.events.onState?.(this.state);
    return r;
  }

  /** One step at a time, in order (a click waits for the previous one's answer). */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }
}

const GLOBAL_SHAPES: [SchLabelShape, string][] = [
  ["input", "Input"],
  ["output", "Output"],
  ["bidirectional", "Bidirectional"],
  ["tristate", "Tri-state"],
  ["passive", "Passive"],
];

const FLAG_SHAPES: [SchLabelShape, string][] = [
  ["dot", "Dot"],
  ["round", "Round"],
  ["diamond", "Diamond"],
  ["rectangle", "Rectangle"],
];

const TITLES: Partial<Record<SchDrawToolName, string>> = {
  label: "Add Label",
  globalLabel: "Add Global Label",
  hierLabel: "Add Hierarchical Label",
  classLabel: "Add Net Class Directive",
};

/**
 * eeschema's label dialog for a new label, cut to what a placement needs: the text (a label's net
 * name), the shape of a global or hierarchical label or a directive's flag, a directive's net class.
 * Several labels are entered one on each line, or pasted so.
 * Everything else (font, size, fields) is the label's properties afterwards.
 */
export class LabelDialog {
  readonly dialog: HTMLDialogElement;
  private readonly title: HTMLHeadingElement;
  private readonly textRow: HTMLDivElement;
  readonly text: HTMLTextAreaElement;
  private readonly note: HTMLParagraphElement;
  private readonly shapeRow: HTMLDivElement;
  private readonly classRow: HTMLDivElement;
  readonly netclass: HTMLInputElement;
  private readonly error: HTMLDivElement;
  private shapes: Segmented<SchLabelShape> | null = null;
  private tool: SchDrawToolName = "label";

  constructor() {
    const d = (this.dialog = document.createElement("dialog"));
    d.id = "sch-label-dialog";
    d.className = "place-dialog";
    d.setAttribute("aria-labelledby", "sch-label-dialog-title");
    const form = document.createElement("form");
    form.method = "dialog";
    const head = document.createElement("div");
    head.className = "dialog-head";
    this.title = document.createElement("h3");
    this.title.id = "sch-label-dialog-title";
    head.append(this.title, helpLink("textMarkup", "bus names, markup, and variables"));
    const body = document.createElement("div");
    body.className = "dlg-stack";
    this.text = h("textarea", { id: "sch-label-text", rows: "1", autocomplete: "off", spellcheck: "false", "aria-describedby": "sch-label-note" });
    this.note = h("p", { className: "dlg-note", id: "sch-label-note", role: "status" });
    this.textRow = h("div", { className: "entry" }, h("label", { htmlFor: "sch-label-text", text: "Label" }), h("div", { className: "entry-box" }, this.text), this.note);
    this.text.addEventListener("input", () => this.count());
    // Enter is OK here, as in a field of one line
    this.text.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      form.requestSubmit();
    });
    this.shapeRow = document.createElement("div");
    this.shapeRow.className = "dlg-row";
    const classEntry = labelledInput("sch-label-netclass");
    classEntry.label.textContent = "Net class";
    this.classRow = classEntry.row;
    this.netclass = classEntry.input;
    body.append(this.textRow, this.shapeRow, this.classRow);
    this.error = document.createElement("div");
    this.error.className = "dlg-error";
    this.error.setAttribute("role", "alert");
    const actions = document.createElement("div");
    actions.className = "dlg-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => d.close("cancel"));
    const ok = document.createElement("button");
    ok.type = "submit";
    ok.className = "primary-btn";
    ok.textContent = "OK";
    actions.append(cancel, ok);
    form.append(head, body, this.error, actions);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (this.tool !== "classLabel" && !this.names().length) {
        this.error.textContent = "Enter a label.";
        this.text.focus();
        return;
      }
      d.close("ok");
    });
    // Enter on a shape chip submits too, as it does in the text field (a chip is a button)
    form.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.target as HTMLElement).closest("[role=radio]")) {
        e.preventDefault();
        form.requestSubmit();
      }
    });
    d.append(form);
    // Keep the page's shortcuts away from the dialog
    d.addEventListener("keydown", (e) => e.stopPropagation());
    document.body.append(d);
  }

  private names() {
    return this.text.value
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  }

  private count() {
    const n = this.names().length;
    this.note.textContent = n > 1 ? `${n.toLocaleString("en-US")} labels. Each click places the next one.` : "For several labels, enter one per line (Shift+Enter), or paste a list.";
  }

  /** Show it for a new item of @a tool with eeschema's defaults; the labels entered, or null (cancelled). */
  ask(tool: SchDrawToolName, defaults: SchLabelProps): Promise<SchLabelProps[] | null> {
    this.tool = tool;
    this.title.textContent = TITLES[tool] ?? "Add Label";
    this.textRow.hidden = tool === "classLabel";
    this.classRow.hidden = tool !== "classLabel";
    this.text.value = defaults.text ?? "";
    this.count();
    this.netclass.value = defaults.netclass ?? "";
    this.error.textContent = "";
    const options = tool === "classLabel" ? FLAG_SHAPES : tool === "globalLabel" || tool === "hierLabel" ? GLOBAL_SHAPES : null;
    this.shapes = options ? new Segmented<SchLabelShape>("Shape", options, (defaults.shape as SchLabelShape) ?? options[0][0]) : null;
    this.shapeRow.replaceChildren(...(this.shapes ? [this.shapes.el] : []));
    this.shapeRow.hidden = !this.shapes;
    // (Esc closes without a return value: not the last one's)
    this.dialog.returnValue = "";
    this.dialog.showModal();
    (tool === "classLabel" ? this.netclass : this.text).focus();
    this.text.select();
    return new Promise((resolve) =>
      this.dialog.addEventListener(
        "close",
        () => {
          if (this.dialog.returnValue !== "ok") return resolve(null);
          const shape = this.shapes ? { shape: this.shapes.get() } : {};
          resolve(tool === "classLabel" ? [{ ...shape, netclass: this.netclass.value.trim() }] : this.names().map((text) => ({ ...shape, text })));
        },
        { once: true },
      ),
    );
  }
}

/**
 * eeschema's sheet dialog for a new hierarchical sheet, cut to what placing one needs: its name, its
 * file (a new file, or one of the project's sheet files, picked from the list: another instance of
 * that sheet) and its page number. A file the project already has is linked only after the inline
 * "Link" confirmation eeschema asks for.
 */
export class SheetDialog {
  readonly dialog: HTMLDialogElement;
  readonly name: HTMLInputElement;
  readonly file: HTMLInputElement;
  readonly page: HTMLInputElement;
  private readonly files: HTMLDivElement;
  private readonly filesRow: HTMLDivElement;
  private readonly error: HTMLDivElement;
  private readonly link: HTMLButtonElement;
  private linking = false;

  constructor() {
    const d = (this.dialog = document.createElement("dialog"));
    d.id = "sch-sheet-dialog";
    d.className = "place-dialog";
    d.setAttribute("aria-labelledby", "sch-sheet-dialog-title");
    const form = document.createElement("form");
    form.method = "dialog";
    const head = document.createElement("div");
    head.className = "dialog-head";
    const title = document.createElement("h3");
    title.id = "sch-sheet-dialog-title";
    title.textContent = "Sheet Properties";
    head.append(title);
    const body = document.createElement("div");
    body.className = "dlg-stack";
    const name = labelledInput("sch-sheet-name");
    name.label.textContent = "Sheet name";
    this.name = name.input;
    const file = labelledInput("sch-sheet-file");
    file.label.textContent = "File name";
    this.file = file.input;
    this.file.addEventListener("input", () => this.clearError());
    const page = labelledInput("sch-sheet-page");
    page.label.textContent = "Page number";
    this.page = page.input;
    this.filesRow = document.createElement("div");
    this.filesRow.className = "dlg-row sheet-files";
    const filesLabel = document.createElement("span");
    filesLabel.id = "sch-sheet-files-label";
    filesLabel.className = "dlg-note";
    filesLabel.textContent = "Or use a sheet file from this project:";
    this.files = document.createElement("div");
    this.files.className = "chips";
    this.files.setAttribute("role", "group");
    this.files.setAttribute("aria-labelledby", filesLabel.id);
    this.filesRow.append(filesLabel, this.files);
    body.append(name.row, file.row, this.filesRow, page.row);
    this.error = document.createElement("div");
    this.error.className = "dlg-error";
    this.error.setAttribute("role", "alert");
    const actions = document.createElement("div");
    actions.className = "dlg-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => d.close("cancel"));
    this.link = document.createElement("button");
    this.link.type = "button";
    this.link.textContent = "Link to This File";
    this.link.hidden = true;
    this.link.addEventListener("click", () => {
      this.linking = true;
      d.close("ok");
    });
    const ok = document.createElement("button");
    ok.type = "submit";
    ok.className = "primary-btn";
    ok.textContent = "OK";
    actions.append(cancel, this.link, ok);
    form.append(head, body, this.error, actions);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!this.file.value.trim()) {
        this.error.textContent = "A sheet must have a valid file name.";
        this.file.focus();
        return;
      }
      d.close("ok");
    });
    d.append(form);
    d.addEventListener("keydown", (e) => e.stopPropagation());
    document.body.append(d);
  }

  /**
   * Show it for the new sheet (eeschema's defaults, or what was entered before with why it was
   * refused); what was entered, or null (cancelled).
   */
  ask(defaults: SchSheetDefaults, before: SchSheetProps | null, error: string): Promise<SchSheetProps | null> {
    this.name.value = before?.name ?? defaults.name;
    this.file.value = before?.file ?? defaults.file;
    this.page.value = before?.page ?? defaults.page;
    this.error.textContent = error;
    // eeschema: "'<file>' already exists. Link '<file>' to this file?"
    this.link.hidden = !/already exists/.test(error);
    this.linking = false;
    this.files.replaceChildren(
      ...defaults.files.map((f) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "chip";
        b.textContent = f;
        b.addEventListener("click", () => {
          this.file.value = f;
          this.clearError();
          this.file.focus();
        });
        return b;
      }),
    );
    this.filesRow.hidden = !defaults.files.length;
    // (Esc closes without a return value: not the last one's)
    this.dialog.returnValue = "";
    this.dialog.showModal();
    (error ? this.file : this.name).focus();
    return new Promise((resolve) =>
      this.dialog.addEventListener(
        "close",
        () => {
          if (this.dialog.returnValue !== "ok") return resolve(null);
          const out: SchSheetProps = { name: this.name.value, file: this.file.value.trim(), page: this.page.value.trim() };
          if (this.linking) out.link = true;
          resolve(out);
        },
        { once: true },
      ),
    );
  }

  private clearError() {
    this.error.textContent = "";
    this.link.hidden = true;
  }
}

function labelledInput(id: string) {
  const row = document.createElement("div");
  row.className = "entry";
  const label = document.createElement("label");
  label.htmlFor = id;
  const input = document.createElement("input");
  input.id = id;
  input.type = "text";
  input.autocomplete = "off";
  input.spellcheck = false;
  const box = document.createElement("div");
  box.className = "entry-box";
  box.append(input);
  row.append(label, box);
  return { row, label, input };
}
