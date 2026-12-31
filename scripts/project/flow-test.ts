// SPDX-License-Identifier: AGPL-3.0-or-later
//
// B3a end to end, as the ESP-XB2 thread will run it on the live server (docs/deploy.md, "Importing
// files"), on a copy of the project in a server of this checkout:
//
//  1. upload the project as live (the fixture's live/: the board after its SharedCopper edits)
//  2. the import over HTTP: a dry run, then the files of the desktop commit (fixture new/)
//  3. scripts/project/update-pcb.ts --dry-run, then for real with --update-footprints J2 --drc
//  4. checks on the result: the new parts are on the board; every footprint the live board had is
//     where it was (position, rotation, side) and every track, arc and via is unchanged (their file
//     text but the net number); J2's pad is the library's new one (2.1 x 2.6 mm, 1.3 mm drill); the
//     project download's .kicad_pro has the new rules
//
//   node scripts/project/flow-test.ts --core <dir> --fonts <dir> --fplib <dir> --fixture <dir> --out <dir> [--port 8781]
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
    fplib: { type: "string" },
    fixture: { type: "string" },
    out: { type: "string" },
    port: { type: "string", default: "8781" },
  },
});
for (const k of ["core", "fixture", "out"] as const) if (!opt[k]) throw new Error(`--${k} is required`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { unzipSync, zipSync } = createRequire(join(root, "server/src/main.ts"))("fflate") as typeof import("fflate");
const out = resolve(opt.out!);
mkdirSync(out, { recursive: true });
const checks: { name: string; ok: boolean; detail?: unknown }[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  checks.push({ name, ok, ...(detail !== undefined ? { detail } : {}) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail !== undefined ? ` ${JSON.stringify(detail).slice(0, 500)}` : ""}`);
};
const results: Record<string, unknown> = { checks };

function readTree(dir: string) {
  const files: Record<string, Uint8Array> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else files[relative(dir, p).split("\\").join("/")] = new Uint8Array(readFileSync(p));
    }
  };
  walk(dir);
  return files;
}

// ---- the server
const port = Number(opt.port);
const base = `http://127.0.0.1:${port}`;
const serverLog: string[] = [];
// (Signed in as Test: this process's fetch; the CLI with Test's token)
const server = spawn(
  process.execPath,
  withTestAccount([join(root, "server/src/main.ts"), "--core", opt.core!, "--port", String(port), "--data", join(out, "data"), ...(opt.fonts ? ["--fonts", opt.fonts] : []), ...(opt.fplib ? ["--fplib", opt.fplib] : [])]),
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SHAREDCOPPER_REVISION: "flow-test" } },
);
server.stdout.on("data", (d) => serverLog.push(String(d)));
server.stderr.on("data", (d) => serverLog.push(String(d)));
server.on("exit", (code, signal) => serverLog.push(`\nserver exited: ${code} ${signal}\n`));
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
  // ---- 1. the project as live
  const live = readTree(join(opt.fixture!, "live"));
  const up = new FormData();
  up.set("zip", new Blob([zipSync(Object.fromEntries(Object.entries(live).map(([p, d]) => [`esp-xb2-head/${p}`, d])))]), "esp-xb2-head.zip");
  up.set("org", TEST_ORG);
  up.set("by", "flow test");
  const created = (await (await fetch(`${base}/api/projects`, { method: "POST", body: up })).json()) as { id: string; board: string; url: string };
  const id = created.id;
  const info = (await (await fetch(`${base}/api/projects/${id}`)).json()) as { seq: number; schSeq: number };
  check("the copy is up", !!id && info.seq === 0 && info.schSeq === 0, info);

  // ---- 2. the import over HTTP, as the ESP-XB2 thread will send it (curl in docs/deploy.md)
  const incoming = readTree(join(opt.fixture!, "new"));
  const form = (dryRun: boolean) => {
    const f = new FormData();
    for (const [p, d] of Object.entries(incoming)) f.append("files", new Blob([d]), p);
    f.set("base", JSON.stringify({ schematic: info.schSeq, board: info.seq }));
    f.set("source", "ESP-XB2@9e93807");
    f.set("author", "ESP-XB2 thread");
    if (dryRun) f.set("dryRun", "1");
    return f;
  };
  const dryRes = await fetch(`${base}/api/projects/${id}/files`, { method: "POST", body: form(true) });
  const dry = (await dryRes.json()) as { documents: Record<string, { summary: string; named: { added: string[] }; ops: number }>; files: { path: string; action: string }[]; warnings: string[] };
  writeFileSync(join(out, "dry-run.json"), JSON.stringify(dry, null, 1));
  check("HTTP dry run: 200, the new parts, the rules, the libraries", dryRes.ok && ["U8", "C33", "C34", "C35", "C36", "R45", "D9"].every((r) => dry.documents.schematic?.named.added.includes(r)) && dry.documents.board?.ops === 1, {
    status: dryRes.status,
    schematic: dry.documents.schematic?.summary,
    board: dry.documents.board?.summary,
    files: dry.files.filter((f) => f.action !== "unchanged"),
    warnings: dry.warnings,
  });
  const res = await fetch(`${base}/api/projects/${id}/files`, { method: "POST", body: form(false) });
  const done = (await res.json()) as { versions: { schematic?: number; board?: number }; import: number };
  writeFileSync(join(out, "import.json"), JSON.stringify(done, null, 1));
  check("HTTP import: 200, one version of each document", res.ok && done.versions.schematic === 1 && done.versions.board === 1 && done.import === 1, done.versions);
  const again = await fetch(`${base}/api/projects/${id}/files`, { method: "POST", body: form(false) });
  const twice = (await again.json()) as { versions?: Record<string, number>; error?: string };
  writeFileSync(join(out, "again.json"), JSON.stringify(twice, null, 1));
  check("HTTP import again on the old base: merged, with nothing left to change", again.ok && !Object.keys(twice.versions ?? { none: 0 }).length, twice.versions ?? twice.error);

  // ---- 3. Update PCB from Schematic, Update Footprints, DRC: the CLI, as a collaborator
  // (Asynchronously: the server's output must keep draining meanwhile)
  const cli = async (extra: string[], name: string) => {
    const r = await new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
      const p = spawn(process.execPath, [join(root, "scripts/project/update-pcb.ts"), "--project", `${base}${created.url}`, "--core", opt.core!, "--threads", "4", "--out", join(out, name), ...extra], {
        env: { ...process.env, SHAREDCOPPER_TOKEN: testSession().token },
      });
      let stdout = "";
      let stderr = "";
      p.stdout.on("data", (d) => (stdout += String(d)));
      p.stderr.on("data", (d) => (stderr += String(d)));
      const timer = setTimeout(() => p.kill("SIGTERM"), 600_000);
      p.on("exit", (status) => {
        clearTimeout(timer);
        done({ status, stdout, stderr });
      });
    });
    writeFileSync(join(out, `${name}.log`), `${r.stdout}\n${r.stderr}`);
    const last = r.stdout.trim().split("\n").at(-1) ?? "";
    let summary: Record<string, unknown> = {};
    try {
      summary = JSON.parse(last) as Record<string, unknown>;
    } catch {
      summary = { output: r.stdout.slice(-2000), error: r.stderr.slice(-2000) };
    }
    return { status: r.status, summary, stdout: r.stdout };
  };
  // The generated board's footprints name their symbols by a path the schematic does not use, so
  // KiCad would add every one again: the CLI refuses that, and re-linking by reference fixes it
  const unlinked = await cli(["--dry-run", "--expect-board-seq", "1"], "update-pcb-unlinked");
  check("Update PCB without re-linking: refused, footprints not linked to the symbols", unlinked.status === 2 && /not linked to the schematic's symbols/.test(unlinked.stdout + JSON.stringify(unlinked.summary)), unlinked.summary);
  const relink = ["--options", JSON.stringify({ relink: true })];
  const preview = await cli(["--dry-run", ...relink, "--expect-board-seq", "1", "--update-footprints", "J2"], "update-pcb-dry");
  check("Update PCB dry run (re-linking): KiCad's report, nothing sent", preview.status === 0 && (preview.summary as { boardSeq?: number }).boardSeq === 1, preview.summary);
  const run = await cli([...relink, "--expect-board-seq", "1", "--update-footprints", "J2", "--drc"], "update-pcb");
  const r = JSON.parse(readFileSync(join(out, "update-pcb", "result.json"), "utf8")) as {
    layout: { added: string[]; footprintsBefore: number; footprintsAfter: number };
    drc?: { violations: number; unconnected: number; byType: Record<string, number> };
    problems: string[];
    notes: string[];
  };
  results.updatePcb = r;
  check("Update PCB: applied, the CLI's own checks hold (footprints in place, tracks unchanged)", run.status === 0 && !r.problems.length, { summary: run.summary, problems: r.problems });
  check("Update PCB: the new parts are on the board", ["U8", "C33", "C34", "C35", "C36", "R45", "D9"].every((x) => r.layout.added.includes(x)), r.layout);
  check("DRC ran with the board as it is now", !!r.drc, r.drc);

  // ---- 4. the result against the live board, file to file
  const after = Buffer.from(await (await fetch(`${base}/api/boards/${created.board}/download?format=native`)).arrayBuffer()).toString("utf8");
  const before = Buffer.from(live["esp-xb2-head.kicad_pcb"]).toString("utf8");
  writeFileSync(join(out, "after.kicad_pcb"), after);
  const blocks = (text: string, kinds: string[]) => {
    const m = new Map<string, string>();
    const re = new RegExp(`\\n\\t\\((${kinds.join("|")})\\b[\\s\\S]*?(?=\\n\\t\\(|\\n\\)\\s*$)`, "g");
    for (const b of text.matchAll(re)) {
      const uuid = /\(uuid "([^"]+)"\)/.exec(b[0])?.[1];
      if (uuid) m.set(uuid, b[0]);
    }
    return m;
  };
  const placeOf = (b: string) => {
    // (older files have one (at x y angle), newer ones (translate x y) and (rotate angle))
    const turn = /\n\t\t\t\(rotate ([^)]+)\)/.exec(b)?.[1];
    const to = /\n\t\t\t\(translate ([^)]+)\)/.exec(b)?.[1];
    const at = /\n\t\t\(at ([^)]+)\)/.exec(b)?.[1] ?? (to && (turn && turn !== "0" ? `${to} ${turn}` : to));
    const layer = /\n\t\t\(layer "([^"]+)"\)/.exec(b)?.[1];
    const ref = /\(property "Reference" "([^"]+)"/.exec(b)?.[1];
    return { at, layer, ref };
  };
  const fa = blocks(before, ["footprint"]);
  const fb = blocks(after, ["footprint"]);
  const moved: unknown[] = [];
  for (const [uuid, b] of fa) {
    const x = placeOf(b);
    const y = fb.has(uuid) ? placeOf(fb.get(uuid)!) : null;
    if (!y || x.at !== y.at || x.layer !== y.layer) moved.push({ ref: x.ref, before: x, after: y });
  }
  check(`every footprint of the live board (${fa.size}) is where it was`, fa.size > 0 && !moved.length, moved.slice(0, 10));
  const noNet = (b: string) => b.replace(/\s*\(net [^)]*\)/g, "");
  const ta = blocks(before, ["segment", "arc", "via"]);
  const tb = blocks(after, ["segment", "arc", "via"]);
  const changed = [...ta].filter(([u, b]) => !tb.has(u) || noNet(tb.get(u)!) !== noNet(b)).map(([u]) => u);
  check(`every track, arc and via of the live board (${ta.size}) is unchanged`, ta.size > 0 && !changed.length && tb.size === ta.size, { changed: changed.slice(0, 10), before: ta.size, after: tb.size });
  const u1 = [...fb.values()].find((b) => placeOf(b).ref === "U1") ?? "";
  const netOfPad = (fp: string, pad: string) => new RegExp(`\\(pad "${pad}"[\\s\\S]*?\\(net (?:\\d+ )?"([^"]*)"`).exec(fp)?.[1];
  check("U1 is re-netted: pins 16 and 18 on IMU_INT1 and IMU_INT2", /IMU_INT1$/.test(netOfPad(u1, "16") ?? "") && /IMU_INT2$/.test(netOfPad(u1, "18") ?? ""), { 16: netOfPad(u1, "16"), 18: netOfPad(u1, "18") });
  const j2 = [...fb.values()].find((b) => placeOf(b).ref === "J2") ?? "";
  const pad = /\(pad "1" [^\n]*[\s\S]*?\(size ([\d.]+) ([\d.]+)\)[\s\S]*?\(drill ([\d.]+)\)/.exec(j2);
  check("J2's pad is the library's new one (2.1 x 2.6 mm, 1.3 mm drill)", !!pad && pad[1] === "2.1" && pad[2] === "2.6" && pad[3] === "1.3", pad?.slice(1));
  const zip = unzipSync(new Uint8Array(await (await fetch(`${base}/api/projects/${id}/download?format=native`)).arrayBuffer()));
  const pro = JSON.parse(Buffer.from(zip["esp-xb2-head/esp-xb2-head.kicad_pro"]).toString("utf8")) as { board: { design_settings: { rules: Record<string, number> } } };
  check("the download's .kicad_pro has the new rules", pro.board.design_settings.rules.min_clearance === 0.09 && pro.board.design_settings.rules.min_track_width === 0.09);
  const hist = (await (await fetch(`${base}/api/boards/${created.board}/history?limit=5`)).json()) as { versions: { seq: number; author: string; summary: string }[] };
  results.boardHistory = hist.versions;
  check("board history: the import, Update PCB, Update Footprints", hist.versions.length >= 3, hist.versions.map((v) => `${v.seq} ${v.author}: ${v.summary}`));
} catch (e) {
  check("no exception", false, String((e as Error).stack ?? e));
}
server.kill("SIGTERM");
status = checks.every((c) => c.ok) ? 0 : 1;
results.ok = status === 0;
results.serverLog = serverLog.join("").split("\n").filter((l) => !/assert|schema file|Fork failed/.test(l)).slice(-30);
writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 1));
console.log(JSON.stringify({ ok: results.ok, failed: checks.filter((c) => !c.ok).map((c) => c.name) }));
process.exit(status);
