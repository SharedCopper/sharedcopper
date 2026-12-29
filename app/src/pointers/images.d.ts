// SPDX-License-Identifier: AGPL-3.0-or-later
declare module "virtual:tool-pointers" {
  /** Each pointer's images as data: URLs, one per density of POINTER_SCALES (../../pointer-plugin.ts). */
  const images: Record<import("../protocol").CanvasTheme, Record<import("./art").PointerName, string[]>>;
  export default images;
}
