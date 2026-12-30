// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The toolbar's dot for the connection on a board's or a project's page, and over the canvas, while there is none, how
// much waits for it. A project's page has two sessions: its board's and its schematic's.

import { plural } from "./history-panel";
import type { CollabSession } from "./session";

/** Without a connection for this long, the page says so (a server that restarts is back sooner), ms. */
const SAY_AFTER_MS = 1500;

const sessions: CollabSession[] = [];
/** When the connection went. */
let since: number | null = null;

export function showConnection(session: CollabSession) {
  sessions.push(session);
  session.onChange(update);
  update();
}

function update() {
  const live = sessions.filter((s) => !s.ended);
  const connected = live.length > 0 && live.every((s) => s.connected);
  const dot = document.getElementById("conn-dot")!;
  dot.classList.toggle("live", connected);
  dot.classList.toggle("offline", !connected);
  if (connected || !live.length) since = null;
  else if (since === null) {
    since = performance.now();
    setTimeout(update, SAY_AFTER_MS + 20);
  }
  const text = document.getElementById("conn-text")!;
  const n = live.reduce((sum, s) => sum + s.pendingCount, 0);
  const says = since === null || performance.now() - since < SAY_AFTER_MS ? "" : `Offline${n ? ` · ${plural(n, "edit")} waiting` : ""}`;
  if (text.textContent !== says) text.textContent = says;
}
