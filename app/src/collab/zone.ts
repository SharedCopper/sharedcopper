// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Zone tools on top of the core (core-harness/src/zones.h):
//
//  - ZoneDrawTool (KiCad's "Add Filled Zone", Ctrl+Shift+Z): each click adds a corner, the leader
//    follows the pointer with KiCad's polygon geometry manager (45° or free; / toggles), a click on
//    the first corner or a double click closes the outline and creates the zone with the settings
//    in the zone panel, filled (or a rule area, Ctrl+Shift+K). Backspace removes the last corner,
//    Escape abandons the outline. With cutoutOf set (pcbnew's Add Zone Cutout, Shift+C), the
//    outline is taken out of that zone instead, and the next cutout comes out of what is left.
//  - ZoneEditor: corner handles on the selected zone (KiCad's point editor): drag a corner to move
//    it, drag an edge's midpoint to add a corner, Delete removes the hovered corner; the zone is
//    refilled in the same commit.
//
// The outline in progress is drawn on the overlay and sent as presence; creating or editing a zone
// is one commit in the core, so one op group for the collaborators (the fill travels with it).

import type { CoreClient } from "../client";
import type { EditResult, Pt, ZoneDrawState, ZoneInfo, ZoneSettings } from "../protocol";
import type { BoardView, ToolHandler } from "../view";
import { modsOf, MoveQueue } from "./route";
import type { CollabSession } from "./session";

type Point = { x: number; y: number };

export interface ZoneCallbacks {
  /** The settings a new zone gets (from the zone panel). */
  newZoneSettings(): ZoneSettings;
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
  private busy: Promise<unknown> = Promise.resolve();
  private readonly moves: MoveQueue;
  private lastPresence = 0;

  constructor(
    private readonly core: CoreClient,
    private readonly view: BoardView,
    private readonly session: CollabSession,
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
        const r = await this.core.request("sharedcopper.zone.v1.DrawBegin", {
          x: p.x,
          y: p.y,
          settings: this.cutoutOf ? { cutout: this.cutoutOf, mode: this.mode } : { ...this.callbacks.newZoneSettings(), mode: this.mode },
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

/** Corner editing of the selected zone (pcbnew's point editor for zones). */
export class ZoneEditor {
  zone: ZoneInfo | null = null;
  /** The outline while a handle is dragged (drawn instead of the zone's). */
  private dragged: Pt[] | null = null;
  private drag: { index: number; insert: boolean } | null = null;
  hover = -1;

  constructor(
    private readonly core: CoreClient,
    private readonly view: BoardView,
    private readonly session: CollabSession,
    private readonly snap: (p: Point) => Point,
  ) {}

  async show(kiid: string | null) {
    this.zone = kiid ? (await this.core.request("sharedcopper.zone.v1.Info", { kiid })).info : null;
    this.dragged = null;
    this.drag = null;
  }

  /** Handles: corners, then edge midpoints, in CSS pixels. */
  private handles(): { x: number; y: number; index: number; insert: boolean }[] {
    const pts = this.dragged ?? this.zone?.outline ?? [];
    const out: { x: number; y: number; index: number; insert: boolean }[] = [];
    pts.forEach(([x, y], i) => {
      const p = this.view.worldToCss(x, y);
      if (p) out.push({ ...p, index: i, insert: false });
    });
    pts.forEach(([x, y], i) => {
      const [nx, ny] = pts[(i + 1) % pts.length];
      const p = this.view.worldToCss((x + nx) / 2, (y + ny) / 2);
      if (p) out.push({ ...p, index: i + 1, insert: true });
    });
    return out;
  }

  /** The handle under a CSS point (corners first), or null. */
  handleAt(css: Point) {
    if (!this.zone) return null;
    let best: { index: number; insert: boolean; d: number } | null = null;
    for (const h of this.handles()) {
      const d = Math.hypot(h.x - css.x, h.y - css.y);
      if (d <= 7 && (!best || d < best.d || (best.insert && !h.insert))) best = { index: h.index, insert: h.insert, d };
    }
    return best;
  }

  begin(handle: { index: number; insert: boolean }) {
    if (!this.zone) return;
    this.drag = handle;
    this.dragged = this.zone.outline.map((p) => [p[0], p[1]] as Pt);
    if (handle.insert) this.dragged.splice(handle.index, 0, this.dragged[handle.index - 1]);
  }

  move(world: Point) {
    if (!this.drag || !this.dragged) return;
    const p = this.snap(world);
    this.dragged[this.drag.index] = [p.x, p.y];
    this.session.presence({ polygon: { layerName: "", points: [...this.dragged, this.dragged[0]], leader: [] } });
  }

  async end(world: Point) {
    if (!this.drag || !this.dragged || !this.zone) return null;
    this.move(world);
    const outline = this.dragged;
    const kiid = this.zone.kiid;
    this.drag = null;
    const r = await this.session.edit(
      () => this.core.request("sharedcopper.zone.v1.SetOutline", { kiid, outline, holes: this.zone?.holes ?? [], refill: true }),
      { refill: [kiid] },
    );
    this.session.presence({ polygon: null });
    await this.show(kiid);
    return r;
  }

  /** Delete the corner under the pointer (a zone keeps at least 3). */
  async deleteCorner(index: number) {
    if (!this.zone || this.zone.outline.length <= 3) return null;
    const outline = this.zone.outline.filter((_, i) => i !== index);
    const kiid = this.zone.kiid;
    const r = await this.session.edit(
      () => this.core.request("sharedcopper.zone.v1.SetOutline", { kiid, outline, holes: this.zone?.holes ?? [], refill: true }),
      { refill: [kiid] },
    );
    await this.show(kiid);
    return r;
  }

  get dragging() {
    return !!this.drag;
  }

  paint(ctx: CanvasRenderingContext2D) {
    if (!this.zone) return;
    ctx.save();
    if (this.dragged) {
      ctx.strokeStyle = this.session.color;
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1.5;
      strokeWorld(ctx, this.view, this.dragged, true);
      ctx.setLineDash([]);
    }
    for (const h of this.handles()) {
      ctx.fillStyle = h.insert ? "#ffffff80" : "#ffffff";
      ctx.strokeStyle = "#000000";
      ctx.lineWidth = 1;
      const s = h.insert ? 3 : 4;
      ctx.fillRect(h.x - s, h.y - s, 2 * s, 2 * s);
      ctx.strokeRect(h.x - s, h.y - s, 2 * s, 2 * s);
    }
    ctx.restore();
  }
}
