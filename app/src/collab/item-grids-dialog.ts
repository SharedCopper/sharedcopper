// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Grids of their own for kinds of items (pcbnew's grid overrides): vias on a coarser grid than tracks, say.

import { gridKey, gridLabel, gridOf, type GridSize } from "../grids";
import type { GridOverrides } from "../protocol";
import { labelled } from "./controls";
import { DialogShell } from "./dialog-shell";

export type GridKind = keyof GridOverrides;

const KINDS: [GridKind, string][] = [
  ["connected", "Footprints and pads"],
  ["wires", "Tracks"],
  ["vias", "Vias"],
  ["text", "Text"],
  ["graphics", "Graphics"],
];

/** The kind of a selected item, by its class (PCB_GRID_HELPER::GetItemGrid). */
export const gridKindOf = (cls: string): GridKind | null =>
  /^(FOOTPRINT|PAD)$/.test(cls)
    ? "connected"
    : /^PCB_(TRACK|ARC)$/.test(cls)
      ? "wires"
      : cls === "PCB_VIA"
        ? "vias"
        : /^PCB_(TEXT|FIELD)$/.test(cls)
          ? "text"
          : /^PCB_(SHAPE|DIM|REFERENCE_IMAGE|TEXTBOX|BARCODE)/.test(cls)
            ? "graphics"
            : null;

export class ItemGridsDialog {
  private readonly shell: DialogShell;
  private readonly selects = new Map<GridKind, HTMLSelectElement>();

  constructor(
    /** The grids there are, the largest first: their keys (gridKey) and names. */
    private readonly grids: () => [key: string, label: string][],
    private readonly use: (g: GridOverrides) => void,
  ) {
    this.shell = new DialogShell("item-grids", "Item Grids", "Apply", () => this.submit(), "item-grids");
    const note = Object.assign(document.createElement("p"), { className: "dlg-note", textContent: "Each kind of item can snap to its own grid." });
    this.shell.body.append(note);
    for (const [kind, name] of KINDS) {
      const select = document.createElement("select");
      select.dataset.kind = kind;
      this.selects.set(kind, select);
      this.shell.body.append(labelled(name, select));
    }
  }

  open(now: GridOverrides, board: string) {
    const option = (value: string, text: string) => Object.assign(document.createElement("option"), { value, textContent: text });
    for (const [kind, select] of this.selects) {
      const own = now[kind];
      const list = this.grids();
      select.replaceChildren(option("", `Same as the board (${board})`), ...list.map(([key, label]) => option(key, label)));
      const key = own ? gridKey(own) : "";
      if (own && !list.some(([k]) => k === key)) select.append(option(key, gridLabel(own)));
      select.value = key;
    }
    this.shell.open();
  }

  private submit() {
    const grids: GridOverrides = {};
    for (const [kind, select] of this.selects) {
      const g: GridSize | null = select.value ? gridOf(select.value) : null;
      if (g) grids[kind] = g;
    }
    this.use(grids);
    return Promise.resolve(true);
  }
}
