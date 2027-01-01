// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The tool pointers' drawings (plans/tool-pointers.md). Two families, each with one fixed hotspot, so the point the
// user aims with never shifts when the pointer changes:
//   - the arrow (selecting): the toolbar's Select icon, filled, with a small badge for what a click does
//   - the crosshair (the tools): fine open-centred arms, with the tool's own toolbar icon beside it
// One colour with a halo of the opposite one, so it reads over copper, silkscreen and wires alike; the light canvas
// gets the dark pointer and the dark canvas the light one. Drawn at build time (../../pointer-plugin.ts).

import { ICONS, type IconName } from "../icons";
import type { CanvasTheme } from "../protocol";

/** Each pointer's size, CSS pixels: browsers may refuse larger ones, or drop them near the window's edge. */
export const POINTER_SIZE = 32;

/** Pixel densities drawn; the browser takes the one for its screen (image-set). */
export const POINTER_SCALES = [1, 1.5, 2, 3] as const;

const ARROW = { x: 4, y: 3 };
const CROSS = { x: 11, y: 11 };

/** A stroke: `d` in the pointer's pixels, `w` its line width. */
interface Mark {
  d: string;
  w: number;
}

// Arms on whole pixels: sharp at 1x. Two pixels stay open on each side of the point itself.
const CROSS_MARK: Mark = { d: "M3 11.5H9M14 11.5H20M11.5 3V9M11.5 14V20", w: 1 };

const ARROW_BADGES = {
  select: [],
  add: [{ d: "M18 21.5H25M21.5 18V25", w: 1.7 }],
  remove: [{ d: "M18 21.5H25", w: 1.7 }],
  toggle: [{ d: "M18 19.5H25M21.5 16V23M18 26.5H25", w: 1.6 }],
  move: "position",
} satisfies Record<string, Mark[] | IconName>;

/** Each tool's icon, the one on its button. */
const TOOL_ICONS = {
  cross: null,
  route: "route",
  zone: "zone",
  draw: "draw",
  text: "text",
  measure: "measure",
  wire: "wire",
  bus: "bus",
  eraser: "eraser",
} satisfies Record<string, IconName | null>;

export type ArrowPointer = keyof typeof ARROW_BADGES;
export type CrossPointer = keyof typeof TOOL_ICONS;
export type PointerName = ArrowPointer | CrossPointer;

export const ARROW_POINTERS = Object.keys(ARROW_BADGES) as ArrowPointer[];
export const CROSS_POINTERS = Object.keys(TOOL_ICONS) as CrossPointer[];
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

/** What is drawn, twice: under everything in the halo's color and wider, then as it is. */
type Layer = (color: string, halo: boolean) => string;

const mark =
  (m: Mark, cap: "round" | "butt" = "round"): Layer =>
  (color, halo) =>
    `<path d="${m.d}" fill="none" stroke="${color}" stroke-width="${m.w + (halo ? 2 : 0)}" stroke-linejoin="round" stroke-linecap="${halo && cap === "butt" ? "square" : cap}"/>`;

/** An icon at @a scale of the toolbar's size, its corner at @a x, @a y. In the halo's color what it encloses is filled too. */
const glyph =
  (name: IconName, scale: number, x: number, y: number): Layer =>
  (color, halo) => {
    const around = 2 / scale;
    const wider = (shape: string) => {
      const closed = !/^<path/.test(shape) || / d="[^"]*z/i.test(shape);
      return shape.replace(/ (fill|fill-opacity|stroke)="[^"]*"/g, "").replace(/ stroke-width="([^"]*)"/, (_, w) => ` stroke-width="${+w + around}"`).replace("/>", closed ? ' fill="currentColor"/>' : "/>");
    };
    const shapes = halo ? ICONS[name].replace(/<[a-z]+ [^>]*\/>/g, wider) : ICONS[name];
    return `<g transform="translate(${x} ${y}) scale(${scale})" color="${color}" fill="none" stroke="currentColor" stroke-width="${halo ? 1.5 + around : 1.5}" stroke-linecap="round" stroke-linejoin="round">${shapes}</g>`;
  };

/** The Select icon, filled, 1.6 times its size, its tip at the hotspot. */
const arrow: Layer = (color, halo) =>
  `<g transform="translate(-1.1 -0.5) scale(1.6)" color="${color}" fill="currentColor" stroke="currentColor" stroke-width="${(halo ? 3 : 1) / 1.6}" stroke-linejoin="round">${ICONS.select}</g>`;

/** @a name for a canvas of @a theme, as an SVG document. */
export function pointerSvg(name: PointerName, theme: CanvasTheme): string {
  const { core, halo } = COLORS[theme];
  const layers: Layer[] = isArrow(name) ? [arrow] : [mark(CROSS_MARK, "butt")];
  const badge: Mark[] | IconName | null = isArrow(name) ? ARROW_BADGES[name] : TOOL_ICONS[name];
  // (Clear of the arms and the arrow: what is drawn next is often right there)
  if (typeof badge === "string") layers.push(isArrow(name) ? glyph(badge, 0.7, 17.4, 17.4) : glyph(badge, 0.85, 17, 17));
  else for (const m of badge ?? []) layers.push(mark(m));
  // Every halo first: one part's never cuts into the next one
  const drawn = [...layers.map((l) => l(halo, true)), ...layers.map((l) => l(core, false))];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${POINTER_SIZE}" height="${POINTER_SIZE}" viewBox="0 0 ${POINTER_SIZE} ${POINTER_SIZE}">${drawn.join("")}</svg>`;
}
