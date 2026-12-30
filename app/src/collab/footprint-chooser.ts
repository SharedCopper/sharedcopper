// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The footprint chooser, wherever a footprint is picked: Add Footprint and Change Footprint on the board, and a
// symbol's footprint in the schematic and the symbol editor. A search, the matches, and the footprint picked, drawn by
// the core. For a symbol it offers what KiCad's chooser does: only the footprints the symbol's filters name, and only
// those with as many pads as it has pins.

import type { LibraryPages } from "../libraries";
import type { FootprintPreview } from "../protocol";
import { attachTooltip } from "../tooltip";
import { Switch } from "./controls";
import { drawPreview, type FootprintId, type FootprintLibrary, type FootprintMatch } from "./footprints";
import { LISTED, PartList, partId } from "./part-list";
import { PinButton } from "./pin-library";

/** What a symbol says about its footprint. */
export interface FootprintNeeds {
  /** Its footprint filters. */
  filters: string[];
  /** How many pins it has. */
  pins: number;
}

export interface FootprintChoice {
  title: string;
  /** The button's text. */
  ok: string;
  /** The footprint there is now ("Library:Footprint"): listed first, then the others of its library. */
  value?: string;
  needs?: FootprintNeeds;
}

/** What picks a footprint for a field: its "Library:Footprint", or null (cancelled). */
export type ChooseFootprint = (value: string, needs: FootprintNeeds) => Promise<string | null>;

const FILTERS_KEY = "sharedcopper.footprintChooser";
type FilterName = "filters" | "pins";

/** Whether each filter is on, as this browser's user left it. */
function savedFilters(): Record<FilterName, boolean> {
  try {
    const v = JSON.parse(localStorage.getItem(FILTERS_KEY) ?? "{}") as Partial<Record<FilterName, boolean>>;
    return { filters: v.filters ?? true, pins: v.pins ?? true };
  } catch {
    return { filters: true, pins: true };
  }
}

/** Does a footprint match one of a symbol's footprint filters? (As KiCad's FOOTPRINT_FILTER: a filter is the whole name,
 *  with * and ?, and one with a colon has the library's name too.) */
export function footprintFilter(filters: string[]): (f: { lib: string; name: string }) => boolean {
  const tests = filters.map((filter) => {
    const pattern = filter.toLowerCase().replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
    const re = new RegExp(`^${pattern}$`);
    return (f: { lib: string; name: string }) => re.test((filter.includes(":") ? partId(f) : f.name).toLowerCase());
  });
  return (f) => tests.some((t) => t(f));
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: Node[]) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
}

const padCount = (n: number) => `${n} pad${n === 1 ? "" : "s"}`;

export class FootprintChooser {
  readonly dialog: HTMLDialogElement;
  /** Room for what a use of the chooser adds: above the search, and under the list. */
  readonly top = make("div", { className: "fp-extra" });
  readonly options = make("div", { className: "fp-extra" });
  private readonly list: PartList<FootprintMatch>;
  private readonly heading: HTMLHeadingElement;
  private readonly filterRow = make("div", { className: "fp-filters", hidden: true });
  private readonly switches: Record<FilterName, Switch>;
  private readonly filterTip: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly info: HTMLDivElement;
  private readonly editor: HTMLAnchorElement;
  private readonly pin: PinButton;
  private readonly license: HTMLSpanElement;
  private readonly error = make("div", { className: "dlg-error" });
  private readonly ok: HTMLButtonElement;
  private choice: FootprintChoice = { title: "", ok: "" };
  private matches = footprintFilter([]);
  /** The footprint picked, once the core has read it. */
  private loading: Promise<FootprintPreview | null> = Promise.resolve(null);
  private shown: FootprintPreview | null = null;
  private result: FootprintPreview | null = null;
  private resolve: ((f: FootprintPreview | null) => void) | null = null;

  /** @a id: the dialog's; @a prefix: its parts'. @a pages: the footprint editor's, to open a footprint in. */
  constructor(
    private readonly library: FootprintLibrary,
    private readonly pages: () => LibraryPages,
    id: string,
    prefix: string,
  ) {
    this.list = new PartList<FootprintMatch>({
      searchId: `${prefix}-search`,
      listId: `${prefix}-results`,
      label: "Footprints",
      find: (query) => this.find(query),
      total: () => library.count((f) => this.offered(f)),
      onPick: (f) => void this.pick(f),
      onChoose: () => void this.commit(),
    });
    this.list.search.placeholder = "Search footprints: name, description, or keywords (e.g. 0402 resistor)";
    this.list.empty = () => this.nothing();
    this.list.count.id = `${prefix}-count`;
    this.heading = make("h3", { id: `${prefix}-title` });
    this.canvas = make("canvas", { id: `${prefix}-preview` });
    this.canvas.setAttribute("role", "img");
    this.info = make("div", { id: `${prefix}-info`, className: "fp-info" });
    this.editor = make("a", { id: `${prefix}-open`, className: "sym-open", target: "_blank", rel: "noopener", textContent: "Open in Footprint Editor", hidden: true });
    this.license = make("span", { id: `${prefix}-license`, className: "fp-license" });
    this.error.setAttribute("role", "alert");
    const toggled = () => {
      try {
        localStorage.setItem(FILTERS_KEY, JSON.stringify({ filters: this.switches.filters.get(), pins: this.switches.pins.get() }));
      } catch {
        // private window: not remembered
      }
      this.list.fill(true);
    };
    this.switches = { filters: new Switch("Symbol's footprint filters", true, toggled), pins: new Switch("", true, toggled) };
    for (const name of ["filters", "pins"] as const) {
      this.switches[name].el.dataset.filter = name;
      this.filterRow.append(this.switches[name].el);
    }
    this.ok = make("button", { type: "submit", id: `${prefix}-ok`, className: "primary-btn" });
    const cancel = make("button", { type: "button", textContent: "Cancel" });
    this.dialog = make("dialog", { id, className: "place-dialog fp-chooser" });
    this.pin = new PinButton(library, "footprints", this.dialog, () => this.list.fill(true), (m) => (this.error.textContent = m));
    const form = make(
      "form",
      { method: "dialog" },
      make("div", { className: "dialog-head" }, this.heading, this.list.count),
      this.top,
      make("div", { className: "fp-head" }, this.list.search),
      this.filterRow,
      make("div", { className: "fp-body" }, this.list.list, make("div", { className: "fp-side" }, this.canvas, this.info, make("div", { className: "fp-links" }, this.editor, this.pin.el))),
      this.options,
      this.error,
      make("div", { className: "fp-foot" }, this.license, cancel, this.ok),
    );
    this.dialog.prepend(form);
    this.dialog.setAttribute("aria-labelledby", this.heading.id);
    this.filterTip = attachTooltip(this.switches.filters.el, "", this.dialog);
    cancel.addEventListener("click", () => this.dialog.close());
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.commit();
    });
    // Keep the page's shortcuts away from the dialog
    this.dialog.addEventListener("keydown", (e) => e.stopPropagation());
    this.dialog.addEventListener("close", () => {
      const r = this.resolve;
      this.resolve = null;
      r?.(this.result);
    });
    document.body.append(this.dialog);
  }

  /** Open it: the footprint chosen, or null (cancelled). */
  async choose(choice: FootprintChoice): Promise<FootprintPreview | null> {
    const index = await this.library.load();
    const problems = await this.library.refresh();
    if (this.dialog.open) return null; // (asked for twice while the libraries loaded)
    this.choice = choice;
    this.result = null;
    this.heading.textContent = choice.title;
    this.ok.textContent = choice.ok;
    const { filters = [], pins = 0 } = choice.needs ?? {};
    this.matches = footprintFilter(filters);
    const saved = savedFilters();
    this.switches.filters.el.hidden = !filters.length;
    this.switches.filters.set(saved.filters);
    this.filterTip.textContent = `Footprints named ${filters.join(", ")}`;
    this.switches.pins.el.hidden = !pins;
    this.switches.pins.set(saved.pins);
    this.switches.pins.el.lastElementChild!.textContent = padCount(pins);
    this.filterRow.hidden = !filters.length && !pins;
    // CC-BY-SA 4.0 §3(a): credit, and the licence text (the release's LICENSE.md, served beside it)
    const link = (href: string, textContent: string) => make("a", { href, target: "_blank", rel: "noopener", textContent });
    this.license.replaceChildren(
      link(index.source, `KiCad footprint libraries ${index.version}`),
      document.createTextNode(", "),
      link(new URL("LICENSE.md", this.library.base).href, "CC-BY-SA 4.0 with the KiCad libraries exception"),
    );
    this.list.search.value = "";
    this.dialog.showModal();
    this.list.fill();
    this.error.textContent = problems.join("\n");
    this.list.search.focus();
    return new Promise((resolve) => (this.resolve = resolve));
  }

  private offered(f: FootprintId) {
    const on = (name: FilterName) => !this.switches[name].el.hidden && this.switches[name].get();
    return (!on("filters") || this.matches(f)) && (!on("pins") || f.pads === this.choice.needs!.pins);
  }

  private find(query: string): FootprintMatch[] {
    const keep = (f: FootprintId) => this.offered(f);
    const { value } = this.choice;
    if (query.trim() || !value?.includes(":")) return this.library.search(query, LISTED, keep);
    // Nothing typed yet: the footprint there is now (whatever the filters say), its library's others, then the rest
    const lib = value.slice(0, value.indexOf(":"));
    const seen = new Set<string>();
    return [
      ...this.library.search("", 1, (f) => partId(f) === value),
      ...this.library.search("", LISTED, (f) => f.lib === lib && keep(f)),
      ...this.library.search("", LISTED, keep),
    ]
      .filter((f) => !seen.has(partId(f)) && seen.add(partId(f)))
      .slice(0, LISTED);
  }

  /** Nothing matches: with a filter on, a way to see what it leaves out. */
  private nothing(): Node[] {
    const query = this.list.search.value.trim();
    const all = this.library.search(query, LISTED).length;
    if (!all || this.filterRow.hidden) return [document.createTextNode(query ? `No footprint matches “${query}”.` : "There are no footprints to show.")];
    const show = make("button", { type: "button", textContent: `Show ${all}${all === LISTED ? "+" : ""} Without Filters` });
    show.addEventListener("click", () => {
      // (For this time: what the user set stays as it was)
      for (const s of Object.values(this.switches)) s.set(false);
      this.list.fill();
      this.list.search.focus();
    });
    return [make("p", { textContent: "No footprint matches with these filters on." }), show];
  }

  private async pick(f: FootprintMatch | null) {
    this.pin.show(f?.lib ?? null);
    this.error.textContent = "";
    this.dialog.setAttribute("aria-busy", String(!!f));
    const failed = (e: unknown): FootprintPreview => ({ ok: false, error: e instanceof Error ? e.message : String(e), lib: f!.lib, name: f!.name, descr: "", tags: "", pads: 0, bbox: [0, 0, 0, 0], layers: {} });
    const loading = (this.loading = f ? this.library.preview(f.lib, f.name).catch(failed) : Promise.resolve(null));
    const p = await loading;
    if (this.loading !== loading) return; // another one picked meanwhile
    this.show(p);
    this.dialog.setAttribute("aria-busy", "false");
  }

  private show(p: FootprintPreview | null) {
    this.shown = p;
    // (As sharp as the screen)
    const { clientWidth, clientHeight } = this.canvas;
    this.canvas.width = Math.round(clientWidth * devicePixelRatio);
    this.canvas.height = Math.round(clientHeight * devicePixelRatio);
    drawPreview(this.canvas, p);
    this.canvas.setAttribute("aria-label", p?.ok ? partId(p) : "No footprint");
    this.info.textContent = !p ? "" : p.ok ? [p.descr, padCount(p.pads), p.tags].filter(Boolean).join(" · ") : (p.error ?? "This footprint can't be read.");
    void this.linkEditor(p);
  }

  /** The link to the footprint shown in its library's editor (a new tab: the pick isn't lost). */
  private async linkEditor(p: FootprintPreview | null) {
    this.editor.hidden = true;
    const href = p?.ok ? await this.library.pageOf(this.pages(), p.lib, p.name).catch(() => null) : null;
    if (this.shown !== p || !href) return;
    this.editor.href = href;
    this.editor.setAttribute("aria-label", `Open ${partId(p!)} in the footprint editor (new tab)`);
    this.editor.hidden = false;
  }

  /** The footprint picked is the choice (what was typed last counts, though its search or preview is still to come). */
  private async commit() {
    this.list.settle();
    const { loading } = this;
    const p = await loading;
    if (this.loading !== loading || !this.dialog.open) return;
    if (!p?.ok) {
      this.error.textContent = p?.error ?? "Choose a footprint first.";
      return;
    }
    this.result = p;
    this.dialog.close();
  }
}

/** A chooser for symbols' footprints, made when it's first needed. */
export function footprintFieldChooser(library: FootprintLibrary, pages: () => LibraryPages): ChooseFootprint {
  let chooser: FootprintChooser | null = null;
  return async (value, needs) => {
    chooser ??= new FootprintChooser(library, pages, "fp-field-chooser", "fpf");
    const f = await chooser.choose({ title: "Choose Footprint", ok: "Choose", value, needs });
    return f && partId(f);
  };
}
