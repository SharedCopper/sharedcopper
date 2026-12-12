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
import { formatOf, type Answer } from "../../../server/src/mcad/format.ts";
import "../../../server/src/mcad/idx.ts";
import type { McadChange, Path, Region, Vertex } from "../../../server/src/mcad/model.ts";
import { ctxOf, modelA, modelB } from "./fixture.ts";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}
const show = (v: unknown) => JSON.stringify(v).slice(0, 600);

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
