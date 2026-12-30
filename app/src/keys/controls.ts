// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The controls that do what a command does: each has the command's id (data-cmd), says its keys to assistive technology,
// and has them in its tooltip. When a key changes, they all follow.

import { attachTooltip } from "../tooltip";
import type { CommandId } from "./commands";
import { keys } from "./keys";

function sync(el: HTMLElement) {
  const id = el.dataset.cmd as CommandId;
  const said = keys.aria(id);
  if (said) el.setAttribute("aria-keyshortcuts", said);
  else el.removeAttribute("aria-keyshortcuts");
  const tip = document.getElementById(el.getAttribute("aria-describedby") ?? "");
  if (tip?.dataset.text) tip.textContent = keys.label(tip.dataset.text, id);
}

/** A click on @a el does what the command does. */
export function commandOn(el: HTMLElement, id: CommandId) {
  el.dataset.cmd = id;
  sync(el);
}

/** attachTooltip() for a control, with the key of the command it does, if it does one. */
export function commandTip(el: HTMLElement, text: string, id: CommandId | undefined, host: HTMLElement, side?: "below" | "above") {
  const tip = attachTooltip(el, text, host, side);
  if (id) {
    tip.dataset.text = text;
    commandOn(el, id);
  }
  return tip;
}

/** Tooltips for what in @a bar has a data-tip (and data-cmd: the command it does). */
export function tooltipsOf(bar: HTMLElement) {
  for (const el of bar.querySelectorAll<HTMLElement>("[data-tip]")) commandTip(el, el.dataset.tip!, el.dataset.cmd as CommandId | undefined, document.body);
}

keys.onChange(() => document.querySelectorAll<HTMLElement>("[data-cmd]").forEach(sync));
