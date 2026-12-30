// SPDX-License-Identifier: AGPL-3.0-or-later
// Which of someone's files stand for this board or schematic (server/src/compare-file.ts).

import { describe, expect, test } from "bun:test";
import { boardAmong, sheetsAmong } from "../../../server/src/compare-file.ts";

const bytes = (s: string) => new TextEncoder().encode(s);
const files = (o: Record<string, string>) => new Map(Object.entries(o).map(([k, v]) => [k, bytes(v)]));
const id = (n: number) => `0000000${n}-0000-4000-8000-000000000000`;
const sheet = (n: number, what = "") => `(kicad_sch\n\t(version 20250114)\n\t(generator "eeschema")\n\t(uuid "${id(n)}")\n\t(paper "A4")${what})`;
const live = { "main.kicad_sch": sheet(1), "power.kicad_sch": sheet(2), "io/left.kicad_sch": sheet(3), "io/right.kicad_sch": sheet(4) };
const among = (o: Record<string, string>, l: Record<string, string> = live) => sheetsAmong(files(o), l, "main.kicad_sch");

describe("the board", () => {
  test("the only one, whatever its name", () => expect(boardAmong(files({ "x/old.kicad_pcb": "a", "x/old.kicad_pro": "b" }), "main").path).toBe("x/old.kicad_pcb"));
  test("of several, the one with this board's name", () => expect(boardAmong(files({ "panel.kicad_pcb": "a", "main.kicad_pcb": "b" }), "main").path).toBe("main.kicad_pcb"));
  test("KiCad's own leftovers don't count", () =>
    expect(boardAmong(files({ "_autosave-old.kicad_pcb": "a", "old-backups/2026.kicad_pcb": "b", "old.kicad_pcb": "c" }), "main").path).toBe("old.kicad_pcb"));
  test("which one isn't guessed", () => expect(() => boardAmong(files({ "a.kicad_pcb": "a", "b.kicad_pcb": "b" }), "main")).toThrow("There are 2 boards in it."));
  test("none", () => expect(() => boardAmong(files({ "a.kicad_sch": "a" }), "main")).toThrow("no .kicad_pcb file"));
});

describe("the schematic", () => {
  test("a sheet by its name, wherever it was", () => expect(among({ "Downloads/power.kicad_sch": "p" })).toEqual({ "power.kicad_sch": "p" }));
  test("a renamed sheet by its id", () => expect(Object.keys(among({ "power (2).kicad_sch": sheet(2, "new") }))).toEqual(["power.kicad_sch"]));
  test("a project's folder, with a sheet this one doesn't have", () =>
    expect(among({ "old/main.kicad_sch": "m", "old/io/left.kicad_sch": "l", "old/extra.kicad_sch": "e", "other/power.kicad_sch": "no" })).toEqual({
      "main.kicad_sch": "m",
      "io/left.kicad_sch": "l",
      "extra.kicad_sch": "e",
    }));
  test("a project renamed as a whole", () => expect(Object.keys(among({ "v2.kicad_sch": sheet(1), "io/right.kicad_sch": "r" }))).toEqual(["main.kicad_sch", "io/right.kicad_sch"]));
  test("a schematic of one sheet, whatever the file's name", () => expect(among({ "sent.kicad_sch": "s" }, { "main.kicad_sch": sheet(1) })).toEqual({ "main.kicad_sch": "s" }));
  test("an id that two sheets share says nothing", () => {
    const twins = { "main.kicad_sch": sheet(1), "a.kicad_sch": sheet(5), "b.kicad_sch": sheet(5) };
    expect(() => among({ "c.kicad_sch": sheet(5) }, twins)).toThrow("c.kicad_sch isn't a sheet of this schematic.");
  });
  test("something else's", () => expect(() => among({ "x.kicad_sch": "x", "y.kicad_sch": "y" })).toThrow("None of these files is a sheet of this schematic."));
  test("none", () => expect(() => among({ "a.kicad_pcb": "a" })).toThrow("no .kicad_sch file"));
});
