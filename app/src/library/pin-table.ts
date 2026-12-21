// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's pin table (DIALOG_LIB_EDIT_PIN_TABLE): the pins of the symbol shown as rows to edit, group, sort, add, delete,
// import, and export. The rows, their values, and the CSV are KiCad's, in the core (core-harness/src/sym_pin_table.h); this
// draws the grid. Nothing changes in the symbol until OK, which is one edit; what other people changed meanwhile stays.

import type { CoreClient } from "../client";
import { Segmented, Switch } from "../collab/controls";
import { DialogShell } from "../collab/dialog-shell";
import { PopupMenu } from "../collab/menu";
import { MenuPick } from "../collab/menu-pick";
import type { CollabSession } from "../collab/session";
import { h } from "../pages/ui";
import type { EditResult, LibSymbolRow, SymPinColumn, SymPinTable, SymPinTableStep } from "../protocol";

const COLUMNS_KEY = "sharedcopper.pinTable.columns";
/** Shown until the user picks others: number, name, electrical type, graphic style, orientation, position, and unit. */
const DEFAULT_COLUMNS = [1, 2, 3, 4, 5, 9, 10, 12];
const COUNT = 0;
const NUMBER = 1;
const NAME = 2;
const VISIBLE = 11;
const UNIT = 12;
const BODY_STYLE = 13;
/** Up to this many choices are chips. */
const CHIPS = 5;

export interface PinTableDeps {
  client: CoreClient;
  session: CollabSession | null;
  row: LibSymbolRow;
  /** The pins can be edited; otherwise the table is there to look at, and to export. */
  editable: boolean;
  /** What is selected on the canvas (KIIDs). */
  selection: string[];
  status(text: string): void;
}

export class PinTableDialog {
  readonly shell: DialogShell;
  /** The table as the core has it (tests read it). */
  table: SymPinTable | null = null;
  private columns: SymPinColumn[] = [];
  private shownColumns: number[];
  private sort = { column: NUMBER, ascending: true };
  private readonly checked = new Set<string>();
  private focused: { pin: string; col: number } | null = null;
  /** A step on its way: the next waits for it. */
  private busy: Promise<unknown> = Promise.resolve();

  private readonly menu: PopupMenu;
  private readonly grid = h("table", { className: "ft-grid", role: "grid", "aria-label": "Pins" });
  private readonly summary = h("p", { className: "dlg-note", role: "status" });
  private readonly note = h("p", { className: "dlg-note", role: "status" });
  private readonly group: Switch;
  private readonly remove = h("button", { type: "button", text: "Delete Pins", onclick: () => void this.removeChecked() });
  private readonly together = h("button", { type: "button", text: "Group Selected Pins", onclick: () => void this.groupChecked() });

  constructor(private readonly d: PinTableDeps) {
    this.shownColumns = readColumns();
    const { editable, row } = d;
    this.shell = new DialogShell("pin-table", `Pin Table: ${row.name}`, editable ? "OK" : "Done", () => (editable ? this.apply() : Promise.resolve(true)), "symbol-pins");
    if (!editable) this.shell.cancel.remove();
    const { dialog, body } = this.shell;
    dialog.classList.add("pin-table-dialog");
    const menuHost = h("div", { className: "tg-menu-host" });
    dialog.append(menuHost);
    this.menu = new PopupMenu(menuHost);

    this.group = new Switch("Group by name", true, (group) => void this.step({ op: "view", group }));
    const filters = h("div", { className: "pin-table-bar" }, this.group.el);
    if (row.units > 1) filters.append(this.filter("Unit", "All units", row.unitNames, (unit) => void this.step({ op: "view", unit })));
    if (row.bodyStyles > 1) filters.append(this.filter("Body style", "All body styles", row.bodyStyleNames, (bodyStyle) => void this.step({ op: "view", bodyStyle })));
    if (d.selection.length) filters.append(new Switch("Only pins selected on the canvas", false, (on) => void this.step({ op: "view", only: on ? d.selection : [] })).el);

    const columns = h("details", { className: "pin-table-more" }, h("summary", { text: "Columns" }));
    this.columnList = h("div", { className: "pin-table-bar" });
    columns.append(this.columnList);

    this.grid.addEventListener("keydown", (e) => this.gridKey(e));
    this.grid.addEventListener("paste", (e) => this.paste(e));
    const scroll = h("div", { className: "ft-scroll pin-table-scroll" }, this.grid);

    body.append(filters, columns, scroll, this.summary, this.note);
    if (editable) {
      const add = h("button", { type: "button", text: "Add Pin", onclick: () => void this.add() });
      body.append(h("div", { className: "props-actions" }, add, this.remove, this.together));
    }
    body.append(this.csv());
    dialog.addEventListener("close", () => {
      void this.busy.then(() => d.client.request("sharedcopper.symtool.v1.PinTable", { op: "close" }));
      dialog.remove();
    });
  }
  private readonly columnList: HTMLElement;

  async open() {
    const r = await this.step({ op: "open", kiid: this.d.row.kiid, group: true, ...this.sort });
    if (!r.ok) {
      this.shell.dialog.remove();
      return this.d.status(r.error ?? "The pin table didn't open.");
    }
    this.renderColumns();
    this.shell.open();
  }

  // ---- Steps

  private step(s: SymPinTableStep): Promise<SymPinTable> {
    const run = async () => {
      const r = await this.d.client.request("sharedcopper.symtool.v1.PinTable", s);
      this.shell.error.textContent = r.ok ? "" : sentence(r.error ?? "That didn't work");
      this.note.textContent = r.message?.trim() ?? "";
      if (!r.ok) return r;
      if (r.columns) this.columns = r.columns;
      if (r.group !== undefined) this.group.set(r.group);
      this.table = r;
      this.render();
      return r;
    };
    const done = this.busy.then(run);
    this.busy = done.catch(() => {});
    return done;
  }

  /** The dialog's OK: what was changed, as one edit. */
  private async apply(): Promise<boolean> {
    await this.busy;
    let r!: SymPinTable;
    await this.d.session!.edit(async () => {
      r = await this.d.client.request("sharedcopper.symtool.v1.PinTable", { op: "apply" });
      return { ok: r.ok, error: r.error, ops: r.ops ?? [] } satisfies EditResult;
    });
    if (!r.ok) this.shell.error.textContent = sentence(r.error ?? "The changes couldn't be applied.");
    return r.ok;
  }

  private async add() {
    const r = await this.step({ op: "add" });
    if (!r.added) return;
    this.focused = { pin: r.added, col: NUMBER };
    this.focusCell(true);
  }

  private async removeChecked() {
    const pins = [...this.checked];
    this.checked.clear();
    await this.step({ op: "remove", pins });
    this.grid.querySelector<HTMLElement>("td[data-col]")?.focus();
  }

  private async groupChecked() {
    const pins = [...this.checked];
    this.checked.clear();
    this.group.set(false);
    await this.step({ op: "view", group: false, together: pins });
  }

  private set(cells: { pins: string[]; column: number; value: string }[]) {
    return this.step({ op: "set", cells });
  }

  // ---- The bar

  private filter(label: string, all: string, names: string[], pick: (n: number) => void): HTMLElement {
    const every = [all, ...names];
    if (every.length > CHIPS) return new MenuPick(this.menu, label, every, 0, pick).el;
    const chips = new Segmented<string>(label, every.map((n, i): [string, string] => [String(i), n]), "0", (v) => pick(Number(v)));
    chips.el.classList.add("compact");
    return chips.el;
  }

  private renderColumns() {
    this.columnList.replaceChildren(
      ...this.columns.flatMap((c, i) => {
        if (!this.offered(i)) return [];
        return new Switch(c.label, this.shownColumns.includes(i), (on) => {
          this.shownColumns = on ? [...this.shownColumns, i].sort((a, b) => a - b) : this.shownColumns.filter((x) => x !== i);
          saveColumns(this.shownColumns);
          this.render();
        }).el;
      }),
    );
  }

  /** The column makes sense for this symbol (the count comes and goes with the grouping). */
  private offered(col: number) {
    return !(col === COUNT || col === NUMBER || (col === UNIT && this.d.row.units < 2) || (col === BODY_STYLE && this.d.row.bodyStyles < 2));
  }

  // ---- The grid

  private render() {
    const t = this.table!;
    const several = t.rows.some((r) => r.pins.length > 1);
    const cols = this.columns.map((_, i) => i).filter((i) => (i === COUNT ? several : i === NUMBER || (this.offered(i) && this.shownColumns.includes(i))));
    const { editable } = this.d;
    const pins = new Set(t.rows.flatMap((r) => r.pins));
    for (const p of this.checked) if (!pins.has(p)) this.checked.delete(p);

    const head = h("tr", { role: "row" });
    if (editable) head.append(h("th", { role: "columnheader", scope: "col" }, this.check("Select all pins", [...pins])));
    for (const i of cols) {
      const sorted = i === this.sort.column;
      const label = h("button", { type: "button", className: "ft-sort", text: this.columns[i].label, onclick: () => void this.sortBy(i) });
      head.append(h("th", { role: "columnheader", scope: "col", "aria-sort": sorted ? (this.sort.ascending ? "ascending" : "descending") : false }, label));
    }
    const body = h("tbody");
    for (const r of t.rows) body.append(this.renderRow(r, cols));
    const hadFocus = this.grid.contains(document.activeElement);
    this.grid.replaceChildren(h("thead", {}, head), body);
    if (hadFocus) this.focusCell();
    // (One stop for the Tab key)
    if (!this.grid.querySelector("td[tabindex='0']")) this.grid.querySelector("td[data-col]")?.setAttribute("tabindex", "0");

    const n = (x: number, what: string) => `${x.toLocaleString("en-US")} ${what}${x === 1 ? "" : "s"}`;
    this.summary.textContent = t.count
      ? `${n(t.count, "pin")}${pins.size === t.count ? "" : `, ${pins.size.toLocaleString("en-US")} shown`}. Numbers: ${t.numbers || "none"}. ${t.duplicates ? `Duplicates: ${t.duplicates}.` : "No duplicates."}`
      : "This symbol has no pins yet.";
    this.syncButtons();
  }

  private syncButtons() {
    const n = this.checked.size;
    this.remove.disabled = !n;
    this.remove.textContent = n > 1 ? `Delete ${n} Pins` : "Delete Pin";
    this.together.disabled = n < 2;
  }

  /** The checkbox of @a pins' row (or of all rows). */
  private check(label: string, pins: string[]) {
    const n = pins.filter((p) => this.checked.has(p)).length;
    const state = n === 0 ? "false" : n === pins.length ? "true" : "mixed";
    return h("button", {
      type: "button",
      className: "ft-check pin-check",
      role: "checkbox",
      "aria-checked": state,
      "aria-label": label,
      onclick: () => {
        for (const p of pins) if (state === "true") this.checked.delete(p);
        else this.checked.add(p);
        this.render();
        this.grid.querySelector<HTMLElement>(`[aria-label="${CSS.escape(label)}"]`)?.focus();
      },
    });
  }

  private renderRow(r: SymPinTable["rows"][number], cols: number[]) {
    const tr = h("tr", { role: "row", className: r.pins.length > 1 ? "ft-group" : "" });
    tr.dataset.pins = r.pins.join(" ");
    const name = r.cells[NUMBER] || r.cells[NAME] || "without a number";
    if (this.d.editable) tr.append(h("td", {}, this.check(`Select pin ${name}`, r.pins)));
    for (const i of cols) {
      const c = this.columns[i];
      const value = r.cells[i] ?? "";
      const readOnly = !this.d.editable || i === COUNT;
      const td = h("td", { role: "gridcell", tabindex: "-1", "data-col": i, "aria-readonly": readOnly ? "true" : false });
      if (i === VISIBLE) {
        const state = value === "1" ? "true" : value === "0" ? "false" : "mixed";
        td.append(h("span", { className: "ft-check", role: "checkbox", "aria-checked": state, "aria-label": `Pin ${name} visible` }));
        if (!readOnly) td.addEventListener("click", () => void this.set([{ pins: r.pins, column: i, value: value === "1" ? "0" : "1" }]));
      } else {
        td.textContent = value;
        if (!readOnly) td.addEventListener("dblclick", () => this.editCell(td, r.pins, i, value, c));
      }
      td.addEventListener("focus", () => {
        this.grid.querySelector("td[tabindex='0']")?.setAttribute("tabindex", "-1");
        td.tabIndex = 0;
        this.focused = { pin: r.pins[0], col: i };
      });
      td.addEventListener("click", (e) => {
        // A tap on the focused cell edits it (phones have no double click)
        if (!readOnly && i !== VISIBLE && e.detail === 1 && document.activeElement === td && td.dataset.armed) return this.editCell(td, r.pins, i, value, c);
        td.dataset.armed = "1";
        td.focus();
      });
      td.addEventListener("blur", () => delete td.dataset.armed);
      tr.append(td);
    }
    return tr;
  }

  private cell(): HTMLElement | null {
    const f = this.focused;
    return f && this.grid.querySelector(`tr[data-pins~="${CSS.escape(f.pin)}"] td[data-col="${f.col}"]`);
  }

  private focusCell(edit = false) {
    const td = this.cell();
    td?.focus();
    td?.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (edit) td?.dispatchEvent(new MouseEvent("dblclick"));
  }

  private editCell(td: HTMLElement, pins: string[], column: number, value: string, c: SymPinColumn) {
    if (td.querySelector("input")) return;
    if (c.kind === "choice") {
      const box = td.getBoundingClientRect();
      this.menu.open({
        at: { x: box.left, y: box.bottom },
        label: c.label,
        items: c.choices!.map((x, i) => ({ id: String(i), label: x })),
        returnFocus: td,
        onChoose: (id) => {
          td.focus();
          void this.set([{ pins, column, value: c.choices![Number(id)] }]);
        },
      });
      return;
    }
    const input = h("input", { type: "text", className: "ft-editor", value, autocomplete: "off", spellcheck: "false", "aria-label": c.label });
    let done = false;
    const finish = async (commit: boolean, then = 0) => {
      if (done) return;
      done = true;
      td.focus();
      if (commit && input.value !== value) await this.set([{ pins, column, value: input.value }]);
      else this.render();
      if (then) this.move(0, then);
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") void finish(true);
      else if (e.key === "Escape") void finish(false);
      else if (e.key === "Tab") void finish(true, e.shiftKey ? -1 : 1);
      else return;
      e.preventDefault();
    });
    input.addEventListener("blur", () => void finish(true));
    td.replaceChildren(input);
    input.focus();
    input.select();
  }

  /** The cell @a rows down and @a cells to the right of the one with the focus. */
  private move(rows: number, cells: number): boolean {
    const td = this.cell();
    const tr = td?.parentElement;
    if (!td || !tr) return false;
    const to = [...tr.parentElement!.children][[...tr.parentElement!.children].indexOf(tr) + rows]?.children[[...tr.children].indexOf(td) + cells];
    if (!(to instanceof HTMLElement) || !to.dataset.col) return false;
    to.focus();
    return true;
  }

  private gridKey(e: KeyboardEvent) {
    const td = (e.target as HTMLElement).closest<HTMLElement>("td[data-col]");
    if (!td || e.target instanceof HTMLInputElement) return;
    const by: Record<string, [number, number]> = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] };
    if (e.key in by) this.move(...by[e.key]);
    else if (e.key === "Enter" || e.key === "F2" || e.key === " ") {
      if (td.getAttribute("aria-readonly") !== "true") td.dispatchEvent(new MouseEvent(td.querySelector(".ft-check") ? "click" : "dblclick"));
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  /** Cells copied from a spreadsheet, onto the cells from the one with the focus. */
  private paste(e: ClipboardEvent) {
    const text = e.clipboardData?.getData("text/plain");
    const td = this.cell();
    if (e.target instanceof HTMLInputElement || !this.d.editable || !text || !td) return;
    e.preventDefault();
    const rows = [...this.grid.querySelectorAll<HTMLTableRowElement>("tbody tr")];
    const at = rows.indexOf(td.parentElement as HTMLTableRowElement);
    const cols = [...td.parentElement!.querySelectorAll<HTMLElement>("td[data-col]")].map((x) => Number(x.dataset.col));
    const from = cols.indexOf(Number(td.dataset.col));
    const cells = text.replace(/\r?\n$/, "").split(/\r?\n/).flatMap((line, i) =>
      line.split("\t").flatMap((value, j) => {
        const pins = rows[at + i]?.dataset.pins?.split(" ");
        const column = cols[from + j];
        return pins && column !== undefined && column !== COUNT ? [{ pins, column, value }] : [];
      }),
    );
    void this.set(cells);
  }

  private async sortBy(column: number) {
    this.sort = { column, ascending: column === this.sort.column ? !this.sort.ascending : true };
    await this.step({ op: "view", ...this.sort });
    this.grid.querySelector<HTMLElement>("th[aria-sort] button")?.focus();
  }

  // ---- Import and export (KiCad's CSV: the columns by their names)

  private csv(): HTMLElement {
    const shown = new Switch("Only the pins shown", false);
    const text = async () => (await this.step({ op: "export", shown: shown.get() })).csv ?? "";
    const save = async () => {
      const url = URL.createObjectURL(new Blob([await text()], { type: "text/csv" }));
      const a = h("a", { href: url, download: `${this.d.row.name}-pins.csv` });
      this.shell.dialog.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    };
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(await text());
        this.note.textContent = "Copied.";
      } catch {
        this.shell.error.textContent = "The browser blocked the clipboard. Download the file instead.";
      }
    };
    const box = h("details", { className: "pin-table-more" }, h("summary", { text: this.d.editable ? "Import and export" : "Export" }));
    const exports = h(
      "div",
      { className: "pin-table-bar", role: "group", "aria-label": "Export" },
      h("button", { type: "button", text: "Download CSV", onclick: () => void save() }),
      h("button", { type: "button", text: "Copy CSV", onclick: () => void copy() }),
      shown.el,
    );
    if (!this.d.editable) {
      box.append(exports);
      return box;
    }

    const replace = new Switch("Replace all pins", false);
    const take = async (csv: string) => {
      if (!csv.trim()) return void (this.shell.error.textContent = "There are no pins to import.");
      const before = this.table!.count;
      const r = await this.step({ op: "import", text: csv, replace: replace.get() });
      if (!r.ok) return;
      const n = r.count - (replace.get() ? 0 : before);
      this.note.textContent = `${n} pin${n === 1 ? "" : "s"} imported.${r.message ? ` ${r.message.trim()}` : ""}`;
    };
    const file = h("input", { type: "file", accept: ".csv,.tsv,.txt,text/csv", hidden: true, "aria-label": "Pin file" });
    file.addEventListener("change", () => {
      const f = file.files?.[0];
      file.value = "";
      if (f) void f.text().then(take);
    });
    const pasted = async () => {
      let csv: string;
      try {
        csv = await navigator.clipboard.readText();
      } catch {
        this.shell.error.textContent = "The browser blocked the clipboard. Choose a file instead.";
        return;
      }
      await take(csv);
    };
    box.append(
      h(
        "div",
        { className: "pin-table-bar", role: "group", "aria-label": "Import" },
        h("button", { type: "button", text: "Import File…", onclick: () => file.click() }),
        h("button", { type: "button", text: "Import from Clipboard", onclick: () => void pasted() }),
        replace.el,
        file,
      ),
    );
    box.append(exports);
    return box;
  }
}

const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

function readColumns(): number[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(COLUMNS_KEY) ?? "null");
    if (Array.isArray(v) && v.every((x) => Number.isInteger(x))) return v as number[];
  } catch {
    // (no storage, or not ours)
  }
  return DEFAULT_COLUMNS;
}

function saveColumns(columns: number[]) {
  try {
    localStorage.setItem(COLUMNS_KEY, JSON.stringify(columns));
  } catch {
    // (no storage: this page only)
  }
}
