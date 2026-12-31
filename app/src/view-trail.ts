// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Back to an earlier zoom and position, and forward again, in every editor (KiCad's Undo and Redo Last Zoom, for panning
// too).

import { keys } from "./keys/keys";
import type { Viewport } from "./view";

/** A view counts once it has rested this long (ms). */
const REST = 400;
const KEPT = 50;

export class ViewTrail {
  private back: Viewport[] = [];
  private ahead: Viewport[] = [];
  private now: Viewport | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** On the way to this many views it was asked for (what is on the canvas meanwhile isn't a view of its own). */
  private going = 0;

  constructor(
    private readonly view: () => Viewport | null,
    private readonly show: (v: Viewport) => unknown,
  ) {}

  /** The view may have changed. */
  note() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.keep(), REST);
  }

  private keep() {
    clearTimeout(this.timer);
    if (this.going) return;
    const { now } = this;
    const v = this.view();
    if (!v) return;
    // (What rounding changes isn't another view)
    if (now && Math.abs(v.nmPerCssPixel / now.nmPerCssPixel - 1) < 0.002 && Math.hypot(v.cx - now.cx, v.cy - now.cy) < 3 * v.nmPerCssPixel) return;
    if (now) {
      this.back = [...this.back.slice(1 - KEPT), now];
      this.ahead = [];
    }
    this.now = v;
  }

  /** The view before this one, or (@a by 1) the one gone back from. */
  step(by: -1 | 1) {
    this.keep();
    const [from, to] = by < 0 ? [this.back, this.ahead] : [this.ahead, this.back];
    const v = from.pop();
    if (!v) return;
    to.push(this.now!);
    this.now = v;
    this.going++;
    void Promise.resolve(this.show(v)).finally(() => this.going--);
  }

  /** Something else is on the canvas: its views are its own. */
  forget() {
    clearTimeout(this.timer);
    this.back = [];
    this.ahead = [];
    this.now = null;
  }

  /** True: @a e was one of the keys. */
  key(e: KeyboardEvent, editor: "view" | "gbr" = "view"): boolean {
    const by = keys.is(e, `${editor}.back`) ? -1 : keys.is(e, `${editor}.forward`) ? 1 : 0;
    if (by) this.step(by);
    return !!by;
  }
}
