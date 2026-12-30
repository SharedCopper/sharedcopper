// SPDX-License-Identifier: AGPL-3.0-or-later
// The placement suggester (app/src/collab/near.ts): what goes next to what, going by the netlist.
import { expect, test } from "bun:test";
import { parseResistance, suggestNear } from "../../src/collab/near";
import type { PlacementPart } from "../../src/protocol";

/** "7:FB_NET:FB:input": number, net, the pin's name, its type. */
const part = (ref: string, value: string, pads: string[], fields: Partial<PlacementPart> = {}): PlacementPart => ({
  kiid: ref,
  ref,
  value,
  decouples: null,
  near: null,
  ...fields,
  pads: pads.map((p) => {
    const [number, net, fn = "", type = "passive"] = p.split(":");
    return { number, net, ground: net === "GND", function: fn, type };
  }),
});
const said = (parts: PlacementPart[]) => Object.fromEntries(suggestNear(parts).map((s) => [s.part.ref, `${s.value} ${s.kind}${s.clear ? "" : "?"}`]));

const MCU = part("U1", "MCU", ["1:XIN:PF0/XTAL_IN:bidirectional", "2:XOUT:PF1/XTAL_OUT:bidirectional", "3:+3V3:VDD:power_in", "4:GND:VSS:power_in", "5:SCK_R:SCK:output", "6:MISO:MISO:input"]);

test("a crystal goes to the oscillator's pins, its load capacitors to the crystal", () => {
  const y = part("Y1", "8MHz", ["1:XIN", "2:GND", "3:XTAL2", "4:GND"]);
  const parts = [MCU, y, part("R1", "470", ["1:XTAL2", "2:XOUT"]), part("C1", "12p", ["1:XIN", "2:GND"]), part("C2", "12p", ["1:GND", "2:XTAL2"]), part("C3", "100n", ["1:+3V3", "2:GND"])];
  expect(said(parts)).toEqual({ Y1: "U1:1 crystal", C1: "Y1:1 load", C2: "Y1:3 load" });
});

test("X1 on two of a chip's pins is a crystal if something says so", () => {
  const nets = ["1:A", "2:B"];
  const chip = part("U1", "CHIP", ["1:A:IO1:bidirectional", "2:B:IO2:bidirectional", "3:GND:GND:power_in"]);
  expect(said([chip, part("X1", "Conn_01x02", nets)])).toEqual({ X1: "U1:1 crystal?" });
  expect(said([chip, part("X1", "32.768kHz", nets)])).toEqual({ X1: "U1:1 crystal" });
});

test("a regulator's own parts go to its pins", () => {
  const buck = part("U3", "BUCK", ["1:BOOT:BOOT:input", "2:VIN:VIN:power_in", "3:SW:SW:output", "4:GND:GND:power_in", "5:FB:FB:input", "6:COMP:COMP:output", "7:SS:SS/TR:input", "8:RT:RT/CLK:input"]);
  const parts = [
    buck,
    part("C1", "100n", ["1:BOOT", "2:SW"]),
    part("L1", "4u7", ["1:SW", "2:+5V"]),
    part("R1", "100k", ["1:+5V", "2:FB"]),
    part("R2", "20k", ["1:FB", "2:GND"]),
    part("C2", "10n", ["1:SS", "2:GND"]),
    part("R3", "90k", ["1:RT", "2:GND"]),
    part("R4", "10k", ["1:COMP", "2:CC"]),
    part("C3", "1n", ["1:CC", "2:GND"]),
    part("C4", "10u", ["1:VIN", "2:GND"]),
  ];
  expect(said(parts)).toEqual({ C1: "U3:1 pin", C2: "U3:7 pin", L1: "U3:3 switch", R1: "U3:5 pin", R2: "U3:5 pin", R3: "U3:8 pin", R4: "U3:6 pin" });
  expect(suggestNear(parts).find((s) => s.part.ref === "R2")!.detail).toBe("feedback for U3");
});

test("other makers' names for the same pins", () => {
  const parts = [
    part("U4", "BOOST", ["1:VC:Vc:output", "2:FBP:FB+:input", "3:FBN:FB-:input", "7:GND:GND:power_in", "8:SW:Vsw:output"]),
    part("L1", "22u", ["1:VIN", "2:SW"]),
    part("R10", "5k1", ["1:VC", "2:Z"]),
    part("C5", "10n", ["1:Z", "2:GND"]),
    part("C4", "1n", ["1:VC", "2:GND"]),
    part("R11", "100k", ["1:VOUT", "2:FBP"]),
  ];
  expect(said(parts)).toEqual({ C4: "U4:1 pin", L1: "U4:8 switch", R10: "U4:1 pin", R11: "U4:2 pin" });
});

test("a small resistor goes to the output it is in series with, not to an input or on a supply", () => {
  const rest = [MCU, part("U2", "FLASH", ["1:SCK:CLK:input", "2:GND:GND:power_in", "3:MISO_R:DO:tri_state"])];
  expect(said([...rest, part("R1", "33", ["1:SCK_R", "2:SCK"]), part("R2", "22R", ["1:MISO", "2:MISO_R"])])).toEqual({ R1: "U1:5 termination", R2: "U2:3 termination" });
  expect(said([...rest, part("R1", "10k", ["1:SCK_R", "2:SCK"]), part("R2", "0", ["1:MISO", "2:MISO_R"]), part("R3", "10", ["1:+3V3", "2:SCK_R"])])).toEqual({});
});

test("gate resistors go to the gate, suppressors to the connector, LEDs nowhere", () => {
  const parts = [
    part("Q1", "NMOS", ["1:GATE:G:input", "2:GND:S", "3:OUT:D"]),
    part("R1", "10", ["1:GATE", "2:DRV"]),
    part("J1", "USB", ["1:VBUS", "2:DM", "3:DP", "4:GND"]),
    part("D1", "USBLC6-2SC6", ["1:DP", "2:GND", "3:DM", "4:DM", "5:VBUS", "6:DP"]),
    part("U5", "TPD2E001", ["1:DP", "2:GND", "3:DM"]),
    part("D2", "SS34", ["1:VBUS", "2:GND"]),
    part("D3", "LED", ["1:DP", "2:GND"]),
  ];
  expect(said(parts)).toEqual({ R1: "Q1:1 gate", D1: "J1:3 protection", U5: "J1:3 protection", D2: "J1:1 protection?" });
});

test("what a field says already", () => {
  const caps = (fields: Partial<PlacementPart>) => [MCU, part("Y1", "8MHz", ["1:XIN", "2:XOUT"], fields)];
  expect(suggestNear(caps({ near: "U1 : 1" }))[0].status).toBe("same");
  expect(suggestNear(caps({ near: "U2" }))[0].status).toBe("change");
  expect(suggestNear(caps({ decouples: "U1" }))).toEqual([]);
});

test("resistances", () => {
  const values = { "33": 33, "33R": 33, "22Ω": 22, "4k7": 4700, "0R1": 0.1, "100 Ohm 1%": 100, "10K": 10000, "1M": 1e6, "2.2k": 2200, "0": 0, DNP: null, "100n": null };
  for (const [text, ohms] of Object.entries(values)) expect([text, parseResistance(text)]).toEqual([text, ohms]);
});
