// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's Symbol Fields Table and Footprint Fields Table as a panel beside the drawing, on KiCad's own models in the core
// (core-harness/src/fields_table.h). What is a schematic's, a board's or a library's alone is in a FieldsSource
// (schematic/fields-source.ts, collab/fields-source.ts, library/fields-source.ts). The Edit tab is the table (KiCad's view presets, the fields with Show and Group By, the filter,
// the scope, grouping, sorting, cell edits, group rows that expand), and its edits stay in the table until Apply, which is one
// edit of the document (one undo step for everyone). The table follows collaborators' edits while it is open, as KiCad's
// dialogs follow the document. The Export tab is the dialog's: KiCad's format presets, the delimiters, the preview, and the BOM
// as a download (the server's export endpoint runs kicad-cli's BOM export for scripts).
//
// A design's own presets are part of the project file, so saving or deleting one is an edit everyone gets; a library table's
// are the user's. The view this page shows (the last preset applied, its changes) is this browser's.

import { addToJobsetButton } from "../jobsets/add";
import type { ExportRequest } from "../jobsets/dialog";
import { Segmented, Switch } from "../collab/controls";
import { plural } from "../collab/history-report";
import { iconSvg } from "../icons";
import type { BomFormat, BomPreset, BomPresets, EditResult, FieldsAction, FieldsColumn, FieldsRow, FieldsScope, FieldsTable } from "../protocol";
import { helpLink, type HelpTopic } from "../help";
import { reveal } from "../phone-panes";
import { variantNote } from "../collab/variant-picker";

const VIEW_KEY = "sharedcopper.fields.view";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const e = document.createElement(tag);
  e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function button(text: string, onClick: () => void, className = "") {
  const b = el("button", className, text);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

function textInput(label: string, value = "") {
  const i = document.createElement("input");
  i.type = "text";
  i.value = value;
  i.spellcheck = false;
  i.autocomplete = "off";
  i.setAttribute("aria-label", label);
  i.addEventListener("keydown", (e) => e.stopPropagation());
  return i;
}

/** A preset without its name (and KiCad's read-only flag): what makes two views the same. */
const viewOf = (p: BomPreset) => JSON.stringify({ ...p, name: "", builtIn: undefined });
const formatOf = (f: BomFormat) =>
  JSON.stringify([f.field_delimiter, f.string_delimiter, f.ref_delimiter, f.ref_range_delimiter, f.keep_tabs, f.keep_line_breaks, !!f.include_byte_order_mark]);

function readView(design: string): BomPreset | null {
  try {
    const all = JSON.parse(localStorage.getItem(VIEW_KEY) ?? "{}") as Record<string, BomPreset>;
    return all[design] ?? null;
  } catch {
    return null;
  }
}

function saveView(design: string, view: BomPreset) {
  try {
    const all = JSON.parse(localStorage.getItem(VIEW_KEY) ?? "{}") as Record<string, BomPreset>;
    all[design] = view;
    localStorage.setItem(VIEW_KEY, JSON.stringify(all));
  } catch {
    // no storage: this page only
  }
}

/** Save or delete one of the document's presets. */
export type PresetChange = { bom: BomPreset } | { format: BomFormat } | { deleteBom: string } | { deleteFormat: string };

/** The document a table is of. */
export interface FieldsSource {
  /** What the ids of the panel's elements start with. */
  id: string;
  title: string;
  help: HelpTopic;
  /** What a row is of. */
  item: "symbol" | "footprint";
  /** A library's parts, which go by name and have no DNP, rather than a design's. */
  library?: boolean;
  /** Who gets a preset that is saved, for a person to read: "to the project, for everyone". */
  presetsFor: string;
  /** Which design this browser's last view is kept for. */
  design: string;
  /** The part of the library that the canvas shows (its row's key): its row is marked. */
  current?(): string | null;
  /** The design's name (KiCad's ${PROJECTNAME}). */
  name(): string;
  /** The document can be edited here. */
  editable(): boolean;
  scopes(): [FieldsScope, string][];
  /** The design variant whose values these are ("" the default). */
  variant(): string;
  /** What a scope is of now: the sheet shown, or what is selected. */
  scope(of: FieldsScope): { path?: string; items?: string[] };
  open(request: { preset: BomPreset | null; scope: FieldsScope; path?: string; items?: string[] }): Promise<FieldsTable>;
  view(): Promise<FieldsTable>;
  do(actions: FieldsAction[]): Promise<FieldsTable>;
  /** The table's edits as one edit of the document. */
  apply(): Promise<EditResult & { changed?: boolean }>;
  export(format: BomFormat): Promise<{ ok: boolean; error?: string; text: string }>;
  close(): Promise<unknown>;
  presets(): Promise<BomPresets>;
  savePreset(change: PresetChange): Promise<{ ok: boolean; error?: string }>;
  /** The document a job of this BOM is of, where there are jobs. */
  job?: ExportRequest["of"];
  /** The XML for BOM scripts, where there is one. */
  xml?: string;
  /** Show in the drawing what a row is of. */
  select?(keys: string[]): void;
  onMessage(text: string): void;
}

/** A chip row choosing one preset (role radiogroup), KiCad's presets first. */
class PresetChips<T extends { name: string; builtIn?: boolean }> {
  readonly el: HTMLDivElement;
  private items: T[] = [];
  active = "";

  constructor(label: string, private readonly onPick: (p: T) => void) {
    this.el = el("div", "ft-chips");
    this.el.setAttribute("role", "radiogroup");
    this.el.setAttribute("aria-label", label);
  }

  set(items: T[], active: string) {
    this.items = items;
    this.active = active;
    this.el.replaceChildren(
      ...items.map((p, i) => {
        const b = button(p.name, () => this.onPick(p), "chip");
        b.setAttribute("role", "radio");
        b.setAttribute("aria-checked", String(p.name === active));
        b.tabIndex = p.name === active || (!items.some((q) => q.name === active) && i === 0) ? 0 : -1;
        b.addEventListener("keydown", (e) => {
          const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
          if (!step) return;
          e.preventDefault();
          const next = (i + step + items.length) % items.length;
          (this.el.children[next] as HTMLButtonElement).focus();
        });
        if (!p.builtIn) b.classList.add("chip-user");
        return b;
      }),
    );
  }

  get(name: string) {
    return this.items.find((p) => p.name === name);
  }
}

export class FieldsPanel {
  private readonly status: HTMLDivElement;
  private readonly confirm: HTMLDivElement;
  private readonly tabs: Segmented<"edit" | "export">;
  private readonly editTab: HTMLDivElement;
  private readonly exportTab: HTMLDivElement;
  private readonly viewChips: PresetChips<BomPreset>;
  private readonly formatChips: PresetChips<BomFormat>;
  private readonly viewNote: HTMLSpanElement;
  private readonly formatNote: HTMLSpanElement;
  private readonly deleteView: HTMLButtonElement;
  private readonly deleteFormat: HTMLButtonElement;
  private readonly filter: HTMLInputElement;
  private readonly filterScope: Segmented<"reference" | "visible" | "all">;
  private readonly scope: Segmented<FieldsScope>;
  private readonly groupSymbols: Switch;
  private readonly excludeDnp: Switch;
  private readonly fieldsList: HTMLDivElement;
  private readonly grid: HTMLTableElement;
  private readonly count: HTMLSpanElement;
  private readonly variantNote: HTMLElement;
  private readonly addField: HTMLButtonElement;
  readonly applyButton: HTMLButtonElement;
  readonly discardButton: HTMLButtonElement;
  private readonly delimiters: Record<"field_delimiter" | "string_delimiter" | "ref_delimiter" | "ref_range_delimiter", HTMLInputElement>;
  private readonly keepTabs: Switch;
  private readonly keepLineBreaks: Switch;
  private readonly bom: Switch;
  readonly previewEl: HTMLPreElement;
  /** The table as the core last showed it, the presets, the preview (tests read them). */
  table: FieldsTable | null = null;
  presets: BomPresets | null = null;
  preview = "";
  /** The preset last applied (its name and view), to tell when the view has changed since. */
  private applied: { name: string; view: string } | null = null;
  private appliedFormat: { name: string; format: string } | null = null;
  private focusCell: { keys: string; col: number } | null = null;
  private filterTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly source: FieldsSource,
    private readonly host: HTMLElement,
  ) {
    host.setAttribute("aria-labelledby", `${source.id}-title`);
    host.classList.add("ft-panel");
    const head = el("div", "panel-head");
    const h = el("h3", "", source.title);
    h.id = `${source.id}-title`;
    const close = el("button", "icon-btn");
    close.type = "button";
    close.setAttribute("aria-label", `Close ${source.title}`);
    close.innerHTML = iconSvg("close");
    close.addEventListener("click", () => this.hide());
    head.append(h, helpLink(source.help, source.title), close);

    this.status = el("div", "dlg-note");
    this.status.setAttribute("role", "status");
    this.confirm = el("div", "dlg-note ft-confirm");
    this.confirm.hidden = true;
    this.tabs = new Segmented(`${source.title} pages`, [["edit", source.editable() ? "Edit" : "Table"], ["export", "Export"]], "edit", (t) => this.showTab(t));

    // ---- Edit: view presets, filter, scope, grouping, fields, the table
    this.viewChips = new PresetChips<BomPreset>("View presets", (p) => void this.applyPreset(p));
    this.viewNote = el("span", "ft-note");
    const saveView = button("Save Preset…", () => this.askPresetName(false));
    this.deleteView = button("Delete Preset", () => this.askDelete(false));
    const viewActions = el("div", "dlg-actions ft-actions");
    viewActions.append(this.viewNote, saveView, this.deleteView);

    this.filter = el("input", "ft-filter");
    this.filter.type = "search";
    this.filter.spellcheck = false;
    this.filter.autocomplete = "off";
    this.filter.placeholder = `Filter ${source.item}s…`;
    this.filter.setAttribute("aria-label", `Filter ${source.item}s`);
    this.filter.addEventListener("keydown", (e) => e.stopPropagation());
    this.filter.addEventListener("input", () => {
      if (this.filterTimer) clearTimeout(this.filterTimer);
      this.filterTimer = setTimeout(() => void this.act([{ filter: this.filter.value }]), 200);
    });
    this.filterScope = new Segmented(
      "Filter in",
      [["reference", source.library ? "Names" : "References"], ["visible", "Visible"], ["all", "All"]],
      "reference",
      (s) => void this.act([{ filterScope: s }]),
    );
    this.filterScope.el.classList.add("compact", "wrap");
    this.scope = new Segmented(
      "Scope",
      source.scopes(),
      "all",
      () => void this.rescope(),
    );
    this.scope.el.classList.add("compact", "wrap");
    this.groupSymbols = new Switch(`Group ${source.item}s`, true, (on) => void this.act([{ groupSymbols: on }]));
    this.excludeDnp = new Switch("Exclude DNP", false, (on) => void this.act([{ excludeDNP: on }]));

    this.fieldsList = el("div", "ft-fields");
    this.fieldsList.setAttribute("role", "list");
    this.fieldsList.setAttribute("aria-label", "Fields");
    this.addField = button("Add Field…", () => this.askField());

    this.grid = el("table", "ft-grid");
    this.grid.setAttribute("role", "grid");
    this.grid.setAttribute("aria-label", source.item === "symbol" ? "Symbol fields" : "Footprint fields");
    this.grid.addEventListener("keydown", (e) => this.onGridKey(e));
    const scroller = el("div", "ft-scroll");
    scroller.append(this.grid);
    this.variantNote = el("p", "dlg-note variant-note");
    this.variantNote.hidden = true;
    this.count = el("span", "ft-count");
    this.count.setAttribute("aria-live", "polite");

    this.discardButton = button("Discard Changes", () => void this.discard());
    this.applyButton = button("Apply", () => void this.apply(), "primary-btn");
    const save = el("div", "dlg-actions ft-actions");
    save.append(this.count, this.discardButton, this.applyButton);

    const group = (label: string, ...children: HTMLElement[]) => {
      const g = el("div", "panel-group");
      g.append(el("div", "props-group", label), ...children);
      return g;
    };
    this.editTab = el("div", "ft-tab");
    /** A tab: its settings, and what they are for beside them (under them where it is narrow). */
    const parts = (tab: HTMLElement, settings: HTMLElement[], main: HTMLElement[]) => {
      const [side, body] = [el("div", "ft-side"), el("div", "ft-main")];
      side.append(...settings);
      body.append(...main);
      tab.append(side, body);
    };
    parts(
      this.editTab,
      [
        group("View presets", this.viewChips.el, viewActions),
        group("Filter", this.filter, this.filterScope.el),
        group(source.scopes().length > 1 ? "Scope" : "Grouping", ...(source.scopes().length > 1 ? [this.scope.el] : []), this.groupSymbols.el, ...(source.library ? [] : [this.excludeDnp.el])),
        group("Fields", this.fieldsList, this.addField),
      ],
      [this.variantNote, scroller, save],
    );

    // ---- Export: format presets, delimiters, preview, download
    this.formatChips = new PresetChips<BomFormat>("Format presets", (f) => this.applyFormat(f));
    this.formatNote = el("span", "ft-note");
    const saveFormat = button("Save Preset…", () => this.askPresetName(true));
    this.deleteFormat = button("Delete Preset", () => this.askDelete(true));
    const formatActions = el("div", "dlg-actions ft-actions");
    formatActions.append(this.formatNote, saveFormat, this.deleteFormat);
    const delim = (label: string) => {
      const wrap = el("label", "ft-delim");
      const i = textInput(label);
      i.addEventListener("input", () => this.formatEdited());
      wrap.append(el("span", "", label), i);
      return { wrap, i };
    };
    const fd = delim("Field delimiter:");
    const sd = delim("String delimiter:");
    const rd = delim(source.library ? "Name delimiter:" : "Reference delimiter:");
    const rr = delim("Range delimiter:");
    this.delimiters = { field_delimiter: fd.i, string_delimiter: sd.i, ref_delimiter: rd.i, ref_range_delimiter: rr.i };
    const delims = el("div", "ft-delims");
    delims.append(fd.wrap, sd.wrap, rd.wrap, rr.wrap);
    this.keepTabs = new Switch("Keep tabs", false, () => this.formatEdited());
    this.keepLineBreaks = new Switch("Keep line breaks", false, () => this.formatEdited());
    this.bom = new Switch("Include byte order mark", false, () => this.formatEdited());
    this.previewEl = el("pre", "ft-preview");
    this.previewEl.tabIndex = 0;
    this.previewEl.setAttribute("aria-label", "Preview");
    const refresh = button("Refresh Preview", () => void this.refreshPreview());
    const download = button(source.library ? "Download Table" : "Download BOM", () => void this.download(), "primary-btn");
    const { xml, job } = source;
    const exportActions = el("div", "dlg-actions ft-actions");
    exportActions.append(refresh, ...(xml ? [button("Download XML for BOM Scripts", () => void this.downloadXml(xml))] : []), ...(job ? [addToJobsetButton(() => this.asJob(job), this.status)] : []), download);
    this.exportTab = el("div", "ft-tab");
    this.exportTab.hidden = true;
    parts(
      this.exportTab,
      [group("Format presets", this.formatChips.el, formatActions), group("Format", delims, this.keepTabs.el, this.keepLineBreaks.el, this.bom.el)],
      [group("Preview", this.previewEl), exportActions],
    );

    // (It has a wide side column to itself where there is room: style.css)
    host.classList.add("fields-table");
    host.append(head, this.status, this.confirm, this.tabs.el, this.editTab, this.exportTab);
    host.hidden = true;
    this.syncButtons();
  }

  get shown() {
    return !this.host.hidden;
  }

  async show() {
    this.host.hidden = false;
    reveal(this.host);
    if (!this.table) await this.open();
    else await this.refresh();
  }

  hide() {
    // (the table stays open in the core: its edits are kept until Apply or Discard Changes)
    this.host.hidden = true;
  }

  toggle() {
    return this.shown ? this.hide() : this.show();
  }

  /** Open the table with this browser's last view (else the project's stored one). */
  async open(preset?: BomPreset | null) {
    this.status.textContent = "Loading…";
    await this.loadPresets();
    const view = preset ?? readView(this.source.design) ?? null;
    const t = await this.source.open({ preset: view, scope: this.scope.get(), ...this.source.scope(this.scope.get()) });
    if (!t.ok) {
      this.status.textContent = `Could not open the ${this.source.title}: ${t.error}`;
      return;
    }
    const start = view ?? this.presets?.view;
    if (start && !this.applied) this.applied = { name: start.name, view: viewOf(t.settings) };
    this.show_(t);
    this.status.textContent = t.fieldCaseConflicts
      ? `${t.fieldCaseConflicts} ${this.source.item}${t.fieldCaseConflicts === 1 ? " has" : "s have"} field names that differ only in case; they are shown as separate columns.`
      : "";
  }

  /** The table as it is now (after anyone's edits). */
  async refresh() {
    if (!this.table || !this.shown) return; // (show() catches up)
    const t = await this.source.view();
    if (!t.ok) return void (await this.open());
    await this.loadPresets();
    this.show_(t);
  }

  private async loadPresets() {
    const p = await this.source.presets();
    if (!p.ok) return;
    this.presets = p;
    if (!this.appliedFormat) {
      this.appliedFormat = { name: p.format.name, format: formatOf(p.format) };
      this.setFormat(p.format);
    }
    this.syncPresets();
  }

  /** Run table actions; the table shown follows. */
  async act(actions: FieldsAction[]) {
    const t = await this.source.do(actions);
    if (!t.ok) {
      this.status.textContent = t.error ?? "That change was refused.";
      await this.refresh();
      return t;
    }
    this.status.textContent = "";
    this.show_(t);
    saveView(this.source.design, { ...t.settings, name: this.applied?.name ?? t.settings.name });
    if (!this.exportTab.hidden) await this.refreshPreview();
    return t;
  }

  /** The scope as it is now: another sheet is shown, or something else selected. */
  async rescope() {
    const scope = this.scope.get();
    return this.act([{ scope: { scope, ...this.source.scope(scope) } }]);
  }

  /** The selection in the drawing changed, or the symbol of a library that is shown: a table of it follows. */
  async followSelection() {
    this.markCurrent();
    const scope = this.scope.get();
    if (!this.table || !this.shown || (scope !== "selection" && scope !== "related")) return;
    // (another symbol of the family that is listed already)
    const [item] = scope === "related" ? (this.source.scope(scope).items ?? []) : [];
    if (item && this.table.rows.some((r) => r.keys.some((k) => k.endsWith(item)))) return;
    await this.rescope();
  }

  private async applyPreset(p: BomPreset) {
    this.applied = { name: p.name, view: "" };
    const t = await this.act([{ preset: p }]);
    if (t?.ok) this.applied = { name: p.name, view: viewOf(t.settings) };
    this.syncPresets();
  }

  private show_(t: FieldsTable) {
    this.table = t;
    const s = t.settings;
    if (document.activeElement !== this.filter) this.filter.value = s.filter_string;
    this.filterScope.set(s.filter_scope);
    this.groupSymbols.set(s.group_symbols);
    this.excludeDnp.set(s.exclude_dnp);
    const variant = this.source.variant();
    this.variantNote.hidden = !variant;
    this.variantNote.textContent = variant ? variantNote(variant) : "";
    this.renderFields(t.columns);
    this.renderGrid(t);
    this.syncPresets();
    this.syncButtons();
  }

  private syncPresets() {
    const t = this.table;
    if (this.presets) {
      const changed = !!t && !!this.applied && this.applied.view !== "" && viewOf(t.settings) !== this.applied.view;
      this.viewChips.set(this.presets.bom, changed ? "" : (this.applied?.name ?? ""));
      this.viewNote.textContent = changed ? "(unsaved)" : "";
      const user = this.presets.bom.find((p) => p.name === this.applied?.name && !p.builtIn);
      this.deleteView.disabled = !user || changed;
      const fmt = this.currentFormat();
      const fChanged = !!this.appliedFormat && formatOf(fmt) !== this.appliedFormat.format;
      this.formatChips.set(this.presets.formats, fChanged ? "" : (this.appliedFormat?.name ?? ""));
      this.formatNote.textContent = fChanged ? "(unsaved)" : "";
      const fUser = this.presets.formats.find((p) => p.name === this.appliedFormat?.name && !p.builtIn);
      this.deleteFormat.disabled = !fUser || fChanged;
    }
  }

  private syncButtons() {
    const edited = !!this.table?.edited;
    this.addField.hidden = this.applyButton.hidden = this.discardButton.hidden = !this.source.editable();
    this.applyButton.disabled = !edited;
    this.discardButton.disabled = !edited;
    if (this.table) {
      const n = this.table.rows.length;
      this.count.textContent = `${plural(n, "row")}, ${plural(this.table.symbols, this.source.item)}${edited ? " · unapplied changes" : ""}`;
    }
  }

  showTab(t: "edit" | "export") {
    this.editTab.hidden = t !== "edit";
    this.exportTab.hidden = t !== "export";
    if (t === "export") void this.refreshPreview();
  }

  // ---- Fields (the dialog's view controls: Show, Group By, Label; Add, Rename, Remove)

  private renderFields(cols: FieldsColumn[]) {
    const rows = cols.map((c) => {
      const row = el("div", "ft-field");
      row.setAttribute("role", "listitem");
      row.dataset.field = c.name;
      const name = el("span", "ft-field-name", c.name);
      const label = textInput(`Label for ${c.name}`, c.label);
      label.className = "ft-label";
      label.addEventListener("change", () => void this.act([{ label: [c.name, label.value] }]));
      const show = new Switch("Show", c.show, (on) => void this.act([{ show: [c.name, on] }]));
      show.el.setAttribute("aria-label", `Show ${c.name}`);
      const groupBy = new Switch("Group by", c.group, (on) => void this.act([{ groupBy: [c.name, on] }]));
      groupBy.el.setAttribute("aria-label", `Group by ${c.name}`);
      row.append(name, label, show.el, groupBy.el);
      if (!c.mandatory && c.kind === "field" && this.source.editable()) {
        row.append(
          button("Rename…", () => this.askField(c.name)),
          button("Remove", () =>
            this.ask(`Are you sure you want to remove the field '${c.name}'?`, "Remove Field", () => void this.act([{ removeField: c.name }])),
          ),
        );
      }
      return row;
    });
    const focused = (document.activeElement as HTMLElement | null)?.closest?.(".ft-field") as HTMLElement | null;
    const keep = focused?.dataset.field;
    this.fieldsList.replaceChildren(...rows);
    if (keep) (this.fieldsList.querySelector(`[data-field="${CSS.escape(keep)}"] .ft-label`) as HTMLElement | null)?.focus();
  }

  // ---- The table

  private renderGrid(t: FieldsTable) {
    const shown = t.columns.map((c, i) => ({ c, i })).filter(({ c }) => c.show);
    const sortField = t.settings.sort_field;
    const names = t.columns.findIndex((c) => c.kind === (this.source.library ? "name" : "reference"));
    const headRow = el("tr", "");
    headRow.setAttribute("role", "row");
    for (const { c } of shown) {
      const th = el("th", "");
      th.setAttribute("role", "columnheader");
      th.scope = "col";
      if (c.name === sortField) th.setAttribute("aria-sort", t.settings.sort_asc ? "ascending" : "descending");
      if (c.kind === "itemNumber") th.textContent = c.label;
      else {
        const b = button(c.label, () => void this.act([{ sort: [c.name, c.name === sortField ? !t.settings.sort_asc : true] }]), "ft-sort");
        th.append(b);
      }
      headRow.append(th);
    }
    const head = el("thead", "");
    head.append(headRow);
    const body = el("tbody", "");
    for (const r of t.rows) body.append(this.renderRow(r, shown, names));
    const hadFocus = this.grid.contains(document.activeElement);
    this.grid.replaceChildren(head, body);
    // (Where all of it is to look at, nothing is dimmed for that)
    this.grid.classList.toggle("ft-view", !this.source.editable());
    this.markCurrent();
    // A cell that is scrolled to comes out from under the first column, which stays in view
    this.grid.style.setProperty("--ft-first", `${headRow.firstElementChild?.getBoundingClientRect().width ?? 0}px`);
    // Keep the focused cell where it was (rows move as anyone edits)
    if (hadFocus && this.focusCell) {
      const cell = this.grid.querySelector(`tr[data-keys="${CSS.escape(this.focusCell.keys)}"] td[data-col="${this.focusCell.col}"]`) as HTMLElement | null;
      cell?.focus();
    }
  }

  private markCurrent() {
    const key = this.source.current?.();
    for (const tr of this.grid.querySelectorAll<HTMLElement>("tbody tr")) tr.classList.toggle("ft-current", !!key && tr.dataset.keys!.split("|").includes(key));
  }

  /** @a names: the column that says which part a row is. */
  private renderRow(r: FieldsRow, shown: { c: FieldsColumn; i: number }[], names: number) {
    const tr = el("tr", `ft-row ft-${r.state}`);
    tr.setAttribute("role", "row");
    tr.dataset.keys = r.keys.join("|");
    const expandable = r.state === "group" || r.state === "groupExpanded" || r.state === "parent" || r.state === "parentExpanded";
    if (expandable) tr.setAttribute("aria-expanded", String(r.state.endsWith("Expanded")));
    shown.forEach(({ c, i }, n) => {
      const td = el("td", "");
      td.setAttribute("role", "gridcell");
      td.dataset.col = String(i);
      td.tabIndex = -1;
      const readOnly = c.readOnly || (r.readOnly ?? []).includes(i) || !this.source.editable();
      if (readOnly) td.setAttribute("aria-readonly", "true");
      if ((r.edited ?? []).includes(i)) td.classList.add("ft-edited");
      const value = r.cells[i] ?? "";
      if (n === 0 && expandable) {
        const x = button(r.state.endsWith("Expanded") ? "▾" : "▸", () => void this.act([{ expand: { keys: r.keys } }]), "ft-expander");
        x.setAttribute("aria-label", r.state.endsWith("Expanded") ? "Collapse group" : "Expand group");
        x.tabIndex = -1;
        td.append(x);
      }
      if (c.kind === "attribute") {
        const box = el("span", "ft-check");
        box.setAttribute("role", "checkbox");
        box.setAttribute("aria-checked", value === "1" ? "true" : value === "0" ? "false" : "mixed");
        box.setAttribute("aria-label", `${c.label} ${r.cells[names] ?? ""}`);
        td.append(box);
        if (!readOnly) td.addEventListener("click", () => void this.setCell(r, c, value === "1" ? "0" : "1"));
      } else {
        const shownText = r.resolved?.[String(i)] ?? value;
        td.append(document.createTextNode(shownText));
        // (a derived symbol's, from its parent)
        if (this.source.library && !c.readOnly && !value && shownText) td.classList.add("ft-inherited");
        if (!readOnly) td.addEventListener("dblclick", () => this.editCell(td, r, c, value));
      }
      td.addEventListener("focus", () => {
        const keys = tr.dataset.keys!;
        // (a table of the selection doesn't change it)
        if (keys !== this.focusCell?.keys && this.scope.get() !== "selection") this.source.select?.(r.keys);
        this.focusCell = { keys, col: i };
      });
      td.addEventListener("click", () => {
        // A tap on the focused cell edits it (phones have no double click)
        if (c.kind !== "attribute" && !readOnly && document.activeElement === td && td.dataset.armed) return this.editCell(td, r, c, value);
        td.dataset.armed = "1";
        td.focus();
      });
      td.addEventListener("blur", () => delete td.dataset.armed);
      tr.append(td);
    });
    return tr;
  }

  private onGridKey(e: KeyboardEvent) {
    const td = (e.target as HTMLElement).closest("td");
    if (!td || (e.target as HTMLElement).tagName === "INPUT") return;
    const tr = td.parentElement as HTMLTableRowElement;
    const cells = [...tr.children] as HTMLElement[];
    const ci = cells.indexOf(td);
    const rows = [...tr.parentElement!.children] as HTMLTableRowElement[];
    const ri = rows.indexOf(tr);
    let next: HTMLElement | undefined;
    if (e.key === "ArrowRight") next = cells[ci + 1];
    else if (e.key === "ArrowLeft") next = cells[ci - 1];
    else if (e.key === "ArrowDown") next = rows[ri + 1]?.children[ci] as HTMLElement;
    else if (e.key === "ArrowUp") next = rows[ri - 1]?.children[ci] as HTMLElement;
    else if (e.key === "Enter" || e.key === "F2" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      td.dispatchEvent(new MouseEvent(td.querySelector(".ft-check") ? "click" : "dblclick"));
      return;
    }
    if (next) {
      e.preventDefault();
      e.stopPropagation();
      next.focus();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const empties = e.key === "Delete" || e.key === "Backspace";
    if (!empties && e.key.length !== 1) return;
    // A key here is the cell's: the drawing's tools don't get it. Typing replaces what the cell has.
    e.stopPropagation();
    const r = this.table?.rows.find((x) => x.keys.join("|") === tr.dataset.keys);
    const i = Number(td.dataset.col);
    const c = this.table?.columns[i];
    if (!r || !c || c.kind === "attribute" || td.getAttribute("aria-readonly") === "true") return;
    e.preventDefault();
    if (empties) void this.setCell(r, c, "");
    else this.editCell(td, r, c, r.cells[i] ?? "", e.key);
  }

  /** @a typed: what the editing starts with, in place of the value. */
  private editCell(td: HTMLElement, r: FieldsRow, c: FieldsColumn, value: string, typed?: string) {
    if (td.querySelector("input")) return;
    const input = textInput(`${c.label}`, typed ?? value);
    input.className = "ft-editor";
    if (!value) input.placeholder = r.resolved?.[String(this.table?.columns.indexOf(c))] ?? "";
    let done = false;
    const finish = (commit: boolean) => {
      if (done) return;
      done = true;
      if (commit && input.value !== value) void this.setCell(r, c, input.value);
      else this.renderGrid(this.table!);
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") finish(true);
      else if (e.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(true));
    td.replaceChildren(input);
    input.focus();
    if (typed === undefined) input.select();
  }

  async setCell(r: FieldsRow, c: FieldsColumn, value: string) {
    return this.act([{ set: { keys: r.keys, field: c.name, value } }]);
  }

  /** The dialog's OK / Apply: the table's edits as one edit of the document. */
  async apply(): Promise<EditResult & { changed?: boolean }> {
    if (!this.table?.edited) return { ok: true, ops: [], changed: false };
    this.applyButton.disabled = true;
    this.status.textContent = "Applying…";
    const r = await this.source.apply();
    if (!r.ok) {
      this.status.textContent = `Could not apply field changes: ${r.error ?? "refused"}`;
      this.syncButtons();
      return r;
    }
    // (a board's edit has the teardrops KiCad makes anew, too)
    const n = this.source.library
      ? new Set(r.ops.map((o) => o.parent || o.kiid)).size
      : r.ops.filter((o) => o.type === (this.source.item === "symbol" ? "SCH_SYMBOL" : "FOOTPRINT")).length;
    const done = n ? `Applied field changes to ${plural(n, this.source.item)}.` : "No fields changed.";
    this.source.onMessage(done);
    await this.refresh();
    this.status.textContent = done;
    return r;
  }

  /** Cancel's part: the edits dropped, the table read again with the same view. */
  async discard() {
    const view = this.table?.settings ?? null;
    await this.source.close();
    this.table = null;
    await this.open(view);
  }

  // ---- Inline questions (no native dialogs)

  private ask(question: string, yes: string, run: () => void, extra?: HTMLElement) {
    this.confirm.replaceChildren(el("span", "", question));
    if (extra) this.confirm.append(extra);
    const ok = button(yes, () => {
      this.confirm.hidden = true;
      run();
    }, "primary-btn");
    const cancel = button("Cancel", () => (this.confirm.hidden = true));
    const actions = el("div", "dlg-actions");
    actions.append(cancel, ok);
    this.confirm.append(actions);
    this.confirm.hidden = false;
    ((extra?.querySelector("input") ?? extra) as HTMLElement | undefined)?.focus?.();
    if (!extra) ok.focus();
  }

  private askField(rename?: string) {
    const input = textInput("New field name:", rename ?? "");
    const wrap = el("label", "ft-delim");
    wrap.append(el("span", "", "New field name:"), input);
    const run = () => void this.act([rename ? { renameField: [rename, input.value] } : { addField: input.value }]);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        this.confirm.hidden = true;
        run();
      }
    });
    this.ask(rename ? `Rename the field '${rename}'.` : `Add a field to every ${this.source.item} in the table.`, rename ? "Rename Field" : "Add Field", run, wrap);
  }

  private askPresetName(format: boolean) {
    const input = textInput("Preset name:", "");
    const wrap = el("label", "ft-delim");
    wrap.append(el("span", "", "Preset name:"), input);
    const run = () => void this.savePreset(format, input.value.trim());
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        this.confirm.hidden = true;
        run();
      }
    });
    this.ask(`Save this ${format ? "format" : "view"} preset ${this.source.presetsFor}.`, "Save Preset", run, wrap);
  }

  private askDelete(format: boolean) {
    const name = format ? this.appliedFormat?.name : this.applied?.name;
    if (!name) return;
    this.ask(this.source.library ? `Delete preset '${name}'?` : `Delete preset '${name}' for everyone?`, "Delete Preset", () => void this.savePreset(format, name, true));
  }

  /** Save (or delete) a preset. */
  async savePreset(format: boolean, name: string, remove = false) {
    if (!name) {
      this.status.textContent = "Enter a preset name.";
      return;
    }
    const req: PresetChange = remove
      ? format
        ? { deleteFormat: name }
        : { deleteBom: name }
      : format
        ? { format: { ...this.currentFormat(), name } }
        : { bom: { ...this.table!.settings, name } };
    const r = await this.source.savePreset(req);
    if (!r.ok) {
      this.status.textContent = r.error ?? "Could not save the preset.";
      return r;
    }
    if (format) this.appliedFormat = remove ? null : { name, format: formatOf(this.currentFormat()) };
    else this.applied = remove ? null : { name, view: viewOf(this.table!.settings) };
    await this.loadPresets();
    this.status.textContent = remove ? `Deleted preset '${name}'.` : `Saved preset '${name}'.`;
    return r;
  }

  // ---- Export

  private setFormat(f: BomFormat) {
    for (const k of Object.keys(this.delimiters) as (keyof typeof this.delimiters)[]) this.delimiters[k].value = f[k];
    this.keepTabs.set(f.keep_tabs);
    this.keepLineBreaks.set(f.keep_line_breaks);
    this.bom.set(!!f.include_byte_order_mark);
  }

  currentFormat(): BomFormat {
    return {
      name: this.appliedFormat?.name ?? "",
      field_delimiter: this.delimiters.field_delimiter.value,
      string_delimiter: this.delimiters.string_delimiter.value,
      ref_delimiter: this.delimiters.ref_delimiter.value,
      ref_range_delimiter: this.delimiters.ref_range_delimiter.value,
      keep_tabs: this.keepTabs.get(),
      keep_line_breaks: this.keepLineBreaks.get(),
      include_byte_order_mark: this.bom.get(),
    };
  }

  private applyFormat(f: BomFormat) {
    this.appliedFormat = { name: f.name, format: formatOf(f) };
    this.setFormat(f);
    this.syncPresets();
    void this.refreshPreview();
  }

  private formatEdited() {
    this.syncPresets();
    void this.refreshPreview();
  }

  async refreshPreview() {
    if (!this.table) return "";
    const r = await this.source.export(this.currentFormat());
    this.preview = r.ok ? r.text : "";
    this.previewEl.textContent = r.ok ? r.text : (r.error ?? "");
    return this.preview;
  }

  /** The BOM file's name: the project's (KiCad's default "${PROJECTNAME}.csv"). */
  fileName() {
    const base = (this.presets?.fileName || "${PROJECTNAME}.csv").replace(/\$\{PROJECTNAME\}/g, this.source.name());
    return base.split(/[\\/]/).pop() || `${this.source.name()}.csv`;
  }

  async download(force = false) {
    if (this.table?.edited && !force) {
      this.ask("You have unapplied changes. Export the table with them anyway?", "Export Anyway", () => void this.download(true));
      return;
    }
    const text = await this.refreshPreview();
    this.save(this.fileName(), text, "text/csv");
    this.source.onMessage(`Downloaded ${this.fileName()}`);
  }

  /** The BOM as it is shown, for a jobset: kicad-cli's BOM export with this view and format. */
  asJob(of: ExportRequest["of"]): ExportRequest | string {
    const { table } = this;
    if (!table) return "The table is still loading.";
    const shown = table.columns.filter((c) => c.show);
    const s = table.settings;
    const f = this.currentFormat();
    const flags = { "exclude-dnp": s.exclude_dnp, "keep-tabs": f.keep_tabs, "keep-line-breaks": f.keep_line_breaks, "include-byte-order-mark": f.include_byte_order_mark };
    const params = new URLSearchParams({
      fields: shown.map((c) => c.name).join(","),
      labels: shown.map((c) => c.label).join(","),
      "group-by": s.group_symbols ? table.columns.filter((c) => c.group).map((c) => c.name).join(",") : "",
      "sort-field": s.sort_field,
      filter: s.filter_string,
      "filter-scope": s.filter_scope,
      "field-delimiter": f.field_delimiter,
      "string-delimiter": f.string_delimiter,
      "ref-delimiter": f.ref_delimiter,
      "ref-range-delimiter": f.ref_range_delimiter,
      ...Object.fromEntries(Object.entries(flags).map(([k, on]) => [k, String(on)])),
    });
    return { of, command: "bom", params: params.toString(), settings: { output_filename: this.fileName(), sort_asc: s.sort_asc } };
  }

  /** kicad-cli's `sch export python-bom` from the server (it has the project's symbol libraries, which the
   *  XML lists): the schematic as the server has it. */
  private async downloadXml(url: string) {
    const res = await fetch(url);
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string; report?: { text: string }[] };
      this.status.textContent = body.report?.map((l) => l.text.trim()).join(" ") || body.error || `Could not export the XML (HTTP ${res.status}).`;
      return;
    }
    const name = `${this.source.name()}-bom.xml`;
    this.save(name, await res.text(), "application/xml");
    this.source.onMessage(`Downloaded ${name}`);
  }

  private save(name: string, text: string, type: string) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = Object.assign(document.createElement("a"), { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}
