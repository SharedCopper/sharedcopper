// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The plugins that come with the app (app/plugin-bundles.ts).

declare module "virtual:sharedcopper-plugins" {
  export const ours: {
    /** Its plugin.json. */
    manifest: string;
    /** Its package's files, and where they are. */
    files: Record<string, string>;
    script(): Promise<string>;
  }[];
  /** What runs a plugin that is written in Python: its script, and the wheels that are served for it (/core/python/). */
  export const python: { script(): Promise<string>; wheels: string[] };
}
