// SPDX-License-Identifier: AGPL-3.0-or-later
// Chooses one of a design's variants, or the default: side by side while there are few, else from a menu.

import type { DesignVariants } from "../protocol";
import { keyed } from "../keys/controls";
import { Segmented } from "./controls";
import { PopupMenu } from "./menu";

/** KiCad's name for the default variant in its lists. */
export const DEFAULT_VARIANT = "<Default>";

const label = (name: string) => name || DEFAULT_VARIANT;

/** Said over the properties of parts while a variant is shown. */
export const variantNote = (name: string) => `Changes to fields, Do not Populate, and exclusions apply only to variant "${name}".`;

/** @a host: where a menu opens (a dialog's own element, in a dialog). */
export function variantPicker(
  what: string,
  variants: DesignVariants["variants"],
  current: string,
  onChange: (name: string) => void,
  { host = document.body, cmd }: { host?: HTMLElement; cmd?: Parameters<typeof keyed>[1] } = {},
): HTMLElement {
  const names = ["", ...variants.map((v) => v.name)];
  if (names.length <= 5) {
    const seg = new Segmented<string>(what, names.map((n) => [n, label(n)]), current, onChange);
    seg.el.classList.add("wrap");
    if (cmd) keyed(seg.el, cmd);
    return seg.el;
  }
  const b = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn" });
  const say = (name: string) => {
    b.textContent = label(name);
    b.setAttribute("aria-label", `${what}: ${label(name)}`);
  };
  say(current);
  b.setAttribute("aria-haspopup", "menu");
  if (cmd) keyed(b, cmd);
  b.addEventListener("click", () => {
    const r = b.getBoundingClientRect();
    new PopupMenu(host).open({
      at: { x: r.left, y: r.bottom },
      label: what,
      returnFocus: b,
      items: names.map((n, i) => ({ id: String(i), label: label(n) })),
      onChoose: (id) => {
        say(names[Number(id)]);
        onChange(names[Number(id)]);
      },
    });
  });
  return b;
}
