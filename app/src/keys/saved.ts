// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The keys a person changed, kept with their account (viewstate.ts, KEYS_VIEW_KEY), or in this browser while they are
// signed out. This browser has a copy either way: the keys are right from the start, and open tabs follow each other.

import { currentAccount } from "../account";
import { viewStateStore, type ViewStateKey } from "../viewstate";
import { KEYS_VIEW_KEY } from "../viewstate-keys";
import { keys } from "./keys";

const CACHE_KEY = "sharedcopper.keys.v1";

const viewKey = async (): Promise<ViewStateKey> => ({ user: (await currentAccount())?.id ?? "", board: KEYS_VIEW_KEY });

function cached(): unknown {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null");
  } catch {
    return null;
  }
}

function cache() {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(keys.changes));
  } catch {
    // Storage blocked (a private window): this page has them
  }
}

/** The keys changed: keep them. */
export async function saveKeys() {
  cache();
  try {
    (await viewStateStore()).save(await viewKey(), { keys: keys.changes });
  } catch {
    // Offline: this browser has them
  }
}

/** This browser's copy now, and the account's as soon as it is here. */
export async function loadKeys() {
  const copy = cached();
  if (copy) keys.load(copy);
  window.addEventListener("storage", (e) => {
    if (e.key === CACHE_KEY) keys.load(cached());
  });
  const before = keys.changes;
  const saved = await (await viewStateStore()).load(await viewKey()).catch(() => null);
  // (Unless some were changed while it loaded)
  if (!saved?.keys || keys.changes !== before || JSON.stringify(saved.keys) === JSON.stringify(before)) return;
  keys.load(saved.keys);
  cache();
}
