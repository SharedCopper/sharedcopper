// SPDX-License-Identifier: AGPL-3.0-or-later
//
// eeschema's Symbol Fields Table as a panel in the project page's dock, on KiCad's own model in the core
// (core-harness/src/sch_fields_table.h): the Edit tab is the table (KiCad's view presets, the fields
// with Show and Group By, the filter, the scope, grouping, sorting, cell edits, group rows that expand),
// and its edits stay in the table until Apply, which is one edit of the schematic (one undo step for
// everyone). The table follows collaborators' edits while it is open, as KiCad's dialog follows the
// schematic. The Export tab is the dialog's: KiCad's format presets, the delimiters, the preview, and the
// BOM as a download (the server's export endpoint runs kicad-cli's `sch export bom` for scripts).
//
// The project's own presets are part of the project file, so saving or deleting one is an edit everyone
// gets; the view this page shows (the last preset applied, its changes) is this browser's.

import { addToJobsetButton } from "../jobsets/add";
import type { ExportRequest } from "../jobsets/dialog";
import type { CoreClient } from "../client";
import { Segmented, Switch } from "../collab/controls";
import type { CollabSession } from "../collab/session";
import { iconSvg } from "../icons";
import type { BomFormat, BomPreset, BomPresets, EditResult, FieldsAction, FieldsColumn, FieldsRow, FieldsScope, FieldsTable } from "../protocol";
import { helpLink } from "../help";
import { reveal } from "../phone-panes";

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
const formatOf = (f: BomFormat) => JSON.stringify({ ...f, name: "", builtIn: undefined, include_byte_order_mark: !!f.include_byte_order_mark });

function readView(project: string): BomPreset | null {
  try {
    const all = JSON.parse(localStorage.getItem(VIEW_KEY) ?? "{}") as Record<string, BomPreset>;
    return all[project] ?? null;
  } catch {
    return null;
  }
}

function saveView(project: string, view: BomPreset) {
  try {
    const all = JSON.parse(localStorage.getItem(VIEW_KEY) ?? "{}") as Record<string, BomPreset>;
    all[project] = view;
    localStorage.setItem(VIEW_KEY, JSON.stringify(all));
  } catch {
    // no storage: this page only
  }
}

export interface FieldsPanelDeps {
  core: CoreClient;
  /** The project's schematic session. */
  schematic: CollabSession;
  /** The project's name (KiCad's ${PROJECTNAME}). */
  project: string;
  /** The project's API base (/api/projects/<id>): the server's exports. */
  api: string;
  /** The sheet shown (its KIID path), for the sheet scopes. */
  currentSheet(): string | undefined;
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

/** eeschema's Symbol Fields Table. */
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
    private readonly deps: FieldsPanelDeps,
    private readonly host: HTMLElement,
  ) {
    host.setAttribute("aria-labelledby", "sch-fields-title");
    host.classList.add("ft-panel");
    const head = el("div", "panel-head");
    const h = el("h3", "", "Symbol Fields Table");
    h.id = "sch-fields-title";
    const close = el("button", "icon-btn");
    close.type = "button";
    close.setAttribute("aria-label", "Close Symbol Fields Table");
    close.innerHTML = iconSvg("close");
    close.addEventListener("click", () => this.hide());
    head.append(h, helpLink("symbol-fields", "Symbol Fields Table"), close);

    this.status = el("div", "dlg-note");
    this.status.setAttribute("role", "status");
    this.confirm = el("div", "dlg-note ft-confirm");
    this.confirm.hidden = true;
    this.tabs = new Segmented("Symbol Fields Table pages", [["edit", "Edit"], ["export", "Export"]], "edit", (t) => this.showTab(t));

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
    this.filter.placeholder = "Filter symbols…";
    this.filter.setAttribute("aria-label", "Filter symbols");
    this.filter.addEventListener("keydown", (e) => e.stopPropagation());
    this.filter.addEventListener("input", () => {
      if (this.filterTimer) clearTimeout(this.filterTimer);
      this.filterTimer = setTimeout(() => void this.act([{ filter: this.filter.value }]), 200);
    });
    this.filterScope = new Segmented(
      "Filter in",
      [["reference", "References"], ["visible", "Visible"], ["all", "All"]],
      "reference",
      (s) => void this.act([{ filterScope: s }]),
    );
    this.filterScope.el.classList.add("compact", "wrap");
    this.scope = new Segmented(
      "Scope",
      [["all", "Entire Project"], ["sheet", "Current Sheet Only"], ["sheetRecursive", "Current Sheet and Down"]],
      "all",
      (s) => void this.act([{ scope: { scope: s, path: this.deps.currentSheet() } }]),
    );
    this.scope.el.classList.add("compact", "wrap");
    this.groupSymbols = new Switch("Group symbols", true, (on) => void this.act([{ groupSymbols: on }]));
    this.excludeDnp = new Switch("Exclude DNP", false, (on) => void this.act([{ excludeDNP: on }]));

    this.fieldsList = el("div", "ft-fields");
    this.fieldsList.setAttribute("role", "list");
    this.fieldsList.setAttribute("aria-label", "Fields");
    const addField = button("Add Field…", () => this.askField());

    this.grid = el("table", "ft-grid");
    this.grid.setAttribute("role", "grid");
    this.grid.setAttribute("aria-label", "Symbol fields");
    this.grid.addEventListener("keydown", (e) => this.onGridKey(e));
    const scroller = el("div", "ft-scroll");
    scroller.append(this.grid);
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
    this.editTab.append(
      group("View presets", this.viewChips.el, viewActions),
      group("Filter", this.filter, this.filterScope.el),
      group("Scope", this.scope.el, this.groupSymbols.el, this.excludeDnp.el),
      group("Fields", this.fieldsList, addField),
      scroller,
      save,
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
    const rd = delim("Reference delimiter:");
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
    const download = button("Download BOM", () => void this.download(), "primary-btn");
    const xml = button("Download XML for BOM Scripts", () => void this.downloadXml());
    const exportActions = el("div", "dlg-actions ft-actions");
    exportActions.append(refresh, xml, addToJobsetButton(() => this.asJob(), this.status), download);
    this.exportTab = el("div", "ft-tab");
    this.exportTab.hidden = true;
    this.exportTab.append(
      group("Format presets", this.formatChips.el, formatActions),
      group("Format", delims, this.keepTabs.el, this.keepLineBreaks.el, this.bom.el),
      group("Preview", this.previewEl),
      exportActions,
    );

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
    const view = preset ?? readView(this.deps.project) ?? null;
    const t = await this.deps.core.request("sharedcopper.fields.v1.Open", {
      preset: view,
      scope: this.scope.get(),
      path: this.deps.currentSheet(),
    });
    if (!t.ok) {
      this.status.textContent = `Could not open the Symbol Fields Table: ${t.error}`;
      return;
    }
    const start = view ?? this.presets?.view;
    if (start && !this.applied) this.applied = { name: start.name, view: viewOf(t.settings) };
    this.show_(t);
    this.status.textContent = t.fieldCaseConflicts
      ? `${t.fieldCaseConflicts} symbol${t.fieldCaseConflicts === 1 ? " has" : "s have"} field names that differ only in case; they are shown as separate columns.`
      : "";
  }

  /** The table as it is now (after anyone's edits). */
  async refresh() {
    if (!this.table) return;
    const t = await this.deps.core.request("sharedcopper.fields.v1.View", {});
    if (!t.ok) return void (await this.open());
    await this.loadPresets();
    this.show_(t);
  }

  private async loadPresets() {
    const p = await this.deps.core.request("sharedcopper.fields.v1.Presets", {});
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
    const t = await this.deps.core.request("sharedcopper.fields.v1.Do", { do: actions });
    if (!t.ok) {
      this.status.textContent = t.error ?? "That change was refused.";
      await this.refresh();
      return t;
    }
    this.status.textContent = "";
    this.show_(t);
    saveView(this.deps.project, { ...t.settings, name: this.applied?.name ?? t.settings.name });
    if (!this.exportTab.hidden) await this.refreshPreview();
    return t;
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
    this.applyButton.disabled = !edited;
    this.discardButton.disabled = !edited;
    if (this.table) {
      const n = this.table.rows.length;
      this.count.textContent = `${n} row${n === 1 ? "" : "s"}, ${this.table.symbols} symbol${this.table.symbols === 1 ? "" : "s"}${edited ? " · unapplied changes" : ""}`;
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
      const groupBy = new Switch("Group By", c.group, (on) => void this.act([{ groupBy: [c.name, on] }]));
      groupBy.el.setAttribute("aria-label", `Group by ${c.name}`);
      row.append(name, label, show.el, groupBy.el);
      if (!c.mandatory && c.kind === "field") {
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
    for (const r of t.rows) body.append(this.renderRow(r, shown, t));
    const hadFocus = this.grid.contains(document.activeElement);
    this.grid.replaceChildren(head, body);
    // Keep the focused cell where it was (rows move as anyone edits)
    if (hadFocus && this.focusCell) {
      const cell = this.grid.querySelector(`tr[data-keys="${CSS.escape(this.focusCell.keys)}"] td[data-col="${this.focusCell.col}"]`) as HTMLElement | null;
      cell?.focus();
    }
  }

  private renderRow(r: FieldsRow, shown: { c: FieldsColumn; i: number }[], t: FieldsTable) {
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
      const readOnly = c.readOnly || (r.readOnly ?? []).includes(i);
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
        box.setAttribute("aria-label", `${c.label} ${r.cells[t.columns.findIndex((x) => x.kind === "reference")] ?? ""}`);
        td.append(box);
        if (!readOnly) td.addEventListener("click", () => void this.setCell(r, c, value === "1" ? "0" : "1"));
      } else {
        const shownText = r.resolved?.[String(i)] ?? value;
        td.append(document.createTextNode(shownText));
        if (!readOnly) td.addEventListener("dblclick", () => this.editCell(td, r, c, value));
      }
      td.addEventListener("focus", () => (this.focusCell = { keys: tr.dataset.keys!, col: i }));
      td.addEventListener("click", (e) => {
        // A tap on the focused cell edits it (phones have no double click)
        if (c.kind !== "attribute" && !readOnly && document.activeElement === td && e.detail === 1 && td.dataset.armed) this.editCell(td, r, c, value);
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
    }
  }

  private editCell(td: HTMLElement, r: FieldsRow, c: FieldsColumn, value: string) {
    if (td.querySelector("input")) return;
    const input = textInput(`${c.label}`, value);
    input.className = "ft-editor";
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
    input.select();
  }

  async setCell(r: FieldsRow, c: FieldsColumn, value: string) {
    return this.act([{ set: { keys: r.keys, field: c.name, value } }]);
  }

  /** The dialog's OK / Apply: the table's edits as one edit of the schematic. */
  async apply(): Promise<EditResult & { changed?: boolean }> {
    if (!this.table?.edited) return { ok: true, ops: [], changed: false };
    this.applyButton.disabled = true;
    this.status.textContent = "Applying…";
    const r = (await this.deps.schematic.edit(() => this.deps.core.request("sharedcopper.fields.v1.Apply", {}))) as EditResult & { changed?: boolean };
    if (!r.ok) {
      this.status.textContent = `Could not apply field changes: ${r.error ?? "refused"}`;
      this.syncButtons();
      return r;
    }
    const n = r.ops.length;
    const done = n ? `Applied field changes to ${n} symbol${n === 1 ? "" : "s"}.` : "No fields changed.";
    this.deps.onMessage(done);
    await this.refresh();
    this.status.textContent = done;
    return r;
  }

  /** Cancel's part: the edits dropped, the table read again with the same view. */
  async discard() {
    const view = this.table?.settings ?? null;
    await this.deps.core.request("sharedcopper.fields.v1.Close", {});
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
    this.ask(rename ? `Rename the field '${rename}'.` : "Add a field to every symbol in the table.", rename ? "Rename Field" : "Add Field", run, wrap);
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
    this.ask(format ? "Save this format preset to the project for everyone." : "Save this view preset to the project for everyone.", "Save Preset", run, wrap);
  }

  private askDelete(format: boolean) {
    const name = format ? this.appliedFormat?.name : this.applied?.name;
    if (!name) return;
    this.ask(`Delete preset '${name}' for everyone?`, "Delete Preset", () => void this.savePreset(format, name, true));
  }

  /** Save (or delete) one of the project's presets: an edit everyone gets. */
  async savePreset(format: boolean, name: string, remove = false) {
    if (!name) {
      this.status.textContent = "Enter a preset name.";
      return;
    }
    const req = remove
      ? format
        ? { deleteFormat: name }
        : { deleteBom: name }
      : format
        ? { format: { ...this.currentFormat(), name } }
        : { bom: { ...this.table!.settings, name } };
    const r = await this.deps.schematic.edit(() => this.deps.core.request("sharedcopper.fields.v1.SavePreset", req));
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
    const r = await this.deps.core.request("sharedcopper.fields.v1.Export", { format: this.currentFormat() });
    this.preview = r.ok ? r.text : "";
    this.previewEl.textContent = r.ok ? r.text : (r.error ?? "");
    return this.preview;
  }

  /** The BOM file's name: the project's (KiCad's default "${PROJECTNAME}.csv"). */
  fileName() {
    const base = (this.presets?.fileName || "${PROJECTNAME}.csv").replace(/\$\{PROJECTNAME\}/g, this.deps.project);
    return base.split(/[\\/]/).pop() || `${this.deps.project}.csv`;
  }

  async download(force = false) {
    if (this.table?.edited && !force) {
      this.ask("Changes have not yet been saved. Export unsaved data?", "Export Anyway", () => void this.download(true));
      return;
    }
    const text = await this.refreshPreview();
    this.save(this.fileName(), text, "text/csv");
    this.deps.onMessage(`Downloaded ${this.fileName()}`);
  }

  /** The BOM as it is shown, for a jobset: kicad-cli's `sch export bom` with this view and format. */
  private asJob(): ExportRequest | string {
    const { table } = this;
    if (!table) return "The table is still loading.";
    const shown = table.columns.filter((c) => c.show);
    const s = table.settings;
    const f = this.currentFormat();
    const flags = { "sort-asc": s.sort_asc, "exclude-dnp": s.exclude_dnp, "keep-tabs": f.keep_tabs, "keep-line-breaks": f.keep_line_breaks, "include-byte-order-mark": f.include_byte_order_mark };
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
      ...Object.fromEntries(Object.entries(flags).map(([k, on]) => [k, on ? "1" : "0"])),
    });
    return { of: "schematic", command: "bom", params: params.toString(), settings: { output_filename: this.fileName() } };
  }

  /** kicad-cli's `sch export python-bom` from the server (it has the project's symbol libraries, which the
   *  XML lists): the schematic as the server has it. */
  async downloadXml() {
    const res = await fetch(`${this.deps.api}/export/bom-xml`);
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string; report?: { text: string }[] };
      this.status.textContent = body.report?.map((l) => l.text.trim()).join(" ") || body.error || `Could not export the XML (HTTP ${res.status}).`;
      return;
    }
    const name = `${this.deps.project}-bom.xml`;
    this.save(name, await res.text(), "application/xml");
    this.deps.onMessage(`Downloaded ${name}`);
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
