// SPDX-License-Identifier: AGPL-3.0-or-later
//
// SharedCopper's changes keep SolidWorks' mates (plans/mcad-sync.md step 6, "in place, keeping mates"), against
// mock-server.ts, each step in a hidden SolidWorks through SwHarness:
//
//   node mcad/solidworks/test/mates-test.ts <work dir>
//
//  1. link and import the test board; add MateFixture's mates: blocks on the board's side face, top face and front
//     edge, a peg in hole h1, a lid on U1's top face, and U2 locked to the board
//  2. the board changes, a step at a time (mock-server.ts ecadStep): the outline (a corner, an arc's radius, a
//     cutout), U1 and U2 moved, hole h1 moved, a copper area's outline. After each pull every mate is there, none
//     is in error, and each mates the same faces and edges as before (persistent references); SolidWorks reads back
//     as the agreed state
//  3. U2's move is answered no, with the reason (mates hold it), and so is its hole's; everything else yes
//  4. the next pulls leave U2 out (the server remembers what was refused); the Pull button's pull (again=1)
//     offers it again, and it is refused again
// Exits 1 if any check fails.

import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { start } from "./mock-server.ts";

const here = dirname(fileURLToPath(import.meta.url));
const harness = resolve(here, "../bin/harness/Debug/SwHarness.exe");
const work = resolve(process.argv[2] ?? join(here, "../bin/mates-test"));
mkdirSync(work, { recursive: true });

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

function run(...args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((done) =>
    execFile(harness, args, { encoding: "utf8", timeout: 900_000 }, (err, stdout, stderr) => {
      const out = `${stdout ?? ""}${stderr ?? ""}`;
      done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out });
    }),
  );
}
const lines = (out: string, re: RegExp) =>
  out
    .split("\n")
    .filter((l) => re.test(l))
    .map((l) => l.trim())
    .join(" | ");

const CODE = "test-link-code-mates";
const PORT = 47822;
const { server, url } = await start(PORT, CODE);
const base = `http://127.0.0.1:${PORT}`;
type Answer = { call: string; accepted: [string, boolean][]; comments: [string, string][] };
const lastAnswer = async () => ((await (await fetch(`${base}/__test/log`)).json()) as Answer[]).filter((e) => e.call === "answer").pop();
const log = async () => (await (await fetch(`${base}/__test/log`)).json()) as Record<string, unknown>[];
try {
  const dir = join(work, `board-${Date.now()}`);
  const imp = await run("link-import", url, CODE, dir, "mated");
  check("link and import", imp.code === 0, lines(imp.out, /ok|FAIL|Exception/));
  const asm = join(dir, "mated.SLDASM");
  const snap = join(dir, "mates.txt");
  const build = await run("mates-build", asm, snap);
  check("mates added", build.code === 0 && /ok {3}7 mates/.test(build.out), lines(build.out, /^mate |ok|FAIL|Exception/));

  for (const step of ["outline", "move", "hole", "copper"]) {
    await fetch(`${base}/__test/ecad`, { method: "POST", body: JSON.stringify({ step }) });
    const pull = await run("mates-pull", asm, snap);
    check(`${step}: mates kept`, /ok {3}mates/.test(pull.out), lines(pull.out, /mates|FAIL|Exception|redrawn/));
    check(`${step}: SolidWorks matches the agreed state`, /ok {3}pull/.test(pull.out), lines(pull.out, /pull|Exception/));
    console.log(`     ${lines(pull.out, /^in place|Applied/)}`);
    const a = await lastAnswer();
    const yes = new Map(a?.accepted ?? []);
    const why = new Map(a?.comments ?? []);
    if (step === "outline") check("outline: accepted", yes.get("board") === true, JSON.stringify(a?.accepted));
    if (step === "move") {
      check("move: U1 accepted", yes.get("component:c1") === true, JSON.stringify(a?.accepted));
      check("move: U2 refused, held by its mate", yes.get("component:c2") === false && /U2 is held in place by mates in SolidWorks \(U2 locked\)/.test(why.get("component:c2") ?? ""), why.get("component:c2"));
      const h2 = [...yes.keys()].find((k) => k.startsWith("hole:h2"));
      check("move: U2's hole refused with it", h2 !== undefined && yes.get(h2) === false && /U2 is held/.test(why.get(h2) ?? ""), `${h2}: ${why.get(h2 ?? "")}`);
    }
    if (step === "hole") {
      const offered = ((await log()).filter((e) => e.call === "pull").pop()?.changes ?? []) as string[];
      check("hole: the next pull leaves refused U2 out", offered.length > 0 && !offered.includes("component:c2"), offered.join(", "));
      const h1 = [...yes.keys()].find((k) => k.startsWith("hole:h1"));
      check("hole: h1 accepted", h1 !== undefined && yes.get(h1) === true, JSON.stringify(a?.accepted));
    }
    if (step === "copper") check("copper: zone accepted", yes.get("copper:z1@F.Cu") === true, JSON.stringify(a?.accepted));
  }
  const again = await run("link-pull", asm, "again");
  const p = (await log()).filter((e) => e.call === "pull").pop() as { again?: boolean; changes: string[] } | undefined;
  check(
    "a pull by hand (again=1) offers U2 again, refused again",
    p?.again === true && p.changes.includes("component:c2") && /0 accepted, 2 refused/.test(again.out),
    `${JSON.stringify(p)} | ${lines(again.out, /Applied|In sync|Exception/)}`,
  );
} finally {
  await run("link-forget", url);
  server.close();
}
process.exit(failed ? 1 : 0);
