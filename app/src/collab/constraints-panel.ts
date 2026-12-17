// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Geometric Constraints panel (PANEL_CONSTRAINTS) as a card in the left panel: every constraint of the board
// with its items, its type and value, and what the solver says of it (the core's rows: core-harness/src/
// pcb_constraints.h). An item selects itself on the board, the rest of a row all the constraint's items; a double
// click or Edit Value… asks for its value, Delete takes it off the board (one change, for everyone). The row of the
// constraint whose badge is selected on the board is marked.

import type { ConstraintResult, ConstraintRow } from "../protocol";
import { panelFrame } from "../schematic/update-panel";
import type { ConstraintTool } from "./constraints";
import type { CollabSession } from "./session";

export interface ConstraintsPanelHost {
  /** Bring what a row selected into view. */
  centre(box: [number, number, number, number]): Promise<void>;
  /** Watching only: nothing changes. */
  readOnly(): boolean;
}

/** The solver's word for each state, as the panel's State column has it. */
const STATES: Record<ConstraintRow["state"], string> = {
  ok: "OK",
  redundant: "Redundant",
  over: "Over-constrained",
  missing: "Error (missing item)",
};

const EDIT_ICON = `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M3 13l.6-2.8L11 2.8l2.2 2.2-7.4 7.4z"/></svg>`;
const DELETE_ICON = `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/></svg>`;

export class ConstraintsPanel {
  /** The rows of the last list (tests read them). */
  rows: ConstraintRow[] = [];
  private current = "";
  private listedAt = -1;
  private readonly status: HTMLDivElement;
  private readonly table: HTMLTableElement;

  constructor(
    private readonly tool: ConstraintTool,
    session: CollabSession,
    private readonly host: HTMLElement,
    private readonly ui: ConstraintsPanelHost,
  ) {
    const head = panelFrame(host, "constraints-list", "Geometric Constraints", () => this.hide(), "constraints");
    this.status = document.createElement("div");
    this.status.className = "dlg-note";
    this.status.setAttribute("role", "status");
    const scroll = document.createElement("div");
    scroll.className = "net-table-scroll";
    this.table = document.createElement("table");
    this.table.className = "net-table constraint-table";
    this.table.setAttribute("aria-label", "Geometric constraints");
    scroll.append(this.table);
    host.append(head, this.status, scroll);
    host.hidden = true;

    // The rows follow the board (anyone's edit), and the badge selected on it
    session.onChange(() => {
      if (this.listedAt === session.serverSeq) return;
      this.listedAt = session.serverSeq;
      void (this.shown ? this.refresh() : this.tool.refresh());
    });
    tool.onChange(() => {
      const id = tool.selected?.id;
      if (!id || id === this.current) return;
      this.current = id;
      if (this.shown) {
        this.render();
        this.table.querySelector('.net-row[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
      }
    });
  }

  get shown() {
    return !this.host.hidden;
  }

  hide() {
    this.host.hidden = true;
  }

  async show() {
    this.host.hidden = false;
    this.host.scrollIntoView({ block: "nearest" });
    await this.refresh();
  }

  async refresh() {
    const r = await this.tool.list();
    if (!r.ok) {
      this.status.textContent = r.error ?? "Could not load the constraints.";
      return;
    }
    this.rows = r.rows ?? [];
    this.render();
  }

  /** A row (or one of its items: @a member) clicked: selected on the board, and in view. */
  async select(row: ConstraintRow, member = -1) {
    this.current = row.id;
    const r = await this.tool.highlight(row.id, member);
    this.render();
    if (r.box) await this.ui.centre(r.box);
    return r;
  }

  async remove(row: ConstraintRow): Promise<ConstraintResult> {
    const at = this.rows.findIndex((r) => r.id === row.id);
    const r = await this.tool.remove(row.id);
    await this.refresh();
    // (the redraw took the focused button: the row now in its place gets the focus)
    this.table.querySelectorAll<HTMLElement>(".net-row")[Math.min(at, this.rows.length - 1)]?.focus();
    return r;
  }

  private async edit(row: ConstraintRow) {
    if (await this.tool.editValue(row)) await this.refresh();
    this.rowOf(row.id)?.focus();
  }

  private rowOf(id: string) {
    return this.table.querySelector<HTMLElement>(`.net-row[data-constraint="${CSS.escape(id)}"]`);
  }

  private render() {
    const n = this.rows.length;
    const bad = this.rows.filter((r) => r.state !== "ok").length;
    this.status.textContent = `${n} ${n === 1 ? "constraint" : "constraints"}${bad ? ` · ${bad} with ${bad === 1 ? "a problem" : "problems"}` : ""}`;
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    for (const label of ["Item 1", "Item 2", "Constraint", "State"]) hr.append(Object.assign(document.createElement("th"), { scope: "col", textContent: label }));
    const actions = Object.assign(document.createElement("th"), { scope: "col" });
    actions.setAttribute("aria-label", "Actions");
    hr.append(actions);
    thead.append(hr);
    const tbody = document.createElement("tbody");
    tbody.append(...this.rows.map((r) => this.row(r)));
    if (!n) {
      const td = Object.assign(document.createElement("td"), { colSpan: 5, className: "dlg-note", textContent: "No geometric constraints on the board." });
      const tr = document.createElement("tr");
      tr.append(td);
      tbody.append(tr);
    }
    this.table.replaceChildren(thead, tbody);
  }

  private row(r: ConstraintRow) {
    const tr = document.createElement("tr");
    tr.className = "net-row";
    tr.dataset.constraint = r.id;
    tr.dataset.state = r.state;
    tr.tabIndex = 0;
    tr.setAttribute("aria-label", `Select the items of ${r.label}: ${r.items.join(", ")}`);
    if (r.id === this.current) tr.setAttribute("aria-current", "true");
    const cell = (text: string, member?: number) => {
      const td = Object.assign(document.createElement("td"), { textContent: text });
      if (member !== undefined) td.dataset.member = String(member);
      tr.append(td);
    };
    // (its items past the second are only counted, as in pcbnew's list)
    cell(r.items[0] ?? "", r.items[0] === undefined ? undefined : 0);
    cell((r.items[1] ?? "") + (r.items.length > 2 ? ` (+${r.items.length - 2})` : ""), r.items[1] === undefined ? undefined : 1);
    cell(r.label);
    cell(STATES[r.state]);

    const act = document.createElement("td");
    act.className = "net-actions";
    const action = (label: string, icon: string, run: () => void) => {
      const b = Object.assign(document.createElement("button"), { type: "button", className: "icon-btn net-more", innerHTML: icon, disabled: this.ui.readOnly() });
      b.setAttribute("aria-label", label);
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        run();
      });
      act.append(b);
    };
    if (r.value !== undefined) action(`Edit the value of ${r.label}`, EDIT_ICON, () => void this.edit(r));
    action(`Delete ${r.label}`, DELETE_ICON, () => void this.remove(r));
    tr.append(act);

    tr.addEventListener("click", (e) => {
      // (a double click's second press does nothing more)
      if (e.detail > 1) return;
      const member = (e.target as HTMLElement).closest<HTMLElement>("td[data-member]")?.dataset.member;
      void this.select(r, member === undefined ? -1 : Number(member)).then(() => this.rowOf(r.id)?.focus());
    });
    tr.addEventListener("dblclick", (e) => {
      if (!(e.target as HTMLElement).closest("button")) void this.edit(r);
    });
    tr.addEventListener("keydown", (e) => {
      if (e.target !== tr) return;
      if (e.key === "Enter" || e.key === " ") void this.select(r).then(() => this.rowOf(r.id)?.focus());
      else if ((e.key === "Delete" || e.key === "Backspace") && !this.ui.readOnly()) void this.remove(r);
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    return tr;
  }
}
