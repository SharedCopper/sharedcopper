// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What Board Setup's board-file pages (board-setup.ts; core-harness/src/board_file_setup.h) know about layers:
// KiCad's order of the stackup and of the copper layers, the stackup's colour choices, and
// PANEL_SETUP_BOARD_STACKUP::setDefaultLayerWidths() (Adjust Unlocked Dielectric Layers).

/** A dielectric sublayer, as the core's "board-stackup" piece keeps it (mm, Hz). */
export interface Sublayer {
  thickness: number;
  locked: boolean;
  material: string;
  epsilon_r: number;
  loss_tangent: number;
  spec_frequency: number;
  model: "constant" | "djordjevic_sarkar";
  color: string;
}

export interface StackupItem {
  type: "silkscreen" | "solderpaste" | "soldermask" | "copper" | "dielectric";
  kind?: "core" | "prepreg";
  sublayers?: Sublayer[];
  thickness?: number;
  material?: string;
  color?: string;
  epsilon_r?: number;
  loss_tangent?: number;
}

export type StackupLayers = Record<string, StackupItem>;

/** Copper layer names front to back: F.Cu, In1.Cu, ..., B.Cu. */
export function copperOrder(names: string[]) {
  const n = (s: string) => (s === "F.Cu" ? 0 : s === "B.Cu" ? 1000 : Number(/^In(\d+)\.Cu$/.exec(s)?.[1] ?? 999));
  return [...names].sort((a, b) => n(a) - n(b));
}

/** The stackup's layers top to bottom, as the file lists them. */
export function stackupOrder(layers: StackupLayers) {
  const copper = copperOrder(Object.keys(layers).filter((k) => layers[k].type === "copper"));
  const middle = copper.flatMap((c, i) => (i < copper.length - 1 ? [c, `dielectric ${i + 1}`] : [c]));
  return ["F.SilkS", "F.Paste", "F.Mask", ...middle, "B.Mask", "B.Paste", "B.SilkS"].filter((k) => layers[k]);
}

/** Every layer's thickness (paste and silk screen have none), mm. */
export function boardThickness(layers: StackupLayers) {
  let t = 0;
  for (const item of Object.values(layers)) {
    if (item.sublayers) for (const s of item.sublayers) t += s.thickness;
    else t += item.thickness ?? 0;
  }
  return +t.toFixed(6);
}

/**
 * PANEL_SETUP_BOARD_STACKUP::setDefaultLayerWidths(): the unlocked dielectrics share what the copper, masks,
 * extra sublayers and locked dielectrics leave of @a target: prepregs 0.1 mm, cores the rest (both less when
 * there is no room), alternating from the top (core only for two layers). A message when the target is under
 * what is fixed, or when every dielectric is locked.
 */
export function adjustDielectrics(layers: StackupLayers, target: number): { layers?: StackupLayers; problem?: string } {
  const next = JSON.parse(JSON.stringify(layers)) as StackupLayers;
  const order = stackupOrder(next);
  const dielectrics = order.filter((k) => next[k].type === "dielectric");
  let fixed = 0;
  let unlocked = 0;
  for (const k of order) {
    const item = next[k];
    if (item.sublayers) {
      item.sublayers.forEach((s, i) => {
        if (i > 0 || s.locked) fixed += s.thickness;
        else unlocked++;
      });
    } else fixed += item.thickness ?? 0;
  }
  if (!unlocked) return { problem: "All dielectric layers are locked." };
  if (target < fixed) return { problem: `Target board thickness is too small (minimum ${+fixed.toFixed(6)} mm).` };
  const copper = order.filter((k) => next[k].type === "copper").length;
  const cores = copper === 2 ? 1 : copper / 2 - 1;
  const prepregs = copper - 1 - cores;
  let prepreg = 0.1;
  let core = (target - fixed - prepreg * prepregs) / cores;
  if (core < prepreg) prepreg = core = Math.max(0, (target - fixed) / dielectrics.length);
  let isCore = copper === 2;
  for (const k of dielectrics) {
    const main = next[k].sublayers![0];
    if (!main.locked) {
      next[k].kind = isCore ? "core" : "prepreg";
      main.thickness = +(isCore ? core : prepreg).toFixed(6);
    }
    isCore = !isCore;
  }
  return { layers: next };
}
