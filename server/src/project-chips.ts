// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The chip modules that a project has of its own (plans/pin-planner.md step 6): JSON files in "chips/" of its repository.
// The server gives them out as they are and uses them for the pin map. They are data and nothing of them runs here;
// whoever reads one checks it first (chips/check.ts).

import { MODULE_BYTES, type ModuleFile, MODULES_DIR, MODULES_MOST } from "../../chips/check.ts";

interface RepoFile {
  path: string;
  bytes: number;
  /** git's id for its contents. */
  blob: string;
  special?: string;
}

/** The files among @a files of a repository that may be chip modules. */
export async function chipFiles(files: RepoFile[], read: (path: string) => Promise<Uint8Array | null>): Promise<ModuleFile[]> {
  const own = files.filter((f) => !f.special && f.path.startsWith(MODULES_DIR) && /^[^/]+\.json$/.test(f.path.slice(MODULES_DIR.length)));
  const found = await Promise.all(
    own.slice(0, MODULES_MOST).map(async ({ path, bytes, blob }): Promise<ModuleFile | null> => {
      if (bytes > MODULE_BYTES) return { path, text: null, version: blob };
      const data = await read(path);
      // (Null: somebody deleted it meanwhile)
      return data && { path, text: Buffer.from(data).toString("utf8"), version: blob };
    }),
  );
  return found.filter((f) => f !== null);
}
