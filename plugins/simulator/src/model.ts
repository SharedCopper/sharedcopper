// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The window for one part's simulation model. What the person chooses adds up to one ModelEdit; KiCad's own code says each
// time what the model is with that, and Save writes the fields that it gives.

import { bar, button, choice, code, entry, group, list, text, toggle, type App, type Items, type Panel } from "@sharedcopper/plugin";
import type { ModelEdit, ModelParam, PartModel, PartOf, Schematic } from "@sharedcopper/plugin/design";

type Source = "value" | "builtin" | "library";

const SOURCES: { value: Source; label: string }[] = [
  { value: "value", label: "Value" },
  { value: "builtin", label: "Built-in" },
  { value: "library", label: "File" },
];
const ENDINGS = [".lib", ".sub", ".subckt", ".cir", ".ckt", ".mod", ".model", ".mdl", ".inc", ".sp", ".spi", ".spice", ".ibs"];
const DIALECTS: { value: PartModel["compatibility"]; label: string }[] = [
  { value: "ngspice", label: "ngspice" },
  { value: "pspice", label: "PSpice" },
  { value: "ltspice", label: "LTspice" },
  { value: "ltpspice", label: "PSpice and LTspice" },
  { value: "hspice", label: "HSPICE" },
];
/** (No file has this name) */
const ADD = "/add";
/** More models than this in a file: a list with a field to find one. */
const MENU = 12;

/** What a parameter's fields and groups are called. (KiCad's "is_" is SPICE's "is") */
const nameOf = (p: ModelParam) => p.name.replace(/_$/, "");
const labelOf = (p: ModelParam) => (p.label.toLowerCase() === nameOf(p).toLowerCase() ? p.label : `${p.label} (${nameOf(p)})`);
const groupsOf = (params: ModelParam[]) => [...new Set(params.map((p) => p.group))].sort((a, b) => Number(!!a) - Number(!!b));

/** What was typed, as KiCad reads it: "4.7 µF" in a field of farads is "4.7u". */
export function typed(value: string, unit: string) {
  let v = value.replace(/[µμ]/g, "u").trim();
  if (unit && v.endsWith(unit) && /\d\s*[a-z]*$/i.test(v.slice(0, -unit.length))) v = v.slice(0, -unit.length).trim();
  return v.replace(/^([-+.\d]+)\s+([a-z]+)$/i, "$1$2");
}

/** @a pins, with @a to for the pin @a number: the part's pin that has @a to now takes what this one leaves. */
export function moved(pins: PartModel["pins"], number: string, to: number | null): Record<string, number | null> {
  const left = pins.find((p) => p.number === number)?.to ?? null;
  const other = to === null ? undefined : pins.find((p) => p.to === to && p.number !== number);
  return { [number]: to, ...(other ? { [other.number]: left } : {}) };
}

export class ModelEditor {
  private edit: ModelEdit = {};
  private model: PartModel | null = null;
  private files: string[] = [];
  private group: string | null = null;
  private codeSeen = false;
  /** The dialect that was chosen for the project's files. */
  private dialect: PartModel["compatibility"] | null = null;
  private error = "";
  private saving = false;
  /** The core is asked, and what has changed since is to be asked, too. */
  private asking = false;
  private again = false;
  private closed = false;
  readonly panel: Panel;
  private readonly watching: () => void;

  constructor(
    private readonly app: App,
    private readonly sch: Schematic,
    private readonly part: PartOf,
    key: string,
    reference: string,
    private readonly onClose: () => void,
  ) {
    this.panel = app.panel(`model ${key}`, `Simulation model: ${reference}`, () => this.view(), { size: { width: 460, height: 620 }, onClose: () => this.over() });
    this.watching = sch.onChange(() => void this.ask());
    void this.readFiles();
    void this.ask();
  }

  /** The dialect that is to be saved; null: the project's stays. */
  private get another() {
    const now = this.model?.compatibility;
    // (KiCad's "user" is what ngspice's own settings say; here there are none)
    return this.dialect && this.dialect !== (now === "user" ? "ngspice" : now) ? this.dialect : null;
  }

  private over() {
    if (this.closed) return;
    this.closed = true;
    this.watching();
    this.onClose();
  }

  private close() {
    this.over();
    this.panel.close();
  }

  private async readFiles() {
    try {
      this.files = (await this.sch.modelFiles()).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
    } catch (e) {
      this.error = (e as Error).message;
    }
    this.panel.update();
  }

  /** What the model is with the choices so far. */
  private async ask() {
    this.again = true;
    if (this.asking) return;
    this.asking = true;
    while (this.again && !this.closed && !this.saving) {
      this.again = false;
      try {
        this.model = await this.sch.model(this.part, this.sent());
        this.error = "";
      } catch (e) {
        this.error = (e as Error).message;
      }
    }
    this.asking = false;
    if (!this.closed) this.panel.update();
  }

  private choose(edit: ModelEdit) {
    this.edit = edit;
    void this.ask();
  }

  private async addFile() {
    try {
      const file = await this.app.open(ENDINGS);
      if (!file) return;
      await this.sch.addModelFile(file.name, file.data);
      await this.readFiles();
      this.choose({ source: "library", library: file.name });
    } catch (e) {
      this.error = (e as Error).message;
      this.panel.update();
    }
  }

  private async save() {
    this.saving = true;
    try {
      // (As the design is now: it may have changed since the last answer)
      const model = await this.sch.model(this.part, this.sent());
      if (this.another) await this.sch.setSimulation({ compatibility: this.another });
      await this.sch.setModel(model);
      this.close();
    } catch (e) {
      this.saving = false;
      this.error = (e as Error).message;
      this.panel.update();
    }
  }

  /** The choices as KiCad takes them: `edit` has the numbers as they were typed. */
  private sent(): ModelEdit {
    const { params } = this.edit;
    if (!params) return this.edit;
    const as = (name: string, value: string) => {
      const p = this.model?.params?.find((o) => o.name === name);
      return !p || p.kind === "text" ? value : typed(value, p.unit);
    };
    return { ...this.edit, params: Object.fromEntries(Object.entries(params).map(([name, value]) => [name, as(name, value)])) };
  }

  private view(): Items {
    const m = this.model;
    if (!m) return [this.error ? text(this.error, "error") : text("Reading the model…", "note")];
    const source = (this.edit.source ?? m.source) as Source | "none";
    const errors = [...(this.error ? [this.error] : []), ...m.problems.filter((p) => p.severity === "error").map((p) => p.text)];
    const warnings = m.problems.filter((p) => p.severity === "warning").map((p) => p.text);
    const wrong = !!errors.length || !!m.params?.some((p) => p.problem);
    const fields = m.fields && Object.keys(m.fields).length;
    return [
      choice<string>({
        id: "source",
        label: "Model from",
        value: source === "none" ? "value" : source,
        options: SOURCES,
        onChange: (v) => {
          this.group = null;
          this.choose({ source: v as Source });
        },
      }),
      m.source === "none" && text("Its value doesn't say what to simulate. Choose a built-in model, or one from a file.", "note"),
      !m.simulated && text("This part is excluded from simulation. You can change that in its properties.", "note"),
      ...(m.source === "library" ? this.fromFile(m) : m.source === "none" ? [] : this.device(m)),
      ...(m.ibis ? this.ibis(m.ibis) : []),
      ...(m.params?.length ? this.params(m) : []),
      ...(m.modelPins?.length ? this.pins(m) : []),
      errors.length > 0 && text(errors.join("\n"), "error"),
      warnings.length > 0 && text(warnings.join("\n"), "warning"),
      this.codeSeen && !!(m.raw || m.code) && code((m.raw || m.code)!.trim().slice(0, 4000)),
      bar([
        button({ id: "save", label: "Save", primary: true, disabled: this.saving || wrong || !(fields || this.another), onPress: () => void this.save() }),
        button({ id: "cancel", label: "Cancel", onPress: () => this.close() }),
        !!(m.raw || m.code) && button({ id: "code", label: "SPICE code", pressed: this.codeSeen, onPress: () => (this.codeSeen = !this.codeSeen) }),
      ]),
    ];
  }

  private device(m: PartModel): Items {
    // (What the value says; another kind of part is a choice of "Built-in")
    if (m.source === "value") return [!!m.device && text(`${m.device}: ${m.value}`, "note")];
    const { devices = [], types = [] } = m;
    const pick = (type: string) => {
      this.group = null;
      this.choose({ source: "builtin", type });
    };
    return [
      choice({ id: "device", label: "Device", menu: true, value: m.type ?? "", options: devices.map((d) => ({ value: d.type, label: d.label })), onChange: pick }),
      types.length > 1 && choice({ id: "type", label: "Type", menu: true, value: m.type ?? "", options: types.map((t) => ({ value: t.type, label: t.label })), onChange: pick }),
    ];
  }

  private fromFile(m: PartModel): Items {
    const library = m.library ?? "";
    const names = m.names ?? [];
    const files = library && !this.files.includes(library) ? [library, ...this.files] : this.files;
    const pick = (name: string) => {
      this.group = null;
      this.choose({ source: "library", library, name });
    };
    return [
      choice({
        id: "file",
        label: "File",
        menu: true,
        value: library,
        options: [...(library ? [] : [{ value: "", label: files.length ? "Choose…" : "None in this project" }]), ...files.map((f) => ({ value: f, label: f })), { value: ADD, label: "Add a file…" }],
        onChange: (file) => {
          if (file === ADD) void this.addFile();
          else if (file) this.choose({ source: "library", library: file });
        },
      }),
      names.length > MENU
        ? list({ id: "name", label: "Models", one: true, groups: [{ items: names.map((n) => ({ value: n, label: n, picked: n === m.name })) }], onPick: pick })
        : names.length > 0 &&
          choice({
            id: "name",
            label: "Model",
            menu: true,
            value: m.name ?? "",
            options: [...(m.name ? [] : [{ value: "", label: "Choose…" }]), ...names.map((n) => ({ value: n, label: n }))],
            onChange: (n) => {
              if (n) pick(n);
            },
          }),
      !!m.type && !!m.device && !m.ibis && !m.raw && text(m.device, "note"),
      library !== "" &&
        choice({
          id: "dialect",
          label: "SPICE dialect (all of the project's files)",
          menu: true,
          value: this.dialect ?? (m.compatibility === "user" ? "ngspice" : m.compatibility),
          options: DIALECTS,
          onChange: (v) => ((this.dialect = v), undefined),
        }),
      m.ibis && !!m.types && choice({ id: "type", label: "Use as", menu: true, value: m.type ?? "", options: m.types.map((t) => ({ value: t.type, label: t.label })), onChange: (type) => this.choose({ ...this.edit, type }) }),
    ];
  }

  private ibis(i: NonNullable<PartModel["ibis"]>): Items {
    const set = (ibis: NonNullable<ModelEdit["ibis"]>) => this.choose({ ...this.edit, ibis });
    return [
      choice({
        id: "ibis.pin",
        label: "IBIS pin",
        menu: true,
        value: i.pin,
        options: [...(i.pin ? [] : [{ value: "", label: "Choose…" }]), ...i.pins.map((p) => ({ value: p.number, label: `${p.number}  ${p.name}` }))],
        onChange: (pin) => {
          if (pin) set({ pin });
        },
      }),
      i.models.length > 0 &&
        choice({
          id: "ibis.model",
          label: "Model of the pin",
          menu: true,
          value: i.model,
          options: [...(i.model ? [] : [{ value: "", label: "Choose…" }]), ...i.models.map((n) => ({ value: n, label: n }))],
          onChange: (model) => {
            if (model) set({ ...this.edit.ibis, model });
          },
        }),
      i.canDifferential && toggle({ id: "ibis.differential", label: "Differential", value: i.differential, onChange: (differential) => set({ ...this.edit.ibis, differential }) }),
    ];
  }

  private params(m: PartModel): Items {
    const params = m.params!;
    const set = (name: string, value: string) => this.choose({ ...this.edit, params: { ...this.edit.params, [name]: value } });
    const groups = groupsOf(params);
    // (The first that says something of this part)
    const now = groups.includes(this.group ?? "?") ? this.group! : (params.find((p) => p.value)?.group ?? groups[0]);
    const field = (p: ModelParam) => {
      const id = `param ${p.name}`;
      const given = this.edit.params?.[p.name];
      const fallback = p.library || p.default;
      if (m.type === "RAWSPICE" && p.name === "model") {
        return entry({ id, label: "SPICE code", value: this.edit.code ?? p.value, lines: 5, onChange: (v) => this.choose({ ...this.edit, code: v }) });
      }
      if (p.kind === "switch") return toggle({ id, label: labelOf(p), value: (p.value || p.default) === "1", onChange: (on) => set(p.name, on ? "1" : "0") });
      if (p.options) {
        return choice({ id, label: labelOf(p), menu: true, value: p.value || p.default, options: p.options.map((o) => ({ value: o, label: o })), onChange: (v) => set(p.name, v) });
      }
      return entry({
        id,
        label: labelOf(p),
        // (While it is being typed, it is as it was typed)
        value: given ?? p.value,
        placeholder: fallback,
        unit: p.unit || undefined,
        note: p.library && p.value ? `File default: ${p.library}` : undefined,
        problem: p.problem,
        onChange: (v) => set(p.name, v),
      });
    };
    const primary = params.find((p) => p.name === m.primary);
    return [
      groups.length > 1 && choice({ id: "group", label: "Parameters", menu: true, value: now, options: groups.map((g) => ({ value: g, label: g || "Main" })), onChange: (g) => ((this.group = g), undefined) }),
      group(groups.length > 1 ? "" : "Parameters", params.filter((p) => p.group === now).map(field)),
      !!primary && m.source !== "value" && toggle({ id: "inValue", label: `Use the Value field for the ${primary.label.toLowerCase()}`, value: !!m.inValue, onChange: (inValue) => this.choose({ ...this.edit, inValue }) }),
    ];
  }

  private pins(m: PartModel): Items {
    const names = m.modelPins!;
    if (m.perUnit) return [group("Pins", [text("Each unit of this part has a model of its own. Set the pins in the Sim.Pins field.", "note")])];
    // (A model's pins that are only numbered say so)
    const label = (i: number) => names[i] || String(i + 1);
    return [
      group(
        "Pin mapping",
        m.pins.map((p) =>
          choice({
            id: `pin ${p.number}`,
            label: p.name && p.name !== p.number ? `${p.number}  ${p.name}` : p.number,
            menu: true,
            value: p.to === undefined ? "" : String(p.to),
            options: [{ value: "", label: "None" }, ...names.map((_, i) => ({ value: String(i), label: label(i) }))],
            onChange: (v) => this.choose({ ...this.edit, pins: { ...this.edit.pins, ...moved(m.pins, p.number, v === "" ? null : Number(v)) } }),
          }),
        ),
      ),
    ];
  }
}
