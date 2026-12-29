// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Save a Copy (the library editors): a symbol or a footprint, as KiCad's clipboard text, into another library. Into one
// that is there, it's a group of its document, so whoever has that library open sees it come in and its history has it.
// A new library is made with the part in it (an empty footprint library is nothing: a folder without files), with its
// row in the library table.

import { createHash, randomUUID } from "node:crypto";
import { posix } from "node:path";
import type { KiCadCore } from "./core.ts";
import { diffDocument, ImportError } from "./import.ts";
import { libraryOf, pathInProject, type PartLibraryKind } from "./library-docs.ts";
import { libraryModel, type LibraryModel } from "./model.ts";
import type { DocSession } from "./session.ts";

/** What Save a Copy asks for. */
export interface PartCopy {
  kind: PartLibraryKind;
  /** KiCad's clipboard text of the part (the core's "copy"). */
  text: string;
  /** What the part is called there. */
  name: string;
  /** The library it goes into, by its path among its owner's files ("": a new one). */
  path: string;
  /** The new library's name. */
  create: string;
}

export interface CopiedPart {
  /** The library's path among its owner's files. */
  path: string;
  name: string;
}

const NOUN = { symbols: "symbol", footprints: "footprint" } as const;
const TABLE = { symbols: "sym-lib-table", footprints: "fp-lib-table" } as const;

/** The most text a part may be (a footprint can have a 3D model in it), in KB. */
export const MAX_PART_KB = 32 * 1024;

export function readPartCopy(body: Record<string, unknown>): PartCopy {
  const refuse = (why: string) => new ImportError(400, why);
  const { kind, text } = body;
  const trimmed = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const [name, path, create] = [trimmed(body.name), trimmed(body.path), trimmed(body.create)];
  if (kind !== "symbols" && kind !== "footprints") throw refuse("kind is symbols or footprints");
  if (typeof text !== "string" || !text) throw refuse(`text is the ${NOUN[kind]}, as KiCad copies it`);
  if (!name) throw refuse(`A ${NOUN[kind]} needs a name.`);
  if (path) {
    const library = libraryOf(path);
    if (library?.path !== path || library.kind !== kind) throw refuse(`${path} isn't a library of ${kind}`);
  } else if (!create) throw refuse("A library needs a name.");
  // (It is a file's name on every system, and a nickname in "Library:Part")
  else if (/[\\/:*?"<>|\u0000-\u001f]/.test(create) || /^\.|\.$/.test(create) || create.length > 100)
    throw refuse('A library\'s name can\'t start or end with a period, or have any of \\ / : * ? " < > | in it.');
  return { kind, text, name, path, create: path ? "" : create };
}

/** The part of @a copy into the document @a h, which is the caller's to change. A name in use there is refused with one
 *  that is free. @a placeholder: a part that was only there for the library to have one. */
function paste(model: LibraryModel, h: number, { kind, text, name }: PartCopy, library: string, placeholder?: string) {
  const made = model.edit(h, { op: "paste", text });
  if (!made.ok || !made.kiid) throw new ImportError(422, made.error ?? `This ${NOUN[kind]} can't be read.`);
  const { kiid } = made;
  if (placeholder) model.edit(h, { op: "delete", kiid: placeholder });
  const parts = model.items(h).filter((i) => !i.parent);
  if (parts.find((i) => i.kiid === kiid)?.ref === name) return;
  const rename = (as: string) => model.edit(h, { op: "rename", kiid, name: as });
  const r = rename(name);
  if (r.ok) return;
  if (!parts.some((i) => i.kiid !== kiid && i.ref === name)) throw new ImportError(422, r.error ?? `${name} doesn't work as a name.`);
  let n = 1;
  while (!rename(`${name}_${n}`).ok) n++;
  throw new ImportError(409, `${library} already has a ${NOUN[kind]} named ${name}.`, { free: `${name}_${n}` });
}

/** @a copy into the library its `path` names, whose open document is @a doc, by @a author. */
export function copyInto(doc: DocSession, copy: PartCopy, author: string): CopiedPart {
  const { path, name } = copy;
  const model = doc.model as LibraryModel;
  const live = doc.copyNow();
  try {
    const target = doc.copyNow();
    try {
      paste(model, target, copy, posix.basename(path).replace(/\.(kicad_sym(dir)?|pretty)$/i, ""));
      const { ops } = diffDocument(model, live, target, () => doc.copyNow());
      const r = doc.applyImport(doc.seq, ops, author, { doc: `copy:${randomUUID()}`, seq: 1, what: "Save a Copy" });
      if (!r.ok) throw new Error(`Save a Copy into ${path}: ${r.error}`);
      return { path, name };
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

/** The files of a new library with the part of @a copy in it, and the library table with its row. `expect`: the table as
 *  it was read, for the save to refuse if it changed meanwhile. */
export async function newLibrary(core: KiCadCore, owner: PartsOwner, copy: PartCopy, has: OwnerFiles) {
  const { kind, name, create } = copy;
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
    paste(model, h, copy, create, kind === "footprints" ? model.items(h)[0].kiid : undefined);
    const files = new Map<string, Uint8Array>([[table, utf8.encode(w.text)]]);
    for (const [file, data] of model.toFiles(h, new Map()).files) files.set(pathInProject(path, kind === "footprints", file), data);
    const expect: Record<string, string | null> = { [table]: now && createHash("sha256").update(now).digest("hex") };
    return { copied: { path, name } satisfies CopiedPart, files, expect };
  } finally {
    model.free(h);
  }
}
