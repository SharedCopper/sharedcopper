// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A plugin's list to pick from (view.ts, "list"): a press turns an item on or off, or (where only one is picked) picks it.
// Its field finds items by what is in their names, without the plugin hearing of it.

import type { ListView } from "../../../plugins/api/src/views";
import { icon } from "../icons";
import { h } from "../pages/ui";
import type { Drawn, Room } from "./draw";

/** With fewer, there is nothing to look for. */
const FINDABLE = 9;

type Item = ListView["groups"][number]["items"][number];

export class Listed implements Drawn<ListView> {
  private readonly find = h("input", { type: "text", autocomplete: "off", spellcheck: "false", placeholder: "Find" });
  private readonly field = h("div", { className: "pv-find" }, icon("search"), this.find);
  private readonly box = h("div", { className: "pv-list-box", role: "listbox" });
  private readonly nothing = h("p", { className: "pv-list-empty" });
  readonly el = h("div", { className: "pv-list" }, this.field, this.nothing, this.box);
  private v: ListView | null = null;
  private rows = new Map<string, { el: HTMLElement; item: Item }>();
  /** What was pressed here that the plugin hasn't answered yet: how it is meant to be. */
  private readonly meant = new Map<string, { picked: boolean; n: number }>();

  constructor(private readonly room: Room) {
    this.find.addEventListener("input", () => this.filter());
    this.find.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.find.value) {
        this.find.value = "";
        this.filter();
      } else if (e.key === "ArrowDown") this.focus(this.shown[0]);
      else if (e.key === "Enter") this.shown[0]?.click();
      else return;
      e.preventDefault();
    });
    this.box.addEventListener("click", (e) => {
      const row = (e.target as Element).closest<HTMLElement>("[data-value]");
      if (row && (e.target as Element).closest(".pv-remove")) this.remove(row.dataset.value!);
      else if (row) this.pick(row.dataset.value!);
    });
    this.box.addEventListener("dblclick", (e) => {
      const row = (e.target as Element).closest<HTMLElement>("[data-value]");
      if (row) this.open(row.dataset.value!);
    });
    this.box.addEventListener("keydown", (e) => {
      const { shown } = this;
      const at = shown.indexOf(document.activeElement as HTMLElement);
      if (at < 0) return;
      const to = { ArrowDown: at + 1, ArrowUp: at - 1, PageDown: at + 10, PageUp: at - 10, Home: 0, End: shown.length - 1 }[e.key];
      if (e.key === " " || e.key === "Enter") {
        this.pick(shown[at].dataset.value!);
        if (e.key === "Enter") this.open(shown[at].dataset.value!);
      }
      else if (e.key === "Delete") this.remove(shown[at].dataset.value!);
      else if (to === -1 && !this.field.hidden) this.find.focus();
      else if (to !== undefined) this.focus(shown[Math.min(shown.length - 1, Math.max(0, to))]);
      else return;
      e.preventDefault();
    });
  }

  private get shown() {
    return [...this.box.querySelectorAll<HTMLElement>("[data-value]:not([hidden])")];
  }

  /** (One row is the list's place for Tab) */
  private focus(row: HTMLElement | undefined) {
    if (!row) return;
    this.box.querySelector('[tabindex="0"]')?.setAttribute("tabindex", "-1");
    row.tabIndex = 0;
    row.focus();
  }

  private pick(value: string) {
    const { el, item } = this.rows.get(value)!;
    const picked = this.v!.one || !(this.meant.get(value)?.picked ?? !!item.picked);
    const n = this.room.input(this.v!.id, "pick", value);
    if (this.v!.one) {
      for (const [other, row] of this.rows) {
        this.meant.set(other, { picked: false, n });
        row.el.setAttribute("aria-selected", "false");
      }
    }
    this.meant.set(value, { picked, n });
    el.setAttribute("aria-selected", String(picked));
  }

  /** (Where any number are picked, a press only turns one on or off) */
  private open(value: string) {
    if (this.v!.one) this.room.input(this.v!.id, "done", value);
  }

  private remove(value: string) {
    if (this.rows.get(value)!.item.removable) this.room.input(this.v!.id, "remove", value);
  }

  private filter() {
    const words = this.find.value.toLowerCase().split(/\s+/).filter(Boolean);
    for (const { el, item } of this.rows.values()) el.hidden = !words.every((w) => `${item.label} ${item.note ?? ""}`.toLowerCase().includes(w));
    for (const group of this.box.children as Iterable<HTMLElement>) (group as HTMLElement).hidden = !group.querySelector("[data-value]:not([hidden])");
    const { shown } = this;
    if (shown.length && !shown.some((r) => r.tabIndex === 0)) {
      this.box.querySelector('[tabindex="0"]')?.setAttribute("tabindex", "-1");
      shown[0].tabIndex = 0;
    }
    const any = this.rows.size > 0;
    this.nothing.hidden = shown.length > 0;
    this.nothing.textContent = any ? "No matches." : (this.v?.empty ?? "");
  }

  update(v: ListView) {
    const was = this.v;
    this.v = v;
    this.box.setAttribute("aria-label", v.label);
    this.box.setAttribute("aria-multiselectable", String(!v.one));
    this.el.classList.toggle("is-one", !!v.one);
    this.box.inert = !!v.disabled;
    this.el.classList.toggle("is-disabled", !!v.disabled);
    this.find.setAttribute("aria-label", `Find in ${v.label}`);
    const what = (l: ListView) => JSON.stringify(l.groups.map((g) => [g.label, g.items.map((i) => [i.value, i.label, i.note, i.removable])]));
    if (!was || what(was) !== what(v)) this.build(v);
    for (const item of v.groups.flatMap((g) => g.items)) {
      const row = this.rows.get(item.value);
      if (!row) continue;
      row.item = item;
      const meant = this.meant.get(item.value);
      if (meant && this.room.seen < meant.n) continue;
      this.meant.delete(item.value);
      row.el.setAttribute("aria-selected", String(!!item.picked));
      const key = row.el.firstElementChild as HTMLElement;
      const color = item.picked ? `var(--series-${(item.color ?? 0) + 1})` : "";
      if (key.style.background !== color) key.style.background = color;
    }
  }

  private build(v: ListView) {
    const { activeElement } = document;
    const at = this.box.contains(activeElement) ? (activeElement as HTMLElement).dataset.value : undefined;
    const { scrollTop } = this.box;
    this.rows = new Map();
    this.box.replaceChildren(
      ...v.groups.map((g) =>
        h(
          "div",
          { className: "pv-list-group", role: "group", "aria-label": g.label },
          g.label ? h("div", { className: "pv-list-title", text: g.label, "aria-hidden": "true" }) : null,
          ...g.items.map((item) => {
            const el = h(
              "div",
              { className: "pv-list-item", role: "option", tabindex: "-1", "data-value": item.value, "aria-selected": "false" },
              h("i", { className: "pv-list-key" }),
              h("span", { className: "pv-list-name", text: item.label }),
              item.note ? h("span", { className: "pv-list-note", text: item.note }) : null,
              // (With the keyboard, Delete does it)
              item.removable ? h("button", { type: "button", className: "pv-remove", tabindex: "-1", "aria-label": `Remove ${item.label}` }, icon("close")) : null,
            );
            if (item.removable) el.setAttribute("aria-keyshortcuts", "Delete");
            this.rows.set(item.value, { el, item });
            return el;
          }),
        ),
      ),
    );
    this.field.hidden = this.rows.size < FINDABLE;
    if (this.field.hidden) this.find.value = "";
    this.filter();
    this.box.scrollTop = scrollTop;
    if (at !== undefined) this.focus(this.rows.get(at)?.el);
  }
}
