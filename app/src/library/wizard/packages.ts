// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The packages the footprint wizard can make (dialog.ts), each a list of sizes and what they make: a draft (draft.ts), its
// name as KiCad's libraries would have it, and where on it each size is. They cover what KiCad 10's Python wizards made;
// KiCad 11's (api/proto/common/types/wizards.proto) are plugins with the same two halves, a list of parameters and a
// generator. Lengths are mm.

import { boxOf, Draft, grid, n, padBox, size, type DraftPad } from "./draft";

export type Values = Record<string, number | boolean | string>;

export interface Param {
  key: string;
  label: string;
  group: "Package" | "Pads" | "Exposed pad";
  kind: "length" | "count" | "angle" | "percent" | "switch" | "choice";
  value: number | boolean | string;
  /** The least and the most it may be. (A length is more than 0 without one.) */
  min?: number;
  max?: number;
  /** What an arrow key adds to a count (1). */
  step?: number;
  choices?: [string, string][];
  /** Only with these values. */
  when?: (v: Values) => boolean;
}

/** Where on the footprint a size is, from end to end. */
export type Dims = Record<string, [number, number, number, number]>;

export interface Made {
  name: string;
  text: string;
  pads: number;
  dims: Dims;
  /** The numbered pads on the front, for their numbers in the picture: the box around each. */
  numbered: { number: string; box: Dims[string] }[];
}

export interface Package {
  id: string;
  name: string;
  /** What comes in it. */
  hint: string;
  params: Param[];
  make(v: Values): Made;
}

const length = (group: Param["group"], key: string, label: string, value: number, more: Partial<Param> = {}): Param => ({ key, label, group, kind: "length", value, ...more });
const count = (group: Param["group"], key: string, label: string, value: number, min: number, max: number, more: Partial<Param> = {}): Param => ({ key, label, group, kind: "count", value, min, max, ...more });
const toggle = (group: Param["group"], key: string, label: string, value: boolean, more: Partial<Param> = {}): Param => ({ key, label, group, kind: "switch", value, ...more });

const num = (v: Values, key: string) => v[key] as number;
/** KiCad's courtyard clearances: a part, a connector, and a ball grid. */
const COURT = { part: 0.25, connector: 0.5, balls: 1 };
const MOST_PADS = 3000;

function finish(d: Draft, name: string, description: string, tags: string, dims: Dims, origin: [number, number] = [0, 0]): Made {
  if (d.pads.length > MOST_PADS) throw new Error(`That's ${d.pads.length} pads. A footprint can have ${MOST_PADS} here.`);
  const touching = d.touching();
  if (touching) throw new Error(`Pads ${touching[0]} and ${touching[1]} touch. Make the pads smaller, or put them further apart.`);
  const [ox, oy] = origin;
  return {
    name,
    text: d.file(name, `${description}, made with SharedCopper's footprint wizard`, tags, origin),
    // (as KiCad counts them: a mounting pad isn't a pin)
    pads: new Set(d.pads.map((p) => p.number).filter((x) => x && x !== "MP")).size,
    dims: Object.fromEntries(Object.entries(dims).map(([k, [x0, y0, x1, y1]]) => [k, [x0 - ox, y0 - oy, x1 - ox, y1 - oy]])),
    // (not the vias in the exposed pad, which have its number)
    numbered: d.pads
      .filter((p) => p.number && !(p.heat && p.drill) && p.layers.some((l) => l === "F.Cu" || l === "*.Cu"))
      .map((p) => ({ number: p.number, box: padBox(p) }))
      .map(({ number, box }) => ({ number, box: [box.x0 - ox, box.y0 - oy, box.x1 - ox, box.y1 - oy] })),
  };
}

// ---- The pad under a part

const exposed = (on: boolean, w: number, h: number): Param[] => {
  const when = (v: Values) => !!v.ep;
  const vias = (v: Values) => !!v.ep && !!v.vias;
  return [
    toggle("Exposed pad", "ep", "Exposed pad", on),
    length("Exposed pad", "epWidth", "Width", w, { when }),
    length("Exposed pad", "epHeight", "Length", h, { when }),
    { key: "paste", label: "Solder paste coverage", group: "Exposed pad", kind: "percent", value: 65, min: 0, max: 100, when },
    toggle("Exposed pad", "vias", "Thermal vias", false, { when }),
    count("Exposed pad", "viaColumns", "Via columns", 3, 1, 20, { when: vias }),
    count("Exposed pad", "viaRows", "Via rows", 3, 1, 20, { when: vias }),
    length("Exposed pad", "viaDrill", "Via hole diameter", 0.2, { when: vias }),
  ];
};

function exposedPad(d: Draft, v: Values, number: string): Dims {
  if (!v.ep) return {};
  const [w, h] = [num(v, "epWidth"), num(v, "epHeight")];
  d.thermal(number, w, h, num(v, "paste"), v.vias ? { columns: num(v, "viaColumns"), rows: num(v, "viaRows"), drill: num(v, "viaDrill") } : null);
  return { epWidth: [-w / 2, 0, w / 2, 0], epHeight: [0, -h / 2, 0, h / 2] };
}

const epName = (v: Values) => (v.ep ? { pins: "-1EP", end: `_EP${size(num(v, "epWidth"))}x${size(num(v, "epHeight"))}mm${v.vias ? "_ThermalVias" : ""}` } : { pins: "", end: "" });

// ---- Leads on two sides or on four

/** The sizes of two neighbors on the left side. */
const leftDims = (a: DraftPad, b: DraftPad | undefined): Dims => ({
  padLength: [a.x - a.w / 2, a.y, a.x + a.w / 2, a.y],
  padWidth: [a.x, a.y - a.h / 2, a.x, a.y + a.h / 2],
  ...(b ? { pitch: [a.x, a.y, a.x, b.y] as Dims[string] } : {}),
});

const dual: Package = {
  id: "dual",
  name: "SOIC, SOP, and TSSOP",
  hint: "Leads on two sides",
  params: [
    count("Package", "pins", "Pins", 8, 2, 200, { step: 2 }),
    length("Package", "bodyWidth", "Body width", 3.9),
    length("Package", "bodyLength", "Body length", 4.9),
    length("Pads", "pitch", "Pitch", 1.27),
    length("Pads", "padLength", "Pad length", 1.95),
    length("Pads", "padWidth", "Pad width", 0.6),
    length("Pads", "span", "Row spacing", 4.95),
    ...exposed(false, 2.4, 3.1),
  ],
  make(v) {
    const [pins, pitch, w, h, span, bw, bl] = ["pins", "pitch", "padLength", "padWidth", "span", "bodyWidth", "bodyLength"].map((k) => num(v, k));
    if (pins % 2) throw new Error('Enter an even number for "Pins".');
    const d = new Draft();
    const side = pins / 2;
    for (let i = 0; i < pins; i++) {
      const at = i < side ? i : pins - 1 - i;
      d.smd(String(i + 1), i < side ? -span / 2 : span / 2, (at - (side - 1) / 2) * pitch, w, h);
    }
    const first = leftDims(d.pads[0], side > 1 ? d.pads[1] : undefined);
    const ep = exposedPad(d, v, String(pins + 1));
    d.part(boxOf(bw, bl));
    d.markFirst();
    d.silk();
    d.courtyard(COURT.part);
    const e = epName(v);
    const y = d.pads[0].y;
    return finish(d, `SO-${pins}${e.pins}_${size(bw)}x${size(bl)}mm_P${size(pitch)}mm${e.end}`, `SO, ${pins} pins, ${size(bw)}x${size(bl)}mm body, ${size(pitch)}mm pitch`, "SO SOIC SOP", {
      ...first,
      ...ep,
      span: [-span / 2, y, span / 2, y],
      bodyWidth: [-bw / 2, bl / 2, bw / 2, bl / 2],
      bodyLength: [bw / 2, -bl / 2, bw / 2, bl / 2],
    });
  },
};

/** Pads on four sides, counted counterclockwise from the top of the left one. */
function quad(v: Values, family: string, description: string, tags: string): Made {
  const [across, down, pitch, l, w, spanX, spanY, bw, bh] = ["pinsX", "pinsY", "pitch", "padLength", "padWidth", "spanX", "spanY", "bodyWidth", "bodyHeight"].map((k) => num(v, k));
  if (across + down === 0) throw new Error("There are no pins.");
  const d = new Draft();
  let pin = 1;
  const at = (i: number, of: number) => (i - (of - 1) / 2) * pitch;
  for (let i = 0; i < down; i++) d.smd(String(pin++), -spanX / 2, at(i, down), l, w);
  for (let i = 0; i < across; i++) d.smd(String(pin++), at(i, across), spanY / 2, w, l);
  for (let i = 0; i < down; i++) d.smd(String(pin++), spanX / 2, -at(i, down), l, w);
  for (let i = 0; i < across; i++) d.smd(String(pin++), -at(i, across), -spanY / 2, w, l);
  const pins = pin - 1;
  const first = down ? leftDims(d.pads[0], down > 1 ? d.pads[1] : undefined) : {};
  const ep = exposedPad(d, v, String(pin));
  d.part(boxOf(bw, bh));
  if (down) d.markFirst();
  d.silk();
  d.courtyard(COURT.part);
  const e = epName(v);
  const y = down ? d.pads[0].y : 0;
  const x = across ? at(across - 1, across) : 0;
  return finish(d, `${across && down ? family : family.replace("Q", "D")}-${pins}${e.pins}_${size(bw)}x${size(bh)}mm_P${size(pitch)}mm${e.end}`, `${description}, ${pins} pins, ${size(bw)}x${size(bh)}mm body, ${size(pitch)}mm pitch`, tags, {
    ...first,
    ...ep,
    spanX: [-spanX / 2, y, spanX / 2, y],
    spanY: [x, -spanY / 2, x, spanY / 2],
    bodyWidth: [-bw / 2, bh / 2, bw / 2, bh / 2],
    bodyHeight: [bw / 2, -bh / 2, bw / 2, bh / 2],
  });
}

const quadParams = (pins: number, least: number, body: number, pitch: number, padLength: number, padWidth: number, span: number, ep: Param[]): Param[] => [
  count("Package", "pinsY", "Pins per side, left and right", pins, least, 100),
  count("Package", "pinsX", "Pins per side, top and bottom", pins, least, 100),
  length("Package", "bodyWidth", "Body width", body),
  length("Package", "bodyHeight", "Body length", body),
  length("Pads", "pitch", "Pitch", pitch),
  length("Pads", "padLength", "Pad length", padLength),
  length("Pads", "padWidth", "Pad width", padWidth),
  length("Pads", "spanX", "Spacing, left to right", span, { when: (v) => !!v.pinsY }),
  length("Pads", "spanY", "Spacing, top to bottom", span, { when: (v) => !!v.pinsX }),
  ...ep,
];

const qfp: Package = {
  id: "qfp",
  name: "QFP",
  hint: "Leads on four sides",
  params: quadParams(16, 1, 10, 0.5, 1.475, 0.3, 11.35, exposed(false, 5, 5)),
  make: (v) => quad(v, "QFP", "Quad flat package", "QFP LQFP TQFP"),
};

const qfn: Package = {
  id: "qfn",
  name: "QFN and DFN",
  hint: "Flat, without leads. No pins at the top and bottom makes a DFN",
  params: quadParams(8, 0, 5, 0.5, 0.875, 0.25, 4.875, exposed(true, 3.1, 3.1)),
  make: (v) => quad(v, "QFN", "Flat package without leads", "QFN DFN NoLead"),
};

// ---- Two pads

const chip: Package = {
  id: "chip",
  name: "Chip",
  hint: "Two pads: resistors, capacitors, and diodes",
  params: [
    length("Package", "bodyLength", "Body length", 2),
    length("Package", "bodyWidth", "Body width", 1.25),
    toggle("Package", "polar", "Mark pad 1", false),
    length("Pads", "padLength", "Pad length", 1.025),
    length("Pads", "padWidth", "Pad width", 1.4),
    length("Pads", "span", "Pad spacing", 1.825),
  ],
  make(v) {
    const [bl, bw, l, w, span] = ["bodyLength", "bodyWidth", "padLength", "padWidth", "span"].map((k) => num(v, k));
    const d = new Draft();
    d.smd("1", -span / 2, 0, l, w);
    d.smd("2", span / 2, 0, l, w);
    d.part(boxOf(bl, bw), !!v.polar);
    if (v.polar) {
      // As KiCad's diodes: a bracket around pad 1
      const x = Math.min(-bl / 2, -span / 2 - l / 2 - 0.2) - 0.11;
      const y = Math.max(bw / 2, w / 2 + 0.15) + 0.11;
      d.line([bl / 2, -y], [x, -y], "F.SilkS");
      d.line([x, -y], [x, y], "F.SilkS");
      d.line([x, y], [bl / 2, y], "F.SilkS");
    } else {
      // Between the pads, where there's room for a line
      const half = span / 2 - l / 2 - 0.26;
      const y = bw / 2 + 0.11;
      if (half > 0.1) for (const at of [-y, y]) d.line([-half, at], [half, at], "F.SilkS");
    }
    d.courtyard(COURT.part);
    return finish(d, `Chip_${size(bl)}x${size(bw)}mm`, `Chip with two pads, ${size(bl)}x${size(bw)}mm body`, "chip SMD", {
      ...leftDims(d.pads[0], undefined),
      span: [-span / 2, 0, span / 2, 0],
      bodyLength: [-bl / 2, bw / 2, bl / 2, bw / 2],
      bodyWidth: [bl / 2, -bw / 2, bl / 2, bw / 2],
    });
  },
};

// ---- Ball grids

/** JEDEC's row letters: no I, O, Q, S, X, or Z. */
const LETTERS = "ABCDEFGHJKLMNPRTUVWY";
export const rowName = (i: number): string => (i < LETTERS.length ? "" : rowName(Math.floor(i / LETTERS.length) - 1)) + LETTERS[i % LETTERS.length];

const bga: Package = {
  id: "bga",
  name: "BGA",
  hint: "A grid of balls, rows named A, B, C",
  params: [
    count("Package", "columns", "Columns", 10, 1, 60),
    count("Package", "rows", "Rows", 10, 1, 60),
    length("Package", "bodyWidth", "Body width", 9),
    length("Package", "bodyHeight", "Body length", 9),
    length("Pads", "pitchX", "Pitch, across", 0.8),
    length("Pads", "pitchY", "Pitch, down", 0.8),
    length("Pads", "pad", "Pad diameter", 0.4),
    count("Pads", "emptyX", "Empty columns in the middle", 0, 0, 58),
    count("Pads", "emptyY", "Empty rows in the middle", 0, 0, 58),
    toggle("Pads", "stagger", "Every other position only", false),
  ],
  make(v) {
    const [cols, rows, bw, bh, px, py, pad, ex, ey] = ["columns", "rows", "bodyWidth", "bodyHeight", "pitchX", "pitchY", "pad", "emptyX", "emptyY"].map((k) => num(v, k));
    const d = new Draft();
    const places = grid(cols, rows, px, py);
    // Both: a hole in the middle. One: whole columns or rows
    for (const [of, empty, what] of [[cols, ex, "columns"], [rows, ey, "rows"]] as const) {
      if (empty && empty < of && (of - empty) % 2) throw new Error(`With ${of} ${what}, enter an ${of % 2 ? "odd" : "even"} number of empty ${what}, so they're in the middle.`);
    }
    const middle = (i: number, of: number, empty: number) => Math.abs(i - (of - 1) / 2) < empty / 2;
    const empty = (c: number, r: number) => (ex || ey) > 0 && (!ex || middle(c, cols, ex)) && (!ey || middle(r, rows, ey));
    places.forEach(([x, y], i) => {
      const [c, r] = [i % cols, Math.floor(i / cols)];
      if ((v.stagger && (c + r) % 2) || empty(c, r)) return;
      d.smd(rowName(r) + (c + 1), x, y, pad, pad, { shape: "circle" });
    });
    if (!d.pads.length) throw new Error("No pads are left.");
    d.part(boxOf(bw, bh));
    d.mark(-bw / 2 - 0.35, places[0][1], "right");
    d.silk();
    d.courtyard(COURT.balls);
    const [x0, y0] = places[0];
    return finish(d, `BGA-${d.pads.length}_${size(bw)}x${size(bh)}mm_Layout${cols}x${rows}_P${px === py ? size(px) : `${size(px)}x${size(py)}`}mm`, `Ball grid array, ${d.pads.length} balls, ${cols}x${rows} grid, ${size(px)}mm pitch`, "BGA", {
      pad: [x0 - pad / 2, y0, x0 + pad / 2, y0],
      ...(cols > 1 ? { pitchX: [x0, y0, x0 + px, y0] as Dims[string] } : {}),
      ...(rows > 1 ? { pitchY: [x0, y0, x0, y0 + py] as Dims[string] } : {}),
      bodyWidth: [-bw / 2, bh / 2, bw / 2, bh / 2],
      bodyHeight: [bw / 2, -bh / 2, bw / 2, bh / 2],
    });
  },
};

// ---- Through holes

const needRing = (hole: number, ...pads: number[]) => {
  if (Math.min(...pads) <= hole) throw new Error("The hole has to be smaller than the pad.");
};

const dip: Package = {
  id: "dip",
  name: "DIP",
  hint: "Two rows of through holes",
  params: [
    count("Package", "pins", "Pins", 8, 2, 100, { step: 2 }),
    length("Package", "bodyWidth", "Body width", 6.35),
    length("Package", "bodyLength", "Body length", 9.27),
    length("Pads", "pitch", "Pitch", 2.54),
    length("Pads", "span", "Row spacing", 7.62),
    length("Pads", "padLength", "Pad length", 1.6),
    length("Pads", "padWidth", "Pad width", 1.6),
    length("Pads", "hole", "Hole diameter", 0.8),
  ],
  make(v) {
    const [pins, bw, bl, pitch, span, l, w, hole] = ["pins", "bodyWidth", "bodyLength", "pitch", "span", "padLength", "padWidth", "hole"].map((k) => num(v, k));
    if (pins % 2) throw new Error('Enter an even number for "Pins".');
    needRing(hole, l, w);
    const d = new Draft();
    const side = pins / 2;
    for (let i = 0; i < pins; i++) {
      const at = i < side ? i : pins - 1 - i;
      d.hole(String(i + 1), i < side ? -span / 2 : span / 2, (at - (side - 1) / 2) * pitch, l, w, hole, i === 0);
    }
    d.part(boxOf(bw, bl));
    const notch = Math.min(1, bw / 6);
    const top = -bl / 2 - 0.11;
    d.silk([-notch, notch]);
    d.arc([notch, top], [0, top + notch], [-notch, top], "F.SilkS");
    d.courtyard(COURT.part);
    const a = d.pads[0];
    return finish(d, `DIP-${pins}_W${size(span)}mm`, `DIP, ${pins} pins, ${size(span)}mm row spacing, ${size(pitch)}mm pitch`, "DIP THT DIL", {
      ...leftDims(a, side > 1 ? d.pads[1] : undefined),
      hole: [a.x - hole / 2, a.y, a.x + hole / 2, a.y],
      span: [-span / 2, a.y, span / 2, a.y],
      bodyWidth: [-bw / 2, bl / 2, bw / 2, bl / 2],
      bodyLength: [bw / 2, -bl / 2, bw / 2, bl / 2],
    }, [a.x, a.y]);
  },
};

const rows: Package = {
  id: "rows",
  name: "Pin header",
  hint: "Rows of through holes: headers, terminals, and pin arrays",
  params: [
    count("Package", "pins", "Pins in a row", 10, 1, 100),
    count("Package", "rows", "Rows", 1, 1, 20),
    length("Package", "margin", "Body edge to pin", 1.27),
    { key: "order", label: "Numbering", group: "Pads", kind: "choice", value: "across", choices: [["across", "Across"], ["along", "Along"], ["around", "Around"]], when: (v) => num(v, "rows") > 1 },
    length("Pads", "pitch", "Pitch", 2.54),
    length("Pads", "rowPitch", "Row spacing", 2.54, { when: (v) => num(v, "rows") > 1 }),
    length("Pads", "pad", "Pad diameter", 1.7),
    length("Pads", "hole", "Hole diameter", 1),
    toggle("Pads", "stagger", "Shift every other row by half a pitch", false, { when: (v) => num(v, "rows") > 1 }),
  ],
  make(v) {
    const [pins, rowCount, margin, pitch, rowPitch, pad, hole] = ["pins", "rows", "margin", "pitch", "rowPitch", "pad", "hole"].map((k) => num(v, k));
    needRing(hole, pad);
    if (v.order === "around" && rowCount > 2) throw new Error("Numbering that goes around needs two rows.");
    const d = new Draft();
    const number = (row: number, pin: number) =>
      v.order === "along" ? row * pins + pin + 1 : v.order === "around" ? (row ? 2 * pins - pin : pin + 1) : pin * rowCount + row + 1;
    const shift = (row: number) => (v.stagger && row % 2 ? pitch / 2 : 0);
    const all = Array.from({ length: pins * rowCount }, (_, i): [number, number] => [Math.floor(i / pins), i % pins]).sort((a, b) => number(...a) - number(...b));
    for (const [row, pin] of all) d.hole(String(number(row, pin)), row * rowPitch, pin * pitch + shift(row), pad, pad, hole, row + pin === 0);
    const reach = (pins - 1) * pitch + (v.stagger && rowCount > 1 ? pitch / 2 : 0);
    d.part({ x0: -margin, y0: -margin, x1: (rowCount - 1) * rowPitch + margin, y1: reach + margin });
    d.mark(-margin - 0.35, 0, "right");
    d.silk();
    d.courtyard(COURT.connector);
    return finish(d, `PinHeader_${rowCount}x${String(pins).padStart(2, "0")}_P${size(pitch)}mm`, `Pin header, ${rowCount}x${pins}, ${size(pitch)}mm pitch`, "THT pin header connector", {
      pad: [-pad / 2, 0, pad / 2, 0],
      hole: [-hole / 2, 0, hole / 2, 0],
      ...(pins > 1 ? { pitch: [0, 0, 0, pitch] as Dims[string] } : {}),
      ...(rowCount > 1 ? { rowPitch: [0, 0, rowPitch, 0] as Dims[string] } : {}),
      margin: [-margin, reach, 0, reach],
    });
  },
};

const circle: Package = {
  id: "circle",
  name: "Circle of pads",
  hint: "Round connectors, sockets, and rings of LEDs",
  params: [
    count("Package", "pins", "Pads", 8, 1, 300),
    length("Package", "body", "Body diameter", 14),
    length("Pads", "circle", "Circle diameter", 10),
    { key: "start", label: "First pad at", group: "Pads", kind: "angle", value: 90, min: -360, max: 360 },
    { key: "way", label: "Direction", group: "Pads", kind: "choice", value: "cw", choices: [["cw", "Clockwise"], ["ccw", "Counterclockwise"]] },
    toggle("Pads", "through", "Through holes", true),
    length("Pads", "padLength", "Pad length", 1.7),
    length("Pads", "padWidth", "Pad width", 1.7),
    length("Pads", "hole", "Hole diameter", 1, { when: (v) => !!v.through }),
    toggle("Pads", "middle", "Pad in the middle", false),
  ],
  make(v) {
    const [pins, body, dia, start, l, w, hole] = ["pins", "body", "circle", "start", "padLength", "padWidth", "hole"].map((k) => num(v, k));
    if (v.through) needRing(hole, l, w);
    const d = new Draft();
    const add = (number: string, x: number, y: number, angle: number, first: boolean) => {
      if (v.through) d.hole(number, x, y, l, w, hole, first);
      else d.smd(number, x, y, l, w);
      d.pads[d.pads.length - 1].angle = angle;
    };
    for (let i = 0; i < pins; i++) {
      const deg = start + ((v.way === "ccw" ? 1 : -1) * 360 * i) / pins;
      const a = (deg * Math.PI) / 180;
      // (Its length points at the middle; an angle in the file is counterclockwise)
      add(String(i + 1), (dia / 2) * Math.cos(a), (-dia / 2) * Math.sin(a), v.through && l === w && i ? 0 : +(((deg % 360) + 360) % 360).toFixed(4), i === 0);
    }
    if (v.middle) add(String(pins + 1), 0, 0, 0, false);
    const r = body / 2;
    d.round(r);
    d.ring(r + 0.11);
    // Pin 1: a dot outside, and a line on the part's outline
    const [ux, uy] = [Math.cos((start * Math.PI) / 180), -Math.sin((start * Math.PI) / 180)];
    const out = Math.max(r + 0.11, dia / 2 + l / 2) + 0.5;
    d.dot(out * ux, out * uy);
    d.line([r * ux, r * uy], [r * 0.85 * ux, r * 0.85 * uy], "F.Fab");
    d.courtyard(COURT.connector);
    const a = d.pads[0];
    return finish(d, `Circle_${d.pads.length}pads_D${size(dia)}mm`, `${d.pads.length} pads on a ${size(dia)}mm circle`, "circle round", {
      circle: [-dia / 2, 0, dia / 2, 0],
      body: [-r, 0, r, 0],
      padLength: turned(a, l, 0),
      padWidth: turned(a, w, 90),
      ...(v.through ? { hole: [a.x - hole / 2, a.y, a.x + hole / 2, a.y] as Dims[string] } : {}),
    });
  },
};

const turned = (p: DraftPad, length: number, by: number): Dims[string] => {
  const a = (((p.angle ?? 0) + by) * Math.PI) / 180;
  const [x, y] = [(length / 2) * Math.cos(a), (-length / 2) * Math.sin(a)];
  return [p.x - x, p.y - y, p.x + x, p.y + y];
};

// ---- Connectors on the surface

const fpc: Package = {
  id: "fpc",
  name: "FPC connector",
  hint: "A row of pads with a mounting pad at each end",
  params: [
    count("Package", "pins", "Pins", 10, 1, 200),
    length("Package", "bodyDepth", "Body depth", 4),
    length("Pads", "pitch", "Pitch", 0.5),
    length("Pads", "padWidth", "Pad width", 0.3),
    length("Pads", "padLength", "Pad length", 1.1),
    length("Pads", "mountWidth", "Mounting pad width", 1.8),
    length("Pads", "mountLength", "Mounting pad length", 2.2),
    length("Pads", "mountX", "Last pin to mounting pad, across", 1.8),
    length("Pads", "mountY", "Pins to mounting pads, down", 2.4),
  ],
  make(v) {
    const [pins, depth, pitch, w, l, mw, ml, mx, my] = ["pins", "bodyDepth", "pitch", "padWidth", "padLength", "mountWidth", "mountLength", "mountX", "mountY"].map((k) => num(v, k));
    const d = new Draft();
    const end = ((pins - 1) / 2) * pitch;
    for (let i = 0; i < pins; i++) d.smd(String(i + 1), i * pitch - end, -my / 2, w, l);
    for (const x of [-end - mx, end + mx]) d.smd("MP", x, my / 2, mw, ml);
    d.part({ x0: -end - mx - mw / 2, y0: -my / 2, x1: end + mx + mw / 2, y1: -my / 2 + depth }, false);
    // (Its corners are far from pin 1)
    const v1 = Math.min(0.5, pitch);
    d.line([-end - v1, -my / 2], [-end, -my / 2 + v1 * 1.4], "F.Fab");
    d.line([-end, -my / 2 + v1 * 1.4], [-end + v1, -my / 2], "F.Fab");
    d.mark(-end - w / 2 - 0.35, -my / 2 - l / 4, "right");
    d.silk();
    d.courtyard(COURT.connector);
    return finish(d, `FPC_1x${String(pins).padStart(2, "0")}-1MP_P${size(pitch)}mm`, `FPC connector, ${pins} pins, ${size(pitch)}mm pitch, with mounting pads`, "FPC FFC connector", {
      ...(pins > 1 ? { pitch: [-end, -my / 2, -end + pitch, -my / 2] as Dims[string] } : {}),
      padWidth: [-end - w / 2, -my / 2, -end + w / 2, -my / 2],
      padLength: [-end, -my / 2 - l / 2, -end, -my / 2 + l / 2],
      mountWidth: [end + mx - mw / 2, my / 2, end + mx + mw / 2, my / 2],
      mountLength: [end + mx, my / 2 - ml / 2, end + mx, my / 2 + ml / 2],
      mountX: [end, -my / 2, end + mx, -my / 2],
      mountY: [end + mx, -my / 2, end + mx, my / 2],
      bodyDepth: [0, -my / 2, 0, -my / 2 + depth],
    }, [0, (depth - my) / 2]);
  },
};

const edge: Package = {
  id: "edge",
  name: "Edge connector",
  hint: "Contacts at the edge of the board, odd on the front and even on the back",
  params: [
    count("Package", "pins", "Contacts on a side", 10, 1, 200),
    toggle("Package", "back", "Contacts on the back too", true),
    length("Pads", "pitch", "Pitch", 2.54),
    length("Pads", "padWidth", "Contact width", 1.78),
    length("Pads", "padLength", "Contact length", 7),
    length("Pads", "inset", "Contact to board edge", 0.5),
  ],
  make(v) {
    const [pins, pitch, w, l, inset] = ["pins", "pitch", "padWidth", "padLength", "inset"].map((k) => num(v, k));
    const d = new Draft();
    const end = ((pins - 1) / 2) * pitch;
    for (let i = 0; i < pins; i++) {
      d.smd(String(v.back ? 2 * i + 1 : i + 1), i * pitch - end, 0, w, l, { shape: "rect", layers: ["F.Cu", "F.Mask"] });
      if (v.back) d.smd(String(2 * i + 2), i * pitch - end, 0, w, l, { shape: "rect", layers: ["B.Cu", "B.Mask"] });
    }
    d.bare = true;
    d.part({ x0: -end - pitch / 2, y0: -l / 2 - 0.5, x1: end + pitch / 2, y1: l / 2 + inset }, false);
    d.mark(-end, -l / 2 - 0.35, "down");
    d.line([-end - pitch / 2, l / 2 + inset], [end + pitch / 2, l / 2 + inset], "Dwgs.User");
    d.note(-end - pitch / 2 - 0.5, l / 2 + inset, "Board edge");
    d.courtyard(COURT.part, !!v.back);
    return finish(d, `EdgeConnector_${v.back ? 2 : 1}x${String(pins).padStart(2, "0")}_P${size(pitch)}mm`, `Edge connector, ${pins} contacts on ${v.back ? "each side" : "the front"}, ${size(pitch)}mm pitch`, "edge connector card", {
      ...(pins > 1 ? { pitch: [-end, 0, -end + pitch, 0] as Dims[string] } : {}),
      padWidth: [-end - w / 2, 0, -end + w / 2, 0],
      padLength: [-end, -l / 2, -end, l / 2],
      inset: [0, l / 2, 0, l / 2 + inset],
    });
  },
};

// ---- Copper as a sensor

const slider: Package = {
  id: "slider",
  name: "Touch slider",
  hint: "A capacitive slider of interlocking copper segments",
  params: [
    count("Package", "parts", "Segments", 5, 2, 50),
    length("Package", "length", "Length", 50),
    length("Package", "width", "Width", 10),
    count("Pads", "teeth", "Teeth", 3, 1, 20),
    length("Pads", "gap", "Gap", 0.25),
  ],
  make(v) {
    const [parts, long, wide, teeth, gap] = ["parts", "length", "width", "teeth", "gap"].map((k) => num(v, k));
    const d = new Draft();
    const step = long / parts;
    const reach = step * 0.3;
    // The border between two parts, a zigzag down their width, and the same gap all along it (measured across its slope)
    const slope = Math.hypot(reach * 2, wide / teeth / 2) / (wide / teeth / 2);
    const half = (gap / 2) * slope;
    if (half * 2 >= step - 2 * reach - 0.2) throw new Error("The segments are too narrow for that gap.");
    const border = (x: number): [number, number][] =>
      Array.from({ length: teeth * 2 + 1 }, (_, i) => [x + (i % 2 ? reach : -reach), -wide / 2 + (i * wide) / (teeth * 2)]);
    for (let i = 0; i < parts; i++) {
      const [x0, x1] = [-long / 2 + i * step, -long / 2 + (i + 1) * step];
      const start: [number, number][] = i ? border(x0 + half) : [[x0, -wide / 2], [x0, wide / 2]];
      const end: [number, number][] = i < parts - 1 ? border(x1 - half) : [[x1, -wide / 2], [x1, wide / 2]];
      const x = (x0 + x1) / 2;
      const a = Math.min(0.5, (step - 2 * reach) / 2, wide / 2);
      // (Under the mask: a finger touches that)
      d.pads.push({ number: String(i + 1), x, y: 0, w: a, h: a, shape: "custom", layers: ["F.Cu"], outline: [...start, ...end.reverse()].map(([px, py]) => [px - x, py]) });
    }
    d.bare = true;
    d.part(boxOf(long, wide), false);
    d.courtyard(COURT.part);
    const first = -long / 2 + step;
    return finish(d, `TouchSlider-${parts}_${size(long)}x${size(wide)}mm`, `Capacitive touch slider, ${parts} segments, ${size(long)}x${size(wide)}mm`, "touch slider capacitive", {
      length: [-long / 2, wide / 2, long / 2, wide / 2],
      width: [long / 2, -wide / 2, long / 2, wide / 2],
      gap: [first - reach - half, -wide / 2, first - reach + half, -wide / 2],
    });
  },
};

export const PACKAGES: Package[] = [chip, dual, qfp, qfn, bga, dip, rows, circle, fpc, edge, slider];

export const defaults = (p: Package): Values => Object.fromEntries(p.params.map((x) => [x.key, x.value]));

/** What is wrong with a value, or "". */
export function wrong(p: Param, v: Values[string] | null): string {
  if (p.kind === "switch" || p.kind === "choice") return "";
  const what = `"${p.label}"`;
  if (typeof v !== "number") return `Enter a number for ${what}.`;
  if (p.kind === "length" && p.min === undefined && v <= 0) return `Enter more than 0 for ${what}.`;
  if (p.kind === "length" && v > 1000) return `Enter 1000 mm or less for ${what}.`;
  if (p.min !== undefined && v < p.min) return `Enter ${n(p.min)} or more for ${what}.`;
  if (p.max !== undefined && v > p.max) return `Enter ${n(p.max)} or less for ${what}.`;
  return "";
}
