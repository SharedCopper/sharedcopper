// SPDX-License-Identifier: AGPL-3.0-or-later

export type Line = [number, number, number, number];

/** The numbers of the pads on the wizard's picture, each in the box around its pad: along it, and as large as fits. */
export function padNumbers(canvas: HTMLCanvasElement, pads: { number: string; box: Line }[]) {
  const ctx = canvas.getContext("2d")!;
  const px = devicePixelRatio;
  ctx.save();
  ctx.fillStyle = "#fff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const { number, box: [x0, y0, x1, y1] } of pads) {
    const [w, h] = [x1 - x0, y1 - y0];
    const up = h > w * 1.2;
    const [long, across] = up ? [h, w] : [w, h];
    const font = Math.min(14 * px, across * 0.75, long / (number.length * 0.62 + 0.3));
    // (Smaller can't be read)
    if (font < 6 * px) continue;
    ctx.save();
    ctx.translate((x0 + x1) / 2, (y0 + y1) / 2);
    if (up) ctx.rotate(-Math.PI / 2);
    ctx.font = `600 ${font}px ${getComputedStyle(canvas).fontFamily}`;
    ctx.fillText(number, 0, font * 0.06);
    ctx.restore();
  }
  ctx.restore();
}

/** A size on the wizard's picture: its line from end to end (in the canvas's pixels), and what it is beside it. */
export function dimension(canvas: HTMLCanvasElement, [x0, y0, x1, y1]: Line, text: string) {
  const ctx = canvas.getContext("2d")!;
  const css = getComputedStyle(canvas);
  const color = (name: string) => css.getPropertyValue(name).trim();
  const px = devicePixelRatio;
  const length = Math.hypot(x1 - x0, y1 - y0) || 1;
  const [ux, uy] = [(x1 - x0) / length, (y1 - y0) / length];
  const tick = 6 * px;
  ctx.save();
  ctx.lineCap = "round";
  // (An edge of the panel's color keeps it readable over copper)
  for (const [stroke, width] of [[color("--panel"), 5], [color("--accent"), 2]] as const) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width * px;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    for (const [x, y] of [[x0, y0], [x1, y1]]) {
      ctx.moveTo(x - uy * tick, y + ux * tick);
      ctx.lineTo(x + uy * tick, y - ux * tick);
    }
    ctx.stroke();
  }
  // Beside the line's middle, and inside the picture
  ctx.font = `600 ${12 * px}px ${css.fontFamily}`;
  const [wide, tall] = [ctx.measureText(text).width + 12 * px, 20 * px];
  const flat = Math.abs(ux) > Math.abs(uy);
  const inside = (v: number, room: number, of: number) => Math.min(of - room - 4 * px, Math.max(4 * px, v));
  const left = inside((x0 + x1) / 2 + (flat ? -wide / 2 : 10 * px), wide, canvas.width);
  const top = inside((y0 + y1) / 2 + (flat ? -tall - 8 * px : -tall / 2), tall, canvas.height);
  ctx.fillStyle = color("--panel");
  ctx.beginPath();
  ctx.roundRect(left, top, wide, tall, 5 * px);
  ctx.fill();
  ctx.fillStyle = color("--text");
  ctx.textBaseline = "middle";
  ctx.fillText(text, left + 6 * px, top + tall / 2 + px);
  ctx.restore();
}
