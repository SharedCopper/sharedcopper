// SPDX-License-Identifier: AGPL-3.0-or-later
// The others who have the board open, in its 3D view: what they have selected, move, and draw as lines on the board in
// their color, and their pointers with their names. The same presence the board's own canvas shows (collab/overlay.ts);
// a pointer that is itself in 3D says how high it is.

import type { PresenceState } from "../collab/protocol";
import type { Vec3 } from "./camera";
import type { SceneHead } from "./scene";
import type { Board3D } from "./view";

export interface Peer3D {
  clientId: string;
  name: string;
  color: string;
  presence: PresenceState;
}

/** Lines of one color: pairs of points, mm in the scene. */
export interface PeerLines {
  color: string;
  /** Pixels wide. */
  width: number;
  /** Seen through what covers them (the parts selected, which mostly cover their own outline). */
  through: boolean;
  points: number[];
}

type Where = Pick<SceneHead, "origin" | "thickness" | "footprints">;
type Point = [number, number];

const NM = 1e6;
/** Above the board's faces, so that no layer covers them. */
const LIFT = 0.08;
/** KiCad's PCB_LAYER_ID of the outer copper layers. */
const F_CU = 0;
const B_CU = 2;
const ROUND = 16;

/** A point of the board (nm, y down) in the scene (mm, y up, around the board's center). */
export const toScene = ([ox, oy]: Point, x: number, y: number): Point => [x / NM - ox, oy - y / NM];
export const fromScene = ([ox, oy]: Point, [x, y, z]: Vec3) => ({ x: Math.round((x + ox) * NM), y: Math.round((oy - y) * NM), z: Math.round(z * NM) });

export function peerLines({ color, presence: p }: Pick<Peer3D, "color" | "presence">, { origin, thickness, footprints }: Where): PeerLines[] {
  const top = thickness / 2 + LIFT;
  const both = [top, -top];
  const at = (points: Point[]) => points.map(([x, y]) => toScene(origin, x, y));
  const rect = (x: number, y: number, w: number, h: number): Point[] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]];
  const line = (into: number[], points: Point[], heights: number[]) => {
    for (const z of heights) {
      for (let i = 0; i + 1 < points.length; i++) into.push(...points[i], z, ...points[i + 1], z);
    }
  };

  const parts: number[] = [];
  const items: number[] = [];
  const doing: number[] = [];
  const byId = new Map(footprints.map((f) => [f.id, f]));
  const selection = p.selection ?? [];
  // (A box for each item, unless one was deleted meanwhile: then only the parts are known)
  const boxes = p.boxes?.length === selection.length ? p.boxes : [];
  for (const [i, id] of selection.entries()) {
    const f = byId.get(id);
    if (f) {
      const m = f.matrix;
      const corners = rect(...f.box).map(([x, y]): Point => [m[0] * x + m[4] * y + m[12], m[1] * x + m[5] * y + m[13]]);
      line(parts, corners, [f.back ? -top : top]);
    } else if (boxes[i]) line(items, at(rect(...boxes[i])), both);
  }
  if (p.drag) {
    const [x, y, w, h] = p.drag.bbox;
    line(doing, at(rect(x + p.drag.dx, y + p.drag.dy, w, h)), both);
  }
  if (p.polygon) for (const points of [p.polygon.points, p.polygon.leader]) line(doing, at(points), both);
  for (const points of p.shape?.lines ?? []) line(doing, at(points), both);
  for (const t of p.route?.tracks ?? []) {
    const points: Point[] = [];
    for (let i = 0; i + 1 < t.pts.length; i += 2) points.push([t.pts[i], t.pts[i + 1]]);
    line(doing, at(points), t.layer === F_CU ? [top] : t.layer === B_CU ? [-top] : both);
  }
  for (const v of p.route?.vias ?? []) {
    const circle = Array.from({ length: ROUND + 1 }, (_, i): Point => {
      const a = (i * 2 * Math.PI) / ROUND;
      return [v.x + (Math.cos(a) * v.d) / 2, v.y + (Math.sin(a) * v.d) / 2];
    });
    line(doing, at(circle), both);
  }
  return [
    { color, width: 2.5, through: true, points: parts },
    { color, width: 2, through: false, points: items },
    { color, width: 3, through: false, points: doing },
  ].filter((l) => l.points.length);
}

export class Peers3D {
  private readonly el = document.createElement("div");
  private readonly tags = new Map<string, HTMLElement>();
  private peers: Peer3D[] = [];
  private drawn = "[]";

  constructor(
    host: HTMLElement,
    private readonly view: Board3D,
  ) {
    this.el.className = "peers-3d";
    // (The page's list of who is here has them for a screen reader)
    this.el.setAttribute("aria-hidden", "true");
    host.append(this.el);
  }

  /** They, or the board, changed. */
  update(peers: Iterable<Peer3D>) {
    this.peers = [...peers];
    const { where } = this.view;
    const lines = where ? this.peers.flatMap((p) => peerLines(p, where)) : [];
    // (Most of what comes is a pointer that moved: nothing to draw)
    const now = JSON.stringify(lines);
    if (now !== this.drawn) this.view.setLines(lines);
    this.drawn = now;
    this.place();
  }

  /** Each pointer where the view has it now. */
  place() {
    const { where } = this.view;
    const gone = new Set(this.tags.keys());
    for (const { clientId, name, color, presence } of this.peers) {
      const c = presence.cursor;
      if (!c || !where) continue;
      const side = this.view.fromBelow ? -1 : 1;
      // (On the board's canvas a pointer is on neither side: it is shown on the one looked at)
      const z = c.z === undefined ? (side * where.thickness) / 2 : c.z / NM;
      const at = this.view.toScreen([...toScene(where.origin, c.x, c.y), z]);
      if (!at) continue;
      gone.delete(clientId);
      const tag = this.tags.get(clientId) ?? this.tag(clientId);
      tag.style.setProperty("--peer", color);
      tag.lastElementChild!.textContent = name;
      tag.classList.toggle("far", z * side < 0);
      tag.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px)`;
    }
    for (const id of gone) {
      this.tags.get(id)!.remove();
      this.tags.delete(id);
    }
  }

  private tag(id: string) {
    const tag = document.createElement("div");
    tag.className = "peer-3d";
    tag.append(document.createElement("i"), document.createElement("span"));
    this.tags.set(id, tag);
    this.el.append(tag);
    return tag;
  }

  dispose() {
    this.el.remove();
  }
}
