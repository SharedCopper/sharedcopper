// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Bringing changes from a copy of a project into the project it was made from, or the other way (B1): what one document
// has to bring into the other, as DocSession.planHistory()'s `merge` takes it. The two share their items' KIIDs, and each
// has its own journal from where they parted.
//
// And files made from an older version of a project (projects.ts importNow): what they change in that version, merged into
// the document as it is now.

import type { PlanConflict } from "../../app/src/collab/protocol.ts";
import { copiedFiles } from "./copy-project.ts";
import type { DocPlan } from "./import.ts";
import { decodeSheets, encodeSheets } from "./model.ts";
import type { DocSession, SavedDoc, TheirChanges } from "./session.ts";

/** One side of a merge. */
export interface MergeSide {
  doc: DocSession;
  /** Its version where the two parted. */
  parted: number;
  /** Its project's name (the .kicad_pro's stem), or the board's alone. */
  project: string;
}

/** Document @a side at version @a seq, as a project named @a name has it. */
function saved(side: MergeSide, seq: number, name: string): SavedDoc {
  const { doc, project } = side;
  const { data } = doc.save(seq);
  if (doc.model.kind === "schematic") {
    const files = new Map(Object.entries(decodeSheets(data)).map(([path, text]) => [path, new TextEncoder().encode(text)]));
    const sheets = new Set([...files.keys()].filter((p) => p.endsWith(".kicad_sch")));
    const now = copiedFiles(files, sheets, [], project, name);
    return { data: encodeSheets(Object.fromEntries([...now].map(([path, d]) => [path, Buffer.from(d).toString("utf8")]))), pro: null };
  }
  const pcb = `${project}.kicad_pcb`;
  const pro = doc.projectFileAt(seq);
  const now = copiedFiles(new Map([[pcb, data], ...(pro ? [[`${project}.kicad_pro`, pro] as const] : [])]), new Set(), [], project, name);
  return { data: now.get(`${name}.kicad_pcb`)!, pro: now.get(`${name}.kicad_pro`) ?? null };
}

/**
 * What @a theirs has for @a mine, since the newest version that both had: where they parted, or the last merge between
 * them, whichever way it went. @a from: what the history calls the other project.
 */
export async function theirChanges(mine: MergeSide, theirs: MergeSide, from: string): Promise<TheirChanges> {
  const [here, there] = [mine.doc, theirs.doc];
  // (A source is what a page said it was: one with a version that isn't there counts for nothing)
  const fits = <T extends { seq: number; theirs: number }>(m: T | null, side: MergeSide) => (m && m.theirs >= side.parted && m.theirs <= side.doc.seq ? m : null);
  const [last, back] = [await here.lastMergeFrom(there.id), await there.lastMergeFrom(here.id)];
  /** The last one into this document, and the last one the other way. */
  const taken = fits(last, theirs);
  const given = fits(back, mine);
  const at = (seq: number) => saved(theirs, seq, mine.project);
  const all = there.changesSince(theirs.parted).kiids;
  const start = at(theirs.parted);
  const source = { doc: there.id, seq: there.seq, what: `Merge from ${from}` };
  const now = at(there.seq);
  // They had this document at that version, with what they made of it: all else there is theirs
  if (given && (!taken || given.theirs >= taken.seq))
    return { source, now, since: [{ base: saved(mine, given.theirs, mine.project), kiids: all, unless: start }], parted: given.theirs };
  if (taken) {
    const after = there.changesSince(taken.theirs).kiids;
    return {
      source,
      now,
      since: [
        { base: at(taken.theirs), kiids: after },
        { base: start, kiids: [...all].filter((k) => !after.has(k)), undone: true },
      ],
      parted: taken.seq,
    };
  }
  return { source, now, since: [{ base: start, kiids: all }], parted: mine.parted };
}

/**
 * @a plan, what files change in version @a at of @a doc, as it goes into the document now. @a base: that version; @a now:
 * the files as the document would have them; @a take: the conflicts (KIIDs) to take from the files.
 */
export function mergeImport(doc: DocSession, plan: DocPlan, at: number, base: SavedDoc, now: SavedDoc, take: string[]): { plan: DocPlan; conflicts: PlanConflict[] } {
  if (!plan.ops.length) return { plan, conflicts: [] };
  const theirs = { source: { doc: doc.id, seq: at, what: "Update files" }, now, since: [{ base, kiids: plan.changes.map((c) => c.kiid) }], parted: at };
  const { ops, conflicts } = doc.planHistory({ mode: "merge", take }, theirs);
  const was = new Map(plan.changes.map((c) => [c.kiid, c]));
  return { plan: { ...plan, ops, changes: ops.map((o) => ({ ...was.get(o.kiid)!, kind: o.kind === "props" ? "modify" : o.kind })) }, conflicts };
}
