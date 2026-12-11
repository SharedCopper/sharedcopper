// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Project thumbnails end to end (server/src/thumbnails.ts, plans/project-thumbnails.md): a server of this checkout
// with a data dir and the core, KiCad's pic_programmer demo uploaded twice (with its PCB, and without it), and:
//
//  T1 the default with a PCB: the 3D front view (with the models module; else the PCB's top), a PNG
//  T2 each kind a viewer may ask for: 480×360 PNGs (the 3D views: KiCad's raytracer size), the right kind drawn
//  T3 a kind that isn't one: 400; revalidating: 304 by ETag
//  T4 the schematic-only project: "auto" is the root sheet around its part with the most pins (no fallback)
//  T5 the project's choice (PUT .../thumbnail/settings): what the lists get without ?kind; a bad kind is 400
//  T6 an uploaded image: shown as sent; an SVG refused (415); removed: back to "auto"
//  T7 a schematic change draws the schematic kinds again once quiet (THUMBNAIL_QUIET_S=1), not the PCB's
//  T8 GET /api/repos lists the repo's thumbnail URL
//
//   scripts/thumbnails-test.sh
// Output: --out (results.json, server.log, the PNGs)

import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { testAccount, TEST_ORG, withTestAccount } from "./test-org.ts";

const { values: opt } = parseArgs({
  options: {
    core: { type: "string" },
    fonts: { type: "string" },
    project: { type: "string" },
    out: { type: "string" },
    port: { type: "string", default: "8797" },
  },
});
for (const k of ["core", "project", "out"] as const) if (!opt[k]) throw new Error(`--${k} is required`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { zipSync } = createRequire(join(root, "server/src/main.ts"))("fflate") as typeof import("fflate");
const out = resolve(opt.out!);
mkdirSync(out, { recursive: true });
if (readdirSync(out).length) throw new Error(`${out} is not empty`);
const port = Number(opt.port);
const base = `http://127.0.0.1:${port}`;

const checks: { name: string; ok: boolean; detail?: unknown }[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  checks.push({ name, ok, ...(detail !== undefined ? { detail } : {}) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail !== undefined ? ` ${JSON.stringify(detail).slice(0, 900)}` : ""}`);
};

const data = join(out, "data");
const app = join(out, "app");
mkdirSync(app);
writeFileSync(join(app, "index.html"), "<!doctype html><title>SharedCopper</title>");
const serverLog: string[] = [];
let server: ChildProcess | null = null;
const log = () => serverLog.join("");

async function startServer() {
  const args = withTestAccount([join(root, "server/src/main.ts"), "--core", opt.core!, "--port", String(port), "--data", data, "--app", app, ...(opt.fonts ? ["--fonts", opt.fonts] : [])]);
  const s = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SHAREDCOPPER_REVISION: "thumbnails-test", PUBLIC_URL: base, THUMBNAIL_QUIET_S: "1" } });
  s.stdout!.on("data", (d) => serverLog.push(String(d)));
  s.stderr!.on("data", (d) => serverLog.push(String(d)));
  await new Promise<void>((ok, fail) => {
    const t = setInterval(() => {
      if (log().includes("listening on")) {
        clearInterval(t);
        ok();
      }
    }, 50);
    s.on("exit", (code) => {
      clearInterval(t);
      fail(new Error(`server exited ${code}: ${log().slice(-2000)}`));
    });
    setTimeout(() => fail(new Error("the server did not start")), 120000);
  });
  return s;
}

/** The project folder as a zip's files (the folder at the top), without the files @a leave names. */
function zipOf(dir: string, leave: (path: string) => boolean = () => false) {
  const files: Record<string, Uint8Array> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const rel = relative(dir, p).split("\\").join("/");
      if (statSync(p).isDirectory()) walk(p);
      else if (!leave(rel)) files[`${basename(dir)}/${rel}`] = new Uint8Array(readFileSync(p));
    }
  };
  walk(dir);
  return zipSync(files);
}

/** A PNG's size from its header, or null when it isn't a PNG. */
function pngSize(b: Uint8Array) {
  if (b.length < 24 || b[0] !== 0x89 || b[1] !== 0x50) return null;
  const v = new DataView(b.buffer, b.byteOffset);
  return { w: v.getUint32(16), h: v.getUint32(20) };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

let status = 0;
try {
  server = await startServer();
  const owner = testAccount(data, { login: "test", name: "Test" });
  const cookie = { cookie: owner.cookie };

  const upload = async (zip: Uint8Array, title: string) => {
    const f = new FormData();
    f.set("zip", new Blob([zip]), "project.zip");
    f.set("org", TEST_ORG);
    f.set("title", title);
    const r = await fetch(`${base}/api/projects`, { method: "POST", body: f, headers: cookie });
    if (r.status !== 201) throw new Error(`upload ${title}: ${r.status} ${await r.text()}`);
    return (await r.json()) as { id: string; board: string | null; name: string };
  };
  const dir = resolve(opt.project!);
  const withBoard = await upload(zipOf(dir), "With PCB");
  const schOnly = await upload(
    zipOf(dir, (p) => p.endsWith(".kicad_pcb")),
    "Schematic only",
  );
  check("upload: both projects", !!withBoard.board && !schOnly.board, { withBoard: withBoard.board, schOnly: schOnly.board });

  /** GET a thumbnail, waiting out 503s; the response, its bytes, and a copy in the output. */
  const get = async (project: string, kind?: string, name = kind ?? "default", headers: Record<string, string> = {}) => {
    const url = `${base}/api/projects/${project}/thumbnail${kind ? `?kind=${kind}` : ""}`;
    for (let i = 0; ; i++) {
      const r = await fetch(url, { headers: { ...cookie, ...headers } });
      if (r.status === 503 && i < 20) {
        await wait(2000);
        continue;
      }
      const body = new Uint8Array(await r.arrayBuffer());
      if (r.ok) writeFileSync(join(out, `${project.slice(0, 8)}-${name}.png`), body);
      return { r, body };
    }
  };
  /** The log's line for the newest drawing of @a project's @a kind. */
  const drawn = (project: string, kind: string) => [...log().matchAll(new RegExp(`thumbnail ${project} \\([^)]*\\) ${kind}\\b[^\\n]*`, "g"))].map((m) => m[0]);

  // T1 the default with a PCB
  const models = !log().includes("no 3D views");
  const t1 = await get(withBoard.id);
  const want1 = models ? "iso-front" : "pcb-top";
  const line1 = drawn(withBoard.id, "auto").at(-1) ?? "";
  check(`T1 default with a PCB: a PNG, drawn as ${want1}`, t1.r.status === 200 && t1.r.headers.get("content-type") === "image/png" && !!pngSize(t1.body) && line1.includes(`as ${want1}`), {
    status: t1.r.status,
    size: pngSize(t1.body),
    line: line1,
  });

  // T2 each kind
  for (const kind of ["iso-front", "iso-back", "pcb-top", "pcb-bottom", "schematic-part", "schematic-sheet"]) {
    const t = await get(withBoard.id, kind);
    const size = pngSize(t.body);
    const line = drawn(withBoard.id, kind).at(-1) ?? "";
    const flat = !kind.startsWith("iso");
    const sized = flat ? size?.w === 480 && size?.h === 360 : !!size && size.w <= 480 && size.h <= 360 && size.w > 300;
    const as = models || flat ? !line.includes(" as ") : line.includes(" as pcb-");
    check(`T2 ${kind}: a PNG of the right size, drawn as itself`, t.r.status === 200 && sized && as, { status: t.r.status, size, line });
  }

  // T3 a bad kind; ETag revalidation
  const bad = await fetch(`${base}/api/projects/${withBoard.id}/thumbnail?kind=image`, { headers: cookie });
  const etag = t1.r.headers.get("etag") ?? "";
  const again = await get(withBoard.id, undefined, "revalidated", { "if-none-match": etag });
  check("T3 ?kind=image is 400; If-None-Match: 304", bad.status === 400 && again.r.status === 304 && !!etag, { bad: bad.status, again: again.r.status, etag, cache: t1.r.headers.get("cache-control") });

  // T4 the schematic-only project
  const t4 = await get(schOnly.id);
  const line4 = drawn(schOnly.id, "auto").at(-1) ?? "";
  check("T4 schematic only: auto is the root sheet around its main part, 480×360", t4.r.status === 200 && pngSize(t4.body)?.w === 480 && line4.includes("auto as schematic-part at "), {
    status: t4.r.status,
    size: pngSize(t4.body),
    line: line4,
  });

  // T5 the project's choice
  const settings = (body: unknown, method = "PUT") =>
    fetch(`${base}/api/projects/${withBoard.id}/thumbnail/settings`, { method, headers: { ...cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
  const set = await settings({ kind: "pcb-bottom" });
  const setBody = await set.json();
  const t5 = await get(withBoard.id, undefined, "choice");
  const t5line = drawn(withBoard.id, "pcb-bottom").at(-1) ?? "";
  const badKind = await settings({ kind: "sideways" });
  const noImage = await settings({ kind: "image" });
  check("T5 the project's choice: what the lists get; a bad kind 400; image without one 400", set.status === 200 && t5.r.status === 200 && !!t5line && badKind.status === 400 && noImage.status === 400, {
    set: setBody,
    t5: t5.r.status,
    badKind: badKind.status,
    noImage: noImage.status,
  });

  // T6 an uploaded image
  const png = t4.body;
  const put = (body: Uint8Array, type: string) => fetch(`${base}/api/projects/${withBoard.id}/thumbnail/image`, { method: "PUT", headers: { ...cookie, "content-type": type }, body });
  const up = await put(png, "image/png");
  const upBody = (await up.json()) as { kind: string; image: boolean };
  const shown = await get(withBoard.id, undefined, "uploaded");
  const svg = await put(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"), "image/svg+xml");
  const del = await fetch(`${base}/api/projects/${withBoard.id}/thumbnail/image`, { method: "DELETE", headers: cookie });
  const delBody = (await del.json()) as { kind: string; image: boolean };
  check(
    "T6 upload: shown as sent; an SVG 415; removed: auto",
    up.status === 200 && upBody.kind === "image" && Buffer.from(shown.body).equals(Buffer.from(png)) && svg.status === 415 && delBody.kind === "auto" && !delBody.image,
    { up: upBody, shown: shown.r.status, svg: svg.status, del: delBody },
  );

  // T7 a schematic change: the schematic kinds drawn again, not the PCB's
  const before = { part: drawn(withBoard.id, "schematic-part").length, top: drawn(withBoard.id, "pcb-top").length };
  const rootFile = readdirSync(dir).find((f) => f.endsWith(".kicad_pro"))!.replace(/\.kicad_pro$/, ".kicad_sch");
  const sch = readFileSync(join(dir, rootFile), "utf8");
  const changed = sch.replace(/\(property "Value" "([^"]*)"/, (_, v: string) => `(property "Value" "${v}-changed"`);
  const f = new FormData();
  f.set("files", new Blob([changed]), rootFile);
  f.set("source", "thumbnails-test");
  const imp = await fetch(`${base}/api/projects/${withBoard.id}/files`, { method: "POST", body: f, headers: cookie });
  const impBody = await imp.text();
  let after = before;
  for (let i = 0; i < 60 && after.part === before.part; i++) {
    await wait(1000);
    after = { part: drawn(withBoard.id, "schematic-part").length, top: drawn(withBoard.id, "pcb-top").length };
  }
  check("T7 a schematic change: schematic-part drawn again, pcb-top not", imp.status === 200 && after.part > before.part && after.top === before.top, {
    import: imp.status,
    body: imp.status === 200 ? undefined : impBody.slice(0, 400),
    before,
    after,
    line: drawn(withBoard.id, "schematic-part").at(-1),
  });

  // T8 the repo list
  const repos = (await (await fetch(`${base}/api/repos`, { headers: cookie })).json()) as { repos: { name: string; thumbnail: string | null }[] };
  check(
    "T8 /api/repos: each repo's thumbnail URL",
    repos.repos.length >= 2 && repos.repos.every((r) => r.thumbnail && /^\/api\/projects\/[^/]+\/thumbnail$/.test(r.thumbnail)),
    repos.repos.map((r) => ({ name: r.name, thumbnail: r.thumbnail })),
  );
} catch (e) {
  check("ran", false, String((e as Error).stack ?? e));
} finally {
  server?.kill();
  writeFileSync(join(out, "server.log"), log());
  writeFileSync(join(out, "results.json"), JSON.stringify(checks, null, 2));
  const failed = checks.filter((c) => !c.ok);
  console.log(`${checks.length - failed.length}/${checks.length} passed`);
  if (failed.length) status = 1;
}
process.exit(status);
