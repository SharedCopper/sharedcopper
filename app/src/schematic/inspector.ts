// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The schematic's Properties panel: one selected item's properties as eeschema's Properties panel
// lists them (KiCad's property system in the core, core-harness/src/sch_properties.h), grouped as
// KiCad groups them, and a symbol's or sheet's fields (text and visibility, and a field to add).
// It stands in for eeschema's properties dialogs (symbol, field, label, sheet), which the headless
// core leaves out. For the selection it also offers what eeschema's context menus do (Swap, Swap Pins,
// Swap Pin Labels, Swap Unit Labels, the Attributes toggles, Change / Update Symbol), and for a symbol
// pin its function (the pin's alternates). Every change is a commit through the collaboration session:
// one op group, one undo step. Text entries apply on Enter or when they lose focus; Esc puts the value back.
// Controls: text entries, switches for yes/no, segmented controls for up to five choices and a
// menu button for more, lengths in mm.

import type { CoreClient } from "../client";
import { Segmented, Switch, mmValue, parseLength } from "../collab/controls";
import { PopupMenu } from "../collab/menu";
import type { CollabSession } from "../collab/session";
import type { EditResult, SchAttribute, SchProperties, SchProperty, SchSelectionActions, SchSwapKind } from "../protocol";

let ids = 0;

/** What the selection's actions run (the page's tools and panels). */
export interface InspectorActions {
  swap(kind: SchSwapKind): Promise<unknown>;
  toggleAttribute(name: SchAttribute): Promise<unknown>;
  /** eeschema's Change Symbol… / Update Symbol… (the dialog on the selection). */
  changeSymbols(mode: "change" | "update"): void;
  /** eeschema's "allow unconstrained pin swaps" preference (this browser's). */
  allowPinSwaps(on: boolean): Promise<unknown>;
}

const SWAPS: [SchSwapKind, string][] = [
  ["swap", "Swap"],
  ["swapPins", "Swap Pins"],
  ["swapPinLabels", "Swap Pin Labels"],
  ["swapUnitLabels", "Swap Unit Labels"],
];

// eeschema's Attributes menu, in its order and with its labels
const ATTRIBUTES: [SchAttribute, string][] = [
  ["excludeFromSim", "Exclude from Simulation"],
  ["excludeFromBOM", "Exclude from Bill of Materials"],
  ["excludeFromBoard", "Exclude from Board"],
  ["excludeFromPosFiles", "Exclude from Position Files"],
  ["dnp", "Do not Populate"],
];

export class SchematicInspector {
  /** What is shown (tests read it). */
  shown: SchProperties | null = null;
  /** What the selection's context menus offer (tests read it). */
  actions: SchSelectionActions | null = null;
  private kiid = "";
  private selection: string[] = [];
  private readonly menu: PopupMenu;

  constructor(
    private readonly core: CoreClient,
    private readonly session: CollabSession,
    private readonly host: HTMLElement,
    menuHost: HTMLElement,
    private readonly status: (text: string) => void,
    private readonly run: InspectorActions | null = null,
  ) {
    this.menu = new PopupMenu(menuHost);
    this.host.hidden = true;
  }

  /** The selection changed: its actions, and the properties of the one item selected. */
  async select(selection: string[]) {
    this.selection = selection;
    const actions = selection.length && this.run ? await this.core.request("sharedcopper.schselect.v1.Actions", {}) : null;
    if (this.selection !== selection) return;
    this.actions = actions?.ok ? actions : null;
    await this.show(selection.length === 1 ? selection[0] : "");
  }

  /** Show the item (a KIID; "" or several items: no properties). */
  async show(kiid: string) {
    this.kiid = kiid;
    if (!kiid) {
      this.shown = null;
      this.render();
      return;
    }
    const p = await this.core.request("sharedcopper.schprops.v1.Get", { kiid });
    if (this.kiid !== kiid) return;
    this.shown = p.ok ? p : null;
    this.render();
  }

  /** The item changed (an edit, someone else's ops): read it again. */
  refresh() {
    return this.selection.length ? this.select(this.selection) : this.kiid ? this.show(this.kiid) : Promise.resolve();
  }

  /** A pin's alternate function (the pin's context menu's Pin Function). */
  setPinFunction(kiid: string, alt: string) {
    return this.apply(() => this.core.request("sharedcopper.schedit.v1.SetPinAlt", { kiid, alt }));
  }

  /** Set a property by KiCad's name (the panel's own path; tests use it too). */
  setProperty(name: string, value: string | number | boolean) {
    const kiid = this.shown?.kiid;
    if (!kiid) return Promise.resolve(null);
    return this.apply(() => this.core.request("sharedcopper.schedit.v1.SetProps", { kiid, values: { [name]: value } }));
  }

  setField(name: string, change: { text?: string; visible?: boolean }) {
    const kiid = this.shown?.kiid;
    if (!kiid) return Promise.resolve(null);
    return this.apply(() => this.core.request("sharedcopper.schedit.v1.SetField", { kiid, field: { name, ...change } }));
  }

  private async apply(fn: () => Promise<EditResult>) {
    const r = await this.session.edit(fn);
    if (!r.ok) this.status(r.error ? `Change not applied: ${r.error}` : "Change not applied");
    await this.refresh();
    return r;
  }

  /** The selection's context-menu actions: the swaps it allows, the Attributes toggles (checked when
   *  every item has the flag), Change / Update Symbol. */
  private actionRows(a: SchSelectionActions): HTMLElement[] {
    const out: HTMLElement[] = [];
    const run = this.run!;
    const buttons = document.createElement("div");
    buttons.className = "props-actions";
    for (const [kind, label] of SWAPS) {
      if (!a[kind]) continue;
      const b = Object.assign(document.createElement("button"), { type: "button", textContent: label });
      b.dataset.action = kind;
      b.addEventListener("click", () => void run.swap(kind));
      buttons.append(b);
    }
    if (a.symbols > 0) {
      for (const [mode, label] of [["change", "Change Symbol"], ["update", "Update Symbol"]] as const) {
        const b = Object.assign(document.createElement("button"), {
          type: "button",
          textContent: `${label}${a.symbols > 1 ? "s" : ""}…`,
        });
        b.dataset.action = `${mode}Symbols`;
        b.addEventListener("click", () => run.changeSymbols(mode));
        buttons.append(b);
      }
    }
    // (one item: its properties have the same switches, as eeschema's Properties panel)
    const attrs = this.selection.length > 1 ? ATTRIBUTES.filter(([name]) => name in a.attributes) : [];
    if (!buttons.childElementCount && !attrs.length) return out;
    out.push(Object.assign(document.createElement("div"), { className: "props-group", textContent: "Selection" }));
    if (buttons.childElementCount) out.push(buttons);
    // Pins selected: eeschema's preference that offers Swap Pins (this browser's, off as KiCad's default)
    if (a.swapPinLabels) {
      const pref = new Switch("Allow unconstrained pin swaps", a.swapPins, (on) => void run.allowPinSwaps(on));
      pref.el.dataset.pref = "allowPinSwaps";
      const row = document.createElement("div");
      row.className = "props-row props-switch";
      row.append(pref.el, Object.assign(document.createElement("span"), { className: "dlg-note", textContent: "May cause invalid design changes; use with caution." }));
      out.push(row);
    }
    for (const [name, label] of attrs) {
      const sw = new Switch(label, !!a.attributes[name], () => void run.toggleAttribute(name));
      sw.el.dataset.attribute = name;
      const row = document.createElement("div");
      row.className = "props-row props-switch";
      row.append(sw.el);
      out.push(row);
    }
    return out;
  }

  /** A symbol pin's function: its own name or one of its alternates (ALT_PIN_FUNCTION_MENU's list). */
  private pinRows(pin: NonNullable<SchProperties["pin"]>): HTMLElement[] {
    if (pin.functions.length < 2) return [];
    const group = Object.assign(document.createElement("div"), { className: "props-group", textContent: `Pin ${pin.number}` });
    const current = pin.alt || pin.functions[0];
    const choose = (fn: string) => void this.setPinFunction(pin.kiid, fn === pin.functions[0] ? "" : fn);
    if (pin.functions.length <= 5) {
      const seg = new Segmented<string>("Pin function", pin.functions.map((f) => [f, f]), current, choose);
      seg.el.classList.add("compact", "wrap");
      return [group, this.labelled("Pin Function", seg.el)];
    }
    const b = document.createElement("button");
    b.type = "button";
    b.className = "props-menu-btn";
    b.textContent = current;
    b.setAttribute("aria-haspopup", "menu");
    b.setAttribute("aria-label", `Pin function: ${current}`);
    b.addEventListener("click", () => {
      const r = b.getBoundingClientRect();
      this.menu.open({
        at: { x: r.left, y: r.bottom },
        label: "Pin function",
        items: pin.functions.map((f) => ({ id: f, label: f })),
        onChoose: choose,
      });
    });
    return [group, this.labelled("Pin Function", b)];
  }

  private render() {
    const p = this.shown;
    const actions = this.actions && this.run ? this.actionRows(this.actions) : [];
    this.host.hidden = !p && !actions.length;
    if (!p) {
      this.host.replaceChildren(...actions);
      return;
    }
    const out: HTMLElement[] = [];
    const head = Object.assign(document.createElement("div"), { className: "props-title", textContent: p.description });
    out.push(head, ...actions);
    if (p.pin) out.push(...this.pinRows(p.pin));
    const groups = new Map<string, SchProperty[]>();
    for (const prop of p.properties) {
      const g = prop.group || "Properties";
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g)!.push(prop);
    }
    for (const [g, props] of groups) {
      out.push(Object.assign(document.createElement("div"), { className: "props-group", textContent: g }));
      for (const prop of props) out.push(this.row(prop));
    }
    if (p.fields) {
      out.push(Object.assign(document.createElement("div"), { className: "props-group", textContent: "Fields" }));
      for (const f of p.fields) out.push(this.fieldRow(f));
      out.push(this.addFieldRow());
    }
    this.host.replaceChildren(...out);
  }

  private labelled(name: string, control: HTMLElement, id?: string) {
    const row = document.createElement("div");
    row.className = "props-row";
    const label = document.createElement(id ? "label" : "span");
    label.className = "props-label";
    label.textContent = name;
    if (id && label instanceof HTMLLabelElement) label.htmlFor = id;
    row.append(label, control);
    return row;
  }

  /** A text entry that applies on Enter or blur and goes back on Esc. */
  private entry(value: string, apply: (text: string) => Promise<unknown>, opts: { unit?: string; readOnly?: boolean } = {}) {
    const box = document.createElement("div");
    box.className = "entry-box props-entry";
    const input = document.createElement("input");
    input.type = "text";
    input.id = `props-${++ids}`;
    input.value = value;
    input.spellcheck = false;
    input.autocomplete = "off";
    input.readOnly = !!opts.readOnly;
    let committed = value;
    const commit = () => {
      if (input.readOnly || input.value === committed) return;
      committed = input.value;
      void apply(input.value);
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") commit();
      else if (e.key === "Escape") {
        input.value = committed;
        input.blur();
      }
    });
    input.addEventListener("blur", commit);
    box.append(input);
    if (opts.unit) box.append(Object.assign(document.createElement("span"), { className: "unit", textContent: opts.unit }));
    return { box, input };
  }

  private row(prop: SchProperty): HTMLElement {
    const ro = !prop.writeable;
    switch (prop.type) {
      case "bool": {
        const sw = new Switch(prop.name, !!prop.value, (on) => void this.setProperty(prop.name, on));
        sw.el.disabled = ro;
        const row = document.createElement("div");
        row.className = "props-row props-switch";
        row.append(sw.el);
        return row;
      }
      case "enum": {
        const choices = prop.choices ?? [];
        const current = choices.find((c) => c.label === prop.value);
        if (choices.length <= 5) {
          const seg = new Segmented<string>(
            prop.name,
            choices.map((c) => [String(c.value), c.label]),
            String(current?.value ?? ""),
            (v) => void this.setProperty(prop.name, Number(v)),
          );
          seg.el.classList.add("compact", "wrap");
          if (ro) for (const c of choices) seg.disable(String(c.value), true);
          return this.labelled(prop.name, seg.el);
        }
        // More choices than a segmented control holds: a menu button
        const b = document.createElement("button");
        b.type = "button";
        b.className = "props-menu-btn";
        b.textContent = String(prop.value ?? "");
        b.disabled = ro;
        b.setAttribute("aria-haspopup", "menu");
        b.setAttribute("aria-label", `${prop.name}: ${prop.value}`);
        b.addEventListener("click", () => {
          const r = b.getBoundingClientRect();
          this.menu.open({
            at: { x: r.left, y: r.bottom },
            label: prop.name,
            items: choices.map((c) => ({ id: String(c.value), label: c.label })),
            onChoose: (id) => void this.setProperty(prop.name, Number(id)),
          });
        });
        return this.labelled(prop.name, b);
      }
      case "distance": {
        const { box, input } = this.entry(mmValue(Number(prop.value)), async (text) => {
          const nm = parseLength(text);
          if (nm === null) {
            input.setAttribute("aria-invalid", "true");
            return;
          }
          input.removeAttribute("aria-invalid");
          // The property is in schematic internal units (100 nm)
          await this.setProperty(prop.name, Math.round(nm / 100));
        }, { unit: "mm", readOnly: ro });
        return this.labelled(prop.name, box, input.id);
      }
      case "int":
      case "double":
      case "angle": {
        const { box, input } = this.entry(String(prop.value ?? ""), async (text) => {
          const v = Number(text.replace(",", "."));
          if (!Number.isFinite(v)) {
            input.setAttribute("aria-invalid", "true");
            return;
          }
          input.removeAttribute("aria-invalid");
          await this.setProperty(prop.name, prop.type === "int" ? Math.round(v) : v);
        }, { unit: prop.type === "angle" ? "°" : undefined, readOnly: ro || prop.type === "angle" });
        return this.labelled(prop.name, box, input.id);
      }
      default: {
        const { box, input } = this.entry(String(prop.value ?? ""), (text) => this.setProperty(prop.name, text), { readOnly: ro });
        return this.labelled(prop.name, box, input.id);
      }
    }
  }

  private fieldRow(f: NonNullable<SchProperties["fields"]>[number]) {
    const row = document.createElement("div");
    row.className = "props-row props-field";
    const { box, input } = this.entry(f.text, (text) => this.setField(f.name, { text }));
    const label = Object.assign(document.createElement("label"), { className: "props-label", textContent: f.name });
    label.htmlFor = input.id;
    const shown = new Switch("Show", f.visible, (on) => void this.setField(f.name, { visible: on }));
    shown.el.classList.add("props-shown");
    shown.el.setAttribute("aria-label", `Show ${f.name}`);
    row.append(label, box, shown.el);
    return row;
  }

  private addFieldRow() {
    const row = document.createElement("div");
    row.className = "props-row props-add";
    const name = this.entry("", async () => undefined);
    name.input.placeholder = "Field name";
    name.input.setAttribute("aria-label", "New field name");
    const value = this.entry("", async () => undefined);
    value.input.placeholder = "Value";
    value.input.setAttribute("aria-label", "New field value");
    const add = Object.assign(document.createElement("button"), { type: "button", textContent: "Add Field" });
    add.addEventListener("click", () => {
      const n = name.input.value.trim();
      if (!n) {
        name.input.setAttribute("aria-invalid", "true");
        name.input.focus();
        return;
      }
      void this.setField(n, { text: value.input.value, visible: true });
    });
    row.append(name.box, value.box, add);
    return row;
  }
}
