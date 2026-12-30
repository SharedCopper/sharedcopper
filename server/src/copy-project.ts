// SPDX-License-Identifier: AGPL-3.0-or-later
// Make a Copy: a project's files under another name, as KiCad's File > Save As… renames them (each editor's SaveFileAs()
// in upstream/kicad). POST /api/projects with a JSON body's `copy` (main.ts) makes the copy into a new repo.

/** The files named after their project, at its top. Libraries aren't: the library tables name them. */
const NAMED = /^[^/]+\.(kicad_pro|kicad_sch|kicad_pcb|kicad_prl|kicad_dru|kicad_jobset|wbk)$/;

/** A string as KiCad's files quote it. */
const quoted = (s: string) => `"${s.replace(/[\\"]/g, "\\$&")}"`;

/** Why a project can't be copied under the name asked for (a sentence for the person). */
export class CopyNameError extends Error {
  readonly status = 400;
}

/** Where @a path of a project named @a from is in one named @a to. */
export function copiedPath(path: string, from: string, to: string): string {
  const dot = path.lastIndexOf(".");
  return NAMED.test(path) && path.slice(0, dot) === from ? to + path.slice(dot) : path;
}

/**
 * The files of project @a from as those of one named @a to: the files named after it, the project's name in its
 * sheets' instances (@a sheets: their paths), the root sheet's in the board's footprints, and the project file's own.
 * @a others: the paths of the repository's other files, which the copy has too.
 */
export function copiedFiles(files: Map<string, Uint8Array>, sheets: ReadonlySet<string>, others: readonly string[], from: string, to: string): Map<string, Uint8Array> {
  if (from === to) return files;
  const edit = (data: Uint8Array, old: string, now: string) => Buffer.from(Buffer.from(data).toString("utf8").replaceAll(old, () => now));
  const taken = new Set([...files.keys(), ...others].filter((p) => copiedPath(p, from, to) === p).map((p) => p.toLowerCase()));
  const out = new Map<string, Uint8Array>();
  for (const [path, data] of files) {
    const at = copiedPath(path, from, to);
    if (at !== path && taken.has(at.toLowerCase())) throw new CopyNameError(`The project already has another file named ${at}. Choose a different name.`);
    let now = data;
    // (None of these can be inside a text of the file: a quote there is escaped)
    if (sheets.has(path)) now = edit(data, `(project ${quoted(from)}`, `(project ${quoted(to)}`);
    else if (at === `${to}.kicad_pcb`) now = edit(data, `(sheetfile ${quoted(`${from}.kicad_sch`)})`, `(sheetfile ${quoted(`${to}.kicad_sch`)})`);
    else if (at === `${to}.kicad_pro`) now = edit(data, `"filename": ${JSON.stringify(path)}`, `"filename": ${JSON.stringify(at)}`);
    out.set(at, now);
  }
  return out;
}
