// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reannotate by Position end to end (app/src/collab/reannotate-dialog.ts; scripts/board-reannotate-test.sh): the server
// with a data dir, two headless Chromium pages (Alice, Bob) on KiCad's pic_programmer demo, board and schematic.
//   N1  the ⋯ menu's entry: the changes are listed as the choices are made, and nothing changes on Cancel
//   N2  Renumber: one group on the board and one on the schematic, everyone converged, nothing left to update
//   N3  undo on the board takes both back; redo on the schematic does both again; undo there takes both back
//   N4  the schematic edited afterward: undo on the board is refused, and says what it would revert
//   N5  the board alone: the schematic keeps its references, and the dialog and the status bar say so
//   N6  what is selected, what is left alone, and entries that are wrong
//   N7  the server refuses the schematic's half: the board's is taken back
//
//   node app/test/board-reannotate.mjs --server server/src/main.ts --core <dir> --fonts <dir> --app <dist>
//     --demos <kicad demos> --out <dir> [--renderer cairo|webgpu] [--only N1,N2] [--port <n>]
// Writes <out>/results.json; exit status 0 only if every step holds.

import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { TEST_ORG, signedIn, withTestAccount } from "../../server/test/test-org.ts";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const port = Number(opt("port", "8806"));
const renderer = opt("renderer", "cairo");
const only = opt("only", "");
const serverPath = opt("server");
const { zipSync } = createRequire(resolve(serverPath))("fflate");
const PROJECT = "pic_programmer";
const base = `http://127.0.0.1:${port}`;
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const result = { renderer, steps: [] };
const wanted = (name) => !only || only.split(",").includes(name);
const step = (name, checks, more = {}) => {
  const failedChecks = Object.keys(checks).filter((k) => checks[k] !== true);
  const ok = !failedChecks.length;
  result.steps.push({ name, ok, failedChecks, ...more });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${failedChecks.join(", ")} ${JSON.stringify(more).slice(0, 2000)}`}`);
};

const server = spawn(
  process.execPath,
  withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", join(out, "data")]),
  { stdio: ["ignore", "pipe", "pipe"] },
);
const serverLog = [];
server.stdout.on("data", (d) => serverLog.push(String(d)));
server.stderr.on("data", (d) => serverLog.push(String(d)));
const browser = await chromium.launch({ headless: true, args: renderer === "webgpu" ? WEBGPU_FLAGS : [] });
const logs = [];
const ev = (page, fn, arg) => page.evaluate(fn, arg);

try {
  await new Promise((resolve, reject) => {
    const t = setInterval(() => {
      if (!serverLog.join("").includes("listening on")) return;
      clearInterval(t);
      resolve();
    }, 50);
    server.on("exit", (code) => reject(new Error(`server exited ${code}: ${serverLog.join("")}`)));
    setTimeout(() => reject(new Error(`server did not start: ${serverLog.join("")}`)), 60000).unref();
  });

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
    // (a refill that takes long is left to the server, as a change of its own: these steps count the changes)
    await page.addInitScript(() => localStorage.setItem("sharedcopper.autoRefillZones", "0"));
    page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
    await page.goto(`${base}${meta.url}?name=${name}&renderer=${renderer}`);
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
  const brief = (c) => c && { schSeq: c.schSeq, boardSeq: c.boardSeq, board: c.board };
  const same = (a, b) => !!a && !!b && a.sch === b.sch && a.board === b.board;
  const notices = (p) => ev(p, () => window.notices.splice(0));
  const history = (p, doc, what) => ev(p, ([d, w]) => window.sharedcopper[d].session[w](), [doc, what]);
  const [board, schematic] = ["collab", "project"];
  const status = (p) => ev(p, () => document.getElementById("status")?.textContent ?? "");
  const shot = (name) => alice.screenshot({ path: join(out, `${name}.png`) });
  /** What Update Schematic from PCB would change now. */
  const toUpdate = async () => {
    await ev(alice, () => window.sharedcopper.project.updateSch.show());
    const r = await ev(alice, () => window.sharedcopper.project.updateSch.last.report.filter((l) => l.severity === "action" && /reference/i.test(l.text)).map((l) => l.text));
    await ev(alice, () => window.sharedcopper.project.updateSch.hide());
    return r;
  };

  const ask = (p, method, request) => ev(p, ([m, r]) => window.sharedcopper.client.request(m, r), [method, request]);
  /** What Update PCB from Schematic would change now (its footprints as they are). */
  const toBoard = async () => {
    const r = await ask(alice, "sharedcopper.project.v1.UpdatePcb", { options: { replaceFootprints: false, updateFields: false }, dryRun: true });
    return r.report.filter((l) => l.severity === "action").map((l) => l.text);
  };
  /** The connections still to route, on each page. */
  const unrouted = () => Promise.all([alice, bob].map(async (p) => (await ask(p, "sharedcopper.board.v1.Ratsnest", {})).edges.length));

  const d = alice.locator("#reannotate");
  const ok = d.locator('button[type="submit"]');
  const changes = () => ev(alice, () => window.sharedcopper.collab.reannotate.last?.changes ?? null);
  /** Do @a fn in the dialog, and wait for the list that follows it. */
  const then = async (fn) => {
    await ev(alice, () => (window.sharedcopper.collab.reannotate.last = null));
    await fn();
    await alice.waitForFunction(() => window.sharedcopper.collab.reannotate.last, null, { timeout: 10000 });
    return changes();
  };
  const show = async () => {
    await ev(alice, () => window.sharedcopper.project.setMode("board"));
    return then(() => ev(alice, () => window.sharedcopper.collab.reannotate.open()));
  };
  const close = () => d.getByRole("button", { name: "Cancel" }).click();
  const start = await converged();

  if (wanted("N1")) {
    await ev(alice, () => window.sharedcopper.project.setMode("board"));
    await alice.locator("#doc-menu-btn").click();
    await alice.getByRole("menuitem", { name: "Reannotate by Position…" }).click();
    await d.waitFor({ state: "visible" });
    await alice.waitForFunction(() => window.sharedcopper.collab.reannotate.last, null, { timeout: 10000 });
    const first = await changes();
    const rows = await d.locator(".ra-list li").count();
    const label = await ok.textContent();
    await shot("dialog");
    const other = await then(() => d.getByRole("radio", { name: "Columns" }).click());
    await then(() => d.getByRole("radio", { name: "Rows" }).click());
    const follow = await d.getByRole("switch", { name: "Update the schematic too" }).getAttribute("aria-checked");
    await close();
    const now = await converged();
    step(
      "N1 the changes are listed as the choices are made; Cancel changes nothing",
      { some: first.length > 5, rows: rows === first.length, label: label === `Renumber ${first.length} parts`, other: JSON.stringify(other) !== JSON.stringify(first), follow: follow === "true", nothing: same(now, start) && now.boardSeq === start.boardSeq },
      { n: first.length, rows, label, follow },
    );
  }

  let after = null;
  if (wanted("N2") || wanted("N3") || wanted("N4")) {
    const [toDo, open] = [await toBoard(), await unrouted()];
    const want = await show();
    await ok.click();
    await d.waitFor({ state: "hidden" });
    after = await converged();
    const said = await status(alice);
    const left = await toUpdate();
    const [nets, routed] = [await toBoard(), await unrouted()];
    step(
      "N2 Renumber: one group on each document, everyone converged, nothing left to update, and every net as connected as before",
      { converged: !!after, board: after?.boardSeq === start.boardSeq + 1, schematic: after?.schSeq === start.schSeq + 1, said: said === `Renumbered ${want.length} parts on the board and schematic.`, left: left.length === 0, nets: nets.length <= toDo.length, routed: JSON.stringify(routed) === JSON.stringify(open) },
      { nets: [toDo.length, nets.length, ...nets.slice(0, 3)], routed: [open, routed], said, left, seqs: [start.boardSeq, after?.boardSeq, start.schSeq, after?.schSeq], notices: await notices(alice) },
    );
    const undone = await history(alice, board, "undo");
    const a = await converged();
    const redone = await history(alice, schematic, "redo");
    const b = await converged();
    const again = await history(alice, schematic, "undo");
    const c = await converged();
    step("N3 undo and redo from either side take both along", { undone, back: same(a, start), redone, again: same(b, after), undoneThere: again, backThere: same(c, start), routed: JSON.stringify(await unrouted()) === JSON.stringify(open) }, { notices: await notices(alice) });
  }

  if (wanted("N4")) {
    await history(alice, board, "redo");
    const [kiid] = (await ev(alice, () => window.sharedcopper.project.findSymbols(["R1"]))).map((s) => s.uuid);
    await ev(alice, (k) => window.sharedcopper.project.setField(k, { name: "Note", text: "x" }), kiid);
    const before = await converged();
    await notices(alice);
    const undone = await history(alice, board, "undo");
    const said = await notices(alice);
    const now = await converged();
    step("N4 an edit of the schematic afterward: undo on the board is refused, and says why", { refused: undone === false, said: said.some((t) => /also reverts new references on the schematic, which you edited afterward/.test(t)), nothing: same(now, before) }, { said });
    await history(alice, schematic, "undo");
    await history(alice, board, "undo");
    await converged();
  }

  if (wanted("N5")) {
    const s0 = await converged();
    await show();
    await d.getByRole("switch", { name: "Update the schematic too" }).click();
    const note = await d.locator(".ra-follow").textContent();
    await alice.waitForTimeout(300); // (the switch's transition, for the picture)
    await shot("board-only");
    await ok.click();
    await d.waitFor({ state: "hidden" });
    const now = await converged();
    const said = await status(alice);
    const left = await toUpdate();
    step("N5 the board alone: the schematic keeps its references, and it is said", { note: /Update Schematic from PCB/.test(note), board: now.boardSeq === s0.boardSeq + 1, schematic: now.sch === s0.sch, said: /Run Update Schematic from PCB/.test(said), left: left.length > 5 }, { note, said, left: left.slice(0, 3), before: brief(s0), now: brief(now) });
    await history(alice, board, "undo");
    await show();
    await d.getByRole("switch", { name: "Update the schematic too" }).click();
    await close();
  }

  if (wanted("N6")) {
    const [one, two] = await ev(alice, async () => [await window.sharedcopper.collab.footprintInfo("R1"), await window.sharedcopper.collab.footprintInfo("C1")].map((i) => i.kiid));
    await ev(alice, (k) => window.sharedcopper.collab.tool.select(k), [one, two]);
    await alice.waitForFunction(() => window.sharedcopper.collab.tool.selectedItems.length === 2, null, { timeout: 10000 });
    await show();
    const scope = await d.getByRole("radio", { name: "Selected" }).getAttribute("aria-checked");
    const parts = await ev(alice, () => window.sharedcopper.collab.reannotate.last.parts);
    const all = await then(() => d.getByRole("radio", { name: "All" }).click());
    const without = await then(() => d.locator('[data-control="skip"]').fill("R C"));
    const grid = d.locator('[data-control="grid"]');
    await grid.fill("x");
    await alice.waitForFunction(() => /Round positions to/.test(document.querySelector("#reannotate .dlg-error").textContent), null, { timeout: 5000 });
    const off = await ok.isDisabled();
    await then(() => grid.fill("1"));
    await then(() => d.locator('[data-control="frontPrefix"]').fill("F_"));
    const prefixed = await changes();
    await then(() => d.locator('[data-control="frontPrefix"]').fill(""));
    await then(() => d.locator('[data-control="skip"]').fill(""));
    await close();
    step(
      "N6 the selection, references left alone, a wrong entry, and a prefix",
      { scope: scope === "true", parts: parts === 2, all: all.length > 5, without: without.every((c) => !/^[RC]\d/.test(c.from)), off, prefixed: prefixed.length > 0 && prefixed.every((c) => !c.front || c.to.startsWith("F_")) },
      { scope, parts, all: all.length, without: without.slice(0, 5), off },
    );
    await ev(alice, () => window.sharedcopper.collab.tool.select([]));
  }

  if (wanted("N7")) {
    const s0 = await converged();
    await show();
    await notices(alice);
    // (a group the server never gets, and its answer)
    await ev(alice, () => window.sharedcopper.project.session.hold(true));
    await ok.click();
    await d.waitFor({ state: "hidden" });
    await ev(alice, async () => {
      const s = window.sharedcopper.project.session;
      const [group] = s.pending;
      s.held = [];
      await s.exclusive(() => s.rejectGroup(group.gid, "test"));
      s.hold(false);
    });
    await alice.waitForFunction(() => window.notices.length, null, { timeout: 20000 }).catch(() => {});
    const now = await converged();
    const said = await notices(alice);
    step("N7 the server refuses the schematic's half: the board's is taken back", { back: same(now, s0), said: said.some((t) => /rejected the new references on the schematic, so the board changes were reverted/.test(t)) }, { said, before: brief(s0), now: brief(now) });
  }
  step("no page error", { none: !logs.length }, { logs });
} catch (e) {
  step("ran to the end", { ended: false }, { error: String(e?.stack ?? e), logs, server: serverLog.join("").slice(-1500) });
} finally {
  await browser.close();
  server.kill();
}
await writeFile(join(out, "results.json"), JSON.stringify(result, null, 1));
const good = result.steps.filter((s) => s.ok).length;
console.error(`${good}/${result.steps.length} steps passed (${renderer})`);
process.exit(good === result.steps.length ? 0 : 1);
