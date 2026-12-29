// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test } from "bun:test";
import { activeCopper, appliesTo, isShowing, presetOf, shownWith, type LayerPreset } from "../../src/layer-presets";
import type { LayerInfo } from "../../src/protocol";

const layer = (id: number, canonical: string, kind: LayerInfo["kind"], visible = true) => ({ id, name: canonical, canonical, kind, visible, color: "#000000" }) as LayerInfo;
const object = (id: number, name: string, visible = true, shownByDefault = true) =>
  ({ id, name, kind: "object", object: name, shownByDefault, visible, color: "#000000" }) as LayerInfo;
const two = () => [layer(0, "F.Cu", "copper"), layer(2, "B.Cu", "copper"), layer(5, "F.Silkscreen", "tech"), layer(7, "B.Silkscreen", "tech"), object(100, "tracks"), object(101, "locked_item_shadows", false, false)];
const back: LayerPreset = { name: "Back Layers", layers: ["B.Cu", "B.Silkscreen", "Edge.Cuts"], flip: true };

test("a preset without objects leaves them as they are", () => {
  const layers = two();
  expect(layers.map((l) => shownWith(l, back))).toEqual([false, true, false, true, true, false]);
  layers[4].visible = false;
  expect(shownWith(layers[4], back)).toBe(false);
});

test("one with objects shows what it leaves out as KiCad does", () => {
  const layers = two();
  layers[5].visible = true;
  const own = { ...back, objects: { tracks: false } };
  expect(shownWith(layers[4], own)).toBe(false);
  expect(shownWith(layers[5], own)).toBe(false);
});

test("a preset is showing when the layers, the objects, and the side are its own", () => {
  const layers = two();
  expect(isShowing(layers, true, back)).toBe(false);
  for (const l of layers) l.visible = shownWith(l, back);
  expect(isShowing(layers, true, back)).toBe(true);
  expect(isShowing(layers, false, back)).toBe(false);
});

test("the view saved as a preset is showing", () => {
  const layers = two();
  layers[0].visible = layers[4].visible = false;
  const saved = presetOf("Mine", layers, false);
  expect(saved.layers).toEqual(["B.Cu", "F.Silkscreen", "B.Silkscreen"]);
  expect(saved.objects).toEqual({ tracks: false, locked_item_shadows: false });
  expect(isShowing(layers, false, saved)).toBe(true);
});

test("the copper layer to work on follows the preset", () => {
  const layers = two();
  expect(activeCopper(layers, back, "F.Cu")).toBe("B.Cu");
  expect(activeCopper(layers, back, "B.Cu")).toBeUndefined();
  expect(activeCopper(layers, { ...back, active: "B.Silkscreen" }, "F.Cu")).toBe("B.Cu");
  expect(activeCopper(layers, { ...back, layers: ["F.Cu", "B.Cu"] }, "F.Cu")).toBeUndefined();
  expect(activeCopper(layers, { ...back, layers: [] }, "F.Cu")).toBeUndefined();
});

test("Inner Copper Layers is for boards that have some", () => {
  const inner: LayerPreset = { name: "Inner Copper Layers", layers: ["In1.Cu"], flip: false };
  expect(appliesTo(two(), inner)).toBe(false);
  expect(appliesTo([...two(), layer(4, "In1.Cu", "copper")], inner)).toBe(true);
  expect(appliesTo(two(), back)).toBe(true);
});
