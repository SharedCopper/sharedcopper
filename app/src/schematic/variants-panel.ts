// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad 10's design variants as a dock panel: the project's variants with their descriptions (eeschema's
// Variants menu and the Symbol Fields Table's variant list: add, rename, copy, describe, delete), and the
// variant this person views and edits. The variant set is the project's: every change is one edit of the
// schematic's collaboration session (the symbols it changes and the project's variant list,
// core-harness/src/sch_symbol_edits.h). Which variant is shown is this browser's own (eeschema keeps it
// per window): DNP and exclude flags and field values set while a variant is shown go into that variant.
// The choice is remembered per project.

import type { CoreClient } from "../client";
import { Segmented } from "../collab/controls";
import { PopupMenu } from "../collab/menu";
import type { CollabSession } from "../collab/session";
import { keyed } from "../keys/controls";
import type { EditResult, SchVariantEditRequest, SchVariants } from "../protocol";
import { group, panelFrame } from "./update-panel";
import { reveal } from "../phone-panes";

export interface VariantsDeps {
  core: CoreClient;
  schematic: CollabSession;
  /** The project's id (the remembered variant is per project). */
  project: string;
  /** The variant shown changed (the Symbol Fields Table and other views follow). */
  onCurrent(name: string): void;
  onMessage(text: string): void;
}

/** KiCad's name for the default variant in its lists. */
export const DEFAULT_VARIANT = "<Default>";

let ids = 0;

function button(label: string, run: () => void, className = "") {
  const b = Object.assign(document.createElement("button"), { type: "button", textContent: label, className });
  b.addEventListener("click", run);
  return b;
}

function entry(label: string, value = "") {
  const row = document.createElement("div");
  row.className = "entry";
  const id = `variant-${++ids}`;
  const l = Object.assign(document.createElement("label"), { htmlFor: id, textContent: label });
  const input = Object.assign(document.createElement("input"), { id, type: "text", autocomplete: "off", spellcheck: false, value });
  input.addEventListener("keydown", (e) => e.stopPropagation());
  const box = document.createElement("div");
  box.className = "entry-box";
  box.append(input);
  row.append(l, box);
  return { row, input };
}

export class VariantsPanel {
  /** The project's variants and the one shown (tests read it). */
  state: SchVariants = { ok: true, variants: [], current: "" };
  private readonly viewing: HTMLDivElement;
  private readonly list: HTMLUListElement;
  private readonly form: HTMLDivElement;
  private readonly status: HTMLDivElement;
  private readonly menu: PopupMenu;
  private readonly key: string;

  constructor(
    private readonly deps: VariantsDeps,
    private readonly host: HTMLElement,
    menuHost: HTMLElement,
  ) {
    this.key = `sharedcopper.variant.${deps.project}`;
    this.menu = new PopupMenu(menuHost);
    const head = panelFrame(host, "sch-variants", "Design Variants", () => this.hide(), "variants");
    this.viewing = document.createElement("div");
    this.list = document.createElement("ul");
    this.list.className = "variant-list";
    this.list.setAttribute("aria-label", "Variants");
    this.form = document.createElement("div");
    this.form.className = "dlg-note variant-form";
    this.form.hidden = true;
    this.status = document.createElement("div");
    this.status.className = "dlg-note";
    this.status.setAttribute("role", "status");
    const actions = document.createElement("div");
    actions.className = "props-actions";
    actions.append(button("Add Variant…", () => this.askName("add")));
    host.append(head, group("Showing", this.viewing), group("Variants", this.list, actions), this.form, this.status);
    host.hidden = true;
  }

  get shown() {
    return !this.host.hidden;
  }

  hide() {
    this.host.hidden = true;
  }

  async show() {
    this.host.hidden = false;
    await this.refresh();
    reveal(this.host);
  }

  toggle() {
    return this.shown ? this.hide() : this.show();
  }

  /** The variant this browser showed last time, shown again (when the project still has it). */
  async restore() {
    let name = "";
    try {
      name = localStorage.getItem(this.key) ?? "";
    } catch {
      // (no storage: the default variant)
    }
    this.state = await this.deps.core.request("sharedcopper.schvariant.v1.List", {});
    if (name && this.state.variants.some((v) => v.name === name)) await this.setCurrent(name, false);
  }

  /** Read the variants again (someone's edit may have changed them). */
  async refresh() {
    const before = this.state.current;
    this.state = await this.deps.core.request("sharedcopper.schvariant.v1.List", {});
    // A variant someone removed or renamed while it was shown: the default is shown (KiCad's rule)
    if (before !== this.state.current) {
      this.deps.onCurrent(this.state.current);
      if (before) this.status.textContent = `Variant "${before}" was removed or renamed. Showing the default variant.`;
    }
    this.render();
  }

  /** Show and edit this variant ("" the default): this browser only. */
  async setCurrent(name: string, remember = true) {
    const r = await this.deps.core.request("sharedcopper.schvariant.v1.SetCurrent", { name });
    if (!r.ok) {
      this.status.textContent = r.error ?? "";
      return r;
    }
    this.state = r;
    if (remember) {
      try {
        localStorage.setItem(this.key, name);
      } catch {
        // (not remembered)
      }
    }
    this.deps.onCurrent(name);
    this.render();
    return r;
  }

  /** One of the project's variant changes (one edit). */
  async edit(request: SchVariantEditRequest) {
    let res: EditResult & Partial<SchVariants> = { ok: false, ops: [] };
    const r = await this.deps.schematic.edit(async () => {
      res = await this.deps.core.request("sharedcopper.schvariant.v1.Edit", request);
      return res;
    });
    if (!r.ok) {
      this.status.textContent = r.error ?? "The variant could not be changed.";
      return r;
    }
    this.status.textContent = "";
    await this.refresh();
    return r;
  }

  private render() {
    const names = ["", ...this.state.variants.map((v) => v.name)];
    const label = (n: string) => n || DEFAULT_VARIANT;
    if (names.length <= 5) {
      const seg = new Segmented<string>("Variant shown", names.map((n) => [n, label(n)]), this.state.current, (n) => void this.setCurrent(n));
      seg.el.classList.add("wrap");
      keyed(seg.el, "sch.variant");
      this.viewing.replaceChildren(seg.el);
    } else {
      const b = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn", textContent: label(this.state.current) });
      b.setAttribute("aria-haspopup", "menu");
      b.setAttribute("aria-label", `Variant shown: ${label(this.state.current)}`);
      b.addEventListener("click", () => {
        const r = b.getBoundingClientRect();
        this.menu.open({
          at: { x: r.left, y: r.bottom },
          label: "Variant shown",
          items: names.map((n) => ({ id: n || DEFAULT_VARIANT, label: label(n) })),
          onChoose: (id) => void this.setCurrent(id === DEFAULT_VARIANT ? "" : id),
        });
      });
      this.viewing.replaceChildren(b);
    }
    this.list.replaceChildren(
      ...this.state.variants.map((v) => {
        const li = document.createElement("li");
        li.dataset.variant = v.name;
        const text = document.createElement("div");
        text.className = "variant-text";
        text.append(Object.assign(document.createElement("strong"), { textContent: v.name }));
        if (v.description) text.append(Object.assign(document.createElement("span"), { textContent: v.description }));
        const acts = document.createElement("div");
        acts.className = "props-actions";
        acts.append(
          button("Rename…", () => this.askName("rename", v.name)),
          button("Copy…", () => this.askName("copy", v.name)),
          button("Edit Description…", () => this.askDescription(v.name, v.description ?? "")),
          button("Delete…", () => this.askDelete(v.name)),
        );
        li.append(text, acts);
        return li;
      }),
    );
    if (!this.state.variants.length) {
      this.list.append(Object.assign(document.createElement("li"), { className: "dlg-note", textContent: "No design variants yet." }));
    }
  }

  // ---- Inline forms (no native dialogs)

  private ask(question: string, fields: HTMLElement[], yes: string, run: () => void) {
    this.form.replaceChildren(Object.assign(document.createElement("span"), { textContent: question }), ...fields);
    const actions = document.createElement("div");
    actions.className = "dlg-actions";
    actions.append(
      button("Cancel", () => (this.form.hidden = true)),
      button(yes, () => {
        this.form.hidden = true;
        run();
      }, "primary-btn"),
    );
    this.form.append(actions);
    this.form.hidden = false;
    (this.form.querySelector("input") ?? actions.lastElementChild as HTMLElement | null)?.focus();
  }

  private askName(action: "add" | "rename" | "copy", from = "") {
    const name = entry(action === "add" ? "Name" : "New name");
    const desc = entry("Description");
    const fields = action === "rename" ? [name.row] : [name.row, desc.row];
    const question = action === "add" ? "Add a design variant:" : action === "rename" ? `Rename "${from}" to:` : `Copy "${from}" to:`;
    const yes = action === "add" ? "Add Variant" : action === "rename" ? "Rename" : "Copy";
    this.ask(question, fields, yes, () => {
      const n = name.input.value.trim();
      if (!n) {
        this.status.textContent = "Enter a variant name.";
        return;
      }
      const request: SchVariantEditRequest =
        action === "add" ? { action, name: n } : { action, name: from, newName: n };
      if (action !== "rename" && desc.input.value.trim()) request.description = desc.input.value.trim();
      void this.edit(request);
    });
  }

  private askDescription(name: string, now: string) {
    const desc = entry("Description", now);
    this.ask(`Description for "${name}":`, [desc.row], "Save", () => void this.edit({ action: "describe", name, description: desc.input.value.trim() }));
  }

  private askDelete(name: string) {
    this.ask(`Delete "${name}"? All field values and attribute overrides for this variant will be removed.`, [], "Delete Variant", () =>
      void this.edit({ action: "delete", name }),
    );
  }
}
