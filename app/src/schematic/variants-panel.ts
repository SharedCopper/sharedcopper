// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad 10's design variants as a dock panel, for a schematic and for a board: the variants with their descriptions
// (eeschema's Variants menu and the Symbol Fields Table's variant list: add, rename, copy, describe, delete), and the
// variant this person views and edits. The set of variants is the design's: every change is one edit of its collaboration
// session (core-harness/src/sch_symbol_edits.h, board_variants.h). Which variant is shown is this browser's own (eeschema
// keeps it per window): DNP and exclude flags and field values set while a variant is shown go into that variant. The
// choice is remembered per design. In a project the two panels show the same one (link()), and the board's variants come
// from the schematic.

import type { CollabSession } from "../collab/session";
import { variantPicker } from "../collab/variant-picker";
import type { CommandId } from "../keys/commands";
import type { DesignVariantEditRequest, DesignVariants, EditResult } from "../protocol";
import { group, panelFrame } from "./update-panel";
import { reveal } from "../phone-panes";

export interface VariantsDeps {
  /** The panel's id. */
  id: string;
  session: CollabSession;
  list(): Promise<DesignVariants>;
  show(name: string): Promise<DesignVariants>;
  change(request: DesignVariantEditRequest): Promise<EditResult & Partial<DesignVariants>>;
  /** Its guide topic (help.ts). */
  help: "variants" | "boardVariants";
  /** A project's board: opens Update PCB from Schematic. */
  update?(): void;
  /** The key that shows the next variant. */
  cmd?: CommandId;
  /** The design's id (the remembered variant is per design). */
  design: string;
  /** Another variant is shown: the views that show its values follow. */
  onCurrent(name: string): void;
}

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
  /** The design's variants and the one shown (tests read it). */
  state: DesignVariants = { ok: true, variants: [], current: "" };
  private readonly viewing: HTMLDivElement;
  private readonly list: HTMLUListElement;
  private readonly form: HTMLDivElement;
  private readonly status: HTMLDivElement;
  private readonly actions: HTMLDivElement;
  private readonly note: HTMLParagraphElement;
  private readonly showing: HTMLElement;
  private readonly key: string;
  /** The variant to show, once the design has it. */
  private wanted = "";
  /** The panel of the project's other document, which shows the same variant. */
  private other: VariantsPanel | null = null;
  /** The variants are changed in the schematic. */
  private follows = false;

  constructor(
    private readonly deps: VariantsDeps,
    private readonly host: HTMLElement,
  ) {
    this.key = `sharedcopper.variant.${deps.design}`;
    const head = panelFrame(host, deps.id, "Design Variants", () => this.hide(), deps.help);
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
    this.actions = document.createElement("div");
    this.actions.className = "props-actions";
    this.actions.append(button("Add Variant…", () => this.askName("add")));
    this.note = Object.assign(document.createElement("p"), { className: "dlg-note", hidden: true });
    this.note.textContent = "Manage variants in the schematic. Update PCB from Schematic brings them here.";
    this.showing = group("Showing", this.viewing);
    host.append(head, this.showing, group("Variants", this.list, this.note, this.actions), this.form, this.status);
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

  /** In a project, the board's panel follows the schematic's: one variant is shown, and the schematic's are the ones to change. */
  link(schematic: VariantsPanel) {
    this.other = schematic;
    schematic.other = this;
    this.follows = true;
    this.actions.hidden = true;
    this.form.hidden = true;
    return this.follow(schematic.wanted);
  }

  /** The variant this browser showed last time, shown again (when the design still has it). */
  async restore() {
    try {
      this.wanted = localStorage.getItem(this.key) ?? "";
    } catch {
      // (no storage: the default variant)
    }
    this.state = await this.deps.list();
    if (!this.has(this.wanted)) this.wanted = "";
    if (this.wanted) await this.refresh();
  }

  private has(name: string) {
    return !name || this.state.variants.some((v) => v.name === name);
  }

  /** Read the variants again (someone's edit may have changed them). */
  async refresh() {
    const before = this.state.current;
    this.state = await this.deps.list();
    if (this.state.current !== this.wanted && this.has(this.wanted)) this.state = await this.deps.show(this.wanted);
    if (before !== this.state.current) this.deps.onCurrent(this.state.current);
    this.render();
  }

  /** Show and edit this variant ("" the default): this browser only. */
  async setCurrent(name: string) {
    const r = await this.deps.show(name);
    if (!r.ok) {
      this.status.textContent = r.error ?? "";
      return r;
    }
    const another = this.state.current !== r.current;
    this.state = r;
    this.want(name);
    if (another) this.deps.onCurrent(r.current);
    this.render();
    await this.other?.follow(name);
    return r;
  }

  /** The project's other document shows @a name: so does this one, if it has it. */
  private follow(name: string) {
    this.wanted = name;
    return this.refresh();
  }

  private want(name: string) {
    this.wanted = name;
    try {
      localStorage.setItem(this.key, name);
    } catch {
      // (not remembered)
    }
  }

  /** One of the design's variant changes (one edit). */
  async edit(request: DesignVariantEditRequest) {
    let res: EditResult & Partial<DesignVariants> = { ok: false, ops: [] };
    const r = await this.deps.session.edit(async () => {
      res = await this.deps.change(request);
      return res;
    });
    if (!r.ok) {
      this.status.textContent = r.error ?? "The variant could not be changed.";
      return r;
    }
    this.status.textContent = "";
    // (The one shown may have another name now, or be gone)
    if (res.current !== undefined && res.current !== this.state.current) {
      this.want(res.current);
      await this.other?.follow(res.current);
    }
    await this.refresh();
    return r;
  }

  private render() {
    const { variants, current } = this.state;
    const focused = this.viewing.contains(document.activeElement);
    this.viewing.replaceChildren(...(variants.length ? [variantPicker("Variant shown", variants, current, (name) => void this.setCurrent(name), { cmd: this.deps.cmd })] : []));
    if (focused) this.viewing.querySelector<HTMLElement>('[aria-checked="true"], .props-menu-btn')?.focus();
    const missing = !this.has(this.wanted);
    this.showing.hidden = !variants.length && !missing;
    // (The button for the update says it already)
    this.note.hidden = !this.follows || missing;
    if (missing) {
      this.viewing.append(
        Object.assign(document.createElement("p"), {
          className: "dlg-note",
          textContent: this.follows
            ? `The board doesn't have "${this.wanted}" yet. Showing <Default> instead.`
            : `Variant "${this.wanted}" was removed or renamed. Showing <Default> instead.`,
        }),
      );
      if (this.follows && this.deps.update) {
        const actions = document.createElement("div");
        actions.className = "props-actions";
        actions.append(button("Update PCB from Schematic…", this.deps.update));
        this.viewing.append(actions);
      }
    }
    this.list.replaceChildren(
      ...this.state.variants.map((v) => {
        const li = document.createElement("li");
        li.dataset.variant = v.name;
        const text = document.createElement("div");
        text.className = "variant-text";
        text.append(Object.assign(document.createElement("strong"), { textContent: v.name }));
        if (v.description) text.append(Object.assign(document.createElement("span"), { textContent: v.description }));
        li.append(text);
        if (this.follows) return li;
        const acts = document.createElement("div");
        acts.className = "props-actions";
        acts.append(
          button("Rename…", () => this.askName("rename", v.name)),
          button("Copy…", () => this.askName("copy", v.name)),
          button("Edit Description…", () => this.askDescription(v.name, v.description ?? "")),
          button("Delete…", () => this.askDelete(v.name)),
        );
        li.append(acts);
        return li;
      }),
    );
    if (!this.state.variants.length) {
      this.list.append(Object.assign(document.createElement("li"), { className: "dlg-note", textContent: this.follows ? "None on the board yet." : "No design variants yet." }));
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
      const request: DesignVariantEditRequest =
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
