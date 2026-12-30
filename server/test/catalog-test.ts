// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's catalog (server/src/catalog.ts), from a catalog of this test's own:
//
//  - each package in its newest version that this KiCad takes; what isn't as it should be is left out
//  - the themes with their colors, what each is for, and whether it's light; a broken one is left out
//  - a package only as the list says it is; its file is kept, and asked for once
//  - its libraries' 3D models, out of their packages, where a board that is drawn finds them
//  - no private address, no plain http, and no more bytes than allowed, whatever a host redirects to
//  - the last list when the catalog is down, after a restart too
//
//   node --test server/test/catalog-test.ts

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { readColor, readTheme } from "../../app/src/color-theme.ts";
import { Catalog, CatalogModels, isPrivate, readPackages } from "../src/catalog.ts";
import { BoardRenderer, SceneCache, type ModelLibrary } from "../src/models.ts";
import type { JobRunner } from "../src/jobs.ts";

const sha = (d: Uint8Array | string) => createHash("sha256").update(d).digest("hex");
const theme = (name: string, more: object) => JSON.stringify({ meta: { name, version: 5 }, ...more });
const zip = (files: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));

const files: Record<string, Uint8Array> = {
  "/dusk.zip": zip({
    "metadata.json": "{}",
    "colors/dusk.json": theme("Dusk", { board: { background: "rgb(20, 20, 30)", copper: { f: "rgb(200, 90, 40)" } }, schematic: { background: "#fafafa", wire: "rgb(1, 2, 3)" } }),
    "colors/dusk-paper.json": theme("Dusk Paper (Schematic only)", { schematic: { background: "rgba(250, 250, 240, 1.0)" } }),
  }),
  "/broken.zip": zip({ "colors/broken.json": "no JSON" }),
  "/other.zip": zip({ "colors/other.json": theme("Other", { board: { background: "rgb(0, 0, 0)" } }) }),
  "/parts.zip": zip({ "symbols/Parts.kicad_sym": "(kicad_symbol_lib)", "3dmodels/Parts.3dshapes/a.step": "a model", "secret.step": "not one" }),
};
const asked: string[] = [];
let down = false;
const redirects: Record<string, string> = { "/moved.zip": "/parts.zip", "/inside.zip": "https://127.0.0.1/parts.zip", "/plain.zip": "http://example.com/parts.zip" };

const version = (path: string, more: object = {}) => ({
  version: "1.0",
  status: "stable",
  kicad_version: "7.0",
  download_url: `http://ORIGIN${path}`,
  download_sha256: sha(files[path] ?? files["/parts.zip"]),
  download_size: 100,
  ...more,
});
const pkg = (identifier: string, type: string, versions: object[]) => ({
  identifier,
  type,
  name: identifier,
  description: "d",
  author: { name: "Ada" },
  license: "MIT",
  resources: { homepage: `https://${identifier}.example` },
  versions,
});
const packages = [
  pkg("dusk", "colortheme", [version("/dusk.zip")]),
  pkg("broken", "colortheme", [version("/broken.zip")]),
  pkg("other", "colortheme", [version("/other.zip", { download_sha256: sha("else") })]),
  pkg("parts", "library", [
    version("/parts.zip", { version: "1.9" }),
    version("/parts.zip", { version: "1.10" }),
    version("/parts.zip", { version: "3.0", kicad_version: "11.0" }),
    version("/parts.zip", { version: "2.0", status: "deprecated" }),
    version("/parts.zip", { version: "1.11", kicad_version_max: "9.99" }),
  ]),
  pkg("moved", "library", [version("/moved.zip")]),
  pkg("inside", "library", [version("/inside.zip")]),
  pkg("plain", "library", [version("/plain.zip", { download_sha256: sha("plain") })]),
  pkg("huge", "library", [version("/parts.zip", { download_size: 1e9 })]),
  pkg("old", "library", [version("/parts.zip", { kicad_version_max: "8.0" })]),
  pkg("../up", "library", [version("/parts.zip")]),
  { type: "library" },
  null,
];

const server = createServer((req, res) => {
  const path = req.url!.split("?")[0];
  asked.push(path);
  if (down) return void res.writeHead(503).end();
  const origin = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const list = JSON.stringify({ packages }).replaceAll("ORIGIN", origin);
  if (path === "/repository.json") return void res.end(JSON.stringify({ packages: { url: `http://${origin}/packages.json`, sha256: sha(list) } }));
  if (path === "/packages.json") return void res.end(list);
  if (redirects[path]) return void res.writeHead(302, { location: redirects[path] }).end();
  return files[path] ? void res.end(files[path]) : void res.writeHead(404).end();
});
await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
after(() => server.close());

const dir = mkdtempSync(join(tmpdir(), "sc-catalog-"));
const said: string[] = [];
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/repository.json`;
const catalog = new Catalog(url, dir, (t) => said.push(t));
const count = (path: string) => asked.filter((p) => p === path).length;

test("the list: each package's newest version that this KiCad takes, and nothing that isn't as it should be", async () => {
  const all = await catalog.of("library");
  assert.deepEqual(
    all.map((p) => [p.identifier, p.version]),
    [["inside", "1.0"], ["moved", "1.0"], ["parts", "1.10"], ["plain", "1.0"]],
  );
  assert.deepEqual(all[2], {
    identifier: "parts",
    name: "parts",
    description: "d",
    author: "Ada",
    license: "MIT",
    url: "https://parts.example",
    version: "1.10",
    sha256: sha(files["/parts.zip"]),
    bytes: 100,
  });
  assert.throws(() => readPackages({}), /no packages/);
});

test("3D models: a package's, by the folder KiCad gives it, and KiCad's own beside them; a board that is drawn has them", async () => {
  const own: ModelLibrary = { name: "KiCad's", id: "k", get: async (p) => (p === "A.3dshapes/b.step" ? strToU8("KiCad's model") : null), list: async () => ["A.3dshapes/b.step"] };
  const models = new CatalogModels(own, catalog);
  const at = async (path: string) => Buffer.from((await models.get(path)) ?? "none").toString("utf8");
  assert.equal(await at("3rd-party/3dmodels/parts/Parts.3dshapes/a.step"), "a model");
  assert.equal(await at("A.3dshapes/b.step"), "KiCad's model");
  for (const p of ["Parts.3dshapes/b.step", "../secret.step", "../../3dmodels/parts/Parts.3dshapes/no.step"]) assert.equal(await at(`3rd-party/3dmodels/parts/${p}`), "none", p);
  assert.equal(await at("3rd-party/3dmodels/nobody/Parts.3dshapes/a.step"), "none");
  await assert.rejects(models.get("3rd-party/3dmodels/plain/Parts.3dshapes/a.step"));

  const names = ["/models3d/3rd-party/3dmodels/parts/Parts.3dshapes/a.step", "/models3d/3rd-party/3dmodels/plain/x.step", "/models3d/3rd-party/3dmodels/parts/no.step", "/models3d/A.3dshapes/b.step"];
  const listed = names.map((expanded, i) => ({ reference: `U${i}`, model: expanded, expanded, path: "", scene: "" }));
  let given: Record<string, Uint8Array> = {};
  const jobs = {
    pcbModels: async () => ({ models: listed, projectDir: "/project/" }),
    pcbRender: async (o: { libraryFiles: Record<string, Uint8Array> }) => ((given = o.libraryFiles), { newScenes: {}, models: listed.map((m) => ({ ...m, loaded: o.libraryFiles[m.expanded.slice(10)] })), views: {} }),
  } as unknown as JobRunner;
  const drawn = await new BoardRenderer(jobs, models, new SceneCache(mkdtempSync(join(tmpdir(), "sc-scenes-"))), () => {}).render({ pcb: strToU8(""), pro: null, stem: "b" }, async () => null, {});
  assert.deepEqual(Object.keys(given).sort(), [names[0].slice(10), names[3].slice(10)].sort());
  assert.equal(drawn.retry, false);
  assert.deepEqual(drawn.models.missing.map((m) => [m.reference, m.reason]), [["U1", "its package in KiCad's catalog couldn't be downloaded"], ["U2", "not in KiCad's catalog"]]);
});

test("themes: what each is for and its colors; a broken one and one with other bytes are left out", async () => {
  const themes = await catalog.themes();
  assert.deepEqual(
    themes.map((t) => [t.name, t.pcb, t.schematic]),
    [
      ["Dusk", { light: false, background: "#14141e" }, { light: true, background: "#fafafa" }],
      ["Dusk Paper", undefined, { light: true, background: "#fafaf0" }],
    ],
  );
  assert.equal(themes[0].author, "Ada");
  assert.equal(themes[0].url, "https://dusk.example");
  assert.deepEqual(themes[0].colors.board, { background: "rgb(20, 20, 30)", copper: { f: "rgb(200, 90, 40)" } });
  assert.match(themes[0].id, /^dusk-[a-z0-9]{11}$/);
  assert.ok(said.some((s) => /broken/.test(s)) && said.some((s) => /isn't the file the catalog lists/.test(s)), said.join("\n"));
  await catalog.themes();
  assert.equal(count("/dusk.zip"), 1);
});

test("a package: its bytes, kept; not one the list doesn't have, nor one on a private or a plain host", async () => {
  const is = sha(files["/parts.zip"]);
  assert.deepEqual(new Uint8Array(await catalog.package("parts", is)), files["/parts.zip"]);
  await catalog.package("parts", is);
  assert.equal(count("/parts.zip"), 1);
  await assert.rejects(catalog.package("parts", sha("x")), { status: 404 });
  const fresh = () => new Catalog(url, mkdtempSync(join(tmpdir(), "sc-catalog-")), (t) => said.push(t));
  assert.deepEqual(new Uint8Array(await fresh().package("moved", is)), files["/parts.zip"]);
  await assert.rejects(fresh().package("inside", is), { status: 502 });
  assert.match(said.at(-1)!, /private network/);
  await assert.rejects(fresh().package("plain", sha("plain")), { status: 502 });
  assert.match(said.at(-1)!, /isn't an https address/);
  for (const a of ["10.1.2.3", "127.0.0.1", "192.168.1.1", "169.254.169.254", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) assert.ok(isPrivate(a), a);
  for (const a of ["192.0.2.1", "2001:db8::1"]) assert.ok(!isPrivate(a), a);
});

test("down: the list there was, after a restart too; none at all says so", async () => {
  down = true;
  const again = new Catalog(url, dir, (t) => said.push(t));
  assert.equal((await again.of("library")).length, 4);
  assert.equal((await again.themes()).length, 2);
  const none = new Catalog(url, mkdtempSync(join(tmpdir(), "sc-catalog-")), () => {});
  await assert.rejects(none.of("library"), { status: 502 });
  await assert.rejects(none.of("library"), { status: 502 });
  down = false;
});

test("a theme file: what isn't one, and colors that aren't", () => {
  assert.throws(() => readTheme("x", "a.json"), /isn't a KiCad color theme/);
  assert.throws(() => readTheme(theme("x", { board: { background: "url(https://example.com)" } }), "a.json"), /no colors for a board or a schematic/);
  assert.throws(() => readTheme("[]", "a.json"), /no colors/);
  assert.equal(readTheme(theme("", { schematic: { wire: "rgb(0,0,0)", extra: 5 } }), "colors/Mine.json").name, "Mine");
  assert.deepEqual(readColor("rgba(1, 2, 3, 0.5)"), [1, 2, 3]);
  assert.equal(readColor("red; }"), null);
});
