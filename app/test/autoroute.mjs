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
//   5. a router the server does not have, or does not know, is an error, on a board and in the API
//   6. the metrics (METRICS_PORT) count 1, 3 and 4's run through the server, and are not on the public port
//   7. custom rules KiCad can't read: the menu says so, a run stops and names the rule, and one without them says that
// With --router-bin (SharedCopper Router's program) the server has both routers: the menu offers the choice, and 1-4
// run on SharedCopper Router. Without it the menu offers none, and they run on Freerouting.
//
//   node app/test/autoroute.mjs --server server/src/main.ts --core <dir> --fonts <dir> --app <dist>
//     --jar <freerouting.jar> [--router-bin <sharedcopper-router>] --board <stripped.kicad_pcb>
//     --cli-board <board.kicad_pcb> --out <dir>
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
const routerBin = opt("router-bin");
const ours = !!routerBin;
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
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, FREEROUTING_JAR: jar, SHAREDCOPPER_ROUTER: routerBin ?? "", AUTOROUTE_THREADS: "8", METRICS_PORT: String(port + 1000) } },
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
check("health names the default router: SharedCopper Router where it is, else Freerouting", (ours ? /^SharedCopper Router \d/ : /^Freerouting \d/).test(health.autoroute ?? ""), health.autoroute);
const ids = ours ? ["sharedcopper", "freerouting"] : ["freerouting"];
check("health lists the routers", JSON.stringify(health.autorouters?.map((r) => r.id)) === JSON.stringify(ids), health.autorouters);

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
const until = async (label, f, timeoutMs, everyMs = 250) => {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out: ${label}`);
    await new Promise((r) => setTimeout(r, everyMs));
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

  // ---- the menu's choice of router
  const radios = (c) => c.page.locator(".popup-menu [role=menuitemradio]");
  const checked = async (c) => (await radios(c).evaluateAll((bs) => bs.filter((b) => b.getAttribute("aria-checked") === "true").map((b) => b.dataset.value))).join();
  await A.page.click("#autoroute");
  await A.page.getByRole("menuitem", { name: "Route All Nets" }).waitFor();
  if (ours) {
    check("the menu offers both routers, SharedCopper Router checked", (await radios(A).allTextContents()).join() === "SharedCopper Router,Freerouting" && (await checked(A)) === "sharedcopper");
    check("the menu opens on its first command", await A.page.getByRole("menuitem", { name: "Route All Nets" }).evaluate((b) => b === document.activeElement));
    await A.page.keyboard.press("ArrowUp");
    await A.page.keyboard.press("ArrowRight");
    check("the keyboard changes the choice", (await checked(A)) === "freerouting" && (await radios(A).nth(1).evaluate((b) => b === document.activeElement)));
    await radios(A).nth(0).click();
    check("a click changes it back, and the menu stays open", (await checked(A)) === "sharedcopper");
    await radios(A).nth(1).click();
    check("the choice shows its labels whole", await radios(A).evaluateAll((bs) => bs.every((b) => b.scrollWidth <= b.clientWidth)));
    await A.page.locator(".popup-menu").screenshot({ path: join(out, "menu.png") });
    await A.page.keyboard.press("Escape");
    await A.page.click("#autoroute");
    await A.page.getByRole("menuitem", { name: "Route All Nets" }).waitFor();
    check("the choice is remembered", (await checked(A)) === "freerouting");
    await radios(A).nth(0).click();
  } else check("the menu offers no choice of one router", (await radios(A).count()) === 0);
  await A.page.keyboard.press("Escape");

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
  check("the router asked for ran", new RegExp(ours ? "^SharedCopper Router \\d" : "^Freerouting \\d").test(ja.result.router), ja.result.router);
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
  // (SharedCopper Router can be done with a small board before Bob gets to the menu: held still, as it starts, for him)
  const pids = () => {
    try {
      // The router's own process (not this test, whose arguments name the program too)
      return execFileSync("pgrep", ["-f", ours ? "^\\S*sharedcopper-router .*--progress" : "^\\S*java .*freerouting"], { encoding: "utf8" }).trim().split("\n");
    } catch {
      return [];
    }
  };
  if (ours)
    void until("the router's process", async () => {
      const [pid] = pids();
      if (pid) process.kill(Number(pid), "SIGSTOP");
      return pid;
    }, 5 * 60 * 1000, 5).catch(() => undefined);
  await menuChoose(A, "Route All Nets");
  await until("the second run is routing", async () => ["starting", "fanout", "route", "optimize"].includes((await job(B))?.progress?.stage) && pids().length > 0, 5 * 60 * 1000);
  await menuChoose(B, "Cancel Autoroute");
  await until("cancelled on both pages", async () => (await job(A))?.status === "cancelled" && (await job(B))?.status === "cancelled", 60000);
  check("cancelled on both pages", true);
  await new Promise((r) => setTimeout(r, 6000));
  const left = pids().join(" ");
  check("no router process left after cancel", !left, left || undefined);
  const after = await converged("after cancel");
  check("a cancelled run changes nothing", after.seq === undone.seq && after.hash === start.hash);

  // ---- 4. the command line, through this server and on its own
  const cli = opt("cli-board");
  for (const mode of ["server", "local"]) {
    const dest = join(out, `cli-${mode}.kicad_pcb`);
    const argv = [join(process.cwd(), "scripts/autoroute/route.ts"), cli, "--out", dest, "--time-limit", ours ? "60" : "150",
      "--result", join(out, `cli-${mode}.json`)];
    // (through the server, the default is what is asked for; --local has Freerouting unless told)
    if (!ours) argv.push("--passes", "2");
    else if (mode === "local") argv.push("--router", "sharedcopper");
    if (mode === "server") argv.push("--server", base);
    else {
      argv.push("--local", "--core", opt("core"), "--threads", "8");
      if (ours) argv.push("--router-bin", routerBin);
      else argv.push("--jar", jar, "--java", process.env.JAVA);
    }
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
    check(`CLI --${mode} routes the board file`, r.code === 0 && segs > 0 && stats.router?.startsWith(ours ? "SharedCopper Router" : "Freerouting"), { exit: r.code, segments: segs, ...stats, last: undefined });
  }

  // ---- 5. a router that is not here, one nobody knows, and an option SharedCopper Router does not have
  const refusals = [[{ router: "topola" }, /unknown router/]];
  if (ours) refusals.push([{ router: "sharedcopper", passes: 2 }, /does not support a pass limit/], [{ passes: 2 }, /Specify \\*"freerouting\\*" as the router/]);
  else refusals.push([{ router: "sharedcopper" }, /not set up on this server/]);
  for (const [options, why] of refusals) {
    await ev(A, (o) => window.sharedcopper.collab.session.autoroute(o), options);
    const j = await until("the run is refused", async () => ((await job(A))?.status === "running" ? null : await job(A)), 30000);
    check(`on a board, ${JSON.stringify(options)} is an error`, j.status === "error" && why.test(j.error), j.error);
    const form = new FormData();
    form.set("pcb", new Blob([await readFile(board)]), basename(board));
    form.set("options", JSON.stringify(options));
    const res = await fetch(`${base}/api/autoroute`, { method: "POST", body: form });
    const text = await res.text();
    check(`in the API, ${JSON.stringify(options)} is a 400`, res.status === 400 && why.test(text), { status: res.status, text });
  }

  // ---- 6. the metrics: the run on the board, the cancelled one, and the command line's through the server
  const metrics = await (await fetch(`http://127.0.0.1:${port + 1000}/metrics`)).text();
  await writeFile(join(out, "metrics.txt"), metrics);
  const total = (name, labels = {}) =>
    metrics
      .split("\n")
      .filter((l) => new RegExp(`^sharedcopper_autoroute_${name}[{ ]`).test(l) && Object.entries(labels).every(([k, v]) => l.includes(`${k}="${v}"`)))
      .reduce((n, l) => n + Number(l.split(" ").at(-1)), 0);
  const router = ids[0];
  const counted = {
    all: total("runs_total"),
    cancelled: total("runs_total", { router, outcome: "cancelled" }),
    done: total("runs_total", { router, outcome: "complete" }) + total("runs_total", { router, outcome: "left" }),
    unsized: total("runs_total", { nets: "unknown" }),
    waits: total("wait_seconds_count", { router }),
    routed: total("route_seconds_count", { router }),
    waiting: total("waiting"),
    running: total("running"),
  };
  check(
    "the metrics count the runs of both paths, and nothing refused",
    JSON.stringify(counted) === JSON.stringify({ all: 3, cancelled: 1, done: 2, unsized: 0, waits: 3, routed: 2, waiting: 0, running: 0 }),
    counted,
  );
  // (Read twice a second: the cancelled run can be gone before the first)
  const memory = total("peak_memory_bytes_count", { router });
  check("the metrics have the router's peak memory", memory >= counted.done && memory <= counted.all, memory);
  check("the metrics do not name the board", !metrics.includes(stem) && !metrics.includes(basename(opt("cli-board"), ".kicad_pcb")));
  const open = await fetch(`${base}/metrics`);
  check("the metrics are not on the public port", !(await open.text()).includes("sharedcopper_autoroute"), { status: open.status });

  // ---- 7. broken custom rules
  const setRules = (text) =>
    ev(A, (rules) => window.sharedcopper.collab.session.edit(() => window.sharedcopper.collab.client.request("sharedcopper.boardsetup.v1.Set", { kiid: "design-rules", changes: { "/sharedcopper/design_rules": rules } })), text);
  await setRules('(version 1)\n(rule "typo"\n  (constraint lenght (max 1mm)))\n');
  await converged("after the rules");
  await menuChoose(A, "Route All Nets");
  const stopped = await until("the run stops", async () => ((await job(A))?.status === "running" ? null : await job(A)), 60000);
  check("a run stops at a broken rule, and names it", stopped.status === "error" && /rule "typo", line 3/.test(stopped.error), stopped.error);
  await A.page.click("#autoroute");
  const without = A.page.getByRole("menuitemradio", { name: "Skip Custom Rules" });
  await without.waitFor();
  check("the menu says the rules are broken, and does not go on without them by itself", /custom rules/i.test(await A.page.textContent(".popup-menu-header")) && (await without.getAttribute("aria-checked")) === "false");
  await without.click();
  check("its labels show whole", await radios(A).evaluateAll((bs) => bs.every((b) => b.scrollWidth <= b.clientWidth)));
  await A.page.locator(".popup-menu").screenshot({ path: join(out, "menu-broken-rules.png") });
  await A.page.getByRole("menuitem", { name: "Route All Nets" }).click();
  const went = await until("the run without them", async () => {
    const j = await job(A);
    return j?.status === "running" || (j?.status === "done" && j.applied === undefined) ? null : j;
  }, 15 * 60 * 1000);
  check("a run without them goes on, and says so", went.status === "done" && /rule "typo", line 3/.test(went.result.warnings[0]), went.error ?? went.result?.warnings);
  const row = await B.page.textContent("#autoroute-summary");
  check("everyone sees the warning", /Warnings?: .*rule "typo"/.test(row), row);
  await setRules("");
  await A.page.click("#autoroute");
  await A.page.getByRole("menuitem", { name: "Route All Nets" }).waitFor();
  check("without broken rules the menu has no such choice", (await without.count()) === 0);
  await A.page.keyboard.press("Escape");
} catch (e) {
  check("ran to the end", false, String(e?.stack ?? e));
} finally {
  result.logs = { alice: A.logs.slice(-40), bob: B.logs.slice(-40), server: serverLog.join("").split("\n").slice(-80) };
  await writeFile(join(out, "results.json"), JSON.stringify(result, null, 1));
  await browser.close();
  server.kill();
}
process.exit(failed ? 1 : 0);
