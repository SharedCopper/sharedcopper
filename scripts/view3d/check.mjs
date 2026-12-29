// SPDX-License-Identifier: AGPL-3.0-or-later
// Checks the 3D scenes `core-harness scene` wrote (scripts/view3d/smoke.sh), read as the page reads them
// (app/src/view3d/scene.ts):
//   - every part's triangles face up and cover exactly what its outlines enclose, inside the board's size
//   - the board and its solder masks are there, and no hole has board left in it
//   - as many footprints and models as the board file has, each model placed by its footprint
//   - with a second folder (another build of the core): the same scene
//
//   node scripts/view3d/check.mjs <board.kicad_pcb> <scene> [<the other build's scene>]
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { readScene } from "../../app/src/view3d/scene.ts";

const [boardPath, ...scenePaths] = process.argv.slice(2);
const read = (path) => {
  const b = readFileSync(path);
  return readScene(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
};
const problems = [];
const check = (ok, what) => ok || problems.push(what);
const near = (a, b, relative, absolute = 0) => Math.abs(a - b) <= Math.max(absolute, Math.abs(b) * relative);

function areas(scene, part) {
  const p = scene.floats(part.points);
  const t = scene.uints(part.triangles);
  let sum = 0;
  let down = 0;
  for (let i = 0; i < t.length; i += 3) {
    const [a, b, c] = [t[i] * 2, t[i + 1] * 2, t[i + 2] * 2];
    const twice = (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[c] - p[a]) * (p[b + 1] - p[a + 1]);
    sum += twice / 2;
    // (float32 millimeters: a sliver may turn over)
    if (twice < -1e-4) down++;
  }
  const q = scene.floats(part.loopPoints);
  let enclosed = 0;
  let at = 0;
  for (const n of scene.uints(part.loops)) {
    for (let i = 0; i < n; i++) {
      const [a, b] = [at + i, at + ((i + 1) % n)];
      enclosed += (q[a * 2] * q[b * 2 + 1] - q[b * 2] * q[a * 2 + 1]) / 2;
    }
    at += n;
  }
  return { triangles: sum, enclosed, down, loops: part.loops.count };
}

/** Is (x, y) in one of @a part's triangles? */
function covers(scene, part, x, y) {
  const p = scene.floats(part.points);
  const t = scene.uints(part.triangles);
  for (let i = 0; i < t.length; i += 3) {
    let inside = true;
    for (let k = 0; k < 3 && inside; k++) {
      const a = t[i + k] * 2;
      const b = t[i + ((k + 1) % 3)] * 2;
      inside = (p[b] - p[a]) * (y - p[a + 1]) - (x - p[a]) * (p[b + 1] - p[a + 1]) > 0;
    }
    if (inside) return true;
  }
  return false;
}

const text = readFileSync(boardPath, "utf8");
const scenes = scenePaths.map(read);
const summaries = scenes.map((scene, n) => {
  const { head } = scene;
  const side = scenes.length > 1 ? ["first: ", "second: "][n] : "";
  const parts = {};
  for (const part of head.parts) {
    const name = [part.kind, part.layer, part.footprint].filter(Boolean).join(" ");
    const a = areas(scene, part);
    check(a.down === 0, `${side}${name}: ${a.down} triangles face down`);
    check(near(a.triangles, a.enclosed, 1e-3, 1e-3), `${side}${name}: triangles cover ${a.triangles} mm2, its outlines enclose ${a.enclosed}`);
    check(part.z[1] > part.z[0], `${side}${name}: from ${part.z[0]} to ${part.z[1]}`);
    // (a board without an outline has only its parts' box to be cut to)
    if (!part.footprint && !head.outline) check(a.enclosed <= head.size[0] * head.size[1] * 1.0001, `${side}${name}: larger than the board`);
    (parts[name] ??= []).push(a);
  }
  for (const name of ["board", "mask F.Mask", "mask B.Mask"]) check(name in parts, `${side}no ${name}`);
  const board = head.parts.find((p) => p.kind === "board");
  const plating = scene.floats(head.plating);
  const holes = plating.length / 10;
  const every = Math.max(1, Math.floor(holes / 200));
  let filled = 0;
  for (let i = 0; i < holes; i += every) {
    const v = plating.subarray(i * 10, i * 10 + 10);
    // (from the middle out: a via's fill)
    if (v[4] > 0.01 && v[8] - v[9] >= head.thickness && covers(scene, board, (v[0] + v[2]) / 2, (v[1] + v[3]) / 2)) filled++;
  }
  check(filled === 0, `${side}${filled} plated holes have board in them`);
  const count = (re) => [...text.matchAll(re)].length;
  const models = head.footprints.flatMap((f) => f.models);
  const hidden = count(/\(model "[^"]+"\s*(?:\(opacity [\d.]+\)\s*)?\(hide yes\)/g);
  const wanted = count(/\(model "[^"]+"/g) - hidden;
  const inFile = count(/^\s{0,2}\(footprint "/gm);
  check(head.footprints.length === inFile, `${side}${head.footprints.length} footprints, the file has ${inFile}`);
  check(models.length === wanted, `${side}${models.length} models, the file shows ${wanted}`);
  check(models.every((m) => m.matrix.length === 16 && m.matrix.every(Number.isFinite)), `${side}a model without a place`);
  return { head, parts, holes };
});
if (summaries.length === 2) {
  const [a, b] = summaries;
  const same = (x, y, at) => {
    if (typeof x === "number" && typeof y === "number") return check(near(x, y, 1e-5, 2e-5), `differ at ${at}: ${x} and ${y}`);
    if (x && y && typeof x === "object" && typeof y === "object") {
      check(Object.keys(x).join() === Object.keys(y).join(), `differ at ${at}: ${Object.keys(x).length} and ${Object.keys(y).length} entries`);
      for (const k of Object.keys(x)) same(x[k], y[k], `${at}.${k}`);
      return true;
    }
    return check(x === y, `differ at ${at}: ${x} and ${y}`);
  };
  for (const k of ["origin", "size", "thickness", "outline", "colors", "footprints"]) same(a.head[k], b.head[k], k);
  check(a.holes === b.holes, `${a.holes} and ${b.holes} holes`);
  // (Triangles may be cut otherwise: what they cover, and the outlines, are the same)
  same(Object.keys(a.parts), Object.keys(b.parts), "parts");
  for (const [name, list] of Object.entries(a.parts))
    for (const [i, x] of list.entries()) check(near(x.enclosed, b.parts[name]?.[i]?.enclosed ?? NaN, 1e-5, 1e-3), `${name}: ${x.enclosed} and ${b.parts[name]?.[i]?.enclosed} mm2`);
}
const [s] = summaries;
console.log(`${problems.length ? "FAIL" : "ok  "} ${basename(boardPath)}: ${s.head.parts.length} parts, ${s.holes} plated holes, ${s.head.footprints.length} footprints${s.head.outline ? `, outline: ${s.head.outline.replace(/\s+/g, " ")}` : ""}`);
for (const p of problems.slice(0, 12)) console.log(`     ${p}`);
process.exit(problems.length ? 1 : 0);
