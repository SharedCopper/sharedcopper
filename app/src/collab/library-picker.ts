// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Which library something is saved in: the project's, its organization's, and the user's own, in a list, with "New library…" last, which
// asks for its name and whose it is (Save a Copy, Save as Design Block). It opens at the library used last.

import { iconSvg } from "../icons";
import { h } from "../pages/ui";
import { Segmented } from "./controls";
import { breakable } from "./part-list";

/** Whose libraries they are. */
export interface LibraryOwner {
  id: string;
  /** "This Project", the organization's name, "All My Projects" */
  label: string;
}

export interface LibraryPlace {
  /** Its owner's id. */
  owner: string;
  /** What the list calls it. */
  name: string;
  /** Its path among its owner's files. */
  path: string;
}

function newIcon() {
  const icon = h("span", { className: "save-copy-plus", "aria-hidden": "true" });
  icon.innerHTML = iconSvg("plus");
  return icon;
}

export class LibraryPicker {
  /** The list, and what a new library needs (a dialog's body has them under each other). */
  readonly el: HTMLElement[];
  /** The new library's name. */
  readonly created = h("input", { type: "text", autocomplete: "off", spellcheck: "false" });
  readonly list: HTMLDivElement;
  private readonly places: (LibraryPlace | null)[];
  private readonly options: HTMLDivElement[];
  private readonly fresh: HTMLDivElement;
  private readonly whose: Segmented<string>;
  private at = 0;

  /** @a id: its elements' prefix. @a remembered: where the browser keeps the library used last. */
  constructor(
    id: string,
    owners: LibraryOwner[],
    places: LibraryPlace[],
    private readonly remembered: string,
    private readonly onPick: () => void = () => undefined,
  ) {
    this.places = [...places, null];
    this.whose = new Segmented<string>("Available in", owners.map((o) => [o.id, o.label]), owners[0].id);
    this.whose.el.classList.add("compact", "wrap");
    const labels = new Map(owners.map((o) => [o.id, o.label]));
    this.options = this.places.map((p, i) =>
      h(
        "div",
        { className: "sym-option", role: "option", id: `${id}-${i}`, onclick: () => this.pickAt(i, true) },
        p ? h("span", { className: "sym-name" }, ...breakable(p.name)) : h("span", { className: "sym-name save-copy-fresh" }, newIcon(), "New library…"),
        p && owners.length > 1 && h("span", { className: "sym-descr", text: labels.get(p.owner) }),
      ),
    );
    this.list = h("div", { className: "sym-list save-copy-list", role: "listbox", tabindex: "0", "aria-label": "Library" }, ...this.options);
    this.list.addEventListener("keydown", (e) => {
      const to: Record<string, number> = { ArrowDown: this.at + 1, ArrowUp: this.at - 1, Home: 0, End: this.places.length - 1 };
      if (to[e.key] === undefined || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      this.pickAt(Math.max(0, Math.min(this.places.length - 1, to[e.key])));
    });
    this.fresh = h(
      "div",
      { className: "save-copy-new" },
      h("label", { className: "field" }, h("span", { text: "Library name" }), this.created),
      owners.length > 1 ? h("div", { className: "field" }, h("span", { text: "Available in" }), this.whose.el) : false,
    );
    this.el = [h("div", { className: "field" }, h("span", { text: "Library" }), this.list), this.fresh];
  }

  /** Where it goes: a library there is, or (null) a new one of `owner`'s, named `create`. */
  get picked(): { owner: string; place: LibraryPlace | null; create: string } {
    const place = this.places[this.at];
    return { owner: place?.owner ?? this.whose.get(), place, create: place ? "" : this.created.value.trim() };
  }

  /** Pick the first library @a is says yes to, else the one used last (once the list is on the page: it scrolls there). */
  start(is: (p: LibraryPlace) => boolean = () => false) {
    let last = "";
    try {
      last = localStorage.getItem(this.remembered) ?? "";
    } catch {
      // private window: nothing remembered
    }
    const find = (test: (p: LibraryPlace) => boolean) => this.places.findIndex((p) => p && test(p));
    const wanted = find(is);
    this.pickAt(Math.max(0, wanted < 0 ? find((p) => `${p.owner} ${p.path}` === last) : wanted));
  }

  /** The library at @a path of @a owner's is offered first next time. */
  remember(owner: string, path: string) {
    try {
      localStorage.setItem(this.remembered, `${owner} ${path}`);
    } catch {
      // private window: not remembered
    }
  }

  private pickAt(i: number, chosen = false) {
    this.at = i;
    this.options.forEach((o, n) => o.setAttribute("aria-selected", String(n === i)));
    this.list.setAttribute("aria-activedescendant", this.options[i].id);
    this.options[i].scrollIntoView({ block: "nearest" });
    this.fresh.hidden = this.places[i] !== null;
    if (chosen && !this.places[i]) this.created.focus();
    this.onPick();
  }
}

/** Say in @a error why the dialog's entry @a at won't do, and go there. @a suggested: it has a name now that would do. */
export function refuseEntry(error: HTMLElement, at: HTMLInputElement, why: string, suggested = false): false {
  error.textContent = why;
  error.classList.toggle("note", suggested);
  if (!suggested) at.setAttribute("aria-invalid", "true");
  at.setAttribute("aria-describedby", error.id);
  at.focus();
  at.select();
  return false;
}
