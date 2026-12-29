// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's layer presets (its Appearance panel's): which layers show, which objects, and whether the board is seen from
// the back. The built-in ones come from the core (core-harness/src/saved_views.h). A project's own are in its project
// file (collab/saved-views.ts).

import type { LayerInfo } from "./protocol";

export interface LayerPreset {
  name: string;
  /** Canonical layer names; of layers the board may not have. */
  layers: string[];
  /** Seen from the back. */
  flip: boolean;
  active?: string;
  /** By KiCad's names ("tracks"); one that is left out shows as it does by default. None: they stay as they are. */
  objects?: Record<string, boolean>;
}

/** The names the All, Front, and Back buttons apply. */
export const QUICK_PRESETS = { all: "All Layers", front: "Front Layers", back: "Back Layers" } as const;

const isObject = (l: LayerInfo) => l.kind === "object";

/** The shown objects, as a preset has them. */
export function shownObjects(layers: LayerInfo[]): Record<string, boolean> {
  return Object.fromEntries(layers.flatMap((l) => (isObject(l) && l.object ? [[l.object, l.visible]] : [])));
}

/** Whether @a l is to show with @a preset (as it is now, if the preset doesn't say). */
export function shownWith(l: LayerInfo, preset: LayerPreset): boolean {
  if (!isObject(l)) return preset.layers.includes(l.canonical ?? l.name);
  if (!preset.objects || !l.object) return l.visible;
  return preset.objects[l.object] ?? l.shownByDefault ?? true;
}

/** Whether the view is what @a preset makes of it. */
export function isShowing(layers: LayerInfo[], flipped: boolean, preset: LayerPreset): boolean {
  return preset.flip === flipped && layers.every((l) => shownWith(l, preset) === l.visible);
}

/** The view now, as a preset. */
export function presetOf(name: string, layers: LayerInfo[], flipped: boolean): LayerPreset {
  const shown = layers.filter((l) => !isObject(l) && l.visible);
  return { name, layers: shown.map((l) => l.canonical ?? l.name), flip: flipped, objects: shownObjects(layers) };
}

/** The copper layer to work on with @a preset, if not @a current: the preset's own (or the one on its side), or, when the
 *  current one is hidden, the first that shows. */
export function activeCopper(layers: LayerInfo[], preset: LayerPreset, current: string | undefined): string | undefined {
  const copper = layers.filter((l) => l.kind === "copper").map((l) => l.canonical ?? l.name);
  const own = preset.active && (copper.includes(preset.active) ? preset.active : preset.active.startsWith("B.") ? "B.Cu" : "F.Cu");
  const next = own ?? (current && preset.layers.includes(current) ? current : copper.find((c) => preset.layers.includes(c)));
  return next === current ? undefined : next;
}

/** Whether there is anything on this board that @a preset is for (Inner Copper Layers on a two-layer board has nothing). */
export function appliesTo(layers: LayerInfo[], preset: LayerPreset): boolean {
  return preset.name !== "Inner Copper Layers" || layers.some((l) => l.kind === "copper" && /^In/.test(l.canonical ?? ""));
}
