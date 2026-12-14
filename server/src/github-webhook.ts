// SPDX-License-Identifier: AGPL-3.0-or-later
//
// GitHub's webhook for SharedCopper's GitHub App (plans/github-webhook.md): a push to a project's GitHub mirror
// syncs it in a moment (git-mirror.ts MirrorService.pushed) instead of at the next scheduled sync, and a mirror
// follows its repository when that's renamed or transferred, or says so when it's deleted.
//
//   POST /api/github/webhook   GitHub: X-Hub-Signature-256 (HMAC-SHA256 of the body with the App's webhook secret,
//                              GITHUB_WEBHOOK_SECRET_FILE); 401 without a good one. ping -> 200; push -> 200
//                              {syncing: [projects]}; repository renamed or transferred -> 200 {moved: [projects]},
//                              deleted -> 200 {deleted: [projects]}; any other event or action -> 202 (ignored)

import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json, readBytes } from "./http.ts";

/** GitHub's push payloads are at most 25 MB (with up to 2048 commits listed). */
const MAX_BYTES = 25 * 1024 * 1024;

/** Where the events go: the mirrors they belong to (MirrorService). Repositories are owner/name. */
export interface WebhookTarget {
  /** A push to @a fullName moved @a ref to @a after: the projects that will sync. */
  pushed(fullName: string, ref: string, after: string): string[];
  /** Repository @a from is now @a to (renamed or transferred): the projects whose mirror followed it. */
  moved(from: string, to: string): string[];
  /** Repository @a fullName was deleted: the projects whose mirror now says so. */
  deleted(fullName: string): string[];
}

type Login = { login?: unknown };
interface Payload {
  action?: unknown;
  ref?: unknown;
  after?: unknown;
  repository?: { full_name?: unknown; name?: unknown };
  changes?: { repository?: { name?: { from?: unknown } }; owner?: { from?: { user?: Login; organization?: Login } } };
}

/** The App's webhook secret, from its file (GITHUB_WEBHOOK_SECRET_FILE). Throws when it's too short to be one. */
export function readWebhookSecret(file: string): string {
  const secret = readFileSync(file, "utf8").trim();
  if (secret.length < 20) throw new Error(`GITHUB_WEBHOOK_SECRET_FILE holds ${secret.length} characters: make it a random secret of at least 20 (openssl rand -hex 32), the same as the App's webhook secret`);
  return secret;
}

/** Whether @a header ("sha256=<hex>") signs @a body with @a secret. */
export function signatureOk(secret: string, body: Buffer, header: string | undefined): boolean {
  if (!header?.startsWith("sha256=")) return false;
  const want = createHmac("sha256", secret).update(body).digest();
  const got = Buffer.from(header.slice("sha256=".length), "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function githubWebhook(req: IncomingMessage, res: ServerResponse, secret: string, target: WebhookTarget, log: (msg: string) => void = console.log) {
  if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
  const body = await readBytes(req, MAX_BYTES, "25 MB");
  if (!signatureOk(secret, body, req.headers["x-hub-signature-256"] as string | undefined))
    return json(res, 401, { error: "bad or missing X-Hub-Signature-256: the App's webhook secret must match GITHUB_WEBHOOK_SECRET_FILE" });
  const event = req.headers["x-github-event"];
  if (event === "ping") return json(res, 200, { ok: true });
  if (event !== "push" && event !== "repository") return json(res, 202, { ignored: event ?? null });
  let p: Payload;
  try {
    p = JSON.parse(body.toString("utf8")) as typeof p;
  } catch (e) {
    return json(res, 400, { error: `bad JSON body: ${(e as Error).message}` });
  }
  const fullName = p.repository?.full_name;
  if (event === "repository") return repository(res, p, target, log);
  if (typeof fullName !== "string" || typeof p.ref !== "string" || typeof p.after !== "string") return json(res, 400, { error: "a push needs repository.full_name, ref and after" });
  const syncing = target.pushed(fullName, p.ref, p.after);
  if (syncing.length) log(`github webhook: push to ${fullName} ${p.ref} (${p.after.slice(0, 12)}): syncing ${syncing.join(", ")}`);
  json(res, 200, { syncing });
}

/** A repository event: renamed, transferred or deleted reach the mirrors; other actions are ignored (202). */
function repository(res: ServerResponse, p: Payload, target: WebhookTarget, log: (msg: string) => void) {
  const fullName = p.repository?.full_name;
  const name = p.repository?.name;
  if (typeof fullName !== "string" || typeof name !== "string") return json(res, 400, { error: "a repository event needs repository.full_name and name" });
  if (p.action === "deleted") {
    const deleted = target.deleted(fullName);
    if (deleted.length) log(`github webhook: ${fullName} was deleted: ${deleted.join(", ")} can't sync`);
    return json(res, 200, { deleted });
  }
  let from: string;
  if (p.action === "renamed") {
    const old = p.changes?.repository?.name?.from;
    if (typeof old !== "string") return json(res, 400, { error: "a rename needs changes.repository.name.from" });
    from = `${fullName.slice(0, fullName.indexOf("/"))}/${old}`;
  } else if (p.action === "transferred") {
    const was = p.changes?.owner?.from;
    const old = was?.organization?.login ?? was?.user?.login;
    if (typeof old !== "string") return json(res, 400, { error: "a transfer needs changes.owner.from's organization or user login" });
    from = `${old}/${name}`;
  } else return json(res, 202, { ignored: `repository ${String(p.action)}` });
  const moved = target.moved(from, fullName);
  if (moved.length) log(`github webhook: ${from} is now ${fullName}: ${moved.join(", ")} followed it`);
  json(res, 200, { moved });
}
