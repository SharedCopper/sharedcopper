// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The values the board's commands on a selection ask for (board-commands.ts): pcbnew's Fillet, Chamfer, Dogbone, Heal, and
// Simplify entries, its Conversion Settings, and Outset Items. Each remembers what was entered last for the session, starts
// with KiCad's own values, and stays open with the core's error when that refuses them.

import type { BoardCommandName, OutlineSettings, ZoneSettings, ZonesFromItemsRequest } from "../protocol";
import type { CommandValues } from "./board-commands";
import { Entry, fieldset, row, Segmented, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import { PopupMenu } from "./menu";
import type { ZonePropertiesDialog } from "./zone-dialog";

const MM = 1_000_000;
/** The core's limit on any of these lengths. */
const MAX = 1000 * MM;
const F_CRTYD = 31;
const EDGE_CUTS = 25;

type Layer = { id: number; name: string };
type Strategy = OutlineSettings["strategy"];
/** What OK does: "" when done, or the error the dialog shows. */
type Submit<T> = (values: T) => Promise<string>;

export interface BoardCommandDialogDeps {
  zoneDialog: ZonePropertiesDialog;
  /** The layers a graphic can go on. */
  layers(): Layer[];
  copperLayers(): Layer[];
  /** Where new graphics go. */
  activeLayer(): number;
  /** The layer the selected items are all on, or null. */
  selectedLayer(): number | null;
  /** What a new zone, or a new rule area, starts with. */
  newZone(ruleArea: boolean): ZoneSettings | Promise<ZoneSettings>;
  footprintEditor?: boolean;
}

/** The dialogs' last entries, with KiCad's to begin with. */
const last = {
  filletTracks: MM,
  filletLines: MM,
  chamferLines: MM,
  dogboneCorners: MM,
  slots: true,
  healShapes: 3 * MM,
  simplifyPolygons: 3 * MM,
  outline: { strategy: "centerline", gap: 0, width: 0.1 * MM, deleteOriginals: true } as OutlineSettings,
  /** Lines…, Tracks… */
  deleteOriginals: true,
};

const outsetBoard = { distance: MM, round: true, sourceLayers: true, sourceWidths: true, layer: EDGE_CUTS, width: 0.05 * MM, onGrid: false, grid: 0.01 * MM, deleteOriginals: false };
const outsetFootprint = { ...outsetBoard, distance: 0.25 * MM, round: false, sourceLayers: false, layer: F_CRTYD, onGrid: true };

/** The commands that ask for one length: the dialog's title, its button, and what the length is. */
const LENGTHS = {
  filletTracks: ["Fillet Tracks", "Fillet", "Radius"],
  filletLines: ["Fillet Lines", "Fillet", "Radius"],
  chamferLines: ["Chamfer Lines", "Chamfer", "Setback from the corner"],
  dogboneCorners: ["Dogbone Corners", "Add", "Cutter radius"],
  healShapes: ["Heal Shapes", "Heal", "Largest gap to close"],
  simplifyPolygons: ["Simplify Polygons", "Simplify", "Largest change to the outline"],
} as const;
type LengthCommand = keyof typeof LENGTHS;
const isLength = (name: BoardCommandName): name is LengthCommand => name in LENGTHS;

const originals = (count: number) => (count === 1 ? "Delete the original" : "Delete the originals");

const wrong = (e: Entry) => `${e.label} must be a length (in mm, mil, in, or µm).`;

/** How the outline of a polygon, zone, or rule area is made from the items: KiCad's Conversion Settings. */
class OutlineControls {
  readonly el: HTMLFieldSetElement;
  private readonly strategy: Segmented<Strategy>;
  private readonly gap = new Entry("Gap", "length", last.outline.gap);
  private readonly width = new Entry("Line width", "length", last.outline.width);
  private readonly remove: Switch;

  constructor(private readonly polygon: boolean, count: number) {
    this.remove = new Switch(originals(count), last.outline.deleteOriginals);
    const kept = last.outline.strategy;
    this.strategy = new Segmented<Strategy>(
      "Outline",
      [["centerline", "Along the lines"], ...(polygon ? ([["copyWidth", "Along the lines, same width"]] as [Strategy, string][]) : []), ["hull", "Around the items"]],
      !polygon && kept === "copyWidth" ? "centerline" : kept,
      () => this.sync(),
    );
    if (polygon) this.strategy.el.classList.add("wrap", "stack");
    this.el = fieldset("Outline from selection", this.strategy.el, row(this.gap.el, this.width.el), this.remove.el);
    this.width.el.hidden = !polygon;
    this.sync();
  }

  private sync() {
    (this.gap.el.parentElement as HTMLElement).hidden = this.strategy.get() !== "hull";
  }

  /** The settings, or the error to show. */
  read(): OutlineSettings | string {
    const strategy = this.strategy.get();
    const values: OutlineSettings = { ...last.outline, strategy, deleteOriginals: this.remove.get() };
    if (strategy === "hull") {
      const gap = this.gap.value();
      const width = this.polygon ? this.width.value() : last.outline.width;
      if (gap === null) return wrong(this.gap);
      if (width === null) return wrong(this.width);
      Object.assign(values, { gap, width });
    }
    last.outline = values;
    return values;
  }
}

export class BoardCommandDialogs {
  private readonly shells = new Map<string, { shell: DialogShell; menu: PopupMenu; submit: () => Promise<boolean> }>();
  private readonly outset: typeof outsetBoard;

  constructor(private readonly d: BoardCommandDialogDeps) {
    this.outset = d.footprintEditor ? outsetFootprint : outsetBoard;
  }

  /** Ask for the values of @a name, for @a count items, until @a submit takes them or the dialog is cancelled. */
  async ask(name: BoardCommandName, count: number, submit: Submit<CommandValues>) {
    if (isLength(name)) await this.askLength(name, submit);
    else if (name === "outsetItems") await this.askOutsets(count, submit);
    else if (name === "convertToPoly") await this.askPolygon(count, submit);
    else if (name === "convertToLines" || name === "convertToTracks") await this.askLines(name, count, submit);
  }

  private async askLength(name: LengthCommand, submit: Submit<CommandValues>) {
    const [title, ok, label] = LENGTHS[name];
    const entry = new Entry(label, "length", last[name]);
    const slots = new Switch("Add slots in tight corners", last.slots);
    await this.open(name, title, ok, () => (name === "dogboneCorners" ? [entry.el, slots.el] : [entry.el]), async () => {
      const v = entry.value();
      if (v === null || v <= 0 || v > MAX) return `${label} must be greater than 0 and at most 1000 mm.`;
      last[name] = v;
      last.slots = slots.get();
      if (name === "dogboneCorners") return submit({ command: name, radius: v, slots: last.slots });
      if (name === "chamferLines") return submit({ command: name, setback: v });
      if (name === "healShapes" || name === "simplifyPolygons") return submit({ command: name, tolerance: v });
      return submit({ command: name, radius: v });
    });
  }

  private async askPolygon(count: number, submit: Submit<CommandValues>) {
    const outline = new OutlineControls(true, count);
    const layer = { id: this.startLayer(this.d.layers()) };
    await this.open("convertToPoly", "Create Polygon", "Create", (menu) => [outline.el, this.layer(menu, this.d.layers(), layer)], async () => {
      const o = outline.read();
      return typeof o === "string" ? o : submit({ command: "convertToPoly", ...o, layer: layer.id });
    });
  }

  private async askLines(command: "convertToLines" | "convertToTracks", count: number, submit: Submit<CommandValues>) {
    const tracks = command === "convertToTracks";
    const layers = tracks ? this.d.copperLayers() : this.d.layers();
    const layer = { id: this.startLayer(layers) };
    const remove = new Switch(originals(count), last.deleteOriginals);
    await this.open(command, tracks ? "Create Tracks" : "Create Lines", "Create", (menu) => [this.layer(menu, layers, layer), remove.el], () => {
      last.deleteOriginals = remove.get();
      return submit({ command, layer: layer.id, deleteOriginals: last.deleteOriginals });
    });
  }

  private async askOutsets(count: number, submit: Submit<CommandValues>) {
    const s = this.outset;
    const distance = new Entry("Distance", "length", s.distance);
    const round = new Switch("Round the corners", s.round);
    const width = new Entry("Line width", "length", s.width);
    const grid = new Entry("Grid", "length", s.grid);
    const layer = { id: s.layer };
    let chooser: HTMLElement;
    const sync = () => {
      chooser.hidden = sameLayers.get();
      width.el.hidden = sameWidths.get();
      grid.el.hidden = !onGrid.get();
    };
    const sameLayers = new Switch("Same layer as each item", s.sourceLayers, () => sync());
    const sameWidths = new Switch("Same line width as each item", s.sourceWidths, () => sync());
    const onGrid = new Switch("Snap sizes up to a grid", s.onGrid, () => sync());
    const remove = new Switch(originals(count), s.deleteOriginals);
    const body = (menu: PopupMenu) => {
      chooser = this.layer(menu, this.d.layers(), layer);
      sync();
      return [fieldset("Outset", distance.el, round.el, onGrid.el, grid.el), fieldset("New shapes", sameLayers.el, chooser, sameWidths.el, width.el), remove.el];
    };
    await this.open("outsetItems", "Create Outsets", "Create", body, async () => {
      const [d, w, g] = [distance.value(), width.value(), grid.value()];
      if (d === null) return wrong(distance);
      if (w === null || w <= 0) return "Line width must be greater than 0 (in mm, mil, in, or µm).";
      if (onGrid.get() && (g === null || g <= 0)) return "Grid must be greater than 0 (in mm, mil, in, or µm).";
      Object.assign(s, {
        distance: d,
        round: round.get(),
        sourceLayers: sameLayers.get(),
        sourceWidths: sameWidths.get(),
        layer: layer.id,
        width: w,
        onGrid: onGrid.get(),
        grid: g ?? s.grid,
        deleteOriginals: remove.get(),
      });
      const { onGrid: rounds, grid: step, ...values } = s;
      return submit({ command: "outsetItems", ...values, ...(rounds ? { grid: step } : {}) });
    });
  }

  /** The zone dialog for a new zone or rule area, with how to make its outline at the top. */
  async askZone(ruleArea: boolean, count: number, submit: Submit<Omit<ZonesFromItemsRequest, "items">>) {
    const outline = new OutlineControls(false, count);
    const settings = await this.d.newZone(ruleArea);
    await this.d.zoneDialog.ask(
      settings,
      async (chosen) => {
        const o = outline.read();
        return typeof o === "string" ? o : submit({ ...o, settings: chosen });
      },
      ruleArea ? "Create Rule Area" : "Create Zone",
      outline.el,
    );
  }

  /** Of @a layers, the one the items are on, else the active one. */
  private startLayer(layers: Layer[]) {
    const has = (id: number | null) => layers.some((l) => l.id === id);
    const [on, active] = [this.d.selectedLayer(), this.d.activeLayer()];
    return on !== null && has(on) ? on : has(active) ? active : (layers[0]?.id ?? active);
  }

  /** A button that opens @a layers as a menu, with its label. */
  private layer(menu: PopupMenu, layers: Layer[], chosen: { id: number }) {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn" });
    b.setAttribute("aria-haspopup", "menu");
    b.dataset.control = "layer";
    const show = () => {
      b.textContent = layers.find((l) => l.id === chosen.id)?.name ?? "Choose a layer";
      b.setAttribute("aria-label", `Layer: ${b.textContent}`);
    };
    show();
    b.addEventListener("click", () => {
      const r = b.getBoundingClientRect();
      menu.open({
        at: { x: r.left, y: r.bottom },
        label: "Layer",
        items: layers.map((l) => ({ id: String(l.id), label: l.name, checked: l.id === chosen.id })),
        returnFocus: b,
        onChoose: (id) => {
          chosen.id = Number(id);
          show();
        },
      });
    });
    const r = Object.assign(document.createElement("div"), { className: "entry" });
    r.append(Object.assign(document.createElement("span"), { className: "tg-label", textContent: "Layer" }), b);
    return r;
  }

  private async open(id: string, title: string, ok: string, body: (menu: PopupMenu) => HTMLElement[], submit: () => Promise<string>) {
    let it = this.shells.get(id);
    if (!it) {
      const shell: DialogShell = new DialogShell(`command-${id}`, title, ok, () => this.shells.get(id)!.submit(), "editSelection");
      const host = document.createElement("div");
      host.className = "tg-menu-host";
      shell.dialog.append(host);
      it = { shell, menu: new PopupMenu(host), submit: async () => true };
      this.shells.set(id, it);
    }
    const { shell } = it;
    it.submit = async () => {
      const error = await submit();
      shell.error.textContent = error;
      return !error;
    };
    shell.body.replaceChildren(...body(it.menu));
    // (what was refused is being changed)
    shell.body.onclick = shell.body.oninput = () => (shell.error.textContent = "");
    const closed = shell.closed();
    shell.open();
    shell.body.querySelector<HTMLInputElement>("input:not(:disabled)")?.select();
    await closed;
  }
}
