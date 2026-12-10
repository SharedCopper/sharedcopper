// SPDX-License-Identifier: AGPL-3.0-or-later
//
// eeschema's Sync Sheet Pins dialog as an inline panel: for each sheet, the hierarchical labels in
// its file and the pins on the sheet that match (by name and shape), and those that do not. Pick a
// label and a pin to give one the other's name and shape, remove either, add sheet pins for the
// labels (eeschema's automatic placement on the sheet's edge), or place a hierarchical label for a
// pin in the sheet (the label tool with the pin as its template, as eeschema's dialog starts it).
// The lists and actions are the core's (core-harness/src/sch_hierarchy.h); each action is one edit.

import type { CoreClient } from "../client";
import type { CollabSession } from "../collab/session";
import type { SchSheetPinLists, SchSheetPinsRequest, SchLabelShape } from "../protocol";
import { helpLink } from "../help";

export interface SheetPinsHost {
  /** Show a sheet and start the hierarchical label tool with this text and shape (Add Label). */
  placeLabel(sheetPath: string, text: string, shape: SchLabelShape): Promise<void>;
  onMessage(text: string): void;
}

const SHAPE_NAMES: Record<string, string> = {
  input: "Input",
  output: "Output",
  bidirectional: "Bidirectional",
  tristate: "Tri-state",
  passive: "Passive",
};

export class SheetPinsPanel {
  private sheets: SchSheetPinLists[] = [];
  private path = "";
  private label = "";
  private pin = "";
  private readonly picker: HTMLDivElement;
  private readonly body: HTMLDivElement;
  private readonly status: HTMLDivElement;

  constructor(
    private readonly core: CoreClient,
    private readonly session: CollabSession,
    private readonly host: HTMLElement,
    private readonly ui: SheetPinsHost,
  ) {
    host.setAttribute("aria-labelledby", "sch-sync-title");
    const head = document.createElement("div");
    head.className = "panel-head";
    const title = document.createElement("h3");
    title.id = "sch-sync-title";
    title.textContent = "Sync Sheet Pins";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "icon-btn";
    close.setAttribute("aria-label", "Close Sync Sheet Pins");
    close.innerHTML = `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>`;
    close.addEventListener("click", () => this.hide());
    head.append(title, helpLink("sheet-pins", "Sync Sheet Pins"), close);
    this.picker = document.createElement("div");
    this.picker.className = "chips";
    this.picker.setAttribute("role", "radiogroup");
    this.picker.setAttribute("aria-label", "Sheet");
    this.body = document.createElement("div");
    this.body.className = "sync-body";
    this.status = document.createElement("div");
    this.status.className = "dlg-note";
    this.status.setAttribute("role", "status");
    host.append(head, this.picker, this.body, this.status);
    host.hidden = true;
  }

  get shown() {
    return !this.host.hidden;
  }

  /** Open it on a sheet (by sheet path), else the first one with something unmatched. */
  async show(path?: string) {
    this.host.hidden = false;
    await this.refresh(path);
    this.host.scrollIntoView({ block: "nearest" });
  }

  hide() {
    this.host.hidden = true;
  }

  toggle() {
    return this.shown ? this.hide() : this.show();
  }

  /** The lists again (after any edit, local or not). */
  async refresh(path?: string) {
    if (this.host.hidden) return;
    const { sheets } = await this.core.request("sharedcopper.schsheet.v1.Pins", {});
    this.sheets = sheets;
    const wanted = path ?? this.path;
    const current =
      sheets.find((s) => s.path === wanted) ?? sheets.find((s) => s.labels.length || s.pins.length) ?? sheets[0] ?? null;
    if (current?.path !== this.path) {
      this.label = "";
      this.pin = "";
    }
    this.path = current?.path ?? "";
    this.render(current);
  }

  /** One of the dialog's actions on the sheet shown. */
  async act(request: Omit<SchSheetPinsRequest, "path">) {
    const r = await this.session.edit(() => this.core.request("sharedcopper.schsheet.v1.Sync", { ...request, path: this.path }));
    if (!r.ok) {
      this.status.textContent = r.error ?? "Not changed";
      this.ui.onMessage(r.error ?? "Not changed");
    } else {
      this.status.textContent = "";
    }
    this.label = "";
    this.pin = "";
    await this.refresh();
    return r;
  }

  current() {
    return this.sheets.find((s) => s.path === this.path) ?? null;
  }

  private render(s: SchSheetPinLists | null) {
    this.picker.replaceChildren(
      ...this.sheets.map((sheet) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "chip";
        b.setAttribute("role", "radio");
        const on = sheet.path === this.path;
        b.setAttribute("aria-checked", String(on));
        b.tabIndex = on ? 0 : -1;
        const unmatched = sheet.labels.length + sheet.pins.length;
        b.textContent = unmatched ? `${sheet.name} (${unmatched})` : sheet.name;
        b.addEventListener("click", () => void this.refresh(sheet.path));
        return b;
      }),
    );
    if (!s) {
      this.body.replaceChildren(note("This schematic has no sub-sheets."));
      return;
    }
    const list = (title: string, rows: HTMLElement[], empty: string) => {
      const sec = document.createElement("div");
      sec.className = "panel-group";
      const h = document.createElement("div");
      h.className = "props-group";
      h.textContent = title;
      const ul = document.createElement("div");
      ul.className = "sync-list";
      ul.setAttribute("role", "listbox");
      ul.setAttribute("aria-label", title);
      ul.append(...(rows.length ? rows : [note(empty)]));
      sec.append(h, ul);
      return sec;
    };
    const option = (text: string, selected: boolean, pick: () => void) => {
      const o = document.createElement("div");
      o.className = "sync-option";
      o.setAttribute("role", "option");
      o.setAttribute("aria-selected", String(selected));
      o.tabIndex = 0;
      o.textContent = text;
      o.addEventListener("click", pick);
      o.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          pick();
        }
      });
      return o;
    };
    const labels = s.labels.map((l) =>
      option(`${l.name} · ${SHAPE_NAMES[l.shape] ?? l.shape}`, l.kiid === this.label, () => {
        this.label = this.label === l.kiid ? "" : l.kiid;
        this.render(s);
      }),
    );
    const pins = s.pins.map((p) =>
      option(`${p.name} · ${SHAPE_NAMES[p.shape] ?? p.shape}`, p.kiid === this.pin, () => {
        this.pin = this.pin === p.kiid ? "" : p.kiid;
        this.render(s);
      }),
    );
    const matched = s.matched.map((m) => {
      const o = document.createElement("div");
      o.className = "sync-option matched";
      o.textContent = `${m.name} · ${SHAPE_NAMES[m.shape] ?? m.shape}`;
      return o;
    });

    const button = (text: string, enabled: boolean, run: () => void) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = text;
      b.disabled = !enabled;
      b.addEventListener("click", run);
      return b;
    };
    const both = !!this.label && !!this.pin;
    const pin = s.pins.find((p) => p.kiid === this.pin);
    const actions = document.createElement("div");
    actions.className = "dlg-actions sync-actions";
    actions.append(
      button("Use Label Name", both, () => void this.act({ action: "useLabel", label: this.label, pin: this.pin })),
      button("Use Pin Name", both, () => void this.act({ action: "usePin", label: this.label, pin: this.pin })),
      button("Add Sheet Pin", !!this.label && !this.pin, () => void this.act({ action: "addPins", labels: [this.label] })),
      button("Add Label", !!pin && !this.label, () => {
        if (pin) void this.ui.placeLabel(s.path, pin.name, pin.shape as SchLabelShape);
      }),
      button("Remove Label", !!this.label && !this.pin, () => void this.act({ action: "removeLabel", label: this.label })),
      button("Remove Sheet Pin", !!this.pin && !this.label, () => void this.act({ action: "removePin", pin: this.pin })),
    );

    const file = note(`File: ${s.file}`);
    this.body.replaceChildren(
      file,
      list("Hierarchical labels without a pin", labels, "None"),
      list("Sheet pins without a label", pins, "None"),
      actions,
      list("Matched", matched, "None"),
    );
  }
}

function note(text: string) {
  const d = document.createElement("div");
  d.className = "dlg-note";
  d.textContent = text;
  return d;
}
