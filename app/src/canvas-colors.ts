// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The name by which a core knows a canvas's theme (core-harness/src/color_themes.h), for the workers.

import type { CanvasColors, CanvasTheme } from "./protocol";

export function themeName(core: { addColorTheme(id: string, json: string): string }, theme: CanvasTheme | CanvasColors): string {
  if (typeof theme === "string") return theme;
  const wrong = core.addColorTheme(theme.id, theme.colors);
  if (wrong) throw new Error(wrong);
  return `own:${theme.id}`;
}
