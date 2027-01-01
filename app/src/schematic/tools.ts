// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The schematic's editing tool: what a click, a long press, a drag or a box selects is eeschema's
// SCH_SELECTION_TOOL in the core (core-harness/src/sch_selection.h), asked once per UI event as
// eeschema's selection tool handles each mouse event; a drag of the selection is eeschema's Drag
// (the wires follow) or Move, by its "drag is move" preference; M and G start a move or a drag that
// follows the pointer until a click (Esc cancels); R / Shift+R rotate, X / Y mirror, Alt+S swaps, Delete deletes,
// Ctrl+Z / Ctrl+Y undo and redo this user's edits (R, X and Y also turn items while they move). The
// points of a shape, a sheet, a text box, an image, or a table that is selected (SCH_POINT_EDITOR,
// core-harness/src/sch_points.h) go where they are dragged. The
// drawing tools (wires, buses, labels, flags, junctions: drawing.ts) take the pointer and the keys while
// one is active; a click on a pin or a wire's end starts a wire there, as eeschema's does. Every change
// is a commit in the core, which makes it one op group of the schematic's collaboration session. The
// keys are eeschema's.

import type { CoreClient } from "../client";
import { TextClipboard } from "../clipboard";
import type { CommandId } from "../keys/commands";
import { keys } from "../keys/keys";
import type {
  EditResult,
  DesignBlockPlacement,
  DesignBlockRef,
  EnteredGroup,
  GroupAction,
  PasteAnnotations,
  SchAttribute,
  SchCommandName,
  SchCommandReply,
  SchDrawResult,
  SchDrawToolName,
  SchEditPoints,
  SchMoveKind,
  SchPointEvent,
  SchSelectionChoice,
  SchSelectionResult,
  SchSwapKind,
  SymArcEditMode,
} from "../protocol";
import { groupingKey, type GroupingState, type GroupingTool } from "../collab/groups";
import type { CollabSession } from "../collab/session";
import { PopupMenu, type MenuItem } from "../collab/menu";
import { DeleteItems } from "../collab/delete-items";
import { MoveQueue } from "../collab/route";
import { boxModsOf, clickModsOf, dragModsOf, extendOutline, LongClick, modsOf } from "../collab/tools";
import { saveBlob } from "../save-blob";
import type { Nudged } from "../arrows";
import type { BoardView, DragMode, ToolHandler } from "../view";
import { SchematicDrawing } from "./drawing";

type Point = { x: number; y: number };

export interface SchematicToolEvents {
  /** The selection changed (KIIDs on the sheet shown, their boxes). */
  onSelection?(r: SchSelectionResult): void;
  /** A click without a drag: what is there (for the item card, net highlight and cross-probing). */
  onClick?(world: Point, css: Point): void;
  /** A double click asked to enter a sheet. */
  onEnterSheet?(path: string): void;
  onMessage?(text: string): void;
  /** The pointer moved (world nm), for presence. */
  onPointer?(world: Point): void;
  /** A move or drag follows the pointer: from where it started to where the pointer is now (null: over). */
  onMoving?(from: Point, to: Point | null): void;
  /** The drawing tools' state changed (the active tool, a line or label in progress). */
  onDrawState?(s: SchDrawResult): void;
  /** `holding`, `box`, `handle` or the picker changed: what the pointer does here. */
  onHold?(): void;
  /** D: the datasheet of the selected symbol, or of the one under the pointer. */
  onDatasheet?(): void;
  /** U, V, or F: that field of the one symbol selected. */
  onField?(name: string): void;
  /** E, or a double click on something without a sheet or a group to enter. */
  onProperties?(): void;
  /** A right click, on what is selected now. */
  onMenu?(world: Point, css: Point): void;
}

/**
 * A tool of the page's own that takes the canvas's clicks instead of eeschema's selection (the
 * decoupling links' pick tool): clicks go to it, Esc cancels it, nothing is selected meanwhile.
 */
export interface SchematicPicker {
  click(world: Point, css: Point): void;
  hover?(world: Point): void;
  cancel(): void;
}

/** The tools whose commands start them where the pointer is, as eeschema's immediate actions. */
const KEYED_TOOLS = ["wire", "bus", "lines", "busEntry", "noConnect", "junction", "label", "globalLabel", "hierLabel", "text", "symbol", "power", "sheet"] as const satisfies SchDrawToolName[];

/** The commands that change nothing: someone who only watches has them too. */
export const READING_COMMANDS: ReadonlySet<string> = new Set<SchCommandName>([
  "selectConnection",
  "selectRows",
  "selectColumns",
  "selectTable",
  "selectAll",
  "unselectAll",
  "copyAsText",
  "exportTableCsv",
]);

/** Where nothing is (nm). */
const OFF_SHEET: Point = { x: -1e9, y: -1e9 };

/** Repeat Last Item's key: KiCad's on this platform. */

/** What Paste Special makes of the designators. */
export const PASTE_CHOICES: [PasteAnnotations, string][] = [
  ["unique", "New Designators"],
  ["keep", "Keep Designators"],
  ["remove", "Clear Designator Numbers"],
];

/** eeschema's keys to a symbol's fields. */
const FIELD_KEYS = { "sch.editReference": "Reference", "sch.editValue": "Value", "sch.editFootprint": "Footprint" } as const;

/** The commands on the selection, or on what is under the pointer. */
const EDIT_KEYS = [
  "sch.copy",
  "sch.cut",
  "sch.duplicate",
  "sch.copyText",
  "sch.selectAll",
  "sch.unselectAll",
  "sch.selectConnection",
  "sch.repeat",
  "sch.move",
  "sch.drag",
  "sch.rotateCcw",
  "sch.rotateCw",
  "sch.mirrorH",
  "sch.mirrorV",
  "sch.autoplace",
  "sch.properties",
  "sch.datasheet",
  "sch.editReference",
  "sch.editValue",
  "sch.editFootprint",
  "sch.delete",
] as const satisfies CommandId[];

export class SchematicTools implements ToolHandler, GroupingTool, GroupingState {
  /** eeschema's selection: KIIDs, sorted. */
  selection: string[] = [];
  boxes: [number, number, number, number][] = [];
  /** The group entered: clicks take its members one by one until it is left (Esc, or a click outside it). */
  group: EnteredGroup | null = null;
  groups = 0;
  loose = 0;
  grouped = false;
  /** The clarification menu (tests read its labels). */
  readonly menu: PopupMenu;
  /** Last pointer position (world nm): where keyboard actions act. */
  pointer: Point = { x: 0, y: 0 };
  /** The selection filter took everything at a click: its boxes (the page flashes them). */
  onRejected: ((categories: string[]) => void) | null = null;
  /** A move or drag that follows the pointer (M, G, or a drag of the selection). */
  moving: { kind: "key" | "drag" | "fixed"; what: SchMoveKind | "place"; moves: MoveQueue; began: Promise<boolean>; from: Point } | null = null;
  /** eeschema's drawing tools (drawing.ts). */
  readonly drawing: SchematicDrawing;
  /** After what follows the pointer is dropped: place another one (placeBlock()). */
  private again: (() => unknown) | null = null;
  /** The grid that what is selected keeps to, nm (null: the editor's). */
  selectionGrid: number | null = null;
  /** The items of `moving` follow the pointer (the core took them up). */
  holding = false;
  /** The modifiers the selection box in progress began with (modsOf), or null. */
  box: number | null = null;
  /** The points of what is selected. */
  points: SchEditPoints | undefined;
  /** One of them being dragged. */
  private dragged: { moves: MoveQueue; ending: boolean } | null = null;
  /** Which of them the pointer is over is asked one move at a time. */
  private readonly over: MoveQueue;
  private pickerNow: SchematicPicker | null = null;
  private readonly deleteItems = new DeleteItems({
    deletable: (at) => this.core.request("sharedcopper.schselect.v1.Deletable", at ? { x: at.x, y: at.y } : {}),
    remove: async (_, at) => {
      const r = await this.edit(async () => {
        await this.core.request("sharedcopper.schselect.v1.Deletable", { x: at.x, y: at.y, take: true });
        return this.core.request("sharedcopper.schedit.v1.Delete", { x: at.x, y: at.y });
      });
      return r.ok ? undefined : `Can't delete: ${r.error}`;
    },
    status: (text) => this.events.onMessage?.(text),
  });
  private readonly deleter: SchematicPicker = {
    hover: (at) => this.deleteItems.hover(at),
    click: (at) => void this.deleteItems.click(at),
    cancel: () => {
      if (this.pickerNow === this.deleter) this.picker = null;
      void this.deleteItems.stop();
    },
  };
  private readonly clipboard = new TextClipboard((text) => this.events.onMessage?.(text));

  private pressAt: { world: Point; css: Point; consumed: boolean; second: boolean } | null = null;
  private readonly longPress = new LongClick();
  private heldMods = 0;
  private areaMoves: MoveQueue | null = null;
  /** A drag from an empty place draws an outline around what to select, not a box. */
  lasso = false;
  /** The outline drawn so far: x, y, x, y, ... */
  private outline: number[] | null = null;

  constructor(
    private readonly core: CoreClient,
    private readonly view: BoardView,
    readonly session: CollabSession,
    host: HTMLElement,
    private readonly events: SchematicToolEvents = {},
  ) {
    this.menu = new PopupMenu(host);
    this.over = new MoveQueue(async (p) => {
      if (this.points && !this.dragged) this.notePoints((await this.point({ event: "motion", x: p.x, y: p.y, mods: p.mods ?? 0 })).points);
    });
    let tool = "";
    this.drawing = new SchematicDrawing(core, session, {
      onState: (s) => {
        // (KiCad selects what it drew: with the Select tool back, its points show)
        if (tool && !s.tool) void this.refresh();
        if (s.tool) this.notePoints(undefined);
        // (A drawing tool takes the canvas)
        if (s.tool) this.picker?.cancel();
        tool = s.tool;
        this.events.onDrawState?.(s);
      },
      onMessage: (text) => this.events.onMessage?.(text),
    });
    const track = (e: KeyboardEvent) => (this.heldMods = modsOf(e));
    window.addEventListener("keydown", track, true);
    window.addEventListener("keyup", track, true);
  }

  /** A page tool taking the clicks, or null. */
  get picker() {
    return this.pickerNow;
  }

  /** eeschema's Interactive Delete Tool has the clicks. */
  get deleting() {
    return this.pickerNow === this.deleter;
  }

  async toggleDeleting() {
    if (this.deleting) return this.deleter.cancel();
    if (this.session.locked) return;
    if (this.moving) await this.cancelMove();
    if (this.drawing.active) await this.drawing.setTool("");
    await this.select([]);
    this.picker = this.deleter;
  }

  set picker(p: SchematicPicker | null) {
    // (One at a time: the one before hears that it's over)
    if (p && this.pickerNow && this.pickerNow !== p) this.pickerNow.cancel();
    this.pickerNow = p;
    this.events.onHold?.();
  }

  // ---- Pointer input (view.ts ToolHandler)

  press(world: Point, css: Point, e: PointerEvent): Promise<boolean> {
    this.heldMods = modsOf(e);
    this.longPress.stop();
    this.pressAt = { world, css, consumed: false, second: e.detail >= 2 };
    if (!this.pressAt.second && !this.moving && !this.drawing.active && !this.picker) {
      const at = this.pressAt;
      this.longPress.start(e, () => this.longClick(at));
    }
    return Promise.resolve(false);
  }

  hover(world: Point, e: PointerEvent) {
    this.pointer = world;
    this.heldMods = modsOf(e);
    this.events.onPointer?.(world);
    this.drawing.hover(world, e.shiftKey);
    this.picker?.hover?.(world);
    if (this.moving?.kind === "key") {
      this.moving.moves.push(world);
      this.events.onMoving?.(this.moving.from, world);
    } else if (this.points && !this.dragged) this.over.push({ x: world.x, y: world.y, mods: this.heldMods });
  }

  /** Shift is held. */
  get shift() {
    return (this.heldMods & 1) !== 0;
  }

  /** The pointer is on a point, or drags one. */
  get handle() {
    return !!this.points?.hovered || !!this.dragged;
  }

  click(world: Point, css: Point, e: PointerEvent) {
    // Released after the long click's time: it is the long click, not a click
    const long = this.longPress.due(e);
    if (long) {
      const done = long();
      this.pressAt = null;
      return done;
    }
    this.longPress.stop();
    const at = this.pressAt;
    this.pressAt = null;
    // A move started from the keyboard drops where the pointer clicks
    if (this.moving?.kind === "key") {
      this.moving.moves.push(world);
      void this.finishMove();
      return;
    }
    if (!at || at.consumed || at.second) return;
    if (this.picker) {
      this.picker.click(world, css);
      return;
    }
    if (this.drawing.active) {
      void this.drawing.click(world, e.shiftKey);
      return;
    }
    const mods = clickModsOf(e);
    // (A point takes the click)
    if (this.points?.hovered) return;
    return this.step({ kind: "click", x: world.x, y: world.y, mods }, css, () =>
      this.core.request("sharedcopper.schselect.v1.Click", { x: world.x, y: world.y, mods }),
    ).then((r) => {
      // A click on a pin or a line end starts a wire (or bus, or line) there, as eeschema's does
      const a = r?.autostart;
      // (A finger is too wide to mean the pin)
      if (a && e.pointerType !== "touch") void this.drawing.startAt(a.tool, { x: a.x, y: a.y }, a.source ? { source: a.source } : undefined);
      else if (r && !r.pending) this.events.onClick?.(world, css);
    });
  }

  pressEnded() {
    this.longPress.stop();
    this.pressAt = null;
  }

  doubleClick(world: Point, e: MouseEvent) {
    this.longPress.stop();
    if (this.drawing.active) {
      void this.drawing.click(world, e.shiftKey, true);
      return;
    }
    const mods = modsOf(e);
    const css = this.view.worldToCss(world.x, world.y) ?? { x: 0, y: 0 };
    void this.step({ kind: "double", x: world.x, y: world.y, mods }, css, () =>
      this.core.request("sharedcopper.schselect.v1.DoubleClick", { x: world.x, y: world.y, mods }),
    ).then((r) => {
      if (r && "action" in r && r.action === "enterSheet" && r.sheet) this.events.onEnterSheet?.(r.sheet as string);
      else if (r && "action" in r && r.action === "properties") this.events.onProperties?.();
    });
  }

  contextMenu(world: Point, css: Point) {
    this.longPress.stop();
    if (this.moving || this.dragged || this.drawing.active || this.picker) return;
    this.pointer = world;
    const { x, y } = world;
    if (this.boxes.some(([left, top, w, h]) => x >= left && x <= left + w && y >= top && y <= top + h)) {
      this.events.onMenu?.(world, css);
      return;
    }
    void this.step({ kind: "click", x, y, mods: 0 }, css, () => this.core.request("sharedcopper.schselect.v1.Click", { x, y, mods: 0 })).then((r) => {
      if (r && !r.pending) this.events.onMenu?.(world, css);
    });
  }

  /** The left drag passed the threshold: eeschema's selection tool decides what it does. */
  async dragStart(_world: Point, e: PointerEvent, held = false): Promise<DragMode> {
    // The drag began after the long click's time: the long click takes the press
    const long = this.longPress.due(e);
    if (long) {
      const done = long();
      this.pressAt = null;
      await done;
      return "none";
    }
    this.longPress.stop();
    const at = this.pressAt;
    this.pressAt = null;
    if (!at || at.consumed || this.moving || this.dragged || this.drawing.active || this.picker) return "none";
    const start = at.world;
    const mods = dragModsOf(e, held);
    const finger = e.pointerType === "touch" && !held;
    if (!held && (await this.beginPoint(start, modsOf(e)))) return "item";
    const r = await this.step({ kind: "click", x: start.x, y: start.y, mods }, at.css, () =>
      this.core.request("sharedcopper.schselect.v1.DragStart", { x: start.x, y: start.y, mods }),
    );
    if (!r || r.pending || !("action" in r)) return "none";
    if (finger && r.action !== "move" && r.action !== "drag") return "pan";
    if (r.action === "area") {
      const outline = (this.outline = this.lasso ? [start.x, start.y] : null);
      this.areaMoves = new MoveQueue(async (p) => {
        this.publish(
          outline
            ? await this.core.request("sharedcopper.schselect.v1.Lasso", { points: outline, end: false })
            : await this.core.request("sharedcopper.schselect.v1.AreaMove", { x: p.x, y: p.y }),
        );
      });
      this.box = boxModsOf(e);
      this.events.onHold?.();
      return "box";
    }
    if (r.action === "move" || r.action === "drag") {
      this.beginMove(r.action, start, "drag");
      return "item";
    }
    return "none";
  }

  touchDrag() {
    if (this.moving?.kind === "key" || this.drawing.active || this.picker) return "aim";
    return this.selection.length && !this.session.locked ? "start" : "pan";
  }

  dragCancel() {
    return this.dragged ? this.cancelPoint() : this.cancelMove();
  }

  dragMove(world: Point) {
    this.pointer = world;
    this.events.onPointer?.(world);
    if (this.dragged && !this.dragged.ending) this.dragged.moves.push({ x: world.x, y: world.y, mods: this.heldMods });
    if (!this.moving || this.moving.kind === "fixed") return;
    this.moving.moves.push(world);
    this.events.onMoving?.(this.moving.from, world);
  }

  async dragEnd(world: Point) {
    if (this.dragged) return this.endPoint(world);
    if (this.moving?.kind !== "drag") return;
    this.moving.moves.push(world);
    await this.finishMove();
  }

  boxMove(_from: Point, to: Point) {
    if (this.outline && !extendOutline(this.view, this.outline, to)) return;
    this.areaMoves?.push({ x: to.x, y: to.y });
  }

  async boxEnd(_from: Point, to: Point) {
    const moves = this.areaMoves;
    const { outline } = this;
    this.areaMoves = null;
    this.outline = null;
    this.box = null;
    this.events.onHold?.();
    if (moves) {
      moves.clear();
      await moves.flush();
    }
    this.publish(
      outline
        ? await this.core.request("sharedcopper.schselect.v1.Lasso", { points: [...outline, to.x, to.y], end: true })
        : await this.core.request("sharedcopper.schselect.v1.AreaEnd", { x: to.x, y: to.y }),
    );
  }

  // ---- The points of what is selected

  private point(event: SchPointEvent) {
    return this.core.request("sharedcopper.schselect.v1.Points", event);
  }

  private notePoints(points: SchEditPoints | undefined) {
    this.points = points;
    this.events.onHold?.();
  }

  /** Take the point at @a at, if there is one. */
  private async beginPoint(at: Point, mods: number): Promise<boolean> {
    if (!this.points || this.session.locked) return false;
    this.over.clear();
    await this.over.flush();
    const here = { x: at.x, y: at.y, mods };
    this.notePoints((await this.point({ event: "motion", ...here })).points);
    if (!this.points?.hovered) return false;
    const down = this.session.beginDrag(() => this.point({ event: "down", ...here }));
    this.dragged = {
      ending: false,
      moves: new MoveQueue(async (p) => {
        await down;
        this.notePoints((await this.point({ event: "drag", x: p.x, y: p.y, mods: p.mods ?? 0 })).points);
      }),
    };
    this.events.onHold?.();
    return true;
  }

  private async endPoint(at: Point) {
    const p = this.dragged;
    if (!p || p.ending) return;
    const here = { x: at.x, y: at.y, mods: this.heldMods };
    p.moves.push(here);
    p.ending = true;
    await p.moves.flush();
    await this.session.endDrag(async () => {
      const r = await this.point({ event: "up", ...here });
      this.dragged = null;
      this.publish(r);
      return r;
    });
    this.events.onHold?.();
  }

  private async cancelPoint() {
    const p = this.dragged;
    if (!p || p.ending) return;
    p.ending = true;
    p.moves.clear();
    await p.moves.flush();
    await this.session.endDrag(async () => {
      const r = await this.point({ event: "cancel" });
      this.dragged = null;
      this.publish(r);
      return {} as Record<string, never>;
    });
    this.events.onHold?.();
  }

  /** KiCad's Create Corner and Remove Corner, at @a at. */
  corner(event: "add" | "remove", at: Point) {
    return this.edit(() => this.point({ event, x: at.x, y: at.y, mods: 0 }));
  }

  /** What can be done with a corner at @a at. */
  async cornersAt(at: Point) {
    if (this.points) this.notePoints((await this.point({ event: "motion", x: at.x, y: at.y, mods: 0 })).points);
    return this.points?.corners ?? { add: false, remove: false };
  }

  /** What an arc's points keep as they're dragged, from now on. */
  async setArcEditMode(mode: SymArcEditMode) {
    this.publish(await this.point({ event: "arcEdit", mode }));
  }

  // ---- Moves (eeschema's Move and Drag: SCH_MOVE_TOOL in the core)

  /**
   * Start a move (M) or drag (G, wires follow) of the selection, or the item at @a at, or split its wires there; or,
   * with @a begin, the move a paste or duplicate starts (what it pasted follows the pointer: "place").
   */
  beginMove(
    what: SchMoveKind | "place",
    at: Point,
    kind: "key" | "drag" | "fixed",
    begin?: () => Promise<SchSelectionResult & { error?: string; messages?: string[] }>,
    exact = false,
  ) {
    let resolveBegan!: (ok: boolean) => void;
    const began = new Promise<boolean>((r) => (resolveBegan = r));
    const moves = new MoveQueue(async (p) => {
      if (!(await began)) return;
      this.core.notify("sharedcopper.schedit.v1.MoveTo", { x: p.x, y: p.y, snap: !exact && !(this.heldMods & 1) });
    });
    this.moving = { kind, what, moves, began, from: at };
    void this.session
      .beginDrag(async () => {
        const r: SchSelectionResult & { error?: string; messages?: string[] } = begin
          ? await begin()
          : await this.core.request("sharedcopper.schedit.v1.MoveBegin", { kind: what === "place" ? "move" : what, x: at.x, y: at.y });
        if (r.ok) this.publish(r);
        for (const m of r.messages ?? []) this.events.onMessage?.(m);
        if (!r.ok && begin && r.error) this.events.onMessage?.(r.error);
        return { ok: r.ok, error: r.error };
      }, what === "place" ? undefined : () => this.core.request("sharedcopper.schedit.v1.MoveCancel", {}))
      .then((r) => {
        resolveBegan(r.ok);
        if (this.moving?.began !== began) return;
        if (r.ok) this.holding = true;
        else this.moving = null;
        this.events.onHold?.();
      });
    return began;
  }

  /**
   * M / G (or Break, Slice): the move or drag of the selection or the item under the pointer. Where that item is
   * ambiguous, eeschema's clarification menu first (nothing moves meanwhile), then the move of the
   * item picked, as the move tool's RequestSelection() does.
   */
  moveKey(what: SchMoveKind, at: Point, choice?: { choice: string; more: boolean }) {
    let pending: SchSelectionResult["pending"];
    void this.beginMove(what, at, "key", async () => {
      const r = await this.core.request("sharedcopper.schedit.v1.MoveBegin", { kind: what, x: at.x, y: at.y, ...choice });
      if (r.ok) return r;
      // Nothing under the pointer is no message (eeschema's M on empty space does nothing)
      pending = r.pending;
      return { ...r, error: undefined };
    }).then((began) => {
      if (began || !pending) return;
      const css = this.view.worldToCss(at.x, at.y) ?? { x: 0, y: 0 };
      this.clarify(pending, css, !!choice?.more, (id, more) => this.moveKey(what, at, { choice: id, more }));
    });
  }

  // ---- The clipboard (eeschema's Copy, Cut, Paste, Duplicate: core-harness/src/sch_clipboard.h)

  /** Ctrl+C / Ctrl+X: KiCad's clipboard text of the selection (or the item under the pointer) onto the clipboard. */
  copy(cut = false) {
    const at = this.pointer;
    const text = (async () => {
      if (!cut) {
        const r = await this.core.request("sharedcopper.schclip.v1.Copy", { x: at.x, y: at.y });
        if (!r.ok) this.events.onMessage?.(r.error ?? "Nothing to copy");
        return r.ok ? (r.text ?? null) : null;
      }
      let text: string | null = null;
      await this.edit(async () => {
        const r = await this.core.request("sharedcopper.schclip.v1.Cut", { x: at.x, y: at.y });
        text = r.text ?? null;
        return r;
      });
      return text;
    })();
    return this.clipboard.write(text);
  }

  /**
   * Ctrl+V: paste @a text (the clipboard's) where the pointer is; it follows the pointer to a click. @a annotations:
   * what becomes of the designators (Paste Special), or as Schematic Setup has it.
   */
  async paste(text?: string, annotations?: PasteAnnotations) {
    const content = await this.clipboard.read(text);
    if (!content) {
      this.events.onMessage?.("Nothing to paste");
      return;
    }
    await this.startPasteMove((at) => this.core.request("sharedcopper.schclip.v1.Paste", { text: content, x: at.x, y: at.y, annotations }));
  }

  /** Ctrl+Shift+V: ask what becomes of the designators in @a text, at the pointer. */
  pasteSpecial(text: string) {
    if (this.moving) return;
    this.menu.open({
      at: this.view.worldToCss(this.pointer.x, this.pointer.y) ?? { x: 0, y: 0 },
      label: "Paste Special",
      header: "Paste Special",
      items: PASTE_CHOICES.map(([id, label]) => ({ id, label })),
      onChoose: (id) => void this.paste(text, id as PasteAnnotations),
    });
  }

  /** Ctrl+D: eeschema's Duplicate of the selection (or the item under the pointer), following the pointer. */
  async duplicate() {
    await this.startPasteMove((at) => this.core.request("sharedcopper.schclip.v1.Duplicate", { x: at.x, y: at.y }));
  }

  /** Place a design block's sheet as a paste is placed; @a keep: another one after each, until Esc. */
  async placeBlock(block: DesignBlockPlacement, keep: boolean) {
    if (this.moving) return;
    // (set first: a click can drop it before the core has it)
    const again = keep ? () => this.placeBlock(block, keep) : null;
    this.again = again;
    const placed = await this.startPasteMove((at) => this.core.request("sharedcopper.schclip.v1.Block", { ...block, x: at.x, y: at.y }));
    if (!placed && this.again === again) this.again = null;
  }

  /** Import Graphics' items: held by the drawing's origin they follow the pointer; with @a at they are placed at once. */
  async placeGraphics(text: string, at: Point | null): Promise<string> {
    let error = "";
    const started = await this.startPasteMove(async (pointer) => {
      const r = await this.core.request("sharedcopper.schclip.v1.Graphics", { text, ...(at ?? pointer), byOrigin: !at });
      if (!r.ok) error = r.error ?? "";
      return r;
    }, at ? "fixed" : "key");
    if (!started) return error || "Finish the current move first.";
    if (at) await this.finishMove();
    return "";
  }

  private async startPasteMove(begin: (at: Point) => Promise<SchSelectionResult & { error?: string; messages?: string[] }>, kind: "key" | "fixed" = "key") {
    if (this.moving) return;
    // eeschema's paste leaves the drawing tool it was in
    if (this.drawing.active) await this.drawing.setTool("");
    const at = this.pointer;
    return this.beginMove("place", at, kind, () => begin(at));
  }

  /** The selection, for the arrow keys to move (arrows.ts): wires follow, as with G. */
  readonly nudged: Nudged = {
    take: async (at) => (!this.moving && !this.dragged ? this.beginMove("drag", at, "fixed", undefined, true) : false),
    to: (at) => this.moving?.moves.push(at),
    drop: () => this.finishMove(),
    cancel: () => this.cancelMove(),
  };

  /** Drop the moving items where they are. */
  async finishMove() {
    const m = this.moving;
    if (!m) return;
    const { again } = this;
    this.again = null;
    this.moving = null;
    this.holding = false;
    this.events.onHold?.();
    this.events.onMoving?.(m.from, null);
    await m.moves.flush();
    if (!(await m.began)) return;
    await this.session.endDrag(async () => {
      const r = await this.core.request("sharedcopper.schedit.v1.MoveEnd", {});
      this.publish(r);
      return r;
    });
    again?.();
  }

  async cancelMove() {
    const m = this.moving;
    if (!m) return;
    this.again = null;
    this.moving = null;
    this.holding = false;
    this.events.onHold?.();
    this.events.onMoving?.(m.from, null);
    m.moves.clear();
    await m.moves.flush();
    if (!(await m.began)) return;
    await this.session.endDrag(async () => {
      await this.core.request("sharedcopper.schedit.v1.MoveCancel", {});
      return {} as Record<string, never>;
    });
    this.publish(await this.core.request("sharedcopper.schselect.v1.Get", {}));
  }

  // ---- Keyboard (eeschema's keys)

  /** A key while the schematic is the active canvas; true if taken. */
  key(e: KeyboardEvent): boolean {
    if (this.dragged) {
      if (e.key === "Escape") void this.cancelPoint();
      return e.key === "Escape" || keys.is(e, "edit.undo") || keys.is(e, "edit.redo");
    }
    if (this.moving && e.key === "Escape") {
      void this.cancelMove();
      return true;
    }
    if (this.picker && e.key === "Escape") {
      this.picker.cancel();
      return true;
    }
    // What eeschema's move loop passes to the edit tool: the moving items turn, the move goes on
    const turn = this.moving && keys.which(e, ["sch.rotateCcw", "sch.rotateCw", "sch.mirrorH", "sch.mirrorV"]);
    if (turn) {
      const at = this.pointer;
      void this.moving!.began.then(async (ok) => {
        if (!ok) return;
        const r =
          turn === "sch.rotateCcw" || turn === "sch.rotateCw"
            ? await this.core.request("sharedcopper.schedit.v1.Rotate", { clockwise: turn === "sch.rotateCw", x: at.x, y: at.y })
            : await this.core.request("sharedcopper.schedit.v1.Mirror", { vertical: turn === "sch.mirrorV", x: at.x, y: at.y });
        this.publish(r);
      });
      return true;
    }
    if (keys.is(e, "sch.deleteItems")) {
      void this.toggleDeleting();
      return true;
    }
    // eeschema's Swap (during a move the moving items swap and the move goes on)
    if (keys.is(e, "sch.swap")) {
      if (this.moving) {
        const at = this.pointer;
        void this.moving.began.then(async (ok) => {
          if (ok) this.publish(await this.core.request("sharedcopper.schedit.v1.Swap", { kind: "swap", x: at.x, y: at.y }));
        });
      } else void this.swap("swap");
      return true;
    }
    if (!this.moving && this.drawing.key(e)) return true;
    if (!this.moving && !this.drawing.active && groupingKey(this, e, "sch")) return true;
    // The drawing tools' keys: the tool starts where the pointer is (a wire's first point, a label's
    // dialog, a flag placed), as eeschema's immediate actions; the key again while drawing clicks
    const tool = KEYED_TOOLS.find((of) => keys.is(e, `sch.${of}`));
    if (tool && !this.moving) {
      const s = this.drawing.state;
      if (s.tool === tool && (s.drawing || s.placing)) void this.drawing.click(this.pointer, false);
      else if (tool === "busEntry" || tool === "noConnect" || tool === "junction")
        void this.drawing.setTool(tool).then(() => this.drawing.click(this.pointer, false));
      else void this.drawing.startAt(tool, this.pointer);
      return true;
    }
    const does = (act: () => unknown) => (void act(), true);
    if (keys.is(e, "edit.undo")) return does(() => this.session.undo());
    if (keys.is(e, "edit.redo")) return does(() => this.session.redo());
    // KiCad's Ctrl+Space: what an arc keeps as its points are dragged
    if (this.points?.arcEditMode && keys.is(e, "sch.arcEditMode")) {
      const modes: SymArcEditMode[] = ["center", "endpoints", "angle"];
      void this.setArcEditMode(modes[(modes.indexOf(this.points.arcEditMode) + 1) % modes.length]);
      return true;
    }
    if (this.moving) return false;
    const at = this.pointer;
    const id = keys.which(e, EDIT_KEYS);
    switch (id) {
      // (Paste comes as the browser's paste event: pasteEvent())
      case "sch.copy":
      case "sch.cut":
        return does(() => this.copy(id === "sch.cut"));
      case "sch.duplicate":
        return does(() => this.duplicate());
      case "sch.copyText":
        return does(() => this.copyAsText());
      case "sch.selectAll":
        return does(() => this.command("selectAll"));
      case "sch.unselectAll":
        return does(() => this.command("unselectAll"));
      case "sch.selectConnection":
        return does(() => this.command("selectConnection"));
      case "sch.repeat":
        return does(() => this.repeat());
      case "sch.move":
      case "sch.drag":
        return does(() => this.moveKey(id === "sch.drag" ? "drag" : "move", at));
      case "sch.rotateCcw":
      case "sch.rotateCw":
        return does(() => this.rotate(id === "sch.rotateCw"));
      case "sch.mirrorH":
      case "sch.mirrorV":
        return does(() => this.mirror(id === "sch.mirrorV"));
      case "sch.autoplace":
        return does(() => this.command("autoplaceFields"));
      case "sch.properties":
        return does(() => this.events.onProperties?.());
      case "sch.datasheet":
        return does(() => this.events.onDatasheet?.());
      case "sch.editReference":
      case "sch.editValue":
      case "sch.editFootprint":
        return does(() => this.editField(FIELD_KEYS[id], at));
      case "sch.delete":
        // (The corner under the pointer goes first)
        return does(() => (this.points?.hovered && this.points.corners.remove ? this.corner("remove", at) : this.remove()));
      default:
        return false;
    }
  }

  // ---- Edits of the selection, or of what is under the pointer

  rotate(clockwise: boolean) {
    const { x, y } = this.pointer;
    return this.edit(() => this.core.request("sharedcopper.schedit.v1.Rotate", { clockwise, x, y }));
  }

  mirror(vertical: boolean) {
    const { x, y } = this.pointer;
    return this.edit(() => this.core.request("sharedcopper.schedit.v1.Mirror", { vertical, x, y }));
  }

  remove() {
    const { x, y } = this.pointer;
    return this.edit(() => this.core.request("sharedcopper.schedit.v1.Delete", { x, y }));
  }

  /**
   * A menu command, on the selection or what is under the pointer (@a at; null: from a panel, so nothing is); what
   * eeschema says goes to the status line.
   */
  async command(command: SchCommandName, at: Point | null = this.pointer) {
    const { drawing } = this;
    if (this.moving || this.dragged || drawing.state.drawing || drawing.state.placing) return null;
    if (drawing.active) await drawing.setTool("");
    const { x, y } = at ?? OFF_SHEET;
    let answer: { text?: string; follow?: boolean } | null = null;
    const ask = async () => {
      const r = await this.core.request("sharedcopper.schedit.v1.Command", { command, x, y });
      if (r.message) this.events.onMessage?.(r.message);
      if (r.ok) answer = r;
      return r;
    };
    if (!READING_COMMANDS.has(command)) await this.edit(ask);
    else {
      const r = await ask();
      this.publish(r);
      if (!r.ok && r.error) this.events.onMessage?.(r.error);
    }
    return answer as { text?: string; follow?: boolean } | null;
  }

  /** What a command that only reads answers; what it says instead goes to the status line. */
  private async ask(command: "netPatterns" | "datasheet" | "linkFile", at: Point, name?: string): Promise<SchCommandReply> {
    const r = await this.core.request("sharedcopper.schedit.v1.Command", { command, x: at.x, y: at.y, name });
    const text = r.message ?? (r.ok ? undefined : r.error);
    if (text) this.events.onMessage?.(text);
    return r;
  }

  /** Which names the selection's nets go by in the net class assignments, or null (the status line has why). */
  async netPatterns() {
    return (await this.ask("netPatterns", OFF_SHEET)).patterns ?? null;
  }

  /** Take the selected item's net out of its net chain: the parts that join it no longer do. */
  async leaveNetChain(chain: string) {
    let left: boolean | undefined;
    const r = await this.session.edit(async () => {
      const r = await this.core.request("sharedcopper.schchains.v1.Take", {});
      left = r.left;
      return r;
    });
    if (!r.ok) this.events.onMessage?.(r.error ?? "Could not change the net chain.");
    else this.events.onMessage?.(left ? `Removed from net chain ${chain}` : `Deleted net chain ${chain}: only one net was left in it`);
  }

  /** The selected pin is where its net chain starts (0) or ends (1). */
  async setNetChainEnd(end: 0 | 1, chain: string) {
    const r = await this.session.edit(() => this.core.request("sharedcopper.schchains.v1.SetEnd", { end }));
    this.events.onMessage?.(r.ok ? `Net chain ${chain} ${end ? "ends" : "starts"} at this pin now` : (r.error ?? "Could not change the net chain."));
  }

  /** The datasheet of the selected symbol, or of the one under the pointer. */
  async datasheet() {
    return (await this.ask("datasheet", this.pointer)).link ?? null;
  }

  /** An embedded file that the selected item leads to. */
  async linkFile(name: string) {
    return (await this.ask("linkFile", OFF_SHEET, name)).file ?? null;
  }

  /** Edit a field of the symbol selected; with nothing selected, of the one under the pointer. */
  private async editField(name: string, at: Point) {
    if (!this.selection.length) {
      const css = this.view.worldToCss(at.x, at.y) ?? { x: 0, y: 0 };
      const r = await this.step({ kind: "click", x: at.x, y: at.y, mods: 0 }, css, () =>
        this.core.request("sharedcopper.schselect.v1.Click", { x: at.x, y: at.y, mods: 0 }),
      );
      if (!r || r.pending) return;
    }
    this.events.onField?.(name);
  }

  /** eeschema's Repeat Last Item: a symbol follows the pointer, anything else is placed beside the last one. */
  async repeat() {
    const r = await this.command("repeat");
    if (r?.follow) await this.startPasteMove((at) => this.core.request("sharedcopper.schedit.v1.Command", { command: "repeatSymbol", ...at }));
  }

  /** The selection's text on the clipboard. */
  copyAsText() {
    return this.clipboard.write(this.command("copyAsText").then((r) => r?.text ?? null));
  }

  /** The table the selected cells are in, as a CSV file. */
  async downloadTable() {
    const r = await this.command("exportTableCsv");
    if (r?.text) saveBlob(new Blob([r.text], { type: "text/csv" }), "table.csv");
  }

  /** eeschema's Group Items, Ungroup Items, Add to Group and Remove from Group, on the selection. */
  async editGroup(action: GroupAction) {
    if (this.moving) return null;
    const kiids = [...this.selection];
    const r = await this.session.edit(() => this.core.request("sharedcopper.schedit.v1.Group", { action, kiids }));
    if (!r.ok) {
      this.events.onMessage?.(r.error ?? "Could not change the group.");
      return r;
    }
    if (r.notice) this.events.onMessage?.(r.notice);
    await this.select(r.kiids ?? []);
    return r;
  }

  /** The items @a kiids were saved as @a block: their group is linked to it. */
  async linkBlock(kiids: string[], block: DesignBlockRef) {
    const r = await this.session.edit(() => this.core.request("sharedcopper.schedit.v1.Group", { action: "block", kiids, name: `${block.lib}:${block.name}` }));
    if (!r.ok) this.events.onMessage?.(r.error ?? "The group could not be linked to the design block.");
    else await this.select(r.kiids ?? kiids);
  }

  /** Enter the selected group, as a double click on it does. */
  async enterGroup() {
    this.publish(await this.core.request("sharedcopper.schselect.v1.EnterGroup", {}));
  }

  /** Leave the group entered; it is selected then. */
  async leaveGroup() {
    this.publish(await this.core.request("sharedcopper.schselect.v1.LeaveGroup", {}));
  }

  /** Esc with nothing moving: clear the selection, or leave the group (true if there was a selection). */
  async cancel() {
    this.menu.cancel();
    const r = await this.core.request("sharedcopper.schselect.v1.Cancel", {});
    this.publish(r);
    return r.cleared === "selection";
  }

  /** Replace the selection (cross-probing, test hooks). */
  async select(kiids: string[]) {
    this.publish(await this.core.request("sharedcopper.schselect.v1.Set", { kiids }));
  }

  async refresh() {
    this.publish(await this.core.request("sharedcopper.schselect.v1.Get", {}));
  }

  /** eeschema's Swap (Alt+S), Swap Pins, Swap Pin Labels or Swap Unit Labels on the selection; why
   *  eeschema refused (its info bar's message) goes to the status line. */
  swap(kind: SchSwapKind) {
    const at = this.pointer;
    return this.edit(async () => {
      const r = await this.core.request("sharedcopper.schedit.v1.Swap", { kind, x: at.x, y: at.y });
      if (r.message) this.events.onMessage?.(r.message);
      return r;
    });
  }

  /** One of the Attributes menu's toggles on the selection. */
  toggleAttribute(name: SchAttribute) {
    const at = this.pointer;
    return this.edit(() => this.core.request("sharedcopper.schedit.v1.ToggleAttribute", { name, x: at.x, y: at.y }));
  }

  /** An edit through the collaboration session; the selection after it. */
  edit(fn: () => Promise<EditResult & SchSelectionResult>) {
    return this.session.edit(async () => {
      const r = await fn();
      this.publish(r);
      if (!r.ok && r.error) this.events.onMessage?.(r.error);
      return r;
    }, { at: this.pointer });
  }

  // ---- Internals

  private publish(r: SchSelectionResult) {
    if (!r.ok) return;
    this.selection = r.selection;
    this.boxes = r.boxes ?? [];
    this.selectionGrid = r.grid ?? null;
    this.group = r.group ?? null;
    this.groups = r.groups ?? 0;
    this.loose = r.loose ?? 0;
    this.grouped = !!r.grouped;
    this.notePoints(r.points);
    this.events.onSelection?.(r);
  }

  /** One selection step; the clarification menu replays it with the user's choice. */
  private async step<R extends SchSelectionResult>(
    replay: Omit<SchSelectionChoice, "choice" | "more">,
    css: Point,
    request: () => Promise<R>,
  ): Promise<R | null> {
    const r = await request();
    if (!r.ok) {
      this.events.onMessage?.(r.error ?? "selection failed");
      return null;
    }
    if (r.rejected?.length) this.onRejected?.(r.rejected);
    if (r.pending) {
      this.showMenu(r.pending, replay, css, false);
      return r;
    }
    this.publish(r);
    return r;
  }

  /** eeschema's clarification menu: the candidates (1–9), Select All (A), Show More Choices (M). */
  private showMenu(
    pending: NonNullable<SchSelectionResult["pending"]>,
    replay: Omit<SchSelectionChoice, "choice" | "more">,
    at: Point,
    more: boolean,
  ) {
    this.clarify(pending, at, more, (choice, showMore) => {
      void this.core.request("sharedcopper.schselect.v1.Choose", { ...replay, choice, more: showMore }).then((r) => {
        if (r.pending) {
          this.showMenu(r.pending, replay, at, true);
          return;
        }
        this.publish(r);
        if (replay.kind === "click") this.events.onClick?.({ x: replay.x, y: replay.y }, at);
      });
    });
  }

  /** The menu itself; @a choose gets a candidate's KIID, "all", or "" with more for the full list. */
  private clarify(
    pending: NonNullable<SchSelectionResult["pending"]>,
    at: Point,
    more: boolean,
    choose: (choice: string, more: boolean) => void,
  ) {
    const items: MenuItem[] = pending.candidates.map((c, i) => ({ id: c.kiid, label: c.text, key: i < 9 ? String(i + 1) : undefined }));
    items.push("separator", { id: "all", label: "Select All", key: "A" });
    if (pending.more && !more) items.push({ id: "more", label: "Show More Choices…", key: "M" });
    this.menu.open({
      at,
      label: "Clarify selection",
      items,
      onChoose: (id) => choose(id === "more" ? "" : id, more || id === "more"),
    });
  }

  private async longClick(at: { world: Point; css: Point; consumed: boolean }) {
    if (this.pressAt !== at) return;
    // eeschema: once the timer has fired, the release is not a click
    at.consumed = true;
    const mods = this.heldMods;
    await this.step({ kind: "disambiguate", x: at.world.x, y: at.world.y, mods }, at.css, () =>
      this.core.request("sharedcopper.schselect.v1.Disambiguate", { x: at.world.x, y: at.world.y, mods }),
    );
  }
}
