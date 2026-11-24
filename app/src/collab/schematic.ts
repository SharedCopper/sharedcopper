// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Just enough of a KiCad schematic (.kicad_sch, KiCad 7 and later) to say where things are drawn: each
// sheet instance ("page") with its symbols (per-instance references), their pins' connection points,
// and the boxes drawn around groups (rectangles, text boxes, rule areas, closed polylines). Used by the
// decoupling suggester (decoupling.ts); nothing here edits a schematic.
//
// Coordinates are the schematic's, mm, Y down. Library symbols are drawn Y up, so a pin at (x, y) in its
// symbol sits at the symbol's position plus the symbol's transform of (x, -y), the transform being its
// rotation and mirroring (as SCH_SYMBOL::GetPinPhysicalPosition).

export type SExpr = string | SExpr[];

/** Parse KiCad's s-expression text. Quoted strings and bare atoms both come back as strings. */
export function parseSExpr(text: string): SExpr {
  const stack: SExpr[][] = [[]];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === "(") {
      const list: SExpr[] = [];
      stack[stack.length - 1].push(list);
      stack.push(list);
      i++;
    } else if (c === ")") {
      if (stack.length < 2) throw new Error(`unbalanced ")" at ${i}`);
      stack.pop();
      i++;
    } else if (c === '"') {
      let s = "";
      i++;
      while (i < n && text[i] !== '"') {
        if (text[i] === "\\" && i + 1 < n) {
          const e = text[i + 1];
          s += e === "n" ? "\n" : e === "t" ? "\t" : e;
          i += 2;
        } else {
          s += text[i++];
        }
      }
      if (i >= n) throw new Error("unterminated string");
      i++;
      stack[stack.length - 1].push(s);
    } else if (c === " " || c === "\n" || c === "\r" || c === "\t") {
      i++;
    } else {
      const start = i;
      while (i < n && !" \n\r\t()\"".includes(text[i])) i++;
      stack[stack.length - 1].push(text.slice(start, i));
    }
  }
  if (stack.length !== 1) throw new Error("unbalanced \"(\"");
  const top = stack[0];
  if (top.length !== 1) throw new Error("expected one top-level expression");
  return top[0];
}

const isList = (e: SExpr | undefined): e is SExpr[] => Array.isArray(e);
const head = (e: SExpr): string | undefined => (isList(e) && typeof e[0] === "string" ? e[0] : undefined);
const child = (e: SExpr[], name: string) => e.find((x): x is SExpr[] => head(x) === name);
const children = (e: SExpr[], name: string) => e.filter((x): x is SExpr[] => head(x) === name);
const num = (e: SExpr | undefined) => (typeof e === "string" ? Number(e) : NaN);
const str = (e: SExpr | undefined) => (typeof e === "string" ? e : "");

export interface Point {
  x: number;
  y: number;
}

export interface SchPin {
  number: string;
  /** Connection point, schematic mm. */
  at: Point;
}

export interface SchSymbol {
  ref: string;
  value: string;
  libId: string;
  unit: number;
  at: Point;
  pins: SchPin[];
}

export interface SchPage {
  /** The file the page draws ("power.kicad_sch"). */
  file: string;
  /** The sheet instance path ("/<root uuid>/<sheet uuid>"); one file drawn twice is two pages. */
  path: string;
  symbols: SchSymbol[];
  /** Closed outlines drawn around groups, as polygons. */
  boxes: Point[][];
}

interface LibPin {
  number: string;
  x: number;
  y: number;
  /** 0 = every unit. */
  unit: number;
  /** 0 = both body styles. */
  style: number;
}

/** The pins of each embedded library symbol, by name. */
function libraryPins(sch: SExpr[]): Map<string, LibPin[]> {
  const out = new Map<string, LibPin[]>();
  const lib = child(sch, "lib_symbols");
  if (!lib) return out;
  for (const sym of children(lib, "symbol")) {
    const name = str(sym[1]);
    const pins: LibPin[] = [];
    const collect = (e: SExpr[], unit: number, style: number) => {
      for (const pin of children(e, "pin")) {
        const at = child(pin, "at");
        const number = child(pin, "number");
        if (!at || !number) continue;
        pins.push({ number: str(number[1]), x: num(at[1]), y: num(at[2]), unit, style });
      }
    };
    collect(sym, 0, 0);
    // Units are nested symbols named "<name>_<unit>_<style>"
    for (const sub of children(sym, "symbol")) {
      const m = /_(\d+)_(\d+)$/.exec(str(sub[1]));
      collect(sub, m ? Number(m[1]) : 0, m ? Number(m[2]) : 0);
    }
    out.set(name, pins);
  }
  return out;
}

/** A library point (Y up) on the sheet for a symbol at @a at, rotated @a angle degrees, mirrored. */
export function placePin(at: Point, angle: number, mirror: "x" | "y" | "", p: Point): Point {
  // To Y down first, then mirror (about the symbol's own axes), then rotate counter-clockwise as seen
  // on the sheet (Y down: a positive angle turns +X towards -Y)
  let x = p.x;
  let y = -p.y;
  if (mirror === "x") y = -y;
  else if (mirror === "y") x = -x;
  const a = (((angle % 360) + 360) % 360) as number;
  const rad = (a * Math.PI) / 180;
  const cos = Math.round(Math.cos(rad) * 1e9) / 1e9;
  const sin = Math.round(Math.sin(rad) * 1e9) / 1e9;
  return { x: at.x + x * cos + y * sin, y: at.y - x * sin + y * cos };
}

function polygonOf(e: SExpr[]): Point[] | null {
  const pts = child(e, "pts");
  if (!pts) return null;
  const out = children(pts, "xy").map((xy) => ({ x: num(xy[1]), y: num(xy[2]) }));
  return out.length >= 3 ? out : null;
}

function boxesOf(sch: SExpr[]): Point[][] {
  const out: Point[][] = [];
  const rect = (x0: number, y0: number, x1: number, y1: number) => [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
  for (const r of children(sch, "rectangle")) {
    const s = child(r, "start");
    const e = child(r, "end");
    if (s && e) out.push(rect(num(s[1]), num(s[2]), num(e[1]), num(e[2])));
  }
  for (const t of children(sch, "text_box")) {
    const at = child(t, "at");
    const size = child(t, "size");
    if (at && size) {
      const x = num(at[1]);
      const y = num(at[2]);
      out.push(rect(x, y, x + num(size[1]), y + num(size[2])));
    }
  }
  for (const ra of children(sch, "rule_area")) {
    const poly = child(ra, "polyline");
    const p = poly && polygonOf(poly);
    if (p) out.push(p);
  }
  for (const pl of children(sch, "polyline")) {
    const p = polygonOf(pl);
    if (p && p[0].x === p[p.length - 1].x && p[0].y === p[p.length - 1].y) out.push(p);
  }
  return out;
}

/**
 * The pages of a set of schematic files (a project's root and sheet files, any order). Each placed
 * symbol is on one page per sheet instance its file is drawn in, with that instance's reference.
 * Power symbols and other references starting with "#" are left out.
 */
export function readSchematics(files: { name: string; text: string }[]): SchPage[] {
  const pages = new Map<string, SchPage>();
  for (const f of files) {
    const sch = parseSExpr(f.text);
    if (!isList(sch) || head(sch) !== "kicad_sch") throw new Error(`${f.name} is not a KiCad schematic`);
    const lib = libraryPins(sch);
    const boxes = boxesOf(sch);
    const page = (path: string) => {
      const key = `${f.name}\n${path}`;
      let p = pages.get(key);
      if (!p) {
        p = { file: f.name, path, symbols: [], boxes };
        pages.set(key, p);
      }
      return p;
    };
    for (const sym of children(sch, "symbol")) {
      const libId = str(child(sym, "lib_id")?.[1]);
      const libName = str(child(sym, "lib_name")?.[1]) || libId;
      const atE = child(sym, "at");
      if (!atE) continue;
      const at = { x: num(atE[1]), y: num(atE[2]) };
      const angle = num(atE[3]) || 0;
      const mirror = (str(child(sym, "mirror")?.[1]) as "x" | "y" | "") || "";
      const style = num(child(sym, "convert")?.[1]) || num(child(sym, "body_style")?.[1]) || 1;
      const props = new Map(children(sym, "property").map((p) => [str(p[1]), str(p[2])]));
      const instances = child(sym, "instances");
      const placed: { path: string; ref: string; unit: number }[] = [];
      for (const project of instances ? children(instances, "project") : []) {
        for (const path of children(project, "path")) {
          placed.push({
            path: str(path[1]),
            ref: str(child(path, "reference")?.[1]),
            unit: num(child(path, "unit")?.[1]) || num(child(sym, "unit")?.[1]) || 1,
          });
        }
      }
      // A file with no instance data (never annotated in a project) is one page
      if (!placed.length) placed.push({ path: "", ref: props.get("Reference") ?? "", unit: num(child(sym, "unit")?.[1]) || 1 });
      for (const inst of placed) {
        if (!inst.ref || inst.ref.startsWith("#")) continue;
        const pins = (lib.get(libName) ?? [])
          .filter((p) => (p.unit === 0 || p.unit === inst.unit) && (p.style === 0 || p.style === style))
          .map((p) => ({ number: p.number, at: placePin(at, angle, mirror, p) }));
        page(inst.path).symbols.push({ ref: inst.ref, value: props.get("Value") ?? "", libId, unit: inst.unit, at, pins });
      }
    }
  }
  return [...pages.values()];
}

/** Whether @a p is inside the polygon (even-odd rule). */
export function inside(poly: Point[], p: Point): boolean {
  let inPoly = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inPoly = !inPoly;
  }
  return inPoly;
}

export function area(poly: Point[]): number {
  let s = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) s += (poly[j].x + poly[i].x) * (poly[j].y - poly[i].y);
  return Math.abs(s / 2);
}
