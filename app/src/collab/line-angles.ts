// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The angles the lines, polygons, zones, and rule areas of a board or a footprint are drawn at: KiCad's angle snap mode
// (Shift+Space goes to the next one, as in KiCad). One setting for all of these tools; this browser keeps it.

import type { CoreClient } from "../client";
import { h } from "../pages/ui";
import type { LineAngles } from "../protocol";
import { Segmented } from "./controls";

const LABELS: [LineAngles, string][] = [
  ["45", "45°"],
  ["90", "90°"],
  ["free", "Any"],
];

const KEY = "sharedcopper.line-angles";

function kept(): LineAngles {
  try {
    const v = localStorage.getItem(KEY);
    return LABELS.find(([a]) => a === v)?.[0] ?? "45";
  } catch {
    return "45";
  }
}

export class LineAngleSetting {
  value = kept();
  private readonly listeners: ((v: LineAngles) => unknown)[] = [];

  constructor(private readonly core: CoreClient) {}

  /** Before the first tool starts. */
  init() {
    return this.core.request("sharedcopper.viewer.v1.Configure", { lineAngles: this.value });
  }

  /** @a fn is called once the core has another value. */
  onChange(fn: (v: LineAngles) => unknown) {
    this.listeners.push(fn);
  }

  async set(value: LineAngles) {
    this.value = value;
    try {
      localStorage.setItem(KEY, value);
    } catch {
      // (a browser without storage: until the page closes)
    }
    await this.init();
    for (const fn of this.listeners) fn(value);
  }

  next() {
    const i = LABELS.findIndex(([v]) => v === this.value);
    return this.set(LABELS[(i + 1) % LABELS.length][0]);
  }

  /** The choice, for a tool's note over the canvas. */
  control() {
    const choice = new Segmented("Line angles", LABELS, this.value, (v) => void this.set(v));
    choice.el.classList.add("compact");
    this.onChange((v) => choice.set(v));
    return h("span", { className: "draw-hint-group" }, h("span", { className: "draw-hint-label", "aria-hidden": "true", text: "Angles" }), choice.el);
  }

  /** The choices, for a menu: their ids begin with "angles:". */
  menuItems() {
    return LABELS.map(([v, label]) => ({ id: `angles:${v}`, label: v === "free" ? "Any Angle" : `${label} Angles`, checked: v === this.value }));
  }

  /** A menu entry of menuItems(). */
  choose(id: string) {
    const picked = LABELS.find(([v]) => id === `angles:${v}`);
    if (picked) void this.set(picked[0]);
    return !!picked;
  }
}

/** KiCad's key for the next line mode. */
export const isLineAngleKey = (e: KeyboardEvent) => e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.code === "Space";
