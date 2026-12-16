// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Dimension Properties dialog on KiCad's code in the core (core-harness/src/dimension_properties.h): what
// TransferDataToWindow() shows and TransferDataFromWindow() onto the dimension. Opened by Properties… (E) on a
// dimension (one op group), and by Draw Leaders for the leader it just placed (drawing.ts). The groups shown follow
// the dimension's type as pcbnew's constructor hides them: a leader has Leader Format instead of Dimension Format,
// a center mark only its layer and line. The dialog's event handlers are here: the Value field follows the
// measurement while the value is driven, auto thickness follows the text width, the position is manual only, the
// orientation is free only when the text does not keep aligned, and the Preview asks the core for the text.

import type { CoreClient } from "../client";
import type { DimensionControls, DimensionDialog, DimensionValueMode } from "../protocol";
import { Entry, fieldset, row, Segmented, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import { PopupMenu } from "./menu";
import type { CollabSession } from "./session";

export interface DimensionDialogDeps {
  client: CoreClient;
  session: CollabSession;
  status(text: string): void;
}

/** What OK does: "" when done, or the error the dialog shows (it stays open). */
type Submit = (controls: DimensionControls) => Promise<string>;

let labelIds = 0;

/** pcbnew's text thickness for a width (GetPenSizeForNormal()). */
const penSizeForNormal = (width: number) => Math.round(width / 8);

/** The Precision choice (DIALOG_DIMENSION_PROPERTIES_BASE's m_cbPrecision), by index. */
export const DIMENSION_PRECISIONS = [
  "0",
  "0.0",
  "0.00",
  "0.000",
  "0.0000",
  "0.00000",
  "0.00 in / 0 mils / 0.0 mm",
  "0.000 / 0 / 0.00",
  "0.0000 / 0.0 / 0.000",
  "0.00000 / 0.00 / 0.0000",
];

const VALUE_MODES: Record<DimensionValueMode, string> = { driven: "Driven", driving: "Driving", arbitrary: "Arbitrary" };

export class DimensionPropertiesDialog {
  private readonly shell: DialogShell;
  private readonly menu: PopupMenu;
  private d: DimensionDialog | null = null;
  private c: DimensionControls | null = null;
  private kiid: string | null = null;
  private submit: Submit | null = null;
  private entries = new Map<keyof DimensionControls, Entry>();
  private previewEl: HTMLElement | null = null;
  private previewSeq = 0;
  private previewTimer = 0;
  /** The last OK's result (tests read it). */
  last: { ok: boolean; error?: string } | null = null;

  constructor(private readonly deps: DimensionDialogDeps) {
    this.shell = new DialogShell("dim-props", "Dimension Properties", "OK", () => this.ok());
    this.shell.dialog.classList.add("text-props-dialog", "dim-props-dialog");
    const menuHost = document.createElement("div");
    menuHost.className = "tg-menu-host";
    this.shell.dialog.append(menuHost);
    this.menu = new PopupMenu(menuHost);
  }

  get shown() {
    return this.shell.dialog.open;
  }

  /** The dimension's type while the dialog is open (tests). */
  get type() {
    return this.shown ? (this.d?.type ?? null) : null;
  }

  /** The Preview's text (tests). */
  get preview() {
    return this.previewEl?.textContent ?? null;
  }

  /** Properties… of a dimension on the board: OK is one op group. */
  async open(kiid: string) {
    const d = await this.deps.client.request("sharedcopper.edit.v1.DimensionProperties", { kiid });
    if (!d.ok) {
      this.deps.status(d.error ?? "Could not open the dimension's properties.");
      return;
    }
    await this.run(d, kiid, async (controls) => {
      const r = await this.deps.session.edit(() => this.deps.client.request("sharedcopper.edit.v1.SetDimensionProperties", { kiid, controls }));
      this.last = { ok: r.ok, error: r.error };
      return r.ok ? "" : (r.error ?? "Could not save changes.");
    });
  }

  /** The drawing tool's new leader: the dialog until @a submit takes its controls (true) or Cancel (false). */
  ask(d: DimensionDialog, submit: Submit): Promise<boolean> {
    return this.run(d, null, submit);
  }

  close() {
    this.shell.dialog.close("cancel");
  }

  private async run(d: DimensionDialog, kiid: string | null, submit: Submit) {
    this.d = d;
    this.c = structuredClone(d.controls);
    this.kiid = kiid;
    this.submit = submit;
    this.render();
    const closed = this.shell.closed();
    this.shell.open();
    const how = await closed;
    this.submit = null;
    window.clearTimeout(this.previewTimer);
    return how === "ok";
  }

  private async ok() {
    const c = this.read();
    if (typeof c === "string") {
      this.shell.error.textContent = c;
      return false;
    }
    const error = await this.submit!(c);
    if (error) {
      this.shell.error.textContent = error;
      return false;
    }
    return true;
  }

  private layerName(id: number) {
    return this.d?.layers.find((l) => l.id === id)?.name ?? String(id);
  }

  /** A button that opens a menu of choices (layers, fonts, precisions: too many for a segmented control). */
  private chooser(label: string, text: string, items: { id: string; label: string }[], onChoose: (id: string) => void) {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn", textContent: text });
    b.setAttribute("aria-haspopup", "menu");
    b.setAttribute("aria-label", `${label}: ${text}`);
    b.dataset.chooser = label;
    b.addEventListener("click", () => {
      const r = b.getBoundingClientRect();
      this.menu.open({ at: { x: r.left, y: r.bottom }, label, items, returnFocus: b, onChoose });
    });
    return b;
  }

  private labelled(label: string, control: HTMLElement) {
    const l = Object.assign(document.createElement("span"), { className: "tg-label", textContent: label });
    l.id = `dp-label-${++labelIds}`;
    control.setAttribute("aria-labelledby", l.id);
    const r = row(l, control);
    r.classList.add("tg-row");
    return r;
  }

  private entry(key: keyof DimensionControls, label: string, kind: "length" | "angle", value: number | undefined, disabled = false) {
    const e = new Entry(label, kind, value ?? 0);
    e.input.dataset.control = key;
    e.disabled = disabled;
    this.entries.set(key, e);
    return e;
  }

  private sw(label: string, key: keyof DimensionControls, onChange?: (on: boolean) => void) {
    const c = this.c as unknown as Record<string, unknown>;
    const s = new Switch(label, !!c[key], (on) => {
      c[key] = on;
      onChange?.(on);
    });
    s.el.dataset.control = key;
    return s.el;
  }

  private segmented<T extends string>(label: string, key: keyof DimensionControls, options: [T, string][], onChange?: (v: T) => void) {
    const c = this.c as unknown as Record<string, unknown>;
    const seg = new Segmented<T>(label, options, c[key] as T, (v) => {
      c[key] = v;
      onChange?.(v);
    });
    seg.el.classList.add("wrap", "compact");
    seg.el.dataset.control = key;
    return seg;
  }

  private textInput(key: "value" | "prefix" | "suffix", label: string, onInput?: () => void) {
    const input = Object.assign(document.createElement("input"), { type: "text", className: "tp-text", value: this.c![key], spellcheck: false });
    input.dataset.control = key;
    input.addEventListener("input", () => {
      this.c![key] = input.value;
      onInput?.();
    });
    const wrap = document.createElement("div");
    wrap.className = "tp-text-wrap";
    wrap.append(Object.assign(document.createElement("label"), { className: "tp-label", textContent: label }), input);
    input.setAttribute("aria-label", label);
    return { wrap, input };
  }

  private render() {
    this.entries.clear();
    this.previewEl = null;
    const d = this.d!;
    const c = this.c!;
    const body: HTMLElement[] = [];
    const layerItems = d.layers.map((l) => ({ id: String(l.id), label: l.name }));
    const layer = () =>
      this.labelled(
        "Layer",
        this.chooser("Layer", this.layerName(c.layer), layerItems, (id) => {
          c.layer = Number(id);
          this.rerender();
        }),
      );

    if (d.type === "leader") {
      // Leader Format
      const text = this.textInput("value", "Text");
      const frame = new Segmented<string>(
        "Text frame",
        [
          ["0", "None"],
          ["1", "Rectangle"],
          ["2", "Circle"],
        ],
        String(c.textFrame ?? 0),
        (v) => (c.textFrame = Number(v)),
      );
      frame.el.classList.add("wrap", "compact");
      frame.el.dataset.control = "textFrame";
      body.push(fieldset("Leader format", text.wrap, this.labelled("Text frame", frame.el), layer()));
    } else if (d.type === "center") {
      body.push(fieldset("Dimension format", layer()));
    } else {
      body.push(this.formatGroup(layer()));
    }

    if (d.type !== "center") body.push(this.textGroup());
    body.push(this.lineGroup());
    this.shell.body.replaceChildren(...body);
    // (formatGroup() made the Preview, if this type has one)
    const preview = this.previewEl as HTMLElement | null;
    if (preview) preview.textContent = d.preview;
  }

  /** Dimension Format: the value, its mode, units, prefix and suffix, precision, the layer and the Preview. */
  private formatGroup(layer: HTMLElement) {
    const d = this.d!;
    const c = this.c!;
    const changed = () => this.schedulePreview();
    const value = this.textInput("value", "Value", changed);
    value.input.disabled = c.valueMode === "driven";
    const children: HTMLElement[] = [value.wrap];
    if (d.valueModes?.length) {
      const mode = this.segmented<DimensionValueMode>(
        "Value mode",
        "valueMode",
        d.valueModes.map((m) => [m, VALUE_MODES[m]]),
        (m) => {
          // Driven mirrors geometry other modes hold user value
          value.input.disabled = m === "driven";
          if (m === "driven" || (m === "driving" && !(parseFloat(value.input.value) > 0))) {
            value.input.value = d.measured;
            c.value = d.measured;
          }
          changed();
        },
      );
      children.push(this.labelled("Value mode", mode.el));
      if (c.valueMode === "driving") children.push(Object.assign(document.createElement("div"), { className: "dlg-note", textContent: `Lengths without a unit are in ${d.units}.` }));
    }
    const units = this.segmented<DimensionControls["unitsMode"]>(
      "Units",
      "unitsMode",
      [
        ["in", "Inches"],
        ["mils", "Mils"],
        ["mm", "Millimeters"],
        ["auto", "Automatic"],
      ],
      changed,
    );
    const format = new Segmented<string>(
      "Units format",
      [
        ["0", "1234"],
        ["1", "1234 mm"],
        ["2", "1234 (mm)"],
      ],
      String(c.unitsFormat),
      (v) => {
        c.unitsFormat = Number(v);
        changed();
      },
    );
    format.el.classList.add("wrap", "compact");
    format.el.dataset.control = "unitsFormat";
    const precision = this.chooser(
      "Precision",
      DIMENSION_PRECISIONS[c.precision] ?? String(c.precision),
      DIMENSION_PRECISIONS.map((label, i) => ({ id: String(i), label })),
      (id) => {
        c.precision = Number(id);
        this.rerender();
        changed();
      },
    );
    const prefix = this.textInput("prefix", "Prefix", changed);
    const suffix = this.textInput("suffix", "Suffix", changed);
    const preview = document.createElement("output");
    preview.className = "dp-preview";
    preview.setAttribute("aria-live", "polite");
    this.previewEl = preview;
    children.push(
      this.labelled("Units", units.el),
      this.labelled("Units format", format.el),
      prefix.wrap,
      suffix.wrap,
      this.labelled("Precision", precision),
      layer,
      this.sw("Suppress trailing zeroes", "suppressZeroes", changed),
      this.labelled("Preview", preview),
    );
    return fieldset("Dimension format", ...children);
  }

  /** Dimension Text: font, size, thickness, position, orientation, position mode, alignment, style. */
  private textGroup() {
    const d = this.d!;
    const c = this.c!;
    const fontItems = d.fonts.map((f) => ({ id: f, label: f }));
    const font = this.labelled(
      "Font",
      this.chooser("Font", c.font ?? "(font not found)", fontItems, (id) => {
        c.font = id;
        this.rerender();
      }),
    );
    const width = this.entry("width", "Width", "length", c.width);
    const height = this.entry("height", "Height", "length", c.height);
    const thickness = this.entry("thickness", "Thickness", "length", c.thickness, c.autoThickness);
    width.input.addEventListener("input", () => {
      // onTextSize(): auto thickness follows the width
      const w = width.value();
      if (c.autoThickness && w !== null) thickness.setValue(penSizeForNormal(w));
    });
    const auto = this.sw("Auto thickness", "autoThickness", (on) => {
      thickness.disabled = on;
      const w = width.value();
      if (on && w !== null) thickness.setValue(penSizeForNormal(w));
    });
    const manual = c.textPosition === "manual";
    const x = this.entry("x", "Position X", "length", c.x, !manual);
    const y = this.entry("y", "Position Y", "length", c.y, !manual);
    const orientation = this.entry("orientation", "Orientation", "angle", c.orientation, c.keepAligned);
    const children: HTMLElement[] = [font, row(width.el, height.el), row(thickness.el, auto), row(x.el, y.el), row(orientation.el)];
    // (a leader's text has no position mode)
    if (d.type !== "leader") {
      const position = this.segmented<DimensionControls["textPosition"]>(
        "Position mode",
        "textPosition",
        [
          ["outside", "Outside"],
          ["inline", "Inline"],
          ["manual", "Manual"],
        ],
        (v) => {
          x.disabled = v !== "manual";
          y.disabled = v !== "manual";
        },
      );
      children.push(this.labelled("Position mode", position.el));
    }
    children.push(this.sw("Keep aligned with dimension", "keepAligned", (on) => (orientation.disabled = on)));
    children.push(row(this.sw("Bold", "bold"), this.sw("Italic", "italic"), this.sw("Mirrored", "mirrored")));
    const hAlign = this.segmented<"left" | "center" | "right">("Horizontal justification", "hAlign", [
      ["left", "Left"],
      ["center", "Center"],
      ["right", "Right"],
    ]);
    children.push(this.labelled("Horizontal", hAlign.el));
    return fieldset("Dimension text", ...children);
  }

  /** Dimension Line: thickness, arrows, extension lines. */
  private lineGroup() {
    const d = this.d!;
    const c = this.c!;
    const children: HTMLElement[] = [row(this.entry("lineThickness", "Line thickness", "length", c.lineThickness).el)];
    // (a center mark has no arrows or extension lines)
    if (d.type !== "center") {
      children.push(row(this.entry("arrowLength", "Arrow length", "length", c.arrowLength).el));
      children.push(row(this.entry("extensionOffset", "Extension line offset", "length", c.extensionOffset).el));
    }
    if (c.extensionOvershoot !== undefined) children.push(row(this.entry("extensionOvershoot", "Extension line overshoot", "length", c.extensionOvershoot).el));
    const arrows = this.segmented<DimensionControls["arrowDirection"]>("Arrow direction", "arrowDirection", [
      ["inward", "Inward"],
      ["outward", "Outward"],
    ]);
    children.push(this.labelled("Arrow direction", arrows.el));
    return fieldset("Dimension line", ...children);
  }

  /** updatePreviewText(): the text for the controls as they are, from the core (Properties… only: a new leader has none). */
  private schedulePreview() {
    if (!this.kiid || !this.previewEl) return;
    window.clearTimeout(this.previewTimer);
    this.previewTimer = window.setTimeout(() => void this.updatePreview(), 150);
  }

  private async updatePreview() {
    const kiid = this.kiid;
    const typed = this.read(false);
    if (!kiid || typeof typed === "string") return;
    const seq = ++this.previewSeq;
    const r = await this.deps.client.request("sharedcopper.edit.v1.SetDimensionProperties", { kiid, controls: typed, preview: true });
    if (seq === this.previewSeq && this.previewEl && r.ok && r.preview !== undefined) this.previewEl.textContent = r.preview;
  }

  /** Render again after a menu choice, keeping what was typed. */
  private rerender() {
    const typed = this.read(false);
    if (typeof typed !== "string") this.c = typed;
    const preview = this.previewEl?.textContent;
    this.render();
    if (preview !== undefined && preview !== null && this.previewEl) this.previewEl.textContent = preview;
  }

  /** The controls from the entries, or the first entry's error. @a strict: blank entries are errors. */
  private read(strict = true): DimensionControls | string {
    const c = structuredClone(this.c!);
    const out = c as unknown as Record<string, unknown>;
    for (const [key, e] of this.entries) {
      // (a disabled entry keeps what it shows: the auto thickness, a position or orientation not in use)
      if (e.input.disabled) {
        const v = e.value();
        if (v !== null) out[key] = v;
        continue;
      }
      const v = e.value();
      if (v === null) {
        if (!strict) continue;
        const label = e.el.querySelector("label")?.textContent ?? key;
        return `${label}: enter ${e.kind === "angle" ? "an angle in degrees" : "a length in mm"}.`;
      }
      out[key] = v;
    }
    return c;
  }
}
