// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Edit Text and Graphics Properties (Edit menu; DIALOG_GLOBAL_EDIT_TEXT_AND_GRAPHICS) on KiCad's code in
// the core (core-harness/src/global_edit.h): the items picked by scope and filters are set to the values given
// (each one left blank or "Unchanged" is left as it is) or to the board's layer defaults, as one commit: one op
// group, one undo step. As in pcbnew, the dialog keeps its entries for the session.

import type { CoreClient } from "../client";
import type { TextAndGraphicsInfo, TextAndGraphicsRequest, TextAndGraphicsScope } from "../protocol";
import { Entry, fieldset, mmValue, row, Segmented, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import { PopupMenu } from "./menu";
import type { CollabSession } from "./session";

export interface TextGraphicsDeps {
  client: CoreClient;
  session: CollabSession;
  status(text: string): void;
  /** The page's selection (Selected items only). */
  selection(): string[];
}

type Tri = "" | "on" | "off";

const SCOPE: [keyof TextAndGraphicsScope, string][] = [
  ["references", "Reference designators"],
  ["values", "Values"],
  ["otherFields", "Other footprint fields"],
  ["footprintTexts", "Footprint text items"],
  ["footprintGraphics", "Footprint graphic items"],
  ["footprintDimensions", "Footprint dimensions"],
  ["boardTexts", "PCB text items"],
  ["boardGraphics", "PCB graphic items"],
  ["boardDimensions", "PCB dimensions"],
];

const LENGTHS = [
  ["lineWidth", "Line thickness"],
  ["textWidth", "Text width"],
  ["textHeight", "Text height"],
  ["thickness", "Text thickness"],
] as const;

const TRIS = [
  ["bold", "Bold"],
  ["italic", "Italic"],
  ["keepUpright", "Keep upright"],
  ["visible", "Visible (fields only)"],
] as const;

/** What the dialog keeps between openings. */
interface State {
  scope: TextAndGraphicsScope;
  byLayer: boolean;
  layer: number | null;
  byReference: boolean;
  reference: string;
  byFootprint: boolean;
  footprint: string;
  selectedOnly: boolean;
  action: "specified" | "defaults";
  setLayer: number | null;
  lengths: Record<(typeof LENGTHS)[number][0], string>;
  autoThickness: boolean;
  font: string | null;
  tris: Record<(typeof TRIS)[number][0], Tri>;
  center: boolean;
}

export class TextGraphicsDialog {
  private readonly shell: DialogShell;
  private readonly menu: PopupMenu;
  private info: TextAndGraphicsInfo | null = null;
  private state: State = {
    scope: {},
    byLayer: false,
    layer: null,
    byReference: false,
    reference: "",
    byFootprint: false,
    footprint: "",
    selectedOnly: false,
    action: "specified",
    setLayer: null,
    lengths: { lineWidth: "", textWidth: "", textHeight: "", thickness: "" },
    autoThickness: false,
    font: null,
    tris: { bold: "", italic: "", keepUpright: "", visible: "" },
    center: false,
  };
  /** The last result (tests read it). */
  last: { ok: boolean; count?: number; error?: string } | null = null;
  private entries = new Map<string, Entry>();

  constructor(private readonly deps: TextGraphicsDeps) {
    this.shell = new DialogShell("text-graphics", "Edit Text and Graphics Properties", "Apply and Close", () => this.apply(), "text-graphics");
    this.shell.dialog.classList.add("text-graphics-dialog");
    const menuHost = document.createElement("div");
    menuHost.className = "tg-menu-host";
    this.shell.dialog.append(menuHost);
    this.menu = new PopupMenu(menuHost);
  }

  get shown() {
    return this.shell.dialog.open;
  }

  async open() {
    this.info = await this.deps.client.request("sharedcopper.edit.v1.TextAndGraphicsInfo", {});
    if (!this.info.ok) {
      this.deps.status(this.info.error ?? "Could not open Edit Text and Graphics Properties.");
      return;
    }
    // (layers may have been renamed or removed meanwhile)
    const has = (id: number | null) => id === null || this.info!.layers.some((l) => l.id === id);
    if (!has(this.state.layer)) this.state.layer = null;
    if (!has(this.state.setLayer)) this.state.setLayer = null;
    this.render();
    this.shell.open();
  }

  close() {
    this.shell.dialog.close("cancel");
  }

  private layerName(id: number | null) {
    return id === null ? "Unchanged" : (this.info?.layers.find((l) => l.id === id)?.name ?? String(id));
  }

  /** A button that opens a menu of choices (layers, fonts: too many for a segmented control). */
  private chooser(label: string, text: string, items: { id: string; label: string }[], onChoose: (id: string) => void) {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn", textContent: text });
    b.setAttribute("aria-haspopup", "menu");
    b.setAttribute("aria-label", `${label}: ${text}`);
    b.addEventListener("click", () => {
      const r = b.getBoundingClientRect();
      // (the menu's host is inside the modal dialog, so it is not inert, and covers the viewport)
      this.menu.open({ at: { x: r.left, y: r.bottom }, label, items, returnFocus: b, onChoose });
    });
    return b;
  }

  private labelledRow(label: string, control: HTMLElement) {
    const l = Object.assign(document.createElement("span"), { className: "tg-label", textContent: label });
    const id = `tg-${label.replace(/\W+/g, "-").toLowerCase()}`;
    l.id = id;
    control.setAttribute("aria-labelledby", id);
    const r = row(l, control);
    r.classList.add("tg-row");
    return r;
  }

  private render() {
    const s = this.state;
    const info = this.info!;
    const sw = (label: string, on: boolean, set: (on: boolean) => void, rerender = false) =>
      new Switch(label, on, (v) => {
        set(v);
        if (rerender) this.render();
      }).el;

    // Scope: the footprints' items, then the board's
    const scope = document.createElement("div");
    scope.className = "tg-scope";
    for (const [key, label] of SCOPE) {
      const el = sw(label, !!s.scope[key], (on) => (s.scope = { ...s.scope, [key]: on }), true);
      el.dataset.scope = key;
      scope.append(el);
    }

    // Filter Items
    const reference = Object.assign(document.createElement("input"), { type: "text", value: s.reference, spellcheck: false, autocomplete: "off", placeholder: "e.g. U*" });
    reference.setAttribute("aria-label", "Parent reference designator");
    reference.addEventListener("input", () => {
      s.reference = reference.value;
      if (!s.byReference && reference.value) {
        s.byReference = true;
        this.render();
        this.shell.body.querySelector<HTMLInputElement>('input[aria-label="Parent reference designator"]')?.focus();
      }
    });
    const footprint = Object.assign(document.createElement("input"), { type: "text", value: s.footprint, spellcheck: false, autocomplete: "off", placeholder: "e.g. Resistor_SMD:*" });
    footprint.setAttribute("aria-label", "Parent footprint library link");
    footprint.addEventListener("input", () => {
      s.footprint = footprint.value;
      if (!s.byFootprint && footprint.value) {
        s.byFootprint = true;
        this.render();
        this.shell.body.querySelector<HTMLInputElement>('input[aria-label="Parent footprint library link"]')?.focus();
      }
    });
    const box = (input: HTMLInputElement) => {
      const b = document.createElement("div");
      b.className = "entry-box";
      b.append(input);
      return b;
    };
    const layerItems = info.layers.map((l) => ({ id: String(l.id), label: l.name }));
    const filter = fieldset(
      "Filter Items",
      row(
        sw("By layer", s.byLayer, (on) => (s.byLayer = on)),
        this.chooser("Filter layer", s.layer === null ? "Choose a layer" : this.layerName(s.layer), layerItems, (id) => {
          s.layer = Number(id);
          s.byLayer = true;
          this.render();
        }),
      ),
      row(sw("By parent reference designator", s.byReference, (on) => (s.byReference = on)), box(reference)),
      row(sw("By parent footprint library link", s.byFootprint, (on) => (s.byFootprint = on)), box(footprint)),
      sw("Selected items only", s.selectedOnly, (on) => (s.selectedOnly = on)),
    );

    // Action
    const dims = s.scope.footprintDimensions || s.scope.boardDimensions;
    const action = new Segmented<State["action"]>(
      "Action",
      [
        ["specified", "Set to specified values"],
        ["defaults", dims ? "Set to layer and dimension default values" : "Set to layer default values"],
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
    this.entries.clear();
    if (s.action === "specified") {
      const values: HTMLElement[] = [
        this.labelledRow(
          "Layer",
          this.chooser("Layer", this.layerName(s.setLayer), [{ id: "", label: "Unchanged" }, ...layerItems], (id) => {
            s.setLayer = id === "" ? null : Number(id);
            this.render();
          }),
        ),
      ];
      const lengths = document.createElement("div");
      lengths.className = "dlg-row";
      for (const [key, label] of LENGTHS) {
        const e = new Entry(label, "length", 0);
        e.input.value = s.lengths[key];
        e.input.placeholder = "Unchanged";
        e.input.dataset.length = key;
        e.input.addEventListener("input", () => (s.lengths[key] = e.input.value));
        if (key === "thickness" && s.autoThickness) {
          e.disabled = true;
          e.input.value = "";
          e.input.placeholder = "Auto";
        }
        this.entries.set(key, e);
        lengths.append(e.el);
      }
      values.push(lengths, sw("Auto text thickness", s.autoThickness, (on) => (s.autoThickness = on), true));
      values.push(
        this.labelledRow(
          "Font",
          this.chooser("Font", s.font ?? "Unchanged", [{ id: "", label: "Unchanged" }, ...info.fonts.map((f) => ({ id: f, label: f }))], (id) => {
            s.font = id || null;
            this.render();
          }),
        ),
      );
      for (const [key, label] of TRIS) {
        const seg = new Segmented<Tri>(
          label,
          [
            ["", "Unchanged"],
            ["on", "Yes"],
            ["off", "No"],
          ],
          s.tris[key],
          (v) => (s.tris[key] = v),
        );
        seg.el.classList.add("compact");
        seg.el.dataset.option = key;
        values.push(this.labelledRow(label, seg.el));
      }
      values.push(sw("Center on footprint (footprint text only)", s.center, (on) => (s.center = on)));
      body.push(fieldset("Values", ...values));
    } else {
      body.push(fieldset("Layer defaults (Board Setup)", this.defaultsTable(info)));
    }
    this.shell.body.replaceChildren(...body);
  }

  /** TransferDataToWindow()'s grid: what Set to layer default values gives each layer class. */
  private defaultsTable(info: TextAndGraphicsInfo) {
    const table = document.createElement("table");
    table.className = "tg-defaults";
    const head = table.createTHead().insertRow();
    for (const h of ["", "Line thickness", "Text width", "Text height", "Text thickness", "Italic", "Keep upright"]) {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = h;
      head.append(th);
    }
    const body = table.createTBody();
    const mm = (nm?: number) => (nm === undefined ? "" : `${mmValue(nm)} mm`);
    for (const d of info.defaults) {
      const tr = body.insertRow();
      const th = document.createElement("th");
      th.scope = "row";
      th.textContent = d.name;
      tr.append(th);
      for (const v of [mm(d.lineThickness), mm(d.textWidth), mm(d.textHeight), mm(d.textThickness), d.italic === undefined ? "" : d.italic ? "Yes" : "No", d.upright === undefined ? "" : d.upright ? "Yes" : "No"]) {
        tr.insertCell().textContent = v;
      }
    }
    const wrap = document.createElement("div");
    wrap.className = "tg-defaults-wrap";
    wrap.append(table);
    return wrap;
  }

  /** The request the dialog's controls make, or an error to show. */
  request(): TextAndGraphicsRequest | string {
    const s = this.state;
    const filter: TextAndGraphicsRequest["filter"] = {};
    if (s.byLayer && s.layer !== null) filter.layer = s.layer;
    if (s.byReference && s.reference.trim()) filter.reference = s.reference.trim();
    if (s.byFootprint && s.footprint.trim()) filter.footprint = s.footprint.trim();
    if (s.selectedOnly) filter.selected = this.deps.selection();
    const values: TextAndGraphicsRequest["values"] = {};
    if (s.action === "specified") {
      if (s.setLayer !== null) values.layer = s.setLayer;
      for (const [key, label] of LENGTHS) {
        if (key === "thickness" && s.autoThickness) continue;
        if (!s.lengths[key].trim()) continue;
        const v = this.entries.get(key)?.value() ?? null;
        if (v === null) return `${label}: enter a length in mm, or leave it blank to keep existing values.`;
        values[key] = v;
      }
      if (s.autoThickness) values.autoThickness = true;
      if (s.font) values.font = s.font;
      for (const [key] of TRIS) if (s.tris[key]) values[key] = s.tris[key] === "on";
      if (s.center) values.centerOnFootprint = true;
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
      const result = await this.deps.client.request("sharedcopper.edit.v1.EditTextAndGraphics", req);
      count = result.count;
      return result;
    });
    this.last = { ok: r.ok, count, error: r.error };
    if (!r.ok) {
      this.shell.error.textContent = r.error ?? "Could not edit the items.";
      return false;
    }
    const n = count ?? 0;
    this.deps.status(n ? `Edited ${n} ${n === 1 ? "item" : "items"}.` : "No items matched the scope and filters.");
    return true;
  }
}
