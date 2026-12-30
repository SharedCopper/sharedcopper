// SPDX-License-Identifier: AGPL-3.0-or-later
//
// On a phone a page's canvas has the screen, and its panels are one tap away: a bar under the canvas has a button for
// each. A panel's button shows it under the bar, and pressing it again folds it away; dragging the bar sizes it. Which
// panel is open and how high it is are remembered for the kind of page. The layout is style.css's (.with-panes), in the
// same screens as PHONE; on a larger one the panels stand beside the canvas, and none of this shows.

import { h } from "./pages/ui";

/** A phone's screen, upright or on its side (style.css, "The canvas and one panel"). */
export const PHONE = "(max-width: 760px), (max-height: 500px) and (max-width: 1000px)";

export interface Pane {
  id: string;
  label: string;
  /** What it shows; a pane whose elements are all hidden has no button. */
  els: HTMLElement[];
}

interface Remembered {
  /** Of the layout's height. */
  height: number;
  pane: string | null;
}

const MIN = 0.2;
const MAX = 0.85;
/** Dragged lower than this, it folds. */
const FOLD_PX = 72;
/** A finger that moved less presses a button. */
const DRAG_PX = 6;

/** The page's, for reveal(). */
let ofPage: PhonePanes | null = null;

/** Brings a panel (or a part of one) into view, wherever the page has it. */
export function reveal(el: Element, block: ScrollLogicalPosition = "nearest") {
  ofPage?.openFor(el);
  el.scrollIntoView({ block });
}

/** Shows the panel that has @a el in place of the one that's open; a user who folded them away wants the canvas. */
export function showInstead(el: Element) {
  if (ofPage?.current) ofPage.openFor(el);
}

export class PhonePanes {
  private readonly tabs = h("div", { className: "pane-tabs" });
  private readonly bar = h("div", { className: "pane-bar", role: "group", "aria-label": "Panels" }, h("span", { className: "pane-grip", "aria-hidden": "true" }), this.tabs);
  private readonly phone = matchMedia(PHONE);
  private readonly key: string;
  private height = 0.42;
  private open: string | null;
  /** The one that was open last, for a bar that's pulled up. */
  private last: string | null = null;
  private available: Pane[] = [];
  private opened: (id: string) => void = () => undefined;

  /**
   * @a layout holds the @a stage and the panels. @a page: whose choice is remembered. @a first: the pane that is open
   * until the user chooses, null for none.
   */
  constructor(
    private readonly layout: HTMLElement,
    private readonly stage: HTMLElement,
    page: string,
    private readonly panes: Pane[],
    first: string | null,
  ) {
    this.key = `sharedcopper.panes.${page}`;
    this.open = first;
    this.recall();
    layout.classList.add("with-panes");
    stage.classList.add("pane-stage");
    stage.after(this.bar);
    this.drags();
    // (What a page shows changes with its mode, and with what its document has)
    const changed = new MutationObserver(() => this.refresh());
    for (const p of panes) for (const el of p.els) changed.observe(el, { attributes: true, attributeFilter: ["hidden"] });
    changed.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    this.phone.addEventListener("change", () => this.refresh());
    this.refresh();
    ofPage = this;
  }

  /** The pane that shows, null for none; undefined on a screen with room for all. */
  get current(): string | null | undefined {
    if (!this.phone.matches) return undefined;
    return this.available.some((p) => p.id === this.open) ? this.open : null;
  }

  /** @a opened: a pane came into view (now, if one is). */
  onOpen(opened: (id: string) => void) {
    this.opened = opened;
    if (this.current) opened(this.current);
  }

  /** Shows a pane, null for none. */
  show(id: string | null) {
    const was = this.current;
    this.open = id;
    this.refresh();
    if (this.current && this.current !== was) {
      for (const el of this.elements(this.current)) el.scrollTop = 0;
      this.opened(this.current);
    }
  }

  /** Shows the pane that has @a el. */
  openFor(el: Element) {
    const p = this.panes.find((x) => x.els.some((e) => e.contains(el)));
    if (p && this.phone.matches) this.show(p.id);
  }

  private elements(id: string) {
    return this.panes.find((p) => p.id === id)?.els ?? [];
  }

  private refresh() {
    const all = [...this.layout.querySelectorAll<HTMLElement>(".pane-off")];
    for (const el of all) el.classList.remove("pane-off");
    if (!this.phone.matches) return;
    // (What the page itself hides isn't a pane now)
    this.available = this.panes.filter((p) => p.els.some((el) => el.checkVisibility()));
    const now = this.current ?? null;
    this.last = now ?? this.last;
    const shown = now ? this.elements(now) : [];
    for (const p of this.panes) for (const el of p.els) el.classList.toggle("pane-off", !shown.includes(el));
    // What holds them goes too when it has none to show
    const holders = new Set<HTMLElement>();
    for (const p of this.panes) for (const el of p.els) for (let up = el.parentElement; up && up !== this.layout; up = up.parentElement) holders.add(up);
    for (const el of holders) el.classList.toggle("pane-off", !shown.some((s) => el.contains(s)));
    // (A panel that folds on a larger screen is open here)
    for (const el of shown) if (el instanceof HTMLDetailsElement) el.open = true;
    this.layout.classList.toggle("panes-folded", !now);
    this.layout.style.setProperty("--pane-height", `${(this.height * 100).toFixed(1)}%`);
    this.bar.hidden = !this.available.length;
    this.buttons(now);
  }

  private buttons(now: string | null) {
    const ids = this.available.map((p) => p.id).join();
    if (this.tabs.dataset.ids !== ids) {
      this.tabs.dataset.ids = ids;
      this.tabs.replaceChildren(
        ...this.available.map((p) =>
          h("button", { type: "button", "data-pane": p.id, text: p.label, onclick: () => (this.show(this.current === p.id ? null : p.id), this.remember()) }),
        ),
      );
    }
    for (const b of this.tabs.querySelectorAll<HTMLElement>("button")) {
      const on = b.dataset.pane === now;
      if (b.getAttribute("aria-expanded") === String(on)) continue;
      b.setAttribute("aria-expanded", String(on));
      // (Only sideways: the page itself mustn't move)
      if (on) this.tabs.scrollTo({ left: b.offsetLeft - (this.tabs.clientWidth - b.offsetWidth) / 2, behavior: "smooth" });
    }
  }

  /** The bar follows a finger up and down; sideways, its buttons scroll (its touch-action). */
  private drags() {
    let from: { y: number; height: number } | null = null;
    let dragging = false;
    const heightAt = (e: PointerEvent) => from!.height + from!.y - e.clientY;
    this.bar.addEventListener("pointerdown", (e) => {
      if (!e.isPrimary || e.button) return;
      const rest = this.layout.clientHeight - this.stage.offsetHeight - this.bar.offsetHeight;
      from = { y: e.clientY, height: this.current ? rest : 0 };
      dragging = false;
    });
    this.bar.addEventListener("pointermove", (e) => {
      if (!from || !e.isPrimary) return;
      if (!dragging) {
        if (Math.abs(e.clientY - from.y) < DRAG_PX) return;
        dragging = true;
        this.bar.setPointerCapture(e.pointerId);
      }
      const height = heightAt(e);
      if (!this.current && height > DRAG_PX) this.show((this.available.find((p) => p.id === this.last) ?? this.available[0])?.id ?? null);
      this.layout.style.setProperty("--pane-height", `${Math.max(0, Math.min(height, this.layout.clientHeight * MAX))}px`);
    });
    const end = (e: PointerEvent) => {
      if (!from || !e.isPrimary) return;
      const height = heightAt(e);
      if (dragging && e.type === "pointerup") {
        if (height < FOLD_PX) this.show(null);
        else this.height = Math.max(MIN, Math.min(MAX, height / this.layout.clientHeight));
        this.remember();
      }
      if (dragging) this.refresh();
      from = null;
    };
    this.bar.addEventListener("pointerup", end);
    this.bar.addEventListener("pointercancel", end);
    // (A drag that ends on a button doesn't press it)
    this.bar.addEventListener(
      "click",
      (e) => {
        if (dragging && e.detail) e.stopPropagation();
        dragging = false;
      },
      true,
    );
  }

  private recall() {
    try {
      const was = JSON.parse(localStorage.getItem(this.key) ?? "null") as Remembered | null;
      if (!was) return;
      if (was.height >= MIN && was.height <= MAX) this.height = was.height;
      this.open = was.pane;
    } catch {
      // (No storage, or not ours: the page starts as for a new user)
    }
  }

  private remember() {
    try {
      localStorage.setItem(this.key, JSON.stringify({ height: this.height, pane: this.open } satisfies Remembered));
    } catch {
      // (No storage: it's remembered until the page closes)
    }
  }
}
