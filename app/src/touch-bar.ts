// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a finger can't press: while fingers are in use, a bar at the bottom of a canvas has the keys that fit what is
// going on there as buttons, such as Rotate, Delete and Cancel. A button presses its key, so the editor's key handling
// is the one place that says what it does. A drawing tool's own card (.sch-draw-hint) has its buttons already.

import { iconSvg, type IconName } from "./icons";
import { fingers } from "./fingers";
import { h } from "./pages/ui";
import { selectMore } from "./touch";
import { attachTooltip } from "./tooltip";

export interface TouchButton {
  icon: IconName;
  label: string;
  /** Shown under the icon: for what an icon alone doesn't say. */
  short?: string;
  /** The key it presses ("Ctrl+d", "End"), or what it does. */
  does: string | (() => unknown);
  /** For a switch: whether it's on. */
  on?: boolean;
  danger?: boolean;
}

/** The buttons that turn what is selected or in hand. */
const TURNS = {
  rotate: { icon: "rotateCcw", label: "Rotate", does: "r" },
  flip: { icon: "flip", label: "Flip to Other Side", does: "f" },
  mirrorH: { icon: "mirrorH", label: "Mirror Horizontally", does: "x" },
  mirrorV: { icon: "mirrorV", label: "Mirror Vertically", does: "y" },
} satisfies Record<string, TouchButton>;

export type Turn = keyof typeof TURNS;

export const CANCEL: TouchButton = { icon: "close", label: "Cancel", does: "Escape" };

/** The bar while something follows the pointer until a tap. */
export const inHand = (turns: Turn[]): TouchButton[] => turns.map((t) => TURNS[t]);

/** The bar of a selection. @a menu opens its context menu. */
export function forSelection(turns: Turn[], menu: () => unknown): TouchButton[] {
  return [
    { icon: "plus", label: "Select More", does: () => (selectMore.on = !selectMore.on), on: selectMore.on },
    ...inHand(turns),
    { icon: "duplicate", label: "Duplicate", does: "Ctrl+d" },
    { icon: "trash", label: "Delete", does: "Delete", danger: true },
    { icon: "more", label: "More Actions", does: menu },
    { icon: "close", label: "Clear Selection", does: "Escape" },
  ];
}

function press(keys: string) {
  const parts = keys.split("+");
  // ("+" is a key itself)
  const key = parts.pop() || "+";
  const init = { key, ctrlKey: parts.includes("Ctrl"), shiftKey: parts.includes("Shift"), bubbles: true, cancelable: true };
  for (const type of ["keydown", "keyup"]) document.body.dispatchEvent(new KeyboardEvent(type, type === "keyup" ? { key, bubbles: true } : init));
}

export class TouchBar {
  private readonly el = document.createElement("div");
  private shown = "";
  private buttons: TouchButton[] = [];
  private readonly tips: HTMLElement[] = [];

  /** @a state: what the bar has now, null for nothing. Call refresh() after anything it's read from changes. */
  constructor(
    private readonly host: HTMLElement,
    private readonly state: () => TouchButton[] | null,
  ) {
    this.el.className = "touch-bar";
    this.el.setAttribute("role", "toolbar");
    this.el.setAttribute("aria-label", "Edit");
    this.el.hidden = true;
    host.append(this.el);
    window.addEventListener("pointerdown", () => this.refresh(), true);
  }

  refresh() {
    const buttons = (fingers.on && this.state()) || [];
    if (selectMore.on && !buttons.some((b) => b.on !== undefined)) selectMore.on = false;
    this.buttons = buttons;
    // (This is called for each move of the pointer)
    const now = buttons.map((b) => `${b.label}${b.on ?? ""}`).join();
    if (now === this.shown) return;
    this.shown = now;
    this.el.hidden = !buttons.length;
    for (const tip of this.tips.splice(0)) tip.remove();
    this.el.replaceChildren(...buttons.map((b, i) => this.button(b, i)));
  }

  private button(b: TouchButton, i: number) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "icon-btn";
    el.setAttribute("aria-label", b.label);
    el.classList.toggle("danger-hover", !!b.danger);
    if (b.on !== undefined) el.setAttribute("aria-pressed", String(b.on));
    el.innerHTML = iconSvg(b.icon);
    if (b.short) el.append(h("span", { className: "touch-label", "aria-hidden": "true", text: b.short }));
    this.tips.push(attachTooltip(el, b.label, this.host, "above"));
    el.addEventListener("click", () => {
      // (What it does may have changed under the same label)
      const { does } = this.buttons[i] ?? b;
      if (typeof does === "string") press(does);
      else void does();
      this.refresh();
    });
    return el;
  }
}
