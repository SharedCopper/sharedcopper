// SPDX-License-Identifier: AGPL-3.0-or-later
//
// eeschema's Assign Footprints (CvPcb) as a panel in the project page's dock, on CvPcb's own model in
// the core (core-harness/src/cvpcb.h): the symbol list as CvPcb shows it (reference, value, footprint;
// a warning when the footprint is not in any library), the footprint list filtered by CvPcb's own
// filter (the symbol's footprint filters, its pin count, the selected library, the search text), the
// footprint viewer, and the assignments: picked here first (CvPcb's list), then applied to the
// schematic together as one edit, as CvPcb's Apply does (one undo step for everyone).
//
// The footprint list is the official libraries' (their footprint info, fp-info.json, made with KiCad's
// own reader when the server image is built) plus the project's own libraries (its fp-lib-table).

import type { CoreClient } from "../client";
import { Switch } from "../collab/controls";
import { drawPreview, FootprintLibrary } from "../collab/footprints";
import { pinnedMark } from "../collab/pin-library";
import type { CollabSession } from "../collab/session";
import { iconSvg } from "../icons";
import type { CvpcbFilters, CvpcbFootprintList, CvpcbSymbol, CvpcbSymbols, EditResult, FootprintPreview, LibraryScope } from "../protocol";
import { helpLink } from "../help";
import { reveal } from "../phone-panes";

/** Rows the footprint list shows at once (CvPcb's list is virtual; this one grows on request). */
const PAGE = 300;
const FILTERS_KEY = "sharedcopper.cvpcb.filters";

function readFilters(): CvpcbFilters {
  // CvPcb keeps its filter toggles in its settings (filter_footprint; none at first)
  try {
    const v = JSON.parse(localStorage.getItem(FILTERS_KEY) ?? "null") as Partial<CvpcbFilters> | null;
    if (v) return { fpFilters: !!v.fpFilters, pinCount: !!v.pinCount, library: !!v.library };
  } catch {
    // no storage: the defaults
  }
  return { fpFilters: false, pinCount: false, library: false };
}

function saveFilters(f: CvpcbFilters) {
  try {
    localStorage.setItem(FILTERS_KEY, JSON.stringify(f));
  } catch {
    // no storage: kept for this page only
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const e = document.createElement(tag);
  e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** A single-choice list (ARIA listbox) with arrow keys, as the dock's other lists. */
class ListBox<T> {
  readonly el: HTMLDivElement;
  private items: T[] = [];
  active = -1;

  constructor(
    id: string,
    label: string,
    private readonly render: (item: T, row: HTMLDivElement) => void,
    private readonly onSelect: (item: T, index: number) => void,
    private readonly onActivate?: (item: T) => void,
  ) {
    this.el = el("div", "cv-list");
    this.el.id = id;
    this.el.setAttribute("role", "listbox");
    this.el.setAttribute("aria-label", label);
    this.el.tabIndex = 0;
    this.el.addEventListener("keydown", (e) => {
      const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : e.key === "PageDown" ? 10 : e.key === "PageUp" ? -10 : 0;
      if (step && this.items.length) {
        e.preventDefault();
        this.select(Math.max(0, Math.min(this.items.length - 1, (this.active < 0 ? -1 : this.active) + step)));
      } else if ((e.key === "Home" || e.key === "End") && this.items.length) {
        e.preventDefault();
        this.select(e.key === "Home" ? 0 : this.items.length - 1);
      } else if (e.key === "Enter" && this.active >= 0 && this.onActivate) {
        e.preventDefault();
        this.onActivate(this.items[this.active]);
      }
    });
  }

  get selected(): T | undefined {
    return this.items[this.active];
  }

  set(items: T[], keep?: (item: T) => boolean) {
    this.items = items;
    this.el.replaceChildren(
      ...items.map((item, i) => {
        const row = el("div", "cv-option");
        row.id = `${this.el.id}-${i}`;
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", "false");
        this.render(item, row);
        row.addEventListener("click", () => this.select(i));
        if (this.onActivate) row.addEventListener("dblclick", () => this.onActivate!(item));
        return row;
      }),
    );
    const again = keep ? items.findIndex(keep) : -1;
    this.active = -1;
    if (again >= 0) this.mark(again);
    else this.el.removeAttribute("aria-activedescendant");
  }

  /** Show @a i as selected without telling anyone. */
  mark(i: number) {
    this.active = i;
    for (const [j, o] of [...this.el.children].entries()) o.setAttribute("aria-selected", String(j === i));
    const row = this.el.children[i] as HTMLElement | undefined;
    if (row) {
      this.el.setAttribute("aria-activedescendant", row.id);
      row.scrollIntoView({ block: "nearest" });
    }
  }

  select(i: number) {
    if (!this.items[i]) return;
    this.mark(i);
    this.onSelect(this.items[i], i);
  }

  /** Re-render one row (its item changed). */
  update(i: number, item: T) {
    this.items[i] = item;
    const row = this.el.children[i] as HTMLDivElement | undefined;
    if (!row) return;
    row.replaceChildren();
    this.render(item, row);
  }
}

export interface FootprintsPanelDeps {
  core: CoreClient;
  /** The project's schematic session. */
  schematic: CollabSession;
  /** Open the Annotate panel (KiCad asks for annotation first). */
  annotate(): void;
  onMessage(text: string): void;
}

type FootprintRow = [string, string, number, string];

/** The footprint of each part a footprint association file (.cmp) lists: what pcbnew's File > Export > Footprint
 *  Associations and older CvPcbs write (KiCad's processCmpToFootprintLinkFile() reads it so). */
export function readAssociations(text: string): Map<string, string> {
  const parts = new Map<string, string>();
  for (const [, block] of text.matchAll(/^BeginCmp\b([\s\S]*?)^EndCmp\b/gm)) {
    const value = (key: string) => new RegExp(`^${key}\\s*=([^\\n]*);`, "m").exec(block)?.[1].trim() ?? "";
    const [ref, fpid] = [value("Reference"), value("IdModule")];
    if (ref && fpid) parts.set(ref, fpid);
  }
  return parts;
}

/** The footprints an equivalence file (.equ) gives each value, in the file's order: a line has the two between single
 *  quotes (CvPcb's buildEquivalenceList(), which writes a value's spaces as underscores). */
export function readEquivalences(text: string): Map<string, string[]> {
  const values = new Map<string, string[]>();
  for (const line of text.split("\n")) {
    const [, value, fpid] = /'([^']+)'[^']*'([^']+)'/.exec(line) ?? [];
    if (value) values.set(valueKey(value), [...(values.get(valueKey(value)) ?? []), fpid]);
  }
  return values;
}

/** A value as equivalence files compare it. */
export const valueKey = (value: string) => value.replaceAll(" ", "_").toLowerCase();

/** eeschema's Assign Footprints (CvPcb). */
export class FootprintsPanel {
  private readonly status: HTMLDivElement;
  private readonly confirm: HTMLDivElement;
  private readonly symbols: ListBox<CvpcbSymbol>;
  private readonly libraries: ListBox<{ nickname: string; scope: LibraryScope; pinned: boolean }>;
  private readonly footprints: ListBox<FootprintRow>;
  private readonly search: HTMLInputElement;
  private readonly count: HTMLSpanElement;
  private readonly more: HTMLButtonElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly info: HTMLDivElement;
  private readonly symbolFilters: HTMLDivElement;
  private readonly byFilters: Switch;
  private readonly byPins: Switch;
  private readonly byLibrary: Switch;
  readonly assignButton: HTMLButtonElement;
  readonly clearButton: HTMLButtonElement;
  readonly applyButton: HTMLButtonElement;
  readonly revertButton: HTMLButtonElement;
  private readonly fplib: FootprintLibrary;
  private allowDuplicateSheetNames = false;
  /** Assignments picked and not applied yet (CvPcb's list until Apply): reference -> footprint id. */
  readonly pending = new Map<string, string>();
  /** The last symbol list and footprint list (tests read them). */
  list: CvpcbSymbols | null = null;
  shownFootprints: CvpcbFootprintList | null = null;
  /** The last footprint list request whose answer is shown. */
  private answered = 0;
  preview: FootprintPreview | null = null;
  private limit = PAGE;
  private listSeq = 0;
  private previewSeq = 0;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly deps: FootprintsPanelDeps,
    private readonly host: HTMLElement,
  ) {
    this.fplib = new FootprintLibrary(deps.core, new URL("/fplib/", location.href).href);
    this.fplib.libraries.onChange(() => void this.refresh());
    host.setAttribute("aria-labelledby", "sch-cvpcb-title");
    const head = el("div", "panel-head");
    const h = el("h3", "", "Assign Footprints");
    h.id = "sch-cvpcb-title";
    const close = el("button", "icon-btn");
    close.type = "button";
    close.setAttribute("aria-label", "Close Assign Footprints");
    close.innerHTML = iconSvg("close");
    close.addEventListener("click", () => this.hide());
    head.append(h, helpLink("assign-footprints", "Assign Footprints"), close);

    this.status = el("div", "dlg-note");
    this.status.setAttribute("role", "status");
    this.confirm = el("div", "dlg-note");
    this.confirm.hidden = true;

    // ---- Symbols (CvPcb's middle list)
    this.symbols = new ListBox<CvpcbSymbol>(
      "sch-cvpcb-symbols",
      "Symbols",
      (s, row) => this.renderSymbol(s, row),
      () => this.onSymbol(),
      () => this.assign(),
    );
    this.symbolFilters = el("div", "cv-sym-filters");

    // ---- Filters (CvPcb's toolbar toggles and search text)
    const f = readFilters();
    const changed = () => {
      saveFilters(this.filters());
      this.limit = PAGE;
      void this.refreshFootprints();
    };
    this.byFilters = new Switch("Use symbol footprint filters", f.fpFilters, changed);
    this.byPins = new Switch("Filter by pin count", f.pinCount, changed);
    this.byLibrary = new Switch("Filter by library", f.library, changed);
    this.search = document.createElement("input");
    this.search.type = "search";
    this.search.className = "cv-search";
    this.search.spellcheck = false;
    this.search.autocomplete = "off";
    this.search.placeholder = "Filter footprints";
    this.search.setAttribute("aria-label", "Filter footprint list");
    this.search.addEventListener("input", () => {
      if (this.searchTimer) clearTimeout(this.searchTimer);
      this.searchTimer = setTimeout(() => {
        this.searchTimer = null;
        this.limit = PAGE;
        void this.refreshFootprints();
      }, 150);
    });
    this.search.addEventListener("keydown", (e) => e.stopPropagation());

    // ---- Libraries (CvPcb's left list)
    this.libraries = new ListBox(
      "sch-cvpcb-libraries",
      "Footprint libraries",
      (l, row) => {
        row.append(el("span", "cv-name", l.nickname));
        if (l.scope !== "official") row.append(el("span", "cv-tag", l.scope === "project" ? "Project" : l.scope === "org" ? "Organization" : "Yours"));
        if (l.pinned) row.append(pinnedMark());
      },
      () => {
        if (this.byLibrary.get()) {
          this.limit = PAGE;
          void this.refreshFootprints();
        }
      },
    );

    // ---- Footprints (CvPcb's right list) and the footprint viewer
    this.footprints = new ListBox<FootprintRow>(
      "sch-cvpcb-footprints",
      "Footprints",
      ([lib, name, pads], row) => {
        row.append(el("span", "cv-name", `${lib}:${name}`), el("span", "cv-meta", `${pads} pad${pads === 1 ? "" : "s"}`));
      },
      (fp) => void this.showPreview(fp),
      () => this.assign(),
    );
    this.count = el("span", "cv-count");
    this.count.setAttribute("aria-live", "polite");
    this.more = el("button", "", "Show More");
    this.more.type = "button";
    this.more.hidden = true;
    this.more.addEventListener("click", () => {
      this.limit += PAGE;
      void this.refreshFootprints();
    });
    this.canvas = el("canvas", "cv-preview");
    this.canvas.width = 240;
    this.canvas.height = 180;
    this.canvas.setAttribute("role", "img");
    this.canvas.setAttribute("aria-label", "Footprint preview");
    this.info = el("div", "cv-info");

    // ---- Actions
    this.assignButton = el("button", "", "Assign Footprint");
    this.assignButton.type = "button";
    this.assignButton.addEventListener("click", () => this.assign());
    this.clearButton = el("button", "", "Delete Footprint Assignment");
    this.clearButton.type = "button";
    this.clearButton.addEventListener("click", () => this.assign(""));
    this.applyButton = el("button", "primary-btn", "Apply");
    this.applyButton.type = "button";
    this.applyButton.addEventListener("click", () => void this.apply());
    this.revertButton = el("button", "", "Discard Changes");
    this.revertButton.type = "button";
    this.revertButton.addEventListener("click", () => {
      this.pending.clear();
      this.renderSymbols();
    });
    const file = Object.assign(document.createElement("input"), { type: "file", accept: ".cmp,.equ" });
    file.addEventListener("change", () => {
      const chosen = file.files?.[0];
      file.value = "";
      if (chosen) void (/\.equ$/i.test(chosen.name) ? this.importEquivalences(chosen) : this.importFile(chosen));
    });
    const load = el("button", "", "Import File…");
    load.type = "button";
    load.addEventListener("click", () => file.click());
    const pick = el("div", "dlg-actions cv-actions");
    pick.append(this.assignButton, this.clearButton, load);
    const save = el("div", "dlg-actions cv-actions");
    save.append(this.revertButton, this.applyButton);

    const group = (label: string, ...children: HTMLElement[]) => {
      const g = el("div", "panel-group");
      g.append(el("div", "props-group", label), ...children);
      return g;
    };
    const fpHead = el("div", "cv-fp-head");
    fpHead.append(this.count, this.more);
    const viewer = el("div", "cv-viewer");
    viewer.append(this.canvas, this.info);

    host.append(
      head,
      this.status,
      this.confirm,
      group("Symbols", this.symbols.el, this.symbolFilters),
      group("Filters", this.byFilters.el, this.byPins.el, this.byLibrary.el, this.search),
      group("Libraries", this.libraries.el),
      group("Footprints", this.footprints.el, fpHead),
      viewer,
      pick,
      save,
    );
    host.hidden = true;
    this.syncButtons();
  }

  get shown() {
    return !this.host.hidden;
  }

  async show() {
    this.allowDuplicateSheetNames = false;
    this.host.hidden = false;
    reveal(this.host);
    await this.refresh();
    this.symbols.el.focus();
  }

  hide() {
    this.host.hidden = true;
  }

  toggle() {
    return this.shown ? this.hide() : this.show();
  }

  filters(): CvpcbFilters {
    return { fpFilters: this.byFilters.get(), pinCount: this.byPins.get(), library: this.byLibrary.get() };
  }

  /** The symbol list again (the schematic changed, or the panel opened), then the footprint list. */
  async refresh() {
    if (this.host.hidden) return;
    this.status.textContent = "Loading…";
    try {
      await this.fplib.libraries.ready();
      await this.deps.core.request("sharedcopper.cvpcb.v1.Load", { url: new URL("fp-info.json", this.fplib.base).href });
    } catch (e) {
      this.status.textContent = `Footprint libraries unavailable: ${String(e)}`;
      return;
    }
    const r = await this.deps.core.request("sharedcopper.cvpcb.v1.Symbols", { allowDuplicateSheetNames: this.allowDuplicateSheetNames });
    this.list = r;
    if (!r.ok) return this.refused(r);
    this.confirm.hidden = true;
    this.status.textContent = r.libraryErrors?.length ? r.libraryErrors.map((e) => `${e.library}: ${e.error}`).join("; ") : "";
    const lib = this.libraries.selected?.nickname;
    this.libraries.set(r.libraries ?? [], (l) => l.nickname === lib);
    // A symbol someone else removed loses its pending assignment
    const refs = new Set((r.symbols ?? []).map((s) => s.ref));
    for (const ref of [...this.pending.keys()]) if (!refs.has(ref)) this.pending.delete(ref);
    const sel = this.symbols.selected?.ref;
    this.renderSymbols(sel);
    if (!this.symbols.selected && r.symbols?.length) {
      // CvPcb selects the first symbol without a footprint
      const first = r.symbols.findIndex((s) => !s.fpid);
      this.symbols.mark(first >= 0 ? first : 0);
    }
    this.onSymbol();
  }

  private refused(r: CvpcbSymbols) {
    this.confirm.replaceChildren();
    this.confirm.hidden = true;
    this.status.textContent = r.error ?? "Could not read the schematic";
    if (r.annotation) {
      const b = el("button", "", "Annotate…");
      b.type = "button";
      b.addEventListener("click", () => this.deps.annotate());
      this.confirm.append(b);
      this.confirm.hidden = false;
    } else if (r.duplicateSheetNames) {
      const b = el("button", "", "Continue Anyway");
      b.type = "button";
      b.addEventListener("click", () => {
        this.allowDuplicateSheetNames = true;
        void this.refresh();
      });
      this.confirm.append(b);
      this.confirm.hidden = false;
    }
    this.symbols.set([]);
    this.footprints.set([]);
    this.syncButtons();
  }

  /** What a symbol's footprint is in this list: the pending one if picked, else the schematic's. */
  footprintOf(s: CvpcbSymbol) {
    return this.pending.has(s.ref) ? this.pending.get(s.ref)! : s.fpid;
  }

  private renderSymbol(s: CvpcbSymbol, row: HTMLDivElement) {
    const fp = this.footprintOf(s);
    const pending = this.pending.has(s.ref);
    row.classList.toggle("cv-pending", pending);
    row.classList.toggle("cv-warn", !pending && !s.known);
    row.append(el("span", "cv-name", `${s.ref} – ${s.value}`), el("span", "cv-meta", fp || "No footprint"));
    if (pending) row.append(el("span", "cv-tag", "Not applied"));
    else if (!s.known) row.append(el("span", "cv-tag", "Not in any library"));
  }

  private renderSymbols(keepRef = this.symbols.selected?.ref) {
    this.symbols.set(this.list?.symbols ?? [], (s) => s.ref === keepRef);
    this.syncButtons();
  }

  private onSymbol() {
    const s = this.symbols.selected;
    this.symbolFilters.replaceChildren();
    if (s) {
      const text = [
        s.filters.length ? `Footprint filters: ${s.filters.join(", ")}` : "No footprint filters",
        `${s.pinCount} pin${s.pinCount === 1 ? "" : "s"}`,
      ].join(" · ");
      this.symbolFilters.textContent = text;
    }
    this.limit = PAGE;
    this.syncButtons();
    void this.refreshFootprints();
  }

  /** The footprint list isn't the filters' yet: typed search text waits a moment, or the core hasn't answered. */
  get listing() {
    return !!this.searchTimer || this.answered !== this.listSeq;
  }

  /** CvPcb's footprint list for the selected symbol with the filters as set. */
  async refreshFootprints() {
    if (!this.list?.ok) return;
    const mine = ++this.listSeq;
    const s = this.symbols.selected;
    const r = await this.deps.core.request("sharedcopper.cvpcb.v1.Footprints", {
      ref: s?.ref,
      filters: this.filters(),
      library: this.libraries.selected?.nickname ?? "",
      pattern: this.search.value,
      limit: this.limit,
    });
    if (mine !== this.listSeq) return;
    this.answered = mine;
    this.shownFootprints = r;
    if (!r.ok) {
      this.count.textContent = r.error ?? "";
      this.footprints.set([]);
      return;
    }
    const rows = r.footprints ?? [];
    // The symbol's current footprint stays selected when the list has it (CvPcb's SetSelectedFootprint)
    const want = s ? this.footprintOf(s) : "";
    const keep = this.footprints.selected;
    this.footprints.set(rows, ([lib, name]) => (want ? `${lib}:${name}` === want : !!keep && keep[0] === lib && keep[1] === name));
    const total = r.total ?? 0;
    this.count.textContent = rows.length < total ? `${rows.length} of ${total.toLocaleString("en-US")} footprints` : `${total.toLocaleString("en-US")} footprint${total === 1 ? "" : "s"}`;
    this.more.hidden = rows.length >= total;
    if (this.footprints.selected) await this.showPreview(this.footprints.selected);
    else this.drawPreview(null);
    this.syncButtons();
  }

  private async showPreview([lib, name, pads, descr]: FootprintRow) {
    const mine = ++this.previewSeq;
    this.syncButtons();
    try {
      const preview = await this.fplib.preview(lib, name);
      if (mine !== this.previewSeq) return;
      this.drawPreview(preview);
      this.info.replaceChildren(
        ...[`${lib}:${name}`, descr, `${pads} pad${pads === 1 ? "" : "s"}`]
          .filter(Boolean)
          .map((t) => el("div", "", t)),
      );
    } catch (e) {
      if (mine !== this.previewSeq) return;
      this.drawPreview(null);
      this.info.textContent = String(e);
    }
  }

  private drawPreview(p: FootprintPreview | null) {
    this.preview = p;
    drawPreview(this.canvas, p);
    if (!p) this.info.replaceChildren();
  }

  private syncButtons() {
    const s = this.symbols.selected;
    this.assignButton.disabled = !s || !this.footprints.selected;
    this.clearButton.disabled = !s || !this.footprintOf(s);
    this.applyButton.disabled = this.pending.size === 0;
    this.revertButton.disabled = this.pending.size === 0;
    this.applyButton.textContent = this.pending.size ? `Apply (${this.pending.size})` : "Apply";
  }

  /** CvPcb's Assign Footprint (Enter, double click): the selected footprint to the selected symbol;
   *  @a fpid "" is Delete Footprint Assignment. Then the next symbol, as CvPcb moves on. */
  assign(fpid?: string) {
    const s = this.symbols.selected;
    if (!s) return;
    const fp = this.footprints.selected;
    const id = fpid ?? (fp ? `${fp[0]}:${fp[1]}` : null);
    if (id === null) return;
    if (id === s.fpid) this.pending.delete(s.ref);
    else this.pending.set(s.ref, id);
    const i = this.symbols.active;
    this.symbols.update(i, s);
    this.symbols.mark(i);
    if (fpid === undefined && i + 1 < (this.list?.symbols?.length ?? 0)) this.symbols.select(i + 1);
    else this.syncButtons();
  }

  /** eeschema's Import Footprint Assignments: a file's footprints as picks, to look over and apply. */
  async importFile(file: File) {
    const parts = readAssociations((await file.text()).replace(/\r\n/g, "\n"));
    if (!parts.size) {
      this.status.textContent = `${file.name} has no footprint assignments.`;
      return;
    }
    const symbols = new Map((this.list?.symbols ?? []).map((s) => [s.ref, s]));
    const known = [...parts].filter(([ref]) => symbols.has(ref));
    const other = known.filter(([ref, fpid]) => symbols.get(ref)!.fpid !== fpid);
    for (const [ref] of known) this.pending.delete(ref);
    for (const [ref, fpid] of other) this.pending.set(ref, fpid);
    this.renderSymbols(this.symbols.selected?.ref);
    this.syncButtons();
    const missing = parts.size - known.length;
    this.status.textContent = !known.length
      ? `None of the parts in ${file.name} match symbols in this schematic.`
      : [
          other.length
            ? `Staged ${other.length === 1 ? "1 footprint change" : `${other.length} footprint changes`} from ${file.name}. Check the list, then click Apply.`
            : `All matching symbols already have the footprints from ${file.name}.`,
          missing ? `Skipped ${missing === 1 ? "1 part that isn't" : `${missing} parts that aren't`} in this schematic.` : "",
        ]
          .filter(Boolean)
          .join(" ");
  }

  /** CvPcb's Automatic Footprint Association: a file's footprint for each value, as picks for the symbols without one. */
  async importEquivalences(file: File) {
    const values = readEquivalences(await file.text());
    if (!values.size) {
      this.status.textContent = `${file.name} has no footprint equivalences.`;
      return;
    }
    this.status.textContent = "Loading…";
    // Whether a library has the footprint, and whether it passes the symbol's own filters
    const answers = new Map<string, Promise<boolean>>();
    const has = (fpid: string, by?: CvpcbSymbol) => {
      const key = `${fpid} ${by?.filters.join(" ") ?? ""}`;
      const colon = fpid.indexOf(":");
      const [library, name] = [fpid.slice(0, colon), fpid.slice(colon + 1)];
      const ask = async () => {
        if (colon < 1) return false;
        const filters = { fpFilters: !!by, pinCount: false, library: true };
        const r = await this.deps.core.request("sharedcopper.cvpcb.v1.Footprints", { ref: by?.ref, filters, library, pattern: name, limit: 10_000 });
        return !!r.footprints?.some(([l, n]) => l === library && n === name);
      };
      if (!answers.has(key)) answers.set(key, ask());
      return answers.get(key)!;
    };
    const picks: [string, string][] = [];
    const missing = new Set<string>();
    for (const s of this.list?.symbols ?? []) {
      if (this.footprintOf(s)) continue;
      const known: string[] = [];
      for (const fpid of values.get(valueKey(s.value)) ?? []) {
        if (await has(fpid)) known.push(fpid);
        else missing.add(fpid);
      }
      let pick: string | undefined = known[0];
      // More than one for the value: the first the symbol's filters let through
      if (known.length > 1 && s.filters.length)
        for (const fpid of known)
          if (await has(fpid, s)) {
            pick = fpid;
            break;
          }
      // No line for the value: a symbol made for one footprint names it in its filter
      if (!pick && s.filters.length === 1 && (await has(s.filters[0]))) pick = s.filters[0];
      if (pick) picks.push([s.ref, pick]);
    }
    for (const [ref, fpid] of picks) this.pending.set(ref, fpid);
    this.renderSymbols();
    this.status.textContent = [
      picks.length
        ? `Staged ${picks.length === 1 ? "a footprint for 1 symbol" : `footprints for ${picks.length} symbols`} from ${file.name}. Check the list, then click Apply.`
        : missing.size
          ? `No footprints staged from ${file.name}.`
          : `No symbol without a footprint matches a value in ${file.name}.`,
      missing.size ? `Not in any library: ${[...missing].join(", ")}.` : "",
    ]
      .filter(Boolean)
      .join(" ");
  }

  /** CvPcb's Apply: every picked assignment in one edit of the schematic. */
  async apply(): Promise<EditResult & { changed?: boolean }> {
    if (!this.pending.size) return { ok: true, ops: [], changed: false };
    const assignments = [...this.pending].map(([ref, fpid]) => ({ ref, fpid }));
    this.applyButton.disabled = true;
    this.status.textContent = "Applying…";
    const r = (await this.deps.schematic.edit(() => this.deps.core.request("sharedcopper.cvpcb.v1.Assign", { assignments }))) as EditResult & {
      changed?: boolean;
    };
    if (!r.ok) {
      this.status.textContent = `Could not apply footprint changes: ${r.error ?? "refused"}`;
      this.syncButtons();
      return r;
    }
    this.pending.clear();
    const n = assignments.length;
    const done = n === 1 ? "Applied footprint change to 1 symbol." : `Applied footprint changes to ${n} symbols.`;
    this.status.textContent = done;
    this.deps.onMessage(done);
    await this.refresh();
    this.status.textContent = done;
    return r;
  }
}
