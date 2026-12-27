// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Secrets kept in the database (mirrors' tokens, git-mirror.ts; users' own API keys, ai/keys.ts): AES-256-GCM with a
// 32-byte key, each bound to what it belongs to, so one row's secret can't be read as another's.

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** @a secret, encrypted with @a key and bound to @a owner ("v1:" and base64). */
export function seal(key: Buffer, owner: string, secret: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(owner, "utf8"));
  const data = Buffer.concat([c.update(secret, "utf8"), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), data]).toString("base64")}`;
}

/** What seal() encrypted. Throws when @a key or @a owner isn't the one it was sealed with. */
export function unseal(key: Buffer, owner: string, sealed: string): string {
  const raw = Buffer.from(sealed.replace(/^v1:/, ""), "base64");
  const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
  d.setAAD(Buffer.from(owner, "utf8"));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
}
