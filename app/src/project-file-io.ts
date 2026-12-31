// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A project's files as the server has them now, for what keeps files of its own there (the simulator's models and
// workbook, jobsets).

import type { ProjectFiles } from "./account-types";
import type { ImportAnswer } from "./collab/import-plan";

export const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
const filesOf = (project: string) => `/api/projects/${encodeURIComponent(project)}/files`;

/** What is at @a url, or null. */
export async function readUrl(url: string) {
  // (Asked for again each time: it can have changed)
  const res = await fetch(url, { cache: "no-cache" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.arrayBuffer();
}

export const readFile = (project: string, path: string) => readUrl(`${filesOf(project)}/${encodePath(path)}`);

export async function listFiles(project: string) {
  const res = await fetch(filesOf(project));
  if (!res.ok) throw new Error(`The project's files can't be read: HTTP ${res.status}`);
  return ((await res.json()) as ProjectFiles).files;
}

/** Write a file of the project (@a dryRun: only say what would change). */
export async function writeFile(project: string, name: string, data: Uint8Array<ArrayBuffer>, dryRun = false): Promise<ImportAnswer> {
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

/** Save @a text as the project's file @a name, where it still has @a was ("": none); throws @a changed when it has something
 *  else. */
export async function saveTextFile(project: string, name: string, text: string, was: string, changed: string) {
  const path = (await listFiles(project)).find((f) => f.path.toLowerCase() === name.toLowerCase())?.path;
  const there = path && (await readFile(project, path));
  if ((there ? new TextDecoder().decode(there) : "") !== was) throw new Error(changed);
  await writeFile(project, path ?? name, new TextEncoder().encode(text));
}
