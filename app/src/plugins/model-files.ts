// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The files that simulation models are in, as they are now: the project's own, and KiCad's beside its symbol libraries.

import type { ProjectFiles } from "../account-types";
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
  const encode = (path: string) => path.split("/").map(encodeURIComponent).join("/");
  if (library) return read(`/symlib/${encode(name)}`);
  const files = `/api/projects/${encodeURIComponent(project)}/files`;
  const there = await read(`${files}/${encode(name)}`);
  if (there) return there;
  // Named on Windows, where "opa.lib" is OPA.LIB too
  const res = await fetch(files);
  if (!res.ok) return null;
  const same = ((await res.json()) as ProjectFiles).files.filter((f) => f.path !== name && f.path.toLowerCase() === name.toLowerCase());
  return same.length === 1 ? read(`${files}/${encode(same[0].path)}`) : null;
}
