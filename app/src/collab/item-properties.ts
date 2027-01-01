// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Properties panel in the inspector (core-harness/src/item_properties.h): every property all the
// selected items have, in KiCad's groups and order, with each one's value or "Mixed"; a change sets it on every
// selected item as one edit. Lengths are shown in mm, ratios as percentages; an override left empty is unset.

import type { CoreClient } from "../client";
import { iconSvg } from "../icons";
import type { BoardProperty, PropertyKeyAction } from "../protocol";
import { parseLength, mmValue, Segmented, Switch } from "./controls";
import { CornersTable } from "./corners-table";
import { PopupMenu } from "./menu";
import type { CollabSession } from "./session";

let ids = 0;

/** A property's value to read, with its unit; "" when it has none. */
export function propertyText(p: BoardProperty): string {
  const { value } = p;
  if (value === null || value === undefined || value === "") return "";
  const number = (scale: number, unit: string) => `${+(Number(value) / scale).toFixed(4)}${unit}`;
  switch (p.type) {
    case "bool":
      return value ? "Yes" : "No";
    case "enum":
      return p.choices?.find((c) => c.value === value)?.label ?? String(value);
    case "distance":
      return `${mmValue(Number(value))} mm`;
    case "area":
      return number(1e12, " mm²");
    case "angle":
      return number(1, "°");
    case "ratio":
      return number(0.01, "%");
    case "time":
      return number(1e6, " ps");
    case "double":
      return number(1, "");
    default:
      return String(value);
  }
}

export interface ItemPropertiesDeps {
  client: CoreClient;
  /** null: a library to look at. */
  session: Pick<CollabSession, "edit" | "serverSeq" | "onChange"> | null;
  status(text: string): void;
  /** False: the values are there to read. */
  editable?(): boolean;
  /** What else can be done with the selection, under the panel's title. */
  actions?(): HTMLElement | null;
  /** The corner marked over the canvas is another one, or none. */
  redraw(): void;
}

export class ItemProperties {
  /** The selected items' ids, and the properties shown (tests read them). */
  kiids: string[] = [];
  shown: BoardProperty[] = [];
  /** Edit Corners: of a polygon or a zone. */
  readonly corners: CornersTable;
  /** The groups with an add row (Fields, Custom Properties). */
  private addable: string[] = [];
  /** The field or custom property being renamed (its label is an entry). */
  private renaming: string | null = null;
  private readonly body = document.createElement("div");
  private readonly menu: PopupMenu;
  private request = 0;
  /** What each entry's item has, or was last given: text that differs is still being typed. */
  private readonly applied = new WeakMap<HTMLInputElement, string>();

  constructor(
    private readonly deps: ItemPropertiesDeps,
    /** A disclosure (this browser remembers whether it's open), or an element that always shows them. */
    private readonly host: HTMLElement,
    menuHost: HTMLElement,
  ) {
    this.menu = new PopupMenu(menuHost);
    this.body.className = "item-properties";
    this.corners = new CornersTable({ client: deps.client, session: deps.session, status: deps.status, editable: () => this.editable, redraw: deps.redraw });
    host.append(this.body, this.corners.el);
    if (host instanceof HTMLDetailsElement) {
      host.addEventListener("toggle", () => {
        try {
          localStorage.setItem("sharedcopper.allProperties", host.open ? "1" : "");
        } catch {
          // storage blocked
        }
        if (host.open) void this.refresh();
      });
      try {
        host.open = localStorage.getItem("sharedcopper.allProperties") === "1";
      } catch {
        // storage blocked
      }
    }
    const { session } = deps;
    let seen = session?.serverSeq;
    session?.onChange(() => {
      if (session.serverSeq === seen) return;
      seen = session.serverSeq;
      void this.refresh();
    });
  }

  private get editable() {
    return !!this.deps.session && (this.deps.editable?.() ?? true);
  }

  select(kiids: string[]) {
    this.kiids = kiids;
    this.host.hidden = !kiids.length;
    void this.refresh();
  }

  open() {
    if (this.host instanceof HTMLDetailsElement) this.host.open = true;
  }

  /** Edit Corners…: the one selected item's table, in use. */
  async editCorners() {
    this.open();
    await this.corners.edit(this.kiids.length === 1 ? this.kiids[0] : null);
  }

  /** The properties again (a selection, an edit); not while the panel is closed. */
  async refresh() {
    const closed = this.host instanceof HTMLDetailsElement && !this.host.open;
    void this.corners.show(!closed && this.kiids.length === 1 ? this.kiids[0] : null);
    if (closed || !this.kiids.length) return;
    const request = ++this.request;
    const r = await this.deps.client.request("sharedcopper.edit.v1.Properties", { kiids: this.kiids });
    if (request !== this.request) return;
    const { editable } = this;
    this.shown = !r.ok ? [] : editable ? r.properties : r.properties.map((p) => ({ ...p, writeable: false }));
    this.addable = r.ok && editable ? (r.add ?? []) : [];
    this.render(r.ok ? r.description : (r.error ?? "Could not load properties."));
  }

  private render(title: string) {
    // (the field being typed in keeps its text and the focus)
    const focused = document.activeElement instanceof HTMLInputElement && this.body.contains(document.activeElement) ? document.activeElement.dataset.prop : undefined;
    const field = focused ? (document.activeElement as HTMLInputElement) : undefined;
    // (what was only looked at, or is applied already, follows the item: typed text is what differs from it)
    const typed = field && field.value !== this.applied.get(field) ? field.value : undefined;
    // (and what is selected in it: typing over a value that was selected replaces it still)
    const picked = field && { from: field.selectionStart, to: field.selectionEnd, all: field.selectionStart === 0 && field.selectionEnd === field.value.length };
    const out: HTMLElement[] = [Object.assign(document.createElement("div"), { className: "props-title", textContent: title })];
    const actions = this.deps.actions?.();
    if (actions) out.push(actions);
    let group = "";
    const groupEnd = () => {
      if (this.addable.includes(group)) out.push(this.addRow(group));
    };
    for (const p of this.shown) {
      if (p.group !== group) {
        groupEnd();
        group = p.group;
        out.push(Object.assign(document.createElement("div"), { className: "props-group", textContent: group }));
      }
      out.push(p.key && this.editable ? this.keyed(p) : this.row(p));
    }
    groupEnd();
    // (pcbnew's panel shows Custom Properties even without any, for its add button)
    for (const g of this.addable) {
      if (this.shown.some((p) => p.group === g)) continue;
      out.push(Object.assign(document.createElement("div"), { className: "props-group", textContent: g }), this.addRow(g));
    }
    this.body.replaceChildren(...out);
    if (focused) {
      const input = this.body.querySelector<HTMLInputElement>(`input[data-prop="${CSS.escape(focused)}"]`);
      if (input) {
        input.focus();
        if (typed !== undefined) input.value = typed;
        if (picked?.all) input.select();
        else if (picked && picked.from !== null) input.setSelectionRange(picked.from, picked.to);
      }
    }
  }

  async set(name: string, value: string | number | boolean | null) {
    const kiids = this.kiids;
    const r = await this.deps.session!.edit(() => this.deps.client.request("sharedcopper.edit.v1.SetProperties", { kiids, values: { [name]: value } }));
    if (!r.ok) this.deps.status(r.error ?? `Could not update ${name}.`);
    await this.refresh();
    return r;
  }

  /** Add, remove or rename a field or custom property on the selected items (one edit). */
  async key(action: PropertyKeyAction, name: string, newName?: string) {
    const kiids = this.kiids;
    const r = await this.deps.session!.edit(() => this.deps.client.request("sharedcopper.edit.v1.PropertyKey", { kiids, action, name, newName }));
    if (!r.ok) this.deps.status(r.error ?? "Could not apply the change.");
    await this.refresh();
    return r;
  }

  /** pcbnew's add button of a group (Add Field, Add Custom Property), with the new key's name typed first. */
  private addRow(group: string) {
    const field = group === "Fields";
    const row = document.createElement("div");
    row.className = "props-row props-add props-add-key";
    row.dataset.add = group;
    const box = document.createElement("div");
    box.className = "entry-box props-entry";
    const input = Object.assign(document.createElement("input"), { type: "text", placeholder: field ? "Field name" : "Property name", spellcheck: false, autocomplete: "off" });
    input.dataset.prop = `+${group}`;
    input.setAttribute("aria-label", field ? "New field name" : "New custom property name");
    box.append(input);
    const add = Object.assign(document.createElement("button"), { type: "button", textContent: field ? "Add Field" : "Add Custom Property" });
    const go = async () => {
      const name = input.value.trim();
      if (!name) {
        input.setAttribute("aria-invalid", "true");
        input.focus();
        return;
      }
      input.removeAttribute("aria-invalid");
      const r = await this.key(field ? "addField" : "addCustomProperty", name);
      if (r.ok) input.value = "";
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") void go();
      else if (e.key === "Escape") {
        input.value = "";
        input.blur();
      }
    });
    add.addEventListener("click", () => void go());
    row.append(box, add);
    return row;
  }

  /** A field or custom property's row: its value, and a menu to rename or remove it. */
  private keyed(p: BoardProperty) {
    const row = this.row(p);
    row.classList.add("props-field");
    const label = row.querySelector<HTMLElement>(".props-label");
    if (label && this.renaming === p.name) {
      const box = document.createElement("div");
      box.className = "entry-box props-entry";
      const input = Object.assign(document.createElement("input"), { type: "text", value: p.name, spellcheck: false, autocomplete: "off" });
      input.dataset.prop = `~${p.name}`;
      input.setAttribute("aria-label", `New name for ${p.name}`);
      box.append(input);
      let done = false;
      const finish = (save: boolean) => {
        if (done) return;
        done = true;
        this.renaming = null;
        const name = input.value.trim();
        if (save && name && name !== p.name) void this.key("rename", p.name, name);
        else void this.refresh();
      };
      input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(true);
        else if (e.key === "Escape") finish(false);
      });
      // (a re-render replaces the entry, keeping its text: that is no rename yet)
      input.addEventListener("blur", () => input.isConnected && finish(true));
      label.replaceWith(box);
      queueMicrotask(() => {
        input.focus();
        input.select();
      });
    }
    const more = Object.assign(document.createElement("button"), { type: "button", className: "props-key-btn", innerHTML: iconSvg("more") });
    more.setAttribute("aria-haspopup", "menu");
    more.setAttribute("aria-label", `${p.name}: rename or remove`);
    const field = p.group === "Fields";
    more.addEventListener("click", () => {
      const r = more.getBoundingClientRect();
      this.menu.open({
        at: { x: r.left, y: r.bottom },
        label: p.name,
        returnFocus: more,
        items: [
          { id: "rename", label: "Rename…" },
          { id: "remove", label: field ? "Remove Field" : "Remove Custom Property", danger: true },
        ],
        onChoose: (id) => {
          if (id === "rename") {
            this.renaming = p.name;
            void this.refresh();
          } else void this.key(field ? "removeField" : "removeCustomProperty", p.name);
        },
      });
    });
    row.append(more);
    return row;
  }

  private labelled(p: BoardProperty, control: HTMLElement, id?: string) {
    const row = document.createElement("div");
    row.className = "props-row";
    row.dataset.property = p.name;
    const label = document.createElement(id ? "label" : "span");
    label.className = "props-label";
    label.textContent = p.name;
    if (id && label instanceof HTMLLabelElement) label.htmlFor = id;
    row.append(label, control);
    return row;
  }

  private entry(p: BoardProperty, text: string, unit: string, read: (s: string) => string | number | null | undefined) {
    const box = document.createElement("div");
    box.className = "entry-box props-entry";
    const input = document.createElement("input");
    input.type = "text";
    input.id = `item-prop-${++ids}`;
    input.dataset.prop = p.name;
    input.value = text;
    input.placeholder = p.mixed ? "Mixed" : p.optional ? "Default" : "";
    input.spellcheck = false;
    input.autocomplete = "off";
    input.readOnly = !p.writeable;
    this.applied.set(input, text);
    const commit = () => {
      if (input.readOnly || input.value === this.applied.get(input)) return;
      const value = input.value.trim() === "" && p.optional ? null : read(input.value);
      if (value === undefined) {
        input.setAttribute("aria-invalid", "true");
        return;
      }
      input.removeAttribute("aria-invalid");
      this.applied.set(input, input.value);
      void this.set(p.name, value);
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") commit();
      else if (e.key === "Escape") {
        input.value = this.applied.get(input) ?? "";
        input.blur();
      }
    });
    input.addEventListener("blur", commit);
    box.append(input);
    if (unit) box.append(Object.assign(document.createElement("span"), { className: "unit", textContent: unit }));
    return this.labelled(p, box, input.id);
  }

  private row(p: BoardProperty): HTMLElement {
    const value = p.mixed || p.value === null || p.value === undefined ? undefined : p.value;
    const number = (scale: number, integer: boolean) => (s: string) => {
      const v = Number(s.trim().replace(",", "."));
      if (!Number.isFinite(v)) return undefined;
      return integer ? Math.round(v * scale) : +(v * scale).toPrecision(12);
    };
    const shownNumber = (scale: number) => (value === undefined ? "" : String(+(Number(value) / scale).toFixed(4)));
    switch (p.type) {
      case "bool": {
        const sw = new Switch(p.mixed ? `${p.name} (Mixed)` : p.name, value === true, (on) => void this.set(p.name, on));
        sw.el.disabled = !p.writeable;
        const row = document.createElement("div");
        row.className = "props-row props-switch";
        row.dataset.property = p.name;
        row.append(sw.el);
        return row;
      }
      case "enum": {
        const choices = p.choices ?? [];
        if (choices.length <= 5) {
          const seg = new Segmented<string>(
            p.name,
            choices.map((c) => [String(c.value), c.label]),
            value === undefined ? "" : String(value),
            (v) => void this.set(p.name, Number(v)),
          );
          seg.el.classList.add("compact", "wrap");
          if (!p.writeable) for (const c of choices) seg.disable(String(c.value), true);
          return this.labelled(p, seg.el);
        }
        const label = value === undefined ? "Mixed" : (choices.find((c) => c.value === value)?.label ?? String(value));
        const b = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn", textContent: label, disabled: !p.writeable });
        b.setAttribute("aria-haspopup", "menu");
        b.setAttribute("aria-label", `${p.name}: ${label}`);
        b.addEventListener("click", () => {
          const r = b.getBoundingClientRect();
          this.menu.open({
            at: { x: r.left, y: r.bottom },
            label: p.name,
            items: choices.map((c) => ({ id: String(c.value), label: c.label || "<no net>" })),
            returnFocus: b,
            onChoose: (id) => void this.set(p.name, Number(id)),
          });
        });
        return this.labelled(p, b);
      }
      case "distance":
        return this.entry(p, value === undefined ? "" : mmValue(Number(value)), "mm", (s) => parseLength(s) ?? undefined);
      case "area":
        return this.entry(p, shownNumber(1e12), "mm²", number(1e12, true));
      case "angle":
        return this.entry(p, shownNumber(1), "°", number(1, false));
      case "ratio":
        return this.entry(p, shownNumber(0.01), "%", number(0.01, false));
      case "time":
        // (KiCad's time unit is the attosecond: pcbIUScale.IU_PER_PS)
        return this.entry(p, shownNumber(1e6), "ps", number(1e6, true));
      case "int":
        return this.entry(p, value === undefined ? "" : String(value), "", number(1, true));
      case "double":
        return this.entry(p, shownNumber(1), "", number(1, false));
      default:
        return this.entry(p, value === undefined ? "" : String(value), "", (s) => s);
    }
  }
}
