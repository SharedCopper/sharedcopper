// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The plugins that a project offers to whoever works on it (plans/m18-plugins.md): each a folder in "plugins" of its
// repository, with a plugin.json. The server only lists them, with what identifies their content; the page decides what
// is one that it can run, and each person turns it on for themselves (app/src/plugins/list.ts).

import { createHash } from "node:crypto";
import type { ProjectPlugins } from "../../app/src/account-types.ts";

export const PLUGINS_DIR = "plugins/";
/** (The page's own limits are app/src/plugins/limits.ts: a larger one isn't offered) */
const MOST_BYTES = 60 * 1024 * 1024;
const MOST_FILES = 2000;
const MOST_MANIFEST = 256 * 1024;

interface RepoFile {
  path: string;
  bytes: number;
  /** git's id for its contents. */
  blob: string;
  special?: string;
}

/** SHA-256 of files by git's ids: an id's contents never change. */
const hashes = new Map<string, string>();
const REMEMBER = 10_000;
const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");

async function hashOf(file: RepoFile, read: (path: string) => Promise<Uint8Array | null>) {
  let hash = hashes.get(file.blob);
  if (!hash) {
    const data = await read(file.path);
    if (!data) return null;
    hash = sha256(data);
    if (hashes.size >= REMEMBER) hashes.clear();
    hashes.set(file.blob, hash);
  }
  return hash;
}

/** The plugins among @a files of a repository. */
export async function projectPlugins(files: RepoFile[], read: (path: string) => Promise<Uint8Array | null>): Promise<ProjectPlugins> {
  const folders = new Map<string, RepoFile[]>();
  for (const f of files) {
    const m = /^plugins\/[^/]+\//.exec(f.path);
    if (m) folders.set(m[0], [...(folders.get(m[0]) ?? []), f]);
  }
  const plugins: ProjectPlugins["plugins"] = [];
  for (const [folder, own] of folders) {
    const json = own.find((f) => f.path === `${folder}plugin.json`);
    if (!json || json.bytes > MOST_MANIFEST || own.some((f) => f.special) || own.length > MOST_FILES || own.reduce((n, f) => n + f.bytes, 0) > MOST_BYTES) continue;
    const manifest = await read(json.path);
    const lines: string[] = [];
    for (const f of own) {
      const hash = await hashOf(f, read);
      if (hash) lines.push(`${hash} ${f.path.slice(folder.length)}\n`);
    }
    // (Somebody deleted a part of it meanwhile)
    if (!manifest || lines.length < own.length) continue;
    plugins.push({ folder, manifest: Buffer.from(manifest).toString("utf8"), files: own.map((f) => f.path.slice(folder.length)), version: sha256(lines.sort().join("")) });
  }
  return { plugins };
}
