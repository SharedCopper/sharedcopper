// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, test } from "bun:test";
import { readManifest } from "../../src/plugins/manifest";

const plugin = (o: object = {}) =>
  JSON.stringify({
    identifier: "com.example.price",
    name: "Price",
    description: "Prices the board",
    runtime: { type: "web" },
    actions: [{ identifier: "price", name: "Price Board", description: "Price it", entrypoint: "price", scopes: ["pcb"] }],
    sharedcopper: { main: "main.js", permissions: ["design:read", "net:parts.example.com"] },
    ...o,
  });
const error = (text: string) => {
  const r = readManifest(text);
  return r.ok ? "" : r.error;
};

describe("plugin.json", () => {
  test("a good one", () => {
    const r = readManifest(plugin());
    expect(r.ok && r.manifest).toEqual({
      identifier: "com.example.price",
      name: "Price",
      description: "Prices the board",
      runtime: "web",
      scripts: ["main.js"],
      permissions: ["design:read", "net:parts.example.com"],
      actions: [{ identifier: "price", name: "Price Board", description: "Price it", scopes: ["pcb"] }],
      checks: [],
      symbol: [],
    });
  });

  test("its checks are some of its actions", () => {
    const own = (checks?: unknown) => plugin({ sharedcopper: { main: "main.js", checks } });
    const r = readManifest(own(["price", "price"]));
    expect(r.ok && r.manifest.checks).toEqual(["price"]);
    for (const checks of ["price", ["cost"], [null], {}]) expect(error(own(checks))).toContain('"sharedcopper.checks" must be a list of identifiers');
    expect(error(plugin({ sharedcopper: { main: "main.js", symbol: ["cost"] } }))).toContain('"sharedcopper.symbol" must be a list of identifiers');
  });

  test("without permissions it asks for none, and one asked for twice counts once", () => {
    const own = (permissions?: string[]) => readManifest(plugin({ sharedcopper: { main: "main.js", permissions } }));
    const [none, twice] = [own(), own(["files", "files"])];
    expect(none.ok && none.manifest.permissions).toEqual([]);
    expect(twice.ok && twice.manifest.permissions).toEqual(["files"]);
  });

  test("a host is a public name, and nothing wider", () => {
    for (const p of ["net:*", "net:*.example.com", "net:", "net:localhost", "net:127.0.0.1", "net:[::1]", "net:example.com:8080", "net:example.com/x", "net:EXAMPLE.com", "net:-a.com", "net:a..com", "everything", "__proto__", 5, null])
      expect(error(plugin({ sharedcopper: { main: "main.js", permissions: [p] } }))).toContain("isn't a permission");
  });

  test("the script is one in the package", () => {
    for (const main of ["../main.js", "/main.js", "https://x.example/main.js", "a/../../b.js", "main.html", "a//b.js", "data:text/javascript,1.js"])
      expect(error(plugin({ sharedcopper: { main } }))).toContain('"sharedcopper.main" must be the path of a .js file');
  });

  test("a Python one is KiCad's own file", () => {
    const python = (entrypoint: unknown, o: object = {}) =>
      plugin({
        runtime: { type: "python", min_version: "3.9" },
        sharedcopper: undefined,
        actions: ["a1", "a2"].map((identifier) => ({ identifier, name: "A", description: "A", scopes: ["pcb"], "show-button": true, entrypoint })),
        ...o,
      });
    const r = readManifest(python("./src/main.py"));
    expect(r.ok && r.manifest).toMatchObject({ runtime: "python", scripts: ["src/main.py"], permissions: ["design:read", "design:write", "files", "clipboard"] });
    const less = readManifest(python("main.py", { sharedcopper: { permissions: ["design:read"] } }));
    expect(less.ok && less.manifest.permissions).toEqual(["design:read"]);
    for (const path of ["../main.py", "/main.py", "a/../../b.py", "main.sh", "a//b.py"]) expect(error(python(path))).toContain('action 1: "entrypoint" must be the path of a .py file');
    expect(error(python(undefined))).toBe('plugin.json: action 1: "entrypoint" must be text, and not empty');
  });

  test("what is wrong is said", () => {
    expect(error("{")).toContain("isn't valid JSON");
    expect(error("[]")).toBe("plugin.json: must be a JSON object");
    expect(error(plugin({ name: " " }))).toBe('plugin.json: "name" must be text, and not empty');
    expect(error(plugin({ identifier: "1x" }))).toContain("isn't a valid identifier");
    expect(error(plugin({ runtime: { type: "exec" } }))).toContain('must be "web" or "python"');
    expect(error(plugin({ actions: [{ identifier: "a1" }] }))).toBe('plugin.json: action 1: "name" must be text, and not empty');
    const a = { identifier: "a1", name: "A", description: "A" };
    expect(error(plugin({ actions: [a, a] }))).toContain("the same identifier");
    expect(error(plugin({ actions: [{ ...a, scopes: ["everywhere"] }] }))).toContain('"scopes" must be a list of any of');
  });
});
