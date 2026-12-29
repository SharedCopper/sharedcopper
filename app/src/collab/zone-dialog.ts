// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Copper Zone Properties (PANEL_ZONE_PROPERTIES) and Rule Area Properties
// (DIALOG_RULE_AREA_PROPERTIES) in one dialog, on KiCad's zone settings in the core
// (core-harness/src/zones.h). Opened by Properties… (E) on a zone, by Duplicate Zone onto Layer…, and by
// the Copper Zones card's All Settings… (the selected zone's, or the next new one's). The card keeps the
// settings used most; this has all of them. The limits are checked by the core, whose error keeps the
// dialog open. A copper thieving zone's stamps (pcbnew has them in its Properties panel) and a rule area's
// Placement tab (whose footprints it places) are here too.

import type { CoreClient } from "../client";
import type { ZonePlacementType, ZoneSettings } from "../protocol";
import { Entry, fieldset, row, Segmented, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import { PopupMenu } from "./menu";

export interface ZoneDialogDeps {
  client: CoreClient;
  /** The board's copper layers, front to back. */
  layers(settings: ZoneSettings): { id: number; name: string }[];
  /** A footprint's rule areas place no footprints. */
  footprintEditor?: boolean;
}

/** What OK does: "" when done, or the error the dialog shows (it stays open). */
type Submit = (settings: ZoneSettings) => Promise<string>;

type Pads = "solid" | "thermal" | "pth" | "none";
type Corner = NonNullable<ZoneSettings["cornerSmoothing"]>;
type Islands = NonNullable<ZoneSettings["islandRemoval"]>;
type Border = "none" | "edge" | "full";
type Level = "0" | "1" | "2" | "3";
type Keepout = NonNullable<ZoneSettings["keepout"]>;
type Pattern = "dots" | "squares" | "hatch";
type Placement = "none" | Exclude<ZonePlacementType, "block">;

/** What a rule area can place the footprints of, as the dialog calls it. */
const SOURCES: Record<Exclude<Placement, "none">, string> = { sheet: "sheet", class: "component class", group: "group" };

/** What the dialog says when the board has none of them. */
const NO_SOURCES: Record<Exclude<Placement, "none">, string> = {
  sheet: "No footprints belong to a schematic sheet.",
  class: "The board has no component classes.",
  group: "No footprints belong to a named group.",
};

const KEEPOUTS: [keyof Keepout, string][] = [
  ["tracks", "Tracks"],
  ["vias", "Vias"],
  ["pads", "Pads"],
  ["zoneFills", "Zone fills"],
  ["footprints", "Footprints"],
];

const labelled = (label: string, control: HTMLElement) => {
  const wrap = document.createElement("div");
  wrap.className = "entry";
  wrap.append(Object.assign(document.createElement("span"), { className: "tg-label", textContent: label }), control);
  return wrap;
};

/** Chips, any number of them on. */
class Chips {
  readonly el: HTMLDivElement;
  on = new Set<string>();

  constructor(label: string, private readonly single: () => boolean = () => false) {
    this.el = document.createElement("div");
    this.el.className = "chips";
    this.el.setAttribute("role", "group");
    this.el.setAttribute("aria-label", label);
  }

  show(options: [string, string][], on: Iterable<string>) {
    this.on = new Set(on);
    this.el.replaceChildren(
      ...options.map(([id, text]) => {
        const b = Object.assign(document.createElement("button"), { type: "button", className: "chip", textContent: text });
        b.setAttribute("role", "checkbox");
        b.dataset.value = id;
        b.addEventListener("click", () => {
          if (this.single()) this.on = new Set([id]);
          else if (!this.on.delete(id)) this.on.add(id);
          this.sync();
        });
        return b;
      }),
    );
    this.sync();
  }

  private sync() {
    for (const b of this.el.children as Iterable<HTMLElement>) b.setAttribute("aria-checked", String(this.on.has(b.dataset.value!)));
  }
}

export class ZonePropertiesDialog {
  private readonly shell: DialogShell;
  private readonly title: HTMLElement;
  private readonly menu: PopupMenu;
  private readonly net: HTMLButtonElement;
  private readonly name: HTMLInputElement;
  private readonly nameLabel: HTMLLabelElement;
  private readonly locked = new Switch("Locked", false);
  private readonly layers = new Chips("Layers", () => this.thieving);
  private readonly keepout = new Chips("Keep out");
  private readonly clearance = new Entry("Clearance", "length", 0);
  private readonly minWidth = new Entry("Minimum width", "length", 0);
  private readonly pads: Segmented<Pads>;
  private readonly thermalGap = new Entry("Thermal relief gap", "length", 0);
  private readonly spokeWidth = new Entry("Thermal spoke width", "length", 0);
  private readonly corner: Segmented<Corner>;
  private readonly radius = new Entry("Radius", "length", 0);
  private readonly islands: Segmented<Islands>;
  private readonly islandsNote: HTMLDivElement;
  private readonly minArea = new Entry("Area limit", "number", 0, { unit: "mm²" });
  private readonly fill: Segmented<"solid" | "hatch">;
  private readonly hatchWidth = new Entry("Hatch width", "length", 0);
  private readonly hatchGap = new Entry("Hatch gap", "length", 0);
  private readonly hatchAngle = new Entry("Orientation", "angle", 0);
  private readonly smoothing: Segmented<Level>;
  private readonly smoothAmount = new Entry("Smoothing amount (0–1)", "number", 0);
  private readonly hatchGroup: HTMLDivElement;
  private readonly offsets: HTMLDivElement;
  private offsetEntries: { layer: number; x: Entry; y: Entry }[] = [];
  private readonly border: Segmented<Border>;
  private readonly pitch = new Entry("Outline hatch pitch", "length", 0);
  private readonly pattern: Segmented<Pattern>;
  private readonly stampSize = new Entry("Element size", "length", 0);
  private readonly stampGap = new Entry("Gap", "length", 0);
  private readonly stampLine = new Entry("Line width", "length", 0);
  private readonly stagger = new Switch("Stagger rows", false);
  private readonly stampAngle = new Entry("Orientation", "angle", 0);
  private readonly placement: Segmented<Placement>;
  private readonly source: HTMLButtonElement;
  private readonly placementGroup: HTMLElement;
  private readonly sourceRow: HTMLDivElement;
  private readonly placementNote: HTMLDivElement;
  /** What each kind of zone has: a copper zone's groups, its and a thieving zone's, a thieving zone's, a rule area's. */
  private readonly copperOnly: HTMLElement[];
  private readonly filledOnly: HTMLElement[];
  private readonly thievingOnly: HTMLElement[];
  private readonly ruleOnly: HTMLElement[];
  /** The sheets, component classes and groups of the board, and the one chosen of each. */
  private sources: Record<Exclude<Placement, "none">, string[]> = { sheet: [], class: [], group: [] };
  private chosen: Record<Exclude<Placement, "none">, string> = { sheet: "", class: "", group: "" };
  private nets: string[] = [];
  private netName = "";
  private settings: ZoneSettings = {};
  private submit: Submit | null = null;

  constructor(private readonly deps: ZoneDialogDeps) {
    this.shell = new DialogShell("zone-props", "Copper Zone Properties", "OK", () => this.ok(), "zones");
    this.shell.dialog.classList.add("zone-dialog");
    this.title = this.shell.dialog.querySelector("h3")!;
    const menuHost = document.createElement("div");
    menuHost.className = "tg-menu-host";
    this.shell.dialog.append(menuHost);
    this.menu = new PopupMenu(menuHost);

    const changed = () => this.sync();
    this.net = this.netChooser();
    this.name = Object.assign(document.createElement("input"), { id: "zone-props-name", type: "text", autocomplete: "off", spellcheck: false });
    this.nameLabel = Object.assign(document.createElement("label"), { htmlFor: "zone-props-name", textContent: "Zone name" });
    const nameBox = document.createElement("div");
    nameBox.className = "entry-box";
    nameBox.append(this.name);
    const nameEntry = document.createElement("div");
    nameEntry.className = "entry";
    nameEntry.append(this.nameLabel, nameBox);

    this.pads = new Segmented(
      "Pad connections",
      [["solid", "Solid"], ["thermal", "Thermal reliefs"], ["pth", "Reliefs for PTH"], ["none", "None"]],
      "thermal",
      changed,
    );
    this.corner = new Segmented("Corner smoothing", [["none", "None"], ["chamfer", "Chamfer"], ["fillet", "Fillet"]], "none", changed);
    this.islands = new Segmented("Remove islands", [["always", "Always"], ["never", "Never"], ["area", "Below area limit"]], "always", changed);
    this.islandsNote = Object.assign(document.createElement("div"), {
      className: "dlg-note",
      textContent: "A zone with no net is an isolated island: its copper is always kept.",
    });
    this.fill = new Segmented("Fill", [["solid", "Solid"], ["hatch", "Hatched"]], "solid", changed);
    this.smoothing = new Segmented("Smoothing effort", [["0", "None"], ["1", "Chamfer"], ["2", "Round"], ["3", "Round, finer"]], "0", changed);
    this.border = new Segmented("Outline display", [["none", "Line"], ["edge", "Hatched"], ["full", "Fully hatched"]], "edge");
    this.offsets = document.createElement("div");
    this.offsets.className = "zone-offsets";
    this.hatchGroup = document.createElement("div");
    this.hatchGroup.className = "dlg-stack";
    this.hatchGroup.append(
      row(this.hatchWidth.el, this.hatchGap.el, this.hatchAngle.el),
      row(labelled("Smoothing effort", this.smoothing.el), this.smoothAmount.el),
      labelled("Hatch offsets", this.offsets),
    );

    this.pattern = new Segmented("Pattern", [["dots", "Dots"], ["squares", "Squares"], ["hatch", "Hatch"]], "dots", changed);
    this.placement = new Segmented(
      "Place footprints of",
      [["none", "No placement"], ["sheet", "Sheet"], ["class", "Component class"], ["group", "Group"]],
      "none",
      changed,
    );
    this.source = this.sourceChooser();
    this.sourceRow = row(this.source) as HTMLDivElement;
    this.placementNote = Object.assign(document.createElement("div"), { className: "dlg-note" });

    const netRow = row(labelled("Net", this.net));
    const keepoutRow = labelled("Keep out", this.keepout.el);
    const padsEntry = labelled("Pad connections", this.pads.el);
    const reliefs = row(this.thermalGap.el, this.spokeWidth.el);
    const clearances = fieldset("Clearances & Pad Connections", row(this.clearance.el, this.minWidth.el), padsEntry, reliefs);
    const shape = fieldset("Corners & Islands", row(labelled("Corner smoothing", this.corner.el), this.radius.el),
      row(labelled("Remove islands", this.islands.el), this.minArea.el), this.islandsNote);
    const fill = fieldset("Fill", this.fill.el, this.hatchGroup);
    const stamps = fieldset("Thieving Pattern", row(this.pattern.el, this.stagger.el), row(this.stampSize.el, this.stampLine.el),
      row(this.stampGap.el, this.stampAngle.el));
    const placement = (this.placementGroup = fieldset("Placement", this.placement.el, this.sourceRow, this.placementNote));
    this.copperOnly = [netRow, padsEntry, reliefs, shape, fill];
    this.filledOnly = [clearances];
    this.thievingOnly = [stamps];
    this.ruleOnly = [keepoutRow, placement];
    this.shell.body.append(
      netRow,
      row(nameEntry, this.locked.el),
      labelled("Layers", this.layers.el),
      keepoutRow,
      placement,
      clearances,
      stamps,
      shape,
      fill,
      fieldset("Outline", row(labelled("Outline display", this.border.el), this.pitch.el)),
    );
  }

  /** A copper thieving zone: no net, pads or fill style of its own, and one layer. */
  private get thieving() {
    return this.settings.fillMode === "thieving" && !this.settings.ruleArea;
  }

  get shown() {
    return this.shell.dialog.open;
  }

  close() {
    this.shell.dialog.close("cancel");
  }

  /**
   * The dialog on @a settings until @a submit takes what OK reads (true) or Cancel (false). @a title: the
   * action it is open for, if not the zone's properties. @a lead: that action's own controls, above the rest.
   */
  async ask(settings: ZoneSettings, submit: Submit, title?: string, lead?: HTMLElement): Promise<boolean> {
    const { nets } = await this.deps.client.request("sharedcopper.board.v1.Nets", {});
    this.nets = nets.map((n) => (n.code ? n.name : ""));
    if (settings.ruleArea) {
      const s = await this.deps.client.request("sharedcopper.zone.v1.PlacementSources", {});
      const some = (names: string[] | undefined) => (names ?? []).filter(Boolean);
      this.sources = { sheet: some(s.sheets), class: some(s.classes), group: some(s.groups) };
    }
    this.settings = settings;
    const s = settings;
    const rule = !!s.ruleArea;
    this.title.textContent = title ?? (rule ? "Rule Area Properties" : this.thieving ? "Copper Thieving Zone Properties" : "Copper Zone Properties");
    this.nameLabel.textContent = rule ? "Area name" : "Zone name";
    for (const el of this.copperOnly) el.hidden = rule || this.thieving;
    for (const el of this.filledOnly) el.hidden = rule;
    for (const el of this.thievingOnly) el.hidden = !this.thieving;
    for (const el of this.ruleOnly) el.hidden = !rule;
    this.placementGroup.hidden = !rule || !!this.deps.footprintEditor;

    this.netName = s.net ?? "";
    this.name.value = s.name ?? "";
    this.locked.set(!!s.locked);
    this.layers.show(
      this.deps.layers(this.settings).map((l) => [String(l.id), l.name]),
      (s.layers ?? []).map(String),
    );
    this.keepout.show(KEEPOUTS, KEEPOUTS.filter(([k]) => s.keepout?.[k]).map(([k]) => k));
    this.clearance.setValue(s.clearance ?? 0);
    this.minWidth.setValue(s.minWidth ?? 0);
    this.pads.set(s.padConnection === "inherited" ? "thermal" : (s.padConnection ?? "thermal"));
    this.thermalGap.setValue(s.thermalGap ?? 0);
    this.spokeWidth.setValue(s.thermalSpokeWidth ?? 0);
    this.corner.set(s.cornerSmoothing ?? "none");
    this.radius.setValue(s.cornerRadius ?? 0);
    this.islands.set(s.islandRemoval ?? "always");
    this.minArea.setValue((s.minIslandArea ?? 0) / 1e12);
    this.fill.set(s.fillMode === "hatch" ? "hatch" : "solid");
    this.hatchWidth.setValue(s.hatchThickness ?? 0);
    this.hatchGap.setValue(s.hatchGap ?? 0);
    this.hatchAngle.setValue(s.hatchOrientation ?? 0);
    this.smoothing.set(String(s.hatchSmoothingLevel ?? 0) as Level);
    this.smoothAmount.setValue(s.hatchSmoothingValue ?? 0);
    this.border.set(s.borderStyle === "invisible" ? "none" : (s.borderStyle ?? "edge"));
    this.pitch.setValue(s.borderPitch ?? 0);
    this.showOffsets(s.hatchOffsets ?? []);

    const t = s.thieving ?? {};
    this.pattern.set(t.pattern ?? "dots");
    this.stampSize.setValue(t.elementSize ?? 0);
    this.stampGap.setValue(t.gap ?? 0);
    this.stampLine.setValue(t.lineWidth ?? 0);
    this.stagger.set(!!t.stagger);
    this.stampAngle.setValue(t.orientation ?? 0);

    const p = s.placement ?? {};
    const type = p.sourceType === "block" ? undefined : p.sourceType;
    this.chosen = { sheet: "", class: "", group: "" };
    if (type) this.chosen[type] = p.source ?? "";
    this.placement.set(p.enabled && type ? type : "none");

    this.submit = submit;
    this.sync();
    if (lead) this.shell.body.prepend(lead);
    this.shell.ok.textContent = lead ? "Create" : "OK";
    const closed = this.shell.closed();
    this.shell.open();
    const how = await closed;
    lead?.remove();
    this.submit = null;
    return how === "ok";
  }

  /** What applies to what is chosen (the dialog's OnUpdateUI handlers). */
  private sync() {
    this.net.textContent = this.netName || "<no net>";
    this.net.setAttribute("aria-label", `Net: ${this.net.textContent}`);
    // (the thermal gap and spoke width always apply: a pad or footprint may ask for reliefs the zone doesn't)
    const corner = this.corner.get();
    this.radius.disabled = corner === "none";
    this.radius.setLabel(corner === "chamfer" ? "Chamfer distance" : "Fillet radius");
    const noNet = !this.netName;
    for (const v of ["always", "never", "area"] as const) this.islands.disable(v, noNet && v !== "never");
    if (noNet) this.islands.set("never");
    this.islandsNote.hidden = !noNet;
    this.minArea.disabled = this.islands.get() !== "area";
    this.hatchGroup.hidden = this.fill.get() !== "hatch";
    this.smoothAmount.disabled = this.smoothing.get() === "0";

    // (a dot's or square's size, a hatch's line: pcbnew's Properties panel)
    const hatched = this.pattern.get() === "hatch";
    this.stampSize.disabled = hatched;
    this.stampLine.disabled = !hatched;
    this.stagger.el.disabled = hatched;

    const place = this.placement.get();
    const linked = this.placementLinked;
    for (const el of [this.placement.el, this.sourceRow]) el.hidden = linked;
    this.sourceRow.hidden ||= place === "none";
    this.placementNote.hidden = !linked && place === "none";
    if (linked) this.placementNote.textContent = "Linked to a design block's layout. SharedCopper keeps this link unchanged.";
    else if (place !== "none") {
      const what = SOURCES[place];
      const name = this.chosen[place];
      const known = this.sources[place].includes(name);
      this.source.textContent = !name ? `Choose a ${what}` : known ? name : `Not found on board: ${name}`;
      this.source.setAttribute("aria-label", `${what[0].toUpperCase()}${what.slice(1)}: ${this.source.textContent}`);
      this.source.disabled = !this.sources[place].length;
      this.placementNote.textContent = this.sources[place].length
        ? `KiCad's Repeat Layout uses this area for the ${what}'s footprints.`
        : NO_SOURCES[place];
    }
  }

  /** The area holds a design block's layout: pcbnew's dialog has no choice for it, so it stays. */
  private get placementLinked() {
    return !!this.settings.placement?.enabled && this.settings.placement.sourceType === "block";
  }

  /** The layers whose hatch is moved, each with its offset; a button adds one for a layer without. */
  private showOffsets(offsets: { layer: number; x: number; y: number }[]) {
    const names = new Map(this.deps.layers(this.settings).map((l) => [l.id, l.name]));
    this.offsetEntries = [];
    const rows = offsets.map((o) => {
      const layer = names.get(o.layer) ?? String(o.layer);
      const x = new Entry("X offset", "length", o.x);
      const y = new Entry("Y offset", "length", o.y);
      x.input.setAttribute("aria-label", `${layer} X offset`);
      y.input.setAttribute("aria-label", `${layer} Y offset`);
      this.offsetEntries.push({ layer: o.layer, x, y });
      const remove = Object.assign(document.createElement("button"), { type: "button", textContent: "Remove" });
      remove.setAttribute("aria-label", `Remove the offset on ${layer}`);
      remove.addEventListener("click", () => this.showOffsets(this.readOffsets().filter((r) => r.layer !== o.layer)));
      const r = row(Object.assign(document.createElement("span"), { className: "zone-offset-layer", textContent: layer }), x.el, y.el, remove);
      r.dataset.layer = String(o.layer);
      return r;
    });
    const add = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn", textContent: "Add layer offset" });
    add.dataset.action = "add-offset";
    add.setAttribute("aria-haspopup", "menu");
    const free = this.deps.layers(this.settings).filter((l) => !offsets.some((o) => o.layer === l.id));
    add.disabled = !free.length;
    add.addEventListener("click", () => {
      const r = add.getBoundingClientRect();
      this.menu.open({
        at: { x: r.left, y: r.bottom },
        label: "Layer",
        items: free.map((l) => ({ id: String(l.id), label: l.name })),
        returnFocus: add,
        onChoose: (id) => this.showOffsets([...this.readOffsets(), { layer: Number(id), x: 0, y: 0 }]),
      });
    });
    this.offsets.replaceChildren(...rows, add);
  }

  private readOffsets() {
    return this.offsetEntries.map((o) => ({ layer: o.layer, x: o.x.value() ?? 0, y: o.y.value() ?? 0 }));
  }

  /** The settings, or the error the dialog shows. */
  private read(): ZoneSettings | string {
    const layers = [...this.layers.on].map(Number);
    if (!layers.length) return "Select at least one layer.";
    const pitch = this.pitch.value();
    if (pitch === null) return "Enter the outline hatch pitch as a length.";
    const order = this.deps.layers(this.settings).map((l) => l.id);
    const common: ZoneSettings = {
      name: this.name.value,
      locked: this.locked.get(),
      layers: layers.sort((a, b) => order.indexOf(a) - order.indexOf(b)),
      borderStyle: this.settings.borderStyle === "invisible" && this.border.get() === "none" ? "invisible" : this.border.get(),
      borderPitch: pitch,
    };
    if (this.settings.ruleArea) {
      const place = this.placement.get();
      if (!this.placementLinked && place !== "none" && !this.chosen[place]) return this.sources[place].length ? `Choose a ${SOURCES[place]}, or No placement.` : `${NO_SOURCES[place]} Choose another source, or No placement.`;
      return {
        ...common,
        ruleArea: true,
        keepout: Object.fromEntries(KEEPOUTS.map(([k]) => [k, this.keepout.on.has(k)])) as Keepout,
        ...(this.placementLinked
          ? {}
          : { placement: place === "none" ? { enabled: false } : { enabled: true, sourceType: place, source: this.chosen[place] } }),
      };
    }

    const sizes = [this.clearance, this.minWidth, this.thermalGap, this.spokeWidth, this.radius, this.hatchWidth, this.hatchGap];
    const lengths = sizes.map((e) => e.value());
    const wrong = lengths.findIndex((v) => v === null || v < 0);
    if (wrong >= 0) return `${sizes[wrong].label} must be 0 or greater (in mm, mil, in, or µm).`;
    const [clearance, minWidth, thermalGap, thermalSpokeWidth, cornerRadius, hatchThickness, hatchGap] = lengths as number[];
    if (this.thieving) {
      const [elementSize, gap, lineWidth] = [this.stampSize, this.stampGap, this.stampLine].map((e) => e.value());
      // (a hatch has no element size, dots and squares no line width: those stay as they are)
      const pattern = this.pattern.get();
      for (const [entry, v] of [pattern === "hatch" ? ([this.stampLine, lineWidth] as const) : ([this.stampSize, elementSize] as const), [this.stampGap, gap] as const])
        if (v === null || v <= 0) return `${entry.label} must be greater than 0 (in mm, mil, in, or µm).`;
      const orientation = this.stampAngle.value();
      if (orientation === null) return "Enter the orientation as an angle in degrees.";
      return {
        ...common,
        clearance,
        minWidth,
        fillMode: "thieving",
        thieving: {
          ...this.settings.thieving,
          pattern,
          gap: gap!,
          ...(pattern === "hatch" ? { lineWidth: lineWidth! } : { elementSize: elementSize!, stagger: this.stagger.get() }),
          orientation,
        },
      };
    }
    const angle = this.hatchAngle.value();
    if (angle === null) return "Enter the hatch orientation as an angle in degrees.";
    const area = this.minArea.value();
    if (area === null || area < 0) return "Area limit must be 0 or greater (in mm²).";
    const amount = this.smoothAmount.value();
    if (amount === null || amount < 0 || amount > 1) return "Smoothing amount must be from 0 to 1.";
    if (this.offsetEntries.some((o) => o.x.value() === null || o.y.value() === null)) return "Enter the hatch offsets as lengths.";
    return {
      ...common,
      net: this.netName,
      clearance,
      minWidth,
      padConnection: this.settings.padConnection === "inherited" && this.pads.get() === "thermal" ? undefined : this.pads.get(),
      thermalGap,
      thermalSpokeWidth,
      cornerSmoothing: this.corner.get(),
      cornerRadius,
      islandRemoval: this.islands.get(),
      minIslandArea: Math.round(area * 1e12),
      fillMode: this.fill.get(),
      hatchThickness,
      hatchGap,
      hatchOrientation: angle,
      hatchSmoothingLevel: Number(this.smoothing.get()),
      hatchSmoothingValue: amount,
      hatchOffsets: this.readOffsets(),
    };
  }

  private async ok() {
    const s = this.read();
    const error = typeof s === "string" ? s : await this.submit!(s);
    this.shell.error.textContent = error;
    return !error;
  }

  /** A button that opens the board's sheets, component classes or named groups as a menu. */
  private sourceChooser() {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn" });
    b.setAttribute("aria-haspopup", "menu");
    b.dataset.chooser = "Placement";
    b.addEventListener("click", () => {
      const place = this.placement.get();
      if (place === "none") return;
      const r = b.getBoundingClientRect();
      const names = this.sources[place];
      this.menu.open({
        at: { x: r.left, y: r.bottom },
        label: SOURCES[place],
        items: names.map((n, i) => ({ id: String(i), label: n, checked: n === this.chosen[place] })),
        returnFocus: b,
        onChoose: (id) => {
          this.chosen[place] = names[Number(id)];
          this.sync();
        },
      });
    });
    return b;
  }

  /** A button that opens the board's nets as a menu. */
  private netChooser() {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn" });
    b.setAttribute("aria-haspopup", "menu");
    b.dataset.chooser = "Net";
    b.addEventListener("click", () => {
      const r = b.getBoundingClientRect();
      this.menu.open({
        at: { x: r.left, y: r.bottom },
        label: "Net",
        items: this.nets.map((n, i) => ({ id: String(i), label: n || "<no net>", checked: n === this.netName })),
        returnFocus: b,
        onChoose: (id) => {
          this.netName = this.nets[Number(id)];
          this.sync();
        },
      });
    });
    return b;
  }
}
