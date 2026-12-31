// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The library browser's list (browse.ts): every library, each opening to its parts, or what a search finds in all of
// them. Moving onto a part shows it. The arrow keys work from the search box too, which keeps the keyboard.

import { breakable } from "../collab/part-list";
import { iconSvg } from "../icons";
import type { ListedLibrary } from "../libraries";
import { h } from "../pages/ui";

export interface BrowsedPart {
  library: ListedLibrary;
  name: string;
  descr: string;
}

export interface TreeOptions {
  /** The parts are "symbols" or "footprints". */
  noun: string;
  els: { list: HTMLElement; search: HTMLInputElement; count: HTMLElement; empty: HTMLElement };
  partsOf(library: ListedLibrary): BrowsedPart[];
  /** The best matches of a search, and how many parts there are. */
  find(query: string): BrowsedPart[];
  total(): number;
  /** The most find() gives. */
  most: number;
  onPick(part: BrowsedPart): void;
  /** Whether libraries can be pinned here, and pinning one (or not any more). */
  canPin(): boolean;
  onPin(library: ListedLibrary, on: boolean): void;
}

type Item = { library: ListedLibrary; part: null } | { library: ListedLibrary; part: BrowsedPart };

const SCOPE: Record<ListedLibrary["scope"], string> = { project: "project", org: "organization", user: "yours", official: "" };
const same = (a: BrowsedPart | null, b: BrowsedPart | null) => !!a && !!b && a.name === b.name && a.library.nickname === b.library.nickname;

export class LibraryTree {
  private libraries: ListedLibrary[] = [];
  private readonly open = new Set<string>();
  private items: Item[] = [];
  private rows: HTMLElement[] = [];
  /** Where the keyboard is. */
  private at = -1;
  private picked: BrowsedPart | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly o: TreeOptions) {
    const { list, search } = o.els;
    list.setAttribute("role", "tree");
    list.setAttribute("aria-label", "Libraries");
    list.tabIndex = 0;
    search.placeholder = `Search all ${o.noun}`;
    search.setAttribute("aria-label", `Search all ${o.noun}`);
    search.addEventListener("input", () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.searched(), 120);
    });
    search.addEventListener("keydown", (e) => this.key(e, true));
    list.addEventListener("keydown", (e) => this.key(e, false));
    list.addEventListener("click", (e) => {
      const row = (e.target as Element).closest<HTMLElement>("[role=treeitem]");
      if (!row) return;
      const i = this.rows.indexOf(row);
      if ((e.target as Element).closest(".lib-tree-pin")) return this.pin(i);
      if (this.items[i].part) this.go(i);
      else this.toggle(i);
    });
  }

  private get query() {
    return this.o.els.search.value.trim();
  }

  /** The libraries there are now. */
  set(libraries: ListedLibrary[]) {
    const was = this.items[this.at];
    this.libraries = libraries;
    this.render();
    if (was && !was.part) this.goTo(was.library.nickname);
  }

  /** The keyboard on the library @a nickname. */
  private goTo(nickname: string) {
    this.at = this.items.findIndex((x) => !x.part && x.library.nickname === nickname);
    this.mark();
    this.rows[this.at]?.scrollIntoView({ block: "nearest" });
  }

  /** Pin the library of row @a i, or unpin it. (One the project pins stays.) */
  private pin(i: number) {
    const { library } = this.items[i];
    if (library.pinned === "project" || !this.o.canPin()) return;
    if (!this.items[i].part) this.at = i;
    this.o.onPin(library, !library.pinned);
  }

  /** Show @a part as the one picked, its library open. */
  reveal(part: BrowsedPart) {
    this.picked = part;
    this.open.add(part.library.nickname);
    this.render();
    this.center();
  }

  /** (Again once the rows on the way there are laid out: their heights are estimates until then) */
  private center() {
    const row = this.rows[this.at];
    row?.scrollIntoView({ block: "center" });
    requestAnimationFrame(() => row?.isConnected && row.scrollIntoView({ block: "center" }));
  }

  private searched() {
    this.at = -1;
    this.render();
    this.o.els.list.scrollTop = 0;
    // (What is on the canvas stays until something is picked, unless the search names it)
    if (this.query && this.items.length) this.go(0);
    else this.center();
  }

  private render() {
    const { list, count, empty, search } = this.o.els;
    const { query } = this;
    const found = query ? this.o.find(query) : null;
    this.items = found
      ? found.map((part) => ({ library: part.library, part }))
      : this.libraries.flatMap((library): Item[] => [{ library, part: null }, ...(this.open.has(library.nickname) ? this.o.partsOf(library).map((part) => ({ library, part })) : [])]);
    this.rows = this.items.map((item, i) => (item.part ? this.partRow(item.part, i, !!found) : this.libraryRow(item.library, i)));
    // (Each library with its parts, so that its row stays at the top while they scroll by)
    const groups: HTMLElement[] = [];
    this.rows.forEach((row, i) => {
      if (found || !this.items[i].part) groups.push(h("div", { className: "lib-tree-group", role: "none" }));
      groups.at(-1)!.append(row);
    });
    list.replaceChildren(...groups);
    this.at = this.items.findIndex((i) => same(i.part, this.picked));
    this.mark();
    const n = (x: number) => x.toLocaleString("en-US");
    count.textContent = found ? `${n(found.length)}${found.length === this.o.most ? "+" : ""} of ${n(this.o.total())}` : n(this.o.total());
    empty.hidden = this.items.length > 0;
    empty.textContent = found ? `No ${this.o.noun} match.` : "There are no libraries to show.";
    search.setAttribute("aria-controls", list.id);
  }

  private libraryRow({ nickname, scope, count, pinned }: ListedLibrary, i: number) {
    const open = this.open.has(nickname);
    const chevron = h("span", { className: "lib-tree-chevron", "aria-hidden": "true" });
    chevron.innerHTML = iconSvg("chevronRight");
    // (For the pointer: with the keyboard it's P, and the row says whether it's pinned)
    const canPin = this.o.canPin() && pinned !== "project";
    const pin = (canPin || pinned) && h("span", { className: `lib-tree-pin${pinned ? " on" : ""}${canPin ? "" : " fixed"}`, "aria-hidden": "true" });
    if (pin) pin.innerHTML = iconSvg("pinned");
    const label = [nickname, SCOPE[scope], pinned && (pinned === "project" ? "pinned by the project" : "pinned"), `${count.toLocaleString("en-US")} ${count === 1 ? this.o.noun.replace(/s$/, "") : this.o.noun}`].filter(Boolean).join(", ");
    return h(
      "div",
      { className: "lib-part lib-tree-library", role: "treeitem", id: `lib-tree-${i}`, "aria-label": label, "aria-level": "1", "aria-expanded": String(open), "aria-keyshortcuts": canPin ? "P" : null, "data-library": nickname },
      chevron,
      h("span", { className: "lib-part-name" }, ...breakable(nickname)),
      SCOPE[scope] && h("span", { className: "lib-part-tag", text: SCOPE[scope] }),
      h("span", { className: "lib-count lib-tree-count", text: count.toLocaleString("en-US") }),
      pin,
    );
  }

  private partRow({ library, name, descr }: BrowsedPart, i: number, found: boolean) {
    return h(
      "div",
      { className: `lib-part ${found ? "lib-tree-found" : "lib-tree-part"}`, role: "treeitem", id: `lib-tree-${i}`, "aria-level": found ? "1" : "2", "aria-selected": "false", "data-part": `${library.nickname}:${name}` },
      h("span", { className: "lib-part-name" }, ...breakable(name)),
      found && h("span", { className: "lib-tree-where", text: [library.nickname + (SCOPE[library.scope] ? ` (${SCOPE[library.scope]})` : ""), descr].filter(Boolean).join(" · ") }),
    );
  }

  /** Where the keyboard is, and which part is shown. */
  private mark() {
    const { list, search } = this.o.els;
    this.rows.forEach((row, i) => {
      row.classList.toggle("lib-tree-at", i === this.at);
      const { part } = this.items[i];
      if (part) row.setAttribute("aria-selected", String(same(part, this.picked)));
    });
    for (const el of [list, search]) {
      if (this.at >= 0) el.setAttribute("aria-activedescendant", this.rows[this.at].id);
      else el.removeAttribute("aria-activedescendant");
    }
  }

  private go(i: number) {
    this.at = Math.max(0, Math.min(this.items.length - 1, i));
    const { part } = this.items[this.at];
    if (part) this.picked = part;
    this.mark();
    this.rows[this.at].scrollIntoView({ block: "nearest" });
    if (part) this.o.onPick(part);
  }

  private toggle(i: number) {
    const { nickname } = this.items[i].library;
    if (!this.open.delete(nickname)) this.open.add(nickname);
    this.render();
    this.goTo(nickname);
  }

  private key(e: KeyboardEvent, inSearch: boolean) {
    if (e.ctrlKey || e.metaKey || e.altKey || !this.items.length) return;
    const item = this.items[this.at];
    const steps: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 };
    let act: (() => void) | null = null;
    if (steps[e.key]) act = () => (clearTimeout(this.timer), this.go(this.at < 0 && steps[e.key] < 0 ? 0 : this.at + steps[e.key]));
    // (In the search box these are the text's)
    else if (inSearch) act = null;
    else if (item && e.key.toLowerCase() === "p" && !e.shiftKey) act = () => this.pin(this.at);
    else if (e.key === "Home") act = () => this.go(0);
    else if (e.key === "End") act = () => this.go(this.items.length - 1);
    else if (item && !item.part && (e.key === "Enter" || e.key === " ")) act = () => this.toggle(this.at);
    else if (item && e.key === "ArrowRight" && !item.part) act = () => (this.open.has(item.library.nickname) ? this.go(this.at + 1) : this.toggle(this.at));
    else if (item && e.key === "ArrowLeft" && !this.query) {
      if (!item.part) act = () => void (this.open.has(item.library.nickname) && this.toggle(this.at));
      else act = () => this.go(this.items.findIndex((x) => !x.part && x.library.nickname === item.library.nickname));
    }
    if (!act) return;
    e.preventDefault();
    e.stopPropagation();
    act();
  }
}
