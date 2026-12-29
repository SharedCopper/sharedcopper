// SPDX-License-Identifier: AGPL-3.0-or-later
// Export 3D's choices (pcbnew's File > Export > STEP / GLB / … dialog), and the kicad-cli options they are.

export type Format3D = "step" | "glb" | "stl" | "3dpdf" | "ply" | "u3d" | "brep" | "xao";

/** What is on the board besides its body and its parts. */
export interface Layers3D {
  tracks: boolean;
  pads: boolean;
  zones: boolean;
  inner: boolean;
  silkscreen: boolean;
  soldermask: boolean;
}

export interface Export3DOptions {
  format: Format3D;
  /** STEP: compressed (.stpz). */
  compressed: boolean;
  /** The layers in a file of exact shapes (STEP, BREP, XAO: for mechanical CAD), and in a mesh (the others). */
  solid: Layers3D;
  mesh: Layers3D;
  body: boolean;
  parts: "all" | "selected" | "some" | "none";
  /** "some": reference designators, with * and ?. */
  filter: string;
  dnp: boolean;
  unspecified: boolean;
  origin: "center" | "drill" | "grid" | "custom";
  /** "custom": on the drawing sheet, nm. */
  x: number;
  y: number;
  /** Only this copper: net names, with * and ? ("": all of it). */
  nets: string;
  fuse: boolean;
  fillVias: boolean;
  cutVias: boolean;
  padThickness: boolean;
  /** STEP: without parametric curves, which makes smaller files. */
  optimize: boolean;
  /** How far apart the ends of two outline segments may be. */
  outline: "tight" | "standard" | "loose";
  /** A mesh's facets. */
  detail: "fine" | "standard" | "coarse";
}

export const DEFAULTS_3D: Readonly<Export3DOptions> = {
  format: "step",
  compressed: false,
  solid: { tracks: false, pads: false, zones: false, inner: false, silkscreen: false, soldermask: false },
  mesh: { tracks: true, pads: true, zones: true, inner: false, silkscreen: true, soldermask: true },
  body: true,
  parts: "all",
  filter: "",
  dnp: true,
  unspecified: true,
  origin: "center",
  x: 0,
  y: 0,
  nets: "",
  fuse: false,
  fillVias: false,
  cutVias: false,
  padThickness: true,
  optimize: true,
  outline: "standard",
  detail: "standard",
};

/** A file of facets, rather than of exact shapes. */
export const isMesh = (f: Command3D["command"]) => !["step", "stpz", "brep", "xao"].includes(f);

/** The layers of the format chosen. */
export const layersOf = (o: Export3DOptions) => (isMesh(o.format) ? o.mesh : o.solid);

/** Nothing would be in the file. */
export function isEmpty(o: Export3DOptions) {
  const { inner, ...faces } = layersOf(o);
  return !o.body && o.parts === "none" && !Object.values(faces).some(Boolean);
}

/** What the export's worker is asked for: kicad-cli's `pcb export` command and options (core-harness/src/pcb_exports.h). */
export interface Command3D {
  command: Format3D | "stpz";
  options: Record<string, string | number | boolean>;
  /** The origin is the board's center, which the core knows. */
  center: boolean;
  /** Only these footprints' models (KIIDs). */
  only: string[] | null;
}

const OUTLINE = { tight: "0.001mm", standard: "0.01mm", loose: "0.1mm" };
/** The largest distance (mm) and angle between a mesh and the curve it stands for; "standard" is KiCad's. */
const DETAIL = { fine: [0.03, 12], standard: [0.14, 30], coarse: [0.5, 60] } as const;

export function command3d(o: Export3DOptions, selected: string[]): Command3D {
  const options: Command3D["options"] = {
    // A VRML model is read as the STEP file beside it, where there is one
    "subst-models": true,
    "min-distance": OUTLINE[o.outline],
  };
  const flag = (name: string, on: boolean) => {
    if (on) options[name] = true;
  };
  const l = layersOf(o);
  flag("no-board-body", !o.body);
  flag("no-components", o.parts === "none");
  if (o.parts === "some") options["component-filter"] = o.filter.trim();
  flag("no-dnp", !o.dnp);
  flag("no-unspecified", !o.unspecified);
  flag("include-tracks", l.tracks);
  flag("include-pads", l.pads);
  flag("include-zones", l.zones);
  flag("include-inner-copper", l.inner);
  flag("include-silkscreen", l.silkscreen);
  flag("include-soldermask", l.soldermask);
  if (o.nets.trim()) options["net-filter"] = o.nets.trim();
  flag("fuse-shapes", o.fuse);
  flag("fill-all-vias", o.fillVias);
  flag("cut-vias-in-body", o.cutVias);
  flag("no-extra-pad-thickness", !o.padThickness);
  if (o.format === "step") flag("no-optimize-step", !o.optimize);
  if (isMesh(o.format)) [options["mesh-deflection"], options["mesh-angle"]] = DETAIL[o.detail];
  flag("drill-origin", o.origin === "drill");
  flag("grid-origin", o.origin === "grid");
  if (o.origin === "custom") options["user-origin"] = originText(o.x, o.y);
  return {
    command: o.format === "step" && o.compressed ? "stpz" : o.format,
    options,
    center: o.origin === "center",
    only: o.parts === "selected" ? selected : null,
  };
}

/** A point (nm) as --user-origin takes it. */
export const originText = (x: number, y: number) => `${(x / 1e6).toFixed(6)}x${(y / 1e6).toFixed(6)}mm`;
