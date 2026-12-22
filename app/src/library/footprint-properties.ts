// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's Footprint Properties dialog (DIALOG_FOOTPRINT_PROPERTIES_FP_EDITOR): a footprint's name, fields, attributes,
// clearances, pad connections, layers, 3D models, and embedded files. The core reads and sets them
// (core-harness/src/fp_properties.h); OK sends only what was changed here, as one edit, so someone else's change of
// another value meanwhile stays.

import type { CoreClient } from "../client";
import { Combo } from "../collab/combo";
import { Entry, row as inRow, Segmented, Switch } from "../collab/controls";
import { DialogShell } from "../collab/dialog-shell";
import { h } from "../pages/ui";
import type { EditResult, FpBody, FpModel, FpProperties, FpPropertyChanges, FpPropertyField, LibFootprintRow, LayerChoice } from "../protocol";
import type { LibraryEditor } from "./editor";
import { field, FilesPage, group, iconButton, note, same, TextList, textInput } from "./properties-parts";

export interface FootprintPropertiesDeps {
  client: CoreClient;
  editor: LibraryEditor<LibFootprintRow>;
  row: LibFootprintRow;
  /** The canvas's active layer, which a new field goes on. */
  activeLayer: number;
  status(text: string): void;
}

const PAGES = [
  ["general", "General"],
  ["fields", "Fields"],
  ["clearances", "Clearances"],
  ["pads", "Pads"],
  ["layers", "Layers"],
  ["models", "3D Models"],
  ["files", "Files"],
] as const;
type Page = (typeof PAGES)[number][0];

/** The page each of the core's refusals is about ("at"). */
const PAGE_OF: Record<string, Page> = { name: "general", fields: "fields", clearance: "clearances", jumperGroups: "pads", stackup: "layers", privateLayers: "layers", models: "models", body: "models", embedded: "files" };

const MM = 1_000_000;
const EMBEDDED = "kicad-embed://";
/** What KiCad draws an extruded body in when it has no color of its own (EXTRUDED_3D_BODY::GetDefaultColor()). */
const MATERIAL_COLORS: Record<FpBody["material"], string> = { plastic: "#333333", matte: "#666666", metal: "#B3B3B3", copper: "#B87333" };

type Invalid = { page: Page; text: string; input: HTMLInputElement };

/** Entries that write a value into the dialog's copy of the properties, and what is wrong with them. */
class Values {
  private readonly checks: (() => Invalid | null)[] = [];

  /** @a set gets the value when it is right, and null for an empty optional one (its placeholder says what applies). */
  entry(page: Page, label: string, kind: "length" | "angle" | "number", value: number | null, set: (v: number | null) => void, opts: { optional?: string; unit?: string } = {}) {
    const e = new Entry(label, kind, value ?? 0, opts.unit ? { unit: opts.unit } : {});
    if (value === null) e.input.value = "";
    if (opts.optional) e.input.placeholder = opts.optional;
    const was = e.input.value;
    const blank = () => opts.optional !== undefined && !e.input.value.trim();
    const check = () => {
      // (What wasn't typed in keeps its digits)
      if (!e.input.isConnected) return null;
      if (e.input.value === was) return set(value), null;
      const v = blank() ? null : e.value();
      if (v === null && !blank()) return { page, text: `${label}: enter ${kind === "length" ? "a length, such as 0.5 mm or 20 mil" : kind === "angle" ? "an angle in degrees" : "a number"}.`, input: e.input };
      set(v);
      return null;
    };
    this.checks.push(check);
    e.input.addEventListener("change", check);
    return e;
  }

  /** The first one that isn't right. */
  invalid() {
    for (const check of this.checks) {
      const wrong = check();
      if (wrong) return wrong;
    }
    return null;
  }
}

/** What can only be looked at. */
function disable(el: HTMLElement) {
  for (const x of el.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button")) if (!["Download", "Details"].includes(x.textContent ?? "")) x.disabled = true;
}

// ---- Fields

interface FieldRow extends FpPropertyField {
  was: FpPropertyField | null;
}

class FieldsPage {
  readonly el = h("div", { className: "dlg-stack" });
  private readonly rows: FieldRow[];
  private readonly removed: string[] = [];
  private readonly body = h("tbody");
  private readonly open = new Set<FieldRow>();

  constructor(
    fields: FpPropertyField[],
    private readonly layers: LayerChoice[],
    private readonly values: Values,
    private readonly fresh: (count: number) => Promise<FpPropertyField>,
    private readonly editable: boolean,
  ) {
    this.rows = fields.map((f) => ({ ...f, was: f }));
    const head = ["Name", "Value", "Show", ""].map((t) => h("th", { scope: "col", text: t }));
    head[3].setAttribute("aria-label", "Details and delete");
    const add = h("button", { type: "button", text: "Add Field", onclick: () => void this.add() });
    this.el.append(h("div", { className: "net-table-scroll symbol-fields" }, h("table", { className: "net-table", "aria-label": "Fields" }, h("thead", {}, h("tr", {}, ...head)), this.body)), h("div", {}, add));
    this.render();
  }

  private async add() {
    this.rows.push({ ...(await this.fresh(this.rows.length)), was: null });
    this.render();
    const name = [...this.body.querySelectorAll<HTMLInputElement>("input[aria-label='Field name']")].at(-1);
    name?.focus();
    name?.select();
  }

  private details(r: FieldRow) {
    const label = r.name || "New field";
    const layer = new Combo("Layer", this.layers.map((l) => l.name), this.layers.find((l) => l.id === r.layer)?.name ?? "");
    const mirrored = new Switch("Mirrored", r.mirrored, (on) => (r.mirrored = on));
    const pick = () => {
      const to = this.layers.find((l) => l.name === layer.get());
      if (!to || to.id === r.layer) return;
      r.layer = to.id;
      // (KiCad: text on the back is mirrored)
      r.mirrored = to.name.startsWith("B.");
      mirrored.set(r.mirrored);
    };
    layer.input.addEventListener("change", pick);
    layer.input.addEventListener("blur", pick);
    const at = (text: string, kind: "length" | "angle", key: "width" | "height" | "thickness" | "x" | "y" | "angle") => this.values.entry("fields", text, kind, r[key], (v) => (r[key] = v!)).el;
    const flag = (text: string, key: "italic" | "upright" | "knockout") => new Switch(text, r[key], (on) => (r[key] = on)).el;
    return h(
      "div",
      { className: "symbol-group", role: "group", "aria-label": `${label}: details` },
      layer.el,
      inRow(at("Width", "length", "width"), at("Height", "length", "height"), at("Thickness", "length", "thickness")),
      inRow(at("Position X", "length", "x"), at("Position Y", "length", "y"), at("Angle", "angle", "angle")),
      h("div", { className: "symbol-switches" }, flag("Italic", "italic"), flag("Keep upright", "upright"), flag("Knockout", "knockout"), mirrored.el),
    );
  }

  private render() {
    this.body.replaceChildren(
      ...this.rows.flatMap((r) => {
        const label = r.name || "New field";
        const name = r.mandatory ? h("span", { text: r.name }) : textInput("Field name", r.name);
        if (name instanceof HTMLInputElement) name.addEventListener("input", () => (r.name = name.value));
        const text = textInput(`${label}: value`, r.text);
        text.addEventListener("input", () => (r.text = text.value));
        const show = new Switch(`Show ${label}`, r.visible, (on) => (r.visible = on));
        show.el.classList.add("symbol-bare-switch");
        const more = h("tr", { className: "field-details" }, h("td", { colspan: 4 }));
        const button = h("button", { type: "button", text: "Details", "aria-label": `${label}: details` });
        const toggle = (on: boolean) => {
          if (on) this.open.add(r);
          else this.open.delete(r);
          button.setAttribute("aria-expanded", String(on));
          more.hidden = !on;
          if (!on || more.firstElementChild!.firstChild) return;
          more.firstElementChild!.append(this.details(r));
          if (!this.editable) disable(more);
        };
        button.addEventListener("click", () => toggle(!this.open.has(r)));
        toggle(this.open.has(r));
        const buttons: HTMLElement[] = [button];
        if (!r.mandatory) {
          buttons.push(
            iconButton(`Delete ${label}`, "remove", () => {
              if (r.was) this.removed.push(r.kiid);
              this.rows.splice(this.rows.indexOf(r), 1);
              this.open.delete(r);
              this.render();
            }),
          );
        }
        return [h("tr", {}, h("td", {}, name), h("td", {}, text), h("td", {}, show.el), h("td", {}, h("div", { className: "symbol-row-buttons" }, ...buttons))), more];
      }),
    );
  }

  changes(): Pick<FpPropertyChanges, "fields" | "removedFields"> {
    const fields = this.rows.flatMap((r) => {
      const { was, kiid, mandatory, ...now } = { ...r, name: r.name.trim() };
      const keys = (Object.keys(now) as (keyof typeof now)[]).filter((k) => !was || now[k] !== was[k]);
      if (!keys.length) return [];
      // (The layer sets the mirroring, so the two go together)
      if (keys.includes("layer") && !keys.includes("mirrored")) keys.push("mirrored");
      return [{ ...(was ? { kiid } : {}), ...Object.fromEntries(keys.map((k) => [k, now[k]])) }];
    });
    return { ...(fields.length ? { fields } : {}), ...(this.removed.length ? { removedFields: this.removed } : {}) };
  }
}

// ---- Layers

/** User layers, in order, each with a Remove. */
class LayerList {
  readonly el = h("div", { className: "symbol-list" });
  private readonly rows = h("div", { className: "symbol-list" });

  /** @a ids is changed in place. */
  constructor(
    private readonly noun: string,
    private readonly choices: LayerChoice[],
    private ids: number[],
    private readonly set: (ids: number[]) => void,
  ) {
    this.el.append(this.rows, h("div", {}, h("button", { type: "button", text: `Add ${noun}`, onclick: () => this.add() })));
    this.render();
  }

  private change(ids: number[]) {
    this.ids = ids;
    this.set(this.choices.map((c) => c.id).filter((id) => ids.includes(id)));
    this.render();
  }

  private add() {
    // (KiCad adds the next one too)
    const next = this.choices.find((c) => !this.ids.includes(c.id));
    if (!next) return;
    this.change([...this.ids, next.id]);
    this.rows.querySelector<HTMLInputElement>(".symbol-list-row:last-child input")?.focus();
  }

  private render() {
    this.rows.replaceChildren(
      ...this.ids.map((id, i) => {
        const name = this.choices.find((c) => c.id === id)?.name ?? String(id);
        const pick = new Combo(`${this.noun} ${i + 1}`, this.choices.filter((c) => c.id === id || !this.ids.includes(c.id)).map((c) => c.name), name);
        pick.el.classList.add("bare-combo");
        pick.input.addEventListener("blur", () => {
          const to = this.choices.find((c) => c.name === pick.get());
          if (!to) pick.input.value = name;
          else if (to.id !== id) this.change(this.ids.map((x) => (x === id ? to.id : x)));
        });
        return h("div", { className: "symbol-list-row" }, pick.el, iconButton(`Remove ${name}`, "remove", () => this.change(this.ids.filter((x) => x !== id))));
      }),
    );
  }
}

// ---- 3D models

type Vector = [number, number, number];

/** The offset, scale, and rotation of a model or a body. */
function placement(values: Values, of: { offset: Vector; scale: Vector; rotation: Vector }) {
  const three = (label: string, key: "offset" | "scale" | "rotation", kind: "length" | "angle" | "number", by: number) =>
    inRow(...["X", "Y", "Z"].map((axis, i) => values.entry("models", `${label} ${axis}`, kind, of[key][i] * by, (v) => (of[key][i] = v! / by)).el));
  return [three("Offset", "offset", "length", MM), three("Scale", "scale", "number", 1), three("Rotation", "rotation", "angle", 1)];
}

class ModelsPage {
  readonly el = h("div", { className: "dlg-stack" });
  private readonly list = h("div", { className: "dlg-stack" });
  private readonly bodyBox = h("div", { className: "symbol-group" });

  constructor(
    private readonly c: FpProperties,
    private readonly values: Values,
    private readonly files: FilesPage,
  ) {
    const picker = h("input", { type: "file", accept: ".step,.stp,.stpz,.wrl,.wrz,.gz", hidden: true, "aria-hidden": "true" });
    picker.addEventListener("change", () => void this.embed([...(picker.files ?? [])]).finally(() => (picker.value = "")));
    const body = new Switch("Extrude a body from the footprint", !!c.body, (on) => {
      // (KiCad's defaults, but for the height: it starts from the footprint's own)
      c.body = on ? { height: c.height || MM, standoff: 0, layer: "auto", color: "", material: "plastic", show: true, offset: [0, 0, 0], scale: [1, 1, 1], rotation: [0, 0, 0] } : null;
      this.renderBody();
    });
    this.el.append(
      group(
        "3D models",
        note("A path is on the computer where the board is viewed, such as ${KICAD10_3DMODEL_DIR}/Package_SO.3dshapes/SOIC-8.step. To share a model with everyone, embed its file in the footprint."),
        this.list,
        h("div", { className: "props-actions" }, h("button", { type: "button", text: "Add Model", onclick: () => this.add("") }), h("button", { type: "button", text: "Embed Model File…", onclick: () => picker.click() }), picker),
      ),
      group("Extruded body", note("A simple 3D body, for a footprint without a model."), body.el, this.bodyBox),
    );
    this.render();
    this.renderBody();
  }

  private add(file: string) {
    this.c.models.push({ file, show: true, opacity: 1, offset: [0, 0, 0], scale: [1, 1, 1], rotation: [0, 0, 0] });
    this.render();
    this.list.querySelector<HTMLInputElement>(".fp-model:last-child input")?.focus();
  }

  private async embed(files: File[]) {
    await this.files.add(files);
    for (const f of files) this.add(EMBEDDED + f.name);
  }

  private render() {
    const { models } = this.c;
    this.list.replaceChildren(
      ...models.map((m: FpModel, i) => {
        const name = `Model ${i + 1}`;
        const file = textInput(`${name}: file`, m.file);
        file.addEventListener("input", () => (m.file = file.value));
        const remove = iconButton(`Remove ${name}`, "remove", () => {
          models.splice(i, 1);
          // (KiCad: its embedded file goes with it, unless another one uses it)
          if (m.file.startsWith(EMBEDDED) && !models.some((x) => x.file === m.file)) this.files.remove(m.file.slice(EMBEDDED.length));
          this.render();
        });
        return h(
          "div",
          { className: "symbol-group fp-model", role: "group", "aria-label": name },
          h("div", { className: "symbol-list-row fp-model-file" }, field(name, file), remove),
          ...placement(this.values, m),
          inRow(this.values.entry("models", "Opacity", "number", m.opacity * 100, (v) => (m.opacity = Math.min(100, Math.max(0, v!)) / 100), { unit: "%" }).el, new Switch("Show", m.show, (on) => (m.show = on)).el),
        );
      }),
    );
  }

  private renderBody() {
    const b = this.c.body;
    this.bodyBox.hidden = !b;
    if (!b) return this.bodyBox.replaceChildren();
    const swatch = h("span", { className: "fp-swatch", "aria-hidden": "true" });
    const color = textInput("Color", b.color, { placeholder: MATERIAL_COLORS[b.material] });
    const paint = () => {
      color.placeholder = MATERIAL_COLORS[b.material];
      swatch.style.background = b.color || MATERIAL_COLORS[b.material];
    };
    color.addEventListener("input", () => ((b.color = color.value.trim()), paint()));
    const outline = new Segmented<FpBody["layer"]>("Outline from", [["auto", "Automatic"], ["courtyard", "Courtyard"], ["fab", "Fabrication"], ["silkscreen", "Silkscreen"], ["pads", "Pads"]], b.layer, (v) => (b.layer = v));
    const material = new Segmented<FpBody["material"]>("Material", [["plastic", "Plastic"], ["matte", "Matte"], ["metal", "Metal"], ["copper", "Copper"]], b.material, (v) => ((b.material = v), paint()));
    for (const s of [outline, material]) s.el.classList.add("compact", "wrap");
    paint();
    this.bodyBox.replaceChildren(
      inRow(this.values.entry("models", "Overall height", "length", b.height, (v) => (b.height = v!)).el, this.values.entry("models", "Standoff height", "length", b.standoff, (v) => (b.standoff = v!)).el),
      labeled("Outline from", outline.el),
      labeled("Material", material.el),
      h("div", { className: "symbol-list-row fp-color" }, field("Color", color), swatch),
      ...placement(this.values, b),
      new Switch("Show", b.show, (on) => (b.show = on)).el,
    );
  }
}

const labeled = (label: string, control: HTMLElement) => h("div", { className: "field" }, h("span", { "aria-hidden": "true", text: label }), control);

/** Show @a row's properties, and change them if the library can be edited. */
export async function footprintProperties({ client, editor, row, activeLayer, status }: FootprintPropertiesDeps) {
  const request = (step: Parameters<typeof client.request<"sharedcopper.fplibdoc.v1.Properties">>[1]) => client.request("sharedcopper.fplibdoc.v1.Properties", step);
  const r = await request({ op: "get", kiid: row.kiid });
  if (!r.ok) throw new Error(r.error);
  const p = r as unknown as FpProperties;
  /** As the dialog has it. */
  const c = structuredClone(p);
  const editable = editor.editable;
  const values = new Values();

  const segmented = <T extends string>(label: string, options: [T, string][], value: T, set: (v: T) => void) => {
    const s = new Segmented<T>(label, options, value, set);
    s.el.classList.add("compact", "wrap");
    return labeled(label, s.el);
  };
  const flag = (label: string, key: "boardOnly" | "excludeFromPosFiles" | "excludeFromBOM" | "excludeFromSim" | "dnp" | "allowMissingCourtyard" | "allowSolderMaskBridges" | "duplicatePadsAreJumpers") =>
    new Switch(label, c[key], (on) => (c[key] = on)).el;

  // ---- General
  const name = textInput("Name", p.name);
  name.addEventListener("input", () => (c.name = name.value));
  const description = textInput("Description", p.description);
  description.addEventListener("input", () => (c.description = description.value));
  const keywords = textInput("Keywords", p.keywords);
  keywords.addEventListener("input", () => (c.keywords = keywords.value));
  const general = h(
    "div",
    { className: "dlg-stack" },
    field("Name", name),
    field("Description", description),
    field("Keywords", keywords),
    segmented("Component type", [["tht", "Through hole"], ["smd", "SMD"], ["", "Unspecified"]], p.type, (v) => (c.type = v)),
    values.entry("general", "Component height", "length", p.height || null, (v) => (c.height = v ?? 0), { optional: "Not set" }).el,
    group(
      "Attributes",
      h(
        "div",
        { className: "symbol-switches" },
        flag("Not in schematic", "boardOnly"),
        flag("Exclude from position files", "excludeFromPosFiles"),
        flag("Exclude from bill of materials", "excludeFromBOM"),
        flag("Exclude from simulation", "excludeFromSim"),
        flag("Do not populate", "dnp"),
      ),
    ),
  );

  const fields = new FieldsPage(p.fields, p.layers, values, async (count) => {
    const f = await request({ op: "newField", kiid: row.kiid, layer: activeLayer, count });
    if (!f.field) throw new Error(f.error);
    return f.field;
  }, editable);

  // ---- Clearances
  const clearances = h(
    "div",
    { className: "dlg-stack" },
    note("These apply to pads that have no values of their own. Leave a field empty to use the net class or board setting."),
    inRow(
      values.entry("clearances", "Pad clearance", "length", p.clearance, (v) => (c.clearance = v), { optional: "From the net class" }).el,
      values.entry("clearances", "Solder mask expansion", "length", p.solderMaskMargin, (v) => (c.solderMaskMargin = v), { optional: "From the board" }).el,
    ),
    inRow(
      values.entry("clearances", "Solder paste clearance", "length", p.solderPasteMargin, (v) => (c.solderPasteMargin = v), { optional: "From the board" }).el,
      values.entry("clearances", "Solder paste clearance ratio", "number", p.solderPasteRatio, (v) => (c.solderPasteRatio = v), { optional: "From the board", unit: "%" }).el,
    ),
    segmented("Pad connection to zones", [["inherited", "Use zone setting"], ["full", "Solid"], ["thermal", "Thermal relief"], ["none", "None"]], p.zoneConnection, (v) => (c.zoneConnection = v)),
    group("Exceptions", flag("Allow bridged solder mask apertures between pads", "allowSolderMaskBridges"), flag("Exempt from courtyard requirement", "allowMissingCourtyard")),
  );

  // ---- Pads
  const netTies = new TextList("Net Tie", p.netTieGroups, false);
  const jumpers = new TextList("Jumper Group", p.jumperGroups, false);
  const pads = h(
    "div",
    { className: "dlg-stack" },
    group("Net ties", note("A net tie lists pads that the footprint's copper may short together, such as 1, 2."), netTies.el),
    group("Jumpers", flag("All pads with duplicate numbers are jumpers", "duplicatePadsAreJumpers"), note("A jumper group lists pads that are connected inside the part, such as 1, 2."), jumpers.el),
  );

  // ---- Layers
  const custom = h("div", { className: "symbol-group" });
  const renderStackup = () => {
    const s = c.stackup;
    custom.hidden = !s;
    if (!s) return custom.replaceChildren();
    const copper = new Combo("Copper layers", Array.from({ length: 16 }, (_, i) => String(2 * i + 2)), String(s.copper));
    copper.input.inputMode = "numeric";
    copper.input.addEventListener("blur", () => {
      const n = copper.get();
      if (n) s.copper = Number(n);
      else copper.input.value = String(s.copper);
    });
    custom.replaceChildren(copper.el, labeled("User layers", new LayerList("User Layer", p.userLayers, s.user, (ids) => (s.user = ids)).el));
  };
  const stackup = new Switch("Use custom stackup", !!p.stackup, (on) => {
    c.stackup = on ? structuredClone(p.stackup ?? p.usedStackup) : null;
    renderStackup();
  });
  renderStackup();
  const layers = h(
    "div",
    { className: "dlg-stack" },
    group("Stackup", note("Without a custom stackup, the footprint fits a board with any number of copper layers."), stackup.el, custom),
    group("Private layers", note("What is on a private layer shows only in the footprint editor, not on boards."), new LayerList("Private Layer", p.userLayers, p.privateLayers, (ids) => (c.privateLayers = ids)).el),
  );

  // ---- 3D models and files
  const files = new FilesPage(
    p.embedded,
    async (file) => {
      const f = await request({ op: "file", kiid: row.kiid, name: file });
      if (f.data === undefined) throw new Error(f.error);
      return f.data;
    },
    status,
  );
  const models = new ModelsPage(c, values, files);

  // ---- The dialog
  const pages: Record<Page, HTMLElement> = { general, fields: fields.el, clearances, pads, layers, models: models.el, files: files.el };
  const show = (page: Page) => {
    for (const [k, el] of Object.entries(pages)) el.hidden = k !== page;
    tabs.set(page);
  };
  const tabs = new Segmented<Page>("Pages", PAGES.map(([k, t]): [Page, string] => [k, t]), "general", show);
  tabs.el.classList.add("compact", "wrap");

  /** What was changed, or null when a value isn't right (it's marked, and the error says why). */
  const read = (): FpPropertyChanges | null => {
    const wrong = values.invalid();
    if (wrong) {
      show(wrong.page);
      shell.error.textContent = wrong.text;
      wrong.input.setAttribute("aria-invalid", "true");
      wrong.input.focus();
      return null;
    }
    c.name = c.name.trim();
    c.netTieGroups = netTies.get();
    c.jumperGroups = jumpers.get();
    // (KiCad drops an empty row too)
    c.models = c.models.filter((m) => m.file.trim());
    const keys = (["name", "description", "keywords", "height", "type", "boardOnly", "excludeFromPosFiles", "excludeFromBOM", "excludeFromSim", "dnp", "clearance", "solderMaskMargin", "solderPasteMargin", "solderPasteRatio", "zoneConnection",
      "allowMissingCourtyard", "allowSolderMaskBridges", "netTieGroups", "duplicatePadsAreJumpers", "jumperGroups", "privateLayers", "stackup", "models", "body"] as const).filter((k) => !same(c[k], p[k]));
    const embedded = files.changes();
    return { ...Object.fromEntries(keys.map((k) => [k, c[k]])), ...fields.changes(), ...(embedded ? { embedded } : {}) };
  };

  const shell: DialogShell = new DialogShell(
    "footprint-properties",
    `Footprint Properties: ${row.name}`,
    editable ? "OK" : "Done",
    async () => {
      if (!editable) return true;
      shell.dialog.querySelectorAll("[aria-invalid]").forEach((i) => i.removeAttribute("aria-invalid"));
      const changes = read();
      if (!changes) return false;
      if (!Object.keys(changes).length) return true;
      let at: string | undefined;
      const error = await editor.apply(async () => {
        const done = await request({ op: "set", kiid: row.kiid, changes });
        at = done.at;
        return done as EditResult;
      });
      if (error && at && PAGE_OF[at]) show(PAGE_OF[at]);
      if (error && at === "name") {
        name.setAttribute("aria-invalid", "true");
        name.focus();
      }
      shell.error.textContent = error && !/[.!?]$/.test(error) ? `${error}.` : error;
      return !error;
    },
    "footprint-properties",
  );
  shell.dialog.classList.add("symbol-properties-dialog", "footprint-properties-dialog");
  shell.body.append(tabs.el, ...Object.values(pages));
  // (What was wrong is being changed)
  shell.body.addEventListener("input", (e) => {
    shell.error.textContent = "";
    (e.target as HTMLElement).removeAttribute("aria-invalid");
  });
  show("general");
  if (!editable) {
    shell.cancel.remove();
    for (const el of Object.values(pages)) disable(el);
  }
  shell.dialog.addEventListener("close", () => shell.dialog.remove());
  shell.open();
  name.focus();
}
