// SPDX-License-Identifier: AGPL-3.0-or-later
// Renders the brand sources (app/brand/) into the files every page links (app/public/, served at the root):
//
//   icon.svg              the tab icon (mark.svg as is)
//   favicon.ico           16, 32 and 48 px of mark.svg, for what asks /favicon.ico or can't use the SVG
//   apple-touch-icon.png  180 px of mark-full.svg (iOS rounds the corners itself; no transparency)
//   icon-192.png, icon-512.png   mark.svg, the web manifest's icons
//   icon-maskable-512.png        mark-full.svg: the mark sits inside the maskable safe zone (a circle of 40%)
//   og.png                1200×630 of og.svg, the card a shared link shows (og:image)
//
// The outputs are committed: run this after changing a source and commit both. og.svg's text uses system fonts
// (Segoe UI first): render it on Windows, or the card's type changes.
//
//   bun scripts/brand.ts
import { Resvg } from "@resvg/resvg-js";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const app = join(import.meta.dir, "..");
const src = (name: string) => readFileSync(join(app, "brand", name), "utf8");
const out = (name: string) => join(app, "public", name);

function png(svg: string, width: number): Buffer {
  return new Resvg(svg, { fitTo: { mode: "width", value: width }, font: { loadSystemFonts: true } }).render().asPng();
}

/** An .ico of PNG images (Windows Vista and later, and every browser, read PNG entries). */
function ico(images: { size: number; data: Buffer }[]): Buffer {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, e);
    header.writeUInt8(size >= 256 ? 0 : size, e + 1);
    header.writeUInt8(0, e + 2);
    header.writeUInt8(0, e + 3);
    header.writeUInt16LE(1, e + 4);
    header.writeUInt16LE(32, e + 6);
    header.writeUInt32LE(data.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map(i => i.data)]);
}

const mark = src("mark.svg");
const full = src("mark-full.svg");
copyFileSync(join(app, "brand", "mark.svg"), out("icon.svg"));
writeFileSync(out("favicon.ico"), ico([16, 32, 48].map(size => ({ size, data: png(mark, size) }))));
writeFileSync(out("apple-touch-icon.png"), png(full, 180));
writeFileSync(out("icon-192.png"), png(mark, 192));
writeFileSync(out("icon-512.png"), png(mark, 512));
writeFileSync(out("icon-maskable-512.png"), png(full, 512));
writeFileSync(out("og.png"), png(src("og.svg"), 1200));
console.log(`wrote ${out("")}`);
