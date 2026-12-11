// SPDX-License-Identifier: AGPL-3.0-or-later
//
// scripts/project/update-pcb.ts on a board with TrueType text, in Node: the core lays the text out when it opens the
// board and fetches the font's file from the server synchronously (app/src/fonts.ts; Node has no XMLHttpRequest, so
// scripts/exchange/node-core.ts fetches it from a helper thread). On a server of this checkout with the pinned fonts:
//
//  1. KiCad's ecc83 demo (ecc83-pp) uploaded as a project, its board given a text in FreeSans
//  2. update-pcb.ts --dry-run: the board opens (the font fetched), KiCad's report, nothing sent
//  3. update-pcb.ts for real: applied, and the server's board is this copy's (its bytes, or, where KiCad's save isn't
//     a fixed point, the same footprints, tracks and vias as KiCad reads them)
//
//   node scripts/project/text-test.ts --core <dir> --fonts <dir> --demos <kicad demos dir> --out <dir> [--port 8783]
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
    port: { type: "string", default: "8783" },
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

// ---- the project: ecc83-pp's own files (not the demo's second board), its board with a FreeSans text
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
const pcb = new TextDecoder().decode(files["ecc83/ecc83-pp.kicad_pcb"]);
const text = `\t(gr_text "SharedCopper text test"
\t\t(at 120 60 0)
\t\t(layer "F.SilkS")
\t\t(uuid "5c0a7e57-7e47-4c1e-9a2b-000000000001")
\t\t(effects
\t\t\t(font
\t\t\t\t(face "FreeSans")
\t\t\t\t(size 1.5 1.5)
\t\t\t\t(thickness 0.15)
\t\t\t)
\t\t\t(justify left bottom)
\t\t)
\t)
`;
const end = pcb.lastIndexOf(")");
files["ecc83/ecc83-pp.kicad_pcb"] = new TextEncoder().encode(`${pcb.slice(0, end)}${text})\n`);

// ---- the server
const port = Number(opt.port);
const base = `http://127.0.0.1:${port}`;
const serverLog: string[] = [];
const server = spawn(
  process.execPath,
  withTestAccount([join(root, "server/src/main.ts"), "--core", opt.core!, "--fonts", opt.fonts!, "--port", String(port), "--data", join(out, "data")]),
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SHAREDCOPPER_REVISION: "text-test" } },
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
  up.set("by", "text test");
  const res = await fetch(`${base}/api/projects`, { method: "POST", body: up });
  const created = (await res.json()) as { id: string; url: string; error?: string };
  check("the project is up, its board with a FreeSans text", res.ok && !!created.url, { status: res.status, url: created.url, error: created.error });
  const font = await fetch(`${base}/fonts/index.tsv`);
  check("the server has the pinned fonts, FreeSans among them", font.ok && /FreeSans/.test(await font.text()), font.status);

  // ---- 2, 3. update-pcb.ts, as a collaborator with Test's token (asynchronously: the server's output must keep
  // draining meanwhile)
  const cli = async (name: string, extra: string[]) => {
    const r = await new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
      const p = spawn(process.execPath, [join(root, "scripts/project/update-pcb.ts"), "--project", `${base}${created.url}`, "--core", opt.core!, "--threads", "4", "--out", join(out, name), ...extra], {
        env: { ...process.env, SHAREDCOPPER_TOKEN: testSession().token },
      });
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
    writeFileSync(join(out, `${name}.log`), `${r.stdout}\n${r.stderr}`);
    const both = `${r.stdout}\n${r.stderr}`;
    let summary: Record<string, unknown> = {};
    try {
      summary = JSON.parse(r.stdout.trim().split("\n").at(-1) ?? "") as Record<string, unknown>;
    } catch {
      summary = { tail: both.trim().split("\n").slice(-12) };
    }
    return { status: r.status, both, summary };
  };
  const dry = await cli("update-pcb-dry", ["--dry-run"]);
  check("update-pcb --dry-run: the board opens and KiCad reports, in Node", dry.status === 0 && !/XMLHttpRequest|could not be loaded/.test(dry.both), { status: dry.status, summary: dry.summary });
  const run = await cli("update-pcb", []);
  const notes = run.both.split("\n").filter((l) => l.includes("note:"));
  const compared = run.both.split("\n").find((l) => l.includes("as KiCad reads it"));
  check("update-pcb: applied, the server's board is this copy's (compared as KiCad reads it)", run.status === 0 && (run.summary as { ok?: boolean }).ok === true && !!compared, { status: run.status, summary: run.summary, compared, notes });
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
