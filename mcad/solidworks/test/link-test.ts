// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The add-in's server link, end to end, against mock-server.ts (the server's MCAD peer API on 127.0.0.1, with the
// server's own IDX code), each step in a hidden SolidWorks through SwHarness:
//
//   node mcad/solidworks/test/link-test.ts <work dir>
//
//  1. a wrong link code and no link code are refused with the add-in's words for 403 and 401
//  2. link and import: the baseline over HTTP becomes the board assembly
//  3. someone edits the board (U3 added, track t1 moved); the add-in pulls, applies and answers yes to both
//  4. the add-in's edits (mcad-idx-test's model A to B where MCAD may) go as two proposals: the new copper area
//     SolidWorks made, which the board takes at once, and the other five, for review; the server reads six changes
//     and refuses none; its answers (all yes) come back and SolidWorks matches the agreed states
// Exits 1 if any check fails.

import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { start } from "./mock-server.ts";

const here = dirname(fileURLToPath(import.meta.url));
const harness = resolve(here, "../bin/harness/Debug/SwHarness.exe");
const work = resolve(process.argv[2] ?? join(here, "../bin/link-test"));
mkdirSync(work, { recursive: true });

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

/** One harness step. Asynchronous: the mock server answers from this process while the step runs. */
function run(...args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((done) =>
    execFile(harness, args, { encoding: "utf8", timeout: 900_000 }, (err, stdout, stderr) => {
      const out = `${stdout ?? ""}${stderr ?? ""}`;
      done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out });
    }),
  );
}

const CODE = "test-link-code-0123456789";
const { server, url } = await start(47821, CODE);
const log = async () => (await (await fetch("http://127.0.0.1:47821/__test/log")).json()) as Record<string, unknown>[];
try {
  const wrong = await run("link-ping", url, "not-the-code");
  check("wrong link code refused (403)", wrong.code !== 0 && /doesn't match/.test(wrong.out), wrong.out.trim().split("\n")[0]);
  const none = await run("link-ping", url, "");
  check("no link code refused (401)", none.code !== 0 && /wants the link code/.test(none.out), none.out.trim().split("\n")[0]);

  const dir = join(work, `board-${Date.now()}`);
  const imp = await run("link-import", url, CODE, dir, "linked");
  check("link and import", imp.code === 0 && /ok {3}import/.test(imp.out), imp.out.split("\n").filter((l) => /ok|FAIL|Exception/.test(l)).join(" | "));
  const asm = join(dir, "linked.SLDASM");

  await fetch("http://127.0.0.1:47821/__test/ecad", { method: "POST" });
  const pull = await run("link-pull", asm);
  check("pull the board's changes", pull.code === 0 && /2 accepted/.test(pull.out), pull.out.split("\n").filter((l) => /Applied|ok|FAIL|Exception/.test(l)).join(" | "));
  const answered = (await log()).filter((e) => e.call === "answer").pop() as { accepted: [string, boolean][] } | undefined;
  const yes = new Map(answered?.accepted ?? []);
  check("server took the answer: U3 and t1 yes", yes.get("component:c3") === true && yes.get("copper:t1@F.Cu") === true, JSON.stringify(answered));

  const edit = await run("edit", asm);
  check("SolidWorks edits", edit.code === 0, edit.out.split("\n").filter((l) => /dragged|Exception/.test(l)).join(" | "));
  const send = await run("link-send", asm, "Moved U1 and U2 to clear the bosses");
  check(
    "send the proposals: five for review, the new copper applied at once",
    send.code === 0 && /Sent 5 change\(s\) for review\. Sent 1 change\(s\): applied on the board \(1 accepted\)/.test(send.out) && !/can't take/.test(send.out),
    send.out.split("\n").filter((l) => /Sent|Exception/.test(l)).join(" | "),
  );
  const read = (await log()).filter((e) => e.call === "proposals").slice(-2) as { changes: string[]; refused: unknown[]; comment?: string; owned: boolean }[];
  check(
    "server read six changes, refused none",
    read.length === 2 && read[0].changes.length === 5 && !read[0].owned && read[1].changes.length === 1 && read[1].owned && read.every((r) => r.refused.length === 0),
    JSON.stringify(read),
  );
  check("server got the comment", read.every((r) => r.comment === "Moved U1 and U2 to clear the bosses"), read.map((r) => r.comment).join(" | "));
  const take = await run("link-answers", asm);
  check(
    "take the board's answers",
    take.code === 0 && /proposal \d+: 5 accepted, 0 refused; proposal \d+: 1 accepted, 0 refused/.test(take.out) && /ok {3}answers/.test(take.out),
    take.out.split("\n").filter((l) => /proposal|ok|FAIL|Exception/.test(l)).join(" | "),
  );
} finally {
  await run("link-forget", url);
  server.close();
}
process.exit(failed ? 1 : 0);
