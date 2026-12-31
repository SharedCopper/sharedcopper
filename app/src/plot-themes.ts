// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The color theme of a plot (Color theme in KiCad's Plot dialogs): KiCad's own two, SharedCopper's for the canvas that
// KiCad's default isn't made for, and the viewer's color themes.

import type { CanvasKind, ThemeController } from "./theme";

/** The choices for a @a kind of plot: what the export is asked for (core-harness/src/color_themes.h PlotThemeName(), and
 *  "own:<id>", which the server finds in the viewer's account), and the name. */
function plotThemes(kind: CanvasKind, themes: ThemeController): [value: string, label: string][] {
  return [
    ["", "KiCad Default"],
    ["_builtin_classic", "KiCad Classic"],
    kind === "pcb" ? ["light", "SharedCopper Light"] : ["dark", "SharedCopper Dark"],
    ...themes.ownThemes.filter((t) => t[kind]).map((t): [string, string] => [`own:${t.id}`, t.name]),
  ];
}

/** @a theme if it's still there, else KiCad's default. */
export const plotTheme = (kind: CanvasKind, themes: ThemeController, theme: string) => (plotThemes(kind, themes).some(([v]) => v === theme) ? theme : "");

export function plotThemeSelect(kind: CanvasKind, themes: ThemeController, theme: string, choose: (theme: string) => void) {
  const select = document.createElement("select");
  select.dataset.option = "theme";
  select.append(...plotThemes(kind, themes).map(([value, textContent]) => Object.assign(document.createElement("option"), { value, textContent })));
  select.value = plotTheme(kind, themes, theme);
  select.addEventListener("change", () => choose(select.value));
  return select;
}

/** Why a jobset, which desktop KiCad runs too, can't have @a theme; null: it can. */
export const notInJobset = (theme: string) => (theme && !theme.startsWith("_builtin") ? "A jobset can use only KiCad's color themes. Choose KiCad Default or KiCad Classic." : null);
