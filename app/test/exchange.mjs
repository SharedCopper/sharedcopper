// SPDX-License-Identifier: AGPL-3.0-or-later
// Change Footprints under collaboration (pcbnew's Edit > Change Footprints, KiCad's exchange code in
// the core: sharedcopper.edit.v1.ExchangeFootprints). Server + two headless Chromium clients, "Alice" and
// "Bob", in the Playwright image; after every step the boards of Alice, Bob and the server must be
// byte-identical (KiCad's formatter).
//   X1  the Node CLI (scripts/exchange/exchange-footprints.ts: the app's session and core Worker code
//       in Node) joins and changes a list of footprints in one op group; its own checks pass, Alice
//       and Bob converge on it, the journal has one group for it
//   X2  Alice changes a footprint from her page (one commit), Bob sees it; Alice undoes it with one
//       undo: everyone is back at X1's board, byte for byte (X2 and X3 use footprints at 0°, see below)
//   X3  Bob updates a changed footprint from its library (Update Footprint, the same core code):
//       nothing to change, so no op group
// Then downloads the board for KiCad 10.0 (download.kicad_pcb) for scripts/compare/v10-check.sh.
//
//   node exchange.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --fplib <dir>
//                     --board <pcb> --changes <changes.json> --cli <exchange-footprints.ts> --out <dir>
import { spawn } from "node:child_process";
import { mkdir, writeFile, copyFile, readFile } from "node:fs/promises";
import { join, basename } from "node:path";
import { createRequire } from "node:module";
import { passed } from "./step-passed.mjs";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const board = opt("board");
let changesPath = opt("changes");
const changes = JSON.parse(await readFile(changesPath, "utf8"));
const port = Number(opt("port", "8767"));
await mkdir(out, { recursive: true });

const docDir = join(out, "doc");
await mkdir(docDir, { recursive: true });
const stem = basename(board, ".kicad_pcb");
await copyFile(board, join(docDir, `${stem}.kicad_pcb`));
await copyFile(board.replace(/\.kicad_pcb$/, ".kicad_pro"), join(docDir, `${stem}.kicad_pro`)).catch(() => {});

function run(cmd, argv, opts = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, argv, { stdio: ["ignore", "pipe", "pipe"], ...opts });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("exit", (code) => resolve({ code, stdout, stderr }));
  });
}

const server = spawn(
  process.execPath,
  [opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port),
    "--fplib", opt("fplib"), "--journal", join(out, "journal"), "--doc", `demo=${join(docDir, `${stem}.kicad_pcb`)}`],
  { stdio: ["ignore", "pipe", "pipe"] },
);
const serverLog = [];
server.stdout.on("data", (d) => serverLog.push(String(d)));
server.stderr.on("data", (d) => serverLog.push(String(d)));
await new Promise((resolve, reject) => {
  const check = setInterval(() => {
    if (serverLog.join("").includes("listening on")) {
      clearInterval(check);
      resolve();
    }
  }, 50);
  server.on("exit", (code) => reject(new Error(`server exited ${code}: ${serverLog.join("")}`)));
  setTimeout(() => reject(new Error(`server did not start: ${serverLog.join("")}`)), 60000);
});
const base = `http://127.0.0.1:${port}`;

const result = { board: stem, steps: [] };
const browser = await chromium.launch({ headless: true });
result.browser = `chromium ${browser.version()}`;

async function openClient(name) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const logs = [];
  page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  await page.goto(`${base}/?doc=demo&name=${name}`);
  await page.waitForFunction(() => window.sharedcopper?.collab, null, { timeout: 120000 });
  return { name, page, logs };
}

const A = await openClient("Alice");
const B = await openClient("Bob");
const ev = (c, fn, arg) => c.page.evaluate(fn, arg);

/** Wait until Alice and Bob have the server's latest seq applied, then compare all three boards. */
async function converged(label) {
  const s0 = await ev(A, () => window.sharedcopper.collab.serverHash());
  for (const c of [A, B]) {
    await c.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq >= s, s0.seq, { timeout: 30000 });
    await ev(c, () => window.sharedcopper.collab.session.settled());
  }
  const a = await ev(A, () => window.sharedcopper.collab.boardHash());
  const b = await ev(B, () => window.sharedcopper.collab.boardHash());
  const s = await ev(A, () => window.sharedcopper.collab.serverHash());
  return { label, converged: a === b && b === s.hash, seq: s.seq, hash: s.hash.slice(0, 16), alice: a.slice(0, 16), bob: b.slice(0, 16) };
}
const step = (s) => {
  const ok = passed(s);
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${s.note ? ` (${s.note})` : ""}${ok ? "" : " " + JSON.stringify(s).slice(0, 800)}`);
};
const info = (c, ref) => ev(c, (r) => window.sharedcopper.collab.footprintInfo(r), ref);
const journal = async () =>
  (await readFile(join(out, "journal", "demo.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.seq);

try {
  const start = await converged("start");
  step({ name: "start", ...start });

  // The changes that apply to this board (an older copy may lack a part); the CLI takes all or nothing
  const all = changes.length;
  for (let i = changes.length - 1; i >= 0; i--) if (!(await info(A, changes[i].ref))) changes.splice(i, 1);
  await writeFile(changesPath = join(out, "changes.json"), JSON.stringify(changes, null, 1));
  if (changes.length < all) console.error(`note: ${all - changes.length} of ${all} changes name parts this board lacks`);

  // X1: the CLI, as another collaborator
  {
    const t = Date.now();
    const cli = await run(process.execPath, [
      opt("cli"), "--board", `${base}/?doc=demo`, "--core", opt("core"), "--changes", changesPath,
      "--name", "Claude (CLI test)", "--expect-seq", String(start.seq), "--out", join(out, "cli"),
    ]);
    await writeFile(join(out, "cli.log"), `${cli.stdout}\n--- stderr\n${cli.stderr}`);
    const summary = JSON.parse(cli.stdout.trim().split("\n").pop() || "{}");
    const c = await converged("X1");
    const groups = (await journal()).filter((e) => e.seq > start.seq);
    const refs = changes.map((x) => x.ref);
    const seen = [];
    for (const who of [A, B]) {
      for (const ch of changes) {
        const fp = await info(who, ch.ref);
        seen.push(fp?.libId === ch.libId);
      }
    }
    step({
      name: "X1 CLI changes footprints, one op group, both browsers converge",
      ok: cli.code === 0 && summary.ok && summary.seq === start.seq + 1 && groups.length === 1 &&
        groups[0].ops.length === refs.length && seen.every(Boolean),
      exit: cli.code, cli: summary, groups: groups.length, ops: groups[0]?.ops.length, ms: Date.now() - t, ...c,
      note: `${refs.length} footprints, seq ${start.seq} -> ${summary.seq}, ${Date.now() - t} ms`,
    });
    result.afterCli = c.hash;
  }

  // X2 and X3 compare whole boards byte for byte, so they prefer footprints at 0°: a rotated footprint
  // that goes through an op for the first time writes its rectangles' corners in another order (same
  // geometry; the protobuf serializer, ISSUES.md). On a board whose footprints have all been edited
  // through ops already (a live board), any one will do.
  const unrotated = async (refs) => {
    let first = null;
    for (const ref of refs) {
      const fp = await info(A, ref);
      if (fp && Math.abs(fp.orientation) < 1e-9) return fp;
      first ??= fp;
    }
    return first;
  };

  // X2: Alice changes one footprint from her page, Bob sees it, Alice undoes it (one undo step)
  {
    const changed = new Set(changes.map((c) => c.ref));
    const fps = await ev(A, () => window.sharedcopper.collab.list("FOOTPRINT"));
    const pick = await unrotated(fps.map((f) => f.ref).filter((r) => /^[RC]\d+$/.test(r) && !changed.has(r)));
    if (!pick) throw new Error("X2: no unchanged resistor or capacitor on this board");
    const lib = pick.ref.startsWith("R") ? "Resistor_SMD" : "Capacitor_SMD";
    const target = { ref: pick.ref, libId: `${lib}:${pick.ref[0]}_0201_0603Metric` };
    const beforeInfo = pick;
    // One op for the footprint; the group may also carry the automatic refill of the zones the change left
    // stale (modifies of zones, and of the vias and pads whose flashing the fill changed)
    const r = await ev(A, async ([req, libs, ref]) => {
      const collab = window.sharedcopper.collab;
      const kiid = (await collab.list("FOOTPRINT")).find((f) => f.ref === ref)?.kiid;
      const x = await collab.exchangeFootprints(req, libs);
      const own = x.ops.filter((o) => o.kiid === kiid);
      return {
        ok: x.ok, error: x.error, ops: x.ops.length, own: own.length, ownKind: own[0]?.kind,
        refillModifies: x.ops.filter((o) => o.kiid !== kiid).every((o) => o.kind === "modify"),
        results: x.results?.map((y) => y.message),
      };
    }, [{ exchanges: [target] }, [lib], target.ref]);
    const c = await converged("X2 change");
    const bob = await info(B, target.ref);
    step({
      name: `X2 Alice changes ${target.ref} (one op, and the zone refill), Bob sees it`,
      ok: r.ok && r.own === 1 && r.ownKind === "modify" && r.refillModifies && bob?.libId === target.libId && bob.x === beforeInfo.x && bob.y === beforeInfo.y,
      r, ...c,
    });
    const undone = await ev(A, () => window.sharedcopper.collab.session.undo());
    const u = await converged("X2 undo");
    const bobAfter = await info(B, target.ref);
    step({
      name: "X2 Alice undoes the change in one step: back at X1's board",
      ok: undone === true && u.hash === result.afterCli && bobAfter?.libId === beforeInfo.libId,
      undone, ...u, afterCli: result.afterCli,
    });
  }

  // X3: Update Footprint on a changed footprint: already the library's, so the board stays the same
  {
    const pick = await unrotated(changes.map((c) => c.ref));
    if (!pick) throw new Error("X3: no changed footprint on this board");
    const r = await ev(B, ([k, lib]) => window.sharedcopper.collab.updateFootprint(k, lib).then((x) => ({
      ok: x.ok, error: x.error, ops: x.ops.length, results: x.results?.map((y) => [y.message, y.updated]),
    })), [pick.kiid, pick.libId.split(":")[0]]);
    const c = await converged("X3");
    step({
      name: `X3 Bob updates ${pick.ref} from its library: board unchanged`,
      ok: r.ok && r.results?.[0]?.[1] === false && c.hash === result.afterCli, r, ...c, afterCli: result.afterCli,
    });
  }

  // The board for KiCad 10.0, for v10-check.sh
  const res = await fetch(`${base}/api/boards/demo/download?format=kicad10`);
  if (res.ok) await writeFile(join(out, "download.kicad_pcb"), Buffer.from(await res.arrayBuffer()));
  step({ name: "download for KiCad 10.0", ok: res.ok, status: res.status });
} catch (e) {
  step({ name: "exception", ok: false, error: String(e?.stack ?? e) });
}

result.ok = result.steps.every((s) => s.ok);
await writeFile(join(out, "results.json"), JSON.stringify(result, null, 1));
for (const c of [A, B]) await writeFile(join(out, `console-${c.name}.txt`), c.logs.join("\n"));
await writeFile(join(out, "server.log"), serverLog.join(""));
await browser.close();
server.kill();
console.error(result.ok ? "exchange test: all steps passed" : "exchange test: FAILED");
process.exit(result.ok ? 0 : 1);
