// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The router seam (server/src/router/) without a core or a real router: which router a run gets
// (Routers), and the SharedCopper Router backend against a stand-in program (its arguments, progress,
// failures, cancel, priority, pauses, and its set-up from the environment). Linux (the stand-in is a script).
//
//   node server/test/router-test.ts        exits 1 if any check fails

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AutorouteSwap } from "../../app/src/collab/protocol.ts";
import { FreeroutingRouter } from "../src/router/freerouting.ts";
import { autoroute, Routers, type AutorouteOptions, type AutorouteProgress, type BoardRules, type BoardSide, type BoardSwap, type DsnExport, type ExportOptions, type RouteInput, type Router, type RouterProcess, type RouterUsage } from "../src/router/router.ts";
import { constraintsOf, parseSharedCopperLine, SharedCopperRouter, sharedCopperRouterFromEnv } from "../src/router/sharedcopper.ts";

let failed = 0;
const check = (name: string, pass: boolean, detail?: unknown) => {
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass ? "" : `: ${JSON.stringify(detail)}`}`);
  if (!pass) failed++;
};
const errorOf = (f: () => unknown): string => {
  try {
    f();
    return "";
  } catch (e) {
    return (e as Error).message;
  }
};

const dir = mkdtempSync(join(tmpdir(), "router-test-"));
const program = (name: string, body: string) => {
  const path = join(dir, name);
  writeFileSync(path, `#!${process.execPath}\nconst fs = require("node:fs");\nconst args = process.argv.slice(2);\n${body}\n`, { mode: 0o755 });
  return path;
};
const version = 'if (args[0] === "--version") { console.log("sharedcopper-router 1.2.3"); process.exit(0); }';

// ---- which router
const ours = new SharedCopperRouter({ bin: "unused", version: "1.2.3", threads: 2 });
const freerouting = new FreeroutingRouter({ java: "java", jar: "freerouting-9.9.9.jar", version: "9.9.9", maxHeap: "1g", threads: 2 });
const both = new Routers([ours, freerouting]);
const one = new Routers([null, freerouting]);
check("R1 the first router is the default", both.pick({}) === ours && one.pick({}) === freerouting);
check("R2 a run gets the router it names", both.pick({ router: "sharedcopper" }) === ours && both.pick({ router: "freerouting" }) === freerouting);
check("R3 an unknown router is an error", /unknown router "topola"/.test(errorOf(() => both.pick({ router: "topola" } as never))));
check("R4 a router not set up is an error", /"sharedcopper" is not set up/.test(errorOf(() => one.pick({ router: "sharedcopper" }))));
check("R5 no router at all is an error", /not set up on this server/.test(errorOf(() => new Routers().pick({}))));
check("R6 the infos leave out the one not set up", JSON.stringify(one.infos) === '[{"id":"freerouting","label":"Freerouting","name":"Freerouting 9.9.9"}]', one.infos);
for (const [what, options] of Object.entries({ "to reroute": { keepExisting: false }, passes: { passes: 3 }, "no optimizer": { optimize: false } }))
  check(
    `R7 SharedCopper Router refuses ${what}, Freerouting does not`,
    errorOf(() => both.pick({ router: "sharedcopper", ...options })) !== "" && both.pick({ router: "freerouting", ...options }) === freerouting,
  );
check(
  "R7 a run that names no router hears which one can do it, a run that names one does not",
  /pass limit.*\. Specify "freerouting" as the router to use this option$/.test(errorOf(() => both.pick({ passes: 3 }))) && !/Specify/.test(errorOf(() => both.pick({ router: "sharedcopper", passes: 3 }))),
);

const swap = { name: "U1 1", part: "U1", kind: "pins" as const, units: [["A3"], ["B4"]] };
check("R8 pin swaps are for SharedCopper Router, Freerouting refuses them", both.pick({ router: "sharedcopper", swaps: [swap] }) === ours && /cannot swap pins/.test(errorOf(() => both.pick({ router: "freerouting", swaps: [swap] }))));
check(
  "R9 swaps that are not lists of as many pins are refused",
  [{}, [null], [{ ...swap, part: 1 }], [{ ...swap, kind: "x" }], [{ ...swap, units: [["A3"]] }], [{ ...swap, units: [["A3"], ["B4", "C5"]] }], [{ ...swap, units: [[""], ["B4"]] }], [{ ...swap, units: [[], []] }]].every(
    (swaps) => /^swaps: /.test(errorOf(() => both.pick({ router: "sharedcopper", swaps } as never))),
  ),
);

const chip: AutorouteSwap = { name: "U2 pin plan", part: "U2", kind: "pins", units: [["1"], ["2"], ["3"]], uses: [{ at: ["1"], options: [{ pins: ["1"], function: "SPI1_SCK", takes: { SPI1: "flash" } }, { pins: ["4"], takes: {} }, { pins: ["2"], takes: {} }] }, { at: ["4"], options: [{ pins: ["4"], takes: {} }, { pins: ["3"], takes: {} }] }] };
check(
  "R10 what may be at a chip's pins is checked",
  both.pick({ router: "sharedcopper", swaps: [chip] }) === ours &&
    [
      { ...chip, kind: "units" },
      { ...chip, units: [["1", "2"], ["3", "4"]] },
      { ...chip, uses: {} },
      { ...chip, uses: [{ at: [], options: [] }] },
      { ...chip, uses: [{ at: ["1"], options: [{ pins: ["1", "2"], takes: {} }] }] },
      { ...chip, uses: [{ at: ["1"], options: [{ pins: ["1"], takes: { SPI1: 1 } }] }] },
    ].every((s) => /^swaps: the uses of U2 /.test(errorOf(() => both.pick({ router: "sharedcopper", swaps: [s] } as never)))),
);
// ---- progress lines
check("P1 a progress line, with a key it does not know", JSON.stringify(parseSharedCopperLine('{"stage":"route","round":3,"unrouted":12,"new":1}')) ===
  '{"stage":"route","pass":3,"unrouted":12,"message":"Routing: round 3, 12 unrouted"}');
check("P2 other lines are not progress", ["", "note: x", "{", '{"stage":"new","round":1,"unrouted":0}', "{}"].every((l) => parseSharedCopperLine(l) === null));

// ---- runs
const rules: BoardRules = {
  minViaDiameter: 0.45,
  diffPairs: [{ positive: "D+", negative: "D-", width: 0.2, gap: 0.15, on: [{ layers: ["B.Cu"], width: 0.2, gap: 0.3 }] }],
  lengths: [{ net: "CLK", min: 20 }],
  skewGroups: [{ name: "ddr", nets: ["A", "B"], maxSkew: 0.5 }],
  zones: [{ net: "GND", layers: ["F.Cu"], clearance: 0.25, minWidth: 0.2, priority: 1, pads: "thermal", thermalGap: 0.5, thermalWidth: 0.4, bounds: [1, 2, 3, 4] }],
  noPour: [{ layers: ["B.Cu"], outline: [[1, 2], [3, 0], [3, -4]], holes: [[[2, 1], [2, 2], [1, 1]]] }],
  leastClearance: 0.13,
  edgeClearance: 0.5,
  edges: [{ nets: ["CLK"], clearance: 1, vias: 0.8 }],
  holeClearance: 0.25,
  holeToHole: 0.45,
  leastSpokes: 2,
  leastVia: { diameter: 0.5, drill: 0.3, ring: 0.1 },
  gaps: [{ nets: ["CLK"], from: ["GND"], clearance: 1, layers: ["F.Cu"], area: [[1, 2], [3, 0], [3, -4]], both: false, tracksOnly: true }, { clearance: 2, trackToVia: true }],
  widths: [{ nets: ["CLK"], layers: ["F.Cu"], width: 0.3, least: 0.2 }],
  noTracks: [{ nets: ["CLK"], layers: ["B.Cu"] }],
  noVias: ["CLK"],
  ruleAreas: [{ layers: ["F.Cu"], outline: [[1, 2], [3, 0], [3, -4]], tracks: true, vias: false }],
  keepouts: [{ layers: ["F.Cu"], points: [[1, 2]], width: 3, net: "GND", clearance: 0.2, ownHoles: 0.25, edge: 1.5 }],
  copper: [{ layers: ["F.Cu"], points: [[1, 2], [3, 4]], width: 0.2 }],
  pads: [{ part: "U1", pin: "1", clearance: 0.3, trackClearance: 0.4, holeClearance: 0.5, zones: "solid", spokes: { angle: 45, gap: 0.2 } }],
  padShapes: [{ part: "U1", at: [1, 2], middle: [1, 3], pieces: [{ points: [[1, 2]], width: 1 }] }],
  layerDepths: [0, 1.5],
  customRules: 2,
  notSent: ["length rule x"],
  notKept: ["rule y"],
};
{
  const sent = constraintsOf(rules, [swap, chip].map((s) => ({ ...s, nets: s.units.map(() => ["N"]) }))) as { swaps: unknown[]; pins: { part: string; uses: { at: string[]; options: { pins: string[] }[] }[] }[] };
  check(
    "R11 a chip's uses go to the router as pins, without those the board left out",
    sent.swaps.length === 1 && sent.pins.length === 1 && sent.pins[0].part === "U2" && JSON.stringify(sent.pins[0].uses.map((u) => u.options.map((o) => o.pins[0]))) === '[["1","2"],["4"]]' &&
      !("pins" in constraintsOf(rules, [])),
    sent,
  );
}
const swaps: BoardSwap[] = [{ name: "U1 1", part: "U1", kind: "pins", units: [["A3"], ["B4"]], nets: [["DQ0"], ["DQ1"]] }];
const input: RouteInput = { stem: "a/b c", dsn: "(pcb x)", ignoreClasses: ["ignore_1", "ignore_2"], minTrackWidth: 0.15, rules, swaps, pro: null, pcb: null };
const usages: RouterUsage[] = [];
let live: RouterProcess | null = null;
const route = (bin: string, options: AutorouteOptions, signal = new AbortController().signal, onProgress: (p: AutorouteProgress) => void = () => undefined, given = input) =>
  new SharedCopperRouter({ bin, version: "1.2.3", threads: 2 }).route(given, options, onProgress, signal, (u) => usages.push(u), (p) => void (live = p));

const good = program(
  "good",
  `fs.writeFileSync(${JSON.stringify(join(dir, "ran.json"))}, JSON.stringify({ args, cwd: process.cwd(), dsn: fs.readFileSync(args[0], "utf8"),
    constraints: JSON.parse(fs.readFileSync(args[2].replace("--constraints=", ""), "utf8")) }));
  process.stderr.write("note: something\\n");
  process.stdout.write('{"stage":"route","round":1,"unro');
  setTimeout(() => {
    process.stdout.write('uted":5}\\n{"stage":"optimize","round":2,"unrouted":0}');
    fs.writeFileSync(args[1], "(session x)");
  }, 50);`,
);
const seen: string[] = [];
const r = await route(good, { timeLimit: 42 }, undefined, (p) => seen.push(`${p.stage} ${p.unrouted}`));
const ran = JSON.parse(readFileSync(join(dir, "ran.json"), "utf8")) as { args: string[]; cwd: string; dsn: string; constraints: unknown };
check("S1 the session comes back", r.ses === "(session x)" && ran.dsn === "(pcb x)", r);
check("S2 its arguments", ran.args.slice(3).join(" ") === "--progress --threads=2 --time-limit=42 --min-width=0.15 --min-via=0.45 --ignore-net-classes=ignore_1,ignore_2", ran.args);
check("S3 progress, across split writes", seen.join(", ") === "starting undefined, route 5, optimize 0" && r.last?.stage === "optimize", seen);
check("S4 its directory is gone after", !existsSync(ran.cwd), ran.cwd);
const wanted = {
  diff_pairs: [{ positive: "D+", negative: "D-", width: 0.2, gap: 0.15, on: [{ layers: ["B.Cu"], width: 0.2, gap: 0.3 }] }],
  lengths: [{ nets: ["CLK"], min: 20 }],
  swaps: [{ name: "U1 1", part: "U1", units: [["A3"], ["B4"]] }],
  skew_groups: [{ name: "ddr", nets: ["A", "B"], max_skew: 0.5 }],
  zones: [{ net: "GND", layers: ["F.Cu"], clearance: 0.25, min_width: 0.2, priority: 1, pads: "thermal", thermal_gap: 0.5, thermal_width: 0.4, bounds: [1, -4, 3, -2] }],
  no_pour: [{ layers: ["B.Cu"], outline: [[1, -2], [3, 0], [3, 4]], holes: [[[2, -1], [2, -2], [1, -1]]] }],
  least_clearance: 0.13,
  edge_clearance: 0.5,
  edges: [{ nets: ["CLK"], clearance: 1, vias: 0.8 }],
  hole_clearance: 0.25,
  hole_to_hole: 0.45,
  hole_to_own_pad: 0.1,
  least_spokes: 2,
  least_via: { diameter: 0.5, drill: 0.3, ring: 0.1 },
  gaps: [{ nets: ["CLK"], from: ["GND"], clearance: 1, layers: ["F.Cu"], area: [[1, -2], [3, 0], [3, 4]], both: false, tracks_only: true }, { clearance: 2, track_to_via: true }],
  widths: [{ nets: ["CLK"], layers: ["F.Cu"], width: 0.3, least: 0.2 }],
  no_tracks: [{ nets: ["CLK"], layers: ["B.Cu"] }],
  no_vias: ["CLK"],
  rule_areas: [{ layers: ["F.Cu"], outline: [[1, -2], [3, 0], [3, 4]], tracks: true, vias: false }],
  keepouts: [{ layers: ["F.Cu"], points: [[1, -2]], width: 3, net: "GND", clearance: 0.2, own_holes: 0.25, edge: 1.5 }],
  copper: [{ layers: ["F.Cu"], points: [[1, -2], [3, -4]], width: 0.2 }],
  pads: [{ part: "U1", pin: "1", clearance: 0.3, track_clearance: 0.4, hole_clearance: 0.5, zones: "solid", spokes: { angle: 45, gap: 0.2 } }],
  pad_shapes: [{ part: "U1", at: [1, -2], middle: [1, -3], pieces: [{ points: [[1, -2]], width: 1 }] }],
  layer_depths: [0, 1.5],
};
check("S11 the rules a design leaves out, in the router's format and axes", JSON.stringify(ran.constraints) === JSON.stringify(wanted), ran.constraints);

// ---- the whole run, on a board side that has rules to say something about
const sideWith = (given: DsnExport["rules"], asked: ExportOptions[] = []): BoardSide => ({
  exportDsn: async (_, options) => {
    asked.push(options);
    return { dsn: "(pcb x)", ignoreClasses: [], routable: [], nets: 1, minTrackWidth: 0, rules: given, swaps: [], report: [] };
  },
  importSes: async () => ({ seq: 0, ops: [], added: 1, removed: 0, kept: 0, skipped: 0, unconnected: 0, swapped: [], report: [] }),
});
const whole = (side: BoardSide, router: Router, options: AutorouteOptions = {}) =>
  autoroute(side, router, () => ({ pcb: new Uint8Array(), pro: null, stem: "b", seq: 0 }), options, () => undefined, new AbortController().signal);
const us = new SharedCopperRouter({ bin: good, version: "1.2.3", threads: 2 });
const them: Router = Object.assign(Object.create(freerouting) as Router, { route: async () => ({ ses: "(session x)", last: null, ms: 1 }) });
for (const router of [us, them]) {
  const stopped = await whole(sideWith({ error: 'rule "x", line 3: no' }), router).catch((e: Error) => e.message);
  check(`S12 custom rules that do not parse stop ${router.label}`, typeof stopped === "string" && /error in custom rules \(rule "x", line 3: no\)/.test(stopped), stopped);
}
const asked: ExportOptions[] = [];
const without = await whole(sideWith({ ...rules, customRules: 0, brokenRules: 'rule "x": no' }, asked), us, { skipBrokenRules: true });
check("S14 unless the run says to go on without them, which is a warning", asked[0]?.skipBrokenRules === true && /^Skipped custom rules.*rule "x": no/.test(without.warnings[0]), { asked, warnings: without.warnings });
check("S15 the rules it does not keep to are warnings", without.warnings.slice(1).join() === "length rule x,rule y", without.warnings);
check("S16 Freerouting keeps to no custom rules, and says so where there are some", (await whole(sideWith(rules), them)).warnings.length === 1 && !(await whole(sideWith({ ...rules, customRules: 0 }), them)).warnings.length);
await route(good, {});
check("S5 five minutes by default", (JSON.parse(readFileSync(join(dir, "ran.json"), "utf8")) as typeof ran).args.includes("--time-limit=300"));

const bad = await route(program("bad", 'console.error("error: no outline"); process.exit(1);'), {}).catch((e: Error) => e.message);
check("S6 a failure says what the program said", typeof bad === "string" && /exited with 1: error: no outline/.test(bad), bad);
const silent = await route(program("silent", ""), {}).catch((e: Error) => e.message);
check("S7 no session is a failure", typeof silent === "string" && /wrote no session/.test(silent), silent);
const missing = await route(join(dir, "missing"), {}).catch((e: Error) => e.message);
check("S8 a program that is not there is a failure", typeof missing === "string" && /cannot start/.test(missing), missing);

const pidFile = join(dir, "pid");
const slow = program("slow", `fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); console.log('{"stage":"route","round":1,"unrouted":9}'); setInterval(() => {}, 1000);`);
const abort = new AbortController();
const cancelled = await route(slow, {}, abort.signal, (p) => p.stage === "route" && abort.abort()).catch((e: Error) => e.name);
check("S9 a cancelled run ends as cancelled", cancelled === "AbortError", cancelled);
check("S10 and its process is gone", errorOf(() => process.kill(Number(readFileSync(pidFile, "utf8")), 0)).includes("ESRCH"));

check("S11 what each process took: the failed and cancelled too, not one that never started", usages.length === 5 && usages.every((u) => u.ms > 0), usages);
usages.length = 0;
await route(program("big", "const b = Buffer.alloc(300 << 20, 1); setTimeout(() => fs.writeFileSync(args[1], String(b.length)), 1500);"), {});
check("S12 its peak memory", (usages[0]?.peakBytes ?? 0) > 300 << 20 && usages[0].peakBytes! < 900 << 20, usages);
check("S13 the seconds it may route", ours.timeLimit({}) === 300 && ours.timeLimit({ timeLimit: 42 }) === 42 && freerouting.timeLimit({}) === 900);

// ---- its priority, and pausing it
const ticks = join(dir, "ticks");
const ticking = program(
  "ticking",
  `fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); let n = 0; console.log('{"stage":"route","round":1,"unrouted":9}');
  setInterval(() => fs.writeFileSync(${JSON.stringify(ticks)}, String(++n)), 10);`,
);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const count = () => Number(readFileSync(ticks, "utf8"));
const stop = new AbortController();
const paused = route(ticking, {}, stop.signal).catch((e: Error) => e.name);
while (!existsSync(ticks)) await pause(20);
const pid = readFileSync(pidFile, "utf8");
// (stat's fields after the name in brackets: the state is the 1st, the nice value the 17th)
const threads = readdirSync(`/proc/${pid}/task`).map((t) => readFileSync(`/proc/${pid}/task/${t}/stat`, "utf8").replace(/^.*\) /, "").split(" "));
check("B1 every thread has the lowest priority", threads.length > 1 && threads.every((t) => t[16] === "19"), threads.map((t) => t[16]));
check("B2 it is the first to go when memory runs out", readFileSync(`/proc/${pid}/oom_score_adj`, "utf8").trim() === "1000");
live!.pause();
await pause(100);
const at = count();
await pause(200);
check("B3 paused, it does nothing", count() === at, [at, count()]);
live!.resume();
await pause(200);
check("B4 and goes on after", count() > at, [at, count()]);
live!.pause();
await pause(50);
const t0 = performance.now();
stop.abort();
const ended = await paused;
check("B5 a paused one is cancelled at once", ended === "AbortError" && performance.now() - t0 < 2000 && errorOf(() => process.kill(Number(pid), 0)).includes("ESRCH"), [ended, performance.now() - t0]);
check("B6 the memory a run may take", ours.memory === 2 * 2 ** 30 && freerouting.memory === 1.5 * 2 ** 30, [ours.memory, freerouting.memory]);

// ---- the environment
check("E1 not set: not here", sharedCopperRouterFromEnv({}, 4) === null);
const fromEnv = sharedCopperRouterFromEnv({ SHAREDCOPPER_ROUTER: program("versioned", version) }, 4);
check("E2 named with its version", fromEnv?.name === "SharedCopper Router 1.2.3", fromEnv?.name);
check("E3 a program that does not run stops the server", /^SHAREDCOPPER_ROUTER: /.test(errorOf(() => sharedCopperRouterFromEnv({ SHAREDCOPPER_ROUTER: join(dir, "missing") }, 4))));
check("E4 so does another program", /is not SharedCopper Router/.test(errorOf(() => sharedCopperRouterFromEnv({ SHAREDCOPPER_ROUTER: program("other", 'console.log("other 1.0")') }, 4))));
check("E5 so does a bad AUTOROUTE_THREADS", /AUTOROUTE_THREADS/.test(errorOf(() => sharedCopperRouterFromEnv({ SHAREDCOPPER_ROUTER: join(dir, "versioned"), AUTOROUTE_THREADS: "0" }, 4))));

rmSync(dir, { recursive: true });
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
