// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Zone Manager (DIALOG_ZONE_MANAGER, zone_manager/): every copper zone in priority order, the
// first the highest, with its name, net, and layers; filters by name, net, and layer; moves up, down, to
// the top, and to the bottom among the zones shown; Auto-assign; Delete. The order and what a move
// changes are the core's (core-harness/src/zones.h). Unlike pcbnew's dialog it is a card beside the
// board, so each change is an edit of its own (one undo step) instead of a draft until OK, and the board
// itself is the preview: a row selects its zone there. Rule areas and other zones without a place in the
// order are listed below it.

import type { CoreClient } from "../client";
import type { EditResult, ZoneRow } from "../protocol";
import { textEntry } from "../schematic/find-panel";
import { panelFrame } from "../schematic/update-panel";
import { PopupMenu } from "./menu";
import type { CollabSession } from "./session";

export interface ZoneManagerHost {
  /** Select a zone on the board and bring it into view. */
  select(kiid: string): Promise<void>;
  /** The selected zones. */
  selected(): string[];
  /** Properties… of a zone. */
  properties(kiid: string): void;
  /** The board's copper layers, front to back. */
  layers(): { id: number; name: string }[];
  layerName(id: number): string;
  onMessage(text: string): void;
  /** Watching only: nothing can be changed. */
  readOnly(): boolean;
}

type Move = "top" | "up" | "down" | "bottom";

const icon = (path: string) =>
  `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;

const MOVES: [Move, string, string][] = [
  ["top", "Move to top", icon("M3.5 3h9M8 13.5v-7M4.5 9.5 8 6l3.5 3.5")],
  ["up", "Move up", icon("M8 13V3.5M4 7.5l4-4 4 4")],
  ["down", "Move down", icon("M8 3v9.5M4 8.5l4 4 4-4")],
  ["bottom", "Move to bottom", icon("M3.5 13h9M8 2.5v7M4.5 6.5 8 10l3.5-3.5")],
];

/** What a zone without a place in the order is. */
const KINDS: Record<Exclude<ZoneRow["kind"], "copper">, string> = {
  rule: "Rule area",
  thieving: "Copper thieving",
  teardrop: "Teardrop",
  graphic: "Non-copper zone",
};

export class ZoneManagerPanel {
  /** The zones of the last list, in the core's order (tests read it). */
  zones: ZoneRow[] = [];
  filter = "";
  by = { name: true, net: true };
  /** Only zones on this layer (null: all). */
  layer: number | null = null;
  /** The row the buttons act on. */
  current = "";
  /** The last action's result (tests read it). */
  last: { ok: boolean; error?: string } | null = null;
  private confirming = "";
  private busy = false;
  private listedAt = -1;
  private readonly status: HTMLDivElement;
  private readonly table: HTMLTableElement;
  private readonly layerButton: HTMLButtonElement;
  private readonly nameChip: HTMLButtonElement;
  private readonly netChip: HTMLButtonElement;
  private readonly buttons = new Map<string, HTMLButtonElement>();
  private readonly confirmRow: HTMLDivElement;
  private readonly menu = new PopupMenu(document.body);

  constructor(
    private readonly core: CoreClient,
    private readonly session: CollabSession,
    private readonly host: HTMLElement,
    private readonly ui: ZoneManagerHost,
  ) {
    const head = panelFrame(host, "zone-manager", "Zone Manager", () => this.hide(), "zoneManager");
    const f = textEntry("Filter", "", (v) => {
      this.filter = v;
      this.render();
    });
    f.input.placeholder = "Zone or net name";

    const chip = (key: "name" | "net", label: string) => {
      const b = Object.assign(document.createElement("button"), { type: "button", className: "chip", textContent: label });
      b.setAttribute("role", "checkbox");
      b.dataset.by = key;
      b.addEventListener("click", () => {
        this.by = { ...this.by, [key]: !this.by[key] };
        this.render();
      });
      return b;
    };
    this.nameChip = chip("name", "Name");
    this.netChip = chip("net", "Net");
    this.layerButton = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn" });
    this.layerButton.dataset.filter = "layer";
    this.layerButton.setAttribute("aria-haspopup", "menu");
    this.layerButton.addEventListener("click", () => this.openLayerMenu());
    const filters = document.createElement("div");
    filters.className = "zone-manager-filters";
    filters.setAttribute("role", "group");
    filters.setAttribute("aria-label", "Filter zones by");
    filters.append(this.nameChip, this.netChip, this.layerButton);

    const tools = document.createElement("div");
    tools.className = "zone-manager-tools";
    tools.setAttribute("role", "toolbar");
    tools.setAttribute("aria-label", "Zone actions");
    const button = (id: string, label: string, run: () => void, svg?: string) => {
      const b = Object.assign(document.createElement("button"), { type: "button" });
      b.dataset.action = id;
      if (svg) {
        b.className = "icon-btn";
        b.innerHTML = svg;
        b.setAttribute("aria-label", label);
      } else b.textContent = label;
      b.addEventListener("click", run);
      this.buttons.set(id, b);
      return b;
    };
    tools.append(
      ...MOVES.map(([move, label, svg]) => button(move, label, () => void this.move(move), svg)),
      button("auto", "Auto-assign", () => void this.autoAssign()),
      button("properties", "Properties…", () => this.ui.properties(this.current)),
      button("delete", "Delete", () => {
        this.confirming = this.current;
        this.render();
        (this.confirmRow.querySelector("button") as HTMLElement | null)?.focus();
      }),
    );

    this.confirmRow = document.createElement("div");
    this.confirmRow.className = "zone-manager-confirm";
    this.confirmRow.setAttribute("role", "group");
    this.status = document.createElement("div");
    this.status.className = "dlg-note";
    this.status.setAttribute("role", "status");
    const scroll = document.createElement("div");
    scroll.className = "net-table-scroll";
    this.table = document.createElement("table");
    this.table.className = "net-table zone-table";
    this.table.setAttribute("aria-label", "Zones, highest priority first");
    scroll.append(this.table);
    const note = Object.assign(document.createElement("div"), {
      className: "dlg-note",
      textContent: "Highest priority is at the top. Where zones of different nets overlap, the higher-priority zone fills first.",
    });
    host.append(head, f.row, filters, tools, this.confirmRow, this.status, scroll, note);
    host.hidden = true;

    // The list follows the board (anyone's edit)
    session.onChange(() => {
      if (this.shown && !this.busy && this.listedAt !== session.serverSeq) void this.refresh();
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
    this.followSelection();
    await this.refresh();
  }

  /** The board's selection changed: a zone selected there is the current row. */
  selectionChanged() {
    if (!this.shown) return;
    this.followSelection();
    this.render();
  }

  async refresh() {
    const seq = this.session.serverSeq;
    const r = await this.core.request("sharedcopper.zone.v1.List", {});
    if (!r.ok) {
      this.status.textContent = r.error ?? "Could not load zones.";
      return;
    }
    this.zones = r.zones;
    this.listedAt = seq;
    if (!this.zones.some((z) => z.kiid === this.current)) this.current = "";
    if (!this.zones.some((z) => z.kiid === this.confirming)) this.confirming = "";
    this.render();
  }

  /** The zones the filters show (MODEL_ZONES_OVERVIEW::ApplyFilter()). Teardrops have their own dialog. */
  visible() {
    const f = this.filter.trim().toUpperCase();
    const has = (text: string) => text.toUpperCase().includes(f);
    return this.zones.filter(
      (z) =>
        z.kind !== "teardrop" &&
        (this.layer === null || z.layers.includes(this.layer)) &&
        (!f || (!this.by.name && !this.by.net) || (this.by.name && has(z.name)) || (this.by.net && has(z.net))),
    );
  }

  /** Move the current zone among those shown. */
  async move(move: Move) {
    const kiid = this.current;
    const among = this.ordered().map((z) => z.kiid);
    return this.run(() => this.core.request("sharedcopper.zone.v1.Reorder", { kiid, move, among }), "Could not change the zone's priority.");
  }

  /** Priorities from what the overlapping zones connect (AutoAssignZonePriorities()). */
  async autoAssign() {
    const r = await this.run(() => this.core.request("sharedcopper.zone.v1.AutoPriorities", {}), "Could not assign the zone priorities.");
    if (r.ok) this.status.textContent = r.ops?.length ? "Zone priorities assigned." : "No priority changes needed.";
    return r;
  }

  async remove(kiid: string) {
    this.confirming = "";
    return this.run(() => this.core.request("sharedcopper.edit.v1.Delete", { kiids: [kiid] }), "Could not delete the zone.");
  }

  private ordered() {
    return this.visible().filter((z) => z.kind === "copper");
  }

  private followSelection() {
    const selected = this.ui.selected();
    if (selected.length === 1) this.current = selected[0];
  }

  private async run(request: () => Promise<EditResult>, failed: string) {
    // (one at a time: a second click moves the zone from where the first put it)
    if (this.busy) return { ok: false } as EditResult;
    this.busy = true;
    const focus = (document.activeElement as HTMLElement | null)?.dataset.action;
    const r = await this.session.edit(request).finally(() => (this.busy = false));
    this.last = { ok: r.ok, error: r.error };
    await this.refresh();
    this.status.textContent = r.ok ? "" : (r.error ?? failed);
    if (focus) this.buttons.get(focus)?.focus();
    return r;
  }

  private openLayerMenu() {
    const r = this.layerButton.getBoundingClientRect();
    this.menu.open({
      at: { x: r.left, y: r.bottom },
      label: "Layer",
      items: [{ id: "all", label: "All layers" }, "separator", ...this.ui.layers().map((l) => ({ id: String(l.id), label: l.name }))],
      returnFocus: this.layerButton,
      onChoose: (id) => {
        this.layer = id === "all" ? null : Number(id);
        this.render();
      },
    });
  }

  /** How a zone is named to the user. */
  private nameOf(z: ZoneRow) {
    return z.name || (z.kind === "copper" ? `${z.net || "<no net>"} zone` : KINDS[z.kind]);
  }

  render() {
    const readOnly = this.ui.readOnly();
    this.nameChip.setAttribute("aria-checked", String(this.by.name));
    this.netChip.setAttribute("aria-checked", String(this.by.net));
    this.layerButton.textContent = this.layer === null ? "All layers" : this.ui.layerName(this.layer);

    const rows = this.visible();
    const ordered = rows.filter((z) => z.kind === "copper");
    const others = rows.filter((z) => z.kind !== "copper");
    const at = ordered.findIndex((z) => z.kiid === this.current);
    const set = (id: string, on: boolean) => (this.buttons.get(id)!.disabled = !on);
    set("top", !readOnly && at > 0);
    set("up", !readOnly && at > 0);
    set("down", !readOnly && at >= 0 && at < ordered.length - 1);
    set("bottom", !readOnly && at >= 0 && at < ordered.length - 1);
    set("auto", !readOnly && this.zones.filter((z) => z.kind === "copper").length > 1);
    const current = rows.find((z) => z.kiid === this.current);
    set("properties", !readOnly && !!current);
    set("delete", !readOnly && !!current);

    const confirming = this.zones.find((z) => z.kiid === this.confirming);
    this.confirmRow.hidden = !confirming;
    this.confirmRow.replaceChildren();
    if (confirming) {
      const question = Object.assign(document.createElement("span"), { textContent: `Delete ${this.nameOf(confirming)}?` });
      const yes = Object.assign(document.createElement("button"), { type: "button", className: "danger-btn", textContent: "Delete" });
      yes.dataset.action = "confirm-delete";
      yes.addEventListener("click", () => void this.remove(confirming.kiid));
      const no = Object.assign(document.createElement("button"), { type: "button", textContent: "Cancel" });
      no.addEventListener("click", () => {
        this.confirming = "";
        this.render();
        this.buttons.get("delete")!.focus();
      });
      this.confirmRow.setAttribute("aria-label", question.textContent!);
      this.confirmRow.append(question, yes, no);
    }

    const headRow = document.createElement("tr");
    headRow.append(...["Name", "Net", "Layers"].map((t) => Object.assign(document.createElement("th"), { scope: "col", textContent: t })));
    const thead = document.createElement("thead");
    thead.append(headRow);
    const body = document.createElement("tbody");
    body.append(...ordered.map((z) => this.row(z)));
    if (others.length) {
      const g = document.createElement("tr");
      g.className = "net-group";
      g.append(Object.assign(document.createElement("th"), { colSpan: 3, scope: "rowgroup", textContent: "No priority" }));
      body.append(g, ...others.map((z) => this.row(z)));
    }
    if (!rows.length) {
      const empty = document.createElement("tr");
      empty.append(
        Object.assign(document.createElement("td"), { colSpan: 3, textContent: this.zones.length ? "No zones match the filter." : "The board has no zones." }),
      );
      body.append(empty);
    }
    const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".zone-row")?.dataset.kiid;
    this.table.replaceChildren(thead, body);
    if (focused) (this.table.querySelector(`.zone-row[data-kiid="${focused}"]`) as HTMLElement | null)?.focus();
  }

  private row(z: ZoneRow) {
    const tr = document.createElement("tr");
    tr.className = "net-row zone-row";
    tr.dataset.kiid = z.kiid;
    tr.dataset.kind = z.kind;
    tr.tabIndex = 0;
    if (z.kiid === this.current) tr.setAttribute("aria-current", "true");
    const cell = (text: string) => Object.assign(document.createElement("td"), { textContent: text });
    const net = z.kind === "copper" ? z.net || "<no net>" : KINDS[z.kind];
    tr.append(cell(z.name || "—"), cell(net), cell(z.layers.map((l) => this.ui.layerName(l)).join(", ")));
    const choose = () => {
      this.current = z.kiid;
      this.render();
      void this.ui.select(z.kiid);
    };
    tr.addEventListener("click", choose);
    tr.addEventListener("dblclick", () => this.ui.properties(z.kiid));
    tr.addEventListener("keydown", (e) => {
      const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
      if (step) {
        e.preventDefault();
        e.stopPropagation();
        const all = [...this.table.querySelectorAll<HTMLElement>(".zone-row")];
        const next = all[all.indexOf(tr) + step];
        if (next) {
          next.focus();
          next.click();
        }
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        choose();
      }
    });
    return tr;
  }
}
