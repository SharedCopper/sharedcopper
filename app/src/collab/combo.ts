// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One of many choices, picked by typing part of its name: a text input (role="combobox") with the matches under it. For
// up to five choices use a Segmented, for a few dozen a MenuPick.

import { icon } from "../icons";
import { h } from "../pages/ui";

/** Matches shown at once. */
const SHOWN = 8;

let ids = 0;

export class Combo {
  readonly el: HTMLDivElement;
  readonly input: HTMLInputElement;
  private readonly list: HTMLDivElement;
  private matches: string[] = [];
  private at = -1;

  /** @a names: every choice; @a value: the one picked; @a onPick: one was picked from the list; @a placeholder: what to
   *  type (the list then opens with the input). */
  constructor(
    label: string,
    private readonly names: string[],
    value: string,
    private readonly onPick?: () => void,
    placeholder?: string,
  ) {
    const id = `combo-${++ids}`;
    this.list = h("div", { id, className: "combo-list", role: "listbox", "aria-label": label, hidden: true });
    this.input = h("input", { type: "text", role: "combobox", "aria-controls": id, "aria-expanded": "false", "aria-autocomplete": "list", autocomplete: "off", spellcheck: "false", value, ...(placeholder && { placeholder }) });
    this.el = h("div", { className: "combo" }, h("label", { className: "field" }, h("span", { text: label }), h("div", { className: "combo-box" }, this.input, icon("chevronDown"))), this.list);
    this.input.addEventListener("input", () => this.show(true));
    this.input.addEventListener("focus", () => {
      this.input.select();
      if (placeholder) this.show();
    });
    this.input.addEventListener("click", () => this.list.hidden && this.show());
    this.input.addEventListener("blur", () => this.close());
    this.input.addEventListener("keydown", (e) => this.key(e));
    // (Before the blur: the click would come too late)
    this.list.addEventListener("pointerdown", (e) => {
      const option = (e.target as Element).closest<HTMLElement>("[role=option]");
      if (!option) return;
      e.preventDefault();
      this.pick(Number(option.dataset.at));
    });
  }

  /** The choice, or null when the text isn't one of them. */
  get(): string | null {
    const text = this.input.value.trim();
    return this.names.find((n) => n === text) ?? this.names.find((n) => n.toLowerCase() === text.toLowerCase()) ?? null;
  }

  /** @a typed: for what was typed, even when that is a whole name. */
  private show(typed = false) {
    // (opened on the one picked: every choice)
    const text = typed || !this.get() ? this.input.value.trim().toLowerCase() : "";
    // (the name itself first, then those that begin with it)
    const rank = (n: string) => (n === text ? 0 : n.startsWith(text) ? 1 : 2);
    const found = this.names
      .map((name) => ({ name, low: name.toLowerCase() }))
      .filter(({ low }) => low.includes(text))
      .sort((a, b) => rank(a.low) - rank(b.low))
      .map(({ name }) => name);
    this.matches = found.slice(0, SHOWN);
    this.at = this.matches.length ? Math.max(0, this.matches.indexOf(this.get() ?? "")) : -1;
    const more = found.length - this.matches.length;
    this.list.replaceChildren(
      ...this.matches.map((n, i) => h("div", { role: "option", id: `${this.list.id}-${i}`, className: "combo-option", "data-at": i, text: n })),
      ...(more ? [h("p", { className: "dlg-note", role: "presentation", text: `${more} more. Type more of the name.` })] : []),
      ...(found.length ? [] : [h("p", { className: "dlg-note", role: "presentation", text: "No matches." })]),
    );
    this.list.hidden = false;
    this.input.setAttribute("aria-expanded", "true");
    this.mark();
  }

  private close() {
    this.list.hidden = true;
    this.input.setAttribute("aria-expanded", "false");
    this.input.removeAttribute("aria-activedescendant");
  }

  private pick(i: number) {
    this.input.value = this.matches[i];
    this.input.removeAttribute("aria-invalid");
    this.close();
    this.onPick?.();
  }

  private mark() {
    [...this.list.querySelectorAll("[role=option]")].forEach((o, i) => o.setAttribute("aria-selected", String(i === this.at)));
    if (this.at >= 0) this.input.setAttribute("aria-activedescendant", `${this.list.id}-${this.at}`);
    else this.input.removeAttribute("aria-activedescendant");
  }

  private key(e: KeyboardEvent) {
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (step) {
      if (this.list.hidden) this.show();
      else if (this.matches.length) {
        this.at = (this.at + step + this.matches.length) % this.matches.length;
        this.mark();
      }
    } else if (e.key === "Enter" && !this.list.hidden && this.at >= 0) this.pick(this.at);
    else if (e.key === "Escape" && !this.list.hidden) this.close();
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
}
