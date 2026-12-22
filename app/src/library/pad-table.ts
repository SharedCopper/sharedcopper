// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's pad table (DIALOG_FP_EDIT_PAD_TABLE): the pads of the footprint shown, a row each. core-harness/src/fp_pads.h;
// the grid is part-table.ts.

import type { CoreClient } from "../client";
import type { ToolSession } from "../collab/session";
import type { LibFootprintRow, PadTableStep } from "../protocol";
import { PartTable, type TableStep } from "./part-table";

export interface PadTableDeps {
  client: CoreClient;
  session: Pick<ToolSession, "edit"> | null;
  row: LibFootprintRow;
  editable: boolean;
  status(text: string): void;
}

type View = { kiid?: string };

export function padTable({ client, session, row, editable, status }: PadTableDeps): PartTable<View> {
  return new PartTable<View>({
    id: "pad-table",
    title: `Pad Table: ${row.name}`,
    help: "footprint-pads",
    noun: "pad",
    file: `${row.name}-pads`,
    empty: "This footprint has no pads yet.",
    storage: "sharedcopper.padTable.columns",
    // All but the pad-to-die length and delay
    defaults: [0, 1, 2, 3, 4, 5, 6, 7, 8],
    number: 0,
    view: { kiid: row.kiid },
    async request(step) {
      const { rows, ...r } = await client.request("sharedcopper.fplibdoc.v1.PadTable", wire(step));
      return { ...r, rows: (rows ?? []).map(({ pads, cells, fixed }) => ({ ids: pads, cells, fixed })) };
    },
    editable,
    session,
    status,
  });
}

function wire(step: TableStep<View>): PadTableStep {
  if (step.op === "remove") return { op: "remove", pads: step.ids };
  if (step.op === "set") return { op: "set", cells: step.cells.map(({ ids, ...c }) => ({ pads: ids, ...c })) };
  if (step.op === "export") return { op: "export" };
  return step as PadTableStep;
}
