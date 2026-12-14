// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Live sync, end to end: the add-in's LiveSync in a hidden SolidWorks (SwHarness live), against mock-server.ts's
// event stream (the contract of server/src/mcad/api.ts):
//
//   node mcad/solidworks/test/live-test.ts <work dir>
//
//  1. link and import; live sync connects, hears hello and pulls once (nothing to apply)
//  2. someone edits the board: the board event's changes are applied in place and answered, without a button
//  3. the board changes while SolidWorks is busy: held as "Board changed" until Apply, then applied
//  4. a person moves U1 and rebuilds: 2 s later it goes for review; the board's answer comes as an event and is taken
//  5. a save with nothing changed sends nothing
//  6. a new copper area and a move together: two proposals, the copper applied at once, the move for review
//  7. the stream drops: it reconnects and pulls once
//  8. the link is removed while the add-in isn't listening: reconnecting gets 410, heard as unlinked; live sync
//     stops and forgets the link code (the `unlinked` event itself: e2e-live.ts, against a real server)
// Exits 1 if any check fails.

import { execFile, spawn } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { start } from "./mock-server.ts";

const here = dirname(fileURLToPath(import.meta.url));
const harness = resolve(here, "../bin/harness/Debug/SwHarness.exe");
const work = resolve(process.argv[2] ?? join(here, "../bin/live-test"));
mkdirSync(work, { recursive: true });

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

function run(...args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((done) =>
    execFile(harness, args, { encoding: "utf8", timeout: 900_000 }, (err, stdout, stderr) => {
      done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: `${stdout ?? ""}${stderr ?? ""}` });
    }),
  );
}

const PORT = 47823;
const CODE = "test-link-code-live-0123456789";
const { server, url } = await start(PORT, CODE, { review: "manual", ping: 1000 });
const test = (path: string, body?: unknown) =>
  fetch(`http://127.0.0.1:${PORT}${path}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }).then((r) => r.json());
const log = async () => (await test("/__test/log")) as Record<string, unknown>[];

/** The live harness: its stdout lines ("[t ms] ..."), and waiting for one. */
const lines: { t: number; text: string }[] = [];
let seen = 0;
const waiters: (() => void)[] = [];
function waitFor(re: RegExp, ms = 120_000): Promise<{ t: number; text: string } | null> {
  return new Promise((done) => {
    const from = seen;
    const look = () => {
      for (let i = from; i < lines.length; i++)
        if (re.test(lines[i].text)) {
          seen = i + 1;
          return done(lines[i]), true;
        }
      return false;
    };
    if (look()) return;
    const timer = setTimeout(() => {
      waiters.splice(waiters.indexOf(poke), 1);
      done(null);
    }, ms);
    const poke = () => {
      if (look()) {
        clearTimeout(timer);
        waiters.splice(waiters.indexOf(poke), 1);
      }
    };
    waiters.push(poke);
  });
}
const since = (re: RegExp, from: number) => lines.slice(from).some((l) => re.test(l.text));
/** Until the harness has said nothing for @a ms (the events a step set off have been handled). */
async function quiet(ms = 1500) {
  for (let n = -1; n !== lines.length; ) {
    n = lines.length;
    await new Promise((r) => setTimeout(r, ms));
  }
  seen = lines.length;
}

let live: ReturnType<typeof spawn> | null = null;
const say = (cmd: string) => live!.stdin!.write(cmd + "\n");
try {
  const dir = join(work, `board-${Date.now()}`);
  const imp = await run("link-import", url, CODE, dir, "live");
  check("link and import", imp.code === 0 && /ok {3}import/.test(imp.out), imp.out.split("\n").filter((l) => /ok|FAIL|Exception/.test(l)).join(" | "));
  const asm = join(dir, "live.SLDASM");

  const trace = createWriteStream(join(work, "live-harness.log"));
  live = spawn(harness, ["live", asm], { stdio: ["pipe", "pipe", "pipe"] });
  let partial = "";
  live.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
    trace.write(chunk);
    partial += chunk;
    const parts = partial.split(/\r?\n/);
    partial = parts.pop()!;
    for (const p of parts) {
      const m = /^\[(\d+) ms\] (.*)$/.exec(p);
      lines.push({ t: m ? Number(m[1]) : NaN, text: m ? m[2] : p });
      if (/FAIL|Exception/.test(p)) console.log("     harness: " + p);
    }
    for (const w of [...waiters]) w();
  });
  live.stderr!.setEncoding("utf8").on("data", (chunk: string) => trace.write(chunk));

  // 1
  const idle = await waitFor(/^idle check: /);
  check("SolidWorks doing nothing counts as idle", idle?.text === "idle check: idle", idle?.text);
  const hello = await waitFor(/^live: event hello/);
  check("connected: hello", !!hello, hello?.text);
  const first = await waitFor(/^live: pulled: nothing to apply/);
  check("pulled once on hello: nothing to apply", !!first);

  // 2
  await test("/__test/ecad", {});
  const applied = await waitFor(/^live: Applied the board's changes: 2 accepted/);
  check("board event: U3 and t1 applied and answered", !!applied, applied?.text);
  const answer = (await log()).filter((e) => e.call === "answer").pop() as { accepted: [string, boolean][] } | undefined;
  const yes = new Map(answer?.accepted ?? []);
  check("server took the answer", yes.get("component:c3") === true && yes.get("copper:t1@F.Cu") === true, JSON.stringify(answer?.accepted));

  // 3
  say("busy on");
  await waitFor(/^done busy on/);
  await test("/__test/ecad", { step: "hole" });
  const held = await waitFor(/^live: board changed; held \(busy \(test\)\)/);
  check("busy: the board's change is held", !!held, held?.text);
  say("busy off");
  await waitFor(/^done busy off/);
  const before = lines.length;
  await new Promise((r) => setTimeout(r, 1500));
  say("status");
  const heldState = await waitFor(/^held /);
  check("held until Apply, not applied when idle", heldState?.text === "held True" && !since(/^live: Applied/, before), heldState?.text);
  say("apply");
  const applyH = await waitFor(/^live: Applied the board's changes: 1 accepted/);
  check("Apply: h1's move applied and answered", !!applyH, applyH?.text);

  // 4
  say("move U1 32.5 47.25 45");
  const moved = await waitFor(/^done move/);
  const sent = await waitFor(/^live: Sent 1 change\(s\) for review/);
  const settle = sent && moved ? sent.t - moved.t : NaN;
  check("a rebuild's change goes out after 2 s of quiet", settle >= 2000 && settle < 6000, `${settle} ms`);
  const p1 = (await log()).filter((e) => e.call === "proposals").pop() as { changes: string[]; owned: boolean } | undefined;
  check("server read it: one change, for review", p1?.changes.length === 1 && p1.owned === false, JSON.stringify(p1));
  await test("/__test/review", {});
  const ev1 = await waitFor(/^live: event answer/);
  const took1 = await waitFor(/^live: answers: proposal \d+: 1 accepted, 0 refused/);
  check("answer event: the board's answer taken", !!ev1 && !!took1, took1?.text);

  // 5
  say("save");
  const nothing = await waitFor(/^live: edited: nothing to send/);
  check("a save with nothing changed sends nothing", !!nothing);

  // 6
  const nProposals = (await log()).filter((e) => e.call === "proposals").length;
  say("copper 60 70 70 80");
  say("move U2 72 55.5 120");
  const split = await waitFor(/^live: Sent 1 change\(s\) for review\. Sent 1 change\(s\): applied on the board \(1 accepted\)/);
  check("copper and a move: two proposals, the copper applied at once", !!split, split?.text ?? lines.filter((l) => /Sent|failed/.test(l.text)).pop()?.text);
  const two = (await log()).filter((e) => e.call === "proposals").slice(nProposals) as { changes: string[]; owned: boolean }[];
  check("server read them: the move for review, the copper its own", two.length === 2 && !two[0].owned && two[1].owned, JSON.stringify(two));
  await test("/__test/review", {});
  // The copper's answer may be taken on its own first ("proposal n: not answered yet; ..."), or both at once
  const taken: string[] = [];
  for (let a = await waitFor(/^live: answers: /); a; a = /not answered yet/.test(a.text) ? await waitFor(/^live: answers: /) : null) taken.push(a.text);
  const accepted = taken.join(" ").match(/proposal \d+: 1 accepted, 0 refused/g) ?? [];
  check("both answers taken", new Set(accepted).size === 2 && !/not answered yet/.test(taken.at(-1) ?? "x"), taken.join(" | "));

  // 7
  await quiet();
  const pullsBefore = (await log()).filter((e) => e.call === "pull").length;
  await test("/__test/drop", {});
  const again = await waitFor(/^live: reconnecting: /);
  const hello2 = await waitFor(/^live: event hello/);
  await waitFor(/^live: pulled: /);
  const pulls = (await log()).filter((e) => e.call === "pull").length;
  const conns = (await test("/__test/events")) as { connects: number; open: number };
  check("dropped: reconnects and pulls once", !!again && !!hello2 && pulls === pullsBefore + 1 && conns.connects === 2 && conns.open === 1, `${again?.text}; pulls +${pulls - pullsBefore}; ${JSON.stringify(conns)}`);

  // 8
  await test("/__test/unlink", { quiet: true });
  const gone = await waitFor(/^live: event unlinked why=this link was removed on SharedCopper/);
  say("status");
  const state = await waitFor(/^state /);
  check("unlinked: live sync stops", !!gone && state?.text === "state unlinked", state?.text);
  say("quit");
  const stopped = await waitFor(/^stopped; link code /);
  check("unlinked: the link code is forgotten", stopped?.text === "stopped; link code forgotten", stopped?.text);
  const code = await new Promise<number | null>((r) => (live!.exitCode !== null ? r(live!.exitCode) : live!.on("exit", r)));
  check("harness exits cleanly", code === 0, String(code));
} finally {
  if (live && live.exitCode === null) live.kill();
  await run("link-forget", url);
  server.close();
}
process.exit(failed ? 1 : 0);
