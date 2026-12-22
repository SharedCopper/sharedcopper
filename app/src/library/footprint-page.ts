// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The footprint editor: a footprint library in the library editor's page (page.ts). plans/footprint-editor.md

import type { LibFootprintRow } from "../protocol";
import { FootprintKind } from "./footprints";
import { kicadLibrary, type LibraryPage, type PageDeps } from "./page";

/** KiCad's default grid for the footprint editor, in nm. */
const GRID = 500_000;

export function footprintPage({ client }: PageDeps): LibraryPage<LibFootprintRow> {
  const kind = new FootprintKind(client);
  return {
    pages: "footprints",
    param: "footprint",
    editor: "Footprint editor",
    session: "footprints",
    kind,
    theme: (t) => t.pcb,
    async kicad(name) {
      const { footprints } = await kicadLibrary<{ footprints: Record<string, string> }>("fplib", "footprint", name);
      return { files: Object.fromEntries(Object.entries(footprints).map(([n, text]) => [`${n}.kicad_mod`, text])) };
    },
    async open(from) {
      const r = await client.request("sharedcopper.fplibdoc.v1.Open", "save" in from ? from : (from.kicad as { files: Record<string, string> }));
      return { rows: r.footprints, board: r.board };
    },
    async tools({ editor, redrawPeople }) {
      kind.onView = () => {
        editor.presence({ cursor: null, selection: [], boxes: [], drag: null });
        redrawPeople();
      };
      await client.request("sharedcopper.viewer.v1.SetGrid", { size: [GRID, GRID], origin: [0, 0], snap: true, visible: true });
      return { refresh: async () => {}, key: () => false, paste: async () => false };
    },
  };
}
