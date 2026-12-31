// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A key press as text, the way the guide writes it: "X", "Shift+R", "Ctrl+Shift+L", "Alt+/", "Ctrl++", "Space". The
// modifiers come in that order, and Ctrl is Cmd on a Mac.
//
// A letter goes by what is typed, so that it is the one on the keycap. Two cases go by the key's place instead: with
// Alt (macOS's Option types another character), and with a keyboard that has no Latin letters. A character typed with
// Shift ("?", "+") is that character, and Shift isn't part of it.

const NAMED: Record<string, string> = {
  " ": "Space",
  Escape: "Esc",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  ArrowUp: "Up",
  ArrowDown: "Down",
};

/** What the keys beside the letters and digits type on a US keyboard. */
const PLACES: Record<string, string> = {
  Slash: "/",
  Backslash: "\\",
  Quote: "'",
  Semicolon: ";",
  Comma: ",",
  Period: ".",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backquote: "`",
};

type KeyPress = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"> & { getModifierState?(name: string): boolean };

const MODIFIERS = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock", "Dead", "Unidentified", "Process", "Fn"]);

/** The chord of a key press, or null: only a modifier, or a key no shortcut can have. */
export function chordOf(e: KeyPress): string | null {
  // (AltGr types a character: the Ctrl and Alt that Windows reports with it are no part of it)
  const altGr = e.getModifierState?.("AltGraph") ?? false;
  const ctrl = (e.ctrlKey || e.metaKey) && !altGr;
  const alt = e.altKey && !altGr;
  const place = /^Key([A-Z])$/.exec(e.code ?? "")?.[1] ?? /^Digit(\d)$/.exec(e.code ?? "")?.[1] ?? PLACES[e.code ?? ""];
  let { key } = e;
  let shift = e.shiftKey;
  if (alt && place && !/^[a-z0-9]$/i.test(key)) key = place;
  if (MODIFIERS.has(key)) return null;
  if (key.length === 1 && key !== " ") {
    if (key.charCodeAt(0) > 0x7e && /^[A-Z]$/.test(place ?? "") && !/\p{Script=Latin}/u.test(key)) key = place!;
    if (/\p{L}/u.test(key)) key = key.toUpperCase();
    else if (key !== place) shift = false;
    // (AZERTY's digits are typed with Shift)
    else if (/\d/.test(key) && !alt) shift = false;
  } else key = NAMED[key] ?? key;
  return `${ctrl ? "Ctrl+" : ""}${alt ? "Alt+" : ""}${shift ? "Shift+" : ""}${key}`;
}

/** The parts of a chord: its modifiers and its key ("Ctrl++" ends with "+"). */
export const chordParts = (chord: string) => chord.split(/\+(?=.)/);

/** Is @a text a chord as chordOf() writes them? */
export const isChord = (text: string) => /^(Ctrl\+)?(Alt\+)?(Shift\+)?(\p{Lu}|\p{Lo}|[^\s\p{L}]|[A-Z][A-Za-z0-9]+)$/u.test(text);

export const onMac = () => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");

const SHORT: Record<string, string> = { Delete: "Del", Backspace: "Bksp", Insert: "Ins", Left: "←", Right: "→", Up: "↑", Down: "↓" };

/** A chord as this platform's keyboard has it: Ctrl is Cmd on a Mac. @a short: as a menu or a button shows it. */
export function shownChord(chord: string, short = true): string {
  return chordParts(chord)
    .map((p, i, all) => (p === "Ctrl" && onMac() ? "Cmd" : ((short && i === all.length - 1 && SHORT[p]) || p)))
    .join("+");
}

const ARIA: Record<string, string> = { Esc: "Escape", Left: "ArrowLeft", Right: "ArrowRight", Up: "ArrowUp", Down: "ArrowDown", "+": "Plus" };

/** Chords as aria-keyshortcuts has them. */
export function ariaChords(chords: readonly string[]): string {
  return chords
    .map((c) =>
      chordParts(c)
        .map((p, i, all) => (i < all.length - 1 ? (p === "Ctrl" ? (onMac() ? "Meta" : "Control") : p) : (ARIA[p] ?? p)))
        .join("+"),
    )
    .join(" ");
}
