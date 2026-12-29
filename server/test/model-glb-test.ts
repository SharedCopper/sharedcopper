// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The 3D view's models (server/src/model-glb.ts), with a stand-in for the thread with KiCad's loaders:
//
//  - a file is converted once, whoever asks, and read from disk after that; its scene is kept for the renders
//  - a scene the renders made is used instead of the file
//  - a name that ends in .wrl finds the library's .step; one the library doesn't have isn't asked for again
//  - a file no loader reads says why, and isn't tried again; one that ends the thread doesn't take the next with it
//  - the file itself (Export 3D), a STEP one before the VRML one asked for
//  - the library being out of reach is an error, not "no such model"
//  - the list of the library's models, from its repository's trees, kept on disk; asked for again after a failure
//
//   node --test server/test/model-glb-test.ts

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { sha256 } from "../src/blobs.ts";
import { ModelError, ModelGlbs } from "../src/model-glb.ts";
import { Packages3D, SceneCache } from "../src/models.ts";

const dir = mkdtempSync(join(tmpdir(), "sc-model-glb-"));
const worker = join(dir, "worker.mjs");
writeFileSync(
  worker,
  `import { parentPort } from "node:worker_threads";
let n = 0;
parentPort.on("message", ({ id, name, data, scene }) => {
  const text = new TextDecoder().decode(data);
  if (text === "ends the thread") process.exit(3);
  if (text === "no model") return parentPort.postMessage({ id, ok: false, error: "nothing in it" });
  const say = (s) => new TextEncoder().encode(s);
  parentPort.postMessage({ id, ok: true, glb: say((scene ? "scene " + new TextDecoder().decode(scene) : name + " " + text) + " #" + ++n), scene: scene ? null : say("made of " + text) });
});`,
);
const bytes = (s: string) => new TextEncoder().encode(s);
const text = (g: { gz: Buffer } | null) => g && gunzipSync(g.gz).toString();

const asked: string[] = [];
let down = true;
const files: Record<string, string> = { "A.3dshapes/One.step": "one", "A.3dshapes/Two.step": "two" };
const library = {
  name: "test",
  id: "test",
  async get(path: string) {
    asked.push(path);
    if (path.includes("Down")) throw new Error("out of reach");
    return path in files ? bytes(files[path]) : null;
  },
  async list() {
    if (down) throw new Error("out of reach");
    return [...Object.keys(files), "B.3dshapes/Three.step", "B.3dshapes/README.md"];
  },
};
const scenes = new SceneCache(join(dir, "scenes"));
const make = () => new ModelGlbs({ coreDir: dir, dir: join(dir, "glb"), library, scenes, workerUrl: pathToFileURL(worker) });
const glbs = make();
after(() => glbs.close());

test("a file is converted once, and kept", async () => {
  const [a, b] = await Promise.all([glbs.library("A.3dshapes/One.step"), glbs.glb("other.step", bytes("one"))]);
  assert.match(text(a)!, /\.step one #1$/);
  assert.equal(text(b), text(a));
  assert.equal(a!.tag, sha256(bytes("one")));
  assert.equal(new TextDecoder().decode(scenes.get(`${a!.tag}.3dc`)!), "made of one");
  const again = make();
  assert.equal(text(await again.library("A.3dshapes/One.step")), text(a));
  await again.close();
});

test("a scene the renders made is used", async () => {
  scenes.put(`${sha256(bytes("rendered"))}.3dc`, bytes("from the renders"));
  assert.match(text(await glbs.glb("x.step", bytes("rendered")))!, /^scene from the renders/);
});

test("library names: .wrl finds .step, a missing one is asked for once, and only models", async () => {
  assert.match(text(await glbs.library("A.3dshapes/Two.wrl"))!, /Two\.step two/);
  asked.length = 0;
  assert.equal(await glbs.library("A.3dshapes/None.step"), null);
  assert.equal(await glbs.library("A.3dshapes/None.step"), null);
  assert.deepEqual(asked, ["A.3dshapes/None.step"]);
  for (const path of ["A.3dshapes/readme.txt", "../x.3dshapes/One.step", "A.3dshapes/b/One.step", "One.step"]) assert.equal(await glbs.library(path), null, path);
  assert.equal(asked.length, 1);
  await assert.rejects(glbs.library("A.3dshapes/Down.step"), (e: Error) => !(e instanceof ModelError) && /out of reach/.test(e.message));
});

test("the file itself: a STEP one is preferred to the VRML one asked for", async () => {
  files["A.3dshapes/Both.wrl"] = "mesh";
  files["A.3dshapes/Both.step"] = "solid";
  files["A.3dshapes/Mesh.wrl"] = "mesh only";
  const got = async (path: string, solid?: boolean) => {
    const f = await glbs.libraryFile(path, solid);
    return f && [f.name, new TextDecoder().decode(f.data)];
  };
  assert.deepEqual(await got("A.3dshapes/Both.wrl"), ["A.3dshapes/Both.wrl", "mesh"]);
  assert.deepEqual(await got("A.3dshapes/Both.wrl", true), ["A.3dshapes/Both.step", "solid"]);
  assert.deepEqual(await got("A.3dshapes/Mesh.wrl", true), ["A.3dshapes/Mesh.wrl", "mesh only"]);
  assert.deepEqual(await got("A.3dshapes/Two.wrl", true), ["A.3dshapes/Two.step", "two"]);
  assert.equal(await got("A.3dshapes/Never.wrl", true), null);
});

test("a file that doesn't load says why, and the next one still does", async () => {
  await assert.rejects(glbs.glb("x.step", bytes("no model")), (e: Error) => e instanceof ModelError && e.message === "nothing in it");
  const [bad, good] = await Promise.allSettled([glbs.glb("x.step", bytes("ends the thread")), glbs.glb("y.step", bytes("fine"))]);
  assert.equal(bad.status, "rejected");
  assert.ok(bad.status === "rejected" && bad.reason instanceof ModelError);
  assert.equal(good.status === "fulfilled" && text(good.value), "y.step fine #1");
  await assert.rejects(glbs.glb("x.step", bytes("ends the thread")), ModelError);
});

test("the library's list: models only, by library, and asked for again after a failure", async () => {
  await assert.rejects(glbs.list(), /out of reach/);
  down = false;
  const { gz, tag } = await glbs.list();
  const said = JSON.parse(gunzipSync(gz).toString()) as { library: string; models: Record<string, string[]> };
  assert.equal(said.library, "test");
  assert.deepEqual(said.models.B, ["Three.step"]);
  assert.ok(said.models.A.includes("One.step"));
  assert.equal((await glbs.list()).tag, tag);
});

test("KiCad's library is listed from its repository, once", async () => {
  const repo = join(dir, "packages3D");
  mkdirSync(join(repo, "Package_SO.3dshapes", "more"), { recursive: true });
  for (const f of ["LICENSE.md", "Package_SO.3dshapes/SOIC-8.step", "Package_SO.3dshapes/µSOP.step", "Package_SO.3dshapes/more/x.step"]) writeFileSync(join(repo, f), f);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]).toString().trim();
  git("init", "--quiet");
  git("config", "uploadpack.allowFilter", "true");
  git("add", ".");
  git("commit", "--quiet", "-m", "models");
  const cache = join(dir, "library");
  const lock = { version: "1", commit: git("rev-parse", "HEAD"), url: pathToFileURL(repo).href };
  const listed = ["Package_SO.3dshapes/SOIC-8.step", "Package_SO.3dshapes/µSOP.step"];
  assert.deepEqual((await new Packages3D(lock, cache).list()).sort(), listed);
  assert.deepEqual(readdirSync(cache), [`${lock.commit}.files.json`]);
  // From the disk now; a repository that isn't there says so
  rmSync(join(repo, ".git"), { recursive: true });
  assert.deepEqual((await new Packages3D(lock, cache).list()).sort(), listed);
  await assert.rejects(new Packages3D({ ...lock, commit: "0".repeat(40) }, cache).list(), /git fetch/);
  assert.ok(!existsSync(join(cache, `${"0".repeat(40)}.files.json`)));
});
