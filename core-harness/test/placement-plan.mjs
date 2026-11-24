// SPDX-License-Identifier: AGPL-3.0-or-later
// Plans the core-level placement test (scripts/placement/smoke.sh): picks footprints and pads on a
// board with the wasm core (Embind), then writes a script of selection and placement steps
// (`core-harness select` replays it natively and in wasm): pcbnew's Align and Distribute actions,
// each between a "boxes" step before and after, so placement-check.mjs can recompute what
// ALIGN_DISTRIBUTE_TOOL's rules give from the boxes before and compare them with the boxes after.
//
//   node placement-plan.mjs <kicad-web-core.mjs> <board.kicad_pcb> <script.json>

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const [modulePath, boardPath, scriptPath] = process.argv.slice(2);
const { default: create } = await import(pathToFileURL(modulePath).href);
const core = await create();
const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
  core.FS.writeFile(`${dir}/kicad_advanced`, `MaximumThreads=8\n`);
  core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}
core.init("{}");

const J = JSON.parse;
const pro = boardPath.replace(/\.kicad_pcb$/, ".kicad_pro");
const A = core.loadBoard(readFileSync(boardPath), existsSync(pro) ? readFileSync(pro) : null);
const W = 1400, H = 900;
const V = core.viewerCreate(A, W, H);
const cam = J(core.viewerCamera(V));
const viewer = { width: W, height: H, x0: cam.centerX - (W / 2) * cam.nmPerPixel, y0: cam.centerY - (H / 2) * cam.nmPerPixel, nmPerPixel: cam.nmPerPixel };

const boxesOf = (kiids) => J(core.placementBoxes(A, JSON.stringify(kiids)));
const inside = (b, p) => p.x >= b[0] && p.x <= b[2] && p.y >= b[1] && p.y <= b[3];

// Unlocked footprints with a body box, spread out: the ones whose boxes don't overlap any other
// chosen one, so "the item under the cursor" is one item
const fps = J(core.listItems(A, "FOOTPRINT", 0)).filter((f) => !f.locked);
const chosen = [];
for (const f of fps) {
  const [b] = boxesOf([f.kiid]);
  if (!b || b.box[2] - b.box[0] <= 0 || b.box[3] - b.box[1] <= 0) continue;
  const clash = chosen.some((c) => !(b.box[2] < c.box[0] || b.box[0] > c.box[2] || b.box[3] < c.box[1] || b.box[1] > c.box[3]));
  if (clash) continue;
  // Distinct sort keys (left, top, both centres), so the order Distribute sorts them in is unique
  const c2 = (lo, hi) => lo + Math.trunc((hi - lo) / 2);
  const keys = (x) => [x.box[0], x.box[1], c2(x.box[0], x.box[2]), c2(x.box[1], x.box[3])];
  if (chosen.some((c) => keys(c).some((k, i) => k === keys(b)[i]))) continue;
  chosen.push({ ...b, ref: f.ref });
  if (chosen.length === 5) break;
}
if (chosen.length < 5) {
  console.error(`only ${chosen.length} separate unlocked footprints`);
  process.exit(1);
}
const S = chosen.map((c) => c.kiid);

// One pad of each of three other footprints (pads move their footprints: no free pads)
const padsOf = [];
for (const f of fps) {
  if (S.includes(f.kiid)) continue;
  const info = J(core.footprintInfo(A, f.kiid));
  const pad = info?.pads?.find((p) => p.copper);
  if (pad) padsOf.push({ pad: pad.uuid, fp: f.kiid });
  if (padsOf.length === 3) break;
}

// A cursor point away from every item, and one inside a middle item's box only
const all = boxesOf(S);
const minX = Math.min(...all.map((b) => b.box[0])), minY = Math.min(...all.map((b) => b.box[1]));
const away = { x: minX - 50_000_000, y: minY - 50_000_000 };
const centre = (b) => ({ x: Math.round((b.box[0] + b.box[2]) / 2), y: Math.round((b.box[1] + b.box[3]) / 2) });

const steps = [];
const checks = [];
// Each step also runs here, so later steps are planned on the board as it is by then
const exec = {
  configure: (s) => core.selectionConfigure(A, JSON.stringify(s.config)),
  set: (s) => core.selectionSet(A, JSON.stringify(s.kiids)),
  forAction: (s) => core.selectionForAction(A, s.action, s.x, s.y),
  align: (s) => core.editAlign(A, JSON.stringify(s.kiids), s.mode, s.x, s.y),
  distribute: (s) => core.editDistribute(A, JSON.stringify(s.kiids), s.mode),
  setProps: (s) => core.editSetProps(A, s.kiid, JSON.stringify(s.values)),
  moveExact: (s) => core.editMoveExact(A, JSON.stringify(s.kiids), JSON.stringify(s.opts)),
  positionRelative: (s) => core.editPositionRelative(A, JSON.stringify(s.kiids), JSON.stringify(s.opts)),
  positionRelativeInfo: (s) => core.positionRelativeInfo(A, JSON.stringify(s.kiids), JSON.stringify(s.reference)),
  createArray: (s) => core.editCreateArray(A, JSON.stringify(s.kiids), JSON.stringify(s.opts)),
  polar: (s) => core.polarConvert(JSON.stringify(s.convert)),
  boxes: () => "{}",
  boxesOfLast: () => "{}",
};
const step = (s) => {
  const r = J(exec[s.op](s));
  if (r.ok === false) console.error(`plan: ${s.label}: ${r.error}`);
  steps.push(s);
  return steps.length - 1;
};
step({ op: "configure", config: { platform: "linux", dragAction: "dragSelected" }, label: "defaults" });

/** One placement action between two boxes steps, with what the checker needs to recompute it. */
function action(kind, mode, kiids, cursor, label, extra = {}) {
  const before = step({ op: "boxes", kiids, label: `${label}: before` });
  step({ op: "set", kiids, label: `${label}: select` });
  const fa = step({ op: "forAction", action: kind, ...cursor, label: `${label}: what the tool takes` });
  // A tool that stops on the request's answer (distribute with locked items) does nothing more
  const act = extra.stops ? null : step({ op: kind, mode, kiids, ...cursor, label });
  const after = step({ op: "boxes", kiids, label: `${label}: after` });
  checks.push({ kind, mode, kiids, cursor, before, forAction: fa, act, after, label, ...extra });
}

const ALIGN = ["left", "centerX", "right", "top", "centerY", "bottom"];
const DISTRIBUTE = ["horizontalCenters", "horizontalGaps", "verticalCenters", "verticalGaps"];

// Distribute first, while the footprints are spread out (every sort key distinct)
for (const m of DISTRIBUTE) action("distribute", m, S, away, `distribute ${m} (5 footprints)`);

// The item under the cursor is the target
action("align", "right", S, centre(boxesOf([S[2]])[0]), "align right to the item under the cursor", { underCursor: S[2] });

// A locked item is the target, even with another item under the cursor, and does not move
step({ op: "setProps", kiid: S[1], values: { Locked: true }, label: "lock one footprint" });
action("align", "top", S, centre(boxesOf([S[3]])[0]), "align top: the locked item wins over the cursor", { locked: [S[1]] });
// Distribute stops when locked items were filtered out (pcbnew's ReportFilteredLockedItems)
action("distribute", "horizontalGaps", S, away, "distribute with a locked item: nothing", { locked: [S[1]], stops: true });
action("align", "left", S, away, "align left: the locked item is the target", { locked: [S[1]] });
step({ op: "setProps", kiid: S[1], values: { Locked: false }, label: "unlock it again" });

// Every align action with nothing under the cursor: the outermost item is the target
for (const m of ALIGN) action("align", m, S, away, `align ${m}, no item under the cursor: the outermost one`);

// Pads of different footprints move their footprints
if (padsOf.length === 3) {
  const P = padsOf.map((p) => p.pad);
  action("align", "bottom", P, away, "align three pads of different footprints: the footprints move", {
    units: Object.fromEntries(padsOf.map((p) => [p.pad, p.fp])),
  });
  action("align", "centerX", P, away, "align pads on their horizontal centers", {
    units: Object.fromEntries(padsOf.map((p) => [p.pad, p.fp])),
  });
}

// ---- Move Exactly, Position Relative To, Create Array (KiCad patch 0035)

/** A dialog's action between boxes before and after; the checker recomputes it from them. */
function act2(kind, kiids, opts, label, extra = {}) {
  const before = step({ op: "boxes", kiids, label: `${label}: before` });
  step({ op: "set", kiids, label: `${label}: select` });
  const fa = step({ op: "forAction", action: kind, ...away, label: `${label}: what the tool takes` });
  const act = extra.stops ? null : step({ op: kind, kiids, opts, label });
  const after = step({ op: extra.array ? "boxesOfLast" : "boxes", kiids, label: `${label}: after` });
  checks.push({ kind, kiids, opts, before, forAction: fa, act, after, label, ...extra });
}

act2("moveExact", [S[0], S[1]], { dx: 1_270_000, dy: -2_540_000, rotation: 0 }, "Move Exactly by (1.27, -2.54) mm");
act2("moveExact", [S[0]], { polar: true, r: 5_000_000, angle: 30, rotation: 0 }, "Move Exactly 5 mm at 30° (polar)");
act2("moveExact", [S[2]], { dx: 0, dy: 0, rotation: 90, anchor: "item" }, "Move Exactly: rotate 90° about the item's anchor");
act2("moveExact", [S[3]], { dx: 1_000_000, dy: 0, rotation: 90, anchor: "localOrigin", localOrigin: [10_000_000, 20_000_000] },
  "Move Exactly 1 mm, then rotate 90° about the local origin");
act2("moveExact", [S[0], S[1]], { dx: 0, dy: 0, rotation: 45 }, "Move Exactly: rotate 45° about the selection's center (the default)");

step({ op: "polar", convert: { toPolar: [3_000_000, -4_000_000] }, label: "KiCad's polar conversion (3, -4) mm" });
step({ op: "polar", convert: { fromPolar: [5_000_000, 90] }, label: "KiCad's Cartesian conversion 5 mm at 90°" });

/** Position Relative To, with KiCad's own answer of the offset before and after. */
function relative(kiids, reference, offset, label, extra = {}) {
  const infoBefore = step({ op: "positionRelativeInfo", kiids, reference, label: `${label}: offset before` });
  act2("positionRelative", kiids, { reference, ...offset }, label, extra);
  const infoAfter = step({ op: "positionRelativeInfo", kiids, reference, label: `${label}: offset after` });
  Object.assign(checks.at(-1), { infoBefore, infoAfter, offset });
}

relative([S[0], S[1]], { kind: "item", kiid: S[4] }, { dx: 2_000_000, dy: 3_000_000 }, "Position Relative To an item, (2, 3) mm");
relative([S[2]], { kind: "gridOrigin" }, { polar: true, r: 10_000_000, angle: 45 }, "Position Relative To the grid origin, 10 mm at 45°");
relative([S[3]], { kind: "point", x: 12_000_000, y: 34_000_000 }, { dx: 0, dy: 0 }, "Position Relative To a point");
relative([S[0]], { kind: "localOrigin", x: 1_000_000, y: 2_000_000 }, { dx: -500_000, dy: 250_000 }, "Position Relative To the local origin");
step({ op: "setProps", kiid: S[1], values: { Locked: true }, label: "lock one footprint" });
act2("positionRelative", [S[0], S[1]], { reference: { kind: "gridOrigin" }, dx: 0, dy: 0 }, "Position Relative To with a locked item: nothing", { stops: true });
step({ op: "setProps", kiid: S[1], values: { Locked: false }, label: "unlock it again" });

const grid = (g) => ({ nx: 1, ny: 1, dx: 0, dy: 0, offsetX: 0, offsetY: 0, stagger: 1, staggerRows: true, centred: false, ...g });
act2("createArray", [S[2]], { type: "grid", grid: grid({ nx: 3, ny: 2, dx: 3_000_000, dy: 4_000_000 }), arrange: false, reannotate: true },
  "Create Array: 3 x 2 grid, unique references", { array: true });
act2("createArray", [S[3]], { type: "grid", grid: grid({ nx: 2, ny: 2, dx: 2_000_000, dy: 2_000_000, offsetX: 500_000, centred: true }), arrange: false, reannotate: true },
  "Create Array: 2 x 2 grid with an offset, centred on the source", { array: true });
const c4 = boxesOf([S[4]])[0];
act2("createArray", [S[4]], {
  type: "circular",
  circular: { centerX: c4.pos[0] + 5_000_000, centerY: c4.pos[1], angle: 0, fullCircle: true, offsetAngle: 0, clockwise: true, count: 4, rotateItems: true },
  arrange: false, reannotate: true,
}, "Create Array: full circle of 4 about a point 5 mm away, items rotated", { array: true });
act2("createArray", [S[0]], { type: "grid", grid: grid({ nx: 2, ny: 1 }), arrange: false, reannotate: true },
  "Create Array: copies that would stack are refused unless confirmed", { array: true, stacked: 2 });
act2("createArray", [S[0]], { type: "grid", grid: grid({ nx: 2, ny: 1 }), arrange: false, reannotate: true, confirmStacked: true },
  "Create Array: confirmed, two on the same spot", { array: true });
act2("createArray", [S[0], S[1]], { type: "grid", grid: grid({ nx: 2, ny: 1, dx: 5_000_000 }), arrange: true, reannotate: true },
  "Create Array: arrange the selection on a 2 x 1 grid (no copies)", { arrange: true });

writeFileSync(scriptPath, JSON.stringify({ board: boardPath, viewer, steps, checks, refs: chosen.map((c) => c.ref) }, null, 1));
console.error(`placement script on ${chosen.map((c) => c.ref).join(", ")}: ${steps.length} steps, ${checks.length} actions`);
