// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The files that each board house wants for an order (plans/ordering.md), from KiCad's own exports of the board: its
// Gerbers, drill files, netlist, placement, and BOM. Pure functions; ordering.ts has the exports made and sends the files.

import { JLCPCB_ROTATIONS } from "./jlcpcb-rotations.ts";
import { turned, type OrderPart } from "./order-board.ts";

export type Files = Record<string, Uint8Array>;

/** KiCad's exports, as ordering.ts has them made. */
export interface Exports {
  /** The board's name, for the files that are called after it. */
  name: string;
  /** Gerbers and drill files. */
  plots: Files;
  /** IPC-D-356. */
  netlist: Uint8Array;
  /** ODB++ as a zip (only for a house that wants it). */
  odb?: Uint8Array;
  parts: OrderPart[];
}

/** (Every cell quoted, as KiCad does: a value such as 1,5k or 4k7" needs it. With the mark that tells a spreadsheet, and the
 *  houses' own readers, that µ and Ω are UTF-8.) */
export function csv(rows: (string | number)[][]): Uint8Array {
  return new TextEncoder().encode(`\uFEFF${rows.map((r) => r.map((c) => `"${String(c).replaceAll('"', '""')}"`).join(",")).join("\r\n")}\r\n`);
}

/** The first of @a names that @a part has a value for, whatever its capitals. */
export function fieldOf(part: OrderPart, names: string[]): string {
  for (const name of names) {
    for (const [k, v] of part.fields) if (k.toLowerCase() === name.toLowerCase() && v.trim()) return v.trim();
  }
  return "";
}

/** @a parts in lines of the BOM: those that are the same by @a key. */
function lines(parts: OrderPart[], key: (p: OrderPart) => string[]): OrderPart[][] {
  const by = new Map<string, OrderPart[]>();
  for (const p of parts) {
    const k = JSON.stringify(key(p));
    by.set(k, [...(by.get(k) ?? []), p]);
  }
  return [...by.values()];
}

// (+ 0: no "-0")
const mm = (v: number) => String(Number(v.toFixed(4)) + 0);

// --- PCBWay and AISLER

const MPN = ["MPN", "Mfr. Part #", "Mfr Part #", "Manufacturer Part Number", "Manufacturer_Part_Number", "Manufacturer Part #", "Manufacturer PN", "Part Number", "PartNumber", "PN"];

/** As PCBWay's own plug-in for KiCad packs them. */
export function pcbwayFiles(x: Exports): Files {
  const mpn = (p: OrderPart) => fieldOf(p, MPN);
  const bom = lines(
    x.parts.filter((p) => p.inBom),
    (p) => [p.value, p.footprint, mpn(p), ...(p.dnp ? [p.reference] : [])],
  );
  return {
    ...x.plots,
    "PCBWay_netlist.ipc": x.netlist,
    "PCBWay_bom.csv": csv([
      ["Designator", "Quantity", "Value", "Footprint", "Package", "MPN", "DNP", "Mount_Type"],
      ...bom.map((l) => [l.map((p) => p.reference).join(", "), l.length, l[0].value, l[0].footprint, "", mpn(l[0]), l[0].dnp ? "Yes" : "", l[0].mount || "tht"]),
    ]),
    "PCBWay_positions.csv": csv([
      ["pos_x", "pos_y", "rotation", "side", "designator", "mpn", "pack", "footprint", "value", "mount_type"],
      ...x.parts.flatMap((p) =>
        p.place ? [[mm(p.place.x), mm(p.place.y), mm(p.place.angle), p.place.side, p.reference, mpn(p), "", p.footprint, p.value, p.mount || "tht"]] : [],
      ),
    ]),
  };
}

/** As AISLER's own plug-in for KiCad (AISLER Push) packs them. */
export function aislerFiles(x: Exports): Files {
  const components = x.parts.flatMap((p) =>
    p.inBom && p.place
      ? [
          {
            pos_x: p.place.x,
            pos_y: p.place.y,
            rotation: p.place.angle,
            side: p.place.side,
            designator: p.reference,
            mpn: fieldOf(p, ["AISLER_MPN", ...MPN]) || null,
            pack: p.footprint,
            value: p.value,
            mount_type: p.mount || "tht",
            place: !p.dnp,
          },
        ]
      : [],
  );
  return {
    ...x.plots,
    "netlist.ipc": x.netlist,
    "components.json": new TextEncoder().encode(JSON.stringify(components)),
    ...(x.odb ? { "odb.zip": x.odb } : {}),
  };
}

// --- JLCPCB

/** The fields that hold a part's number at LCSC, as designs and KiCad's plug-ins for JLCPCB name them. */
const LCSC = ["LCSC", "JLCPCB"].flatMap((s) => [`${s} Part #`, `${s} Part`, `${s} PN`, `${s} P/N`, `${s} Part No.`, `${s} Part Number`, s]).concat("JLC");

export const lcscOf = (p: OrderPart) => fieldOf(p, LCSC);

/** The size alone of a resistor's, capacitor's, ... footprint (R_0603_1608Metric → 0603): what JLCPCB matches parts by. */
const packageOf = (footprint: string) => footprint.replace(/^\w{1,4}_(\d+)_\d+Metric.*$/, "$1");

/** @a degrees from 0 up to 360. */
const around = (degrees: number) => ((degrees % 360) + 360) % 360;

/**
 * Where and how JLCPCB is told to place @a p. Its drawings of some parts are turned from KiCad's, and it sees a part on the
 * bottom from above. A part with through holes is placed by the middle of its pads. A design made for the plug-in
 * Fabrication Toolkit corrects parts in fields of their own ("FT ..."), which count here too.
 */
export function jlcpcbPlace(p: OrderPart) {
  const at = p.place!;
  const layer = fieldOf(p, ["FT Layer Override"]).toLowerCase();
  const side = layer.startsWith("b") ? "bottom" : layer.startsWith("t") ? "top" : at.side;
  const own = fieldOf(p, ["FT Rotation Offset"]) || "0";
  if (!Number.isFinite(Number(own))) throw new Error(`The field FT Rotation Offset of ${p.reference} isn't a number: ${own}`);
  const [dx, dy, ...more] = (fieldOf(p, ["FT Position Offset"]) || "0,0").split(",").map(Number);
  if (more.length || !Number.isFinite(dx) || !Number.isFinite(dy)) throw new Error(`The field FT Position Offset of ${p.reference} isn't two numbers with a comma between them.`);
  const origin = fieldOf(p, ["FT Origin"]).toLowerCase();
  const middle = origin === "center" || (origin !== "anchor" && p.mount !== "smt") ? at.middle : [0, 0];
  // (The offset is in the part's own frame, y up, seen from its side)
  const [ox, oy] = turned([dx, side === "bottom" ? dy : -dy], at.angle);
  const correction = JLCPCB_ROTATIONS.find(([name]) => name.test(p.footprint))?.[1] ?? 0;
  return {
    x: at.x + middle[0] + ox,
    y: at.y - middle[1] - oy,
    angle: around((side === "bottom" ? 180 - at.angle : at.angle) + correction + Number(own)),
    side,
  };
}

/** What JLCPCB's page takes one by one: the Gerbers and drill files in a zip (@a zip makes it), and for assembly the BOM and
 *  the placement file. */
export function jlcpcbFiles(x: Exports, zip: (files: Files) => Uint8Array): Files {
  const placed = x.parts.filter((p) => !p.dnp && p.place);
  const bom = lines(
    x.parts.filter((p) => !p.dnp && p.inBom),
    (p) => [p.value, packageOf(p.footprint), lcscOf(p)],
  );
  const files: Files = { [`${x.name}-gerbers.zip`]: zip(x.plots) };
  if (!bom.length || !placed.length) return files;
  files[`${x.name}-bom.csv`] = csv([
    ["Comment", "Designator", "Footprint", "JLCPCB Part #"],
    ...bom.map((l) => [l[0].value, l.map((p) => p.reference).join(","), packageOf(l[0].footprint), lcscOf(l[0])]),
  ]);
  files[`${x.name}-positions.csv`] = csv([
    ["Designator", "Mid X", "Mid Y", "Rotation", "Layer"],
    ...placed.map((p) => {
      const at = jlcpcbPlace(p);
      return [p.reference, mm(at.x), mm(at.y), mm(at.angle), at.side];
    }),
  ]);
  return files;
}
