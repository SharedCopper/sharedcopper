// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a plugin draws over the open board or schematic, and what it finds wrong with it (sharedcopper.plugin.v1). Both are
// data: the app draws a layer, on the canvas and in the 3D view, and lists a finding with the rules checker's own.
//
// The app reads these types too (app/src/plugins/marks.ts checks what arrives against them).

import type { Tone } from "./views";

/** A point of the design, nanometers. */
export type At = [x: number, y: number];

/** The color of a shape: what it means, a color of its own, or a value on the layer's scale. */
export interface Ink {
  tone?: Tone | "accent";
  color?: `#${string}`;
  value?: number;
}

export type LayerShape = Ink &
  (
    | {
        path: At[];
        /** Nanometers; without one the line is thin at any zoom. */
        width?: number;
        closed?: boolean;
        /** Fill it, instead of drawing its line. */
        fill?: boolean;
        dashed?: boolean;
      }
    | { circle: [x: number, y: number, r: number]; width?: number; fill?: boolean; dashed?: boolean }
    /** A text beside a point, as large at any zoom. */
    | { text: string; at: At }
    /** A field of values, row by row, with nothing where one is null. `at` is the middle of the first one, and `step` leads
     *  to the next column and the next row. What is between them is blended. */
    | { field: { at: At; step: [x: number, y: number]; columns: number; values: (number | null)[] } }
  );

/** The ends of the colors that values have. */
export interface LayerScale {
  from: number;
  to: number;
  unit?: string;
}

/** What a layer has on it. */
export interface LayerContent {
  shapes: LayerShape[];
  /** For the values of its shapes. */
  scale?: LayerScale;
  /** The side of the board that it is on, in the 3D view (default: both). */
  side?: "front" | "back";
  /** The sheet that it is on (its path; default: the one on screen). */
  sheet?: string;
}

export type Document = "board" | "schematic";

/** layer.show: a layer, or what is on it now. */
export interface LayerShow extends LayerContent {
  layer: string;
  name: string;
  document: Document;
}

/** Something wrong with the design. */
export interface Finding {
  severity: "error" | "warning";
  /** What kind of problem it is: "Track too close to the edge". */
  title: string;
  /** What is known about this one: "0.12 mm; at least 0.3 mm". */
  detail?: string;
  /** Where it is (default: where the first item is). */
  at?: At;
  /** The ids of the items it is about: four at most, or two in a schematic. */
  items?: string[];
  /** The sheet that it is on (its path; default: the first item's). */
  sheet?: string;
}

/** findings.show: what the plugin finds now, in place of what it found before. */
export interface FindingsShow {
  document: Document;
  findings: Finding[];
}
