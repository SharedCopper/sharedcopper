// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's point editor on the selected graphic shapes, zones and generators (core-harness/src/point_edit.h):
// the handles the core draws on a selected line, arc, rectangle, circle, ellipse, polygon or curve, a
// zone (its outline's and its holes' corners and edges), a tuning pattern (its ends, amplitude and spacing) or a via stitch area (its outline), the one under
// the pointer, and a drag of it, all pcbnew's (grid, snapping, the 45° constraint with Ctrl's
// override, the arc edit mode, the geometric constraints the drag carries along, one commit when the
// button comes up). The select tool asks here first: a press on a hovered handle drags the handle,
// anything else is the selection tool's. Others' edits wait during the drag, as during a move; a zone's
// outline is sent to them as it is dragged. Create Corner, Remove Corner and Chamfer Corner (the context
// menu's) are one commit each, the zones they left stale refilled with it.

import type { CoreClient } from "../client";
import type { EditResult, PointEditCorner, PointEditResult } from "../protocol";
import { MoveQueue } from "./route";
import type { CollabSession } from "./session";

type Point = { x: number; y: number };

export class PointEditor {
  state: PointEditResult = { ok: true, active: false, hovered: false, dragging: false, points: [] };
  private readonly motions: MoveQueue;
  private queue: Promise<unknown> = Promise.resolve();
  private drags: MoveQueue | null = null;
  private held = false;
  private lastPresence = 0;

  constructor(
    private readonly core: CoreClient,
    private readonly session: CollabSession,
    private readonly onChange: (s: PointEditResult) => void = () => undefined,
  ) {
    this.motions = new MoveQueue(async (p) => {
      if (!this.state.active || this.state.dragging) return;
      this.publish(await this.core.request("sharedcopper.pointedit.v1.Event", { type: "motion", x: p.x, y: p.y, mods: p.mods ?? 0 }));
    });
  }

  /** A handle is under the pointer: a press there drags it. */
  get hovered() {
    return this.state.active && this.state.hovered;
  }

  get dragging() {
    return this.held;
  }

  /**
   * The selection changed: show its handles, or none. @a shapes: it has an item with handles (without
   * one and no handles shown, there is nothing to ask the core).
   */
  selectionChanged(shapes: boolean) {
    return this.serial(async () => {
      if (this.held || (!shapes && !this.state.active)) return this.state;
      this.publish(await this.core.request("sharedcopper.pointedit.v1.Begin", {}));
      return this.state;
    });
  }

  hover(world: Point, mods: number) {
    if (this.state.active && !this.held) this.motions.push({ x: world.x, y: world.y, mods });
  }

  /** The left button went down on the hovered handle: others' edits wait until the drag ends. */
  down(world: Point, mods: number) {
    this.held = true;
    const downDone = this.serial(async () => {
      this.motions.clear();
      await this.motions.flush();
      await this.session.beginDrag(async () => {
        const r = await this.core.request("sharedcopper.pointedit.v1.Event", { type: "down", x: world.x, y: world.y, mods });
        this.publish(r);
        return { ok: true };
      });
    });
    const showOthers = (r: PointEditResult) => {
      const now = performance.now();
      if (!r.outline?.length || now - this.lastPresence < 30) return;
      this.lastPresence = now;
      this.session.presence({ polygon: { layerName: "", points: [...r.outline, r.outline[0]], leader: [] } });
    };
    // The drag's moves go after the press
    this.drags = new MoveQueue(async (p) => {
      await downDone;
      const r = await this.core.request("sharedcopper.pointedit.v1.Event", { type: "drag", x: p.x, y: p.y, mods: p.mods ?? 0 });
      this.publish(r);
      showOthers(r);
    });
    return downDone;
  }

  drag(world: Point, mods: number) {
    this.drags?.push({ x: world.x, y: world.y, mods });
  }

  /** The button came up: the drag is one commit (one group). */
  up(world: Point, mods: number) {
    const drags = this.drags;
    this.drags = null;
    return this.serial(async () => {
      if (drags) await drags.flush();
      await this.session.endDrag(async () => {
        const r = await this.core.request("sharedcopper.pointedit.v1.Event", { type: "up", x: world.x, y: world.y, mods });
        this.publish(r);
        return { ok: r.ok, error: r.error, ops: r.ops ?? [] };
      });
      this.held = false;
      this.session.presence({ polygon: null });
      return this.state;
    });
  }

  /** Esc during a drag: the handle goes back (nothing is committed). */
  cancel() {
    const drags = this.drags;
    this.drags = null;
    return this.serial(async () => {
      if (!this.held) return this.state;
      drags?.clear();
      if (drags) await drags.flush();
      await this.session.endDrag(async () => {
        this.publish(await this.core.request("sharedcopper.pointedit.v1.Event", { type: "cancel" }));
        return {} as Record<string, never>;
      });
      this.held = false;
      this.session.presence({ polygon: null });
      return this.state;
    });
  }

  /** What is under @a world: the corner actions pcbnew's context menu offers there. */
  probe(world: Point) {
    return this.serial(async () => {
      if (this.state.active && !this.held) {
        this.motions.clear();
        await this.motions.flush();
        this.publish(await this.core.request("sharedcopper.pointedit.v1.Event", { type: "motion", x: world.x, y: world.y, mods: 0 }));
      }
      return this.state.active ? (this.state.corners ?? null) : null;
    });
  }

  /** pcbnew's Create Corner, Remove Corner or Chamfer Corner at @a world, one commit. */
  corner(action: PointEditCorner, world: Point) {
    return this.serial(async (): Promise<EditResult> => {
      if (!this.state.active || this.held) return { ok: false, error: "Select a zone or a polygon first", ops: [] };
      this.motions.clear();
      await this.motions.flush();
      return this.session.edit(async () => {
        const r = await this.core.request("sharedcopper.pointedit.v1.Event", { type: "corner", action, x: world.x, y: world.y, mods: 0 });
        this.publish(r);
        return { ok: r.ok, error: r.error, ops: r.ops ?? [] };
      });
    });
  }

  /** Resolves once everything sent so far is answered (tests). */
  idle() {
    return this.serial(async () => {
      await this.motions.flush();
      await this.drags?.flush();
      return this.state;
    });
  }

  private publish(r: PointEditResult) {
    this.state = r;
    this.onChange(r);
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => undefined);
    return p;
  }
}
