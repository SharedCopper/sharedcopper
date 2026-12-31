// SPDX-License-Identifier: AGPL-3.0-or-later
//
// An editor's tools as a toolbar over the canvas: a button each, one of them pressed (the tool in use). Alike ones
// can share a button, which has the last one used on it and opens a menu of them.

import { iconSvg, type IconName } from "../icons";
import { commandTip } from "../keys/controls";
import { commandIn, type CommandPrefix } from "../keys/keys";
import { h } from "../pages/ui";
import { attachTooltip } from "../tooltip";
import { PopupMenu } from "./menu";

export interface BarTool<T extends string> {
  tool: T;
  label: string;
  icon: IconName;
}

/** Tools that share a button. */
export interface ToolFlyout<T extends string> {
  label: string;
  of: BarTool<T>[];
}

export class ToolBar<T extends string> {
  private readonly buttons = new Map<HTMLButtonElement, BarTool<T>[]>();
  private readonly menu = new PopupMenu(document.body);
  private tool: T | null = null;
  private readonly groups: { el: HTMLElement; tools: T[] }[] = [];

  /** @a groups of tools, a line between two; @a editor has their commands. */
  constructor(
    bar: HTMLElement,
    private readonly editor: CommandPrefix,
    groups: (BarTool<T> | ToolFlyout<T>)[][],
    tipHost: HTMLElement,
    pick: (tool: T) => void,
  ) {
    for (const group of groups) {
      const el = h("div", { className: "draw-group" });
      for (const t of group) {
        const b = h("button", { type: "button", className: "icon-btn draw-btn", "aria-label": t.label });
        if ("of" in t) {
          b.classList.add("draw-flyout");
          b.setAttribute("aria-haspopup", "menu");
          b.innerHTML = iconSvg(t.of[0].icon);
          b.addEventListener("click", () => this.open(b, t, pick));
          attachTooltip(b, t.label, tipHost);
        } else {
          b.dataset.tool = t.tool;
          b.innerHTML = iconSvg(t.icon);
          b.addEventListener("click", () => pick(t.tool));
          commandTip(b, t.label, commandIn(editor, t.tool), tipHost);
        }
        this.buttons.set(b, "of" in t ? t.of : [t]);
        el.append(b);
      }
      this.groups.push({ el, tools: group.flatMap((t) => ("of" in t ? t.of.map((o) => o.tool) : [t.tool])) });
      bar.append(el);
    }
    // One tab stop; the arrows go along the toolbar
    bar.addEventListener("keydown", (e) => {
      const list = [...this.buttons.keys()].filter((b) => !b.hidden);
      const i = list.indexOf(document.activeElement as HTMLButtonElement);
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (i < 0 || !step) return;
      e.preventDefault();
      const next = list[(i + step + list.length) % list.length];
      for (const b of list) b.tabIndex = b === next ? 0 : -1;
      next.focus();
    });
    // (After a click with the mouse the keyboard is the drawing's)
    bar.addEventListener("click", (e) => {
      if (e.detail && bar.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    });
  }

  private open(b: HTMLButtonElement, { label, of }: ToolFlyout<T>, pick: (tool: T) => void) {
    const r = b.getBoundingClientRect();
    this.menu.open({
      at: { x: r.left, y: r.bottom + 4 },
      label,
      returnFocus: b,
      items: of.map((t) => ({ id: t.tool, label: t.label, cmd: commandIn(this.editor, t.tool), icon: t.icon, checked: t.tool === this.tool })),
      onChoose: (id) => pick(id as T),
    });
  }

  /** The tool in use, and which there are now. */
  sync(tool: T, there: (tool: T) => boolean = () => true) {
    this.tool = tool;
    for (const [b, tools] of this.buttons) {
      const used = tools.find((t) => t.tool === tool);
      b.hidden = !tools.some((t) => there(t.tool));
      b.setAttribute("aria-pressed", String(!!used));
      b.tabIndex = used ? 0 : -1;
      if (used && tools.length > 1) b.innerHTML = iconSvg(used.icon);
    }
    // (A tool that has no button here: the toolbar can still be reached)
    const shown = [...this.buttons.keys()].filter((b) => !b.hidden);
    if (shown.length && shown.every((b) => b.tabIndex < 0)) shown[0].tabIndex = 0;
    for (const g of this.groups) g.el.hidden = !g.tools.some(there);
  }
}
