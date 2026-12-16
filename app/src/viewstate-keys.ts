// SPDX-License-Identifier: AGPL-3.0-or-later
//
// View-state keys that name no document (viewstate.ts; the server's /api/viewstate/<key>).

/** The viewer's own settings for every list: their thumbnails' kind (thumbnail-kinds.ts). */
export const LISTS_VIEW_KEY = "lists";

/** The viewer's own editor preferences (theme.ts: PCB and schematic light/dark modes). */
export const PREFS_VIEW_KEY = "prefs";

/** Non-document view-state keys scoped to the viewer rather than any single board or project. */
export const USER_VIEW_KEYS = new Set([LISTS_VIEW_KEY, PREFS_VIEW_KEY]);
