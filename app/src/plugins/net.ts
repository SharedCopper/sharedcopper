// SPDX-License-Identifier: AGPL-3.0-or-later
//
// net.fetch: a plugin's request to a host that the person agreed to. The app makes it, without anything of the person's:
// no cookies, no referrer, and never to this server. A redirect isn't followed, since it could lead to another host.

import { Refusal, type Method, type Payload } from "./host";
import { LIMITS } from "./limits";
import { isPermission } from "./manifest";

interface NetRequest {
  url: URL;
  method: string;
  headers: [string, string][];
}

const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];

function readRequest(body: unknown): NetRequest {
  const { url, method = "GET", headers = {} } = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const at = typeof url === "string" ? URL.parse(url) : null;
  if (!at || at.protocol !== "https:" || at.port || at.username || at.password) throw new Refusal("bad-request", "The address must start with https:// and name only a host and a path");
  if (typeof method !== "string" || !METHODS.includes(method)) throw new Refusal("bad-request", `The method must be one of ${METHODS.join(", ")}`);
  if (typeof headers !== "object" || headers === null) throw new Refusal("bad-request", "The headers must be an object");
  return { url: at, method, headers: Object.entries(headers).map(([k, v]) => [k, String(v)]) };
}

export const netFetch: Method = {
  needs(body) {
    const { hostname } = readRequest(body).url;
    const p = `net:${hostname}`;
    if (hostname === location.hostname || !isPermission(p)) throw new Refusal("not-allowed", `Nothing can be sent to ${hostname}`);
    return p;
  },
  async run(body, data, signal): Promise<Payload> {
    const { url, method, headers } = readRequest(body);
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: data as BufferSource | undefined,
        credentials: "omit",
        referrerPolicy: "no-referrer",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.any([signal, AbortSignal.timeout(LIMITS.requestMs)]),
      });
    } catch (e) {
      throw new Refusal("failed", `${url.hostname} couldn't be reached: ${(e as Error).message}`);
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (const reader = res.body?.getReader(); reader; ) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > LIMITS.messageBytes) {
        void reader.cancel();
        throw new Refusal("failed", "The answer is too large");
      }
      chunks.push(value);
    }
    const all = new Uint8Array(size);
    let to = 0;
    for (const c of chunks) {
      all.set(c, to);
      to += c.length;
    }
    return { body: JSON.stringify({ status: res.status, headers: Object.fromEntries(res.headers) }), data: all };
  },
};
