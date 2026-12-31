// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The display options of pcbnew's Appearance panel that a project's .kicad_prl keeps: inactive layers
// (normal, dimmed or hidden: pcbnew's high contrast mode), the ratsnest on all or only visible
// layers, the nets and net classes left out of the ratsnest (Hide Net in Ratsnest, from an item's right-click menu
// or the Net Inspector; listed here to show them again), pcbnew's Net colors (all, ratsnest, none), and the object
// opacities (tracks, vias, pads, zones, images, filled shapes), and what is drawn as outlines (pcbnew's Sketch Tracks
// and the others, and its zone display). They draw in
// the core's viewer (sharedcopper.viewer.v1.Configure) and are the user's own: remembered per board in
// the view state, never sent to collaborators.

import type { CoreClient } from "../client";
import type { CommandId } from "../keys/commands";
import { commandTip, keyed } from "../keys/controls";
import type { CopperLabels, GridStyle, HighContrastMode, NetColorMode, ObjectOpacity, Outlines, RatsnestMode } from "../protocol";
import { attachTooltip } from "../tooltip";
import { Segmented, Slider } from "./controls";

/** pcbnew's defaults (PCB_DISPLAY_OPTIONS): fully opaque layers. */
export const DEFAULT_OPACITY: ObjectOpacity = { tracks: 1, vias: 1, pads: 1, zones: 1, images: 1, shapes: 1 };

/** Fully opaque preset (100% on every object layer). */
export const OPAQUE_OPACITY: ObjectOpacity = { ...DEFAULT_OPACITY };

/** Tasteful translucent preset: subtle on pads/vias, moderate on traces, deeper on copper pours. */
export const TRANSLUCENT_OPACITY: ObjectOpacity = {
  tracks: 0.75,
  vias: 0.85,
  pads: 0.9,
  zones: 0.45,
  images: 0.65,
  shapes: 0.6,
};

/** Whether @a current matches @a preset across every object opacity slider. */
export function matchesOpacityPreset(current: ObjectOpacity, preset: ObjectOpacity): boolean {
  return (Object.keys(preset) as (keyof ObjectOpacity)[]).every((k) => Math.abs(current[k] - preset[k]) < 1e-6);
}

const OPACITY_LABELS: [keyof ObjectOpacity, string][] = [
  ["tracks", "Tracks"],
  ["vias", "Vias"],
  ["pads", "Pads"],
  ["zones", "Zones"],
  ["images", "Images"],
  ["shapes", "Filled shapes"],
];

/** pcbnew's: everything filled. */
export const NO_OUTLINES: Outlines = { tracks: false, vias: false, pads: false, graphics: false, text: false };

/** pcbnew's: everything written. */
export const ALL_LABELS: CopperLabels = { padNumbers: true, padNets: true, trackNets: true };

/** Chips that each turn something on or off: its name, its label, its tooltip, and its command. */
class ToggleChips<K extends string> {
  readonly el = document.createElement("div");
  private readonly chips = new Map<K, HTMLButtonElement>();

  constructor(
    name: string,
    label: string,
    kinds: readonly [K, string, string, CommandId][],
    private shown: Record<K, boolean>,
    private readonly onChange: (o: Record<K, boolean>) => void,
  ) {
    this.el.className = `chips ${name}`;
    this.el.setAttribute("role", "group");
    this.el.setAttribute("aria-label", label);
    for (const [kind, textContent, tip, command] of kinds) {
      const b = Object.assign(document.createElement("button"), { type: "button", className: "chip", textContent });
      b.addEventListener("click", () => {
        this.set({ ...this.shown, [kind]: !this.shown[kind] });
        this.onChange(this.shown);
      });
      commandTip(b, tip, command, document.body);
      keyed(b, command);
      this.chips.set(kind, b);
      this.el.append(b);
    }
    this.set(shown);
  }

  set(o: Record<K, boolean>) {
    this.shown = o;
    for (const [kind, b] of this.chips) b.setAttribute("aria-pressed", String(o[kind]));
  }
}

/** Chips for what is drawn as outlines. (A footprint has no tracks or vias) */
export const outlineChips = (editor: "board" | "fp", shown: Outlines, onChange: (o: Outlines) => void) =>
  new ToggleChips<keyof Outlines>(
    "outline-chips",
    "Draw as outlines",
    editor === "board"
      ? [
          ["tracks", "Tracks", "Draw tracks as outlines", "board.outlines.tracks"],
          ["vias", "Vias", "Draw vias as outlines", "board.outlines.vias"],
          ["pads", "Pads", "Draw pads as outlines", "board.outlines.pads"],
          ["graphics", "Graphics", "Draw graphics as outlines", "board.outlines.graphics"],
          ["text", "Text", "Draw text as outlines", "board.outlines.text"],
        ]
      : [
          ["pads", "Pads", "Draw pads as outlines", "fp.outlines.pads"],
          ["graphics", "Graphics", "Draw graphics as outlines", "fp.outlines.graphics"],
          ["text", "Text", "Draw text as outlines", "fp.outlines.text"],
        ],
    { ...shown },
    (o) => onChange(o as Outlines),
  );

/** Chips for what is written on the copper. (A footprint has no nets) */
export const labelChips = (editor: "board" | "fp", shown: CopperLabels, onChange: (o: CopperLabels) => void) =>
  new ToggleChips<keyof CopperLabels>(
    "label-chips",
    "Labels on copper",
    editor === "board"
      ? [
          ["padNumbers", "Pad numbers", "Show pad numbers", "board.labels.padNumbers"],
          ["padNets", "Nets on pads", "Show net names on pads", "board.labels.padNets"],
          ["trackNets", "Nets on tracks", "Show net names on tracks", "board.labels.trackNets"],
        ]
      : [["padNumbers", "Pad numbers", "Show pad numbers", "fp.labels.padNumbers"]],
    { ...shown },
    (o) => onChange(o as CopperLabels),
  );

export interface DisplaySettings {
  /** (the grid itself, and whether it shows, is the page's: SetGrid) */
  gridStyle: GridStyle;
  outlines: Outlines;
  labels: CopperLabels;
  zoneFills: boolean;
  opacity: ObjectOpacity;
  highContrast: HighContrastMode;
  ratsnestMode: RatsnestMode;
  /** Nets left out of the ratsnest, by name, sorted. */
  hiddenNets: string[];
  /** Net classes hidden in the ratsnest (.kicad_prl's hidden_netclasses): their nets are in hiddenNets. */
  hiddenNetclasses: string[];
  netColorMode: NetColorMode;
}

export class DisplayPanel {
  private settings: DisplaySettings;
  private readonly contrast: Segmented<HighContrastMode>;
  private readonly ratsnest: Segmented<RatsnestMode>;
  private readonly netColors: Segmented<NetColorMode>;
  private readonly outlines: ReturnType<typeof outlineChips>;
  private readonly labels: ReturnType<typeof labelChips>;
  private readonly grid: Segmented<GridStyle>;
  private readonly zones: Segmented<"fills" | "outlines">;
  private readonly sliders = new Map<keyof ObjectOpacity, Slider>();
  private readonly opaqueBtn: HTMLButtonElement;
  private readonly translucentBtn: HTMLButtonElement;
  private readonly hidden = document.createElement("div");

  constructor(
    private readonly core: CoreClient,
    root: HTMLElement,
    initial: Partial<DisplaySettings>,
    private readonly onChange: (s: DisplaySettings) => void,
    /** The nets of a net class (showing a hidden class shows them). */
    private readonly netsOfClass: (netclass: string) => Promise<string[]>,
  ) {
    this.settings = {
      gridStyle: initial.gridStyle ?? "off",
      outlines: { ...NO_OUTLINES, ...initial.outlines },
      labels: { ...ALL_LABELS, ...initial.labels },
      zoneFills: initial.zoneFills ?? true,
      opacity: { ...DEFAULT_OPACITY, ...initial.opacity },
      highContrast: initial.highContrast ?? "normal",
      ratsnestMode: initial.ratsnestMode ?? "all",
      hiddenNets: [...(initial.hiddenNets ?? [])].sort(),
      hiddenNetclasses: [...(initial.hiddenNetclasses ?? [])].sort(),
      // (pcbnew's default: PCB_DISPLAY_OPTIONS' m_NetColorMode)
      netColorMode: initial.netColorMode ?? "ratsnest",
    };
    const sub = (text: string) => {
      const d = document.createElement("div");
      d.className = "dock-subhead";
      d.textContent = text;
      return d;
    };
    /** A choice under its heading, which shows its key. */
    const choice = (text: string, control: HTMLElement, command: CommandId) => {
      const at = sub(text);
      keyed(control, command, { at });
      return [at, control];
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
        ["selected", "Selected"],
      ],
      this.settings.ratsnestMode,
      (v) => void this.set({ ratsnestMode: v }),
    );
    this.netColors = new Segmented<NetColorMode>(
      "Net colors",
      [
        ["all", "All"],
        ["ratsnest", "Ratsnest"],
        ["off", "None"],
      ],
      this.settings.netColorMode,
      (v) => void this.set({ netColorMode: v }),
    );
    this.grid = new Segmented<GridStyle>(
      "Grid",
      [
        ["off", "Off"],
        ["dots", "Dots"],
        ["lines", "Lines"],
        ["crosses", "Crosses"],
      ],
      this.settings.gridStyle,
      (v) => void this.set({ gridStyle: v }),
    );
    this.outlines = outlineChips("board", this.settings.outlines, (outlines) => void this.set({ outlines }));
    this.labels = labelChips("board", this.settings.labels, (labels) => void this.set({ labels }));
    this.zones = new Segmented<"fills" | "outlines">(
      "Zones",
      [
        ["fills", "Filled"],
        ["outlines", "Outlines"],
      ],
      this.settings.zoneFills ? "fills" : "outlines",
      (v) => void this.set({ zoneFills: v === "fills" }),
    );
    const presets = document.createElement("div");
    presets.className = "opacity-presets";
    presets.setAttribute("role", "group");
    presets.setAttribute("aria-label", "Opacity presets");
    const presetBtn = (id: string, text: string, title: string, values: ObjectOpacity) => {
      const b = document.createElement("button");
      b.type = "button";
      b.id = id;
      b.textContent = text;
      attachTooltip(b, title, document.body);
      b.addEventListener("click", () => void this.set({ opacity: { ...values } }));
      return b;
    };
    this.opaqueBtn = presetBtn("opacity-opaque", "Opaque", "Fully opaque layers (100%)", OPAQUE_OPACITY);
    this.translucentBtn = presetBtn(
      "opacity-translucent",
      "Translucent",
      "Translucent layers (90% pads, 85% vias, 75% tracks, 45% zones)",
      TRANSLUCENT_OPACITY,
    );
    presets.append(this.opaqueBtn, this.translucentBtn);
    const opacity = sub("Opacity");
    keyed(presets, "board.opacityPreset");

    const sliders = document.createElement("div");
    sliders.className = "sliders";
    for (const [k, label] of OPACITY_LABELS) {
      const s = new Slider(label, this.settings.opacity[k], (v, final) => {
        this.settings.opacity = { ...this.settings.opacity, [k]: v };
        this.syncOpacityPresets();
        void this.apply({ opacity: this.settings.opacity }, final);
      });
      this.sliders.set(k, s);
      sliders.append(s.el);
    }
    sliders.setAttribute("role", "group");
    sliders.setAttribute("aria-label", "Opacity");
    keyed(sliders, "board.opacityDown", {
      back: "board.opacityUp",
      at: opacity,
      run: (down) => {
        const step = (v: number) => Math.min(1, Math.max(0, Math.round(v * 10 - down) / 10));
        const values = Object.fromEntries(Object.entries(this.settings.opacity).map(([k, v]) => [k, step(v)])) as unknown as ObjectOpacity;
        void this.set({ opacity: values });
        const [first, ...rest] = Object.values(values) as number[];
        return rest.every((v) => v === first) ? `${Math.round(first * 100)}%` : down > 0 ? "10% less" : "10% more";
      },
    });
    this.syncOpacityPresets();
    this.hidden.className = "chips hidden-nets";
    this.hidden.setAttribute("role", "group");
    this.hidden.setAttribute("aria-label", "Hidden in the ratsnest");
    this.renderHidden();
    root.replaceChildren(
      ...choice("Inactive layers", this.contrast.el, "board.inactiveLayers"),
      ...choice("Ratsnest", this.ratsnest.el, "board.ratsnest"),
      this.hidden,
      ...choice("Net colors", this.netColors.el, "board.netColors"),
      ...choice("Grid", this.grid.el, "board.gridStyle"),
      sub("Draw as outlines"),
      this.outlines.el,
      sub("Labels on copper"),
      this.labels.el,
      ...choice("Zones", this.zones.el, "board.zoneDisplay"),
      opacity,
      presets,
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

  /** pcbnew's Hide Other Nets: every net but @a net hidden in the ratsnest. */
  async hideOthers(net: string, all: string[]) {
    await this.set({ hiddenNets: all.filter((n) => n !== net).sort() });
  }

  /** pcbnew's Show All Nets: no net or net class hidden. */
  async showAll() {
    await this.set({ hiddenNets: [], hiddenNetclasses: [] });
  }

  isClassHidden(netclass: string) {
    return this.settings.hiddenNetclasses.includes(netclass);
  }

  /** pcbnew's net class visibility (APPEARANCE_CONTROLS::showNetclass): every net of the class hidden or shown in
   *  the ratsnest, and the class remembered as hidden. */
  async setClassHidden(netclass: string, hidden: boolean) {
    const nets = await this.netsOfClass(netclass);
    const set = new Set(this.settings.hiddenNets);
    for (const n of nets) {
      if (hidden) set.add(n);
      else set.delete(n);
    }
    const others = this.settings.hiddenNetclasses.filter((c) => c !== netclass);
    await this.set({ hiddenNets: [...set].sort(), hiddenNetclasses: hidden ? [...others, netclass].sort() : others });
  }

  /** The hidden net classes and nets, each a chip that shows it again. */
  private renderHidden() {
    const nets = this.settings.hiddenNets;
    const classes = this.settings.hiddenNetclasses;
    this.hidden.hidden = nets.length === 0 && classes.length === 0;
    const label = document.createElement("span");
    label.className = "hidden-nets-label";
    label.textContent = "Hidden:";
    label.setAttribute("aria-hidden", "true");
    const all = document.createElement("button");
    all.type = "button";
    all.className = "chip";
    all.textContent = "Show all";
    all.setAttribute("aria-label", "Show all nets in the ratsnest");
    all.addEventListener("click", () => void this.showAll());
    this.hidden.replaceChildren(
      label,
      ...classes.map((netclass) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "chip";
        b.textContent = `Class ${netclass} ✕`;
        b.setAttribute("aria-label", `Show net class ${netclass} in the ratsnest`);
        b.addEventListener("click", () => void this.setClassHidden(netclass, false));
        return b;
      }),
      ...nets.map((net) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "chip";
        b.textContent = `${net} ✕`;
        b.setAttribute("aria-label", `Show net ${net} in the ratsnest`);
        b.addEventListener("click", () => void this.setNetHidden(net, false));
        return b;
      }),
      ...(nets.length + classes.length > 1 ? [all] : []),
    );
  }

  get current(): DisplaySettings {
    return {
      ...this.settings,
      opacity: { ...this.settings.opacity },
      hiddenNets: [...this.settings.hiddenNets],
      hiddenNetclasses: [...this.settings.hiddenNetclasses],
    };
  }

  /** Draw with the settings (at start, from the view state). */
  async init() {
    const { hiddenNetclasses: _, ...viewer } = this.settings;
    await this.core.request("sharedcopper.viewer.v1.Configure", viewer);
  }

  async set(change: Partial<DisplaySettings>) {
    this.settings = { ...this.settings, ...change };
    if (change.highContrast) this.contrast.set(change.highContrast);
    if (change.ratsnestMode) this.ratsnest.set(change.ratsnestMode);
    if (change.netColorMode) this.netColors.set(change.netColorMode);
    if (change.gridStyle) this.grid.set(change.gridStyle);
    if (change.outlines) this.outlines.set(change.outlines);
    if (change.labels) this.labels.set(change.labels);
    if (change.zoneFills !== undefined) this.zones.set(change.zoneFills ? "fills" : "outlines");
    if (change.opacity) {
      for (const [k, s] of this.sliders) s.set(this.settings.opacity[k], false, false);
      this.syncOpacityPresets();
    }
    if (change.hiddenNets || change.hiddenNetclasses) this.renderHidden();
    await this.apply(change, true);
  }

  private syncOpacityPresets() {
    this.opaqueBtn.setAttribute("aria-pressed", String(matchesOpacityPreset(this.settings.opacity, OPAQUE_OPACITY)));
    this.translucentBtn.setAttribute("aria-pressed", String(matchesOpacityPreset(this.settings.opacity, TRANSLUCENT_OPACITY)));
  }

  private async apply(change: Partial<DisplaySettings>, final: boolean) {
    const { hiddenNetclasses: _, ...viewer } = change;
    if (Object.keys(viewer).length) await this.core.request("sharedcopper.viewer.v1.Configure", viewer);
    if (final) this.onChange(this.current);
  }
}
