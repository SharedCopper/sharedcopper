// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Compare with File (session.ts compareFile()): which of the files someone chose stand for this document. A board is one
// .kicad_pcb file. A schematic is some or all of its sheets, from wherever they were saved: the project's folder or a zip
// of it (under other directories, perhaps with sheets this one doesn't have), or one sheet alone, perhaps renamed. What
// isn't among them is as it is in the document.

import { posix } from "node:path";

const bad = (status: number, message: string) => Object.assign(new Error(message), { status });

/** Files that KiCad leaves beside a design, which aren't one of its own. */
const LEFTOVER = /^(_autosave-|~|#auto_saved_files#|\.)/;

const named = (files: Map<string, Uint8Array>, ending: string) =>
  [...files].filter(([path]) => path.toLowerCase().endsWith(ending) && !LEFTOVER.test(posix.basename(path)) && !/(^|\/)[^/]+-backups\//.test(path));

/** The board among @a files: the only one, or the one that has this one's name (@a stem). */
export function boardAmong(files: Map<string, Uint8Array>, stem: string): { path: string; data: Uint8Array } {
  const boards = named(files, ".kicad_pcb");
  if (!boards.length) throw bad(404, "No .kicad_pcb file was found. Choose a .kicad_pcb file, or a .zip of the project.");
  const own = boards.filter(([path]) => posix.basename(path) === `${stem}.kicad_pcb`);
  const [found, more] = boards.length === 1 ? boards : own;
  if (!found || more) throw bad(400, `Found ${boards.length} boards. Choose a single .kicad_pcb file.`);
  return { path: found[0], data: found[1] };
}

/** A sheet file's own id, which it keeps when it is renamed. */
const idOf = (text: string) => /^\s*\(kicad_sch\b[^]{0,400}?\(uuid\s+"?([0-9a-f-]{36})/i.exec(text)?.[1].toLowerCase();

/**
 * The sheets among @a files, by the paths this schematic has them at (@a live: its sheet files, path to text; @a root: the
 * first one). With the root sheet among them, the others are where they are beside it; else each is found by its name, or
 * by its id.
 */
export function sheetsAmong(files: Map<string, Uint8Array>, live: Record<string, string>, root: string): Record<string, string> {
  const given = named(files, ".kicad_sch").map(([path, data]) => ({ path, text: new TextDecoder().decode(data) }));
  if (!given.length) throw bad(404, "No .kicad_sch file was found. Choose one or more .kicad_sch files, or a .zip of the project.");
  const paths = Object.keys(live);
  /** The live sheet with @a id, if there is only one. */
  const byId = (id: string | undefined) => {
    const with_ = id ? paths.filter((p) => idOf(live[p]) === id) : [];
    return with_.length === 1 ? with_[0] : undefined;
  };
  const depth = (p: string) => p.split("/").length;
  const roots = given.filter((g) => posix.basename(g.path) === posix.basename(root)).sort((a, b) => depth(a.path) - depth(b.path));
  const top = roots[0] ?? given.find((g) => byId(idOf(g.text)) === root) ?? (given.length === 1 && paths.length === 1 ? given[0] : undefined);
  const out: Record<string, string> = {};
  if (top) {
    out[root] = top.text;
    for (const g of given) {
      if (g === top) continue;
      const path = posix.relative(posix.dirname(top.path), g.path);
      if (!path.startsWith("../")) out[posix.join(posix.dirname(root), path)] = g.text;
    }
    return out;
  }
  for (const g of given) {
    const same = paths.filter((p) => posix.basename(p) === posix.basename(g.path));
    const at = same.length > 1 ? same.find((p) => g.path === p || g.path.endsWith(`/${p}`)) : same[0];
    const path = at ?? byId(idOf(g.text));
    if (path) out[path] = g.text;
  }
  if (!Object.keys(out).length)
    throw bad(400, `${given.length === 1 ? `${posix.basename(given[0].path)} doesn't match` : "None of the files match"} a sheet of this schematic. Choose its .kicad_sch files (the root sheet is ${posix.basename(root)}), or a .zip of the project.`);
  return out;
}
