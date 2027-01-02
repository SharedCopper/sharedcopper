#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A stand-in for SharedCopper Router's program (app/test/pin-swap.mjs): it routes nothing, and trades the nets of
// every swap it is offered in a ring, one place on. What may be at a chip's pins ("pins") goes somewhere else wherever it
// can, each use to the first pins after its own that fit with the others'. With SWAP_ROUTER_DIR set it leaves the constraints it was
// given there (constraints.json), and waits while there is a file named "hold". With SWAP_ROUTER_THEN=<program>
// it does that in its first run only, and is that program in all others.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const dir = process.env.SWAP_ROUTER_DIR;
const then = process.env.SWAP_ROUTER_THEN;
if (then && (args[0] === "--version" || existsSync(join(dir, "constraints.json")))) {
  const { status, error } = spawnSync(then, args, { stdio: "inherit" });
  if (error) console.error(String(error));
  process.exit(status ?? 1);
}
if (args[0] === "--version") {
  console.log("sharedcopper-router 0.0.0-swap-test");
  process.exit(0);
}
const [dsnPath, sesPath] = args;
const constraints = JSON.parse(readFileSync(args.find((a) => a.startsWith("--constraints=")).slice("--constraints=".length), "utf8"));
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

for (const { part, uses } of constraints.pins ?? []) {
  const at = (pins) => pins.map((p) => `${part}-${p}`);
  const mine = new Set(uses.flatMap((u) => u.at));
  const free = (pins) => pins.every((p) => mine.has(p) || !netAt.has(`${part}-${p}`));
  const place = (i, pins, takes) => {
    if (i === uses.length) return [];
    const { at: now, options } = uses[i];
    const stays = (o) => o.pins.join() === now.join();
    for (const o of [...options.filter((o) => !stays(o)), ...options.filter(stays)]) {
      if (!free(o.pins) || o.pins.some((p) => pins.has(p)) || Object.entries(o.takes).some(([k, v]) => k in takes && takes[k] !== v)) continue;
      const rest = place(i + 1, new Set([...pins, ...o.pins]), { ...takes, ...o.takes });
      if (rest) return [o, ...rest];
    }
    return null;
  };
  // (what can't move first, so that it is found soon)
  uses.sort((a, b) => a.options.length - b.options.length);
  const chosen = place(0, new Set(), {});
  if (!chosen) throw new Error(`no place for all uses of ${part}`);
  uses.forEach((u, i) =>
    at(u.at).forEach((was, k) => {
      const is = at(chosen[i].pins)[k];
      if (netAt.has(was) && was !== is) moves.push(`(pins "${was}" "${is}")`);
    }),
  );
}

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
