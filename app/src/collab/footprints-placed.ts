// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The board's side of placed.ts: the footprints on it by the library they came from, and pcbnew's Update and Change
// Footprints for the ones a library's page names.

import type { CoreClient } from "../client";
import type { Design, PlacedPart } from "../placed";
import type { FootprintExchangeRequest, FootprintExchangeResult } from "../protocol";
import type { FootprintLibrary } from "./footprints";
import type { CollabSession } from "./session";

export function footprintsPlaced(d: { client: CoreClient; session: CollabSession; fplib: FootprintLibrary; project(): string | undefined }): Design {
  const { client, session, fplib } = d;
  let known: { key: string; parts: Promise<PlacedPart[]> } | null = null;

  const read = async (): Promise<PlacedPart[]> => {
    const { items } = await client.request("sharedcopper.board.v1.List", { class: "FOOTPRINT", limit: 0 });
    const ids = await Promise.all(items.map((f) => client.request("sharedcopper.edit.v1.FootprintLibId", { kiid: f.kiid })));
    return items.flatMap((f, i) => {
      const { id } = ids[i];
      return id ? [{ kiids: [f.kiid], many: 1, ref: f.ref || "footprint", libId: `${id.lib}:${id.name}` }] : [];
    });
  };

  const exchange = async (request: FootprintExchangeRequest) => {
    const r = (await session.edit(() => client.request("sharedcopper.edit.v1.ExchangeFootprints", request))) as FootprintExchangeResult;
    if (!r.ok) throw new Error(r.error ?? "refused");
    return r.results?.filter((x) => x.updated).length ?? r.ops.length;
  };

  return {
    kind: "footprint",
    project: d.project,
    doc: session.doc,
    title: () => document.title.replace(/ · SharedCopper$/, ""),
    readOnly: () => session.readOnly,
    library: fplib,
    // (Asked each time a library's page comes to the front: read again only after a change)
    placed() {
      const key = `${session.serverSeq} ${session.pendingCount}`;
      if (known?.key !== key) {
        known = { key, parts: read() };
        known.parts.catch(() => (known = null));
      }
      return known.parts;
    },
    async update(parts) {
      const n = await exchange({ mode: "update", exchanges: parts.flatMap(({ kiids }) => kiids.map((kiid) => ({ kiid }))) });
      if (!n) return `${parts.length === 1 ? `${parts[0].ref} was` : `All ${parts.length} were`} up to date`;
      return parts.length === 1 ? `Updated ${parts[0].ref}` : `Updated ${n} of ${parts.length} footprints`;
    },
    async change(part, libId) {
      await exchange({ mode: "change", exchanges: part.kiids.map((kiid) => ({ kiid, libId })) });
      return `Changed ${part.ref} to ${libId}`;
    },
  };
}
