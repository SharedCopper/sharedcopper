// SPDX-License-Identifier: AGPL-3.0-or-later
//
// An item's properties as rows of controls, for the schematic's Properties panel (inspector.ts) and the symbol editor's
// (library/item-panel.ts): KiCad's property system in the core lists them, grouped as KiCad groups them. Text entries
// apply on Enter or when they lose focus; Esc puts the value back. Yes/no is a switch; up to five choices are a segmented
// control, and more a menu button; lengths are in mm.

import { Segmented, Switch, mmValue, parseLength } from "../collab/controls";
import type { PopupMenu } from "../collab/menu";
import { iconSvg } from "../icons";
import type { SchProperty } from "../protocol";
import { attachTooltip } from "../tooltip";

let ids = 0;

export function labelled(name: string, control: HTMLElement, id?: string) {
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
export function entry(value: string, apply: (text: string) => Promise<unknown>, opts: { unit?: string; readOnly?: boolean } = {}) {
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

/** In @a box, beside a footprint's name: the button that opens the footprint chooser. */
export function addChooseButton(box: HTMLElement, open: () => void, label = "Choose Footprint") {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "icon-btn choose-btn";
  b.setAttribute("aria-label", label);
  b.setAttribute("aria-haspopup", "dialog");
  b.innerHTML = iconSvg("search");
  b.addEventListener("click", open);
  box.append(b);
  attachTooltip(b, "Choose Footprint", box);
}

export class PropertyRows {
  constructor(
    private readonly menu: PopupMenu,
    private readonly set: (name: string, value: string | number | boolean) => Promise<unknown>,
  ) {}

  /** @a props under their groups' names. */
  rows(props: SchProperty[]): HTMLElement[] {
    const groups = new Map<string, SchProperty[]>();
    for (const prop of props) {
      const g = prop.group || "Properties";
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g)!.push(prop);
    }
    const out: HTMLElement[] = [];
    for (const [g, list] of groups) {
      out.push(Object.assign(document.createElement("div"), { className: "props-group", textContent: g }));
      for (const prop of list) out.push(this.row(prop));
    }
    return out;
  }

  private row(prop: SchProperty): HTMLElement {
    const ro = !prop.writeable;
    switch (prop.type) {
      case "bool": {
        const sw = new Switch(prop.name, !!prop.value, (on) => void this.set(prop.name, on));
        sw.el.disabled = ro;
        const row = document.createElement("div");
        row.className = "props-row props-switch";
        row.append(sw.el);
        return row;
      }
      case "enum": {
        const choices = prop.choices ?? [];
        const current = choices.find((c) => c.label === prop.value);
        const pick = (id: string) => void this.set(prop.name, choices.find((c) => String(c.value) === id)!.value);
        if (choices.length <= 5) {
          const seg = new Segmented<string>(
            prop.name,
            choices.map((c) => [String(c.value), c.label]),
            String(current?.value ?? ""),
            pick,
          );
          seg.el.classList.add("compact", "wrap");
          if (ro) for (const c of choices) seg.disable(String(c.value), true);
          return labelled(prop.name, seg.el);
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
            onChoose: pick,
          });
        });
        return labelled(prop.name, b);
      }
      case "distance": {
        const { box, input } = entry(mmValue(Number(prop.value)), async (text) => {
          const nm = parseLength(text);
          if (nm === null) {
            input.setAttribute("aria-invalid", "true");
            return;
          }
          input.removeAttribute("aria-invalid");
          // The property is in schematic internal units (100 nm)
          await this.set(prop.name, Math.round(nm / 100));
        }, { unit: "mm", readOnly: ro });
        return labelled(prop.name, box, input.id);
      }
      case "int":
      case "double":
      case "angle": {
        const { box, input } = entry(String(prop.value ?? ""), async (text) => {
          const v = Number(text.replace(",", "."));
          if (!Number.isFinite(v)) {
            input.setAttribute("aria-invalid", "true");
            return;
          }
          input.removeAttribute("aria-invalid");
          await this.set(prop.name, prop.type === "int" ? Math.round(v) : v);
        }, { unit: prop.type === "angle" ? "°" : undefined, readOnly: ro || prop.type === "angle" });
        return labelled(prop.name, box, input.id);
      }
      default: {
        const { box, input } = entry(String(prop.value ?? ""), (text) => this.set(prop.name, text), { readOnly: ro });
        return labelled(prop.name, box, input.id);
      }
    }
  }
}
