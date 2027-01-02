// SPDX-License-Identifier: AGPL-3.0-or-later
// The command search (app/src/command-search/): what it finds for what is typed, and what it says of each command.
import { describe, expect, test } from "bun:test";
import { search, typos, wordsOf, type Searchable } from "../../src/command-search/match";
import { PLACE_WORDS } from "../../src/command-search/place-words";
import { OWN_PLACES, placeTexts } from "../../src/command-search/places";
import { textsOf } from "../../src/command-search/words";
import { COMMANDS, keys } from "../../src/keys/keys";
import { PAGES, PLACES } from "../../src/places/places";

const entry = (name: string, words = "", where = "Board editor", key?: string): Searchable => ({ name, words, where, key });
const names = (list: Searchable[], query: string) => search(list, query).map((e) => e.name);

/** Every command of @a editor as the box lists it. */
const of = (editor: string) =>
  COMMANDS.filter((c) => !c.fixed && (c.editor === editor || c.editor === "Everywhere")).map((c) => ({ id: c.id as string, ...textsOf(c.id), where: `${c.editor} ${c.group ?? ""}`, key: keys.of(c.id)[0] }));
const first = (editor: string, query: string, n = 1) => search(of(editor), query).slice(0, n).map((e) => e.id);

describe("matching", () => {
  test("words, without case, accents, and plurals", () => {
    expect(wordsOf("Draw Bézier curves (Board’s)")).toEqual(["draw", "bezier", "curve", "board"]);
    expect(wordsOf("Properties of a class, 90°")).toEqual(["property", "of", "a", "class", "90"]);
  });

  test("how many typing mistakes", () => {
    expect(typos("route", "route", 2)).toBe(0);
    expect(typos("rotue", "route", 2)).toBe(1);
    expect(typos("zonne", "zone", 2)).toBe(1);
    expect(typos("mesure", "measure", 2)).toBe(1);
    expect(typos("grid", "footprint", 2)).toBeGreaterThan(2);
  });

  const list = [entry("Zone Manager", "polygon pour manager"), entry("Draw a filled zone", "copper pour"), entry("Fill all copper zones", "repour"), entry("Route tracks", "trace", "Board editor", "X")];

  test("words in any order, and unfinished ones", () => {
    expect(names(list, "manager zone")).toEqual(["Zone Manager"]);
    expect(names(list, "zo man")).toEqual(["Zone Manager"]);
    expect(names(list, "copper fill zone")).toEqual(["Fill all copper zones", "Draw a filled zone"]);
  });

  test("all of them, as they are, for nothing typed", () => {
    expect(search(list, "  ")).toEqual(list);
  });

  test("every word counts, but not the small ones", () => {
    expect(names(list, "zone elephant")).toEqual([]);
    expect(names(list, "draw the zone")).toEqual(["Draw a filled zone"]);
    expect(names(list, "!?")).toEqual([]);
  });

  test("a typo is forgiven only where nothing has the word as it is", () => {
    expect(names(list, "zoen manger")).toEqual(["Zone Manager"]);
    expect(names(list, "rotue")).toEqual(["Route tracks"]);
    expect(names([entry("Mask"), entry("Mark")], "mask")).toEqual(["Mask"]);
    // (Three letters are too few to guess from)
    expect(names(list, "zpn")).toEqual([]);
  });

  test("the name first, then the other words, then where it is", () => {
    expect(names([entry("A", "", "Zone things"), entry("B", "zone"), entry("Zone")], "zone")).toEqual(["Zone", "B", "A"]);
  });

  test("a key finds its command", () => {
    expect(names(list, "x")[0]).toBe("Route tracks");
  });

  test("a bonus decides between equals", () => {
    const two = [entry("Undo", "", "one"), entry("Undo", "", "two")];
    expect(search(two, "undo", (e) => (e.where === "two" ? 0.2 : 0))[0].where).toBe("two");
  });
});

describe("the commands", () => {
  test("each is found by its name, among the first", () => {
    for (const editor of new Set(COMMANDS.map((c) => c.editor)))
      for (const e of of(editor)) expect([e.id, search(of(editor), e.name).slice(0, 3).some((f) => f.name === e.name)]).toEqual([e.id, true]);
  });

  test("names are short, and say nothing of the pointer", () => {
    for (const c of COMMANDS) {
      if (c.fixed) continue;
      const { name } = textsOf(c.id);
      expect([c.id, /^[A-Z]/.test(name), /pointer/.test(name) && c.id !== "board.highlightNet"]).toEqual([c.id, true, false]);
    }
  });

  test("KiCad's names and other tools' words", () => {
    const board: [string, string][] = [
      ["copper pour", "board.zone"],
      ["trace", "board.route"],
      ["diff pair", "board.routePair"],
      ["ruler", "board.measure"],
      ["distance", "board.measure"],
      ["airwires", "board.ratsnest"],
      ["keepout", "board.ruleArea"],
      ["repour", "board.fillZones"],
      ["step and repeat", "board.createArray"],
      ["push and shove", "board.routerMode"],
      ["high contrast", "board.inactiveLayers"],
      ["hotkeys", "app.shortcuts"],
      ["polar", "board.polar"],
      ["transparency", "board.opacityPreset"],
    ];
    for (const [query, id] of board) expect([query, first("Board editor", query, 3).includes(id)]).toEqual([query, true]);
    // (As the guide says)
    expect(first("Board editor", "polygon pour")).toEqual(["board.zone"]);
    expect(first("Board editor", "trace")).toEqual(["board.route"]);
    const sch: [string, string][] = [
      ["ground", "sch.power"],
      ["gnd", "sch.power"],
      ["nc", "sch.noConnect"],
      ["net label", "sch.label"],
      ["sync", "sch.updatePcb"],
      ["eraser", "sch.deleteItems"],
      ["pdf", "sch.datasheet"],
    ];
    for (const [query, id] of sch) expect([query, first("Schematic editor", query, 2).includes(id)]).toEqual([query, true]);
  });
});

describe("the places", () => {
  const places = OWN_PLACES.map((p) => ({ id: p.id, ...placeTexts(p) }));
  const editors = ["Board editor", "Schematic editor", "3D view", "Everywhere"];
  const all = [...editors.flatMap((e) => of(e).filter((c) => e === "Everywhere" || !/^(app|view|edit)\./.test(c.id))), ...places];

  test("none that is there as a command too", () => {
    const ids = new Set<string>(COMMANDS.map((c) => c.id));
    expect(places.filter((p) => ids.has(p.id))).toEqual([]);
    expect(places.length).toBeGreaterThan(100);
    // (By its name, in the same editor)
    const key = (e: { name: string; where: string }) => `${e.where.split(" \u00b7 ")[0].split(" ").slice(0, 2).join(" ")}: ${wordsOf(e.name).join(" ")}`;
    const commands = new Set(all.filter((e) => ids.has(e.id)).map(key));
    expect(places.filter((p) => commands.has(key(p))).map((p) => p.id)).toEqual([]);
  });

  test("no two read the same", () => {
    const read = places.map((p) => `${p.name}, ${p.where}`);
    expect(read.filter((r, i) => read.indexOf(r) !== i)).toEqual([]);
  });

  test("the other words are of places there are", () => {
    const ids = new Set([...OWN_PLACES, ...PAGES].map((p) => p.id));
    expect(Object.keys(PLACE_WORDS).filter((id) => !ids.has(id))).toEqual([]);
    expect(PLACES.length).toBeGreaterThan(OWN_PLACES.length);
  });

  test("each is found by its name, among the first", () => {
    for (const p of places) expect([p.id, search(all, p.name).slice(0, 4).some((f) => f.name === p.name)]).toEqual([p.id, true]);
  });

  test("KiCad's names and other tools' words", () => {
    const asked: [string, string][] = [
      ["stackup", "board-setup/stackup"],
      ["board setup stackup", "board-setup/stackup"],
      ["gerber", "fab-outputs"],
      ["pick and place", "fab-outputs"],
      ["step", "export-3d"],
      ["bom", "sch/fields"],
      ["drc", "drc"],
      ["erc", "sch/erc"],
      ["cvpcb", "sch/assign-footprints"],
      ["spice", "simulator"],
      ["dark mode", "color-themes"],
      ["invite", "share"],
      ["qr code", "draw/barcode"],
      ["autorouter", "autoroute"],
      ["net classes", "board-setup/net-classes"],
      ["net classes", "sch-setup/net-classes"],
    ];
    const found = (query: string) => search(all, query).slice(0, 3).map((e) => e.id);
    for (const [query, id] of asked) expect([query, found(query).includes(id) || found(query)]).toEqual([query, true]);
    for (const [query, id] of [["drc", "drc"], ["erc", "sch/erc"], ["spice", "simulator"], ["subgrid", "draw/subGrid"], ["teardrops", "teardrops"], ["stackup", "board-setup/stackup"], ["settings", "settings"]]) expect([query, found(query)[0]]).toEqual([query, id]);
  });
});
