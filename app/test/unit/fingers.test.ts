// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, expect, test } from "bun:test";
import { fingers, tapText } from "../../src/fingers";
import { keys } from "../../src/keys/keys";

afterEach(() => {
  fingers.on = false;
  keys.reset();
});

const PLACE = "Click to place[ ({sch.rotateCcw} rotates, {sch.mirrorH} and {sch.mirrorV} mirror)]";
const CORNER = "Click to add a corner; to finish, double-click[, press {sch.finish},] or click a bus";

test("a hint has the keys for a mouse", () => {
  expect(tapText(PLACE)).toBe("Click to place (R rotates, X and Y mirror)");
  expect(tapText(CORNER)).toBe("Click to add a corner; to finish, double-click, press End, or click a bus");
  expect(tapText("Append [draft].kicad_wks: {x}")).toBe("Append [draft].kicad_wks: {x}");
});

test("a hint has the person's own keys, and leaves out what has none", () => {
  keys.set("sch.rotateCcw", ["Alt+R"]);
  keys.set("sch.finish", []);
  expect(tapText(PLACE)).toBe("Click to place (Alt+R rotates, X and Y mirror)");
  expect(tapText(CORNER)).toBe("Click to add a corner; to finish, double-click or click a bus");
  keys.set("sch.mirrorV", []);
  expect(tapText(PLACE)).toBe("Click to place (Alt+R rotates)");
  keys.set("sch.rotateCcw", []);
  expect(tapText(PLACE)).toBe("Click to place");
  expect(tapText("[{sch.rotateCcw} rotate · ][{sch.move} move · ]Right-click menu")).toBe("M move · Right-click menu");
});

test("a finger taps, and has no keys", () => {
  fingers.on = true;
  const says: Record<string, string> = {
    [PLACE]: "Tap to place",
    "Placing R1: click to place[ ({board.rotateCcw} rotate, {board.flip} flip, Esc when done)]": "Placing R1: tap to place",
    "Click where the text goes (opens Text Properties)": "Tap where the text goes (opens Text Properties)",
    "Unfold Bus: Click to place the label[ ({sch.rotateCcw} rotates)], then draw its wire": "Unfold Bus: Tap to place the label, then draw its wire",
    "Click to place the next point; Esc stops the chain (drawn segments stay)": "Tap to place the next point",
    "Click the next point; double-click[ or press {sym.finish}] to finish": "Tap the next point; double-tap to finish",
    [CORNER]: "Tap to add a corner; to finish, double-tap or tap a bus",
    "Zone cutout: click corners to cut out, double-click to close (Esc to stop)": "Zone cutout: tap corners to cut out, double-tap to close",
    "Click the second point of the mirror line. Hold Ctrl for 45° steps.": "Tap the second point of the mirror line.",
    "Measure Tool: Click or drag. Hold Shift for 45° steps. Esc clears the ruler.": "Measure Tool: Tap or drag.",
    "Click a capacitor on the schematic (Esc cancels).": "Tap a capacitor on the schematic.",
    "Right-click anywhere for quick actions.": "Touch and hold anywhere for quick actions.",
  };
  expect(Object.keys(says).map(tapText)).toEqual(Object.values(says));
});
