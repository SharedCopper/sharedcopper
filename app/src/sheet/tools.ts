// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the pointer and the keys do on a drawing sheet: selecting, moving, and dragging the ends of items, drawing lines
// and rectangles, and placing texts, images, and what is pasted. The page itself answers a gesture at once; the core
// (wks_document.h) makes the edit when it ends, or draws an item whose shape changes.

import { boxModsOf, clickModsOf, modsOf, paintSelectionBox } from "../collab/tools";
import { showChange } from "../keys/controls";
import { keys } from "../keys/keys";
import type { SheetCorner, SheetDrawing, SheetDrawnItem, SheetItemPatch, SheetItemState, SheetPatches } from "../protocol";
import { boxAround, boxed, boxOf, cornersFor, ends, hit, inside, movedBy, placeOf, pointAt, round, snapped, type Box, type Point } from "./geometry";
import type { SheetDrag, SheetInput, SheetView } from "./view";

export type SheetTool = "" | "line" | "rect" | "text" | "deleteItems";

const SHIFT = 1;
const CTRL = 2;
const NM = 1e6;
/** How near the pointer has to be, CSS pixels; a finger, further. */
const HIT_PX = 5;
const HANDLE_PX = 8;
const FINGER_PX = 16;

export const GRIDS = [5, 2, 1, 0.5, 0.25, 0.1];

export interface SheetToolsDeps {
  view: SheetView;
  editable(): boolean;
  /** One commit, and the page painted with it. The ids of what it added, or null when it's refused (and said why). */
  edit(e: { set?: SheetPatches; add?: SheetItemPatch[]; remove?: string[] }): Promise<string[] | null>;
  /** Items as they would be. */
  draw(e: { set?: SheetPatches; add?: SheetItemPatch[]; only: string[] }): Promise<SheetDrawing>;
  /** Selection, hover, or what is in hand changed: draw the overlay again. */
  redraw(): void;
  onSelection(): void;
  onTool(): void;
  onGrid(step: number): void;
  /** The pointer is at a point of the page (null: gone), and what is dragged is @a drag off its place. */
  onPointer(p: Point | null): void;
  onMoving(drag: { kiids: string[]; box: Box; dx: number; dy: number } | null): void;
  /** Edit the text of the item selected. */
  onEditText(): void;
  onMenu(e: PointerEvent, under: SheetDrawnItem[]): void;
  status(text: string): void;
}

/** A point of an item to drag: which of its two points it moves, in x and in y; or an image's corner. */
interface Handle extends Point {
  moves: { x?: "start" | "end"; y?: "start" | "end" } | "scale";
}

/** Only the last of what is asked while the core draws. */
class Latest {
  private running = false;
  private next: (() => Promise<void>) | null = null;

  run(job: () => Promise<void>) {
    this.next = job;
    if (!this.running) void this.loop();
  }

  private async loop() {
    this.running = true;
    while (this.next) {
      const job = this.next;
      this.next = null;
      await job().catch((e) => console.error(e));
    }
    this.running = false;
    this.idle?.();
  }

  private idle: (() => void) | null = null;
  settled() {
    return this.running ? new Promise<void>((done) => (this.idle = done)) : Promise.resolve();
  }
}

export class SheetTools implements SheetInput {
  tool: SheetTool = "";
  selection: string[] = [];
  hovered: string | null = null;
  grid = 1;
  /** The pointer's place on the page. */
  pointer: Point | null = null;
  /** ... and it's a finger. */
  private finger = false;
  private items = new Map<string, SheetDrawnItem>();
  private frame: Box = [0, 0, 0, 0];
  private moving: { from: Point; grabbed: string; dx: number; dy: number; byKey: boolean; ending?: boolean } | null = null;
  private dragged: { handle: Handle; kiid: string; patch: SheetItemPatch | null } | null = null;
  private handle: Handle | null = null;
  /** `first`: only its first click is over. `free`: off the grid. */
  private shape: { from: Point; to: Point; first: boolean; free: boolean } | null = null;
  private box: { from: Point; to: Point; mods: number } | null = null;
  private placing: { states: SheetItemState[]; grab: Point; first: Point; corner: SheetCorner; dx: number; dy: number; made: boolean; ending?: boolean } | null = null;
  private nudged: { dx: number; dy: number } | null = null;
  private readonly previews = new Latest();

  constructor(private readonly d: SheetToolsDeps) {}

  // ---- What there is

  /** The page was painted: @a drawing. */
  painted(drawing: SheetDrawing) {
    this.items = new Map(drawing.items.map((i) => [i.kiid, i]));
    this.frame = inside(drawing.page, drawing.setup);
    const left = this.selection.filter((k) => this.items.has(k));
    const lost = left.length !== this.selection.length;
    this.selection = left;
    if (this.hovered && !this.items.has(this.hovered)) this.hovered = null;
    this.showGrid();
    if (lost && this.moving && !left.length) this.cancelMove();
    this.d.redraw();
    if (lost) this.d.onSelection();
  }

  get list() {
    return [...this.items.values()];
  }

  get selected() {
    return this.selection.flatMap((k) => this.items.get(k) ?? []);
  }

  /** Something follows the pointer, or is being drawn. */
  get busy() {
    return !!(this.shape || this.placing || this.moving);
  }

  get placingNow() {
    return !!this.placing;
  }

  /** For the pointer (../pointers/when.ts). */
  get pointerState() {
    return { tool: this.tool, placing: !!this.placing, holding: !!this.moving, handle: !!this.handle || !!this.dragged, box: this.box?.mods ?? null };
  }

  /** The corner the grid and the coordinates shown start from: the selected item's, or the title block's. */
  get corner(): SheetCorner {
    if (this.placing) return this.placing.corner;
    return this.selected[0]?.state.start.corner ?? "rb";
  }

  /** The page inside its margins. */
  get within() {
    return this.frame;
  }

  private showGrid() {
    this.d.view.setGrid(this.grid, placeOf({ x: 0, y: 0, corner: this.corner }, this.frame));
  }

  setGrid(step: number) {
    this.grid = step;
    this.showGrid();
    this.d.onGrid(step);
  }

  private step(e?: { shiftKey: boolean } | null) {
    return e?.shiftKey ? 0 : this.grid;
  }

  // ---- Selecting

  select(kiids: string[]) {
    const now = kiids.filter((k) => this.items.has(k));
    if (now.length === this.selection.length && now.every((k, i) => k === this.selection[i])) return;
    this.selection = now;
    this.handle = null;
    this.showGrid();
    this.d.redraw();
    this.d.onSelection();
  }

  /** As KiCad's selection: Shift adds, Ctrl toggles, and both take away. */
  private combine(kiids: string[], mods: number) {
    const now = new Set(this.selection);
    const both = SHIFT | CTRL;
    if (!(mods & both)) return this.select(kiids);
    for (const k of kiids) {
      if ((mods & both) === both || (mods & CTRL && now.has(k))) now.delete(k);
      else now.add(k);
    }
    this.select([...now]);
  }

  selectAll() {
    this.select(this.list.filter((i) => i.shown).map((i) => i.kiid));
  }

  /** The items at a point: the smallest first, which is the one a click means. */
  under(p: Point): SheetDrawnItem[] {
    const slack = (this.finger ? FINGER_PX : HIT_PX) / this.d.view.scale;
    const size = ({ copies: [{ box }] }: SheetDrawnItem) => (box[2] + slack) * (box[3] + slack);
    return this.list.filter((i) => i.shown && hit(i, p, this.frame, slack) !== null).sort((a, b) => size(a) - size(b));
  }

  private handles(): Handle[] {
    const [item] = this.selected;
    if (!this.d.editable() || this.selection.length !== 1 || !item?.shown || !item.copies.length) return [];
    const { state, copies } = item;
    if (state.type === "bitmap") {
      const [x, y, w, h] = copies[0].box;
      return [x, x + w].flatMap((hx) => [y, y + h].map((hy): Handle => ({ x: hx, y: hy, moves: "scale" })));
    }
    if (!state.end) return [];
    const [a, b] = ends(state, copies[0], this.frame);
    const start: Handle = { ...a, moves: { x: "start", y: "start" } };
    const end: Handle = { ...b, moves: { x: "end", y: "end" } };
    if (state.type === "line") return [start, end];
    return [
      start,
      end,
      { x: b.x, y: a.y, moves: { x: "end", y: "start" } },
      { x: a.x, y: b.y, moves: { x: "start", y: "end" } },
      { x: a.x, y: (a.y + b.y) / 2, moves: { x: "start" } },
      { x: b.x, y: (a.y + b.y) / 2, moves: { x: "end" } },
      { x: (a.x + b.x) / 2, y: a.y, moves: { y: "start" } },
      { x: (a.x + b.x) / 2, y: b.y, moves: { y: "end" } },
    ];
  }

  private handleAt(p: Point) {
    const near = (this.finger ? FINGER_PX : HANDLE_PX) / this.d.view.scale;
    const [best] = this.handles()
      .map((h) => ({ h, d: Math.hypot(h.x - p.x, h.y - p.y) }))
      .filter(({ d }) => d <= near)
      .sort((a, b) => a.d - b.d);
    return best?.h ?? null;
  }

  // ---- The pointer (view.ts)

  touchDrag() {
    this.finger = true;
    if (this.tool || this.busy) return "aim";
    return this.selection.length && this.d.editable() ? "start" : "pan";
  }

  press(p: Point, e: PointerEvent) {
    this.pointer = p;
    this.finger = e.pointerType === "touch";
    if (this.tool === "line" || this.tool === "rect") this.shapePress(p, e);
  }

  dragStart(from: Point, e: PointerEvent, held = false): SheetDrag {
    if (this.shape) return "item";
    if (this.placing || this.moving || this.tool) return "none";
    if (this.d.editable() && !held) {
      const handle = this.handleAt(from);
      if (handle) {
        this.dragged = { handle, kiid: this.selection[0], patch: null };
        return "item";
      }
      const mods = modsOf(e);
      const under = this.under(from);
      const mine = under.find((i) => this.selection.includes(i.kiid));
      if (this.finger && !mine) return "pan";
      if (under.length && !(mods & (SHIFT | CTRL))) {
        if (!mine) this.select([under[0].kiid]);
        this.startMove(from, (mine ?? under[0]).kiid, false);
        return "item";
      }
    }
    this.box = { from, to: from, mods: boxModsOf(e) };
    this.d.onTool();
    return "box";
  }

  dragMove(p: Point, e: PointerEvent) {
    this.pointer = p;
    if (this.shape) this.shapeTo(p, e);
    else if (this.dragged) this.dragHandle(p, e);
    else if (this.moving) this.moveTo(p, e);
    this.d.onPointer(p);
  }

  dragEnd(p: Point, e: PointerEvent) {
    this.dragMove(p, e);
    if (this.shape) void this.finishShape();
    else if (this.dragged) void this.finishHandle();
    else if (this.moving) void this.finishMove();
  }

  boxMove(from: Point, to: Point) {
    if (!this.box) return;
    this.box = { ...this.box, from, to };
    this.pointer = to;
    this.d.onPointer(to);
    this.d.redraw();
  }

  /** From left to right: what is all in it. From right to left: what it touches. */
  boxEnd(from: Point, to: Point) {
    const mods = this.box?.mods ?? 0;
    this.box = null;
    this.combine(this.list.filter((i) => i.shown && boxed(i, boxOf(from, to), to.x < from.x, this.frame)).map((i) => i.kiid), mods);
    this.d.onTool();
    this.d.redraw();
  }

  click(p: Point, e: PointerEvent) {
    this.pointer = p;
    if (this.placing) return void this.finishPlacing();
    if (this.moving) return void (this.moving.byKey && this.finishMove());
    if (this.tool === "text") return void this.newText(p, e);
    if (this.tool === "deleteItems") return void this.deleteAt(p);
    if (this.tool) return this.shapeClick();
    const under = this.under(p);
    const mods = clickModsOf(e);
    // (Alt: what is under the one selected)
    const at = e.altKey ? (under.findIndex((i) => this.selection.includes(i.kiid)) + 1) % (under.length || 1) : 0;
    if (under.length) this.combine([under[at].kiid], mods);
    else if (!(mods & (SHIFT | CTRL))) this.select([]);
  }

  cancelled() {
    this.box = null;
    if (this.dragged) this.dropHandle();
    if (this.moving && !this.moving.byKey) this.cancelMove();
    this.shape = null;
    this.d.onTool();
    this.d.redraw();
  }

  hover(p: Point | null, e: PointerEvent | null) {
    this.pointer = p;
    this.finger = e?.pointerType === "touch";
    this.d.onPointer(p);
    if (!p || !e) {
      if (this.hovered) this.d.redraw();
      this.hovered = null;
      return;
    }
    if (this.placing) this.placeTo(p, e);
    else if (this.moving) this.moveTo(p, e);
    else if (this.shape) this.shapeTo(p, e);
    else if (!this.tool || this.tool === "deleteItems") {
      const handle = this.tool ? null : this.handleAt(p);
      const over = handle ? null : (this.under(p)[0]?.kiid ?? null);
      const changed = over !== this.hovered || !handle !== !this.handle;
      this.handle = handle;
      this.hovered = over;
      if (changed) {
        this.d.onTool();
        this.d.redraw();
      }
    } else {
      this.hovered = null;
      this.d.redraw();
    }
  }

  doubleClick(p: Point) {
    if (this.tool || this.busy) return;
    if (this.d.editable() && this.under(p)[0]?.state.type === "text") this.d.onEditText();
  }

  contextMenu(p: Point, e: PointerEvent) {
    if (this.busy || this.tool) return this.escape();
    const under = this.under(p);
    if (under.length && !under.some((i) => this.selection.includes(i.kiid))) this.select([under[0].kiid]);
    this.d.onMenu(e, under);
  }

  autoPan() {
    return this.busy || !!this.dragged;
  }

  // ---- Moving

  /** The selection follows the pointer until a click (KiCad's M), or while it's dragged. */
  startMove(from: Point, grabbed: string, byKey: boolean) {
    this.moving = { from, grabbed, dx: 0, dy: 0, byKey };
    this.d.onTool();
  }

  move() {
    if (!this.d.editable() || this.busy || this.tool) return;
    const under = this.pointer && this.under(this.pointer)[0];
    if (!this.selection.length && under) this.select([under.kiid]);
    if (!this.selection.length) return this.d.status("Select something to move first.");
    const at = this.pointer ?? this.d.view.middle();
    this.startMove(at, under && this.selection.includes(under.kiid) ? under.kiid : this.selection[0], true);
  }

  private moveTo(p: Point, e: { shiftKey: boolean }) {
    const m = this.moving!;
    const grabbed = this.items.get(m.grabbed);
    if (m.ending || !grabbed) return;
    // (The item under the pointer goes from one grid point to another)
    const { start } = grabbed.state;
    const was = placeOf(start, this.frame);
    const to = snapped({ x: was.x + p.x - m.from.x, y: was.y + p.y - m.from.y }, start.corner, this.frame, this.step(e));
    m.dx = to.x - was.x;
    m.dy = to.y - was.y;
    this.d.view.offset(this.selection, m.dx, m.dy);
    const box = this.selectionBox();
    if (box) this.d.onMoving({ kiids: this.selection, box, dx: m.dx, dy: m.dy });
    this.d.redraw();
  }

  selectionBox() {
    return boxAround(this.selected.filter((i) => i.shown).flatMap((i) => i.copies.map((c) => c.box)));
  }

  private async finishMove() {
    const m = this.moving!;
    if (m.ending) return;
    m.ending = true;
    if (Math.abs(m.dx) > 1e-6 || Math.abs(m.dy) > 1e-6) await this.moveBy(m.dx, m.dy);
    this.cancelMove();
  }

  private moveBy(dx: number, dy: number) {
    return this.d.edit({ set: Object.fromEntries(this.selected.map((i) => [i.kiid, movedBy(i.state, dx, dy)])) });
  }

  private cancelMove() {
    this.moving = null;
    this.d.view.settle();
    this.d.onMoving(null);
    this.d.onTool();
    this.d.redraw();
  }

  /** The arrow keys: what is pressed while an edit is on its way goes with the next one. */
  private async nudge(dx: number, dy: number) {
    if (this.nudged) {
      this.nudged.dx += dx;
      this.nudged.dy += dy;
      return;
    }
    this.nudged = { dx, dy };
    while (this.nudged.dx || this.nudged.dy) {
      const { dx: x, dy: y } = this.nudged;
      this.nudged = { dx: 0, dy: 0 };
      if (!(await this.moveBy(x, y))) break;
    }
    this.nudged = null;
  }

  // ---- The ends of an item

  private dragHandle(p: Point, e: { shiftKey: boolean }) {
    const { handle, kiid } = this.dragged!;
    const item = this.items.get(kiid);
    if (!item) return;
    const { state } = item;
    let patch: SheetItemPatch;
    if (handle.moves === "scale") {
      // (An image's place is its middle)
      const [x, y, w, h] = item.copies[0].box;
      const far = Math.hypot(w, h) / 2;
      patch = { scale: Math.max(0.01, round((state.scale! * Math.hypot(p.x - x - w / 2, p.y - y - h / 2)) / far)) };
    } else {
      const axis = (which: "x" | "y") => {
        const end = (handle.moves as Exclude<Handle["moves"], "scale">)[which];
        if (!end) return null;
        const at = snapped(p, state[end]!.corner, this.frame, this.step(e));
        return { end, value: pointAt(at, state[end]!.corner, this.frame)[which] };
      };
      const [x, y] = [axis("x"), axis("y")];
      patch = {};
      if (x) patch[x.end] = { x: x.value };
      if (y) patch[y.end] = { ...patch[y.end], y: y.value };
    }
    this.dragged!.patch = patch;
    this.previews.run(async () => {
      const drawn = await this.d.draw({ set: { [kiid]: patch }, only: [kiid] });
      if (!drawn.ok || !this.dragged) return;
      this.preview(drawn);
    });
  }

  /** Items as they would be, shown and selected as such until the page is painted. */
  preview(drawn: SheetDrawing) {
    this.d.view.preview(drawn);
    for (const i of drawn.items) if (this.items.has(i.kiid)) this.items.set(i.kiid, i);
    this.d.redraw();
  }

  private async finishHandle() {
    const { patch, kiid } = this.dragged!;
    this.dragged = null;
    await this.previews.settled();
    if (!patch || !(await this.d.edit({ set: { [kiid]: patch } }))) this.dropHandle();
    this.d.onTool();
  }

  private dropHandle() {
    this.dragged = null;
    const { drawing } = this.d.view;
    if (!drawing) return;
    this.d.view.paint(drawing);
    this.painted(drawing);
  }

  // ---- Drawing

  setTool(tool: SheetTool) {
    if (tool && !this.d.editable()) return;
    this.dropPlacing();
    if (this.moving) this.cancelMove();
    this.shape = null;
    this.tool = tool;
    this.hovered = null;
    this.handle = null;
    if (tool) this.select([]);
    this.d.onTool();
    this.d.redraw();
  }

  /** A point of what is drawn: on the grid of the corner it's nearest to. */
  private drawn(p: Point, e: { shiftKey: boolean }) {
    return snapped(p, cornersFor(p, p, this.frame)[0], this.frame, this.step(e));
  }

  private shapePress(p: Point, e: PointerEvent) {
    if (this.shape) return this.shapeTo(p, e);
    // (Click, move, click; or press, drag, let go)
    const at = this.drawn(p, e);
    this.shape = { from: at, to: at, first: true, free: e.shiftKey };
    this.d.onTool();
    this.d.redraw();
  }

  private shapeTo(p: Point, e: { shiftKey: boolean }) {
    this.shape = { ...this.shape!, to: this.drawn(p, e), free: e.shiftKey };
    this.d.redraw();
  }

  /** The line or rectangle being drawn (mm), for the status line. */
  get shapeSize() {
    return this.shape && { w: Math.abs(this.shape.to.x - this.shape.from.x), h: Math.abs(this.shape.to.y - this.shape.from.y) };
  }

  private shapeClick() {
    if (!this.shape) return;
    if (this.shape.first) this.shape.first = false;
    else void this.finishShape();
  }

  private async finishShape() {
    const { from, to, free } = this.shape!;
    const [w, h] = [Math.abs(to.x - from.x), Math.abs(to.y - from.y)];
    // (Nothing to see: the shape goes on)
    if (this.tool === "rect" ? !w || !h : !w && !h) return void (this.shape!.first = false);
    this.shape = null;
    const point = (p: Point, corner: SheetCorner) => pointAt(snapped(p, corner, this.frame, free ? 0 : this.grid), corner, this.frame);
    const [a, b] = cornersFor(from, to, this.frame);
    await this.d.edit({ add: [{ type: this.tool as "line" | "rect", start: point(from, a), end: point(to, b) }] });
    this.d.onTool();
    this.d.redraw();
  }

  /** KiCad's Interactive Delete Tool: a click deletes what is outlined. */
  private async deleteAt(p: Point) {
    const [item] = this.under(p);
    if (!item) return this.d.status("Nothing there to delete.");
    this.hovered = null;
    if (await this.d.edit({ remove: [item.kiid] })) this.d.status("Deleted. Undo brings it back.");
  }

  private async newText(p: Point, e: { shiftKey: boolean }) {
    const [corner] = cornersFor(p, p, this.frame);
    const kiids = await this.d.edit({ add: [{ type: "text", text: "Text", start: pointAt(this.drawn(p, e), corner, this.frame) }] });
    if (!kiids) return;
    this.setTool("");
    this.select(kiids);
    this.d.onEditText();
  }

  // ---- Placing

  /** New items follow the pointer until a click puts them there. @a own: they keep the corners they're measured from. */
  async place(states: SheetItemPatch[], own = true) {
    if (!this.d.editable()) return;
    this.setTool("");
    this.select([]);
    const drawn = await this.d.draw({ add: states, only: [] });
    const items = drawn.ok ? drawn.items.filter((i) => i.copies.length) : [];
    if (!items.length) return this.d.status(drawn.error ?? "Nothing to place");
    const [x, y, w, h] = boxAround(items.map((i) => i.copies[0].box))!;
    const { start } = items[0].state;
    this.placing = {
      states: states.map((s, i) => ({ ...drawn.items[i].state, ...s }) as SheetItemState),
      grab: { x: x + w / 2, y: y + h / 2 },
      first: placeOf(start, this.frame),
      corner: start.corner,
      dx: 0,
      dy: 0,
      made: !own,
    };
    this.d.view.hold(drawn.items);
    this.showGrid();
    this.d.onTool();
    this.placeTo(this.pointer ?? this.d.view.middle(), { shiftKey: false });
  }

  private placeTo(p: Point, e: { shiftKey: boolean }) {
    const g = this.placing!;
    if (g.ending) return;
    const to = snapped({ x: g.first.x + p.x - g.grab.x, y: g.first.y + p.y - g.grab.y }, g.corner, this.frame, this.step(e));
    g.dx = to.x - g.first.x;
    g.dy = to.y - g.first.y;
    this.d.view.holdAt(g.dx, g.dy);
    this.d.redraw();
  }

  private async finishPlacing() {
    const g = this.placing!;
    if (g.ending) return;
    g.ending = true;
    const add = g.states.map((s): SheetItemPatch => {
      if (g.made) {
        const at = placeOf(s.start, this.frame);
        const to = { x: at.x + g.dx, y: at.y + g.dy };
        return { ...s, start: pointAt(to, cornersFor(to, to, this.frame)[0], this.frame) };
      }
      const by = movedBy(s, g.dx, g.dy);
      return { ...s, start: { ...s.start, ...by.start }, ...(s.end ? { end: { ...s.end, ...by.end } } : {}) };
    });
    const kiids = await this.d.edit({ add });
    this.dropPlacing();
    if (kiids) this.select(kiids);
  }

  private dropPlacing() {
    if (!this.placing) return;
    this.placing = null;
    this.d.view.hold([]);
    this.showGrid();
    this.d.onTool();
    this.d.redraw();
  }

  // ---- The keys

  async remove() {
    if (!this.d.editable() || !this.selection.length) return;
    if (this.moving) this.cancelMove();
    await this.d.edit({ remove: this.selection });
  }

  /** Texts and shapes turn in place. */
  async rotate(by: number) {
    const turn = this.selected.filter((i) => i.state.rotation !== undefined);
    if (!this.d.editable() || !turn.length) return;
    await this.d.edit({ set: Object.fromEntries(turn.map((i) => [i.kiid, { rotation: (((i.state.rotation! + by) % 360) + 360) % 360 }])) });
  }

  /** One step back: what is in hand, then the tool, then the selection. */
  escape() {
    if (this.placing) this.dropPlacing();
    else if (this.moving) this.cancelMove();
    else if (this.shape) {
      this.shape = null;
      this.d.onTool();
      this.d.redraw();
    } else if (this.tool) this.setTool("");
    else this.select([]);
  }

  /** The editor's own keys; true: taken. */
  key(e: KeyboardEvent): boolean {
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (e.key === "Escape") this.escape();
    else if (plain && arrow && this.selection.length && !this.busy && this.d.editable()) {
      const by = this.grid * (e.shiftKey ? 10 : 1);
      void this.nudge(arrow[0] * by, arrow[1] * by);
    } else if (keys.is(e, "ds.deleteItems")) this.setTool(this.tool === "deleteItems" ? "" : "deleteItems");
    else if (keys.is(e, "ds.delete")) void this.remove();
    else if (keys.is(e, "ds.move")) this.move();
    else if (keys.is(e, "ds.rotateCcw") || keys.is(e, "ds.rotateCw")) void this.rotate(keys.is(e, "ds.rotateCw") ? -90 : 90);
    else if (keys.is(e, "ds.gridNext") || keys.is(e, "ds.gridPrevious")) {
      const at = Math.max(0, GRIDS.indexOf(this.grid)) + (keys.is(e, "ds.gridNext") ? 1 : -1);
      this.setGrid(GRIDS[(at + GRIDS.length) % GRIDS.length]);
      showChange("ds.gridNext");
    } else return false;
    return true;
  }

  // ---- What is drawn over the page (collab/overlay.ts)

  paint(ctx: CanvasRenderingContext2D, accent: string, light: boolean) {
    const { view } = this.d;
    const css = (p: Point) => view.worldToCss(p.x * NM, p.y * NM);
    const k = view.scale;
    ctx.save();
    ctx.strokeStyle = ctx.fillStyle = accent;
    ctx.lineJoin = "round";
    // Where the coordinates shown start
    const zero = css(placeOf({ x: 0, y: 0, corner: this.corner }, this.frame));
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(zero.x, zero.y, 4, 0, Math.PI * 2);
    ctx.moveTo(zero.x - 8, zero.y);
    ctx.lineTo(zero.x + 8, zero.y);
    ctx.moveTo(zero.x, zero.y - 8);
    ctx.lineTo(zero.x, zero.y + 8);
    ctx.stroke();
    const outline = (item: SheetDrawnItem, dx = 0, dy = 0) => {
      const { type } = item.state;
      for (const { x, y, box } of item.copies) {
        if (type === "line" || type === "rect") {
          const [a, b] = ends(item.state, { x: x + dx, y: y + dy }, this.frame).map(css);
          ctx.beginPath();
          if (type === "line") {
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
          } else ctx.rect(a.x, a.y, b.x - a.x, b.y - a.y);
          ctx.stroke();
          continue;
        }
        const at = css({ x: box[0] + dx, y: box[1] + dy });
        ctx.strokeRect(at.x - 3, at.y - 3, box[2] * k + 6, box[3] * k + 6);
      }
    };
    const hovered = this.hovered && !this.selection.includes(this.hovered) ? this.items.get(this.hovered) : null;
    if (hovered?.shown && !this.moving && !this.box) {
      ctx.globalAlpha = 0.5;
      ctx.lineWidth = 1.5;
      outline(hovered);
      ctx.globalAlpha = 1;
    }
    ctx.lineWidth = 1.5;
    for (const i of this.selected) if (i.shown) outline(i, this.moving?.dx, this.moving?.dy);
    if (!this.moving) {
      for (const h of this.handles()) {
        const at = css(h);
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(at.x - 3.5, at.y - 3.5, 7, 7);
        ctx.strokeRect(at.x - 3.5, at.y - 3.5, 7, 7);
      }
    }
    if (this.shape) {
      const [a, b] = [css(this.shape.from), css(this.shape.to)];
      ctx.beginPath();
      if (this.tool === "line") {
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      } else ctx.rect(a.x, a.y, b.x - a.x, b.y - a.y);
      ctx.stroke();
    } else if ((this.tool === "line" || this.tool === "rect" || this.tool === "text") && this.pointer) {
      // Where a click would begin
      const at = css(this.drawn(this.pointer, { shiftKey: false }));
      ctx.beginPath();
      ctx.arc(at.x, at.y, 3, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
    if (this.box) {
      const { from, to, mods } = this.box;
      const nm = (p: Point) => ({ x: p.x * NM, y: p.y * NM });
      const both = (mods & (SHIFT | CTRL)) === (SHIFT | CTRL);
      paintSelectionBox(ctx, view, { from: nm(from), to: nm(to), mode: to.x < from.x ? "touching" : "inside", additive: !both && !!(mods & (SHIFT | CTRL)), subtractive: both }, light);
    }
  }
}
