// SPDX-License-Identifier: AGPL-3.0-or-later
//
// HTTP helpers shared by the server's routes (main.ts, accounts-http.ts): the cross-origin isolation headers
// every response carries (the pages run KiCad's threads on SharedArrayBuffer), JSON in and out, static files,
// and the caching classes (plans/accounts-phase2.md "Visibility and caching"). Every response says which class
// it is in, through cacheHeaders(): a response never picks its Cache-Control by hand.
//
// Classes (browser → Cloudflare edge → Caddy → this server):
//   immutable  content-addressed or build-hashed (/assets/*; a public repo's file by commit): cached a year by
//              browsers and the edge (a repo's, tagged as `public`'s are)
//   shared     the same bytes for everyone, not versioned by URL (the core, footprint and symbol libraries,
//              fonts, the app's other files): the edge keeps them and revalidates (ETag, a 304 each time)
//   shell      the app's HTML: revalidated on every load
//   public     a public repo's data, the same for every viewer: the edge keeps it 60 s, serves it stale while
//              revalidating, and drops it when the repo's visibility changes (Cache-Tag purge)
//   private    anything per-user, private, or about the session: never stored anywhere

import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";

export const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
};

export type CacheClass = "immutable" | "shared" | "shell" | "public" | "private";

/** What a cache may do with a response of class @a c; @a tags (classes `public` and `immutable`): Cache-Tag
 *  values (repo-<id>, org-<id>) a visibility change purges. */
export function cacheHeaders(c: CacheClass, tags: string[] = []): Record<string, string> {
  const tagged: Record<string, string> = tags.length ? { "Cache-Tag": tags.join(",") } : {};
  switch (c) {
    case "immutable":
      return { "Cache-Control": "public, max-age=31536000, immutable", ...tagged };
    case "shared":
      return { "Cache-Control": "public, no-cache" };
    case "shell":
      return { "Cache-Control": "no-cache" };
    case "public":
      if (!tags.length) throw new Error("a public response needs cache tags (its repo and org), so a visibility change can purge it");
      return { "Cache-Control": "public, max-age=0, s-maxage=60, stale-while-revalidate=300", ...tagged };
    case "private":
      return { "Cache-Control": "private, no-store" };
  }
}

/**
 * The caching headers of a repo's data (access.ts Access.isPublic says which repos): `private` unless the
 * repo can be read signed out; then `public`, or `immutable` for what its URL pins (a commit, a blob's hash),
 * tagged with the repo and its org so a visibility change at either level purges it from the edge. The same
 * bytes for every viewer: nothing per-user goes into such a response.
 */
export function repoCacheHeaders(r: { repoId: string; orgId: string; readableSignedOut: boolean; immutable?: boolean }): Record<string, string> {
  if (!r.readableSignedOut) return cacheHeaders("private");
  return cacheHeaders(r.immutable ? "immutable" : "public", [`repo-${r.repoId}`, `org-${r.orgId}`]);
}

/** Content types by file extension (static files, render files). */
export const types: Record<string, string> = {
  ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm", ".html": "text/html; charset=utf-8",
  ".json": "application/json", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json", ".ttf": "font/ttf", ".otf": "font/otf", ".kicad_pcb": "application/octet-stream",
  // The libraries' licence (fplib/ and symlib/LICENSE.md): shown in the browser as text, not downloaded
  ".md": "text/plain; charset=utf-8",
};

/** An error with an HTTP status (route() answers with it). */
export const bad = (status: number, message: string) => Object.assign(new Error(message), { status });

/**
 * Serve one of the app's HTML pages (class `shell`, or `private` for a private repo's), its og:image made absolute
 * with @a origin (PUBLIC_URL): link previews need an absolute image URL. Without an origin it stays relative. @a status:
 * 404 for a page that says there is nothing at its address.
 */
export function sendPage(req: IncomingMessage, res: ServerResponse, root: string, page: string, cache: "shell" | "private", origin: string | null, status: 200 | 404 = 200) {
  const file = normalize(join(root, page));
  if (!(file + sep).startsWith(normalize(root + sep)) || !existsSync(file) || !statSync(file).isFile()) return false;
  let html = readFileSync(file, "utf8");
  if (origin) html = html.replace(/(<meta property="og:image" content=")\//g, `$1${origin}/`);
  const body = Buffer.from(html);
  const etag = `"${createHash("sha256").update(body).digest("base64url").slice(0, 22)}"`;
  const headers: Record<string, string> = { ...isolation, "Content-Type": types[".html"], ...cacheHeaders(cache), ETag: etag };
  if (status === 200 && req.headers["if-none-match"] === etag) {
    res.writeHead(304, headers);
    res.end();
    return true;
  }
  headers["Content-Length"] = String(body.length);
  res.writeHead(status, headers);
  res.end(req.method === "HEAD" ? undefined : body);
  return true;
}

/** What a plugin runs in, a page for a sandboxed frame (app/public/plugin-box.html): with the policy that's in it as a
 *  header too, and for frames of this site only. (Firefox loads it into a frame without an origin only when any may.) */
export function sendPluginBox(req: IncomingMessage, res: ServerResponse, root: string) {
  const body = readFileSync(join(root, "plugin-box.html"));
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(body.toString())?.[1];
  if (!policy) throw new Error("plugin-box.html has no Content-Security-Policy");
  res.writeHead(200, {
    ...isolation,
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Content-Type": types[".html"],
    ...cacheHeaders("shell"),
    "Content-Security-Policy": `${policy}; frame-ancestors 'self'; sandbox allow-scripts`,
    "Content-Length": String(body.length),
  });
  res.end(req.method === "HEAD" ? undefined : body);
}

/** Serve a file under root, preferring a precompressed .br/.gz sibling the client accepts. */
export function sendFile(req: IncomingMessage, res: ServerResponse, root: string, rel: string, cache: "immutable" | "shared" | "shell" | "private") {
  const file = normalize(join(root, rel));
  if (!(file + sep).startsWith(normalize(root + sep)) || !existsSync(file) || !statSync(file).isFile()) return false;
  const accept = String(req.headers["accept-encoding"] ?? "");
  let body = file;
  let encoding: string | undefined;
  for (const [enc, ext] of [["br", ".br"], ["gzip", ".gz"]] as const) {
    if (new RegExp(`\\b${enc}\\b`).test(accept) && existsSync(file + ext)) {
      body = file + ext;
      encoding = enc;
      break;
    }
  }
  const st = statSync(body);
  const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}${encoding ? `-${encoding}` : ""}"`;
  const headers: Record<string, string> = {
    ...isolation,
    "Content-Type": types[extname(file)] ?? "application/octet-stream",
    ...cacheHeaders(cache),
    ETag: etag,
    Vary: "Accept-Encoding",
  };
  if (encoding) {
    headers["Content-Encoding"] = encoding;
    // (A browser hands a page the decoded bytes but only the encoded length: how far a download is needs both)
    headers["X-Decoded-Length"] = String(statSync(file).size);
  }
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, headers);
    res.end();
    return true;
  }
  headers["Content-Length"] = String(st.size);
  res.writeHead(200, headers);
  if (req.method === "HEAD") res.end();
  else createReadStream(body).pipe(res);
  return true;
}

/** A JSON response; class `private` unless @a headers says otherwise (cacheHeaders()). */
export function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { ...isolation, "Content-Type": "application/json", ...cacheHeaders("private"), ...headers });
  res.end(JSON.stringify(body));
}

/** A request body of at most @a maxBytes (more: 413, saying @a limit). */
export async function readBytes(req: IncomingMessage, maxBytes: number, limit = `${maxBytes} bytes`): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > maxBytes) throw bad(413, `request body larger than ${limit}`);
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

/** A small JSON request body (at most @a maxKB, default 64 KB). */
export async function readJson(req: IncomingMessage, maxKB = 64): Promise<Record<string, unknown>> {
  const body = await readBytes(req, maxKB * 1024, `${maxKB} KB`);
  try {
    const v = JSON.parse(body.toString("utf8") || "{}") as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not an object");
    return v as Record<string, unknown>;
  } catch (e) {
    throw bad(400, `bad JSON body: ${(e as Error).message ?? e}`);
  }
}
