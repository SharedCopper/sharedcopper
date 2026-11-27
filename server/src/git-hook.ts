// SPDX-License-Identifier: AGPL-3.0-or-later
//
// SharedCopper's pre-receive hook (B3b; server/git-hooks/pre-receive runs it): git's receive-pack
// gives it the pushed ref updates on stdin while the pushed objects wait in quarantine. It hands them
// to the server that started this receive-pack (git.ts FileGitBridge, over the private socket named
// in SHAREDCOPPER_GIT_SOCKET, with the push's token), prints the server's answer for the git client
// ("remote: ..."), and exits 0 only if the server took the push (then receive-pack moves the branch).

import { request } from "node:http";

const env = process.env;
const say = (line: string) => process.stderr.write(`${line}\n`);

if (!env.SHAREDCOPPER_GIT_SOCKET || !env.SHAREDCOPPER_GIT_PUSH) {
  say("SharedCopper accepts pushes only through its server, not into this repository directly.");
  process.exit(1);
}

const chunks: Buffer[] = [];
for await (const c of process.stdin) chunks.push(c as Buffer);
const updates = Buffer.concat(chunks)
  .toString("utf8")
  .split("\n")
  .filter((l) => l.trim())
  .map((l) => {
    const [old, sha, ref] = l.trim().split(" ");
    return { old, new: sha, ref };
  });
const body = JSON.stringify({
  token: env.SHAREDCOPPER_GIT_PUSH,
  updates,
  objects: env.GIT_OBJECT_DIRECTORY ?? null,
  alternates: env.GIT_ALTERNATE_OBJECT_DIRECTORIES ?? null,
});

try {
  const answer = await new Promise<{ ok: boolean; lines: string[] }>((ok, fail) => {
    const req = request(
      { socketPath: env.SHAREDCOPPER_GIT_SOCKET, path: "/push", method: "POST", headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } },
      (res) => {
        const parts: Buffer[] = [];
        res.on("data", (d: Buffer) => parts.push(d));
        res.on("end", () => {
          try {
            ok(JSON.parse(Buffer.concat(parts).toString("utf8")) as { ok: boolean; lines: string[] });
          } catch (e) {
            fail(e);
          }
        });
        res.on("error", fail);
      },
    );
    req.on("error", fail);
    req.end(body);
  });
  for (const line of answer.lines) say(line);
  process.exit(answer.ok ? 0 : 1);
} catch (e) {
  say(`SharedCopper couldn't check this push: ${(e as Error).message}. Try again later.`);
  process.exit(1);
}
