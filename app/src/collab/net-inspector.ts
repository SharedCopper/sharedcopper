// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Net Inspector (PCB_NET_INSPECTOR_PANEL) as a card in the left panel (core-harness/src/
// pcb_net_inspector.h). The core gives every net the board's items use with the panel's figures (pads, vias, via
// length, routed length, pad-to-die length, total, unrouted); this card applies the panel's options and defaults
// (no grouping, Group by net class as an option; nets with no pads and unconnected-(...) nets hidden unless shown;
// the filter on net name and net class) and sorts by any column. A row highlights its net; its menu selects all
// the net's items, renames it or deletes it. Rename and Delete are edits everyone gets and can undo (KiCad's
// panel changes the board without an undo step); Delete asks inline when the net has pads, as KiCad does.
// pcbnew's Appearance panel Nets tab lives here too: each net's and (grouped) each net class's ratsnest toggle, and
// the menu's Hide Other Nets / Show All Nets (each person's own, the Display panel's hidden nets), and the nets' and
// net classes' colors (Set Net Color..., Clear Net Color: the project's, one change each).

import type { CoreClient } from "../client";
import type { PcbFindShown, PcbNetRow } from "../protocol";
import { button, textEntry } from "../schematic/find-panel";
import { panelFrame } from "../schematic/update-panel";
import { Switch } from "./controls";
import { NetColorDialog } from "./net-color-dialog";
import { PopupMenu } from "./menu";
import type { CollabSession } from "./session";

export interface NetInspectorHost {
  /** Highlight a net on this page (0: none). */
  highlight(code: number): Promise<void>;
  /** All items of a net selected (FindItem's selection): centre the view on them. */
  shown(shown: PcbFindShown): Promise<void>;
  onMessage(text: string): void;
  /** The ratsnest's hidden nets and net classes (the Display panel's: each person's own). */
  ratsnest: {
    isNetHidden(net: string): boolean;
    isClassHidden(netclass: string): boolean;
    setNetHidden(net: string, hidden: boolean): Promise<void>;
    setClassHidden(netclass: string, hidden: boolean): Promise<void>;
    hideOthers(net: string, all: string[]): Promise<void>;
    showAll(): Promise<void>;
  };
  /** The project's net and net class colors (the shared net settings). */
  colors: {
    /** By net name and by net class name (only those with a color). */
    load(): Promise<{ nets: Record<string, string>; classes: Record<string, string> }>;
    /** Set (or with null clear) a net's or net class's color: an error, or null. */
    setNet(net: string, color: string | null): Promise<string | null>;
    setClass(netclass: string, color: string | null): Promise<string | null>;
  };
  /** Watching only: the colors (the project's) can't be changed. */
  readOnly(): boolean;
}

const PALETTE_ICON = `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M8 1.5a6.5 6.5 0 1 0 0 13c1 0 1.5-.6 1.5-1.4 0-1.2-1-1.3-1-2.3 0-.8.6-1.3 1.4-1.3h1.6a3 3 0 0 0 3-3C14.5 3.9 11.6 1.5 8 1.5z"/><circle cx="4.8" cy="7" r=".9" fill="currentColor"/><circle cx="7.2" cy="4.4" r=".9" fill="currentColor"/><circle cx="10.6" cy="4.8" r=".9" fill="currentColor"/></svg>`;
export const EYE = `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/></svg>`;
export const EYE_OFF = `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z"/><path d="M2.5 2.5l11 11"/></svg>`;

type Column = "name" | "netclass" | "totalLength" | "vias" | "viaLength" | "trackLength" | "dieLength" | "pads" | "unrouted";

/** The panel's columns, with KiCad's headings. */
const COLUMNS: [Column, string, "length" | "count" | "text"][] = [
  ["name", "Name", "text"],
  ["netclass", "Net Class", "text"],
  ["totalLength", "Total Length", "length"],
  ["vias", "Via Count", "count"],
  ["viaLength", "Via Length", "length"],
  ["trackLength", "Track Length", "length"],
  ["dieLength", "Die Length", "length"],
  ["pads", "Pad Count", "count"],
  ["unrouted", "Unrouted Length", "length"],
];

const OPTIONS_KEY = "sharedcopper.netinspector.options";

const MENU_ICON = `<svg class="ic" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="8" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="12.5" cy="8" r="1.3"/></svg>`;

const mm = (nm: number) => `${(nm / 1e6).toFixed(3)} mm`;

export class NetInspectorPanel {
  /** Every net of the last list (tests read it), and what this card shows. */
  nets: PcbNetRow[] = [];
  options = { group: false, zeroPads: false, unconnected: false };
  filter = "";
  sort: { column: Column; ascending: boolean } = { column: "name", ascending: true };
  /** The net highlighted from this card, a net being renamed, a delete being confirmed. */
  current = "";
  private renaming = "";
  private confirming = "";
  /** The last result of an action (tests read it). */
  last: { ok: boolean; error?: string } | null = null;
  private readonly status: HTMLDivElement;
  private readonly table: HTMLTableElement;
  private readonly menu = new PopupMenu(document.body);
  private readonly colorDialog = new NetColorDialog();
  /** The project's colors as last loaded (tests read them). */
  colors: { nets: Record<string, string>; classes: Record<string, string> } = { nets: {}, classes: {} };
  private listedAt = -1;

  constructor(
    private readonly core: CoreClient,
    private readonly session: CollabSession,
    private readonly host: HTMLElement,
    private readonly ui: NetInspectorHost,
  ) {
    try {
      this.options = { ...this.options, ...(JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? "{}") as Partial<typeof this.options>) };
    } catch {
      // (the defaults)
    }
    const head = panelFrame(host, "net-inspector", "Net Inspector", () => this.hide(), "netInspector");
    const f = textEntry("Filter", "", (v) => {
      this.filter = v;
      this.render();
    });
    f.input.placeholder = "Net name or net class";
    const opts = document.createElement("div");
    opts.className = "find-options";
    opts.setAttribute("role", "group");
    opts.setAttribute("aria-label", "Net display options");
    const option = (key: keyof typeof this.options, label: string) => {
      const s = new Switch(label, this.options[key], (on) => {
        this.options = { ...this.options, [key]: on };
        try {
          localStorage.setItem(OPTIONS_KEY, JSON.stringify(this.options));
        } catch {
          // (the options stay for this page only)
        }
        this.render();
      });
      s.el.dataset.option = key;
      return s.el;
    };
    opts.append(option("group", "Group by net class"), option("zeroPads", "Show zero pad nets"), option("unconnected", "Show unconnected nets"));
    this.status = document.createElement("div");
    this.status.className = "dlg-note";
    this.status.setAttribute("role", "status");
    const scroll = document.createElement("div");
    scroll.className = "net-table-scroll";
    this.table = document.createElement("table");
    this.table.className = "net-table";
    this.table.setAttribute("aria-label", "Nets");
    scroll.append(this.table);
    host.append(head, f.row, opts, this.status, scroll);
    host.hidden = true;

    // The figures follow the board (anyone's edit)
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
    this.host.scrollIntoView({ block: "nearest" });
    await this.refresh();
  }

  toggle() {
    return this.shown ? this.hide() : this.show();
  }

  /** The nets again from the core. */
  async refresh() {
    const seq = this.session.serverSeq;
    const [r, colors] = await Promise.all([this.core.request("sharedcopper.pcbnets.v1.List", {}), this.ui.colors.load()]);
    if (!r.ok) {
      this.status.textContent = r.error ?? "Could not load nets.";
      return;
    }
    // The nets and the rows that show them change together
    this.nets = r.nets;
    this.colors = colors;
    this.listedAt = seq;
    this.render();
  }

  /** The nets this card shows: the panel's filters (netFilterMatches()), sorted. */
  visible() {
    const f = this.filter.toUpperCase();
    const rows = this.nets.filter(
      (n) =>
        (this.options.zeroPads || n.pads > 0) &&
        (this.options.unconnected || !n.name.toUpperCase().startsWith("UNCONNECTED-(")) &&
        (!f || n.name.toUpperCase().includes(f) || n.netclass.toUpperCase().includes(f)),
    );
    const { column, ascending } = this.sort;
    rows.sort((a, b) => {
      const x = a[column];
      const y = b[column];
      const c = typeof x === "string" ? x.localeCompare(y as string) : (x as number) - (y as number);
      return (ascending ? c : -c) || a.name.localeCompare(b.name);
    });
    return rows;
  }

  /** A row: its net highlighted (again: none). */
  async highlight(net: PcbNetRow) {
    this.current = this.current === net.name ? "" : net.name;
    await this.ui.highlight(this.current ? net.code : 0);
    this.render();
  }

  /** Select All Items on Net. */
  async selectItems(net: string) {
    const shown = await this.core.request("sharedcopper.pcbfind.v1.Show", { net });
    if (!shown.ok) this.ui.onMessage(shown.error ?? "This net is no longer on the board.");
    else await this.ui.shown(shown);
    return shown;
  }

  /** Rename Net: the net's items in one edit; the hierarchical path is kept. */
  async rename(net: string, name: string) {
    let renamed = "";
    const r = await this.session.edit(async () => {
      const res = await this.core.request("sharedcopper.pcbnets.v1.Rename", { net, name });
      renamed = res.name ?? "";
      return res;
    });
    this.last = { ok: r.ok, error: r.error };
    if (!r.ok) this.status.textContent = r.error ?? "Could not rename net.";
    else {
      this.renaming = "";
      if (this.current === net) this.current = renamed;
      await this.refresh();
    }
    return r;
  }

  /** Delete Net: its items left with no net, in one edit. */
  async remove(net: string) {
    const r = await this.session.edit(() => this.core.request("sharedcopper.pcbnets.v1.Delete", { net }));
    this.last = { ok: r.ok, error: r.error };
    this.confirming = "";
    if (!r.ok) this.status.textContent = r.error ?? "Could not delete net.";
    else {
      if (this.current === net) {
        this.current = "";
        await this.ui.highlight(0);
      }
      await this.refresh();
    }
    return r;
  }

  private sortBy(column: Column) {
    this.sort = { column, ascending: this.sort.column === column ? !this.sort.ascending : true };
    this.render();
  }

  /** A net's or net class's color, as a small square (none: an empty one). */
  private swatch(color: string | undefined) {
    const s = document.createElement("span");
    s.className = "net-swatch";
    s.setAttribute("aria-hidden", "true");
    if (color) s.style.background = color;
    return s;
  }

  /** After a color change: the colors again (an error stays in the dialog). */
  private async afterColor(sent: Promise<string | null>) {
    const error = await sent;
    if (!error) {
      this.colors = await this.ui.colors.load();
      this.render();
    }
    return error;
  }

  /** A ratsnest visibility toggle (pcbnew's Appearance panel eye), pressed while shown. */
  private eye(what: string, shown: boolean, set: (show: boolean) => Promise<void>) {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "icon-btn net-eye" });
    b.innerHTML = shown ? EYE : EYE_OFF;
    b.setAttribute("aria-label", `Show ${what} in the ratsnest`);
    b.setAttribute("aria-pressed", String(shown));
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      void set(!shown).then(() => {
        this.render();
        // (the redraw replaces the button: focus its successor)
        (this.table.querySelector(`.net-eye[aria-label="${CSS.escape(b.getAttribute("aria-label")!)}"]`) as HTMLElement | null)?.focus();
      });
    });
    return b;
  }

  private openMenu(net: PcbNetRow, anchor: HTMLElement) {
    const r = anchor.getBoundingClientRect();
    const hidden = this.ui.ratsnest.isNetHidden(net.name);
    this.menu.open({
      at: { x: r.left, y: r.bottom },
      label: `Actions for net ${net.name}`,
      items: [
        { id: "select", label: "Select All Items on Net" },
        { id: "rename", label: "Rename Net…" },
        { id: "delete", label: "Delete Net" },
        "separator",
        { id: "color", label: "Set Net Color…", disabled: this.ui.readOnly() },
        { id: "clear-color", label: "Clear Net Color", disabled: this.ui.readOnly() || !this.colors.nets[net.name] },
        "separator",
        { id: "ratsnest", label: hidden ? "Show Net in Ratsnest" : "Hide Net in Ratsnest" },
        { id: "others", label: "Hide Other Nets in Ratsnest" },
        { id: "all", label: "Show All Nets in Ratsnest" },
      ],
      onChoose: (id) => {
        // (the redraw replaces the row: its menu button gets the focus back)
        const after = () => {
          this.render();
          (this.table.querySelector(`.net-row[data-net="${CSS.escape(net.name)}"] .net-more`) as HTMLElement | null)?.focus();
        };
        if (id === "color") this.colorDialog.open(`Set Net Color: ${net.name}`, this.colors.nets[net.name], (c) => this.afterColor(this.ui.colors.setNet(net.name, c)));
        else if (id === "clear-color")
          void this.afterColor(this.ui.colors.setNet(net.name, null)).then((e) => (e ? this.ui.onMessage(e) : after()));
        else if (id === "ratsnest") void this.ui.ratsnest.setNetHidden(net.name, !hidden).then(after);
        else if (id === "others") void this.ui.ratsnest.hideOthers(net.name, this.nets.map((n) => n.name)).then(after);
        else if (id === "all") void this.ui.ratsnest.showAll().then(after);
        else if (id === "select") void this.selectItems(net.name);
        else if (id === "rename") {
          this.renaming = net.name;
          this.render();
        } else if (net.pads > 0) {
          this.confirming = net.name;
          this.render();
        } else void this.remove(net.name);
      },
      returnFocus: anchor,
    });
  }

  render() {
    const rows = this.visible();
    this.status.textContent = `${rows.length} of ${this.nets.length} ${this.nets.length === 1 ? "net" : "nets"}`;
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    for (const [column, label] of COLUMNS) {
      const th = document.createElement("th");
      th.scope = "col";
      if (this.sort.column === column) th.setAttribute("aria-sort", this.sort.ascending ? "ascending" : "descending");
      const b = Object.assign(document.createElement("button"), { type: "button", className: "net-sort", textContent: label });
      b.addEventListener("click", () => this.sortBy(column));
      th.append(b);
      hr.append(th);
    }
    const actionsTh = Object.assign(document.createElement("th"), { scope: "col", className: "net-actions-col" });
    actionsTh.setAttribute("aria-label", "Actions");
    hr.append(actionsTh);
    thead.append(hr);
    const tbody = document.createElement("tbody");
    const groups = this.options.group ? [...new Set(rows.map((n) => n.netclass))].sort() : [null];
    for (const g of groups) {
      if (g !== null) {
        const tr = document.createElement("tr");
        tr.className = "net-group";
        const td = Object.assign(document.createElement("th"), { scope: "rowgroup", colSpan: COLUMNS.length });
        td.append(this.swatch(this.colors.classes[g]), g);
        const act = document.createElement("td");
        act.className = "net-actions";
        const color = Object.assign(document.createElement("button"), { type: "button", className: "icon-btn net-eye", innerHTML: PALETTE_ICON });
        color.setAttribute("aria-label", `Set color for net class ${g}`);
        color.disabled = this.ui.readOnly();
        color.setAttribute("aria-haspopup", "dialog");
        color.addEventListener("click", () =>
          this.colorDialog.open(`Set Net Class Color: ${g}`, this.colors.classes[g], (c) => this.afterColor(this.ui.colors.setClass(g, c))),
        );
        act.append(this.eye(`net class ${g}`, !this.ui.ratsnest.isClassHidden(g), (show) => this.ui.ratsnest.setClassHidden(g, !show)), color);
        tr.append(td, act);
        tbody.append(tr);
      }
      for (const n of rows.filter((r) => g === null || r.netclass === g)) tbody.append(...this.row(n));
    }
    if (!rows.length) {
      const tr = document.createElement("tr");
      const td = Object.assign(document.createElement("td"), {
        colSpan: COLUMNS.length + 1,
        className: "dlg-note",
        textContent: this.nets.length ? "No nets match the current filter." : "No nets on the board.",
      });
      tr.append(td);
      tbody.append(tr);
    }
    this.table.replaceChildren(thead, tbody);
  }

  private row(n: PcbNetRow): HTMLTableRowElement[] {
    const tr = document.createElement("tr");
    tr.className = "net-row";
    tr.dataset.net = n.name;
    tr.tabIndex = 0;
    // Enter or Space highlights the net (aria-current marks the highlighted one)
    tr.setAttribute("aria-label", `Highlight net ${n.name}`);
    if (this.current === n.name) tr.setAttribute("aria-current", "true");
    tr.addEventListener("click", (e) => {
      if (!(e.target as HTMLElement).closest(".net-more")) void this.highlight(n);
    });
    tr.addEventListener("keydown", (e) => {
      if (e.target === tr && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        void this.highlight(n);
      }
    });
    for (const [column, , kind] of COLUMNS) {
      const td = document.createElement("td");
      td.className = kind === "text" ? "net-text" : "net-num";
      td.textContent = kind === "length" ? mm(n[column] as number) : String(n[column]);
      if (column === "name") td.prepend(this.swatch(this.colors.nets[n.name]));
      tr.append(td);
    }
    const act = document.createElement("td");
    act.className = "net-actions";
    act.append(this.eye(`net ${n.name}`, !this.ui.ratsnest.isNetHidden(n.name), (show) => this.ui.ratsnest.setNetHidden(n.name, !show)));
    const more = Object.assign(document.createElement("button"), { type: "button", className: "icon-btn net-more" });
    more.innerHTML = MENU_ICON;
    more.setAttribute("aria-label", `Actions for net ${n.name}`);
    more.setAttribute("aria-haspopup", "menu");
    more.addEventListener("click", () => this.openMenu(n, more));
    act.append(more);
    tr.append(act);
    const out = [tr];

    if (this.renaming === n.name || this.confirming === n.name) {
      const extra = document.createElement("tr");
      extra.className = "net-edit";
      const td = Object.assign(document.createElement("td"), { colSpan: COLUMNS.length + 1 });
      const actions = document.createElement("div");
      actions.className = "dlg-actions";
      if (this.renaming === n.name) {
        // The dialog takes the short name; the net's hierarchical path is kept
        const short = n.name.includes("/") ? n.name.slice(n.name.lastIndexOf("/") + 1) : n.name;
        let value = short;
        const path = n.name.slice(0, n.name.length - short.length);
        const e = textEntry(path ? `Net name (keeps ${path})` : "Net name", short, (v) => (value = v), () => void this.rename(n.name, value));
        e.input.setAttribute("aria-label", `New name for net ${n.name}`);
        actions.append(
          button("Cancel", () => {
            this.renaming = "";
            this.render();
          }),
          button("Rename", () => void this.rename(n.name, value), "primary-btn"),
        );
        td.append(e.row, actions);
        queueMicrotask(() => {
          e.input.focus();
          e.input.select();
        });
      } else {
        const q = document.createElement("p");
        q.className = "dlg-note";
        q.textContent = `Net '${n.name}' is in use. Delete anyway?`;
        q.setAttribute("role", "alert");
        actions.append(
          button("Cancel", () => {
            this.confirming = "";
            this.render();
          }),
          button("Delete", () => void this.remove(n.name), "danger-btn"),
        );
        actions.lastElementChild?.setAttribute("aria-label", `Delete net ${n.name}`);
        td.append(q, actions);
      }
      extra.append(td);
      out.push(extra);
    }
    return out;
  }
}
