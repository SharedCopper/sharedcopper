// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A 2D canvas over the board canvas (no pointer events) for what isn't board data: collaborators'
// cursors, selections and drag previews (the presence channel), and the DRC markers a history operation
// left (the DRC panel's markers are the core's, drawn by pcbnew's painter). Drawn in CSS pixels from
// world coordinates through BoardView.worldToCss, so it tracks pans and zooms before the next
// frame lands.

import type { BoardView } from "../view";
import type { DrcMarker, PresenceState } from "./protocol";
import type { CollabSession } from "./session";

/** What it draws over: where a point (nm) is on the page now. */
export type OverlaidView = Pick<BoardView, "worldToCss" | "cssPerNm">;

export class Overlay {
  readonly canvas: HTMLCanvasElement;
  private readonly host: HTMLElement;
  private readonly view: OverlaidView;
  private readonly session: Pick<CollabSession, "peers">;
  private queued = false;
  /** What is under all the rest (plugins' layers). */
  readonly under: ((ctx: CanvasRenderingContext2D) => void)[] = [];
  /** Local tool graphics (zone outline in progress, corner handles), drawn last. */
  readonly painters: ((ctx: CanvasRenderingContext2D) => void)[] = [];
  /** DRC markers a history operation left (B1b), drawn ringed over the rest. */
  focus: DrcMarker[] = [];
  /** What a panel points at (the MCAD panel's change under the pointer or focus), ringed: a box, nm. */
  ring: [number, number, number, number] | null = null;

  /** Which peers' presence to draw (a schematic: only those on the sheet shown). */
  private readonly shows: (p: PresenceState) => boolean;

  constructor(host: HTMLElement, view: OverlaidView, session: Pick<CollabSession, "peers">, shows: (p: PresenceState) => boolean = () => true) {
    this.host = host;
    this.view = view;
    this.session = session;
    this.shows = shows;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "overlay-canvas";
    host.append(this.canvas);
  }

  /** Redraw on the next animation frame (coalesced). */
  draw() {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.paint();
    });
  }

  private paint() {
    const r = this.host.getBoundingClientRect();
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    const ctx = this.canvas.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, r.width, r.height);
    const k = this.view.cssPerNm();
    if (!k) return;
    for (const paint of this.under) paint(ctx);

    const box = (b: [number, number, number, number], dx = 0, dy = 0) => {
      const p = this.view.worldToCss(b[0] + dx, b[1] + dy), q = this.view.worldToCss(b[0] + b[2] + dx, b[1] + dy);
      return p && q ? { x: Math.min(p.x, q.x), y: p.y, w: b[2] * k, h: b[3] * k } : null;
    };

    const marker = (m: DrcMarker) => {
      const p = this.view.worldToCss(m.x, m.y);
      if (!p) return null;
      const color = m.severity === "error" ? "#ff3b30" : "#ffb020";
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - 7);
      ctx.lineTo(p.x + 6, p.y + 5);
      ctx.lineTo(p.x - 6, p.y + 5);
      ctx.closePath();
      ctx.fillStyle = color + "d0";
      ctx.fill();
      ctx.strokeStyle = "#000000a0";
      ctx.lineWidth = 1;
      ctx.stroke();
      return p;
    };
    // What a history operation left (its DRC report): the same markers, ringed, unconnected items too
    for (const m of this.focus) {
      const p = marker(m);
      if (!p) continue;
      ctx.beginPath();
      ctx.arc(p.x, p.y - 1, 11, 0, Math.PI * 2);
      ctx.strokeStyle = "#ffffffd0";
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    if (this.ring) {
      const q = box(this.ring);
      if (q) {
        const pad = 6;
        ctx.setLineDash([]);
        ctx.lineWidth = 4;
        ctx.strokeStyle = "#00000070";
        ctx.beginPath();
        ctx.roundRect(q.x - pad, q.y - pad, q.w + 2 * pad, q.h + 2 * pad, 6);
        ctx.stroke();
        ctx.lineWidth = 2;
        ctx.strokeStyle = "#ffffff";
        ctx.stroke();
      }
    }

    for (const peer of this.session.peers.values()) {
      const pr = peer.presence;
      if (!this.shows(pr)) continue;
      ctx.strokeStyle = peer.color;
      ctx.fillStyle = peer.color;

      // Their selection
      ctx.setLineDash([]);
      ctx.lineWidth = 2;
      for (const b of pr.boxes ?? []) {
        const q = box(b);
        if (q) ctx.strokeRect(q.x - 2, q.y - 2, q.w + 4, q.h + 4);
      }

      // Their drag in progress: where the items will land
      if (pr.drag) {
        const q = box(pr.drag.bbox, pr.drag.dx, pr.drag.dy);
        if (q) {
          ctx.setLineDash([6, 4]);
          ctx.globalAlpha = 0.25;
          ctx.fillRect(q.x, q.y, q.w, q.h);
          ctx.globalAlpha = 1;
          ctx.strokeRect(q.x, q.y, q.w, q.h);
          ctx.setLineDash([]);
        }
      }

      // Their zone outline in progress (or a corner being dragged)
      if (pr.polygon?.points?.length) {
        ctx.save();
        ctx.lineWidth = 1.5;
        const line = (pts: [number, number][]) => {
          ctx.beginPath();
          pts.forEach(([x, y], i) => {
            const p = this.view.worldToCss(x, y);
            if (p) (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y));
          });
          ctx.stroke();
        };
        line(pr.polygon.points);
        ctx.setLineDash([6, 4]);
        if (pr.polygon.leader.length) line(pr.polygon.leader);
        ctx.restore();
      }

      // Their graphic shape in progress (pcbnew's drawing tools)
      if (pr.shape?.lines?.length) {
        ctx.save();
        ctx.lineWidth = 1.5;
        ctx.setLineDash([6, 4]);
        for (const pts of pr.shape.lines) {
          ctx.beginPath();
          pts.forEach(([x, y], i) => {
            const p = this.view.worldToCss(x, y);
            if (p) (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y));
          });
          ctx.stroke();
        }
        ctx.restore();
      }

      // Their route (or router drag) in progress: the router's preview, in their colour
      if (pr.route) {
        ctx.save();
        ctx.globalAlpha = 0.6;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        for (const t of pr.route.tracks) {
          ctx.lineWidth = Math.max(1.5, t.width * k);
          ctx.beginPath();
          for (let i = 0; i + 1 < t.pts.length; i += 2) {
            const p = this.view.worldToCss(t.pts[i], t.pts[i + 1]);
            if (!p) continue;
            if (i === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
          }
          ctx.stroke();
        }
        for (const v of pr.route.vias) {
          const p = this.view.worldToCss(v.x, v.y);
          if (!p) continue;
          ctx.beginPath();
          ctx.arc(p.x, p.y, Math.max(2, (v.d / 2) * k), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // Their cursor: an arrow and a name tag
      if (pr.cursor) {
        const p = this.view.worldToCss(pr.cursor.x, pr.cursor.y);
        if (p) {
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(p.x, p.y + 16);
          ctx.lineTo(p.x + 4.5, p.y + 12);
          ctx.lineTo(p.x + 11, p.y + 12);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.font = "12px system-ui, sans-serif";
          const tw = ctx.measureText(peer.name).width;
          ctx.fillStyle = peer.color;
          ctx.fillRect(p.x + 10, p.y + 14, tw + 8, 16);
          ctx.fillStyle = "#ffffff";
          ctx.fillText(peer.name, p.x + 14, p.y + 26);
        }
      }
    }

    for (const paint of this.painters) paint(ctx);
  }
}
