// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The GitHub App's webhook (github-webhook.ts; plans/github-webhook.md):
//   - only a body signed with the App's webhook secret counts (X-Hub-Signature-256): unsigned, wrongly signed or
//     signed with another secret is a 401, and nothing syncs
//   - ping: 200; a push: 200 with the projects that will sync; any other event: 202
//   - repository renamed or transferred: 200 with the projects whose mirror followed it (the old owner/name worked
//     out from the payload's changes); deleted: 200 with the projects that now say so; another action: 202
//   - MirrorService.pushed: a push to a GitHub App mirror's branch (the repo in any case) syncs that project once in a
//     moment, however many pushes came; another branch or repo, or a token mirror: nothing; a push of the commit
//     SharedCopper's last sync left there (its own push coming back): nothing
//   - MirrorService.moved: a GitHub App mirror of the old name (any case) takes the new one, keeping its history;
//     deleted: its status says so; another repo or a token mirror: untouched
//   - a secret file too short to be a secret stops the server
//
//   node --test server/test/github-webhook-test.ts

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { MetaDb, MirrorRow } from "../src/db.ts";
import type { FileGitBridge } from "../src/git.ts";
import { MirrorService, type InstallationTokens, type MirrorSecrets, type MirrorStatus } from "../src/git-mirror.ts";
import { githubWebhook, readWebhookSecret, signatureOk, type WebhookTarget } from "../src/github-webhook.ts";

const SECRET = "a-webhook-secret-of-some-length-0123456789";
const sign = (body: string, secret = SECRET) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

// ---- The route, with a stand-in for the mirrors

const pushes: [string, string, string][] = [];
const moves: [string, string][] = [];
const deletions: string[] = [];
const target: WebhookTarget = {
  pushed(fullName, ref, after) {
    pushes.push([fullName, ref, after]);
    return fullName === "Owner/Board" ? ["p1"] : [];
  },
  moved(from, to) {
    moves.push([from, to]);
    return from === "Owner/Board" ? ["p1"] : [];
  },
  deleted(fullName) {
    deletions.push(fullName);
    return fullName === "Owner/Board" ? ["p1"] : [];
  },
};
let server: Server;
let base = "";
before(async () => {
  server = createServer((req, res) => void githubWebhook(req, res, SECRET, target, () => undefined));
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

const post = (event: string, body: string, signature: string | null) =>
  fetch(base, { method: "POST", headers: { "x-github-event": event, "content-type": "application/json", ...(signature ? { "x-hub-signature-256": signature } : {}) }, body });

test("only a body signed with the webhook secret counts", async () => {
  const body = JSON.stringify({ ref: "refs/heads/master", after: "a".repeat(40), repository: { full_name: "Owner/Board" } });
  assert.equal((await post("push", body, null)).status, 401);
  assert.equal((await post("push", body, sign(body, "another-secret-entirely-0123456789"))).status, 401);
  assert.equal((await post("push", body, sign(`${body} `))).status, 401);
  assert.equal((await post("push", body, "sha1=abc")).status, 401);
  assert.deepEqual(pushes, []);
  assert.equal(signatureOk(SECRET, Buffer.from(body), sign(body)), true);
  assert.equal(signatureOk(SECRET, Buffer.from(body), "sha256=zz"), false);
});

test("ping: 200; push: the projects that sync; another event: 202", async () => {
  assert.equal((await post("ping", "{}", sign("{}"))).status, 200);
  const body = JSON.stringify({ ref: "refs/heads/master", after: "b".repeat(40), repository: { full_name: "Owner/Board" } });
  const r = await post("push", body, sign(body));
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { syncing: ["p1"] });
  assert.deepEqual(pushes, [["Owner/Board", "refs/heads/master", "b".repeat(40)]]);
  assert.equal((await post("issues", "{}", sign("{}"))).status, 202);
  const bad = JSON.stringify({ ref: "refs/heads/master" });
  assert.equal((await post("push", bad, sign(bad))).status, 400);
  assert.equal((await fetch(base)).status, 405);
});

test("repository: renamed and transferred move the mirror; deleted says so; another action: 202", async () => {
  const send = async (payload: unknown) => {
    const body = JSON.stringify(payload);
    const r = await post("repository", body, sign(body));
    return { status: r.status, json: await r.json() };
  };
  assert.deepEqual(await send({ action: "renamed", changes: { repository: { name: { from: "Board" } } }, repository: { full_name: "Owner/Board-v2", name: "Board-v2" } }), {
    status: 200,
    json: { moved: ["p1"] },
  });
  assert.deepEqual(
    await send({ action: "transferred", changes: { owner: { from: { organization: { login: "Owner" } } } }, repository: { full_name: "NewOrg/Board", name: "Board" } }),
    { status: 200, json: { moved: ["p1"] } },
  );
  assert.deepEqual(await send({ action: "transferred", changes: { owner: { from: { user: { login: "someone" } } } }, repository: { full_name: "Owner/Thing", name: "Thing" } }), {
    status: 200,
    json: { moved: [] },
  });
  assert.deepEqual(moves, [
    ["Owner/Board", "Owner/Board-v2"],
    ["Owner/Board", "NewOrg/Board"],
    ["someone/Thing", "Owner/Thing"],
  ]);
  assert.deepEqual(await send({ action: "deleted", repository: { full_name: "Owner/Board", name: "Board" } }), { status: 200, json: { deleted: ["p1"] } });
  assert.deepEqual(deletions, ["Owner/Board"]);
  assert.equal((await send({ action: "archived", repository: { full_name: "Owner/Board", name: "Board" } })).status, 202);
  assert.equal((await send({ action: "renamed", repository: { full_name: "Owner/Board", name: "Board" } })).status, 400);
  assert.equal((await send({ action: "deleted", repository: {} })).status, 400);
  assert.equal(moves.length, 3);
});

test("a secret file too short to be a secret stops the server", () => {
  const dir = mkdtempSync(join(tmpdir(), "sc-webhook-"));
  writeFileSync(join(dir, "short"), "hunter2\n");
  writeFileSync(join(dir, "good"), `${SECRET}\n`);
  assert.throws(() => readWebhookSecret(join(dir, "short")), /at least 20/);
  assert.equal(readWebhookSecret(join(dir, "good")), SECRET);
});

// ---- MirrorService.pushed, with a stand-in database

test("MirrorService.pushed: the mirror's branch syncs once, soon; not another branch, repo or kind, nor its own push", async () => {
  const row = (repoId: string, over: Partial<MirrorRow>): MirrorRow =>
    ({ repoId, kind: "github-app", repo: "Owner/Board", url: null, username: null, secret: null, branch: "master", createdAt: 1, createdBy: null, lastAttempt: Date.now(), lastOk: null, status: null, ...over }) as MirrorRow;
  const rows: MirrorRow[] = [
    row("r1", {}),
    row("r2", { branch: "main" }),
    row("r3", { repo: "owner/other" }),
    row("r4", { kind: "token", repo: null, url: "https://gitlab.example/owner/board.git", secret: "x" }),
    row("r5", { repo: "owner/board", status: { at: 1, trigger: "daily", result: "pushed", message: "", ours: "c".repeat(40) } satisfies MirrorStatus }),
  ];
  const db = {
    mirrors: () => rows,
    mirror: (repo: string) => rows.find((r) => r.repoId === repo),
    repoProjects: (repo: string) => [`p-${repo}`],
  } as unknown as MetaDb;
  const app: InstallationTokens = { webUrl: "https://github.com", installationToken: async () => "t" };
  const svc = new MirrorService({ db, bridge: {} as FileGitBridge, has: () => true, app, secrets: {} as MirrorSecrets, everyMs: 86_400_000, soonMs: 20, log: () => undefined });
  const synced: [string, string][] = [];
  svc.sync = async (project, trigger) => {
    synced.push([project, trigger]);
    return { at: 0, trigger, result: "up-to-date", message: "" };
  };

  // r1 and r5 (the repo in another case) follow master; r5's last sync left c... there
  assert.deepEqual(svc.pushed("owner/BOARD", "refs/heads/master", "d".repeat(40)), ["p-r1", "p-r5"]);
  assert.deepEqual(svc.pushed("Owner/Board", "refs/heads/master", "e".repeat(40)), ["p-r1", "p-r5"]);
  assert.deepEqual(svc.pushed("Owner/Board", "refs/heads/main", "e".repeat(40)), ["p-r2"]);
  assert.deepEqual(svc.pushed("Owner/Board", "refs/tags/v1", "e".repeat(40)), []);
  await new Promise((ok) => setTimeout(ok, 60));
  assert.deepEqual(synced.sort(), [
    ["p-r1", "push"],
    ["p-r2", "push"],
    ["p-r5", "push"],
  ]);

  // Its own push coming back: nothing
  synced.length = 0;
  assert.deepEqual(svc.pushed("Owner/Board", "refs/heads/master", "c".repeat(40)), ["p-r1", "p-r5"]);
  await new Promise((ok) => setTimeout(ok, 60));
  assert.deepEqual(synced, [["p-r1", "push"]]);
  await svc.stop();
});

test("MirrorService.moved and deleted: the old name's GitHub App mirrors follow, or say it's gone", async () => {
  const rows: MirrorRow[] = [
    { repoId: "r1", kind: "github-app", repo: "Owner/Board", branch: "master", createdAt: 1, lastOk: 5 },
    { repoId: "r2", kind: "github-app", repo: "owner/other", branch: "master", createdAt: 1, lastOk: 5 },
    { repoId: "r3", kind: "token", repo: null, url: "https://gitlab.example/Owner/Board.git", secret: "x", branch: "master", createdAt: 1, lastOk: 5 },
  ].map((r) => ({ url: null, username: null, secret: null, createdBy: null, lastAttempt: Date.now(), status: null, ...r }) as MirrorRow);
  const db = {
    mirrors: () => rows,
    mirror: (repo: string) => rows.find((r) => r.repoId === repo),
    repoProjects: (repo: string) => [`p-${repo}`],
    setMirrorRepo: (repo: string, fullName: string) => void (rows.find((r) => r.repoId === repo)!.repo = fullName),
    setMirrorSync: (repo: string, fields: Partial<MirrorRow>) => void Object.assign(rows.find((r) => r.repoId === repo)!, fields),
  } as unknown as MetaDb;
  const app: InstallationTokens = { webUrl: "https://github.com", installationToken: async () => "t" };
  const svc = new MirrorService({ db, bridge: {} as FileGitBridge, has: () => true, app, secrets: {} as MirrorSecrets, everyMs: 86_400_000, log: () => undefined, fail: () => undefined });

  assert.deepEqual(svc.moved("owner/BOARD", "NewOrg/Board-v2"), ["p-r1"]);
  assert.deepEqual(rows.map((r) => r.repo), ["NewOrg/Board-v2", "owner/other", null]);
  assert.equal(rows[0].lastOk, 5);
  assert.deepEqual(svc.moved("Owner/Board", "NewOrg/Elsewhere"), []);
  assert.deepEqual(svc.moved("NewOrg/Board-v2", "not a repo"), []);

  assert.deepEqual(svc.deleted("neworg/board-v2"), ["p-r1"]);
  const status = rows[0].status as MirrorStatus;
  assert.equal(status.trigger, "github");
  assert.equal(status.result, "error");
  assert.match(status.message, /NewOrg\/Board-v2 was deleted on GitHub/);
  assert.equal(rows[1].status, null);
  assert.equal(rows[2].status, null);
  await svc.stop();
});
