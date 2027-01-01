// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A board's parts for an order (order-files.ts): who is in the BOM and where each goes, from KiCad's own exports, and what
// those don't say (the middle of a part's pads, its kind), from the board's file. Pure functions.

/** What is read from the board's file itself. */
export interface BoardFacts {
  /** Its copper layers, in the file's order. */
  copper: string[];
  footprints: BoardFootprint[];
}

export type Mount = "smt" | "tht" | "";

export interface BoardFootprint {
  fields: Map<string, string>;
  /** Its "Footprint type" in KiCad: surface mount, through hole, or neither. */
  mount: Mount;
  x: number;
  y: number;
  /** From its anchor to the middle of its pads, in mm, on the board (y down, as KiCad has it). */
  middle: [number, number];
}

/** A part as it goes to a board house. */
export interface OrderPart {
  reference: string;
  value: string;
  /** The footprint's name without the library's. */
  footprint: string;
  fields: Map<string, string>;
  mount: Mount;
  dnp: boolean;
  /** Not every part that is placed is bought, and the other way around. */
  inBom: boolean;
  /** Where it goes, unless it's left out of position files: mm, y up, from the page's corner, as the Gerbers are. */
  place: { x: number; y: number; angle: number; side: "top" | "bottom"; middle: [number, number] } | null;
}

type Node = (string | Node)[];

/** The expression that starts at @a at in @a text (on its "("), and where it ends. */
function parse(text: string, at: number): [Node, number] {
  const stack: Node[] = [];
  let i = at;
  for (;;) {
    const c = text[i];
    if (c === undefined) throw new Error("the board's file ends too early");
    if (c === "(") {
      stack.push([]);
      i++;
    } else if (c === ")") {
      const done = stack.pop()!;
      i++;
      if (!stack.length) return [done, i];
      stack[stack.length - 1].push(done);
    } else if (c === '"') {
      let s = "";
      for (i++; text[i] !== '"'; i++) {
        if (text[i] === undefined) throw new Error("the board's file ends in a text");
        if (text[i] === "\\") {
          i++;
          s += text[i] === "n" ? "\n" : text[i] === "r" ? "\r" : text[i] === "t" ? "\t" : text[i];
        } else s += text[i];
      }
      i++;
      stack[stack.length - 1].push(s);
    } else if (c <= " ") i++;
    else {
      const from = i;
      while (text[i] !== undefined && text[i] > " " && text[i] !== "(" && text[i] !== ")") i++;
      stack[stack.length - 1].push(text.slice(from, i));
    }
  }
}

/** Where the expression that starts at @a at ends, without reading what is in it. */
function skip(text: string, at: number) {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 40) depth++;
    else if (c === 41) {
      if (!--depth) return i + 1;
    } else if (c === 34) {
      for (i++; i < text.length && text.charCodeAt(i) !== 34; i++) if (text.charCodeAt(i) === 92) i++;
    }
  }
  throw new Error("the board's file ends too early");
}

const child = (n: Node, name: string) => n.find((c): c is Node => Array.isArray(c) && c[0] === name);
const numbers = (n: Node | undefined) => (n ?? []).slice(1).map(Number);

/** @a v turned by @a degrees as KiCad turns things: counterclockwise on the screen, where y is down. */
export function turned([x, y]: [number, number], degrees: number): [number, number] {
  const a = (degrees * Math.PI) / 180;
  const [sin, cos] = [Math.sin(a), Math.cos(a)];
  return [x * cos + y * sin, -x * sin + y * cos];
}

function footprintOf(n: Node): BoardFootprint {
  const [x = 0, y = 0, angle = 0] = numbers(child(n, "at"));
  const attr = child(n, "attr") ?? [];
  const fields = new Map<string, string>();
  let box: [number, number, number, number] | null = null;
  for (const c of n) {
    if (!Array.isArray(c)) continue;
    if (c[0] === "property" && typeof c[1] === "string" && typeof c[2] === "string") fields.set(c[1], c[2]);
    if (c[0] !== "pad") continue;
    // (A pad's place is in the footprint's own frame, its angle is on the board)
    const [px = 0, py = 0, pa = 0] = numbers(child(c, "at"));
    const [w = 0, h = 0] = numbers(child(c, "size"));
    const a = ((pa - angle) * Math.PI) / 180;
    const dx = (Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a))) / 2;
    const dy = (Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a))) / 2;
    box = box
      ? [Math.min(box[0], px - dx), Math.min(box[1], py - dy), Math.max(box[2], px + dx), Math.max(box[3], py + dy)]
      : [px - dx, py - dy, px + dx, py + dy];
  }
  return {
    fields,
    mount: attr.includes("smd") ? "smt" : attr.includes("through_hole") ? "tht" : "",
    x,
    y,
    middle: box ? turned([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2], angle) : [0, 0],
  };
}

export function boardFacts(pcb: Uint8Array): BoardFacts {
  const text = new TextDecoder().decode(pcb);
  const facts: BoardFacts = { copper: [], footprints: [] };
  // (Only the two kinds of expression that are needed are read: most of a board is tracks and filled zones)
  let i = text.indexOf("(") + 1;
  while ((i = text.indexOf("(", i)) >= 0) {
    if (text.startsWith("(layers", i)) {
      const [n, end] = parse(text, i);
      facts.copper = n.flatMap((l) => (Array.isArray(l) && typeof l[1] === "string" && l[1].endsWith(".Cu") ? [l[1]] : []));
      i = end;
    } else if (text.startsWith("(footprint", i)) {
      const [n, end] = parse(text, i);
      facts.footprints.push(footprintOf(n));
      i = end;
    } else i = skip(text, i);
  }
  return facts;
}

/** The rows of a CSV file, with its header. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  const end = () => {
    row.push(cell);
    rows.push(row);
    row = [];
    cell = "";
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') cell += src[i++];
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n") end();
    else if (c !== "\r") cell += c;
  }
  if (cell || row.length) end();
  return rows.filter((r) => r.length > 1 || r[0]);
}

/** The BOM's columns that orderParts() reads, before the board's own fields. */
export const PART_COLUMNS = ["Reference", "Value", "Footprint", "${DNP}"];

/** KiCad's own fields, which aren't asked for by name. */
const KICAD_FIELDS = new Set(["Reference", "Value", "Footprint", "Datasheet", "Description"]);

/** A row of KiCad's placement file: Ref,Val,Package,PosX,PosY,Rot,Side. (Not as CSV: a " in a value isn't doubled there.) */
const PLACE = /^"(.*?)","([^]*?)","([^"]*)",(-?[\d.]+),(-?[\d.]+),(-?[\d.]+),(top|bottom)\r?$/gm;

/** The names of the board's own fields: what the BOM is asked for after PART_COLUMNS. */
export function fieldNames(facts: BoardFacts) {
  // (kicad-cli takes a list with commas between)
  return [...new Set(facts.footprints.flatMap((f) => [...f.fields.keys()]))].filter((n) => !KICAD_FIELDS.has(n) && !n.startsWith("ki_") && !n.includes(","));
}

/**
 * The board's parts: who is in the BOM and what their fields say, from KiCad's BOM (@a bom, a row per part with PART_COLUMNS
 * and then @a fields), and where they go, from its placement file (@a pos, CSV). Both know the design variant. The rest is
 * from the board's file.
 */
export function orderParts(facts: BoardFacts, fields: string[], bom: string, pos: string): OrderPart[] {
  const on = new Map<string, BoardFootprint[]>();
  for (const f of facts.footprints) {
    const ref = f.fields.get("Reference") ?? "";
    on.set(ref, [...(on.get(ref) ?? []), f]);
  }
  const parts = new Map<string, OrderPart[]>();
  const add = (p: OrderPart) => parts.set(p.reference, [...(parts.get(p.reference) ?? []), p]);

  for (const [, reference, value, footprint, px, py, angle, side] of pos.matchAll(PLACE)) {
    const [x, y] = [Number(px), Number(py)];
    // (Several may share a reference: the one that is there)
    const far = (f: BoardFootprint) => Math.hypot(f.x - x, f.y + y);
    const fp = [...(on.get(reference) ?? [])].sort((a, b) => far(a) - far(b))[0];
    add({
      reference,
      value,
      footprint,
      fields: fp?.fields ?? new Map(),
      mount: fp?.mount ?? "",
      dnp: false,
      inBom: false,
      place: { x, y, angle: Number(angle), side: side === "bottom" ? "bottom" : "top", middle: fp?.middle ?? [0, 0] },
    });
  }
  const seen = new Map<string, number>();
  for (const r of parseCsv(bom).slice(1)) {
    const [reference, value, footprint, dnp] = r;
    const nth = seen.get(reference) ?? 0;
    seen.set(reference, nth + 1);
    let part = parts.get(reference)?.[nth];
    if (!part) {
      const name = footprint.slice(footprint.indexOf(":") + 1);
      part = { reference, value, footprint: name, fields: new Map(), mount: on.get(reference)?.[0]?.mount ?? "", dnp: false, inBom: true, place: null };
      add(part);
    }
    part.inBom = true;
    part.value = value;
    part.dnp = dnp !== "";
    part.fields = new Map(fields.map((f, i) => [f, r[PART_COLUMNS.length + i] ?? ""]));
  }
  const natural = new Intl.Collator("en", { numeric: true });
  return [...parts.values()].flat().sort((a, b) => natural.compare(a.reference, b.reference));
}
