// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The symbol editor's canvas tools: eeschema's own in the core (core-harness/src/sym_tools.h), asked once per UI event,
// as the schematic's are (schematic/tools.ts). Selecting and copying work in every library, the rest only where it can be
// edited. A move, a paste, or a new pin or text follows the pointer until a click (or the drag's end); a shape is drawn
// click by click; an edit point of what is selected goes where it's dragged. Every edit is one group of the library's
// session. The keys are KiCad's.

import type { CoreClient } from "../client";
import { TextClipboard } from "../clipboard";
import { DialogShell } from "../collab/dialog-shell";
import { PopupMenu, type MenuItem } from "../collab/menu";
import { DeleteItems } from "../collab/delete-items";
import { MoveQueue } from "../collab/route";
import type { CollabSession } from "../collab/session";
import { boxModsOf, clickModsOf, dragModsOf, LongClick, modsOf } from "../collab/tools";
import type { CommandId } from "../keys/commands";
import { keys } from "../keys/keys";
import { ToolPointer } from "../pointers/pointer";
import { symbolPointer } from "../pointers/when";
import type { EditResult, PcbArcMode, SchSelectionChoice, SymArcEditMode, SymDrawKey, SymEditEvent, SymPin, SymShapeTool, SymToolEvent, SymToolReply } from "../protocol";
import type { ThemeController } from "../theme";
import { CANCEL, forSelection, inHand, TouchBar } from "../touch-bar";
import { ArrowKeys, type Nudged } from "../arrows";
import type { BoardView, DragMode, ToolHandler } from "../view";
import type { ItemAction } from "./item-panel";

type Point = { x: number; y: number };

/** What a click on the canvas does: selects (""), asks for a new pin or text, puts the anchor there, or draws a shape. */
export type SymbolTool = "" | "pin" | "text" | "anchor" | "deleteItems" | SymShapeTool;

const isShape = (tool: SymbolTool): tool is SymShapeTool => !["", "pin", "text", "anchor", "deleteItems"].includes(tool);

/** KiCad's grids for the symbol editor, in mils (N goes to the next). Pins stay on 50 mil, and text on 10 mil. */
export const GRIDS = [100, 50, 25, 10];
/** In nm. */
export const MIL = 25_400;

export interface SymbolToolsDeps {
  client: CoreClient;
  view: BoardView;
  /** The library's session (null: a library to look at). */
  session: CollabSession | null;
  themes: ThemeController;
  /** Where menus open: the canvas's box. */
  host: HTMLElement;
  /** The symbol shown can be edited. */
  editable(): boolean;
  /** Its pins and graphics can (a derived symbol's are its parent's). */
  ownEditable(): boolean;
  status(text: string): void;
  onSelection(r: SymToolReply): void;
  /** The pointer moved (world nm), for presence. */
  onPointer(world: Point): void;
  /** Items follow the pointer (instead of onPointer): from where they started to where it is now (null: over). */
  onMoving(from: Point, to: Point | null): void;
  /** Pin Properties for a pin (E, a double click), or for a new one; the values to set, or null. */
  pinDialog(reply: SymToolReply, isNew: boolean): Promise<Partial<SymPin> | null>;
  /** The text of a new text or text box, or null. */
  askText(title: string): Promise<string | null>;
  /** Another item's properties were asked for: they're in the panel. */
  onProperties(kiid: string): void;
  /** What a unit is called ("Unit B"). */
  unitName(unit: number): string;
  /** What the panel does with the selection, for the context menu. */
  actions(): Promise<ItemAction[]>;
  /** The tools' settings, as the core has them ("configure"). */
  onSettings(r: SymToolReply): void;
  /** The tool, or what it is drawing, changed. */
  onTool(): void;
}

/** What an edit still needs from the user. */
type Answer = { choice?: string; more?: boolean; anyway?: boolean };
type Begin = (at: Point, pick: Answer) => Promise<SymToolReply>;

export class SymbolTools implements ToolHandler {
  /** KiCad's selection: KIIDs, sorted, and their boxes (nm). */
  selection: string[] = [];
  boxes: [number, number, number, number][] = [];
  readonly menu: PopupMenu;
  /** What the pointer over the canvas shows. */
  readonly toolPointer: ToolPointer;
  /** Last pointer position (world nm): where keyboard actions act. */
  pointer: Point = { x: 0, y: 0 };
  /** The pointer is over the canvas. */
  over = false;
  /** Items that follow the pointer (M, a drag of the selection, or a paste; "fixed" ones are placed where they are). */
  moving: { kind: "key" | "drag" | "fixed"; moves: MoveQueue; began: Promise<boolean>; from: Point; ending: boolean } | null = null;
  /** ... and the core has them (M over nothing takes nothing up). */
  holding = false;
  /** A new pin or text on the pointer. */
  placing: { moves: MoveQueue; ending: boolean } | null = null;
  tool: SymbolTool = "";
  /** The shape tool has begun a shape. */
  drawing = false;
  /** How many of its points are placed. */
  placed = 0;
  arcMode: PcbArcMode = "center";
  /** The edit points of what is selected. */
  points: SymToolReply["points"];
  /** One of them being dragged. */
  dragged: { moves: MoveQueue; ending: boolean } | null = null;
  grid = 50 * MIL;
  private lastGrid: number | null = null;
  /** The grid that what is selected keeps to, nm (null: the editor's). */
  private selectionGrid: number | null = null;

  private readonly clipboard: TextClipboard;
  private readonly motions: MoveQueue;
  private toolKey = "";
  private pressAt: { world: Point; css: Point; consumed: boolean } | null = null;
  private readonly longPress = new LongClick();
  private heldMods = 0;
  private areaMoves: MoveQueue | null = null;
  /** The modifiers the selection box in progress began with (modsOf), or null. */
  private box: number | null = null;
  private asking = false;

  private readonly arrows: ArrowKeys;

  constructor(private readonly d: SymbolToolsDeps) {
    this.arrows = new ArrowKeys({
      view: d.view,
      grid: () => {
        // (A pin being placed keeps to 50 mil, as those selected)
        const g = this.tool === "pin" || this.placing ? 50 * MIL : this.tool || this.moving ? this.grid : (this.selectionGrid ?? this.grid);
        return [g, g];
      },
      mode: () => (this.tool || this.placing || this.moving ? "pointer" : this.selection.length && d.editable() ? "nudge" : "pan"),
      selection: this.nudged,
    });
    this.menu = new PopupMenu(d.host);
    this.clipboard = new TextClipboard(d.status);
    this.motions = new MoveQueue(async (p) => {
      if (this.points && !this.dragged) this.points = (await this.event({ op: "pointMotion", x: p.x, y: p.y, mods: p.mods ?? 0 })).points;
      this.toolPointer.refresh();
    });
    const track = (e: KeyboardEvent) => (this.heldMods = modsOf(e));
    window.addEventListener("keydown", track, true);
    window.addEventListener("keyup", track, true);
    d.host.addEventListener("pointerenter", () => (this.over = true));
    d.host.addEventListener("pointerleave", () => (this.over = false));
    this.toolPointer = new ToolPointer(d.host, d.themes, "schematic", (mods) =>
      symbolPointer({
        mods,
        box: this.box,
        holding: this.holding,
        tool: this.tool,
        placing: !!this.placing,
        handle: !!this.points?.hovered || !!this.dragged,
        panning: d.view.panning,
      }),
    );
    d.view.onPanning = () => this.toolPointer.refresh();
    const touchBar = new TouchBar(d.host, () => {
      if (!d.editable()) return null;
      if (this.moving?.kind === "key" || this.placing) return [...inHand("sym", ["rotateCcw", "mirrorH", "mirrorV"]), CANCEL];
      if (this.tool || !this.selection.length) return null;
      return forSelection("sym", ["rotateCcw", "mirrorH", "mirrorV"], () => this.openMenu(this.pointer, d.view.lowerMiddle(), true));
    });
    this.toolPointer.onRefresh = () => touchBar.refresh();
  }

  private event(e: SymToolEvent) {
    return this.d.client.request("sharedcopper.symtool.v1.Event", e);
  }

  /** Something is under way with the tool: a shape, or a pin or text on the pointer. */
  get busy() {
    return this.drawing || !!this.placing;
  }

  // ---- Pointer input (view.ts ToolHandler)

  press(world: Point, css: Point, e: PointerEvent): Promise<boolean> {
    this.heldMods = modsOf(e);
    this.longPress.stop();
    this.pressAt = { world, css, consumed: false };
    if (!this.moving && !this.tool) {
      const at = this.pressAt;
      this.longPress.start(e, () => this.longClick(at));
    }
    return Promise.resolve(false);
  }

  hover(world: Point, e: PointerEvent) {
    this.heldMods = modsOf(e);
    this.moved(world);
  }

  private moved(world: Point) {
    this.pointer = world;
    if (this.moving && !this.moving.ending && this.moving.kind !== "fixed") {
      this.moving.moves.push(world);
      this.d.onMoving(this.moving.from, world);
    } else this.d.onPointer(world);
    const at = { x: world.x, y: world.y };
    if (this.placing && !this.placing.ending) this.placing.moves.push(world);
    else if (this.dragged && !this.dragged.ending) this.dragged.moves.push({ ...at, mods: this.heldMods });
    else if (this.tool === "deleteItems") this.deleteItems.hover(at);
    else if (isShape(this.tool)) this.d.client.notify("sharedcopper.symtool.v1.Follow", { op: "drawMotion", ...at, mods: this.heldMods });
    else if (this.points) this.motions.push({ ...at, mods: this.heldMods });
  }

  async click(world: Point, css: Point, e: PointerEvent) {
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
    // (A tap has no hover before it)
    this.moved(world);
    if (this.moving) return this.moving.kind === "key" ? this.finishMove() : undefined;
    if (this.placing) return this.finishPlacing();
    const mods = modsOf(e);
    if (isShape(this.tool)) return this.drawClick(world, mods);
    if (!at || at.consumed) return;
    if (this.tool === "pin") return this.newPin();
    if (this.tool === "text") return this.newText();
    if (this.tool === "deleteItems") return this.deleteItems.click(world);
    if (this.tool === "anchor") return this.moveAnchor(world, !(mods & 1));
    // (An edit point takes the click)
    await this.motions.flush();
    if (this.points?.hovered) return;
    const picks = clickModsOf(e);
    await this.step({ kind: "click", x: world.x, y: world.y, mods: picks }, css, () => this.event({ op: "click", x: world.x, y: world.y, mods: picks }));
  }

  pressEnded() {
    this.longPress.stop();
    this.pressAt = null;
  }

  doubleClick(world: Point, e: MouseEvent) {
    this.longPress.stop();
    const mods = modsOf(e);
    // (Both its clicks came before it, the second at the point the first one set)
    if (this.drawing && (this.tool === "lines" || this.tool === "polygon")) return void this.drawClick(world, mods, true);
    if (this.moving || this.tool) return;
    const css = this.d.view.worldToCss(world.x, world.y) ?? { x: 0, y: 0 };
    void this.step({ kind: "double", x: world.x, y: world.y, mods }, css, () => this.event({ op: "double", x: world.x, y: world.y, mods })).then((r) => {
      if (r?.action === "properties") void this.properties();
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
    if (!at || at.consumed || this.moving || this.dragged || this.tool) return "none";
    const start = at.world;
    const mods = dragModsOf(e, held);
    if (!held && (await this.beginPoint(start, modsOf(e)))) return "item";
    const r = await this.step({ kind: "click", x: start.x, y: start.y, mods }, at.css, () => this.event({ op: "dragStart", x: start.x, y: start.y, mods }));
    if (!r || r.pending) return "none";
    if (e.pointerType === "touch" && !held && r.action !== "move" && r.action !== "drag") return "pan";
    if (r.action === "area") {
      this.areaMoves = new MoveQueue(async (p) => this.publish(await this.event({ op: "areaMove", x: p.x, y: p.y })));
      this.box = boxModsOf(e);
      this.toolPointer.refresh();
      return "box";
    }
    if ((r.action === "move" || r.action === "drag") && this.d.editable()) {
      void this.beginMove(start, "drag");
      return "item";
    }
    return "none";
  }

  touchDrag() {
    if (this.moving?.kind === "key" || this.tool) return "aim";
    return this.selection.length && this.d.editable() ? "start" : "pan";
  }

  dragCancel() {
    return this.dragged ? this.cancelPoint() : this.cancelMove();
  }

  dragMove(world: Point) {
    this.moved(world);
  }

  async dragEnd(world: Point) {
    if (this.dragged) return this.endPoint(world);
    if (this.moving?.kind !== "drag") return;
    this.moved(world);
    await this.finishMove();
  }

  boxMove(_from: Point, to: Point) {
    this.areaMoves?.push({ x: to.x, y: to.y });
  }

  async boxEnd(_from: Point, to: Point) {
    const moves = this.areaMoves;
    this.areaMoves = null;
    this.box = null;
    this.toolPointer.refresh();
    if (moves) {
      moves.clear();
      await moves.flush();
    }
    this.publish(await this.event({ op: "areaEnd", x: to.x, y: to.y }));
  }

  autoPan() {
    return !!(this.moving || this.busy || this.dragged || this.areaMoves);
  }

  contextMenu(world: Point, css: Point) {
    this.longPress.stop();
    if (this.moving || this.dragged || this.tool) return;
    this.pointer = world;
    void this.openMenu(world, css).catch((e) => this.d.status(String(e)));
  }

  // ---- Moves

  /** The selection, or the item at @a at, follows the pointer (KiCad's Move); or what @a begin puts there. */
  async beginMove(at: Point, kind: "key" | "drag" | "fixed", pick: Answer = {}, begin?: Begin, exact = false): Promise<boolean> {
    if (this.moving || this.busy || this.dragged || !this.d.editable()) return false;
    let resolveBegan!: (ok: boolean) => void;
    const began = new Promise<boolean>((r) => (resolveBegan = r));
    const moves = new MoveQueue(async (p) => {
      if (await began) this.d.client.notify("sharedcopper.symtool.v1.Follow", { op: "moveTo", x: p.x, y: p.y, snap: !exact && !(this.heldMods & 1) });
    });
    const move = { kind, moves, began, from: at, ending: false };
    this.moving = move;
    let reply: SymToolReply | null = null;
    await this.d.session!.beginDrag(async () => {
      reply = await (begin ? begin(at, pick) : this.event({ op: "moveBegin", x: at.x, y: at.y, ...pick }));
      if (reply.ok) this.publish(reply);
      return reply;
    });
    const { ok, pending } = reply! as SymToolReply;
    if (!ok && this.moving === move) this.moving = null;
    this.hold(ok && this.moving === move);
    resolveBegan(ok);
    if (!ok && pending) this.clarify(pending, this.css(at), !!pick.more, (choice, more) => void this.beginMove(this.pointer, "key", { choice, more }, begin));
    // (M over empty space does nothing, as in KiCad)
    else if (begin) this.report(reply!);
    return ok;
  }

  /** The selection, for the arrow keys to move (arrows.ts). */
  readonly nudged: Nudged = {
    take: (at) => this.beginMove(at, "fixed", {}, undefined, true),
    to: (at) => this.moving?.moves.push(at),
    drop: () => this.finishMove(),
    cancel: () => this.cancelMove(),
  };

  /** Drop the moving items where they are; KiCad may ask first (a pin dropped on another unit's). */
  async finishMove() {
    const m = this.moving;
    if (!m || m.ending) return;
    m.ending = true;
    await m.moves.flush();
    if (!(await m.began)) return;
    let r = await this.endMove(false);
    if (r.question) {
      if (await this.askAnyway(r.question)) r = await this.endMove(true);
      else {
        // The move goes on, until a click
        m.kind = "key";
        m.ending = false;
        return;
      }
    }
    this.moving = null;
    this.hold(false);
    this.d.onMoving(m.from, null);
    this.report(r);
    this.publish(r);
  }

  private hold(on: boolean) {
    this.holding = on;
    this.toolPointer.refresh();
  }

  private async endMove(anyway: boolean): Promise<SymToolReply> {
    let r!: SymToolReply & EditResult;
    await this.d.session!.endDrag(async () => (r = await this.d.client.request("sharedcopper.symtool.v1.Edit", { op: "moveEnd", anyway })));
    return r;
  }

  async cancelMove() {
    const m = this.moving;
    if (!m) return;
    this.moving = null;
    this.hold(false);
    this.d.onMoving(m.from, null);
    m.moves.clear();
    await m.moves.flush();
    if (!(await m.began)) return;
    await this.d.session!.endDrag(async () => {
      this.publish(await this.event({ op: "moveCancel" }));
      return {} as Record<string, never>;
    });
  }

  // ---- The tools

  /** Another tool, or none; @a now: Draw Pins asks for a pin right away. */
  async setTool(tool: SymbolTool, now = false) {
    if (tool && !this.d.ownEditable()) return;
    await this.cancelMove();
    await this.cancelPoint();
    await this.cancelPlacing();
    if (tool !== this.tool) {
      if (this.tool === "deleteItems") await this.deleteItems.stop();
      if (tool === "deleteItems") await this.select([]);
      const r = isShape(tool) || isShape(this.tool) ? await this.event({ op: "drawTool", tool: isShape(tool) ? tool : "" }) : null;
      if (r && !r.ok) return this.report(r);
      this.tool = tool;
      this.drawing = false;
      if (r) this.publish(r);
      this.noteTool();
    }
    if (now && tool === "pin") await this.newPin();
  }

  /** What is under way ends, or else the tool does, or else nothing is selected any more (Esc). False: nothing to end. */
  escape(): boolean {
    if (this.dragged) void this.cancelPoint();
    else if (this.moving) void this.cancelMove();
    else if (this.placing) void this.cancelPlacing();
    else if (this.drawing) void this.drawKey("cancel");
    else if (this.tool) void this.setTool("");
    else if (this.selection.length) void this.cancel();
    else return false;
    return true;
  }

  private noteTool() {
    const key = [this.tool, this.busy, this.placed, this.arcMode].join();
    if (key === this.toolKey) return;
    this.toolKey = key;
    this.toolPointer.refresh();
    this.d.onTool();
  }

  /** KiCad's Interactive Delete Tool. */
  private readonly deleteItems = new DeleteItems({
    deletable: (at) => this.event({ op: "deletable", ...(at && { x: at.x, y: at.y }) }),
    remove: async (_, at) => {
      await this.event({ op: "deletable", x: at.x, y: at.y, take: true });
      const r = await this.edit({ op: "delete", x: at.x, y: at.y });
      if (r?.question && (await this.askAnyway(r.question))) await this.act({ op: "delete" }, { anyway: true });
      return !r || r.ok || r.question ? undefined : r.error;
    },
    status: (text) => this.d.status(text),
  });

  /** Runs one question at a time: a click while its dialog comes up asks nothing. */
  private async ask<T>(question: () => Promise<T | null>): Promise<T | null> {
    if (this.asking || this.placing || this.moving) return null;
    this.asking = true;
    try {
      return await question();
    } finally {
      this.asking = false;
    }
  }

  // ---- Shapes (KiCad's EE_GRAPHIC_TOOL, click by click)

  private async drawClick(at: Point, mods: number, double = false) {
    if (this.asking) return;
    await this.drawn(await this.edit({ op: "drawClick", x: at.x, y: at.y, mods, ...(double ? { double: true } : {}) }));
  }

  /** One of the shape tools' keys (End, Backspace, /, Alt+/, Esc). */
  async drawKey(key: SymDrawKey) {
    if (isShape(this.tool) && !this.asking) await this.drawn(await this.edit({ op: "drawKey", key }));
  }

  async setArcMode(mode: PcbArcMode) {
    if (this.tool === "arc") await this.edit({ op: "drawKey", key: "mode", mode });
  }

  /** A text box, once drawn, asks for its text; without one it goes. */
  private async drawn(r: SymToolReply | null) {
    if (!r?.needsText || this.asking) return;
    const text = await this.ask(() => this.d.askText("New Text Box"));
    await this.edit(text === null ? { op: "drawText" } : { op: "drawText", text });
  }

  // ---- The anchor

  /** The symbol's origin goes to @a at; what is on the canvas stays where it is there. */
  private async moveAnchor(at: Point, snap: boolean) {
    const r = await this.edit({ op: "anchor", x: at.x, y: at.y, snap });
    if (!r?.ok || !r.at) return;
    const [from, to] = [this.css({ x: 0, y: 0 }), this.css({ x: r.at[0], y: r.at[1] })];
    this.d.view.pan(to.x - from.x, to.y - from.y);
  }

  // ---- Edit points (KiCad's SCH_POINT_EDITOR, on what is selected)

  /** Take the edit point at @a at, if there is one. */
  private async beginPoint(at: Point, mods: number): Promise<boolean> {
    if (!this.points || !this.d.editable()) return false;
    this.points = await this.motions.step(async () => (await this.event({ op: "pointMotion", x: at.x, y: at.y, mods })).points);
    if (!this.points?.hovered) return false;
    const down = this.d.session!.beginDrag(() => this.event({ op: "pointDown", x: at.x, y: at.y, mods }));
    this.dragged = {
      ending: false,
      moves: new MoveQueue(async (p) => {
        await down;
        this.points = (await this.event({ op: "pointDrag", x: p.x, y: p.y, mods: p.mods ?? 0 })).points;
      }),
    };
    this.toolPointer.refresh();
    return true;
  }

  private async endPoint(at: Point) {
    const p = this.dragged;
    if (!p || p.ending) return;
    const mods = this.heldMods;
    p.moves.push({ x: at.x, y: at.y, mods });
    p.ending = true;
    await p.moves.flush();
    let r!: SymToolReply & EditResult;
    await this.d.session!.endDrag(async () => (r = await this.d.client.request("sharedcopper.symtool.v1.Edit", { op: "pointUp", x: at.x, y: at.y, mods })));
    this.dragged = null;
    this.toolPointer.refresh();
    this.report(r);
    this.publish(r);
  }

  private async cancelPoint() {
    const p = this.dragged;
    if (!p || p.ending) return;
    p.ending = true;
    p.moves.clear();
    await p.moves.flush();
    await this.d.session!.endDrag(async () => {
      this.publish(await this.event({ op: "pointCancel" }));
      return {} as Record<string, never>;
    });
    this.dragged = null;
    this.toolPointer.refresh();
  }

  /** What an arc's points keep as they're dragged, from now on. */
  async setArcEditMode(mode: SymArcEditMode) {
    this.publish(await this.event({ op: "arcEdit", mode }));
  }

  // ---- The clipboard

  /** The selection, or the item under the pointer, onto the clipboard as KiCad's text; @a cut takes it out of the symbol. */
  copy(cut = false, answer: Answer = {}) {
    if (!this.selection.length && !this.over && !answer.choice) return;
    const at = { x: this.pointer.x, y: this.pointer.y };
    const run = async () => {
      const r = cut ? await this.edit({ op: "cut", ...at, ...answer }) : await this.event({ op: "copy", ...at, ...answer });
      if (r && !cut) {
        this.publish(r);
        this.report(r);
      }
      if (r?.pending) this.clarify(r.pending, this.css(at), !!answer.more, (choice, more) => this.copy(cut, { choice, more }));
      return r?.ok ? (r.text ?? null) : null;
    };
    void this.clipboard.write(run()).catch((e) => this.d.status(String(e)));
  }

  /** Paste @a text (the browser's paste event's; or what the clipboard has): it follows the pointer until a click. */
  async paste(text?: string) {
    if (!this.d.editable()) return this.d.status("This library is read-only.");
    const content = await this.clipboard.read(text);
    if (!content) return this.d.status("Nothing to paste");
    await this.setTool("");
    await this.beginMove(this.pointer, "key", {}, (at) => this.event({ op: "paste", text: content, x: at.x, y: at.y }));
  }

  /** Import Graphics' items: held by the drawing's origin they follow the pointer; with @a at they are placed at once. */
  async placeGraphics(text: string, at: Point | null): Promise<string> {
    if (!this.d.ownEditable()) return "This symbol is read-only.";
    await this.setTool("");
    let error = "";
    const started = await this.beginMove(at ?? this.pointer, at ? "fixed" : "key", {}, async (p) => {
      const r = await this.event({ op: "paste", text, x: p.x, y: p.y, graphics: true, stay: !!at });
      if (!r.ok) error = r.error ?? "";
      return r;
    });
    if (!started) return error || "Finish the current move first.";
    if (at) await this.finishMove();
    return "";
  }

  /** A copy of the selection, or of the item under the pointer, that follows the pointer until a click. */
  async duplicate() {
    if (!this.selection.length && !this.over) return;
    await this.setTool("");
    await this.beginMove(this.pointer, "key", {}, (at, { choice, more }) => this.event({ op: "duplicate", x: at.x, y: at.y, choice, more }));
  }

  // ---- New pins and text: what it is first, then a click for its place

  private async newPin() {
    const at = this.pointer;
    const values = await this.ask(async () => {
      const r = await this.event({ op: "newPin", x: at.x, y: at.y });
      if (r.ok) return this.d.pinDialog(r, true);
      this.d.status(r.error ?? "Pins can't be added here.");
      return null;
    });
    // (Someone may have made the library read-only meanwhile)
    if (values && this.tool === "pin") this.place(await this.event({ op: "placeBegin", x: this.pointer.x, y: this.pointer.y, values }));
  }

  private async newText() {
    const text = await this.ask(() => this.d.askText("New Text"));
    if (text && this.tool === "text") this.place(await this.event({ op: "placeText", x: this.pointer.x, y: this.pointer.y, text }));
  }

  private place(r: SymToolReply) {
    if (!r.ok) return this.report(r);
    this.placing = {
      ending: false,
      moves: new MoveQueue(async (p) => {
        this.d.client.notify("sharedcopper.symtool.v1.Follow", { op: "placeTo", x: p.x, y: p.y, snap: !(this.heldMods & 1) });
      }),
    };
    this.publish(r);
    this.noteTool();
  }

  private async finishPlacing() {
    const p = this.placing;
    if (!p || p.ending) return;
    p.ending = true;
    await p.moves.flush();
    let r = await this.edit({ op: "placeEnd" });
    if (r?.question && (await this.askAnyway(r.question))) r = await this.edit({ op: "placeEnd", anyway: true });
    if (!r || r.question) {
      p.ending = false;
      return;
    }
    this.placing = null;
    this.noteTool();
  }

  private async cancelPlacing() {
    const p = this.placing;
    if (!p) return;
    this.placing = null;
    p.moves.clear();
    await p.moves.flush();
    this.publish(await this.event({ op: "placeCancel" }));
    this.noteTool();
  }

  // ---- Edits

  /** One edit through the session, and the selection after it. */
  async edit(e: SymEditEvent): Promise<(SymToolReply & EditResult) | null> {
    if (!this.d.session || !this.d.editable()) return null;
    const r = await this.d.session.edit(() => this.d.client.request("sharedcopper.symtool.v1.Edit", e));
    this.publish(r);
    this.report(r);
    return r;
  }

  /** An edit of the selection, or (over the canvas) of the item under the pointer; KiCad may ask which, or whether. */
  async act(e: SymEditEvent, answer: Answer = {}): Promise<void> {
    const at = this.pointer;
    // With the pointer elsewhere there is no item under it
    if (!this.selection.length && !this.over && e.op !== "repeat" && !answer.choice) return;
    const r = await this.edit({ ...e, ...(e.op === "repeat" ? {} : { x: at.x, y: at.y }), ...answer } as SymEditEvent);
    if (r?.pending) this.clarify(r.pending, this.css(at), !!answer.more, (choice, more) => void this.act(e, { choice, more }));
    else if (r?.question && (await this.askAnyway(r.question))) await this.act(e, { anyway: true });
  }

  /** What KiCad said about an edit. */
  private report(r: SymToolReply) {
    if (r.message) this.d.status(r.message);
    else if (!r.ok && r.error && !r.question && !r.pending) this.d.status(r.error);
  }

  /** The selected item's properties (E, a double click). */
  async properties() {
    if (this.selection.length !== 1) return;
    const kiid = this.selection[0];
    const r = await this.event({ op: "pin", kiid });
    if (!r.ok) return this.d.onProperties(kiid);
    const values = await this.d.pinDialog(r, false);
    if (values && Object.keys(values).length) await this.edit({ op: "setPin", kiid, values });
  }

  /** KiCad's question about a pin where another unit has one. */
  private async askAnyway(question: string): Promise<boolean> {
    const shell = new DialogShell("pin-occupied", "Position Occupied", "Place Pin Anyway", async () => true);
    // (KiCad's words have the unit's number)
    const words = question.replace(/\bin unit (\d+)/, (_, unit: string) => `in ${this.d.unitName(Number(unit))}`);
    for (const text of words.split("\n").filter(Boolean)) shell.body.append(Object.assign(document.createElement("p"), { className: "lib-confirm", textContent: text }));
    shell.body.append(Object.assign(document.createElement("p"), { className: "lib-limits", textContent: "Turn off Sync Pins to edit one unit's pins alone." }));
    shell.dialog.addEventListener("close", () => shell.dialog.remove());
    const closed = shell.closed();
    shell.open();
    return (await closed) === "ok";
  }

  // ---- Keyboard (KiCad's keys)

  /** A key while no dialog or entry has the keyboard; true if taken. */
  key(e: KeyboardEvent): boolean {
    if (e.key === "Escape") return this.escape();
    if (this.arrows.key(e)) return true;
    const at = { x: this.pointer.x, y: this.pointer.y };
    const turns = keys.which(e, ["sym.rotateCcw", "sym.rotateCw", "sym.mirrorH", "sym.mirrorV"]);
    const turn: SymEditEvent | null = !turns
      ? null
      : turns === "sym.mirrorH" || turns === "sym.mirrorV"
        ? { op: "mirror", vertical: turns === "sym.mirrorV" }
        : { op: "rotate", clockwise: turns === "sym.rotateCw" };
    const undoes = keys.is(e, "edit.undo") || keys.is(e, "edit.redo");
    if (this.moving || this.placing) {
      // What follows the pointer turns, and goes on from there
      const began = this.moving?.began ?? Promise.resolve(true);
      if (turn) void began.then(async (ok) => ok && this.publish(await this.event({ ...turn, ...at })));
      // (No undo of what's under way: Esc)
      return !!turn || undoes;
    }
    if (this.dragged) return undoes;
    if (isShape(this.tool)) {
      const draw = this.shapeKey(e);
      if (draw) void this.drawKey(draw);
      // (The selection's keys do nothing while drawing)
      if (draw || this.drawing) return !!draw || undoes;
    }
    const edits = keys.which(e, ["sym.copy", "sym.cut", "sym.duplicate"]);
    if (edits) {
      if (edits === "sym.copy") this.copy();
      else if (this.d.editable()) void (edits === "sym.cut" ? this.copy(true) : this.duplicate());
      return true;
    }
    if (keys.is(e, "sym.gridLast")) {
      if (this.lastGrid) void this.setGrid(this.lastGrid);
      return true;
    }
    if (keys.is(e, "sym.gridNext") || keys.is(e, "sym.gridPrevious")) {
      void this.nextGrid(keys.is(e, "sym.gridNext") ? 1 : -1);
      return true;
    }
    if (!this.d.editable()) return false;
    if (this.points?.arcEditMode && keys.is(e, "sym.arcEditMode")) {
      const modes: SymArcEditMode[] = ["center", "endpoints", "angle"];
      void this.setArcEditMode(modes[(modes.indexOf(this.points.arcEditMode) + 1) % modes.length]);
    } else if (keys.is(e, "sym.swap")) void this.act({ op: "swap" });
    else if (turn) void this.act(turn);
    else if (keys.is(e, "sym.move")) void ((this.selection.length || this.over) && this.beginMove(this.pointer, "key"));
    else if (keys.is(e, "sym.properties")) void this.propertiesHere();
    else if (keys.is(e, "sym.deleteItems")) void this.setTool(this.tool === "deleteItems" ? "" : "deleteItems");
    else if (keys.is(e, "sym.pin")) void this.setTool("pin", this.over);
    else if (keys.is(e, "sym.repeat")) void this.act({ op: "repeat" });
    else if (keys.is(e, "sym.delete")) {
      // (The corner under the pointer goes first)
      if (this.points?.hovered && this.points.corners.remove) void this.edit({ op: "corner", what: "remove", ...at });
      else void this.act({ op: "delete" });
    } else return false;
    return true;
  }

  /** What a key does while a shape tool is in use. */
  private shapeKey(e: KeyboardEvent): SymDrawKey | null {
    if (this.tool === "arc" && keys.is(e, "sym.arcMode")) return "cycle";
    if (!this.drawing) return null;
    if (this.tool === "arc" && keys.is(e, "sym.posture")) return "posture";
    // (KiCad's Ctrl+Z drops the shape under way, not what was drawn before)
    if (keys.is(e, "edit.undo")) return "cancel";
    if (keys.is(e, "sym.undoPoint")) return "back";
    return keys.is(e, "sym.finish") ? "finish" : null;
  }

  /** E: the selected item's properties, or those of the item under the pointer. */
  private async propertiesHere() {
    if (!this.selection.length && this.over) {
      const { x, y } = this.pointer;
      const r = await this.step({ kind: "click", x, y, mods: 0 }, this.css(this.pointer), () => this.event({ op: "click", x, y, mods: 0 }));
      if (!r || r.pending) return;
    }
    await this.properties();
  }

  /** Esc with nothing under way: clear the selection. */
  async cancel() {
    this.menu.cancel();
    this.publish(await this.event({ op: "cancel" }));
  }

  async select(kiids: string[]) {
    this.publish(await this.event({ op: "set", kiids }));
  }

  /** The symbol changed, or another is shown: the selection as it is now. */
  async refresh() {
    if (!this.d.editable() || (this.tool && !this.d.ownEditable())) await this.setTool("");
    this.settings(await this.event({ op: "configure", editable: this.d.editable() }));
  }

  private settings(r: SymToolReply) {
    this.grid = Math.round(r.grid ?? this.grid);
    this.d.onSettings(r);
    this.publish(r);
  }

  /** KiCad's Synchronized Pins Mode. */
  async syncPins(on: boolean) {
    this.settings(await this.event({ op: "configure", syncPins: on }));
  }

  /** The canvas's grid, in nm. */
  async setGrid(grid: number) {
    if (grid !== this.grid) this.lastGrid = this.grid;
    this.settings(await this.event({ op: "configure", grid }));
    this.d.status(`Grid: ${grid / MIL} mil`);
  }

  private nextGrid(by: 1 | -1) {
    const i = GRIDS.indexOf(this.grid / MIL);
    return this.setGrid(GRIDS[(i + by + GRIDS.length) % GRIDS.length] * MIL);
  }

  // ---- Internals

  private css(at: Point) {
    return this.d.view.worldToCss(at.x, at.y) ?? { x: 0, y: 0 };
  }

  private publish(r: SymToolReply) {
    if (!r.selection) return;
    this.selection = r.selection;
    this.boxes = r.boxes ?? [];
    this.selectionGrid = r.grid ?? null;
    this.points = r.points;
    this.toolPointer.refresh();
    if (isShape(this.tool)) {
      // (Another symbol is shown, say, where nothing can be drawn)
      if (r.tool !== this.tool) this.tool = "";
      this.drawing = !!this.tool && !!r.drawing;
      this.placed = r.step ?? 0;
      this.arcMode = r.arcMode ?? this.arcMode;
      this.noteTool();
    }
    this.d.onSelection(r);
    // (The press's selection can come after the drag's first moves: what the others see goes on)
    if (this.moving && !this.moving.ending && this.moving.kind !== "fixed" && this.pointer) this.d.onMoving(this.moving.from, this.pointer);
  }

  /** KiCad's context menu, on the selection or what is at @a world. */
  private async openMenu(world: Point, css: Point, ofSelection = false) {
    const { x, y } = world;
    if (!ofSelection && !this.boxes.some(([left, top, w, h]) => x >= left && x <= left + w && y >= top && y <= top + h)) {
      const r = await this.step({ kind: "click", x, y, mods: 0 }, css, () => this.event({ op: "click", x, y, mods: 0 }));
      if (!r || r.pending) return;
    }
    const editable = this.d.editable();
    const some = this.selection.length > 0;
    const items: MenuItem[] = [];
    const runs = new Map<string, () => unknown>();
    const add = (label: string, cmd: CommandId | "", run: () => unknown, danger = false) => {
      runs.set(label, run);
      items.push({ id: label, label, cmd: cmd || undefined, danger });
    };
    const line = () => {
      if (items.length && items.at(-1) !== "separator") items.push("separator");
    };
    if (this.points && editable) {
      this.points = (await this.event({ op: "pointMotion", x, y, mods: 0 })).points;
      if (this.points?.corners.add) add("Create Corner", "", () => this.edit({ op: "corner", what: "add", x, y }));
      if (this.points?.corners.remove) add("Remove Corner", "", () => this.edit({ op: "corner", what: "remove", x, y }));
      line();
    }
    if (some && editable) {
      add("Move", "sym.move", () => this.beginMove(this.pointer, "key"));
      add("Rotate Counterclockwise", "sym.rotateCcw", () => this.act({ op: "rotate", clockwise: false }));
      add("Rotate Clockwise", "sym.rotateCw", () => this.act({ op: "rotate", clockwise: true }));
      add("Mirror Horizontally", "sym.mirrorH", () => this.act({ op: "mirror", vertical: false }));
      add("Mirror Vertically", "sym.mirrorV", () => this.act({ op: "mirror", vertical: true }));
      line();
      for (const [label, run] of await this.d.actions()) add(label, "", run);
      line();
    }
    if (some) {
      if (editable) add("Cut", "sym.cut", () => this.copy(true));
      add("Copy", "sym.copy", () => this.copy());
    }
    if (this.d.ownEditable()) {
      add("Paste", "sym.paste", () => this.paste());
      if (some) add("Duplicate", "sym.duplicate", () => this.duplicate());
    }
    if (some && editable) add("Delete", "sym.delete", () => this.act({ op: "delete" }), true);
    if (items.length) this.menu.open({ at: css, label: "Edit", items, onChoose: (id) => void runs.get(id)!() });
  }

  /** One selection step; the clarification menu replays it with the user's choice. */
  private async step(replay: Omit<SchSelectionChoice, "choice" | "more">, css: Point, request: () => Promise<SymToolReply>): Promise<SymToolReply | null> {
    const r = await request();
    if (!r.ok) {
      this.d.status(r.error ?? "That didn't work.");
      return null;
    }
    if (r.pending) this.showMenu(r.pending, replay, css, false);
    else this.publish(r);
    return r;
  }

  private showMenu(pending: NonNullable<SymToolReply["pending"]>, replay: Omit<SchSelectionChoice, "choice" | "more">, at: Point, more: boolean) {
    this.clarify(pending, at, more, async (choice, showMore) => {
      const r = await this.event({ op: "choose", ...replay, choice, more: showMore });
      if (r.pending) return this.showMenu(r.pending, replay, at, true);
      this.publish(r);
      if (r.action === "properties") await this.properties();
    });
  }

  /** eeschema's clarification menu; @a choose gets a candidate's KIID, "all", or "" with more for the full list. */
  private clarify(pending: NonNullable<SymToolReply["pending"]>, at: Point, more: boolean, choose: (choice: string, more: boolean) => void) {
    const items: MenuItem[] = pending.candidates.map((c, i) => ({ id: c.kiid, label: c.text, key: i < 9 ? String(i + 1) : undefined }));
    items.push("separator", { id: "all", label: "Select All", key: "A" });
    if (pending.more && !more) items.push({ id: "more", label: "Show More Choices…", key: "M" });
    this.menu.open({ at, label: "Clarify selection", items, onChoose: (id) => choose(id === "more" ? "" : id, more || id === "more") });
  }

  private async longClick(at: { world: Point; css: Point; consumed: boolean }) {
    if (this.pressAt !== at) return;
    // Once the timer has fired, the release is not a click
    at.consumed = true;
    const mods = this.heldMods;
    const { x, y } = at.world;
    await this.step({ kind: "disambiguate", x, y, mods }, at.css, () => this.event({ op: "disambiguate", x, y, mods }));
  }
}
