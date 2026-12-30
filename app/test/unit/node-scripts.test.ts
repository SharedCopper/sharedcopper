// SPDX-License-Identifier: AGPL-3.0-or-later
//
// scripts/ runs the core's worker and the collaboration session in plain Node, which only strips types: none of the
// files they load may use syntax that needs compiling (parameter properties, enums).

import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "../../..");
const ENTRIES = ["scripts/exchange/exchange-footprints.ts", "scripts/exchange/node-core.ts", "scripts/project/update-pcb.ts", "scripts/autoroute/route.ts", "app/src/core.worker.ts"];

/** Every file of ours that @a entries load, through any import but a type's. */
function loaded(entries: string[]) {
  const seen = new Set<string>();
  const todo = [...entries];
  for (let f = todo.pop(); f; f = todo.pop()) {
    if (seen.has(f)) continue;
    seen.add(f);
    for (const m of readFileSync(f, "utf8").matchAll(/^\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+"(\.[^"]+)"|\bimport\("(\.[^"]+)"\)|^import "(\.[^"]+)"/gm)) {
      const at = resolve(dirname(f), m[1] ?? m[2] ?? m[3]);
      const file = [at, `${at}.ts`, join(at, "index.ts")].find((p) => p.endsWith(".ts") && existsSync(p));
      if (file) todo.push(file);
    }
  }
  return [...seen];
}

test("what the scripts load from the app runs in plain Node", () => {
  const files = loaded(ENTRIES.map((f) => join(root, f)));
  expect(files.length).toBeGreaterThan(20);
  // (the compiler says it, not Node: a distribution's Node can come without its TypeScript support)
  const tsc = join(root, "app/node_modules/typescript/bin/tsc");
  const args = ["--ignoreConfig", "--noEmit", "--erasableSyntaxOnly", "--allowImportingTsExtensions", "--skipLibCheck", "--target", "es2022", "--module", "esnext", "--moduleResolution", "bundler", "--pretty", "false"];
  const r = spawnSync(process.execPath, [tsc, ...args, ...files], { cwd: root, encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26 });
  expect(r.error).toBeUndefined();
  const ours = new Set(files.map((f) => relative(root, f).replaceAll("\\", "/")));
  // TS1294: "This syntax is not allowed when 'erasableSyntaxOnly' is enabled." (Types that don't resolve this way don't matter here)
  const told = r.stdout.split("\n").filter((l) => / error TS1294: /.test(l) && ours.has(l.replace(/\(.*$/, "").replaceAll("\\", "/")));
  expect(told).toEqual([]);
});
