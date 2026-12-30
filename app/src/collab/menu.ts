// SPDX-License-Identifier: AGPL-3.0-or-later
//
// An in-page popup menu (role="menu"), opened at a point of a host element: used for pcbnew's
// selection clarification menu, the canvas right-click context menu (with submenus such as pcbnew's
// Align/Distribute and Position), the toolbar's Placement menu, and the selection filter's "Only …"
// menu. Keyboard: arrows, Home/End, Enter/Space, Esc, and each entry's own key; ArrowRight
// (or Enter) opens a submenu, ArrowLeft or Esc goes back to its parent. A menu can also hold a choice (one
// of a few, as inline segments: ArrowLeft/ArrowRight change it, and it leaves the menu open). A press outside (which does
// nothing else) or Tab closes the whole menu.

import { iconSvg, type IconName } from "../icons";
import type { CommandId } from "../keys/commands";
import { keys } from "../keys/keys";

export interface MenuEntry {
  id: string;
  label: string;
  /** The command it is: its key is shown at the right, and a key without modifiers chooses it. */
  cmd?: CommandId;
  /** For an entry that is no command: what is shown at the right. A single character chooses it. */
  key?: string;
  disabled?: boolean;
  danger?: boolean;
  /** The choice in use: a check mark at the right. */
  checked?: boolean;
  /** Shown before the label. */
  icon?: IconName;
  /** A submenu: choosing one of its entries chooses that entry's id. */
  submenu?: MenuItem[];
}

/** One of a few choices, shown as inline segments. Picking one leaves the menu open. */
export interface MenuChoice {
  /** Its accessible name. */
  choice: string;
  /** Each option's id and label. */
  options: [string, string][];
  value: string;
  onChange(id: string): void;
}

export type MenuItem = MenuEntry | MenuChoice | "separator";

const isEntry = (m: MenuItem): m is MenuEntry => m !== "separator" && !("choice" in m);

export interface MenuOptions {
  /** Where to open, in CSS pixels relative to the host (of a page or a dialog: relative to the window). */
  at: { x: number; y: number };
  /** Accessible name of the menu. */
  label: string;
  /** Optional non-interactive header shown at the top of the menu. */
  header?: string;
  items: MenuItem[];
  /** The entry under the pointer or the focus changed (null: none). */
  onHover?(id: string | null): void;
  onChoose(id: string): void;
  /** Closed without a choice. */
  onCancel?(): void;
  /** Open upward from the point (a button at the bottom). */
  above?: boolean;
  /** Focus goes back here when the menu closes (e.g. the button that opened it). */
  returnFocus?: HTMLElement;
}

let menuIds = 0;

export class PopupMenu {
  private el: HTMLDivElement | null = null;
  private opts: MenuOptions | null = null;
  private hovered: string | null = null;
  /** The open submenu, and the entry that opened it. */
  private child: { menu: PopupMenu; button: HTMLButtonElement } | null = null;
  /** Set on a submenu: the menu it belongs to. */
  private parent: PopupMenu | null = null;
  private readonly onOutside = (e: PointerEvent) => {
    if (!this.el || this.contains(e.target as Node)) return;
    // As a native popup menu: the press that dismisses it does nothing else
    e.stopPropagation();
    e.preventDefault();
    this.cancel();
  };

  constructor(private readonly host: HTMLElement) {}

  /** What the menu stays inside: the host, or the window for a dialog's menu (it may reach past the dialog's edge). */
  private bounds() {
    return this.host instanceof HTMLDialogElement ? new DOMRect(0, 0, innerWidth, innerHeight) : this.host.getBoundingClientRect();
  }

  get isOpen() {
    return !!this.el;
  }

  /** The entries' labels, in order (tests). */
  get labels() {
    return [...(this.el?.querySelectorAll<HTMLElement>(':scope > [role="menuitem"]') ?? [])].map((b) => b.dataset.label ?? "");
  }

  /** The open submenu's labels (tests). */
  get submenuLabels() {
    return this.child?.menu.labels ?? [];
  }

  open(opts: MenuOptions) {
    this.close();
    this.opts = opts;
    const menu = document.createElement("div");
    menu.className = "popup-menu";
    menu.id = `popup-menu-${++menuIds}`;
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", opts.label);
    menu.tabIndex = -1;
    if (opts.header) {
      const hdr = document.createElement("div");
      hdr.className = "popup-menu-header";
      hdr.textContent = opts.header;
      menu.append(hdr);
    }
    const hasIcons = opts.items.some((item) => isEntry(item) && !!item.icon);
    for (const item of opts.items) {
      if (item === "separator") {
        const sep = document.createElement("div");
        sep.setAttribute("role", "separator");
        sep.className = "popup-menu-separator";
        menu.append(sep);
        continue;
      }
      if (!isEntry(item)) {
        menu.append(this.choiceRow(item));
        continue;
      }
      const b = document.createElement("button");
      b.type = "button";
      b.setAttribute("role", "menuitem");
      b.tabIndex = -1;
      b.dataset.id = item.id;
      b.dataset.label = item.label;
      if (item.disabled) {
        b.disabled = true;
        b.setAttribute("aria-disabled", "true");
      }
      if (item.danger) b.classList.add("danger");
      if (hasIcons) {
        const ic = document.createElement("span");
        ic.className = "popup-menu-icon";
        ic.setAttribute("aria-hidden", "true");
        if (item.icon) ic.innerHTML = iconSvg(item.icon);
        b.append(ic);
      }
      const text = document.createElement("span");
      text.className = "popup-menu-label";
      text.textContent = item.label;
      b.append(text);
      if (item.checked) {
        b.setAttribute("aria-current", "true");
        const mark = document.createElement("span");
        mark.className = "popup-menu-check";
        mark.setAttribute("aria-hidden", "true");
        mark.innerHTML = iconSvg("check");
        b.append(mark);
      }
      const shown = item.cmd ? keys.shown(item.cmd) : item.key;
      if (shown) {
        const key = document.createElement("kbd");
        key.textContent = shown;
        key.setAttribute("aria-hidden", "true");
        b.append(key);
        b.setAttribute("aria-keyshortcuts", item.cmd ? keys.aria(item.cmd) : shown);
      }
      if (item.submenu) {
        b.setAttribute("aria-haspopup", "menu");
        b.setAttribute("aria-expanded", "false");
        const chev = document.createElement("span");
        chev.className = "popup-menu-chevron";
        chev.setAttribute("aria-hidden", "true");
        chev.innerHTML = iconSvg("chevronRight");
        b.append(chev);
      }
      if (!item.disabled) {
        b.addEventListener("pointerenter", (e) => {
          // A touch has no hover: the tap that follows decides
          if (e.pointerType === "touch") return;
          b.focus();
          // Hovering another entry closes an open submenu; hovering a submenu entry opens it
          if (item.submenu) this.openSubmenu(b, item, false);
          else this.closeSubmenu();
        });
        b.addEventListener("focus", () => this.hover(item.id));
        b.addEventListener("click", () => {
          if (item.submenu) this.openSubmenu(b, item, true);
          else this.choose(item.id);
        });
      }
      menu.append(b);
    }
    menu.addEventListener("keydown", (e) => {
      this.key(e);
      // A key the menu took is not the page's too (its Esc would otherwise reach the page's shortcuts once closed)
      if (e.defaultPrevented) e.stopPropagation();
    });
    menu.addEventListener("pointerleave", () => {
      if (this.child) return;
      if (document.activeElement instanceof HTMLElement && menu.contains(document.activeElement)) menu.focus();
      this.hover(null);
    });
    // Keep canvas gestures (and the page's shortcuts) away from the menu
    menu.addEventListener("pointerdown", (e) => e.stopPropagation());
    menu.addEventListener("contextmenu", (e) => e.preventDefault());
    this.host.append(menu);
    this.el = menu;
    this.place(opts.at);
    if (!this.parent) document.addEventListener("pointerdown", this.onOutside, true);
    const buttons = this.buttons();
    (buttons.find((b) => b.getAttribute("role") === "menuitem") ?? buttons[0])?.focus();
  }

  private choiceRow(item: MenuChoice) {
    const row = document.createElement("div");
    row.className = "segmented popup-menu-choice";
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", item.choice);
    const pick = (b: HTMLButtonElement) => {
      for (const o of radios) o.setAttribute("aria-checked", String(o === b));
      b.focus();
      item.onChange(b.dataset.value!);
    };
    const radios = item.options.map(([id, label], i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.setAttribute("role", "menuitemradio");
      b.setAttribute("aria-checked", String(id === item.value));
      b.tabIndex = -1;
      b.dataset.value = id;
      b.textContent = label;
      b.addEventListener("click", () => pick(b));
      b.addEventListener("keydown", (e) => {
        const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        e.stopPropagation();
        pick(radios[(i + step + radios.length) % radios.length]);
      });
      return b;
    });
    row.append(...radios);
    return row;
  }

  close() {
    this.closeSubmenu();
    document.removeEventListener("pointerdown", this.onOutside, true);
    if (!this.el) return;
    const hadHover = this.hovered !== null;
    const hadFocus = this.el.contains(document.activeElement);
    const returnTo = this.opts?.returnFocus;
    this.el.remove();
    this.el = null;
    if (hadHover) this.opts?.onHover?.(null);
    this.hovered = null;
    this.opts = null;
    if (hadFocus && returnTo?.isConnected) returnTo.focus();
  }

  /** Close without a choice (the whole menu, from a submenu too). */
  cancel() {
    if (this.parent) {
      this.parent.cancel();
      return;
    }
    const opts = this.opts;
    this.close();
    opts?.onCancel?.();
  }

  choose(id: string) {
    if (this.parent) {
      this.parent.choose(id);
      return;
    }
    const opts = this.opts;
    this.close();
    opts?.onChoose(id);
  }

  /** Open the submenu of a menu entry by its id (keyboard users, tests). */
  openSubmenuById(id: string, focusFirst = true) {
    const b = this.el?.querySelector<HTMLButtonElement>(`:scope > [data-id="${CSS.escape(id)}"]`);
    const item = this.opts?.items.find((m): m is MenuEntry => isEntry(m) && m.id === id);
    if (b && item?.submenu) this.openSubmenu(b, item, focusFirst);
  }

  /** The open submenu (tests). */
  get submenu(): PopupMenu | null {
    return this.child?.menu ?? null;
  }

  /** Whether a node is inside this menu or one of its open submenus. */
  private contains(node: Node | null): boolean {
    if (!node || !this.el) return false;
    return this.el.contains(node) || !!this.child?.menu.contains(node);
  }

  private openSubmenu(button: HTMLButtonElement, item: MenuEntry, focusFirst: boolean) {
    if (this.child?.button === button) {
      if (focusFirst) this.child.menu.buttons().find((b) => b.dataset.id !== "back")?.focus();
      return;
    }
    this.closeSubmenu();
    const menu = new PopupMenu(this.host);
    menu.parent = this;
    this.child = { menu, button };
    button.setAttribute("aria-expanded", "true");
    const host = this.bounds();
    const r = button.getBoundingClientRect();
    menu.open({
      at: { x: r.right - host.left - 4, y: r.top - host.top - 6 },
      label: item.label,
      items: item.submenu ?? [],
      onHover: this.opts?.onHover,
      onChoose: () => undefined,
    });
    if (menu.el) {
      button.setAttribute("aria-controls", menu.el.id);
      menu.placeBeside(this.el!, r, item.label);
    }
    if (focusFirst) menu.buttons().find((b) => b.dataset.id !== "back")?.focus();
    else button.focus();
  }

  private closeSubmenu() {
    if (!this.child) return;
    const { menu, button } = this.child;
    this.child = null;
    button.setAttribute("aria-expanded", "false");
    button.removeAttribute("aria-controls");
    const hadFocus = menu.el?.contains(document.activeElement);
    menu.close();
    if (hadFocus) button.focus();
  }

  private hover(id: string | null) {
    if (id === this.hovered) return;
    this.hovered = id;
    this.opts?.onHover?.(id);
  }

  /** What ArrowUp and ArrowDown step through: the entries, and each choice's checked option. */
  private buttons() {
    const stops = ':scope > [role="menuitem"]:not(:disabled), :scope > .popup-menu-choice > [aria-checked="true"]';
    return [...(this.el?.querySelectorAll<HTMLButtonElement>(stops) ?? [])];
  }

  /** Keep the menu inside the host: below and right of the point, flipped where it would not fit. */
  private place(at: { x: number; y: number }) {
    const menu = this.el!;
    const host = this.bounds();
    menu.style.maxHeight = `${Math.max(120, host.height - 16)}px`;
    menu.style.maxWidth = `${Math.max(180, host.width - 16)}px`;
    const r = menu.getBoundingClientRect();
    let x = at.x + 2, y = at.y + 2;
    if (x + r.width > host.width - 8) x = Math.max(8, at.x - r.width - 2);
    if (this.opts?.above) y = Math.max(8, at.y - r.height - 4);
    else if (y + r.height > host.height - 8) y = Math.max(8, host.height - 8 - r.height);
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
  }

  /**
   * A submenu goes right of its parent, else left of it, else (a phone-width host) in the parent's
   * place, with a "back" entry on top, so it is always inside the host.
   */
  private placeBeside(parentEl: HTMLElement, entry: DOMRect, title: string) {
    const menu = this.el!;
    const host = this.bounds();
    const p = parentEl.getBoundingClientRect();
    const r = menu.getBoundingClientRect();
    let x: number;
    let y = entry.top - host.top - 6;
    if (p.right - host.left - 4 + r.width <= host.width - 8) x = p.right - host.left - 4;
    else if (p.left - host.left + 4 - r.width >= 8) x = p.left - host.left + 4 - r.width;
    else {
      const back = document.createElement("button");
      back.type = "button";
      back.setAttribute("role", "menuitem");
      back.tabIndex = -1;
      back.className = "popup-menu-back";
      back.dataset.id = "back";
      back.dataset.label = `Back from ${title}`;
      back.innerHTML = `<span class="popup-menu-icon" aria-hidden="true">${iconSvg("chevronLeft")}</span>`;
      const text = document.createElement("span");
      text.className = "popup-menu-label";
      text.textContent = title;
      back.append(text);
      back.addEventListener("click", () => this.parent?.closeSubmenu());
      menu.prepend(back);
      menu.classList.add("drilled");
      x = Math.max(8, Math.min(host.width - 8 - Math.max(r.width, p.width), p.left - host.left));
      y = p.top - host.top;
    }
    const h = menu.getBoundingClientRect().height;
    if (y + h > host.height - 8) y = Math.max(8, host.height - 8 - h);
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    if (menu.classList.contains("drilled")) menu.style.minWidth = `${p.width}px`;
  }

  private key(e: KeyboardEvent) {
    const items = this.buttons();
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    const focus = (n: number) => items[(n + items.length) % items.length]?.focus();
    e.stopPropagation();
    const focused = i >= 0 ? this.opts?.items.find((m): m is MenuEntry => isEntry(m) && m.id === items[i].dataset.id) : undefined;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        if (items.length) focus(i + 1);
        return;
      case "ArrowUp":
        e.preventDefault();
        if (items.length) focus(i < 0 ? items.length - 1 : i - 1);
        return;
      case "Home":
        e.preventDefault();
        if (items.length) focus(0);
        return;
      case "End":
        e.preventDefault();
        if (items.length) focus(items.length - 1);
        return;
      case "ArrowRight":
        if (focused?.submenu) {
          e.preventDefault();
          this.openSubmenu(items[i], focused, true);
        }
        return;
      case "Enter":
      case " ":
        if (focused?.submenu) {
          e.preventDefault();
          this.openSubmenu(items[i], focused, true);
        }
        return;
      case "ArrowLeft":
        if (this.parent) {
          e.preventDefault();
          this.parent.closeSubmenu();
        }
        return;
      case "Escape":
        e.preventDefault();
        if (this.parent) this.parent.closeSubmenu();
        else this.cancel();
        return;
      case "Tab":
        e.preventDefault();
        this.cancel();
        return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const hit = (this.opts?.items ?? []).find((m): m is MenuEntry => {
      if (!isEntry(m) || m.disabled) return false;
      return m.cmd ? keys.is(e, m.cmd) : m.key?.length === 1 && m.key.toLowerCase() === e.key.toLowerCase();
    });
    if (hit) {
      e.preventDefault();
      if (hit.submenu) this.openSubmenuById(hit.id);
      else this.choose(hit.id);
    }
  }
}
