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
import { formatOf, type Answer } from "../src/mcad/format.ts";
import { placementMatrix, placementOf, readBoardOutline } from "../src/mcad/idx.ts";
import type { McadChange, Path, Region, Vertex } from "../src/mcad/model.ts";
import { ctxOf, modelA, modelB } from "./mcad-fixture.ts";

const here = dirname(fileURLToPath(import.meta.url));
const { values: opt } = parseArgs({ options: { samples: { type: "string" }, out: { type: "string" } } });

let failed = 0;
let passed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}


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
