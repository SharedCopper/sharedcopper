// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Autoroute end to end (plans/autoroute.md; scripts/autoroute-test.sh): the server with stock
// Freerouting, two headless Chromium pages on one board.
//   1. Alice autoroutes from the toolbar (Autoroute > Route All Nets); both pages see the progress;
//      the routes arrive as one group of Alice's, labelled "Autoroute" in the history; all copies
//      converge
//   2. Alice's undo takes the whole run back: the board is byte for byte what it was
//   3. a second run, cancelled by Bob from the same menu: both see "cancelled", no router process left
//   4. the command line (scripts/autoroute/route.ts) routes a board file through this server
//      (--server) and in its own process (--local)
//
//   node app/test/autoroute.mjs --server server/src/main.ts --core <dir> --fonts <dir> --app <dist>
//     --jar <freerouting.jar> --board <stripped.kicad_pcb> --cli-board <board.kicad_pcb> --out <dir>
// Writes <out>/results.json; exit status 0 only if every check holds.

import { spawn, execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, join } from "node:path";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const board = opt("board");
const port = Number(opt("port", "8781"));
const jar = opt("jar");
await mkdir(out, { recursive: true });
const docDir = join(out, "doc");
await mkdir(docDir, { recursive: true });
const stem = basename(board, ".kicad_pcb");
await copyFile(board, join(docDir, `${stem}.kicad_pcb`));
await copyFile(board.replace(/\.kicad_pcb$/, ".kicad_pro"), join(docDir, `${stem}.kicad_pro`)).catch(() => {});

const result = { board: stem, checks: [] };
let failed = false;
const check = (name, ok, detail) => {
  result.checks.push({ name, ok: !!ok, ...(detail === undefined ? {} : { detail }) });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : ` ${JSON.stringify(detail)}`}`);
  if (!ok) failed = true;
};
const t0 = Date.now();
const log = (text) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${text}`);

const server = spawn(
  process.execPath,
  [opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port),
    "--journal", join(out, "journal"), "--doc", `demo=${join(docDir, `${stem}.kicad_pcb`)}`],
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, FREEROUTING_JAR: jar, AUTOROUTE_THREADS: "8" } },
);
const serverLog = [];
server.stdout.on("data", (d) => serverLog.push(String(d)));
server.stderr.on("data", (d) => serverLog.push(String(d)));
await new Promise((resolve, reject) => {
  const tick = setInterval(() => {
    if (serverLog.join("").includes("listening on")) {
      clearInterval(tick);
      resolve();
    }
  }, 50);
  server.on("exit", (code) => reject(new Error(`server exited ${code}: ${serverLog.join("")}`)));
  setTimeout(() => reject(new Error(`server did not start: ${serverLog.join("")}`)), 60000);
});
const base = `http://127.0.0.1:${port}`;
const health = await (await fetch(`${base}/health`)).json();
check("health names the router", /^Freerouting \d/.test(health.autoroute ?? ""), health.autoroute);

const browser = await chromium.launch({ headless: true });
async function openClient(name) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const logs = [];
  page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  await page.goto(`${base}/?doc=demo&name=${name}&renderer=cairo`);
  await page.waitForFunction(() => window.sharedcopper?.collab, null, { timeout: 120000 });
  return { name, page, logs };
}
const A = await openClient("Alice");
const B = await openClient("Bob");
const ev = (c, fn, arg) => c.page.evaluate(fn, arg);
const job = (c) => ev(c, () => window.sharedcopper.collab.session.autorouteJob);
const routes = (c) => ev(c, async () => (await window.sharedcopper.collab.list("*", 0)).filter((i) => /^PCB_(TRACK|VIA|ARC)$/.test(i.class)).length);
const until = async (label, f, timeoutMs) => {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out: ${label}`);
    await new Promise((r) => setTimeout(r, 250));
  }
};
async function converged(label) {
  const s = await ev(A, () => window.sharedcopper.collab.serverHash());
  for (const c of [A, B]) await c.page.waitForFunction((n) => window.sharedcopper.collab.session.serverSeq >= n, s.seq, { timeout: 60000 });
  const a = await ev(A, () => window.sharedcopper.collab.boardHash());
  const b = await ev(B, () => window.sharedcopper.collab.boardHash());
  check(`${label}: Alice, Bob and the server agree`, a === s.hash && b === s.hash, { seq: s.seq });
  return s;
}
const menuChoose = async (c, label) => {
  await c.page.click("#autoroute");
  await c.page.getByRole("menuitem", { name: label }).click();
};

try {
  const start = await converged("start");
  const routes0 = await routes(A);
  log(`board ${stem}: ${routes0} tracks/vias at seq ${start.seq}`);

  // ---- 1. Alice routes the board from the toolbar
  await menuChoose(A, "Route All Nets");
  const seen = new Set();
  const stages = new Set();
  await until(
    "Alice's run finished and applied",
    async () => {
      const j = await job(A);
      const bj = await job(B);
      const text = await B.page.textContent("#autoroute-summary");
      if (text) seen.add(text.replace(/\d+/g, "N"));
      if (bj?.progress?.stage) stages.add(bj.progress.stage);
      if (j?.status === "error") throw new Error(`autoroute failed: ${j.error}`);
      return j?.status === "done" && j.applied !== undefined ? j : null;
    },
    15 * 60 * 1000,
  );
  const ja = await job(A);
  log(`routed: ${JSON.stringify({ ...ja.result, ops: ja.result.ops.length })}`);
  check("Bob saw the run's progress", stages.has("route") && [...seen].some((t) => t.includes("by Alice")), { stages: [...stages], texts: [...seen].slice(0, 6) });
  check("the routes added tracks", ja.result.added > 0 && ja.applied > 0, { added: ja.result.added, applied: ja.applied });
  const routed = await converged("after the autoroute");
  check("one group", routed.seq === start.seq + 1, { from: start.seq, to: routed.seq });
  const routes1 = await routes(B);
  check("Bob has the new tracks", routes1 > routes0, { before: routes0, after: routes1 });
  const hist = await (await fetch(`${base}/api/boards/demo/history?limit=1`)).json();
  const top = hist.versions?.[0];
  check("the history says Autoroute, by Alice", top?.summary?.startsWith("Autoroute") && top?.author === "Alice", top);
  const jb = await job(B);
  check("Bob got the summary without the ops", jb?.status === "done" && jb.result?.ops.length === 0 && jb.result.added === ja.result.added);

  // ---- 2. one undo takes it back
  await A.page.click("#undo");
  await A.page.waitForFunction((n) => window.sharedcopper.collab.session.serverSeq > n, routed.seq, { timeout: 60000 });
  const undone = await converged("after undo");
  check("undo is one group", undone.seq === routed.seq + 1);
  check("undo restores the board byte for byte", undone.hash === start.hash);
  check("undo removes every new track", (await routes(B)) === routes0);

  // ---- 3. a run Bob cancels
  await menuChoose(A, "Route All Nets");
  await until("the second run is routing", async () => ["fanout", "route", "optimize"].includes((await job(B))?.progress?.stage), 5 * 60 * 1000);
  await menuChoose(B, "Cancel Autoroute");
  await until("cancelled on both pages", async () => (await job(A))?.status === "cancelled" && (await job(B))?.status === "cancelled", 60000);
  check("cancelled on both pages", true);
  await new Promise((r) => setTimeout(r, 6000));
  let left = "";
  try {
    // The router's java process (not this test, whose arguments name the jar too)
    left = execFileSync("pgrep", ["-af", "^\\S*java .*freerouting"], { encoding: "utf8" }).trim();
  } catch {
    left = "";
  }
  check("no router process left after cancel", !left, left || undefined);
  const after = await converged("after cancel");
  check("a cancelled run changes nothing", after.seq === undone.seq && after.hash === start.hash);

  // ---- 4. the command line, through this server and on its own
  const cli = opt("cli-board");
  for (const mode of ["server", "local"]) {
    const dest = join(out, `cli-${mode}.kicad_pcb`);
    const argv = [join(process.cwd(), "scripts/autoroute/route.ts"), cli, "--out", dest, "--passes", "2", "--time-limit", "150",
      "--result", join(out, `cli-${mode}.json`)];
    if (mode === "server") argv.push("--server", base);
    else argv.push("--local", "--core", opt("core"), "--jar", jar, "--java", process.env.JAVA, "--threads", "8");
    const r = await new Promise((resolve) => {
      const p = spawn(process.execPath, argv, { stdio: ["ignore", "pipe", "pipe"] });
      let text = "";
      p.stdout.on("data", (d) => (text += d));
      p.stderr.on("data", (d) => (text += d));
      p.on("exit", (code) => resolve({ code, text }));
    });
    await writeFile(join(out, `cli-${mode}.log`), r.text);
    const routedText = await readFile(dest, "utf8").catch(() => "");
    const segs = (routedText.match(/\(segment\b/g) ?? []).length;
    const stats = JSON.parse(await readFile(join(out, `cli-${mode}.json`), "utf8").catch(() => "{}"));
    check(`CLI --${mode} routes the board file`, r.code === 0 && segs > 0, { exit: r.code, segments: segs, ...stats, last: undefined });
  }
} catch (e) {
  check("ran to the end", false, String(e?.stack ?? e));
} finally {
  result.logs = { alice: A.logs.slice(-40), bob: B.logs.slice(-40), server: serverLog.join("").split("\n").slice(-80) };
  await writeFile(join(out, "results.json"), JSON.stringify(result, null, 1));
  await browser.close();
  server.kill();
}
process.exit(failed ? 1 : 0);
