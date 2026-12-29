// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The tool pointers' drawings (plans/tool-pointers.md). Two families, each with one fixed hotspot, so the point the
// user aims with never shifts when the pointer changes:
//   - the arrow (selecting): the toolbar's Select icon, filled, with a small badge for what a click does
//   - the crosshair (the tools): fine open-centred arms, with the tool's own toolbar icon beside it
// One colour with a halo of the opposite one, so it reads over copper, silkscreen and wires alike; the light canvas
// gets the dark pointer and the dark canvas the light one. Drawn at build time (../../pointer-plugin.ts).

import type { CanvasTheme } from "../protocol";

/** Each pointer's size, CSS pixels: browsers may refuse larger ones, or drop them near the window's edge. */
export const POINTER_SIZE = 32;

/** Pixel densities drawn; the browser takes the one for its screen (image-set). */
export const POINTER_SCALES = [1, 1.5, 2, 3] as const;

const ARROW = { x: 4, y: 3 };
const CROSS = { x: 11, y: 11 };

/** A stroke or filled shape: `d` in the pointer's pixels, `w` its line width (0: filled only), `fill` it too. */
interface Mark {
  d: string;
  w: number;
  fill?: "solid" | "halo";
  /** The line's ends: round, unless on whole pixels. */
  cap?: "butt" | "square";
}

// The Select icon (M3.5 2.5 12.5 8l-4 1.2L6.8 13z), 1.6 times its size, its tip at the hotspot
const ARROW_MARK: Mark = { d: "M4.5 3.5 18.9 12.3 12.5 14.2 9.8 20.3Z", w: 1, fill: "solid" };
// Arms on whole pixels: sharp at 1x. Two pixels stay open on each side of the point itself.
const CROSS_MARK: Mark = { d: "M3 11.5H9M14 11.5H20M11.5 3V9M11.5 14V20", w: 1, cap: "butt" };

const dot = (x: number, y: number, r: number): string => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;

const ARROW_BADGES = {
  select: [],
  add: [{ d: "M18 21.5H25M21.5 18V25", w: 1.7 }],
  remove: [{ d: "M18 21.5H25", w: 1.7 }],
  toggle: [{ d: "M18 19.5H25M21.5 16V23M18 26.5H25", w: 1.6 }],
  move: [{ d: "M16.5 22.5H28.5M22.5 16.5V28.5M18.4 20.6 16.5 22.5 18.4 24.4M26.6 20.6 28.5 22.5 26.6 24.4M20.6 18.4 22.5 16.5 24.4 18.4M20.6 26.6 22.5 28.5 24.4 26.6", w: 1.3 }],
} satisfies Record<string, Mark[]>;

// The tools' toolbar icons, redrawn for 12 pixels (from 17 to 29)
const TOOL_GLYPHS = {
  cross: [],
  route: [
    { d: dot(18.9, 27.1, 1.6), w: 1.3, fill: "halo" },
    { d: dot(27.1, 18.9, 1.6), w: 1.3, fill: "halo" },
    { d: "M20.2 25.8 22.6 23.4H24L25.9 21.5V20.2", w: 1.4 },
  ],
  zone: [{ d: "M18.2 19 26.6 18 28.2 26.6 19.4 27.8Z", w: 1.4, fill: "halo" }],
  draw: [{ d: "M17.8 28.2 18.7 24.7 25.4 18 28 20.6 21.3 27.3ZM23.7 19.7 26.3 22.3", w: 1.3, fill: "halo" }],
  text: [{ d: "M18 20.2V18.4H28V20.2M23 18.4V28M21 28H25", w: 1.5 }],
  measure: [{ d: "M17.3 20.6H28.7V26.4H17.3ZM20.1 20.6V23M23 20.6V24M25.9 20.6V23", w: 1.2, fill: "halo" }],
  wire: [
    { d: "M19.4 27H23.2V19.4H28.6", w: 1.5 },
    { d: dot(18.9, 27, 1.7), w: 0.4, fill: "solid" },
  ],
  bus: [{ d: "M17.8 27H23.2V19.4H28.6", w: 3 }],
} satisfies Record<string, Mark[]>;

export type ArrowPointer = keyof typeof ARROW_BADGES;
export type CrossPointer = keyof typeof TOOL_GLYPHS;
export type PointerName = ArrowPointer | CrossPointer;

export const ARROW_POINTERS = Object.keys(ARROW_BADGES) as ArrowPointer[];
export const CROSS_POINTERS = Object.keys(TOOL_GLYPHS) as CrossPointer[];
export const POINTERS: PointerName[] = [...ARROW_POINTERS, ...CROSS_POINTERS];

const isArrow = (name: PointerName): name is ArrowPointer => name in ARROW_BADGES;

/** The pixel of @a name that points (CSS pixels from its top left). */
export const hotspot = (name: PointerName) => (isArrow(name) ? ARROW : CROSS);

/** The system's pointer nearest to @a name, for where the drawn one can't be shown. */
export const systemPointer = (name: PointerName) => (name === "move" ? "move" : isArrow(name) ? "default" : "crosshair");

const COLORS: Record<CanvasTheme, { core: string; halo: string }> = {
  dark: { core: "#ffffff", halo: "#0b0f14" },
  light: { core: "#12161c", halo: "#ffffff" },
};

/** @a name for a canvas of @a theme, as an SVG document. */
export function pointerSvg(name: PointerName, theme: CanvasTheme): string {
  const { core, halo } = COLORS[theme];
  const marks: Mark[] = isArrow(name) ? [ARROW_MARK, ...ARROW_BADGES[name]] : [CROSS_MARK, ...TOOL_GLYPHS[name]];
  const path = (m: Mark, stroke: string, width: number, fill: string) =>
    `<path d="${m.d}" fill="${fill}" stroke="${stroke}" stroke-width="${width}" stroke-linejoin="round" stroke-linecap="${m.cap ?? "round"}"/>`;
  // Every halo first: one mark's never cuts into the next one
  const halos = marks.map((m) => path({ ...m, cap: m.cap && "square" }, halo, m.w + 2, m.fill ? halo : "none"));
  const cores = marks.map((m) => path(m, core, m.w, m.fill === "solid" ? core : "none"));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${POINTER_SIZE}" height="${POINTER_SIZE}" viewBox="0 0 ${POINTER_SIZE} ${POINTER_SIZE}">${halos.join("")}${cores.join("")}</svg>`;
}
