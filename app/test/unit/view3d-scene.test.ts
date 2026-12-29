// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test } from "bun:test";
import { extrude, type MeshData, readScene, ring, ringGroups, type ScenePart, segments } from "../../src/view3d/scene";

/** A scene as the core writes it (core-harness/src/board_scene.cpp). */
function write(head: object, numbers: (Float32Array | Uint32Array)[]) {
  let text = JSON.stringify(head);
  text = text.padEnd(Math.ceil(text.length / 4) * 4, " ");
  const size = numbers.reduce((n, a) => n + a.byteLength, 0);
  const out = new Uint8Array(8 + text.length + size);
  out.set(new TextEncoder().encode("SCS1"));
  new DataView(out.buffer).setUint32(4, text.length, true);
  out.set(new TextEncoder().encode(text), 8);
  let at = 8 + text.length;
  for (const a of numbers) {
    out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), at);
    at += a.byteLength;
  }
  return out.buffer;
}

/** The volume a closed mesh holds (positive when its faces look outward), and that each face agrees with its normals. */
function volume({ positions: p, normals, index }: MeshData) {
  let v = 0;
  for (let i = 0; i < index.length; i += 3) {
    const [a, b, c] = [index[i] * 3, index[i + 1] * 3, index[i + 2] * 3];
    const cross = [
      (p[b + 1] - p[a + 1]) * (p[c + 2] - p[a + 2]) - (p[b + 2] - p[a + 2]) * (p[c + 1] - p[a + 1]),
      (p[b + 2] - p[a + 2]) * (p[c] - p[a]) - (p[b] - p[a]) * (p[c + 2] - p[a + 2]),
      (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a]),
    ];
    for (const n of [a, b, c]) expect(cross[0] * normals[n] + cross[1] * normals[n + 1] + cross[2] * normals[n + 2]).toBeGreaterThan(-1e-6);
    v += (p[a] * cross[0] + p[a + 1] * cross[1] + p[a + 2] * cross[2]) / 6;
  }
  return v;
}

test("a layer's shapes get a thickness, with a wall round the outline and the hole", () => {
  // A 10 x 10 square with a 2 x 2 hole in its middle
  const points = new Float32Array([-5, -5, 5, -5, 5, 5, -5, 5, -1, -1, 1, -1, 1, 1, -1, 1]);
  const triangles = new Uint32Array([0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]);
  const loopPoints = new Float32Array([-5, -5, 5, -5, 5, 5, -5, 5, -1, 1, 1, 1, 1, -1, -1, -1]);
  const loops = new Uint32Array([4, 4]);
  const all = [points, triangles, loopPoints, loops];
  const at = all.map((_, i) => all.slice(0, i).reduce((n, a) => n + a.byteLength, 0));
  const part = {
    kind: "board",
    z: [-0.8, 0.8],
    points: { at: at[0], count: points.length },
    triangles: { at: at[1], count: triangles.length },
    loopPoints: { at: at[2], count: loopPoints.length },
    loops: { at: at[3], count: loops.length },
  } satisfies ScenePart as ScenePart;
  const scene = readScene(write({ parts: [part] }, all));
  expect(scene.head.parts).toEqual([part]);
  const mesh = extrude(scene, scene.head.parts[0], { up: true, down: true, walls: true });
  expect(mesh.index.length).toBe(2 * 24 + 8 * 6);
  expect(volume(mesh)).toBeCloseTo((100 - 4) * 1.6, 4);
  // Square corners stay sharp
  expect([...mesh.normals].every((n) => Math.abs(n) < 1e-6 || Math.abs(Math.abs(n) - 1) < 1e-6)).toBe(true);
  expect(extrude(scene, part, { up: true, down: false, walls: false }).index.length).toBe(24);
});

test("a hole's plating is a tube, a slot's is as long as the slot, and a countersink narrows", () => {
  const area = (r: number, n: number) => (n / 2) * r * r * Math.sin((2 * Math.PI) / n);
  const n = segments(0.5);
  const tube = area(0.5, n) - area(0.4, n);
  expect(volume(ring([3, 4, 3, 4, 0.4, 0.5, 0.4, 0.5, 1, -1]))).toBeCloseTo(tube * 2, 4);
  // The same, and two straight walls 2 mm long and 0.1 mm thick
  expect(volume(ring([0, 0, 0, 2, 0.4, 0.5, 0.4, 0.5, 1, -1]))).toBeCloseTo((tube + 2 * 2 * 0.1) * 2, 4);
  expect(volume(ring([0, 0, 0, 0, 1, 2, 0.5, 2, 0, -1]))).toBeGreaterThan(0);
  // Solid: no hole left
  expect(volume(ring([0, 0, 0, 0, 0, 0.5, 0, 0.5, 1, 0]))).toBeCloseTo(area(0.5, n), 4);
});

test("the same hole in many places is one mesh", () => {
  const via = (x: number, y: number, r = 0.15) => [x, y, x, y, r, r + 0.02, r, r + 0.02, 0.8, -0.8];
  const groups = ringGroups(new Float32Array([...via(1, 2), ...via(3, 4), ...via(5, 6, 0.4), ...via(-7, 8)]));
  expect(groups.map((g) => [...g.at])).toEqual([[1, 2, 3, 4, -7, 8], [5, 6]]);
});

test("anything else isn't read as a scene", () => {
  expect(() => readScene(new TextEncoder().encode("(kicad_pcb )").buffer as ArrayBuffer)).toThrow("not a board's 3D scene");
});
