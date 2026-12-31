// SPDX-License-Identifier: AGPL-3.0-or-later
//
// eeschema's selection filter (PANEL_SCH_SELECTION_FILTER, its boxes in its order) as chips. They
// configure eeschema's selection tool in the core (SCH_SELECTION_TOOL::itemPassesFilter, through
// core-harness/src/sch_selection.h), which applies the filter to clicks and selection boxes. As in
// eeschema: "All items" sets every box but "Locked items", and a click whose items the filter took
// flashes their boxes.

import type { CoreClient } from "../client";
import type { CommandId } from "../keys/commands";
import { keyed } from "../keys/controls";

const LABELS: [string, string][] = [
  ["ruleAreas", "Rule Areas"],
  ["symbols", "Symbols"],
  ["pins", "Pins"],
  ["wires", "Wires"],
  ["labels", "Labels"],
  ["graphics", "Graphics"],
  ["images", "Images"],
  ["text", "Text"],
  ["otherItems", "Other items"],
  ["lockedItems", "Locked items"],
];

const TYPES = LABELS.map(([c]) => c).filter((c) => c !== "lockedItems");

export class SchematicFilterPanel {
  filter: Record<string, boolean> = {};
  private readonly chips = new Map<string, HTMLButtonElement>();

  constructor(
    private readonly core: CoreClient,
    private readonly root: HTMLElement,
  ) {}

  async init() {
    await this.refresh();
    this.render();
  }

  /** The filter as the core's selection tool has it (none until the schematic's viewer exists). */
  async refresh() {
    const r = await this.core.request("sharedcopper.schselect.v1.Configure", {});
    if (r.filter) this.filter = r.filter;
    this.sync();
    return !!r.filter;
  }

  async set(change: Record<string, boolean>) {
    const r = await this.core.request("sharedcopper.schselect.v1.Configure", { filter: change });
    this.filter = r.filter ?? this.filter;
    this.sync();
  }

  /** A box clicked: flip it from the core's state (which the page may not have seen yet). */
  private async toggle(change: (filter: Record<string, boolean>) => Record<string, boolean>) {
    if (!Object.keys(this.filter).length && !(await this.refresh())) return;
    await this.set(change(this.filter));
  }

  /** Flash the boxes that took everything under a click (as eeschema's panel does). */
  flash(categories: string[]) {
    for (const c of categories) {
      const chip = this.chips.get(c);
      if (!chip) continue;
      chip.classList.remove("flash");
      void chip.offsetWidth; // restart the animation
      chip.classList.add("flash");
    }
  }

  private render() {
    this.chips.clear();
    const chip = (id: string, label: string) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      b.setAttribute("role", "checkbox");
      b.textContent = label;
      b.dataset.category = id;
      keyed(b, `sch.filter.${id}` as CommandId);
      b.addEventListener("animationend", () => b.classList.remove("flash"));
      this.chips.set(id, b);
      return b;
    };
    const all = chip("all", "All items");
    all.addEventListener("click", () =>
      void this.toggle((f) => {
        const on = !TYPES.every((c) => f[c]);
        return Object.fromEntries(TYPES.map((c) => [c, on]));
      }),
    );
    const boxes = LABELS.map(([c, label]) => {
      const b = chip(c, label);
      b.addEventListener("click", () => void this.toggle((f) => ({ [c]: !f[c] })));
      return b;
    });
    this.root.replaceChildren(all, ...boxes);
    this.sync();
  }

  private sync() {
    for (const [c, b] of this.chips) {
      if (c === "all") {
        const n = TYPES.filter((k) => this.filter[k]).length;
        b.setAttribute("aria-checked", n === TYPES.length ? "true" : n === 0 ? "false" : "mixed");
      } else {
        b.setAttribute("aria-checked", String(!!this.filter[c]));
      }
    }
  }
}
