// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Generate Placement Rule Areas (DIALOG_MULTICHANNEL_GENERATE_RULE_AREAS, Tools > Multi-Channel): a rule
// area around the footprints of each sheet, component class or named group chosen, which then has them as its
// placement source. What there is to choose and the areas made are KiCad's (core-harness/src/zones.h
// ZonePotentialAreas(), ZoneGenerateAreas()); all of them are one op group.

import type { CoreClient } from "../client";
import type { EditResult, ZonePlacementType, ZonePotentialArea } from "../protocol";
import { Segmented, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";

export interface PlacementAreasDeps {
  client: CoreClient;
  edit(run: () => Promise<EditResult>): Promise<EditResult>;
  /** The new areas, and what to say about them. */
  onMade(kiids: string[], message: string): Promise<void>;
}

type Source = Exclude<ZonePlacementType, "block">;

const TABS: [Source, string][] = [
  ["sheet", "Sheets"],
  ["class", "Component classes"],
  ["group", "Groups"],
];

const EMPTY: Record<Source, string> = {
  sheet: "No footprints belong to a schematic sheet.",
  class: "No footprints belong to a component class.",
  group: "No footprints belong to a named group.",
};

export class PlacementAreasDialog {
  /** What areas could be made for (tests read it). */
  areas: ZonePotentialArea[] = [];
  private readonly shell: DialogShell;
  private readonly tabs: Segmented<Source>;
  private readonly list: HTMLDivElement;
  private readonly group = new Switch("Group footprints with their placement rule areas", false);
  private readonly replace = new Switch("Replace existing placement rule areas", false);
  private readonly on = new Set<ZonePotentialArea>();

  constructor(private readonly deps: PlacementAreasDeps) {
    this.shell = new DialogShell("placement-areas", "Generate Placement Rule Areas", "Generate", () => this.generate(), "placementAreas");
    this.tabs = new Segmented("Generate areas for", TABS, "sheet", () => this.render());
    this.list = document.createElement("div");
    this.list.className = "placement-areas-list";
    this.list.setAttribute("role", "group");
    this.shell.body.append(this.tabs.el, this.list, this.replace.el, this.group.el);
  }

  get shown() {
    return this.shell.dialog.open;
  }

  async open() {
    const r = await this.deps.client.request("sharedcopper.zone.v1.PotentialAreas", {});
    this.areas = r.areas ?? [];
    this.on.clear();
    const of = (type: Source) => this.areas.filter((a) => a.sourceType === type).length;
    // pcbnew opens on the first tab with something to choose between
    this.tabs.set(of("sheet") > 1 ? "sheet" : of("class") ? "class" : of("group") ? "group" : "sheet");
    this.render();
    this.shell.open();
    if (!r.ok) this.shell.error.textContent = r.error ?? "Could not read the board.";
    else if (this.areas.length <= 1)
      this.shell.error.textContent = "Nothing to generate areas for: the board needs footprints in two or more sheets, in a component class, or in a named group.";
    this.shell.ok.disabled = this.areas.length <= 1;
  }

  private render() {
    const type = this.tabs.get();
    const rows = this.areas.filter((a) => a.sourceType === type);
    this.list.setAttribute("aria-label", TABS.find(([t]) => t === type)![1]);
    this.list.replaceChildren(
      ...rows.map((a) => {
        const b = Object.assign(document.createElement("button"), { type: "button", className: "chip placement-area" });
        b.setAttribute("role", "checkbox");
        b.setAttribute("aria-checked", String(this.on.has(a)));
        b.dataset.source = a.source;
        const name = Object.assign(document.createElement("span"), { textContent: a.source });
        const count = `${a.footprints} footprint${a.footprints === 1 ? "" : "s"}`;
        const note = Object.assign(document.createElement("small"), {
          textContent: [a.sheetFile, count, a.exists ? "area exists" : ""].filter(Boolean).join(" · "),
        });
        b.append(name, note);
        b.addEventListener("click", () => {
          if (!this.on.delete(a)) this.on.add(a);
          b.setAttribute("aria-checked", String(this.on.has(a)));
        });
        return b;
      }),
    );
    if (!rows.length) this.list.append(Object.assign(document.createElement("div"), { className: "dlg-note", textContent: EMPTY[type] }));
    // (a group's area can't be in a group of its own: pcbnew turns the choice off)
    this.group.el.disabled = type === "group";
  }

  private async generate() {
    if (!this.on.size) {
      this.shell.error.textContent = "Select at least one sheet, component class, or group.";
      return false;
    }
    const replaceExisting = this.replace.get();
    const skipped = replaceExisting ? 0 : [...this.on].filter((a) => a.exists).length;
    if (skipped === this.on.size) {
      this.shell.error.textContent = "Every selected item already has an area. Turn on Replace existing placement rule areas to replace them.";
      return false;
    }
    let kiids: string[] = [];
    const r = await this.deps.edit(async () => {
      const made = await this.deps.client.request("sharedcopper.zone.v1.GenerateAreas", {
        areas: [...this.on].map(({ sourceType, source }) => ({ sourceType, source })),
        replaceExisting,
        groupItems: this.tabs.get() !== "group" && this.group.get(),
      });
      kiids = made.kiids ?? [];
      return made;
    });
    if (!r.ok) {
      this.shell.error.textContent = r.error ?? "Could not generate the placement rule areas.";
      return false;
    }
    const n = kiids.length;
    await this.deps.onMade(kiids, `Generated ${n} placement rule area${n === 1 ? "" : "s"}${skipped ? ` (${skipped} skipped: area exists)` : ""}`);
    return true;
  }
}
