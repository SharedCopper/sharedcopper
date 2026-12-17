// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Read-only copper in SolidWorks (src/Sync/SwBoard.Copper.cs): a board and the changes to it as the server writes them,
// applied in a hidden SolidWorks and checked there (SwHarness/CopperHarness.cs, which has the checks):
//
//   node mcad/solidworks/test/copper-test.ts <work dir>
//
// The board: U1 (top), U2 (bottom, turned) and U3 of one package; J1 with through-hole pads on four layers; tracks, an
// arc, a zone with a fill that has a hole, and a pad without a footprint's reference. The changes, in order:
//   move: J1 and its pads; pad: one pad of U1's made bigger; tracks: one moved, one removed, one added, and the fill;
//   remove: U3 and its pads; add: U4, like U2; later and after-upgrade: a track each; held: U2 moved, in another
//   package (refused while U2 is fixed in SolidWorks, then taken)
// Exits 1 if any check fails.

import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { diffObjects, objectsOf } from "../../../server/src/mcad/diff.ts";
import { formatOf, type ExternalId } from "../../../server/src/mcad/format.ts";
import "../../../server/src/mcad/idx.ts";
import type { McadModel, Path, TrackCopper, Vertex, ZoneCopper } from "../../../server/src/mcad/model.ts";
import { ctxOf, n, v } from "./fixture.ts";

const here = dirname(fileURLToPath(import.meta.url));
const harness = resolve(here, "../bin/harness/Debug/SwHarness.exe");
const work = join(resolve(process.argv[2] ?? join(here, "../bin/copper-test")), String(Date.now()));
mkdirSync(work, { recursive: true });

type Xy = [number, number];
interface Pad {
  x: number;
  y: number;
  w: number;
  h: number;
  drill?: number;
}
const LAYERS = ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"];
const SOIC: Pad[] = Array.from({ length: 8 }, (_, i) => ({ x: ((i % 4) - 1.5) * 1.27, y: i < 4 ? 2.5 : -2.5, w: i === 0 ? 0.9 : 0.6, h: 1.9 }));
const HEADER: Pad[] = Array.from({ length: 5 }, (_, i) => ({ x: i * 2.54, y: 0, w: 1.7, h: i === 0 ? 1.7 : 2, drill: 1 }));

/** A footprint as KiCad has it: its outline, pads and holes on the board (Y down, the bottom side mirrored). */
function footprint(m: McadModel, kiid: string, ref: string, fpid: string, pads: Pad[], x: number, y: number, rot: number, side: "top" | "bottom") {
  const t = (rot * Math.PI) / 180;
  const at = ([a, b0]: Xy): Vertex => {
    const b = side === "bottom" ? -b0 : b0;
    return v(x + a * Math.cos(t) + b * Math.sin(t), y - a * Math.sin(t) + b * Math.cos(t));
  };
  const box = (cx: number, cy: number, w: number, h: number): Path =>
    [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ].map(([i, j]) => at([cx + (i * w) / 2, cy + (j * h) / 2]));
  const [x0, x1] = [Math.min(...pads.map((p) => p.x)) - 1, Math.max(...pads.map((p) => p.x)) + 1];
  m.components.push({
    kiid, ref, value: "x", fpid, x: n(x), y: n(y), rot, side, locked: false, dnp: false,
    outline: [{ outer: box((x0 + x1) / 2, 0, x1 - x0, 4), holes: [] }],
    models: [],
    fp: `f-${kiid}`,
  });
  pads.forEach((p, i) => {
    const id = `${kiid}-${i}`;
    const [px, py] = at([p.x, p.y]);
    if (p.drill) m.holes.push({ kiid: id, owner: kiid, kind: "pad", x: px, y: py, w: n(p.drill), h: n(p.drill), rot: 0, plated: true, net: "GND" });
    for (const layer of p.drill ? LAYERS : [side === "top" ? "F.Cu" : "B.Cu"])
      m.copper.push({ kiid: id, class: "PAD", layer, net: "GND", editable: false, fp: `p-${id}`, owner: kiid, name: String(i + 1), region: [{ outer: box(p.x, p.y, p.w, p.h), holes: [] }] });
  });
}

const track = (kiid: string, layer: string, a: Xy, b: Xy, mid?: Xy): TrackCopper => ({
  kiid, class: mid ? "PCB_ARC" : "PCB_TRACK", layer, net: "GND", editable: false, fp: `t-${kiid}-${a}-${b}`, width: n(0.25),
  start: [n(a[0]), n(a[1])], end: [n(b[0]), n(b[1])], ...(mid ? { mid: [n(mid[0]), n(mid[1])] as Xy } : {}),
});
const rect = (x0: number, y0: number, x1: number, y1: number): Path => [v(x0, y0), v(x1, y0), v(x1, y1), v(x0, y1)];

const first: McadModel = {
  board: { thickness: n(1.6), outline: [{ outer: rect(0, 0, 60, 40), holes: [] }], valid: true, edgeItems: ["e1"] },
  stackup: LAYERS.flatMap((layer, i) => [
    ...(i ? [{ name: `dielectric ${i}`, type: "dielectric" as const, thickness: n(i === 2 ? 0.5 : 0.48), material: "FR4" }] : []),
    { name: layer, type: "copper" as const, layer, thickness: n(0.035) },
  ]),
  components: [],
  holes: [],
  copper: [
    track("t1", "F.Cu", [5, 5], [20, 5]),
    track("t2", "B.Cu", [5, 8], [20, 12]),
    track("t3", "F.Cu", [30, 5], [34, 9], [32.828427, 6.171573]),
    {
      kiid: "z1", class: "ZONE", layer: "F.Cu", net: "GND", editable: true, fp: "z1", layers: ["F.Cu"], name: "GND",
      outline: { outer: rect(40, 2, 58, 14), holes: [] },
      fill: [{ outer: rect(40.5, 2.5, 57.5, 13.5), holes: [rect(45, 5, 48, 8)] }],
    },
    { kiid: "p0", class: "PAD", layer: "F.Cu", net: "GND", editable: false, fp: "p0", owner: "nobody", name: "1", region: [{ outer: rect(50, 30, 52, 31), holes: [] }] },
  ],
  keepouts: [],
};
footprint(first, "c1", "U1", "SO:SOIC-8", SOIC, 12, 22, 0, "top");
footprint(first, "c2", "U2", "SO:SOIC-8", SOIC, 26, 22, 30, "bottom");
footprint(first, "c3", "U3", "SO:SOIC-8", SOIC, 40, 22, 135, "top");
footprint(first, "c4", "J1", "Conn:Header_1x05", HEADER, 10, 35, 0, "top");

function drop(m: McadModel, kiid: string) {
  m.components = m.components.filter((c) => c.kiid !== kiid);
  m.holes = m.holes.filter((h) => h.owner !== kiid);
  m.copper = m.copper.filter((c) => !(c.class === "PAD" && c.owner === kiid));
}

const steps: [string, (m: McadModel) => void][] = [
  ["move", (m) => {
    drop(m, "c4");
    footprint(m, "c4", "J1", "Conn:Header_1x05", HEADER, 14, 34, 90, "top");
  }],
  ["pad", (m) => {
    const p = m.copper.find((c) => c.kiid === "c1-3")!;
    if (p.class === "PAD") p.region[0].outer = p.region[0].outer.map(([x, y], i) => [x, y + n(i < 2 ? -0.4 : 0)] as Vertex);
  }],
  ["tracks", (m) => {
    m.copper = m.copper.filter((c) => c.kiid !== "t1" && c.kiid !== "t2");
    m.copper.push(track("t1", "F.Cu", [5, 6], [22, 6]), track("t4", "In1.Cu", [5, 10], [25, 10]));
    const z = m.copper.find((c): c is ZoneCopper => c.class === "ZONE")!;
    z.fill = [{ outer: rect(40.5, 2.5, 57.5, 13.5), holes: [rect(44, 4, 48, 8), rect(50, 5, 52, 9)] }];
    z.fp = "z1-refilled";
  }],
  ["remove", (m) => drop(m, "c3")],
  ["add", (m) => footprint(m, "c5", "U4", "SO:SOIC-8", SOIC, 45, 30, 45, "bottom")],
  ["later", (m) => m.copper.push(track("t5", "F.Cu", [5, 14], [9, 14]))],
  ["after-upgrade", (m) => m.copper.push(track("t6", "B.Cu", [5, 15], [9, 15]))],
  ["held", (m) => {
    drop(m, "c2");
    footprint(m, "c2", "U2", "SO:SOIC-8W", SOIC.map((p) => ({ ...p, x: p.x * 1.2, h: 2.2 })), 28, 24, 30, "bottom");
  }],
];

const f = formatOf("idx-4.5");
const ids = new Map<string, ExternalId>();
writeFileSync(join(work, "baseline.idx"), f.writeBaseline(first, ctxOf(ids, first)));
let model = first;
for (const [name, step] of steps) {
  const next = structuredClone(model);
  step(next);
  const changes = diffObjects(objectsOf(model), objectsOf(next));
  writeFileSync(join(work, `${name}.idx`), f.writeProposal(changes, ctxOf(ids, next)).text);
  model = next;
}

execFile(harness, ["copper", work, work], { encoding: "utf8", timeout: 1_800_000, maxBuffer: 1 << 28 }, (err, stdout, stderr) => {
  writeFileSync(join(work, "harness.log"), `${stdout}${stderr}`);
  console.log(stdout.trim());
  const errors = stderr.split("\n").filter((l) => l.trim() && !l.startsWith("["));
  if (err) console.log(errors.join("\n") || err.message);
  process.exit(err || /^FAIL/m.test(stdout) ? 1 : 0);
});
