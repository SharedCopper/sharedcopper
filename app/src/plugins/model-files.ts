// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The files that simulation models are in, as they are now: the project's own, and KiCad's beside its symbol libraries.

import type { ProjectFiles } from "../account-types";
import type { ImportAnswer } from "../collab/import-plan";
import type { WantedFile } from "../protocol";

async function read(url: string) {
  // (Asked for again each time: it can have changed)
  const res = await fetch(url, { cache: "no-cache" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.arrayBuffer();
}

/** The file that a circuit of @a project's wants; null: there is none. */
export async function modelFile(project: string, { name, library }: WantedFile): Promise<ArrayBuffer | null> {
  if (library) return read(`/symlib/${encode(name)}`);
  const files = filesOf(project);
  const there = await read(`${files}/${encode(name)}`);
  if (there) return there;
  // Named on Windows, where "opa.lib" is OPA.LIB too
  const same = (await listed(project).catch(() => [])).filter((f) => f.path !== name && f.path.toLowerCase() === name.toLowerCase());
  return same.length === 1 ? read(`${files}/${encode(same[0].path)}`) : null;
}

const encode = (path: string) => path.split("/").map(encodeURIComponent).join("/");
const filesOf = (project: string) => `/api/projects/${encodeURIComponent(project)}/files`;

async function listed(project: string) {
  const res = await fetch(filesOf(project));
  if (!res.ok) throw new Error(`The project's files can't be read: HTTP ${res.status}`);
  return ((await res.json()) as ProjectFiles).files;
}

/** The files that @a project has simulation models in, as a part names them. */
export const modelFiles = async (project: string) => (await listed(project)).filter((f) => f.kind === "simulation").map((f) => f.path);

/** Add a model file to @a project, beside its schematic; never over another one. */
export async function addModelFile(project: string, name: string, data: Uint8Array<ArrayBuffer>) {
  const plan = await write(project, name, data, true);
  if (plan.files.some((f) => f.action !== "added" && f.action !== "unchanged")) throw new Error(`The project has another ${name} already. Rename one of them.`);
  if (plan.files.some((f) => f.action === "added")) await write(project, name, data, false);
}

/** Save @a text as the simulator's workbook @a name of @a project, where it still has @a was. */
export async function saveWorkbook(project: string, name: string, text: string, was: string) {
  const path = (await listed(project)).find((f) => f.path.toLowerCase() === name.toLowerCase())?.path;
  const there = path && (await read(`${filesOf(project)}/${encode(path)}`));
  if ((there ? new TextDecoder().decode(there) : "") !== was) throw new Error("Somebody else has saved this project's simulations since you opened them. Save again to replace theirs.");
  await write(project, path ?? name, new TextEncoder().encode(text), false);
}

async function write(project: string, name: string, data: Uint8Array<ArrayBuffer>, dryRun: boolean): Promise<ImportAnswer> {
  const form = new FormData();
  form.append("files", new Blob([data]), name);
  form.append("paths", JSON.stringify([name]));
  form.append("exact", "1");
  if (dryRun) form.append("dryRun", "1");
  const res = await fetch(filesOf(project), { method: "POST", body: form });
  const answer = (await res.json().catch(() => ({ error: `HTTP ${res.status}` }))) as ImportAnswer;
  if (!res.ok) throw new Error(answer.error ?? `HTTP ${res.status}`);
  return answer;
}
