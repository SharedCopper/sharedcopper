// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The drawing sheet's items in a list (KiCad's Design Inspector, always there): it and the canvas select together, so what
// is hidden under something else, or on the other pages, can be had too.

import { iconSvg, type IconName } from "../icons";
import { h } from "../pages/ui";
import type { SheetDrawnItem, SheetItemState } from "../protocol";
import { describe } from "./geometry";

const ICONS: Record<SheetItemState["type"], IconName> = { line: "line", rect: "rectangle", text: "text", polygon: "polygon", bitmap: "image" };

export interface SheetListDeps {
  list: HTMLElement;
  filter: HTMLInputElement;
  count: HTMLElement;
  empty: HTMLElement;
  /** The user's choice, and the item to bring into view. */
  onSelect(kiids: string[], last: string): void;
  onHover(kiid: string | null): void;
}

export class SheetList {
  private items: SheetDrawnItem[] = [];
  private selection = new Set<string>();
  private readonly rows = new Map<string, HTMLElement>();
  /** Where the keyboard is, and where Shift selects from. */
  private at: string | null = null;
  private from: string | null = null;

  constructor(private readonly d: SheetListDeps) {
    const { list, filter } = d;
    list.setAttribute("aria-multiselectable", "true");
    list.setAttribute("aria-label", "Items");
    filter.addEventListener("input", () => this.render());
    list.addEventListener("click", (e) => {
      const kiid = (e.target as Element).closest<HTMLElement>("[data-kiid]")?.dataset.kiid;
      if (kiid) this.choose(kiid, e);
    });
    list.addEventListener("pointerover", (e) => d.onHover((e.target as Element).closest<HTMLElement>("[data-kiid]")?.dataset.kiid ?? null));
    list.addEventListener("pointerleave", () => d.onHover(null));
    list.addEventListener("keydown", (e) => {
      const ids = [...this.rows.keys()];
      const i = this.at ? ids.indexOf(this.at) : -1;
      const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: ids.length - 1, PageDown: i + 10, PageUp: i - 10 }[e.key];
      if (to === undefined || !ids.length) return;
      e.preventDefault();
      e.stopPropagation();
      const kiid = ids[Math.max(0, Math.min(ids.length - 1, to))];
      this.choose(kiid, { shiftKey: e.shiftKey, ctrlKey: false, metaKey: false });
      this.rows.get(kiid)?.focus();
    });
  }

  show(items: SheetDrawnItem[], selection: string[]) {
    this.items = items;
    this.selection = new Set(selection);
    if (!this.at || !this.selection.has(this.at)) this.at = selection[0] ?? this.at;
    this.render();
  }

  /** The selection changed on the canvas: its first row into view. */
  reveal() {
    const [first] = this.selection;
    if (first) this.rows.get(first)?.scrollIntoView({ block: "nearest" });
  }

  private choose(kiid: string, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) {
    const ids = [...this.rows.keys()];
    let next: string[];
    if (e.shiftKey && this.from && ids.includes(this.from)) {
      const [a, b] = [ids.indexOf(this.from), ids.indexOf(kiid)].sort((x, y) => x - y);
      next = ids.slice(a, b + 1);
    } else {
      this.from = kiid;
      if (e.ctrlKey || e.metaKey) next = this.selection.has(kiid) ? [...this.selection].filter((k) => k !== kiid) : [...this.selection, kiid];
      else next = [kiid];
    }
    this.at = kiid;
    this.d.onSelect(next, kiid);
  }

  private render() {
    const { list, filter, count, empty } = this.d;
    const words = filter.value.toLowerCase().split(/\s+/).filter(Boolean);
    const shown = this.items.flatMap((i) => {
      const d = describe(i.state);
      const all = `${d.what} ${d.detail} ${i.state.text ?? ""} ${i.state.type} ${i.state.comment}`.toLowerCase();
      return words.every((w) => all.includes(w)) ? [{ i, d }] : [];
    });
    const focused = list.contains(document.activeElement);
    const there = new Set(shown.map(({ i }) => i.kiid));
    for (const [kiid, row] of this.rows) {
      if (there.has(kiid)) continue;
      row.remove();
    }
    const was = new Map(this.rows);
    this.rows.clear();
    if (!this.at || !there.has(this.at)) this.at = shown[0]?.i.kiid ?? null;
    shown.forEach(({ i, d }, n) => {
      const row = was.get(i.kiid) ?? h("div", { role: "option", className: "lib-part sheet-row", "data-kiid": i.kiid }, h("span", { className: "sheet-row-icon", "aria-hidden": "true" }), h("span", { className: "sheet-row-what" }), h("span", { className: "sheet-row-detail" }));
      this.rows.set(i.kiid, row);
      const [icon, what, detail] = row.children;
      if (row.dataset.type !== i.state.type) icon.innerHTML = iconSvg(ICONS[i.state.type]);
      row.dataset.type = i.state.type;
      const { page } = i.state;
      const where = page === "first" ? "First page only" : page === "later" ? "Not on the first page" : "";
      if (what.textContent !== d.what) what.textContent = d.what;
      detail.textContent = [d.detail, where].filter(Boolean).join(" · ");
      row.classList.toggle("elsewhere", !i.shown);
      row.setAttribute("aria-selected", String(this.selection.has(i.kiid)));
      row.tabIndex = i.kiid === this.at ? 0 : -1;
      if (list.children[n] !== row) list.insertBefore(row, list.children[n] ?? null);
    });
    if (focused && !list.contains(document.activeElement) && this.at) this.rows.get(this.at)?.focus();
    count.textContent = words.length ? `${shown.length} of ${this.items.length}` : `${this.items.length} item${this.items.length === 1 ? "" : "s"}`;
    empty.hidden = shown.length > 0;
    empty.textContent = this.items.length ? "Nothing matches the filter." : "Nothing on this drawing sheet yet. Draw a line or a rectangle, or add a text.";
  }
}
