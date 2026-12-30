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
      const both = keys.of(a.id).filter((k) => keys.of(b.id).includes(k));
      if (both.length) clashes.push(`${both.join(" ")}: ${a.id}, ${b.id}`);
    }
  });
  expect(clashes).toEqual([]);
  expect(new Set(COMMANDS.map((c) => c.id)).size).toBe(COMMANDS.length);
});

test("every default key is one a press can be", () => {
  const key = /^(Ctrl\+)?(Alt\+)?(Shift\+)?([A-Z0-9]|[^\w\s]|Space|Delete|Backspace|Insert|Home|End|PageUp|PageDown|Left|Right|Up|Down|F\d+|Tab|Enter)$/;
  for (const c of COMMANDS) if (!c.fixed) for (const k of c.defaults) expect([c.id, k, key.test(k)]).toEqual([c.id, k, true]);
});

test("the guide's page has the same commands, with their default keys", () => {
  const page = renderGuidePage(readFileSync(join(import.meta.dir, "../../../docs/guide/shortcuts.md"), "utf8"), "shortcuts");
  const guide = page.shortcuts!.flatMap((s) => s.groups.flatMap((g) => g.rows.map((r) => `${s.name} / ${g.name ?? ""} | ${r.keys.join(" or ")} | ${r.action}`)));
  // (Arrow keys are arrows in the guide, but for chords, which read better with their names)
  const list = COMMANDS.map((c) => `${c.editor} / ${c.group ?? ""} | ${c.defaults.join(" or ")} | ${c.action}`);
  expect(guide.filter((r) => !list.includes(r))).toEqual([]);
  expect(list.filter((r) => !guide.includes(r))).toEqual([]);
  expect(guide).toEqual(list);
});
