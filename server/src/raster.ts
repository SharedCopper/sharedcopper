// SPDX-License-Identifier: AGPL-3.0-or-later
//
// SVG to PNG with resvg (its wasm build, loaded on first use): KiCad's SVG plots as pictures, for agents (mcp.ts
// render_board) and the project thumbnails (thumbnails.ts).

import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { initWasm, Resvg } from "@resvg/resvg-wasm";

/** KiCad's default board background (a board SVG's own background is transparent). */
export const BOARD_BACKGROUND = "#001023";

let ready: Promise<void> | null = null;

/** @a svg as a PNG @a width pixels wide (its height from the SVG's aspect), on @a background (a CSS colour; none:
 *  transparent). */
export async function svgToPng(svg: string, width: number, background?: string): Promise<Uint8Array> {
  await (ready ??= readFile(createRequire(import.meta.url).resolve("@resvg/resvg-wasm/index_bg.wasm")).then((wasm) => initWasm(wasm)));
  return new Resvg(svg, { fitTo: { mode: "width", value: width }, ...(background ? { background } : {}) }).render().asPng();
}
