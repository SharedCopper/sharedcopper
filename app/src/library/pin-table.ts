// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's pin table (DIALOG_LIB_EDIT_PIN_TABLE): the pins of the symbol shown, which can share rows by name or as picked.
// core-harness/src/sym_pin_table.h; the grid is part-table.ts.

import type { CoreClient } from "../client";
import { Segmented, Switch } from "../collab/controls";
import { MenuPick } from "../collab/menu-pick";
import type { CollabSession } from "../collab/session";
import { h } from "../pages/ui";
import type { LibSymbolRow, SymPinTableStep, SymPinTableView } from "../protocol";
import { PartTable, type TableStep } from "./part-table";

const NUMBER = 1;
const UNIT = 12;
const BODY_STYLE = 13;
/** Up to this many choices are chips. */
const CHIPS = 5;

export interface PinTableDeps {
  client: CoreClient;
  session: CollabSession | null;
  row: LibSymbolRow;
  editable: boolean;
  /** What is selected on the canvas (KIIDs). */
  selection: string[];
  status(text: string): void;
}

type View = SymPinTableView & { kiid?: string };

export function pinTable({ client, session, row, editable, selection, status }: PinTableDeps): PartTable<View> {
  const table: PartTable<View> = new PartTable<View>({
    id: "pin-table",
    title: `Pin Table: ${row.name}`,
    help: "symbol-pins",
    noun: "pin",
    file: `${row.name}-pins`,
    empty: "This symbol has no pins yet.",
    storage: "sharedcopper.pinTable.columns",
    // Number, name, electrical type, graphic style, orientation, position, and unit
    defaults: [1, 2, 3, 4, 5, 9, 10, 12],
    number: NUMBER,
    name: 2,
    check: 11,
    shares: 0,
    offered: (col) => !((col === UNIT && row.units < 2) || (col === BODY_STYLE && row.bodyStyles < 2)),
    view: { kiid: row.kiid, group: true },
    partial: true,
    async request(step) {
      const { rows, ...r } = await client.request("sharedcopper.symtool.v1.PinTable", wire(step));
      // (An import gives pins rows of their own)
      if (r.group !== undefined) group.set(r.group);
      return { ...r, rows: (rows ?? []).map(({ pins, cells }) => ({ ids: pins, cells })) };
    },
    onChecked: (n) => (together.disabled = n < 2),
    editable,
    session,
    status,
  });
  const group = new Switch("Group by name", true, (on) => void table.step({ op: "view", group: on }));
  const together = h("button", {
    type: "button",
    text: "Group Selected Pins",
    onclick: () => {
      group.set(false);
      void table.step({ op: "view", group: false, together: table.takeChecked() });
    },
  });
  const filter = (label: string, all: string, names: string[], pick: (n: number) => void): HTMLElement => {
    const every = [all, ...names];
    if (every.length > CHIPS) return new MenuPick(table.menu, label, every, 0, pick).el;
    const chips = new Segmented<string>(label, every.map((n, i): [string, string] => [String(i), n]), "0", (v) => pick(Number(v)));
    chips.el.classList.add("compact");
    return chips.el;
  };
  table.bar.append(group.el);
  if (row.units > 1) table.bar.append(filter("Unit", "All units", row.unitNames, (unit) => void table.step({ op: "view", unit })));
  if (row.bodyStyles > 1) table.bar.append(filter("Body style", "All body styles", row.bodyStyleNames, (bodyStyle) => void table.step({ op: "view", bodyStyle })));
  if (selection.length) table.bar.append(new Switch("Only pins selected on the canvas", false, (on) => void table.step({ op: "view", only: on ? selection : [] })).el);
  table.buttons.append(together);
  return table;
}

function wire(step: TableStep<View>): SymPinTableStep {
  if (step.op === "remove") return { op: "remove", pins: step.ids };
  if (step.op === "set") return { op: "set", cells: step.cells.map(({ ids, ...c }) => ({ pins: ids, ...c })) };
  return step as SymPinTableStep;
}
