// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A schematic in the fields table (fields/panel.ts): eeschema's Symbol Fields Table (core-harness/src/sch_fields_table.h).

import type { CoreClient } from "../client";
import type { CollabSession } from "../collab/session";
import type { FieldsSource } from "../fields/panel";

export interface SchematicFieldsDeps {
  core: CoreClient;
  /** The project's schematic session. */
  session: CollabSession;
  /** The project's name. */
  project: string;
  /** The project's API base (/api/projects/<id>): the server's exports. */
  api: string;
  /** The sheet shown (its KIID path). */
  currentSheet(): string | undefined;
  /** The design variant shown ("" the default). */
  variant(): string;
  onMessage(text: string): void;
}

export function schematicFields({ core, session, project, api, currentSheet, variant, onMessage }: SchematicFieldsDeps): FieldsSource {
  return {
    id: "sch-fields",
    title: "Symbol Fields Table",
    help: "symbol-fields",
    item: "symbol",
    presetsFor: "to the project, for everyone",
    design: project,
    name: () => project,
    editable: () => !session.readOnly && !session.ended,
    scopes: () => [
      ["all", "Entire Project"],
      ["sheet", "Current Sheet Only"],
      ["sheetRecursive", "Current Sheet and Down"],
    ],
    scope: () => ({ path: currentSheet() }),
    variant,
    open: (request) => core.request("sharedcopper.fields.v1.Open", request),
    view: () => core.request("sharedcopper.fields.v1.View", {}),
    do: (actions) => core.request("sharedcopper.fields.v1.Do", { do: actions }),
    apply: () => session.edit(() => core.request("sharedcopper.fields.v1.Apply", {})),
    export: (format) => core.request("sharedcopper.fields.v1.Export", { format }),
    close: () => core.request("sharedcopper.fields.v1.Close", {}),
    presets: () => core.request("sharedcopper.fields.v1.Presets", {}),
    savePreset: (change) => session.edit(() => core.request("sharedcopper.fields.v1.SavePreset", change)),
    job: "schematic",
    xml: `${api}/export/bom-xml`,
    onMessage,
  };
}
