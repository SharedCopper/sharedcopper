// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The variables in a jobset's paths. The server uses this file too (server/src/jobsets.ts).

/** What the paths of a job may name: ${PROJECTNAME}, ${KIPRJMOD} (the project's folder: here the empty path), and the
 *  project's own text variables. */
export interface PathVariables {
  project: string;
  text: Record<string, string>;
}

/** @a path with its variables. One that nobody knows stays as it is, as in KiCad. */
export function expandPath(path: string, vars: PathVariables): string {
  const known = new Map([...Object.entries(vars.text), ["PROJECTNAME", vars.project], ["KIPRJMOD", "."]]);
  let out = path;
  // (A variable's value may name others)
  for (let i = 0; i < 10; i++) {
    const next = out.replace(/\$\{([^${}]+)\}|\$\(([^$()]+)\)/g, (all, a?: string, b?: string) => known.get(a ?? b!) ?? all);
    if (next === out) break;
    out = next;
  }
  return out.replaceAll("\\", "/");
}

/** The text variables of a .kicad_pro. */
export function textVariables(pro: Uint8Array | null | undefined): Record<string, string> {
  if (!pro) return {};
  const vars = (JSON.parse(new TextDecoder().decode(pro)) as { text_variables?: Record<string, unknown> }).text_variables ?? {};
  return Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)]));
}
