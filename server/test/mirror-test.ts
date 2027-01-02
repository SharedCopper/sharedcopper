// SPDX-License-Identifier: AGPL-3.0-or-later
//
// B3c, mirrors on GitHub or another git host, end to end: a server of this checkout
// (server/src/main.ts) with a copy of the ESP-XB2 head project, a local git host (mirror-host.ts:
// git http-backend behind token auth, and a fake GitHub API that checks the App's JWT and mints
// per-repository tokens), and the git command line as the people working on the mirror:
//
//   1. the config API: bad settings refused (file://, http to another host, a token in the URL, no
//      token, a bad repo or branch); the token never comes back and isn't in the database in clear
//   2. a new token mirror syncs at once: the host's master is SharedCopper's, commit for commit; B3d: the
//      renders branch (KiCad's SVG plots, 3D views, STEP and STL, their index and README.md) pushed after it
//   3. a commit made on the mirror (a fast-forward): imported through B3b's push path as a schematic
//      version by its author; the renders branch redrawn for it, the 3D views and model kept, with the pin map of a chip
//      the Pin Planner knows
//   4. named versions are tags: on the mirror shortly after naming (the "named" sync) and in clones of
//      /<org>/<repo>.git; a second version with the same name gets "-2"
//   5. an import here, a commit there: of different files, merged (both parents) and pushed; of the same file,
//      diverged: the mirror's master untouched, SharedCopper's master on sharedcopper/<Pacific date>, the project
//      list says so; the next sync fast-forwards that branch; a merge on the mirror then comes back in
//   6. B3d: README prose on the mirror comes in without an import; blocked (a second PCB on the
//      mirror): nothing imported, the reason in the status, removing it brings the mirror back in; the
//      board's own 3D model beside the project (${KIPRJMOD}/lib/3d/, only in git) drawn in the 3D views and
//      exported in the STEP, and drawn again when only it changes; docs on the mirror while SharedCopper has
//      an import of its own: merged (both parents), not diverged
//   7. a tag the mirror already has elsewhere: refused, never replaced
//   8. the GitHub App: set only by an owner of the project's org (an editor: 403) whose GitHub sign-in can push
//      to the repository through the App (can't reach it, or only read: 400, saying so); the installation token
//      asked for that repository with contents:write, git authenticated with it
//   9. a server without the App while a project uses it refuses to start; the schedule syncs on its own
//  10. no token in the server's log; DELETE removes the mirror
//
//   node server/test/mirror-test.ts --core <dir> --fonts <dir> --fixture <dir> --out <dir> [--port 8793]
// --fixture: .cache/testboards/esp-xb2-import (live/: the project). Writes <out>/results.json; exits 1
// if any check fails.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer, type AddressInfo } from "node:net";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { writeModule } from "../../chips/check.ts";
import { chipFor } from "../../chips/modules/index.ts";
import { testAccount, testSession, TEST_ORG, withTestAccount } from "./test-org.ts";

const { values: opt } = parseArgs({
  options: {
    core: { type: "string" },
    fonts: { type: "string" },
    fixture: { type: "string" },
    out: { type: "string" },
    port: { type: "string", default: "8793" },
  },
});
for (const k of ["core", "fixture", "out"] as const) if (!opt[k]) throw new Error(`--${k} is required`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { zipSync } = createRequire(join(root, "server/src/main.ts"))("fflate") as typeof import("fflate");
const out = resolve(opt.out!);
mkdirSync(out, { recursive: true });
if (readdirSync(out).length) throw new Error(`${out} is not empty`);
const port = Number(opt.port);
const hostPort = port + 1;
const base = `http://127.0.0.1:${port}`;
const hostBase = `http://127.0.0.1:${hostPort}`;

const checks: { name: string; ok: boolean; detail?: unknown }[] = [];
const results: Record<string, unknown> = { checks, platform: process.platform, git: spawnSync("git", ["version"], { encoding: "utf8" }).stdout.trim() };
const check = (name: string, ok: boolean, detail?: unknown) => {
  checks.push({ name, ok, ...(detail !== undefined ? { detail } : {}) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail !== undefined ? ` ${JSON.stringify(detail).slice(0, 700)}` : ""}`);
};
const log = (msg: string) => console.log(`[${new Date().toISOString().slice(11, 19)}Z] ${msg}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function readTree(dir: string) {
  const files: Record<string, Uint8Array> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      if (name === ".git") continue;
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else files[relative(dir, p).split("\\").join("/")] = new Uint8Array(readFileSync(p));
    }
  };
  walk(dir);
  return files;
}

// ---- secrets the test hands out
const TOKEN = `glpat-${randomBytes(12).toString("hex")}`;
const ADMIN = `admin-${randomBytes(12).toString("hex")}`;
const APP_ID = "424242";
// GitHub users' tokens (signing in with the App): one who may push to acme/board-gh, one who may only read it
const USER_PUSH = `ghu_${randomBytes(12).toString("hex")}`;
const USER_READ = `ghu_${randomBytes(12).toString("hex")}`;
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
// GitHub hands out PKCS#1 ("BEGIN RSA PRIVATE KEY")
writeFileSync(join(out, "app.pem"), keys.privateKey.export({ type: "pkcs1", format: "pem" }));
writeFileSync(join(out, "app.pub.pem"), keys.publicKey.export({ type: "spki", format: "pem" }));
writeFileSync(join(out, "mirror.key"), `${randomBytes(32).toString("base64")}\n`);

// ---- git, as a user runs it (no system or global config)
const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(out, "gitconfig"), GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", GIT_CEILING_DIRECTORIES: dirname(out) };
writeFileSync(join(out, "gitconfig"), "[init]\n\tdefaultBranch = master\n[advice]\n\tdetachedHead = false\n");
const gitLog: string[] = [];
/** SharedCopper's own remote as Test (startServer): a token as the password, for that origin only. */
let scAuth: string[] = [];
function git(cwd: string, args: string[], who = "Erin") {
  const r = spawnSync("git", ["-c", `user.name=${who}`, "-c", `user.email=${who.toLowerCase()}@example.com`, ...scAuth, ...args], { cwd, env: gitEnv, encoding: "utf8" });
  gitLog.push(`$ git ${args.join(" ")}  (${cwd}, exit ${r.status})\n${r.stdout}${r.stderr}`);
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
}
const gitOk = (cwd: string, args: string[], who?: string) => {
  const r = git(cwd, args, who);
  if (r.code) throw new Error(`git ${args.join(" ")}: exit ${r.code}: ${r.err}`);
  return r.out;
};
/** The mirror as its owner sees it (the admin credentials, as a header: never in the URL). */
const admin = ["-c", `http.${hostBase}/.extraHeader=Authorization: Basic ${Buffer.from(`admin:${ADMIN}`).toString("base64")}`];
const hostGit = (cwd: string, args: string[], who?: string) => gitOk(cwd, [...admin, ...args], who);
const refsOf = (url: string, asAdmin = false) =>
  new Map(
    gitOk(out, [...(asAdmin ? admin : []), "ls-remote", url])
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        const [sha, ref] = l.split("\t");
        return [ref, sha] as const;
      }),
  );
const pacificDate = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

// ---- the git host
mkdirSync(join(out, "host/gl/acme"), { recursive: true });
mkdirSync(join(out, "host/gh/acme"), { recursive: true });
for (const r of ["gl/acme/board.git", "gh/acme/board-gh.git", "gh/acme/other.git"]) gitOk(out, ["init", "-q", "--bare", join(out, "host", r)]);
const hostLogFile = join(out, "host.jsonl");
writeFileSync(hostLogFile, "");
const hostLog = () =>
  readFileSync(hostLogFile, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
let hostProc: ChildProcess | null = null;
async function startHost() {
  const h = spawn(process.execPath, [join(root, "server/test/mirror-host.ts"), "--port", String(hostPort), "--root", join(out, "host"), "--token", TOKEN, "--admin", ADMIN, "--app-id", APP_ID, "--public-key", join(out, "app.pub.pem"), "--installed", "acme/board-gh", "--user-push", USER_PUSH, "--user-read", USER_READ, "--log", hostLogFile], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((ok, fail) => {
    h.stdout!.on("data", (d) => String(d).includes("listening") && ok());
    h.on("exit", (code) => fail(new Error(`the host exited ${code}`)));
  });
  return h;
}

// ---- the server
let server: ChildProcess | null = null;
const serverLog: string[] = [];
const appEnv = { GITHUB_APP_ID: APP_ID, GITHUB_APP_PRIVATE_KEY_FILE: join(out, "app.pem"), GITHUB_API_URL: `${hostBase}/api/v3`, GITHUB_URL: `${hostBase}/gh` };
// Signing in with GitHub (the App's own client): needed to check who may point the App at a repository
const signInEnv = { PUBLIC_URL: base, GITHUB_CLIENT_ID: "Iv1.mirrortest", GITHUB_CLIENT_SECRET: "mirror-test-secret" };
async function startServer(dataDir: string, extra: Record<string, string>) {
  const env: NodeJS.ProcessEnv = { ...process.env, SHAREDCOPPER_REVISION: "mirror-test", GIT_FETCH_LOOPBACK: "1", MIRROR_KEY_FILE: join(out, "mirror.key"), ...signInEnv, ...extra };
  for (const k of ["GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY_FILE", "GITHUB_API_URL", "GITHUB_URL", "GIT_MIRROR_EVERY_H"]) if (!(k in extra)) delete env[k];
  // Test, the org's owner, has signed in with GitHub too (they may push to acme/board-gh)
  testAccount(dataDir, { login: TEST_ORG, name: "Test", githubToken: USER_PUSH });
  const args = withTestAccount([join(root, "server/src/main.ts"), "--core", opt.core!, "--port", String(port), "--data", dataDir, ...(opt.fonts ? ["--fonts", opt.fonts] : [])]);
  scAuth = ["-c", `http.${base}/.extraHeader=Authorization: Basic ${Buffer.from(`git:${testSession().token}`).toString("base64")}`];
  const s = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"], env });
  const lines: string[] = [];
  s.stdout!.on("data", (d) => (lines.push(String(d)), serverLog.push(String(d))));
  s.stderr!.on("data", (d) => (lines.push(String(d)), serverLog.push(String(d))));
  await new Promise<void>((ok, fail) => {
    const t = setInterval(() => {
      if (lines.join("").includes("listening on")) {
        clearInterval(t);
        ok();
      }
    }, 50);
    s.on("exit", (code) => {
      clearInterval(t);
      fail(new Error(`server exited ${code}: ${lines.join("").slice(-1500)}`));
    });
    setTimeout(() => fail(new Error("the server did not start")), 90000);
  });
  return s;
}
async function stopServer(s: ChildProcess) {
  if (s.exitCode !== null) return;
  const exited = new Promise((r) => s.once("exit", r));
  s.kill("SIGTERM");
  await exited;
}

/** An API call as Test, or as the account named @a as (an editor of "test"). */
const api = async <T>(method: string, path: string, body?: unknown, as?: string) => {
  const headers: Record<string, string> = { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(as ? { cookie: testSession(as).cookie } : {}) };
  const r = await fetch(`${base}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: (await r.json()) as T };
};
type Status = { at: number; trigger: string; result: string; message: string; ours?: string; theirs?: string | null; branch?: string | null; lines?: string[]; tags?: { pushed: string[]; refused: string[] } };
type Info = { kind: string; label: string; webUrl: string; branch: string; lastOk: number | null; nextAt: number; status: Status | null };
/** Wait for a sync after @a after (ms) by @a trigger. */
async function nextSync(id: string, after: number, trigger: string, ms = 30000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(200)) {
    const r = await api<Info>("GET", `/api/projects/${id}/mirror`);
    if (r.status === 200 && r.body.status && r.body.status.at >= after && r.body.status.trigger === trigger) return r.body.status;
  }
  return null;
}
const syncNow = async (id: string) => (await api<Status>("POST", `/api/projects/${id}/mirror/sync`)).body;
/** A library-only import over HTTP (B3a): a change on SharedCopper's side. */
async function importFile(id: string, path: string, data: string, author: string) {
  const form = new FormData();
  form.append("files", new Blob([data]), path);
  form.set("source", "local edit");
  form.set("author", author);
  const r = await fetch(`${base}/api/projects/${id}/files`, { method: "POST", body: form });
  if (r.status !== 200) throw new Error(`import ${path}: ${r.status} ${await r.text()}`);
}

let status = 0;
try {
  hostProc = await startHost();
  const data = join(out, "data");
  server = await startServer(data, appEnv);
  const live = readTree(join(opt.fixture!, "live"));
  const up = new FormData();
  up.set("zip", new Blob([zipSync(Object.fromEntries(Object.entries(live).map(([p, d]) => [`esp-xb2-head/${p}`, d])))]), "esp-xb2-head.zip");
  up.set("org", TEST_ORG);
  const created = (await (await fetch(`${base}/api/projects`, { method: "POST", body: up, headers: { cookie: testSession("Uploader").cookie } })).json()) as { id: string; board: string; gitUrl: string };
  const id = created.id;
  const scUrl = `${base}${created.gitUrl}`;
  const glUrl = `${hostBase}/gl/acme/board.git`;
  const fps = Object.keys(live).filter((p) => p.startsWith("lib/ESP-XB2.pretty/") && p.endsWith(".kicad_mod")).sort();
  log(`project ${id}; footprints ${fps.slice(0, 3).join(", ")}`);
  const descr = (text: string, tag: string) => text.replace(/\(descr "([^"]*)"/, `(descr "$1 (${tag})"`);

  // ---- 1. the config API
  const refused = [
    ["file URL", { kind: "token", url: "file:///etc", token: "x" }],
    ["http to another host", { kind: "token", url: "http://example.com/a/b.git", token: "x" }],
    ["a token in the URL", { kind: "token", url: "https://user:secret@gitlab.com/a/b.git", token: "x" }],
    ["no token", { kind: "token", url: "https://gitlab.com/a/b.git" }],
    ["ssh", { kind: "token", url: "ssh://git@gitlab.com/a/b.git", token: "x" }],
    ["a GitHub repo that isn't owner/name", { kind: "github-app", repo: "https://github.com/a" }],
    ["SharedCopper's own branch prefix", { kind: "github-app", repo: "acme/board-gh", branch: "sharedcopper/x" }],
    ["an unknown kind", { kind: "ftp" }],
  ] as const;
  const answers = [];
  for (const [what, body] of refused) answers.push([what, await api<{ error: string }>("PUT", `/api/projects/${id}/mirror`, body)] as const);
  check("config: bad settings are refused (400, saying why)", answers.every(([, r]) => r.status === 400 && r.body.error.length > 10), answers.map(([w, r]) => `${w}: ${r.status} ${r.body.error}`));
  check("config: no mirror yet (404)", (await api("GET", `/api/projects/${id}/mirror`)).status === 404);

  // An address of a private network, by its number or by a name that leads there, is never asked. Nor is http to this
  // computer but where tests allow it
  const near: string[] = [];
  const asked = createServer((s) => (near.push("asked"), s.destroy()));
  await new Promise<void>((ok) => asked.listen(0, "127.0.0.1", ok));
  const nearPort = (asked.address() as AddressInfo).port;
  const told = [];
  for (const url of [`https://127.0.0.1:${nearPort}/a/b.git`, `https://localhost:${nearPort}/a/b.git`, "https://192.168.0.1/a/b.git", "https://[::1]/a/b.git"]) {
    const at = Date.now();
    const r = await api("PUT", `/api/projects/${id}/mirror`, { kind: "token", url, token: "x" });
    told.push({ url, status: r.status, sync: (await nextSync(id, at, "new")) as { result?: string; message?: string } | null });
    await api("DELETE", `/api/projects/${id}/mirror`);
  }
  asked.close();
  check("config: an address of a private network is refused, and never asked", !near.length && told.every((t) => / is on a private network/.test(JSON.stringify(t.sync))), { near, told });

  // ---- 2. a token mirror: synced at once
  const t2 = Date.now();
  const set = await api<Info>("PUT", `/api/projects/${id}/mirror`, { kind: "token", url: glUrl, token: TOKEN, username: "sc-bot", by: "Carol" });
  check("token mirror: set; the answer has no token", set.status === 200 && set.body.kind === "token" && set.body.branch === "master" && !JSON.stringify(set.body).includes(TOKEN), set.body);
  let st = await nextSync(id, t2, "new");
  let host = refsOf(glUrl, true);
  let sc = refsOf(scUrl);
  check("token mirror: the first sync pushed master", st?.result === "pushed" && host.get("refs/heads/master") === sc.get("refs/heads/master") && !!sc.get("refs/heads/master"), { st, host: [...host], sc: [...sc] });
  // B3d: SharedCopper's renders (PCB front and back, root sheet: KiCad SVG plots; B3d-2: the 3D views, KiCad's
  // raytracer with kicad-packages3D's models: PNGs; B3d-3: the board's 3D model, STEP and STL), with their index and
  // README.md, on the renders branch: one commit with no parent, pushed after master, hidden on SharedCopper
  check(
    "renders: on the mirror's sharedcopper/renders branch, not advertised by SharedCopper",
    !!host.get("refs/heads/sharedcopper/renders") && ![...sc.keys()].some((r) => r.includes("sharedcopper")),
    { host: [...host], sc: [...sc] },
  );
  const rendersAt = (dir: string) => {
    hostGit(out, ["clone", "-q", "--single-branch", "--branch", "sharedcopper/renders", glUrl, dir]);
    const file = (name: string) => (existsSync(join(out, dir, name)) ? readFileSync(join(out, dir, name)) : Buffer.alloc(0));
    return { file, text: (name: string) => file(name).toString("utf8"), parents: gitOk(join(out, dir), ["log", "-1", "--format=%P"]).trim() };
  };
  const b2 = rendersAt("renders2");
  const svgs = ["pcb-front.svg", "pcb-back.svg", "schematic.svg"].map((n) => ({ n, svg: b2.text(n) }));
  results.renders = Object.fromEntries(svgs.map((x) => [x.n, x.svg.length]));
  check(
    "renders: the PCB's front and back and the root sheet are KiCad SVG plots, without the plot's date",
    svgs.every((x) => x.svg.length > 10_000 && /<svg[\s>]/.test(x.svg) && x.svg.includes("<title>SharedCopper render</title>") && !/SVG Image created as/.test(x.svg)),
    results.renders,
  );
  // The head board's own 3D models are in ../lib, outside the project's repository: the views go without them
  const isos = ["pcb-iso-front.png", "pcb-iso-back.png"].map((n) => ({ n, png: b2.file(n) }));
  results.isoRenders = Object.fromEntries(isos.map((x) => [x.n, x.png.length]));
  check("renders: the 3D views from the front and the back are PNGs", isos.every((x) => x.png.length > 50_000 && x.png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))), results.isoRenders);
  const step = b2.file("pcb.step").toString("latin1");
  const stl = b2.file("pcb.stl");
  results.model = { "pcb.step": step.length, "pcb.stl": stl.length };
  check("renders: the 3D model, a STEP and a binary STL of the board", step.startsWith("ISO-10303-21;") && step.length > 500_000 && stl.length > 1_000_000 && !stl.subarray(0, 5).equals(Buffer.from("solid")), results.model);
  const index2 = JSON.parse(b2.text("index.json")) as {
    schematic: number;
    board: number;
    files: Record<string, number>;
    summary: { board: { copperLayers: number; widthMm: number; heightMm: number; thicknessMm: number; footprints: { total: number } }; models?: { total: number; missing: { model: string; reason: string }[] }; sheets: number };
    errors?: string[];
    modelErrors?: string[];
  };
  results.renderIndex = index2;
  const m2 = index2.summary.models;
  check(
    "renders: the 3D views have KiCad's library models; the index lists the project's own outside the repository",
    !!m2 && m2.total >= 60 && m2.missing.length > 0 && m2.missing.every((m) => m.model.startsWith("${KIPRJMOD}/../") && m.reason === "not in the repository"),
    m2,
  );
  const bd = index2.summary.board;
  check(
    "renders: the index names the state, the files' sizes, and the board's summary (layers, size, footprints)",
    index2.schematic === 0 && index2.board === 0 && !index2.errors && !index2.modelErrors && index2.files["pcb.stl"] === stl.length && bd.copperLayers >= 2 && bd.widthMm > 5 && bd.heightMm > 5 && bd.thicknessMm > 0 && bd.footprints.total >= fps.length * 0.8 && index2.summary.sheets >= 1,
    { index2, footprints: fps.length },
  );
  const details2 = b2.text("README.md");
  check(
    "renders: one commit with no parent; its README.md lists the files, the board's facts and the missing models",
    b2.parents === "" && new RegExp(`${bd.copperLayers} copper layers · [\\d.]+ × [\\d.]+ mm`).test(details2) && details2.includes("- [pcb.step](pcb.step): STEP 3D model of the board and parts, for mechanical CAD") && details2.includes("## Missing 3D models"),
    details2,
  );
  const servedStep = await fetch(`${base}/api/projects/${id}/renders/pcb.step`);
  const stepBytes = Buffer.from(await servedStep.arrayBuffer());
  const servedSvg = await fetch(`${base}/api/projects/${id}/renders/pcb-front.svg`);
  await servedSvg.arrayBuffer();
  const missing = await fetch(`${base}/api/projects/${id}/renders/nope.step`);
  check(
    "renders: SharedCopper serves the latest too (the STEP as a download, an SVG as an image)",
    stepBytes.equals(b2.file("pcb.step")) && /attachment/.test(servedStep.headers.get("content-disposition") ?? "") && servedSvg.headers.get("content-type") === "image/svg+xml" && missing.status === 404,
    { step: [servedStep.status, stepBytes.length], svg: servedSvg.headers.get("content-type"), missing: missing.status },
  );
  check("renders: no pin map without a chip the Pin Planner knows", !("pin-map.h" in index2.files) && !b2.text("pin-map.h") && !details2.includes("pin-map"), Object.keys(index2.files));
  const db = Buffer.concat([join(data, "sharedcopper.db"), join(data, "sharedcopper.db-wal")].filter(existsSync).map((p) => readFileSync(p)));
  check("token mirror: the token isn't in the database in clear", db.length > 0 && !db.includes(TOKEN));
  check("token mirror: git authenticated as the token's user", hostLog().some((e) => e.git === "gl/acme/board" && e.user === "sc-bot") && !hostLog().some((e) => e.git === "gl/acme/board" && e.user === "refused" && e.auth === "basic"));
  st = await syncNow(id);
  check("token mirror: a second sync has nothing to push", st.result === "up-to-date", st);

  // ---- 3. a commit made on the mirror: imported
  const m1 = join(out, "mirror-clone");
  hostGit(out, ["clone", "-q", glUrl, "mirror-clone"]);
  const schPath = join(m1, "esp-xb2-head.kicad_sch");
  let text = readFileSync(schPath, "utf8");
  const inst = text.indexOf("\n\t(symbol\n\t\t(lib_id ");
  const valueAt = text.indexOf('(property "Value" "', inst);
  const valueEnd = text.indexOf('"', valueAt + 19);
  text = `${text.slice(0, valueAt + 19)}FROM-MIRROR-1${text.slice(valueEnd)}`;
  // (a chip the Pin Planner knows, for the pin map; the board's own has no module)
  const placed = text.indexOf('"Value" "ESP8684H4X"', inst);
  if (placed < 0) throw new Error("the fixture has no ESP8684H4X");
  text = text.slice(0, placed) + text.slice(placed).replace("ESP8684H4X", "ESP32-C3");
  writeFileSync(schPath, text);
  hostGit(m1, ["commit", "-qam", "A value changed on the mirror"], "Erin");
  hostGit(m1, ["push", "-q"]);
  const erin1 = gitOk(m1, ["rev-parse", "HEAD"]).trim();
  const schSeq0 = (await api<{ schSeq: number }>("GET", `/api/projects/${id}`)).body.schSeq;
  st = await syncNow(id);
  const info3 = (await api<{ schSeq: number }>("GET", `/api/projects/${id}`)).body;
  const hist = (await api<{ versions: { seq: number; author: string; summary: string }[] }>("GET", `/api/projects/${id}/schematic/history?limit=2`)).body.versions[0];
  sc = refsOf(scUrl);
  check("ahead: the mirror's commit is imported as a schematic version", st.result === "imported" && info3.schSeq === schSeq0 + 1 && /SharedCopper: imported [0-9a-f]{12}: schematic version/.test(st.lines?.join("\n") ?? ""), { st, schSeq: info3.schSeq });
  check("ahead: by its author, labelled with the mirror", hist.author === "Erin" && hist.summary.startsWith(`Update files (mirror 127.0.0.1:${hostPort}/gl/acme/board ${erin1.slice(0, 12)})`), hist);
  const scTip3 = sc.get("refs/heads/master")!;
  hostGit(m1, ["pull", "-q", "--ff-only"]);
  check("ahead: nothing on top of the mirror's commit (README.md's section doesn't change)", scTip3 === erin1 && gitOk(m1, ["rev-parse", "HEAD"]).trim() === erin1, { scTip3, log: gitOk(m1, ["log", "-3", "--format=%h %an: %s"]) });
  // Only the schematic changed: the 3D views and model kept, not made again (the server's log line, read once the
  // event loop runs)
  let keptLine: string | undefined;
  for (let i = 0; i < 100 && !keptLine; i++, await sleep(50)) keptLine = serverLog.join("").split("\n").find((line) => line.includes(`renders of {"schematic":${info3.schSeq},`));
  check("ahead: the renders branch redrawn for it; the 3D views and model kept (only the schematic changed)", /\(kept pcb-iso-front\.png, pcb-iso-back\.png, pcb\.step, pcb\.stl\)/.test(keptLine ?? ""), keptLine);
  const b3 = rendersAt("renders3");
  check(
    "ahead: the mirror's renders branch replaced: a new commit with no parent, the new sheet, the same 3D model",
    b3.parents === "" && JSON.parse(b3.text("index.json")).schematic === info3.schSeq && b3.text("schematic.svg") !== svgs[2].svg && b3.file("pcb.stl").equals(stl) && refsOf(glUrl, true).get("refs/heads/sharedcopper/renders") !== host.get("refs/heads/sharedcopper/renders"),
    JSON.parse(b3.text("index.json")).schematic,
  );
  const pinHeader = b3.text("pin-map.h");
  const pinMap = JSON.parse(b3.text("pin-map.json") || "null") as { format: string; revision: Record<string, unknown>; chips: { ref: string; part: string; module?: string; pins: unknown[] }[] } | null;
  results.pinMap = { header: pinHeader.slice(0, 2000), revision: pinMap?.revision, chips: pinMap?.chips.map((c) => `${c.ref}: ${c.pins.length} pins`) };
  check(
    "ahead: the pin map for the firmware is there, as a C header and JSON, with the state's versions and no time",
    pinHeader.startsWith("// Pin map for ") && pinHeader.includes(`, schematic version ${info3.schSeq}, board version 0.\n`) && pinHeader.includes("\n#define U1_") &&
      pinMap?.format === "sharedcopper-pin-map" && JSON.stringify(pinMap.revision) === `{"schematic":${info3.schSeq},"board":0}` && pinMap.chips.length === 1 &&
      b3.text("README.md").includes("- [pin-map.h](pin-map.h): microcontroller pin map"),
    results.pinMap,
  );
  const schNow = (await api<{ files: Record<string, string> }>("GET", `/api/projects/${id}/schematic`)).body.files["esp-xb2-head.kicad_sch"];
  check("ahead: the live schematic has the change", schNow.includes("FROM-MIRROR-1"));

  // ---- 4. named versions are tags
  let t4 = Date.now();
  await api("PUT", `/api/projects/${id}/schematic/history/names/${info3.schSeq}`, { name: "Rev A" }, "Alice");
  await api("PUT", `/api/boards/${created.board}/history/names/0`, { name: "Rev A" }, "Bob");
  st = await nextSync(id, t4, "named");
  host = refsOf(glUrl, true);
  sc = refsOf(scUrl);
  const tagged = (refs: Map<string, string>, tag: string) => refs.get(`refs/tags/${tag}^{}`);
  const upload = gitOk(m1, ["rev-list", "--max-parents=0", "HEAD"]).trim();
  check("tags: the names' sync pushed them, once for both names", !!st && st.tags?.pushed.sort().join() === "Rev-A,Rev-A-2", st);
  check("tags: Rev A (schematic) on the imported commit, Rev-A-2 (the PCB's upload) on the upload", tagged(host, "Rev-A") === erin1 && tagged(host, "Rev-A-2") === upload, [...host].filter(([r]) => r.startsWith("refs/tags")));
  check("tags: clones of /<org>/<repo>.git have them too", tagged(sc, "Rev-A") === erin1 && tagged(sc, "Rev-A-2") === upload);
  hostGit(m1, ["fetch", "-q", "--tags"]);
  const tagMsg = gitOk(m1, ["cat-file", "tag", "Rev-A"]);
  check("tags: annotated, by SharedCopper, naming the version", /^tagger SharedCopper <> \d+ \+0000$/m.test(tagMsg) && tagMsg.includes(`Schematic version ${info3.schSeq}, named by Alice.`) && tagMsg.includes(`SharedCopper-Version: schematic ${info3.schSeq}`), tagMsg);

  // ---- 5. both sides moved: different files, merged; the same file, diverged
  const fp0 = fps[0];
  const fp1 = fps[1];
  const fpNow = async (path: string) => (await fetch(`${base}/api/projects/${id}/files/${path}`)).text();
  await importFile(id, fp0, descr(Buffer.from(live[fp0]).toString(), "here"), "Dana");
  hostGit(m1, ["pull", "-q", "--ff-only"]);
  writeFileSync(join(m1, fp1), descr(readFileSync(join(m1, fp1), "utf8"), "there"));
  hostGit(m1, ["commit", "-qam", "A footprint description on the mirror"], "Erin");
  hostGit(m1, ["push", "-q"]);
  const erinFp1 = gitOk(m1, ["rev-parse", "HEAD"]).trim();
  const ours5 = refsOf(scUrl).get("refs/heads/master")!;
  st = await syncNow(id);
  hostGit(m1, ["pull", "-q", "--ff-only"]);
  check(
    "another file on each side: merged and pushed; both sides' files on both",
    st.result === "merged" &&
      refsOf(glUrl, true).get("refs/heads/master") === refsOf(scUrl).get("refs/heads/master") &&
      gitOk(m1, ["log", "-1", "--format=%P"]).trim() === `${ours5} ${erinFp1}` &&
      readFileSync(join(m1, fp0), "utf8").includes("(here)") &&
      readFileSync(join(m1, fp1), "utf8").includes("(there)") &&
      (await fpNow(fp0)).includes("(here)") &&
      (await fpNow(fp1)).includes("(there)"),
    { st, parents: gitOk(m1, ["log", "-1", "--format=%P"]).trim(), ours5, erinFp1 },
  );
  await importFile(id, fp0, descr(Buffer.from(live[fp0]).toString(), "here, 2"), "Dana");
  writeFileSync(join(m1, fp0), descr(readFileSync(join(m1, fp0), "utf8"), "there too"));
  hostGit(m1, ["commit", "-qam", "The same footprint's on the mirror"], "Erin");
  hostGit(m1, ["push", "-q"]);
  const erin2 = gitOk(m1, ["rev-parse", "HEAD"]).trim();
  const t5 = new Date();
  st = await syncNow(id);
  const day = pacificDate(t5);
  host = refsOf(glUrl, true);
  sc = refsOf(scUrl);
  check("diverged: nothing forced; the mirror's master is still its own", st.result === "diverged" && host.get("refs/heads/master") === erin2, { st, master: host.get("refs/heads/master") });
  check(`diverged: SharedCopper's master is on sharedcopper/${day}`, st.branch === `sharedcopper/${day}` && host.get(`refs/heads/sharedcopper/${day}`) === sc.get("refs/heads/master"), [...host].filter(([r]) => r.startsWith("refs/heads")));
  const listed = (await api<{ id: string; mirror: Info | null }[]>("GET", "/api/projects")).body.find((p) => p.id === id);
  check("diverged: the project list says so", listed?.mirror?.status?.result === "diverged" && listed.mirror.status.branch === `sharedcopper/${day}` && listed.mirror.label === `127.0.0.1:${hostPort}/gl/acme/board`, listed?.mirror);
  await importFile(id, fp0, descr(Buffer.from(live[fp0]).toString(), "here again"), "Dana");
  st = await syncNow(id);
  host = refsOf(glUrl, true);
  sc = refsOf(scUrl);
  check("diverged: the next sync fast-forwards the same branch", st.result === "diverged" && st.branch === `sharedcopper/${day}` && host.get(`refs/heads/sharedcopper/${day}`) === sc.get("refs/heads/master") && host.get("refs/heads/master") === erin2, st);
  // The mirror's owner merges SharedCopper's branch: a descendant of SharedCopper's master again
  hostGit(m1, ["fetch", "-q", "origin"]);
  hostGit(m1, ["merge", "-q", "--no-edit", "-X", "ours", `origin/sharedcopper/${day}`], "Erin");
  hostGit(m1, ["push", "-q"]);
  const merged = gitOk(m1, ["rev-parse", "HEAD"]).trim();
  st = await syncNow(id);
  sc = refsOf(scUrl);
  const fp0Now = await fpNow(fp0);
  check("merged on the mirror: imported; SharedCopper's master is the merge", st.result === "imported" && sc.get("refs/heads/master") === merged && fp0Now.includes("(there too)"), { st, fp: fp0Now.slice(0, 120) });

  // ---- 6. B3d: README prose on the mirror comes in; a second PCB is blocked; docs while SharedCopper moved: merged
  const readmePath = join(m1, "README.md");
  writeFileSync(readmePath, `${readFileSync(readmePath, "utf8")}\n## Assembly\n\nHand-solder the USB connector first.\n`);
  hostGit(m1, ["commit", "-qam", "Assembly notes"], "Erin");
  hostGit(m1, ["push", "-q"]);
  const erinReadme = gitOk(m1, ["rev-parse", "HEAD"]).trim();
  const imports6 = (await api<unknown[]>("GET", `/api/projects/${id}/imports`)).body.length;
  st = await syncNow(id);
  sc = refsOf(scUrl);
  check(
    "README on the mirror: comes in without an import; SharedCopper's master is that commit",
    st.result === "imported" && sc.get("refs/heads/master") === erinReadme && (await api<unknown[]>("GET", `/api/projects/${id}/imports`)).body.length === imports6 && (st.lines ?? []).some((l) => /changes only files outside the KiCad project/.test(l)),
    st,
  );
  writeFileSync(join(m1, "other.kicad_pcb"), "(kicad_pcb (version 20240108))\n");
  hostGit(m1, ["add", "other.kicad_pcb"]);
  hostGit(m1, ["commit", "-qm", "A second board"], "Erin");
  hostGit(m1, ["push", "-q"]);
  st = await syncNow(id);
  sc = refsOf(scUrl);
  check("blocked: a second PCB on the mirror isn't imported; the status says why", st.result === "blocked" && sc.get("refs/heads/master") === erinReadme && (st.lines ?? []).some((l) => /other\.kicad_pcb: wrong PCB file/.test(l)) && /^Can't import commits from .*\. other\.kicad_pcb/.test(st.message), st);
  hostGit(m1, ["rm", "-q", "other.kicad_pcb"]);
  hostGit(m1, ["commit", "-qm", "One board"], "Erin");
  hostGit(m1, ["push", "-q"]);
  const oneBoard = gitOk(m1, ["rev-parse", "HEAD"]).trim();
  st = await syncNow(id);
  sc = refsOf(scUrl);
  check("blocked: removing it brings the mirror back in", st.result === "imported" && sc.get("refs/heads/master") === oneBoard, st);
  // The board's own 3D model beside the project, as the head board's repository has them now (lib/3d/, outside the
  // KiCad files, so only in git; named `${KIPRJMOD}/lib/3d/...`): found in the commit, drawn in the 3D views and
  // exported in the STEP. The file is a library STEP the server fetched for the first renders (its cache), at the path
  // the board then names for J1's USB-C connector; a commit that changes only it draws them again
  const ownName = "USB-C_HRO_TYPE-C-31-M-12.step";
  const ownModel = `lib/3d/${ownName}`;
  const libSteps = Object.entries(readTree(join(data, "models3d", "packages3D")))
    .filter(([p, d]) => p.endsWith(".step") && d.length < 3e6)
    .sort(([, a], [, b]) => b.length - a.length);
  type Index6 = { otherFiles?: Record<string, string | null>; summary: { models?: { total: number; missing: { model: string }[] } } };
  const before6 = rendersAt("renders6a");
  hostGit(m1, ["pull", "-q", "--ff-only"]);
  const pcbPath = join(m1, "esp-xb2-head.kicad_pcb");
  const pcbText = readFileSync(pcbPath, "utf8");
  const outsideRef = `\${KIPRJMOD}/../lib/3d/${ownName}`;
  check("own 3D model: the board names J1's outside the repository; the server's cache has library STEPs to use", pcbText.includes(`(model "${outsideRef}"`) && libSteps.length >= 2, libSteps.length);
  writeFileSync(pcbPath, pcbText.replaceAll(`(model "${outsideRef}"`, `(model "\${KIPRJMOD}/${ownModel}"`));
  mkdirSync(join(m1, "lib/3d"), { recursive: true });
  writeFileSync(join(m1, ownModel), libSteps[0][1]);
  hostGit(m1, ["add", "esp-xb2-head.kicad_pcb", ownModel]);
  hostGit(m1, ["commit", "-qm", "J1's 3D model in the repository"], "Erin");
  hostGit(m1, ["push", "-q"]);
  const ownBlob1 = gitOk(m1, ["rev-parse", `HEAD:${ownModel}`]).trim();
  st = await syncNow(id);
  const own1 = rendersAt("renders6b");
  const index6b = JSON.parse(own1.text("index.json")) as Index6;
  const was6 = (JSON.parse(before6.text("index.json")) as Index6).summary.models!;
  const m6 = index6b.summary.models!;
  check(
    "own 3D model: the PCB imported; the model found in the commit, drawn in the 3D views and exported in the STEP (no longer missing)",
    st.result === "imported" &&
      index6b.otherFiles?.[ownModel] === ownBlob1 &&
      m6.total === was6.total &&
      m6.missing.length === was6.missing.length - 1 &&
      !m6.missing.some((m) => m.model.includes(ownName)) &&
      !own1.file("pcb-iso-front.png").equals(before6.file("pcb-iso-front.png")) &&
      own1.file("pcb.step").length > before6.file("pcb.step").length + 10_000,
    { st, index6b, was: was6.missing.length, step: [before6.file("pcb.step").length, own1.file("pcb.step").length] },
  );
  hostGit(m1, ["pull", "-q", "--ff-only"]);
  writeFileSync(join(m1, ownModel), libSteps[1][1]);
  hostGit(m1, ["commit", "-qam", "J1's 3D model, another"], "Erin");
  hostGit(m1, ["push", "-q"]);
  const ownBlob2 = gitOk(m1, ["rev-parse", `HEAD:${ownModel}`]).trim();
  st = await syncNow(id);
  const own2 = rendersAt("renders6c");
  check(
    "own 3D model changed alone: no import; the 3D views and STEP made again with the new file",
    st.result === "imported" &&
      (st.lines ?? []).some((l) => /changes only files outside the KiCad project/.test(l)) &&
      (JSON.parse(own2.text("index.json")) as Index6).otherFiles?.[ownModel] === ownBlob2 &&
      !own2.file("pcb-iso-front.png").equals(own1.file("pcb-iso-front.png")) &&
      !own2.file("pcb.step").equals(own1.file("pcb.step")),
    st,
  );
  // A chip module of the project's own (chips/, only in git) for the chip it has: the pin map is made with it, and a
  // broken one is said in the README.md instead
  const { part } = pinMap!.chips[0];
  const ownChip = writeModule({ ...(await chipFor({ value: part, symbol: "" }))!.chip, name: "Own" });
  const pinMaps: { module?: string; header: string; readme: string; result: string }[] = [];
  for (const text of [ownChip.text, ownChip.text.replace('"maker"', '"makr"'), null]) {
    hostGit(m1, ["pull", "-q", "--ff-only"]);
    if (text === null) hostGit(m1, ["rm", "-q", ownChip.path]);
    else {
      mkdirSync(join(m1, "chips"), { recursive: true });
      writeFileSync(join(m1, ownChip.path), text);
      hostGit(m1, ["add", ownChip.path]);
    }
    hostGit(m1, ["commit", "-qm", "A chip module"], "Erin");
    hostGit(m1, ["push", "-q"]);
    const { result } = await syncNow(id);
    const at = rendersAt(`renders7-${pinMaps.length}`);
    pinMaps.push({ result, module: (JSON.parse(at.text("pin-map.json") || "null") as typeof pinMap)?.chips[0].module, header: at.text("pin-map.h").slice(0, 300), readme: at.text("README.md").split("\n").filter((l) => l.includes("pin map")).join("\n") });
  }
  const [own7, broken7, without7] = pinMaps;
  check(
    "own chip module: the pin map on the renders branch is made with it; a broken one is said there instead; without it, ours again",
    own7.module === ownChip.path && !broken7.header && broken7.readme.includes("Couldn't render the pin map: The chip module chips/own.json can't be used: chip can't have \"makr\"") && !broken7.readme.includes("    at ") && without7.header !== "" && without7.module === undefined,
    pinMaps,
  );
  // docs on the mirror while SharedCopper takes an import of its own: both sides moved
  mkdirSync(join(m1, "docs"), { recursive: true });
  writeFileSync(join(m1, "docs/pinout.md"), "# Pinout\n");
  hostGit(m1, ["add", "docs/pinout.md"]);
  hostGit(m1, ["commit", "-qm", "Pinout"], "Erin");
  hostGit(m1, ["push", "-q"]);
  const erinDocs = gitOk(m1, ["rev-parse", "HEAD"]).trim();
  await importFile(id, fp0, descr(Buffer.from(live[fp0]).toString(), "merged"), "Dana");
  const ours6 = refsOf(scUrl).get("refs/heads/master")!;
  st = await syncNow(id);
  host = refsOf(glUrl, true);
  sc = refsOf(scUrl);
  hostGit(m1, ["pull", "-q", "--ff-only"]);
  const parents6 = gitOk(m1, ["log", "-1", "--format=%P", st.ours ?? "HEAD"]).trim().split(" ");
  check(
    "docs on the mirror, an import here: merged (never forced); both sides' files on the mirror's master",
    st.result === "merged" && host.get("refs/heads/master") === sc.get("refs/heads/master") && parents6.length === 2 && parents6[1] === erinDocs && parents6[0] === ours6 && existsSync(join(m1, "docs/pinout.md")) && readFileSync(join(m1, fp0), "utf8").includes("(merged)") && readFileSync(readmePath, "utf8").includes("Hand-solder the USB connector first."),
    { st, parents6, ours6, erinDocs },
  );

  // ---- 7. a tag the mirror already has elsewhere
  hostGit(m1, ["tag", "Rev-B", upload]);
  hostGit(m1, ["push", "-q", "origin", "Rev-B"]);
  t4 = Date.now();
  await api("PUT", `/api/projects/${id}/schematic/history/names/${info3.schSeq}`, { name: "Rev B" }, "Alice");
  st = await nextSync(id, t4, "named");
  host = refsOf(glUrl, true);
  check("tag conflict: refused, the mirror's tag kept", !!st && (st.tags?.refused ?? []).some((t) => t.startsWith("Rev-B")) && host.get("refs/tags/Rev-B") === upload && st.result === "up-to-date", st);

  // ---- 8. the GitHub App
  // Only an owner of the org whose own GitHub account can push there may point the App at a repository
  const asUser = async (name: string, role: "owner" | "editor", githubToken: string | undefined, repo: string) => {
    const u = testAccount(data, { login: name.toLowerCase(), name, role, ...(githubToken ? { githubToken } : {}) });
    const r = await fetch(`${base}/api/projects/${id}/mirror`, { method: "PUT", body: JSON.stringify({ kind: "github-app", repo }), headers: { "Content-Type": "application/json", cookie: u.cookie } });
    return { status: r.status, error: ((await r.json()) as { error?: string }).error ?? "" };
  };
  const refusals = {
    editor: await asUser("Ed", "editor", USER_PUSH, "acme/board-gh"),
    noGitHub: await asUser("Olive", "owner", undefined, "acme/board-gh"),
    readOnly: await asUser("Rhea", "owner", USER_READ, "acme/board-gh"),
    notInstalled: await asUser("Rhea", "owner", USER_READ, "acme/other"),
    signedOut: await (async () => {
      const r = await fetch(`${base}/api/projects/${id}/mirror`, { method: "PUT", body: JSON.stringify({ kind: "github-app", repo: "acme/board-gh" }), headers: { "Content-Type": "application/json", cookie: "" } });
      return { status: r.status, error: "" };
    })(),
  };
  check(
    "GitHub App: refused for an editor (403), an owner without GitHub sign-in (403), one who can only read there or can't reach it through the App (400), and the signed out (404)",
    refusals.editor.status === 403 &&
      refusals.noGitHub.status === 403 && /Sign in with GitHub/.test(refusals.noGitHub.error) &&
      refusals.readOnly.status === 400 && /can't push to acme\/board-gh/.test(refusals.readOnly.error) &&
      refusals.notInstalled.status === 400 && /can't reach acme\/other through SharedCopper's GitHub App/.test(refusals.notInstalled.error) &&
      refusals.signedOut.status === 404,
    refusals,
  );
  check("GitHub App: the refusals changed nothing (still the token mirror)", (await api<Info>("GET", `/api/projects/${id}/mirror`)).body.kind === "token");
  const before8 = hostLog().length;
  const t8 = Date.now();
  const gh = await api<Info>("PUT", `/api/projects/${id}/mirror`, { kind: "github-app", repo: "acme/board-gh" });
  st = await nextSync(id, t8, "new");
  const ghUrl = `${hostBase}/gh/acme/board-gh.git`;
  host = refsOf(ghUrl, true);
  sc = refsOf(scUrl);
  const ghLog = hostLog().slice(before8);
  const tokenAsk = ghLog.find((e) => e.api === "access_tokens");
  check("GitHub App: set (label from GITHUB_URL)", gh.status === 200 && gh.body.label === `127.0.0.1:${hostPort}/gh/acme/board-gh`, gh.body);
  check("GitHub App: pushed master and the tags", st?.result === "pushed" && host.get("refs/heads/master") === sc.get("refs/heads/master") && tagged(host, "Rev-A") === erin1, { st, host: [...host] });
  check("GitHub App: found the installation with a valid App JWT", ghLog.some((e) => e.api === "installation" && e.repo === "acme/board-gh" && e.jwt === "ok"), ghLog.filter((e) => e.api));
  check("GitHub App: asked for a token for that repository only, contents:write", tokenAsk?.jwt === "ok" && JSON.stringify(tokenAsk.repositories) === '["board-gh"]' && (tokenAsk.permissions as Record<string, string>)?.contents === "write", tokenAsk);
  check("GitHub App: git authenticated with the installation token", ghLog.some((e) => e.git === "gh/acme/board-gh" && e.user === "app") && !ghLog.some((e) => e.git === "gh/acme/board-gh" && e.user === "refused" && e.auth === "basic"));
  check("GitHub App: the setter's GitHub permission was asked with their own token", ghLog.some((e) => e.api === "repo" && e.repo === "acme/board-gh" && e.user === "push"), ghLog.filter((e) => e.api === "repo"));

  // ---- 9. a restart without the App: refused; with it and a short schedule: syncs on its own
  await stopServer(server);
  server = null;
  let startErr = "";
  try {
    server = await startServer(data, {});
  } catch (e) {
    startErr = String((e as Error).message);
  }
  check("restart without the App while a project uses it: the server refuses to start", !server && /GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY_FILE aren't set/.test(startErr), startErr.slice(-400));
  if (server) await stopServer(server);
  server = await startServer(data, { ...appEnv, GIT_MIRROR_EVERY_H: "0.002" });
  await importFile(id, fp0, descr(Buffer.from(live[fp0]).toString(), "scheduled"), "Dana");
  st = await nextSync(id, Date.now(), "daily", 40000);
  host = refsOf(ghUrl, true);
  sc = refsOf(scUrl);
  check("schedule: a sync on its own pushes the import", st?.result === "pushed" && host.get("refs/heads/master") === sc.get("refs/heads/master"), st);

  // ---- 10. secrets and removal
  const logText = serverLog.join("");
  check("no token in the server's log", !logText.includes(TOKEN) && !/ghs_[0-9a-f]{10}/.test(logText) && !logText.includes(Buffer.from(`sc-bot:${TOKEN}`).toString("base64")));
  const del = await api("DELETE", `/api/projects/${id}/mirror`);
  check("DELETE removes the mirror", del.status === 200 && (await api("GET", `/api/projects/${id}/mirror`)).status === 404);
} catch (e) {
  status = 1;
  check("the test ran to the end", false, String((e as Error).stack ?? e));
} finally {
  if (server) await stopServer(server).catch(() => undefined);
  hostProc?.kill("SIGTERM");
  writeFileSync(join(out, "git.log"), gitLog.join("\n"));
  writeFileSync(join(out, "server.log"), serverLog.join(""));
  const failed = checks.filter((c) => !c.ok);
  results.summary = `${checks.length - failed.length} of ${checks.length} checks pass`;
  writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 1));
  console.log(results.summary);
  if (failed.length) status = 1;
  process.exit(status);
}
