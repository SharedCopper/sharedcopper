// SPDX-License-Identifier: AGPL-3.0-or-later
//
// "In use", under what the library page says of the part shown: the boards and schematics open in this browser that have it
// placed, and their updates from here (placed.ts). "Opened from" when all there is to show is the item the page was opened
// from, which has another part.

import { breakable } from "../collab/part-list";
import { h } from "../pages/ui";
import { DesignsInReach, type PartAt, type Placed } from "../placed";
import type { LibraryKind } from "../protocol";

const WHERE: Record<LibraryKind, string> = { footprint: "on the board", symbol: "in the schematic" };

export interface DesignsDeps {
  host: HTMLElement;
  /** The placed item this page was opened from (?for=). */
  item: string | null;
  /** Once the server has every edit made here; an error says why it won't. */
  saved(): Promise<void>;
  status(text: string): void;
}

export class DesignsPanel {
  private part: PartAt | null = null;
  private designs: Placed[] = [];
  private busy = false;
  private shown = "";
  private readonly reach: DesignsInReach;

  constructor(private readonly d: DesignsDeps) {
    this.reach = new DesignsInReach(d.item, (designs) => {
      this.designs = designs;
      this.render();
    });
    // (Something may have been placed, updated, or closed since)
    window.addEventListener("focus", () => this.reach.ask(this.part));
  }

  show(part: PartAt | null) {
    this.part = part;
    this.reach.ask(part);
  }

  private async apply(design: Placed, which: "all" | "item") {
    const part = this.part;
    if (!part || this.busy) return;
    this.busy = true;
    this.render();
    try {
      await this.d.saved();
      this.d.status(`Updating ${design.title}…`);
      const { ok, text } = await this.reach.apply(design.tab, part, which);
      this.d.status(ok ? `${text} in ${design.title}` : `Couldn't update ${design.title}: ${text}`);
    } catch (e) {
      this.d.status(`Couldn't update ${design.title}: ${(e as Error).message}`);
    } finally {
      this.busy = false;
      this.render();
      this.reach.ask(this.part);
    }
  }

  private row(design: Placed, kind: LibraryKind) {
    const { item, count, only } = design;
    const text = count ? [`${count} ${WHERE[kind]}`] : [`${item!.ref} ${item!.many > 1 ? "use" : "uses"} `, ...breakable(item!.libId)];
    const button = (label: string, which: "all" | "item") => h("button", { type: "button", text: label, disabled: this.busy, onclick: () => void this.apply(design, which) });
    const buttons = design.readOnly
      ? []
      : [
          item && button(item.uses ? `Update ${item.ref}` : `Use for ${item.ref}`, "item"),
          count > (item?.uses ? item.many : 0) && button(only ? `Update ${only}` : `Update All ${count}`, "all"),
        ];
    return h("div", { className: "lib-design" }, h("div", { className: "lib-design-title" }, ...breakable(design.title)), h("div", { className: "lib-design-count" }, ...text), h("div", { className: "lib-actions" }, ...buttons));
  }

  private render() {
    const { host } = this.d;
    const key = JSON.stringify([this.part, this.designs, this.busy]);
    if (key === this.shown) return;
    this.shown = key;
    const { part } = this;
    host.hidden = !part || !this.designs.length;
    if (!part) return;
    // (An answer that changes nothing to press leaves the focus where it was)
    const focused = [...host.querySelectorAll("button")].indexOf(document.activeElement as HTMLButtonElement);
    host.replaceChildren(h("h3", { text: this.designs.some((d) => d.count) ? "In use" : "Opened from" }), ...this.designs.map((d) => this.row(d, part.kind)));
    if (focused >= 0) host.querySelectorAll("button")[focused]?.focus();
  }
}
