// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The selection filter (pcbnew's PANEL_SELECTION_FILTER, with KiCad 10.0's boxes) and the left
// button drag preference (pcbnew's Preferences > Mouse and Touchpad), as chips and a segmented
// control. They configure KiCad's selection tool in the core, which applies the filter to clicks
// and selection boxes (PCB_SELECTION_TOOL::itemPassesFilter). As in pcbnew: "All items" sets every
// box but "Locked items", a right click (or the context menu key) on a box offers "Only …", and a
// click whose items the filter took flashes their boxes. The filter is part of the user's view state
// of the board (pcbnew keeps it in the project's .kicad_prl), the drag preference and what moves snap to (pcbnew's
// magnetic options and Preferences > Editing Options) are per browser (app settings in pcbnew).

import type { CoreClient } from "../client";
import type { DragAction, FilterCategory, SelectionFilter, SnapOptions } from "../protocol";
import { keyed } from "../keys/controls";
import { h } from "../pages/ui";
import { PopupMenu } from "./menu";
import { platformName } from "./tools";

/** KiCad 10.0's selection filter boxes, in the panel's order (panel_selection_filter_base.cpp). */
export const FILTER_LABELS: [FilterCategory, string][] = [
  ["lockedItems", "Locked items"],
  ["footprints", "Footprints"],
  ["text", "Text"],
  ["tracks", "Tracks"],
  ["vias", "Vias"],
  ["pads", "Pads"],
  ["graphics", "Graphics"],
  ["zones", "Zones"],
  ["keepouts", "Rule Areas"],
  ["dimensions", "Dimensions"],
  ["points", "Points"],
  ["otherItems", "Other items"],
];

/** The boxes "All items" sets (every one but "Locked items"). */
const TYPE_CATEGORIES = FILTER_LABELS.map(([c]) => c).filter((c) => c !== "lockedItems");

const DRAG_ACTIONS: [DragAction, string][] = [
  ["select", "Select"],
  ["dragSelected", "Drag selected"],
  ["dragAny", "Drag any"],
];

const DRAG_KEY = "sharedcopper.dragAction";

/** pcbnew's defaults, and its alignment guides. */
const SNAP: SnapOptions = { pads: false, tracks: false, graphics: false, allLayers: false, guides: false };

const SNAP_LABELS: [keyof SnapOptions, string][] = [
  ["pads", "Pads"],
  ["tracks", "Tracks"],
  ["graphics", "Graphics"],
  ["allLayers", "All layers"],
  ["guides", "Alignment guides"],
];

const SNAP_KEY = "sharedcopper.snap";

function load<T>(key: string): T | null {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
}

function store(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // private window: not remembered
  }
}

export class SelectionPanel {
  filter!: SelectionFilter;
  dragAction: DragAction = "dragSelected";
  snap: SnapOptions = { ...SNAP, ...load<Partial<SnapOptions>>(SNAP_KEY) };
  private readonly chips = new Map<FilterCategory | "all", HTMLButtonElement>();
  private readonly menu: PopupMenu;

  constructor(
    private readonly core: CoreClient,
    private readonly filterRoot: HTMLElement,
    private readonly dragRoot: HTMLElement,
    private readonly snapRoot: HTMLElement,
    /** The filter is part of the user's view state of the board (viewstate.ts): saved by the page. */
    private readonly onFilterChange: (filter: SelectionFilter) => void = () => undefined,
  ) {
    this.menu = new PopupMenu(document.body);
  }

  /** Configure the core's selection tool (the board's remembered filter), and draw the controls. */
  async init(filter?: Partial<SelectionFilter>) {
    const r = await this.core.request("sharedcopper.select.v1.Configure", {
      platform: platformName(),
      dragAction: load<DragAction>(DRAG_KEY) ?? undefined,
      filter,
    });
    this.filter = r.filter;
    this.dragAction = r.dragAction;
    this.render();
    await this.setSnap({});
  }

  /** What moves snap to besides the grid. */
  async setSnap(change: Partial<SnapOptions>) {
    this.snap = { ...this.snap, ...change };
    const { pads, tracks, graphics } = this.snap;
    for (const b of this.snapRoot.querySelectorAll<HTMLButtonElement>("[data-snap]")) {
      const key = b.dataset.snap as keyof SnapOptions;
      b.setAttribute("aria-checked", String(this.snap[key]));
      // (it says where those three count)
      if (key === "allLayers") b.disabled = !pads && !tracks && !graphics;
    }
    await this.core.request("sharedcopper.viewer.v1.Configure", { snap: this.snap });
    store(SNAP_KEY, this.snap);
  }

  async setFilter(change: Partial<SelectionFilter>) {
    const r = await this.core.request("sharedcopper.select.v1.Configure", { filter: change });
    this.filter = r.filter;
    this.onFilterChange(this.filter);
    this.sync();
  }

  async setDragAction(action: DragAction) {
    const r = await this.core.request("sharedcopper.select.v1.Configure", { dragAction: action });
    this.dragAction = r.dragAction;
    store(DRAG_KEY, this.dragAction);
    this.syncDrag();
  }

  /** Flash the boxes that took everything under a click (PANEL_SELECTION_FILTER::OnFlashEvent). */
  flash(categories: FilterCategory[]) {
    for (const c of categories) {
      const chip = this.chips.get(c);
      if (!chip) continue;
      chip.classList.remove("flash");
      void chip.offsetWidth; // restart the animation
      chip.classList.add("flash");
    }
  }

  private render() {
    this.chips.clear();
    const chip = (id: FilterCategory | "all", label: string) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      b.setAttribute("role", "checkbox");
      b.textContent = label;
      b.dataset.category = id;
      keyed(b, `board.filter.${id}`);
      b.addEventListener("animationend", () => b.classList.remove("flash"));
      this.chips.set(id, b);
      return b;
    };
    const all = chip("all", "All items");
    all.addEventListener("click", () => {
      const on = !TYPE_CATEGORIES.every((c) => this.filter[c]);
      void this.setFilter(Object.fromEntries(TYPE_CATEGORIES.map((c) => [c, on])));
    });
    const boxes = FILTER_LABELS.map(([c, label]) => {
      const b = chip(c, label);
      b.addEventListener("click", () => void this.setFilter({ [c]: !this.filter[c] }));
      if (c !== "lockedItems") {
        // pcbnew's right-click menu on a box: "Only footprints"
        b.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          const r = b.getBoundingClientRect();
          const at = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: r.left, y: r.bottom };
          this.menu.open({
            at,
            label: `${label} filter`,
            items: [{ id: "only", label: `Only ${label.toLowerCase()}` }],
            onChoose: () => void this.setFilter(Object.fromEntries(TYPE_CATEGORIES.map((k) => [k, k === c]))),
            onCancel: () => b.focus(),
          });
        });
      }
      return b;
    });
    this.filterRoot.replaceChildren(all, ...boxes);

    const radios = DRAG_ACTIONS.map(([action, label]) => {
      const b = document.createElement("button");
      b.type = "button";
      b.setAttribute("role", "radio");
      b.dataset.action = action;
      b.textContent = label;
      b.addEventListener("click", () => void this.setDragAction(action));
      b.addEventListener("keydown", (e) => {
        const i = DRAG_ACTIONS.findIndex(([a]) => a === action);
        const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        const next = DRAG_ACTIONS[(i + step + DRAG_ACTIONS.length) % DRAG_ACTIONS.length][0];
        void this.setDragAction(next).then(() => (this.dragRoot.querySelector(`[data-action="${next}"]`) as HTMLElement | null)?.focus());
      });
      return b;
    });
    this.dragRoot.replaceChildren(...radios);
    this.snapRoot.replaceChildren(
      ...SNAP_LABELS.flatMap(([key, text]) => [
        ...(key === "allLayers" ? [h("span", { className: "chips-break" })] : []),
        keyed(
          h("button", { type: "button", className: "chip", role: "checkbox", "data-snap": key, text, onclick: () => void this.setSnap({ [key]: !this.snap[key] }) }),
          `board.snap.${key}`,
        ),
      ]),
    );
    this.sync();
    this.syncDrag();
  }

  private sync() {
    for (const [c, b] of this.chips) {
      if (c === "all") {
        const n = TYPE_CATEGORIES.filter((k) => this.filter[k]).length;
        b.setAttribute("aria-checked", n === TYPE_CATEGORIES.length ? "true" : n === 0 ? "false" : "mixed");
      } else {
        b.setAttribute("aria-checked", String(this.filter[c]));
      }
    }
  }

  private syncDrag() {
    for (const b of this.dragRoot.querySelectorAll<HTMLButtonElement>('[role="radio"]')) {
      const on = b.dataset.action === this.dragAction;
      b.setAttribute("aria-checked", String(on));
      b.tabIndex = on ? 0 : -1;
    }
  }
}
