// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The server's terms (plans/terms-of-service.md). TERMS_DIR holds its operator's Terms of Service (terms.md) and Privacy
// Policy (privacy.md): Markdown, each starting with front matter that gives its `title:` and `effective:` date
// (YYYY-MM-DD). A server without TERMS_DIR (a self-hosted one, by default) has no terms: no gate, and no AI training
// setting on its orgs. With it, every signed-in user accepts the current pair (both effective dates) before anything
// else, and again when either date changes; each acceptance is a row of terms_acceptances, kept as its record.
//
//   GET  /api/legal          anyone: the documents (Legal), whether the signed-in user accepted them, and whether they
//                            have a passkey to sign with; 404 without terms
//   POST /api/legal/challenge  a signed-in session with a passkey: {terms, privacy} -> {options} (WebAuthn request
//                            options: their passkeys, and a challenge that's the SHA-256 of a statement naming the
//                            user and both dates; good for 5 minutes)
//   POST /api/legal/accept   a signed-in session: {terms, privacy} (the effective dates the user read: a pair that's no
//                            longer current is a 409), passkey? (the authenticator's response to the challenge: the
//                            acceptance is signed); 204. Each row keeps the client's IP and User-Agent, and a signed
//                            one the statement and response, which the passkey's public key verifies.
//
// The gate (Terms.gate, before main.ts routes a request): a signed-in user (a session, or a token: git, scripts, agents)
// who hasn't accepted gets a 403 {error, code: "terms_required", url}, and a page load is sent to /terms?next=<path>,
// except for what reading and accepting the terms needs (OPEN).

import { generateAuthenticationOptions, verifyAuthenticationResponse, type AuthenticationResponseJSON, type AuthenticatorTransportFuture } from "@simplewebauthn/server";
import { and, eq } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Marked } from "marked";
import type { Legal, LegalDoc } from "../../app/src/account-types.ts";
import { anchor, plain } from "../../app/src/docs/anchors.ts";
import type { Viewer } from "./access.ts";
import type { AccountsDb } from "./accounts-db.ts";
import type { MetaDb } from "./db.ts";
import * as t from "./db/schema.ts";
import { bad, isolation, json, readJson } from "./http.ts";

export const TERMS_REQUIRED = "terms_required";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A legal document's Markdown (@a src, from @a file) as the app shows it. */
export function renderLegalDoc(src: string, file: string): LegalDoc {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(src.replace(/\r\n/g, "\n"));
  if (!m) throw new Error(`${file}: must start with front matter (---, title: ..., effective: YYYY-MM-DD, ---)`);
  const meta = new Map<string, string>();
  for (const line of m[1].split("\n")) {
    const kv = /^([a-z]+):\s*(.+?)\s*$/.exec(line);
    if (!kv) throw new Error(`${file}: front matter lines are "key: value" (found ${JSON.stringify(line)})`);
    meta.set(kv[1], kv[2]);
  }
  const title = meta.get("title");
  const effective = meta.get("effective");
  if (!title) throw new Error(`${file}: front matter needs a title`);
  if (!effective || !DATE.test(effective) || Number.isNaN(Date.parse(`${effective}T00:00:00Z`)))
    throw new Error(`${file}: front matter needs effective: YYYY-MM-DD (found ${JSON.stringify(effective ?? null)})`);
  const seen = new Map<string, number>();
  const md = new Marked({ gfm: true });
  md.use({
    renderer: {
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        return `<h${depth} id="${anchor(plain(inner), seen)}">${inner}</h${depth}>\n`;
      },
    },
  });
  const body = src.replace(/\r\n/g, "\n").slice(m[0].length);
  return { title, effective, html: md.parse(body, { async: false }) };
}

/** The documents in @a dir (TERMS_DIR): throws when one is missing or malformed, so a bad setting stops the server. */
export function loadLegal(dir: string): { terms: LegalDoc; privacy: LegalDoc } {
  const read = (name: string) => {
    const file = join(dir, name);
    if (!existsSync(file)) throw new Error(`TERMS_DIR: ${file} is missing (a terms directory holds terms.md and privacy.md)`);
    return renderLegalDoc(readFileSync(file, "utf8"), file);
  };
  return { terms: read("terms.md"), privacy: read("privacy.md") };
}

/** First path segments, and whole API paths, a user who hasn't accepted may still reach: the terms themselves, what
 *  signing in and out needs, and files that are the same for everyone. */
const OPEN_FIRST = new Set(["assets", "core", "fonts", "fplib", "symlib", "health", "terms", "privacy", "docs", "login", "logout", "setup", "join"]);
const OPEN_API = new Set(["auth", "me", "legal", "sign-in-methods"]);

/** Whether @a parts (a request's path) is open to a user who hasn't accepted the terms. */
export function openWithoutTerms(parts: string[]): boolean {
  if (parts.length === 0) return false;
  if (parts[0] === "api") return OPEN_API.has(parts[1] ?? "") && (parts[1] !== "me" || parts.length === 2);
  // (A file at the top: favicon.ico, the manifest. Slugs have no dots, so no page is one)
  if (parts.length === 1 && parts[0].includes(".")) return true;
  return OPEN_FIRST.has(parts[0]);
}

/** Whether @a req carries credentials: worth looking up who sent it. */
const signedIn = (req: IncomingMessage) => !!req.headers.authorization || /(^|;\s*)(__Secure-)?better-auth\.session_token=/.test(String(req.headers.cookie ?? ""));

/** A path on this site to come back to after accepting, or null. */
export function safeNext(next: string | null): string | null {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : null;
}

/** How long a passkey challenge is good for. */
const CHALLENGE_MS = 5 * 60_000;

/** A passkey's signature on an acceptance, as its row keeps it (schema.ts termsAcceptances). */
interface Signed {
  passkey: string;
  statement: string;
  assertion: string;
}

/** A stored passkey's transports (better-auth keeps them comma-separated). */
const transports = (s: string | null) => (s ? (s.split(",") as AuthenticatorTransportFuture[]) : undefined);

/** The client's address, as better-auth records a session's: X-Forwarded-For's first (the deploy's proxy sets it to
 *  the visitor's), else the socket's. */
function clientIp(req: IncomingMessage): string | null {
  const f = req.headers["x-forwarded-for"];
  const first = (Array.isArray(f) ? f[0] : f)?.split(",")[0]?.trim();
  return first || req.socket.remoteAddress || null;
}

export interface TermsDeps {
  db: MetaDb;
  accounts: AccountsDb;
  /** Who sent a request (main.ts viewerOf): throws a 401 for a token that isn't valid. */
  viewer(req: IncomingMessage): Promise<Viewer | null>;
  /** PUBLIC_URL: the URL a refusal names (else a path). */
  publicUrl: string | null;
}

/** The server's terms and who has accepted them. */
export class Terms {
  readonly terms: LegalDoc;
  readonly privacy: LegalDoc;
  private readonly d: TermsDeps;
  /** Users known to have accepted the current pair (a row, once seen, stays). */
  private readonly ok = new Set<string>();
  /** Each user's latest passkey challenge (POST /api/legal/challenge): the statement it hashes, and when it lapses. */
  private readonly challenges = new Map<string, { statement: string; challenge: string; expires: number }>();

  constructor(d: TermsDeps, docs: { terms: LegalDoc; privacy: LegalDoc }) {
    this.d = d;
    this.terms = docs.terms;
    this.privacy = docs.privacy;
  }

  /** The terms' section on AI credits (a heading "AI credits"), which the Assistant panel links to; null without one. */
  get creditTerms(): string | null {
    return this.terms.html.includes('id="ai-credits"') ? "/terms#ai-credits" : null;
  }

  /** Whether @a userId accepted the current pair. */
  async accepted(userId: string): Promise<boolean> {
    if (this.ok.has(userId)) return true;
    const row = await this.d.db.drizzle
      .select({ at: t.termsAcceptances.at })
      .from(t.termsAcceptances)
      .where(and(eq(t.termsAcceptances.userId, userId), eq(t.termsAcceptances.terms, this.terms.effective), eq(t.termsAcceptances.privacy, this.privacy.effective)))
      .get();
    if (row) this.ok.add(userId);
    return !!row;
  }

  /** Record that @a userId accepted the current pair, from @a from, signed with a passkey or not (again is a no-op). */
  async accept(userId: string, from: { ip: string | null; userAgent: string | null }, signed: Signed | null = null, at = Date.now()): Promise<void> {
    await this.d.db.drizzle
      .insert(t.termsAcceptances)
      .values({ userId, terms: this.terms.effective, privacy: this.privacy.effective, at, ...from, ...(signed ?? {}) })
      .onConflictDoNothing()
      .run();
    this.ok.add(userId);
  }

  /** The user's passkeys. */
  private async passkeys(userId: string) {
    return this.d.db.drizzle.select().from(t.passkey).where(eq(t.passkey.userId, userId)).all();
  }

  /** The relying party a passkey signs for: PUBLIC_URL's (auth.ts's passkey plugin uses the same). */
  private rp() {
    if (!this.d.publicUrl) throw bad(400, "this server has no PUBLIC_URL, so no passkeys");
    const u = new URL(this.d.publicUrl);
    return { id: u.hostname, origin: u.origin };
  }

  /** A challenge for @a userId's passkeys: the SHA-256 of a statement that they accept the current pair. */
  private async challenge(userId: string) {
    const keys = await this.passkeys(userId);
    if (!keys.length) throw bad(400, "no passkey to sign with; add one, or accept without a passkey");
    const rp = this.rp();
    const statement = JSON.stringify({ accept: { terms: this.terms.effective, privacy: this.privacy.effective }, user: userId, at: new Date().toISOString(), nonce: randomBytes(16).toString("base64url") });
    const options = await generateAuthenticationOptions({
      rpID: rp.id,
      challenge: createHash("sha256").update(statement).digest(),
      allowCredentials: keys.map((k) => ({ id: k.credentialID, transports: transports(k.transports) })),
      userVerification: "required",
      timeout: CHALLENGE_MS,
    });
    this.challenges.set(userId, { statement, challenge: options.challenge, expires: Date.now() + CHALLENGE_MS });
    return options;
  }

  /** @a userId's passkey's response to their challenge, checked: what the row keeps. A bad one is a 400. */
  private async verify(userId: string, response: AuthenticationResponseJSON): Promise<Signed> {
    const c = this.challenges.get(userId);
    if (!c || c.expires < Date.now()) throw bad(400, "the passkey request timed out; try again");
    const key = (await this.passkeys(userId)).find((k) => k.credentialID === response.id);
    if (!key) throw bad(400, "that passkey isn't registered to your account");
    const rp = this.rp();
    let v: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
    try {
      v = await verifyAuthenticationResponse({
        response,
        expectedChallenge: c.challenge,
        expectedOrigin: rp.origin,
        expectedRPID: rp.id,
        credential: { id: key.credentialID, publicKey: Buffer.from(key.publicKey, "base64"), counter: key.counter, transports: transports(key.transports) },
        requireUserVerification: true,
      });
    } catch (e) {
      throw bad(400, `couldn't verify the passkey's signature (${(e as Error).message})`);
    }
    if (!v.verified) throw bad(400, "couldn't verify the passkey's signature");
    this.challenges.delete(userId);
    await this.d.db.drizzle.update(t.passkey).set({ counter: v.authenticationInfo.newCounter }).where(eq(t.passkey.id, key.id)).run();
    return { passkey: key.credentialID, statement: c.statement, assertion: JSON.stringify(response) };
  }

  /** Where to accept (a page load is sent there; a refusal names it). */
  url(next?: string | null): string {
    const path = next ? `/terms?next=${encodeURIComponent(next)}` : "/terms";
    return this.d.publicUrl ? `${this.d.publicUrl}${path}` : path;
  }

  /**
   * Before main.ts routes @a req (@a parts: its path): when a signed-in user who hasn't accepted the terms sent it,
   * answer it (a 403 terms_required, or a page load sent to /terms) and say so. A token that isn't valid passes: the
   * route refuses it as it would anyway.
   */
  async gate(req: IncomingMessage, res: ServerResponse, parts: string[], url: URL): Promise<boolean> {
    if (openWithoutTerms(parts) || !signedIn(req)) return false;
    let viewer: Viewer | null;
    try {
      viewer = await this.d.viewer(req);
    } catch {
      return false;
    }
    if (!viewer || (await this.accepted(viewer.userId))) return false;
    const here = `${url.pathname}${url.search}`;
    const page = (req.method === "GET" || req.method === "HEAD") && parts[0] !== "api" && /\btext\/html\b/.test(String(req.headers.accept ?? ""));
    if (page) {
      res.writeHead(303, { ...isolation, Location: `/terms?next=${encodeURIComponent(here)}`, "Cache-Control": "private, no-store" });
      res.end();
      return true;
    }
    json(res, 403, { error: this.refusal(), code: TERMS_REQUIRED, url: this.url() });
    return true;
  }

  /** What a refused request is told (git shows it; the app goes to /terms). */
  refusal(): string {
    return `accept the Terms of Service and Privacy Policy first: ${this.url()}`;
  }

  /** GET /api/legal and POST /api/legal/accept; whether @a parts was one of them. */
  async route(req: IncomingMessage, res: ServerResponse, parts: string[]): Promise<boolean> {
    if (parts[0] !== "api" || parts[1] !== "legal" || parts.length > 3) return false;
    if (parts.length === 2) {
      if (req.method !== "GET" && req.method !== "HEAD") throw bad(405, "method not allowed");
      const v = await this.d.viewer(req);
      const body: Legal = {
        terms: this.terms,
        privacy: this.privacy,
        accepted: v ? await this.accepted(v.userId) : null,
        passkey: v ? (await this.passkeys(v.userId)).length > 0 : null,
      };
      json(res, 200, body);
      return true;
    }
    if (parts[2] !== "accept" && parts[2] !== "challenge") throw bad(404, "unknown endpoint");
    if (req.method !== "POST") throw bad(405, "method not allowed");
    const v = await this.d.viewer(req);
    if (!v) throw bad(401, "sign in first");
    if (v.via !== "session") throw bad(403, "accept the Terms of Service and Privacy Policy in a browser while signed in, not with an API token");
    const b = await readJson(req);
    const fields = parts[2] === "accept" ? ["terms", "privacy", "passkey"] : ["terms", "privacy"];
    for (const k of Object.keys(b)) if (!fields.includes(k)) throw bad(400, `unknown field ${JSON.stringify(k)} (${fields.join(", ")})`);
    // (What the user read: a page left open across a change of the documents accepts nothing)
    if (b.terms !== this.terms.effective || b.privacy !== this.privacy.effective)
      throw bad(409, "the Terms of Service or Privacy Policy changed since this page loaded; reload the page to read and accept them");
    if (parts[2] === "challenge") {
      json(res, 200, { options: await this.challenge(v.userId) });
      return true;
    }
    if (b.passkey !== undefined && (typeof b.passkey !== "object" || b.passkey === null || typeof (b.passkey as { id?: unknown }).id !== "string"))
      throw bad(400, "passkey must be the authenticator's response");
    const signed = b.passkey === undefined ? null : await this.verify(v.userId, b.passkey as AuthenticationResponseJSON);
    await this.accept(v.userId, { ip: clientIp(req), userAgent: req.headers["user-agent"] ?? null }, signed);
    res.writeHead(204, { ...isolation, "Cache-Control": "private, no-store" });
    res.end();
    return true;
  }
}
