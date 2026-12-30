// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Plugins that are written in Python, as KiCad's own are. Their box runs a script of ours (../../../plugins/python): the
// interpreter, KiCad's kicad-python, and then the plugin's program. What those are made of is served with the core.

import { python } from "virtual:sharedcopper-plugins";
import type { Manifest } from "./manifest";
import type { Bytes } from "./package";
import { packagesFor, plain, REQUIREMENTS } from "./requirements";

/** What the script in the box asks for beyond the plugin's own files. */
export interface PythonFiles {
  /** The wheels to unpack, and the paths of the plugin's files. */
  list(): Promise<{ wheels: string[]; files: string[] }>;
  read(name: string): Promise<Bytes>;
}

export function pythonFiles(files: () => Promise<string[]>, file: (path: string) => Promise<Bytes>): PythonFiles {
  const served = ["pyodide.asm.wasm", "python_stdlib.zip", ...python.wheels];
  return {
    async list() {
      const all = await files();
      const packages = packagesFor(all.includes(REQUIREMENTS) ? new TextDecoder().decode(await file(REQUIREMENTS)) : "");
      // (A wheel's name starts with its package's: numpy-2.4.6-cp314-….whl)
      return { wheels: packages.map((p) => python.wheels.find((w) => plain(w.split("-")[0]) === p)!), files: all };
    },
    async read(name) {
      if (!served.includes(name)) throw new Error(`There is no ${name}`);
      const r = await fetch(`/core/python/${encodeURIComponent(name)}`);
      if (!r.ok) throw new Error(`Couldn't load Python (HTTP ${r.status})`);
      return new Uint8Array(await r.arrayBuffer());
    },
  };
}

/** The script that a plugin's box starts with. */
export const scriptOf = async (manifest: Manifest, file: (path: string) => Promise<Bytes>): Promise<string> =>
  manifest.runtime === "python" ? python.script() : new TextDecoder().decode(await file(manifest.scripts[0]));
