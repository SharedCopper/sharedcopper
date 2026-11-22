// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The editing tool for M2, in TypeScript on top of the core (report §3.3 option c): select (hit
// test in the core), drag-move with a live preview (the core moves the items and redraws), delete,
// and a properties panel for a footprint's reference and value. Every change is a commit in the
// core, which is what makes it an op for the collaboration session.

import type { CoreClient } from "../client";
import type { HitItem, ItemInfo } from "../protocol";
import type { BoardView, ToolHandler } from "../view";
import type { CollabSession } from "./session";
import { MoveQueue, routePresence } from "./route";
import type { ZoneEditor } from "./zone";

type Point = { x: number; y: number };
type Box = [number, number, number, number];

/** Moves snap to the page's grid setting (nm). */
let GRID = 50_000;
const snap = (v: number) => Math.round(v / GRID) * GRID;

/** The grid moves snap to (the page's grid select). */
export function setMoveGrid(nm: number) {
  if (nm > 0) GRID = nm;
}

export interface ToolCallbacks {
  onSelection?(kiids: string[], info: ItemInfo | null): void;
  onPick?(item: HitItem | null, highlightedNet: number): void;
  onMessage?(text: string): void;
  /** The selection box changed (redraw the overlay). */
  onBox?(): void;
}

/** Items a drag moves with the router (KiCad's drag 45°), keeping their connections. */
const ROUTER_DRAGGED = new Set(["PCB_TRACK", "PCB_ARC", "PCB_VIA"]);

export class SelectMoveTool implements ToolHandler {
  selection: string[] = [];
  private hit: Promise<HitItem | null> = Promise.resolve(null);
  private pressHit: HitItem | null = null;
  private pressWorld: Point = { x: 0, y: 0 };
  private rdrag: { began: Promise<boolean>; moves: MoveQueue } | null = null;
  /** Drag tracks and vias with the router (true) or move them like any item (false). */
  routerDrag = true;
  /** Corner handles of a selected zone (set by the page). */
  zoneEditor: ZoneEditor | null = null;
  private handleDrag: { index: number; insert: boolean } | null = null;
  private drag: { start: Point; kiids: string[]; box: Box; began: Promise<boolean>; dx: number; dy: number } | null = null;
  private lastPresence = 0;
  private readonly core: CoreClient;
  private readonly view: BoardView;
  private readonly session: CollabSession;
  private readonly callbacks: ToolCallbacks;

  constructor(core: CoreClient, view: BoardView, session: CollabSession, callbacks: ToolCallbacks = {}) {
    this.core = core;
    this.view = view;
    this.session = session;
    this.callbacks = callbacks;
  }

  press(world: Point, css: Point): Promise<boolean> {
    this.handleDrag = this.zoneEditor?.handleAt(css) ?? null;
    if (this.handleDrag) return Promise.resolve(true);
    this.pressWorld = world;
    this.pressHit = null;
    this.hit = this.view.hitTest(css.x, css.y).then((h) => (this.pressHit = h));
    return this.hit.then((h) => !!h);
  }

  hover(world: Point, e: PointerEvent) {
    this.pointer = world;
    if (!this.zoneEditor?.zone) return;
    const r = this.view.canvas.getBoundingClientRect();
    const h = this.zoneEditor.handleAt({ x: e.clientX - r.left, y: e.clientY - r.top });
    const idx = h && !h.insert ? h.index : -1;
    if (idx !== this.zoneEditor.hover) {
      this.zoneEditor.hover = idx;
      this.view.canvas.style.cursor = idx >= 0 || h ? "move" : "";
    }
  }

  /** The selection box being dragged (world nm), for the overlay. */
  box: { from: Point; to: Point } | null = null;
  /** Clipboard text (KiCad's format) of the last copy here, if the system clipboard is unavailable. */
  private clipboard = "";
  /** Last pointer position (world), where Ctrl+V pastes. */
  pointer: Point = { x: 0, y: 0 };

  boxMove(from: Point, to: Point) {
    this.box = { from, to };
    this.callbacks.onBox?.();
  }

  /** KiCad's rules: dragged left to right, what is inside; right to left, what it touches. */
  async boxEnd(from: Point, to: Point, e: PointerEvent) {
    this.box = null;
    this.callbacks.onBox?.();
    const crossing = to.x < from.x;
    const { kiids } = await this.core.request("kicadweb.edit.v1.InBox", { x0: from.x, y0: from.y, x1: to.x, y1: to.y, crossing });
    await this.select(e.shiftKey ? [...new Set([...this.selection, ...kiids])] : kiids);
  }

  /** R / Shift+R: rotate the selection 90° counter-clockwise / clockwise. */
  async rotateSelection(degrees: number) {
    if (!this.selection.length) return null;
    const kiids = this.selection;
    const r = await this.session.edit(() => this.core.request("kicadweb.edit.v1.Rotate", { kiids, degrees }));
    if (!r.ok) this.callbacks.onMessage?.(`Can't rotate: ${r.error}`);
    await this.refresh();
    return r;
  }

  /** F: flip the selection to the other side. */
  async flipSelection() {
    if (!this.selection.length) return null;
    const kiids = this.selection;
    const r = await this.session.edit(() => this.core.request("kicadweb.edit.v1.Flip", { kiids }));
    if (!r.ok) this.callbacks.onMessage?.(`Can't flip: ${r.error}`);
    await this.refresh();
    return r;
  }

  /** Ctrl+C: the selection in KiCad's clipboard format (pastes into pcbnew too). */
  async copySelection() {
    if (!this.selection.length) return null;
    const r = await this.core.request("kicadweb.edit.v1.Copy", { kiids: this.selection });
    if (!r.ok) return r;
    this.clipboard = r.text;
    // The system clipboard too (pastes into pcbnew), without waiting: it may need a permission
    void navigator.clipboard?.writeText(r.text).catch(() => undefined);
    this.callbacks.onMessage?.(`Copied ${r.count} item${r.count === 1 ? "" : "s"}`);
    return r;
  }

  /** Ctrl+V: paste (the system clipboard if it holds KiCad items, else the last copy) at the pointer. */
  async paste(at: Point = this.pointer, text?: string) {
    // The system clipboard if it answers quickly (a permission prompt must not block the paste)
    const system = navigator.clipboard
      ? await Promise.race([
          navigator.clipboard.readText().catch(() => ""),
          new Promise<string>((resolve) => setTimeout(() => resolve(""), 300)),
        ])
      : "";
    let t = text ?? system;
    if (!/^\s*\((kicad_pcb|footprint)/.test(t)) t = this.clipboard;
    if (!t) return null;
    const p = { x: snap(at.x), y: snap(at.y) };
    const r = await this.session.edit(() => this.core.request("kicadweb.edit.v1.Paste", { text: t, x: p.x, y: p.y }));
    if (r.ok) await this.select((r as { kiids?: string[] }).kiids ?? []);
    else this.callbacks.onMessage?.(`Can't paste: ${r.error}`);
    return r;
  }

  /** Delete: the zone corner under the pointer, else the selection. */
  async deleteAtPointer() {
    if (this.zoneEditor?.zone && this.zoneEditor.hover >= 0) {
      const r = await this.zoneEditor.deleteCorner(this.zoneEditor.hover);
      this.zoneEditor.hover = -1;
      await this.refresh();
      return r;
    }
    return this.deleteSelection();
  }

  async click(_world: Point, _css: Point, e: PointerEvent) {
    if (this.handleDrag) {
      this.handleDrag = null;
      return;
    }
    const hit = await this.hit;
    if (!hit) {
      await this.select([]);
    } else if (e.shiftKey) {
      const s = new Set(this.selection);
      if (s.has(hit.top)) s.delete(hit.top);
      else s.add(hit.top);
      await this.select([...s]);
    } else {
      await this.select([hit.top]);
    }
    // As the M1 viewer: a click on copper also highlights its net
    const net = hit && hit.net > 0 && hit.net !== this.view.highlightedNet ? hit.net : 0;
    await this.view.highlightNet(net);
    this.callbacks.onPick?.(hit, net);
  }

  dragMove(world: Point) {
    if (this.handleDrag && this.zoneEditor) {
      if (!this.zoneEditor.dragging) this.zoneEditor.begin(this.handleDrag);
      this.zoneEditor.move(world);
      return;
    }
    if (this.rdrag || (!this.drag && this.routerDrag && this.pressHit && ROUTER_DRAGGED.has(this.pressHit.topClass))) {
      this.routerDragMove(world);
      return;
    }
    if (!this.drag) {
      // Set up synchronously so later moves don't start a second drag; the core drag begins once
      // the hit test is in. Offsets are totals from the press point, so early moves lose nothing.
      const drag = { start: this.pressWorld, kiids: [] as string[], box: [0, 0, 0, 0] as Box, began: Promise.resolve(false), dx: 0, dy: 0 };
      this.drag = drag;
      drag.began = this.beginDrag(drag);
    }
    const d = this.drag;
    d.dx = snap(world.x - d.start.x);
    d.dy = snap(world.y - d.start.y);
    this.core.notify("kicadweb.edit.v1.DragMove", { dx: d.dx, dy: d.dy });
    const now = performance.now();
    if (d.kiids.length && now - this.lastPresence > 30) {
      this.lastPresence = now;
      this.session.presence({ drag: { kiids: d.kiids, bbox: d.box, dx: d.dx, dy: d.dy } });
    }
  }

  private async beginDrag(d: { kiids: string[]; box: Box; dx: number; dy: number }) {
    const hit = await this.hit;
    if (!hit) return false;
    const kiids = this.selection.includes(hit.top) ? this.selection : [hit.top];
    // Start the core drag as soon as possible (the preview follows the pointer from then on); the
    // box for the presence preview is read before the items move
    d.box = await this.boxOf(kiids);
    const r = await this.session.beginDrag(() => this.core.request("kicadweb.edit.v1.DragBegin", { kiids }));
    if (!r.ok) return false;
    this.core.notify("kicadweb.edit.v1.DragMove", { dx: d.dx, dy: d.dy });
    d.kiids = kiids;
    if (kiids !== this.selection) void this.select(kiids);
    return true;
  }

  /** Drag a track or via with KiCad's router: its neighbours follow (drag 45°). */
  private routerDragMove(world: Point) {
    if (!this.rdrag) {
      const start = this.pressWorld;
      let began: Promise<boolean> = Promise.resolve(false);
      const moves = new MoveQueue(async (p) => {
        if (!(await began)) return;
        const r = await this.core.request("kicadweb.router.v1.DragMove", p);
        const now = performance.now();
        if (now - this.lastPresence > 30) {
          this.lastPresence = now;
          this.session.presence({ route: routePresence(r.state) });
        }
      });
      began = this.session
        .beginDrag(async () => {
          const r = await this.core.request("kicadweb.router.v1.DragBegin", { x: start.x, y: start.y });
          if (!r.ok) this.callbacks.onMessage?.(`Can't drag: ${r.error}`);
          return { ok: r.ok, error: r.error };
        })
        .then((r) => r.ok);
      this.rdrag = { began, moves };
    }
    this.rdrag.moves.push({ x: world.x, y: world.y });
  }

  async dragEnd(world: Point) {
    if (this.handleDrag && this.zoneEditor) {
      this.handleDrag = null;
      await this.zoneEditor.end(world);
      await this.refresh();
      return;
    }
    if (this.rdrag) {
      const rd = this.rdrag;
      this.rdrag = null;
      rd.moves.clear();
      await rd.moves.flush();
      if (!(await rd.began)) return;
      await this.session.endDrag(async () => {
        const r = await this.core.request("kicadweb.router.v1.DragEnd", { x: world.x, y: world.y });
        if (r.error) this.callbacks.onMessage?.(r.error);
        return { ok: r.ok, error: r.error, ops: r.ops ?? [] };
      });
      this.session.presence({ route: null });
      await this.refresh();
      return;
    }
    const d = this.drag;
    if (!d) return;
    this.dragMove(world);
    this.drag = null;
    this.session.presence({ drag: null });
    if (!(await d.began)) return;
    await this.session.endDrag(() => {
      this.core.notify("kicadweb.edit.v1.DragMove", { dx: d.dx, dy: d.dy });
      return this.core.request("kicadweb.edit.v1.DragEnd", {});
    });
    await this.refresh();
  }

  async deleteSelection() {
    if (!this.selection.length) return;
    const kiids = this.selection;
    await this.select([]);
    await this.session.edit(() => this.core.request("kicadweb.edit.v1.Delete", { kiids }));
  }

  async setProps(kiid: string, values: Record<string, string>) {
    const r = await this.session.edit(() => this.core.request("kicadweb.edit.v1.SetProps", { kiid, values }));
    await this.refresh();
    return r;
  }

  async select(kiids: string[]) {
    this.selection = kiids;
    await this.core.request("kicadweb.viewer.v1.SetSelection", { kiids });
    await this.refresh();
  }

  /** Re-read the selection after a change (an item may have moved, changed or gone). */
  async refresh() {
    const infos = await Promise.all(
      this.selection.map((kiid) => this.core.request("kicadweb.edit.v1.ItemInfo", { kiid }).then((r) => r.info)),
    );
    const alive = infos.filter((i): i is ItemInfo => !!i);
    if (alive.length !== this.selection.length) {
      this.selection = alive.map((i) => i.kiid);
      await this.core.request("kicadweb.viewer.v1.SetSelection", { kiids: this.selection });
    }
    this.session.presence({ selection: this.selection, boxes: alive.map((i) => i.bbox) });
    if (this.zoneEditor && !this.zoneEditor.dragging) {
      await this.zoneEditor.show(alive.length === 1 && alive[0].class === "ZONE" ? alive[0].kiid : null);
    }
    this.callbacks.onSelection?.(this.selection, alive.length === 1 ? alive[0] : null);
  }

  private async boxOf(kiids: string[]): Promise<Box> {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const kiid of kiids) {
      const { info } = await this.core.request("kicadweb.edit.v1.ItemInfo", { kiid });
      if (!info) continue;
      const [x, y, w, h] = info.bbox;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + w);
      y1 = Math.max(y1, y + h);
    }
    return Number.isFinite(x0) ? [x0, y0, x1 - x0, y1 - y0] : [0, 0, 0, 0];
  }
}
