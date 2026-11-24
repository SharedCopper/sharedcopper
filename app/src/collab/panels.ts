// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Collapsible side panels: each panel card and dock section gets a disclosure button in its heading
// (aria-expanded), which hides everything but the heading. Which panels are collapsed is part of the
// user's view state for the board.

const CHEVRON = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>`;

export class CollapsiblePanels {
  private readonly toggles = new Map<string, HTMLButtonElement>();

  /** @a panels: elements with an id and a `.card-head h2` or `.dock-head h2` heading. */
  constructor(
    panels: HTMLElement[],
    private readonly onToggle: (id: string, collapsed: boolean) => void,
  ) {
    for (const panel of panels) {
      const h2 = panel.querySelector<HTMLElement>(":scope > .card-head > h2, :scope > .dock-head > h2");
      if (!panel.id || !h2) continue;
      const b = document.createElement("button");
      b.type = "button";
      b.className = "panel-toggle";
      b.setAttribute("aria-expanded", "true");
      const body = document.createElement("span");
      body.textContent = h2.textContent ?? "";
      const chev = document.createElement("span");
      chev.className = "panel-chevron";
      chev.innerHTML = CHEVRON;
      b.append(chev, body);
      // The heading keeps its id (aria-labelledby users) and holds the button
      h2.replaceChildren(b);
      b.addEventListener("click", () => {
        const collapsed = !panel.classList.contains("collapsed");
        this.set(panel.id, collapsed);
        this.onToggle(panel.id, collapsed);
      });
      this.toggles.set(panel.id, b);
    }
  }

  set(id: string, collapsed: boolean) {
    const b = this.toggles.get(id);
    const panel = document.getElementById(id);
    if (!b || !panel) return;
    panel.classList.toggle("collapsed", collapsed);
    b.setAttribute("aria-expanded", String(!collapsed));
  }

  /** Collapse the panels a view state names (the others open). */
  apply(collapsed: Record<string, boolean>) {
    for (const id of this.toggles.keys()) this.set(id, !!collapsed[id]);
  }
}
