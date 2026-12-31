// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A grid size of one's own (pcbnew's Edit Grids): its spacing across and down, and the sizes made before, to take
// them out of the list again (grids.ts keeps them).

import { customGrids, forgetGrid, gridKey, gridLabel, MAX_GRID, MIN_GRID, type GridSize } from "../grids";
import { Entry } from "./controls";
import { DialogShell } from "./dialog-shell";

export class CustomGridDialog {
  private readonly shell: DialogShell;
  private readonly x = new Entry("Horizontal spacing", "length", 0);
  private readonly y = new Entry("Vertical spacing", "length", 0);
  private readonly mine = document.createElement("div");
  private readonly chips = document.createElement("div");
  /** The vertical spacing follows the horizontal one until it is typed. */
  private same = true;

  constructor(
    /** Work on this grid from now on. */
    private readonly use: (g: GridSize) => void,
    /** One was taken out of the list. */
    private readonly forgot: () => void,
  ) {
    this.shell = new DialogShell("custom-grid", "Custom Grid", "Use Grid", () => this.submit(), "grids");
    const title = Object.assign(document.createElement("div"), { className: "dock-subhead", id: "custom-grids-title", textContent: "Remove from the list" });
    this.chips.className = "chips";
    this.chips.setAttribute("role", "group");
    this.chips.setAttribute("aria-labelledby", title.id);
    this.mine.append(title, this.chips);
    this.x.input.addEventListener("input", () => {
      if (this.same) this.y.input.value = this.x.input.value;
    });
    this.y.input.addEventListener("input", () => (this.same = false));
    for (const e of [this.x, this.y]) e.input.addEventListener("input", () => (this.shell.error.textContent = ""));
    this.shell.body.append(this.x.el, this.y.el, this.mine);
  }

  open(now: GridSize) {
    this.x.setValue(now[0]);
    this.y.setValue(now[1]);
    this.same = now[0] === now[1];
    this.list();
    this.shell.open();
    this.x.input.select();
  }

  private list() {
    const grids = customGrids();
    this.mine.hidden = !grids.length;
    this.chips.replaceChildren(
      ...grids.map((g) => {
        const b = Object.assign(document.createElement("button"), { type: "button", className: "chip", textContent: `${gridLabel(g)} ✕` });
        b.dataset.grid = gridKey(g);
        b.setAttribute("aria-label", `Remove the ${gridLabel(g)} grid`);
        b.addEventListener("click", () => {
          forgetGrid(g);
          this.list();
          this.forgot();
          ((this.chips.firstElementChild as HTMLElement | null) ?? this.x.input).focus();
        });
        return b;
      }),
    );
  }

  private submit() {
    const [x, y] = [this.x.value(), this.y.value()];
    const ok = [x, y].every((v) => v !== null && v >= MIN_GRID && v <= MAX_GRID);
    this.shell.error.textContent = ok ? "" : "Enter a spacing from 0.001 to 1000 mm.";
    if (ok) this.use([Math.round(x!), Math.round(y!)]);
    return Promise.resolve(ok);
  }
}
