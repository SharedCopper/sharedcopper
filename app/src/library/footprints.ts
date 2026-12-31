// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Footprints in the library editor (editor.ts): KiCad's footprint library in the core (sharedcopper.fplibdoc.v1.*), one
// footprint on the canvas, drawn as KiCad's footprint editor draws it.

import type { CoreClient } from "../client";
import { previewSvg } from "../collab/footprints";
import type { LibFootprintRow } from "../protocol";
import type { PartEdit, PartKind } from "./editor";

const TYPES: Record<LibFootprintRow["type"], string> = { smd: "SMD", tht: "Through hole", "": "Unspecified" };

export class FootprintKind implements PartKind<LibFootprintRow> {
  readonly noun = "footprint";
  /** (The core has the footprint shown on a board of its own) */
  readonly surface = "board" as const;
  readonly renameNote = "Footprints already placed on boards, and footprints assigned to symbols, keep the old name.";
  readonly newFields = [];
  readonly drawing = "";
  /** Another footprint is on the canvas. */
  onView: () => void = () => {};
  /** Another one is about to be. */
  onLeave: () => Promise<void> = async () => {};

  constructor(private readonly client: CoreClient) {}

  async rows() {
    return (await this.client.request("sharedcopper.fplibdoc.v1.Footprints", {})).footprints;
  }

  edit(e: PartEdit) {
    return this.client.request("sharedcopper.fplibdoc.v1.Edit", e);
  }

  async copy(row: LibFootprintRow) {
    const r = await this.client.request("sharedcopper.fplibdoc.v1.Edit", { op: "copy", kiid: row.kiid });
    if (!r.text) throw new Error(r.error ?? "Nothing was copied.");
    return r.text;
  }

  async show(row: LibFootprintRow | null) {
    await this.onLeave();
    await this.client.request("sharedcopper.fplibdoc.v1.Show", { kiid: row?.kiid ?? "" });
    this.onView();
  }

  bar() {
    return [];
  }

  facts(row: LibFootprintRow): [string, string][] {
    return [
      ["Description", row.description],
      ["Keywords", row.keywords],
      ["Pads", String(row.pads)],
      ["Type", TYPES[row.type]],
    ];
  }

  goWith() {
    return [];
  }

  async picture(row: LibFootprintRow) {
    const { picture } = await this.client.request("sharedcopper.libdoc.v1.Picture", { name: row.name, unit: 1, bodyStyle: 1 });
    if (typeof picture !== "object" || !picture.ok) throw new Error("This footprint is empty.");
    return { svg: previewSvg(picture), name: row.name };
  }

  /** What the page's dialogs do with a footprint (footprint-page.ts). */
  dialogs: Record<"properties" | "check" | "cleanup" | "symbols", (row: LibFootprintRow) => unknown> | null = null;

  actions(row: LibFootprintRow) {
    const d = this.dialogs;
    if (!d) return [];
    return [
      { label: "Footprint Properties…", run: () => d.properties(row) },
      { label: "Footprint Checker", run: () => d.check(row) },
      { label: "Cleanup Graphics…", run: () => d.cleanup(row), edits: true },
      { label: "Find Symbols…", run: () => d.symbols(row) },
    ];
  }

  tag() {
    return "";
  }
}
