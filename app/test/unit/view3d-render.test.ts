// SPDX-License-Identifier: AGPL-3.0-or-later
// Render Image's own arithmetic (app/src/view3d/render.ts, render-dialog.ts): the models as the core reads them, and what
// a picture of another shape than the view takes in.

import { expect, test } from "bun:test";
import { BufferAttribute, BufferGeometry, Mesh, MeshStandardMaterial } from "three";
import { everyFor, packModel } from "../../src/view3d/render";
import { pictureAngle } from "../../src/view3d/render-dialog";

const kicad = { ambient: [0.1, 0.1, 0.1], diffuse: [1, 0, 0], emissive: [0, 0, 0], specular: [0, 0, 0], shininess: 0.2, transparency: 0 };

function triangle(material: MeshStandardMaterial) {
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
  // (as a GLB has them: signed bytes that stand for -1 to 1, and linear colors in 16 bits)
  g.setAttribute("normal", new BufferAttribute(new Int8Array([0, 0, 127, 0, 0, 127, 0, 0, 127]), 3, true));
  g.setAttribute("color", new BufferAttribute(new Uint16Array([65535, 0, 0, 14038, 14038, 14038, 0, 0, 65535]), 3, true));
  g.setIndex(new BufferAttribute(new Uint16Array([0, 1, 2]), 1));
  return new Mesh(g, material);
}

function read(data: ArrayBuffer) {
  const length = new DataView(data).getUint32(4, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 8, length)));
  const floats = (n: { at: number; count: number }) => [...new Float32Array(data, 8 + length + n.at, n.count)];
  return { mark: new TextDecoder().decode(new Uint8Array(data, 0, 4)), length, head, floats, index: (n: { at: number; count: number }) => [...new Uint32Array(data, 8 + length + n.at, n.count)] };
}

test("a model's meshes, in place, with KiCad's own colors", () => {
  const material = new MeshStandardMaterial();
  material.userData.kicad = kicad;
  const [a, b] = [triangle(material), triangle(material)];
  b.position.set(10, 0, 0);
  b.rotation.set(Math.PI / 2, 0, 0);
  b.updateMatrixWorld();
  const { mark, length, head, floats, index } = read(packModel([a, b]));
  expect(mark).toBe("SCM1");
  expect(length % 4).toBe(0);
  expect(head.materials).toEqual([kicad]);
  expect(head.meshes).toHaveLength(2);
  expect(floats(head.meshes[0].positions)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  expect(floats(head.meshes[0].normals)).toEqual([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const moved = floats(head.meshes[1].positions);
  [10, 0, 0, 11, 0, 0, 10, 0, 1].forEach((v, i) => expect(moved[i]).toBeCloseTo(v, 5));
  const turned = floats(head.meshes[1].normals);
  [0, -1, 0].forEach((v, i) => expect(turned[i]).toBeCloseTo(v, 5));
  // (a linear 0.2142 is sRGB's middle)
  const colors = floats(head.meshes[0].colors);
  expect(colors[0]).toBeCloseTo(1, 4);
  expect(colors[3]).toBeCloseTo(0.5, 3);
  expect(index(head.meshes[1].index)).toEqual([0, 1, 2]);
});

test("a model without KiCad's materials is an error, not a gray one", () => {
  expect(() => packModel([triangle(new MeshStandardMaterial())])).toThrow("KiCad's materials");
});

test("a narrower picture still shows the view's width; a wider one shows its height", () => {
  const half = (17 * Math.PI) / 180;
  const view = { width: 1600, height: 900 };
  const across = (angle: number, p: { width: number; height: number }) => (Math.tan(angle) * p.width) / p.height;
  expect(pictureAngle(half, view, view)).toBeCloseTo(half, 10);
  expect(pictureAngle(half, view, { width: 3000, height: 900 })).toBeCloseTo(half, 10);
  const square = { width: 500, height: 500 };
  expect(across(pictureAngle(half, view, square), square)).toBeCloseTo(across(half, view), 10);
});

test("pictures on the way are thinned to fit", () => {
  expect(everyFor(640, 480, 640)).toBe(1);
  expect(everyFor(3840, 2160, 640)).toBe(6);
  expect(everyFor(641, 100, 640)).toBe(2);
});
