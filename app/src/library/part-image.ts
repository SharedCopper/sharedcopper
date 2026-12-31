// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A symbol's or footprint's SVG as a PNG (Export Image, editor.ts).

/** How many pixels its longer side has: sharp across a printed page. */
const LONGER_SIDE = 1600;

/** @a svg as a PNG on white, so it's readable wherever it's pasted. */
export async function svgToPng(svg: string): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = LONGER_SIDE / Math.max(image.naturalWidth, image.naturalHeight, 1);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error("The browser couldn't make the PNG."))), "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}
