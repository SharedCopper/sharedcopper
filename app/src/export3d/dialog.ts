// SPDX-License-Identifier: AGPL-3.0-or-later
// Export 3D (pcbnew's File > Export > STEP / GLB / BREP / XAO / PLY / STL / U3D / PDF, VRML, and IDFv3): the board as a file for mechanical CAD, or as
// a mesh. KiCad's exporter makes it in this browser, in a worker with a core of its own (export3d.worker.ts), of the
// board as it is on the page.

import { addToJobsetButton } from "../jobsets/add";
import type { ExportRequest } from "../jobsets/dialog";
import "./export3d.css";
import type { CoreClient } from "../client";
import { Entry, fieldset, labelled, row, Segmented, Switch } from "../collab/controls";
import { ExportVariant } from "../collab/board-variants";
import { DialogShell } from "../collab/dialog-shell";
import { saveBlob } from "../save-blob";
import type { VariantsPanel } from "../schematic/variants-panel";
import type { ModelPlace } from "../view3d/model-source";
import type { Export3DMessage, Export3DRequest } from "./export3d.worker";
import type { Exported3D } from "./make";
import { command3d, DEFAULTS_3D, isEmpty, isMesh, isWhole, layersOf, type Export3DOptions, type Format3D, type Layers3D } from "./options";

const KEY = "sharedcopper.export-3d";

const FORMATS: [Format3D, string, string][] = [
  ["step", "STEP", "Exact shapes with colors, for mechanical CAD such as SolidWorks, Fusion, or FreeCAD."],
  ["glb", "GLB", "A mesh with colors, for web pages, Blender, and other 3D software."],
  ["stl", "STL", "A mesh without colors, for 3D printing and simple viewers."],
  ["3dpdf", "3D PDF", "A page with the board to turn and zoom, for people without 3D software. It needs Adobe Acrobat Reader; other PDF viewers show an empty page."],
  ["ply", "PLY", "A mesh with colors, for 3D scanning and mesh software."],
  ["u3d", "U3D", "A mesh with colors, for placing in a PDF document with Adobe Acrobat."],
  ["brep", "BREP", "Exact shapes without colors, in OpenCASCADE's own format."],
  ["xao", "XAO", "Exact shapes with the names of nets and parts, for simulation in Gmsh or SALOME."],
  ["vrml", "VRML", "A mesh of the board and its parts with colors, for older 3D software. It always has every layer."],
  ["idf", "IDF", "The board's outline and holes, and each part as a block of its height, for mechanical CAD that reads IDF 3.0. The board file (.emn) and its library (.emp) come in a zip."],
];

const COPPER = ["tracks", "pads", "zones", "inner"] as const;

type Flag = { [K in keyof Export3DOptions]: Export3DOptions[K] extends boolean ? K : never }[keyof Export3DOptions];

function load(): Export3DOptions {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Export3DOptions>;
    return { ...DEFAULTS_3D, ...kept, solid: { ...DEFAULTS_3D.solid, ...kept.solid }, mesh: { ...DEFAULTS_3D.mesh, ...kept.mesh } };
  } catch {
    return structuredClone(DEFAULTS_3D) as Export3DOptions;
  }
}

/** A size as a file manager says it. */
export const fileSize = (bytes: number) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))}\u00a0KB` : `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)}\u00a0MB`);

export interface Export3DDeps {
  client: CoreClient;
  /** Where the board's own models are. */
  place(): ModelPlace;
  /** What the file is named after. */
  name(): string;
  /** The footprints selected (KIIDs). */
  selected(): string[];
  /** The board's design variants. */
  variants(): VariantsPanel | null;
  /** Says how it went, in the status bar. */
  say(text: string): void;
}

export class Export3DDialog {
  readonly options = load();
  /** The last file (tests read it). */
  last: { name: string; size: number; missing: number } | null = null;
  private readonly shell: DialogShell;
  private readonly form = document.createElement("div");
  private readonly bar = document.createElement("div");
  private readonly status = document.createElement("div");
  private readonly result = document.createElement("div");
  private selected: string[] = [];
  private readonly variant: ExportVariant;
  private worker: Worker | null = null;
  /** More options is open. */
  private more = false;

  constructor(private readonly deps: Export3DDeps) {
    this.variant = new ExportVariant(deps.variants);
    this.shell = new DialogShell("export-3d", "Export 3D", "Export", () => this.run(), "export-3d");
    this.shell.dialog.classList.add("export3d-dialog");
    // (Closing the dialog ends an export, and gives back the memory its core has)
    this.shell.dialog.addEventListener("close", () => this.end());
    this.form.className = "dlg-stack export3d-form";
    this.bar.className = "dlg-progress";
    this.bar.setAttribute("role", "progressbar");
    this.bar.setAttribute("aria-label", "Export");
    this.status.className = "dlg-note";
    this.status.setAttribute("role", "status");
    this.result.className = "export3d-result";
    const foot = document.createElement("div");
    foot.className = "export3d-foot";
    foot.append(this.bar, this.status);
    this.shell.body.append(this.form, this.result, foot);
    this.shell.cancel.before(addToJobsetButton(() => this.asJob(), this.status));
  }

  open() {
    this.selected = this.deps.selected();
    this.variant.reset();
    if (this.options.parts === "selected" && !this.selected.length) this.options.parts = "all";
    this.busy(false);
    this.result.replaceChildren();
    this.render();
    this.shell.open();
  }

  private end() {
    this.worker?.terminate();
    this.worker = null;
  }

  private change(change: Partial<Export3DOptions>, again = false) {
    Object.assign(this.options, change);
    try {
      localStorage.setItem(KEY, JSON.stringify(this.options));
    } catch {
      // (kept for this page only)
    }
    this.shell.error.textContent = "";
    this.status.textContent = "";
    this.result.replaceChildren();
    if (again) this.render();
  }

  private render() {
    const o = this.options;
    const mesh = isMesh(o.format);
    const flag = (key: Flag, label: string) => {
      const s = new Switch(label, o[key], (on) => this.change({ [key]: on }));
      s.el.dataset.option = key;
      return s.el;
    };
    const layer = (key: keyof Layers3D, label: string) => {
      const s = new Switch(label, layersOf(o)[key], (on) => {
        this.change({ [mesh ? "mesh" : "solid"]: { ...layersOf(o), [key]: on } });
        // (The options for copper come and go with it)
        if (COPPER.some((k) => layersOf(o)[k]) === copper) return;
        this.render();
        this.form.querySelector<HTMLElement>(`[data-option="${key}"]`)?.focus();
      });
      s.el.dataset.option = key;
      return s.el;
    };
    const choice = <K extends "format" | "parts" | "origin" | "outline" | "detail" | "vrmlUnits" | "idfUnits">(key: K, label: string, choices: [Export3DOptions[K], string][]) => {
      const s = new Segmented<Export3DOptions[K]>(label, choices, o[key], (v) => {
        this.change({ [key]: v } as Partial<Export3DOptions>, true);
        this.form.querySelector<HTMLElement>(`[data-option="${key}"] [data-value="${v}"]`)?.focus();
      });
      s.el.dataset.option = key;
      return s;
    };
    const text = (key: "filter" | "nets" | "partNumber", label: string, placeholder: string) => {
      const input = Object.assign(document.createElement("input"), { type: "text", className: "export3d-text", spellcheck: false, autocomplete: "off", value: o[key], placeholder });
      input.dataset.option = key;
      input.addEventListener("input", () => this.change({ [key]: input.value }));
      return labelled(label, input);
    };
    /** @a control's label above it, not beside it. */
    const stacked = (control: HTMLElement) => {
      control.classList.add("stacked");
      return control;
    };
    const copper = COPPER.some((k) => layersOf(o)[k]);
    const note = (what: string) => Object.assign(document.createElement("div"), { className: "dlg-note", textContent: what });

    const format = choice("format", "Format", FORMATS.map(([v, label]) => [v, label]));
    format.el.classList.add("wrap");
    const parts = choice("parts", "Parts", [
      ["all", "All"],
      ["selected", this.selected.length ? `Selected (${this.selected.length})` : "Selected"],
      ["some", "By name"],
      ["none", "None"],
    ]);
    parts.disable("selected", !this.selected.length);
    const origin = choice("origin", "Origin", [
      ["center", "Board center"],
      ["drill", "Drill/place"],
      ["grid", "Grid"],
      ["custom", "Custom"],
    ]);
    const at = (["x", "y"] as const).map((key) => {
      const e = new Entry(key.toUpperCase(), "length", o[key]);
      e.input.dataset.option = key;
      e.input.addEventListener("change", () => {
        const v = e.value();
        if (v !== null) this.change({ [key]: v });
      });
      return e.el;
    });

    const more = document.createElement("details");
    more.className = "export3d-more";
    more.open = this.more;
    more.addEventListener("toggle", () => (this.more = more.open));
    const summary = document.createElement("summary");
    summary.textContent = "More options";
    more.append(
      summary,
      fieldset(
        "Copper",
        ...(copper
          ? [text("nets", "Only these nets", "All, or some: GND, USB*"), flag("fuse", "Join shapes that touch (slow)"), flag("fillVias", "Fill via holes in copper"), flag("padThickness", "Raise pads above the solder mask")]
          : [note("Turn on tracks, pads, or zones above for the options of copper.")]),
        flag("cutVias", "Cut via holes in the board body even without copper"),
      ),
      fieldset(
        "File",
        ...(o.format === "step" ? [flag("compressed", "Compressed (.stpz)"), flag("optimize", "Leave out duplicate curves (smaller file)")] : []),
        ...(mesh
          ? [
              labelled(
                "Mesh detail",
                choice("detail", "Mesh detail", [
                  ["coarse", "Coarse"],
                  ["standard", "Standard"],
                  ["fine", "Fine"],
                ]).el,
              ),
            ]
          : []),
        labelled(
          "Close outline gaps up to",
          choice("outline", "Close outline gaps up to", [
            ["tight", "0.001\u00a0mm"],
            ["standard", "0.01\u00a0mm"],
            ["loose", "0.1\u00a0mm"],
          ]).el,
        ),
      ),
    );

    const kinds = [flag("dnp", "Do not populate parts"), flag("unspecified", "Other parts (not surface mount or through hole)")];
    const columns = document.createElement("div");
    columns.className = "export3d-columns";
    if (o.format === "idf")
      columns.append(
        fieldset("Parts", flag("modelHeights", "Heights from 3D models"), note("For parts without a height in their footprint's properties. A part with neither is left out."), ...kinds),
        fieldset("File", stacked(labelled("Units", choice("idfUnits", "Units", [["mm", "mm"], ["mils", "mils"]]).el)), stacked(text("partNumber", "Part number from", "Value")), note("The name of a footprint field. Parts that don't have it use their value.")),
      );
    else if (o.format === "vrml")
      columns.append(
        fieldset("Parts", parts.el, ...(o.parts === "some" ? [text("filter", "Names", "U1, J*, R1?")] : []), ...(o.parts === "none" ? [] : kinds)),
        fieldset("File", stacked(labelled("Units", choice("vrmlUnits", "Units", [["mm", "mm"], ["m", "m"], ["in", "in"], ["tenths", "0.1\u00a0in"]]).el)), note("VRML files don't include a unit: choose what the other software expects. KiCad's own VRML models use 0.1\u00a0in.")),
      );
    else columns.append(
      fieldset("Board", flag("body", "Board body"), layer("tracks", "Tracks and vias"), layer("pads", "Pads"), layer("zones", "Zones"), layer("inner", "Inner copper layers"), layer("silkscreen", "Silkscreen"), layer("soldermask", "Solder mask"), ...(mesh ? [] : [note("Copper, silkscreen, and solder mask make the file much larger.")])),
      fieldset(
        "Parts",
        parts.el,
        ...(o.parts === "some" ? [text("filter", "Names", "U1, J*, R1?")] : []),
        ...(o.parts === "none" ? [] : kinds),
      ),
    );
    this.form.replaceChildren(fieldset("Format", format.el, note(FORMATS.find(([v]) => v === o.format)![2])), ...this.variant.field(this.shell.dialog), columns, fieldset("Origin", origin.el, ...(o.origin === "custom" ? [row(...at), note("From the top left corner of the drawing sheet.")] : [])), ...(isWhole(o.format) ? [] : [more]));
  }

  private busy(on: boolean, share: number | null = null, text = "") {
    this.shell.ok.disabled = on;
    this.shell.cancel.textContent = "Cancel";
    this.form.inert = on;
    this.bar.classList.toggle("is-on", on);
    this.bar.classList.toggle("is-unknown", on && share === null);
    if (share === null) this.bar.removeAttribute("aria-valuenow");
    else this.bar.setAttribute("aria-valuenow", String(Math.round(share * 100)));
    this.bar.style.setProperty("--done", String(share ?? 1));
    this.status.textContent = text;
  }

  /** Export: true closes the dialog, when there is nothing more to say than that it is saved. */
  /** The export for a jobset. */
  private asJob(): ExportRequest | string {
    const o = this.options;
    if (isEmpty(o)) return "Choose something to export.";
    if (o.parts === "some" && !o.filter.trim()) return "Enter the names of the parts to export, or choose All.";
    const { command, options, origin, only } = command3d(o, []);
    if (only) return "A job can't have the parts that are selected now. Choose them by name.";
    const params = new URLSearchParams(Object.entries(options).map(([k, v]): [string, string] => [k, String(v)]));
    if (this.variant.name) {
      if (isWhole(o.format)) return "KiCad's jobsets can't make this file for a design variant. Choose <Default> to add it.";
      params.set("variant", this.variant.name);
    }
    if (origin === "drill" || origin === "grid") params.set(`${origin}-origin`, "true");
    return { of: "board", command, params: params.toString(), ...(origin === "center" ? { settings: { use_pcb_center_origin: true } } : {}) };
  }

  private async run(): Promise<boolean> {
    const o = this.options;
    if (isEmpty(o)) throw "Choose something to export.";
    if (o.parts === "some" && !o.filter.trim()) throw "Enter the names of the parts to export, or choose All.";
    if (this.form.querySelector('[aria-invalid="true"]')) throw "Enter lengths for the origin's X and Y.";
    this.result.replaceChildren();
    this.busy(true, null, "Reading the board…");
    try {
      const [{ data }, { state }] = await Promise.all([
        this.deps.client.request("sharedcopper.board.v1.Save", {}),
        this.deps.client.request("sharedcopper.collab.v1.StateOf", { kiid: "project-file" }),
      ]);
      const made = await this.make({
        ...command3d(o, this.selected),
        pcb: new Uint8Array(data),
        pro: state === null ? null : new TextEncoder().encode(state),
        name: this.deps.name(),
        variant: this.variant.name,
        place: this.deps.place(),
      });
      // (Closed while it was made)
      if (!made) return false;
      this.last = { name: made.name, size: made.data.length, missing: made.missing.length };
      saveBlob(new Blob([made.data as Uint8Array<ArrayBuffer>]), made.name);
      const text = `Saved ${made.name} (${fileSize(made.data.length)})`;
      this.deps.say(text);
      this.busy(false, null, text);
      if (!made.missing.length && !made.notes.length) return true;
      this.report(made);
      return false;
    } catch (e) {
      // (A core that failed may not work again)
      this.end();
      this.busy(false);
      throw (e as Error).message ?? e;
    }
  }

  /** The file from the worker, or null when the dialog closed first. */
  private make(job: Export3DRequest["job"]): Promise<Exported3D | null> {
    const worker = (this.worker ??= new Worker(new URL("./export3d.worker.ts", import.meta.url), { type: "module" }));
    return new Promise((resolve, reject) => {
      const closed = () => resolve(null);
      this.shell.dialog.addEventListener("close", closed, { once: true });
      const settle = (run: () => void) => {
        this.shell.dialog.removeEventListener("close", closed);
        run();
      };
      worker.onmessage = ({ data: m }: MessageEvent<Export3DMessage>) => {
        if ("done" in m) return settle(() => resolve(m.done));
        if ("error" in m) return settle(() => reject(new Error(m.error)));
        const p = m.progress;
        if (p.stage === "loading") {
          const { received, total } = p;
          this.busy(true, received && total ? received / total : null, received ? `Downloading KiCad's 3D exporter (first time only): ${fileSize(received)}${total ? ` of ${fileSize(total)}` : ""}` : "Loading KiCad's 3D exporter…");
        } else if (p.stage === "models") this.busy(true, p.done / p.total, `Downloading models: ${p.done} of ${p.total}`);
        else this.busy(true, null, `Making the ${FORMATS.find(([v]) => v === this.options.format)![1]} file…`);
      };
      worker.onerror = (e) => settle(() => reject(new Error(e.message || "The exporter stopped.")));
      const base = new URL(import.meta.env.BASE_URL, location.href).href;
      worker.postMessage({ base, job } satisfies Export3DRequest, [job.pcb.buffer]);
    });
  }

  /** What isn't in the file. */
  private report({ missing, notes }: Exported3D) {
    const list = document.createElement("ul");
    // (Each reason once: a board often has many models with the same one)
    for (const why of new Set(missing.map((m) => m.why))) {
      const li = document.createElement("li");
      li.append(Object.assign(document.createElement("span"), { className: "export3d-why", textContent: /[.…]$/.test(why) ? why : `${why}.` }));
      for (const m of missing.filter((x) => x.why === why)) {
        const names = m.references.length > 6 ? `${m.references.slice(0, 5).join(", ")}, and ${m.references.length - 5} more` : m.references.join(", ");
        li.append(Object.assign(document.createElement("span"), { className: "export3d-file", textContent: `${m.file.split(/[/\\]/).pop()} (${names})` }));
      }
      list.append(li);
    }
    for (const n of notes) list.append(Object.assign(document.createElement("li"), { textContent: n }));
    const title = !missing.length ? "Warnings from KiCad" : missing.length === 1 ? "1 model isn't in the file" : `${missing.length} models aren't in the file`;
    this.result.replaceChildren(Object.assign(document.createElement("div"), { className: "export3d-title", textContent: title }), list);
    this.shell.cancel.textContent = "Close";
    this.result.scrollIntoView({ block: "nearest" });
  }

  /** For tests. */
  get isBusy() {
    return this.bar.classList.contains("is-on");
  }
}
