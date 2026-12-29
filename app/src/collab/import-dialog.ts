// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's Import Graphics dialogs (a board's DIALOG_IMPORT_GRAPHICS, pcbnew/import_gfx; a schematic's, a symbol's,
// and a drawing sheet's DIALOG_IMPORT_GFX, common/dialogs, which have no layers to choose and no gaps to close): a DXF, SVG, or image file
// read in this browser by KiCad's importers (the importer module in a worker of the dialog's own, graphics.worker.ts;
// core-harness/src/import_graphics.h), then placed by the editor's tool in the core (a board's is pcb_drawing.h's
// "importGraphics", KiCad's IMPORT_RUN; the others' is their paste): following the pointer until a click, or at once
// with Place at. The dialog's event handlers are here: the size follows the scale and the scale the size, with the
// ratio locked as pcbnew locks it for drawings (only a traced image may stretch); a DXF's units are read again when
// the default units change. An image is reduced to black and white at a threshold and its dark areas traced; the
// preview shows what will be, drawn by KiCad's own code, and follows the slider. pcbnew asks for a DXF's layer map
// (DIALOG_MAP_LAYERS) after OK; here it is part of the dialog once the file is read.

import type { CoreClient } from "../client";
import type { GraphicsPreview } from "../convert-formats";
import type { GraphicsImport, GraphicsInfo, ImportedGraphics, ImportGraphicsSettings } from "../protocol";
import type { GraphicsMessage, GraphicsRequest } from "../graphics.worker";
import { Entry, fieldset, row, Segmented, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import { ImageTrace } from "./image-trace";
import { PopupMenu } from "./menu";

interface CommonDeps {
  status(text: string): void;
}

export interface BoardImportDeps extends CommonDeps {
  target: "board";
  client: CoreClient;
  /** The active layer (Current layer). */
  activeLayer(): Promise<number>;
  /** Start the placement (the drawing tool's "importGraphics"); an error, or "" when it started or placed. */
  place(imported: ImportedGraphics): Promise<string>;
}

export interface SheetImportDeps extends CommonDeps {
  target: "schematic" | "symbol" | "drawing-sheet";
  /** Place the items: on the pointer, or with Place at where they are, @a at being the drawing's origin there. */
  place(text: string, at: { x: number; y: number } | null): Promise<string>;
}

export type ImportDialogDeps = BoardImportDeps | SheetImportDeps;

/** The file types the dialog's plugins read (pcbnew's wildcard). */
export const GRAPHICS_ACCEPT = ".dxf,.svg,.png,.jpg,.jpeg,.bmp,.gif";

type Origin = "page" | "aux" | "grid";
type LayerMode = ImportGraphicsSettings["layerMode"];

let labelIds = 0;

/** The dialog's choices between files, as KiCad keeps them for the session, each editor its own (DIALOG_SHIM's state saving). */
const choices = () => ({
  scale: 1,
  scaleY: 1,
  lockRatio: true,
  threshold: 0.5,
  invert: false,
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
});
const kept = { board: choices(), schematic: choices(), symbol: choices(), "drawing-sheet": choices() };

export class ImportGraphicsDialog {
  private readonly shell: DialogShell;
  private readonly menu: PopupMenu;
  private readonly kept: ReturnType<typeof choices>;
  private worker: Worker | null = null;
  private seq = 0;
  private readonly pending = new Map<number, { resolve(reply: string | GraphicsPreview): void; reject(err: Error): void }>();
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
    this.kept = kept[deps.target];
    // (A project's page has the board's and the schematic's)
    this.shell = new DialogShell(deps.target === "schematic" ? "sch-import-gfx" : "import-gfx", "Import Graphics", "OK", () => this.ok());
    this.shell.dialog.classList.add("text-props-dialog", "import-gfx-dialog");
    const menuHost = document.createElement("div");
    menuHost.className = "tg-menu-host";
    this.shell.dialog.append(menuHost);
    this.menu = new PopupMenu(menuHost);
    // A file dropped on the dialog is chosen, as the desktop takes one dropped on its canvas
    this.shell.dialog.addEventListener("dragover", (e) => e.preventDefault());
    this.shell.dialog.addEventListener("drop", (e) => {
      e.preventDefault();
      const f = e.dataTransfer?.files[0];
      if (f) void this.choose(f);
    });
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
    if (this.deps.target === "board") {
      const s = await this.deps.client.request("sharedcopper.pcbdraw.v1.ImportGraphicsSetup", {});
      if (!s.ok) {
        this.deps.status(s.error ?? "Couldn't open Import Graphics.");
        return;
      }
      this.setup = s;
    }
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

  private read(op: "info" | "import", settings: object) {
    const { name, data } = this.file!;
    return this.call<string>({ op, name, data }, settings);
  }

  private call<T extends string | GraphicsPreview>(what: { op: "info" | "import"; name: string; data: Uint8Array } | { op: "preview" }, settings: object): Promise<T> {
    if (!this.worker) {
      this.worker = new Worker(new URL("../graphics.worker.ts", import.meta.url), { type: "module" });
      this.worker.onmessage = (e: MessageEvent<GraphicsMessage>) => {
        const p = this.pending.get(e.data.id);
        if (!p) return;
        this.pending.delete(e.data.id);
        if ("reply" in e.data) p.resolve(e.data.reply);
        else if ("preview" in e.data) p.resolve(e.data.preview);
        else p.reject(new Error(e.data.error));
      };
      this.worker.onerror = (e) => {
        for (const p of this.pending.values()) p.reject(new Error(e.message || "The importer stopped unexpectedly. Choose the file again."));
        this.pending.clear();
      };
    }
    const id = ++this.seq;
    const base = new URL(import.meta.env.BASE_URL, location.href).href;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (reply: string | GraphicsPreview) => void, reject });
      this.worker!.postMessage({ id, ...what, settings: JSON.stringify(settings), base } satisfies GraphicsRequest);
    });
  }

  /** onFilenameChanged(): what the file holds, its size, and a DXF's layers. */
  private async readFile() {
    if (!this.file) return;
    this.fileEl.textContent = `${this.file.name} (reading…)`;
    this.shell.error.textContent = "";
    try {
      const permitted = this.setup?.layers.map((l) => l.id) ?? [];
      this.info = JSON.parse(await this.read("info", { dxfUnits: this.kept.dxfUnits, permitted })) as GraphicsInfo;
    } catch (err) {
      this.info = null;
      this.shell.error.textContent = (err as Error).message;
    }
    if (this.info && !this.info.ok) {
      this.shell.error.textContent = this.info.error ?? "Couldn't read this file. Check that it's a valid DXF, SVG, or image file.";
      this.info = null;
    }
    this.layerMap = {};
    for (const l of this.info?.sourceLayers ?? []) if (l.auto >= 0) this.layerMap[l.name] = l.auto;
    // (Map layers is for DXF files)
    if (this.info?.kind !== "dxf" && this.kept.layerMode === "map") this.kept.layerMode = "single";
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
    const board = this.deps.target === "board";
    const dxf = info?.kind === "dxf";
    const image = info?.kind === "image";
    const known = !!info && info.width > 0 && info.height > 0;

    // File
    const pick = Object.assign(document.createElement("button"), { type: "button", textContent: "Choose File…" });
    pick.addEventListener("click", () => this.pickFile());
    this.fileEl = Object.assign(document.createElement("span"), { className: "tg-value", textContent: this.file?.name ?? "No file chosen" });
    this.fileEl.dataset.control = "file";

    // Import scale, the size it gives, and a DXF's line width and units
    this.scale = this.entry("scale", "Import scale", "number", this.kept.scale);
    this.width = this.entry("width", "Imported width", "length", 0, !known);
    this.height = this.entry("height", "Imported height", "length", 0, !known);
    // (updateSizeControls(): scaled apart, a drawing's circle would be an ellipse, which the importer can't make)
    const locked = () => !image || this.kept.lockRatio;
    if (locked()) this.kept.scaleY = this.kept.scale;
    // (Stretched, there is no one scale)
    this.scale.disabled = !locked();
    const sizeFromScale = () => {
      if (!known) {
        this.width.input.value = "";
        this.height.input.value = "";
        return;
      }
      this.width.setValue(info!.width * this.kept.scale * 1e6);
      this.height.setValue(info!.height * this.kept.scaleY * 1e6);
    };
    sizeFromScale();
    this.scale.input.addEventListener("input", () => {
      const s = this.scale.value();
      if (s === null || !(s > 0)) return;
      this.kept.scale = this.kept.scaleY = s;
      sizeFromScale();
    });
    // scaleFromSize(): the field typed in is left alone; the other follows while the ratio is locked
    const scaleFromSize = (fromWidth: boolean) => {
      if (!known) return;
      const v = (fromWidth ? this.width : this.height).value();
      if (v === null || !(v > 0)) return;
      const scale = v / 1e6 / (fromWidth ? info!.width : info!.height);
      if (fromWidth || locked()) this.kept.scale = scale;
      if (!fromWidth || locked()) this.kept.scaleY = scale;
      this.scale.input.value = String(+this.kept.scale.toPrecision(6));
      if (locked()) (fromWidth ? this.height : this.width).setValue((fromWidth ? info!.height : info!.width) * scale * 1e6);
    };
    this.width.input.addEventListener("input", () => scaleFromSize(true));
    this.height.input.addEventListener("input", () => scaleFromSize(false));

    // onLockAspectChanged(): locking the ratio again keeps the width
    const lock = new Switch("Keep aspect ratio", this.kept.lockRatio, (on) => {
      this.kept.lockRatio = on;
      this.scale.disabled = !on;
      if (!on) return;
      this.kept.scaleY = this.kept.scale;
      this.scale.input.value = String(+this.kept.scale.toPrecision(6));
      sizeFromScale();
    });
    lock.el.dataset.control = "lockRatio";

    this.lineWidth = this.entry("lineWidth", "DXF default line width", "length", this.kept.lineWidth);
    const units = info?.units ?? [];
    const unitsBtn = this.chooser(
      "DXF default units",
      units[this.kept.dxfUnits] ?? "Inches",
      units.map((u, i) => ({ id: String(i), label: u })),
      (id) => {
        this.kept.dxfUnits = Number(id);
        // (the units decide what a DXF file's numbers mean, so its size is read again)
        void this.readFile();
      },
    );

    // Placement
    this.x = this.entry("x", "X", "length", this.kept.x, !this.kept.placeAt);
    this.y = this.entry("y", "Y", "length", this.kept.y, !this.kept.placeAt);
    const origin = new Segmented<Origin>(
      "From",
      [
        ["page", "Page origin"],
        ["aux", "Drill/place file origin"],
        ["grid", "Grid origin"],
      ],
      this.kept.origin,
      (v) => (this.kept.origin = v),
    );
    origin.el.classList.add("wrap", "compact");
    origin.el.dataset.control = "origin";
    origin.el.inert = !this.kept.placeAt;
    const placeAt = new Switch("Place at", this.kept.placeAt, (on) => {
      this.kept.placeAt = on;
      this.x.disabled = !on;
      this.y.disabled = !on;
      origin.el.inert = !on;
    });
    placeAt.el.dataset.control = "placeAt";
    const placeNote = Object.assign(document.createElement("div"), {
      className: "dlg-note",
      textContent: `${this.deps.target === "drawing-sheet" ? "X and Y are measured from the top left corner of the margins. " : ""}When Place at is off, the graphics follow the pointer until you click.`,
    });

    // Layer (a board's)
    const modes: [LayerMode, string][] = [["current", "Current layer"]];
    if (dxf) modes.push(["map", "Map layers"]);
    modes.push(["single", "Single layer"]);
    const mode = new Segmented<LayerMode>("Layer", modes, this.kept.layerMode, (v) => {
      this.kept.layerMode = v;
      this.render();
    });
    mode.el.classList.add("wrap", "compact");
    mode.el.dataset.control = "layerMode";
    const layerItems = (this.setup?.layers ?? []).map((l) => ({ id: String(l.id), label: l.name }));
    const layerParts: HTMLElement[] = [this.labelled("Layer", mode.el)];
    if (this.kept.layerMode === "single") {
      const single = this.chooser("Single layer", this.layerName(this.kept.layer), layerItems, (id) => {
        this.kept.layer = Number(id);
        single.textContent = this.layerName(this.kept.layer);
      });
      layerParts.push(this.labelled("Single layer", single));
    } else if (this.kept.layerMode === "map") {
      layerParts.push(this.mapTable(layerItems));
    }

    // Options
    const group = new Switch("Group imported items", this.kept.group, (on) => (this.kept.group = on));
    group.el.dataset.control = "group";
    this.tolerance = this.entry("tolerance", "Tolerance", "length", this.kept.tolerance, !this.kept.fix);
    const fix = new Switch("Fix discontinuities", this.kept.fix, (on) => {
      this.kept.fix = on;
      this.tolerance.disabled = !on;
    });
    fix.el.dataset.control = "fix";

    this.shell.body.replaceChildren(
      fieldset("File", row(pick, this.fileEl)),
      // (updateImageControls(), updatePreview())
      ...(image
        ? [new ImageTrace(this.kept, (s) => this.call<GraphicsPreview>({ op: "preview" }, s), (err) => (this.shell.error.textContent = err.message)).el]
        : []),
      fieldset(
        "Size",
        row(this.scale.el),
        row(this.width.el, this.height.el),
        ...(image ? [row(lock.el)] : []),
        ...(dxf ? [row(this.lineWidth.el), this.labelled("DXF default units", unitsBtn)] : []),
      ),
      fieldset("Placement", row(placeAt.el), row(this.x.el, this.y.el), ...(board ? [this.labelled("From", origin.el)] : []), placeNote),
      ...(board ? [fieldset("Layers", ...layerParts)] : []),
      // (Symbols and drawing sheets have no groups)
      ...(this.deps.target === "symbol" || this.deps.target === "drawing-sheet" ? [] : [fieldset("Options", row(group.el), ...(board && !image ? [row(fix.el, this.tolerance.el)] : []))]),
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
    if (!this.file) return err("Choose a file to import.");
    if (!this.info) return err(this.shell.error.textContent || "This file type isn't supported. Choose a DXF, SVG, PNG, JPEG, BMP, or GIF file.");
    const scale = this.scale.value();
    if (scale === null || !(scale > 0)) return err("Import scale must be a positive number.");
    const lineWidth = this.lineWidth.value();
    const x = this.x.value();
    const y = this.y.value();
    const tolerance = this.tolerance.value();
    const image = this.info.kind === "image";
    if (image && [this.width, this.height].some((e) => !((e.value() ?? 0) > 0))) return err("Enter a width and a height greater than zero.");
    if (lineWidth === null || x === null || y === null || tolerance === null) return err("Enter lengths in mm, or with a unit: mil, in.");
    const { deps } = this;
    const layerMode = this.kept.layerMode === "map" && !this.info.sourceLayers.length ? "current" : this.kept.layerMode;
    if (layerMode === "map" && !Object.keys(this.layerMap).length) return err("Choose a board layer for at least one DXF layer.");
    Object.assign(this.kept, { scale, lineWidth, x, y, tolerance });

    let active = 0;
    try {
      if (deps.target === "board") active = await deps.activeLayer();
    } catch (e) {
      return err((e as Error).message);
    }
    // (Off a board, items on the pointer hold on to it by the drawing's origin)
    const at = deps.target === "board" || this.kept.placeAt ? { x, y } : { x: 0, y: 0 };
    const settings: ImportGraphicsSettings = {
      dxfUnits: this.kept.dxfUnits,
      lineWidth,
      scale,
      ...(image ? { scaleY: this.kept.lockRatio ? scale : this.kept.scaleY, threshold: this.kept.threshold, invert: this.kept.invert } : {}),
      ...at,
      ...(deps.target === "board" ? { origin: this.setup!.origins[this.kept.origin] } : { target: deps.target, group: this.kept.group }),
      layerMode,
      layer: layerMode === "single" ? this.kept.layer : active,
      layerMap: layerMode === "map" ? this.layerMap : undefined,
    };
    let r: GraphicsImport;
    try {
      r = JSON.parse(await this.read("import", settings)) as GraphicsImport;
    } catch (e) {
      return err((e as Error).message);
    }
    if (!r.ok) return err(r.error || "Couldn't import the file.");
    this.last = { ok: true, count: r.count };
    if (!r.count) return err(image ? "Nothing to trace at this threshold. Move Threshold, or turn on Invert colors." : "This file has no graphics to import.");

    const error = await (deps.target === "board"
      ? deps.place({
          text: r.text,
          group: this.kept.group,
          fixDiscontinuities: this.kept.fix && !image,
          tolerance: this.kept.fix && !image ? tolerance : 0,
          interactive: !this.kept.placeAt,
        })
      : deps.place(r.text, this.kept.placeAt ? at : null));
    if (error) {
      this.last = { ok: false, error };
      return err(error);
    }
    // pcbnew's warning box (not fatal): what the importer could not handle
    if (r.warnings.trim()) this.deps.status(`Items in the imported file could not be handled properly: ${r.warnings.trim().replace(/\s*\n\s*/g, "; ")}`);
    return true;
  }
}
