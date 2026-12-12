// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The bottom-side board's IDX baseline, written by the server's own writer (server/src/mcad/idx.ts):
//
//   node mcad/solidworks/test/bottom-side/baseline.ts bottom-side.mcad.json bottom-side.idx
//
// The model comes from mcad_model.py (KiCad's Python). What this checks is SharedCopper's placement mapping as the
// server writes it (placementMatrix: R(θ)·diag(1,-1) on the bottom, no 180° offset) and as the add-in builds it.

import { readFileSync, writeFileSync } from "node:fs";
import { formatOf, type ExternalId } from "../../../../server/src/mcad/format.ts";
import "../../../../server/src/mcad/idx.ts";
import type { McadModel } from "../../../../server/src/mcad/model.ts";

const [src, out] = process.argv.slice(2);
const model = JSON.parse(readFileSync(src, "utf8")) as McadModel;
const text = formatOf("idx-4.5").writeBaseline(model, {
  board: { id: "bottom-side", name: "bottom-side" },
  by: "bottom-side check",
  at: Date.UTC(2026, 11, 10, 12, 0, 0, 0),
  created: Date.UTC(2026, 11, 10, 12, 0, 0, 0),
  ids: new Map<string, ExternalId>(),
});
writeFileSync(out, text);
console.log(`${out}: ${model.components.map((c) => `${c.ref} ${c.side} ${c.rot}°`).join(", ")}`);
