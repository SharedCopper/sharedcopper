// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Board Statistics (DIALOG_BOARD_STATISTICS) as a card in the left panel (core-harness/src/pcb_inspect.h).
// The core computes the figures on the live board with the dialog's three options (ComputeBoardStatistics) and
// gives the dialog's rows: components by side, pads, vias, the board's dimensions, areas, minimums and densities,
// and the drill holes. Generate Report File... downloads KiCad's text report, as the dialog saves it. The figures
// follow the board (anyone's edit). Nothing here changes the board.

import type { CoreClient } from "../client";
import type { PcbBoardStats } from "../protocol";
import { button } from "../schematic/find-panel";
import { group, panelFrame } from "../schematic/update-panel";
import { Switch } from "./controls";
import type { CollabSession } from "./session";
import { reveal } from "../phone-panes";

const OPTIONS_KEY = "sharedcopper.boardstats.options";

type DrillColumn = keyof PcbBoardStats["drills"][number];

/** The drill grid's columns, with KiCad's headings. */
const DRILL_COLUMNS: [DrillColumn, string, boolean][] = [
  ["count", "Count", true],
  ["shape", "Shape", false],
  ["xSize", "X Size", true],
  ["ySize", "Y Size", true],
  ["plated", "Plated", false],
  ["source", "Via/Pad", false],
  ["startLayer", "Start Layer", false],
  ["stopLayer", "Stop Layer", false],
];

export class BoardStatsPanel {
  options = { excludeNoPads: false, subtractHoles: false, subtractHolesCopper: false };
  /** The last figures (tests read them). */
  stats: PcbBoardStats | null = null;
  drillSort: { column: DrillColumn; ascending: boolean } | null = null;
  private readonly status: HTMLDivElement;
  private readonly body: HTMLDivElement;
  private readonly save: HTMLButtonElement;
  private listedAt = -1;

  constructor(
    private readonly core: CoreClient,
    private readonly session: CollabSession,
    private readonly host: HTMLElement,
  ) {
    try {
      this.options = { ...this.options, ...(JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? "{}") as Partial<typeof this.options>) };
    } catch {
      // (the defaults)
    }
    const head = panelFrame(host, "board-stats", "Board Statistics", () => this.hide(), "boardStatistics");
    const opts = document.createElement("div");
    opts.className = "find-options";
    opts.setAttribute("role", "group");
    opts.setAttribute("aria-label", "Statistics options");
    const option = (key: keyof typeof this.options, label: string) => {
      const s = new Switch(label, this.options[key], (on) => {
        this.options = { ...this.options, [key]: on };
        try {
          localStorage.setItem(OPTIONS_KEY, JSON.stringify(this.options));
        } catch {
          // (the options stay for this page only)
        }
        void this.refresh();
      });
      s.el.dataset.option = key;
      return s.el;
    };
    opts.append(
      option("excludeNoPads", "Exclude footprints with no pads"),
      option("subtractHoles", "Subtract holes from board area"),
      option("subtractHolesCopper", "Subtract holes from copper areas"),
    );
    this.status = document.createElement("div");
    this.status.className = "dlg-note";
    this.status.setAttribute("role", "status");
    this.body = document.createElement("div");
    this.body.className = "board-stats-body";
    const actions = document.createElement("div");
    actions.className = "dlg-actions";
    this.save = button("Generate Report File…", () => this.saveReport());
    this.save.disabled = true;
    actions.append(this.save);
    host.append(head, opts, this.status, this.body, actions);
    host.hidden = true;

    session.onChange(() => {
      if (this.shown && this.listedAt !== session.serverSeq) void this.refresh();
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
    reveal(this.host);
    await this.refresh();
  }

  /** The figures again from the core. */
  async refresh() {
    const seq = this.session.serverSeq;
    if (!this.stats) this.status.textContent = "Computing statistics…";
    const r = await this.core.request("sharedcopper.pcbinspect.v1.Statistics", this.options);
    if (!r.ok) {
      this.status.textContent = r.error ?? "Could not compute board statistics.";
      return r;
    }
    this.stats = r;
    this.save.disabled = false;
    this.listedAt = seq;
    this.status.textContent = "";
    this.render();
    return r;
  }

  /** Generate Report File...: KiCad's text report, downloaded. */
  saveReport() {
    if (!this.stats) return; // (the button is disabled until the figures come)
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([this.stats.report], { type: "text/plain" }));
    a.download = this.stats.fileName || "board_report.txt";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  private sortDrills(column: DrillColumn) {
    this.drillSort = { column, ascending: this.drillSort?.column === column ? !this.drillSort.ascending : true };
    this.render();
    // (the table is drawn again: keep the keyboard on the heading)
    this.body.querySelector<HTMLElement>(`.stats-drills .net-sort[data-column="${column}"]`)?.focus();
  }

  /** The drill rows, sorted as the grid's column click sorts them. */
  drills() {
    const rows = [...(this.stats?.drills ?? [])];
    if (!this.drillSort) return rows;
    const { column, ascending } = this.drillSort;
    const numeric = DRILL_COLUMNS.find(([c]) => c === column)?.[2];
    rows.sort((a, b) => {
      const x = a[column];
      const y = b[column];
      const c = numeric ? parseFloat(String(x)) - parseFloat(String(y)) : String(x).localeCompare(String(y));
      return ascending ? c : -c;
    });
    return rows;
  }

  render() {
    const s = this.stats;
    if (!s) return;
    const table = (label: string, heads: string[], rows: (string | number)[][], totals: boolean[] = []) => {
      const t = document.createElement("table");
      t.className = "stats-table";
      t.setAttribute("aria-label", label);
      if (heads.length) {
        const tr = document.createElement("tr");
        // (an empty corner is a plain cell, not a heading)
        for (const h of heads) tr.append(h ? Object.assign(document.createElement("th"), { scope: "col", textContent: h }) : document.createElement("td"));
        t.createTHead().append(tr);
      }
      const tb = t.createTBody();
      rows.forEach((cells, i) => {
        const tr = document.createElement("tr");
        if (totals[i]) tr.className = "stats-total";
        cells.forEach((c, j) => {
          const cell = document.createElement(j === 0 ? "th" : "td");
          if (j === 0) (cell as HTMLTableCellElement).scope = "row";
          else cell.className = "net-num";
          cell.textContent = String(c);
          tr.append(cell);
        });
        tb.append(tr);
      });
      return t;
    };

    const general = document.createElement("div");
    general.className = "stats-general";
    general.append(
      group(
        "Components",
        table(
          "Components",
          ["", "Front Side", "Back Side", "Total"],
          s.components.map((c) => [c.title, c.front, c.back, c.total]),
          s.components.map((_, i) => i === s.components.length - 1),
        ),
      ),
      group("Pads", table("Pads", [], s.pads.map((p) => [p.title, p.count]), s.pads.map((p) => !!p.total))),
      group("Vias", table("Vias", [], s.vias.map((v) => [v.title, v.count]), s.vias.map((v) => !!v.total))),
      group("Board", table("Board", [], s.board.map((b) => [b.title, b.value]))),
    );

    const drills = document.createElement("table");
    drills.className = "stats-table stats-drills";
    drills.setAttribute("aria-label", "Drill holes");
    const hr = document.createElement("tr");
    for (const [column, label] of DRILL_COLUMNS) {
      const th = Object.assign(document.createElement("th"), { scope: "col" });
      if (this.drillSort?.column === column) th.setAttribute("aria-sort", this.drillSort.ascending ? "ascending" : "descending");
      const b = Object.assign(document.createElement("button"), { type: "button", className: "net-sort", textContent: label });
      b.dataset.column = column;
      b.addEventListener("click", () => this.sortDrills(column));
      th.append(b);
      hr.append(th);
    }
    drills.createTHead().append(hr);
    const tb = drills.createTBody();
    for (const d of this.drills()) {
      const tr = document.createElement("tr");
      for (const [column, , numeric] of DRILL_COLUMNS) {
        const td = document.createElement("td");
        if (numeric) td.className = "net-num";
        td.textContent = String(d[column]);
        tr.append(td);
      }
      tb.append(tr);
    }
    if (!s.drills.length) {
      const tr = document.createElement("tr");
      tr.append(Object.assign(document.createElement("td"), { colSpan: DRILL_COLUMNS.length, className: "dlg-note", textContent: "No drill holes." }));
      tb.append(tr);
    }
    const scroll = document.createElement("div");
    scroll.className = "net-table-scroll";
    scroll.append(drills);

    this.body.replaceChildren(general, group("Drill Holes", scroll));
  }
}
