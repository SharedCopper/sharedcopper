// SPDX-License-Identifier: AGPL-3.0-or-later
//
// An in-page popup menu (role="menu"), opened at a point of a host element: used for pcbnew's
// selection clarification menu, the canvas right-click context menu, and the selection filter's
// "Only …" menu. Keyboard: arrows, Home/End, Enter/Space, Esc, and each entry's accelerator key.
// A press outside (which does nothing else), Esc or Tab closes the menu.

export interface MenuEntry {
  id: string;
  label: string;
  /** Accelerator key or shortcut hint shown at the right. */
  key?: string;
  /** Single-character accelerator key (if different from `key`, e.g. display "Ctrl+C" with no single-key accel). */
  accel?: string;
  disabled?: boolean;
  danger?: boolean;
  /** Optional small inline SVG markup shown before the label. */
  icon?: string;
}

export type MenuItem = MenuEntry | "separator";

export interface MenuOptions {
  /** Where to open, in CSS pixels relative to the host. */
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
}

export class PopupMenu {
  private el: HTMLDivElement | null = null;
  private opts: MenuOptions | null = null;
  private hovered: string | null = null;
  private readonly onOutside = (e: PointerEvent) => {
    if (!this.el || this.el.contains(e.target as Node)) return;
    // As a native popup menu: the press that dismisses it does nothing else
    e.stopPropagation();
    e.preventDefault();
    this.cancel();
  };

  constructor(private readonly host: HTMLElement) {}

  get isOpen() {
    return !!this.el;
  }

  /** The entries' labels, in order (tests). */
  get labels() {
    return [...(this.el?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])].map((b) => b.dataset.label ?? "");
  }

  open(opts: MenuOptions) {
    this.close();
    this.opts = opts;
    const menu = document.createElement("div");
    menu.className = "popup-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", opts.label);
    menu.tabIndex = -1;
    if (opts.header) {
      const hdr = document.createElement("div");
      hdr.className = "popup-menu-header";
      hdr.textContent = opts.header;
      menu.append(hdr);
    }
    const hasIcons = opts.items.some((item) => item !== "separator" && !!item.icon);
    for (const item of opts.items) {
      if (item === "separator") {
        const sep = document.createElement("div");
        sep.setAttribute("role", "separator");
        sep.className = "popup-menu-separator";
        menu.append(sep);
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
        if (item.icon) ic.innerHTML = item.icon;
        b.append(ic);
      }
      const text = document.createElement("span");
      text.className = "popup-menu-label";
      text.textContent = item.label;
      b.append(text);
      if (item.key) {
        const key = document.createElement("kbd");
        key.textContent = item.key;
        key.setAttribute("aria-hidden", "true");
        b.append(key);
        b.setAttribute("aria-keyshortcuts", item.key);
      }
      if (!item.disabled) {
        b.addEventListener("pointerenter", () => b.focus());
        b.addEventListener("focus", () => this.hover(item.id));
        b.addEventListener("click", () => this.choose(item.id));
      }
      menu.append(b);
    }
    menu.addEventListener("keydown", (e) => this.key(e));
    menu.addEventListener("pointerleave", () => {
      if (document.activeElement instanceof HTMLElement && menu.contains(document.activeElement)) menu.focus();
      this.hover(null);
    });
    // Keep canvas gestures (and the page's shortcuts) away from the menu
    menu.addEventListener("pointerdown", (e) => e.stopPropagation());
    menu.addEventListener("contextmenu", (e) => e.preventDefault());
    this.host.append(menu);
    this.el = menu;
    this.place(opts.at);
    document.addEventListener("pointerdown", this.onOutside, true);
    this.buttons()[0]?.focus();
  }

  close() {
    document.removeEventListener("pointerdown", this.onOutside, true);
    if (!this.el) return;
    const hadHover = this.hovered !== null;
    this.el.remove();
    this.el = null;
    if (hadHover) this.opts?.onHover?.(null);
    this.hovered = null;
    this.opts = null;
  }

  /** Close without a choice. */
  cancel() {
    const opts = this.opts;
    this.close();
    opts?.onCancel?.();
  }

  choose(id: string) {
    const opts = this.opts;
    this.close();
    opts?.onChoose(id);
  }

  private hover(id: string | null) {
    if (id === this.hovered) return;
    this.hovered = id;
    this.opts?.onHover?.(id);
  }

  private buttons() {
    return [...(this.el?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];
  }

  /** Keep the menu inside the host: below and right of the point, flipped where it would not fit. */
  private place(at: { x: number; y: number }) {
    const menu = this.el!;
    const host = this.host.getBoundingClientRect();
    menu.style.maxHeight = `${Math.max(120, host.height - 16)}px`;
    menu.style.maxWidth = `${Math.max(180, host.width - 16)}px`;
    const r = menu.getBoundingClientRect();
    let x = at.x + 2, y = at.y + 2;
    if (x + r.width > host.width - 8) x = Math.max(8, at.x - r.width - 2);
    if (y + r.height > host.height - 8) y = Math.max(8, host.height - 8 - r.height);
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
  }

  private key(e: KeyboardEvent) {
    const items = this.buttons();
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    const focus = (n: number) => items[(n + items.length) % items.length]?.focus();
    e.stopPropagation();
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
      case "Escape":
      case "Tab":
        e.preventDefault();
        this.cancel();
        return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const hit = (this.opts?.items ?? []).find((m): m is MenuEntry => {
      if (m === "separator" || m.disabled) return false;
      const accel = m.accel ?? (m.key && m.key.length === 1 ? m.key : undefined);
      return !!accel && accel.toLowerCase() === e.key.toLowerCase();
    });
    if (hit) {
      e.preventDefault();
      this.choose(hit.id);
    }
  }
}
