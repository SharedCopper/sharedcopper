// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A library editor's tools as a toolbar over the canvas: a button each, one of them pressed (the tool in use).

import { h } from "../pages/ui";
import { attachTooltip } from "../schematic/drawing-bar";
import { shownKey } from "../shortcut-key";

export interface BarTool<T extends string> {
  tool: T;
  label: string;
  key?: string;
  /** What is in its 16 by 16 SVG. */
  icon: string;
}

export class ToolBar<T extends string> {
  private readonly buttons = new Map<T, HTMLButtonElement>();
  private readonly groups: { el: HTMLElement; tools: T[] }[] = [];

  /** @a groups of tools, a line between two. */
  constructor(
    bar: HTMLElement,
    groups: BarTool<T>[][],
    tipHost: HTMLElement,
    pick: (tool: T) => void,
  ) {
    for (const group of groups) {
      const el = h("div", { className: "lib-draw-group" });
      for (const t of group) {
        const b = h("button", { type: "button", className: "icon-btn draw-btn", "aria-label": t.label, "data-tool": t.tool, onclick: () => pick(t.tool) });
        if (t.key) b.setAttribute("aria-keyshortcuts", t.key.replace("Esc", "Escape").replace("Ctrl", "Control"));
        b.innerHTML = `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">${t.icon}</svg>`;
        attachTooltip(b, t.key ? `${t.label} (${shownKey(t.key)})` : t.label, tipHost);
        this.buttons.set(t.tool, b);
        el.append(b);
      }
      this.groups.push({ el, tools: group.map((t) => t.tool) });
      bar.append(el);
    }
    // One tab stop; the arrows go along the toolbar
    bar.addEventListener("keydown", (e) => {
      const list = [...this.buttons.values()].filter((b) => !b.hidden);
      const i = list.indexOf(document.activeElement as HTMLButtonElement);
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (i < 0 || !step) return;
      e.preventDefault();
      const next = list[(i + step + list.length) % list.length];
      for (const b of list) b.tabIndex = b === next ? 0 : -1;
      next.focus();
    });
  }

  /** The tool in use, and which there are now. */
  sync(tool: T, there: (tool: T) => boolean = () => true) {
    for (const [t, b] of this.buttons) {
      b.hidden = !there(t);
      b.setAttribute("aria-pressed", String(t === tool));
      b.tabIndex = t === tool ? 0 : -1;
    }
    for (const g of this.groups) g.el.hidden = !g.tools.some(there);
  }
}
