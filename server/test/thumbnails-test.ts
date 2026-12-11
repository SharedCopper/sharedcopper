// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Project thumbnails (server/src/thumbnails.ts, plans/project-thumbnails.md), the parts that need no core: which
// symbol is the project's main part, the 4:3 framing of KiCad's SVG plots, rasterizing one, what an uploaded image
// is, and a thumbnail being drawn or failing. The drawings themselves: scripts/thumbnails-test.sh.
//
//   node --test server/test/thumbnails-test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { THUMBNAIL_HEIGHT, THUMBNAIL_WIDTH } from "../../app/src/thumbnail-kinds.ts";
import type { ItemRow } from "../src/model.ts";
import { svgToPng } from "../src/raster.ts";
import { frameBox, framedSvg, imageTypeOf, mainPart, partFrame, Thumbnails, viewBoxOf } from "../src/thumbnails.ts";

const sym = (ref: string, pins: number, bbox: [number, number, number, number], more: Partial<ItemRow> = {}): ItemRow => ({
  kiid: ref,
  class: "SCH_SYMBOL",
  parent: "root.kicad_sch",
  ref,
  pins,
  bbox,
  ...more,
});

test("mainPart: most pins on the root sheet; power symbols and other sheets left out; ties by size, then reference", () => {
  const big = sym("U2", 48, [0, 0, 20e6, 30e6]);
  assert.equal(mainPart([sym("R1", 2, [0, 0, 1e6, 3e6]), big, sym("U1", 8, [0, 0, 10e6, 10e6])], "root.kicad_sch"), big);
  // On another sheet, or a power symbol: not the root sheet's part
  assert.equal(mainPart([sym("U9", 100, [0, 0, 1e6, 1e6], { parent: "power.kicad_sch" }), sym("#PWR01", 200, [0, 0, 1e6, 1e6], { power: true }), sym("R1", 2, [0, 0, 1e6, 3e6])], "root.kicad_sch")?.ref, "R1");
  // The same pins: the bigger box, then the first reference (U2 before U10)
  assert.equal(mainPart([sym("U3", 8, [0, 0, 5e6, 5e6]), sym("U4", 8, [0, 0, 9e6, 9e6])], "root.kicad_sch")?.ref, "U4");
  assert.equal(mainPart([sym("U10", 8, [0, 0, 5e6, 5e6]), sym("U2", 8, [0, 0, 5e6, 5e6])], "root.kicad_sch")?.ref, "U2");
  // None with pins (a sheet of graphics and power flags only)
  assert.equal(mainPart([sym("#FLG01", 1, [0, 0, 1e6, 1e6], { power: true }), { kiid: "x", class: "SCH_SYMBOL", parent: "root.kicad_sch", ref: "LOGO1", pins: 0, bbox: [0, 0, 1e6, 1e6] }], "root.kicad_sch"), null);
});

test("frameBox: grown by the margin, then to 4:3 around the same centre", () => {
  const aspect = THUMBNAIL_WIDTH / THUMBNAIL_HEIGHT;
  for (const box of [
    { x: 10, y: 20, w: 100, h: 10 },
    { x: -5, y: 0, w: 10, h: 100 },
  ]) {
    const f = frameBox(box, 5);
    assert.ok(Math.abs(f.w / f.h - aspect) < 1e-9);
    assert.ok(f.w >= box.w + 10 - 1e-9 && f.h >= box.h + 10 - 1e-9);
    assert.ok(Math.abs(f.x + f.w / 2 - (box.x + box.w / 2)) < 1e-9 && Math.abs(f.y + f.h / 2 - (box.y + box.h / 2)) < 1e-9);
  }
  // A part's box (nm): a quarter of its size around it, at least 8 mm
  const p = partFrame(sym("U1", 8, [100e6, 50e6, 10e6, 20e6]));
  assert.ok(p.h >= 20 + 16 - 1e-9 && p.x < 100 && p.y < 50);
});

const SVG = `<?xml version="1.0" standalone="no"?>
<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="297.0022mm" height="210.0072mm" viewBox="0.0000 0.0000 297.0022 210.0072">
<title>SVG Image created as x.svg date 2026/12/11 10:00:00</title>
<rect x="100" y="50" width="40" height="30" fill="#ff0000"/>
</svg>`;

test("viewBoxOf and framedSvg: KiCad's plot shows just the frame, at the thumbnail's size", async () => {
  assert.deepEqual(viewBoxOf(SVG), { x: 0, y: 0, w: 297.0022, h: 210.0072 });
  assert.equal(viewBoxOf("<svg width='10'></svg>"), null);
  const framed = framedSvg(SVG, frameBox({ x: 100, y: 50, w: 40, h: 30 }, 0));
  const root = /<svg\b[^>]*>/.exec(framed)![0];
  assert.match(root, new RegExp(`width="${THUMBNAIL_WIDTH}" height="${THUMBNAIL_HEIGHT}" viewBox="100 50 40 30"`));
  assert.doesNotMatch(root, /mm"/);
  assert.ok(framed.includes('<rect x="100"'));
  // Rasterized: 480×360, the rectangle filling it
  const png = await svgToPng(framed, THUMBNAIL_WIDTH, "#ffffff");
  const view = new DataView(png.buffer, png.byteOffset);
  assert.equal(view.getUint32(16), THUMBNAIL_WIDTH);
  assert.equal(view.getUint32(20), THUMBNAIL_HEIGHT);
});

test("imageTypeOf: PNG, JPEG and WebP by their bytes; anything else isn't one", () => {
  assert.equal(imageTypeOf(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), "image/png");
  assert.equal(imageTypeOf(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(imageTypeOf(new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50])), "image/webp");
  assert.equal(imageTypeOf(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>")), null);
  assert.equal(imageTypeOf(new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x41, 0x56, 0x49, 0x20])), null);
});

test("image: \"drawing\" while it takes a while, \"failed\" when it can't be drawn, not tried again until the project changes", async () => {
  let snapshots = 0;
  let finish: (() => void) | null = null;
  const lines: string[] = [];
  const thumbs = new Thumbnails({
    db: { thumbnailChoice: () => null, thumbnail: () => undefined, thumbnails: () => [] } as never,
    blobs: {} as never,
    projects: { has: () => true, meta: () => ({ name: "P", board: null }), list: () => [] } as never,
    source: {
      snapshot: async () => {
        snapshots++;
        await new Promise<void>((r) => (finish = r));
        throw new Error("no such commit");
      },
    } as never,
    jobs: {} as never,
    renderer: null,
    requestWaitMs: 200,
    log: (line) => lines.push(line),
  });
  try {
    assert.equal(await thumbs.image("p"), "drawing");
    // (Asked again while it's drawn: the same drawing)
    assert.equal(await thumbs.image("p"), "drawing");
    assert.equal(snapshots, 1);
    finish!();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(await thumbs.image("p"), "failed");
    assert.equal(snapshots, 1, "a failed drawing isn't tried again at each request");
    // A change to the project: tried again
    thumbs.changed("sch:p");
    const again = thumbs.image("p");
    await new Promise((r) => setTimeout(r, 20));
    finish!();
    assert.equal(await again, "failed");
    assert.equal(snapshots, 2);
  } finally {
    thumbs.close();
  }
});
