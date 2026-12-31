// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The project's files for a Python plugin that reads them from disk itself (plugins/python/src/_project.py): what a
// download has, in KiCad 10's format.

import { LIMITS } from "./limits";

/** One of the files that came, one after the other: the board, or a zip of what is in the folder @a name. */
export interface OnDisk {
  name: string;
  size: number;
  zip: boolean;
}

/** null: there is none. */
async function read(url: string) {
  const res = await fetch(`${url}?format=kicad10&force=1`, { cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
  if (Number(res.headers.get("Content-Length")) > LIMITS.projectBytes) {
    void res.body?.cancel();
    throw new Error(`the files are over ${LIMITS.projectBytes >> 20} MB`);
  }
  const said = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get("Content-Disposition") ?? "");
  return { name: said ? decodeURIComponent(said[1]) : "", data: await res.arrayBuffer() };
}

export async function projectOnDisk({ id, name }: { id: string; name: string }) {
  const zip = await read(`/api/projects/${encodeURIComponent(id)}/download`);
  if (!zip) throw new Error("the project is no longer available");
  const data = new Uint8Array(zip.data);
  return { parts: [{ name: `${name}/`, size: data.length, zip: true }], data };
}

/** Of a board without a project: its file, and those of its settings and rules. */
export async function boardOnDisk(id: string) {
  const at = `/api/boards/${encodeURIComponent(id)}`;
  const [board, settings] = await Promise.all([read(`${at}/download`), read(`${at}/project-file`)]);
  if (!board) throw new Error("the board is no longer available");
  const files = settings ? [board, settings] : [board];
  const parts = files.map(({ name, data }) => ({ name: name.endsWith(".zip") ? "" : name, size: data.byteLength, zip: name.endsWith(".zip") }));
  return { parts, data: new Uint8Array(await new Blob(files.map((f) => f.data)).arrayBuffer()) };
}
