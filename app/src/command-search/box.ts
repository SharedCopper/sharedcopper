// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The command search (plans/command-search.md): Ctrl+K or the toolbar's button opens a box that finds any command by name,
// and Enter or a press does it. Empty, it lists them all, the recently used first. What can't be done now is listed too,
// faint, with the reason. What there is to find comes from its sources (entries.ts).

import { fingers } from "../fingers";
import { iconSvg } from "../icons";
import { onMac } from "../keys/chord";
import { chord } from "../keys/keycaps";
import { keys } from "../keys/keys";
import { h } from "../pages/ui";
import { typing } from "../shortcuts-overlay";
import type { Entry, Source } from "./entries";
import { search } from "./match";

const RECENT_KEY = "sharedcopper.commandSearch.recent";
/** How many of those used recently are kept, and how many are shown. */
const KEPT = 20;
const SHOWN = 5;

function recentIds(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [];
  } catch {
    return []; // (storage is off, or holds something else)
  }
}

function remember(id: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...recentIds().filter((i) => i !== id)].slice(0, KEPT)));
  } catch {
    // (storage is off: nothing is recent)
  }
}

const FIND = "Find a tool, setting, or command";

export class CommandSearch {
  readonly dialog: HTMLDialogElement;
  private readonly input = h("input", {
    type: "text",
    id: "command-search-input",
    role: "combobox",
    placeholder: FIND,
    "aria-label": FIND,
    "aria-controls": "command-search-list",
    "aria-expanded": "true",
    "aria-autocomplete": "list",
    autocomplete: "off",
    autocapitalize: "off",
    spellcheck: "false",
    enterkeyhint: "go",
  });
  private readonly listEl = h("div", { id: "command-search-list", className: "cs-list", role: "listbox", "aria-label": "Tools, settings, and commands" });
  private readonly empty = h("p", { className: "empty-note cs-empty", hidden: true });
  /** What a screen reader says: how many there are, and why one can't be done. */
  private readonly says = h("div", { className: "visually-hidden", role: "status" });
  private entries: Entry[] = [];
  /** The entries as they are listed, and the option of each. */
  private listed: { entry: Entry; el: HTMLElement }[] = [];
  /** The one Enter chooses; -1: none. */
  private at = -1;

  /** @a button: the toolbar's, which opens it too. @a sources: what there is to find, in this order. */
  constructor(
    private readonly button: HTMLElement,
    private readonly sources: readonly Source[],
  ) {
    const close = h("button", { type: "button", className: "icon-btn", "aria-label": "Close", text: "✕", onclick: () => this.dialog.close() });
    const icon = h("span", { className: "cs-icon", "aria-hidden": "true" });
    icon.innerHTML = iconSvg("search");
    this.dialog = h("dialog", { id: "command-search", className: "command-search", "aria-label": FIND }, h("div", { className: "cs-head" }, icon, this.input, close), this.listEl, this.empty, this.says);
    document.body.append(this.dialog);

    button.addEventListener("click", () => this.open());
    this.input.addEventListener("input", () => this.list());
    this.dialog.addEventListener("keydown", (e) => this.key(e));
    this.dialog.addEventListener("click", (e) => {
      const r = this.dialog.getBoundingClientRect();
      if (e.target === this.dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) this.dialog.close();
    });
    // (The text keeps the focus, and a phone its keyboard)
    this.listEl.addEventListener("mousedown", (e) => e.preventDefault());
    const option = (e: Event) => this.listed.findIndex(({ el }) => el.contains(e.target as Node));
    // (Not when the list moves under a pointer at rest)
    this.listEl.addEventListener("pointermove", (e) => {
      const at = option(e);
      if (at >= 0 && at !== this.at && e.pointerType !== "touch") this.go(at, false);
    });
    this.listEl.addEventListener("click", (e) => {
      const at = option(e);
      if (at >= 0) this.choose(at);
    });
    // Before the editors' keys (capture)
    window.addEventListener(
      "keydown",
      (e) => {
        if (!keys.is(e, "app.commandSearch")) return;
        const { open } = this.dialog;
        if (!open && document.querySelector("dialog[open]")) return;
        // (A letter is just that in a text field, and a Mac's own Ctrl+K deletes the rest of the line)
        if (typing(e) && !(onMac() ? e.metaKey : e.ctrlKey)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (open) this.dialog.close();
        else this.open();
      },
      true,
    );
  }

  open() {
    // (As a press outside an open menu closes it)
    this.dialog.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerType: fingers.on ? "touch" : "mouse" }));
    // (This editor's first, whichever source they're from)
    this.entries = this.sources.flatMap((source) => source()).sort((a, b) => Number(b.here) - Number(a.here));
    this.input.value = "";
    this.dialog.showModal();
    this.list();
    this.input.focus();
  }

  private list() {
    const query = this.input.value;
    const recent = recentIds();
    this.listed = [];
    this.listEl.replaceChildren();
    if (query.trim()) {
      // (Of two that fit as well: this editor's, one used lately, and one that can be done)
      const found = search(this.entries, query, (e) => (e.here ? 0.25 : 0) + (recent.includes(e.id) ? 0.15 : 0) - (e.blocked ? 0.3 : 0));
      this.listEl.append(...found.map((e) => this.option(e, true)));
      this.say(found.length === 1 ? "1 result" : found.length ? `${found.length} results` : "");
    } else {
      const byId = new Map(this.entries.map((e) => [e.id, e]));
      const lately = recent.flatMap((id) => byId.get(id) ?? []).slice(0, SHOWN);
      if (lately.length) this.group("Recently used", lately, true);
      for (const where of new Set(this.entries.map((e) => e.where))) this.group(where, this.entries.filter((e) => e.where === where), false);
      this.say("");
    }
    const none = !this.listed.length;
    this.empty.hidden = !none;
    this.empty.textContent = none ? `Nothing matches “${query.trim()}”.` : "";
    if (none) this.say(this.empty.textContent);
    this.input.setAttribute("aria-expanded", String(!none));
    this.listEl.scrollTop = 0;
    this.go(none ? -1 : 0, false);
  }

  private group(name: string, entries: Entry[], where: boolean) {
    const id = `command-search-group-${this.listEl.childElementCount}`;
    this.listEl.append(h("div", { role: "group", "aria-labelledby": id }, h("div", { id, className: "cs-heading", role: "presentation", text: name }), ...entries.map((e) => this.option(e, where))));
  }

  /** @a where: say where it is too. */
  private option(entry: Entry, where: boolean): HTMLElement {
    // (For a screen reader, which reads an option as one text)
    const pause = (mark: string) => h("span", { className: "visually-hidden", text: mark });
    const el = h(
      "div",
      { id: `command-search-option-${this.listed.length}`, className: "cs-option", role: "option", "aria-selected": "false", "aria-disabled": entry.blocked ? "true" : undefined, "data-id": entry.id },
      h(
        "span",
        { className: "cs-text" },
        h("span", { className: "cs-name", text: entry.name }),
        where && h("span", { className: "cs-where" }, pause(", "), entry.where),
        entry.blocked && h("span", { className: "cs-why" }, pause(". "), entry.blocked),
      ),
      entry.key && h("span", { className: "cs-key" }, pause(". "), chord(entry.key)),
    );
    this.listed.push({ entry, el });
    return el;
  }

  /** Mark option @a at, for Enter. */
  private go(at: number, scroll = true) {
    this.listed[this.at]?.el.setAttribute("aria-selected", "false");
    this.at = at;
    const el = this.listed[at]?.el;
    if (!el) return this.input.removeAttribute("aria-activedescendant");
    el.setAttribute("aria-selected", "true");
    this.input.setAttribute("aria-activedescendant", el.id);
    if (!scroll) return;
    // (With the heading over the first)
    if (at === 0) this.listEl.scrollTop = 0;
    else el.scrollIntoView({ block: "nearest" });
  }

  private key(e: KeyboardEvent) {
    // Keep the editor's own keys away while it's open
    e.stopPropagation();
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.target !== this.input) return;
    const n = this.listed.length;
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key];
    if (step && n) {
      e.preventDefault();
      // (Around the ends one at a time only)
      this.go(Math.abs(step) === 1 ? (this.at + step + n) % n : Math.max(0, Math.min(n - 1, this.at + step)));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (!e.repeat && this.at >= 0) this.choose(this.at);
    }
  }

  private choose(at: number) {
    const { entry, el } = this.listed[at];
    this.go(at);
    if (entry.blocked) {
      // (Emptied first: the same words again are no news to a screen reader)
      this.say("");
      requestAnimationFrame(() => this.say(`${entry.name}: ${entry.blocked}`));
      el.classList.remove("cs-no");
      void el.offsetWidth; // restart the animation
      el.classList.add("cs-no");
      return;
    }
    remember(entry.id);
    // The focus goes back where it was, but not to the button: the next key is the editor's
    this.dialog.close();
    if (document.activeElement === this.button) this.button.blur();
    void entry.run();
  }

  private say(text: string) {
    this.says.textContent = text;
  }
}
