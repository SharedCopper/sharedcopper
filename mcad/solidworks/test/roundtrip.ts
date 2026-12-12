// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The SolidWorks add-in's IDX against the server's own reader and writer (server/src/mcad/idx.ts), for the round
// trip of plans/mcad-sync.md step 4 (README "Tests"):
//
//   node mcad/solidworks/test/roundtrip.ts baseline <out.idx> [--expect <file>]
//       the fixture's baseline as the server writes it (--expect: byte-identical to mcad-idx-test.ts --out's)
//   node mcad/solidworks/test/roundtrip.ts proposal <add-in proposal.idx> <answer out.idx>
//       readProposal of the add-in's proposal (SwHarness edit) must give the MCAD half of model A -> B: U1 and U2
//       placed, the board outline and zone changed, a new copper area on F.Cu (VCC), keepout k1 removed, nothing
//       refused; then the server's answer accepting all of it (for SwHarness apply)
//   node mcad/solidworks/test/roundtrip.ts answer <add-in answer.idx> <server proposal.idx>
//       readAnswer of the add-in's answer to the server's proposal (mcad-idx-test.ts's change_01): it names that
//       proposal and accepts every object
// Exits 1 if any check fails. The fixture is mcad-idx-test.ts's, copied (baseline --expect checks they agree).

import { readFileSync, writeFileSync } from "node:fs";
import { formatOf, type Answer, type ExternalId, type WriteContext } from "../../../server/src/mcad/format.ts";
import "../../../server/src/mcad/idx.ts";
import type { Component, Copper, McadChange, McadModel, Path, Region, Vertex } from "../../../server/src/mcad/model.ts";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}
const show = (v: unknown) => JSON.stringify(v).slice(0, 600);

// ---- Fixture (KiCad frame: nm, Y down)

const n = (mm: number) => Math.round(mm * 1e6);
const v = (...mm: number[]) => mm.map(n) as Vertex;
const c45 = 10 * Math.SQRT1_2;

/** A footprint-local outline (Y down) placed as KiCad places it: Rk(rot) for the top; Rk(rot)·mirror-y for the
 *  bottom (KiCad flips footprints about their X axis). */
function placed(local: [number, number][], x: number, y: number, rot: number, side: "top" | "bottom"): Region[] {
  const t = (rot * Math.PI) / 180;
  const outer: Path = local.map(([lx, ly0]) => {
    const ly = side === "bottom" ? -ly0 : ly0;
    return [n(x + lx * Math.cos(t) + ly * Math.sin(t)), n(y - lx * Math.sin(t) + ly * Math.cos(t))];
  });
  return [{ outer, holes: [] }];
}

// Asymmetric (a chamfered pin-1 corner): a wrong flip convention would show as two packages
const SOIC: [number, number][] = [
  [-3.7, -2.7],
  [3.7, -2.7],
  [3.7, 2.7],
  [-2.7, 2.7],
  [-3.7, 1.7],
];
const FPID = "Package_SO:SOIC-8_3.9x4.9mm_P1.27mm";
const MODEL = {
  file: "${KICAD9_3DMODEL_DIR}/Package_SO.3dshapes/SOIC-8_3.9x4.9mm_P1.27mm.step",
  offset: [0, 0, 0] as [number, number, number],
  rot: [0, 0, 0] as [number, number, number],
  scale: [1, 1, 1] as [number, number, number],
  show: true,
};

function component(kiid: string, ref: string, x: number, y: number, rot: number, side: "top" | "bottom"): Component {
  return {
    kiid,
    ref,
    value: "LM358",
    fpid: FPID,
    x: n(x),
    y: n(y),
    rot,
    side,
    locked: false,
    dnp: false,
    outline: placed(SOIC, x, y, rot, side),
    models: [MODEL],
    fp: `fp-${kiid}`,
  };
}

function modelA(): McadModel {
  const zone: Copper = {
    kiid: "z1",
    class: "ZONE",
    layer: "F.Cu",
    net: "GND",
    editable: true,
    fp: "fz",
    outline: { outer: [v(5, 95), v(45, 95), v(45, 70), v(35, 60, 35 + c45, 70 - c45), v(5, 60)], holes: [[v(15, 70), v(25, 70), v(25, 80), v(15, 80)]] },
    fill: [{ outer: [v(6, 94), v(44, 94), v(44, 61), v(6, 61)], holes: [] }],
    layers: ["F.Cu"],
    name: "GND",
  };
  return {
    board: {
      thickness: n(1.6),
      outline: [
        {
          outer: [v(0, 100), v(100, 100), v(100, 30), v(90, 20, 90 + c45, 30 - c45), v(0, 20)],
          holes: [[v(10, 40), v(20, 40), v(20, 50), v(10, 50)], [v(53, 60, 47, 60)]],
        },
      ],
      valid: true,
      edgeItems: ["e1", "e2"],
    },
    stackup: [
      { name: "F.SilkS", type: "silk", layer: "F.SilkS", thickness: n(0.01) },
      { name: "F.Mask", type: "mask", layer: "F.Mask", thickness: n(0.01) },
      { name: "F.Cu", type: "copper", layer: "F.Cu", thickness: n(0.035) },
      { name: "dielectric 1", type: "dielectric", thickness: n(1.53), material: "FR4" },
      { name: "B.Cu", type: "copper", layer: "B.Cu", thickness: n(0.035) },
      { name: "B.Mask", type: "mask", layer: "B.Mask", thickness: n(0.01) },
      { name: "B.SilkS", type: "silk", layer: "B.SilkS", thickness: n(0.01) },
    ],
    components: [component("c1", "U1", 30, 50, 30, "top"), component("c2", "U2", 70, 50, 30, "bottom")],
    holes: [
      { kiid: "h1", owner: "c1", kind: "pad", x: n(25), y: n(45), w: n(1), h: n(1), rot: 0, plated: true, net: "GND" },
      { kiid: "h2", owner: "c2", kind: "pad", x: n(80), y: n(70), w: n(2), h: n(1), rot: 30, plated: false },
      { kiid: "h3", kind: "via", x: n(40), y: n(40), w: n(0.3), h: n(0.3), rot: 0, plated: true, net: "GND" },
    ],
    copper: [
      zone,
      {
        kiid: "r1",
        class: "PCB_SHAPE",
        kind: "poly",
        layer: "B.Cu",
        net: "VCC",
        editable: true,
        fp: "fr1",
        region: [{ outer: [v(60, 95), v(90, 95), v(90, 85), v(60, 85)], holes: [] }],
      },
      { kiid: "t1", class: "PCB_TRACK", layer: "F.Cu", net: "GND", editable: false, fp: "ft1", width: n(0.25), start: [n(10), n(30)], end: [n(40), n(30)] },
      {
        kiid: "t2",
        class: "PCB_ARC",
        layer: "F.Cu",
        net: "GND",
        editable: false,
        fp: "ft2",
        width: n(0.25),
        start: [n(40), n(30)],
        end: [n(50), n(40)],
        mid: [n(50 - c45), n(30 + c45)],
      },
      {
        kiid: "p1",
        class: "PAD",
        layer: "F.Cu",
        net: "GND",
        editable: false,
        fp: "fp1",
        owner: "c1",
        name: "1",
        region: [{ outer: [v(24, 44), v(26, 44), v(26, 46), v(24, 46)], holes: [] }],
      },
      {
        kiid: "h3",
        class: "PCB_VIA",
        layer: "F.Cu",
        net: "GND",
        editable: false,
        fp: "fv",
        x: n(40),
        y: n(40),
        d: n(0.6),
        drill: n(0.3),
        layers: ["F.Cu", "B.Cu"],
      },
    ],
    keepouts: [
      {
        kiid: "k1",
        name: "No route",
        layers: ["F.Cu", "B.Cu"],
        outline: { outer: [v(60, 40), v(90, 40), v(90, 25), v(60, 25)], holes: [] },
        noTracks: true,
        noVias: true,
        noPads: false,
        noCopper: false,
        noFootprints: false,
        fp: "fk",
      },
    ],
  };
}

function modelB(): McadModel {
  const b = structuredClone(modelA());
  b.components[0] = component("c1", "U1", 32.5, 47.25, 45, "top");
  b.components[1] = component("c2", "U2", 72, 55.5, 120, "bottom");
  b.components.push(component("c3", "U3", 50, 85, 0, "top"));
  b.board.outline[0].outer[1] = v(100, 98);
  const zone = b.copper.find((c) => c.kiid === "z1");
  if (zone?.class === "ZONE") zone.outline.outer[1] = v(48, 95);
  const track = b.copper.find((c) => c.kiid === "t1");
  if (track?.class === "PCB_TRACK") track.end = [n(40), n(32)];
  b.copper.push({
    kiid: "r2",
    class: "PCB_SHAPE",
    kind: "poly",
    layer: "F.Cu",
    net: "VCC",
    editable: true,
    fp: "fr2",
    region: [{ outer: [v(60, 80), v(70, 80), v(70, 70), v(60, 70)], holes: [] }],
  });
  b.keepouts = [];
  return b;
}

const ctxOf = (ids = new Map<string, ExternalId>(), model?: McadModel): WriteContext => ({
  board: { id: "b1", name: "Test board" },
  by: "Test User",
  at: Date.UTC(2026, 11, 8, 22, 0, 0, 123),
  created: Date.UTC(2026, 10, 1, 9, 30, 0, 0),
  ids,
  model,
});

// ---- Comparison: the add-in's outlines start wherever SolidWorks' sketch chains them

const sameVertex = (a: Vertex, b: Vertex) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) <= 2);
/** The same closed path, whichever vertex it starts at (each vertex keeps the arc that ends at it). */
function samePath(a: Path, b: Path): boolean {
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k++) if (a.every((v, i) => sameVertex(v, b[(i + k) % b.length]))) return true;
  return false;
}
const sameRegion = (a: Region, b: Region) =>
  samePath(a.outer, b.outer) && a.holes.length === b.holes.length && a.holes.every((h) => b.holes.some((g) => samePath(h, g)));
const sameRegions = (a: Region[], b: Region[]) => a.length === b.length && a.every((r) => b.some((s) => sameRegion(r, s)));

const f = formatOf("idx-4.5");
const A = modelA();
const B = modelB();
const ctx = ctxOf();
const baseline = f.writeBaseline(A, ctx);
const byExternal = new Map([...ctx.ids].map(([k, id]) => [id.external, k]));

const [cmd, a1, a2, a3] = process.argv.slice(2);
if (cmd === "baseline") {
  writeFileSync(a1, baseline);
  if (a2 === "--expect") check("baseline matches mcad-idx-test.ts's", readFileSync(a3, "utf8") === baseline, a3);
} else if (cmd === "proposal") {
  const text = readFileSync(a1, "utf8");
  const r = f.readProposal(text, byExternal, A);
  const find = (pred: (c: McadChange) => boolean) => r.changes.find((c) => pred(c.change));
  for (const c of [B.components[0], B.components[1]]) {
    const p = find((x) => x.op === "place" && x.kiid === c.kiid)?.change;
    check(
      `place ${c.ref} (${c.side}, ${c.rot}°)`,
      p?.op === "place" && p.x === c.x && p.y === c.y && Math.abs((p.rot ?? NaN) - c.rot) < 1e-6 && p.side === c.side,
      show(p),
    );
  }
  const outline = find((c) => c.op === "outline")?.change;
  check("board outline", outline?.op === "outline" && sameRegions(outline.outline, B.board.outline), show(outline));
  const zone = B.copper.find((c) => c.kiid === "z1")!;
  const z = find((c) => c.op === "copper" && c.kiid === "z1")?.change;
  check(
    "zone outline (layer and net kept)",
    z?.op === "copper" && z.kind === "zone" && z.layer === "F.Cu" && z.net === "GND" && zone.class === "ZONE" && sameRegion(z.outline, zone.outline),
    show(z),
  );
  const r2 = B.copper.find((c) => c.kiid === "r2")!;
  const nr = find((c) => c.op === "copper" && !c.kiid)?.change;
  check(
    "new copper area drawn in SolidWorks",
    nr?.op === "copper" && nr.kind === "region" && nr.layer === "F.Cu" && nr.net === "VCC" && r2.class === "PCB_SHAPE" && sameRegion(nr.outline, r2.region[0]),
    show(nr),
  );
  const rm = find((c) => c.op === "remove")?.change;
  check("keepout removed", rm?.op === "remove" && rm.kiid === "k1", show(rm));
  check("nothing refused", r.refused.length === 0, show(r.refused));
  check("nothing else", r.changes.length === 6, r.changes.map((c) => c.what).join("; "));
  check("one transaction per object", new Set(r.changes.map((c) => c.group)).size === r.changes.length);
  check("the person's comment", r.comment === "Moved U1 and U2 to clear the bosses", show(r.comment));
  check("proposal id is its ModifiedDateTime", text.includes(`<foundation:ModifiedDateTime>${r.id}<`), r.id);
  check("CreationDateTime is the design's", text.includes("<foundation:CreationDateTime>2026-11-01T09:30:00.000Z<"));
  // The server's answer: everything accepted, through JSON as the exchange stores a read proposal
  const stored = JSON.parse(JSON.stringify(r)) as typeof r;
  const answer: Answer = { proposal: stored.id, accepted: new Map(stored.changes.map((c) => [c.change.id, true])), comments: new Map() };
  writeFileSync(a2, f.writeAnswer(answer, stored, ctxOf(new Map(), A)));
  console.log(`answer: ${a2}`);
} else if (cmd === "answer") {
  const back = f.readAnswer(readFileSync(a1, "utf8"));
  const proposalId = /<foundation:ModifiedDateTime>([^<]+)</.exec(readFileSync(a2, "utf8"))?.[1];
  check("answer names the proposal", back.proposal === proposalId, `${back.proposal} vs ${proposalId}`);
  const want = ["board", "component:c1", "component:c2", "component:c3", "copper:z1@F.Cu", "copper:t1@F.Cu", "copper:r2@F.Cu", "keepout:k1"];
  check("answer accepts every object", want.every((k) => back.accepted.get(k) === true), show([...back.accepted]));
} else {
  console.error("usage: roundtrip.ts baseline|proposal|answer ...");
  process.exit(2);
}
process.exit(failed ? 1 : 0);
