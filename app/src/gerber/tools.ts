// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Gerber viewer's two tools. Select: a click shows what's under it, the same place again the next item there, and a
// drag moves the view. Measure: two clicks, or a drag, between points that snap to what's drawn; KiCad draws the ruler.

import type { Point } from "../coords";
import { modsOf } from "../collab/tools";
import type { BoardView, ToolHandler } from "../view";
import type { GerberDoc } from "./doc";
import type { GerberMeasured, GerberSnap, Vec } from "./types";

/** How near two clicks are for the second to be on the same place, CSS px. */
const SAME_PLACE = 4;
/** At most this many of the items under a click. */
const MOST = 24;

export class SelectTool implements ToolHandler {
  private last: Point | null = null;

  constructor(
    private readonly doc: GerberDoc,
    private readonly view: () => BoardView,
  ) {}

  press() {
    return Promise.resolve(false);
  }
  touchDrag() {
    return "pan" as const;
  }
  dragMove() {}
  dragEnd() {}

  async click(world: Point, css: Point) {
    const { doc } = this;
    const near = this.last && Math.hypot(css.x - this.last.x, css.y - this.last.y) <= SAME_PLACE;
    if (near && doc.picked.length > 1) return doc.pick(doc.picked, (doc.at + 1) % doc.picked.length);
    this.last = css;
    // (The place may have moved since the press: a pan under way)
    const { x, y } = this.view().worldToCss(world.x, world.y) ?? css;
    const { items } = await doc.client.request("sharedcopper.gerber.v1.Pick", { ...this.view().toCorePixels(x, y), most: MOST });
    await doc.pick(items);
  }

  /** What's under the pointer is another place now (the view moved, or the layers changed). */
  forget() {
    this.last = null;
  }
}

/** Shift: at 45° steps. Ctrl or Cmd: anywhere, not only on what's drawn. */
const SHIFT = 1;
const CTRL = 2;

export class MeasureTool implements ToolHandler {
  /** The ruler's ends (nm), once there are any. */
  from: Vec | null = null;
  to: Vec | null = null;
  /** Its second end is placed too. */
  done = false;
  measured: GerberMeasured | null = null;
  /** Where the next click goes. */
  snap: GerberSnap | null = null;

  /** Only the newest place of the pointer matters while the Worker is still at the one before it. */
  private next: { world: Point; mods: number } | null = null;
  private busy: Promise<void> | null = null;

  constructor(
    private readonly doc: GerberDoc,
    private readonly view: () => BoardView,
    private readonly changed: () => void,
  ) {}

  press() {
    return Promise.resolve(false);
  }

  /** The other end follows the pointer: the view goes along at the canvas's edge. */
  autoPan() {
    return !!this.from && !this.done;
  }

  async dragStart(world: Point, e: PointerEvent) {
    await this.point(world, modsOf(e), true);
    return "item" as const;
  }

  dragMove(world: Point, e?: PointerEvent) {
    this.follow(world, e ? modsOf(e) : 0);
  }

  dragEnd(world: Point, e?: PointerEvent) {
    return this.point(world, e ? modsOf(e) : 0);
  }

  dragCancel() {
    return this.clear();
  }

  hover(world: Point, e: PointerEvent) {
    this.follow(world, modsOf(e));
  }

  click(world: Point, _css: Point, e: PointerEvent) {
    return this.point(world, modsOf(e));
  }

  /** The ruler taken away. @returns whether there was one. */
  async clear() {
    const had = !!this.from;
    this.next = null;
    await this.busy;
    this.from = this.to = this.measured = this.snap = null;
    this.done = false;
    await this.doc.client.request("sharedcopper.gerber.v1.Measure", null);
    this.changed();
    return had;
  }

  /** The unit changed: the ruler has its figures in it. */
  async redraw() {
    if (this.from && this.to) await this.rule(this.to);
  }

  /** The pointer is at @a world. */
  private follow(world: Point, mods: number) {
    this.next = { world, mods };
    this.busy ??= (async () => {
      while (this.next) {
        const { world, mods } = this.next;
        this.next = null;
        this.snap = await this.snapped(world, mods);
        if (this.from && !this.done) await this.rule(this.snap.at);
        this.changed();
      }
      this.busy = null;
    })().catch(() => void (this.busy = null));
  }

  /** An end of the ruler at @a world: its first (@a start, or none is there yet), or its second. */
  private async point(world: Point, mods: number, start = false) {
    this.next = null;
    await this.busy;
    if (start || !this.from || this.done) {
      this.from = null;
      const s = await this.snapped(world, mods);
      this.snap = s;
      this.from = s.at;
      this.done = false;
      await this.rule(s.at);
    } else {
      this.snap = await this.snapped(world, mods);
      await this.rule(this.snap.at);
      this.done = true;
    }
    this.changed();
  }

  private async snapped(world: Point, mods: number): Promise<GerberSnap> {
    const free: GerberSnap = { at: [world.x, world.y], kind: "free" };
    if (this.from && !this.done && mods & SHIFT) {
      const [x, y] = this.from;
      const step = Math.round(Math.atan2(world.y - y, world.x - x) / (Math.PI / 4)) * (Math.PI / 4);
      const along = (world.x - x) * Math.cos(step) + (world.y - y) * Math.sin(step);
      return { at: [x + along * Math.cos(step), y + along * Math.sin(step)], kind: "free" };
    }
    const css = mods & CTRL ? null : this.view().worldToCss(world.x, world.y);
    return css ? this.doc.client.request("sharedcopper.gerber.v1.Snap", this.view().toCorePixels(css.x, css.y)) : free;
  }

  private async rule(to: Vec) {
    this.to = to;
    const { measured } = await this.doc.client.request("sharedcopper.gerber.v1.Measure", { from: this.from!, to, units: this.doc.units });
    // (Unless the ruler was taken away since)
    if (this.from) this.measured = measured;
  }
}
