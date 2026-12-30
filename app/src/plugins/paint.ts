// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Draws a plugin's layer (marks.ts): over a canvas, at any zoom, and on the sheet that lies on the board in the 3D view.
// Its paths are made once, in mm around its first point; a pan or a zoom only places them.

import type { At, Ink, LayerContent, LayerScale, LayerShape } from "../../../plugins/api/src/layers";

/** On the boards' and the sheets' canvases, dark and light. */
const TONES = { note: "#7f92ad", good: "#26b56a", warning: "#ffa41b", error: "#ff3b30" };
/** The colors of values, lowest first: lighter all the way up, and told apart without red or green. */
export const RAMP = ["#5a10a8", "#9a1f9f", "#cc4778", "#ee7b51", "#fdb42f", "#f3f027"];
const STEPS = 64;
const LINE_PX = 1.5;
const NM = 1e6;

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const RAMP_RGB = Array.from({ length: STEPS + 1 }, (_, i) => {
  const at = (i / STEPS) * (RAMP.length - 1);
  const k = Math.min(RAMP.length - 2, Math.floor(at));
  const [a, b] = [rgb(RAMP[k]), rgb(RAMP[k + 1])];
  return a.map((v, j) => Math.round(v + (b[j] - v) * (at - k)));
});
/** The color of @a value on @a scale. */
export const onRamp = (value: number, { from, to }: LayerScale) => RAMP_RGB[Math.round(Math.min(1, Math.max(0, to === from ? 0.5 : (value - from) / (to - from))) * STEPS)];

const accent = () => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
function colorOf(ink: Ink, scale: LayerScale | undefined) {
  if (ink.value !== undefined && scale) return `rgb(${onRamp(ink.value, scale).join(" ")})`;
  if (ink.color) return ink.color;
  return ink.tone && ink.tone !== "accent" ? TONES[ink.tone] : accent();
}

/** Where a layer's mm are on what is drawn on: as DOMMatrix has it. */
export type Placing = [a: number, b: number, c: number, d: number, e: number, f: number];

/** The placing for mm around @a origin; @a where: a point of the design (nm) on what is drawn on. */
export function placing(where: (x: number, y: number) => { x: number; y: number } | null, [ox, oy]: At): Placing | null {
  const o = where(ox, oy);
  const x = where(ox + NM, oy);
  const y = where(ox, oy + NM);
  return o && x && y && [x.x - o.x, x.y - o.y, y.x - o.x, y.y - o.y, o.x, o.y];
}

interface Lines {
  color: string;
  /** mm; 0: thin. */
  width: number;
  fill: boolean;
  dashed: boolean;
  path: Path2D;
}
interface Field {
  picture: HTMLCanvasElement;
  box: [x: number, y: number, w: number, h: number];
}
interface Label {
  text: string;
  color: string;
  at: At;
}

export class LayerArt {
  /** What its paths are around, nm. */
  readonly origin: At;
  private readonly parts: (Lines | Field | Label)[] = [];

  constructor({ shapes, scale }: LayerContent) {
    const [first] = shapes;
    this.origin = !first ? [0, 0] : "path" in first ? (first.path[0] ?? [0, 0]) : "circle" in first ? [first.circle[0], first.circle[1]] : "field" in first ? first.field.at : first.at;
    for (const s of shapes) this.add(s, scale);
  }

  private mm([x, y]: At): At {
    return [(x - this.origin[0]) / NM, (y - this.origin[1]) / NM];
  }

  private add(s: LayerShape, scale: LayerScale | undefined) {
    if ("field" in s) return void this.parts.push(this.field(s.field, scale!));
    const color = colorOf(s, scale);
    if ("text" in s) return void this.parts.push({ text: s.text, color, at: this.mm(s.at) });
    const style = { color, width: (s.width ?? 0) / NM, fill: !!s.fill, dashed: !!s.dashed };
    // (Those that look the same are one path, as long as nothing is between them)
    const last = this.parts.at(-1);
    let lines = last && "path" in last && last.color === color && last.width === style.width && last.fill === style.fill && last.dashed === style.dashed ? last : null;
    if (!lines) this.parts.push((lines = { ...style, path: new Path2D() }));
    const { path } = lines;
    if ("circle" in s) {
      const [x, y] = this.mm([s.circle[0], s.circle[1]]);
      const r = s.circle[2] / NM;
      path.moveTo(x + r, y);
      path.arc(x, y, r, 0, 2 * Math.PI);
      return;
    }
    s.path.forEach((p, i) => (i ? path.lineTo(...this.mm(p)) : path.moveTo(...this.mm(p))));
    // (A line of one point is a dot)
    if (s.path.length === 1) path.lineTo(...this.mm(s.path[0]));
    if (s.closed) path.closePath();
  }

  private field(f: { at: At; step: [x: number, y: number]; columns: number; values: (number | null)[] }, scale: LayerScale): Field {
    const rows = f.values.length / f.columns;
    const picture = document.createElement("canvas");
    picture.width = f.columns;
    picture.height = rows;
    const ctx = picture.getContext("2d")!;
    const pixels = ctx.createImageData(f.columns, rows);
    f.values.forEach((v, i) => v !== null && pixels.data.set([...onRamp(v, scale), 255], i * 4));
    ctx.putImageData(pixels, 0, 0);
    const [x, y] = this.mm(f.at);
    const [dx, dy] = [f.step[0] / NM, f.step[1] / NM];
    return { picture, box: [x - dx / 2, y - dy / 2, dx * f.columns, dy * rows] };
  }

  /** @a placing: where its mm are, in the units that @a ctx draws in. @a text: how large a text is there, and whether it is
   *  seen from behind. */
  paint(ctx: CanvasRenderingContext2D, [a, b, c, d, e, f]: Placing, text: { size: number; behind?: boolean } = { size: 12 }) {
    const scale = Math.hypot(a, b);
    /** Where a text is already: another one there would make both unreadable, so it waits for more zoom. */
    const taken: [x: number, y: number, w: number][] = [];
    for (const p of this.parts) {
      ctx.save();
      if ("text" in p) {
        const [x, y] = [a * p.at[0] + c * p.at[1] + e, b * p.at[0] + d * p.at[1] + f];
        ctx.translate(x, y);
        if (text.behind) ctx.scale(-1, 1);
        ctx.font = `600 ${text.size}px system-ui, sans-serif`;
        const w = ctx.measureText(p.text).width + text.size * 1.2;
        if (taken.some(([tx, ty, tw]) => Math.abs(ty - y) < text.size * 1.6 && x < tx + tw && tx < x + w)) {
          ctx.restore();
          continue;
        }
        taken.push([x, y, w]);
        ctx.textBaseline = "middle";
        // (Readable on a light sheet, a dark one, and copper)
        ctx.fillStyle = "#1a2029e0";
        ctx.beginPath();
        ctx.roundRect(text.size / 2, -text.size * 0.75, w - text.size / 2, text.size * 1.5, text.size / 3);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.fillText(p.text, text.size * 0.85, text.size * 0.05);
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(0, 0, text.size / 4, 0, 2 * Math.PI);
        ctx.fill();
        ctx.restore();
        continue;
      }
      ctx.transform(a, b, c, d, e, f);
      if ("picture" in p) {
        const [x, y, w, h] = p.box;
        ctx.globalAlpha = 0.6;
        ctx.imageSmoothingQuality = "high";
        // (Steps that lead left or up turn the picture)
        ctx.translate(x, y);
        ctx.scale(w / p.picture.width, h / p.picture.height);
        ctx.drawImage(p.picture, 0, 0);
      } else if (p.fill) {
        ctx.globalAlpha = 0.55;
        ctx.fillStyle = p.color;
        ctx.fill(p.path);
      } else {
        const width = Math.max(p.width, LINE_PX / scale);
        ctx.globalAlpha = 0.9;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.strokeStyle = p.color;
        ctx.lineWidth = width;
        if (p.dashed) ctx.setLineDash([Math.max(6 / scale, width * 2), Math.max(4 / scale, width * 2)]);
        ctx.stroke(p.path);
      }
      ctx.restore();
    }
  }
}
