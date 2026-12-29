// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's Footprint Properties dialog (DIALOG_FOOTPRINT_PROPERTIES_FP_EDITOR): a footprint's name, fields, attributes,
// clearances, pad connections, layers, 3D models, and embedded files. The core reads and sets them
// (core-harness/src/fp_properties.h); OK sends only what was changed here, as one edit, so someone else's change of
// another value meanwhile stays.

import type { CoreClient } from "../client";
import { Combo } from "../collab/combo";
import { row as inRow, Segmented, Switch } from "../collab/controls";
import { DialogShell } from "../collab/dialog-shell";
import { Values } from "../collab/values";
import { labeled, ModelsForm } from "../models3d/models-form";
import { h } from "../pages/ui";
import type { EditResult, FpProperties, FpPropertyChanges, FpPropertyField, LibFootprintRow, LayerChoice } from "../protocol";
import type { ModelPlace } from "../view3d/model-source";
import type { LibraryEditor } from "./editor";
import { field, FilesPage, group, iconButton, note, same, TextList, textInput } from "./properties-parts";

export interface FootprintPropertiesDeps {
  client: CoreClient;
  editor: LibraryEditor<LibFootprintRow>;
  row: LibFootprintRow;
  /** The canvas's active layer, which a new field goes on. */
  activeLayer: number;
  /** Where its models are looked for. */
  place: ModelPlace;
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
    private readonly values: Values<Page>,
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

/** Show @a row's properties, and change them if the library can be edited. */
export async function footprintProperties({ client, editor, row, activeLayer, place, status }: FootprintPropertiesDeps) {
  const request = (step: Parameters<typeof client.request<"sharedcopper.fplibdoc.v1.Properties">>[1]) => client.request("sharedcopper.fplibdoc.v1.Properties", step);
  const r = await request({ op: "get", kiid: row.kiid });
  if (!r.ok) throw new Error(r.error);
  const p = r as unknown as FpProperties;
  /** As the dialog has it. */
  const c = structuredClone(p);
  const editable = editor.editable;
  const values = new Values<Page>((page) => page === "models" && models.changed());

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
  const models: ModelsForm = new ModelsForm(c, { client, kiid: row.kiid, name: p.name, values, files, place });

  // ---- The dialog
  const pages: Record<Page, HTMLElement> = { general, fields: fields.el, clearances, pads, layers, models: models.el, files: files.el };
  const show = (page: Page) => {
    for (const [k, el] of Object.entries(pages)) el.hidden = k !== page;
    tabs.set(page);
    if (page === "models") void models.start();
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
  shell.dialog.addEventListener("close", () => {
    models.stop();
    shell.dialog.remove();
  });
  shell.open();
  name.focus();
}
