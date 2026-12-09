// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The IDX backend (server/src/mcad/idx.ts), without a core:
//
//  a. every sample of the IDX 4.5 release parses with the lenient reader, with a board outline where it has one
//  b. a hand-made model -> baseline -> a changed model's proposal -> read back: the changes reproduce the changed
//     model (positions, angles and sides exact; outlines within 2 nm), and what MCAD may not change is refused
//  c. a bottom-side placement is a det -1 matrix and reads back to the same KiCad angle
//  d. an answer written for a proposal reads back as the same accept/reject per object
//  e. the same input writes the same bytes
//  f. idx-3.0 has no layer, stackup or 3D model items and uses 3.0 namespaces
//
//   node server/test/mcad-idx-test.ts [--samples <dir>] [--out <dir>]
// --samples: the release's schema/ folder (default: .cache/idx-4.5/schema/ of the main checkout); --out: also write
// the messages made here (baseline, proposal, answer per dialect), e.g. to try in an MCAD tool.
// Exits 1 if any check fails.

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { diffModels, objectsOf } from "../src/mcad/diff.ts";
import { formatOf, type Answer, type ExternalId, type WriteContext } from "../src/mcad/format.ts";
import { placementMatrix, placementOf, readBoardOutline } from "../src/mcad/idx.ts";
import type { Component, Copper, McadChange, McadModel, Path, Region, Vertex } from "../src/mcad/model.ts";

const here = dirname(fileURLToPath(import.meta.url));
const { values: opt } = parseArgs({ options: { samples: { type: "string" }, out: { type: "string" } } });

let failed = 0;
let passed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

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

const sameVertex = (a: Vertex, b: Vertex) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) <= 2);
const samePath = (a: Path, b: Path) => a.length === b.length && a.every((x, i) => sameVertex(x, b[i]));
const sameRegion = (a: Region, b: Region) =>
  samePath(a.outer, b.outer) && a.holes.length === b.holes.length && a.holes.every((h, i) => samePath(h, b.holes[i]));
const sameRegions = (a: Region[], b: Region[]) => a.length === b.length && a.every((r, i) => sameRegion(r, b[i]));
const show = (v: unknown) => JSON.stringify(v).slice(0, 400);

// ---- a. Samples

// The spec cache lives in the main checkout (also when this runs from a worktree under .claude/worktrees/)
const samples = resolve(
  opt.samples ??
    [join(here, "../../.cache/idx-4.5/schema"), join(here, "../../../../../.cache/idx-4.5/schema")].find(existsSync) ??
    join(here, "../../.cache/idx-4.5/schema"),
);
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : /\.(idx|xml)$/i.test(f) ? [p] : [];
  });
}
if (!existsSync(samples)) check("IDX 4.5 samples found", false, `${samples} (pass --samples <dir>)`);
else {
  const files = walk(samples);
  check("IDX 4.5 samples found", files.length >= 7, `${files.length} files`);
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    const name = f.slice(samples.length + 1);
    try {
      const board = readBoardOutline(text);
      formatOf("idx-4.5").readProposal(text, new Map(), modelA());
      const hasBoard = /BOARDOUTLINE|BOARD_OUTLINE/.test(text);
      const ok = !hasBoard || (!!board && board.outline.length > 0 && board.outline.every((r) => r.outer.length > 0));
      check(
        `sample ${name} parses`,
        ok,
        board
          ? `${board.outline.length} region(s), ${board.outline.reduce((s, r) => s + r.holes.length, 0)} hole(s), thickness ${board.thickness}`
          : "no board",
      );
    } catch (e) {
      check(`sample ${name} parses`, false, String(e));
    }
  }
}

// ---- b. Round trip, both dialects

function roundTrip(fid: "idx-4.5" | "idx-3.0") {
  const f = formatOf(fid);
  const A = modelA();
  const B = modelB();
  const ctx = ctxOf();
  const baseline = f.writeBaseline(A, ctx);
  const read = readBoardOutline(baseline);
  check(`${fid}: baseline board reads back`, !!read && sameRegions(read.outline, A.board.outline) && Math.abs((read.thickness ?? 0) - 1.6) < 1e-9, show(read));
  const keys = [...objectsOf(A).entries()].filter(([, o]) => !(o.kind === "copper" && o.value.class === "PCB_VIA")).map(([k]) => k);
  check(
    `${fid}: baseline gives every object an id`,
    keys.every((k) => ctx.ids.get(k)?.sequence === 0),
    `${ctx.ids.size} ids for ${keys.length} objects`,
  );
  check(`${fid}: baseline determinism`, f.writeBaseline(A, ctxOf()) === baseline);

  const changes = diffModels(A, B);
  const ids = new Map(ctx.ids);
  const proposal = f.writeProposal(changes, ctxOf(ids, B));
  check(
    `${fid}: proposal id is its ModifiedDateTime`,
    proposal.id === "2026-12-08T22:00:00.123Z" && proposal.text.includes(`<foundation:ModifiedDateTime>${proposal.id}<`),
  );
  check(`${fid}: proposal determinism`, f.writeProposal(changes, ctxOf(new Map(ctx.ids), B)).text === proposal.text);
  check(
    `${fid}: proposal bumps sequences`,
    ids.get("component:c1")?.sequence === 1 && ids.get("copper:r2@F.Cu")?.sequence === 0 && ids.get("board")?.sequence === 1,
  );

  const byExternal = new Map([...ctx.ids].map(([k, id]) => [id.external, k]));
  const r = f.readProposal(proposal.text, byExternal, A);
  const find = (pred: (c: McadChange) => boolean) => r.changes.find((c) => pred(c.change));
  const place = (kiid: string) => find((c) => c.op === "place" && c.kiid === kiid)?.change;
  for (const c of [B.components[0], B.components[1]]) {
    const p = place(c.kiid);
    check(
      `${fid}: place ${c.ref} (${c.side}, ${c.rot}°)`,
      p?.op === "place" && p.x === c.x && p.y === c.y && Math.abs((p.rot ?? NaN) - c.rot) < 1e-6 && p.side === c.side,
      show(p),
    );
  }
  const outline = find((c) => c.op === "outline")?.change;
  check(`${fid}: board outline`, outline?.op === "outline" && sameRegions(outline.outline, B.board.outline), show(outline));
  const zone = B.copper.find((c) => c.kiid === "z1")!;
  const z = find((c) => c.op === "copper" && c.kiid === "z1")?.change;
  check(
    `${fid}: zone outline`,
    z?.op === "copper" && z.kind === "zone" && z.layer === "F.Cu" && z.net === "GND" && zone.class === "ZONE" && sameRegion(z.outline, zone.outline),
    show(z),
  );
  const r2 = B.copper.find((c) => c.kiid === "r2")!;
  const nr = find((c) => c.op === "copper" && !c.kiid)?.change;
  check(
    `${fid}: new copper region`,
    nr?.op === "copper" && nr.kind === "region" && nr.layer === "F.Cu" && nr.net === "VCC" && r2.class === "PCB_SHAPE" && sameRegion(nr.outline, r2.region[0]),
    show(nr),
  );
  const rm = find((c) => c.op === "remove")?.change;
  check(`${fid}: keepout removed`, rm?.op === "remove" && rm.kiid === "k1", show(rm));
  check(
    `${fid}: refused the track`,
    r.refused.some((x) => /read-only/.test(x.why) && /track/.test(x.what)),
    show(r.refused),
  );
  check(
    `${fid}: refused the added component`,
    r.refused.some((x) => /schematic/.test(x.why) && /U3/.test(x.what)),
    show(r.refused),
  );
  check(
    `${fid}: nothing else`,
    r.changes.length === 6 && r.refused.length === 2,
    `${r.changes.map((c) => c.what).join("; ")} | ${r.refused.map((x) => x.what).join("; ")}`,
  );
  check(`${fid}: one transaction per object`, new Set(r.changes.map((c) => c.group)).size === r.changes.length);
  check(
    `${fid}: changes know their objects`,
    place("c1") !== undefined &&
      r.changes.find((c) => c.change === place("c1"))?.object === "component:c1" &&
      r.changes.find((c) => c.change === nr)?.object === undefined,
  );

  // ---- d. Answer round trip (through JSON, as the exchange stores a read proposal)
  const stored = JSON.parse(JSON.stringify(r)) as typeof r;
  const answer: Answer = { proposal: stored.id, accepted: new Map(), comments: new Map() };
  for (const c of stored.changes) answer.accepted.set(c.change.id, c.change.op !== "outline");
  for (const c of stored.changes) if (c.change.op === "outline") answer.comments!.set(c.change.id, "conflicts with the enclosure");
  for (const x of stored.refused) {
    answer.accepted.set(x.id, false);
    answer.comments!.set(x.id, x.why);
  }
  const answerText = f.writeAnswer(answer, stored, ctxOf(new Map(), A));
  const back = f.readAnswer(answerText);
  check(`${fid}: answer names the proposal`, back.proposal === proposal.id, back.proposal);
  const want: [string, boolean][] = [
    ["component:c1", true],
    ["component:c2", true],
    ["copper:z1@F.Cu", true],
    ["keepout:k1", true],
    ["board", false],
    ["copper:t1@F.Cu", false],
    ["component:c3", false],
  ];
  check(
    `${fid}: answer accepts and rejects per object`,
    want.every(([k, a]) => back.accepted.get(k) === a),
    show([...back.accepted]),
  );
  check(`${fid}: answer carries comments`, back.comments?.get("board") === "conflicts with the enclosure", show([...(back.comments ?? [])]));
  check(`${fid}: answer copies CreationDateTime`, answerText.includes("<foundation:CreationDateTime>2026-11-01T09:30:00.000Z<"));
  if (opt.out) {
    mkdirSync(opt.out, { recursive: true });
    for (const [name, text] of [
      ["baseline_00", baseline],
      ["change_01", proposal.text],
      ["response_01", answerText],
    ])
      writeFileSync(join(opt.out, `sharedcopper-${fid}_${name}.idx`), text);
  }
  return { baseline, proposal: proposal.text };
}

const v45 = roundTrip("idx-4.5");
const v30 = roundTrip("idx-3.0");

// One package for a footprint on both sides: the bottom placement inverts to the same footprint-local outline
check(
  "idx-4.5: top and bottom share a package",
  (v45.baseline.match(/<pdm:PackageName [^>]*>\s*<foundation:SystemScope>SHAREDCOPPER<\/foundation:SystemScope>\s*<foundation:ObjectName>Package_SO/g) ?? [])
    .length === 1,
);
check(
  "idx-4.5: has layers, stackup, a 3D model, copper as PowerOrGround strata",
  /geometryType="LAYER_STACKUP"/.test(v45.baseline) &&
    /geometryType="LAYER_DIELECTRIC"/.test(v45.baseline) &&
    /<foundation:Model3D /.test(v45.baseline) &&
    /PowerOrGround/.test(v45.baseline) &&
    /edmd\/4\.0\//.test(v45.baseline),
);
check(
  "idx-4.5: read-only copper is marked",
  /KICAD_READONLY/.test(v45.baseline) &&
    /<foundation:RoleOnItemInstance>/.test(v45.baseline) &&
    /fill:z1@F.Cu/.test(v45.baseline) &&
    !/fill:z1@F.Cu/.test(v45.proposal),
);

// ---- c. Bottom side

for (const a of [0, 30, 90, 180, -45]) {
  const m = placementMatrix(a, "bottom");
  const d = m.xx * m.yy - m.xy * m.yx;
  const back = placementOf(m);
  check(`bottom at ${a}°: det -1, reads back`, Math.abs(d + 1) < 1e-12 && back.side === "bottom" && Math.abs(back.rot - a) < 1e-9, `det ${d}, ${show(back)}`);
  const top = placementOf(placementMatrix(a, "top"));
  check(`top at ${a}°: reads back`, top.side === "top" && Math.abs(top.rot - a) < 1e-9, show(top));
}

// ---- f. idx-3.0

for (const [what, text] of [
  ["baseline", v30.baseline],
  ["proposal", v30.proposal],
] as const) {
  check(`idx-3.0 ${what}: no layer, stackup or 3D model items`, !/geometryType="LAYER_/.test(text) && !/Model3D|EDMD3DModel/.test(text), "");
  check(`idx-3.0 ${what}: 3.0 namespaces only`, /edmd\/3\.0\/foundation/.test(text) && !/edmd\/4\.0\//.test(text));
}
check(
  "idx-3.0: copper areas are user areas with MAPPED_LAYER",
  /<pdm:FunctionalItemShapeType>UserArea</.test(v30.baseline) && /ETCH_TOP/.test(v30.baseline) && /ETCH_BOTTOM/.test(v30.baseline),
);
check(
  "idx-3.0: one keepout item per purpose",
  (v30.baseline.match(/<foundation:KeepOut /g) ?? []).length === 2 && /keepout:k1#Route/.test(v30.baseline) && /keepout:k1#Via/.test(v30.baseline),
);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
