#!/usr/bin/env node
// Run a published SharedCopper image's server natively (Windows, macOS or Linux), without Docker.
//
//   node scripts/local/run.mjs [ref] [--port 9083] [--host 127.0.0.1] [--data <dir>] [--pull-only]
//
// ref: a tag (default `latest`) or a digest (`sha256:…`) of ghcr.io/cinderblock/sharedcopper.
// The image's /app tree (server, built web app, WebAssembly core, fonts, footprint libraries) is
// fetched anonymously from GHCR and unpacked once per image revision; the server then runs on this
// machine's Node (>= 22.18), with its boards in --data. Needs `tar` (built into Windows 10+).
// http://localhost is a secure context, so the browser's SharedArrayBuffer and WebGPU work without TLS.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";

const REPO = "cinderblock/sharedcopper";
// Windows' own bsdtar: an MSYS/Git Bash GNU tar earlier in PATH reads "C:/…" as a remote host
function windowsTar() {
  if (!process.env.SystemRoot) die("SystemRoot is not set");
  return join(process.env.SystemRoot, "System32", "tar.exe");
}
const TAR = process.platform === "win32" ? windowsTar() : "tar";
const REGISTRY = "https://ghcr.io";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    port: { type: "string", default: "9083" },
    host: { type: "string", default: "127.0.0.1" },
    data: { type: "string" },
    "pull-only": { type: "boolean", default: false },
  },
});
const ref = positionals[0] ?? "latest";
const base =
  process.platform === "win32"
    ? join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "SharedCopper")
    : join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "sharedcopper");
const dataDir = values.data ?? join(base, "data");

function die(msg) {
  console.error(`run-local: ${msg}`);
  process.exit(1);
}

async function registry(path, accept, token) {
  const res = await fetch(`${REGISTRY}/v2/${REPO}/${path}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: accept },
  });
  if (!res.ok) die(`GET ${path}: HTTP ${res.status}`);
  return res;
}

const tokenRes = await fetch(`${REGISTRY}/token?scope=repository:${REPO}:pull`);
if (!tokenRes.ok) die(`GHCR token: HTTP ${tokenRes.status}`);
const { token } = await tokenRes.json();

const MANIFEST = "application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json";
const INDEX = "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json";
let manifest = await (await registry(`manifests/${ref}`, `${INDEX}, ${MANIFEST}`, token)).json();
if (manifest.manifests) {
  const m = manifest.manifests.find(x => x.platform?.os === "linux" && x.platform?.architecture === "amd64");
  if (!m) die(`no linux/amd64 image for ${ref}`);
  manifest = await (await registry(`manifests/${m.digest}`, MANIFEST, token)).json();
}
const config = await (await registry(`blobs/${manifest.config.digest}`, "*/*", token)).json();
const revision = config.config?.Labels?.["org.opencontainers.image.revision"];
if (!revision) die(`image ${ref} has no revision label`);

const imageDir = join(base, "images", revision.slice(0, 12));
const app = join(imageDir, "app");
if (!existsSync(join(app, "server", "src", "main.ts"))) {
  console.log(`run-local: unpacking ${REPO} ${revision.slice(0, 7)} (${manifest.layers.length} layers) into ${imageDir}`);
  const stage = `${imageDir}.partial`;
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });
  const tmp = join(tmpdir(), `sharedcopper-layer-${process.pid}.tar.gz`);
  for (const layer of manifest.layers) {
    const res = await registry(`blobs/${layer.digest}`, "*/*", token);
    const hash = createHash("sha256");
    const file = createWriteStream(tmp);
    await pipeline(
      Readable.fromWeb(res.body),
      async function* (src) {
        for await (const chunk of src) {
          hash.update(chunk);
          yield chunk;
        }
      },
      file,
    );
    if (`sha256:${hash.digest("hex")}` !== layer.digest) die(`layer ${layer.digest}: digest mismatch`);
    // Only the image's /app tree matters; most layers are the base system and hold none of it
    const list = spawnSync(TAR, ["-tzf", tmp], { encoding: "utf8", maxBuffer: 1 << 30 });
    if (list.status !== 0) die(`tar -tzf ${layer.digest}: ${list.stderr}`);
    if (!list.stdout.split("\n").some(p => p === "app/" || p.startsWith("app/"))) continue;
    const x = spawnSync(TAR, ["-xzf", tmp, "-C", stage, "app"], { encoding: "utf8" });
    if (x.status !== 0) die(`tar -xzf ${layer.digest}: ${x.stderr}`);
  }
  rmSync(tmp, { force: true });
  if (!existsSync(join(stage, "app", "server", "src", "main.ts"))) die("the image has no /app/server");
  rmSync(imageDir, { recursive: true, force: true });
  renameSync(stage, imageDir);
  const others = readdirSync(join(base, "images")).filter(d => d !== revision.slice(0, 12));
  if (others.length) console.log(`run-local: older unpacked revisions in ${join(base, "images")}: ${others.join(", ")}`);
}
if (values["pull-only"]) {
  console.log(`run-local: ${revision} ready in ${app}`);
  process.exit(0);
}

mkdirSync(dataDir, { recursive: true });
console.log(`run-local: SharedCopper ${revision.slice(0, 7)} on http://localhost:${values.port}/ (boards in ${dataDir})`);
const child = spawn(process.execPath, [join(app, "server", "src", "main.ts")], {
  stdio: "inherit",
  env: {
    ...process.env,
    NODE_ENV: "production",
    HOST: values.host,
    PORT: values.port,
    DATA_DIR: dataDir,
    CORE_DIR: join(app, "core"),
    FONTS_DIR: join(app, "fonts"),
    APP_DIR: join(app, "web"),
    FPLIB_DIR: join(app, "fplib"),
    SHAREDCOPPER_REVISION: revision,
  },
});
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
