// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The commands and their keys (src/keys): what a key press is called on different keyboards, no two commands that a press
// could both mean, and the guide's page with the same rows. Run: `bun test` in app/.

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderGuidePage } from "../../guide-plugin";
import { ariaChords, chordOf, chordParts, shownChord } from "../../src/keys/chord";
import { COMMANDS, Keys, together } from "../../src/keys/keys";

const press = (key: string, code: string, mods = "", altGraph = false) =>
  ({
    key,
    code,
    ctrlKey: mods.includes("c"),
    metaKey: mods.includes("m"),
    altKey: mods.includes("a"),
    shiftKey: mods.includes("s"),
    getModifierState: (n: string) => altGraph && n === "AltGraph",
  }) as unknown as KeyboardEvent;

test("a key press as text", () => {
  const cases: [KeyboardEvent, string | null][] = [
    [press("x", "KeyX"), "X"],
    [press("X", "KeyX"), "X"], // (Caps Lock)
    [press("R", "KeyR", "s"), "Shift+R"],
    [press("L", "KeyL", "cs"), "Ctrl+Shift+L"],
    [press("z", "KeyZ", "m"), "Ctrl+Z"], // (Cmd)
    [press("?", "Slash", "s"), "?"],
    [press("+", "Equal", "s"), "+"],
    [press("+", "Equal", "cs"), "Ctrl++"],
    [press("=", "Equal", "c"), "Ctrl+="],
    [press("6", "Digit6"), "6"],
    [press("6", "Numpad6"), "6"],
    [press("^", "Digit6", "s"), "^"],
    [press(" ", "Space"), "Space"],
    [press(" ", "Space", "s"), "Shift+Space"],
    [press("Delete", "Delete", "s"), "Shift+Delete"],
    [press("ArrowLeft", "ArrowLeft", "a"), "Alt+Left"],
    [press("Escape", "Escape"), "Esc"],
    [press("F3", "F3", "s"), "Shift+F3"],
    // macOS's Option types another character
    [press("ß", "KeyS", "a"), "Alt+S"],
    [press("÷", "Slash", "a"), "Alt+/"],
    [press("£", "Digit3", "a"), "Alt+3"],
    [press("Dead", "KeyU", "a"), "Alt+U"],
    [press("ˇ", "KeyT", "as"), "Alt+Shift+T"],
    // Another layout: what is typed counts
    [press("/", "Digit7", "s"), "/"],
    [press("a", "KeyQ"), "A"],
    [press("1", "Digit1", "s"), "1"],
    [press("&", "Digit1"), "&"],
    [press("\\", "Minus", "ca", true), "\\"], // (German AltGr)
    // No Latin letters: the key's place
    [press("ф", "KeyA"), "A"],
    [press("с", "KeyC", "c"), "Ctrl+C"],
    [press("ö", "Semicolon"), "Ö"],
    [press("Shift", "ShiftLeft", "s"), null],
    [press("Dead", "Quote"), null],
  ];
  for (const [e, chord] of cases) expect([e.key, e.code, chordOf(e)]).toEqual([e.key, e.code, chord]);
});

test("a chord as it is shown", () => {
  expect(chordParts("Ctrl++")).toEqual(["Ctrl", "+"]);
  expect(chordParts("+")).toEqual(["+"]);
  expect(shownChord("Shift+Delete")).toBe("Shift+Del");
  expect(shownChord("Shift+Delete", false)).toBe("Shift+Delete");
  expect(shownChord("Alt+Left")).toBe("Alt+←");
  expect(ariaChords(["Esc", "Alt+Left", "Ctrl++"])).toBe("Escape Alt+ArrowLeft Control+Plus");
});

/** Defaults that share a key on purpose: the first one's state decides. */
const SHARED = new Set([
  // Backspace with tracks selected is Unroute Segment, else Delete
  "board.unrouteSegment board.delete",
]);

test("no key press means two commands", () => {
  const keys = new Keys();
  const clashes: string[] = [];
  COMMANDS.forEach((a, i) => {
    for (const b of COMMANDS.slice(i + 1)) {
      if (!together(a, b) || SHARED.has(`${a.id} ${b.id}`)) continue;
      // (The 3D view and the Gerber viewer have a Home of their own)
      if ([a, b].some((c) => c.id === "view.fit") && [a, b].some((c) => c.id === "3d.home" || c.id === "gbr.fit")) continue;
      if (["back", "forward"].some((v) => [a, b].every((c) => [`view.${v}`, `gbr.${v}`].includes(c.id)))) continue;
      const both = keys.of(a.id).filter((k) => keys.of(b.id).includes(k));
      if (both.length) clashes.push(`${both.join(" ")}: ${a.id}, ${b.id}`);
    }
  });
  expect(clashes).toEqual([]);
  expect(new Set(COMMANDS.map((c) => c.id)).size).toBe(COMMANDS.length);
});

const own = (changes: unknown) => {
  const keys = new Keys();
  keys.load(changes);
  return keys;
};

test("a changed key takes the place of the default, and only the change is saved", () => {
  const keys = own({ "board.flip": ["Alt+F"] });
  expect(keys.is(press("f", "KeyF", "a"), "board.flip")).toBe(true);
  expect(keys.is(press("f", "KeyF"), "board.flip")).toBe(false);
  expect(keys.shown("board.flip")).toBe("Alt+F");
  expect(keys.of("fp.flip")).toEqual(["F"]);
  keys.set("board.route", []);
  expect(keys.shown("board.route")).toBeUndefined();
  expect(keys.changes).toEqual({ "board.flip": ["Alt+F"], "board.route": [] });
  keys.set("board.flip", ["F"]);
  expect(keys.changes).toEqual({ "board.route": [] });
  keys.reset();
  expect(keys.changes).toEqual({});
  expect(keys.of("board.route")).toEqual(["X"]);
});

test("a key moves from the command that had it, and back with a reset", () => {
  const keys = new Keys();
  expect(keys.clashes("board.leftDrag", "H").map((c) => c.id)).toEqual(["board.inactiveLayers"]);
  // (While routing, F finishes; with the Select tool, it flips)
  expect(keys.clashes("board.attemptFinish", "F")).toEqual([]);
  keys.set("board.leftDrag", ["H"]);
  expect([keys.of("board.leftDrag"), keys.of("board.inactiveLayers")]).toEqual([["H"], []]);
  expect(keys.differs("board.inactiveLayers")).toBe(true);
  // The one that lost it is as it comes: a reset of the other is all it takes
  expect(keys.changes).toEqual({ "board.leftDrag": ["H"] });
  keys.reset("board.leftDrag");
  expect(keys.of("board.inactiveLayers")).toEqual(["H"]);
  keys.set("board.leftDrag", ["H"]);
  keys.reset("board.inactiveLayers");
  expect([keys.of("board.leftDrag"), keys.of("board.inactiveLayers")]).toEqual([[], ["H"]]);
  // From one changed command to another
  keys.set("board.ratsnest", ["Alt+Y"]);
  keys.set("board.netColors", ["Alt+Y"]);
  expect([keys.of("board.ratsnest"), keys.of("board.netColors")]).toEqual([[], ["Alt+Y"]]);
});

test("saved keys that aren't any are left out, and those of a later version stay", () => {
  const keys = own({ "board.flip": ["f"], "board.route": "X", "fixed.esc": ["Q"], "board.lock": [7], "board.later": ["Alt+J"], "board.zone": ["Ctrl++"] });
  expect(keys.changes).toEqual({ "board.later": ["Alt+J"], "board.zone": ["Ctrl++"] });
  for (const bad of [null, 3, "x", [], [["a"]]]) expect(own(bad).changes).toEqual({});
});

test("keys that something else needs are refused", () => {
  const keys = new Keys();
  const refused = (k: string) => !!keys.refused("board.flip", k);
  for (const k of ["Esc", "Shift+Enter", "Tab", "Left", "Ctrl+T", "Ctrl+Shift+N", "Ctrl+V"]) expect([k, refused(k)]).toEqual([k, true]);
  for (const k of ["A", "Alt+Left", "Ctrl+Alt+T", "Space", "F9", "?"]) expect([k, refused(k)]).toEqual([k, false]);
});

test("every default key is one a press can be", () => {
  const key = /^(Ctrl\+)?(Alt\+)?(Shift\+)?([A-Z0-9]|[^\w\s]|Space|Delete|Backspace|Insert|Home|End|PageUp|PageDown|Left|Right|Up|Down|F\d+|Tab|Enter)$/;
  for (const c of COMMANDS) if (!c.fixed) for (const k of c.defaults) expect([c.id, k, key.test(k)]).toEqual([c.id, k, true]);
});

test("the guide's page has the same commands, with their default keys", () => {
  const page = renderGuidePage(readFileSync(join(import.meta.dir, "../../../docs/guide/shortcuts.md"), "utf8"), "shortcuts");
  const guide = page.shortcuts!.flatMap((s) => s.groups.flatMap((g) => g.rows.map((r) => `${s.name} / ${g.name ?? ""} | ${r.keys.join(" or ")} | ${r.action}`)));
  // (Arrow keys are arrows in the guide, but for chords, which read better with their names)
  // Commands with no key are in the overlay only, to be given one
  const list = COMMANDS.filter((c) => c.defaults.length).map((c) => `${c.editor} / ${c.group ?? ""} | ${c.defaults.join(" or ")} | ${c.action}`);
  expect(guide.filter((r) => !list.includes(r))).toEqual([]);
  expect(list.filter((r) => !guide.includes(r))).toEqual([]);
  expect(guide).toEqual(list);
});
