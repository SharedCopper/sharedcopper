// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What each change of a peer's proposal does, for the review panel (docs/design/mcad-panel.md "Change rows"):
// its numbers (a footprint's move and turn, the outline's changed edges, a copper area's net), the board items
// it touches (the panel rings them, and a change whose items the board changed since is skipped), and the box
// around it before and after (the panel zooms there). Worked out once, when the proposal arrives, against the
// board's model then.

import type { Box, McadChangeLine, McadDelta } from "../../../app/src/collab/protocol.ts";
import type { ObjectChange } from "./diff.ts";
import type { ReadChange } from "./format.ts";
import type { McadModel, Path, Region } from "./model.ts";

const union = (a: Box | null, b: Box | null): Box | null => {
  if (!a) return b;
  if (!b) return a;
  const x0 = Math.min(a[0], b[0]);
  const y0 = Math.min(a[1], b[1]);
  return [x0, y0, Math.max(a[0] + a[2], b[0] + b[2]) - x0, Math.max(a[1] + a[3], b[1] + b[3]) - y0];
};

/** The box around paths' vertices and arc mid-points, nm. */
function boxOf(paths: Path[]): Box | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of paths)
    for (const v of p)
      for (let i = 0; i + 1 < v.length; i += 2) {
        x0 = Math.min(x0, v[i]);
        y0 = Math.min(y0, v[i + 1]);
        x1 = Math.max(x1, v[i]);
        y1 = Math.max(y1, v[i + 1]);
      }
  return x0 <= x1 ? [x0, y0, x1 - x0, y1 - y0] : null;
}

const pathsOf = (regions: Region[]) => regions.flatMap((r) => [r.outer, ...r.holes]);

/** An angle in (-180, 180]. */
function turn(deg: number) {
  let a = deg % 360;
  if (a <= -180) a += 360;
  if (a > 180) a -= 360;
  return Math.round(a * 1e6) / 1e6 + 0;
}

/** A path's edges, each the same string whichever way it runs (a vertex ends its edge; an arc carries its mid). */
function edgesOf(regions: Region[]): Set<string> {
  const out = new Set<string>();
  for (const p of pathsOf(regions)) {
    if (p.length === 1) {
      out.add(`circle ${p[0].join(",")}`);
      continue;
    }
    for (let i = 0; i < p.length; i++) {
      const a = p[(i + p.length - 1) % p.length];
      const b = p[i];
      const ends = [`${a[0]},${a[1]}`, `${b[0]},${b[1]}`].sort();
      out.add(`${ends.join(">")}${b.length === 4 ? ` via ${b[2]},${b[3]}` : ""}`);
    }
  }
  return out;
}

/** How many edges of the outline differ (the larger of those gone and those new). */
function edgesChanged(before: Region[], after: Region[]) {
  const a = edgesOf(before);
  const b = edgesOf(after);
  let gone = 0;
  let added = 0;
  for (const e of a) if (!b.has(e)) gone++;
  for (const e of b) if (!a.has(e)) added++;
  return Math.max(gone, added);
}

/** Where a footprint's outline lands when it moves from (x, y, rot) to (x2, y2, rot2): its box. */
function movedBox(paths: Path[], from: { x: number; y: number; rot: number }, to: { x: number; y: number; rot: number }): Box | null {
  const r = ((to.rot - from.rot) * Math.PI) / 180;
  const [c, s] = [Math.cos(r), Math.sin(r)];
  // KiCad's Y is down: a CCW turn as KiCad shows it is clockwise in these coordinates
  const moved = paths.map((p) =>
    p.map((v) => {
      const dx = v[0] - from.x;
      const dy = v[1] - from.y;
      return [to.x + dx * c + dy * s, to.y - dx * s + dy * c] as [number, number];
    }),
  );
  return boxOf(moved);
}

/** The line a peer's change gets in the proposal's summary, against the board's @a model when it arrived. */
export function changeLine(c: ReadChange, model: McadModel): McadChangeLine {
  const ch = c.change;
  const line: McadChangeLine = { id: ch.id, what: c.what, group: c.group, object: c.object ?? `peer:${c.external}` };
  switch (ch.op) {
    case "place": {
      line.change = "changed";
      line.kiids = [ch.kiid];
      const comp = model.components.find((x) => x.kiid === ch.kiid);
      if (!comp) break;
      const to = { x: ch.x ?? comp.x, y: ch.y ?? comp.y, rot: ch.rot ?? comp.rot };
      const delta: McadDelta = {};
      if (to.x !== comp.x) delta.dx = to.x - comp.x;
      if (to.y !== comp.y) delta.dy = to.y - comp.y;
      const drot = turn(to.rot - comp.rot);
      if (drot) delta.drot = drot;
      if (ch.side && ch.side !== comp.side) delta.flipped = ch.side;
      line.delta = delta;
      const paths = pathsOf(comp.outline);
      line.bbox = union(boxOf(paths), movedBox(paths, comp, to));
      break;
    }
    case "outline":
      line.change = "changed";
      line.kiids = [...model.board.edgeItems];
      line.delta = { edges: edgesChanged(model.board.outline, ch.outline) };
      line.bbox = union(boxOf(pathsOf(model.board.outline)), boxOf(pathsOf(ch.outline)));
      break;
    case "copper": {
      const now = ch.kiid ? model.copper.find((x) => x.kiid === ch.kiid && (!ch.layer || x.layer === ch.layer)) : undefined;
      line.change = ch.kiid ? "changed" : "added";
      line.kiids = ch.kiid ? [ch.kiid] : [];
      const layer = ch.layer ?? now?.layer;
      const net = ch.net !== undefined ? ch.net : (now?.net ?? null);
      line.delta = { ...(layer ? { layer } : {}), net };
      const was = now?.class === "ZONE" ? pathsOf([now.outline]) : now?.class === "PCB_SHAPE" ? pathsOf(now.region) : [];
      line.bbox = union(boxOf(was), boxOf(pathsOf([ch.outline])));
      break;
    }
    case "keepout": {
      const now = ch.kiid ? model.keepouts.find((x) => x.kiid === ch.kiid) : undefined;
      line.change = ch.kiid ? "changed" : "added";
      line.kiids = ch.kiid ? [ch.kiid] : [];
      line.bbox = union(now ? boxOf(pathsOf([now.outline])) : null, boxOf(pathsOf([ch.outline])));
      break;
    }
    case "remove": {
      line.change = "removed";
      line.kiids = [ch.kiid];
      const copper = model.copper.filter((x) => x.kiid === ch.kiid);
      const keepout = model.keepouts.find((x) => x.kiid === ch.kiid);
      let box: Box | null = null;
      for (const x of copper) box = union(box, boxOf(x.class === "ZONE" ? pathsOf([x.outline]) : x.class === "PCB_SHAPE" ? pathsOf(x.region) : []));
      if (keepout) box = union(box, boxOf(pathsOf([keepout.outline])));
      line.bbox = box;
      break;
    }
  }
  return line;
}

/** What a board change a peer hasn't taken yet says in the panel ("U3 moved", "board outline updated"). */
export function pendingText(c: ObjectChange): string {
  const o = c.now;
  const verb = c.change === "added" ? "added" : c.change === "removed" ? "removed" : "changed";
  switch (o.kind) {
    case "board":
      return "board outline updated";
    case "component": {
      const b = c.before?.kind === "component" ? c.before.value : undefined;
      if (c.change !== "modified" || !b) return `${o.value.ref} ${verb}`;
      if (b.side !== o.value.side) return `${o.value.ref} flipped`;
      if (b.x !== o.value.x || b.y !== o.value.y || b.rot !== o.value.rot) return `${o.value.ref} moved`;
      return `${o.value.ref} changed`;
    }
    case "hole":
      return `${o.value.kind === "via" ? "via" : "hole"} ${verb}`;
    case "copper": {
      const noun = o.value.class === "ZONE" ? "zone" : o.value.class === "PCB_SHAPE" ? "copper area" : o.value.class === "PAD" ? "pad" : o.value.class.replace(/^PCB_/, "").toLowerCase();
      return `${noun} on ${o.value.layer} ${verb}`;
    }
    case "keepout":
      return `keepout${o.value.name ? ` ${o.value.name}` : ""} ${verb}`;
  }
}
