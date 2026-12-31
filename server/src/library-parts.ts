// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Save a Copy (the library editors) and Save to Library (a schematic's symbols, a board's footprints): symbols or
// footprints, as KiCad's clipboard text, into another library. Into one that is there, they are one group of its document, so
// whoever has that library open sees them come in and its history has them. A new library is made with them in it (an empty
// footprint library is nothing: a folder without files), with its row in the library table.

import { createHash, randomUUID } from "node:crypto";
import { posix } from "node:path";
import type { KiCadCore } from "./core.ts";
import { diffDocument, ImportError } from "./import.ts";
import { libraryOf, pathInProject, type PartLibraryKind } from "./library-docs.ts";
import { libraryModel, type LibraryModel } from "./model.ts";
import type { DocSession } from "./session.ts";

export interface Part {
  /** What the part is called there. */
  name: string;
  /** KiCad's clipboard text of the part (the core's "copy"). */
  text: string;
}

/** What Save a Copy and Save to Library ask for. */
export interface PartCopy {
  kind: PartLibraryKind;
  parts: Part[];
  /** What the edit is called. */
  what: "Save a Copy" | "Save to Library";
  /** What becomes of a part whose name the library has, for another part: the save is refused, or one of the two stays. */
  there: "refuse" | "keep" | "replace";
  /** The library it goes into, by its path among its owner's files ("": a new one). */
  path: string;
  /** The new library's name. */
  create: string;
}

export interface CopiedParts {
  /** The library's path among its owner's files. */
  path: string;
  /** What its owner's library table calls it (null: it isn't in there). */
  nickname: string | null;
  /** The first part's name there. */
  name: string;
  /** How many were new there, replaced another one, or weren't saved: it had the same part, or another one that was to stay. */
  added: number;
  replaced: number;
  same: number;
  kept: number;
}

const NOUN = { symbols: "symbol", footprints: "footprint" } as const;
const TABLE = { symbols: "sym-lib-table", footprints: "fp-lib-table" } as const;

/** The most text a part may be (a footprint can have a 3D model in it), in KB. */
export const MAX_PART_KB = 32 * 1024;

export function readPartCopy(body: Record<string, unknown>): PartCopy {
  const refuse = (why: string) => new ImportError(400, why);
  const { kind, there = "refuse" } = body;
  const trimmed = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const [path, create] = [trimmed(body.path), trimmed(body.create)];
  if (kind !== "symbols" && kind !== "footprints") throw refuse("kind is symbols or footprints");
  if (there !== "refuse" && there !== "keep" && there !== "replace") throw refuse("there is refuse, keep, or replace");
  const many = Array.isArray(body.parts);
  const parts = ((many ? body.parts : [body]) as Record<string, unknown>[]).map((p): Part => {
    const [name, text] = [trimmed(p?.name), p?.text];
    if (typeof text !== "string" || !text) throw refuse(`text is the ${NOUN[kind]}, as KiCad copies it`);
    if (!name) throw refuse(`A ${NOUN[kind]} needs a name.`);
    return { name, text };
  });
  if (!parts.length) throw refuse(`There are no ${kind} to save.`);
  if (new Set(parts.map((p) => p.name)).size !== parts.length) throw refuse(`Two ${kind} have the same name.`);
  if (path) {
    const library = libraryOf(path);
    if (library?.path !== path || library.kind !== kind) throw refuse(`${path} isn't a library of ${kind}`);
  } else if (!create) throw refuse("A library needs a name.");
  // (It is a file's name on every system, and a nickname in "Library:Part")
  else if (/[\\/:*?"<>|\u0000-\u001f]/.test(create) || /^\.|\.$/.test(create) || create.length > 100)
    throw refuse('A library\'s name can\'t start or end with a period, or have any of \\ / : * ? " < > | in it.');
  return { kind, parts, what: many ? "Save to Library" : "Save a Copy", there, path, create: path ? "" : create };
}

/** How much a copy adds, in bytes. */
export const sizeOf = (copy: PartCopy) => copy.parts.reduce((n, p) => n + p.text.length, 0);

/** The parts of @a copy into the document @a h, which is the caller's to change. @a placeholder: a part that was only there
 *  for the library to have one. */
function paste(model: LibraryModel, h: number, { kind, parts, there, what }: PartCopy, library: string, placeholder?: string) {
  const done = { added: 0, replaced: 0, same: 0, kept: 0 };
  const named = () => new Map(model.items(h).filter((i) => !i.parent).map((i) => [i.ref ?? "", i.kiid]));
  const edit = (request: Parameters<LibraryModel["edit"]>[1], failed: string) => {
    const r = model.edit(h, request);
    if (!r.ok) throw new ImportError(422, r.error ?? failed);
    return r;
  };
  /** The part as KiCad writes it, whichever copy of it this is. */
  const written = (kiid: string) => edit({ op: "copy", kiid }, "").text!.replace(/\(uuid "[^"]*"\)/g, "");
  const taken: string[] = [];
  for (const { name, text } of parts) {
    const had = named();
    const old = had.get(name);
    const { kiid } = edit({ op: "paste", text }, `The ${NOUN[kind]} ${name} can't be read.`);
    if (!kiid) throw new ImportError(422, `The ${NOUN[kind]} ${name} can't be read.`);
    const rename = (which: string, as: string) => model.edit(h, { op: "rename", kiid: which, name: as });
    if (!old) {
      // (Named as it was where it comes from, it has its name already)
      if (named().get(name) !== kiid) {
        const r = rename(kiid, name);
        if (!r.ok) throw new ImportError(422, r.error ?? `${name} doesn't work as a name.`);
      }
      done.added++;
      continue;
    }
    // Another one has the name: out of its way, to see whether it's the same part
    const theirs = written(old);
    let n = 1;
    while (!rename(old, `${name}_${n}`).ok) n++;
    edit({ op: "rename", kiid, name }, `${name} doesn't work as a name.`);
    const same = written(kiid) === theirs;
    if (!same && there === "replace") {
      const before = named().size;
      edit({ op: "delete", kiid: old }, "");
      if (named().size !== before - 1) throw new ImportError(409, `${library} has symbols that are derived from ${name}, so it can't be replaced.`);
      done.replaced++;
      continue;
    }
    if (what === "Save a Copy") {
      let free = 1;
      while (had.has(`${name}_${free}`)) free++;
      throw new ImportError(409, `${library} already has a ${NOUN[kind]} named ${name}.`, { free: `${name}_${free}` });
    }
    if (!same && there === "refuse") taken.push(name);
    edit({ op: "delete", kiid }, "");
    edit({ op: "rename", kiid: old, name }, "");
    done[same ? "same" : "kept"]++;
  }
  if (taken.length)
    throw new ImportError(409, `${library} already has ${taken.length === 1 ? `another ${NOUN[kind]} named ${taken[0]}` : `${taken.length} other ${kind} of the same names`}.`, { there: taken });
  if (placeholder) edit({ op: "delete", kiid: placeholder }, "");
  return done;
}

/** @a copy into the library its `path` names, whose open document is @a doc, by @a author. */
export function copyInto(doc: DocSession, copy: PartCopy, author: string): Omit<CopiedParts, "nickname"> {
  const { path, what } = copy;
  const model = doc.model as LibraryModel;
  const live = doc.copyNow();
  try {
    const target = doc.copyNow();
    try {
      const done = paste(model, target, copy, posix.basename(path).replace(/\.(kicad_sym(dir)?|pretty)$/i, ""));
      const { ops } = diffDocument(model, live, target, () => doc.copyNow());
      if (ops.length) {
        const r = doc.applyImport(doc.seq, ops, author, { doc: `copy:${randomUUID()}`, seq: 1, what });
        if (!r.ok) throw new Error(`${what} into ${path}: ${r.error}`);
      }
      return { path, name: copy.parts[0].name, ...done };
    } finally {
      model.free(target);
    }
  } finally {
    model.free(live);
  }
}

/** Whose libraries they are: where a row of the table says they are, and the rows before there is a table. */
const OWNER = {
  project: { root: "${KIPRJMOD}", rows: () => [] },
  org: { root: "${SHAREDCOPPER_ORG_LIBS}", rows: () => [] },
  // (KiCad's default, its own table with the official libraries, as app/src/collab/library-tables-dialog.ts has it)
  user: {
    root: "${SHAREDCOPPER_USER_LIBS}",
    rows: (table: string) => [{ nickname: "KiCad", uri: `\${KICAD10_TEMPLATE_DIR}/${table}`, type: "Table", options: "", descr: "", enabled: true, visible: true }],
  },
};

export type PartsOwner = keyof typeof OWNER;

/** What a new library needs of its owner's files: their paths, and what one has. */
export interface OwnerFiles {
  paths: readonly string[];
  read(path: string): Promise<Uint8Array | null>;
}

/** What @a owner's library table calls the library at @a path (null: it isn't in there). */
export async function nicknameOf(core: KiCadCore, owner: PartsOwner, kind: PartLibraryKind, path: string, has: OwnerFiles): Promise<string | null> {
  const table = has.paths.includes(TABLE[kind]) ? await has.read(TABLE[kind]) : null;
  if (!table) return null;
  const { rows = [] } = JSON.parse(core.libTableRead(NOUN[kind], new TextDecoder().decode(table))) as { rows?: { nickname: string; uri: string }[] };
  return rows.find((r) => r.uri === `${OWNER[owner].root}/${path}`)?.nickname ?? null;
}

/** The files of a new library with the parts of @a copy in it, and the library table with its row. `expect`: the table as
 *  it was read, for the save to refuse if it changed meanwhile. */
export async function newLibrary(core: KiCadCore, owner: PartsOwner, copy: PartCopy, has: OwnerFiles) {
  const { kind, create } = copy;
  const table = TABLE[kind];
  const path = `libs/${create}.${kind === "symbols" ? "kicad_sym" : "pretty"}`;
  const taken = () => new ImportError(409, `There is already a library named ${create}.`);
  if (has.paths.some((p) => libraryOf(p)?.path.toLowerCase() === path.toLowerCase())) throw taken();

  const now = has.paths.includes(table) ? await has.read(table) : null;
  type Row = { nickname: string };
  let rows: Row[] = OWNER[owner].rows(table);
  if (now) {
    const r = JSON.parse(core.libTableRead(NOUN[kind], new TextDecoder().decode(now))) as { ok: boolean; error?: string; rows?: Row[] };
    if (!r.ok || !r.rows) throw new ImportError(422, `The library table (${table}) can't be read: ${r.error}`);
    rows = r.rows;
  }
  const { row } = JSON.parse(core.libTableRowFor(NOUN[kind], `${OWNER[owner].root}/${path}`)) as { row: Row };
  if (rows.some((r) => r.nickname === row.nickname)) throw taken();
  const w = JSON.parse(core.libTableWrite(NOUN[kind], JSON.stringify([...rows, row]))) as { ok: boolean; error?: string; text?: string };
  if (!w.ok || !w.text) throw new ImportError(422, `The library table (${table}) can't be written: ${w.error}`);

  const utf8 = new TextEncoder();
  const model = libraryModel(core, libraryOf(path)!);
  // (KiCad reads no footprint library without a footprint)
  const [file, start] =
    kind === "symbols"
      ? [posix.basename(path), '(kicad_symbol_lib (version 20241209) (generator "kicad_symbol_editor") (generator_version "9.0"))\n']
      : ["placeholder.kicad_mod", '(footprint "placeholder" (version 20241229) (generator "pcbnew") (generator_version "9.0") (layer "F.Cu"))\n'];
  const h = model.fromFiles(new Map([[file, utf8.encode(start)]]));
  try {
    const done = paste(model, h, copy, create, kind === "footprints" ? model.items(h)[0].kiid : undefined);
    const files = new Map<string, Uint8Array>([[table, utf8.encode(w.text)]]);
    for (const [file, data] of model.toFiles(h, new Map()).files) files.set(pathInProject(path, kind === "footprints", file), data);
    const expect: Record<string, string | null> = { [table]: now && createHash("sha256").update(now).digest("hex") };
    return { copied: { path, nickname: row.nickname, name: copy.parts[0].name, ...done } satisfies CopiedParts, files, expect };
  } finally {
    model.free(h);
  }
}
