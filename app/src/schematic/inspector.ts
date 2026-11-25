// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The schematic's Properties panel: one selected item's properties as eeschema's Properties panel
// lists them (KiCad's property system in the core, core-harness/src/sch_properties.h), grouped as
// KiCad groups them, and a symbol's or sheet's fields (text and visibility, and a field to add).
// It stands in for eeschema's properties dialogs (symbol, field, label, sheet), which the headless
// core leaves out. Every change is a commit through the collaboration session: one op group, one
// undo step. Text entries apply on Enter or when they lose focus; Esc puts the value back.
// Controls: text entries, switches for yes/no, segmented controls for up to five choices and a
// menu button for more, lengths in mm.

import type { CoreClient } from "../client";
import { Segmented, Switch, mmValue, parseLength } from "../collab/controls";
import { PopupMenu } from "../collab/menu";
import type { CollabSession } from "../collab/session";
import type { EditResult, SchProperties, SchProperty } from "../protocol";

let ids = 0;

export class SchematicInspector {
  /** What is shown (tests read it). */
  shown: SchProperties | null = null;
  private kiid = "";
  private readonly menu: PopupMenu;

  constructor(
    private readonly core: CoreClient,
    private readonly session: CollabSession,
    private readonly host: HTMLElement,
    menuHost: HTMLElement,
    private readonly status: (text: string) => void,
  ) {
    this.menu = new PopupMenu(menuHost);
    this.host.hidden = true;
  }

  /** Show the item (a KIID; "" or several items: nothing). */
  async show(kiid: string) {
    this.kiid = kiid;
    if (!kiid) {
      this.shown = null;
      this.host.hidden = true;
      this.host.replaceChildren();
      return;
    }
    const p = await this.core.request("kicadweb.schprops.v1.Get", { kiid });
    if (this.kiid !== kiid) return;
    this.shown = p.ok ? p : null;
    this.render();
  }

  /** The item changed (an edit, someone else's ops): read it again. */
  refresh() {
    return this.kiid ? this.show(this.kiid) : Promise.resolve();
  }

  /** Set a property by KiCad's name (the panel's own path; tests use it too). */
  setProperty(name: string, value: string | number | boolean) {
    const kiid = this.shown?.kiid;
    if (!kiid) return Promise.resolve(null);
    return this.apply(() => this.core.request("kicadweb.schedit.v1.SetProps", { kiid, values: { [name]: value } }));
  }

  setField(name: string, change: { text?: string; visible?: boolean }) {
    const kiid = this.shown?.kiid;
    if (!kiid) return Promise.resolve(null);
    return this.apply(() => this.core.request("kicadweb.schedit.v1.SetField", { kiid, field: { name, ...change } }));
  }

  private async apply(fn: () => Promise<EditResult>) {
    const r = await this.session.edit(fn);
    if (!r.ok) this.status(r.error ? `Change not applied: ${r.error}` : "Change not applied");
    await this.refresh();
    return r;
  }

  private render() {
    const p = this.shown;
    this.host.hidden = !p;
    if (!p) {
      this.host.replaceChildren();
      return;
    }
    const out: HTMLElement[] = [];
    const head = Object.assign(document.createElement("div"), { className: "props-title", textContent: p.description });
    out.push(head);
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
