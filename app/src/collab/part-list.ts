// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The search box and the list of library parts under it, as the symbol and footprint choosers have them. Typing
// searches, and the first match is picked; the arrow and page keys move the pick while the search keeps the focus.

import type { LibraryScope } from "../protocol";
import { pinnedMark } from "./pin-library";

/** The most a list shows. */
export const LISTED = 200;

export interface ListedPart {
  lib: string;
  name: string;
  descr: string;
  scope: LibraryScope;
  /** Its library is pinned. */
  pinned?: boolean;
}

/** How a list marks a library that isn't an official one. */
export const scopeTag = (scope: LibraryScope) => (scope === "project" ? " · project" : scope === "org" ? " · organization" : scope === "user" ? " · yours" : "");

export const partId = (p: { lib: string; name: string }) => `${p.lib}:${p.name}`;

/** KiCad's long names break after a "_" or ":" when they don't fit, not inside a word. */
export function breakable(name: string): (Node | string)[] {
  return name.split(/(?<=[_:])/).flatMap((piece, i) => (i ? [document.createElement("wbr"), piece] : [piece]));
}

export interface PartListOptions<P> {
  /** The search input's and the list's element ids. */
  searchId: string;
  listId: string;
  /** What the list is of, for screen readers ("Symbols"). */
  label: string;
  /** What a part is called in the list, if not by its library and name. */
  labelOf?(part: P): string;
  /** The matches of the search text, best first, and how many parts there are to search. */
  find(query: string): P[];
  total(): number;
  /** Another part is picked (null: nothing matches). */
  onPick(part: P | null): void;
  /** Double-clicked, or Enter in the list: the part picked is the choice. */
  onChoose(): void;
}

export class PartList<P extends ListedPart> {
  readonly search: HTMLInputElement;
  readonly list: HTMLDivElement;
  /** "12 of 14,000" */
  readonly count = Object.assign(document.createElement("span"), { className: "fp-count" });
  /** What the list says when nothing matches. */
  empty: () => Node[] = () => [document.createTextNode("Nothing matches.")];
  private parts: P[] = [];
  private at = -1;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly opts: PartListOptions<P>) {
    this.search = Object.assign(document.createElement("input"), { type: "search", id: opts.searchId, spellcheck: false, autocomplete: "off" });
    const attrs = { role: "combobox", "aria-expanded": "true", "aria-autocomplete": "list", "aria-controls": opts.listId, "aria-label": `Search ${opts.label.toLowerCase()}` };
    for (const [k, v] of Object.entries(attrs)) this.search.setAttribute(k, v);
    this.list = Object.assign(document.createElement("div"), { id: opts.listId, className: "sym-list", tabIndex: 0 });
    this.list.setAttribute("role", "listbox");
    this.list.setAttribute("aria-label", opts.label);
    this.search.addEventListener("input", () => {
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => this.fill(), 120);
    });
    const move = (e: KeyboardEvent) => {
      const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : e.key === "PageDown" ? 10 : e.key === "PageUp" ? -10 : 0;
      if (!step || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      this.settle();
      if (this.parts.length) this.pickAt(Math.max(0, Math.min(this.parts.length - 1, this.at + step)));
    };
    this.search.addEventListener("keydown", move);
    this.list.addEventListener("keydown", (e) => {
      if (e.target !== this.list) return; // (a button of the empty list's)
      if ((e.key === "Home" || e.key === "End") && this.parts.length) {
        e.preventDefault();
        this.pickAt(e.key === "Home" ? 0 : this.parts.length - 1);
      } else if (e.key === "Enter") {
        e.preventDefault();
        opts.onChoose();
      } else move(e);
    });
    const indexOf = (e: Event) => {
      const option = (e.target as Element).closest("[role=option]");
      return option ? [...this.list.children].indexOf(option) : -1;
    };
    this.list.addEventListener("click", (e) => {
      const i = indexOf(e);
      if (i >= 0) this.pickAt(i);
    });
    this.list.addEventListener("dblclick", (e) => {
      if (indexOf(e) >= 0) opts.onChoose();
    });
  }

  get picked(): P | null {
    return this.parts[this.at] ?? null;
  }

  /** Pick the first part listed that @a is says yes to. */
  pick(is: (p: P) => boolean) {
    const i = this.parts.findIndex(is);
    if (i >= 0) this.pickAt(i);
  }

  /** Search for what was typed now, not after the pause in typing. */
  settle() {
    if (this.timer) this.fill();
  }

  /** The matches of the search text, the first one picked; @a keep: the one picked now, if it's still there. */
  fill(keep = false) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const was = keep && this.picked ? partId(this.picked) : null;
    this.parts = this.opts.find(this.search.value);
    this.at = -1;
    this.count.textContent = `${this.parts.length}${this.parts.length === LISTED ? "+" : ""} of ${this.opts.total().toLocaleString("en-US")}`;
    this.list.replaceChildren(
      ...this.parts.map((p, i) => {
        const o = Object.assign(document.createElement("div"), { className: "sym-option", id: `${this.list.id}-${i}` });
        o.setAttribute("role", "option");
        o.setAttribute("aria-selected", "false");
        o.dataset.id = partId(p);
        const name = Object.assign(document.createElement("span"), { className: "sym-name" });
        name.append(...breakable(this.opts.labelOf?.(p) ?? partId(p)), scopeTag(p.scope));
        if (p.pinned) name.append(" ", pinnedMark());
        o.append(
          name,
          Object.assign(document.createElement("span"), { className: "sym-descr", textContent: p.descr }),
        );
        return o;
      }),
    );
    if (!this.parts.length) {
      const none = Object.assign(document.createElement("div"), { className: "sym-none" });
      none.append(...this.empty());
      this.list.append(none);
      this.search.removeAttribute("aria-activedescendant");
      this.list.removeAttribute("aria-activedescendant");
      this.opts.onPick(null);
      return;
    }
    this.list.scrollTop = 0;
    this.pickAt(Math.max(0, was ? this.parts.findIndex((p) => partId(p) === was) : 0));
  }

  private pickAt(i: number) {
    if (i === this.at) return;
    this.list.children[this.at]?.setAttribute("aria-selected", "false");
    this.at = i;
    const el = this.list.children[i] as HTMLElement;
    el.setAttribute("aria-selected", "true");
    this.search.setAttribute("aria-activedescendant", el.id);
    this.list.setAttribute("aria-activedescendant", el.id);
    el.scrollIntoView({ block: "nearest" });
    this.opts.onPick(this.parts[i]);
  }
}
