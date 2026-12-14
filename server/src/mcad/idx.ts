// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The IDX backend of the exchange-format seam (format.ts): ProSTEP iViP ECAD/MCAD collaboration, EDMD data
// sets (docs/design/idx-reference.md, cited "ref §n"; IG = the IDX 4.5 Implementation Guidelines). Two
// dialects from one writer:
//
// - "idx-4.5": our SolidWorks add-in's. 4.0 namespaces (the 4.5 XSDs'), layer items and the stackup, 3D model
//   references, copper areas as a Stratum with LayerPurpose PowerOrGround.
// - "idx-3.0": CircuitWorks-compatible. 3.0 namespaces, no layer/stackup/Model3D items, copper areas as user
//   areas (MAPPED_LAYER), one keepout item per purpose (ref §8).
//
// One lenient reader takes both and the alternatives the reference lists (ref §9.2): elements matched by local
// name whatever the namespace version, any child order, no XSD validation.
//
// Frames: the model is KiCad's (nm, Y down, degrees CCW as KiCad shows them); IDX is mm, Y up, z = 0 at the
// board's bottom face (ref §6.1). y_idx = -y_kicad. The Y flip keeps the picture (it is a top view either
// way), so the angle KiCad shows is already IDX's CCW angle; arcs keep their visual sense too.
//
// Identity (ref §2): an object SharedCopper made is (SystemScope SHAREDCOPPER, Number = its object key as
// diff.ts keys it, Version 1, Revision 0); Sequence counts its states. An object the peer made keeps the peer's
// identifier (the SystemScope is the creator's forever, ref §2.1). ExternalId.external is that tuple without
// the sequence, as JSON.

import { createHash } from "node:crypto";
import { XMLParser } from "fast-xml-parser";
import { objectsOf, type McadObject, type ObjectChange } from "./diff.ts";
import { registerFormat, type Answer, type McadFormat, type ReadChange, type ReadProposal, type WriteContext } from "./format.ts";
import type { Component, Copper, Hole, Keepout, McadChange, McadModel, Path, Region, StackupLayer, Vertex } from "./model.ts";

/** Our SystemScope (also the id of the Body's foundation:System). */
export const SCOPE = "SHAREDCOPPER";

export type IdxTarget = "3.0" | "4.5";

// ---- Numbers (ref §6.4)

/** A number as IDX writes it: at most @a decimals decimals, trailing zeros stripped, never an exponent. */
export function fmt(v: number, decimals = 6): string {
  let s = v.toFixed(decimals);
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  return s === "-0" ? "0" : s;
}

/** Matrix entries: 12 decimals, snapped to 0 and ±1 (ref §6.4). */
function snap(v: number): number {
  if (Math.abs(v) < 1e-12) return 0;
  if (Math.abs(v - 1) < 1e-9) return 1;
  if (Math.abs(v + 1) < 1e-9) return -1;
  return v;
}

const mmOf = (nm: number) => nm / 1e6;
const nmOf = (mm: number) => Math.round(mm * 1e6) + 0; // + 0: no -0

/** An angle in (-180, 180], as KiCad keeps a footprint's orientation (EDA_ANGLE::Normalize180). */
export function normalize180(deg: number): number {
  let a = deg % 360;
  if (a <= -180) a += 360;
  if (a > 180) a -= 360;
  return Math.round(a * 1e6) / 1e6 + 0;
}

// ---- Geometry, in IDX's frame (mm, Y up)

interface Pt {
  x: number;
  y: number;
}

/** One edge: straight (sweep 0) or an arc of @a sweep degrees, CCW positive (IDX Arc IncludeAngle). */
interface Seg {
  a: Pt;
  b: Pt;
  sweep: number;
}

type Loop = { circle: { c: Pt; r: number } } | { segs: Seg[] };

/** A 2D placement: p' = [xx xy; yx yy] p + [tx ty] (ref §3.4, column vectors). */
export interface Affine {
  xx: number;
  xy: number;
  yx: number;
  yy: number;
  tx: number;
  ty: number;
}

const IDENTITY: Affine = { xx: 1, xy: 0, yx: 0, yy: 1, tx: 0, ty: 0 };
const near = (p: Pt, q: Pt, tol = 1e-4) => Math.abs(p.x - q.x) <= tol && Math.abs(p.y - q.y) <= tol;
const idxPt = (x: number, y: number): Pt => ({ x: mmOf(x), y: -mmOf(y) });
const det = (m: Affine) => m.xx * m.yy - m.xy * m.yx;
const apply = (m: Affine, p: Pt): Pt => ({ x: m.xx * p.x + m.xy * p.y + m.tx, y: m.yx * p.x + m.yy * p.y + m.ty });

/** The signed sweep (degrees, CCW positive) of the arc from @a a through @a m to @a b; 0 when they are in line. */
function sweepThrough(a: Pt, m: Pt, b: Pt): number {
  const d = 2 * (a.x * (m.y - b.y) + m.x * (b.y - a.y) + b.x * (a.y - m.y));
  if (Math.abs(d) < 1e-15) return 0;
  const a2 = a.x * a.x + a.y * a.y;
  const m2 = m.x * m.x + m.y * m.y;
  const b2 = b.x * b.x + b.y * b.y;
  const c = { x: (a2 * (m.y - b.y) + m2 * (b.y - a.y) + b2 * (a.y - m.y)) / d, y: (a2 * (b.x - m.x) + m2 * (a.x - b.x) + b2 * (m.x - a.x)) / d };
  const tau = 2 * Math.PI;
  const ang = (p: Pt) => Math.atan2(p.y - c.y, p.x - c.x);
  const norm = (t: number) => ((t % tau) + tau) % tau;
  const full = norm(ang(b) - ang(a));
  const toMid = norm(ang(m) - ang(a));
  return ((toMid < full ? full : full - tau) * 180) / Math.PI;
}

/** An arc's centre from its chord and sweep (ref §6.3): on the left of a->b for a CCW sweep under 180. */
function arcCentre(s: Seg): Pt {
  const dx = s.b.x - s.a.x;
  const dy = s.b.y - s.a.y;
  const c = Math.hypot(dx, dy);
  const h = c / 2 / Math.tan((s.sweep * Math.PI) / 360);
  return { x: (s.a.x + s.b.x) / 2 - (dy / c) * h, y: (s.a.y + s.b.y) / 2 + (dx / c) * h };
}

/** The point halfway along an arc. */
function arcMid(s: Seg): Pt {
  const o = arcCentre(s);
  const t = (s.sweep * Math.PI) / 360;
  const vx = s.a.x - o.x;
  const vy = s.a.y - o.y;
  return { x: o.x + vx * Math.cos(t) - vy * Math.sin(t), y: o.y + vx * Math.sin(t) + vy * Math.cos(t) };
}

/** A model path (KiCad frame) as a loop (IDX frame). Edges in path order: v0->v1, ..., v(n-1)->v0. */
export function pathToLoop(path: Path): Loop {
  if (path.length === 1 && path[0].length === 4) {
    const s = idxPt(path[0][0], path[0][1]);
    const m = idxPt(path[0][2], path[0][3]);
    return { circle: { c: { x: (s.x + m.x) / 2, y: (s.y + m.y) / 2 }, r: Math.hypot(s.x - m.x, s.y - m.y) / 2 } };
  }
  const segs: Seg[] = [];
  for (let i = 1; i <= path.length; i++) {
    const from = path[i - 1];
    const to = path[i % path.length];
    const a = idxPt(from[0], from[1]);
    const b = idxPt(to[0], to[1]);
    const sweep = to.length === 4 ? sweepThrough(a, idxPt(to[2], to[3]), b) : 0;
    if (sweep === 0 && near(a, b, 1e-9)) continue;
    segs.push({ a, b, sweep });
  }
  return { segs };
}

/** A loop (IDX frame) as a model path (KiCad frame, whole nm). The inverse of pathToLoop. */
export function loopToPath(loop: Loop): Path {
  const k = (p: Pt): [number, number] => [nmOf(p.x), nmOf(-p.y)];
  if ("circle" in loop) {
    const { c, r } = loop.circle;
    return [[...k({ x: c.x + r, y: c.y }), ...k({ x: c.x - r, y: c.y })]];
  }
  const { segs } = loop;
  const vertex = (p: Pt, s: Seg): Vertex => (s.sweep ? [...k(p), ...k(arcMid(s))] : k(p));
  const out: Path = [vertex(segs[0].a, segs[segs.length - 1])];
  for (let i = 1; i < segs.length; i++) out.push(vertex(segs[i].a, segs[i - 1]));
  return out;
}

function flatten(loop: Loop): Pt[] {
  if ("circle" in loop) {
    const { c, r } = loop.circle;
    return Array.from({ length: 32 }, (_, i) => ({ x: c.x + r * Math.cos((i * Math.PI) / 16), y: c.y + r * Math.sin((i * Math.PI) / 16) }));
  }
  const out: Pt[] = [];
  for (const s of loop.segs) {
    out.push(s.a);
    if (!s.sweep) continue;
    const o = arcCentre(s);
    for (let i = 1; i < 8; i++) {
      const t = (s.sweep * Math.PI * i) / 1440;
      const vx = s.a.x - o.x;
      const vy = s.a.y - o.y;
      out.push({ x: o.x + vx * Math.cos(t) - vy * Math.sin(t), y: o.y + vx * Math.sin(t) + vy * Math.cos(t) });
    }
  }
  return out;
}

function area(loop: Loop): number {
  const p = flatten(loop);
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length];
    a += p[i].x * q.y - q.x * p[i].y;
  }
  return a / 2;
}

function reversed(loop: Loop): Loop {
  if ("circle" in loop) return loop;
  return { segs: loop.segs.map((s) => ({ a: s.b, b: s.a, sweep: -s.sweep })).reverse() };
}

/** Outer boundaries CCW, holes CW (ref §6.3: written so, normalised so on read). */
function oriented(loop: Loop, ccw: boolean): Loop {
  return "circle" in loop || area(loop) > 0 === ccw ? loop : reversed(loop);
}

function transformed(loop: Loop, m: Affine): Loop {
  if ("circle" in loop) return { circle: { c: apply(m, loop.circle.c), r: loop.circle.r * Math.sqrt(Math.abs(det(m))) } };
  const flip = det(m) < 0 ? -1 : 1;
  return { segs: loop.segs.map((s) => ({ a: apply(m, s.a), b: apply(m, s.b), sweep: s.sweep * flip })) };
}

/** Points on the nm grid of the file (6 decimals), so that equal outlines write and hash equal. */
function rounded(loop: Loop, decimals = 6): Loop {
  const f = 10 ** decimals;
  const r = (v: number) => Math.round(v * f) / f + 0;
  const rp = (p: Pt) => ({ x: r(p.x), y: r(p.y) });
  if ("circle" in loop) return { circle: { c: rp(loop.circle.c), r: r(loop.circle.r) } };
  return { segs: loop.segs.map((s) => ({ a: rp(s.a), b: rp(s.b), sweep: Math.round(s.sweep * 1e9) / 1e9 })) };
}

/** Starting at the lowest point (x, then y): equal outlines, however they were walked, compare equal. */
function canonical(loop: Loop): Loop {
  if ("circle" in loop) return loop;
  let i = 0;
  loop.segs.forEach((s, j) => {
    const m = loop.segs[i].a;
    if (s.a.x < m.x || (s.a.x === m.x && s.a.y < m.y)) i = j;
  });
  return { segs: [...loop.segs.slice(i), ...loop.segs.slice(0, i)] };
}

function inside(p: Pt, loop: Loop): boolean {
  const poly = flatten(loop);
  let inn = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inn = !inn;
  }
  return inn;
}

const firstPoint = (l: Loop): Pt => ("circle" in l ? l.circle.c : l.segs[0].a);

/** Filled loops and the inverted loops cut from them, as regions: each cut goes to the region containing it
 *  (ref §3.5, §6.3). Cuts in no region subtract from nothing and are dropped. */
function regionsOf(solids: Loop[], cuts: Loop[]): Region[] {
  const regions = solids.map((s) => ({ outer: oriented(s, true), holes: [] as Loop[] }));
  for (const c of cuts) regions.find((r) => inside(firstPoint(c), r.outer))?.holes.push(oriented(c, false));
  return regions.map((r) => ({ outer: loopToPath(r.outer), holes: r.holes.map(loopToPath) }));
}

/** Curves that join end to end (within 1e-4 mm) as closed loops (ref §6.3). Open chains are dropped. */
function chain(all: Seg[]): Loop[] {
  const left = all.filter((s) => s.sweep !== 0 || !near(s.a, s.b, 1e-9));
  const loops: Loop[] = [];
  while (left.length) {
    const cur = [left.shift()!];
    for (;;) {
      if (near(cur[cur.length - 1].b, cur[0].a) && (cur.length > 1 || cur[0].sweep !== 0)) {
        loops.push({ segs: cur });
        break;
      }
      const end = cur[cur.length - 1].b;
      const i = left.findIndex((s) => near(s.a, end) || near(s.b, end));
      if (i < 0) break;
      const [s] = left.splice(i, 1);
      cur.push(near(s.a, end) ? s : { a: s.b, b: s.a, sweep: -s.sweep });
    }
  }
  return loops;
}

/** A footprint's placement as an IDX d2 matrix (ref §4.4). Top: R(rot). Bottom: R(rot)·diag(1,-1), det -1.
 *  KiCad flips a footprint to the back about its X axis (FOOTPRINT::Flip mirrors y, then any further rotation
 *  is the shown angle), which is IDX's own bottom convention, so the angle carries over with no 180° offset.
 *  IDX open question 3 (docs/design/idx-reference.md §9.3): verify with an asymmetric part in the add-in. */
export function placementMatrix(rot: number, side: "top" | "bottom"): { xx: number; xy: number; yx: number; yy: number } {
  const t = (rot * Math.PI) / 180;
  const c = snap(Math.cos(t));
  const s = snap(Math.sin(t));
  return side === "top" ? { xx: c, xy: -s, yx: s, yy: c } : { xx: c, xy: s, yx: s, yy: -c };
}

/** A placement matrix read back: det < 0 is the bottom (ref §4.4). @a bottom: the part is on the bottom by
 *  AssembleToName with det > 0 (ref §4.4's alternative encoding: the transform is in the bottom surface's
 *  frame, seen from below, so the angle negates). */
export function placementOf(m: { xx: number; xy: number; yx: number; yy: number }, bottom = false): { rot: number; side: "top" | "bottom" } {
  const a = (Math.atan2(m.yx, m.xx) * 180) / Math.PI;
  if (m.xx * m.yy - m.xy * m.yx < 0) return { rot: normalize180(a), side: "bottom" };
  return bottom ? { rot: normalize180(-a), side: "bottom" } : { rot: normalize180(a), side: "top" };
}

// ---- XML out: a small deterministic serializer

interface X {
  name: string;
  attrs: [string, string][];
  kids: (X | string)[];
}

type Kid = X | string | null | undefined | false | Kid[];

function x(name: string, attrs: Record<string, string | undefined> | null, ...kids: Kid[]): X {
  const flat: (X | string)[] = [];
  const add = (k: Kid) => {
    if (Array.isArray(k)) k.forEach(add);
    else if (k) flat.push(k);
  };
  kids.forEach(add);
  return { name, attrs: Object.entries(attrs ?? {}).filter((e): e is [string, string] => e[1] !== undefined), kids: flat };
}

// Characters XML 1.0 can't carry (control characters but tab, newline and CR; U+FFFE, U+FFFF)
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "");
const escText = (s: string) => clean(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escAttr = (s: string) => escText(s).replace(/"/g, "&quot;");

function serialize(e: X, indent: string, out: string[]) {
  const open = `<${e.name}${e.attrs.map(([k, v]) => ` ${k}="${escAttr(v)}"`).join("")}`;
  if (!e.kids.length) out.push(`${indent}${open}/>`);
  else if (e.kids.every((k) => typeof k === "string")) out.push(`${indent}${open}>${escText(e.kids.join(""))}</${e.name}>`);
  else {
    out.push(`${indent}${open}>`);
    for (const k of e.kids) if (typeof k !== "string") serialize(k, `${indent}  `, out);
    out.push(`${indent}</${e.name}>`);
  }
}

const value = (name: string, v: string, attrs: Record<string, string> | null = null) => x(name, attrs, x("property:Value", null, v));
const length = (name: string, mm: number) => value(name, fmt(mm), { "xsi:type": "property:EDMDLengthProperty" });
const logic = (name: string, v: boolean) => value(name, v ? "true" : "false");
const ename = (name: string, objectName: string, scope = SCOPE) =>
  x(name, { "xsi:type": "foundation:EDMDName" }, x("foundation:SystemScope", null, scope), x("foundation:ObjectName", null, objectName));
const up = (key: string, v: string) =>
  x("foundation:UserProperty", { "xsi:type": "property:EDMDUserSimpleProperty" }, ename("property:Key", key), x("property:Value", null, v));

// ---- Identity (ref §2)

/** An EDMDIdentifier. */
export interface Tuple {
  scope: string;
  number: string;
  version: string;
  revision: string;
  sequence?: string;
}

/** ExternalId.external: the identifier without its sequence (format.ts). */
export function externalOf(t: Tuple): string {
  return JSON.stringify([t.scope, t.number, t.version, t.revision]);
}

export function tupleOf(external: string, sequence?: number): Tuple {
  let v: unknown;
  try {
    v = JSON.parse(external);
  } catch {
    v = null;
  }
  const base =
    Array.isArray(v) && v.length === 4 && v.every((s) => typeof s === "string")
      ? { scope: v[0], number: v[1], version: v[2], revision: v[3] }
      : { scope: SCOPE, number: external, version: "1", revision: "0" };
  return sequence === undefined ? base : { ...base, sequence: String(sequence) };
}

/** A change's id (ReadChange.change.id): the whole tuple, sequence included. */
const changeIdOf = (t: Tuple) => JSON.stringify([t.scope, t.number, t.version, t.revision, t.sequence ?? ""]);

const ident = (t: Tuple, name = "pdm:Identifier") =>
  x(
    name,
    { "xsi:type": "foundation:EDMDIdentifier" },
    x("foundation:SystemScope", null, t.scope),
    x("foundation:Number", null, t.number),
    x("foundation:Version", null, t.version),
    x("foundation:Revision", null, t.revision),
    x("foundation:Sequence", null, t.sequence ?? "0"),
  );

/** An object's key (diff.ts objectsOf). */
const keyOf = (o: McadObject) => (o.kind === "board" ? "board" : `${o.kind}:${o.key}`);

/** Our item Numbers: the object key, "#<purpose>" for idx-3.0's per-purpose keepout items, "/shape" for an
 *  object's geometry item. */
const stripSuffix = (n: string) => n.replace(/[#/].*$/, "");
const OBJECT_KEY = /^(board|component:.+|hole:.+|copper:.+@.+|keepout:.+)$/;
const READONLY_KEY = /^(fill:.+@.+|stackup|layer:.+)$/;

// ---- Layers and z (ref §4.2, §6.1)

const COPPER = /^(F|B|In\d+)\.Cu$/;
const sideOfLayer = (layer: string) => (layer.startsWith("F.") ? "TOP" : layer.startsWith("B.") ? "BOTTOM" : "INNER");
const positionOf = (layer: string) => (layer.startsWith("F.") ? "Primary" : layer.startsWith("B.") ? "Secondary" : "Internal");

/** MAPPED_LAYER (ref §7.2, IG §6.7): ETCH_TOP and ETCH_BOTTOM as the IG writes them; inner layers as ETCH_IN<n>. */
function mappedLayer(layer: string): string {
  if (layer === "F.Cu") return "ETCH_TOP";
  if (layer === "B.Cu") return "ETCH_BOTTOM";
  const m = /^In(\d+)\.Cu$/.exec(layer);
  return m ? `ETCH_IN${m[1]}` : layer;
}

/** A layer name from any of the places IDX puts one, as KiCad's copper layer name. */
function kicadLayer(name: string | undefined): string | undefined {
  if (!name) return undefined;
  const n = name.trim();
  if (COPPER.test(n)) return n;
  const u = n.toUpperCase();
  if (u === "TOP" || u === "ETCH_TOP") return "F.Cu";
  if (u === "BOTTOM" || u === "ETCH_BOTTOM") return "B.Cu";
  const m = /^ETCH_IN(\d+)$/.exec(u);
  return m ? `In${m[1]}.Cu` : undefined;
}

const LAYER_TYPES: Record<StackupLayer["type"], [string, string]> = {
  copper: ["LAYER_OTHERSIGNAL", "OtherSignal"],
  dielectric: ["LAYER_DIELECTRIC", "Dielectric"],
  mask: ["LAYER_SOLDERMASK", "SolderMask"],
  paste: ["LAYER_SOLDERPASTE", "SolderPaste"],
  silk: ["LAYER_SILKSCREEN", "SilkScreen"],
  other: ["LAYER_GENERIC", "Generic"],
};

const layerName = (l: StackupLayer) => l.layer ?? l.name;

/** Each stackup layer's z range (mm): copper and dielectric from the top face (T) down, the layers outside them
 *  (mask, paste, silk) stacked above T or below 0 (ref §4.2). */
function zRanges(model: McadModel): Map<string, [number, number]> {
  const T = mmOf(model.board.thickness);
  const st = model.stackup;
  const core = (l: StackupLayer) => l.type === "copper" || l.type === "dielectric";
  const out = new Map<string, [number, number]>();
  const first = st.findIndex(core);
  if (first < 0) return out;
  let last = first;
  for (let i = first; i < st.length; i++) if (core(st[i])) last = i;
  let z = T;
  for (let i = first; i <= last; i++) {
    const t = mmOf(st[i].thickness);
    out.set(layerName(st[i]), [z - t, z]);
    z -= t;
  }
  let above = T;
  for (let i = first - 1; i >= 0; i--) {
    const t = mmOf(st[i].thickness);
    out.set(layerName(st[i]), [above, above + t]);
    above += t;
  }
  let below = 0;
  for (let i = last + 1; i < st.length; i++) {
    const t = mmOf(st[i].thickness);
    out.set(layerName(st[i]), [below - t, below]);
    below -= t;
  }
  return out;
}

// ---- Writer

/** One top-level assembly item an object writes as: its identifier and its instances' names. */
interface Top {
  tuple: Tuple;
  names: string[];
}

type Flag = "noTracks" | "noVias" | "noFootprints" | "noPads" | "noCopper";

/** Rule-area flags as keepout purposes: [flag, Purpose, GeometryType, 3.0 TYPE] (ref §4.5). */
const PURPOSES: [Flag, string, string, string][] = [
  ["noTracks", "Route", "KEEPOUT_AREA_ROUTING", "ROUTE OBSTRUCT"],
  ["noVias", "Via", "KEEPOUT_AREA_VIA", "VIA OBSTRUCT"],
  ["noFootprints", "ComponentPlacement", "KEEPOUT_AREA_COMPONENT", "PLACE OBSTRUCT"],
  ["noPads", "Other", "KEEPOUT_AREA_OTHER", "OTHER OBSTRUCT"],
  ["noCopper", "Plane", "KEEPOUT_AREA_OTHER", "OTHER OBSTRUCT"],
];

function purposesOf(k: Keepout) {
  const p = PURPOSES.filter(([flag]) => k[flag] === true);
  return p.length ? p : [PURPOSES[3]];
}

/** The instance names a keepout's layers get on the SIDE property (ref §4.5). */
function sideOfLayers(layers: string[]) {
  const top = layers.some((l) => l.startsWith("F.") || l.startsWith("In") || l === "*.Cu");
  const bottom = layers.some((l) => l.startsWith("B.") || l.startsWith("In") || l === "*.Cu");
  return top && bottom ? "ALL" : bottom ? "BOTTOM" : "TOP";
}

const isViaCopper = (o: McadObject) => o.kind === "copper" && o.value.class === "PCB_VIA";

class Writer {
  readonly target: IdxTarget;
  readonly body: X[] = [];
  readonly roles: X[] = [];
  readonly scopes = new Set<string>([SCOPE]);
  private readonly counters = new Map<string, number>();
  private readonly shared = new Map<string, string>();
  private readonly z: Map<string, [number, number]>;
  private readonly refs: Map<string, string>;
  private readonly T: number;
  /** Whether the board's thickness is known (a proposal without the board model has none): heights are left
   *  out rather than guessed (CurveSet2d bounds are optional). */
  private readonly zKnown: boolean;

  constructor(target: IdxTarget, model: McadModel | null) {
    this.target = target;
    this.z = model ? zRanges(model) : new Map();
    this.refs = new Map((model?.components ?? []).map((c) => [c.kiid, c.ref]));
    this.T = model ? mmOf(model.board.thickness) : 0;
    this.zKnown = this.T > 0;
  }

  id(prefix: string) {
    const n = (this.counters.get(prefix) ?? 0) + 1;
    this.counters.set(prefix, n);
    return `${prefix}_${n}`;
  }

  /** Ids are document-local (ref §2.1): IT_1, SE_1, PT_1, ... in the order written. */
  add(prefix: string, name: string, type: string | null, attrs: Record<string, string | undefined>, ...kids: Kid[]) {
    const id = this.id(prefix);
    this.body.push(x(name, { id, "xsi:type": type ?? undefined, ...attrs }, ...kids));
    return id;
  }

  private copperZ(layer: string): [number, number] | [undefined, undefined] {
    if (!this.zKnown) return [undefined, undefined];
    const z = this.z.get(layer);
    if (z) return z;
    if (layer === "F.Cu") return [this.T - 0.035, this.T];
    if (layer === "B.Cu") return [0, 0.035];
    return [this.T / 2, this.T / 2];
  }

  // -- Curves (ref §3.5, §6.3)

  private point(p: Pt) {
    return this.add("PT", "foundation:CartesianPoint", "d2:EDMDCartesianPoint", {}, length("d2:X", p.x), length("d2:Y", p.y));
  }

  /** A closed loop: a CircleCenter, or a CompositeCurve of PolyLines and Arcs sharing CartesianPoints, closing on
   *  the first point's id. */
  private loop(l: Loop): string {
    if ("circle" in l)
      return this.add(
        "CC",
        "foundation:CircleCenter",
        "d2:EDMDCircleCenter",
        {},
        x("d2:Center", null, this.point(l.circle.c)),
        length("d2:Diameter", 2 * l.circle.r),
      );
    const ids = l.segs.map((s) => this.point(s.a));
    const curves: string[] = [];
    let run: string[] = [];
    const flush = () => {
      if (run.length > 1)
        curves.push(
          this.add(
            "PL",
            "foundation:PolyLine",
            "d2:EDMDPolyLine",
            {},
            run.map((p) => x("d2:Point", null, p)),
          ),
        );
      run = [];
    };
    l.segs.forEach((s, i) => {
      const a = ids[i];
      const b = ids[(i + 1) % ids.length];
      if (!s.sweep) {
        if (!run.length) run.push(a);
        run.push(b);
        return;
      }
      flush();
      curves.push(
        this.add("ARC", "foundation:Arc", "d2:EDMDArc", {}, x("d2:StartPoint", null, a), x("d2:EndPoint", null, b), value("d2:IncludeAngle", fmt(s.sweep, 9))),
      );
    });
    flush();
    return this.add(
      "CMP",
      "foundation:CompositeCurve",
      "d2:EDMDCompositeCurve",
      {},
      curves.map((c) => x("d2:Curve", null, c)),
    );
  }

  /** An open path swept with round ends (ref §6.3 thickness polylines: tracks, slots). */
  private openPath(points: Pt[], width: number, sweep = 0): string {
    const ids = points.map((p) => this.point(p));
    if (sweep)
      return this.add(
        "ARC",
        "foundation:Arc",
        "d2:EDMDArc",
        {},
        length("d2:Thickness", width),
        x("d2:StartPoint", null, ids[0]),
        x("d2:EndPoint", null, ids[1]),
        value("d2:IncludeAngle", fmt(sweep, 9)),
      );
    return this.add(
      "PL",
      "foundation:PolyLine",
      "d2:EDMDPolyLine",
      {},
      length("d2:Thickness", width),
      ids.map((p) => x("d2:Point", null, p)),
    );
  }

  private curveSet(curves: string[], lower?: number, upper?: number) {
    return this.add(
      "CS",
      "foundation:CurveSet2d",
      "d2:EDMDCurveSet2d",
      {},
      x("pdm:ShapeDescriptionType", null, "GeometricModel"),
      lower !== undefined && length("d2:LowerBound", lower),
      upper !== undefined && length("d2:UpperBound", upper),
      curves.map((c) => x("d2:DetailedGeometricModelElement", null, c)),
    );
  }

  private shapeElement(cs: string, inverted: boolean, opts: { type?: string; description?: string } = {}) {
    return this.add(
      "SE",
      "foundation:ShapeElement",
      "pdm:EDMDShapeElement",
      {},
      opts.description && x("foundation:Description", null, opts.description),
      x("pdm:ShapeElementType", null, opts.type ?? "FeatureShapeElement"),
      x("pdm:Inverted", null, inverted ? "true" : "false"),
      x("pdm:DefiningShape", null, cs),
    );
  }

  /** Regions as shape elements: each outer boundary filled, each hole its own inverted element (ref §6.3). */
  private regionElements(regions: Loop[][], lower: number | undefined, upper: number | undefined, description?: string): string[] {
    const out: string[] = [];
    for (const [outer, ...holes] of regions) {
      out.push(this.shapeElement(this.curveSet([this.loop(oriented(outer, true))], lower, upper), false, { description }));
      for (const h of holes) out.push(this.shapeElement(this.curveSet([this.loop(oriented(h, false))], lower, upper), true, { description }));
    }
    return out;
  }

  // -- Items (ref §3.2: Name, Description, UserProperty*, ItemType, Identifier, PackageName, ItemInstance*, Shape,
  //    Accept, BaseLine, ReferenceName, AssembleToName, EDMD3DModel)

  private single(t: Tuple, shape: string, opts: { name?: string; description?: string; props?: X[]; packageName?: string; model3d?: string } = {}) {
    return this.add(
      "IT",
      "foundation:Item",
      "pdm:EDMDItem",
      {},
      opts.name !== undefined && x("foundation:Name", null, opts.name),
      opts.description && x("foundation:Description", null, opts.description),
      opts.props,
      x("pdm:ItemType", null, "single"),
      ident(t),
      opts.packageName !== undefined && ename("pdm:PackageName", opts.packageName),
      x("pdm:Shape", null, shape),
      opts.model3d && x("pdm:EDMD3DModel", null, opts.model3d),
    );
  }

  private instance(o: { name: string; instanceName: string; props: X[]; item: string; transform?: Affine; id?: string }) {
    const t = o.transform;
    return x(
      "pdm:ItemInstance",
      { id: o.id, "xsi:type": "pdm:EDMDItemInstance" },
      x("foundation:Name", null, o.name),
      o.props,
      ename("pdm:InstanceName", o.instanceName),
      t &&
        x(
          "pdm:Transformation",
          { "xsi:type": "pdm:EDMDTransformation" },
          x("pdm:TransformationType", null, "d2"),
          x("pdm:xx", null, fmt(snap(t.xx), 12)),
          x("pdm:xy", null, fmt(snap(t.xy), 12)),
          x("pdm:yx", null, fmt(snap(t.yx), 12)),
          x("pdm:yy", null, fmt(snap(t.yy), 12)),
          length("pdm:tx", t.tx),
          length("pdm:ty", t.ty),
        ),
      x("pdm:Item", null, o.item),
    );
  }

  assembly(
    t: Tuple,
    o: {
      key: string;
      geometryType: string;
      name: string;
      description?: string;
      instances: X[];
      baseline: boolean;
      changed?: boolean;
      referenceName?: string;
      assembleTo?: string;
    },
  ) {
    this.scopes.add(t.scope);
    return this.add(
      "IT",
      "foundation:Item",
      "pdm:EDMDItem",
      // GeometryType: the IG's spelling, beside the traditional hierarchy (ref §3.1).
      // IDX open question 1 (docs/design/idx-reference.md §9.3)
      { geometryType: o.geometryType, IsAttributeChanged: o.changed ? "true" : undefined },
      x("foundation:Name", null, o.name),
      o.description && x("foundation:Description", null, o.description),
      up("KICAD_OBJECT", o.key),
      x("pdm:ItemType", null, "assembly"),
      ident(t),
      o.instances,
      o.baseline && logic("pdm:BaseLine", true),
      o.referenceName && ename("pdm:ReferenceName", o.referenceName),
      o.assembleTo && ename("pdm:AssembleToName", o.assembleTo),
    );
  }

  /** The new state of an object the change deletes: its assembly with no instances (ref §5.1 practical form). */
  emptyAssembly(t: Tuple, key: string) {
    this.scopes.add(t.scope);
    this.add("IT", "foundation:Item", "pdm:EDMDItem", { IsAttributeChanged: "true" }, up("KICAD_OBJECT", key), x("pdm:ItemType", null, "assembly"), ident(t));
  }

  /** Copper MCAD must not edit: a RoleOnItemInstance naming Electrical the owner (ref §9.2), plus KICAD_READONLY. */
  private readOnly(instanceId: string) {
    this.roles.push(
      x(
        "foundation:RoleOnItemInstance",
        null,
        ename("administration:RoleName", "Owner"),
        x("administration:RoleType", null, "owner"),
        x("administration:Category", null, "Electrical"),
        x("administration:Function", null, "Design"),
        x("administration:Context", null, instanceId),
      ),
    );
  }

  // -- Objects (ref §4)

  board(t: Tuple, model: McadModel, baseline: boolean, changed: boolean): Top[] {
    const T = mmOf(model.board.thickness);
    const regions = model.board.outline.map((r) => [pathToLoop(r.outer), ...r.holes.map(pathToLoop)]);
    const ses = this.regionElements(regions, 0, T);
    const st = this.add(
      "ST",
      "foundation:Stratum",
      "pdm:EDMDStratum",
      {},
      ses.map((s) => x("pdm:ShapeElement", null, s)),
      x("pdm:StratumType", null, "DesignLayerStratum"),
      x("pdm:StratumSurfaceDesignation", null, "PrimarySurface"),
    );
    const g = this.single({ ...t, number: `${t.number}/shape` }, st, { name: "PCB", description: "BOARD GEOMETRY" });
    const inst = this.instance({ name: "PCB", instanceName: "BoardOutline", props: [up("TYPE", "BOARDOUTLINE"), up("THICKNESS", fmt(T))], item: g });
    this.assembly(t, {
      key: "board",
      geometryType: "BOARD_OUTLINE",
      name: "PCB",
      description: "BOARD ASSEMBLY",
      instances: [inst],
      baseline,
      changed,
      referenceName: this.target === "4.5" ? "PCB" : undefined,
    });
    const tops: Top[] = [{ tuple: t, names: ["BoardOutline"] }];
    if (this.target === "4.5") tops.push(...this.stackup(t, model, baseline, changed));
    return tops;
  }

  /** Layer items and the stackup (4.5 only, ref §4.2). They travel with the board: same sequence. */
  private stackup(board: Tuple, model: McadModel, baseline: boolean, changed: boolean): Top[] {
    const z = zRanges(model);
    const tops: Top[] = [];
    const instances: X[] = [];
    for (const l of model.stackup) {
      const name = layerName(l);
      const [type, layerType] = LAYER_TYPES[l.type];
      const [lo, hi] = z.get(name) ?? [0, 0];
      const props = [up("LayerType", layerType), up("LowerBound", fmt(lo)), up("UpperBound", fmt(hi))];
      const t = { ...board, scope: SCOPE, number: `layer:${name}` };
      const item = this.add(
        "IT",
        "foundation:Item",
        "pdm:EDMDItem",
        { geometryType: type, IsAttributeChanged: changed ? "true" : undefined },
        x("foundation:Name", null, name),
        props,
        l.material && up("MATERIAL", l.material),
        x("pdm:ItemType", null, "assembly"),
        ident(t),
        baseline && logic("pdm:BaseLine", true),
        ename("pdm:ReferenceName", name),
      );
      tops.push({ tuple: t, names: [] });
      instances.push(this.instance({ name, instanceName: name, props, item }));
    }
    const t = { ...board, scope: SCOPE, number: "stackup" };
    this.assembly(t, { key: "board", geometryType: "LAYER_STACKUP", name: "PCB", instances, baseline, changed, referenceName: "PCB_STACKUP" });
    tops.unshift({ tuple: t, names: model.stackup.map(layerName) });
    return tops;
  }

  component(t: Tuple, c: Component, baseline: boolean, changed: boolean): Top[] {
    const m = placementMatrix(c.rot, c.side);
    const tx = mmOf(c.x);
    const ty = -mmOf(c.y);
    // The model's outline is on the board: back to footprint-local by the inverse placement (M is orthogonal), on
    // a 1 µm grid so that the nm rounding of each placement doesn't split a footprint's package
    const inverse: Affine = { xx: m.xx, xy: m.yx, yx: m.xy, yy: m.yy, tx: -(m.xx * tx + m.yx * ty), ty: -(m.xy * tx + m.yy * ty) };
    const local = c.outline.map((r) =>
      [pathToLoop(r.outer), ...r.holes.map(pathToLoop)].map((l, i) => canonical(oriented(rounded(transformed(l, inverse), 3), i === 0))),
    );
    const model3d = this.target === "4.5" ? c.models.find((md) => md.show) : undefined;
    const pkgKey = createHash("sha1")
      .update(JSON.stringify([c.fpid, local, model3d ?? null]))
      .digest("hex")
      .slice(0, 12);
    let pkg = this.shared.get(`package:${pkgKey}`);
    if (!pkg) {
      const height = 1; // The model has no part height yet: a default, flagged as such
      const ses = this.regionElements(local, 0, height);
      const ac = this.add(
        "AC",
        "foundation:AssemblyComponent",
        "pdm:EDMDAssemblyComponent",
        {},
        ses.map((s) => x("pdm:ShapeElement", null, s)),
        x("pdm:AssemblyComponentType", null, "Physical"),
      );
      const m3d = model3d && this.model3d(model3d);
      pkg = this.single({ scope: SCOPE, number: `package:${c.fpid}:${pkgKey}`, version: "1", revision: "0", sequence: "0" }, ac, {
        name: c.fpid,
        description: "ELECTRIC COMPONENT GEOMETRY",
        props: [up("HEIGHT", fmt(height)), up("KICAD_HEIGHT_SOURCE", "default")],
        packageName: c.fpid,
        model3d: m3d,
      });
      this.shared.set(`package:${pkgKey}`, pkg);
    }
    const props = [
      up("REFDES", c.ref),
      up("VALUE", c.value),
      up("PKGNAME", c.fpid),
      up("KIID", c.kiid),
      up("SIDE", c.side === "top" ? "TOP" : "BOTTOM"),
      up("Placed", c.locked ? "true" : "false"),
      c.dnp && up("KICAD_DNP", "true"),
    ].filter((p): p is X => !!p);
    const inst = this.instance({ name: c.ref, instanceName: c.ref, props, item: pkg, transform: { ...m, tx, ty } });
    this.assembly(t, { key: `component:${c.kiid}`, geometryType: "COMPONENT", name: c.ref, instances: [inst], baseline, changed });
    return [{ tuple: t, names: [c.ref] }];
  }

  /** A 3D model reference (4.5, ref §4.4): KiCad's offset, rotation and scale as the 3D viewer applies them,
   *  T · Rz(-rz) · Ry(-ry) · Rx(-rx) · S, in the footprint's frame (mm). */
  private model3d(md: Component["models"][number]) {
    const slash = md.file.lastIndexOf("/");
    const file = md.file.slice(slash + 1);
    const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
    const r = md.rot.map((d) => (-d * Math.PI) / 180);
    const rx = [
      [1, 0, 0],
      [0, Math.cos(r[0]), -Math.sin(r[0])],
      [0, Math.sin(r[0]), Math.cos(r[0])],
    ];
    const ry = [
      [Math.cos(r[1]), 0, Math.sin(r[1])],
      [0, 1, 0],
      [-Math.sin(r[1]), 0, Math.cos(r[1])],
    ];
    const rz = [
      [Math.cos(r[2]), -Math.sin(r[2]), 0],
      [Math.sin(r[2]), Math.cos(r[2]), 0],
      [0, 0, 1],
    ];
    const mul = (a: number[][], b: number[][]) => a.map((row) => b[0].map((_, j) => row.reduce((s, v, k) => s + v * b[k][j], 0)));
    const m = mul(mul(mul(rz, ry), rx), [
      [md.scale[0], 0, 0],
      [0, md.scale[1], 0],
      [0, 0, md.scale[2]],
    ]);
    const names = ["x", "y", "z"];
    return this.add(
      "M3D",
      "foundation:Model3D",
      "pdm:EDMD3DModel",
      {},
      x("pdm:ModelIdentifier", null, file),
      slash >= 0 && x("pdm:ModelLocation", null, md.file.slice(0, slash + 1)),
      x("pdm:MCADFormat", null, ext === "step" || ext === "stp" || ext === "stpz" ? "STEP" : ext === "wrl" ? "VRML" : ext.toUpperCase()),
      x(
        "pdm:Transformation",
        { "xsi:type": "pdm:EDMDTransformation" },
        x("pdm:TransformationType", null, "d3"),
        names.flatMap((a, i) => names.map((b, j) => x(`pdm:${a}${b}`, null, fmt(snap(m[i][j]), 12)))),
        names.map((a, i) => length(`pdm:t${a}`, md.offset[i])),
      ),
    );
  }

  hole(t: Tuple, h: Hole, baseline: boolean, changed: boolean): Top[] {
    const via = h.kind === "via";
    const slot = h.w !== h.h;
    const geometryType = via ? "VIA" : slot ? (h.plated ? "HOLE_PLATED_MILLED" : "HOLE_NONPLATED_MILLED") : h.plated ? "HOLE_PLATED" : "HOLE_NON_PLATED";
    const isf = via ? "Via" : slot ? (h.plated ? "PartiallyPlatedCutout" : "MilledCutout") : h.plated ? "PlatedCutout" : "Cutout";
    const padstack = `${via ? "VIA" : h.plated ? "PTH" : "NPTH"}_${fmt(mmOf(h.w))}${slot ? `x${fmt(mmOf(h.h))}` : ""}`;
    let item = this.shared.get(`padstack:${padstack}`);
    if (!item) {
      // At the origin, placed by the instance, so that holes share padstacks (ref §4.3). Through all: 0..0 (ref §6.1.1)
      let curve: string;
      if (!slot) curve = this.loop({ circle: { c: { x: 0, y: 0 }, r: mmOf(h.w) / 2 } });
      else {
        const width = mmOf(Math.min(h.w, h.h));
        const half = mmOf(Math.abs(h.w - h.h)) / 2;
        curve = this.openPath(
          h.w > h.h
            ? [
                { x: -half, y: 0 },
                { x: half, y: 0 },
              ]
            : [
                { x: 0, y: -half },
                { x: 0, y: half },
              ],
          width,
        );
      }
      const se = this.shapeElement(this.curveSet([curve], 0, 0), false, { type: via || (slot && h.plated) ? "PartMountingFeature" : "FeatureShapeElement" });
      const shape = this.add(
        "ISF",
        "foundation:InterStratumFeature",
        "pdm:EDMDInterStratumFeature",
        {},
        x("pdm:ShapeElement", null, se),
        x("pdm:InterStratumFeatureType", null, isf),
      );
      item = this.single({ scope: SCOPE, number: `padstack:${padstack}`, version: "1", revision: "0", sequence: "0" }, shape, {
        description: "Reusable Padstack",
        packageName: padstack,
      });
      this.shared.set(`padstack:${padstack}`, item);
    }
    const key = `hole:${h.kiid}`;
    const owner = via ? "VIA" : h.owner ? (this.refs.get(h.owner) ?? "NOREFDES") : "BOARD";
    const props = [
      up("PADSTACK", padstack),
      up("ICMIDX_ATTRIBUTE_HOLE_ASSOCIATED_PART", owner),
      up("Associated part", owner),
      up("Hole type", via ? "VIA" : "PIN"),
      up("Plating style", h.plated ? "PTH" : "NPTH"),
      up("KIID", h.kiid),
      h.net ? up("NET", h.net) : null,
    ].filter((p): p is X => !!p);
    const m = placementMatrix(h.rot, "top");
    const inst = this.instance({ name: via ? "VIA" : owner, instanceName: key, props, item, transform: { ...m, tx: mmOf(h.x), ty: -mmOf(h.y) } });
    this.assembly(t, { key, geometryType, name: "Hole", instances: [inst], baseline, changed, assembleTo: this.target === "4.5" ? "PCB" : undefined });
    return [{ tuple: t, names: [key] }];
  }

  /** Copper (ref §4.6, §4.7). Zones and filled copper shapes are copper areas MCAD may edit; tracks, pads, other
   *  copper shapes and zone fills go one way, marked read-only. Vias are their holes. */
  copper(t: Tuple, c: Copper, baseline: boolean, changed: boolean, fill = false): Top[] {
    if (c.class === "PCB_VIA") return [];
    const key = fill ? `fill:${c.kiid}@${c.layer}` : `copper:${c.kiid}@${c.layer}`;
    const editable = !fill && c.editable && (c.class === "ZONE" || c.class === "PCB_SHAPE");
    const [lo, hi] = this.copperZ(c.layer);
    const net = c.net ? c.net : undefined;
    const netText = net !== undefined ? `NET=(${net})` : undefined;
    let ses: string[];
    let purpose: string;
    let geometryType: string;
    let name: string;
    if (c.class === "PCB_TRACK" || c.class === "PCB_ARC") {
      const a = idxPt(c.start[0], c.start[1]);
      const b = idxPt(c.end[0], c.end[1]);
      const sweep = c.class === "PCB_ARC" && c.mid ? sweepThrough(a, idxPt(c.mid[0], c.mid[1]), b) : 0;
      ses = [this.shapeElement(this.curveSet([this.openPath([a, b], mmOf(c.width), sweep)], lo, hi), false, { description: netText })];
      [purpose, geometryType, name] = ["OtherSignal", "COPPER_TRACE", "Track"];
    } else if (c.class === "PAD") {
      const ref = this.refs.get(c.owner);
      const description = [netText, ref && `PIN_NUMBER=${ref}.${c.name}`].filter(Boolean).join(", ") || undefined;
      ses = this.regionElements(
        c.region.map((r) => [pathToLoop(r.outer), ...r.holes.map(pathToLoop)]),
        lo,
        hi,
        description,
      );
      [purpose, geometryType, name] = ["LandsOnly", "COPPER_PAD", "Pad"];
    } else if (c.class === "ZONE" || c.class === "PCB_SHAPE") {
      const regions = fill && c.class === "ZONE" ? c.fill : c.class === "ZONE" ? [c.outline] : c.region;
      ses = this.regionElements(
        regions.map((r) => [pathToLoop(r.outer), ...r.holes.map(pathToLoop)]),
        lo,
        hi,
        netText,
      );
      [purpose, geometryType, name] = ["PowerOrGround", "COPPER_AREA", fill ? "Copper Fill" : editable ? "Copper Area" : "Copper"];
    } else return [];
    // 3.0 peers take editable copper areas as user areas (ref §4.6, §8); everything else is Stratum copper
    // IDX open question 2 (docs/design/idx-reference.md §9.3)
    const userArea = editable && this.target === "3.0";
    let shape: string;
    if (userArea) {
      shape = this.add(
        "FIS",
        "foundation:FunctionalItemShape",
        "pdm:EDMDFunctionalItemShape",
        {},
        ses.map((s) => x("pdm:ShapeElement", null, s)),
        x("pdm:FunctionalItemShapeType", null, "UserArea"),
      );
    } else {
      const position = positionOf(c.layer);
      let stt = this.shared.get(`stt:${purpose}:${position}`);
      if (!stt) {
        stt = this.add(
          "STT",
          "foundation:StratumTechnology",
          "pdm:EDMDStratumTechnology",
          {},
          x("pdm:TechnologyType", null, "Design"),
          x("pdm:LayerPurpose", null, purpose),
          x("pdm:LayerPositionType", null, position),
        );
        this.shared.set(`stt:${purpose}:${position}`, stt);
      }
      shape = this.add(
        "ST",
        "foundation:Stratum",
        "pdm:EDMDStratum",
        {},
        ses.map((s) => x("pdm:ShapeElement", null, s)),
        x("pdm:StratumTechnology", null, stt),
        x("pdm:StratumType", null, "DesignLayerStratum"),
        x("pdm:StratumSurfaceDesignation", null, c.layer.startsWith("B.") ? "SecondarySurface" : "PrimarySurface"),
      );
    }
    const g = this.single({ ...t, number: `${t.number}/shape` }, shape, { description: editable ? "COPPER AREA GEOMETRY" : "COPPER GEOMETRY" });
    const instanceId = editable ? undefined : this.id("II");
    const props = [
      up("SIDE", sideOfLayer(c.layer)),
      up("MAPPED_LAYER", mappedLayer(c.layer)),
      up("KICAD_LAYER", c.layer),
      net !== undefined && up("NET", net),
      up("KIID", c.kiid),
      up("KICAD_CLASS", c.class),
      c.class === "PCB_TRACK" || c.class === "PCB_ARC" ? up("THICKNESS", fmt(mmOf(c.width))) : null,
      !editable && up("KICAD_READONLY", "true"),
    ].filter((p): p is X => !!p);
    const inst = this.instance({ name, instanceName: key, props, item: g, id: instanceId });
    if (instanceId) this.readOnly(instanceId);
    this.assembly(t, {
      key: fill ? key : `copper:${c.kiid}@${c.layer}`,
      geometryType,
      name,
      instances: [inst],
      baseline,
      changed,
      assembleTo: this.target === "4.5" ? c.layer : undefined,
    });
    return [{ tuple: t, names: [key] }];
  }

  /** A keepout (ref §4.5): 4.5, one item with a Purpose per flag; 3.0, one item per purpose, Number
   *  "<key>#<Purpose>". */
  keepout(t: Tuple, k: Keepout, baseline: boolean, changed: boolean): Top[] {
    const key = `keepout:${k.kiid}`;
    const side = sideOfLayers(k.layers);
    // Heights: zero at the surface the keepout is on means "unbounded away from it" (ref §4.5); both: the board
    const [lo, hi] = !this.zKnown ? [undefined, undefined] : side === "TOP" ? [this.T, this.T] : side === "BOTTOM" ? [0, 0] : [0, this.T];
    const groups = this.target === "4.5" ? [purposesOf(k)] : purposesOf(k).map((p) => [p]);
    const tops: Top[] = [];
    for (const purposes of groups) {
      const suffix = this.target === "3.0" ? `#${purposes[0][1]}` : "";
      const tt = { ...t, number: `${t.number}${suffix}` };
      const ses = this.regionElements([[pathToLoop(k.outline.outer), ...k.outline.holes.map(pathToLoop)]], lo, hi);
      const shape = this.add(
        "KO",
        "foundation:KeepOut",
        "pdm:EDMDKeepOut",
        {},
        ses.map((s) => x("pdm:ShapeElement", null, s)),
        purposes.map((p) => x("pdm:Purpose", null, p[1])),
      );
      const g = this.single({ ...tt, number: `${tt.number}/shape` }, shape, { description: `${purposes[0][3]} GEOMETRY` });
      const props = [
        up("TYPE", purposes[0][3]),
        up("SIDE", side),
        up("KICAD_LAYERS", k.layers.join(",")),
        up("KIID", k.kiid),
        k.name ? up("KICAD_NAME", k.name) : null,
      ].filter((p): p is X => !!p);
      const inst = this.instance({ name: k.name || "Keepout", instanceName: `${key}${suffix}`, props, item: g });
      this.assembly(tt, { key, geometryType: purposes[0][2], name: k.name || "Keepout", instances: [inst], baseline, changed });
      tops.push({ tuple: tt, names: [`${key}${suffix}`] });
    }
    return tops;
  }

  object(o: McadObject, t: Tuple, model: McadModel, baseline: boolean, changed: boolean): Top[] {
    switch (o.kind) {
      case "board":
        return this.board(
          t,
          { ...model, board: { ...model.board, thickness: o.value.thickness, outline: o.value.outline }, stackup: o.value.stackup },
          baseline,
          changed,
        );
      case "component":
        return this.component(t, o.value, baseline, changed);
      case "hole":
        return this.hole(t, o.value, baseline, changed);
      case "copper":
        return this.copper(t, o.value, baseline, changed);
      case "keepout":
        return this.keepout(t, o.value, baseline, changed);
    }
  }
}

/** The top-level items an object writes as, without writing it (for a deletion's DeletedInstanceNames). */
function topsOf(o: McadObject, t: Tuple, target: IdxTarget): Top[] {
  switch (o.kind) {
    case "board": {
      const tops: Top[] = [{ tuple: t, names: ["BoardOutline"] }];
      if (target === "4.5") {
        tops.push({ tuple: { ...t, scope: SCOPE, number: "stackup" }, names: o.value.stackup.map(layerName) });
        for (const l of o.value.stackup) tops.push({ tuple: { ...t, scope: SCOPE, number: `layer:${layerName(l)}` }, names: [] });
      }
      return tops;
    }
    case "component":
      return [{ tuple: t, names: [o.value.ref] }];
    case "hole":
      return [{ tuple: t, names: [`hole:${o.value.kiid}`] }];
    case "copper":
      return o.value.class === "PCB_VIA" ? [] : [{ tuple: t, names: [`copper:${o.value.kiid}@${o.value.layer}`] }];
    case "keepout": {
      const key = `keepout:${o.value.kiid}`;
      if (target === "4.5") return [{ tuple: t, names: [key] }];
      return purposesOf(o.value).map((p) => ({ tuple: { ...t, number: `${t.number}#${p[1]}` }, names: [`${key}#${p[1]}`] }));
    }
  }
}

const NS_PACKAGES: [string, string][] = [
  ["foundation", "foundation"],
  ["pdm", "pdm"],
  ["d2", "geometry.d2"],
  ["property", "property"],
  ["computational", "computational"],
  ["administration", "administration"],
];

const iso = (ms: number) => new Date(ms).toISOString();

/** A whole data set (ref §1): header, body, one process instruction. */
function document(w: Writer, ctx: WriteContext, o: { description: string; created?: string; modified?: string; selfContained: boolean; pi: X }): string {
  // 3.0 namespaces for CircuitWorks; 4.0 is what the 4.5 XSDs declare (ref §1.1)
  const v = w.target === "3.0" ? "3.0" : "4.0";
  const ns: Record<string, string> = {};
  for (const [p, pkg] of NS_PACKAGES) ns[`xmlns:${p}`] = `http://www.prostep.org/ecad-mcad/edmd/${v}/${pkg}`;
  ns["xmlns:xsi"] = "http://www.w3.org/2001/XMLSchema-instance";
  const header = x(
    "foundation:Header",
    { "xsi:type": "foundation:EDMDHeader" },
    x("foundation:Description", null, o.description),
    up("IDX_VERSION", w.target),
    x("foundation:CreatorName", null, ctx.by),
    x("foundation:CreatorCompany", null),
    x("foundation:CreatorSystem", null, "SharedCopper"),
    x("foundation:PostProcessor", null, "SharedCopper"),
    x("foundation:PostProcessorVersion", null, "1"),
    x("foundation:System", null, SCOPE),
    x("foundation:Creator", null, "P1"),
    o.created && x("foundation:CreationDateTime", null, o.created),
    o.modified && x("foundation:ModifiedDateTime", null, o.modified),
    x("foundation:GlobalUnitLength", null, "UNIT_MM"),
    x("foundation:IsSelfContained", null, o.selfContained ? "true" : "false"),
  );
  const support = [
    ...[...w.scopes]
      .sort((a, b) => (a === SCOPE ? -1 : b === SCOPE ? 1 : a < b ? -1 : a > b ? 1 : 0))
      .map((s) => x("foundation:System", { id: s, "xsi:type": "foundation:EDMDSystem" }, x("foundation:GlobalName", null, s === SCOPE ? "SharedCopper" : s))),
    x("foundation:Person", { id: "P1", "xsi:type": "administration:EDMDPerson" }, x("administration:SurName", null, ctx.by)),
    x("foundation:UnitLength", { id: "UNIT_MM", "xsi:type": "property:EDMDUnitLength" }, x("property:Fundamental", null, "mm")),
  ];
  const root = x("foundation:EDMDDataSet", ns, header, x("foundation:Body", { "xsi:type": "foundation:EDMDDataSetBody" }, support, w.body, w.roles), o.pi);
  const out = ['<?xml version="1.0" encoding="UTF-8"?>'];
  serialize(root, "", out);
  return `${out.join("\n")}\n`;
}

/** An object's identifier: the one the peer knows (ctx.ids), else ours. */
function baseTuple(ctx: WriteContext, key: string): Tuple {
  const known = ctx.ids.get(key);
  return known ? tupleOf(known.external) : { scope: SCOPE, number: key, version: "1", revision: "0" };
}

function writeBaseline(target: IdxTarget, model: McadModel, ctx: WriteContext): string {
  const w = new Writer(target, model);
  for (const [key, o] of objectsOf(model)) {
    if (isViaCopper(o)) continue;
    const known = ctx.ids.get(key);
    // A baseline restates everything; a known object gets a new state (ref §9.3 MUST 8: a tuple is immutable)
    const sequence = known ? known.sequence + 1 : 0;
    const t = { ...baseTuple(ctx, key), sequence: String(sequence) };
    w.object(o, t, model, true, false);
    ctx.ids.set(key, { external: externalOf(t), sequence });
  }
  // Zone fills: what the copper looks like, read-only, baselines only (ref §4.6)
  for (const c of model.copper)
    if (c.class === "ZONE" && c.fill.length)
      w.copper(
        {
          scope: SCOPE,
          number: `fill:${c.kiid}@${c.layer}`,
          version: "1",
          revision: "0",
          sequence: String(ctx.ids.get(`copper:${c.kiid}@${c.layer}`)?.sequence ?? 0),
        },
        c,
        true,
        false,
        true,
      );
  const at = iso(ctx.at);
  return document(w, ctx, {
    description: `${ctx.board.name} (SharedCopper baseline)`,
    created: iso(ctx.created),
    modified: at,
    selfContained: true,
    pi: x("foundation:ProcessInstruction", { "xsi:type": "computational:EDMDProcessInstructionSendInformation" }),
  });
}

/** The model a change's objects are written against: the board's thickness and stackup from the change itself
 *  when it is the board, else from what any object carries (holes and copper only need z ranges). */
function modelFor(changes: ObjectChange[]): McadModel {
  const board = changes.find((c) => c.now.kind === "board")?.now;
  const components = changes
    .flatMap((c) => [c.now, c.before])
    .filter((o): o is Extract<McadObject, { kind: "component" }> => o?.kind === "component")
    .map((o) => o.value);
  return {
    board:
      board?.kind === "board"
        ? { thickness: board.value.thickness, outline: board.value.outline, valid: true, edgeItems: [] }
        : { thickness: 0, outline: [], valid: true, edgeItems: [] },
    stackup: board?.kind === "board" ? board.value.stackup : [],
    components,
    holes: [],
    copper: [],
    keepouts: [],
  };
}

function writeProposal(target: IdxTarget, changes: ObjectChange[], ctx: WriteContext): { id: string; text: string } {
  const m = ctx.model ?? modelFor(changes);
  const w = new Writer(target, m);
  const transactions: X[] = [];
  for (const c of changes) {
    const key = keyOf(c.now);
    if (isViaCopper(c.now)) continue; // a via is its hole (ref §4.7)
    const known = ctx.ids.get(key);
    const base = baseTuple(ctx, key);
    // The peer has a state of the object (a predecessor) unless SharedCopper is adding it now
    const hasPred = c.change !== "added" || !!known;
    const old = known?.sequence ?? 0;
    const sequence = hasPred ? old + 1 : 0;
    const t = { ...base, sequence: String(sequence) };
    const before = !hasPred ? [] : topsOf(c.before ?? c.now, { ...base, sequence: String(old) }, target);
    const now = c.change === "removed" ? [] : w.object(c.now, t, m, false, true);
    const items: X[] = [];
    for (const top of now) {
      const prev = hasPred ? before.find((b) => b.tuple.number === top.tuple.number && b.tuple.scope === top.tuple.scope) : undefined;
      const gone = prev ? prev.names.filter((n) => !top.names.includes(n)) : [];
      items.push(
        x(
          "computational:Change",
          null,
          ident(top.tuple, "computational:NewItem"),
          prev && ident(prev.tuple, "computational:PredecessorItem"),
          gone.map((n) => ename("computational:DeletedInstanceName", n, prev!.tuple.scope)),
        ),
      );
    }
    // Deleted: the next state with no instances, naming what it removes (ref §5.1)
    for (const prev of before) {
      if (now.some((top) => top.tuple.number === prev.tuple.number && top.tuple.scope === prev.tuple.scope)) continue;
      const next = { ...prev.tuple, sequence: String(sequence) };
      w.emptyAssembly(next, key);
      items.push(
        x(
          "computational:Change",
          null,
          ident(next, "computational:NewItem"),
          ident(prev.tuple, "computational:PredecessorItem"),
          prev.names.map((n) => ename("computational:DeletedInstanceName", n, prev.tuple.scope)),
        ),
      );
    }
    if (!items.length) continue;
    ctx.ids.set(key, { external: externalOf(base), sequence });
    // One transaction per object: accepted or rejected whole (ref §5.1)
    transactions.push(x("computational:Changes", { "xsi:type": "computational:EDMDTransaction" }, items));
  }
  const at = iso(ctx.at);
  const text = document(w, ctx, {
    description: ctx.comment ?? `${ctx.board.name} (SharedCopper change)`,
    created: iso(ctx.created),
    modified: at,
    selfContained: true,
    pi: x(
      "foundation:ProcessInstruction",
      { "xsi:type": "computational:EDMDProcessInstructionSendChanges" },
      x("computational:Actor", null, "P1"),
      transactions,
    ),
  });
  // The proposal's id is its ModifiedDateTime: a response copies it (ref §5.3)
  return { id: at, text };
}

// ---- XML in: a lenient tree, by local name

interface N {
  tag: string;
  at: Record<string, string>;
  kids: N[];
  text: string;
}

const local = (q: string) => q.slice(q.indexOf(":") + 1);

function parseXml(text: string): N[] {
  const parser = new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: "",
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: true,
    ignoreDeclaration: true,
    ignorePiTags: true,
  });
  const conv = (list: unknown[]): N[] => {
    const out: N[] = [];
    for (const o of list as Record<string, unknown>[]) {
      const tag = Object.keys(o).find((k) => k !== ":@" && k !== "#text");
      if (!tag) continue;
      const raw = (o[":@"] ?? {}) as Record<string, unknown>;
      const at: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw)) at[local(k)] = String(v);
      const kids = (o[tag] ?? []) as Record<string, unknown>[];
      const text = kids
        .filter((k) => "#text" in k)
        .map((k) => String(k["#text"]))
        .join("");
      out.push({ tag: local(tag), at, kids: conv(kids), text: text.trim() });
    }
    return out;
  };
  return conv(parser.parse(text) as unknown[]);
}

const kid = (n: N | undefined, tag: string) => n?.kids.find((k) => k.tag === tag);
const kids = (n: N | undefined, tag: string) => n?.kids.filter((k) => k.tag === tag) ?? [];
const txt = (n: N | undefined, tag: string) => kid(n, tag)?.text;

const UNITS: Record<string, number> = {
  mm: 1,
  in: 25.4,
  m: 1000,
  ft: 304.8,
  mil: 0.0254,
  microinch: 0.0000254,
  cm: 10,
  micrometre: 0.001,
  micrometer: 0.001,
  um: 0.001,
};

interface Change {
  newItem: Tuple;
  pred?: Tuple;
  deleted: string[];
  description?: string;
}

interface Geometry {
  solids: Loop[];
  cuts: Loop[];
  bounds?: [number, number];
}

/** A parsed IDX file, indexed (ref §9.2: lenient, by local name, any order). */
class Doc {
  readonly header?: N;
  readonly body: N;
  readonly pis: N[];
  private readonly byId = new Map<string, N>();
  private readonly unit: number;

  constructor(text: string) {
    const top = parseXml(text);
    const root = top.find((n) => n.tag === "EDMDDataSet");
    // A fragment (one Item, say) is taken as a body of its own
    this.body = kid(root, "Body") ?? { tag: "Body", at: {}, kids: root ? [] : top, text: "" };
    this.header = kid(root, "Header");
    this.pis = kids(root, "ProcessInstruction");
    for (const n of this.body.kids) if (n.at.id) this.byId.set(n.at.id, n);
    this.unit = this.unitOf(txt(this.header, "GlobalUnitLength")) ?? 1;
  }

  ref(id: string | undefined) {
    return id ? this.byId.get(id.trim()) : undefined;
  }

  private unitOf(id: string | undefined): number | undefined {
    const f = txt(this.ref(id), "Fundamental");
    return f ? UNITS[f.trim()] : undefined;
  }

  /** A number: a property's Value, else the element's own text. */
  num(n: N | undefined): number | undefined {
    if (!n) return undefined;
    const t = kid(n, "Value")?.text ?? n.text;
    if (!t) return undefined;
    const v = Number(t);
    return Number.isFinite(v) ? v : undefined;
  }

  /** A length in mm: honours a per-value Unit (ref §6.2). */
  len(n: N | undefined): number | undefined {
    const v = this.num(n);
    return v === undefined ? undefined : v * (this.unitOf(txt(n, "Unit")) ?? this.unit);
  }

  /** UserProperties by name: the Key's ObjectName, or its SystemScope when the two are swapped (ref §7.1). */
  props(...ns: (N | undefined)[]): Map<string, { v: string; n: N }> {
    const out = new Map<string, { v: string; n: N }>();
    for (const n of ns)
      for (const p of kids(n, "UserProperty")) {
        const key = kid(p, "Key");
        const v = { v: kid(p, "Value")?.text ?? "", n: p };
        for (const name of [txt(key, "ObjectName"), txt(key, "SystemScope")]) if (name && !out.has(name)) out.set(name, v);
      }
    return out;
  }

  propLen(p: { v: string; n: N } | undefined): number | undefined {
    if (!p) return undefined;
    const v = Number(p.v);
    return Number.isFinite(v) ? v * (this.unitOf(txt(p.n, "Unit")) ?? this.unit) : undefined;
  }

  point(id: string | undefined): Pt | undefined {
    const n = this.ref(id);
    const px = this.len(kid(n, "X"));
    const py = this.len(kid(n, "Y"));
    return px === undefined || py === undefined ? undefined : { x: px, y: py };
  }

  transform(t: N | undefined): Affine {
    if (!t) return IDENTITY;
    const v = (tag: string) => this.num(kid(t, tag)) ?? 0;
    const m = { xx: v("xx"), xy: v("xy"), yx: v("yx"), yy: v("yy"), tx: this.len(kid(t, "tx")) ?? 0, ty: this.len(kid(t, "ty")) ?? 0 };
    // The layers sample writes all-zero matrices: identity (ref §3.4)
    if (!m.xx && !m.xy && !m.yx && !m.yy) return { ...IDENTITY, tx: m.tx, ty: m.ty };
    return m;
  }

  /** A curve's segments, closed circles and whether it is a thickness (open) path (ref §3.5). */
  private curve(n: N | undefined, segs: Seg[], circles: Loop[], depth = 0): boolean {
    if (!n || depth > 8) return false;
    const thick = (this.len(kid(n, "Thickness")) ?? 0) > 0;
    switch (n.tag) {
      case "PolyLine": {
        const pts = kids(n, "Point")
          .map((p) => this.point(p.text))
          .filter((p): p is Pt => !!p);
        if (!thick) for (let i = 1; i < pts.length; i++) segs.push({ a: pts[i - 1], b: pts[i], sweep: 0 });
        return thick;
      }
      case "Line": {
        const a = this.point(txt(n, "Point"));
        const b = this.point(txt(n, "Point2") ?? txt(n, "EndPoint"));
        if (a && b && !thick) segs.push({ a, b, sweep: 0 });
        return thick;
      }
      case "Arc": {
        const a = this.point(txt(n, "StartPoint"));
        const b = this.point(txt(n, "EndPoint"));
        const sweep = this.num(kid(n, "IncludeAngle")) ?? 0;
        if (!a || !b || thick) return thick;
        // 360: a full circle about StartPoint through EndPoint (geometry.d2 docs, ref §6.3)
        if (Math.abs(sweep) >= 360 - 1e-9) circles.push({ circle: { c: a, r: Math.hypot(b.x - a.x, b.y - a.y) } });
        else segs.push({ a, b, sweep });
        return false;
      }
      case "CircleCenter": {
        const c = this.point(txt(n, "Center"));
        const d = this.len(kid(n, "Diameter"));
        if (c && d && !thick) circles.push({ circle: { c, r: d / 2 } });
        return thick;
      }
      case "Circle3Point": {
        const [p1, p2, p3] = ["P1", "P2", "P3"].map((t) => this.point(txt(n, t)));
        if (!p1 || !p2 || !p3 || thick) return thick;
        const s = sweepThrough(p1, p2, p3);
        if (!s) return false;
        const o = arcCentre({ a: p1, b: p3, sweep: s });
        circles.push({ circle: { c: o, r: Math.hypot(p1.x - o.x, p1.y - o.y) } });
        return false;
      }
      case "CompositeCurve": {
        const mine: Seg[] = [];
        let open = thick;
        for (const c of kids(n, "Curve")) open = this.curve(this.ref(c.text), mine, circles, depth + 1) || open;
        if (!open) segs.push(...mine);
        return open;
      }
      default:
        return false;
    }
  }

  /** A CurveSet2d's closed loops (ref §6.3: chained end to end; several loops are several regions). */
  loops(cs: N | undefined): Loop[] {
    const segs: Seg[] = [];
    const circles: Loop[] = [];
    for (const e of kids(cs, "DetailedGeometricModelElement")) this.curve(this.ref(e.text), segs, circles);
    return [...circles, ...chain(segs)];
  }

  /** The third object (Stratum, KeepOut, ...) and shape elements of a single item; the simplified hierarchy's
   *  Shape names a ShapeElement directly (ref §3.1). */
  shapeOf(single: N | undefined): { third?: N; elements: N[] } {
    const shape = this.ref(txt(single, "Shape"));
    if (!shape) return { elements: [] };
    if (shape.tag === "ShapeElement") return { elements: [shape] };
    if (shape.tag === "CurveSet2d")
      return { elements: [{ tag: "ShapeElement", at: {}, kids: [{ tag: "DefiningShape", at: {}, kids: [], text: shape.at.id ?? "" }], text: "" }] };
    return {
      third: shape,
      elements: kids(shape, "ShapeElement")
        .map((s) => this.ref(s.text))
        .filter((s): s is N => !!s),
    };
  }

  /** An assembly's geometry on the board: every instance's shape, placed (ref §9.2: always compose the transform
   *  with the geometry). */
  geometry(item: N, outer: Affine = IDENTITY, depth = 0): Geometry {
    const g: Geometry = { solids: [], cuts: [] };
    if (depth > 4) return g;
    const compose = (a: Affine, b: Affine): Affine => ({
      xx: a.xx * b.xx + a.xy * b.yx,
      xy: a.xx * b.xy + a.xy * b.yy,
      yx: a.yx * b.xx + a.yy * b.yx,
      yy: a.yx * b.xy + a.yy * b.yy,
      tx: a.xx * b.tx + a.xy * b.ty + a.tx,
      ty: a.yx * b.tx + a.yy * b.ty + a.ty,
    });
    const add = (single: N | undefined, m: Affine) => {
      for (const se of this.shapeOf(single).elements) {
        const cs = this.ref(txt(se, "DefiningShape"));
        const lo = this.len(kid(cs, "LowerBound"));
        const hi = this.len(kid(cs, "UpperBound"));
        const inverted = txt(se, "Inverted") === "true";
        if (!g.bounds && !inverted && lo !== undefined && hi !== undefined) g.bounds = [lo, hi];
        for (const l of this.loops(cs)) (inverted ? g.cuts : g.solids).push(transformed(l, m));
      }
    };
    const instances = kids(item, "ItemInstance");
    if (!instances.length) add(item, outer);
    for (const inst of instances) {
      const target = this.ref(txt(inst, "Item"));
      const m = compose(outer, this.transform(kid(inst, "Transformation")));
      if (txt(target, "ItemType") === "assembly") {
        const sub = this.geometry(target!, m, depth + 1);
        g.solids.push(...sub.solids);
        g.cuts.push(...sub.cuts);
        g.bounds ??= sub.bounds;
      } else add(target, m);
    }
    return g;
  }

  items(): N[] {
    return kids(this.body, "Item");
  }

  identifier(n: N | undefined): Tuple | undefined {
    const num = txt(n, "Number");
    if (!n || num === undefined) return undefined;
    return {
      scope: txt(n, "SystemScope") ?? "",
      number: num,
      version: txt(n, "Version") ?? "",
      revision: txt(n, "Revision") ?? "",
      sequence: txt(n, "Sequence") ?? "",
    };
  }

  /** The Body item a NewItem names (assemblies first; a single item stands for the assembly that instances it). */
  findItem(t: Tuple): N | undefined {
    const same = (n: N) => {
      const i = this.identifier(kid(n, "Identifier"));
      return !!i && i.scope === t.scope && i.number === t.number && i.version === t.version && i.revision === t.revision && i.sequence === (t.sequence ?? "");
    };
    const all = this.items().filter(same);
    const item = all.find((n) => txt(n, "ItemType") === "assembly") ?? all[0];
    if (item && txt(item, "ItemType") === "single" && item.at.id)
      return this.items().find((a) => kids(a, "ItemInstance").some((i) => txt(i, "Item") === item.at.id)) ?? item;
    return item;
  }

  transactions(): { description?: string; changes: Change[] }[] {
    return this.pis.flatMap((pi) =>
      kids(pi, "Changes").map((cs) => ({
        description: txt(cs, "Description"),
        changes: kids(cs, "Change")
          .map((c): Change | null => {
            const newItem = this.identifier(kid(c, "NewItem"));
            if (!newItem) return null;
            return {
              newItem,
              pred: this.identifier(kid(c, "PredecessorItem")),
              deleted: kids(c, "DeletedInstanceName").map((d) => txt(d, "ObjectName") ?? d.text),
              description: txt(c, "Description"),
            };
          })
          .filter((c): c is Change => !!c),
      })),
    );
  }
}

type Kind = "board" | "component" | "hole" | "copperArea" | "copperOther" | "keepout" | "keepin" | "stackup" | "layer" | "other";

/** What an assembly item is: its GeometryType, else the 3.0 properties, else its third object (ref §3.6, §4). */
function classify(d: Doc, item: N): Kind {
  const gt = (item.at.geometryType ?? item.at.GeometryType ?? "").toUpperCase();
  const inst = kid(item, "ItemInstance");
  const props = d.props(item, inst);
  if (gt === "BOARD_OUTLINE" || props.get("TYPE")?.v.toUpperCase() === "BOARDOUTLINE") return "board";
  if (gt.startsWith("COMPONENT")) return "component";
  if (gt.startsWith("HOLE_") || gt === "VIA" || gt === "FILLED_VIA") return "hole";
  if (gt === "COPPER_AREA") return "copperArea";
  if (gt === "COPPER_PAD" || gt === "COPPER_TRACE") return "copperOther";
  if (gt.startsWith("KEEPOUT_")) return "keepout";
  if (gt.startsWith("KEEPIN_")) return "keepin";
  if (gt === "LAYER_STACKUP") return "stackup";
  if (gt.startsWith("LAYER_")) return "layer";
  const single = d.ref(txt(inst, "Item"));
  const { third } = d.shapeOf(single);
  switch (third?.tag) {
    case "AssemblyComponent":
      return "component";
    case "InterStratumFeature":
      return "hole";
    case "KeepOut":
      return "keepout";
    case "KeepIn":
      return "keepin";
    case "Stratum": {
      const purpose = txt(d.ref(txt(third, "StratumTechnology")), "LayerPurpose");
      if (purpose === "PowerOrGround") return "copperArea";
      if (purpose) return "copperOther";
      return "board";
    }
    case "FunctionalItemShape": {
      const layer = props.get("MAPPED_LAYER")?.v ?? txt(kid(inst, "InstanceUserAreaLayerName"), "ObjectName");
      return txt(third, "FunctionalItemShapeType") === "UserArea" && kicadLayer(layer) ? "copperArea" : "other";
    }
  }
  return "other";
}

/** The net a copper item names: the NET property, else NET=(name) in a ShapeElement Description (ref §7.3). */
function netOf(d: Doc, item: N): string | undefined {
  const inst = kid(item, "ItemInstance");
  const p = d.props(item, inst).get("NET");
  if (p) return p.v.replace(/^\(?"?|"?\)?$/g, "");
  const { elements } = d.shapeOf(d.ref(txt(inst, "Item")));
  for (const se of elements) {
    const m = /NET=\(?"?([^)",]*)/.exec(txt(se, "Description") ?? "");
    if (m) return m[1];
  }
  return undefined;
}

/** The copper layer an item is on (ref §7.2): ours, then AssembleToName, InstanceUserAreaLayerName, MAPPED_LAYER. */
function layerOf(d: Doc, item: N): string | undefined {
  const inst = kid(item, "ItemInstance");
  const props = d.props(item, inst);
  return (
    kicadLayer(props.get("KICAD_LAYER")?.v) ??
    kicadLayer(txt(kid(item, "AssembleToName"), "ObjectName")) ??
    kicadLayer(txt(kid(inst, "InstanceUserAreaLayerName"), "ObjectName")) ??
    kicadLayer(props.get("MAPPED_LAYER")?.v)
  );
}

/** The board outline of any IDX file (baselines; tests and diagnostics), or null when it has none. */
export function readBoardOutline(text: string): { outline: Region[]; thickness?: number } | null {
  const d = new Doc(text);
  const board = d.items().find((i) => txt(i, "ItemType") === "assembly" && classify(d, i) === "board");
  if (!board) return null;
  const g = d.geometry(board);
  const t = d.propLen(d.props(board, kid(board, "ItemInstance")).get("THICKNESS")) ?? (g.bounds ? Math.abs(g.bounds[1] - g.bounds[0]) : undefined);
  return { outline: regionsOf(g.solids, g.cuts), thickness: t };
}

/** What a format needs to answer a proposal it read (ReadProposal.echo): the header times to copy and, per
 *  transaction, each IDX Change and the change id it was read as (ref §5.3). */
interface IdxEcho {
  created?: string;
  modified?: string;
  transactions: { description?: string; changes: { id: string; newItem: Tuple; pred?: Tuple; deleted: string[]; name?: string }[] }[];
}

const COMPONENTS_FROM_SCHEMATIC = "components come from the schematic: add or remove them in SharedCopper";
const READONLY_COPPER = "tracks, pads, vias and zone fills are read-only in MCAD";

function readProposalIdx(text: string, ids: Map<string, string>, model: McadModel): ReadProposal {
  const d = new Doc(text);
  const objects = objectsOf(model);
  const created = txt(d.header, "CreationDateTime");
  const modified = txt(d.header, "ModifiedDateTime");
  const proposal: ReadProposal & { echo: IdxEcho } = {
    id: modified ?? created ?? `sha1:${createHash("sha1").update(text).digest("hex").slice(0, 16)}`,
    changes: [],
    refused: [],
    echo: { created, modified, transactions: [] },
  };
  const byKey = new Map<string, string>();
  for (const [external, key] of ids) if (!byKey.has(key)) byKey.set(key, external);
  /** The object an identifier names: the ids table, else our own Number (ref §2.2). */
  const resolve = (t: Tuple): string | undefined => {
    const k = ids.get(externalOf(t)) ?? ids.get(externalOf({ ...t, number: stripSuffix(t.number) }));
    if (k) return k;
    const n = stripSuffix(t.number);
    return t.scope === SCOPE && (OBJECT_KEY.test(n) || READONLY_KEY.test(n)) ? n : undefined;
  };
  const used = new Set<string>();
  const uniqueId = (t: Tuple) => {
    let id = changeIdOf(t);
    for (let i = 2; used.has(id); i++) id = `${changeIdOf(t)}#${i}`;
    used.add(id);
    return id;
  };

  // The person's note: the header's Description (unless SharedCopper wrote it), else the transactions' own
  const note = txt(d.header, "Description")?.trim();
  const notes = [...new Set(d.transactions().map((t) => t.description?.trim()).filter((t): t is string => !!t))];
  const comment = note && !/\(SharedCopper [a-z]+\)$/.test(note) ? note : notes.join("; ");
  if (comment) proposal.comment = comment;

  d.transactions().forEach((tr, ti) => {
    const group = String(ti);
    const echo: IdxEcho["transactions"][number] = { description: tr.description, changes: [] };
    proposal.echo.transactions.push(echo);
    // Changes for the same object in one transaction are read as one (3.0 keepouts: an item per purpose)
    const entries: { key?: string; changes: Change[]; unknownPred: boolean }[] = [];
    for (const ch of tr.changes) {
      let key: string | undefined;
      let unknownPred = false;
      if (ch.pred) {
        key = resolve(ch.pred);
        unknownPred = !key;
      } else {
        const k = resolve(ch.newItem);
        // A NewItem in our scope with no predecessor is ours only if the board has it (else it is new)
        if (k && (objects.has(k) || READONLY_KEY.test(k))) key = k;
      }
      const same = key && entries.find((e) => e.key === key && key.startsWith("keepout:"));
      if (same) same.changes.push(ch);
      else entries.push({ key, changes: [ch], unknownPred });
    }
    // An unchanged stackup sent along with the board (our proposals do) is not a change: it is answered with
    // the transaction's other changes
    const along = entries.filter((e) => (e.key === "stackup" || e.key?.startsWith("layer:")) && stackupUnchanged(d, e.changes[0], model));
    const rest = entries.filter((e) => !along.includes(e));
    const lead = rest.length ? rest : along.slice(0, 1);
    for (const e of along.filter((a) => !lead.includes(a)))
      for (const ch of e.changes) echo.changes.push({ id: "", newItem: ch.newItem, pred: ch.pred, deleted: ch.deleted, name: ch.description });
    for (const e of lead) {
      const id = uniqueId(e.changes[0].newItem);
      for (const ch of e.changes) echo.changes.push({ id, newItem: ch.newItem, pred: ch.pred, deleted: ch.deleted, name: ch.description });
      for (const c of echo.changes) if (!c.id) c.id = id;
      const r = interpret(d, e, objects, model);
      const external = e.key
        ? (byKey.get(e.key) ?? externalOf({ scope: SCOPE, number: e.key, version: "1", revision: "0" }))
        : externalOf(e.changes[0].newItem);
      if ("why" in r) proposal.refused.push({ id, what: r.what, why: r.why });
      else {
        const sequence = Number(e.changes[0].newItem.sequence);
        proposal.changes.push({ change: { ...r.change, id } as McadChange, external, ...(Number.isFinite(sequence) ? { sequence } : {}), object: e.key, what: r.what, group } satisfies ReadChange);
      }
    }
  });
  return proposal;
}

/** Whether a stackup or layer item in a change says what the board has: the same layers, in order, at the same z
 *  (bounds on the stackup's instances first, then on the layer items, ref §4.2). */
function stackupUnchanged(d: Doc, ch: Change, model: McadModel): boolean {
  const item = d.findItem(ch.newItem);
  if (!item) return false;
  const z = zRanges(model);
  const same = (name: string, ...ns: (N | undefined)[]) => {
    const want = z.get(name);
    const p = d.props(...ns);
    const lo = d.propLen(p.get("LowerBound"));
    const hi = d.propLen(p.get("UpperBound"));
    return !!want && lo !== undefined && hi !== undefined && Math.abs(lo - want[0]) <= 1e-4 && Math.abs(hi - want[1]) <= 1e-4;
  };
  const insts = kids(item, "ItemInstance");
  if (!insts.length) return same(txt(item, "Name") ?? "", item);
  const names = insts.map((i) => txt(kid(i, "InstanceName"), "ObjectName") ?? "");
  const layers = model.stackup.map(layerName);
  return names.length === layers.length && names.every((nm, k) => nm === layers[k] && same(nm, insts[k]));
}

type Interpreted = { change: DistributiveOmit<McadChange, "id">; what: string } | { what: string; why: string };
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** An object as the review list names it ("U3", "track on F.Cu"). */
function describe(o: McadObject, model: McadModel): string {
  switch (o.kind) {
    case "board":
      return "board";
    case "component":
      return o.value.ref;
    case "hole": {
      const owner = o.value.owner;
      return o.value.kind === "via" ? "via hole" : `hole of ${model.components.find((c) => c.kiid === owner)?.ref ?? "a footprint"}`;
    }
    case "copper": {
      const c = o.value;
      const noun =
        c.class === "ZONE"
          ? "zone"
          : c.class === "PCB_SHAPE"
            ? "copper area"
            : c.class === "PAD"
              ? `pad ${c.name}`
              : c.class.replace(/^PCB_/, "").toLowerCase();
      return `${noun} on ${c.layer}`;
    }
    case "keepout":
      return `keepout${o.value.name ? ` ${o.value.name}` : ""}`;
  }
}

/** One object's change as a core change, or why SharedCopper refuses it. */
function interpret(d: Doc, e: { key?: string; changes: Change[]; unknownPred: boolean }, objects: Map<string, McadObject>, model: McadModel): Interpreted {
  const ch = e.changes[0];
  const item = d.findItem(ch.newItem);
  const o = e.key ? objects.get(e.key) : undefined;
  const kind: Kind = e.key
    ? e.key === "board"
      ? "board"
      : e.key.startsWith("component:")
        ? "component"
        : e.key.startsWith("hole:")
          ? "hole"
          : e.key.startsWith("keepout:")
            ? "keepout"
            : e.key.startsWith("copper:")
              ? o?.kind === "copper" && !(o.value.editable && (o.value.class === "ZONE" || o.value.class === "PCB_SHAPE"))
                ? "copperOther"
                : "copperArea"
              : e.key === "stackup"
                ? "stackup"
                : e.key.startsWith("layer:")
                  ? "layer"
                  : "copperOther"
    : item
      ? classify(d, item)
      : "other";
  // Deleted: no item, or one with no instances (ref §5.1; layer items never have any)
  const removed = !item || (!kids(item, "ItemInstance").length && kind !== "layer" && (ch.deleted.length > 0 || !!ch.pred));
  const verb = removed ? "Remove" : e.key ? "Change" : "New";
  const name = o ? describe(o, model) : item ? (txt(item, "Name") ?? ch.newItem.number) : ch.newItem.number;
  if (e.unknownPred) return { what: `${verb} ${name}`, why: "the change names an item SharedCopper never sent (unknown predecessor)" };
  const inst = item && kid(item, "ItemInstance");
  const props = item ? d.props(item, inst) : new Map<string, { v: string; n: N }>();
  if (item && props.get("KICAD_READONLY")?.v === "true" && kind !== "board") return { what: `${verb} ${name}`, why: READONLY_COPPER };

  switch (kind) {
    case "board": {
      if (!e.key) return { what: "New board", why: "a design has one board: change its shape instead" };
      if (removed) return { what: "Remove the board", why: "the board can't be removed" };
      const g = d.geometry(item!);
      const outline = regionsOf(g.solids, g.cuts);
      if (!outline.length) return { what: "Change board shape", why: "the board has no closed outline" };
      const thickness = d.propLen(props.get("THICKNESS")) ?? (g.bounds ? Math.abs(g.bounds[1] - g.bounds[0]) : undefined);
      if (thickness !== undefined && thickness > 0 && Math.abs(thickness - mmOf(model.board.thickness)) > 1e-4)
        return { what: "Change board thickness", why: "board thickness is read-only in MCAD: change the stackup in SharedCopper" };
      return { change: { op: "outline", outline }, what: "Change board shape" };
    }
    case "component": {
      const c = o?.kind === "component" ? o.value : undefined;
      const ref = c?.ref ?? txt(inst, "Name") ?? name;
      if (!e.key || removed) return { what: `${removed ? "Remove" : "Add"} ${ref}`, why: COMPONENTS_FROM_SCHEMATIC };
      const m = d.transform(kid(inst, "Transformation"));
      const on = txt(kid(item, "AssembleToName"), "ObjectName") ?? "";
      const { rot, side } = placementOf(m, /^B\.|BOTTOM|SECONDARY/i.test(on));
      const x = nmOf(m.tx);
      const y = nmOf(-m.ty);
      const kiid = e.key.slice("component:".length);
      const moved = !c || c.x !== x || c.y !== y;
      const turned = !c || normalize180(c.rot) !== rot;
      const what = c && c.side !== side ? `Flip ${ref} to the ${side}` : moved && turned ? `Move and rotate ${ref}` : turned ? `Rotate ${ref}` : `Move ${ref}`;
      return { change: { op: "place", kiid, x, y, rot, side }, what };
    }
    case "hole":
      return { what: `${verb} ${o ? name : "hole"}`, why: "holes are read-only in MCAD: they come from footprints and vias" };
    case "copperOther":
      return { what: `${verb} ${name}`, why: READONLY_COPPER };
    case "stackup":
    case "layer":
      return { what: `${verb} ${kind === "stackup" ? "stackup" : name}`, why: "the stackup is read-only in MCAD" };
    case "keepin":
      return { what: `${verb} keep-in area`, why: "keep-in areas don't sync with SharedCopper" };
    case "other":
      return { what: `${verb} ${name}`, why: "SharedCopper doesn't sync this kind of item" };
    case "copperArea": {
      const c = o?.kind === "copper" ? o.value : undefined;
      const keyLayer = e.key ? e.key.slice(e.key.lastIndexOf("@") + 1) : undefined;
      const noun = c?.class === "ZONE" ? "zone" : "copper area";
      if (removed) {
        if (!e.key || !c) return { what: `Remove ${noun}`, why: "no such copper area on the board" };
        if (c.class === "ZONE" && c.layers.length > 1) return { what: `Remove zone on ${c.layer}`, why: "a zone on several layers is removed in SharedCopper" };
        return { change: { op: "remove", kiid: c.kiid }, what: `Remove ${noun} on ${c.layer}` };
      }
      const layer = layerOf(d, item!) ?? keyLayer;
      if (!layer) return { what: `New copper area`, why: "the copper area names no copper layer" };
      const g = d.geometry(item!);
      const regions = regionsOf(g.solids, g.cuts);
      if (regions.length !== 1)
        return { what: `${verb} ${noun} on ${layer}`, why: regions.length ? "a copper area is one closed outline" : "the copper area has no closed outline" };
      const net = netOf(d, item!);
      const kiid = e.key ? e.key.slice("copper:".length, e.key.lastIndexOf("@")) : undefined;
      // No net in the message: the board keeps the area's net (ref §7.3)
      return {
        change: {
          op: "copper",
          ...(kiid ? { kiid } : {}),
          kind: c?.class === "ZONE" ? "zone" : "region",
          layer,
          ...(net !== undefined ? { net } : {}),
          outline: regions[0],
        },
        what: e.key ? `Change ${noun} on ${layer}` : `New copper area on ${layer}`,
      };
    }
    case "keepout": {
      const k = o?.kind === "keepout" ? o.value : undefined;
      const kname = k?.name || props.get("KICAD_NAME")?.v || "";
      const label = `keepout${kname ? ` ${kname}` : ""}`;
      const present = e.changes.map((c) => d.findItem(c.newItem)).filter((i): i is N => !!i && kids(i, "ItemInstance").length > 0);
      if (!present.length) {
        if (!k) return { what: `Remove ${label}`, why: "no such keepout on the board" };
        return { change: { op: "remove", kiid: k.kiid }, what: `Remove ${label}` };
      }
      const main = present[0];
      const g = d.geometry(main);
      const regions = regionsOf(g.solids, g.cuts);
      if (regions.length !== 1)
        return { what: `${verb} ${label}`, why: regions.length ? "a keepout is one closed outline" : "the keepout has no closed outline" };
      // Flags from the Purposes: all of them on one 4.5 item; 3.0's per-purpose items set theirs and clear the
      // ones the change deletes, leaving the rest as they are
      const flags: Partial<Record<Flag, boolean>> = {};
      const perPurpose = e.changes.some((c) => c.newItem.number.includes("#"));
      if (!perPurpose) for (const [flag] of PURPOSES) flags[flag] = false;
      for (const it of present) {
        const third = d.shapeOf(d.ref(txt(kid(it, "ItemInstance"), "Item"))).third;
        const purposes = kids(third, "Purpose").map((p) => p.text);
        const type = d.props(it, kid(it, "ItemInstance")).get("TYPE")?.v.toUpperCase();
        if (!purposes.length && type)
          purposes.push(
            ...PURPOSES.filter((p) => p[3] === type)
              .map((p) => p[1])
              .slice(0, 1),
          );
        for (const p of purposes) for (const [flag, purpose] of PURPOSES) if (purpose === p) flags[flag] = true;
      }
      for (const c of e.changes)
        if (c.newItem.number.includes("#") && !present.some((p) => d.identifier(kid(p, "Identifier"))?.number === c.newItem.number)) {
          const purpose = c.newItem.number.slice(c.newItem.number.lastIndexOf("#") + 1);
          for (const [flag, p] of PURPOSES) if (p === purpose) flags[flag] = false;
        }
      const p = d.props(main, kid(main, "ItemInstance"));
      const listed = p
        .get("KICAD_LAYERS")
        ?.v.split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const on = kicadLayer(txt(kid(main, "AssembleToName"), "ObjectName"));
      const side = p.get("SIDE")?.v.toUpperCase();
      const allCopper = model.stackup.filter((l) => l.type === "copper" && l.layer).map((l) => l.layer!);
      const copper = allCopper.length ? allCopper : ["F.Cu", "B.Cu"];
      const layers = listed?.length ? listed : on ? [on] : side === "TOP" ? ["F.Cu"] : side === "BOTTOM" ? ["B.Cu"] : (k?.layers ?? copper);
      const kicadName = p.get("KICAD_NAME")?.v;
      return {
        change: {
          op: "keepout",
          ...(k ? { kiid: k.kiid } : {}),
          ...(kicadName !== undefined && !k ? { name: kicadName } : {}),
          layers,
          outline: regions[0],
          ...flags,
        },
        what: k ? `Change ${label}` : "New keepout",
      };
    }
  }
}

function writeAnswerIdx(target: IdxTarget, answer: Answer, proposal: ReadProposal, ctx: WriteContext): string {
  const echo = (proposal as ReadProposal & { echo?: IdxEcho }).echo ?? { transactions: [] };
  const w = new Writer(target, null);
  const transactions: X[] = [];
  for (const tr of echo.transactions) {
    // A transaction is answered whole (ref §5.3)
    const ok = tr.changes.length > 0 && tr.changes.every((c) => answer.accepted.get(c.id) === true);
    const comments = [...new Set(tr.changes.map((c) => answer.comments?.get(c.id)).filter((s): s is string => !!s))];
    const changes: X[] = [];
    for (const c of tr.changes) {
      w.scopes.add(c.newItem.scope);
      // A stub of the item answered: its identifier and Accept (the merge rules keep the rest, ref §5.1)
      w.add(
        "IT",
        "foundation:Item",
        "pdm:EDMDItem",
        {},
        c.name && x("foundation:Name", null, c.name),
        x("pdm:ItemType", null, "assembly"),
        ident(c.newItem),
        logic("pdm:Accept", ok),
      );
      const comment = answer.comments?.get(c.id);
      changes.push(
        x(
          "computational:Change",
          null,
          comment && x("foundation:Description", null, comment),
          ident(c.newItem, "computational:NewItem"),
          c.pred && ident(c.pred, "computational:PredecessorItem"),
          c.deleted.map((n) => ename("computational:DeletedInstanceName", n, c.pred?.scope ?? c.newItem.scope)),
        ),
      );
    }
    const description = comments.join("; ") || tr.description;
    transactions.push(
      x("computational:Changes", { "xsi:type": "computational:EDMDTransaction" }, description && x("foundation:Description", null, description), changes),
    );
  }
  return document(w, ctx, {
    description: `${ctx.board.name} (SharedCopper response)`,
    // Copied from the change answered: that is how the peer matches the response (ref §5.3)
    created: echo.created,
    modified: echo.modified,
    selfContained: false,
    pi: x(
      "foundation:ProcessInstruction",
      { "xsi:type": "computational:EDMDProcessInstructionSendChanges" },
      x("computational:Actor", null, "P1"),
      transactions,
    ),
  });
}

/** A time as the proposal id writeProposal gave (toISOString), so that a peer's reformatting still matches. */
function normalizeTime(s: string | undefined): string {
  if (!s) return "";
  const t = Date.parse(s);
  return Number.isNaN(t) ? s : new Date(t).toISOString();
}

function readAnswerIdx(text: string): Answer {
  const d = new Doc(text);
  const answer: Answer = {
    proposal: normalizeTime(txt(d.header, "ModifiedDateTime") ?? txt(d.header, "CreationDateTime")),
    accepted: new Map(),
    comments: new Map(),
    byIdentifier: new Map(),
  };
  for (const tr of d.transactions()) {
    let yes = false;
    let no = false;
    const keys: { key: string; comment?: string }[] = [];
    const identifiers: string[] = [];
    for (const c of tr.changes) {
      identifiers.push(externalOf(c.newItem));
      const item = d.findItem(c.newItem);
      const accept = item && kid(item, "Accept");
      const v = (kid(accept, "Value")?.text ?? accept?.text)?.toLowerCase();
      if (v === "true") yes = true;
      if (v === "false") no = true;
      // Our object key: the item's KICAD_OBJECT, else our Number
      const key = (item && d.props(item).get("KICAD_OBJECT")?.v) ?? (c.newItem.scope === SCOPE ? stripSuffix(c.newItem.number) : undefined);
      if (key && OBJECT_KEY.test(key)) keys.push({ key, comment: c.description ?? tr.description });
    }
    // Atomic: any reject rejects the transaction (ref §5.3)
    for (const { key, comment } of keys) {
      answer.accepted.set(key, yes && !no && answer.accepted.get(key) !== false);
      if (comment) answer.comments!.set(key, comment);
    }
    for (const id of identifiers) answer.byIdentifier!.set(id, yes && !no && answer.byIdentifier!.get(id) !== false);
  }
  return answer;
}

function idxFormat(target: IdxTarget): McadFormat {
  return {
    id: `idx-${target}`,
    mime: "application/xml",
    ext: "idx",
    writeBaseline: (model, ctx) => writeBaseline(target, model, ctx),
    writeProposal: (changes, ctx) => writeProposal(target, changes, ctx),
    readProposal: readProposalIdx,
    writeAnswer: (answer, proposal, ctx) => writeAnswerIdx(target, answer, proposal, ctx),
    readAnswer: readAnswerIdx,
  };
}

registerFormat(idxFormat("4.5"));
registerFormat(idxFormat("3.0"));
