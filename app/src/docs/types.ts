// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A user guide page (docs/guide/<slug>.md) as guide-plugin.ts renders it at build time.

export interface ShortcutRow {
  /** Alternatives, each a key or a chord as the guide writes it ("Ctrl+Shift+L"). */
  keys: string[];
  action: string;
}

export interface ShortcutSection {
  /** "Everywhere", "Board editor" or "Schematic editor". */
  name: string;
  groups: { name?: string; rows: ShortcutRow[] }[];
}

export interface GuidePage {
  slug: string;
  title: string;
  /** The page's body (without its title), rendered. */
  html: string;
  /** shortcuts.md only: its tables. */
  shortcuts?: ShortcutSection[];
}
