// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The MCAD tests' board (KiCad frame: nm, Y down): modelA, and modelB, the same board after edits of every kind
// an exchange carries. server/test/mcad-idx-test.ts and mcad-addin-test.ts (the SolidWorks add-in's messages)
// both use it, and the add-in's own tests read the messages the server writes for it
// (mcad/solidworks/tests/fixtures/server, scripts/mcad/addin-fixtures.sh).

import type { ExternalId, WriteContext } from "../src/mcad/format.ts";
import type { Component, Copper, McadModel, Path, Region, Vertex } from "../src/mcad/model.ts";


export const n = (mm: number) => Math.round(mm * 1e6);
export const v = (...mm: number[]) => mm.map(n) as Vertex;
export const c45 = 10 * Math.SQRT1_2;

/** A footprint-local outline (Y down) placed as KiCad places it: Rk(rot) for the top; Rk(rot)·mirror-y for the
 *  bottom (KiCad flips footprints about their X axis). */
export function placed(local: [number, number][], x: number, y: number, rot: number, side: "top" | "bottom"): Region[] {
  const t = (rot * Math.PI) / 180;
  const outer: Path = local.map(([lx, ly0]) => {
    const ly = side === "bottom" ? -ly0 : ly0;
    return [n(x + lx * Math.cos(t) + ly * Math.sin(t)), n(y - lx * Math.sin(t) + ly * Math.cos(t))];
  });
  return [{ outer, holes: [] }];
}

// Asymmetric (a chamfered pin-1 corner): a wrong flip convention would show as two packages
export const SOIC: [number, number][] = [
  [-3.7, -2.7],
  [3.7, -2.7],
  [3.7, 2.7],
  [-2.7, 2.7],
  [-3.7, 1.7],
];
export const FPID = "Package_SO:SOIC-8_3.9x4.9mm_P1.27mm";
export const MODEL = {
  file: "${KICAD9_3DMODEL_DIR}/Package_SO.3dshapes/SOIC-8_3.9x4.9mm_P1.27mm.step",
  offset: [0, 0, 0] as [number, number, number],
  rot: [0, 0, 0] as [number, number, number],
  scale: [1, 1, 1] as [number, number, number],
  show: true,
};

export function component(kiid: string, ref: string, x: number, y: number, rot: number, side: "top" | "bottom"): Component {
  return {
    kiid,
    ref,
    value: "LM358",
    fpid: FPID,
    x: n(x),
    y: n(y),
    rot,
    side,
    locked: false,
    dnp: false,
    outline: placed(SOIC, x, y, rot, side),
    models: [MODEL],
    fp: `fp-${kiid}`,
  };
}

export function modelA(): McadModel {
  const zone: Copper = {
    kiid: "z1",
    class: "ZONE",
    layer: "F.Cu",
    net: "GND",
    editable: true,
    fp: "fz",
    outline: { outer: [v(5, 95), v(45, 95), v(45, 70), v(35, 60, 35 + c45, 70 - c45), v(5, 60)], holes: [[v(15, 70), v(25, 70), v(25, 80), v(15, 80)]] },
    fill: [{ outer: [v(6, 94), v(44, 94), v(44, 61), v(6, 61)], holes: [] }],
    layers: ["F.Cu"],
    name: "GND",
  };
  return {
    board: {
      thickness: n(1.6),
      outline: [
        {
          outer: [v(0, 100), v(100, 100), v(100, 30), v(90, 20, 90 + c45, 30 - c45), v(0, 20)],
          holes: [[v(10, 40), v(20, 40), v(20, 50), v(10, 50)], [v(53, 60, 47, 60)]],
        },
      ],
      valid: true,
      edgeItems: ["e1", "e2"],
    },
    stackup: [
      { name: "F.SilkS", type: "silk", layer: "F.SilkS", thickness: n(0.01) },
      { name: "F.Mask", type: "mask", layer: "F.Mask", thickness: n(0.01) },
      { name: "F.Cu", type: "copper", layer: "F.Cu", thickness: n(0.035) },
      { name: "dielectric 1", type: "dielectric", thickness: n(1.53), material: "FR4" },
      { name: "B.Cu", type: "copper", layer: "B.Cu", thickness: n(0.035) },
      { name: "B.Mask", type: "mask", layer: "B.Mask", thickness: n(0.01) },
      { name: "B.SilkS", type: "silk", layer: "B.SilkS", thickness: n(0.01) },
    ],
    components: [component("c1", "U1", 30, 50, 30, "top"), component("c2", "U2", 70, 50, 30, "bottom")],
    holes: [
      { kiid: "h1", owner: "c1", kind: "pad", x: n(25), y: n(45), w: n(1), h: n(1), rot: 0, plated: true, net: "GND" },
      { kiid: "h2", owner: "c2", kind: "pad", x: n(80), y: n(70), w: n(2), h: n(1), rot: 30, plated: false },
      { kiid: "h3", kind: "via", x: n(40), y: n(40), w: n(0.3), h: n(0.3), rot: 0, plated: true, net: "GND" },
    ],
    copper: [
      zone,
      {
        kiid: "r1",
        class: "PCB_SHAPE",
        kind: "poly",
        layer: "B.Cu",
        net: "VCC",
        editable: true,
        fp: "fr1",
        region: [{ outer: [v(60, 95), v(90, 95), v(90, 85), v(60, 85)], holes: [] }],
      },
      { kiid: "t1", class: "PCB_TRACK", layer: "F.Cu", net: "GND", editable: false, fp: "ft1", width: n(0.25), start: [n(10), n(30)], end: [n(40), n(30)] },
      {
        kiid: "t2",
        class: "PCB_ARC",
        layer: "F.Cu",
        net: "GND",
        editable: false,
        fp: "ft2",
        width: n(0.25),
        start: [n(40), n(30)],
        end: [n(50), n(40)],
        mid: [n(50 - c45), n(30 + c45)],
      },
      {
        kiid: "p1",
        class: "PAD",
        layer: "F.Cu",
        net: "GND",
        editable: false,
        fp: "fp1",
        owner: "c1",
        name: "1",
        region: [{ outer: [v(24, 44), v(26, 44), v(26, 46), v(24, 46)], holes: [] }],
      },
      {
        kiid: "h3",
        class: "PCB_VIA",
        layer: "F.Cu",
        net: "GND",
        editable: false,
        fp: "fv",
        x: n(40),
        y: n(40),
        d: n(0.6),
        drill: n(0.3),
        layers: ["F.Cu", "B.Cu"],
      },
    ],
    keepouts: [
      {
        kiid: "k1",
        name: "No route",
        layers: ["F.Cu", "B.Cu"],
        outline: { outer: [v(60, 40), v(90, 40), v(90, 25), v(60, 25)], holes: [] },
        noTracks: true,
        noVias: true,
        noPads: false,
        noCopper: false,
        noFootprints: false,
        fp: "fk",
      },
    ],
  };
}

export function modelB(): McadModel {
  const b = structuredClone(modelA());
  b.components[0] = component("c1", "U1", 32.5, 47.25, 45, "top");
  b.components[1] = component("c2", "U2", 72, 55.5, 120, "bottom");
  b.components.push(component("c3", "U3", 50, 85, 0, "top"));
  b.board.outline[0].outer[1] = v(100, 98);
  const zone = b.copper.find((c) => c.kiid === "z1");
  if (zone?.class === "ZONE") zone.outline.outer[1] = v(48, 95);
  const track = b.copper.find((c) => c.kiid === "t1");
  if (track?.class === "PCB_TRACK") track.end = [n(40), n(32)];
  b.copper.push({
    kiid: "r2",
    class: "PCB_SHAPE",
    kind: "poly",
    layer: "F.Cu",
    net: "VCC",
    editable: true,
    fp: "fr2",
    region: [{ outer: [v(60, 80), v(70, 80), v(70, 70), v(60, 70)], holes: [] }],
  });
  b.keepouts = [];
  return b;
}

export const ctxOf = (ids = new Map<string, ExternalId>(), model?: McadModel): WriteContext => ({
  board: { id: "b1", name: "Test board" },
  by: "Test User",
  at: Date.UTC(2026, 11, 8, 22, 0, 0, 123),
  created: Date.UTC(2026, 10, 1, 9, 30, 0, 0),
  ids,
  model,
});
