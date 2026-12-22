// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The zone tool on top of the core (core-harness/src/zones.h):
//
//  - ZoneDrawTool (KiCad's "Add Filled Zone", Ctrl+Shift+Z): each click adds a corner, the leader
//    follows the pointer with KiCad's polygon geometry manager (45° or free; / toggles), a click on
//    the first corner or a double click closes the outline and creates the zone with the settings
//    in the zone panel, filled (or a rule area, Ctrl+Shift+K). Backspace removes the last corner,
//    Escape abandons the outline. With cutoutOf set (pcbnew's Add Zone Cutout, Shift+C), the
//    outline is taken out of that zone instead, and the next cutout comes out of what is left. With
//    similarTo set (pcbnew's Add a Similar Zone), the new zones have that zone's settings.
//
// The outline in progress is drawn on the overlay and sent as presence; creating a zone is one commit
// in the core, so one op group for the collaborators (the fill travels with it). A zone's corners are
// edited by pcbnew's point editor (point-edit.ts).

import type { CoreClient } from "../client";
import type { EditResult, Pt, ZoneDrawState, ZoneSettings } from "../protocol";
import type { BoardView, ToolHandler } from "../view";
import { modsOf, MoveQueue } from "./route";
import type { ToolSession } from "./session";

type Point = { x: number; y: number };

export interface ZoneCallbacks {
  /** The settings a new zone gets (from the zone panel; or, asked for as in KiCad, null: there is to be none). */
  newZoneSettings(): ZoneSettings | Promise<ZoneSettings | null>;
  onState?(state: ZoneDrawState | null, message?: string): void;
  onCreated?(kiid: string): void;
  onContextMenu?(world: Point, css: Point, e: PointerEvent): void;
}

/** Draw a polyline of world points on the overlay. */
export function strokeWorld(ctx: CanvasRenderingContext2D, view: BoardView, pts: Pt[], close = false) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => {
    const p = view.worldToCss(x, y);
    if (!p) return;
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  });
  if (close) ctx.closePath();
  ctx.stroke();
}

export class ZoneDrawTool implements ToolHandler {
  state: ZoneDrawState | null = null;
  mode: "45" | "free" = "45";
  /** pcbnew's Add Zone Cutout: the zone the next outline is cut out of. */
  cutoutOf: string | null = null;
  /** pcbnew's Add a Similar Zone: the zone whose settings the next ones get. */
  similarTo: string | null = null;
  private busy: Promise<unknown> = Promise.resolve();
  private readonly moves: MoveQueue;
  private lastPresence = 0;

  constructor(
    private readonly core: CoreClient,
    private readonly view: BoardView,
    private readonly session: ToolSession & { readonly color: string },
    private readonly callbacks: ZoneCallbacks,
  ) {
    this.moves = new MoveQueue(async (p) => {
      if (!this.drawing) return;
      this.update(await this.core.request("sharedcopper.zone.v1.DrawMove", p));
    });
  }

  get drawing() {
    return !!this.state?.drawing;
  }

  autoPan() {
    return this.drawing;
  }

  press() {
    return Promise.resolve(false);
  }

  dragMove() {}

  dragEnd() {}

  hover(world: Point, e: PointerEvent) {
    if (this.drawing) this.moves.push({ x: world.x, y: world.y, mods: modsOf(e) });
  }

  click(world: Point, _css: Point, e: PointerEvent) {
    void this.clickAt({ x: world.x, y: world.y, mods: modsOf(e) });
  }

  doubleClick() {
    void this.finish();
  }

  contextMenu(world: Point, css: Point, e: PointerEvent) {
    this.callbacks.onContextMenu?.(world, css, e);
  }

  /** Start an outline here, add a corner, or close it on its first corner. */
  clickAt(p: { x: number; y: number; mods?: number }) {
    return this.serial(async () => {
      this.moves.clear();
      await this.moves.flush();
      if (!this.drawing) {
        const settings = this.cutoutOf || this.similarTo ? null : await this.callbacks.newZoneSettings();
        if (!settings && !this.cutoutOf && !this.similarTo) return null;
        const r = await this.core.request("sharedcopper.zone.v1.DrawBegin", {
          x: p.x,
          y: p.y,
          settings: this.cutoutOf
            ? { cutout: this.cutoutOf, mode: this.mode }
            : this.similarTo
              ? { similar: this.similarTo, mode: this.mode }
              : { ...settings, mode: this.mode },
        });
        this.update(r);
        return r;
      }
      const r = await this.core.request("sharedcopper.zone.v1.DrawClick", p);
      return this.afterStep(r);
    });
  }

  moveTo(p: { x: number; y: number; mods?: number }) {
    return this.serial(async () => {
      this.moves.push(p);
      await this.moves.flush();
      return this.state;
    });
  }

  finish() {
    return this.serial(async () => (this.drawing ? this.afterStep(await this.core.request("sharedcopper.zone.v1.DrawFinish", {})) : null));
  }

  cancel() {
    return this.serial(async () => {
      this.moves.clear();
      await this.moves.flush();
      this.update(await this.core.request("sharedcopper.zone.v1.DrawCancel", {}));
      this.session.presence({ polygon: null });
    });
  }

  undoCorner() {
    return this.serial(async () => this.update(await this.core.request("sharedcopper.zone.v1.DrawUndo", {})));
  }

  toggleMode() {
    this.mode = this.mode === "45" ? "free" : "45";
    return this.serial(async () => {
      if (this.drawing) this.update(await this.core.request("sharedcopper.zone.v1.DrawMode", { mode: this.mode }));
      else this.callbacks.onState?.(this.state);
    });
  }

  key(e: KeyboardEvent): boolean {
    if (e.key === "Escape") {
      if (!this.drawing) return false;
      void this.cancel();
    } else if (e.key === "Backspace" && this.drawing) {
      void this.undoCorner();
    } else if (e.key === "End" && this.drawing) {
      void this.finish();
    } else if (e.key === "/" || (e.key === " " && e.shiftKey)) {
      void this.toggleMode();
    } else {
      return false;
    }
    e.preventDefault();
    return true;
  }

  /** The outline in progress, for the overlay. */
  paint(ctx: CanvasRenderingContext2D) {
    const s = this.state;
    if (!s?.drawing || !s.points?.length) return;
    ctx.save();
    ctx.strokeStyle = this.session.color;
    ctx.lineWidth = 1.5;
    strokeWorld(ctx, this.view, s.points);
    ctx.setLineDash([6, 4]);
    if (s.leader?.length) strokeWorld(ctx, this.view, s.leader);
    ctx.globalAlpha = 0.5;
    if (s.loop?.length) strokeWorld(ctx, this.view, s.loop);
    ctx.restore();
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.busy.then(fn, fn);
    this.busy = p.catch(() => undefined);
    return p;
  }

  private async afterStep(r: ZoneDrawState) {
    if (r.ops) {
      const ops = r.ops;
      // (the new zone is filled already, a cutout's pieces too; refill only the zones they overlap)
      await this.session.edit(async (): Promise<EditResult> => ({ ok: true, ops }), { refill: r.filled ?? (r.kiid ? [r.kiid] : undefined) });
      this.session.presence({ polygon: null });
      if (this.cutoutOf) this.cutoutOf = r.kiid ?? null;
      if (r.kiid) this.callbacks.onCreated?.(r.kiid);
    }
    this.update(r);
    return r;
  }

  private update(r: ZoneDrawState) {
    if (r.ok || r.drawing !== undefined) this.state = r;
    if (r.mode) this.mode = r.mode;
    this.callbacks.onState?.(this.state, r.ok ? r.warning : r.error);
    const now = performance.now();
    if (this.drawing && now - this.lastPresence > 30) {
      this.lastPresence = now;
      this.session.presence({
        polygon: { layerName: "", points: r.points ?? [], leader: [...(r.leader ?? []), ...(r.loop ?? [])] },
      });
    }
  }
}
