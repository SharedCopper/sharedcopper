// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Find Symbols…: the symbols that can use the footprint shown, as KiCad's Footprint Users: by a footprint filter that takes
// it, by the Footprint field, or by a pin map for it. The project's, the organization's, and the user's own libraries are
// read by the core (core-harness/src/sch_symbols.h LibSymbolUses()); of KiCad's, a served index says it
// (scripts/symlib/bundle.mjs uses.json), so none of them has to be fetched but the ones whose symbols are looked at.

import type { CoreClient } from "../client";
import { Switch } from "../collab/controls";
import { DialogShell } from "../collab/dialog-shell";
import { FootprintLibrary } from "../collab/footprints";
import { breakable, LISTED, PartList, partId } from "../collab/part-list";
import { PageLibraries, type LibraryAt, type LibraryPages } from "../libraries";
import { h } from "../pages/ui";
import type { LibFootprintRow, SymbolPreview } from "../protocol";
import { SymbolLibrary, type SymbolHit } from "../schematic/symbol-chooser";

/** What a symbol says about footprints: [name, pins, footprint filters, Footprint field, derived, [pin map, its footprint]s] */
export type SymbolUses = [string, number, string[], string, boolean, [string, string][]];

/** uses.json: of each of KiCad's libraries, [symbol, pins, which of `filters` (several in one, by spaces), Footprint field, derived] */
interface UsesIndex {
  filters: string[];
  libs: Record<string, [string, number, number, string, number][]>;
}

/** Why a symbol can use a footprint. */
export interface FootprintUse {
  pins: number;
  derived: boolean;
  /** The filter that takes it ("": none). */
  filter: string;
  field: boolean;
  /** The pin maps for it. */
  maps: string[];
}

/** KiCad's wildcards: "*" for anything, "?" for one character, over the whole name, in either case. */
export function wildcard(pattern: string): RegExp {
  return new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "is");
}

/** The footprint @a name, in a library the tables call any of @a nicknames (none: it isn't in them). */
export class FootprintUses {
  private readonly taken = new Map<string, boolean>();

  constructor(
    private readonly nicknames: string[],
    private readonly name: string,
  ) {}

  /** As KiCad's FootprintFilterMatchesName(): a filter with ":" is for the library's name too. */
  private takes(filter: string) {
    let yes = this.taken.get(filter);
    if (yes === undefined) {
      const is = wildcard(filter);
      yes = filter.includes(":") ? this.nicknames.some((n) => is.test(`${n}:${this.name}`)) : is.test(this.name);
      this.taken.set(filter, yes);
    }
    return yes;
  }

  /** Whether @a id ("Library:Name") is it: by name, and by library where both have one. */
  private is(id: string) {
    const at = id.indexOf(":");
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    const lib = at < 0 ? "" : id.slice(0, at);
    return same(id.slice(at + 1), this.name) && (!lib || !this.nicknames.length || this.nicknames.some((n) => same(n, lib)));
  }

  /** How @a symbol can use it, or null. */
  of([, pins, filters, footprint, derived, maps]: SymbolUses): FootprintUse | null {
    const use = { pins, derived, filter: filters.find((f) => f && this.takes(f)) ?? "", field: this.is(footprint), maps: maps.filter(([, to]) => this.is(to)).map(([map]) => map) };
    return use.filter || use.field || use.maps.length ? use : null;
  }
}

export interface FindSymbolsDeps {
  client: CoreClient;
  /** Where the footprint's library is. */
  at(): LibraryAt | null;
  /** The symbol editor's pages. */
  pages: LibraryPages;
}

const pinsText = (n: number) => `${n.toLocaleString("en-US")} pin${n === 1 ? "" : "s"}`;

/** A picture of nothing: without one, browsers show a broken picture's icon. */
const NOTHING = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E";

export class FindSymbols {
  private readonly shell: DialogShell;
  private readonly symbols: SymbolLibrary;
  private readonly footprints: FootprintLibrary;
  private readonly parts: PartList<SymbolHit>;
  private readonly image = h("img", { className: "sym-preview", alt: "" });
  private readonly info = h("div", { className: "fp-info" });
  private readonly edit = h("a", { className: "sym-open", target: "_blank", rel: "noopener", text: "Open in Symbol Editor", hidden: true });
  private readonly copy = h("button", { type: "button", className: "link-btn", text: "Copy Name" });
  private readonly note = h("p", { className: "dlg-note", role: "status" });
  private readonly side = h("div", { className: "fp-side sym-side" }, this.image, this.info, h("div", { className: "fp-links" }, this.edit, this.copy));
  private readonly byFilter: Switch;
  private readonly byField: Switch;
  private readonly byMap: Switch;
  private readonly samePins: Switch;
  private index: Promise<UsesIndex> | null = null;
  private uses = new Map<string, FootprintUse>();
  private pads = 0;
  private opened = 0;
  private asked = 0;
  private busy = false;

  constructor(private readonly d: FindSymbolsDeps) {
    this.symbols = new SymbolLibrary(d.client, new URL("/symlib/", location.href).href);
    this.footprints = new FootprintLibrary(d.client, new URL("/fplib/", location.href).href);
    this.shell = new DialogShell("find-symbols", "Find Symbols", "Close", async () => true, "find-symbols");
    this.shell.dialog.classList.add("fp-chooser", "sym-chooser");
    this.shell.cancel.hidden = true;
    this.shell.ok.classList.remove("primary-btn");
    this.parts = new PartList<SymbolHit>({
      searchId: "find-symbols-search",
      listId: "find-symbols-list",
      label: "Symbols",
      find: (query) => this.find(query),
      total: () => this.symbols.count((s) => this.kept(s)),
      onPick: (s) => void this.show(s),
      onChoose: () => this.edit.hidden || this.edit.click(),
    });
    this.parts.search.placeholder = "Search name, description, or keywords";
    // (In a form Enter would press its button, Close)
    this.parts.search.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      this.parts.settle();
    });
    this.parts.empty = () => [document.createTextNode(this.nothing())];
    const refill = () => this.parts.fill(true);
    this.byFilter = new Switch("Footprint filter", true, refill);
    this.byField = new Switch("Footprint field", true, refill);
    this.byMap = new Switch("Pin map", true, refill);
    this.samePins = new Switch("", false, refill);
    this.samePins.el.classList.add("same-pins");
    this.shell.form.querySelector("h3")!.after(this.parts.count);
    this.shell.body.append(
      this.note,
      h("div", { className: "fp-head" }, this.parts.search),
      h("div", { className: "fp-filters" }, this.byFilter.el, this.byField.el, this.byMap.el, this.samePins.el),
      h("div", { className: "fp-body" }, this.parts.list, this.side),
    );
    this.copy.addEventListener("click", () => {
      const s = this.parts.picked;
      if (s) void navigator.clipboard.writeText(partId(s)).then(() => this.copied(true), (e) => (this.shell.error.textContent = `Couldn't copy: ${(e as Error).message}`));
    });
  }

  private copied(yes: boolean) {
    this.copy.textContent = yes ? "Copied" : "Copy Name";
    this.copy.classList.toggle("done", yes);
  }

  private kept(s: { lib: string; name: string }) {
    const u = this.uses.get(partId(s));
    return !!u && ((this.byFilter.get() && !!u.filter) || (this.byField.get() && u.field) || (this.byMap.get() && !!u.maps.length)) && (!this.samePins.get() || u.pins === this.pads);
  }

  /** The ones with as many pins as the footprint has pads first. */
  private find(query: string): SymbolHit[] {
    const fits = (s: { lib: string; name: string }) => this.uses.get(partId(s))?.pins === this.pads;
    const first = this.symbols.search(query, false, LISTED, (s) => this.kept(s) && fits(s));
    const rest = first.length < LISTED ? this.symbols.search(query, false, LISTED - first.length, (s) => this.kept(s) && !fits(s)) : [];
    return [...first, ...rest].map((s) => ({ ...s, descr: this.why(this.uses.get(partId(s))!) }));
  }

  private why(u: FootprintUse) {
    return [pinsText(u.pins), u.filter && `filter: ${u.filter}`, u.field && "Footprint field", u.maps.length && `pin map: ${u.maps.join(", ")}`].filter(Boolean).join(" · ");
  }

  private nothing() {
    if (this.busy) return "Searching symbol libraries…";
    if (!this.uses.size) return "No symbols in the enabled libraries can use this footprint.";
    const query = this.parts.search.value.trim();
    return query ? `No symbol matches “${query}”.` : [this.byFilter, this.byField, this.byMap].some((s) => s.get() && !s.el.hidden) ? "No symbols match the selected filters." : "Turn on at least one kind of match above.";
  }

  async open(row: LibFootprintRow) {
    const n = ++this.opened;
    this.busy = true;
    this.uses = new Map();
    this.pads = row.pads;
    this.parts.search.value = "";
    for (const s of [this.byFilter, this.byField, this.byMap]) s.set(true);
    this.samePins.set(false);
    this.samePins.el.lastChild!.textContent = `${pinsText(row.pads)} only`;
    this.samePins.el.hidden = !row.pads;
    this.note.replaceChildren("Symbols for ", ...breakable(row.name), ` (${row.pads.toLocaleString("en-US")} numbered pad${row.pads === 1 ? "" : "s"})`);
    this.parts.fill();
    this.shell.open();
    this.parts.search.focus();
    try {
      const found = await this.usesOf(row.name);
      if (n !== this.opened) return;
      this.uses = found;
    } catch (e) {
      if (n === this.opened) this.shell.error.textContent = `Couldn't search symbol libraries: ${(e as Error).message}`;
    } finally {
      if (n === this.opened) this.busy = false;
    }
    if (n !== this.opened) return;
    this.byMap.el.hidden = ![...this.uses.values()].some((u) => u.maps.length);
    this.parts.fill();
  }

  /** How each symbol of the libraries there are here can use the footprint @a name, by "Library:Name". */
  private async usesOf(name: string) {
    const { client } = this.d;
    const at = this.d.at();
    const index = (this.index ??= fetch(new URL("uses.json", this.symbols.base)).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json() as Promise<UsesIndex>;
    }));
    index.catch(() => (this.index = null));
    await PageLibraries.of(client).readProject("symbol");
    const [nicknames, problems, own, { filters, libs }] = await Promise.all([at ? this.footprints.nicknames(at) : [], this.symbols.refresh(), client.request("sharedcopper.libs.v1.SymbolUses", {}), index]);
    if (problems.length) this.shell.error.textContent = problems.join("\n");
    const footprint = new FootprintUses(nicknames, name);
    const found = new Map<string, FootprintUse>();
    const add = (lib: string, symbol: SymbolUses) => {
      const use = footprint.of(symbol);
      if (use) found.set(partId({ lib, name: symbol[0] }), use);
    };
    const split = filters.map((f) => f.split(" ").filter(Boolean));
    for (const [lib, symbols] of Object.entries(libs)) {
      const names = await this.symbols.nicknames({ kicad: lib });
      for (const [symbol, pins, which, field, derived] of names.length ? symbols : []) for (const nickname of names) add(nickname, [symbol, pins, split[which], field, !!derived, []]);
    }
    // (After KiCad's: an own library of the same name is the one meant)
    for (const l of own.libs) {
      if (l.hidden) continue;
      for (const id of found.keys()) if (id.startsWith(`${l.nickname}:`)) found.delete(id);
      for (const s of l.symbols) add(l.nickname, s);
    }
    return found;
  }

  private async show(s: SymbolHit | null) {
    const n = ++this.asked;
    this.copied(false);
    this.side.style.visibility = s ? "" : "hidden";
    this.edit.hidden = true;
    if (!s) return;
    const use = this.uses.get(partId(s))!;
    const say = (...first: (string | undefined)[]) =>
      this.info.replaceChildren(
        ...[
          ...first,
          `${pinsText(use.pins)}${use.pins === this.pads ? " (matches the pad count)" : ""}`,
          use.filter && `Matches footprint filter: ${use.filter}`,
          use.field && "Assigned in its Footprint field",
          use.maps.length && `Pin map${use.maps.length === 1 ? "" : "s"}: ${use.maps.join(", ")}`,
          use.derived && "Derived from another symbol",
        ]
          .filter(Boolean)
          .map((text) => h("div", { text: String(text) })),
      );
    // (Its library may take a moment: not the drawing of the one before meanwhile)
    this.image.src = NOTHING;
    this.image.alt = "";
    say();
    let p: SymbolPreview | null = null;
    let error = "";
    const [, page] = await Promise.all([
      this.symbols.preview(s.lib, s.name).then((r) => (p = r), (e: Error) => (error = e.message)),
      this.symbols.pageOf(this.d.pages, s.lib, s.name).catch(() => null),
    ]);
    if (n !== this.asked) return;
    const shown = p as SymbolPreview | null;
    if (shown?.ok && shown.svg) this.image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(shown.svg)}`;
    this.image.alt = partId(s);
    say(error || shown?.error, shown?.description);
    if (page) {
      this.edit.href = page;
      this.edit.hidden = false;
    }
  }
}
