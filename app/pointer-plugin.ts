// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The tool pointers' images as a module (virtual:tool-pointers), drawn at build time from src/pointers/art.ts: PNGs at
// each density, since browsers don't agree on how sharp an SVG pointer is on a high-density screen.

import { Resvg } from "@resvg/resvg-js";
import type { Plugin } from "vite";
import { POINTERS, POINTER_SCALES, POINTER_SIZE, pointerSvg, type PointerName } from "./src/pointers/art";

const ID = "virtual:tool-pointers";
const THEMES = ["dark", "light"] as const;

/** @a name's image for a canvas of @a theme at @a scale. */
export const renderPointer = (name: PointerName, theme: (typeof THEMES)[number], scale: number) =>
  new Resvg(pointerSvg(name, theme), { fitTo: { mode: "width", value: POINTER_SIZE * scale }, font: { loadSystemFonts: false } }).render();

export function pointerPlugin(): Plugin {
  return {
    name: "tool-pointers",
    resolveId: (id) => (id === ID ? `\0${ID}` : null),
    load(id) {
      if (id !== `\0${ID}`) return null;
      const urls = (name: PointerName, theme: (typeof THEMES)[number]) =>
        POINTER_SCALES.map((s) => `data:image/png;base64,${renderPointer(name, theme, s).asPng().toString("base64")}`);
      const images = Object.fromEntries(THEMES.map((t) => [t, Object.fromEntries(POINTERS.map((n) => [n, urls(n, t)]))]));
      return `export default ${JSON.stringify(images)};`;
    },
  };
}
