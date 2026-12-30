// SPDX-License-Identifier: AGPL-3.0-or-later

import { shownKey } from "./shortcut-key";

let tipIds = 0;
/** A finger that stays this long on a button wants its name. */
const HOLD_MS = 450;

/**
 * A tooltip of our own (no native title tooltips): opens shortly after the pointer comes over the
 * button or on keyboard focus, closes on leave, blur or Escape. A finger that stays on the button sees it too, and
 * then doesn't press. @a side: where it goes, when what is below must stay in view.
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
  /** A finger has it open. */
  let held = false;
  /** The whole text (it can change), while a finger's tooltip leaves out the keys. */
  let whole: string | null = null;
  const show = () => {
    // (A finger hides what is below it, and has no keys to press)
    const above = held ? button.getBoundingClientRect().top > 80 : side === "above";
    if (held) {
      whole = tip.textContent;
      tip.textContent = whole!.replace(/ \([^()]*\)$/, "");
    }
    tip.hidden = false;
    const b = button.getBoundingClientRect();
    const h = host.getBoundingClientRect();
    const w = tip.offsetWidth;
    const left = Math.max(4, Math.min(h.width - w - 4, b.left - h.left + b.width / 2 - w / 2));
    tip.style.left = `${left}px`;
    tip.style.top = above ? `${b.top - h.top - tip.offsetHeight - 6}px` : `${b.bottom - h.top + 6}px`;
  };
  const hide = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    tip.hidden = true;
    if (whole !== null) tip.textContent = whole;
    whole = null;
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
  button.addEventListener("pointerdown", (e) => {
    hide();
    held = false;
    if (e.pointerType !== "touch") return;
    timer = setTimeout(() => ((held = true), show()), HOLD_MS);
  });
  for (const type of ["pointerup", "pointercancel"])
    button.addEventListener(type, () => {
      hide();
      // (The press that a lifted finger makes comes right after)
      if (held) setTimeout(() => (held = false), 400);
    });
  button.addEventListener(
    "click",
    (e) => {
      if (!held) return;
      held = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );
  // (A browser's own menu for a held finger)
  button.addEventListener("contextmenu", (e) => (held || timer) && e.preventDefault());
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
