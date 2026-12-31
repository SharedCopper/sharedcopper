// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's full-window and 45° crosshairs: lines through the pointer, across the whole canvas, to line things up by eye.
// They follow a mouse or a pen; under a finger there is no pointer. The small crosshair is the pointer itself.

import type { ThemeController } from "../theme";

export type CrosshairStyle = "off" | "full" | "diagonal";

/** Not without a mouse, a trackpad, or a pen. */
export const crosshairOffered = () => matchMedia("(any-pointer: fine)").matches;

/** One canvas's crosshair (its ToolPointer has it). */
export class Crosshair {
  private el: HTMLDivElement | null = null;

  constructor(
    private readonly host: HTMLElement,
    private readonly themes: ThemeController,
    private readonly editor: "pcb" | "schematic",
  ) {
    host.addEventListener("pointermove", (e) => this.move(e));
    host.addEventListener("pointerdown", (e) => this.move(e));
    host.addEventListener("pointerleave", () => this.hide());
    themes.subscribe(() => this.dress());
  }

  /** What is over the canvas (a toolbar, a card) has none. */
  private move(e: PointerEvent) {
    const over = e.target === this.host || (e.target as Element).closest(".board-canvas, .area-layer");
    if (e.pointerType === "touch" || !over || this.themes.current.crosshair === "off") return this.hide();
    const at = this.host.getBoundingClientRect();
    if (!this.el) {
      this.el = document.createElement("div");
      this.el.className = "crosshair";
      this.el.setAttribute("aria-hidden", "true");
      this.el.append(document.createElement("i"), document.createElement("i"));
      this.dress();
    }
    if (this.el.parentElement !== this.host) this.host.append(this.el);
    this.el.hidden = false;
    this.el.style.translate = `${Math.floor(e.clientX - at.left)}px ${Math.floor(e.clientY - at.top)}px`;
  }

  private dress() {
    if (!this.el) return;
    const style = this.themes.current.crosshair;
    this.el.dataset.style = style;
    this.el.dataset.theme = this.themes.resolved[this.editor];
    if (style === "off") this.hide();
  }

  private hide() {
    if (this.el) this.el.hidden = true;
  }
}
