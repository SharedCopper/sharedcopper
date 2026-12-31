// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The files that simulation models are in, as they are now: the project's own, and KiCad's beside its symbol libraries.

import { encodePath, listFiles, readFile, readUrl, saveTextFile, writeFile } from "../project-file-io";
import type { WantedFile } from "../protocol";

/** The file that a circuit of @a project's wants; null: there is none. */
export async function modelFile(project: string, { name, library }: WantedFile): Promise<ArrayBuffer | null> {
  if (library) return readUrl(`/symlib/${encodePath(name)}`);
  const there = await readFile(project, name);
  if (there) return there;
  // Named on Windows, where "opa.lib" is OPA.LIB too
  const same = (await listFiles(project).catch(() => [])).filter((f) => f.path !== name && f.path.toLowerCase() === name.toLowerCase());
  return same.length === 1 ? readFile(project, same[0].path) : null;
}

/** The files that @a project has simulation models in, as a part names them. */
export const modelFiles = async (project: string) => (await listFiles(project)).filter((f) => f.kind === "simulation").map((f) => f.path);

/** Add a model file to @a project, beside its schematic; never over another one. */
export async function addModelFile(project: string, name: string, data: Uint8Array<ArrayBuffer>) {
  const plan = await writeFile(project, name, data, true);
  if (plan.files.some((f) => f.action !== "added" && f.action !== "unchanged")) throw new Error(`The project has another ${name} already. Rename one of them.`);
  if (plan.files.some((f) => f.action === "added")) await writeFile(project, name, data, false);
}

/** Save @a text as the simulator's workbook @a name of @a project, where it still has @a was. */
export const saveWorkbook = (project: string, name: string, text: string, was: string) =>
  saveTextFile(project, name, text, was, "Somebody else has saved this project's simulations since you opened them. Save again to replace theirs.");
