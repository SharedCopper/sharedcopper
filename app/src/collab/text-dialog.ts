// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Text Properties, Text Box Properties and Table Properties dialogs on KiCad's code in the core
// (core-harness/src/text_properties.h): what TransferDataToWindow() shows and TransferDataFromWindow() onto the
// item. Opened by Properties… (E) on a text, a footprint's field or text, a text box or a table (one op group),
// and by the drawing tools for the new text, text box or table they wait with (drawing.ts). The dialogs' event
// handlers are here: auto thickness follows the text width (GetPenSizeForNormal()), a border or separator turned
// on gets the layer's line width.

import type { CoreClient } from "../client";
import type { LineStyleId, TableControls, TextControls, TextDialog } from "../protocol";
import { Entry, fieldset, row, Segmented, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import { PopupMenu } from "./menu";
import type { ToolSession } from "./session";

export interface TextDialogDeps {
  client: CoreClient;
  session: ToolSession;
  status(text: string): void;
  /** Its items are on a sheet (tables only; eeschema's dialog is the same without a layer), not on a board. */
  sheet?: boolean;
}

/** What OK does: "" when done, or the error the dialog shows (it stays open). */
type Submit = (controls: TextControls | TableControls) => Promise<string>;

let labelIds = 0;

/** pcbnew's text thickness for a width (GetPenSizeForNormal()). */
const penSizeForNormal = (width: number) => Math.round(width / 8);

export class TextPropertiesDialog {
  private readonly shell: DialogShell;
  private readonly title: HTMLHeadingElement;
  private readonly menu: PopupMenu;
  private d: TextDialog | null = null;
  private c: (TextControls & TableControls) | null = null;
  private submit: Submit | null = null;
  private entries = new Map<string, Entry>();
  /** The last OK's result (tests read it). */
  last: { ok: boolean; error?: string; warnings?: string[] } | null = null;

  constructor(private readonly deps: TextDialogDeps) {
    this.shell = new DialogShell(deps.sheet ? "sch-table-props" : "text-props", "Text Properties", "OK", () => this.ok(), "textMarkup");
    this.shell.dialog.classList.add("text-props-dialog");
    this.title = this.shell.dialog.querySelector("h3")!;
    const menuHost = document.createElement("div");
    menuHost.className = "tg-menu-host";
    this.shell.dialog.append(menuHost);
    this.menu = new PopupMenu(menuHost);
  }

  get shown() {
    return this.shell.dialog.open;
  }

  /** The dialog's kind while it is open (tests). */
  get kind() {
    return this.shown ? (this.d?.kind ?? null) : null;
  }

  /** Properties… of a text, field, text box or table on the board: OK is one op group. */
  async open(kiid: string) {
    const { client, sheet } = this.deps;
    const d = await client.request(sheet ? "sharedcopper.schedit.v1.TableProperties" : "sharedcopper.edit.v1.TextProperties", { kiid });
    if (!d.ok) {
      this.deps.status(d.error ?? "Could not open the item's properties.");
      return;
    }
    await this.run(d, async (controls) => {
      let warnings: string[] | undefined;
      const r = await this.deps.session.edit(async () => {
        if (sheet) return client.request("sharedcopper.schedit.v1.SetTableProperties", { kiid, controls: controls as TableControls });
        const result = await client.request("sharedcopper.edit.v1.SetTextProperties", { kiid, controls });
        warnings = result.warnings;
        return result;
      });
      this.last = { ok: r.ok, error: r.error, warnings };
      if (!r.ok) return r.error ?? "Could not save changes.";
      if (warnings?.length) this.deps.status(warnings.join(" ").replace(/\n/g, " "));
      return "";
    });
  }

  /**
   * The drawing tool's new item: the dialog until @a submit takes its controls (true) or Cancel
   * (false).
   */
  ask(d: TextDialog, submit: Submit): Promise<boolean> {
    return this.run(d, submit);
  }

  close() {
    this.shell.dialog.close("cancel");
  }

  private async run(d: TextDialog, submit: Submit) {
    this.d = d;
    this.c = structuredClone(d.controls) as TextControls & TableControls;
    this.submit = submit;
    this.title.textContent = d.title;
    this.render();
    const closed = this.shell.closed();
    this.shell.open();
    const how = await closed;
    this.submit = null;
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

  /** A button that opens a menu of choices (layers, fonts: too many for a segmented control). */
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
    l.id = `tp-label-${++labelIds}`;
    control.setAttribute("aria-labelledby", l.id);
    const r = row(l, control);
    r.classList.add("tg-row");
    return r;
  }

  private entry(key: string, label: string, kind: "length" | "angle", value: number | null | undefined, disabled = false) {
    const e = new Entry(label, kind, value ?? 0);
    if (value === null || value === undefined) e.input.value = "";
    e.input.dataset.control = key;
    e.disabled = disabled;
    this.entries.set(key, e);
    return e;
  }

  private sw(label: string, key: keyof (TextControls & TableControls), onChange?: (on: boolean) => void) {
    const c = this.c as unknown as Record<string, unknown>;
    const s = new Switch(label, !!c[key], (on) => {
      c[key] = on;
      onChange?.(on);
    });
    s.el.dataset.control = key;
    return s.el;
  }

  private styleChoice(label: string, key: "borderStyle" | "separatorsStyle") {
    const styles = this.d?.lineStyles ?? [];
    const seg = new Segmented<LineStyleId>(
      label,
      styles.map((s) => [s.id, s.label]),
      (this.c![key] ?? "solid") as LineStyleId,
      (v) => (this.c![key] = v),
    );
    seg.el.classList.add("wrap", "compact");
    seg.el.dataset.control = key;
    return seg.el;
  }

  private render() {
    this.entries.clear();
    const d = this.d!;
    this.shell.body.replaceChildren(...(d.kind === "table" ? this.tableBody() : this.textBody()));
  }

  /** DIALOG_TEXT_PROPERTIES and DIALOG_TEXTBOX_PROPERTIES. */
  private textBody(): HTMLElement[] {
    const d = this.d as Extract<TextDialog, { kind: "text" | "textbox" }>;
    const c = this.c!;
    const body: HTMLElement[] = [];
    const multi = d.kind === "textbox" || d.multiLine;
    const label = d.kind === "text" ? d.textLabel : "Text";

    const text: HTMLTextAreaElement | HTMLInputElement = multi ? document.createElement("textarea") : document.createElement("input");
    text.className = "tp-text";
    text.value = c.text;
    text.spellcheck = false;
    if (text instanceof HTMLTextAreaElement) text.rows = 3;
    else text.type = "text";
    text.dataset.control = "text";
    text.setAttribute("aria-label", label);
    text.addEventListener("input", () => (c.text = text.value));
    // Ctrl+Enter is OK, as in pcbnew's multi-line text; Enter makes a new line
    (text as HTMLElement).addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        this.shell.form.requestSubmit();
      }
    });
    const textLabel = Object.assign(document.createElement("label"), { className: "tp-label", textContent: label });
    const textWrap = document.createElement("div");
    textWrap.className = "tp-text-wrap";
    textWrap.append(textLabel, text);
    body.push(textWrap);
    if (d.kind === "text" && d.status) body.push(Object.assign(document.createElement("div"), { className: "dlg-note", textContent: d.status }));

    const layerItems = d.layers.map((l) => ({ id: String(l.id), label: l.name }));
    const fontItems = d.fonts.map((f) => ({ id: f, label: f }));
    const item: HTMLElement[] = [
      this.labelled(
        "Layer",
        this.chooser("Layer", this.layerName(c.layer), layerItems, (id) => {
          c.layer = Number(id);
          this.rerender();
        }),
      ),
      this.labelled(
        "Font",
        this.chooser("Font", c.font ?? "(font not found)", fontItems, (id) => {
          c.font = id;
          this.rerender();
        }),
      ),
    ];
    const switches = row(this.sw("Locked", "locked"), this.sw("Knockout", "knockout"));
    if (c.visible !== undefined) switches.append(this.sw("Show", "visible"));
    if (c.keepUpright !== undefined) switches.append(this.sw("Keep upright", "keepUpright"));
    item.push(switches);
    body.push(fieldset(d.kind === "textbox" ? "Text box" : "Text item", ...item));

    // Size and style
    const width = this.entry("width", d.kind === "textbox" ? "Text width" : "Width", "length", c.width);
    const height = this.entry("height", d.kind === "textbox" ? "Text height" : "Height", "length", c.height);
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
    const style = row(this.sw("Bold", "bold"), this.sw("Italic", "italic"), this.sw("Mirrored", "mirrored"));
    const hAlign = new Segmented<TextControls["hAlign"]>(
      "Horizontal justification",
      [
        ["left", "Left"],
        ["center", "Center"],
        ["right", "Right"],
      ],
      c.hAlign,
      (v) => (c.hAlign = v),
    );
    hAlign.el.dataset.control = "hAlign";
    const vAlign = new Segmented<TextControls["vAlign"]>(
      "Vertical justification",
      [
        ["top", "Top"],
        ["center", "Center"],
        ["bottom", "Bottom"],
      ],
      c.vAlign,
      (v) => (c.vAlign = v),
    );
    vAlign.el.dataset.control = "vAlign";
    body.push(
      fieldset(
        "Size and style",
        row(width.el, height.el),
        row(thickness.el, auto),
        style,
        this.labelled("Horizontal", hAlign.el),
        this.labelled("Vertical", vAlign.el),
      ),
    );

    // Position and orientation
    const orientation = this.entry("orientation", "Orientation", "angle", c.orientation);
    if (d.kind === "text") {
      const rel = d.relative;
      const x = this.entry("x", rel ? "Offset X" : "Position X", "length", c.x);
      const y = this.entry("y", rel ? "Offset Y" : "Position Y", "length", c.y);
      body.push(fieldset("Position and orientation", row(x.el, y.el), row(orientation.el)));
    } else {
      body.push(fieldset("Orientation", row(orientation.el)));
      const borderWidth = this.entry("borderWidth", "Border width", "length", c.borderWidth, !c.border);
      const border = this.sw("Show border", "border", (on) => {
        // onBorderChecked(): a border turned on gets the layer's line width
        if (on && (borderWidth.value() ?? 0) <= 0 && d.defaultLineWidth !== undefined) borderWidth.setValue(d.defaultLineWidth);
        borderWidth.disabled = !on;
        styleEl.querySelectorAll("button").forEach((b) => (b.disabled = !on));
      });
      const styleEl = this.styleChoice("Border style", "borderStyle");
      styleEl.querySelectorAll("button").forEach((b) => (b.disabled = !c.border));
      body.push(fieldset("Border", border, row(borderWidth.el), this.labelled("Style", styleEl)));
    }
    return body;
  }

  /** DIALOG_TABLE_PROPERTIES. */
  private tableBody(): HTMLElement[] {
    const d = this.d as Extract<TextDialog, { kind: "table" }>;
    const c = this.c!;
    const grid = document.createElement("table");
    grid.className = "tp-cells";
    grid.setAttribute("aria-label", "Cell contents");
    const total = d.colWidths.reduce((a, b) => a + b, 0) || 1;
    c.cells.forEach((cells, r) => {
      const tr = grid.insertRow();
      cells.forEach((text, col) => {
        const td = tr.insertCell();
        td.style.width = `${(100 * d.colWidths[col]) / total}%`;
        const input = document.createElement("textarea");
        input.rows = 1;
        input.value = text;
        input.spellcheck = false;
        input.dataset.row = String(r);
        input.dataset.col = String(col);
        input.setAttribute("aria-label", `Row ${r + 1}, column ${col + 1}`);
        // A cell a span covers is not edited
        if (d.covered[r]?.[col]) {
          input.disabled = true;
          td.classList.add("covered");
        }
        input.addEventListener("input", () => (c.cells[r][col] = input.value));
        td.append(input);
      });
    });
    const gridWrap = document.createElement("div");
    gridWrap.className = "tp-cells-wrap";
    gridWrap.append(grid);

    const layerItems = d.layers.map((l) => ({ id: String(l.id), label: l.name }));
    const locked = this.sw("Locked", "locked");
    // (A sheet's table has no layer to choose)
    const props = this.deps.sheet
      ? row(locked)
      : fieldset(
          "Table",
          this.labelled(
            "Layer",
            this.chooser("Layer", this.layerName(c.layer), layerItems, (id) => {
              c.layer = Number(id);
              this.rerender();
            }),
          ),
          locked,
        );
    // (On a sheet, a line of no width is as wide as Schematic Setup says)
    const widthNote = () =>
      this.deps.sheet ? [Object.assign(document.createElement("div"), { className: "dlg-note", textContent: "0 uses the default line width." })] : [];

    // onBorderChecked() / onHeaderChecked(): a line turned on gets the layer's line width
    const borderWidth = this.entry("borderWidth", "Border width", "length", c.borderWidth, !(c.border || c.headerBorder));
    const borderStyle = this.styleChoice("Border style", "borderStyle");
    const sepWidth = this.entry("separatorsWidth", "Separator width", "length", c.separatorsWidth, !(c.rowSeparators || c.colSeparators));
    const sepStyle = this.styleChoice("Separator style", "separatorsStyle");
    const headed = () => grid.classList.toggle("headed", !!c.headerBorder);
    headed();
    const enable = () => {
      headed();
      const b = c.border || c.headerBorder;
      const s = c.rowSeparators || c.colSeparators;
      if (b && (borderWidth.value() ?? -1) < 0 && d.defaultLineWidth !== undefined) borderWidth.setValue(d.defaultLineWidth);
      if (s && (sepWidth.value() ?? -1) < 0 && d.defaultLineWidth !== undefined) sepWidth.setValue(d.defaultLineWidth);
      borderWidth.disabled = !b;
      sepWidth.disabled = !s;
      borderStyle.querySelectorAll("button").forEach((x) => (x.disabled = !b));
      sepStyle.querySelectorAll("button").forEach((x) => (x.disabled = !s));
    };
    const borders = fieldset(
      "Borders",
      row(this.sw("External border", "border", enable), this.sw("Header border", "headerBorder", enable)),
      row(borderWidth.el),
      ...widthNote(),
      this.labelled("Style", borderStyle),
    );
    const separators = fieldset(
      "Separators",
      row(this.sw("Row lines", "rowSeparators", enable), this.sw("Column lines", "colSeparators", enable)),
      row(sepWidth.el),
      ...widthNote(),
      this.labelled("Style", sepStyle),
    );
    // (the disabled states as the dialog shows them, without filling in widths)
    borderStyle.querySelectorAll("button").forEach((x) => (x.disabled = !(c.border || c.headerBorder)));
    sepStyle.querySelectorAll("button").forEach((x) => (x.disabled = !(c.rowSeparators || c.colSeparators)));
    const label = Object.assign(document.createElement("div"), { className: "tp-label", textContent: "Cell contents" });
    return [label, gridWrap, props, borders, separators];
  }

  /** Render again after a menu choice, keeping what was typed. */
  private rerender() {
    const typed = this.read(false);
    if (typeof typed !== "string") this.c = typed as TextControls & TableControls;
    this.render();
  }

  /** The controls from the entries, or the first entry's error. @a strict: blank lengths are errors. */
  private read(strict = true): (TextControls & TableControls) | string {
    const c = structuredClone(this.c!);
    const out = c as unknown as Record<string, unknown>;
    for (const [key, e] of this.entries) {
      if (e.input.disabled && (key === "borderWidth" || key === "separatorsWidth")) {
        // A disabled width keeps what it shows (blank: none)
        out[key] = e.input.value.trim() ? e.value() : null;
        continue;
      }
      if (key === "thickness" && c.autoThickness) {
        out[key] = e.value() ?? c.thickness;
        continue;
      }
      if (!e.input.value.trim() && (key === "borderWidth" || key === "separatorsWidth")) {
        out[key] = null;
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
