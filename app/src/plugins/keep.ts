// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What plugins keep for a person in this browser: JSON texts by person, plugin, and key. A plugin reads its own only.

import { LIMITS } from "./limits";
import { done, get, within, write, type KeptRow } from "./store";

const size = (key: string, text: string) => (key.length + text.length) * 2;

/** What @a plugin (its key: list.ts) keeps for @a user. */
export class Kept {
  constructor(
    private readonly user: string,
    private readonly plugin: string,
  ) {}

  /** The JSON text under @a key; null: nothing. */
  async get(key: string): Promise<string | null> {
    return (await get("kept", [this.user, this.plugin, key]))?.text ?? null;
  }

  /** Keep @a text under @a key (null: nothing). Throws when it's more than a plugin may keep. */
  async set(key: string, text: string | null) {
    await write(["kept"], async (at) => {
      const store = at("kept");
      const id: KeptRow["id"] = [this.user, this.plugin, key];
      if (text === null) return void store.delete(id);
      const others = (await done<KeptRow[]>(store.getAll(within(this.user, this.plugin)))).filter((r) => r.id[2] !== key);
      if (others.reduce((n, r) => n + size(r.id[2], r.text), size(key, text)) > LIMITS.keptBytes) throw new Error(`A plugin can store up to ${LIMITS.keptBytes / 1024 / 1024} MB.`);
      store.put({ id, text } satisfies KeptRow);
    });
  }
}
