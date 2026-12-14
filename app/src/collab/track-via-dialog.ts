// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Edit Track & Via Properties (Edit menu; DIALOG_GLOBAL_EDIT_TRACKS_AND_VIAS) on KiCad's code in the core
// (core-harness/src/track_edit.h): the tracks and vias picked by scope and filters are set to the board's
// pre-defined sizes, a layer and via settings (each one left "Unchanged" is left as it is), or to their net class
// and custom rule values, as one commit: one op group, one undo step. As in pcbnew, the dialog keeps its entries
// for the session.

import type { CoreClient } from "../client";
import type { TracksAndViasInfo, TracksAndViasRequest } from "../protocol";
import { Entry, fieldset, mmValue, row, Segmented, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import { PopupMenu } from "./menu";
import type { CollabSession } from "./session";

export interface TrackViaDeps {
  client: CoreClient;
  session: CollabSession;
  status(text: string): void;
  /** The page's selection (Selected items only). */
  selection(): string[];
  /** The router's active layer (the layer filter's first choice, as pcbnew's). */
  activeLayer(): number | null;
}

type ScopeKey = keyof TracksAndViasRequest["scope"];
const VIAS: [ScopeKey, string][] = [
  ["throughVias", "Through vias"],
  ["microVias", "Microvias"],
  ["blindVias", "Blind vias"],
  ["buriedVias", "Buried vias"],
];

/** What the dialog keeps between openings (pcbnew's dialog keeps its controls for the session). */
interface State {
  scope: Required<TracksAndViasRequest["scope"]>;
  byNet: boolean;
  net: string | null;
  byNetclass: boolean;
  netclass: string | null;
  byLayer: boolean;
  layer: number | null;
  byTrackWidth: boolean;
  trackWidth: string;
  byViaSize: boolean;
  viaSize: string;
  selectedOnly: boolean;
  action: TracksAndViasRequest["action"];
  trackWidthIndex: number | null;
  viaSizeIndex: number | null;
  layerTo: number | null;
  annularRings: number | null;
  protection: number | null;
}

export class TrackViaDialog {
  private readonly shell: DialogShell;
  private readonly menu: PopupMenu;
  private info: TracksAndViasInfo | null = null;
  private state: State = {
    scope: { tracks: true, throughVias: true, microVias: true, blindVias: true, buriedVias: true },
    byNet: false,
    net: null,
    byNetclass: false,
    netclass: null,
    byLayer: false,
    layer: null,
    byTrackWidth: false,
    trackWidth: "",
    byViaSize: false,
    viaSize: "",
    selectedOnly: false,
    action: "specified",
    trackWidthIndex: null,
    viaSizeIndex: null,
    layerTo: null,
    annularRings: null,
    protection: null,
  };
  /** The last result (tests read it). */
  last: { ok: boolean; count?: number; error?: string } | null = null;
  private trackWidthEntry: Entry | null = null;
  private viaSizeEntry: Entry | null = null;

  constructor(private readonly deps: TrackViaDeps) {
    this.shell = new DialogShell("track-via", "Edit Track & Via Properties", "Apply and Close", () => this.apply(), "track-via");
    this.shell.dialog.classList.add("text-graphics-dialog", "track-via-dialog");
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
      this.deps.status(this.info.error ?? "Could not open Edit Track & Via Properties.");
      return;
    }
    const info = this.info;
    const s = this.state;
    // (the board may have changed meanwhile: layers, net classes, nets and sizes no longer there are dropped)
    if (s.layer !== null && !info.layers.some((l) => l.id === s.layer)) s.layer = null;
    if (s.layerTo !== null && !info.layers.some((l) => l.id === s.layerTo)) s.layerTo = null;
    if (s.netclass !== null && !info.netclasses.includes(s.netclass)) s.netclass = null;
    if (s.net !== null && !info.nets.includes(s.net)) s.net = null;
    if (s.trackWidthIndex !== null && !info.trackWidths.some((w) => w.index === s.trackWidthIndex)) s.trackWidthIndex = null;
    if (s.viaSizeIndex !== null && !info.viaSizes.some((v) => v.index === s.viaSizeIndex)) s.viaSizeIndex = null;
    // buildFilterLists(): the current net class and the active layer are the filters' first choices
    s.netclass ??= info.netclass || info.netclasses[0] || null;
    const active = this.deps.activeLayer();
    if (s.layer === null && active !== null && info.layers.some((l) => l.id === active)) s.layer = active;
    this.render();
    this.shell.open();
  }

  close() {
    this.shell.dialog.close("cancel");
  }

  private layerName(id: number | null, none = "Unchanged") {
    return id === null ? none : (this.info?.layers.find((l) => l.id === id)?.name ?? String(id));
  }

  /** A button that opens a menu of choices (layers, nets, sizes: too many for a segmented control). */
  private chooser(label: string, text: string, items: { id: string; label: string }[], onChoose: (id: string) => void) {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn", textContent: text });
    b.setAttribute("aria-haspopup", "menu");
    b.setAttribute("aria-label", `${label}: ${text}`);
    b.dataset.chooser = label;
    b.addEventListener("click", () => {
      const r = b.getBoundingClientRect();
      // (the menu's host is inside the modal dialog, so it is not inert, and covers the viewport)
      this.menu.open({ at: { x: r.left, y: r.bottom }, label, items, returnFocus: b, onChoose });
    });
    return b;
  }

  private labelledRow(label: string, control: HTMLElement) {
    const l = Object.assign(document.createElement("span"), { className: "tg-label", textContent: label });
    const id = `tv-${label.replace(/\W+/g, "-").toLowerCase()}`;
    l.id = id;
    control.setAttribute("aria-labelledby", id);
    const r = row(l, control);
    r.classList.add("tg-row");
    return r;
  }

  private trackWidthText(index: number | null) {
    const w = this.info?.trackWidths.find((t) => t.index === index);
    return w ? `${mmValue(w.width)} mm` : "Unchanged";
  }

  private viaSizeText(index: number | null) {
    const v = this.info?.viaSizes.find((t) => t.index === index);
    if (!v) return "Unchanged";
    return v.drill > 0 ? `${mmValue(v.diameter)} mm, hole ${mmValue(v.drill)} mm` : `${mmValue(v.diameter)} mm`;
  }

  private render() {
    const s = this.state;
    const info = this.info!;
    const sw = (label: string, on: boolean, set: (on: boolean) => void, rerender = false) =>
      new Switch(label, on, (v) => {
        set(v);
        if (rerender) this.render();
      }).el;

    // Scope: tracks, then vias (all four, or each kind)
    const scope = document.createElement("div");
    scope.className = "tg-scope";
    const tracks = sw("Tracks", s.scope.tracks, (on) => (s.scope.tracks = on));
    tracks.dataset.scope = "tracks";
    const allVias = VIAS.every(([k]) => s.scope[k]);
    const vias = sw(
      "All vias",
      allVias,
      (on) => {
        for (const [k] of VIAS) s.scope[k] = on;
      },
      true,
    );
    vias.dataset.scope = "vias";
    scope.append(tracks, vias);
    for (const [key, label] of VIAS) {
      const el = sw(label, s.scope[key], (on) => (s.scope[key] = on), true);
      el.dataset.scope = key;
      scope.append(el);
    }

    // Filter Items
    const layerItems = info.layers.map((l) => ({ id: String(l.id), label: l.name }));
    // (the switch beside each entry names it)
    this.trackWidthEntry = new Entry("", "length", 0);
    this.trackWidthEntry.input.setAttribute("aria-label", "Track width");
    this.trackWidthEntry.input.value = s.trackWidth;
    this.trackWidthEntry.input.dataset.filter = "trackWidth";
    this.trackWidthEntry.input.addEventListener("input", () => {
      s.trackWidth = this.trackWidthEntry!.input.value;
      if (!s.byTrackWidth && s.trackWidth) {
        s.byTrackWidth = true;
        this.render();
        this.shell.body.querySelector<HTMLInputElement>('input[data-filter="trackWidth"]')?.focus();
      }
    });
    this.viaSizeEntry = new Entry("", "length", 0);
    this.viaSizeEntry.input.setAttribute("aria-label", "Via diameter");
    this.viaSizeEntry.input.value = s.viaSize;
    this.viaSizeEntry.input.dataset.filter = "viaSize";
    this.viaSizeEntry.input.addEventListener("input", () => {
      s.viaSize = this.viaSizeEntry!.input.value;
      if (!s.byViaSize && s.viaSize) {
        s.byViaSize = true;
        this.render();
        this.shell.body.querySelector<HTMLInputElement>('input[data-filter="viaSize"]')?.focus();
      }
    });
    const filter = fieldset(
      "Filter Items",
      row(
        sw("By net", s.byNet, (on) => (s.byNet = on)),
        this.chooser("Filter net", s.net ?? "Choose a net", info.nets.map((n) => ({ id: n, label: n })), (id) => {
          s.net = id;
          s.byNet = true;
          this.render();
        }),
      ),
      row(
        sw("By net class", s.byNetclass, (on) => (s.byNetclass = on)),
        this.chooser("Filter net class", s.netclass ?? "Choose a net class", info.netclasses.map((n) => ({ id: n, label: n })), (id) => {
          s.netclass = id;
          s.byNetclass = true;
          this.render();
        }),
      ),
      row(
        sw("By layer", s.byLayer, (on) => (s.byLayer = on)),
        this.chooser("Filter layer", this.layerName(s.layer, "Choose a layer"), layerItems, (id) => {
          s.layer = Number(id);
          s.byLayer = true;
          this.render();
        }),
      ),
      row(sw("Tracks by width", s.byTrackWidth, (on) => (s.byTrackWidth = on)), this.trackWidthEntry.el),
      row(sw("Vias by diameter", s.byViaSize, (on) => (s.byViaSize = on)), this.viaSizeEntry.el),
      sw("Selected items only", s.selectedOnly, (on) => (s.selectedOnly = on)),
    );

    // Action
    const action = new Segmented<State["action"]>(
      "Action",
      [
        ["specified", "Set to specified values"],
        ["rules", "Set to net class / custom rule values"],
      ],
      s.action,
      (v) => {
        s.action = v;
        this.render();
      },
    );
    action.el.classList.add("wrap");
    action.el.dataset.option = "action";

    const body: HTMLElement[] = [fieldset("Scope", scope), filter, fieldset("Action", action.el)];
    if (s.action === "specified") {
      const unchanged = { id: "", label: "Unchanged" };
      const values: HTMLElement[] = [
        this.labelledRow(
          "Track width",
          this.chooser(
            "Track width",
            this.trackWidthText(s.trackWidthIndex),
            [unchanged, ...info.trackWidths.map((w) => ({ id: String(w.index), label: this.trackWidthText(w.index) }))],
            (id) => {
              s.trackWidthIndex = id === "" ? null : Number(id);
              this.render();
            },
          ),
        ),
        this.labelledRow(
          "Via size",
          this.chooser(
            "Via size",
            this.viaSizeText(s.viaSizeIndex),
            [unchanged, ...info.viaSizes.map((v) => ({ id: String(v.index), label: this.viaSizeText(v.index) }))],
            (id) => {
              s.viaSizeIndex = id === "" ? null : Number(id);
              this.render();
            },
          ),
        ),
        this.labelledRow(
          "Via annular rings",
          this.chooser(
            "Via annular rings",
            s.annularRings === null ? "Unchanged" : info.annularRings[s.annularRings],
            [unchanged, ...info.annularRings.map((label, i) => ({ id: String(i), label }))],
            (id) => {
              s.annularRings = id === "" ? null : Number(id);
              this.render();
            },
          ),
        ),
        this.labelledRow(
          "Via protection features",
          this.chooser(
            "Via protection features",
            s.protection === null ? "Unchanged" : (info.protections.find((p) => p.id === s.protection)?.name ?? "Unchanged"),
            [unchanged, ...info.protections.map((p) => ({ id: String(p.id), label: p.name }))],
            (id) => {
              s.protection = id === "" ? null : Number(id);
              this.render();
            },
          ),
        ),
        this.labelledRow(
          "Layer (tracks)",
          this.chooser("Layer", this.layerName(s.layerTo), [unchanged, ...layerItems], (id) => {
            s.layerTo = id === "" ? null : Number(id);
            this.render();
          }),
        ),
      ];
      if (!info.trackWidths.length || !info.viaSizes.length) {
        const note = document.createElement("p");
        note.className = "dlg-note";
        note.textContent = "Add track widths and via sizes in Board Setup > Pre-defined Sizes.";
        values.push(note);
      }
      body.push(fieldset("Values", ...values));
    }
    this.shell.body.replaceChildren(...body);
  }

  /** The request the dialog's controls make, or an error to show. */
  request(): TracksAndViasRequest | string {
    const s = this.state;
    const filter: TracksAndViasRequest["filter"] = {};
    if (s.byNet && s.net) filter.net = s.net;
    if (s.byNetclass && s.netclass) filter.netclass = s.netclass;
    if (s.byLayer && s.layer !== null) filter.layer = s.layer;
    if (s.byTrackWidth) {
      const v = this.trackWidthEntry?.value() ?? null;
      if (v === null) return "Tracks by width: enter a width in mm, or turn the filter off.";
      filter.trackWidth = v;
    }
    if (s.byViaSize) {
      const v = this.viaSizeEntry?.value() ?? null;
      if (v === null) return "Vias by diameter: enter a diameter in mm, or turn the filter off.";
      filter.viaSize = v;
    }
    if (s.selectedOnly) filter.selected = this.deps.selection();
    const values: TracksAndViasRequest["values"] = {};
    if (s.action === "specified") {
      if (s.trackWidthIndex !== null) values.trackWidthIndex = s.trackWidthIndex;
      if (s.viaSizeIndex !== null) values.viaSizeIndex = s.viaSizeIndex;
      if (s.annularRings !== null) values.annularRings = s.annularRings;
      if (s.protection !== null) values.protection = s.protection;
      if (s.layerTo !== null) values.layer = s.layerTo;
    }
    return { scope: { ...s.scope }, filter, action: s.action, values };
  }

  private async apply() {
    const req = this.request();
    if (typeof req === "string") {
      this.shell.error.textContent = req;
      return false;
    }
    let count: number | undefined;
    const r = await this.deps.session.edit(async () => {
      const result = await this.deps.client.request("sharedcopper.edit.v1.EditTracksAndVias", req);
      count = result.count;
      return result;
    });
    this.last = { ok: r.ok, count, error: r.error };
    if (!r.ok) {
      this.shell.error.textContent = r.error ?? "Could not edit the tracks and vias.";
      return false;
    }
    const n = count ?? 0;
    this.deps.status(n ? `Edited ${n} ${n === 1 ? "track or via" : "tracks or vias"}.` : "No tracks or vias matched the scope and filters.");
    return true;
  }
}
