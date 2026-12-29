// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The pages' HTML names its icons, `<svg data-icon="undo"></svg>`; this draws them (src/icons.ts) at build time, so
// they are there with the page's first paint.

import type { Plugin } from "vite";
import { ICONS, iconSvg, type IconName } from "./src/icons";

export function iconPlugin(): Plugin {
  return {
    name: "icons",
    transformIndexHtml: (html) =>
      html.replace(/<svg data-icon="([^"]*)"><\/svg>/g, (_, name: string) => {
        if (!Object.hasOwn(ICONS, name)) throw new Error(`No icon "${name}" (src/icons.ts)`);
        return iconSvg(name as IconName);
      }),
  };
}
