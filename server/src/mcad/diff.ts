// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What changed between two neutral models (model.ts), object by object, as an MCAD tool sees the board:
// the ECAD side's changes since the model a peer last accepted, which a format turns into a change proposal
// (IDX SendChanges). Only what an MCAD tool shows is compared (a footprint's placement, outline and models,
// not its pads' names), so an edit the MCAD side can't see sends nothing.

import type { Component, Copper, Hole, Keepout, McadModel, Region, StackupLayer } from "./model.ts";

/** One object an MCAD tool keeps: the board itself, a component, a hole, a copper item or a keepout. */
export type McadObject =
  | { kind: "board"; key: "board"; value: { thickness: number; outline: Region[]; stackup: StackupLayer[] } }
  | { kind: "component"; key: string; value: Component }
  | { kind: "hole"; key: string; value: Hole }
  | { kind: "copper"; key: string; value: Copper }
  | { kind: "keepout"; key: string; value: Keepout };

export interface ObjectChange {
  change: "added" | "removed" | "modified";
  /** The object as it is now (removed: as it was). */
  now: McadObject;
  /** Modified: as it was. */
  before?: McadObject;
}

/** The fields an MCAD tool shows, per object (what decides "modified"). */
function projection(o: McadObject): unknown {
  switch (o.kind) {
    case "board":
      return o.value;
    case "component": {
      const { kiid, ref, value, x, y, rot, side, dnp, outline, models } = o.value;
      return { kiid, ref, value, x, y, rot, side, dnp, outline, models };
    }
    case "hole":
      return o.value;
    case "copper": {
      // A zone's fill is derived: its outline, layer and net are what the tool may edit
      const { fp: _fp, ...rest } = o.value;
      return rest;
    }
    case "keepout": {
      const { fp: _fp, ...rest } = o.value;
      return rest;
    }
  }
}

/** Copper items are listed once per layer: a zone on two layers is two objects. */
export function copperKey(c: Copper): string {
  return `${c.kiid}@${c.layer}`;
}

/** Every object of a model, keyed. */
export function objectsOf(m: McadModel): Map<string, McadObject> {
  const out = new Map<string, McadObject>();
  out.set("board", { kind: "board", key: "board", value: { thickness: m.board.thickness, outline: m.board.outline, stackup: m.stackup } });
  for (const c of m.components) out.set(`component:${c.kiid}`, { kind: "component", key: c.kiid, value: c });
  for (const h of m.holes) out.set(`hole:${h.kiid}`, { kind: "hole", key: h.kiid, value: h });
  // A via is its hole (an MCAD tool gets it as one); its copper rings are not objects of their own
  for (const c of m.copper) if (c.class !== "PCB_VIA") out.set(`copper:${copperKey(c)}`, { kind: "copper", key: copperKey(c), value: c });
  for (const k of m.keepouts) out.set(`keepout:${k.kiid}`, { kind: "keepout", key: k.kiid, value: k });
  return out;
}

/** Canonical JSON (sorted keys) for comparing projections. */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x,
  );
}

/** The objects that differ from @a before (null: everything is added) to @a now. */
export function diffModels(before: McadModel | null, now: McadModel): ObjectChange[] {
  return diffObjects(before ? objectsOf(before) : new Map(), objectsOf(now));
}

/** The objects that differ from @a a to @a b (keyed as objectsOf keys them). */
export function diffObjects(a: Map<string, McadObject>, b: Map<string, McadObject>): ObjectChange[] {
  const out: ObjectChange[] = [];
  for (const [k, o] of b) {
    const old = a.get(k);
    if (!old) out.push({ change: "added", now: o });
    else if (canonical(projection(old)) !== canonical(projection(o))) out.push({ change: "modified", now: o, before: old });
  }
  for (const [k, o] of a) if (!b.has(k)) out.push({ change: "removed", now: o });
  return out;
}
