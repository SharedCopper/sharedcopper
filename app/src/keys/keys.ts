// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The keys of the commands (commands.ts) as this person has them: the defaults, and what they changed. A key handler asks
// is(event, command), and whatever shows a key asks for the command's.

import { ariaChords, chordOf, onMac, shownChord } from "./chord";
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
    defaults: keys.split(" "),
    when: when.split(" "),
    fixed: when === "fixed",
  })),
);

const BY_ID = new Map<string, Command>(COMMANDS.map((c) => [c.id, c]));

/** The editors' prefixes in the commands' ids. */
export type CommandPrefix = "board" | "sch" | "sym" | "fp" | "ds" | "gbr";

/** The command @a name of an editor, if it has it. A tool's command has the tool's name; the one that is no tool is Esc's. */
export function commandIn(editor: CommandPrefix, name: string): CommandId | undefined {
  return name ? BY_ID.get(`${editor}.${name}`)?.id : "fixed.esc";
}

/** (KiCad's F1 is for macOS, where keyboards have no Insert; elsewhere it is the browser's help.) */
const here = (chords: readonly string[]) =>
  chords.includes("Insert") && chords.includes("F1") ? (onMac() ? ["F1", "Insert"] : ["Insert"]) : chords;

/** Can @a a and @a b be meant by the same key press? */
export function together(a: Command, b: Command): boolean {
  if (a.fixed || b.fixed) return false;
  if (a.editor !== b.editor && a.editor !== "Everywhere" && b.editor !== "Everywhere") return false;
  return a.when.includes("any") || b.when.includes("any") || a.when.some((w) => b.when.includes(w));
}

export class Keys {
  /** What this person changed: the command's keys instead of the defaults (none: it has no key). */
  private changed = new Map<CommandId, readonly string[]>();
  private readonly listeners = new Set<() => void>();
  private last: { event: KeyboardEvent; chord: string | null } | null = null;

  command(id: CommandId): Command {
    return BY_ID.get(id)!;
  }

  /** The chords of @a id, the first the one that is shown. */
  of(id: CommandId): readonly string[] {
    return this.changed.get(id) ?? here(BY_ID.get(id)!.defaults);
  }

  /** Is this key press one of @a id's? (Whether it applies now is the caller's to know.) */
  is(e: KeyboardEvent, id: CommandId): boolean {
    if (this.last?.event !== e) this.last = { event: e, chord: chordOf(e) };
    const { chord } = this.last;
    return chord !== null && this.of(id).includes(chord);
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
    return COMMANDS.filter((c) => c.id !== id && together(own, c) && this.of(c.id).includes(chord));
  }

  onChange(l: () => void) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}

/** The page's. */
export const keys = new Keys();
