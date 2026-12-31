// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A footprint made from sizes: its pads, and the outlines around them that KiCad's library convention asks for
// (https://klc.kicad.org/footprint/): the part on F.Fab with a cut corner at pin 1, a silkscreen outline that keeps off the
// pads, a mark at pin 1, and a courtyard. Written as a .kicad_mod file. Lengths are mm; y goes down, as in KiCad.

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

type Pt = [number, number];

export interface DraftPad {
  number: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** A plated hole's diameter; none: a pad on one side. */
  drill?: number;
  shape: "rect" | "roundrect" | "oval" | "circle" | "custom";
  layers: string[];
  angle?: number;
  /** A custom pad's outline, around its center. */
  outline?: Pt[];
  /** It takes the part's heat to the planes it touches. */
  heat?: boolean;
}

const SILK = 0.12;
const FAB = 0.1;
const COURTYARD = 0.05;
/** From the part's edge to the middle of the silkscreen line: the line touches the fab outline and doesn't cover it. */
const SILK_OFFSET = SILK / 2 + FAB / 2;
/** Silkscreen keeps this far from a pad's copper. */
const SILK_CLEARANCE = 0.2;
/** A corner's silkscreen shorter than this isn't worth printing. */
const SILK_SHORTEST = 0.12;

/** A number as the file has it. */
export const n = (v: number) => String(+v.toFixed(6) || 0);
/** A size as a footprint's name has it. */
export const size = (v: number) => String(+v.toFixed(2));
const quoted = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

export const boxOf = (w: number, h: number): Box => ({ x0: -w / 2, y0: -h / 2, x1: w / 2, y1: h / 2 });
export const grown = (b: Box, by: number): Box => ({ x0: b.x0 - by, y0: b.y0 - by, x1: b.x1 + by, y1: b.y1 + by });
const around = (boxes: Box[]): Box => ({
  x0: Math.min(...boxes.map((b) => b.x0)),
  y0: Math.min(...boxes.map((b) => b.y0)),
  x1: Math.max(...boxes.map((b) => b.x1)),
  y1: Math.max(...boxes.map((b) => b.y1)),
});

/** What a pad covers (a turned one: the box around it). */
export function padBox(p: DraftPad): Box {
  if (p.outline) return around(p.outline.map(([x, y]) => ({ x0: p.x + x, y0: p.y + y, x1: p.x + x, y1: p.y + y })));
  const a = ((p.angle ?? 0) * Math.PI) / 180;
  const [c, s] = [Math.abs(Math.cos(a)), Math.abs(Math.sin(a))];
  const w = p.w * c + p.h * s, h = p.w * s + p.h * c;
  return { x0: p.x - w / 2, y0: p.y - h / 2, x1: p.x + w / 2, y1: p.y + h / 2 };
}

export const SMD = ["F.Cu", "F.Mask", "F.Paste"];
const THROUGH = ["*.Cu", "*.Mask"];

export class Draft {
  readonly pads: DraftPad[] = [];
  /** The lines of the file for what is drawn, given how it writes a point. */
  private readonly drawn: ((at: (p: Pt) => string) => string)[] = [];
  private body: Box = { x0: 0, y0: 0, x1: 0, y1: 0 };
  /** What the silkscreen keeps off besides the pads. */
  private readonly marks: Box[] = [];
  private court: Box | null = null;
  /** Only copper of the board: there's no part to buy or to place. */
  bare = false;

  /** A surface-mount pad, with the rounded corners KiCad's libraries give it. */
  smd(number: string, x: number, y: number, w: number, h: number, more: Partial<DraftPad> = {}) {
    this.pads.push({ number, x, y, w, h, shape: "roundrect", layers: SMD, ...more });
  }

  /** A plated hole; the first pin's pad isn't round, so it can be told from the others. */
  hole(number: string, x: number, y: number, w: number, h: number, drill: number, first = false) {
    this.pads.push({ number, x, y, w, h, drill, shape: first ? "roundrect" : w === h ? "circle" : "oval", layers: THROUGH });
  }

  /**
   * A pad under the part to solder its body to: without paste of its own, which windows in a grid have (@a coverage of its
   * area, so the part doesn't float), and with @a vias to the other side.
   */
  thermal(number: string, w: number, h: number, coverage: number, vias: { columns: number; rows: number; drill: number } | null) {
    this.pads.push({ number, x: 0, y: 0, w, h, shape: "rect", layers: ["F.Cu", "F.Mask"], heat: true });
    const [cols, rows] = [w, h].map((v) => Math.max(1, Math.round(v / 1.5)));
    const k = Math.sqrt(Math.min(1, Math.max(0, coverage / 100)));
    if (k > 0) {
      for (const [x, y] of grid(cols, rows, w / cols, h / rows)) this.smd("", x, y, (w / cols) * k, (h / rows) * k, { layers: ["F.Paste"] });
    }
    if (!vias) return;
    const d = vias.drill + 0.3;
    if (vias.columns * d > w || vias.rows * d > h) throw new Error("The thermal vias don't fit in the exposed pad.");
    for (const [x, y] of grid(vias.columns, vias.rows, w / vias.columns, h / vias.rows)) {
      this.pads.push({ number, x, y, w: d, h: d, drill: vias.drill, shape: "circle", layers: ["*.Cu"], heat: true });
    }
  }

  line(a: Pt, b: Pt, layer: string) {
    this.drawn.push((at) => `(fp_line (start ${at(a)}) (end ${at(b)}) ${stroke(layer)} (layer ${quoted(layer)}))`);
  }

  circle(x: number, y: number, r: number, layer: string) {
    this.drawn.push((at) => `(fp_circle (center ${at([x, y])}) (end ${at([x + r, y])}) ${stroke(layer)} (fill no) (layer ${quoted(layer)}))`);
  }

  arc(a: Pt, mid: Pt, b: Pt, layer: string) {
    this.drawn.push((at) => `(fp_arc (start ${at(a)}) (mid ${at(mid)}) (end ${at(b)}) ${stroke(layer)} (layer ${quoted(layer)}))`);
  }

  private polygon(pts: Pt[], layer: string, filled: boolean) {
    this.drawn.push((at) => `(fp_poly (pts ${pts.map((p) => `(xy ${at(p)})`).join(" ")}) ${stroke(layer)} (fill ${filled ? "yes" : "no"}) (layer ${quoted(layer)}))`);
  }

  /** The part's outline, for assembly; @a cut: its corner at pin 1 is cut off. */
  part(b: Box, cut = true) {
    this.body = b;
    const c = cut ? Math.min(1, (b.x1 - b.x0) / 4, (b.y1 - b.y0) / 4) : 0;
    this.polygon([...(c ? ([[b.x0, b.y0 + c], [b.x0 + c, b.y0]] as Pt[]) : ([[b.x0, b.y0]] as Pt[])), [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]], "F.Fab", false);
  }

  /** A round part's outline. */
  round(r: number) {
    this.body = { x0: -r, y0: -r, x1: r, y1: r };
    this.circle(0, 0, r, "F.Fab");
  }

  /** A round part's silkscreen, with gaps at the pads it would cross. */
  ring(r: number) {
    const cuts: [number, number][] = [];
    for (const p of this.pads) {
      const [far, reach] = [Math.hypot(p.x, p.y), Math.hypot(p.w, p.h) / 2 + SILK_CLEARANCE + SILK / 2];
      if (Math.abs(far - r) >= reach) continue;
      const cos = (r * r + far * far - reach * reach) / (2 * r * far);
      // (A pad that covers all of it)
      if (!(cos > -1)) return;
      const [a, half] = [(Math.atan2(p.y, p.x) + 2 * Math.PI) % (2 * Math.PI), Math.acos(Math.min(1, cos))];
      for (const turn of [-2 * Math.PI, 0, 2 * Math.PI]) cuts.push([a - half + turn, a + half + turn]);
    }
    if (!cuts.length) return this.circle(0, 0, r, "F.SilkS");
    const at = (a: number): Pt => [r * Math.cos(a), r * Math.sin(a)];
    for (const [a, z] of left([0, 2 * Math.PI], cuts)) if ((z - a) * r >= SILK_SHORTEST) this.arc(at(a), at((a + z) / 2), at(z), "F.SilkS");
  }

  /** A dot at pin 1, where an arrow has no way to point. */
  dot(x: number, y: number) {
    const r = 0.15;
    this.drawn.push((at) => `(fp_circle (center ${at([x, y])}) (end ${at([x + r, y])}) ${stroke("F.SilkS")} (fill yes) (layer "F.SilkS"))`);
  }

  /** A word for who makes or places it, ending at a point. */
  note(x: number, y: number, words: string) {
    this.drawn.push((at) => `(fp_text user ${quoted(words)} (at ${at([x, y])} 0) (layer "Dwgs.User") (effects (font (size 0.8 0.8) (thickness 0.12)) (justify right)))`);
  }

  /** A small arrow at a pin: over it pointing down, or beside the part pointing at its row. */
  mark(x: number, y: number, to: "down" | "right") {
    const [long, wide] = [0.33, 0.24];
    this.polygon(to === "down" ? [[x, y], [x - wide, y - long], [x + wide, y - long]] : [[x, y], [x - long, y + wide], [x - long, y - wide]], "F.SilkS", true);
    this.marks.push(to === "down" ? { x0: x - wide, y0: y - long, x1: x + wide, y1: y } : { x0: x - long, y0: y - wide, x1: x, y1: y + wide });
  }

  /** The mark at pin 1 for a part with that pin at the top of its left side. */
  markFirst() {
    const p = padBox(this.pads[0]);
    this.mark(Math.min(this.pads[0].x, this.body.x0 - 0.25), p.y0 - SILK_CLEARANCE - SILK / 2, "down");
  }

  /** The silkscreen's outline along the part's edges, from its corners up to the pads. @a open: a stretch of the top edge left out. */
  silk(open: [number, number] | null = null) {
    const b = grown(this.body, SILK_OFFSET);
    const off = SILK_CLEARANCE + SILK / 2;
    const keep = [...this.pads.filter((p) => p.layers.some((l) => l.endsWith(".Mask"))).map((p) => grown(padBox(p), off)), ...this.marks.map((m) => grown(m, off))];
    const side = (at: number, from: number, to: number, across: boolean, cut: [number, number][] = []) => {
      const cuts = [...keep.filter((k) => (across ? k.y0 < at && k.y1 > at : k.x0 < at && k.x1 > at)).map((k): [number, number] => (across ? [k.x0, k.x1] : [k.y0, k.y1])), ...cut];
      for (const [a, z] of left([from, to], cuts)) {
        // (Not the bits between two pads)
        if ((a > from && z < to && !cut.length) || z - a < SILK_SHORTEST) continue;
        this.line(across ? [a, at] : [at, a], across ? [z, at] : [at, z], "F.SilkS");
      }
    };
    side(b.y0, b.x0, b.x1, true, open ? [open] : []);
    side(b.y1, b.x0, b.x1, true);
    side(b.x0, b.y0, b.y1, false);
    side(b.x1, b.y0, b.y1, false);
  }

  /** The courtyard: @a clearance around the pads and the part, and on the back too for one that takes room there. */
  courtyard(clearance: number, back = false) {
    const b = grown(around([this.body, ...this.pads.map(padBox)]), clearance);
    const [down, up] = [(v: number) => Math.floor(v * 100 + 1e-6) / 100, (v: number) => Math.ceil(v * 100 - 1e-6) / 100];
    this.court = { x0: down(b.x0), y0: down(b.y0), x1: up(b.x1), y1: up(b.y1) };
    const c = this.court;
    for (const layer of back ? ["F.CrtYd", "B.CrtYd"] : ["F.CrtYd"]) {
      this.drawn.push((at) => `(fp_rect (start ${at([c.x0, c.y0])}) (end ${at([c.x1, c.y1])}) ${stroke(layer)} (fill no) (layer ${quoted(layer)}))`);
    }
  }

  /** The first two pads that touch, if any do. */
  touching(): [string, string] | null {
    const pads = this.pads.filter((p) => p.number && p.layers.some((l) => l.endsWith(".Cu")) && !p.outline);
    const cell = Math.max(...pads.map((p) => Math.max(p.w, p.h)), 0.01);
    const cells = new Map<string, DraftPad[]>();
    for (const p of pads) {
      const [i, j] = [Math.floor(p.x / cell), Math.floor(p.y / cell)];
      for (let di = -1; di <= 1; di++)
        for (let dj = -1; dj <= 1; dj++)
          for (const q of cells.get(`${i + di},${j + dj}`) ?? []) if (q.number !== p.number && sameSide(p, q) && touch(p, q)) return [q.number, p.number];
      const key = `${i},${j}`;
      cells.set(key, [...(cells.get(key) ?? []), p]);
    }
    return null;
  }

  /** The .kicad_mod file, with its origin at @a origin. */
  file(name: string, description: string, tags: string, origin: Pt = [0, 0]): string {
    const at = ([x, y]: Pt) => `${n(x - origin[0])} ${n(y - origin[1])}`;
    const { body } = this;
    const court = this.court ?? body;
    const text = (x: number, y: number, layer: string, height = 1) => `(at ${at([x, y])} 0) (layer ${quoted(layer)}) (effects (font (size ${n(height)} ${n(height)}) (thickness ${n(height * 0.15)})))`;
    const middle = (court.x0 + court.x1) / 2;
    const inside = Math.min(1, Math.max(0.25, Math.min((body.x1 - body.x0) / 5, (body.y1 - body.y0) * 0.6)));
    const lines = [
      `(property "Reference" "REF**" ${text(middle, court.y0 - 0.95, "F.SilkS")})`,
      `(property "Value" ${quoted(name)} ${text(middle, court.y1 + 0.95, "F.Fab")})`,
      `(attr ${this.bare ? "exclude_from_pos_files exclude_from_bom" : this.pads.some((p) => p.drill && !p.heat) ? "through_hole" : "smd"})`,
      ...this.drawn.map((line) => line(at)),
      `(fp_text user "\${REFERENCE}" ${text((body.x0 + body.x1) / 2, (body.y0 + body.y1) / 2, "F.Fab", inside)})`,
      ...this.pads.map((p) => padText(p, at)),
    ];
    return `(footprint ${quoted(name)} (version 20241229) (generator "sharedcopper") (layer "F.Cu")\n  (descr ${quoted(description)})\n  (tags ${quoted(tags)})\n  ${lines.join("\n  ")}\n)\n`;
  }
}

const stroke = (layer: string) => `(stroke (width ${layer === "F.SilkS" ? SILK : layer.endsWith(".CrtYd") ? COURTYARD : FAB}) (type solid))`;

function padText(p: DraftPad, at: (p: Pt) => string) {
  const parts = [
    `(at ${at([p.x, p.y])}${p.angle ? ` ${n(p.angle)}` : ""})`,
    `(size ${n(p.w)} ${n(p.h)})`,
    p.drill && `(drill ${n(p.drill)})`,
    p.heat && "(property pad_prop_heatsink)",
    `(layers ${p.layers.map(quoted).join(" ")})`,
    p.drill && "(remove_unused_layers no)",
    p.shape === "roundrect" && `(roundrect_rratio ${n(Math.min(0.25, 0.25 / Math.min(p.w, p.h)))})`,
    p.heat && "(zone_connect 2)",
    // (its outline is around its own middle)
    p.outline && `(options (clearance outline) (anchor circle)) (primitives (gr_poly (pts ${p.outline.map(([x, y]) => `(xy ${n(x)} ${n(y)})`).join(" ")}) (width 0) (fill yes)))`,
  ];
  return `(pad ${quoted(p.number)} ${p.drill ? "thru_hole" : "smd"} ${p.shape} ${parts.filter(Boolean).join(" ")})`;
}

/** The middles of a grid around the origin. */
export function grid(columns: number, rows: number, dx: number, dy: number): Pt[] {
  return Array.from({ length: columns * rows }, (_, i) => [((i % columns) - (columns - 1) / 2) * dx, (Math.floor(i / columns) - (rows - 1) / 2) * dy]);
}

/** What is left of a stretch without @a cuts. */
function left([from, to]: [number, number], cuts: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  let at = from;
  for (const [a, z] of [...cuts].sort((p, q) => p[0] - q[0])) {
    if (z <= at || a >= to) continue;
    if (a > at) out.push([at, a]);
    at = Math.max(at, z);
  }
  if (at < to) out.push([at, to]);
  return out;
}

const sameSide = (a: DraftPad, b: DraftPad) => !!a.drill || !!b.drill || a.layers.some((l) => l.endsWith(".Cu") && b.layers.includes(l));

function touch(a: DraftPad, b: DraftPad) {
  const E = 1e-6;
  if (a.shape === "circle" && b.shape === "circle") return Math.hypot(a.x - b.x, a.y - b.y) < (a.w + b.w) / 2 + E;
  // (Turned pads: the axes of both, as for any two rectangles)
  const axes = [a, b].flatMap((p) => {
    const t = (-(p.angle ?? 0) * Math.PI) / 180;
    return [[Math.cos(t), Math.sin(t)], [-Math.sin(t), Math.cos(t)]];
  });
  const reach = (p: DraftPad, [ux, uy]: number[]) => {
    const t = (-(p.angle ?? 0) * Math.PI) / 180;
    return (p.w / 2) * Math.abs(ux * Math.cos(t) + uy * Math.sin(t)) + (p.h / 2) * Math.abs(-ux * Math.sin(t) + uy * Math.cos(t));
  };
  return axes.every((u) => Math.abs((a.x - b.x) * u[0] + (a.y - b.y) * u[1]) < reach(a, u) + reach(b, u) + E);
}
