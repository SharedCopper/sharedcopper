// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The keys of the commands (commands.ts) as this person has them: the defaults, and what they changed. A key handler asks
// is(event, command), and whatever shows a key asks for the command's.

import { ariaChords, chordOf, isChord, onMac, shownChord } from "./chord";
import { GROUPS, type CommandGroup, type CommandId, type CommandRow, type Editor } from "./commands";

export interface Command {
  id: CommandId;
  editor: Editor;
  /** The heading it is under. */
  group?: string;
  /** What it does, as the overlay and the guide say it. */
  action: string;
  /** Its default keys. */
  defaults: readonly string[];
  /** When it applies: "any", or tools and states. */
  when: readonly string[];
  /** Its keys can't be changed. */
  fixed: boolean;
}

export const COMMANDS: readonly Command[] = (GROUPS as readonly CommandGroup[]).flatMap(({ editor, name, commands }) =>
  Object.entries<CommandRow>(commands).map(([id, [keys, action, when]]) => ({
    id: id as CommandId,
    editor,
    group: name,
    action,
    defaults: keys ? keys.split(" ") : [],
    when: when.split(" "),
    fixed: when === "fixed",
  })),
);

const upToColon = (c: Command) => c.action.split(":")[0];
/** What a command does, short enough for a sentence. (“Selection filter: pads” isn't the only selection filter.) */
export const short = (c: Command) => (COMMANDS.some((o) => o !== c && o.editor === c.editor && upToColon(o) === upToColon(c)) ? c.action : c.action.split(/[:;(]/)[0].trim());

const BY_ID = new Map<string, Command>(COMMANDS.map((c) => [c.id, c]));

/** The editors' prefixes in the commands' ids. */
export type CommandPrefix = "board" | "3d" | "sch" | "sym" | "fp" | "ds" | "gbr";

/** The command @a name of an editor, if it has it. A tool's command has the tool's name; the one that is no tool is Esc's. */
export function commandIn(editor: CommandPrefix, name: string): CommandId | undefined {
  return name ? BY_ID.get(`${editor}.${name}`)?.id : "fixed.esc";
}

/** (KiCad's F1 is for macOS, where keyboards have no Insert; elsewhere it is the browser's help.) */
const here = (chords: readonly string[]) =>
  chords.includes("Insert") && chords.includes("F1") ? (onMac() ? ["F1", "Insert"] : ["Insert"]) : chords;

/** What browsers don't let a page have, or that would close it. */
const BROWSER = new Set(["Ctrl+T", "Ctrl+N", "Ctrl+W", "Ctrl+Q", "Ctrl+Shift+T", "Ctrl+Shift+N", "Ctrl+Shift+W", "Ctrl+Shift+Q", "Ctrl+PageUp", "Ctrl+PageDown", "Ctrl+F4", "Alt+F4", "F11"]);
const MACOS = new Set(["Ctrl+H", "Ctrl+M", "Ctrl+Space", "Ctrl+`"]);

/** Can @a a and @a b be meant by the same key press? */
export function together(a: Command, b: Command): boolean {
  if (a.fixed || b.fixed) return false;
  if (a.editor !== b.editor && a.editor !== "Everywhere" && b.editor !== "Everywhere") return false;
  // (Select is the tool there is when no other is in use)
  const idle = (c: Command, other: Command) => c.when.includes("idle") && other.when.includes("select");
  return a.when.includes("any") || b.when.includes("any") || idle(a, b) || idle(b, a) || a.when.some((w) => b.when.includes(w));
}

/** Two commands that have @a chord on purpose: what is going on decides which it means. */
const onPurpose = (a: Command, b: Command, chord: string) => a.defaults.includes(chord) && b.defaults.includes(chord);

/** Has a command with the @a defaults just these @a chords? */
const isDefault = (chords: readonly string[], defaults: readonly string[]) => chords.join(" ") === here(defaults).join(" ");

/** What a person changed: commands with their keys, instead of the defaults (none: the command has no key). */
export type KeyChanges = Readonly<Record<string, readonly string[]>>;

export class Keys {
  /** (With commands this version doesn't know, which another tab may.) */
  private changed: Record<string, readonly string[]> = {};
  /** The defaults that a changed command took. */
  private taken = new Map<CommandId, readonly string[]>();
  private readonly listeners = new Set<() => void>();
  private last: { event: KeyboardEvent; chord: string | null } | null = null;
  /** The commands that were sent, and whether a handler asked for them. */
  private readonly sent = new WeakMap<KeyboardEvent, { id: CommandId; heard: boolean }>();

  command(id: CommandId): Command {
    return BY_ID.get(id)!;
  }

  /** The chords of @a id, the first the one that is shown. */
  of(id: CommandId): readonly string[] {
    return this.changed[id] ?? this.taken.get(id) ?? here(BY_ID.get(id)!.defaults);
  }

  /** Is this key press one of @a id's? (Whether it applies now is the caller's to know.) */
  is(e: KeyboardEvent, id: CommandId): boolean {
    const sent = this.sent.get(e);
    if (sent) {
      if (sent.id === id) sent.heard = true;
      return sent.id === id;
    }
    if (this.last?.event !== e) this.last = { event: e, chord: chordOf(e) };
    const { chord } = this.last;
    return chord !== null && this.of(id).includes(chord);
  }

  /**
   * Do what the key of @a id does now, whatever it is: for a button that stands in for a key. False: nothing on the page
   * took it.
   */
  send(id: CommandId, at: EventTarget = document.body): boolean {
    const e = new KeyboardEvent("keydown", { key: "Unidentified", bubbles: true, cancelable: true });
    const sent = { id, heard: false };
    this.sent.set(e, sent);
    at.dispatchEvent(e);
    return sent.heard;
  }

  /** Was a key pressed, so that the pointer is where the person means? (Else a button or the command search sent it.) */
  atPointer(e: KeyboardEvent): boolean {
    return !this.sent.has(e);
  }

  /** The first of @a ids whose key this is. */
  which<T extends CommandId>(e: KeyboardEvent, ids: readonly T[]): T | undefined {
    return ids.find((id) => this.is(e, id));
  }

  /** The command's key as menus and buttons show it, or undefined: it has none. */
  shown(id: CommandId): string | undefined {
    const [first] = this.of(id);
    return first && shownChord(first);
  }

  /** @a text with the command's key: "Route tracks (X)". */
  label(text: string, id?: CommandId): string {
    const key = id && this.shown(id);
    return key ? `${text} (${key})` : text;
  }

  /** The command's keys as aria-keyshortcuts has them. */
  aria(id: CommandId): string {
    return ariaChords(this.of(id));
  }

  /** The commands @a chord would also mean if @a id had it. */
  clashes(id: CommandId, chord: string): Command[] {
    const own = this.command(id);
    return COMMANDS.filter((c) => c.id !== id && together(own, c) && !onPurpose(own, c, chord) && this.of(c.id).includes(chord));
  }

  // ---- A person's own keys

  /** Why @a chord can't be a key of @a id, or undefined: it can. */
  refused(id: CommandId, chord: string): string | undefined {
    const shown = shownChord(chord, false);
    if (/(^|\+)(Esc|Enter|Tab)$/.test(chord)) return `${shown} is reserved for navigation and dialogs.`;
    if (/^(Left|Right|Up|Down)$/.test(chord)) return "The arrow keys are reserved for navigation.";
    if (BROWSER.has(chord) || (onMac() && MACOS.has(chord))) return `${shown} is reserved by the browser or the system.`;
    const { editor } = this.command(id);
    // (A paste comes from the browser, by its key)
    const paste = COMMANDS.some((c) => c.fixed && c.defaults.includes(chord) && chord.startsWith("Ctrl+") && [c.editor, "Everywhere"].includes(editor));
    if (paste || chord === "Ctrl+V") return `${shown} is reserved for pasting.`;
  }

  /** What to save: only what differs from the defaults, so that new defaults still arrive. */
  get changes(): KeyChanges {
    return this.changed;
  }

  /** Are the keys of @a id other than its defaults? (Another command may have taken one.) */
  differs(id: CommandId): boolean {
    return !isDefault(this.of(id), this.command(id).defaults);
  }

  /** Give @a id these keys, and take them from the commands that a press would also mean. */
  set(id: CommandId, chords: readonly string[]) {
    const next = { ...this.changed };
    if (isDefault(chords, this.command(id).defaults)) delete next[id];
    else next[id] = [...chords];
    this.takeFrom(next, id, chords);
    this.load(next);
  }

  /** Give @a id its default keys back, also from a command that took them; without an id: all of them. */
  reset(id?: CommandId) {
    const next = id ? { ...this.changed } : {};
    if (id) {
      delete next[id];
      this.takeFrom(next, id, this.command(id).defaults);
    }
    this.load(next);
  }

  /** (The commands with their defaults lose theirs in load().) */
  private takeFrom(next: Record<string, readonly string[]>, id: CommandId, chords: readonly string[]) {
    const own = this.command(id);
    for (const [other, theirs] of Object.entries(next)) {
      const c = BY_ID.get(other);
      if (!c || c.id === id || !together(own, c)) continue;
      const left = theirs.filter((k) => !chords.includes(k) || onPurpose(own, c, k));
      if (left.length === theirs.length) continue;
      if (isDefault(left, c.defaults)) delete next[other];
      else next[other] = left;
    }
  }

  /** Take over @a changes: those that were saved, or another tab's. What isn't one is left out. */
  load(changes: unknown) {
    const all = changes && typeof changes === "object" ? Object.entries(changes) : [];
    this.changed = Object.fromEntries(
      all.filter(([id, chords]) => !BY_ID.get(id)?.fixed && Array.isArray(chords) && chords.every((k) => typeof k === "string" && isChord(k))),
    );
    // A key means what the person gave it, also when a later version has it as a default for something else
    this.taken = new Map();
    const own = Object.keys(this.changed).flatMap((id) => BY_ID.get(id) ?? []);
    for (const c of COMMANDS) {
      if (c.fixed || this.changed[c.id]) continue;
      const defaults = here(c.defaults);
      const left = defaults.filter((k) => !own.some((o) => this.changed[o.id].includes(k) && !onPurpose(o, c, k) && together(o, c)));
      if (left.length < defaults.length) this.taken.set(c.id, left);
    }
    for (const l of this.listeners) l();
  }

  onChange(l: () => void) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}

/** The page's. */
export const keys = new Keys();
