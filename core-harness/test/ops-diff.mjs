// SPDX-License-Identifier: AGPL-3.0-or-later
// Where two scripted runs (`core-harness select` answers, e.g. native vs wasm) differ: for each step
// whose answers differ, whether the ops are the same set in another order, or which ops' states
// differ and at which byte of the decoded protobuf. A debugging aid for placement-check.mjs.
//
//   node ops-diff.mjs <a.json> <b.json> [max-steps]

import { readFileSync } from "node:fs";

const [aPath, bPath, max = "5"] = process.argv.slice(2);
const a = JSON.parse(readFileSync(aPath, "utf8"));
const b = JSON.parse(readFileSync(bPath, "utf8"));
let shown = 0;
a.steps.forEach((s, i) => {
  const x = s.result, y = b.steps[i]?.result;
  if (JSON.stringify(x) === JSON.stringify(y) || shown >= Number(max)) return;
  shown++;
  const ox = x?.ops ?? [], oy = y?.ops ?? [];
  const key = (o) => `${o.kind} ${o.kiid}`;
  const sameSet = JSON.stringify(ox.map(key).sort()) === JSON.stringify(oy.map(key).sort());
  const order = JSON.stringify(ox.map(key)) === JSON.stringify(oy.map(key));
  console.log(`step ${i} ${s.op} ${s.label}: ops ${ox.length}/${oy.length}, same items ${sameSet}, same order ${order}`);
  for (const o of ox) {
    const p = oy.find((q) => key(q) === key(o));
    if (!p) continue;
    for (const f of ["before", "after", "props", "complete"]) {
      if (JSON.stringify(o[f]) === JSON.stringify(p[f])) continue;
      if (typeof o[f] === "string" && typeof p[f] === "string") {
        const u = Buffer.from(o[f], "base64"), v = Buffer.from(p[f], "base64");
        let k = 0;
        while (k < u.length && u[k] === v[k]) k++;
        console.log(`  ${key(o)} ${f}: ${u.length}/${v.length} bytes, first difference at ${k}: ` +
          `${u.subarray(Math.max(0, k - 24), k + 24).toString("latin1").replace(/[^\x20-\x7e]/g, ".")} | ` +
          `${v.subarray(Math.max(0, k - 24), k + 24).toString("latin1").replace(/[^\x20-\x7e]/g, ".")}`);
      } else {
        console.log(`  ${key(o)} ${f}: ${JSON.stringify(o[f])} vs ${JSON.stringify(p[f])}`);
      }
    }
  }
  for (const k of Object.keys({ ...x, ...y })) {
    if (k !== "ops" && JSON.stringify(x?.[k]) !== JSON.stringify(y?.[k])) console.log(`  ${k}: ${JSON.stringify(x?.[k])} vs ${JSON.stringify(y?.[k])}`);
  }
});
