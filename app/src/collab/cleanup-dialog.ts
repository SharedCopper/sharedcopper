// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Cleanup Tracks & Vias (Tools menu; DIALOG_CLEANUP_TRACKS_AND_VIAS) on KiCad's TRACKS_CLEANER in the core
// (core-harness/src/cleanup_edit.h). As in pcbnew, Build Changes lists what the cleanup would do (a dry run), and
// Update PCB does it as one commit: one op group, one undo step. Changing an option or a filter goes back to Build
// Changes. "Refill zones after cleanup" fills every zone after the cleanup's group (the page's fill-all, as
// pcbnew's FillAllZones after its commit). The dialog keeps its choices for the session.

import type { CoreClient } from "../client";
import type { CleanupChange, CleanupOptions, CleanupRequest, EditResult, TracksAndViasInfo } from "../protocol";
import { fieldset, row, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import { PopupMenu } from "./menu";
import type { CollabSession } from "./session";

export interface CleanupDeps {
  client: CoreClient;
  session: CollabSession;
  status(text: string): void;
  /** The page's selection (Selected items only). */
  selection(): string[];
  /** The router's active layer (the layer filter's first choice, as pcbnew's). */
  activeLayer(): number | null;
  /** Select items on the board (a change in the list). */
  select(kiids: string[]): void;
  /** The page's Fill All Zones. */
  fillAll(): Promise<EditResult>;
}

/** pcbnew's options, in its order, with its defaults. */
const OPTIONS: [keyof CleanupOptions, string, boolean][] = [
  ["shortCircuits", "Delete tracks connecting different nets", true],
  ["redundantVias", "Delete redundant vias", true],
  ["danglingVias", "Delete vias connected on only one layer", true],
  ["mergeSegments", "Merge co-linear tracks", true],
  ["unconnected", "Delete tracks unconnected at one end", true],
  ["tracksInPads", "Delete tracks fully inside pads", false],
];

interface State {
  refill: boolean;
  options: Required<CleanupOptions>;
  byNet: boolean;
  net: string | null;
  byNetclass: boolean;
  netclass: string | null;
  byLayer: boolean;
  layer: number | null;
  selectedOnly: boolean;
}

export class CleanupDialog {
  private readonly shell: DialogShell;
  private readonly menu: PopupMenu;
  private info: TracksAndViasInfo | null = null;
  private state: State = {
    refill: true,
    options: Object.fromEntries(OPTIONS.map(([k, , on]) => [k, on])) as Required<CleanupOptions>,
    byNet: false,
    net: null,
    byNetclass: false,
    netclass: null,
    byLayer: false,
    layer: null,
    selectedOnly: false,
  };
  /** The list of changes Build Changes made (null: not built for the current choices). */
  changes: CleanupChange[] | null = null;
  /** The last result (tests read it). */
  last: { ok: boolean; changes?: number; error?: string } | null = null;

  constructor(private readonly deps: CleanupDeps) {
    this.shell = new DialogShell("cleanup", "Cleanup Tracks & Vias", "Build Changes", () => this.submit(), "cleanup");
    this.shell.dialog.classList.add("text-graphics-dialog", "cleanup-dialog");
    const menuHost = document.createElement("div");
    menuHost.className = "tg-menu-host";
    this.shell.dialog.append(menuHost);
    this.menu = new PopupMenu(menuHost);
  }

  get shown() {
    return this.shell.dialog.open;
  }

  async open() {
    this.info = await this.deps.client.request("sharedcopper.edit.v1.TracksAndViasInfo", {});
    if (!this.info.ok) {
      this.deps.status(this.info.error ?? "Could not open Cleanup Tracks & Vias.");
      return;
    }
    const info = this.info;
    const s = this.state;
    // (the board may have changed meanwhile: layers, net classes and nets no longer there are dropped)
    if (s.layer !== null && !info.layers.some((l) => l.id === s.layer)) s.layer = null;
    if (s.netclass !== null && !info.netclasses.includes(s.netclass)) s.netclass = null;
    if (s.net !== null && !info.nets.includes(s.net)) s.net = null;
    // TransferDataToWindow(): the current net class and the active layer are the filters' choices
    s.netclass ??= info.netclass || info.netclasses[0] || null;
    const active = this.deps.activeLayer();
    if (s.layer === null && active !== null && info.layers.some((l) => l.id === active)) s.layer = active;
    this.changes = null;
    this.render();
    this.shell.open();
  }

  close() {
    this.shell.dialog.close("cancel");
  }

  /** A choice changed: the list no longer holds (pcbnew's OnCheckBox). */
  private stale() {
    this.changes = null;
    this.render();
  }

  private layerName(id: number | null) {
    return id === null ? "Choose a layer" : (this.info?.layers.find((l) => l.id === id)?.name ?? String(id));
  }

  /** A button that opens a menu of choices (layers, nets: too many for a segmented control). */
  private chooser(label: string, text: string, items: { id: string; label: string }[], onChoose: (id: string) => void) {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn", textContent: text });
    b.setAttribute("aria-haspopup", "menu");
    b.setAttribute("aria-label", `${label}: ${text}`);
    b.dataset.chooser = label;
    b.addEventListener("click", () => {
      const r = b.getBoundingClientRect();
      this.menu.open({ at: { x: r.left, y: r.bottom }, label, items, returnFocus: b, onChoose });
    });
    return b;
  }

  private render() {
    const s = this.state;
    const info = this.info!;
    const sw = (label: string, on: boolean, set: (on: boolean) => void) =>
      new Switch(label, on, (v) => {
        set(v);
        this.stale();
      }).el;

    const actions = document.createElement("div");
    actions.className = "tg-scope cleanup-options";
    const refill = new Switch("Refill zones after cleanup", s.refill, (v) => (s.refill = v)).el;
    refill.dataset.option = "refill";
    actions.append(refill);
    for (const [key, label] of OPTIONS) {
      const el = sw(label, s.options[key], (on) => (s.options[key] = on));
      el.dataset.option = key;
      actions.append(el);
    }

    const filter = fieldset(
      "Filter Items",
      row(
        sw("By net", s.byNet, (on) => (s.byNet = on)),
        this.chooser("Filter net", s.net ?? "Choose a net", info.nets.map((n) => ({ id: n, label: n })), (id) => {
          s.net = id;
          s.byNet = true;
          this.stale();
        }),
      ),
      row(
        sw("By net class", s.byNetclass, (on) => (s.byNetclass = on)),
        this.chooser("Filter net class", s.netclass ?? "Choose a net class", info.netclasses.map((n) => ({ id: n, label: n })), (id) => {
          s.netclass = id;
          s.byNetclass = true;
          this.stale();
        }),
      ),
      row(
        sw("By layer", s.byLayer, (on) => (s.byLayer = on)),
        this.chooser("Filter layer", this.layerName(s.layer), info.layers.map((l) => ({ id: String(l.id), label: l.name })), (id) => {
          s.layer = Number(id);
          s.byLayer = true;
          this.stale();
        }),
      ),
      sw("Selected items only", s.selectedOnly, (on) => (s.selectedOnly = on)),
    );

    const body: HTMLElement[] = [fieldset("Actions", actions), filter];
    if (this.changes) body.push(fieldset("Changes to Be Applied", this.changeList(this.changes)));
    this.shell.body.replaceChildren(...body);
    this.shell.ok.textContent = this.changes ? "Update PCB" : "Build Changes";
    // (nothing to clean up: nothing to update)
    this.shell.ok.disabled = this.changes?.length === 0;
    this.shell.error.textContent = "";
  }

  /** The dry run's changes; choosing one selects its items on the board (pcbnew's OnSelectItem). */
  private changeList(changes: CleanupChange[]) {
    if (!changes.length) {
      const p = document.createElement("p");
      p.className = "dlg-note";
      p.dataset.changes = "0";
      p.textContent = "Nothing to clean up.";
      return p;
    }
    const list = document.createElement("ul");
    list.className = "cleanup-changes";
    list.dataset.changes = String(changes.length);
    for (const c of changes) {
      const li = document.createElement("li");
      const b = Object.assign(document.createElement("button"), { type: "button", textContent: c.text });
      b.dataset.code = String(c.code);
      b.disabled = !c.kiids.length;
      b.addEventListener("click", () => this.deps.select(c.kiids));
      li.append(b);
      list.append(li);
    }
    return list;
  }

  /** The request the dialog's controls make, or an error to show. */
  request(dryRun: boolean): CleanupRequest | string {
    const s = this.state;
    if (s.byNet && !s.net) return "By net: choose a net, or turn the filter off.";
    if (s.byNetclass && !s.netclass) return "By net class: choose a net class, or turn the filter off.";
    if (s.byLayer && s.layer === null) return "By layer: choose a layer, or turn the filter off.";
    const filter: CleanupRequest["filter"] = {};
    if (s.byNet && s.net) filter.net = s.net;
    if (s.byNetclass && s.netclass) filter.netclass = s.netclass;
    if (s.byLayer && s.layer !== null) filter.layer = s.layer;
    if (s.selectedOnly) filter.selected = this.deps.selection();
    return { dryRun, options: { ...s.options }, filter };
  }

  private async submit() {
    const dry = this.request(true);
    if (typeof dry === "string") {
      this.shell.error.textContent = dry;
      return false;
    }
    if (!this.changes) {
      const r = await this.deps.client.request("sharedcopper.edit.v1.CleanupTracksAndVias", dry);
      if (!r.ok) {
        this.shell.error.textContent = r.error ?? "Could not build cleanup changes.";
        return false;
      }
      this.changes = r.items ?? [];
      this.render();
      this.shell.ok.focus();
      return false;
    }
    const n = this.changes.length;
    const refill = this.state.refill;
    // (with Refill zones after cleanup, every zone is filled next: no refill of the stale ones first)
    const r = await this.deps.session.edit(() => this.deps.client.request("sharedcopper.edit.v1.CleanupTracksAndVias", { ...dry, dryRun: false }), refill ? { refill: false } : {});
    this.last = { ok: r.ok, changes: n, error: r.error };
    if (!r.ok) {
      this.shell.error.textContent = r.error ?? "Could not clean up tracks and vias.";
      return false;
    }
    this.changes = null;
    this.deps.select([]);
    this.deps.status(`Board cleanup: ${n} ${n === 1 ? "change" : "changes"} applied.`);
    if (refill) void this.deps.fillAll();
    return true;
  }
}
