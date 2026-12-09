// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The display options of pcbnew's Appearance panel that a project's .kicad_prl keeps: inactive layers
// (normal, dimmed or hidden: pcbnew's high contrast mode), the ratsnest on all or only visible
// layers, the nets left out of the ratsnest (Hide Net in Ratsnest, from an item's right-click menu;
// listed here to show them again), and the object opacities (tracks, vias, pads, zones, images, filled shapes). They draw in
// the core's viewer (sharedcopper.viewer.v1.Configure) and are the user's own: remembered per board in
// the view state, never sent to collaborators.

import type { CoreClient } from "../client";
import type { HighContrastMode, ObjectOpacity, RatsnestMode } from "../protocol";
import { Segmented, Slider } from "./controls";

/** pcbnew's defaults (PCB_DISPLAY_OPTIONS). */
export const DEFAULT_OPACITY: ObjectOpacity = { tracks: 1, vias: 1, pads: 1, zones: 1, images: 1, shapes: 1 };

const OPACITY_LABELS: [keyof ObjectOpacity, string][] = [
  ["tracks", "Tracks"],
  ["vias", "Vias"],
  ["pads", "Pads"],
  ["zones", "Zones"],
  ["images", "Images"],
  ["shapes", "Filled shapes"],
];

export interface DisplaySettings {
  opacity: ObjectOpacity;
  highContrast: HighContrastMode;
  ratsnestMode: RatsnestMode;
  /** Nets left out of the ratsnest, by name, sorted. */
  hiddenNets: string[];
}

export class DisplayPanel {
  private settings: DisplaySettings;
  private readonly contrast: Segmented<HighContrastMode>;
  private readonly ratsnest: Segmented<RatsnestMode>;
  private readonly sliders = new Map<keyof ObjectOpacity, Slider>();
  private readonly hidden = document.createElement("div");

  constructor(
    private readonly core: CoreClient,
    root: HTMLElement,
    initial: Partial<DisplaySettings>,
    private readonly onChange: (s: DisplaySettings) => void,
  ) {
    this.settings = {
      opacity: { ...DEFAULT_OPACITY, ...initial.opacity },
      highContrast: initial.highContrast ?? "normal",
      ratsnestMode: initial.ratsnestMode ?? "all",
      hiddenNets: [...(initial.hiddenNets ?? [])].sort(),
    };
    const sub = (text: string) => {
      const d = document.createElement("div");
      d.className = "dock-subhead";
      d.textContent = text;
      return d;
    };
    this.contrast = new Segmented<HighContrastMode>(
      "Inactive layers",
      [
        ["normal", "Normal"],
        ["dimmed", "Dim"],
        ["hidden", "Hide"],
      ],
      this.settings.highContrast,
      (v) => void this.set({ highContrast: v }),
    );
    this.ratsnest = new Segmented<RatsnestMode>(
      "Ratsnest",
      [
        ["all", "All layers"],
        ["visible", "Visible layers"],
      ],
      this.settings.ratsnestMode,
      (v) => void this.set({ ratsnestMode: v }),
    );
    const sliders = document.createElement("div");
    sliders.className = "sliders";
    for (const [k, label] of OPACITY_LABELS) {
      const s = new Slider(label, this.settings.opacity[k], (v, final) => {
        this.settings.opacity = { ...this.settings.opacity, [k]: v };
        void this.apply({ opacity: this.settings.opacity }, final);
      });
      this.sliders.set(k, s);
      sliders.append(s.el);
    }
    this.hidden.className = "chips hidden-nets";
    this.renderHidden();
    root.replaceChildren(
      sub("Inactive layers"),
      this.contrast.el,
      sub("Ratsnest"),
      this.ratsnest.el,
      this.hidden,
      sub("Opacity"),
      sliders,
    );
  }

  isNetHidden(net: string) {
    return this.settings.hiddenNets.includes(net);
  }

  /** pcbnew's Hide / Show Net in Ratsnest. */
  async setNetHidden(net: string, hidden: boolean) {
    const others = this.settings.hiddenNets.filter((n) => n !== net);
    await this.set({ hiddenNets: hidden ? [...others, net].sort() : others });
  }

  /** The hidden nets, each a chip that shows it again. */
  private renderHidden() {
    const nets = this.settings.hiddenNets;
    this.hidden.hidden = nets.length === 0;
    const label = document.createElement("span");
    label.className = "hidden-nets-label";
    label.textContent = "Hidden:";
    this.hidden.replaceChildren(
      label,
      ...nets.map((net) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "chip";
        b.textContent = `${net} ✕`;
        b.setAttribute("aria-label", `Show net ${net} in the ratsnest`);
        b.addEventListener("click", () => void this.setNetHidden(net, false));
        return b;
      }),
    );
  }

  get current(): DisplaySettings {
    return { ...this.settings, opacity: { ...this.settings.opacity }, hiddenNets: [...this.settings.hiddenNets] };
  }

  /** Draw with the settings (at start, from the view state). */
  async init() {
    await this.core.request("sharedcopper.viewer.v1.Configure", { ...this.settings });
  }

  async set(change: Partial<DisplaySettings>) {
    this.settings = { ...this.settings, ...change };
    if (change.highContrast) this.contrast.set(change.highContrast);
    if (change.ratsnestMode) this.ratsnest.set(change.ratsnestMode);
    if (change.opacity) for (const [k, s] of this.sliders) s.set(this.settings.opacity[k], false, false);
    if (change.hiddenNets) this.renderHidden();
    await this.apply(change, true);
  }

  private async apply(change: Partial<DisplaySettings>, final: boolean) {
    await this.core.request("sharedcopper.viewer.v1.Configure", change);
    if (final) this.onChange(this.current);
  }
}
