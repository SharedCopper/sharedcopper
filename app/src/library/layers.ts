// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The footprint editor's layers (the Layers and Objects tabs of KiCad's Appearance panel): a click on a layer's name
// makes it the active one, where new graphics go, and its eye shows or hides it. Above them, Flip View and what is drawn
// as outlines. All of it is this page's own.

import type { CoreClient } from "../client";
import { ALL_LABELS, labelChips, NO_OUTLINES, outlineChips } from "../collab/display-panel";
import { iconSvg } from "../icons";
import { commandTip, keyed } from "../keys/controls";
import { h } from "../pages/ui";
import type { LayerInfo, ViewerOptions } from "../protocol";
import { attachTooltip } from "../tooltip";
import type { BoardView } from "../view";

const GROUPS: [title: string, kind: LayerInfo["kind"]][] = [
  ["Copper", "copper"],
  ["Technical", "tech"],
  ["User", "user"],
  ["Objects", "object"],
];

export class LayersPanel {
  private active = -1;
  private key = "";
  private readonly rows = new Map<number, { eye: HTMLButtonElement; name: HTMLElement }>();
  private readonly list = h("div", { className: "lib-layer-list" });

  constructor(
    host: HTMLElement,
    client: CoreClient,
    private readonly view: BoardView,
    /** null: nothing is drawn here, and no layer is the active one. */
    private readonly pick: ((layer: number) => void) | null,
    private readonly failed: (e: unknown) => void,
    /** In the status bar: before it goes "Flipped view" while the footprint is seen from the back. */
    status: HTMLElement,
  ) {
    const configure = (options: ViewerOptions) =>
      void client.request("sharedcopper.viewer.v1.Configure", { surface: "board", ...options }).catch(failed);
    const flip = h("button", { type: "button", className: "chip", "aria-pressed": "false", text: "Flip View" });
    const flipped = h("button", { type: "button", className: "status-toggle", "aria-pressed": "true", hidden: true, text: "Flipped view" });
    for (const b of [flip, flipped]) {
      b.addEventListener("click", () => {
        const on = flip.getAttribute("aria-pressed") !== "true";
        flip.setAttribute("aria-pressed", String(on));
        flipped.hidden = !on;
        configure({ flip: on });
      });
    }
    commandTip(flip, "See the footprint from the back, or turn it to the front again", "fp.flipView", document.body);
    keyed(flip, "fp.flipView");
    attachTooltip(flipped, "You're seeing the footprint from the back. Click to turn it to the front", document.body, "above");
    status.before(flipped);
    const outlines = outlineChips("fp", NO_OUTLINES, (o) => configure({ outlines: o }));
    const labels = labelChips("fp", ALL_LABELS, (o) => configure({ labels: o }));
    host.append(
      h("div", { className: "lib-layer-view lib-layer-group" }, flip, h("h3", { text: "Draw as outlines" }), outlines.el, h("h3", { text: "Labels on copper" }), labels.el),
      this.list,
    );
  }

  /** The layers there are now (a footprint has its own copper and user layers). */
  async refresh() {
    const layers = await this.view.refreshLayers();
    const key = JSON.stringify(layers.map((l) => [l.id, l.name, l.color]));
    if (key !== this.key) {
      this.key = key;
      this.render(layers);
    }
    this.sync();
  }

  /** New graphics go on @a layer. */
  setActive(layer: number) {
    if (layer === this.active) return;
    this.active = layer;
    const l = this.view.layers.find((x) => x.id === layer);
    if (l && !l.visible) this.show(l, true);
    this.sync();
  }

  private show(l: LayerInfo, visible: boolean) {
    l.visible = visible;
    void this.view.setLayerVisible(l.id, visible).catch(this.failed);
    this.sync();
  }

  private render(layers: LayerInfo[]) {
    this.rows.clear();
    this.list.replaceChildren(
      ...GROUPS.flatMap(([title, kind]) => {
        const there = layers.filter((l) => l.kind === kind);
        if (!there.length) return [];
        return [h("div", { className: "lib-layer-group", role: "group", "aria-label": title }, h("h3", { text: title }), ...there.map((l) => this.row(l)))];
      }),
    );
  }

  private row({ id, name, kind, color }: LayerInfo) {
    // (An object without a color of its own is black)
    const swatch = h("span", { className: "swatch", "aria-hidden": "true" });
    if (!(kind === "object" && color.startsWith("#000000"))) swatch.style.background = color.slice(0, 7);
    const eye = h("button", {
      type: "button",
      className: "icon-btn lib-layer-eye",
      "aria-label": `Show ${name}`,
      onclick: () => {
        const l = this.view.layers.find((x) => x.id === id);
        if (l) this.show(l, !l.visible);
      },
    });
    const label = [swatch, h("span", { text: name })];
    const { pick } = this;
    const el =
      kind === "object" || !pick
        ? h("span", { className: "lib-layer-name" }, ...label)
        : h("button", { type: "button", className: "lib-layer-name", "data-layer": String(id), onclick: () => pick(id) }, ...label);
    this.rows.set(id, { eye, name: el });
    return h("div", { className: "lib-layer" }, eye, el);
  }

  private sync() {
    for (const l of this.view.layers) {
      const row = this.rows.get(l.id);
      if (!row) continue;
      if (row.eye.getAttribute("aria-pressed") !== String(l.visible)) {
        row.eye.setAttribute("aria-pressed", String(l.visible));
        row.eye.innerHTML = iconSvg(l.visible ? "eye" : "eyeOff");
      }
      if (row.name instanceof HTMLButtonElement) row.name.setAttribute("aria-pressed", String(l.id === this.active));
    }
  }
}
