// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A board in the fields table (fields/panel.ts): pcbnew's Footprint Fields Table (core-harness/src/board_fields_table.h). Its
// presets are a piece of the project file, kept by name.

import type { CoreClient } from "../client";
import type { FieldsSource, PresetChange } from "../fields/panel";
import type { FieldsScope } from "../protocol";
import { escape as escapePointer } from "../setup/panel";
import type { CollabSession } from "./session";

export interface BoardFieldsDeps {
  core: CoreClient;
  session: CollabSession;
  /** The board's document. */
  doc: string;
  /** The project's name, or a board's own. */
  name(): string;
  /** Is there a schematic, whose sheets the footprints come from? */
  hasSchematic: boolean;
  /** The sheet shown (its KIID path). */
  currentSheet(): string | undefined;
  /** The design variant shown ("" the default). */
  variant(): string;
  /** The items selected on the board. */
  selection(): string[];
  select(kiids: string[]): void;
  onMessage(text: string): void;
}

const kept = <T extends { builtIn?: boolean }>({ builtIn: _, ...preset }: T) => preset;

function pieceChange(change: PresetChange): Record<string, unknown> {
  if ("bom" in change) return { [`/bom/${escapePointer(change.bom.name)}`]: kept(change.bom) };
  if ("format" in change) return { [`/formats/${escapePointer(change.format.name)}`]: kept(change.format) };
  if ("deleteBom" in change) return { [`/bom/${escapePointer(change.deleteBom)}`]: null };
  return { [`/formats/${escapePointer(change.deleteFormat)}`]: null };
}

export function boardFields(deps: BoardFieldsDeps): FieldsSource {
  const { core, session } = deps;
  const sheets: [FieldsScope, string][] = [
    ["sheet", "Current Sheet Only"],
    ["sheetRecursive", "Current Sheet and Down"],
  ];
  return {
    id: "board-fields",
    title: "Footprint Fields Table",
    help: "footprint-fields",
    item: "footprint",
    presetsFor: "to the board, for everyone",
    design: `board:${deps.doc}`,
    name: deps.name,
    editable: () => !session.readOnly && !session.ended,
    scopes: () => [["all", "Entire Board"], ["selection", "Selection"], ...(deps.hasSchematic ? sheets : [])],
    scope: (of) => (of === "selection" ? { items: deps.selection() } : { path: deps.currentSheet() }),
    variant: deps.variant,
    open: (request) => core.request("sharedcopper.boardfields.v1.Open", request),
    view: () => core.request("sharedcopper.boardfields.v1.View", {}),
    do: (actions) => core.request("sharedcopper.boardfields.v1.Do", { do: actions }),
    apply: () => session.edit(() => core.request("sharedcopper.boardfields.v1.Apply", {})),
    export: (format) => core.request("sharedcopper.boardfields.v1.Export", { format }),
    close: () => core.request("sharedcopper.boardfields.v1.Close", {}),
    presets: () => core.request("sharedcopper.boardfields.v1.Presets", {}),
    savePreset: (change) => session.edit(() => core.request("sharedcopper.boardsetup.v1.Set", { kiid: "board-bom-presets", changes: pieceChange(change) })),
    job: "board",
    // (a footprint's key is its own ID)
    select: (keys) => deps.select(keys.map((key) => key.replace(/^\//, ""))),
    onMessage: deps.onMessage,
  };
}
