// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The schematic's side of placed.ts: its symbols by the library they came from, and eeschema's Update Symbols from Library
// and Change Symbols, with the dialog's own defaults, for the ones a library's page names.

import type { CoreClient } from "../client";
import type { CollabSession } from "../collab/session";
import type { Design, PlacedPart } from "../placed";
import type { ChangeSymbolsRequest } from "../protocol";
import type { SymbolLibrary } from "./symbol-chooser";

export function symbolsPlaced(d: { core: CoreClient; session: CollabSession; symbols: SymbolLibrary; project: string }): Design {
  const { core, session, symbols } = d;

  const info = async (request: ChangeSymbolsRequest) => {
    const r = await core.request("sharedcopper.schchange.v1.Info", request);
    if (!r.ok) throw new Error(r.error ?? "refused");
    return r;
  };

  /** Each request with what the dialog would have checked, one edit each. */
  const apply = async (requests: ChangeSymbolsRequest[]) => {
    for (const request of requests) {
      const { fields, options } = await info(request);
      const full = { ...request, options, fields: fields.filter((f) => f.checked).map((f) => f.name) };
      const r = await session.edit(() => core.request("sharedcopper.schchange.v1.Apply", full));
      if (!r.ok) throw new Error(r.error ?? "refused");
    }
  };

  /** Which symbols of KiCad's dialog are @a part: all its units go by their reference. */
  const only = ({ kiids, ref }: PlacedPart): Pick<ChangeSymbolsRequest, "match" | "kiid" | "reference"> =>
    kiids.length > 1 ? { match: "reference", reference: ref.split(", ")[0] } : { match: "selected", kiid: kiids[0] };

  return {
    kind: "symbol",
    project: () => d.project,
    doc: session.doc,
    title: () => document.title.replace(/ · SharedCopper$/, ""),
    readOnly: () => session.readOnly,
    library: symbols,
    async placed() {
      const { matches } = await info({ mode: "update", match: "all" });
      // A symbol's units are one part: one of them alone from another library would break it. (Not annotated yet, "U?":
      // which belong together isn't known.)
      const parts = new Map<string, PlacedPart>();
      for (const { kiid, references, libId } of matches) {
        const ref = references.join(", ") || "symbol";
        const key = /\d$/.test(references[0] ?? "") ? `${ref} ${libId}` : kiid;
        const part = parts.get(key);
        if (part) part.kiids.push(kiid);
        else parts.set(key, { kiids: [kiid], many: Math.max(1, references.length), ref, libId });
      }
      return [...parts.values()];
    },
    async update(parts) {
      if (parts.length === 1) {
        await apply([{ mode: "update", ...only(parts[0]) }]);
        return `Updated ${parts[0].ref}`;
      }
      // (More than one id only when the tables name the library twice)
      await apply([...new Set(parts.map((p) => p.libId))].map((matchId) => ({ mode: "update", match: "libId", matchId })));
      return `Updated ${parts.reduce((n, p) => n + p.many, 0)} symbols`;
    },
    async change(part, libId) {
      await apply([{ mode: "change", ...only(part), newId: libId }]);
      return `Changed ${part.ref} to ${libId}`;
    },
  };
}
