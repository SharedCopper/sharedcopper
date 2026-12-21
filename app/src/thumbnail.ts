// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A project's thumbnail in the lists (server/src/thumbnails.ts, plans/project-thumbnails.md): the viewer's own kind
// for every list (/settings, kept as view state under LISTS_VIEW_KEY), else the project's choice. A thumbnail the
// server is still drawing (503 with Retry-After) is asked for again, the tile saying so meanwhile; one it couldn't
// draw (500) says there's none.

import { currentAccount } from "./account";
import { h } from "./pages/ui";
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

/** Each thumbnail's picture as loaded this page (lists redraw often: no flicker): its object URL and ETag, when it
 *  was asked for, and whether the server is drawing it (and who's waiting to hear so). Once a minute old, the next
 *  draw shows it and asks again (a 304 while it's the same). */
interface Loading {
  at: number;
  src: Promise<{ url: string; etag: string | null } | null>;
  drawing: boolean;
  onDrawing: Set<() => void>;
}
const loaded = new Map<string, Loading>();
const FRESH_MS = 60_000;
/** How long a thumbnail is waited for while the server draws it (it draws one at a time, a few seconds each). */
const DRAWING_MAX_MS = 10 * 60_000;

/** @a url's picture as an object URL, asked for again while the server is still drawing it (@a onDrawing called
 *  once it's known to be), until @a signal aborts; null: none. */
function load(url: string, onDrawing: () => void, signal?: AbortSignal): Promise<string | null> {
  const had = loaded.get(url);
  if (had && Date.now() - had.at < FRESH_MS) {
    if (had.drawing) onDrawing();
    else had.onDrawing.add(onDrawing);
    return had.src.then((s) => s?.url ?? null);
  }
  const entry: Loading = { at: Date.now(), src: null!, drawing: false, onDrawing: new Set(had ? [] : [onDrawing]) };
  entry.src = (async () => {
    const before = await had?.src;
    const until = Date.now() + DRAWING_MAX_MS;
    while (Date.now() < until && !signal?.aborted) {
      const r = await fetch(url);
      if (r.ok) {
        const etag = r.headers.get("ETag");
        if (before && etag && etag === before.etag) return before;
        // (A new picture: the old URL goes once the tiles showing it have had time to draw it)
        if (before) setTimeout(() => URL.revokeObjectURL(before.url), FRESH_MS);
        return { url: URL.createObjectURL(await r.blob()), etag };
      }
      if (r.status !== 503) return null;
      if (!entry.drawing) {
        entry.drawing = true;
        for (const f of entry.onDrawing) f();
        entry.onDrawing.clear();
      }
      const wait = Number(r.headers.get("Retry-After")) || 5;
      await new Promise((resolve) => setTimeout(resolve, wait * 1000));
    }
    return null;
  })().catch(() => null);
  loaded.set(url, entry);
  return (had ? had.src : entry.src).then((s) => s?.url ?? null);
}

/** Ask the server for @a url's picture again at the next draw (the project's choice changed). */
export function forgetThumbnail(url: string) {
  loaded.delete(url);
}

/** The picture at @a url (a project's GET .../thumbnail) as an object URL, in the viewer's own kind if they have one:
 *  see load(). */
export async function thumbnailPicture(url: string, onDrawing: () => void, signal?: AbortSignal): Promise<string | null> {
  const kind = await personalKind();
  return load(kind ? `${url}?kind=${encodeURIComponent(kind)}` : url, onDrawing, signal);
}

/** A thumbnail tile for @a url (a project's GET .../thumbnail; null: an empty tile): the picture; while the server
 *  draws it, a bar saying so; none: says so. Decorative: the list names the project next to it. The viewer's own kind
 *  wins, unless @a opts.projectChoice (the repository settings' preview of the project's choice). */
export function thumbnailTile(url: string | null, opts: { projectChoice?: boolean } = {}): HTMLElement {
  const tile = document.createElement("span");
  tile.className = "thumb";
  tile.setAttribute("aria-hidden", "true");
  if (!url) return tile;
  void (async () => {
    const src = await (opts.projectChoice ? load : thumbnailPicture)(url, () => {
      tile.classList.add("drawing");
      tile.replaceChildren(h("span", { className: "thumb-note" }, "Generating"), h("span", { className: "thumb-bar" }));
    });
    tile.classList.remove("drawing");
    tile.replaceChildren();
    if (!src) {
      tile.classList.add("none");
      tile.append(h("span", { className: "thumb-note" }, "No preview"));
      return;
    }
    const img = document.createElement("img");
    img.alt = "";
    img.src = src;
    img.decoding = "async";
    tile.append(img);
    tile.classList.add("loaded");
  })();
  return tile;
}
