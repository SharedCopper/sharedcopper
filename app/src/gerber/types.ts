// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Gerber viewer's messages between its page and its Worker (gerber.worker.ts), beside the canvas's own
// (sharedcopper.viewer.v1.*, on the "board" surface). What each value means is with the C++ that makes it:
// core-harness/src/gerber_doc.h and gerber_viewer.h. Lengths are nm, y down.

import type { CanvasColors, CanvasTheme } from "../protocol";

export type Vec = [number, number];
export type Box = [x: number, y: number, w: number, h: number];

export interface GerberLayer {
  id: number;
  /** The file's name; in a zip, its path there. */
  name: string;
  /** The zip's name, or "". */
  archive: string;
  drill: boolean;
  /** What a drill file doesn't say of its numbers, so that a DrillFormat has it. */
  assumed?: ("units" | "zeros" | "digits")[];
  /** X2's file function: ["Copper", "L1", "Top"]. */
  function: string[];
  /** The board layer it holds, by KiCad's name, or "holes"; null when nothing says. */
  boardLayer: string | null;
  visible: boolean;
  /** #rrggbb */
  color: string;
  alpha: number;
  ownColor: boolean;
  offset: Vec;
  rotation: number;
  items: number;
  /** It has items that take copper away. */
  clear: boolean;
  bbox: Box | null;
  x2: boolean;
  mm: boolean;
  /** Digits before and after the decimal point. */
  format: Vec;
  /** What the reader had to say. */
  messages: string[];
  md5?: string;
  part?: string;
  polarity?: "negative";
  missingApertures?: "some" | "all";
}

export interface GerberJob {
  name: string;
  revision: string;
  size: Vec;
  copperLayers: number;
  thickness: number;
  finish: string;
  files: { name: string; function: string; open: boolean }[];
}

export interface GerberState {
  /** On top first. */
  layers: GerberLayer[];
  job: GerberJob | null;
}

/** What became of a file that isn't, or isn't only, a layer now. */
export interface GerberMessage {
  file: string;
  kind: "no-room" | "job" | "job-old" | "job-bad" | "unknown" | "unreadable" | "zip-bad" | "memory";
  text?: string;
}

export interface GerberOpened {
  opened: number[];
  /** Read again: a file of the same name was open. */
  replaced: number[];
  messages: GerberMessage[];
}

/** For drill files that don't say how their numbers are written. */
export interface DrillFormat {
  mm: boolean;
  leadingZeros: boolean;
  integer: number;
  mantissa: number;
}

export interface GerberAperture {
  layer: number;
  dcode: number;
  type: "circle" | "rect" | "oval" | "polygon" | "macro";
  macro?: string;
  size: Vec;
  hole?: Vec;
  function: string;
  items: number;
}

export interface GerberCount {
  name: string;
  items: number;
}

export interface GerberLists {
  nets: GerberCount[];
  components: GerberCount[];
  functions: GerberCount[];
  apertures: GerberAperture[];
}

export interface GerberItem {
  layer: number;
  index: number;
  shape: "line" | "arc" | "circle" | "region" | "flash";
  clear: boolean;
  bbox: Box;
  at?: Vec;
  start?: Vec;
  end?: Vec;
  width?: number;
  length?: number;
  center?: Vec;
  radius?: number;
  dcode?: number;
  aperture?: Omit<GerberAperture, "layer" | "items">;
  function?: string;
  /** "": it says that it's on no net. */
  net?: string;
  component?: string;
  pad?: string;
  pinFunction?: string;
}

/** What keeps its color while the rest dims. */
export type GerberHighlight = { net: string } | { component: string } | { function: string } | { layer: number; dcode: number };

export interface GerberOptions {
  theme?: CanvasTheme | CanvasColors;
  /** false: outlines only. */
  fillFlashes?: boolean;
  fillLines?: boolean;
  fillRegions?: boolean;
  /** Draw what clear items take away. */
  showClear?: boolean;
  dcodes?: boolean;
  /** 0..1 */
  opacity?: number;
  xor?: boolean;
  /** Seen from behind. */
  flip?: boolean;
  active?: number | null;
  inactive?: "normal" | "dimmed" | "hidden";
  highlight?: GerberHighlight | null;
}

export type GerberUnits = "mm" | "in" | "mils";

export interface GerberSnap {
  at: Vec;
  kind: "center" | "end" | "corner" | "free";
  layer?: number;
  index?: number;
}

export interface GerberMeasured {
  dx: number;
  /** Up is positive. */
  dy: number;
  distance: number;
  angle: number;
}

export interface GerberCompared {
  /** The area both have, mm². */
  same: number;
  /** mm² */
  added: number;
  removed: number;
  addedPercent: number;
  removedPercent: number;
  /** How far `to` was moved to line up. */
  shift: Vec;
}

export interface GerberInfo {
  items: number;
  apertures: number;
  bbox: Box;
  /** mm² */
  area: number;
}

type None = Record<string, never>;

/** Each message's request and answer (part of protocol.ts Requests). */
export interface GerberRequests {
  /** One file: a Gerber, a drill file, a job file, or a zip of them. Its data is transferred. */
  "sharedcopper.gerber.v1.Open": [{ name: string; data: ArrayBuffer; drill?: DrillFormat }, GerberOpened];
  "sharedcopper.gerber.v1.State": [None, GerberState];
  "sharedcopper.gerber.v1.Reread": [{ layer: number; drill: DrillFormat }, { ok: boolean }];
  "sharedcopper.gerber.v1.SetLayer": [{ layer: number; visible?: boolean; color?: string | null; offset?: Vec; rotation?: number }, None];
  /** To a place in the list (0 is on top), or all of them from the top of the board to its bottom. */
  "sharedcopper.gerber.v1.Order": [{ layer: number; to: number } | "board", None];
  "sharedcopper.gerber.v1.Close": [{ layer: number } | "all", None];
  "sharedcopper.gerber.v1.Lists": [None, GerberLists];
  "sharedcopper.gerber.v1.Info": [{ layer: number }, GerberInfo];
  "sharedcopper.gerber.v1.Configure": [GerberOptions, None];
  /** What's at a point of the canvas (device pixels): the layer on top first, and in a layer the smallest first. */
  "sharedcopper.gerber.v1.Pick": [{ x: number; y: number; most: number }, { items: GerberItem[] }];
  "sharedcopper.gerber.v1.Select": [{ layer: number; index: number } | null, None];
  "sharedcopper.gerber.v1.Snap": [{ x: number; y: number }, GerberSnap];
  "sharedcopper.gerber.v1.Measure": [{ from: Vec; to: Vec; units: GerberUnits } | null, { measured: GerberMeasured | null }];
  "sharedcopper.gerber.v1.Compare": [{ from: number; to: number; align: boolean } | null, { compared: GerberCompared | null }];
  /** A layer as KiCad's plotter draws it. */
  "sharedcopper.gerber.v1.Png": [{ layer: number; dpi: number; antialias: boolean; foreground: string; background: string | null }, { data: ArrayBuffer }];
  /** A board made from the layers: which board layer each goes on. */
  "sharedcopper.gerber.v1.ToBoard": [{ layers: Record<number, string | null>; copperLayers: number }, { data: ArrayBuffer }];
}
