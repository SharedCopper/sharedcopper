// SPDX-License-Identifier: AGPL-3.0-or-later

import { h } from "../pages/ui";
import { chordParts, shownChord } from "./chord";

/** A chord ("Ctrl+Shift+L") as <kbd>s joined by +. */
export function chord(text: string): HTMLElement {
  const out = h("span", { className: "chord" });
  chordParts(shownChord(text, false)).forEach((k, i) => {
    if (i) out.append("+");
    out.append(h("kbd", { text: k }));
  });
  return out;
}
