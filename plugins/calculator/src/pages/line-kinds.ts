// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The kinds of transmission lines that there are: their sizes, what they can have, and a sketch of each.

import type { Shape } from "@sharedcopper/plugin";
import type { LineKind } from "../engine";

/** A size of a line: the page's value of it, and the engine's parameter. */
export interface Size {
  key: string;
  param: string;
  label: string;
  short: string;
  /** It can be solved for. */
  solve?: boolean;
  /** It may be left empty, and what that means. */
  empty?: string;
}

export interface Kind {
  kind: LineKind;
  label: string;
  sizes: Size[];
  /** The impedance that is asked for. */
  z: { key: string; param: string; label: string };
  has: ("rough" | "mur" | "mask" | "gaps")[];
  sketch: { height: number; shapes: Shape[]; what: string };
}

const w: Size = { key: "w", param: "w", label: "Track width (W)", short: "Width", solve: true };
const s: Size = { key: "s", param: "s", label: "Gap (S)", short: "Gap", solve: true };
const t: Size = { key: "t", param: "t", label: "Copper thickness (T)", short: "Thickness" };
const h: Size = { key: "h", param: "h", label: "Substrate height (H)", short: "Height" };
const planes: Size = { key: "hs", param: "h", label: "Between the planes (H)", short: "Height" };
export const COVER: Size = { key: "hTop", param: "hTop", label: "Height of a cover", short: "Cover", empty: "Empty: no cover" };
export const OFFSET: Size = { key: "a", param: "a", label: "Track to nearest plane (A)", short: "Distance", empty: "Empty: in the middle" };
const single = { key: "z0", param: "z0", label: "Impedance (Z\u2080)" };
/** Of two lines: the engine has the impedance of the odd mode, which is half of the difference's. */
export const PAIR = { key: "zDiff", param: "zOdd", label: "Differential impedance" };

const substrate = (y: number, height: number): Shape => ({ rect: [20, y, 280, height], fill: "substrate" });
export const plane = (y: number): Shape => ({ rect: [20, y, 280, 7], fill: "copper" });
const track = (x: number, y: number, width: number): Shape => ({ rect: [x, y, width, 10], fill: "copper" });
const size = (x1: number, y1: number, x2: number, y2: number, text: string): Shape => ({ dimension: [x1, y1, x2, y2], text });

export const KINDS: Kind[] = [
  {
    kind: "microstrip",
    label: "Microstrip",
    sizes: [w, h, t, COVER],
    z: single,
    has: ["rough", "mur", "mask"],
    sketch: {
      height: 112,
      what: "A track on top of the substrate, over a plane",
      shapes: [substrate(46, 48), plane(94), track(125, 36, 70), size(125, 24, 195, 24, "W"), size(60, 46, 60, 94, "H"), size(220, 36, 220, 46, "T")],
    },
  },
  {
    kind: "coupledMicrostrip",
    label: "Coupled microstrip",
    sizes: [w, s, h, t, COVER],
    z: PAIR,
    has: ["rough", "mask"],
    sketch: {
      height: 112,
      what: "Two tracks beside each other on top of the substrate, over a plane",
      shapes: [
        ...[substrate(46, 48), plane(94), track(90, 36, 56), track(180, 36, 56)],
        ...[size(90, 24, 146, 24, "W"), size(146, 24, 180, 24, "S"), size(180, 24, 236, 24, "W"), size(50, 46, 50, 94, "H"), size(256, 36, 256, 46, "T")],
      ],
    },
  },
  {
    kind: "stripline",
    label: "Stripline",
    sizes: [w, planes, OFFSET, t],
    z: single,
    has: [],
    sketch: {
      height: 112,
      what: "A track inside the substrate, between two planes",
      shapes: [substrate(17, 78), plane(10), plane(95), track(125, 46, 70), size(125, 76, 195, 76, "W"), size(50, 17, 50, 95, "H"), size(160, 17, 160, 46, "A"), size(220, 46, 220, 56, "T")],
    },
  },
  {
    kind: "coupledStripline",
    label: "Coupled stripline",
    sizes: [w, s, planes, OFFSET, t],
    z: PAIR,
    has: ["rough", "mur"],
    sketch: {
      height: 112,
      what: "Two tracks beside each other inside the substrate, between two planes",
      shapes: [
        ...[substrate(17, 78), plane(10), plane(95), track(90, 46, 56), track(180, 46, 56)],
        ...[size(90, 76, 146, 76, "W"), size(146, 76, 180, 76, "S"), size(180, 76, 236, 76, "W")],
        ...[size(40, 17, 40, 95, "H"), size(118, 17, 118, 46, "A"), size(256, 46, 256, 56, "T")],
      ],
    },
  },
  {
    kind: "coplanar",
    label: "Coplanar waveguide",
    sizes: [w, s, h, t],
    z: single,
    has: ["mask", "gaps"],
    sketch: {
      height: 112,
      what: "A track on top of the substrate, with copper on both sides of it",
      shapes: [
        ...[substrate(46, 48), track(20, 36, 78), track(130, 36, 60), track(222, 36, 78)],
        ...[size(98, 24, 130, 24, "S"), size(130, 24, 190, 24, "W"), size(190, 24, 222, 24, "S"), size(60, 46, 60, 94, "H"), size(270, 36, 270, 46, "T")],
      ],
    },
  },
  {
    kind: "waveguide",
    label: "Rectangular waveguide",
    sizes: [
      { key: "wgW", param: "w", label: "Inside width (a)", short: "Width", solve: true },
      { key: "wgH", param: "s", label: "Inside height (b)", short: "Height" },
    ],
    z: single,
    has: ["mur"],
    sketch: {
      height: 112,
      what: "A rectangular tube",
      shapes: [{ rect: [90, 18, 140, 80], fill: "metal" }, { rect: [98, 26, 124, 64], fill: "substrate" }, size(98, 76, 222, 76, "a"), size(120, 26, 120, 90, "b")],
    },
  },
  {
    kind: "coax",
    label: "Coaxial cable",
    sizes: [
      { key: "cIn", param: "dIn", label: "Inner conductor (d)", short: "Inner diameter", solve: true },
      { key: "cOut", param: "dOut", label: "Inside the shield (D)", short: "Outer diameter", solve: true },
    ],
    z: single,
    has: ["mur"],
    sketch: {
      height: 122,
      what: "A round conductor inside a round shield",
      shapes: [{ circle: [160, 61, 54], fill: "metal" }, { circle: [160, 61, 47], fill: "substrate" }, { circle: [160, 61, 14], fill: "copper" }, size(120, 86, 200, 86, "D"), size(146, 40, 174, 40, "d")],
    },
  },
  {
    kind: "twistedPair",
    label: "Twisted pair",
    sizes: [
      { key: "pIn", param: "dIn", label: "Conductor diameter (d)", short: "Inner diameter", solve: true },
      { key: "pOut", param: "dOut", label: "Insulation diameter (D)", short: "Outer diameter", solve: true },
    ],
    z: single,
    has: [],
    sketch: {
      height: 112,
      what: "Two insulated wires that touch",
      shapes: [...[118, 202].flatMap((x): Shape[] => [{ circle: [x, 56, 42], fill: "substrate" }, { circle: [x, 56, 18], fill: "copper" }]), size(76, 58, 160, 58, "D"), size(184, 32, 220, 32, "d")],
    },
  },
];
