// SPDX-License-Identifier: AGPL-3.0-or-later

import { attachTooltip } from "../tooltip";

/** More about a control, in a tooltip of the app's own. */
export class Tip {
  private el: HTMLElement | null = null;
  constructor(private readonly at: HTMLElement) {}
  /** For a screen reader's description of the control. */
  get id() {
    return this.el?.textContent ? this.el.id : undefined;
  }
  set(text = "") {
    if (this.el) {
      if (this.el.textContent !== text) this.el.textContent = text;
    } else if (text) {
      this.el = attachTooltip(this.at, text, document.body, "above");
      this.el.classList.add("is-long");
      this.at.removeAttribute("aria-describedby");
    }
  }
  gone() {
    this.el?.remove();
  }
}
