// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Import Graphics dialog (DIALOG_IMPORT_GRAPHICS, pcbnew/import_gfx): a DXF or SVG file read in this browser
// by KiCad's importers (the importer module in a worker of the dialog's own, graphics.worker.ts;
// core-harness/src/import_graphics.h), then placed by pcbnew's tool in the core (pcb_drawing.h's "importGraphics",
// KiCad's IMPORT_RUN): following the pointer until a click, or at once with Place at. The dialog's event handlers
// are here: the size follows the scale and the scale the size, with the ratio locked as pcbnew locks it for drawings
// (only a traced bitmap may stretch, which this dialog does not offer); a DXF's units are read again when the
// default units change. pcbnew asks for a DXF's layer map (DIALOG_MAP_LAYERS) after OK; here it is part of the
// dialog once the file is read.

import type { CoreClient } from "../client";
import type { GraphicsImport, GraphicsInfo, ImportedGraphics, ImportGraphicsSettings } from "../protocol";
import type { GraphicsMessage, GraphicsRequest } from "../graphics.worker";
import { Entry, fieldset, row, Segmented, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import { PopupMenu } from "./menu";

export interface ImportDialogDeps {
  client: CoreClient;
  /** The active layer (Current layer). */
  activeLayer(): Promise<number>;
  /** Start the placement (the drawing tool's "importGraphics"); an error, or "" when it started or placed. */
  place(imported: ImportedGraphics): Promise<string>;
  status(text: string): void;
}

/** The file types the dialog's plugins read (pcbnew's wildcard, without bitmaps). */
export const GRAPHICS_ACCEPT = ".dxf,.svg";

type Origin = "page" | "aux" | "grid";
type LayerMode = ImportGraphicsSettings["layerMode"];

let labelIds = 0;

/** The dialog's choices between files, as pcbnew keeps them for the session (DIALOG_SHIM's state saving). */
const kept = {
  scale: 1,
  lineWidth: 200000,
  dxfUnits: 0,
  placeAt: false,
  x: 0,
  y: 0,
  origin: "page" as Origin,
  layerMode: "current" as LayerMode,
  layer: 17, // Dwgs.User
  group: true,
  fix: true,
  tolerance: 1000000,
};

export class ImportGraphicsDialog {
  private readonly shell: DialogShell;
  private readonly menu: PopupMenu;
  private worker: Worker | null = null;
  private seq = 0;
  private readonly pending = new Map<number, { resolve(reply: string): void; reject(err: Error): void }>();
  private file: { name: string; data: Uint8Array } | null = null;
  private info: GraphicsInfo | null = null;
  private setup: { origins: Record<Origin, [number, number]>; layers: { id: number; name: string }[] } | null = null;
  private layerMap: Record<string, number> = {};
  private fileEl!: HTMLElement;
  private scale!: Entry;
  private width!: Entry;
  private height!: Entry;
  private lineWidth!: Entry;
  private x!: Entry;
  private y!: Entry;
  private tolerance!: Entry;
  /** The last OK's result (tests read it). */
  last: { ok: boolean; error?: string; count?: number } | null = null;

  constructor(private readonly deps: ImportDialogDeps) {
    this.shell = new DialogShell("import-gfx", "Import Graphics", "OK", () => this.ok());
    this.shell.dialog.classList.add("text-props-dialog", "import-gfx-dialog");
    const menuHost = document.createElement("div");
    menuHost.className = "tg-menu-host";
    this.shell.dialog.append(menuHost);
    this.menu = new PopupMenu(menuHost);
    this.shell.dialog.addEventListener("close", () => {
      this.worker?.terminate();
      this.worker = null;
      for (const p of this.pending.values()) p.reject(new Error("closed"));
      this.pending.clear();
    });
  }

  get shown() {
    return this.shell.dialog.open;
  }

  async open() {
    const s = await this.deps.client.request("sharedcopper.pcbdraw.v1.ImportGraphicsSetup", {});
    if (!s.ok) {
      this.deps.status(s.error ?? "Could not open Import Graphics.");
      return;
    }
    this.setup = s;
    this.file = null;
    this.info = null;
    this.layerMap = {};
    this.render();
    this.shell.open();
  }

  close() {
    this.shell.dialog.close("cancel");
  }

  /** Choose the file (tests: as the file picker would). */
  async choose(file: File) {
    this.file = { name: file.name, data: new Uint8Array(await file.arrayBuffer()) };
    await this.readFile();
  }

  // ---- the importer module

  private call(op: GraphicsRequest["op"], settings: object): Promise<string> {
    if (!this.worker) {
      this.worker = new Worker(new URL("../graphics.worker.ts", import.meta.url), { type: "module" });
      this.worker.onmessage = (e: MessageEvent<GraphicsMessage>) => {
        const p = this.pending.get(e.data.id);
        if (!p) return;
        this.pending.delete(e.data.id);
        if ("reply" in e.data) p.resolve(e.data.reply);
        else p.reject(new Error(e.data.error));
      };
      this.worker.onerror = (e) => {
        for (const p of this.pending.values()) p.reject(new Error(e.message || "KiCad's importer stopped"));
        this.pending.clear();
      };
    }
    const id = ++this.seq;
    const { name, data } = this.file!;
    const base = new URL(import.meta.env.BASE_URL, location.href).href;
    return new Promise<string>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker!.postMessage({ id, op, name, data, settings: JSON.stringify(settings), base } satisfies GraphicsRequest);
    });
  }

  /** onFilenameChanged(): what the file holds, its size, and a DXF's layers. */
  private async readFile() {
    if (!this.file) return;
    this.fileEl.textContent = `${this.file.name} (reading…)`;
    this.shell.error.textContent = "";
    try {
      const permitted = this.setup!.layers.map((l) => l.id);
      this.info = JSON.parse(await this.call("info", { dxfUnits: kept.dxfUnits, permitted })) as GraphicsInfo;
    } catch (err) {
      this.info = null;
      this.shell.error.textContent = (err as Error).message;
    }
    if (this.info && !this.info.ok) {
      this.shell.error.textContent = this.info.error ?? "Could not read the file.";
      this.info = null;
    }
    this.layerMap = {};
    for (const l of this.info?.sourceLayers ?? []) if (l.auto >= 0) this.layerMap[l.name] = l.auto;
    // (Map layers is for DXF files)
    if (this.info?.kind !== "dxf" && kept.layerMode === "map") kept.layerMode = "single";
    this.render();
  }

  // ---- the controls

  private labelled(label: string, control: HTMLElement) {
    const l = Object.assign(document.createElement("span"), { className: "tg-label", textContent: label });
    l.id = `ig-label-${++labelIds}`;
    control.setAttribute("aria-labelledby", l.id);
    const r = row(l, control);
    r.classList.add("tg-row");
    return r;
  }

  private chooser(label: string, text: string, items: { id: string; label: string }[], onChoose: (id: string) => void, disabled = false) {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn", textContent: text, disabled });
    b.setAttribute("aria-haspopup", "menu");
    b.dataset.chooser = label;
    b.addEventListener("click", () => {
      const r = b.getBoundingClientRect();
      this.menu.open({ at: { x: r.left, y: r.bottom }, label, items, returnFocus: b, onChoose });
    });
    return b;
  }

  private entry(key: string, label: string, kind: "length" | "number", value: number, disabled = false) {
    const e = new Entry(label, kind, value);
    e.input.dataset.control = key;
    e.disabled = disabled;
    return e;
  }

  private layerName(id: number) {
    return this.setup?.layers.find((l) => l.id === id)?.name ?? String(id);
  }

  private render() {
    const info = this.info;
    const dxf = info?.kind === "dxf";
    const known = !!info && info.width > 0 && info.height > 0;

    // File
    const pick = Object.assign(document.createElement("button"), { type: "button", textContent: "Choose File…" });
    pick.addEventListener("click", () => this.pickFile());
    this.fileEl = Object.assign(document.createElement("span"), { className: "tg-value", textContent: this.file?.name ?? "No file chosen" });
    this.fileEl.dataset.control = "file";

    // Import scale, the size it gives, and a DXF's line width and units
    this.scale = this.entry("scale", "Import scale", "number", kept.scale);
    this.width = this.entry("width", "Imported width", "length", 0, !known);
    this.height = this.entry("height", "Imported height", "length", 0, !known);
    const sizeFromScale = () => {
      if (!known) {
        this.width.input.value = "";
        this.height.input.value = "";
        return;
      }
      this.width.setValue(info!.width * kept.scale * 1e6);
      this.height.setValue(info!.height * kept.scale * 1e6);
    };
    sizeFromScale();
    this.scale.input.addEventListener("input", () => {
      const s = this.scale.value();
      if (s === null || !(s > 0)) return;
      kept.scale = s;
      sizeFromScale();
    });
    // scaleFromSize(): the field typed in is left alone; the other follows (the ratio is locked)
    const scaleFromSize = (fromWidth: boolean) => {
      if (!known) return;
      const v = (fromWidth ? this.width : this.height).value();
      if (v === null || !(v > 0)) return;
      kept.scale = v / 1e6 / (fromWidth ? info!.width : info!.height);
      this.scale.input.value = String(+kept.scale.toPrecision(6));
      (fromWidth ? this.height : this.width).setValue((fromWidth ? info!.height : info!.width) * kept.scale * 1e6);
    };
    this.width.input.addEventListener("input", () => scaleFromSize(true));
    this.height.input.addEventListener("input", () => scaleFromSize(false));

    this.lineWidth = this.entry("lineWidth", "DXF default line width", "length", kept.lineWidth, !dxf);
    const units = info?.units ?? [];
    const unitsBtn = this.chooser(
      "DXF default units",
      units[kept.dxfUnits] ?? "Inches",
      units.map((u, i) => ({ id: String(i), label: u })),
      (id) => {
        kept.dxfUnits = Number(id);
        // (the units decide what a DXF file's numbers mean, so its size is read again)
        void this.readFile();
      },
      !dxf,
    );

    // Placement
    this.x = this.entry("x", "X", "length", kept.x, !kept.placeAt);
    this.y = this.entry("y", "Y", "length", kept.y, !kept.placeAt);
    const origin = new Segmented<Origin>(
      "From",
      [
        ["page", "Page origin"],
        ["aux", "Drill/place file origin"],
        ["grid", "Grid origin"],
      ],
      kept.origin,
      (v) => (kept.origin = v),
    );
    origin.el.classList.add("wrap", "compact");
    origin.el.dataset.control = "origin";
    const placeAt = new Switch("Place at", kept.placeAt, (on) => {
      kept.placeAt = on;
      this.x.disabled = !on;
      this.y.disabled = !on;
    });
    placeAt.el.dataset.control = "placeAt";
    const placeNote = Object.assign(document.createElement("div"), { className: "dlg-note", textContent: "When Place at is off, the graphics follow the pointer until you click." });

    // Layer
    const modes: [LayerMode, string][] = [["current", "Current layer"]];
    if (dxf) modes.push(["map", "Map layers"]);
    modes.push(["single", "Single layer"]);
    const mode = new Segmented<LayerMode>("Layer", modes, kept.layerMode, (v) => {
      kept.layerMode = v;
      this.render();
    });
    mode.el.classList.add("wrap", "compact");
    mode.el.dataset.control = "layerMode";
    const layerItems = this.setup!.layers.map((l) => ({ id: String(l.id), label: l.name }));
    const layerParts: HTMLElement[] = [this.labelled("Layer", mode.el)];
    if (kept.layerMode === "single") {
      const single = this.chooser("Single layer", this.layerName(kept.layer), layerItems, (id) => {
        kept.layer = Number(id);
        single.textContent = this.layerName(kept.layer);
      });
      layerParts.push(this.labelled("Single layer", single));
    } else if (kept.layerMode === "map") {
      layerParts.push(this.mapTable(layerItems));
    }

    // Options
    const group = new Switch("Group imported items", kept.group, (on) => (kept.group = on));
    group.el.dataset.control = "group";
    this.tolerance = this.entry("tolerance", "Tolerance", "length", kept.tolerance, !kept.fix);
    const fix = new Switch("Fix discontinuities", kept.fix, (on) => {
      kept.fix = on;
      this.tolerance.disabled = !on;
    });
    fix.el.dataset.control = "fix";

    this.shell.body.replaceChildren(
      fieldset("File", row(pick, this.fileEl)),
      fieldset(
        "Size",
        row(this.scale.el),
        row(this.width.el, this.height.el),
        row(this.lineWidth.el),
        this.labelled("DXF default units", unitsBtn),
      ),
      fieldset("Placement", row(placeAt.el), row(this.x.el, this.y.el), this.labelled("From", origin.el), placeNote),
      fieldset("Layers", ...layerParts),
      fieldset("Options", row(group.el), row(fix.el, this.tolerance.el)),
    );
  }

  /** DIALOG_MAP_LAYERS: each DXF layer's board layer, or not imported. */
  private mapTable(layerItems: { id: string; label: string }[]) {
    const list = document.createElement("div");
    list.className = "import-gfx-map";
    const layers = this.info?.sourceLayers ?? [];
    if (!layers.length) list.textContent = "This file has no layers, so all items go on the current layer.";
    const items = [{ id: "-1", label: "Not imported" }, ...layerItems];
    for (const l of layers) {
      const text = () => (this.layerMap[l.name] === undefined ? "Not imported" : this.layerName(this.layerMap[l.name]));
      const b = this.chooser(`DXF layer ${l.name}`, text(), items, (id) => {
        if (id === "-1") delete this.layerMap[l.name];
        else this.layerMap[l.name] = Number(id);
        b.textContent = text();
      });
      b.dataset.source = l.name;
      list.append(this.labelled(l.name, b));
    }
    return list;
  }

  private pickFile() {
    const input = Object.assign(document.createElement("input"), { type: "file", accept: GRAPHICS_ACCEPT });
    input.addEventListener("change", () => {
      const f = input.files?.[0];
      if (f) void this.choose(f);
    });
    input.click();
  }

  // ---- OK: TransferDataFromWindow(), then the tool

  private async ok() {
    const err = (text: string) => {
      this.shell.error.textContent = text;
      return false;
    };
    if (!this.file) return err("Please select a file to import.");
    if (!this.info) return err(this.shell.error.textContent || "There is no plugin to handle this file type.");
    const scale = this.scale.value();
    if (scale === null || !(scale > 0)) return err("Import scale must be a positive number.");
    const lineWidth = this.lineWidth.value();
    const x = this.x.value();
    const y = this.y.value();
    const tolerance = this.tolerance.value();
    if (lineWidth === null || x === null || y === null || tolerance === null) return err("Enter lengths in mm, or with a unit: mil, in.");
    const layerMode = kept.layerMode === "map" && !this.info.sourceLayers.length ? "current" : kept.layerMode;
    if (layerMode === "map" && !Object.keys(this.layerMap).length) return err("Choose a board layer for at least one DXF layer.");
    Object.assign(kept, { scale, lineWidth, x, y, tolerance });

    let active: number;
    try {
      active = await this.deps.activeLayer();
    } catch (e) {
      return err((e as Error).message);
    }
    const settings: ImportGraphicsSettings = {
      dxfUnits: kept.dxfUnits,
      lineWidth,
      scale,
      x,
      y,
      origin: this.setup!.origins[kept.origin],
      layerMode,
      layer: layerMode === "single" ? kept.layer : active,
      layerMap: layerMode === "map" ? this.layerMap : undefined,
    };
    let r: GraphicsImport;
    try {
      r = JSON.parse(await this.call("import", settings)) as GraphicsImport;
    } catch (e) {
      return err((e as Error).message);
    }
    if (!r.ok) return err(r.error || "Could not import the file.");
    this.last = { ok: true, count: r.count };
    if (!r.count) return err("No graphic items found in file.");

    const error = await this.deps.place({
      text: r.text,
      group: kept.group,
      fixDiscontinuities: kept.fix,
      tolerance: kept.fix ? tolerance : 0,
      interactive: !kept.placeAt,
    });
    if (error) {
      this.last = { ok: false, error };
      return err(error);
    }
    // pcbnew's warning box (not fatal): what the importer could not handle
    if (r.warnings.trim()) this.deps.status(`Items in the imported file could not be handled properly: ${r.warnings.trim().replace(/\s*\n\s*/g, "; ")}`);
    return true;
  }
}
