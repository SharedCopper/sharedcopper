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
import { LISTED, PartList } from "../collab/part-list";
import { PinButton } from "../collab/pin-library";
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
  pinned: boolean;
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

  /** @a keep: only the symbols it says yes to. */
  search(query: string, power: boolean, limit = LISTED, keep: (s: { lib: string; name: string }) => boolean = () => true): SymbolHit[] {
    return this.match(query, limit, (r) => (!power || r[5]) && keep({ lib: r[0], name: r[1] })).map(({ row: [lib, name, descr, keywords, units, isPower], scope, pinned, score }) => ({ lib, name, descr, keywords, units, power: isPower, scope, pinned, score }));
  }

  count(keep: (s: { lib: string; name: string }) => boolean) {
    return this.total(([lib, name]) => keep({ lib, name }));
  }

  async preview(lib: string, name: string, unit = 1, bodyStyle = 1): Promise<SymbolPreview> {
    await this.ensure(lib);
    return (await this.core.request("sharedcopper.symlib.v1.Preview", { lib, name, unit, bodyStyle })).preview;
  }
}

let ids = 0;

/** What a symbol is chosen for, if not to place it. */
export interface SymbolUse {
  title: string;
  /** The button's. */
  ok: string;
  /** Take the pick: "", or why it can't be (the chooser stays open for another). */
  take?(lib: string, name: string): Promise<string>;
}

/** eeschema's symbol chooser: search, a list of matches, the preview, units and options. */
export class SymbolChooser {
  readonly dialog: HTMLDialogElement;
  readonly search: HTMLInputElement;
  readonly list: HTMLDivElement;
  private readonly parts: PartList<SymbolHit>;
  private readonly title: HTMLHeadingElement;
  private readonly image: HTMLImageElement;
  private readonly info: HTMLDivElement;
  private readonly unitRow: HTMLDivElement;
  private readonly editor: HTMLAnchorElement;
  private readonly pin: PinButton;
  private readonly license: HTMLSpanElement;
  private readonly error: HTMLDivElement;
  private readonly keep: Switch;
  private readonly allUnits: Switch;
  private readonly options: HTMLDivElement;
  private readonly place: HTMLButtonElement;
  private preview: SymbolPreview | null = null;
  private unit = 1;
  private bodyStyle = 1;
  private power = false;
  private use: SymbolUse | null = null;
  private imageUrl = "";
  /** The preview asked for last. */
  private loading: Promise<void> = Promise.resolve();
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
    this.parts = new PartList<SymbolHit>({
      searchId: `${id}-search`,
      listId: `${id}-list`,
      label: "Symbols",
      find: (query) => this.library.search(query, this.power),
      total: () => this.library.total((s) => !this.power || s[5]),
      onPick: (h) => this.select(h),
      onChoose: () => void this.commit(),
    });
    this.parts.empty = () => [document.createTextNode(`No ${this.power ? "power symbol" : "symbol"} matches “${this.search.value.trim()}”.`)];
    ({ search: this.search, list: this.list } = this.parts);
    head.append(this.title, this.parts.count);
    const searchRow = document.createElement("div");
    searchRow.className = "fp-head";
    searchRow.append(this.search);
    const body = document.createElement("div");
    body.className = "fp-body";
    const side = document.createElement("div");
    side.className = "fp-side sym-side";
    this.image = document.createElement("img");
    this.image.className = "sym-preview";
    this.image.alt = "";
    this.info = Object.assign(document.createElement("div"), { className: "fp-info" });
    this.unitRow = Object.assign(document.createElement("div"), { className: "sym-units" });
    this.keep = new Switch("Keep symbol", false);
    this.allUnits = new Switch("Place all units", false);
    this.options = Object.assign(document.createElement("div"), { className: "sym-options" });
    this.options.append(this.keep.el, this.allUnits.el);
    this.editor = Object.assign(document.createElement("a"), { className: "sym-open", target: "_blank", rel: "noopener", textContent: "Open in Symbol Editor", hidden: true });
    this.pin = new PinButton(this.library, "symbol", d, () => this.relist(), (m) => (this.error.textContent = m));
    const links = Object.assign(document.createElement("div"), { className: "fp-links" });
    links.append(this.editor, this.pin.el);
    side.append(this.image, this.info, links, this.unitRow, this.options);
    body.append(this.list, side);
    this.error = Object.assign(document.createElement("div"), { className: "dlg-error" });
    this.error.setAttribute("role", "alert");
    const foot = document.createElement("div");
    foot.className = "fp-foot";
    this.license = Object.assign(document.createElement("span"), { className: "fp-license" });
    const cancel = Object.assign(document.createElement("button"), { type: "button", textContent: "Cancel" });
    cancel.addEventListener("click", () => d.close("cancel"));
    this.place = Object.assign(document.createElement("button"), { type: "submit", className: "primary-btn" });
    foot.append(this.license, cancel, this.place);
    form.append(head, searchRow, body, this.error, foot);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.commit();
    });
    d.append(form);
    d.addEventListener("keydown", (e) => e.stopPropagation());
    d.addEventListener("close", () => this.finish());
    document.body.append(d);

  }

  /** Open it (@a power: power symbols only, eeschema's P; @a use: not to place it); the pick, or null (cancelled). */
  async choose(power: boolean, use: SymbolUse | null = null): Promise<SchSymbolPick | null> {
    const idx = await this.library.load();
    const problems = await this.library.refresh();
    this.power = power;
    this.use = use;
    this.title.textContent = use?.title ?? (power ? "Add Power Symbol" : "Add Symbol");
    this.place.textContent = use?.ok ?? "Place";
    this.options.hidden = !!use;
    this.search.placeholder = power
      ? "Search power symbols: name, description, or keywords (e.g. GND, +3V3)"
      : "Search symbols: name, description, or keywords (e.g. resistor, op amp)";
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
    this.parts.fill();
    this.error.textContent = problems.join("\n");
    this.dialog.showModal();
    this.search.focus();
    this.search.select();
    return new Promise((resolve) => (this.resolve = resolve));
  }

  /** Pick a symbol by library and name, as a click in the list would (tests). */
  async pick(lib: string, name: string) {
    this.search.value = `${lib}:${name}`;
    this.parts.fill();
    const option = [...this.list.children].find((o) => (o as HTMLElement).dataset.id === `${lib}:${name}`) as HTMLElement | undefined;
    if (!option) throw new Error(`no ${lib}:${name}`);
    option.click();
    await this.loading;
  }

  /** The symbol picked is the choice (what was typed last counts, though its search or preview is still to come). */
  private async commit() {
    this.parts.settle();
    const { loading } = this;
    await loading;
    if (this.loading !== loading || !this.dialog.open) return;
    const p = this.preview;
    if (!p?.ok) return void (this.error.textContent = this.power ? "Choose a power symbol first" : "Choose a symbol first");
    if (this.use?.take) {
      this.place.disabled = true;
      const why = await this.use.take(p.lib, p.name).finally(() => (this.place.disabled = false));
      if (!this.dialog.open) return;
      if (why) return void (this.error.textContent = why);
    }
    this.dialog.close("place");
  }

  /** The list in its new order, with the same symbol picked, and the same unit of it. */
  private relist() {
    const { preview, unit, bodyStyle } = this;
    this.parts.fill(true);
    const h = this.parts.picked;
    if (!preview?.ok || h?.lib !== preview.lib || h.name !== preview.name) return;
    this.unit = unit;
    this.bodyStyle = bodyStyle;
    this.load(h.lib, h.name);
  }

  private select(h: SymbolHit | null) {
    this.pin.show(h?.lib ?? null);
    this.error.textContent = "";
    this.unit = 1;
    this.bodyStyle = 1;
    if (h) return this.load(h.lib, h.name);
    this.loading = Promise.resolve();
    this.showPreview(null);
  }

  private load(lib: string, name: string) {
    const loading: Promise<void> = this.library.preview(lib, name, this.unit, this.bodyStyle).then(
      (p) => {
        if (this.loading === loading) this.showPreview(p); // (else another one was picked meanwhile)
      },
      (e) => {
        if (this.loading !== loading) return;
        this.showPreview(null);
        this.info.textContent = e instanceof Error ? e.message : String(e);
      },
    );
    this.loading = loading;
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
