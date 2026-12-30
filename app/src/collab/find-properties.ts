// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Find by Properties (DIALOG_FIND_BY_PROPERTIES), two more ways to search in the Find panel: the items that have
// the same properties as the selected ones (or different ones), and those a design rule's condition is true for. The core
// searches (core-harness/src/properties_tools.h). How many match shows as soon as the search says something; the button
// selects them, which is this page's own. The expressions used last are this browser's (pcbnew keeps them in the project).

import type { CoreClient } from "../client";
import { icon } from "../icons";
import { h } from "../pages/ui";
import type { BoardProperty, PropertySearchRequest, PropertySearchResult } from "../protocol";
import { button } from "../schematic/find-panel";
import { attachTooltip } from "../tooltip";
import { Switch } from "./controls";
import { propertyText } from "./item-properties";

export type PropertySearchMode = "properties" | "expression";
type How = "same" | "different";

export interface PropertySearchDeps {
  core: CoreClient;
  /** What is selected now, and what a title calls that. */
  selection(): string[];
  selectionName(): string;
  /** A search selected its items. */
  selected(r: PropertySearchResult): void;
  /** All of this into view. */
  fit(bbox: [number, number, number, number]): Promise<void>;
  /** Show the other way to search. */
  open(mode: PropertySearchMode): void;
}

const OPTIONS_KEY = "sharedcopper.findProperties.options";
const RECENT_KEY = "sharedcopper.findProperties.recent";
const RECENTS = 10;
const SUGGESTIONS = 8;

const EXAMPLES: [string, string][] = [
  ["Tracks thinner than 0.2 mm", "A.Type == 'Track' && A.Width < 0.2mm"],
  ["Capacitors on the back", "A.Type == 'Footprint' && A.Reference == 'C*' && A.Layer == 'B.Cu'"],
  ["Vias on GND", "A.Type == 'Via' && A.NetName == 'GND'"],
];

function load<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") as T | null) ?? fallback;
  } catch {
    return fallback;
  }
}

function store(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // (it stays for this page only)
  }
}

const items = (n: number) => `${n} ${n === 1 ? "item" : "items"}`;

export class PropertySearch {
  readonly el = h("div", { className: "find-pane" });
  mode: PropertySearchMode = "properties";
  /** The items the search is about, their properties, and what of them counts (tests read them). */
  like: string[] = [];
  private likeName = "";
  shown: BoardProperty[] = [];
  readonly how = new Map<string, How>();
  /** How many match; null: not known (yet). */
  count: number | null = null;
  private options = { add: false, zoom: false, ...load<{ add?: boolean; zoom?: boolean }>(OPTIONS_KEY, {}) };
  private recent = load<string[]>(RECENT_KEY, []);
  private names: { properties: string[]; functions: string[] } | null = null;
  private request = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** What this search selected: not the next search's items. */
  private own = "";
  private tips: HTMLElement[] = [];

  private readonly title = h("div", { className: "props-title" });
  private readonly list = h("div", { className: "like-list" });
  private readonly toExpression = button("Edit as Expression", () => void this.editAsExpression());
  private readonly likePane = h("div", { className: "find-pane" }, this.title, this.list);
  private readonly entry = h("textarea", {
    className: "rules-editor expression-entry",
    rows: 3,
    spellcheck: "false",
    autocomplete: "off",
    placeholder: "A.Width < 0.2mm",
    role: "combobox",
    "aria-label": "Expression",
    "aria-autocomplete": "list",
    "aria-expanded": "false",
    "aria-controls": "expression-names",
  });
  private readonly suggestions = h("div", { id: "expression-names", className: "combo-list", role: "listbox", "aria-label": "Properties and functions", hidden: true });
  private readonly starts = h("div", { className: "find-pane" });
  private readonly expressionPane = h("div", { className: "find-pane" }, this.entry, this.suggestions, this.starts);
  private readonly status = h("div", { className: "dlg-note", role: "status" });
  private readonly go = button("Select", () => void this.select(), "primary-btn");
  private offered: string[] = [];
  private at = 0;

  constructor(private readonly d: PropertySearchDeps) {
    const option = (key: "add" | "zoom", label: string) => {
      const s = new Switch(label, this.options[key], (on) => {
        this.options = { ...this.options, [key]: on };
        store(OPTIONS_KEY, this.options);
      });
      s.el.dataset.option = key;
      return s.el;
    };
    this.el.append(
      this.likePane,
      this.expressionPane,
      h("div", { className: "find-options" }, option("add", "Add to the selection"), option("zoom", "Zoom to the items found")),
      h("div", { className: "dlg-actions" }, this.toExpression, this.go),
      this.status,
    );
    this.entry.addEventListener("input", () => {
      this.suggest();
      this.showStarts();
      this.countSoon(400);
    });
    this.entry.addEventListener("blur", () => this.closeSuggestions());
    this.entry.addEventListener("keydown", (e) => this.key(e));
    // (Before the blur: the click would come too late)
    this.suggestions.addEventListener("pointerdown", (e) => {
      const option = (e.target as Element).closest<HTMLElement>("[role=option]");
      if (!option) return;
      e.preventDefault();
      this.take(Number(option.dataset.at));
    });
  }

  get expression() {
    return this.entry.value.trim();
  }

  set expression(text: string) {
    this.entry.value = text;
    this.closeSuggestions();
    this.showStarts();
    this.countSoon(0);
  }

  /** Shown: for what is selected now. */
  async show(mode: PropertySearchMode) {
    this.mode = mode;
    this.likePane.hidden = this.toExpression.hidden = mode !== "properties";
    this.expressionPane.hidden = mode !== "expression";
    this.setCount(null);
    if (mode === "properties") return this.selectionChanged();
    this.showStarts();
    this.countSoon(0);
    this.entry.focus();
    this.names ??= await this.d.core.request("sharedcopper.pcbfind.v1.Names", {});
  }

  /** The search is about what is selected, until something else is; what it selected itself doesn't change it. */
  async selectionChanged() {
    const kiids = this.d.selection();
    if (this.mode !== "properties" || (this.own && kiids.join() === this.own)) return;
    this.own = "";
    this.like = [...kiids];
    this.likeName = this.d.selectionName();
    await this.changed();
  }

  /** The board changed, or what is looked for. */
  async changed() {
    if (this.mode === "expression") return this.countSoon(400);
    const { like } = this;
    if (!like.length) {
      this.shown = [];
      this.title.textContent = "Select an item to find others like it.";
      this.list.replaceChildren();
      return this.setCount(null);
    }
    const r = await this.d.core.request("sharedcopper.edit.v1.Properties", { kiids: like });
    if (like !== this.like) return;
    this.shown = r.ok ? r.properties : [];
    this.title.textContent = r.ok ? `Items like ${this.likeName}` : (r.error ?? "Could not load properties.");
    this.render();
    await this.countNow();
  }

  /** The properties that count: those that still have one value. */
  private criteria() {
    const known = new Set(this.shown.filter((p) => !p.mixed).map((p) => p.name));
    const names = (how: How) => [...this.how].filter(([n, v]) => v === how && known.has(n)).map(([n]) => n);
    return { like: this.like, same: names("same"), different: names("different") };
  }

  private query(): PropertySearchRequest | null {
    if (this.mode === "properties") return this.like.length ? this.criteria() : null;
    return this.expression ? { query: this.expression } : null;
  }

  private render() {
    const out: HTMLElement[] = [];
    for (const tip of this.tips.splice(0)) tip.remove();
    let group = "";
    for (const p of this.shown) {
      if (p.group !== group) out.push(h("div", { className: "props-group", text: (group = p.group) }));
      const how = p.mixed ? undefined : this.how.get(p.name);
      const toggle = (value: How, name: "equal" | "notEqual", label: string) => {
        const b = h("button", {
          type: "button",
          className: "icon-btn like-how",
          "data-how": value,
          "aria-label": `${p.name}: ${label}`,
          "aria-pressed": String(how === value),
          disabled: !!p.mixed,
          onclick: () => {
            if (this.how.get(p.name) === value) this.how.delete(p.name);
            else this.how.set(p.name, value);
            for (const b of row.querySelectorAll<HTMLElement>(".like-how")) b.setAttribute("aria-pressed", String(this.how.get(p.name) === b.dataset.how));
            void this.countNow();
          },
        }, icon(name));
        this.tips.push(attachTooltip(b, label, this.el));
        return b;
      };
      const text = p.mixed ? "Mixed" : propertyText(p);
      const row = h(
        "div",
        { className: "like-row", "data-property": p.name },
        h("span", { className: "props-label", text: p.name }),
        h("span", { className: `like-value${text && !p.mixed ? "" : " none"}`, text: text || "None" }),
        toggle("same", "equal", "Same"),
        toggle("different", "notEqual", "Different"),
      );
      out.push(row);
    }
    this.list.replaceChildren(...out);
  }

  private countSoon(ms: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.countNow(), ms);
  }

  private async countNow() {
    const request = ++this.request;
    const query = this.query();
    if (!query) return this.setCount(null);
    // (Functions may look at the whole board for each item: those wait for the button)
    const check = "query" in query && /\.(?!getField\b)\w+\s*\(/.test(query.query);
    const r = await this.d.core.request("sharedcopper.pcbfind.v1.ByProperties", { ...query, ...(check ? { check } : {}) });
    if (request === this.request) this.setCount(r.ok ? (r.count ?? null) : null, r.ok ? "" : r.error);
  }

  private setCount(count: number | null, error?: string) {
    this.count = count;
    this.go.textContent = count === null ? "Select" : `Select ${items(count)}`;
    this.go.disabled = count === 0 || !!error || !this.query();
    this.toExpression.disabled = !this.how.size;
    this.status.textContent = error || (count === 0 ? "Nothing matches." : "");
    this.status.classList.toggle("problem", !!error);
    if (this.mode === "expression") this.entry.setAttribute("aria-invalid", String(!!error));
  }

  /** Select what matches. */
  async select() {
    const query = this.query();
    if (!query) return null;
    this.request++;
    const r = await this.d.core.request("sharedcopper.pcbfind.v1.ByProperties", { ...query, select: true, add: this.options.add });
    if (!r.ok) {
      this.setCount(null, r.error);
      return null;
    }
    if ("query" in query) this.remember(query.query);
    this.own = (r.selection ?? []).join();
    this.d.selected(r);
    if (this.options.zoom && r.bbox) await this.d.fit(r.bbox);
    this.setCount(r.count ?? 0);
    if (r.count) this.status.textContent = `${items(r.count)} selected`;
    return r;
  }

  /** The same search as an expression, to go on with. */
  private async editAsExpression() {
    const r = await this.d.core.request("sharedcopper.pcbfind.v1.ByProperties", this.criteria());
    if (!r.ok) return this.setCount(null, r.error);
    this.d.open("expression");
    this.expression = r.query ?? "";
    // (after the count, which has the status line for itself)
    if (r.skipped?.length) this.status.textContent = `Left out, because an expression can't have it: ${r.skipped.join(", ")}`;
  }

  // ---- The expression

  private remember(expression: string) {
    this.recent = [expression, ...this.recent.filter((x) => x !== expression)].slice(0, RECENTS);
    store(RECENT_KEY, this.recent);
  }

  /** With nothing typed: the last ones used, and examples. */
  private showStarts() {
    this.starts.hidden = !!this.expression;
    if (this.starts.hidden) return;
    const start = (expression: string, label = "") =>
      h("button", { type: "button", className: "expression-start", onclick: () => ((this.expression = expression), this.entry.focus()) }, ...(label ? [h("span", { text: label })] : []), h("code", { text: expression }));
    this.starts.replaceChildren(
      ...(this.recent.length ? [h("div", { className: "props-group", text: "Recent" }), ...this.recent.map((x) => start(x))] : []),
      h("div", { className: "props-group", text: "Examples" }),
      ...EXAMPLES.map(([label, x]) => start(x, label)),
    );
  }

  /** The name being typed after "A.", up to the caret. */
  private typed() {
    const before = this.entry.value.slice(0, this.entry.selectionStart);
    // (not in a string)
    if ((before.replaceAll("\\'", "").split("'").length - 1) % 2) return null;
    return /(?:^|[^\w.])A\.(\w*)$/.exec(before)?.[1] ?? null;
  }

  private suggest() {
    const typed = this.typed()?.toLowerCase();
    if (typed === undefined || !this.names) return this.closeSuggestions();
    const all = [...this.names.properties, ...this.names.functions];
    const low = (n: string) => n.toLowerCase();
    this.offered = [...all.filter((n) => low(n).startsWith(typed)), ...all.filter((n) => low(n).indexOf(typed) > 0)].slice(0, SUGGESTIONS);
    // (The whole name is there)
    if (!this.offered.length || (this.offered.length === 1 && low(this.offered[0]) === typed)) return this.closeSuggestions();
    this.at = 0;
    this.suggestions.replaceChildren(...this.offered.map((n, i) => h("div", { role: "option", id: `expression-name-${i}`, className: "combo-option", "data-at": i, text: n })));
    this.suggestions.hidden = false;
    this.entry.setAttribute("aria-expanded", "true");
    this.mark();
  }

  private mark() {
    [...this.suggestions.children].forEach((o, i) => o.setAttribute("aria-selected", String(i === this.at)));
    this.entry.setAttribute("aria-activedescendant", `expression-name-${this.at}`);
  }

  private closeSuggestions() {
    this.suggestions.hidden = true;
    this.entry.setAttribute("aria-expanded", "false");
    this.entry.removeAttribute("aria-activedescendant");
  }

  /** The suggestion at @a i in place of what is typed; a function's first argument is next. */
  private take(i: number) {
    const name = this.offered[i].replace(/'x'.*\)$/, "'')");
    const end = this.entry.selectionStart;
    this.entry.setRangeText(name, end - (this.typed()?.length ?? 0), end, "end");
    if (name.endsWith("'')")) this.entry.selectionStart = this.entry.selectionEnd -= 2;
    this.closeSuggestions();
    this.countSoon(400);
  }

  private key(e: KeyboardEvent) {
    e.stopPropagation();
    if (!this.suggestions.hidden) {
      const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
      if (step) {
        this.at = (this.at + step + this.offered.length) % this.offered.length;
        this.mark();
      } else if (e.key === "Enter" || e.key === "Tab") this.take(this.at);
      else if (e.key === "Escape") this.closeSuggestions();
      else return;
      e.preventDefault();
    } else if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void this.select();
    }
  }
}
