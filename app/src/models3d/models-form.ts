// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A footprint's 3D models and its extruded body, as KiCad's 3D Models page has them (PANEL_FP_PROPERTIES_3D_MODEL), with
// the footprint in 3D beside them that follows each change. Footprint Properties in the footprint editor has it as a
// page, and a footprint on a board has it in a dialog of its own (board-models.ts).

import "./models3d.css";
import type { CoreClient } from "../client";
import { row as inRow, Segmented, Switch } from "../collab/controls";
import type { Values } from "../collab/values";
import { field, type FilesPage, group, iconButton, note, textInput } from "../library/properties-parts";
import { h } from "../pages/ui";
import type { FpBody, FpModel } from "../protocol";
import { EMBED, embeddedName, sentence, type ModelPlace } from "../view3d/model-source";
import type { FootprintPreview } from "./preview";

const MM = 1_000_000;
/** What KiCad draws an extruded body in when it has no color of its own (EXTRUDED_3D_BODY::GetDefaultColor()). */
const MATERIAL_COLORS: Record<FpBody["material"], string> = { plastic: "#333333", matte: "#666666", metal: "#B3B3B3", copper: "#B87333" };

type Vector = [number, number, number];

/** A model as KiCad adds one. */
const NEW = (file: string): FpModel => ({ file, show: true, opacity: 1, offset: [0, 0, 0], scale: [1, 1, 1], rotation: [0, 0, 0] });

export interface ModelsFormOptions {
  client: CoreClient;
  /** The footprint, and its name in its library. */
  kiid: string;
  name: string;
  values: { entry: Values<"models">["entry"] };
  files: FilesPage;
  place: ModelPlace;
}

interface Row {
  model: FpModel;
  why: HTMLElement;
}

export class ModelsForm {
  readonly el = h("div", { className: "models-form" });
  private readonly list = h("div", { className: "dlg-stack" });
  private readonly bodyBox = h("div", { className: "symbol-group" });
  private readonly body: HTMLElement;
  private readonly stage = h("div", { className: "models-preview" });
  private preview: FootprintPreview | null = null;
  private started = false;
  private stopped = false;
  /** By file: why it isn't shown. */
  private missing = new Map<string, string>();
  private rows: Row[] = [];

  /** @a c is changed in place. */
  constructor(
    private readonly c: { models: FpModel[]; body: FpBody | null; height: number },
    private readonly opts: ModelsFormOptions,
  ) {
    const picker = h("input", { type: "file", accept: ".step,.stp,.stpz,.igs,.iges,.wrl,.wrz,.x3d,.gz", hidden: true, "aria-hidden": "true" });
    picker.addEventListener("change", () => void this.embed([...(picker.files ?? [])]).finally(() => (picker.value = "")));
    const body = new Switch("Extrude a body from the footprint", !!c.body, (on) => {
      // (KiCad's defaults, but for the height: it starts from the footprint's own)
      c.body = on ? { height: c.height || MM, standoff: 0, layer: "auto", color: "", material: "plastic", show: true, offset: [0, 0, 0], scale: [1, 1, 1], rotation: [0, 0, 0] } : null;
      this.renderBody();
      this.changed();
    });
    const add = h(
      "div",
      { className: "props-actions" },
      h("button", { type: "button", text: "Add from Library…", onclick: () => void this.choose(null) }),
      h("button", { type: "button", text: "Embed Model File…", onclick: () => picker.click() }),
      h("button", { type: "button", text: "Add by Path", onclick: () => this.add("") }),
      picker,
    );
    this.body = group("Extruded body", note("A simple 3D body for a footprint without a model."), body.el, this.bodyBox);
    const fields = h("div", { className: "dlg-stack" }, group("3D models", this.list, add), this.body);
    this.el.append(this.stage, fields);
    this.render();
    this.renderBody();
  }

  /** On screen now: the preview (and three.js with it) is loaded the first time. */
  async start() {
    if (this.started) return;
    this.started = true;
    try {
      const preview = await this.makePreview((missing) => {
        this.missing = missing;
        for (const r of this.rows) this.say(r);
      });
      if (this.stopped) return preview.dispose();
      this.preview = preview;
      this.stage.append(preview.el);
      this.changed();
    } catch (e) {
      this.stage.append(note(`The 3D preview didn't load: ${(e as Error).message}`));
    }
  }

  private async makePreview(onMissing: (missing: Map<string, string>) => void) {
    const { FootprintPreview } = await import("./preview");
    const { client, kiid, place, files } = this.opts;
    // (A library's footprint isn't on a board, where the server has its embedded files)
    return new FootprintPreview({ client, kiid, place, held: (name) => files.held(name, !place.board), onMissing });
  }

  /** Only to look at: the values, without what changes them. */
  lock() {
    for (const el of this.el.querySelectorAll<HTMLElement>(".props-actions, .fp-model-file button")) el.hidden = true;
    this.body.hidden = !this.c.body;
    for (const el of this.el.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button")) el.disabled = true;
  }

  /** The dialog closed. */
  stop() {
    this.stopped = true;
    this.preview?.dispose();
    this.preview = null;
  }

  /** The preview follows. */
  changed() {
    this.preview?.show(this.c.models, this.c.body);
  }

  /** For tests: the preview, once it is there. */
  get shown() {
    return this.preview;
  }

  private add(file: string) {
    this.c.models.push(NEW(file));
    this.render();
    this.changed();
    this.list.querySelector<HTMLInputElement>(".fp-model:last-child input")?.focus();
  }

  private async embed(files: File[]) {
    await this.opts.files.add(files);
    for (const f of files) {
      // (The same file again is the one there already, with what it holds now)
      if (!this.c.models.some((m) => m.file === EMBED + f.name)) this.add(EMBED + f.name);
    }
    this.changed();
  }

  /** Pick one of KiCad's or the project's models, for @a model or as another one. */
  private async choose(model: FpModel | null) {
    const { chooseModel } = await import("./model-chooser");
    const others = this.c.models.filter((m) => m !== model && m.file.trim());
    const { place, name } = this.opts;
    const file = await chooseModel({
      project: place.project,
      footprint: name,
      current: model?.file ?? "",
      preview: () => this.makePreview(() => {}),
      models: (file) => (file ? [...others, { ...(model ?? NEW(file)), file, show: true }] : others),
      body: this.c.body,
    });
    if (!file) return;
    if (!model) return this.add(file);
    this.drop(model);
    model.file = file;
    this.render();
    this.changed();
  }

  /** (KiCad: a model's embedded file goes with it, unless another one uses it.) */
  private drop(model: FpModel) {
    const name = embeddedName(model.file);
    if (name !== null && !this.c.models.some((m) => m !== model && m.file === model.file)) this.opts.files.remove(name);
  }

  private say({ model, why }: Row) {
    const reason = model.show && this.missing.get(model.file.trim());
    why.textContent = reason ? `Not shown. ${sentence(reason)}` : "";
    why.hidden = !reason;
  }

  private render() {
    const { models } = this.c;
    this.rows = [];
    this.list.replaceChildren(
      ...models.map((m, i) => {
        const name = `Model ${i + 1}`;
        const file = textInput(name, m.file, { placeholder: "${KICAD10_3DMODEL_DIR}/Package_SO.3dshapes/SOIC-8.step" });
        file.addEventListener("input", () => (m.file = file.value));
        // (Not at each letter: most of what is typed on the way names nothing)
        file.addEventListener("change", () => this.changed());
        const choose = h("button", { type: "button", "aria-label": `Choose ${name} from the library`, text: "Choose…", onclick: () => void this.choose(m) });
        const remove = iconButton(`Remove ${name}`, "remove", () => {
          this.drop(m);
          models.splice(i, 1);
          this.render();
          this.changed();
        });
        // (The end of a long path says more than its start)
        requestAnimationFrame(() => document.activeElement !== file && (file.scrollLeft = file.scrollWidth));
        const row = { model: m, why: h("p", { className: "dlg-note fp-model-why", role: "status", hidden: true }) };
        this.rows.push(row);
        this.say(row);
        const opacity = this.opts.values.entry("models", "Opacity", "number", m.opacity * 100, (v) => (m.opacity = Math.min(100, Math.max(0, v!)) / 100), { unit: "%", step: [10, 1] });
        const show = new Switch("Show", m.show, (on) => {
          m.show = on;
          this.changed();
        });
        return h("div", { className: "symbol-group fp-model", role: "group", "aria-label": name }, h("div", { className: "symbol-list-row fp-model-file" }, field(name, file), choose, remove), row.why, ...this.placement(m), h("div", { className: "fp-xyz" }, h("span", { className: "field-label", "aria-hidden": "true", text: "Opacity" }), opacity.el, show.el));
      }),
    );
  }

  /** The offset, scale, and rotation of a model or a body. (KiCad's dialogs turn the other way than its files do.) */
  private placement(of: { offset: Vector; scale: Vector; rotation: Vector }) {
    const three = (label: string, key: "offset" | "scale" | "rotation", kind: "length" | "angle" | "number", by: number, step: [number, number]) =>
      h(
        "div",
        { className: "fp-xyz" },
        h("span", { className: "field-label", "aria-hidden": "true", text: label }),
        ...["X", "Y", "Z"].map((axis, i) => {
          const { el } = this.opts.values.entry("models", `${label} ${axis}`, kind, of[key][i] * by || 0, (v) => (of[key][i] = v! / by || 0), { step });
          el.dataset.axis = axis;
          return el;
        }),
      );
    return [three("Offset", "offset", "length", MM, [MM / 2, MM / 10]), three("Scale", "scale", "number", 1, [0.1, 0.02]), three("Rotation", "rotation", "angle", -1, [90, 1])];
  }

  private renderBody() {
    const b = this.c.body;
    const { values } = this.opts;
    this.bodyBox.hidden = !b;
    if (!b) return this.bodyBox.replaceChildren();
    const swatch = h("span", { className: "fp-swatch", "aria-hidden": "true" });
    const color = textInput("Color", b.color, { placeholder: MATERIAL_COLORS[b.material] });
    const paint = () => {
      color.placeholder = MATERIAL_COLORS[b.material];
      swatch.style.background = b.color || MATERIAL_COLORS[b.material];
    };
    color.addEventListener("input", () => {
      b.color = color.value.trim();
      paint();
      if (/^(#([\da-f]{6}|[\da-f]{8}))?$/i.test(b.color)) this.changed();
    });
    const outline = new Segmented<FpBody["layer"]>("Outline from", [["auto", "Automatic"], ["courtyard", "Courtyard"], ["fab", "Fabrication"], ["silkscreen", "Silkscreen"], ["pads", "Pads"]], b.layer, (v) => {
      b.layer = v;
      this.changed();
    });
    const material = new Segmented<FpBody["material"]>("Material", [["plastic", "Plastic"], ["matte", "Matte"], ["metal", "Metal"], ["copper", "Copper"]], b.material, (v) => {
      b.material = v;
      paint();
      this.changed();
    });
    for (const s of [outline, material]) s.el.classList.add("compact", "wrap");
    paint();
    const step: [number, number] = [MM / 2, MM / 10];
    const show = new Switch("Show", b.show, (on) => {
      b.show = on;
      this.changed();
    });
    this.bodyBox.replaceChildren(
      inRow(
        values.entry("models", "Overall height", "length", b.height, (v) => (b.height = v!), { step }).el,
        values.entry("models", "Standoff height", "length", b.standoff, (v) => (b.standoff = v!), { step }).el,
      ),
      labeled("Outline from", outline.el),
      labeled("Material", material.el),
      h("div", { className: "symbol-list-row fp-color" }, field("Color", color), swatch),
      ...this.placement(b),
      show.el,
    );
  }
}

export const labeled = (label: string, control: HTMLElement) => h("div", { className: "field" }, h("span", { "aria-hidden": "true", text: label }), control);
