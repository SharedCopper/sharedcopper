// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's bulk edits (Edit and Tools menus; here the ⋯ menu), on the core's bulk_edit.h: Remove Unused Pads, Swap
// Layers, and Global Deletions. Each is one op group and one undo step. Unlike pcbnew's dialogs, they say how many items
// an edit would change, with every choice (a dry run).

import type { CoreClient } from "../client";
import type { HelpTopic } from "../help";
import type { DeletableItems, EditResult, LayerInfo } from "../protocol";
import { row, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import { PopupMenu, type MenuItem } from "./menu";
import type { CollabSession } from "./session";

export interface BulkEditDeps {
  client: CoreClient;
  session: CollabSession;
  status(text: string): void;
  selection(): string[];
  layers(): LayerInfo[];
}

type Counted = EditResult & { count?: number; left?: number };

export const items = (n: number, one = "item", many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = "") => Object.assign(document.createElement(tag), { className, textContent: text });

/** A dialog whose edit can be counted before it is made. */
export abstract class BulkDialog {
  protected readonly shell: DialogShell;
  protected readonly note = el("p", "dlg-note bulk-count");
  protected readonly menu: PopupMenu;
  private asked = 0;

  constructor(
    id: string,
    title: string,
    protected readonly deps: BulkEditDeps,
    help: HelpTopic = "bulkEdits",
  ) {
    this.shell = new DialogShell(id, title, title, () => this.submit(), help);
    this.shell.dialog.classList.add("bulk-edit-dialog");
    this.note.setAttribute("role", "status");
    const menuHost = el("div", "tg-menu-host");
    this.shell.dialog.append(menuHost);
    this.menu = new PopupMenu(menuHost);
  }

  get shown() {
    return this.shell.dialog.open;
  }

  open() {
    this.note.textContent = "";
    this.shell.body.replaceChildren(...this.controls(), this.note);
    void this.recount();
    this.shell.open();
  }

  protected abstract controls(): HTMLElement[];
  /** Ask what the edit would do, and say so. */
  protected abstract count(): Promise<() => void>;
  protected abstract submit(): Promise<boolean>;

  /** A choice changed: count again. */
  protected async recount() {
    const asked = ++this.asked;
    this.shell.error.textContent = "";
    this.shell.ok.disabled = true;
    const show = await this.count();
    if (asked === this.asked) show();
  }

  /** The edit; false: it failed, and the dialog says why. */
  protected async edit(fn: () => Promise<Counted>, done: (n: number) => string) {
    let count = 0;
    const r = await this.deps.session.edit(async () => {
      const res = await fn();
      count = res.count ?? 0;
      return res;
    });
    if (!r.ok) {
      this.shell.error.textContent = r.error ?? "The board couldn't be changed.";
      return false;
    }
    this.deps.status(done(count));
    return true;
  }

  protected switch(label: string, on: boolean, set: (on: boolean) => void, id: string) {
    const s = new Switch(label, on, (v) => {
      set(v);
      void this.recount();
    });
    s.el.dataset.option = id;
    return s;
  }

  /** A button that opens a menu of choices. */
  protected chooser(label: string, text: string, choices: () => MenuItem[], onChoose: (id: string) => void) {
    const b = Object.assign(el("button", "props-menu-btn"), { type: "button" });
    b.setAttribute("aria-haspopup", "menu");
    const say = (t: string) => {
      b.textContent = t;
      b.setAttribute("aria-label", `${label}: ${t}`);
    };
    say(text);
    b.addEventListener("click", () => {
      const r = b.getBoundingClientRect();
      this.menu.open({ at: { x: r.left, y: r.bottom }, label, items: choices(), returnFocus: b, onChoose });
    });
    return { el: b, say };
  }
}

/** Remove Unused Pads (DIALOG_UNUSED_PAD_LAYERS): the rings of plated holes and vias where nothing connects to them. */
export class UnusedPadsDialog extends BulkDialog {
  private readonly state = { pads: true, vias: true, keepOutside: true };
  private selectedOnly = false;
  private readonly restore = Object.assign(el("button", "", "Restore All Pads"), { type: "button" });

  constructor(deps: BulkEditDeps) {
    super("unused-pads", "Remove Unused Pads", deps);
    this.shell.cancel.after(this.restore);
    this.restore.addEventListener("click", async () => {
      if (await this.apply(true)) this.shell.dialog.close("ok");
    });
  }

  protected controls() {
    const { state } = this;
    this.selectedOnly = false;
    return [
      el("p", "dlg-note", "Removes the copper rings of plated holes and vias on layers where nothing connects to them. That leaves more room for tracks and zones."),
      this.switch("Pads", state.pads, (on) => (state.pads = on), "pads").el,
      this.switch("Vias", state.vias, (on) => (state.vias = on), "vias").el,
      this.switch("Keep pads on the outer layers", state.keepOutside, (on) => (state.keepOutside = on), "keepOutside").el,
      ...(this.deps.selection().length ? [this.switch("Selected items only", false, (on) => (this.selectedOnly = on), "selected").el] : []),
    ];
  }

  private request(restore: boolean, dryRun: boolean) {
    return this.deps.client.request("sharedcopper.edit.v1.RemoveUnusedPads", {
      ...this.state,
      restore,
      dryRun,
      ...(this.selectedOnly ? { selected: this.deps.selection() } : {}),
    });
  }

  protected async count() {
    const [remove, restore] = await Promise.all([this.request(false, true), this.request(true, true)]);
    return () => {
      const n = remove.count ?? 0;
      this.note.textContent = n ? `${items(n, "pad or via", "pads or vias")} will change.` : "Nothing to remove.";
      this.shell.ok.disabled = !n;
      this.restore.disabled = !restore.count;
    };
  }

  private apply(restore: boolean) {
    return this.edit(
      () => this.request(restore, false),
      (n) => `${restore ? "Restored" : "Removed"} unused pads: ${items(n, "pad or via", "pads or vias")} changed.`,
    );
  }

  protected submit() {
    return this.apply(false);
  }
}

/** Swap Layers (GLOBAL_EDIT_TOOL::SwapLayers()): what is on a copper layer goes to another one. */
export class SwapLayersDialog extends BulkDialog {
  /** Where each copper layer's items go. */
  private to = new Map<number, number>();

  constructor(deps: BulkEditDeps) {
    super("swap-layers", "Swap Layers", deps);
  }

  protected controls() {
    const copper = this.deps.layers().filter((l) => l.kind === "copper");
    const name = (id: number) => copper.find((l) => l.id === id)?.name ?? String(id);
    this.to = new Map(copper.map((l) => [l.id, l.id]));
    const rows = new Map<number, (text: string) => void>();
    const set = (from: number, to: number) => {
      this.to.set(from, to);
      rows.get(from)!(name(to));
    };
    const list = el("div", "swap-layers");
    list.append(el("span", "swap-head", "Items on"), el("span", "swap-head", "Go to"));
    for (const l of copper) {
      const choose = this.chooser(
        `Items on ${l.name} go to`,
        l.name,
        () => copper.map((o) => ({ id: String(o.id), label: o.name, checked: this.to.get(l.id) === o.id })),
        (id) => {
          const target = Number(id);
          const was = this.to.get(l.id)!;
          set(l.id, target);
          // A swap, as long as the other layer's items were to stay (choose it for itself to have both on one layer)
          if (target !== l.id && this.to.get(target) === target) set(target, was);
          void this.recount();
        },
      );
      choose.el.dataset.layer = String(l.id);
      rows.set(l.id, choose.say);
      const from = el("span", "swap-from", l.name);
      const swatch = el("span", "swap-swatch");
      swatch.style.background = l.color;
      from.prepend(swatch);
      list.append(from, choose.el);
    }
    return [el("p", "dlg-note", "Moves tracks, zones, graphics, text, blind and buried vias, and microvias. Footprints and through vias stay as they are."), list];
  }

  private request(dryRun: boolean) {
    return this.deps.client.request("sharedcopper.edit.v1.SwapLayers", { dryRun, layers: [...this.to].filter(([from, to]) => from !== to) });
  }

  protected async count() {
    const { count = 0 } = await this.request(true);
    return () => {
      const targets = [...this.to.values()];
      const name = (id: number) => this.deps.layers().find((l) => l.id === id)?.name;
      const both = targets.find((t, i) => targets.indexOf(t) !== i);
      const moved = [...this.to].some(([from, to]) => from !== to);
      this.note.textContent = !moved ? "" : `${count ? `${items(count)} will move.` : "Nothing on these layers to move."}${both === undefined ? "" : ` More than one layer's items end up on ${name(both)}.`}`;
      this.shell.ok.disabled = !count;
    };
  }

  protected submit() {
    return this.edit(
      () => this.request(false),
      (n) => `Swapped layers: ${items(n)} moved.`,
    );
  }
}

const DELETABLE: [DeletableItems, string][] = [
  ["tracks", "Tracks"],
  ["vias", "Vias"],
  ["zones", "Zones"],
  ["teardrops", "Teardrops"],
  ["footprints", "Footprints"],
  ["graphics", "Graphics"],
  ["outline", "Board outline"],
  ["text", "Text"],
];

/** Global Deletions (DIALOG_GLOBAL_DELETION). It opens with nothing chosen, as pcbnew's does. */
export class GlobalDeletionsDialog extends BulkDialog {
  private what = new Set<DeletableItems>();
  private everything = false;
  private locked = false;
  private layer: number | null = null;

  constructor(deps: BulkEditDeps) {
    super("global-deletions", "Global Deletions", deps);
    this.shell.ok.className = "danger-btn";
  }

  protected controls() {
    this.what.clear();
    this.everything = this.locked = false;
    this.layer = null;
    const kinds = el("div", "bulk-kinds");
    const switches = DELETABLE.map(([kind, label]) => this.switch(label, false, (on) => void (on ? this.what.add(kind) : this.what.delete(kind)), kind));
    kinds.append(...switches.map((s) => s.el));
    const every = this.switch(
      "Everything on the board",
      false,
      (on) => {
        this.everything = on;
        for (const s of switches) s.el.disabled = on;
      },
      "everything",
    );
    const layers = this.deps.layers().filter((l) => l.kind !== "object");
    const choose = this.chooser(
      "On",
      "All layers",
      () => [{ id: "", label: "All layers", checked: this.layer === null }, "separator", ...layers.map((l) => ({ id: String(l.id), label: l.name, checked: this.layer === l.id }))],
      (id) => {
        this.layer = id === "" ? null : Number(id);
        choose.say(layers.find((l) => l.id === this.layer)?.name ?? "All layers");
        void this.recount();
      },
    );
    return [kinds, every.el, row(el("span", "", "On"), choose.el), this.switch("Locked items too", false, (on) => (this.locked = on), "locked").el];
  }

  private request(dryRun: boolean) {
    const { everything, locked, layer } = this;
    return this.deps.client.request("sharedcopper.edit.v1.GlobalDeletions", { dryRun, what: [...this.what], everything, locked, ...(layer === null ? {} : { layer }) });
  }

  protected async count() {
    const { count = 0, left = 0 } = await this.request(true);
    return () => {
      this.note.textContent =
        !this.what.size && !this.everything ? "Choose what to delete." : `${count ? "" : "Nothing to delete. "}${left ? `${items(left, "locked item")} will stay.` : ""}`.trim();
      this.shell.ok.disabled = !count;
      this.shell.ok.textContent = count ? `Delete ${items(count, "Item")}` : "Delete";
    };
  }

  protected submit() {
    return this.edit(
      () => this.request(false),
      (n) => `Deleted ${items(n)}.`,
    );
  }
}
