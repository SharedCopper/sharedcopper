// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One of many choices: a button that shows the choice and opens a menu of them (a segmented control holds up to five).

import { PopupMenu } from "./menu";

export class MenuPick {
  readonly el: HTMLButtonElement;

  /** @a value: an index into @a names. */
  constructor(
    menu: PopupMenu,
    private readonly label: string,
    private readonly names: string[],
    private value: number,
    onChange: (value: number) => void = () => {},
  ) {
    this.el = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn" });
    this.el.setAttribute("aria-haspopup", "menu");
    this.el.addEventListener("click", () => {
      const r = this.el.getBoundingClientRect();
      menu.open({
        at: { x: r.left, y: r.bottom },
        label,
        items: names.map((n, i) => ({ id: String(i), label: n })),
        returnFocus: this.el,
        onChoose: (id) => {
          this.set(Number(id));
          onChange(this.value);
        },
      });
    });
    this.set(value);
  }

  get() {
    return this.value;
  }

  set(value: number) {
    this.value = value;
    const text = this.names[value] ?? "\u2013";
    this.el.textContent = text;
    this.el.setAttribute("aria-label", `${this.label}: ${text}`);
  }
}
