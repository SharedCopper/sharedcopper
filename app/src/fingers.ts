// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Whether fingers are in use, which can change with each press on a computer that has a touchscreen too, and the hints
// in words that fit them: a finger taps, and has no keys to press (touch-bar.ts has their buttons).

import type { CommandId } from "./keys/commands";
import { keys } from "./keys/keys";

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
  [/ \((?:[^()]*, )?Esc\b[^()]*\)/g, ""],
  [/; Esc [^;.]*/g, ""],
  [/ Hold (?:Ctrl|Shift|Alt|⌘|⌥) [^.]*\./g, ""],
  [/ Esc [^.]*\./g, ""],
  // (Its other name keeps "click" out of the way of the next)
  [/\bRight-click/g, "Touch and hold"],
  [/\bright-click/g, "touch and hold"],
  [/\bClick/g, "Tap"],
  [/\bclick/g, "tap"],
];

/** What a hint says of keys: "[ ({sch.rotateCcw} rotates, {sch.mirrorH} mirrors)]", "double-click[, press {sch.finish},] or …". */
const KEYS = /\[([^[\]|]*\{\w+\.[\w.]+\}[^[\]|]*)(?:\|([^[\]]*))?\]/g;

/** The part @a says of a hint: with its keys, or @a otherwise if there are none. In brackets, each of its clauses is by itself. */
function withKeys(says: string, otherwise = ""): string {
  if (fingers.on) return otherwise;
  const filled = (part: string) => {
    let all = true;
    const text = part.replace(/\{([\w.]+)\}/g, (_, id) => keys.shown(id as CommandId) ?? ((all = false), ""));
    return all ? text : null;
  };
  const list = /^ \((.*)\)$/.exec(says);
  if (!list) return filled(says) ?? otherwise;
  const clauses = list[1].split(", ").map(filled).filter((c) => c !== null);
  return clauses.length ? ` (${clauses.join(", ")})` : otherwise;
}

/** @a text, a hint, for what the user points with, with the keys they have. */
export function tapText(text: string): string {
  const said = text.replace(KEYS, (_, says: string, otherwise?: string) => withKeys(says, otherwise));
  return fingers.on ? TAPS.reduce((t, [from, to]) => t.replace(from, to), said) : said;
}
