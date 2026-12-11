// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A project's thumbnail in the lists (server/src/thumbnails.ts, plans/project-thumbnails.md): the viewer's own kind
// for every list (/settings, kept as view state under LISTS_VIEW_KEY), else the project's choice. A thumbnail the
// server hasn't drawn yet (503 with Retry-After) is asked for again; until then the tile stays empty.

import { currentAccount } from "./account";
import type { PersonalKind } from "./thumbnail-kinds";
import { viewStateStore, type ViewStateKey } from "./viewstate";
import { LISTS_VIEW_KEY } from "./viewstate-keys";

let personal: Promise<PersonalKind | null> | null = null;

async function listsKey(): Promise<ViewStateKey> {
  return { user: (await currentAccount())?.id ?? "", board: LISTS_VIEW_KEY };
}

/** The viewer's own thumbnail kind for every list, or null (each project's choice). */
export function personalKind(): Promise<PersonalKind | null> {
  personal ??= (async () => (await (await viewStateStore()).load(await listsKey()))?.thumbnail ?? null)().catch(() => null);
  return personal;
}

/** Set the viewer's own thumbnail kind (null: each project's choice). */
export async function setPersonalKind(kind: PersonalKind | null) {
  const store = await viewStateStore();
  const key = await listsKey();
  const state = (await store.load(key)) ?? {};
  if (kind) state.thumbnail = kind;
  else delete state.thumbnail;
  store.save(key, state);
  personal = Promise.resolve(kind);
  loaded.clear();
}

/** Each thumbnail's picture as loaded this page (lists redraw often: no flicker): its object URL and ETag, and when
 *  it was asked for. Once a minute old, the next draw shows it and asks again (a 304 while it's the same). */
const loaded = new Map<string, { at: number; src: Promise<{ url: string; etag: string | null } | null> }>();
const FRESH_MS = 60_000;

/** @a url's picture as an object URL, asked for again while the server is still drawing it; null: none. */
function load(url: string): Promise<string | null> {
  const had = loaded.get(url);
  if (had && Date.now() - had.at < FRESH_MS) return had.src.then((s) => s?.url ?? null);
  const src = (async () => {
    const before = await had?.src;
    for (let tries = 0; tries < 12; tries++) {
      const r = await fetch(url);
      if (r.ok) {
        const etag = r.headers.get("ETag");
        if (before && etag && etag === before.etag) return before;
        // (A new picture: the old URL goes once the tiles showing it have had time to draw it)
        if (before) setTimeout(() => URL.revokeObjectURL(before.url), FRESH_MS);
        return { url: URL.createObjectURL(await r.blob()), etag };
      }
      if (r.status !== 503) return null;
      const wait = Number(r.headers.get("Retry-After")) || 5;
      await new Promise((resolve) => setTimeout(resolve, wait * 1000));
    }
    return null;
  })().catch(() => null);
  loaded.set(url, { at: Date.now(), src });
  return (had ? had.src : src).then((s) => s?.url ?? null);
}

/** Ask the server for @a url's picture again at the next draw (the project's choice changed). */
export function forgetThumbnail(url: string) {
  loaded.delete(url);
}

/** A thumbnail tile for @a url (a project's GET .../thumbnail; null: an empty tile). Decorative: the list names the
 *  project next to it. */
export function thumbnailTile(url: string | null): HTMLElement {
  const tile = document.createElement("span");
  tile.className = "thumb";
  tile.setAttribute("aria-hidden", "true");
  if (!url) return tile;
  void (async () => {
    const kind = await personalKind();
    const src = await load(kind ? `${url}?kind=${encodeURIComponent(kind)}` : url);
    if (!src) return;
    const img = document.createElement("img");
    img.alt = "";
    img.src = src;
    img.decoding = "async";
    tile.append(img);
    tile.classList.add("loaded");
  })();
  return tile;
}
