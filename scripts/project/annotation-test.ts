// SPDX-License-Identifier: AGPL-3.0-or-later
//
// scripts/project/update-pcb.ts on a schematic that isn't fully annotated: the refusal names each symbol at fault
// (core-harness/src/sch_netlist.cpp; KiCad's own check stops at the first symbol not annotated). On a server of this
// checkout:
//
//  1. KiCad's ecc83 demo (ecc83-pp) uploaded as a project, its schematic's P1 renamed J6_A (not annotated: it doesn't
//     end in a digit), R3 renamed R? and R4 renamed R2 (a duplicate of R2)
//  2. update-pcb.ts --dry-run: refused, the error naming J6_A, R? and KiCad's duplicate R2, nothing sent
//
//   node scripts/project/annotation-test.ts --core <dir> --fonts <dir> --demos <kicad demos dir> --out <dir> [--port 8784]
// Writes <out>/results.json; exits 1 if a check fails.

import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";
import { testSession, TEST_ORG, withTestAccount } from "../../server/test/test-org.ts";

const { values: opt } = parseArgs({
  options: {
    core: { type: "string" },
    fonts: { type: "string" },
    demos: { type: "string" },
    out: { type: "string" },
    port: { type: "string", default: "8784" },
  },
});
for (const k of ["core", "fonts", "demos", "out"] as const) if (!opt[k]) throw new Error(`--${k} is required`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { zipSync } = createRequire(join(root, "server/src/main.ts"))("fflate") as typeof import("fflate");
const out = resolve(opt.out!);
mkdirSync(out, { recursive: true });
const checks: { name: string; ok: boolean; detail?: unknown }[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  checks.push({ name, ok, ...(detail !== undefined ? { detail } : {}) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail !== undefined ? ` ${JSON.stringify(detail).slice(0, 800)}` : ""}`);
};

// ---- the project: ecc83-pp's own files (not the demo's second board), three of its schematic's references changed
const demo = join(opt.demos!, "ecc83");
const files: Record<string, Uint8Array> = {};
const walk = (d: string) => {
  for (const name of readdirSync(d)) {
    const p = join(d, name);
    const rel = relative(demo, p).split("\\").join("/");
    if (rel.startsWith("ecc83-pp_v2") || rel === "3d_shapes") continue;
    if (statSync(p).isDirectory()) walk(p);
    else files[`ecc83/${rel}`] = new Uint8Array(readFileSync(p));
  }
};
walk(demo);
let sch = new TextDecoder().decode(files["ecc83/ecc83-pp.kicad_sch"]);
// The symbol's Reference field and its instance's reference (the one KiCad annotates)
for (const [from, to] of [["P1", "J6_A"], ["R3", "R?"], ["R4", "R2"]]) {
  const field = `(property "Reference" "${from}"`;
  const instance = `(reference "${from}")`;
  if (sch.split(field).length !== 2 || sch.split(instance).length !== 2) throw new Error(`ecc83-pp.kicad_sch: ${from} is not one symbol`);
  sch = sch.replace(field, `(property "Reference" "${to}"`).replace(instance, `(reference "${to}")`);
}
files["ecc83/ecc83-pp.kicad_sch"] = new TextEncoder().encode(sch);

// ---- the server
const port = Number(opt.port);
const base = `http://127.0.0.1:${port}`;
const serverLog: string[] = [];
const server = spawn(
  process.execPath,
  withTestAccount([join(root, "server/src/main.ts"), "--core", opt.core!, "--fonts", opt.fonts!, "--port", String(port), "--data", join(out, "data")]),
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SHAREDCOPPER_REVISION: "annotation-test" } },
);
server.stdout.on("data", (d) => serverLog.push(String(d)));
server.stderr.on("data", (d) => serverLog.push(String(d)));
await new Promise<void>((ok, fail) => {
  const t = setInterval(() => {
    if (serverLog.join("").includes("listening on")) {
      clearInterval(t);
      ok();
    }
  }, 50);
  server.on("exit", (code) => fail(new Error(`server exited ${code}: ${serverLog.join("")}`)));
  setTimeout(() => fail(new Error("the server did not start")), 60000);
});

let status = 0;
try {
  // ---- 1. the upload
  const up = new FormData();
  up.set("zip", new Blob([zipSync(files)]), "ecc83.zip");
  up.set("org", TEST_ORG);
  up.set("by", "annotation test");
  const res = await fetch(`${base}/api/projects`, { method: "POST", body: up });
  const created = (await res.json()) as { id: string; url: string; error?: string };
  check("the project is up, its schematic with J6_A, R? and two R2", res.ok && !!created.url, { status: res.status, url: created.url, error: created.error });

  // ---- 2. update-pcb.ts --dry-run, as a collaborator with Test's token (asynchronously: the server's output must
  // keep draining meanwhile)
  const r = await new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
    const p = spawn(
      process.execPath,
      [join(root, "scripts/project/update-pcb.ts"), "--project", `${base}${created.url}`, "--core", opt.core!, "--threads", "4", "--out", join(out, "update-pcb"), "--dry-run"],
      { env: { ...process.env, SHAREDCOPPER_TOKEN: testSession().token } },
    );
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += String(d)));
    p.stderr.on("data", (d) => (stderr += String(d)));
    const timer = setTimeout(() => p.kill("SIGTERM"), 600_000);
    p.on("exit", (code) => {
      clearTimeout(timer);
      done({ status: code, stdout, stderr });
    });
  });
  writeFileSync(join(out, "update-pcb.log"), `${r.stdout}\n${r.stderr}`);
  const error = r.stderr.split("\n").filter((l) => l.startsWith("error:") || l.startsWith("  "));
  check("update-pcb --dry-run: refused, the schematic not fully annotated", r.status === 2 && /the schematic is not fully annotated/.test(r.stderr), { status: r.status, error });
  for (const line of ["Item not annotated: J6_A", "Item not annotated: R?", "Duplicate items R2"])
    check(`the error names it: "${line}"`, error.some((l) => l.trim() === line), error);
} catch (e) {
  check("the test ran", false, String((e as Error).stack ?? e));
} finally {
  server.kill("SIGTERM");
  writeFileSync(join(out, "server.log"), serverLog.join(""));
  writeFileSync(join(out, "results.json"), JSON.stringify({ checks }, null, 1));
  if (checks.some((c) => !c.ok)) status = 1;
  console.log(`${checks.filter((c) => c.ok).length}/${checks.length} passed`);
}
process.exit(status);
