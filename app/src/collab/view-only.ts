// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A page that may only watch its document (the repo's viewer, signed out on a public repo, or a role cut while
// connected): the statusbar's "View only" badge, the body's `view-only` class, and the page's editing controls
// off. It follows the session: access cut or given back while connected shows at once, without a reload.

import type { CollabSession } from "./session";

/** The page's sessions that may only watch now (the board's, the schematic's). */
const watching = new Set<CollabSession>();

/**
 * Show @a session's watch-only state, now and whenever it changes: @a apply turns the page's own editing
 * controls off (true) or on again (false). The badge shows while any of the page's sessions may only watch.
 */
export function followViewOnly(session: CollabSession, apply: (readOnly: boolean) => void) {
  let shown: boolean | null = null;
  const update = () => {
    const readOnly = session.readOnly;
    if (readOnly === shown) return;
    shown = readOnly;
    if (readOnly) watching.add(session);
    else watching.delete(session);
    document.body.classList.toggle("view-only", watching.size > 0);
    const badge = document.getElementById("view-only");
    if (badge) badge.hidden = watching.size === 0;
    apply(readOnly);
  };
  session.onChange(update);
  update();
}
