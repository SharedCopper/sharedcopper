// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Importing files into a project (B3a; plans/parity.md B3, docs/design/collab-protocol.md "Imports"):
// what turns a document (a project's schematic, or its board) into the one KiCad loads from the
// imported files, as ops of one group. The documents stay the source of truth: an import is an edit
// like any other, sequenced, journaled, broadcast, and restorable from the history.
//
// The diff is by KIID, as every op is: KiCad keeps an item's UUID in its files, so an item KiCad
// desktop moved or edited comes back as a modify of the same item, a new one as an add, a deleted
// one as a remove. The target is the imported files as every copy loads them (loaded, duplicate
// KIIDs replaced, saved, loaded again: the canonical save, as a new document starts), and the group
// is checked by applying it to a copy of the document and comparing that copy's save with the
// target's, byte for byte.

import type { ApplyOp, PlanConflict } from "../../app/src/collab/protocol.ts";
import { summarize } from "./history.ts";
import { decodeSheets, PROJECT_FILE_KIID, type DocModel, type ItemRow } from "./model.ts";

/** One item the import changes, as the dry run lists it. */
export interface ItemChange {
  kind: "add" | "remove" | "modify";
  kiid: string;
  /** KiCad's class ("SCH_SYMBOL", "FOOTPRINT", ...; "PROJECT_FILE" for the .kicad_pro). */
  class: string;
  /** A symbol's or footprint's reference, a sheet's name. */
  ref?: string;
  /** A schematic item's sheet file. */
  parent?: string;
}

/** What one document would become. */
export interface DocPlan {
  ops: ApplyOp[];
  changes: ItemChange[];
  /** The document with the ops applied saves exactly as the target does. */
  exact: boolean;
  /** Where it does not: the sheet files (a schematic) or the board file that differ. */
  differs: string[];
  /** Items the imported files have no ids for (KiCad gave them new ones on load), matched to the
   *  document's by kind and place, so they are not removed and added again. */
  matched: number;
}

/** Item kinds whose place and box say which item they are (what a file may leave without a UUID). */
const PLACED = new Set(["SCH_JUNCTION", "SCH_NO_CONNECT", "SCH_LINE"]);

/** What an import is asked to do (projects.ts ProjectStore.importFiles; the API in main.ts). */
export interface ImportInput {
  /** The files by their path in the project (relative to the .kicad_pro's directory; a top directory
   *  holding the .kicad_pro or the root sheet is taken off). */
  files: Map<string, Uint8Array>;
  /** Library, settings, and 3D model files to remove from the project. */
  remove?: string[];
  /** What the files were made from: each document's version, and how many imports the project had had (its other files).
   *  What changed since stays, but where the files change the same: a conflict. Left out: the live ones. */
  base?: ImportBase;
  /** The conflicts to take from the files (a KIID, or a file's path); any other keeps what the project has. Left out: an
   *  import with conflicts is refused (409, with them). */
  take?: string[];
  /** Files as the import's maker last saw them (path -> SHA-256, null: not there): when one is different now,
   *  nothing is imported (409), whatever `force` says. A library table's save (KiCad's "changed on disk"). */
  expect?: Record<string, string | null>;
  /** What the files are, for the history: "ESP-XB2@9e93807". */
  source?: string;
  author?: string;
  /** The files' paths are where they go (Project Files), not to be matched with the project's. */
  exact?: boolean;
  /** The files as they are, whatever changed since `base`. */
  force?: boolean;
  dryRun?: boolean;
  /** Called with the result, once every check passed, right before anything is applied: throw an
   *  ImportError to refuse (the git remote's last checks, git.ts; nothing can change in between). */
  accept?: (result: ImportResult) => void;
}

export interface FileChange {
  path: string;
  kind: string;
  action: "added" | "replaced" | "removed" | "unchanged";
  bytes: number;
  previousBytes?: number;
}

export interface ImportBase {
  schematic?: number;
  board?: number;
  imports?: number;
}

/** A file that both the import and the project changed since the import's base. */
export interface FileConflict {
  path: string;
  /** The project's last import of it. */
  by: { import: number; author: string; at: number };
  taken: boolean;
}

/** One document's part of an import, as the API answers it. */
export type DocImport = {
  /** The document ("sch:<project>" or the board's id), its seq when computed, and the base asked for. */
  doc: string;
  seq: number;
  base: number | null;
  /** The version the import made (null: a dry run, or nothing changed). */
  version: number | null;
  /** The versions since the base, which the files' changes were merged with. */
  newer: { seq: number; author: string | null; at: number; summary: string }[];
} & ReturnType<typeof describePlan>;

export interface ImportResult {
  dryRun: boolean;
  /** The import's number in the project's import log (null: a dry run). */
  import: number | null;
  source: string | null;
  author: string;
  documents: { schematic?: DocImport; board?: DocImport };
  files: FileChange[];
  /** The versions made: each document's new seq. */
  versions: { schematic?: number; board?: number };
  warnings: string[];
  /** What both changed since the base (null: nothing). */
  conflicts: { schematic?: PlanConflict[]; board?: PlanConflict[]; files?: FileConflict[] } | null;
  /** The sheet files of the imported schematic (paths in the project), when it imports sheets or the project file. */
  sheets?: string[];
}

/** One import of a project (db.ts: imports and import_files; one line of imports.jsonl before hosting
 *  phase 1). */
export interface ImportRecord {
  n: number;
  at: number;
  author: string;
  source: string | null;
  base: ImportBase;
  force: boolean;
  /** Each file the import added, replaced or removed (the documents' files included), by SHA-256
   *  (blobs/<sha256>); `previous`: the version it replaced. */
  files: { path: string; kind: string; action: "added" | "replaced" | "removed"; sha256?: string; bytes?: number; previous?: string }[];
  versions: { schematic?: number; board?: number };
  /** Each document's seq before the import. */
  seqsBefore: { schematic: number; board: number | null };
}

/** Refused, with an HTTP status and a body for the client. */
export class ImportError extends Error {
  readonly status: number;
  readonly body: Record<string, unknown>;

  constructor(status: number, error: string, extra: Record<string, unknown> = {}) {
    super(error);
    this.status = status;
    this.body = { error, ...extra };
  }
}

type State = ReturnType<DocModel["stateOf"]>;

/** The op that sets the item @a kiid from @a now to @a then (null: already the same). */
function opFor(kiid: string, now: State, then: State): ApplyOp | null {
  // The same item: KiCad's s-expression of it, where the core gives one (a board item's protobuf
  // state also names the board it was loaded into, a new id on every load)
  if (!now && !then) return null;
  if (now && then && (now.fp && then.fp ? now.fp === then.fp : now.state === then.state)) return null;
  if (!then) return { kind: "remove", kiid };
  if (!now) return { kind: "add", kiid, state: then.state, ...(then.parent ? { parent: then.parent } : {}), ...(then.files ? { files: then.files } : {}) };
  return { kind: "modify", kiid, state: then.state };
}

/**
 * Items only the document @a live has and items only @a target has, of a kind whose place says which item it is, at the
 * same place: the same item under a new id. The target takes the document's, but for the items of @a target in @a keep.
 * Returns how many.
 */
export function matchByPlace(model: DocModel, live: number, target: number, keep = new Set<string>()): number {
  const liveRows = new Map(model.items(live).map((r) => [r.kiid, r]));
  let matched = 0;
  const targetRows = model.items(target);
  const targetIds = new Set(targetRows.map((r) => r.kiid));
  const key = (r: ItemRow) => `${r.class}|${r.parent ?? ""}|${(r.bbox ?? [r.x, r.y]).join(",")}`;
  const liveOnly = new Map<string, ItemRow[]>();
  for (const r of liveRows.values())
    if (PLACED.has(r.class) && !targetIds.has(r.kiid)) liveOnly.set(key(r), [...(liveOnly.get(key(r)) ?? []), r]);
  const renames: ApplyOp[][] = [];
  for (const r of targetRows) {
    if (!PLACED.has(r.class) || liveRows.has(r.kiid) || keep.has(r.kiid)) continue;
    const l = liveOnly.get(key(r))?.shift();
    const st = l && model.stateOf(live, l.kiid);
    if (!l || !st) continue;
    renames.push([{ kind: "remove", kiid: r.kiid }, { kind: "add", kiid: l.kiid, state: st.state, ...(st.parent ? { parent: st.parent } : {}) }]);
  }
  // All at once, else one by one (the document's id may be taken in the import by another item,
  // a pin say: that one stays an add and a remove)
  const apply = (ops: ApplyOp[]) => (JSON.parse(model.apply(target, JSON.stringify(ops), false)) as { ok: boolean }).ok;
  if (renames.length && apply(renames.flat())) matched = renames.length;
  else for (const pair of renames) if (apply(pair)) matched++;
  return matched;
}

/**
 * The ops that make the document in handle @a live into the one in @a target (both handles of
 * @a model), checked on a copy; @a copyLive makes a fresh copy of @a live (the caller's session
 * knows its project file). Throws an ImportError (422) when the group cannot express the change.
 */
export function diffDocument(model: DocModel, live: number, target: number, copyLive: () => number): DocPlan {
  const rows = new Map<string, ItemRow>();
  const liveRows = new Map(model.items(live).map((r) => [r.kiid, r]));

  const matched = matchByPlace(model, live, target);
  for (const r of model.items(target)) rows.set(r.kiid, r);
  for (const r of liveRows.values()) if (!rows.has(r.kiid)) rows.set(r.kiid, r);
  /** An op the core refused, for the error: the item, as it is now and as imported. */
  const which = (r: { index?: number }, list: ApplyOp[]) => {
    const op = r.index === undefined ? undefined : list[r.index];
    if (!op) return "";
    const now = liveRows.get(op.kiid);
    const then = rows.get(op.kiid);
    const desc = (x?: ItemRow) => (x ? `${x.class}${x.ref ? ` ${x.ref}` : ""}${x.parent ? ` in ${x.parent}` : ""}` : "none");
    return ` (${op.kind} of ${op.kiid}: now ${desc(now)}, imported ${now === then ? "the same" : desc(then)})`;
  };
  const kiids = [...rows.keys(), PROJECT_FILE_KIID];

  const moved: string[] = [];
  const opsAgainst = (h: number, only?: (kiid: string) => boolean) =>
    kiids.flatMap((kiid) => {
      if (only && !only(kiid)) return [];
      const now = model.stateOf(h, kiid);
      const then = model.stateOf(target, kiid);
      // An item that changed sheet file keeps its KIID: an op cannot move it (a renamed sheet file)
      if (now?.parent && then?.parent && now.parent !== then.parent && kiid !== PROJECT_FILE_KIID) {
        moved.push(`${rows.get(kiid)?.ref ?? kiid} (${now.parent} -> ${then.parent})`);
        return [];
      }
      const op = opFor(kiid, now, then);
      return op ? [op] : [];
    });

  let ops = opsAgainst(live);
  if (moved.length)
    throw new ImportError(422, `items moved to another sheet file (a renamed sheet file?), which an import cannot do yet: ${moved.slice(0, 10).join(", ")}`, {
      moved,
    });

  // A sheet's add or remove carries its files and the items in them, as a library's symbol's or footprint's does its
  // items: those go first, then whatever still differs once they are applied
  const holders = model.kind === "library" ? ["LIB_SYMBOL", "FOOTPRINT"] : ["SCH_SHEET"];
  const isSheet = (kiid: string) => holders.includes(rows.get(kiid)?.class ?? "");
  if (ops.some((o) => isSheet(o.kiid))) {
    const sheets = ops.filter((o) => isSheet(o.kiid));
    const scratch = copyLive();
    try {
      const r = JSON.parse(model.apply(scratch, JSON.stringify(sheets), false)) as { ok: boolean; error?: string; index?: number };
      if (!r.ok) throw new ImportError(422, `the imported ${model.kind === "library" ? "library's items" : "sheets"} do not apply: ${r.error}${which(r, sheets)}`);
      ops = [...sheets, ...opsAgainst(scratch, (k) => !isSheet(k))];
    } finally {
      model.free(scratch);
    }
  }

  // The group must apply as one commit, and give the target
  const check = copyLive();
  let exact: boolean;
  const differs: string[] = [];
  try {
    const r = JSON.parse(model.apply(check, JSON.stringify(ops), false)) as { ok: boolean; error?: string; index?: number };
    if (!r.ok) throw new ImportError(422, `the import's changes do not apply to the document: ${r.error}${which(r, ops)}`);
    const got = model.save(check);
    const want = model.save(target);
    exact = Buffer.compare(Buffer.from(got), Buffer.from(want)) === 0;
    if (!exact) {
      if (model.kind === "schematic") {
        const a = decodeSheets(got);
        const b = decodeSheets(want);
        for (const p of new Set([...Object.keys(a), ...Object.keys(b)])) if (a[p] !== b[p]) differs.push(p);
      } else differs.push(model.kind);
    }
  } finally {
    model.free(check);
  }

  const changes: ItemChange[] = ops.map((o) => {
    const row = rows.get(o.kiid);
    const kind = o.kind === "props" ? "modify" : o.kind;
    if (o.kiid === PROJECT_FILE_KIID) return { kind, kiid: o.kiid, class: "PROJECT_FILE" };
    return { kind, kiid: o.kiid, class: row?.class ?? "", ...(row?.ref ? { ref: row.ref } : {}), ...(row?.parent ? { parent: row.parent } : {}) };
  });
  return { ops, changes, exact, differs, matched };
}

/** References a dry run lists by name: symbols (a schematic) or footprints (a board). */
const NAMED = new Set(["SCH_SYMBOL", "FOOTPRINT", "SCH_SHEET"]);

/** A document's plan as the API answers it: a summary in words, counts, and the named items. */
export function describePlan(plan: DocPlan) {
  const byKind = (k: ItemChange["kind"]) => plan.changes.filter((c) => c.kind === k);
  // (Not power symbols and flags, "#PWR012": eeschema renumbers them freely, and they say little)
  const named = (k: ItemChange["kind"]) =>
    byKind(k)
      .filter((c) => NAMED.has(c.class) && c.ref && !c.ref.startsWith("#"))
      .map((c) => c.ref!)
      .sort(naturalCompare);
  return {
    summary: summarize(plan.changes.map((c) => ({ kind: c.kind, kiid: c.kiid, type: c.class }))),
    ops: plan.ops.length,
    added: byKind("add").length,
    removed: byKind("remove").length,
    modified: byKind("modify").length,
    projectSettings: plan.changes.some((c) => c.kiid === PROJECT_FILE_KIID),
    named: { added: named("add"), removed: named("remove"), modified: named("modify") },
    exact: plan.exact,
    differs: plan.differs,
    matched: plan.matched,
    changes: plan.changes,
  };
}

/** "C2" before "C10". */
export function naturalCompare(a: string, b: string) {
  return a.localeCompare(b, "en", { numeric: true });
}
