// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The speed bench's board and changes (README "Speed"), as the server writes them (server/src/mcad/idx.ts):
//
//   node mcad/solidworks/test/bench.ts <out dir> [--model <model.json>] [--tracks <n>]
//
// A board the size of a real one (131 footprints of 27 packages, two of them 100-pin connectors; 703 pads, 28 holes,
// a copper area and a keepout), or the McadModel in --model; --tracks adds that many tracks. Writes:
//   baseline.idx   the whole board
//   move.idx       the biggest footprint moved 2 mm, with its pads and holes
//   edit.idx       a board edit: a small footprint moved and turned, and a corner of the copper area dragged
//   pads.idx       one pad of the biggest footprint resized
// `SwHarness bench` then times them inside SolidWorks.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { diffObjects, objectsOf } from "../../../server/src/mcad/diff.ts";
import { formatOf, type ExternalId } from "../../../server/src/mcad/format.ts";
import "../../../server/src/mcad/idx.ts";
import type { Copper, McadModel, PadCopper, Path, Region, Vertex, ZoneCopper } from "../../../server/src/mcad/model.ts";
import { ctxOf, n } from "./fixture.ts";

const args = process.argv.slice(2);
const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const out = resolve(args[0] ?? ".");
mkdirSync(out, { recursive: true });

type Xy = [number, number];
const turn = ([x, y]: Xy, deg: number): Xy => {
  const t = (deg * Math.PI) / 180;
  return [x * Math.cos(t) + y * Math.sin(t), -x * Math.sin(t) + y * Math.cos(t)];
};

/** A rounded rectangle as the core exports one: a 20-sided polygon (mm). */
function rounded(w: number, h: number): Xy[] {
  const r = Math.min(w, h) / 4;
  const corners = [
    [w / 2 - r, h / 2 - r],
    [-w / 2 + r, h / 2 - r],
    [-w / 2 + r, -h / 2 + r],
    [w / 2 - r, -h / 2 + r],
  ];
  return corners.flatMap(([x, y], k) =>
    [0, 1, 2, 3, 4].map((i): Xy => {
      const a = ((k * 90 + i * 22.5) * Math.PI) / 180;
      return [x + r * Math.cos(a), y + r * Math.sin(a)];
    }),
  );
}

interface Package {
  name: string;
  ref: string;
  w: number;
  h: number;
  pads: { x: number; y: number; w: number; h: number; drill?: number }[];
}

/** Pads in two rows. */
function pack(ref: string, name: string, pins: number, pitch: number, span: number, pad: Xy, drill?: number): Package {
  const row = Math.ceil(pins / 2);
  const pads = Array.from({ length: pins }, (_, i) => ({
    x: ((i % row) - (row - 1) / 2) * pitch,
    y: pins === 1 ? 0 : i < row ? span / 2 : -span / 2,
    w: pad[0],
    h: pad[1],
    drill,
  }));
  return { name, ref, w: row * pitch + 1, h: span + pad[1] + 0.5, pads };
}

function board(tracks: number): McadModel {
  const conn = pack("J", "Connector:Mezzanine_2x50_P0.5mm", 100, 0.5, 5, [0.3, 1.2]);
  const kinds: [Package, number][] = [
    [conn, 2],
    [pack("J", "Connector:Header_2x12_P2.54mm", 24, 2.54, 2.54, [1.7, 1.7], 1), 1],
    [pack("H", "MountingHole:M2.5_Pad", 1, 1, 0, [5, 5], 2.7), 4],
    [pack("TP", "TestPoint:Pad_1mm", 1, 1, 0, [1, 1]), 10],
    [pack("U", "Package_SO:SOIC-8", 8, 1.27, 5, [0.6, 1.9]), 8],
    [pack("U", "Package_LGA:LGA-71", 71, 0.5, 5, [0.3, 0.8]), 1],
    [pack("U", "Package_TO:SOT-23-5", 5, 0.95, 2.6, [0.6, 1.1]), 12],
    // The rest are two-pad parts of 20 sizes
    ...Array.from({ length: 20 }, (_, i): [Package, number] => [pack("R", `Passive:Size_${i}`, 2, 1, 0.8 + i * 0.1, [0.6 + i * 0.02, 0.6]), i < 13 ? 5 : 4]),
  ];
  const copper = (layer: string) => ({ name: layer, type: "copper" as const, layer, thickness: n(0.035) });
  const core = (k: number) => ({ name: `dielectric ${k}`, type: "dielectric" as const, thickness: n(k === 2 ? 0.5 : 0.48), material: "FR4" });
  const m: McadModel = {
    board: { thickness: n(1.6), outline: [{ outer: [v(0, 0), v(160, 0), v(160, 120), v(0, 120)], holes: [] }], valid: true, edgeItems: ["e1"] },
    stackup: [copper("F.Cu"), core(1), copper("In1.Cu"), core(2), copper("In2.Cu"), core(3), copper("B.Cu")],
    components: [],
    holes: [],
    copper: [],
    keepouts: [],
  };
  kinds
    .flatMap(([p, count]) => Array.from({ length: count }, () => p))
    .forEach((p, k) => {
      const id = `c${k + 1}`;
      const side = k % 5 < 3 ? "bottom" : "top";
      const rot = p.ref === "J" ? 0 : (k * 90) % 360;
      const [cx, cy]: Xy = p.ref === "J" ? [30 + 35 * ((k * 2) % 3), 12] : [8 + (k % 15) * 10, 26 + Math.floor(k / 15) * 10];
      const at = ([x, y]: Xy): Vertex => {
        const [dx, dy] = turn([x, side === "bottom" ? -y : y], rot);
        return v(cx + dx, cy + dy);
      };
      const outline = [-1, 1, 1, -1].map((sx, j): Xy => [(sx * p.w) / 2, ((j < 2 ? -1 : 1) * p.h) / 2]);
      m.components.push({
        kiid: id,
        ref: `${p.ref}${k + 1}`,
        value: "x",
        fpid: p.name,
        x: n(cx),
        y: n(cy),
        rot,
        side,
        locked: false,
        dnp: false,
        outline: [{ outer: outline.map(at), holes: [] }],
        models: [],
        fp: `f-${id}`,
      });
      p.pads.forEach((pad, j) => {
        const kiid = `${id}-${j}`;
        const net = `N${(k + j) % 40}`;
        const [x, y] = at([pad.x, pad.y]);
        const outer = rounded(pad.w, pad.h).map(([a, b]) => at([pad.x + a, pad.y + b]));
        if (pad.drill) m.holes.push({ kiid, owner: id, kind: "pad", x, y, w: n(pad.drill), h: n(pad.drill), rot: 0, plated: true, net });
        for (const layer of pad.drill ? ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"] : [side === "top" ? "F.Cu" : "B.Cu"])
          m.copper.push({ kiid, class: "PAD", layer, net, editable: false, fp: `p-${kiid}`, owner: id, name: String(j + 1), region: [{ outer, holes: [] }] });
      });
    });
  for (let i = 0; i < tracks; i++) {
    const [x, y] = [5 + ((i * 7.3) % 145), 24 + ((i * 3.7) % 75)];
    m.copper.push({
      kiid: `t${i}`,
      class: "PCB_TRACK",
      layer: i % 2 ? "B.Cu" : "F.Cu",
      net: `N${i % 40}`,
      editable: false,
      fp: `t-${i}`,
      width: n(0.2),
      start: [n(x), n(y)],
      end: [n(x + 1 + (i % 9)), n(y + (i % 4))],
    });
  }
  m.copper.push({
    kiid: "z1",
    class: "ZONE",
    layer: "F.Cu",
    net: "N1",
    editable: true,
    fp: "z",
    layers: ["F.Cu"],
    name: "N1",
    fill: [],
    outline: { outer: [v(2, 108), v(158, 108), v(158, 118), v(2, 118)], holes: [] },
  });
  m.keepouts.push({
    kiid: "k1",
    name: "Antenna",
    layers: ["F.Cu", "B.Cu"],
    outline: { outer: [v(140, 2), v(158, 2), v(158, 18), v(140, 18)], holes: [] },
    noTracks: true,
    noVias: true,
    noPads: false,
    noCopper: true,
    noFootprints: false,
    fp: "k",
  });
  return m;
}

function v(x: number, y: number): Vertex {
  return [n(x), n(y)];
}

const file = option("--model");
const first: McadModel = file ? JSON.parse(readFileSync(file, "utf8")) : board(Number(option("--tracks") ?? 0));
const padsOf = (m: McadModel, id: string) => m.copper.filter((c): c is PadCopper => c.class === "PAD" && c.owner === id);
const bySize = [...first.components].sort((a, b) => padsOf(first, b.kiid).length - padsOf(first, a.kiid).length);
const biggest = bySize[0];
const smallest = bySize.filter((c) => padsOf(first, c.kiid).length > 0).pop()!;

/** Moves a footprint with its pads, holes and outline, and turns it @a deg about its origin. */
function place(m: McadModel, id: string, dx: number, dy: number, deg = 0) {
  const c = m.components.find((x) => x.kiid === id)!;
  const { x: cx, y: cy } = c;
  const moved = (x: number, y: number): Xy => {
    const [tx, ty] = turn([x - cx, y - cy], deg);
    return [Math.round(cx + tx) + n(dx), Math.round(cy + ty) + n(dy)];
  };
  const path = (p: Path): Path => p.map((q) => (q.length === 4 ? [...moved(q[0], q[1]), ...moved(q[2], q[3])] : moved(q[0], q[1])));
  const region = (r: Region): Region => ({ outer: path(r.outer), holes: r.holes.map(path) });
  c.outline = c.outline.map(region);
  for (const p of padsOf(m, id)) p.region = p.region.map(region);
  for (const h of m.holes.filter((x) => x.owner === id)) {
    [h.x, h.y] = moved(h.x, h.y);
    h.rot = (h.rot + deg) % 360;
  }
  [c.x, c.y] = moved(cx, cy);
  c.rot = (c.rot + deg) % 360;
}

const steps: [string, (m: McadModel) => void][] = [
  ["move", (m) => place(m, biggest.kiid, 2, 0)],
  [
    "edit",
    (m) => {
      place(m, smallest.kiid, 0.5, 0.5, 90);
      const zone = m.copper.find((c): c is ZoneCopper => c.class === "ZONE");
      if (zone) zone.outline.outer[0] = [zone.outline.outer[0][0] + n(1), zone.outline.outer[0][1] + n(1)];
    },
  ],
  [
    "pads",
    (m) => {
      const p = padsOf(m, biggest.kiid)[0];
      const outer = p.region[0].outer;
      const [x, y] = [0, 1].map((i) => outer.reduce((s, q) => s + q[i], 0) / outer.length);
      p.region = [{ outer: outer.map((q): Vertex => [Math.round(x + (q[0] - x) * 1.2), Math.round(y + (q[1] - y) * 1.2)]), holes: [] }];
    },
  ],
];

const f = formatOf("idx-4.5");
const ids = new Map<string, ExternalId>();
let model = first;
writeFileSync(join(out, "baseline.idx"), f.writeBaseline(model, ctxOf(ids, model)));
const count = (what: (c: Copper) => boolean) => first.copper.filter(what).length;
const size = (c: typeof biggest) => `${c.ref}: ${padsOf(first, c.kiid).length} pads`;
console.log(
  `baseline.idx: ${first.components.length} footprints of ${new Set(first.components.map((c) => c.fpid)).size} packages (${bySize.slice(0, 2).map(size).join(", ")}), ` +
    `${count((c) => c.class === "PAD")} pads, ${first.holes.length} holes, ${count((c) => c.class === "PCB_TRACK")} tracks`,
);
for (const [name, step] of steps) {
  const next = structuredClone(model);
  step(next);
  const changes = diffObjects(objectsOf(model), objectsOf(next));
  writeFileSync(join(out, `${name}.idx`), f.writeProposal(changes, ctxOf(ids, next)).text);
  console.log(`${name}.idx: ${changes.length} change(s)`);
  model = next;
}
