// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The SolidWorks add-in's IDX, read by the server (plans/mcad-sync.md step 4): the proposal and the answer the
// add-in's tests write for the test board (mcad/solidworks/tests/fixtures/addin, from
// mcad/solidworks/tests/SharedCopper.Mcad.Tests/IdxTests.cs), read with the server's own reader against modelA
// and the identifiers its baseline gave.
//
//  a. every change the add-in may make reads as the core change it means: moves (a bottom part at 0 degrees), the
//     board outline, a zone's outline, a keepout removed, a new copper area and a new keepout; nothing refused
//  b. the add-in's answer to the server's proposal (modelA -> modelB) names that proposal and takes every object but
//     the removed keepout
//
//   node server/test/mcad-addin-test.ts
// Exits 1 if any check fails.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatOf } from "../src/mcad/format.ts";
import "../src/mcad/idx.ts";
import type { McadChange } from "../src/mcad/model.ts";
import { ctxOf, modelA, n } from "./mcad-fixture.ts";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, "../../mcad/solidworks/tests/fixtures");

let failed = 0;
let passed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail !== "" ? `: ${JSON.stringify(detail).slice(0, 400)}` : ""}`);
}

const f = formatOf("idx-4.5");
const A = modelA();
const ctx = ctxOf();
f.writeBaseline(A, ctx);
const ids = new Map([...ctx.ids].map(([key, id]) => [id.external, key]));

// ---- a. The add-in's proposal

const read = f.readProposal(readFileSync(join(fixtures, "addin/addin-proposal.idx"), "utf8"), ids, A);
check("proposal: its id is its ModifiedDateTime", read.id === "2026-12-12T18:00:00.250Z", read.id);
check("proposal: the comment", read.comment === "Moves for the enclosure", read.comment);
check("proposal: nothing refused", read.refused.length === 0, read.refused);
check("proposal: seven changes", read.changes.length === 7, read.changes.map((c) => c.what));
check("proposal: one transaction each", new Set(read.changes.map((c) => c.group)).size === 7);

const by = (pred: (c: McadChange) => boolean) => read.changes.find((c) => pred(c.change));
const u1 = by((c) => c.op === "place" && c.kiid === "c1")?.change;
check("U1 moved and turned", u1?.op === "place" && u1.x === n(35) && u1.y === n(45) && u1.rot === 90 && u1.side === "top", u1);
const u2 = by((c) => c.op === "place" && c.kiid === "c2")?.change;
check("U2 on the bottom at 0 degrees", u2?.op === "place" && u2.x === n(70) && u2.y === n(50) && u2.rot === 0 && u2.side === "bottom", u2);
const outline = by((c) => c.op === "outline")?.change;
check(
  "board outline widened",
  outline?.op === "outline" && outline.outline.length === 1 && outline.outline[0].outer.some((p) => p[0] === n(105) && p[1] === n(100)) && outline.outline[0].holes.length === 2,
  outline,
);
const zone = by((c) => c.op === "copper" && c.kiid === "z1")?.change;
check("zone outline", zone?.op === "copper" && zone.kind === "zone" && zone.layer === "F.Cu" && zone.net === "GND" && zone.outline.outer.length === 4 && zone.outline.holes.length === 1, zone);
const gone = by((c) => c.op === "remove")?.change;
check("keepout removed", gone?.op === "remove" && gone.kiid === "k1", gone);
const area = by((c) => c.op === "copper" && !c.kiid)?.change;
check("new copper area", area?.op === "copper" && area.layer === "B.Cu" && area.net === "GND" && area.kind === "region" && area.outline.outer.length === 1, area);
const ko = by((c) => c.op === "keepout" && !c.kiid)?.change;
check(
  "new keepout",
  ko?.op === "keepout" && ko.name === "Standoff" && ko.layers.join() === "F.Cu" && ko.noFootprints === true && ko.noTracks === true && ko.noVias === false && ko.noCopper === false,
  ko,
);

// ---- b. The add-in's answer to the server's proposal

const answer = f.readAnswer(readFileSync(join(fixtures, "addin/addin-answer.idx"), "utf8"));
check("answer: names the server's proposal", answer.proposal === "2026-12-08T22:00:00.123Z", answer.proposal);
check("answer: the keepout's removal rejected", answer.accepted.get("keepout:k1") === false, [...answer.accepted]);
check("answer: with the reason", answer.comments?.get("keepout:k1") === "The keepout marks the standoff", [...(answer.comments ?? [])]);
check(
  "answer: everything else taken",
  ["board", "component:c1", "component:c2", "component:c3", "copper:z1@F.Cu", "copper:t1@F.Cu", "copper:r2@F.Cu"].every((k) => answer.accepted.get(k) === true),
  [...answer.accepted],
);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
