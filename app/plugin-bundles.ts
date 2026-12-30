// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The plugins that come with the app (../plugins/<folder>: plugin.json and src/main.ts), as src/plugins/plugins.ts has
// them: virtual:sharedcopper-plugins has their manifests, and each one's script (one classic script, as text, which is what
// a plugin's box starts) is a chunk of its own, loaded when it first runs. ../plugins/python is the script for all plugins
// that are written in Python, made the same way.

import { rolldown } from "rolldown";
import type { Plugin } from "vite";

const ALL = "virtual:sharedcopper-plugins";
const ONE = "virtual:sharedcopper-plugin/";

/** @a plugins: by folder, where the files of its package are that the build of the core makes ("calc.wasm": its URL). */
export function pluginBundles(plugins: Record<string, Record<string, string>>): Plugin {
  let at = (path: string) => path;
  return {
    name: "sharedcopper-plugins",
    configResolved({ root }) {
      at = (path) => `${root.replace(/\/[^/]+$/, "")}/plugins/${path}`;
    },
    resolveId: (id) => (id === ALL || id.startsWith(ONE) ? `\0${id}` : null),
    async load(id) {
      if (id === `\0${ALL}`) {
        const all = Object.entries(plugins);
        const manifests = all.map(([folder], i) => `import m${i} from ${JSON.stringify(`${at(`${folder}/plugin.json`)}?raw`)};`);
        const one = all.map(([folder, files], i) => `{ manifest: m${i}, files: ${JSON.stringify(files)}, script: () => import("${ONE}${folder}").then((m) => m.default) }`);
        // (Each line of the lock: a file's sha256, and where it's from)
        manifests.push(`import lock from ${JSON.stringify(`${at("../python.lock")}?raw`)};`);
        const python = `{ wheels: [...lock.matchAll(/\\/([^\\/\\s]+\\.whl)\\s/g)].map((m) => m[1]), script: () => import("${ONE}python").then((m) => m.default) }`;
        return `${manifests.join("\n")}\nexport const ours = [${one.join(", ")}];\nexport const python = ${python};`;
      }
      if (!id.startsWith(`\0${ONE}`)) return null;
      const bundle = await rolldown({
        input: at(`${id.slice(ONE.length + 1)}/src/main.ts`),
        platform: "browser",
        // (What Emscripten writes for Node.js, which a plugin never runs in)
        external: [/^node:/, "ws"],
        moduleTypes: { ".py": "text" },
        transform: { define: { "import.meta": "{}" } },
        resolve: { alias: { "@sharedcopper/ngspice": at("../build/wasm/spice/ngspice.mjs"), "@sharedcopper/pyodide": at("../build/python"), "@sharedcopper/plugin/design": at("api/src/design.ts"), "@sharedcopper/plugin": at("api/src/index.ts") } },
        onLog: (level, log) => {
          if (level === "warn") this.warn(log);
        },
      });
      const { output } = await bundle.generate({ format: "iife", minify: true, codeSplitting: false });
      for (const file of await bundle.watchFiles) this.addWatchFile(file);
      await bundle.close();
      if (output.length !== 1) throw new Error(`plugins/${id.slice(ONE.length + 1)}: its script must be one file`);
      return `export default ${JSON.stringify(output[0].code)};`;
    },
  };
}
