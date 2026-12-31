// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's microwave shapes (Draw Microwave Gaps, Stubs, Arc Stubs, Polygonal Shapes, and Lines): footprints made from a
// few sizes, on KiCad's code in the core (core-harness/src/microwave.h). The dialog shows the shape as the fields
// change; then it follows the pointer to its place, as a library's footprint does. An inductor's two ends are clicked
// first, so its dialog places it.

import type { CoreClient } from "../client";
import type { MicrowaveShape, MicrowaveShapeInfo } from "../protocol";
import { h } from "../pages/ui";
import { Entry, labelled, row, Segmented } from "./controls";
import { DialogShell } from "./dialog-shell";
import { drawPreview, type PlacedPreview } from "./footprints";
import type { MenuItem } from "./menu";
import type { Picked, PickLine } from "./point-picker";
import type { ToolSession } from "./session";

export type MicrowaveKind = MicrowaveShape["shape"];
type At = { x: number; y: number };

const TITLES: Record<MicrowaveKind, string> = {
  gap: "Microwave Gap",
  stub: "Microwave Stub",
  arcStub: "Microwave Arc Stub",
  polygon: "Microwave Polygon",
  inductor: "Microwave Inductor",
};

/** What the first field is, for the shapes that have one size. */
const SIZES: Partial<Record<MicrowaveKind, string>> = { gap: "Gap", stub: "Stub length", arcStub: "Radius" };

/** The Draw menu's Microwave Shapes. */
export const microwaveMenu = (): MenuItem => ({
  id: "microwave",
  label: "Microwave Shapes",
  icon: "microwaveStub",
  submenu: [
    { id: "microwave:gap", label: "Gap…", icon: "microwaveGap" },
    { id: "microwave:stub", label: "Stub…", icon: "microwaveStub" },
    { id: "microwave:arcStub", label: "Arc Stub…", icon: "microwaveArcStub" },
    { id: "microwave:polygon", label: "Polygon…", icon: "polygon" },
    { id: "microwave:inductor", label: "Inductor…", icon: "microwaveInductor" },
  ],
});

const MM = 1e6;

/** Only the copper of @a preview: a new footprint's default texts say nothing about the shape. */
function copperOf(preview: PlacedPreview): PlacedPreview {
  const copper = preview.layers.copper ?? [];
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const points of copper) {
    for (let i = 0; i + 1 < points.length; i += 2) {
      x0 = Math.min(x0, points[i]);
      x1 = Math.max(x1, points[i]);
      y0 = Math.min(y0, points[i + 1]);
      y1 = Math.max(y1, points[i + 1]);
    }
  }
  return { layers: { copper }, bbox: copper.length ? [x0, y0, x1 - x0, y1 - y0] : preview.bbox };
}

export interface MicrowaveDialogDeps {
  client: CoreClient;
  session: ToolSession;
  status(text: string): void;
  pick(kind: "point", prompt: string, line?: PickLine): Promise<Picked>;
  select(kiids: string[]): Promise<unknown>;
  /** The shape follows the pointer until a click places it. */
  place(name: string, preview: PlacedPreview, shape: MicrowaveShape): void;
}

export class MicrowaveDialog {
  private readonly shell: DialogShell;
  private readonly canvas = h("canvas", { width: 640, height: 300 });
  private readonly note = h("p", { className: "mw-note" });
  private kind: MicrowaveKind = "gap";
  /** What the fields start with: what was placed last, but for the track width, which is the board's. */
  private readonly last = {
    size: { stub: 5 * MM, arcStub: 5 * MM } as Partial<Record<MicrowaveKind, number>>,
    angle: 60,
    type: "normal" as "normal" | "symmetrical" | "mirrored",
  };
  private file: { name: string; text: string } | null = null;
  private ends: { start: At; end: At } | null = null;
  private fields: Partial<Record<"width" | "size" | "angle" | "x" | "y" | "length", Entry>> = {};
  private value: HTMLInputElement | null = null;
  private seq = 0;
  /** The shape of the fields, when they make one. */
  private shown: PlacedPreview | null = null;

  constructor(private readonly deps: MicrowaveDialogDeps) {
    this.shell = new DialogShell("microwave-shape", "Microwave Shape", "Place", () => this.ok(), "microwave-shapes");
    this.shell.dialog.classList.add("microwave-dialog");
    this.canvas.setAttribute("role", "img");
    this.canvas.setAttribute("aria-label", "Preview of the shape");
    this.note.setAttribute("aria-live", "polite");
  }

  get isOpen() {
    return this.shell.dialog.open;
  }

  async open(kind: MicrowaveKind) {
    this.ends = null;
    if (kind === "inductor") {
      const start = await this.deps.pick("point", "Click where the inductor starts.");
      if (start?.kind !== "point") return;
      const end = await this.deps.pick("point", "Click where the inductor ends.", { from: { x: start.x, y: start.y } });
      if (end?.kind !== "point") return;
      this.ends = { start: { x: start.x, y: start.y }, end: { x: end.x, y: end.y } };
    }
    this.kind = kind;
    this.shown = null;
    // The board's track width now; a polygon's own size comes with it
    const first = await this.request({ shape: kind, ...(kind === "polygon" && this.file ? { file: this.file.text } : {}) });
    this.shell.dialog.querySelector("h3")!.textContent = TITLES[kind];
    this.render(first);
    drawPreview(this.canvas, null);
    this.shell.open();
    await this.preview();
  }

  private request(shape: MicrowaveShape) {
    return this.deps.client.request("sharedcopper.board.v1.MicrowaveShape", shape);
  }

  private entry(key: keyof typeof this.fields, label: string, value: number, kind: "length" | "angle" = "length") {
    const e = new Entry(label, kind, value);
    e.input.dataset.control = key;
    e.input.addEventListener("input", () => void this.preview());
    this.fields[key] = e;
    return e.el;
  }

  private render(first: MicrowaveShapeInfo) {
    const { kind, last } = this;
    this.fields = {};
    this.value = null;
    const width = this.entry("width", "Track width", first.width);
    const size = SIZES[kind];
    const rows: HTMLElement[] = [];
    if (size) {
      rows.push(row(width, this.entry("size", size, last.size[kind] ?? first.width)));
      if (kind === "arcStub") rows[0].append(this.entry("angle", "Angle", last.angle, "angle"));
    } else if (kind === "polygon") rows.push(...this.polygonRows(width, first));
    else {
      const { start, end } = this.ends!;
      const least = Math.hypot(end.x - start.x, end.y - start.y);
      // (three times the way between the ends has turns to see, at the sizes people draw)
      rows.push(row(width, this.entry("length", "Track length", Math.round((least * 3) / 1e5) * 1e5 || least)));
      this.value = h("input", { type: "text", className: "tp-text", id: "microwave-value", spellcheck: false, autocomplete: "off", placeholder: "L" });
      this.value.dataset.control = "value";
      rows.push(h("div", { className: "tp-text-wrap" }, h("label", { className: "tp-label", text: "Value", for: this.value.id }), this.value));
    }
    this.shell.body.replaceChildren(h("div", { className: "mw-preview" }, this.canvas, this.note), ...rows);
  }

  private polygonRows(width: HTMLElement, first: MicrowaveShapeInfo) {
    const choose = h("button", { type: "button", className: "mw-file", text: "Choose Shape File…" });
    const name = h("span", { className: "mw-file-name", text: this.file?.name ?? "" });
    choose.addEventListener("click", () => void this.chooseFile(name));
    const [x, y] = first.scale ?? [0, 0];
    const type = new Segmented(
      "Outline",
      [
        ["normal", "Normal"],
        ["symmetrical", "Symmetrical"],
        ["mirrored", "Mirrored"],
      ],
      this.last.type,
      (v) => {
        this.last.type = v;
        void this.preview();
      },
    );
    const rows = [h("div", { className: "mw-file-row" }, choose, name), row(width, this.entry("x", "Size X", x), this.entry("y", "Size Y", y)), labelled("Outline", type.el)];
    this.fields.x!.disabled = this.fields.y!.disabled = !first.scale;
    return rows;
  }

  private async chooseFile(name: HTMLElement) {
    const input = h("input", { type: "file" });
    const file = await new Promise<File | null>((resolve) => {
      input.addEventListener("change", () => resolve(input.files?.[0] ?? null));
      input.addEventListener("cancel", () => resolve(null));
      input.click();
    });
    if (!file) return;
    this.file = { name: file.name, text: await file.text() };
    name.textContent = file.name;
    const own = await this.request({ shape: "polygon", file: this.file.text });
    const { x, y } = this.fields;
    if (!x || !y) return;
    x.setValue(own.scale?.[0] ?? 0);
    y.setValue(own.scale?.[1] ?? 0);
    x.disabled = y.disabled = !own.scale;
    await this.preview();
  }

  /** The shape the fields say, or null with those that aren't numbers marked. */
  private read(): MicrowaveShape | null {
    const { fields, kind } = this;
    const v: Partial<Record<keyof typeof fields, number>> = {};
    let ok = true;
    for (const [key, e] of Object.entries(fields)) {
      const n = e.value();
      if (n === null) ok = false;
      else v[key as keyof typeof fields] = n;
    }
    if (!ok) return null;
    const width = v.width!;
    if (kind === "polygon") return this.file && { shape: kind, width, file: this.file.text, scale: [v.x!, v.y!], type: this.last.type };
    if (kind === "inductor") {
      const { start, end } = this.ends!;
      return { shape: kind, width, start: [start.x, start.y], end: [end.x, end.y], length: v.length!, value: this.value!.value.trim() };
    }
    return kind === "arcStub" ? { shape: kind, width, size: v.size!, angle: v.angle! } : { shape: kind, width, size: v.size! };
  }

  /** What the fields make now, or why they make nothing. */
  private async preview() {
    const seq = ++this.seq;
    const shape = this.read();
    const r = shape && (await this.request(shape));
    if (seq !== this.seq) return;
    this.shown = r?.ok && r.preview ? copperOf(r.preview) : null;
    this.shell.error.textContent = "";
    if (r?.ok) this.note.textContent = "";
    else if (r) this.note.textContent = r.error ?? "No preview.";
    else this.note.textContent = this.kind === "polygon" && !this.file ? "Choose a file with the outline's points." : "Enter a number in every field.";
    this.canvas.classList.toggle("none", !this.shown);
    drawPreview(this.canvas, this.shown && { ok: true, ...this.shown });
  }

  private async ok() {
    await this.preview();
    const shape = this.read();
    // (the preview already says why there is no shape)
    if (!shape || !this.shown) return false;
    const { last, kind } = this;
    if (shape.size !== undefined) last.size[kind] = shape.size;
    if (shape.angle !== undefined) last.angle = shape.angle;
    if (kind !== "inductor") {
      this.deps.place(TITLES[kind], this.shown, shape);
      return true;
    }
    let kiid: string | undefined;
    const r = await this.deps.session.edit(async () => {
      const made = await this.deps.client.request("sharedcopper.edit.v1.AddMicrowaveShape", shape);
      kiid = made.kiid;
      return made;
    });
    if (!r.ok) {
      this.shell.error.textContent = r.error ?? "Could not add the inductor.";
      return false;
    }
    if (kiid) await this.deps.select([kiid]);
    this.deps.status(`Placed ${TITLES[kind]}`);
    return true;
  }
}
