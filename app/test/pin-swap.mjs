// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Pin swaps end to end (plans/autoroute.md "Pin swaps"; scripts/pin-swap-test.sh): the server with a data dir, two
// headless Chromium pages (Alice, Bob) on KiCad's pic_programmer demo with its tracks removed, board and schematic.
// The router is swap-router.mjs, which trades the nets of every swap it is offered in a ring:
//   W1  a wrong Swap field: the run does not start, and the board's row says what is wrong
//   W2  a run with swaps: one group on the board and one on the schematic, everyone converged, Update PCB from
//       Schematic finds nothing to change, both pages' rows say which pins were swapped
//   W3  undo on the board takes both back; redo on the schematic does both again; undo there takes both back
//   W4  the schematic edited after the run: undo on the board is refused with a notice, nothing changed
//   W5  the schematic edited elsewhere during the run: the swaps still apply
//   W6  the swapped part gone from the schematic when the routes arrive: the run fails, the board is as it was
//   W7  the server refuses the schematic's half: the board's is taken back
//   W8  Freerouting gets no swaps: with it the fields change nothing
// With --router-bin <SharedCopper Router's program> it runs W2 and W3 on that router instead, after a run of
// swap-router.mjs that mixes the pins up: a router only swaps where that makes its tracks better.
//
//   node app/test/pin-swap.mjs --server server/src/main.ts --core <dir> --fonts <dir> --fplib <dir> --app <dist>
//     --jar <freerouting.jar> --demos <kicad demos> --out <dir> [--router-bin <program>] [--port <n>]
// Writes <out>/results.json; exit status 0 only if every check holds.

import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { TEST_ORG, signedIn, withTestAccount } from "../../server/test/test-org.ts";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const port = Number(opt("port", "8783"));
const serverPath = opt("server");
const realRouter = opt("router-bin");
const { zipSync } = createRequire(serverPath)("fflate");
const PROJECT = "pic_programmer";
const base = `http://127.0.0.1:${port}`;
const routerDir = join(out, "router");
await rm(out, { recursive: true, force: true });
await mkdir(routerDir, { recursive: true });

const result = { router: realRouter ?? "swap-router.mjs", checks: [] };
const check = (name, ok, detail) => {
  result.checks.push({ name, ok: ok === true, detail });
  console.log(`${ok === true ? "PASS" : "FAIL"} ${name}${ok === true ? "" : ` ${JSON.stringify(detail)?.slice(0, 3000)}`}`);
};

const server = spawn(
  process.execPath,
  withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--fplib", opt("fplib"), "--app", opt("app"), "--port", String(port), "--data", join(out, "data")]),
  {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, FREEROUTING_JAR: opt("jar"), SHAREDCOPPER_ROUTER: fileURLToPath(new URL("swap-router.mjs", import.meta.url)), SWAP_ROUTER_DIR: routerDir, ...(realRouter && { SWAP_ROUTER_THEN: realRouter }), AUTOROUTE_THREADS: "4" },
  },
);
const serverLog = [];
for (const s of [server.stdout, server.stderr]) s.on("data", (d) => serverLog.push(String(d)));
await new Promise((resolve, reject) => {
  const tick = setInterval(() => serverLog.join("").includes("listening on") && (clearInterval(tick), resolve()), 50);
  server.on("exit", (code) => reject(new Error(`server exited ${code}: ${serverLog.join("")}`)));
  setTimeout(() => reject(new Error(`server did not start: ${serverLog.join("")}`)), 60000);
});

const browser = await chromium.launch({ headless: true });
const logs = [];
const ev = (page, fn, arg) => page.evaluate(fn, arg);

try {
  // ---- the project, its board without tracks
  const files = {};
  const root = join(opt("demos"), PROJECT);
  const walk = async (d) => {
    for (const name of await readdir(d)) {
      const p = join(d, name);
      if ((await stat(p)).isDirectory()) await walk(p);
      else files[`${PROJECT}/${relative(root, p).split("\\").join("/")}`] = await readFile(p);
    }
  };
  await walk(root);
  const pcb = `${PROJECT}/${PROJECT}.kicad_pcb`;
  files[pcb] = Buffer.from(files[pcb].toString("utf8").replace(/^\t\((?:segment|via|arc)\b[\s\S]*?^\t\)\n/gm, ""));
  const form = new FormData();
  form.append("zip", new Blob([zipSync(files)]), `${PROJECT}.zip`);
  form.append("by", "Alice");
  form.set("org", TEST_ORG);
  const up = await fetch(`${base}/api/projects`, { method: "POST", body: form });
  const meta = await up.json();
  if (!up.ok) throw new Error(`upload failed: ${JSON.stringify(meta)}`);

  const open = async (name) => {
    const ctx = await browser.newContext(signedIn({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 }, name));
    const page = await ctx.newPage();
    page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
    page.on("console", (m) => /error|warn/i.test(m.type()) && logs.push(`${name} ${m.type()}: ${m.text()}`));
    await page.goto(`${base}${meta.url}?name=${name}&renderer=cairo`);
    await page.waitForFunction(() => window.sharedcopper?.project?.pane?.view?.camera && window.sharedcopper.collab?.session?.schematic, null, { timeout: 180000 });
    await ev(page, () => {
      const { project, collab } = window.sharedcopper;
      window.notices = [];
      for (const s of [project.session, collab.session]) {
        const show = s.onNotice;
        s.onNotice = (text) => (window.notices.push(text), show?.(text));
      }
    });
    return page;
  };
  const [alice, bob] = await Promise.all([open("Alice"), open("Bob")]);

  const schServer = async () => (await fetch(`${base}/api/projects/${meta.id}/schematic`)).json();
  const boardSeq = async () => (await (await fetch(`${base}/api/boards/${meta.board}`)).json()).seq;
  /** Both pages and the server agree on both documents: what they hold, or null after half a minute. */
  const converged = async () => {
    for (const end = Date.now() + 30000; Date.now() < end; await new Promise((r) => setTimeout(r, 150))) {
      const pages = [alice, bob];
      await Promise.all(pages.map((p) => ev(p, () => Promise.all([window.sharedcopper.project.session.settled(20000), window.sharedcopper.collab.session.settled(20000)]))));
      const [sch, board] = [await schServer(), await boardSeq()];
      const at = await Promise.all(pages.map((p) => ev(p, () => [window.sharedcopper.project.session.serverSeq, window.sharedcopper.collab.session.serverSeq])));
      if (!at.every(([s, b]) => s === sch.seq && b === board)) continue;
      const held = await Promise.all(pages.map((p) => ev(p, async () => JSON.stringify([await window.sharedcopper.project.save(), await window.sharedcopper.collab.boardHash()]))));
      const theirs = JSON.stringify([sch.files, (await ev(alice, () => window.sharedcopper.collab.serverHash())).hash]);
      if (held.every((h) => h === theirs)) return { sch: JSON.stringify(sch.files), board: JSON.parse(theirs)[1], schSeq: sch.seq, boardSeq: board };
    }
    return null;
  };
  const same = (a, b) => !!a && !!b && a.sch === b.sch && a.board === b.board;
  const row = (p) => ev(p, () => document.getElementById("autoroute-summary")?.textContent ?? "");
  const notices = (p) => ev(p, () => window.notices.splice(0));
  const job = (p) => ev(p, () => window.sharedcopper.collab.session.autorouteJob);
  const symbols = async (ref) => (await ev(alice, (r) => window.sharedcopper.project.findSymbols([r]), ref)).map((s) => s.uuid);
  const tag = async (ref, text) => {
    for (const kiid of await symbols(ref)) {
      const r = await ev(alice, ([k, t]) => window.sharedcopper.project.setField(k, { name: "Swap", text: t }), [kiid, text]);
      if (!r.ok) throw new Error(`Swap field of ${ref}: ${r.error}`);
    }
  };
  const nets = (ref) =>
    ev(
      alice,
      async (r) => {
        const info = await window.sharedcopper.collab.footprintInfo(r);
        return Object.fromEntries(info.pads.map((p) => [p.number, p.net ?? ""]));
      },
      ref,
    );
  /** What Update PCB from Schematic would change now. */
  const toUpdate = async () => {
    await ev(alice, () => window.sharedcopper.project.updatePcb.show());
    return ev(alice, () => window.sharedcopper.project.updatePcb.last.report.filter((l) => l.severity === "action").map((l) => l.text));
  };
  const start = async (router) => {
    await ev(alice, () => window.sharedcopper.project.setMode("split"));
    await alice.click("#autoroute");
    await alice.locator(`.popup-menu [role=menuitemradio][data-value=${router}]`).click();
    await alice.getByRole("menuitem", { name: "Route All Nets" }).click();
  };
  const finished = async (seconds = 60) => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
      const j = await job(alice);
      if (j && (j.status === "error" || j.status === "cancelled" || (j.status === "done" && j.applied !== undefined))) return j;
    }
    throw new Error(`the run did not finish: ${JSON.stringify(await job(alice))}`);
  };
  const run = async (router = "sharedcopper", seconds = 60) => {
    await ev(alice, () => (window.sharedcopper.collab.session.autorouteJob = null));
    await start(router);
    return finished(seconds);
  };
  const [board, schematic] = ["collab", "project"];
  const history = (p, doc, what) => ev(p, ([d, w]) => window.sharedcopper[d].session[w](), [doc, what]);
  const P3 = "2 3 4 5 6; 33 34 35 36";

  // ---- W1 a wrong field
  if (!realRouter) {
    await tag("P3", "2 3 99");
    const before = await converged();
    const j = await run();
    const text = await row(alice);
    const after = await converged();
    check("W1 a wrong Swap field: the run does not start, and says why", j.status === "error" && /P3's Swap field: there is no pin 99/.test(text) && same(before, after) && !(await job(bob)), { j, text });
  }

  // ---- W2 a run with swaps
  await tag("P3", P3);
  await tag("U2", "units");
  if (realRouter) {
    const mixed = await run();
    check("W2 the pins are mixed up first", mixed.status === "done" && mixed.result?.swapped?.length > 0, mixed);
  }
  const s0 = await converged();
  const actionsBefore = await toUpdate();
  const netsBefore = { P3: await nets("P3"), U2: await nets("U2") };
  const j = await run("sharedcopper", 120);
  const s1 = await converged();
  const netsAfter = { P3: await nets("P3"), U2: await nets("U2") };
  const swapped = (j.result?.swapped ?? []).flatMap((s) => s.moves.flatMap((m) => m.from.map((from, i) => ({ part: s.part, from, to: m.to[i], net: m.nets[i] }))));
  const rows = [await row(alice), await row(bob)];
  result.swapped = swapped;
  if (!realRouter) {
    const given = JSON.parse(await readFile(join(routerDir, "constraints.json"), "utf8"));
    check("W2 the router got the schematic's swaps", given.swaps.length === 3 && given.swaps.filter((s) => s.part === "P3").map((s) => s.units.flat().join(" ")).join("; ") === P3, given.swaps);
  }
  check("W2 a run with swaps: one group on each document, everyone converged", j.status === "done" && swapped.length > 0 && s1?.boardSeq === s0.boardSeq + 1 && s1.schSeq === s0.schSeq + 1, {
    j: { ...j, result: undefined }, s: [s0, s1].map((s) => s && [s.schSeq, s.boardSeq]), logs: logs.slice(-5),
  });
  // (a net named after one of its pins has another name now)
  const auto = (net) => /^(Net-|unconnected-)?\(|^Net-\(|^unconnected-\(/.test(net) || net === "";
  check("W2 the pads have the nets that moved", swapped.every(({ part, from, to }) => netsBefore[part][from] === netsAfter[part][to] || (auto(netsBefore[part][from]) && auto(netsAfter[part][to]))), { netsBefore, netsAfter, swapped });
  const actionsAfter = await toUpdate();
  check("W2 Update PCB from Schematic has nothing new to change", JSON.stringify(actionsAfter) === JSON.stringify(actionsBefore), { actionsBefore, actionsAfter });
  check("W2 both pages say which pins were swapped", rows.every((r) => /Pins swapped: (P3|U2) \w+[→↔]\w+/.test(r)), rows);

  // ---- W3 one undo step, from either document
  await history(alice, board, "undo");
  const s2 = await converged();
  check("W3 undo on the board takes both back", same(s2, s0) && s2.schSeq === s1.schSeq + 1 && s2.boardSeq === s1.boardSeq + 1, { notices: await notices(alice) });
  await history(alice, schematic, "redo");
  const s3 = await converged();
  check("W3 redo on the schematic does both again", same(s3, s1), { notices: await notices(alice) });
  await history(alice, schematic, "undo");
  const s4 = await converged();
  check("W3 undo on the schematic takes both back", same(s4, s0), { notices: await notices(alice) });

  if (!realRouter) {
    // ---- W4 the schematic edited after the run
    await history(alice, board, "redo");
    const [r1] = await symbols("R1");
    const value = (text) => ev(alice, ([k, v]) => window.sharedcopper.project.setProps(k, { Value: v }), [r1, text]);
    await value("W4");
    const s5 = await converged();
    await notices(alice);
    await history(alice, board, "undo");
    const s6 = await converged();
    const said = await notices(alice);
    check("W4 undo on the board after a schematic edit is refused with a notice", same(s5, s6) && !same(s5, s1) && said.some((t) => /also reverts pin swaps on the schematic, which you edited afterward/.test(t)), said);
    await history(alice, schematic, "undo");
    await history(alice, board, "undo");
    check("W4 that edit undone, undo works", same(await converged(), s0), { notices: await notices(alice) });

    // ---- W5 Bob edits the schematic during the run
    await writeFile(join(routerDir, "hold"), "");
    await start("sharedcopper");
    await alice.waitForFunction(() => window.sharedcopper.collab.session.autorouteJob?.progress?.stage === "route", null, { timeout: 60000 });
    const edited = await ev(bob, (k) => window.sharedcopper.project.setProps(k, { Value: "W5" }), r1);
    await rm(join(routerDir, "hold"));
    const j5 = await finished();
    const s7 = await converged();
    check("W5 an edit elsewhere on the schematic during the run: the swaps still apply", edited.ok && j5.status === "done" && s7?.schSeq === (s7 && (await schServer()).seq) && /W5/.test(s7.sch) && JSON.stringify(await toUpdate()).includes("W5"), j5);
    await history(alice, board, "undo");
    await history(bob, schematic, "undo");
    check("W5 undone, each by their own", same(await converged(), s0), { notices: [await notices(alice), await notices(bob)] });

    // ---- W6 the part is gone when the routes arrive
    await writeFile(join(routerDir, "hold"), "");
    await start("sharedcopper");
    await alice.waitForFunction(() => window.sharedcopper.collab.session.autorouteJob?.progress?.stage === "route", null, { timeout: 60000 });
    const p3 = await symbols("P3");
    const gone = await ev(bob, (k) => window.sharedcopper.project.remove(k), p3);
    const s8 = await converged();
    await rm(join(routerDir, "hold"));
    const j6 = await finished();
    const s9 = await converged();
    check("W6 a schematic that cannot follow: the run fails and nothing changed", gone.ok && j6.status === "error" && same(s8, s9) && /couldn't apply the pin swaps to the schematic/.test(await row(alice)), { j6, text: await row(alice) });
    await history(bob, schematic, "undo");
    check("W6 the part back", same(await converged(), s0));

    // ---- W7 the server refuses the schematic's half (a group it never gets, and its answer)
    await ev(alice, () => window.sharedcopper.project.session.hold(true));
    const j7 = await run();
    const refused = await ev(alice, async () => {
      const s = window.sharedcopper.project.session;
      const [group] = s.pending;
      s.held = [];
      await s.exclusive(() => s.rejectGroup(group.gid, "test"));
      s.hold(false);
      return s.rejected.length;
    });
    await alice.waitForFunction(() => window.notices.length, null, { timeout: 20000 }).catch(() => {});
    const s10 = await converged();
    const said7 = await notices(alice);
    check("W7 the server refuses the schematic's half: the board's is taken back", j7.status === "done" && refused === 1 && same(s10, s0) && said7.some((t) => /changes were reverted/.test(t)), { j7: { ...j7, result: undefined }, said7, same: [s10?.sch === s0.sch, s10?.board === s0.board] });

    // ---- W8 Freerouting
    await ev(alice, () => (window.sharedcopper.collab.session.autorouteJob = null));
    await start("freerouting");
    await alice.waitForFunction(() => /^(route|optimize)$/.test(window.sharedcopper.collab.session.autorouteJob?.progress?.stage) || window.sharedcopper.collab.session.autorouteJob?.status !== "running", null, { timeout: 60000 });
    const j8 = await job(alice);
    await ev(alice, () => window.sharedcopper.collab.session.cancelAutoroute());
    check("W8 with Freerouting the fields change nothing: it runs, without swaps", j8.status === "running" || (j8.status === "done" && !j8.result.swapped.length), j8);
  }
  check("no page errors", !logs.some((l) => /pageerror/.test(l)), logs);
} catch (e) {
  check(`the test ran to its end: ${e.stack ?? e}`, false, { logs: logs.slice(-10), server: serverLog.join("").slice(-1500) });
} finally {
  await browser.close();
  server.kill();
  await writeFile(join(out, "results.json"), JSON.stringify({ ...result, logs }, null, 2));
}
process.exit(result.checks.every((c) => c.ok) ? 0 : 1);
