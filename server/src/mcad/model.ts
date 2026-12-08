// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The neutral ECAD-MCAD model (plans/mcad-sync.md): what the core's board side (core-harness/src/mcad.h)
// exports and applies. Every exchange format (IDX, ...) converts to and from these types; nothing above
// the format seam (format.ts) knows which format a peer speaks.
//
// Coordinates are KiCad's: nanometres, Y down, angles in degrees counter-clockwise as KiCad shows them.

/** A vertex: [x, y], or [x, y, mx, my] ending an arc from the previous vertex through (mx, my). */
export type Vertex = [number, number] | [number, number, number, number];

/** A closed contour. The last vertex joins the first (with an arc if the first vertex has a mid).
 *  One vertex with a mid is a full circle: [[x, y, mx, my]], mid opposite the start. */
export type Path = Vertex[];

export interface Region {
  outer: Path;
  holes: Path[];
}

export interface StackupLayer {
  name: string;
  type: "copper" | "dielectric" | "mask" | "paste" | "silk" | "other";
  /** KiCad's canonical layer name ("F.Cu"), for layers that are board layers. */
  layer?: string;
  thickness: number;
  material?: string;
}

export interface Model3d {
  file: string;
  /** mm */
  offset: [number, number, number];
  /** degrees */
  rot: [number, number, number];
  scale: [number, number, number];
  show: boolean;
}

export interface Component {
  kiid: string;
  ref: string;
  value: string;
  fpid: string;
  x: number;
  y: number;
  rot: number;
  side: "top" | "bottom";
  locked: boolean;
  dnp: boolean;
  /** The courtyard on its side, else KiCad's bounding hull. */
  outline: Region[];
  models: Model3d[];
  fp: string;
}

export interface Hole {
  kiid: string;
  /** A pad's footprint. */
  owner?: string;
  kind: "pad" | "via";
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  plated: boolean;
  net?: string | null;
}

interface CopperBase {
  kiid: string;
  /** KiCad's class: ZONE, PCB_SHAPE, PCB_TRACK, PCB_ARC, PCB_VIA, PAD. */
  class: string;
  layer: string;
  net?: string | null;
  /** Zones and filled copper polygons: what an MCAD tool may change. */
  editable: boolean;
  fp?: string;
}

export interface ZoneCopper extends CopperBase {
  class: "ZONE";
  outline: Region;
  fill: Region[];
  layers: string[];
  name: string;
}

export interface ShapeCopper extends CopperBase {
  class: "PCB_SHAPE";
  kind: string;
  region: Region[];
}

export interface TrackCopper extends CopperBase {
  class: "PCB_TRACK" | "PCB_ARC";
  width: number;
  start: [number, number];
  end: [number, number];
  mid?: [number, number];
}

export interface ViaCopper extends CopperBase {
  class: "PCB_VIA";
  x: number;
  y: number;
  d: number;
  drill: number;
  layers: [string, string];
}

export interface PadCopper extends CopperBase {
  class: "PAD";
  owner: string;
  name: string;
  region: Region[];
}

export type Copper = ZoneCopper | ShapeCopper | TrackCopper | ViaCopper | PadCopper;

export interface Keepout {
  kiid: string;
  name: string;
  layers: string[];
  outline: Region;
  noTracks: boolean;
  noVias: boolean;
  noPads: boolean;
  noCopper: boolean;
  noFootprints: boolean;
  fp: string;
}

/** McadExport's result. */
export interface McadModel {
  board: {
    thickness: number;
    outline: Region[];
    valid: boolean;
    error?: string;
    edgeItems: string[];
  };
  stackup: StackupLayer[];
  components: Component[];
  holes: Hole[];
  copper: Copper[];
  keepouts: Keepout[];
}

export interface McadExportOptions {
  copper?: "all" | "editable" | "none";
  maxError?: number;
}

/** One change an MCAD tool proposes (McadApply's input). `id` is the proposer's, echoed back. */
export type McadChange =
  | { id: string; op: "place"; kiid: string; x?: number; y?: number; rot?: number; side?: "top" | "bottom" }
  | { id: string; op: "outline"; outline: Region[] }
  | { id: string; op: "copper"; kiid?: string; kind?: "region" | "zone"; layer?: string; net?: string | null; outline: Region }
  | {
      id: string;
      op: "keepout";
      kiid?: string;
      name?: string;
      layers: string[];
      outline: Region;
      noTracks?: boolean;
      noVias?: boolean;
      noPads?: boolean;
      noCopper?: boolean;
      noFootprints?: boolean;
    }
  | { id: string; op: "remove"; kiid: string };

export interface McadChangeResult {
  id: string;
  ok: boolean;
  error?: string;
  /** The items the change made or edited (a new item's KIID is how the proposer learns it). */
  kiids?: string[];
}
