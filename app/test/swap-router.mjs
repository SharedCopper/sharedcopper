#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A stand-in for SharedCopper Router's program (app/test/pin-swap.mjs): it routes nothing, and trades the nets of
// every swap it is offered in a ring, one place on. With SWAP_ROUTER_DIR set it leaves the constraints it was
// given there (constraints.json), and waits while there is a file named "hold".

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("sharedcopper-router 0.0.0-swap-test");
  process.exit(0);
}
const [dsnPath, sesPath] = args;
const constraints = JSON.parse(readFileSync(args.find((a) => a.startsWith("--constraints=")).slice("--constraints=".length), "utf8"));
const dir = process.env.SWAP_ROUTER_DIR;
if (dir) writeFileSync(join(dir, "constraints.json"), JSON.stringify(constraints));

// The design's net at each pin
const unquote = (word) => word.replace(/^"(.*)"$/, "$1");
const netAt = new Map();
for (const [, name, pins] of readFileSync(dsnPath, "utf8").matchAll(/\(net\s+("[^"]*"|[^\s()]+)\s*\(pins\s+([^)]*)\)/g))
  for (const pin of pins.match(/"[^"]*"|[^\s"]+/g) ?? []) netAt.set(unquote(pin), unquote(name));

const moves = [];
for (const { part, units } of constraints.swaps ?? [])
  units.forEach((unit, i) =>
    unit.forEach((pin, k) => {
      const [was, is] = [`${part}-${pin}`, `${part}-${units[(i + 1) % units.length][k]}`];
      if (netAt.has(was) && netAt.get(was) !== netAt.get(is)) moves.push(`(pins "${was}" "${is}")`);
    }),
  );

console.log(JSON.stringify({ stage: "route", round: 1, unrouted: 1 }));
while (dir && existsSync(join(dir, "hold"))) await new Promise((r) => setTimeout(r, 50));
writeFileSync(
  sesPath,
  `(session board
  (base_design board)
  ${moves.length ? `(was_is ${moves.join(" ")})` : ""}
  (routes
    (resolution um 10)
    (parser (host_cad "swap test") (host_version "0"))
    (library_out)
    (network_out)
  )
)
`,
);
