// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The editors' keyboard shortcut overlay (plans/keyboard-shortcuts.md): ? or the toolbar's help button opens it. It lists
// every command (keys/commands.ts) with this person's keys, and it is where they change them: click a key, press the new
// one. The editor the user is in is shown first, then "Everywhere", but for the Gerber viewer, which edits nothing: its own
// section has all of its keys.

import { Segmented } from "./collab/controls";
import { iconSvg } from "./icons";
import { chordOf, chordParts, shownChord } from "./keys/chord";
import type { CommandId, Editor as Section } from "./keys/commands";
import { COMMANDS, keys, type Command } from "./keys/keys";
import { loadKeys, saveKeys } from "./keys/saved";
import { h } from "./pages/ui";
import { attachTooltip } from "./tooltip";

export type Editor = Exclude<Section, "Everywhere">;

void loadKeys();

/** A chord ("Ctrl+Shift+L") as <kbd>s joined by +. */
function chord(text: string): HTMLElement {
  const out = h("span", { className: "chord" });
  chordParts(shownChord(text, false)).forEach((k, i) => {
    if (i) out.append("+");
    out.append(h("kbd", { text: k }));
  });
  return out;
}

/** @a chords in words. */
const inWords = (chords: readonly string[]) => chords.map((c) => shownChord(c, false)).join(" or ");
const listed = (names: string[]) => new Intl.ListFormat("en", { type: "conjunction" }).format(names);

const upToColon = (c: Command) => c.action.split(":")[0];
/** What a command does, short enough for a sentence. (“Selection filter: pads” isn't the only selection filter.) */
const short = (c: Command) => (COMMANDS.some((o) => o !== c && o.editor === c.editor && upToColon(o) === upToColon(c)) ? c.action : c.action.split(/[:;(]/)[0].trim());

/** The key that is being changed. */
interface Change {
  id: CommandId;
  /** Which of its keys; past the last: one it doesn't have yet. */
  at: number;
  /** What was pressed, and what it does now. */
  pressed?: string;
  clashes?: Command[];
  refused?: string;
}

export class ShortcutsOverlay {
  readonly dialog: HTMLDialogElement;
  private readonly editorPick: Segmented<Editor>;
  private readonly search = h("input", { type: "search", id: "shortcuts-search", placeholder: "Search shortcuts", "aria-label": "Search shortcuts", autocomplete: "off", spellcheck: "false" });
  private readonly body = h("div", { className: "shortcuts-body" });
  private readonly said = h("p", { className: "shortcuts-said" });
  /** What a screen reader says: it is always there, while the rows are made anew. */
  private readonly heard = h("div", { className: "visually-hidden", role: "status" });
  private readonly resetAll = h("span", { className: "shortcuts-reset" });
  private readonly guide = h("a", { href: "/docs", target: "_blank", rel: "noopener", text: "User guide" });
  private readonly tips: HTMLElement[] = [];
  private editor: Editor = "Board editor";
  private change: Change | null = null;
  private asking = false;

  constructor() {
    const close = h("button", { type: "button", className: "icon-btn", "aria-label": "Close", text: "✕", onclick: () => this.dialog.close() });
    this.editorPick = new Segmented<Editor>(
      "Editor",
      [
        ["Board editor", "Board"],
        ["3D view", "3D"],
        ["Schematic editor", "Schematic"],
        ["Symbol editor", "Symbol"],
        ["Footprint editor", "Footprint"],
        ["Drawing sheet editor", "Drawing sheet"],
        ["Gerber viewer", "Gerber"],
      ],
      "Board editor",
      (v) => this.show(v),
    );
    this.editorPick.el.classList.add("compact");
    // The editor choice and the search stay in view while the tables scroll
    this.editorPick.el.classList.add("shortcuts-pick");
    this.search.addEventListener("input", () => {
      this.change = null;
      this.list();
    });
    this.dialog = h(
      "dialog",
      { id: "shortcuts-dialog", className: "shortcuts-dialog", "aria-labelledby": "shortcuts-title" },
      h("div", { className: "dialog-head" }, h("h3", { id: "shortcuts-title", text: "Keyboard Shortcuts" }), close),
      h("div", { className: "shortcuts-top" }, this.editorPick.el, this.search),
      h("p", { className: "shortcuts-how", text: "Click a key to change it." }),
      this.body,
      this.heard,
      h("div", { className: "shortcuts-foot" }, this.said, h("p", {}, "Open in a new tab: ", this.guide, " · ", h("a", { href: "/docs/shortcuts", target: "_blank", rel: "noopener", text: "Default shortcuts" })), this.resetAll),
    );
    // The new key, before anything else gets it
    this.dialog.addEventListener("keydown", (e) => this.key(e), true);
    // Keep the editor's own shortcuts away while it's open; a click on the backdrop closes it
    this.dialog.addEventListener("keydown", (e) => e.stopPropagation());
    this.dialog.addEventListener("cancel", (e) => {
      if (e.target !== this.dialog || (!this.change && !this.asking)) return;
      e.preventDefault();
      this.stop();
    });
    this.dialog.addEventListener("close", () => {
      this.change = null;
      this.asking = false;
    });
    this.dialog.addEventListener("click", (e) => {
      const r = this.dialog.getBoundingClientRect();
      if (e.target === this.dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) this.dialog.close();
    });
    keys.onChange(() => this.dialog.open && !this.change && this.list());
    document.body.append(this.dialog);
  }

  /** Open it on @a editor's shortcuts (the one the user is in). */
  open(editor: Editor) {
    this.editorPick.set(editor);
    this.search.value = "";
    this.say("");
    this.show(editor);
    this.body.scrollTop = 0;
    if (!this.dialog.open) this.dialog.showModal();
  }

  /** What was done, at the bottom. */
  private say(text: string) {
    this.said.textContent = this.heard.textContent = text;
  }

  private show(editor: Editor) {
    this.editor = editor;
    this.change = null;
    this.guide.href = editor === "Gerber viewer" ? "/docs/gerber-viewer" : editor === "Drawing sheet editor" ? "/docs/drawing-sheets" : "/docs";
    this.list();
  }

  /** Does the search find @a c? Each of its words, in what the command does, its heading, or its keys. */
  private finds(c: Command): boolean {
    const text = `${c.action} ${c.group ?? ""} ${inWords(keys.of(c.id))}`.toLowerCase();
    return this.search.value.toLowerCase().split(/\s+/).every((w) => text.includes(w));
  }

  private list() {
    for (const tip of this.tips.splice(0)) tip.remove();
    const section = (editor: Section) => {
      const el = h("div", { className: "shortcut-section" });
      const found = COMMANDS.filter((c) => c.editor === editor && this.finds(c));
      for (const name of new Set(found.map((c) => c.group))) {
        if (name) el.append(h("h4", { text: name }));
        el.append(h("dl", {}, ...found.filter((c) => c.group === name).map((c) => this.row(c))));
      }
      return el;
    };
    const own = section(this.editor);
    const everywhere = this.editor === "Gerber viewer" ? null : section("Everywhere");
    this.body.replaceChildren(own);
    if (everywhere?.childElementCount) this.body.append(h("h4", { className: "shortcut-everywhere", text: "Everywhere" }), everywhere);
    if (!own.childElementCount && !everywhere?.childElementCount) this.body.append(h("p", { className: "empty-note", text: `Nothing here matches “${this.search.value.trim()}”.` }));
    this.syncReset();
  }

  private row(c: Command): HTMLElement {
    const now = keys.of(c.id);
    const change = this.change?.id === c.id ? this.change : null;
    const dt = h("dt");
    const button = (at: number, ...shows: (string | HTMLElement)[]) => {
      const b = h("button", { type: "button", className: "key-btn", "data-at": String(at), onclick: () => this.start(c.id, at) }, ...shows);
      if (change?.at === at) {
        b.classList.add("pressing");
        b.replaceChildren(change.pressed ? chord(change.pressed) : "Press a key");
        b.setAttribute("aria-label", `${change.pressed ? shownChord(change.pressed, false) : "Press a key"}: ${short(c)}`);
      } else b.setAttribute("aria-label", now[at] ? `${shownChord(now[at], false)}: change the key for ${short(c)}` : `Set a key for ${short(c)}`);
      return b;
    };
    if (c.fixed) {
      const flat = h("span", { className: "key-fixed" });
      now.forEach((k, i) => flat.append(...(i ? [" or "] : []), chord(k)));
      this.tips.push(attachTooltip(flat, "This key can't be changed", this.dialog));
      dt.append(flat);
    }
    else if (now.length) now.forEach((k, i) => dt.append(...(i ? [" or "] : []), button(i, chord(k))));
    else {
      const none = button(0, "Set key");
      none.classList.add("none");
      dt.append(none);
    }
    if (!c.fixed && !change && keys.differs(c.id)) {
      const back = h("button", { type: "button", className: "icon-btn key-reset", onclick: () => this.reset(c) });
      back.innerHTML = iconSvg("undo");
      const text = c.defaults.length ? `Reset to ${inWords(c.defaults)}` : "Reset to no key";
      back.setAttribute("aria-label", `${text}: ${short(c)}`);
      this.tips.push(attachTooltip(back, text, this.dialog));
      dt.append(back);
    }
    const row = h("div", { className: "key-row", "data-id": c.id }, dt, h("dd", { text: c.action }));
    if (change) row.append(this.asks(c, change));
    row.classList.toggle("changing", !!change);
    return row;
  }

  /** What is under the row of the key that is being changed. */
  private asks(c: Command, change: Change): HTMLElement {
    const { pressed, clashes, refused } = change;
    const button = (text: string, onclick: () => void) => h("button", { type: "button", text, onclick });
    const had = keys.of(c.id)[change.at];
    const says = refused
      ? `${refused} Press another key.`
      : clashes
        ? `${shownChord(pressed!, false)} is already the key for ${listed(clashes.map((o) => `“${short(o)}”${o.editor === c.editor || o.editor === "Everywhere" ? "" : ` (${o.editor})`}`))}. Move it here, or press another key.`
        : "Press a new key or key combination. Esc cancels.";
    this.heard.textContent = says;
    return h(
      "dd",
      { className: "key-asks" },
      h("p", { text: says }),
      h(
        "div",
        { className: "key-asks-actions" },
        clashes && button("Move It Here", () => this.give(c, change.at, pressed!)),
        !clashes && had && button("Remove Key", () => this.give(c, change.at)),
        button("Cancel", () => this.stop()),
      ),
    );
  }

  /** The button of a key, which has the focus while it is being changed and after. */
  private focus(id: CommandId, at = 0) {
    const buttons = this.body.querySelectorAll<HTMLElement>(`.key-row[data-id="${id}"] .key-btn`);
    (buttons[at] ?? buttons[buttons.length - 1])?.focus();
  }

  private start(id: CommandId, at: number) {
    this.say("");
    this.asking = false;
    this.change = { id, at };
    this.list();
    this.focus(id, at);
    this.body.querySelector(".key-asks")?.scrollIntoView({ block: "nearest" });
  }

  /** Leave the key as it was, or all of them. */
  private stop() {
    const { change } = this;
    this.change = null;
    this.asking = false;
    this.list();
    if (change) this.focus(change.id, change.at);
    else this.resetAll.querySelector("button")?.focus();
  }

  private key(e: KeyboardEvent) {
    const { change } = this;
    if (!change) return;
    const pressed = chordOf(e);
    // The buttons under the row work with the keyboard too
    const buttons = (e.target as HTMLElement).closest(".key-asks-actions");
    if (pressed === "Tab" || pressed === "Shift+Tab" || (buttons && (pressed === "Enter" || pressed === "Space"))) return;
    e.preventDefault();
    e.stopPropagation();
    if (!pressed || e.repeat) return;
    if (pressed === "Esc") return this.stop();
    const c = keys.command(change.id);
    const refused = keys.refused(c.id, pressed);
    const clashes = refused ? [] : keys.clashes(c.id, pressed);
    if (!refused && !clashes.length) return this.give(c, change.at, pressed);
    this.change = { id: c.id, at: change.at, pressed, ...(refused ? { refused } : { clashes }) };
    this.list();
    // (Enter moves the key, and any other key is the next one to try)
    if (clashes.length) this.body.querySelector<HTMLElement>(".key-asks-actions button")!.focus();
    else this.focus(c.id, change.at);
  }

  /** Its key number @a at is @a pressed from now on, or it's gone. */
  private give(c: Command, at: number, pressed?: string) {
    const lose = pressed ? keys.clashes(c.id, pressed) : [];
    const next = [...keys.of(c.id)];
    const had = next[at];
    next.splice(at, 1, ...(pressed && !next.includes(pressed) ? [pressed] : pressed === next[at] ? [pressed!] : []));
    this.change = null;
    keys.set(c.id, next);
    void saveKeys();
    const without = lose.filter((o) => !keys.of(o.id).length).map((o) => `“${short(o)}”`);
    this.done(c, `${pressed ? `${shownChord(pressed, false)}: ${short(c)}.` : `Removed ${shownChord(had, false)} from “${short(c)}”.`}${without.length ? ` ${listed(without)} ${without.length > 1 ? "have" : "has"} no key now.` : ""}`, at);
  }

  private reset(c: Command) {
    this.change = null;
    keys.reset(c.id);
    void saveKeys();
    this.done(c, `Reset “${short(c)}”.`);
  }

  private done(c: Command, says: string, at = 0) {
    this.list();
    this.say(says);
    this.focus(c.id, at);
    this.body.querySelector(`.key-row[data-id="${c.id}"]`)?.classList.add("key-flash");
  }

  /** Reset all of them, which asks first, in its place. */
  private syncReset() {
    const button = (text: string, onclick: () => void) => h("button", { type: "button", text, onclick });
    const any = COMMANDS.some((c) => !c.fixed && keys.differs(c.id));
    if (!any) this.asking = false;
    const ask = (on: boolean) => {
      this.change = null;
      this.asking = on;
      this.say("");
      this.list();
      this.resetAll.querySelector("button")?.focus();
    };
    this.resetAll.replaceChildren(
      ...(!any
        ? []
        : !this.asking
          ? [button("Reset All…", () => ask(true))]
          : [
              h("span", { text: "Reset the shortcuts of all editors?" }),
              button("Reset All", () => {
                keys.reset();
                void saveKeys();
                this.list();
                this.say("All shortcuts are back to their defaults.");
                this.search.focus();
              }),
              button("Cancel", () => this.stop()),
            ]),
    );
  }
}

/** Whether a key press (or a paste) belongs to a text field (where ? is just a character). */
export function typing(e: Event): boolean {
  const t = e.target;
  return t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || (t instanceof HTMLElement && t.isContentEditable);
}
