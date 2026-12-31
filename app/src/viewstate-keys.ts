// SPDX-License-Identifier: AGPL-3.0-or-later
//
// View-state keys that name no document (viewstate.ts; the server's /api/viewstate/<key>).

/** The viewer's own settings for every list: their thumbnails' kind (thumbnail-kinds.ts). */
export const LISTS_VIEW_KEY = "lists";

/** The viewer's own editor preferences (theme.ts: PCB and schematic light/dark modes). */
export const PREFS_VIEW_KEY = "prefs";

/** The viewer's own color themes (theme.ts): 5 KB each, so there's more room for them. */
export const THEMES_VIEW_KEY = "themes";

/** The viewer's own keys for the editors' commands (keys/saved.ts). */
export const KEYS_VIEW_KEY = "keys";

/** The viewer's own presets for libraries' fields tables (library/fields-source.ts). */
export const TABLES_VIEW_KEY = "tables";

/** Non-document view-state keys scoped to the viewer rather than any single board or project. */
export const USER_VIEW_KEYS = new Set([LISTS_VIEW_KEY, PREFS_VIEW_KEY, THEMES_VIEW_KEY, KEYS_VIEW_KEY, TABLES_VIEW_KEY]);

/** The most JSON that a key's state may have, in KB. */
export const viewStateKB = (key: string) => (key === THEMES_VIEW_KEY ? 256 : 64);
