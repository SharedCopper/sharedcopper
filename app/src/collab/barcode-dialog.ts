// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Barcode Properties dialog (DIALOG_BARCODE_PROPERTIES) on KiCad's code in the core
// (core-harness/src/barcode_properties.h), for the board and footprint editors: Properties… (E) on a barcode, and Add
// Barcode, which asks where it goes first. OK is one op group. The preview is what KiCad draws for the controls.

import type { CoreClient } from "../client";
import type { BarcodeControls, BarcodeDialog, BarcodeKind } from "../protocol";
import { Entry, fieldset, labelled, row, Segmented, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import { PopupMenu } from "./menu";
import type { Picked } from "./point-picker";
import type { ToolSession } from "./session";

/** PCB_BARCODE::GetClass(). */
export const BARCODE_CLASS = "BARCODE";

/** Its entry in the editors' drawing tools. */
export const PCB_BARCODE_TOOL = { tool: "barcode" as const, label: "Add Barcode", key: "", icon: "barcode" as const };

const KINDS: [BarcodeKind, string][] = [
  ["qr", "QR Code"],
  ["microQr", "Micro QR Code"],
  ["dataMatrix", "Data Matrix"],
  ["code128", "Code 128"],
  ["code39", "Code 39"],
];

const CORRECTIONS: [BarcodeControls["errorCorrection"], string][] = [
  ["L", "Low"],
  ["M", "Medium"],
  ["Q", "Quartile"],
  ["H", "High"],
];

/** PCB_BARCODE::KeepSquare() */
const isSquare = (kind: BarcodeKind) => kind === "qr" || kind === "microQr" || kind === "dataMatrix";
/** Only these have error correction to choose. */
const isQr = (kind: BarcodeKind) => kind === "qr" || kind === "microQr";

/** What the next new barcode starts with: the last one's, but for what it says and where it is. */
type Style = Omit<BarcodeControls, "text" | "layer" | "locked" | "x" | "y" | "rotation">;

export interface BarcodeDialogDeps {
  client: CoreClient;
  session: ToolSession;
  status(text: string): void;
  pick(kind: "point", prompt: string): Promise<Picked>;
  /** The active layer: a new barcode's. */
  activeLayer(): Promise<number>;
  select(kiids: string[]): Promise<unknown>;
}

export class BarcodePropertiesDialog {
  private readonly shell: DialogShell;
  private readonly menu: PopupMenu;
  private readonly art: SVGSVGElement;
  private readonly path: SVGPathElement;
  private readonly note = Object.assign(document.createElement("p"), { className: "barcode-note" });
  private previewSeq = 0;
  private d: BarcodeDialog | null = null;
  private c!: BarcodeControls;
  private kiid: string | null = null;
  private style: Style | null = null;
  private entries!: Record<"x" | "y" | "width" | "height" | "rotation" | "textSize" | "marginX" | "marginY", Entry>;

  constructor(private readonly deps: BarcodeDialogDeps) {
    this.shell = new DialogShell("barcode-props", "Barcode Properties", "OK", () => this.ok(), "barcode");
    this.shell.dialog.classList.add("text-props-dialog", "barcode-props-dialog");
    const menuHost = document.createElement("div");
    menuHost.className = "tg-menu-host";
    this.shell.dialog.append(menuHost);
    this.menu = new PopupMenu(menuHost);
    this.art = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.art.setAttribute("role", "img");
    this.art.setAttribute("aria-label", "Preview of the barcode");
    this.path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    this.art.append(this.path);
    this.note.setAttribute("aria-live", "polite");
  }

  get shown() {
    return this.shell.dialog.open;
  }

  /** Add Barcode: a click says where, then the dialog what; the new barcode is selected. */
  async add() {
    const p = await this.deps.pick("point", "Click where the center of the barcode goes.");
    if (p?.kind !== "point") return;
    const layer = await this.deps.activeLayer();
    await this.show(null, { x: p.x, y: p.y, layer });
  }

  /** Properties… of a barcode. */
  open(kiid: string) {
    return this.show(kiid, { kiid });
  }

  private async show(kiid: string | null, of: { kiid: string } | { x: number; y: number; layer: number }) {
    const d = await this.deps.client.request("sharedcopper.edit.v1.BarcodeProperties", of);
    if (!d.ok) return this.deps.status(d.error ?? "Could not open the barcode's properties.");
    this.d = d;
    this.kiid = kiid;
    this.c = { ...d.controls, ...(kiid ? {} : this.style) };
    this.shell.dialog.querySelector("h3")!.textContent = kiid ? "Barcode Properties" : "Add Barcode";
    this.shell.ok.textContent = kiid ? "OK" : "Add Barcode";
    this.render();
    this.shell.open();
    await this.preview();
  }

  private async ok() {
    const c = this.read();
    if (typeof c === "string") {
      this.shell.error.textContent = c;
      return false;
    }
    const kiid = this.kiid ?? undefined;
    const r = await this.deps.session.edit(() => this.deps.client.request("sharedcopper.edit.v1.SetBarcodeProperties", { kiid, controls: c }));
    if (!r.ok) {
      this.shell.error.textContent = r.error ?? "Could not save the barcode.";
      return false;
    }
    if (!kiid) {
      const { text: _text, layer: _layer, locked: _locked, x: _x, y: _y, rotation: _rotation, ...style } = c;
      this.style = style;
      if (r.kiid) await this.deps.select([r.kiid]);
      this.deps.status("Barcode added");
    }
    return true;
  }

  /** What the controls draw now, or why they draw nothing. */
  private async preview() {
    const c = this.read();
    if (typeof c === "string") return;
    const seq = ++this.previewSeq;
    const r = await this.deps.client.request("sharedcopper.edit.v1.BarcodePreview", { controls: c });
    if (seq !== this.previewSeq) return;
    this.note.textContent = r.ok ? "" : (r.error ?? "No preview.");
    this.art.toggleAttribute("hidden", !r.ok);
    if (!r.ok || !r.box) return;
    this.shell.error.textContent = "";
    this.path.setAttribute("d", r.path!);
    this.art.setAttribute("viewBox", r.box.join(" "));
  }

  private entry(key: keyof typeof this.entries, label: string, kind: "length" | "angle" = "length") {
    const e = new Entry(label, kind, this.c[key]);
    e.input.dataset.control = key;
    e.input.addEventListener("input", () => {
      // (PCB_BARCODE::KeepSquare(): one side is the other's too)
      const other = key === "width" ? "height" : key === "height" ? "width" : null;
      const v = e.value();
      if (other && v !== null && isSquare(this.c.kind)) this.entries[other].setValue(v);
      void this.preview();
    });
    return e;
  }

  private layerName(id: number) {
    return this.d?.layers.find((l) => l.id === id)?.name ?? String(id);
  }

  private render() {
    const { c } = this;
    const d = this.d!;
    this.entries = {
      x: this.entry("x", "Position X"),
      y: this.entry("y", "Position Y"),
      width: this.entry("width", "Width"),
      height: this.entry("height", "Height"),
      rotation: this.entry("rotation", "Orientation", "angle"),
      textSize: this.entry("textSize", "Text size"),
      marginX: this.entry("marginX", "Margin X"),
      marginY: this.entry("marginY", "Margin Y"),
    };
    const e = this.entries;

    const text = Object.assign(document.createElement("input"), { type: "text", className: "tp-text", id: "barcode-text", value: c.text, spellcheck: false, autocomplete: "off" });
    text.dataset.control = "text";
    text.addEventListener("input", () => {
      c.text = text.value;
      void this.preview();
    });
    const textLabel = Object.assign(document.createElement("label"), { className: "tp-label", textContent: "Text to encode", htmlFor: text.id });
    const textWrap = Object.assign(document.createElement("div"), { className: "tp-text-wrap" });
    textWrap.append(textLabel, text);

    const correction = new Segmented("Error correction", CORRECTIONS, c.errorCorrection, (v) => {
      c.errorCorrection = v;
      void this.preview();
    });
    const correctionRow = labelled("Error correction", correction.el);
    const kind = new Segmented("Type", KINDS, c.kind, (v) => {
      const wasSquare = isSquare(c.kind);
      c.kind = v;
      if (isSquare(v) && !wasSquare) {
        const side = Math.min(e.width.value() ?? c.width, e.height.value() ?? c.height);
        e.width.setValue(side);
        e.height.setValue(side);
      }
      sync();
      void this.preview();
    });
    kind.el.classList.add("wrap");
    // DIALOG_BARCODE_PROPERTIES::OnUpdateUI()
    const sync = () => {
      correctionRow.hidden = !isQr(c.kind);
      if (c.kind === "microQr" && c.errorCorrection === "H") correction.set((c.errorCorrection = "Q"));
      correction.disable("H", c.kind === "microQr");
      e.width.setLabel(isSquare(c.kind) ? "Size" : "Width");
      e.height.el.hidden = isSquare(c.kind);
      e.textSize.el.hidden = !c.showText;
      margins.hidden = !c.knockout;
    };
    const change = (key: "showText" | "knockout" | "locked", label: string) => {
      const s = new Switch(label, c[key], (on) => {
        c[key] = on;
        sync();
        void this.preview();
      });
      s.el.dataset.control = key;
      return s.el;
    };
    const margins = row(e.marginX.el, e.marginY.el);

    const layer = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn", textContent: this.layerName(c.layer) });
    layer.setAttribute("aria-haspopup", "menu");
    layer.dataset.chooser = "Layer";
    layer.addEventListener("click", () => {
      const r = layer.getBoundingClientRect();
      this.menu.open({
        at: { x: r.left, y: r.bottom },
        label: "Layer",
        items: d.layers.map((l) => ({ id: String(l.id), label: l.name, checked: l.id === c.layer })),
        returnFocus: layer,
        onChoose: (id) => {
          c.layer = Number(id);
          layer.textContent = this.layerName(c.layer);
          layer.setAttribute("aria-label", `Layer: ${this.layerName(c.layer)}`);
          void this.preview();
        },
      });
    });

    const box = Object.assign(document.createElement("div"), { className: "barcode-preview" });
    box.append(this.art, this.note);
    const onLayer = Object.assign(document.createElement("div"), { className: "entry" });
    const layerLabel = Object.assign(document.createElement("label"), { id: "barcode-layer", textContent: "Layer" });
    layer.setAttribute("aria-label", `Layer: ${this.layerName(c.layer)}`);
    onLayer.append(layerLabel, layer);
    const placement = [row(onLayer, e.rotation.el), row(e.x.el, e.y.el), ...(d.footprintHolder ? [] : [change("locked", "Locked")])];
    const knockout = document.createElement("div");
    knockout.append(change("knockout", "Knockout"), Object.assign(document.createElement("p"), { className: "barcode-knockout-note", textContent: "Cuts the barcode out of a filled box" }));
    this.shell.body.replaceChildren(
      box,
      textWrap,
      labelled("Type", kind.el),
      correctionRow,
      row(e.width.el, e.height.el),
      row(change("showText", "Show text below"), e.textSize.el),
      knockout,
      margins,
      fieldset("Placement", ...placement),
    );
    sync();
  }

  /** The controls with what the entries say, or the first entry's error. */
  private read(): BarcodeControls | string {
    const c = { ...this.c };
    for (const key of Object.keys(this.entries) as (keyof typeof this.entries)[]) {
      const e = this.entries[key];
      const v = e.value();
      if (v !== null) c[key] = v;
      // (one that isn't shown keeps the value it had)
      else if (e.el.offsetParent) return `${e.label}: enter ${e.kind === "angle" ? "an angle in degrees" : "a length in mm"}.`;
    }
    return c;
  }
}
