// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Users' own Claude API keys. While a user has one saved, the assistant's model calls for them are made with it, by this
// server, straight to the provider: billed to their account there, and outside their credits and the server's pool. A
// key that stops working is an error they're told about; their questions never go back to credits by themselves.
//
// A key is checked with the provider before it's saved, kept encrypted (sealed.ts) with a key made from the server's
// accounts secret (auth.ts), and never sent back: the pages see its last four characters.

import { hkdfSync } from "node:crypto";
import { eq } from "drizzle-orm";
import type { AiKeyInfo } from "../../../app/src/collab/protocol.ts";
import type { AccountsDb } from "../accounts-db.ts";
import * as t from "../db/schema.ts";
import { seal, unseal } from "../sealed.ts";
import type { AiBackend } from "./backend.ts";

/** A key that can't be saved or used; the message is for its user. */
export class AiKeyError extends Error {
  readonly status = 400;
}

/** An API key as the Claude Console makes them. Not a Claude subscription's token (sk-ant-oat...) or an Admin API key. */
const API_KEY = /^sk-ant-api\d\d-[\w-]{20,300}$/;

export interface AiKeysOptions {
  accounts: AccountsDb;
  /** The server's accounts secret (auth.ts authSecret). */
  secret: string;
  /** The provider with @a apiKey. */
  backend(apiKey: string): AiBackend;
  /** Ask the provider whether @a apiKey works for the assistant's model, at no cost. Throws AiKeyError when it doesn't. */
  check(apiKey: string): Promise<void>;
  now?: () => number;
}

export class AiKeys {
  private readonly o: AiKeysOptions;
  private readonly key: Buffer;

  constructor(o: AiKeysOptions) {
    this.o = o;
    this.key = Buffer.from(hkdfSync("sha256", o.secret, "", "sharedcopper ai-user-keys v1", 32));
  }

  private row(userId: string) {
    return this.o.accounts.drizzle.select().from(t.aiUserKeys).where(eq(t.aiUserKeys.userId, userId)).get();
  }

  /** User @a userId's key, as the pages may show it, or null. */
  async info(userId: string): Promise<AiKeyInfo | null> {
    const r = await this.row(userId);
    return r ? { end: r.end, added: r.at } : null;
  }

  /** Check @a apiKey and save it as user @a userId's, in place of any they had. */
  async set(userId: string, apiKey: string): Promise<AiKeyInfo> {
    const k = apiKey.trim();
    if (!API_KEY.test(k)) throw new AiKeyError("That doesn't look like a Claude API key. They start with sk-ant-api and come from the Claude Console.");
    await this.o.check(k);
    const row = { sealed: seal(this.key, userId, k), end: k.slice(-4), at: (this.o.now ?? Date.now)() };
    await this.o.accounts.drizzle
      .insert(t.aiUserKeys)
      .values({ userId, ...row })
      .onConflictDoUpdate({ target: t.aiUserKeys.userId, set: row })
      .run();
    return { end: row.end, added: row.at };
  }

  /** Forget user @a userId's key. */
  async remove(userId: string): Promise<void> {
    await this.o.accounts.drizzle.delete(t.aiUserKeys).where(eq(t.aiUserKeys.userId, userId)).run();
  }

  /** The provider with user @a userId's key, or null when they have none. Throws AiKeyError when it can't be read. */
  async backend(userId: string): Promise<AiBackend | null> {
    const r = await this.row(userId);
    if (!r) return null;
    let apiKey: string;
    try {
      apiKey = unseal(this.key, userId, r.sealed);
    } catch {
      // (BETTER_AUTH_SECRET changed since it was saved)
      throw new AiKeyError("This server can't read your saved API key anymore. Replace it, or remove it to use your monthly credits.");
    }
    return this.o.backend(apiKey);
  }
}
