// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Measure tool (Ctrl+Shift+M; PCB_VIEWER_TOOLS::MeasureTool) on the board page, driven one event per
// call in the page's core (core-harness/src/pcb_measure.h). A click (or a left drag) sets the origin, the pointer
// moves the end, a second click (or the drag's release) ends the measurement and the ruler stays; Esc clears the
// ruler, and a second Esc ends the tool. The snapping, Shift's 45° steps and the ruler's ticks and figures are
// KiCad's; the core draws the ruler in the board's view. Nothing here changes the board, and nobody else sees it.

import type { CoreClient } from "../client";
import { keys } from "../keys/keys";
import type { MeasureResult } from "../protocol";
import type { Point } from "../coords";
import type { ToolHandler } from "../view";
import { MoveQueue } from "./route";
import { modsOf } from "./tools";

export interface MeasureEvents {
  /** The tool or its ruler changed. */
  onState?(s: MeasureResult): void;
  /** The tool ended (Esc with nothing measured). */
  onEnd?(): void;
  onMessage?(text: string): void;
}

export class MeasureTool implements ToolHandler {
  state: MeasureResult = { ok: true, active: false, originSet: false, visible: false };
  private pressAt: Point | null = null;
  private readonly motions: MoveQueue;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly core: CoreClient,
    /** Whose keys it has: the board editor's or the footprint editor's. */
    private readonly editor: "board" | "fp",
    private readonly events: MeasureEvents = {},
  ) {
    this.motions = new MoveQueue(async (p) => {
      if (!this.state.originSet) return;
      this.publish(await this.core.request("sharedcopper.pcbmeasure.v1.Event", { type: "motion", x: p.x, y: p.y, mods: p.mods ?? 0 }));
    });
  }

  get active() {
    return this.state.active;
  }

  /** The ruler's figures as KiCad writes them ("x: …", "y: …", "r: …", "θ: …"). */
  get strings() {
    return this.state.strings ?? [];
  }

  /** Measuring: the view auto-pans, as the tool turns on auto-pan with its origin set. */
  autoPan() {
    return this.state.originSet;
  }

  start() {
    return this.serial(async () => this.publish(await this.core.request("sharedcopper.pcbmeasure.v1.Start", { units: "mm" })));
  }

  stop() {
    return this.serial(async () => {
      this.motions.clear();
      await this.motions.flush();
      this.publish(await this.core.request("sharedcopper.pcbmeasure.v1.Stop", {}));
    });
  }

  /** Esc: clears the ruler; with nothing shown, ends the tool. */
  cancel() {
    return this.send("cancel", this.pressAt ?? { x: 0, y: 0 }, 0);
  }

  press(world: Point) {
    this.pressAt = world;
    return Promise.resolve(false);
  }

  /** A left drag measures from the press to the release, as pcbnew's drag does. */
  dragStart(_world: Point, e: PointerEvent) {
    const at = this.pressAt;
    if (at) void this.send("down", at, modsOf(e));
    return Promise.resolve("item" as const);
  }

  dragMove(world: Point, e?: PointerEvent) {
    this.motions.push({ x: world.x, y: world.y, mods: e ? modsOf(e) : 0 });
  }

  dragEnd(world: Point, e?: PointerEvent) {
    void this.send("up", world, e ? modsOf(e) : 0);
  }

  dragCancel() {
    return this.cancel();
  }

  hover(world: Point, e: PointerEvent) {
    if (this.state.originSet) this.motions.push({ x: world.x, y: world.y, mods: modsOf(e) });
  }

  click(world: Point, _css: Point, e: PointerEvent) {
    void this.send("click", world, modsOf(e));
  }

  /** The tool's keys: Esc, and Ctrl+C (pcbnew's Copy: the figures while measuring). */
  key(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      void this.cancel();
      return true;
    }
    if (this.state.originSet && keys.is(e, `${this.editor}.measureCopy`)) {
      e.preventDefault();
      void this.copy();
      return true;
    }
    return false;
  }

  async copy() {
    const text = this.strings.join("\n");
    try {
      await navigator.clipboard.writeText(text);
      this.events.onMessage?.("Measurement copied.");
    } catch {
      this.events.onMessage?.("Could not copy measurement.");
    }
    return text;
  }

  private send(type: "click" | "down" | "up" | "cancel", p: Point, mods: number) {
    return this.serial(() =>
      this.motions.step(async () => {
        // KiCad ends the ruler at the last motion, not at the click: that motion may be one just dropped, and a touch has
        // no hover between its taps
        if (type !== "cancel" && this.state.originSet) this.publish(await this.core.request("sharedcopper.pcbmeasure.v1.Event", { type: "motion", x: p.x, y: p.y, mods }));
        const r = await this.core.request("sharedcopper.pcbmeasure.v1.Event", { type, x: p.x, y: p.y, mods });
        this.publish(r);
        if (r.ok && !r.active) this.events.onEnd?.();
        return r;
      }),
    );
  }

  private publish(r: MeasureResult) {
    if (!r.ok) {
      this.events.onMessage?.(r.error ?? "Measure Tool failed.");
      return r;
    }
    this.state = r;
    this.events.onState?.(r);
    return r;
  }

  /** One call at a time, in order. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
