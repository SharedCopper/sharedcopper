// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, expect, test } from "bun:test";
import { fingers, tapText } from "../../src/fingers";

afterEach(() => {
  fingers.on = false;
});

test("a hint stays as it is for a mouse", () => {
  expect(tapText("Click to place (R rotates, X and Y mirror)")).toBe("Click to place (R rotates, X and Y mirror)");
});

test("a finger taps, and has no keys", () => {
  fingers.on = true;
  const says: Record<string, string> = {
    "Click to place (R rotates, X and Y mirror)": "Tap to place",
    "Click to place the pad (R rotates, F flips)": "Tap to place the pad",
    "Placing R1: click to place (R rotate, F flip, Esc when done)": "Placing R1: tap to place",
    "Click where the text goes (opens Text Properties)": "Tap where the text goes (opens Text Properties)",
    "Click to place; wires detach (R rotates, X and Y mirror)": "Tap to place; wires detach",
    "Unfold Bus: Click to place the label (R rotates), then draw its wire": "Unfold Bus: Tap to place the label, then draw its wire",
    "Click to place the next point; Esc stops the chain (drawn segments stay)": "Tap to place the next point",
    "Click the next corner; to finish, double-click or press End": "Tap the next corner; to finish, double-tap",
    "Click the next point; double-click or press End to finish": "Tap the next point; double-tap to finish",
    "Click to add a corner; to finish, double-click, press End, or click a bus": "Tap to add a corner; to finish, double-tap or tap a bus",
    "Zone: Click the next corner; to finish, double-click, click the first corner, or press End":
      "Zone: Tap the next corner; to finish, double-tap or tap the first corner",
    "Zone cutout: click corners to cut out, double-click to close (Esc to stop)": "Zone cutout: tap corners to cut out, double-tap to close",
    "Click the second point of the mirror line. Hold Ctrl for 45° steps.": "Tap the second point of the mirror line.",
    "Measure Tool: Click or drag. Hold Shift for 45° steps. Esc clears the ruler.": "Measure Tool: Tap or drag.",
    "Click a capacitor on the schematic (Esc cancels).": "Tap a capacitor on the schematic.",
    "Right-click anywhere for quick actions.": "Touch and hold anywhere for quick actions.",
  };
  expect(Object.keys(says).map(tapText)).toEqual(Object.values(says));
});
