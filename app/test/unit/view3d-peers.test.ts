// SPDX-License-Identifier: AGPL-3.0-or-later
// The others in the 3D view (app/src/view3d/peers.ts): what they do on the board as lines in the scene.

import { expect, test } from "bun:test";
import { fromScene, peerLines, toScene } from "../../src/view3d/peers";
import type { SceneFootprint } from "../../src/view3d/scene";

/** At (10, 5) mm in the scene, turned by 90 degrees. */
const part = (id: string, back: boolean): SceneFootprint => ({
  id,
  reference: id,
  value: "",
  back,
  type: "smd",
  dnp: false,
  notInPos: false,
  matrix: [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 10, 5, 0, 1],
  box: [-1, -2, 2, 4],
  models: [],
});
const where = { origin: [100, 50] as [number, number], thickness: 1.6, footprints: [part("front", false), part("back", true)] };
const lines = (presence: Parameters<typeof peerLines>[0]["presence"]) => peerLines({ color: "#123456", presence }, where);
const heights = (points: number[]) => [...new Set(points.filter((_, i) => i % 3 === 2).map((z) => Math.sign(z)))].sort();
const span = (points: number[], axis: number) => {
  const v = points.filter((_, i) => i % 3 === axis);
  return [Math.min(...v), Math.max(...v)];
};

test("a point of the board, there and back", () => {
  expect(toScene(where.origin, 101e6, 48e6)).toEqual([1, 2]);
  expect(fromScene(where.origin, [1, 2, 0.8])).toEqual({ x: 101e6, y: 48e6, z: 800_000 });
});

test("nothing for a pointer alone", () => {
  expect(lines({ cursor: { x: 0, y: 0 } })).toEqual([]);
  expect(lines({ selection: [], boxes: [], drag: null, route: null })).toEqual([]);
});

test("a part selected has its own outline, on its side, seen through the part", () => {
  const [front] = lines({ selection: ["front"], boxes: [[0, 0, 1, 1]] });
  expect(front).toMatchObject({ color: "#123456", through: true });
  expect(span(front.points, 0)).toEqual([8, 12]);
  expect(span(front.points, 1)).toEqual([4, 6]);
  expect(heights(front.points)).toEqual([1]);
  expect(heights(lines({ selection: ["back"], boxes: [[0, 0, 1, 1]] })[0].points)).toEqual([-1]);
});

test("another item has its box, on both sides; none when the boxes don't fit the items", () => {
  const [track] = lines({ selection: ["track"], boxes: [[99e6, 49e6, 2e6, 2e6]] });
  expect(track.through).toBe(false);
  expect(span(track.points, 0)).toEqual([-1, 1]);
  expect(heights(track.points)).toEqual([-1, 1]);
  expect(lines({ selection: ["track", "gone"], boxes: [[0, 0, 1, 1]] })).toEqual([]);
});

test("what is moved is where it will land", () => {
  const [drag] = lines({ drag: { kiids: ["front"], bbox: [100e6, 50e6, 1e6, 1e6], dx: 3e6, dy: -4e6 } });
  expect(span(drag.points, 0)).toEqual([3, 4]);
  expect(span(drag.points, 1)).toEqual([3, 4]);
});

test("a route is on its layer", () => {
  const route = (layer: number) => lines({ route: { net: "GND", layerName: "", tracks: [{ layer, width: 1, pts: [100e6, 50e6, 101e6, 50e6, 101e6, 51e6] }], vias: [] } })[0].points;
  expect(route(0)).toHaveLength(12);
  expect(heights(route(0))).toEqual([1]);
  expect(heights(route(2))).toEqual([-1]);
  expect(heights(route(4))).toEqual([-1, 1]);
});
