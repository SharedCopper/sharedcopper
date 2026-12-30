// SPDX-License-Identifier: AGPL-3.0-or-later
// A plugin's package, from a zip or a folder.

import { expect, test } from "bun:test";
import { LIMITS } from "../../src/plugins/limits";
import { readPackage } from "../../src/plugins/package";
import { unzip } from "../../src/unzip";
import { zipFiles } from "../../src/zip";

const bytes = (t: string) => new Uint8Array(new TextEncoder().encode(t));
const about = JSON.stringify({
  identifier: "com.example.hello",
  name: "Hello",
  description: "Says hello.",
  runtime: { type: "web" },
  actions: [{ identifier: "hello", name: "Say Hello", description: "Say it.", scopes: ["pcb"] }],
  sharedcopper: { main: "main.js", permissions: [] },
});
const files = (o: Record<string, string> = {}) => Object.entries({ "plugin.json": about, "main.js": "1", ...o }).map(([path, t]) => ({ path, data: bytes(t) }));
const zip = (f: { path: string; data: Uint8Array }[]) => new Uint8Array(zipFiles(f.map(({ path, data }) => ({ name: path, data }))));

test("a zip gives back what went in", async () => {
  const out = await unzip(zip(files({ "a/ü.txt": "text", empty: "" })), 10_000, "too much");
  expect(out.map((f) => f.name)).toEqual(["plugin.json", "main.js", "a/ü.txt", "empty"]);
  expect(new TextDecoder().decode(out[2].data)).toBe("text");
});

test("a zip that isn't right", async () => {
  await expect(unzip(bytes("no"), 100, "too much")).rejects.toThrow("isn't a zip");
  await expect(unzip(bytes("nothing like a zip at all, though long enough"), 100, "too much")).rejects.toThrow("isn't a zip");
  await expect(unzip(zip(files()), 100, "too much")).rejects.toThrow("too much");
  // One bit of the first file's data (after its header and name)
  const damaged = zip(files());
  damaged[30 + "plugin.json".length + 5] ^= 1;
  await expect(unzip(damaged, 10_000, "too much")).rejects.toThrow("damaged");
  // Cut off, with the end of another behind it
  const whole = zip(files());
  await expect(unzip(whole.slice(40), 10_000, "too much")).rejects.toThrow("damaged");
});

test("the same content is the same version, as a zip, a folder, or in a folder of a zip", async () => {
  const plain = await readPackage(files());
  const wrapped = files().map((f) => ({ ...f, path: `hello-1.0/plugins/${f.path}` }));
  const junk = [...wrapped, { path: "__MACOSX/hello/._plugin.json", data: bytes("x") }, { path: "hello-1.0/plugins/.git/HEAD", data: bytes("x") }];
  const others = await Promise.all([readPackage(files().reverse()), readPackage(wrapped), readPackage(junk), readPackage([{ path: "Hello.ZIP", data: zip(junk) }])]);
  for (const p of others) {
    expect(p.version).toBe(plain.version);
    expect([...p.files.keys()].sort()).toEqual(["main.js", "plugin.json"]);
  }
});

test("another content is another version, and so is another name for it", async () => {
  const versions = await Promise.all([files(), files({ "main.js": "2" }), files({ "a.txt": "1" }), files({ "b.txt": "1" })].map(async (f) => (await readPackage(f)).version));
  expect(new Set(versions).size).toBe(4);
});

test("what isn't a plugin", async () => {
  await expect(readPackage([{ path: "readme.txt", data: bytes("x") }])).rejects.toThrow("no plugin.json");
  await expect(readPackage(files().slice(0, 1))).rejects.toThrow("\"main.js\", the script that plugin.json names, isn't in the package");
  await expect(readPackage([...files(), ...Array.from({ length: LIMITS.packageFiles }, (_, i) => ({ path: `${i}`, data: bytes("") }))])).rejects.toThrow("at most 2,000 files");
  await expect(readPackage([...files(), { path: "big", data: new Uint8Array(LIMITS.packageBytes) }])).rejects.toThrow("at most 60 MB");
});

test("a Python plugin has its programs, and needs only what is here", async () => {
  const actions = ["a1", "a2"].map((id) => ({ identifier: id, name: "A", description: "A", entrypoint: `${id}.py` }));
  const python = (o: Record<string, string>) =>
    Object.entries({ "plugin.json": JSON.stringify({ identifier: "com.example.py", name: "Py", description: "Py", runtime: { type: "python" }, actions }), ...o }).map(([path, text]) => ({ path, data: bytes(text) }));
  expect((await readPackage(python({ "a1.py": "", "a2.py": "", "requirements.txt": "kicad-python\n" }))).manifest.runtime).toBe("python");
  await expect(readPackage(python({ "a1.py": "" }))).rejects.toThrow("\"a2.py\", the script that plugin.json names, isn't in the package");
  await expect(readPackage(python({ "a1.py": "", "a2.py": "", "requirements.txt": "pandas" }))).rejects.toThrow("needs the Python package pandas");
});
