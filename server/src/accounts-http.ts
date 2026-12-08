// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The server's own account routes, beside better-auth's /api/auth/* (auth.ts):
//
//   GET /join/<code>      an invite's link: keeps the code in an HttpOnly cookie that only a sign-up reads
//                         (auth.ts INVITE_COOKIE), then goes to /. 404 for a code that's used up, expired or unknown
//   /api/invites          server admins only: GET (the invites, without codes), POST {uses?, days?, note?}
//                         -> 201 {invite, code, url}, DELETE /api/invites/<id>
//
// Every response here is class `private` (http.ts): about the session or a secret.

import type { IncomingMessage, ServerResponse } from "node:http";
import type { AccountsDb } from "./accounts-db.ts";
import { INVITE_COOKIE, type Auth } from "./auth.ts";
import { cacheHeaders, isolation, json, readJson } from "./http.ts";

export interface AccountsHttp {
  auth: Auth;
  accounts: AccountsDb;
  /** PUBLIC_URL: invite links, and whether the cookie is Secure. */
  publicUrl: string | null;
}

/** Answer @a req if it is one of these routes (@a parts: its path's segments); whether it was. */
export async function accountsRoute(d: AccountsHttp, req: IncomingMessage, res: ServerResponse, parts: string[]): Promise<boolean> {
  if (parts[0] === "join" && parts.length === 2) {
    await join(d, req, res, parts[1]);
    return true;
  }
  if (parts[0] === "api" && parts[1] === "invites" && parts.length <= 3) {
    await invites(d, req, res, parts);
    return true;
  }
  return false;
}

async function join(d: AccountsHttp, req: IncomingMessage, res: ServerResponse, code: string) {
  if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "method not allowed" });
  const invite = await d.accounts.validInvite(code);
  if (!invite) return json(res, 404, { error: "this invite isn't valid: it was used up, it expired, or it never existed" });
  const maxAge = Math.max(1, Math.min(7 * 86_400, Math.floor((invite.expiresAt - Date.now()) / 1000)));
  const secure = d.publicUrl?.startsWith("https:") ? "; Secure" : "";
  res.writeHead(302, {
    ...isolation,
    ...cacheHeaders("private"),
    "Set-Cookie": `${INVITE_COOKIE}=${encodeURIComponent(code)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`,
    Location: "/",
  });
  res.end();
}

async function invites(d: AccountsHttp, req: IncomingMessage, res: ServerResponse, parts: string[]) {
  const s = await d.auth.session(req);
  if (!s) return json(res, 401, { error: "sign in first" });
  if ((s.user as { role?: string | null }).role !== "admin") return json(res, 403, { error: "only a server admin can manage invites" });
  if (parts.length === 2 && req.method === "GET") return json(res, 200, await d.accounts.invites());
  if (parts.length === 2 && req.method === "POST") {
    const b = await readJson(req);
    const uses = b.uses === undefined ? 1 : Number(b.uses);
    const days = b.days === undefined ? 14 : Number(b.days);
    const note = typeof b.note === "string" ? b.note.slice(0, 200) : null;
    let made;
    try {
      made = await d.accounts.createInvite({ createdBy: s.user.id, uses, days, note });
    } catch (e) {
      return json(res, 400, { error: (e as Error).message });
    }
    return json(res, 201, { invite: made.invite, code: made.code, url: d.publicUrl ? `${d.publicUrl}/join/${made.code}` : null });
  }
  if (parts.length === 3 && req.method === "DELETE")
    return (await d.accounts.deleteInvite(parts[2])) ? json(res, 200, { deleted: parts[2] }) : json(res, 404, { error: "no such invite" });
  return json(res, 405, { error: "method not allowed" });
}
