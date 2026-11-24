// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The schematic reader and the decoupling suggester (app/src/collab/schematic.ts, decoupling.ts) on a
// small made-up schematic: U1 and U2 share +3V3; C1 and C2 are drawn at U1's two supply pins, C3 in a
// box with U2 (though nearer U1's side of the page than a bank is), C4 in a bank far from both, C5
// not drawn at all. Run: `bun test` in app/.

import { expect, test } from "bun:test";
import type { DecouplingCap } from "../../src/protocol";
import { suggestDecoupling } from "../../src/collab/decoupling";
import { inside, parseSExpr, placePin, readSchematics } from "../../src/collab/schematic";

const LIB = `(lib_symbols
  (symbol "Device:C" (symbol "C_1_1"
    (pin passive line (at 0 3.81 270) (length 2.794) (name "~") (number "1"))
    (pin passive line (at 0 -3.81 90) (length 2.794) (name "~") (number "2"))))
  (symbol "Demo:IC" (symbol "IC_1_1"
    (pin power_in line (at -7.62 2.54 0) (length 2.54) (name "VCC") (number "1"))
    (pin power_in line (at -7.62 -2.54 0) (length 2.54) (name "VCC") (number "2"))
    (pin power_in line (at 7.62 0 180) (length 2.54) (name "GND") (number "3")))))`;

const sym = (lib: string, ref: string, value: string, x: number, y: number, angle = 0, mirror = "") =>
  `(symbol (lib_id "${lib}") (at ${x} ${y} ${angle})${mirror ? ` (mirror ${mirror})` : ""} (unit 1)
    (property "Reference" "${ref}" (at 0 0 0)) (property "Value" "${value}" (at 0 0 0))
    (instances (project "demo" (path "/root" (reference "${ref}") (unit 1)))))`;

const SCH = `(kicad_sch (version 20250114) (generator "eeschema") ${LIB}
  ${sym("Demo:IC", "U1", "MCU", 50, 50)}
  ${sym("Demo:IC", "U2", "MCU", 150, 50)}
  ${sym("Device:C", "C1", "100n", 42.38, 51.27)}
  ${sym("Device:C", "C2", "100n", 42.38, 60)}
  ${sym("Device:C", "C3", "10u", 95, 50)}
  ${sym("Device:C", "C4", "100n", 100, 150)}
  (rectangle (start 90 30) (end 200 80) (stroke (width 0) (type dash)) (fill (type none)))
)`;

const cap = (ref: string, small: boolean, claim: string | null = null): DecouplingCap => ({
  kiid: `kiid-${ref}`,
  ref,
  value: small ? "100n" : "10u",
  small,
  supplyNet: "+3V3",
  supplyPad: "1",
  groundPad: "2",
  claim,
  candidates: [
    { ref: "U1", kiid: "kiid-U1", pads: ["1", "2"] },
    { ref: "U2", kiid: "kiid-U2", pads: ["1", "2"] },
  ],
});

test("s-expressions: strings, escapes, atoms", () => {
  expect(parseSExpr(`(a "b \\"c\\"" 1.5 (d))`)).toEqual(["a", 'b "c"', "1.5", ["d"]]);
});

test("pins land where the symbol's transform puts them (library Y up)", () => {
  const at = { x: 10, y: 20 };
  const p = { x: 1, y: 2 };
  expect(placePin(at, 0, "", p)).toEqual({ x: 11, y: 18 });
  expect(placePin(at, 180, "", p)).toEqual({ x: 9, y: 22 });
  expect(placePin(at, 0, "y", p)).toEqual({ x: 9, y: 18 });
  expect(placePin(at, 0, "x", p)).toEqual({ x: 11, y: 22 });
  const [page] = readSchematics([{ name: "demo.kicad_sch", text: SCH }]);
  const u1 = page.symbols.find((s) => s.ref === "U1")!;
  expect(u1.pins.find((p) => p.number === "1")!.at).toEqual({ x: 42.38, y: 47.46 });
  expect(page.boxes.length).toBe(1);
  expect(inside(page.boxes[0], { x: 150, y: 50 })).toBe(true);
});

test("suggestions: pin, box, far bank, missing", () => {
  const pages = readSchematics([{ name: "demo.kicad_sch", text: SCH }]);
  const { suggestions, skipped } = suggestDecoupling(
    [cap("C1", true), cap("C2", true), cap("C3", false), cap("C4", true), cap("C5", true)],
    pages,
  );
  const by = new Map(suggestions.map((s) => [s.cap.ref, s]));

  // Drawn right at U1's pins: each gets its pin
  expect(by.get("C1")).toMatchObject({ value: "U1:1", reason: "nearest", clear: true, status: "new" });
  expect(by.get("C2")).toMatchObject({ value: "U1:2", clear: true });

  // In a box with U2: the box decides, bulk capacitors get no pin
  expect(by.get("C3")).toMatchObject({ value: "U2", reason: "box", clear: true });

  // A bank away from every part: offered, not clear
  expect(by.get("C4")?.clear).toBe(false);

  expect(skipped.map((s) => s.cap.ref)).toEqual(["C5"]);
});

test("a field already set is the same or a change", () => {
  const pages = readSchematics([{ name: "demo.kicad_sch", text: SCH }]);
  const { suggestions } = suggestDecoupling([cap("C1", true, "U1:1"), cap("C3", false, "U1")], pages);
  expect(suggestions.map((s) => s.status)).toEqual(["same", "change"]);
});

test("two small capacitors at one pin: the closer keeps it", () => {
  const sch = SCH.replace(sym("Device:C", "C2", "100n", 42.38, 60), sym("Device:C", "C2", "100n", 42.38, 50));
  const pages = readSchematics([{ name: "demo.kicad_sch", text: sch }]);
  const { suggestions } = suggestDecoupling([cap("C1", true), cap("C2", true)], pages);
  const by = new Map(suggestions.map((s) => [s.cap.ref, s.value]));
  expect(by.get("C1")).toBe("U1:1");
  expect(by.get("C2")).toBe("U1");
});
