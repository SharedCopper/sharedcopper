// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Whether fingers are in use, which can change with each press on a computer that has a touchscreen too, and the hints
// in words that fit them: a finger taps, and has no keys to press (touch-bar.ts has their buttons).

export const fingers = { on: globalThis.matchMedia?.("(pointer: coarse)").matches ?? false };

const mark = () => document.documentElement.classList.toggle("fingers", fingers.on);

if (globalThis.window?.document) {
  mark();
  window.addEventListener(
    "pointerdown",
    (e) => {
      const on = e.pointerType === "touch";
      if (on === fingers.on) return;
      fingers.on = on;
      mark();
    },
    true,
  );
}

const TAPS: [RegExp, string][] = [
  // What a key does, in brackets or in a clause of its own
  [/ \((?:[^()]*, )?(?:Esc|R|F|X)\b[^()]*\)/g, ""],
  [/; Esc [^;.]*/g, ""],
  [/ Hold (?:Ctrl|Shift|Alt|⌘|⌥) [^.]*\./g, ""],
  [/ Esc [^.]*\./g, ""],
  // The End key, where a double click does the same
  [/, ([^,;]*), or press End/g, " or $1"],
  [/ or press End/g, ""],
  [/, press End, or/g, " or"],
  // (Its other name keeps "click" out of the way of the next)
  [/\bRight-click/g, "Touch and hold"],
  [/\bright-click/g, "touch and hold"],
  [/\bClick/g, "Tap"],
  [/\bclick/g, "tap"],
];

/** @a text, a hint, for what the user points with. */
export const tapText = (text: string) => (fingers.on ? TAPS.reduce((t, [from, to]) => t.replace(from, to), text) : text);
