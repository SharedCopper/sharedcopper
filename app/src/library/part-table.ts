// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A table of what a library's part is made of, as KiCad's pin table and pad table have it: rows to edit, sort, add,
// delete, import, and export. The rows, their values, and the CSV are KiCad's, in the core; this draws the grid. Nothing
// changes in the part until OK, which is one edit; what other people changed meanwhile stays. pin-table.ts and
// pad-table.ts say what is in theirs.

import { Switch } from "../collab/controls";
import { DialogShell } from "../collab/dialog-shell";
import { PopupMenu } from "../collab/menu";
import type { ToolSession } from "../collab/session";
import type { HelpTopic } from "../help";
import { h } from "../pages/ui";
import type { EditResult, TableColumn } from "../protocol";

/** What the core answers to every step. */
export interface TableState {
  ok: boolean;
  error?: string;
  message?: string;
  rows: TableRow[];
  /** All there are, their numbers in short, and the numbers used twice. */
  count: number;
  numbers: string;
  duplicates: string;
  columns?: TableColumn[];
  added?: string;
  csv?: string;
  ops?: EditResult["ops"];
}

export interface TableRow {
  /** What shares the row (KIIDs). */
  ids: string[];
  cells: string[];
  /** The columns that can't be set in this one. */
  fixed?: number[];
}

/** A step of the table; `View` is what the kind of table can show of it, besides its sorting. */
export type TableStep<View> =
  | ({ op: "open" | "view"; column?: number; ascending?: boolean } & View)
  | { op: "set"; cells: { ids: string[]; column: number; value: string }[] }
  | { op: "add" | "apply" | "close" }
  | { op: "remove"; ids: string[] }
  | { op: "import"; text: string; replace: boolean }
  | { op: "export"; shown: boolean };

export interface TableSpec<View> {
  /** The dialog's. */
  id: string;
  title: string;
  help: HelpTopic;
  noun: "pin" | "pad";
  /** Its file, without the extension. */
  file: string;
  /** What it says with nothing in it. */
  empty: string;
  /** Where this browser keeps the columns shown, and those it starts with. */
  storage: string;
  defaults: number[];
  /** The column with the number, always shown; and the one that names a row without one. */
  number: number;
  name?: number;
  /** A column that is on or off ("1", "0"). */
  check?: number;
  /** How many share a row: a column that is there while some do. */
  shares?: number;
  /** The column makes sense for this part. */
  offered?(column: number): boolean;
  /** What it opens with. */
  view: View;
  /** Some rows can be left out of it, so an export can be of those shown. */
  partial?: boolean;
  request(step: TableStep<View>): Promise<TableState>;
  /** So many are checked now. */
  onChecked?(count: number): void;
  /** It can be edited; otherwise the table is there to look at, and to export. */
  editable: boolean;
  session: Pick<ToolSession, "edit"> | null;
  status(text: string): void;
}

export class PartTable<View> {
  readonly shell: DialogShell;
  /** The table as the core has it (tests read it). */
  table: TableState | null = null;
  /** What the kind of table puts over its grid, and its own buttons under it. */
  readonly bar = h("div", { className: "part-table-bar" });
  readonly buttons = h("div", { className: "props-actions" });
  readonly menu: PopupMenu;
  private columns: TableColumn[] = [];
  private shownColumns: number[];
  private sort: { column: number; ascending: boolean };
  private readonly checked = new Set<string>();
  private focused: { id: string; col: number } | null = null;
  /** A step on its way: the next waits for it. */
  private busy: Promise<unknown> = Promise.resolve();

  private readonly grid: HTMLTableElement;
  private readonly summary = h("p", { className: "dlg-note", role: "status" });
  private readonly note = h("p", { className: "dlg-note", role: "status" });
  private readonly remove = h("button", { type: "button", onclick: () => void this.removeChecked() });
  private readonly columnList = h("div", { className: "part-table-bar" });
  private readonly plural: string;

  constructor(private readonly d: TableSpec<View>) {
    const { editable } = d;
    this.plural = `${d.noun}s`;
    this.sort = { column: d.number, ascending: true };
    this.shownColumns = readColumns(d.storage) ?? d.defaults;
    this.shell = new DialogShell(d.id, d.title, editable ? "OK" : "Done", () => (editable ? this.apply() : Promise.resolve(true)), d.help);
    if (!editable) this.shell.cancel.remove();
    const { dialog, body } = this.shell;
    dialog.classList.add("part-table-dialog");
    const menuHost = h("div", { className: "tg-menu-host" });
    dialog.append(menuHost);
    this.menu = new PopupMenu(menuHost);

    const columns = h("details", { className: "part-table-more" }, h("summary", { text: "Columns" }), this.columnList);
    this.grid = h("table", { className: "ft-grid", role: "grid", "aria-label": capital(this.plural) });
    this.grid.addEventListener("keydown", (e) => this.gridKey(e));
    this.grid.addEventListener("paste", (e) => this.paste(e));
    const scroll = h("div", { className: "ft-scroll part-table-scroll" }, this.grid);

    body.append(this.bar, columns, scroll, this.summary, this.note);
    if (editable) {
      this.buttons.append(h("button", { type: "button", text: `Add ${capital(d.noun)}`, onclick: () => void this.add() }), this.remove);
      body.append(this.buttons);
    }
    body.append(this.csv());
    dialog.addEventListener("close", () => {
      void this.busy.then(() => d.request({ op: "close" }));
      dialog.remove();
    });
  }


  async open() {
    const r = await this.step({ op: "open", ...this.d.view, ...this.sort });
    if (!r.ok) {
      this.shell.dialog.remove();
      return this.d.status(r.error ?? `Couldn't open the ${this.d.noun} table.`);
    }
    this.renderColumns();
    this.shell.open();
  }

  // ---- Steps

  step(s: TableStep<View>): Promise<TableState> {
    const run = async () => {
      const r = await this.d.request(s);
      this.shell.error.textContent = r.ok ? "" : sentence(r.error ?? "The change couldn't be applied");
      this.note.textContent = r.message?.trim() ?? "";
      if (!r.ok) return r;
      if (r.columns) this.columns = r.columns;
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
    let r!: TableState;
    await this.d.session!.edit(async () => {
      r = await this.d.request({ op: "apply" });
      return { ok: r.ok, error: r.error, ops: r.ops ?? [] } satisfies EditResult;
    });
    if (!r.ok) this.shell.error.textContent = sentence(r.error ?? "The changes couldn't be applied.");
    return r.ok;
  }

  private async add() {
    const r = await this.step({ op: "add" });
    if (!r.added) return;
    this.focused = { id: r.added, col: this.d.number };
    this.focusCell(true);
  }

  private async removeChecked() {
    await this.step({ op: "remove", ids: this.takeChecked() });
    this.grid.querySelector<HTMLElement>("td[data-col]")?.focus();
  }

  /** What is checked, for a step that uses it up. */
  takeChecked(): string[] {
    const ids = [...this.checked];
    this.checked.clear();
    return ids;
  }

  private set(cells: { ids: string[]; column: number; value: string }[]) {
    return this.step({ op: "set", cells });
  }

  // ---- The bar

  private renderColumns() {
    this.columnList.replaceChildren(
      ...this.columns.flatMap((c, i) => {
        if (!this.offered(i)) return [];
        return new Switch(c.label, this.shownColumns.includes(i), (on) => {
          this.shownColumns = on ? [...this.shownColumns, i].sort((a, b) => a - b) : this.shownColumns.filter((x) => x !== i);
          saveColumns(this.d.storage, this.shownColumns);
          this.render();
        }).el;
      }),
    );
  }

  /** The column comes and goes as the user likes. */
  private offered(col: number) {
    return col !== this.d.shares && col !== this.d.number && (this.d.offered?.(col) ?? true);
  }

  // ---- The grid

  private render() {
    const t = this.table!;
    const several = t.rows.some((r) => r.ids.length > 1);
    const { editable, noun } = this.d;
    const cols = this.columns.map((_, i) => i).filter((i) => (i === this.d.shares ? several : i === this.d.number || (this.offered(i) && this.shownColumns.includes(i))));
    const ids = new Set(t.rows.flatMap((r) => r.ids));
    for (const id of this.checked) if (!ids.has(id)) this.checked.delete(id);

    const head = h("tr", { role: "row" });
    if (editable) head.append(h("th", { role: "columnheader", scope: "col" }, this.check(`Select all ${this.plural}`, [...ids])));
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
      ? `${n(t.count, noun)}${ids.size === t.count ? "" : `, ${ids.size.toLocaleString("en-US")} shown`}. Numbers: ${t.numbers || "none"}. ${t.duplicates ? `Duplicates: ${t.duplicates}.` : "No duplicates."}`
      : this.d.empty;
    this.syncButtons();
  }

  private syncButtons() {
    const n = this.checked.size;
    this.remove.disabled = !n;
    this.remove.textContent = n > 1 ? `Delete ${n} ${capital(this.plural)}` : `Delete ${capital(this.d.noun)}`;
    this.d.onChecked?.(n);
  }

  /** The checkbox of @a ids' row (or of all rows). */
  private check(label: string, ids: string[]) {
    const n = ids.filter((id) => this.checked.has(id)).length;
    const state = n === 0 ? "false" : n === ids.length ? "true" : "mixed";
    return h("button", {
      type: "button",
      className: "ft-check part-check",
      role: "checkbox",
      "aria-checked": state,
      "aria-label": label,
      onclick: () => {
        for (const id of ids) if (state === "true") this.checked.delete(id);
        else this.checked.add(id);
        this.render();
        this.grid.querySelector<HTMLElement>(`[aria-label="${CSS.escape(label)}"]`)?.focus();
      },
    });
  }

  private renderRow(r: TableRow, cols: number[]) {
    const tr = h("tr", { role: "row", className: r.ids.length > 1 ? "ft-group" : "" });
    tr.dataset.ids = r.ids.join(" ");
    const { noun, number, name: named, check, shares } = this.d;
    const name = r.cells[number] || (named !== undefined && r.cells[named]) || "without a number";
    if (this.d.editable) tr.append(h("td", {}, this.check(`Select ${noun} ${name}`, r.ids)));
    for (const i of cols) {
      const c = this.columns[i];
      const value = r.cells[i] ?? "";
      const readOnly = !this.d.editable || i === shares || !!r.fixed?.includes(i);
      const td = h("td", { role: "gridcell", tabindex: "-1", "data-col": i, "aria-readonly": readOnly ? "true" : false });
      if (i === check) {
        const state = value === "1" ? "true" : value === "0" ? "false" : "mixed";
        td.append(h("span", { className: "ft-check", role: "checkbox", "aria-checked": state, "aria-label": `${capital(noun)} ${name}: ${c.label}` }));
        if (!readOnly) td.addEventListener("click", () => void this.set([{ ids: r.ids, column: i, value: value === "1" ? "0" : "1" }]));
      } else {
        td.textContent = value;
        if (!readOnly) td.addEventListener("dblclick", () => this.editCell(td, r.ids, i, value, c));
      }
      td.addEventListener("focus", () => {
        this.grid.querySelector("td[tabindex='0']")?.setAttribute("tabindex", "-1");
        td.tabIndex = 0;
        this.focused = { id: r.ids[0], col: i };
      });
      td.addEventListener("click", (e) => {
        // A tap on the focused cell edits it (phones have no double click)
        if (!readOnly && i !== check && e.detail === 1 && document.activeElement === td && td.dataset.armed) return this.editCell(td, r.ids, i, value, c);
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
    return f && this.grid.querySelector(`tr[data-ids~="${CSS.escape(f.id)}"] td[data-col="${f.col}"]`);
  }

  private focusCell(edit = false) {
    const td = this.cell();
    td?.focus();
    td?.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (edit) td?.dispatchEvent(new MouseEvent("dblclick"));
  }

  private editCell(td: HTMLElement, ids: string[], column: number, value: string, c: TableColumn) {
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
          void this.set([{ ids, column, value: c.choices![Number(id)] }]);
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
      if (commit && input.value !== value) await this.set([{ ids, column, value: input.value }]);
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
        const row = rows[at + i];
        const ids = row?.dataset.ids?.split(" ");
        const column = cols[from + j];
        return ids && column !== undefined && row.querySelector(`td[data-col="${column}"]`)?.getAttribute("aria-readonly") !== "true" ? [{ ids, column, value }] : [];
      }),
    );
    void this.set(cells);
  }

  private async sortBy(column: number) {
    this.sort = { column, ascending: column === this.sort.column ? !this.sort.ascending : true };
    await this.step({ op: "view", ...this.sort } as TableStep<View>);
    this.grid.querySelector<HTMLElement>("th[aria-sort] button")?.focus();
  }

  // ---- Import and export (KiCad's CSV: the columns by their names)

  private csv(): HTMLElement {
    const shown = new Switch(`Only the ${this.plural} shown`, false);
    const text = async () => (await this.step({ op: "export", shown: shown.get() })).csv ?? "";
    const save = async () => {
      const url = URL.createObjectURL(new Blob([await text()], { type: "text/csv" }));
      const a = h("a", { href: url, download: `${this.d.file}.csv` });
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
    const box = h("details", { className: "part-table-more" }, h("summary", { text: this.d.editable ? "Import and export" : "Export" }));
    const exports = h(
      "div",
      { className: "part-table-bar", role: "group", "aria-label": "Export" },
      h("button", { type: "button", text: "Download CSV", onclick: () => void save() }),
      h("button", { type: "button", text: "Copy CSV", onclick: () => void copy() }),
      this.d.partial && shown.el,
    );
    if (!this.d.editable) {
      box.append(exports);
      return box;
    }

    const replace = new Switch(`Replace all ${this.plural}`, false);
    const take = async (csv: string) => {
      if (!csv.trim()) return void (this.shell.error.textContent = `There are no ${this.plural} to import.`);
      const before = this.table!.count;
      const r = await this.step({ op: "import", text: csv, replace: replace.get() });
      if (!r.ok) return;
      const n = r.count - (replace.get() ? 0 : before);
      this.note.textContent = `${n} ${this.d.noun}${n === 1 ? "" : "s"} imported.${r.message ? ` ${r.message.trim()}` : ""}`;
    };
    const file = h("input", { type: "file", accept: ".csv,.tsv,.txt,text/csv", hidden: true, "aria-label": `${capital(this.d.noun)} file` });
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
        this.shell.error.textContent = "The browser blocked the clipboard. Use Import File… instead.";
        return;
      }
      await take(csv);
    };
    box.append(
      h(
        "div",
        { className: "part-table-bar", role: "group", "aria-label": "Import" },
        replace.el,
        h("button", { type: "button", text: "Import File…", onclick: () => file.click() }),
        h("button", { type: "button", text: "Import from Clipboard", onclick: () => void pasted() }),
        file,
      ),
    );
    box.append(exports);
    return box;
  }
}

const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

function readColumns(key: string): number[] | null {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (Array.isArray(v) && v.every((x) => Number.isInteger(x))) return v as number[];
  } catch {
    // (no storage, or not ours)
  }
  return null;
}

function saveColumns(key: string, columns: number[]) {
  try {
    localStorage.setItem(key, JSON.stringify(columns));
  } catch {
    // (no storage: this page only)
  }
}
