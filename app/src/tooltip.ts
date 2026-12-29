// SPDX-License-Identifier: AGPL-3.0-or-later

import { shownKey } from "./shortcut-key";

let tipIds = 0;

/**
 * A tooltip of our own (no native title tooltips): opens shortly after the pointer comes over the
 * button or on keyboard focus, closes on leave, blur or Escape. On touch the button's action runs
 * and the hint line names the tool instead. @a side: where it goes, when what is below must stay in view.
 */
export function attachTooltip(button: HTMLElement, text: string, host: HTMLElement, side: "below" | "above" = "below") {
  const tip = document.createElement("div");
  tip.className = "tooltip";
  tip.id = `tip-${++tipIds}`;
  tip.setAttribute("role", "tooltip");
  tip.textContent = text;
  tip.hidden = true;
  host.append(tip);
  button.setAttribute("aria-describedby", tip.id);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const show = () => {
    tip.hidden = false;
    const b = button.getBoundingClientRect();
    const h = host.getBoundingClientRect();
    const w = tip.offsetWidth;
    const left = Math.max(4, Math.min(h.width - w - 4, b.left - h.left + b.width / 2 - w / 2));
    tip.style.left = `${left}px`;
    tip.style.top = side === "below" ? `${b.bottom - h.top + 6}px` : `${b.top - h.top - tip.offsetHeight - 6}px`;
  };
  const hide = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    tip.hidden = true;
  };
  button.addEventListener("pointerenter", (e) => {
    if (e.pointerType !== "mouse") return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(show, 150);
  });
  button.addEventListener("pointerleave", hide);
  button.addEventListener("focus", () => {
    if (button.matches(":focus-visible")) show();
  });
  button.addEventListener("blur", hide);
  button.addEventListener("pointerdown", hide);
  button.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !tip.hidden) {
      e.stopPropagation();
      hide();
    }
  });
  return tip;
}

/** Tooltips for what in @a bar has a data-tip (and data-key: its shortcut). */
export function tooltipsOf(bar: HTMLElement) {
  for (const el of bar.querySelectorAll<HTMLElement>("[data-tip]")) {
    const { tip, key } = el.dataset;
    attachTooltip(el, key ? `${tip} (${shownKey(key)})` : tip!, document.body);
  }
}
