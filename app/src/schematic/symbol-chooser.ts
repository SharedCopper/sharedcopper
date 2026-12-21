// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Symbols from KiCad's official libraries (M9 increment 4), as eeschema's symbol chooser offers
// them (A; P for power symbols only). The server serves a pinned release (scripts/symlib/): a search
// index, and one bundle per library that the core Worker writes into the core's filesystem on first
// use (a .kicad_symdir, KiCad 10's form). The chooser searches names, descriptions and keywords,
// previews the unit with eeschema's own SVG plot of it, and hands the pick to the Symbol tool
// (drawing.ts): the symbol follows the pointer (R, X and Y turn it first) and a click places it, one
// commit, so one op group carrying the symbol with its library definition (collaborators need no
// library). Then eeschema's next unit, or another copy with Keep Symbol, follows the pointer.
//
// The project's own libraries (its sym-lib-table) and the user's come first: libraries.ts.
//
// The libraries are CC-BY-SA 4.0 with the KiCad libraries exception; the chooser says so and links
// the release.

import type { CoreClient } from "../client";
import { Segmented, Switch } from "../collab/controls";
import { scopeTag } from "../collab/footprints";
import { LibraryList, type LibraryPages } from "../libraries";
import type { LibraryScope, SchSymbolPick, SymbolPreview, SymIndex } from "../protocol";

/** A symbol the chooser lists (SymIndex's, and the own libraries', which have no value or footprint). */
type SymRow = [string, string, string, string, number, boolean, ...string[]];

export interface SymbolHit {
  lib: string;
  name: string;
  descr: string;
  keywords: string;
  units: number;
  power: boolean;
  scope: LibraryScope;
  score: number;
}

/** The symbol libraries a chooser lists and a command names (libraries.ts). */
export class SymbolLibrary extends LibraryList<SymRow, SymIndex> {
  constructor(core: CoreClient, base: string) {
    super(core, base, "symbol");
  }

  protected rowsOf(index: SymIndex) {
    return index.symbols;
  }

  protected async readOwn() {
    const catalog = await this.core.request("sharedcopper.libs.v1.Symbols", {});
    const libs = catalog.libs ?? [];
    const rows = libs.flatMap((l) => l.symbols.map((s): SymRow => [l.nickname, ...s]));
    return { catalog, rows, hidden: new Set(libs.filter((l) => l.hidden).map((l) => l.nickname)) };
  }

  protected fetchOfficial(lib: string, url: string) {
    return this.core.request("sharedcopper.symlib.v1.Ensure", { url, lib });
  }

  search(query: string, power: boolean, limit = 200): SymbolHit[] {
    return this.match(query, limit, (r) => !power || r[5]).map(({ row: [lib, name, descr, keywords, units, isPower], scope, score }) => ({ lib, name, descr, keywords, units, power: isPower, scope, score }));
  }

  async preview(lib: string, name: string, unit = 1, bodyStyle = 1): Promise<SymbolPreview> {
    await this.ensure(lib);
    return (await this.core.request("sharedcopper.symlib.v1.Preview", { lib, name, unit, bodyStyle })).preview;
  }
}

let ids = 0;

/** eeschema's symbol chooser: search, a list of matches, the preview, units and options. */
export class SymbolChooser {
  readonly dialog: HTMLDialogElement;
  readonly search: HTMLInputElement;
  readonly list: HTMLDivElement;
  private readonly title: HTMLHeadingElement;
  private readonly count: HTMLSpanElement;
  private readonly image: HTMLImageElement;
  private readonly info: HTMLDivElement;
  private readonly unitRow: HTMLDivElement;
  private readonly editor: HTMLAnchorElement;
  private readonly license: HTMLSpanElement;
  private readonly error: HTMLDivElement;
  private readonly keep: Switch;
  private readonly allUnits: Switch;
  private hits: SymbolHit[] = [];
  private active = -1;
  private preview: SymbolPreview | null = null;
  private unit = 1;
  private bodyStyle = 1;
  private power = false;
  private imageUrl = "";
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private resolve: ((pick: SchSymbolPick | null) => void) | null = null;

  /** @a pages: the symbol editor's, to open the symbol in. */
  constructor(
    private readonly library: SymbolLibrary,
    private readonly pages: LibraryPages,
  ) {
    const id = `sym-chooser-${++ids}`;
    const d = (this.dialog = document.createElement("dialog"));
    d.id = "sch-symbol-chooser";
    d.className = "place-dialog fp-chooser sym-chooser";
    d.setAttribute("aria-labelledby", `${id}-title`);
    const form = document.createElement("form");
    form.method = "dialog";
    const head = document.createElement("div");
    head.className = "dialog-head";
    this.title = document.createElement("h3");
    this.title.id = `${id}-title`;
    this.count = Object.assign(document.createElement("span"), { className: "fp-count" });
    head.append(this.title, this.count);
    const searchRow = document.createElement("div");
    searchRow.className = "fp-head";
    this.search = document.createElement("input");
    this.search.type = "search";
    this.search.id = `${id}-search`;
    this.search.spellcheck = false;
    this.search.autocomplete = "off";
    this.search.setAttribute("aria-label", "Search symbols");
    this.search.setAttribute("aria-controls", `${id}-list`);
    searchRow.append(this.search);
    const body = document.createElement("div");
    body.className = "fp-body";
    this.list = document.createElement("div");
    this.list.id = `${id}-list`;
    this.list.className = "sym-list";
    this.list.setAttribute("role", "listbox");
    this.list.setAttribute("aria-label", "Symbols");
    this.list.tabIndex = 0;
    const side = document.createElement("div");
    side.className = "fp-side sym-side";
    this.image = document.createElement("img");
    this.image.className = "sym-preview";
    this.image.alt = "";
    this.info = Object.assign(document.createElement("div"), { className: "fp-info" });
    this.unitRow = Object.assign(document.createElement("div"), { className: "sym-units" });
    this.keep = new Switch("Keep symbol", false);
    this.allUnits = new Switch("Place all units", false);
    const options = Object.assign(document.createElement("div"), { className: "sym-options" });
    options.append(this.keep.el, this.allUnits.el);
    this.editor = Object.assign(document.createElement("a"), { className: "sym-open", target: "_blank", rel: "noopener", textContent: "Open in Symbol Editor", hidden: true });
    side.append(this.image, this.info, this.editor, this.unitRow, options);
    body.append(this.list, side);
    this.error = Object.assign(document.createElement("div"), { className: "dlg-error" });
    this.error.setAttribute("role", "alert");
    const foot = document.createElement("div");
    foot.className = "fp-foot";
    this.license = Object.assign(document.createElement("span"), { className: "fp-license" });
    const cancel = Object.assign(document.createElement("button"), { type: "button", textContent: "Cancel" });
    cancel.addEventListener("click", () => d.close("cancel"));
    const place = Object.assign(document.createElement("button"), { type: "submit", className: "primary-btn", textContent: "Place" });
    foot.append(this.license, cancel, place);
    form.append(head, searchRow, body, this.error, foot);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!this.preview?.ok) {
        this.error.textContent = this.power ? "Choose a power symbol first" : "Choose a symbol first";
        return;
      }
      d.close("place");
    });
    d.append(form);
    d.addEventListener("keydown", (e) => e.stopPropagation());
    d.addEventListener("close", () => this.finish());
    document.body.append(d);

    this.search.addEventListener("input", () => {
      if (this.searchTimer) clearTimeout(this.searchTimer);
      this.searchTimer = setTimeout(() => this.fill(), 120);
    });
    const nav = (e: KeyboardEvent) => {
      const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : e.key === "PageDown" ? 10 : e.key === "PageUp" ? -10 : 0;
      if (!step || !this.hits.length) return;
      e.preventDefault();
      void this.select(Math.max(0, Math.min(this.hits.length - 1, (this.active < 0 ? -1 : this.active) + step)));
    };
    this.search.addEventListener("keydown", nav);
    this.list.addEventListener("keydown", (e) => {
      if (e.key === "Home" || e.key === "End") {
        e.preventDefault();
        void this.select(e.key === "Home" ? 0 : this.hits.length - 1);
      } else nav(e);
    });
  }

  /** Open it (@a power: power symbols only, eeschema's P); the pick, or null (cancelled). */
  async choose(power: boolean): Promise<SchSymbolPick | null> {
    const idx = await this.library.load();
    const problems = await this.library.refresh();
    this.power = power;
    this.title.textContent = power ? "Add Power Symbol" : "Add Symbol";
    this.search.placeholder = power
      ? "Search power symbols: name, description, or keywords (e.g. GND, +3V3)"
      : "Search symbols: name, description, or keywords (e.g. resistor, op amp)";
    this.error.textContent = problems.join("\n");
    // A fresh search each time, as eeschema's chooser opens
    this.search.value = "";
    const release = Object.assign(document.createElement("a"), { href: idx.source, target: "_blank", rel: "noopener", textContent: `KiCad symbol libraries ${idx.version}` });
    // CC-BY-SA 4.0 §3(a): credit, and the licence text (the release's LICENSE.md, served beside it)
    const terms = Object.assign(document.createElement("a"), {
      href: new URL("LICENSE.md", this.library.base).href,
      target: "_blank",
      rel: "noopener",
      textContent: "CC-BY-SA 4.0 with the KiCad libraries exception",
    });
    this.license.replaceChildren(release, document.createTextNode(", "), terms);
    this.fill();
    this.dialog.showModal();
    this.search.focus();
    this.search.select();
    return new Promise((resolve) => (this.resolve = resolve));
  }

  /** Pick a symbol by library and name, as a click in the list would (tests). */
  async pick(lib: string, name: string) {
    this.search.value = `${lib}:${name}`;
    this.fill();
    const i = this.hits.findIndex((h) => h.lib === lib && h.name === name);
    if (i < 0) throw new Error(`no ${lib}:${name}`);
    await this.select(i);
  }

  private fill() {
    this.hits = this.library.search(this.search.value, this.power);
    this.active = -1;
    const total = this.library.total((s) => !this.power || s[5]);
    this.count.textContent = `${this.hits.length}${this.hits.length === 200 ? "+" : ""} of ${total.toLocaleString("en-US")}`;
    this.list.replaceChildren(
      ...this.hits.map((h, i) => {
        const o = document.createElement("div");
        o.className = "sym-option";
        o.id = `${this.list.id}-${i}`;
        o.setAttribute("role", "option");
        o.setAttribute("aria-selected", "false");
        const name = Object.assign(document.createElement("span"), { className: "sym-name", textContent: `${h.lib}:${h.name}${scopeTag(h.scope)}` });
        const descr = Object.assign(document.createElement("span"), { className: "sym-descr", textContent: h.descr });
        o.append(name, descr);
        o.addEventListener("click", () => void this.select(i));
        o.addEventListener("dblclick", () => {
          void this.select(i).then(() => this.preview?.ok && this.dialog.close("place"));
        });
        return o;
      }),
    );
    if (this.hits.length) void this.select(0);
    else this.showPreview(null);
  }

  private async select(i: number) {
    this.active = i;
    for (const [j, o] of [...this.list.children].entries()) o.setAttribute("aria-selected", String(j === i));
    const el = this.list.children[i] as HTMLElement | undefined;
    if (el) {
      this.list.setAttribute("aria-activedescendant", el.id);
      el.scrollIntoView({ block: "nearest" });
    }
    const h = this.hits[i];
    if (!h) return;
    this.unit = 1;
    this.bodyStyle = 1;
    await this.load(h.lib, h.name);
  }

  private async load(lib: string, name: string) {
    try {
      const p = await this.library.preview(lib, name, this.unit, this.bodyStyle);
      const h = this.hits[this.active];
      if (!h || h.lib !== lib || h.name !== name) return; // another one picked meanwhile
      this.showPreview(p);
    } catch (e) {
      this.showPreview(null);
      this.info.textContent = String(e);
    }
  }

  private showPreview(p: SymbolPreview | null) {
    this.preview = p;
    void this.linkEditor(p);
    if (this.imageUrl) URL.revokeObjectURL(this.imageUrl);
    this.imageUrl = p?.ok && p.svg ? URL.createObjectURL(new Blob([p.svg], { type: "image/svg+xml" })) : "";
    this.image.src = this.imageUrl || "data:,";
    this.image.alt = p?.ok ? `${p.lib}:${p.name}` : "";
    const lines = p?.ok
      ? [p.description, p.keywords && `Keywords: ${p.keywords}`, p.footprint && `Footprint: ${p.footprint}`, `${p.pins} pin${p.pins === 1 ? "" : "s"}`]
      : [p?.error ?? ""];
    this.info.replaceChildren(...lines.filter(Boolean).map((t) => Object.assign(document.createElement("div"), { textContent: t })));
    this.unitRow.replaceChildren();
    if (p?.ok && p.units > 1) {
      const options: [string, string][] = p.unitNames.map((n, k) => [String(k + 1), n || String(k + 1)]);
      const units = new Segmented<string>("Unit", options, String(this.unit), (v) => {
        this.unit = Number(v);
        void this.load(p.lib, p.name);
      });
      units.el.classList.add("compact", "wrap");
      this.unitRow.append(units.el);
    }
    // De Morgan (or the symbol's own body styles): which body is placed
    if (p?.ok && p.bodyStyles > 1) {
      const options: [string, string][] = p.bodyStyleNames.map((n, k) => [String(k + 1), n || String(k + 1)]);
      const styles = new Segmented<string>("Body style", options, String(this.bodyStyle), (v) => {
        this.bodyStyle = Number(v);
        void this.load(p.lib, p.name);
      });
      styles.el.classList.add("compact", "wrap");
      this.unitRow.append(styles.el);
    }
    this.allUnits.el.hidden = !(p?.ok && p.units > 1);
  }

  /** The link to the symbol @a p in its library's editor (a new tab: the pick isn't lost). */
  private async linkEditor(p: SymbolPreview | null) {
    this.editor.hidden = true;
    const href = p?.ok ? await this.library.pageOf(this.pages, p.lib, p.name).catch(() => null) : null;
    if (this.preview !== p || !href) return;
    this.editor.href = href;
    this.editor.setAttribute("aria-label", `Open ${p!.lib}:${p!.name} in the symbol editor (new tab)`);
    this.editor.hidden = false;
  }

  private finish() {
    const r = this.resolve;
    this.resolve = null;
    if (!r) return;
    const p = this.preview;
    if (this.dialog.returnValue !== "place" || !p?.ok) return r(null);
    void this.library.ensure(p.lib).then(
      (libPath) => r({ libPath, lib: p.lib, name: p.name, unit: this.unit, bodyStyle: this.bodyStyle, keep: this.keep.get(), allUnits: p.units > 1 && this.allUnits.get() }),
      () => r(null),
    );
  }
}
