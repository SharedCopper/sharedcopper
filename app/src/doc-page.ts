// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the pages of one file of a project share (the library editors', library/main.ts, and the drawing sheet editor's,
// sheet/main.ts): their toolbar's parts that follow the session, and what is shown when the page can't go on.

import { Follow, type FollowPlace } from "./collab/follow";
import { plural } from "./collab/history-panel";
import type { CollabSession } from "./collab/session";
import type { LoadingScreen } from "./loading";
import { tapText } from "./fingers";

export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export const status = (text: string) => ($("status").textContent = tapText(text));

/** The page can't go on: why, in place of the canvas's loading screen. */
export function failed(loading: LoadingScreen, text: string) {
  loading.close();
  $("placeholder").textContent = text;
  $("placeholder").hidden = false;
  status("");
  // (Nothing around it works any more)
  document.body.classList.add("lib-failed");
}

/** Everyone here, and following one of them. */
export function people(session: CollabSession, canvas: Omit<FollowPlace, "id" | "session" | "host">) {
  $("presence-pill").hidden = false;
  const follow = new Follow({
    me: session,
    avatars: $("peers-avatars"),
    stages: $("canvas"),
    shows: () => true,
    active: () => "doc",
    reveal: () => {},
    gone: (name) => status(`${name} left`),
  });
  follow.add({ id: "doc", session, host: $("canvas"), ...canvas });
  return follow;
}

/** The toolbar's word on the connection and on what isn't saved. */
export function showConnection(session: CollabSession) {
  $("conn-dot").classList.toggle("live", session.connected);
  $("conn-dot").classList.toggle("offline", !session.connected);
  const { pendingCount: n } = session;
  $("sync").textContent = session.ended ? "" : !session.connected ? `Reconnecting…${n ? ` ${plural(n, "change")} waiting` : ""}` : n ? "Saving…" : "Saved";
}

/** Join the document over this page's server; its canonical save. */
export async function join(session: CollabSession): Promise<string> {
  const welcome = await session.connect(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/collab`);
  if (!welcome.board) throw new Error("the server's first welcome has no document");
  return new TextDecoder().decode(Uint8Array.from(atob(welcome.board), (c) => c.charCodeAt(0)));
}
