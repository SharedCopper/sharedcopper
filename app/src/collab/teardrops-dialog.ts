// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Edit Teardrops (Edit menu; DIALOG_GLOBAL_EDIT_TEARDROPS) on KiCad's TEARDROP_MANAGER in the core
// (core-harness/src/cleanup_edit.h): teardrops are added, set or removed on the pads and vias picked by the targets
// and filters, as one commit: one op group, one undo step. The targets are the board's teardrop settings (Board
// Setup > Teardrops), so they change with the edit. As in pcbnew, track-to-track teardrops take the board's
// defaults (the filters and specified values don't apply to them), each specified value left empty is left as it
// is, and the dialog keeps its filters for the session.

import type { CoreClient } from "../client";
import type { TeardropsInfo, TeardropsRequest, TracksAndViasInfo } from "../protocol";
import { Entry, type EntryKind, fieldset, row, Segmented, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import { PopupMenu } from "./menu";
import type { CollabSession } from "./session";

export interface TeardropsDeps {
  client: CoreClient;
  session: CollabSession;
  status(text: string): void;
  /** The page's selection (Selected items only). */
  selection(): string[];
  /** The router's active layer (the layer filter's first choice, as pcbnew's). */
  activeLayer(): number | null;
  /** The highlighted net's name (the net filter's first choice, as pcbnew's). */
  highlightedNet(): Promise<string | null>;
  /** Board Setup at its Teardrops page ("Edit default values in Board Setup"). */
  boardSetup(): void;
}

type Tri = "unchanged" | "on" | "off";
type Values = TeardropsRequest["values"];
type NumberKey = "widthLimit" | "lengthPercent" | "maxLength" | "heightPercent" | "maxHeight";

/** The specified values' entries, in pcbnew's order: lengths in mm, the rest in %. */
const NUMBERS: [NumberKey, string, EntryKind][] = [
  ["widthLimit", "Track width limit", "number"],
  ["lengthPercent", "Best length (L)", "number"],
  ["maxLength", "Maximum length (L)", "length"],
  ["heightPercent", "Best width (W)", "number"],
  ["maxHeight", "Maximum width (W)", "length"],
];
const SWITCHES: ["preferZoneConnection" | "useNextTrack" | "curvedEdges", string][] = [
  ["preferZoneConnection", "Prefer zone connection"],
  ["useNextTrack", "Allow teardrops to span two track segments"],
  ["curvedEdges", "Curved edges"],
];

interface State {
  byNet: boolean;
  net: string | null;
  byNetclass: boolean;
  netclass: string | null;
  byLayer: boolean;
  layer: number | null;
  existing: boolean;
  selectedOnly: boolean;
  action: TeardropsRequest["action"];
  switches: Record<(typeof SWITCHES)[number][0], Tri>;
  numbers: Record<NumberKey, string>;
}

export class TeardropsDialog {
  private readonly shell: DialogShell;
  private readonly menu: PopupMenu;
  private info: TracksAndViasInfo | null = null;
  /** The board's targets (TransferDataToWindow() reads them each time). */
  private targets: Required<TeardropsRequest["targets"]> = { vias: true, pthPads: true, smdPads: true, trackToTrack: false, roundShapesOnly: false };
  private legacy = false;
  private state: State = {
    byNet: false,
    net: null,
    byNetclass: false,
    netclass: null,
    byLayer: false,
    layer: null,
    existing: false,
    selectedOnly: false,
    action: "add",
    switches: { preferZoneConnection: "unchanged", useNextTrack: "unchanged", curvedEdges: "unchanged" },
    numbers: { widthLimit: "", lengthPercent: "", maxLength: "", heightPercent: "", maxHeight: "" },
  };
  private entries = new Map<NumberKey, Entry>();
  /** The last result (tests read it). */
  last: { ok: boolean; count?: number; error?: string } | null = null;

  constructor(private readonly deps: TeardropsDeps) {
    this.shell = new DialogShell("teardrops", "Edit Teardrops", "Apply and Close", () => this.apply(), "teardrops");
    this.shell.dialog.classList.add("text-graphics-dialog", "teardrops-dialog");
    const menuHost = document.createElement("div");
    menuHost.className = "tg-menu-host";
    this.shell.dialog.append(menuHost);
    this.menu = new PopupMenu(menuHost);
  }

  get shown() {
    return this.shell.dialog.open;
  }

  async open() {
    const [info, td, highlighted]: [TracksAndViasInfo, TeardropsInfo, string | null] = await Promise.all([
      this.deps.client.request("sharedcopper.edit.v1.TracksAndViasInfo", {}),
      this.deps.client.request("sharedcopper.edit.v1.TeardropsInfo", {}),
      this.deps.highlightedNet(),
    ]);
    if (!info.ok || !td.ok) {
      this.deps.status(info.error ?? td.error ?? "Could not open Edit Teardrops.");
      return;
    }
    this.info = info;
    this.targets = { ...td.targets };
    this.legacy = td.legacy;
    const s = this.state;
    // (the board may have changed meanwhile: layers, net classes and nets no longer there are dropped)
    if (s.layer !== null && !info.layers.some((l) => l.id === s.layer)) s.layer = null;
    if (s.netclass !== null && !info.netclasses.includes(s.netclass)) s.netclass = null;
    if (s.net !== null && !info.nets.includes(s.net)) s.net = null;
    if (highlighted && info.nets.includes(highlighted)) s.net = highlighted;
    s.netclass ??= info.netclass || info.netclasses[0] || null;
    const active = this.deps.activeLayer();
    if (s.layer === null && active !== null && info.layers.some((l) => l.id === active)) s.layer = active;
    // TransferDataToWindow(): the specified values start unchanged each time
    s.switches = { preferZoneConnection: "unchanged", useNextTrack: "unchanged", curvedEdges: "unchanged" };
    s.numbers = { widthLimit: "", lengthPercent: "", maxLength: "", heightPercent: "", maxHeight: "" };
    if (this.targets.trackToTrack && s.action === "specified") s.action = "add";
    this.render();
    this.shell.open();
  }

  close() {
    this.shell.dialog.close("cancel");
  }

  private layerName(id: number | null) {
    return id === null ? "Choose a layer" : (this.info?.layers.find((l) => l.id === id)?.name ?? String(id));
  }

  /** A button that opens a menu of choices (layers, nets: too many for a segmented control). */
  private chooser(label: string, text: string, items: { id: string; label: string }[], onChoose: (id: string) => void, disabled: boolean) {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn", textContent: text, disabled });
    b.setAttribute("aria-haspopup", "menu");
    b.setAttribute("aria-label", `${label}: ${text}`);
    b.dataset.chooser = label;
    b.addEventListener("click", () => {
      const r = b.getBoundingClientRect();
      this.menu.open({ at: { x: r.left, y: r.bottom }, label, items, returnFocus: b, onChoose });
    });
    return b;
  }

  private labelledRow(label: string, control: HTMLElement) {
    const l = Object.assign(document.createElement("span"), { className: "tg-label", textContent: label });
    const id = `td-${label.replace(/\W+/g, "-").toLowerCase()}`;
    l.id = id;
    control.setAttribute("aria-labelledby", id);
    const r = row(l, control);
    r.classList.add("tg-row");
    return r;
  }

  private render() {
    const s = this.state;
    const t = this.targets;
    const info = this.info!;
    const sw = (label: string, on: boolean, set: (on: boolean) => void, disabled = false) => {
      const w = new Switch(label, on, (v) => {
        set(v);
        this.render();
      });
      w.el.disabled = disabled;
      return w.el;
    };

    // Scope: the board's targets
    const scope = document.createElement("div");
    scope.className = "tg-scope";
    for (const [key, label] of [
      ["pthPads", "PTH pads"],
      ["smdPads", "SMD pads"],
      ["vias", "Vias"],
      ["trackToTrack", "Track to track"],
    ] as const) {
      const el = sw(label, t[key], (on) => {
        t[key] = on;
        // (track-to-track teardrops take the board's defaults: onTrackToTrack())
        if (key === "trackToTrack" && on && s.action === "specified") s.action = "add";
      });
      el.dataset.target = key;
      scope.append(el);
    }

    // Filter Items (none apply to track-to-track teardrops: onFilterUpdateUi(); Remove all teardrops only keeps
    // Selected items only, as pcbnew's visitItem() with aSelectAlways)
    const noFilters = t.trackToTrack;
    const off = noFilters || s.action === "removeAll";
    const round = sw("Round pads only", t.roundShapesOnly, (on) => (t.roundShapesOnly = on), off);
    round.dataset.target = "roundShapesOnly";
    const filter = fieldset(
      "Filter Items",
      row(
        sw("By net", s.byNet, (on) => (s.byNet = on), off),
        this.chooser(
          "Filter net",
          s.net ?? "Choose a net",
          info.nets.map((n) => ({ id: n, label: n })),
          (id) => {
            s.net = id;
            s.byNet = true;
            this.render();
          },
          off,
        ),
      ),
      row(
        sw("By net class", s.byNetclass, (on) => (s.byNetclass = on), off),
        this.chooser(
          "Filter net class",
          s.netclass ?? "Choose a net class",
          info.netclasses.map((n) => ({ id: n, label: n })),
          (id) => {
            s.netclass = id;
            s.byNetclass = true;
            this.render();
          },
          off,
        ),
      ),
      row(
        sw("By layer", s.byLayer, (on) => (s.byLayer = on), off),
        this.chooser(
          "Filter layer",
          this.layerName(s.layer),
          info.layers.map((l) => ({ id: String(l.id), label: l.name })),
          (id) => {
            s.layer = Number(id);
            s.byLayer = true;
            this.render();
          },
          off,
        ),
      ),
      round,
      sw("Existing teardrops only", s.existing, (on) => (s.existing = on), off),
      sw("Selected items only", s.selectedOnly, (on) => (s.selectedOnly = on), noFilters),
    );
    if (noFilters) {
      const note = document.createElement("p");
      note.className = "dlg-note";
      note.textContent = "Filters and specified values are off with Track to track on: track-to-track teardrops use the board's defaults.";
      filter.append(note);
    }

    // Action ("Set … to" in place of "Add … with" for existing teardrops only: OnExistingFilterSelect())
    const verb = s.existing && !noFilters ? "Set teardrops to" : "Add teardrops with";
    const action = new Segmented<State["action"]>(
      "Action",
      [
        ["remove", "Remove matching teardrops"],
        ["removeAll", "Remove all teardrops"],
        ["add", `${verb} default values`],
        ["specified", `${verb} specified values`],
      ],
      s.action,
      (v) => {
        s.action = v;
        this.render();
      },
    );
    action.disable("specified", t.trackToTrack);
    action.el.classList.add("wrap");
    action.el.dataset.option = "action";
    const setup = Object.assign(document.createElement("button"), { type: "button", className: "link-btn", textContent: "Edit default values in Board Setup" });
    setup.addEventListener("click", () => {
      this.close();
      this.deps.boardSetup();
    });
    const actionSet = fieldset("Action", action.el, setup);
    if (this.legacy) {
      const note = document.createElement("p");
      note.className = "dlg-note";
      note.dataset.legacy = "";
      note.textContent = "This board has legacy teardrops (zones from KiCad 6 or 7). Applying this dialog switches it to automatic teardrops.";
      actionSet.append(note);
    }

    const body: HTMLElement[] = [fieldset("Scope", scope), filter, actionSet];
    if (s.action === "specified") {
      this.entries.clear();
      const values: HTMLElement[] = [];
      for (const [key, label] of SWITCHES) {
        const seg = new Segmented<Tri>(
          label,
          [
            ["unchanged", "Unchanged"],
            ["on", "On"],
            ["off", "Off"],
          ],
          s.switches[key],
          (v) => (s.switches[key] = v),
        );
        seg.el.dataset.value = key;
        values.push(this.labelledRow(label, seg.el));
      }
      for (const [key, label, kind] of NUMBERS) {
        // (empty: unchanged)
        const e = new Entry(label, kind, 0, kind === "number" ? { unit: "%" } : {});
        e.input.value = s.numbers[key];
        e.input.placeholder = "Unchanged";
        e.input.dataset.value = key;
        e.input.addEventListener("input", () => {
          s.numbers[key] = e.input.value;
          e.input.removeAttribute("aria-invalid");
          this.shell.error.textContent = "";
        });
        this.entries.set(key, e);
        values.push(e.el);
      }
      const hint = document.createElement("p");
      hint.className = "dlg-note";
      hint.textContent = "Track width limit, best length, and best width are percentages of the smaller dimension of the pad or via.";
      values.push(hint);
      body.push(fieldset("Values", ...values));
    }
    this.shell.body.replaceChildren(...body);
    this.shell.error.textContent = "";
  }

  /** The request the dialog's controls make, or an error to show. */
  request(): TeardropsRequest | string {
    const s = this.state;
    const filter: TeardropsRequest["filter"] = {};
    if (!this.targets.trackToTrack) {
      if (s.action !== "removeAll") {
        if (s.byNet && !s.net) return "By net: choose a net, or turn the filter off.";
        if (s.byNetclass && !s.netclass) return "By net class: choose a net class, or turn the filter off.";
        if (s.byLayer && s.layer === null) return "By layer: choose a layer, or turn the filter off.";
        if (s.byNet && s.net) filter.net = s.net;
        if (s.byNetclass && s.netclass) filter.netclass = s.netclass;
        if (s.byLayer && s.layer !== null) filter.layer = s.layer;
        if (s.existing) filter.existing = true;
      }
      if (s.selectedOnly) filter.selected = this.deps.selection();
    }
    const values: Values = {};
    if (s.action === "specified") {
      for (const [key] of SWITCHES) if (s.switches[key] !== "unchanged") values[key] = s.switches[key] === "on";
      for (const [key, label] of NUMBERS) {
        const e = this.entries.get(key);
        if (!e || !e.input.value.trim()) continue;
        const v = e.value();
        if (v === null || v < 0) {
          e.input.setAttribute("aria-invalid", "true");
          return `${label}: enter 0 or more, or leave blank to keep current values.`;
        }
        values[key] = v;
      }
    }
    return { targets: { ...this.targets }, filter, action: s.action, values };
  }

  private async apply() {
    const req = this.request();
    if (typeof req === "string") {
      this.shell.error.textContent = req;
      return false;
    }
    let count: number | undefined;
    const r = await this.deps.session.edit(async () => {
      const result = await this.deps.client.request("sharedcopper.edit.v1.EditTeardrops", req);
      count = result.count;
      return result;
    });
    this.last = { ok: r.ok, count, error: r.error };
    if (!r.ok) {
      this.shell.error.textContent = r.error ?? "Could not edit the teardrops.";
      return false;
    }
    const n = count ?? 0;
    const removing = req.action === "remove" || req.action === "removeAll";
    const done = removing ? "Removed teardrops" : req.filter.existing ? "Set teardrops" : "Added teardrops";
    const junctions = req.targets.trackToTrack || req.action === "removeAll";
    // (the count is the pads and vias: track-to-track teardrops are rebuilt from the board's settings)
    if (n) this.deps.status(`${done}: ${n} ${n === 1 ? "pad or via" : "pads or vias"}${junctions ? ", and track-to-track junctions" : ""}.`);
    else if (junctions) this.deps.status(`${done} on track-to-track junctions.`);
    else this.deps.status("No pads or vias matched the scope and filters.");
    return true;
  }
}
