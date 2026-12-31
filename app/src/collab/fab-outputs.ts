// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Fabrication Outputs and Plot (File menu) as one dialog: Gerbers, drill files, component placement, the
// BOM, IPC-2581, ODB++, IPC-D-356, plots (PDF, SVG, DXF, PostScript, PNG), GenCAD, HyperLynx, board statistics and
// the stackup. Each runs on the server as kicad-cli's `pcb export <command>` (core-harness/src/pcb_exports.h) on
// the board as the server has it once this page's edits are in, and downloads the result (several files come as a
// zip, as kicad-cli writes a folder). The options are kicad-cli's, kept per browser (pcbnew keeps them in its own
// settings and the board's plot settings).

import { addToJobsetButton } from "../jobsets/add";
import type { ExportRequest } from "../jobsets/dialog";
import { ExportVariant } from "./board-variants";
import { DialogShell } from "./dialog-shell";
import { fieldset, labelled, Segmented, Switch } from "./controls";
import { notInJobset, plotTheme, plotThemeSelect } from "../plot-themes";
import { saveBlob } from "../save-blob";
import type { VariantsPanel } from "../schematic/variants-panel";
import type { ThemeController } from "../theme";
import type { CollabSession } from "./session";

export type FabOutput = "gerbers" | "drill" | "pos" | "bom" | "ipc2581" | "odb" | "ipcd356" | "plot" | "gencad" | "hyperlynx" | "stats" | "stackup" | "specctra" | "footprint-report" | "footprint-associations";
type PlotFormat = "pdf" | "svg" | "dxf" | "ps" | "png";

/** The dialog's choices, as kicad-cli's options (by their long names) are made from them. */
export interface FabOptions {
  output: FabOutput;
  // Gerbers
  boardPlotParams: boolean;
  x2: boolean;
  netlistAttributes: boolean;
  protelExtensions: boolean;
  gerberDrillOrigin: boolean;
  /** Gerbers and plots: no silkscreen where the solder mask is open. */
  clipSilkscreen: boolean;
  // Drill files
  drillFormat: "excellon" | "gerber";
  drillUnits: "mm" | "in";
  zeros: "decimal" | "suppressleading" | "suppresstrailing" | "keep";
  drillOrigin: "absolute" | "plot";
  mergePth: boolean;
  drillMap: boolean;
  mapFormat: "pdf" | "gerberx2" | "ps" | "dxf" | "svg";
  drillReport: boolean;
  // Component placement
  posFormat: "ascii" | "csv" | "gerber";
  posUnits: "mm" | "in";
  posSide: "front" | "back" | "both";
  smdOnly: boolean;
  excludeTh: boolean;
  excludeDnp: boolean;
  posDrillOrigin: boolean;
  // IPC-2581, ODB++
  ipcVersion: "B" | "C";
  fabUnits: "mm" | "in";
  ipcCompress: boolean;
  odbCompression: "zip" | "tgz" | "none";
  // Plot
  plotFormat: PlotFormat;
  layers: string;
  plotMode: "separate" | "one";
  drawingSheet: boolean;
  blackAndWhite: boolean;
  /** (plot-themes.ts) */
  theme: string;
  // Reports
  statsFormat: "report" | "json";
  stackupFormat: "csv" | "json";
  reportUnits: "mm" | "in";
}

const KEY = "sharedcopper.faboutputs.options";
const CLIP = "Subtract solder mask from silkscreen";

export const FAB_DEFAULTS: FabOptions = {
  output: "gerbers",
  boardPlotParams: true,
  x2: true,
  netlistAttributes: true,
  protelExtensions: true,
  gerberDrillOrigin: false,
  clipSilkscreen: false,
  drillFormat: "excellon",
  drillUnits: "mm",
  zeros: "decimal",
  drillOrigin: "absolute",
  mergePth: true,
  drillMap: false,
  mapFormat: "pdf",
  drillReport: false,
  posFormat: "ascii",
  posUnits: "mm",
  posSide: "both",
  smdOnly: false,
  excludeTh: false,
  excludeDnp: false,
  posDrillOrigin: false,
  ipcVersion: "C",
  fabUnits: "mm",
  ipcCompress: false,
  odbCompression: "zip",
  plotFormat: "pdf",
  layers: "F.Cu,B.Cu,F.SilkS,B.SilkS,F.Mask,B.Mask,Edge.Cuts",
  plotMode: "separate",
  drawingSheet: false,
  blackAndWhite: false,
  theme: "",
  statsFormat: "report",
  stackupFormat: "csv",
  reportUnits: "mm",
};

const OUTPUTS: [FabOutput, string][] = [
  ["gerbers", "Gerbers"],
  ["drill", "Drill Files"],
  ["pos", "Component Placement"],
  ["bom", "BOM"],
  ["ipc2581", "IPC-2581"],
  ["odb", "ODB++"],
  ["ipcd356", "IPC-D-356"],
  ["plot", "Plot"],
  ["gencad", "GenCAD"],
  ["hyperlynx", "HyperLynx"],
  ["specctra", "Specctra DSN"],
  ["stats", "Board Statistics"],
  ["stackup", "Stackup"],
  ["footprint-report", "Footprint Report"],
  ["footprint-associations", "Footprint Associations"],
];

/** kicad-cli's command and options (as the server's query takes them: a switch as "true") for the choices. */
export function fabRequest(o: FabOptions): { command: string; params: [string, string][] } {
  const p: [string, string][] = [];
  const flag = (name: string, on: boolean) => on && p.push([name, "true"]);
  const value = (name: string, v: string) => p.push([name, v]);
  switch (o.output) {
    case "gerbers":
      // (with the board's plot settings, kicad-cli takes the layers and options the board stores)
      flag("board-plot-params", o.boardPlotParams);
      if (!o.boardPlotParams) {
        flag("no-x2", !o.x2);
        flag("no-netlist", !o.netlistAttributes);
        flag("no-protel-ext", !o.protelExtensions);
        flag("use-drill-file-origin", o.gerberDrillOrigin);
        flag("subtract-soldermask", o.clipSilkscreen);
      }
      return { command: "gerbers", params: p };
    case "drill":
      value("format", o.drillFormat);
      value("drill-origin", o.drillOrigin);
      if (o.drillFormat === "excellon") {
        value("excellon-units", o.drillUnits);
        value("excellon-zeros-format", o.zeros);
        flag("excellon-separate-th", !o.mergePth);
      }
      flag("generate-map", o.drillMap);
      if (o.drillMap) value("map-format", o.mapFormat);
      flag("generate-report", o.drillReport);
      return { command: "drill", params: p };
    case "pos":
      value("format", o.posFormat);
      if (o.posFormat !== "gerber") value("units", o.posUnits);
      value("side", o.posSide);
      flag("smd-only", o.smdOnly);
      flag("exclude-fp-th", o.excludeTh);
      flag("exclude-dnp", o.excludeDnp);
      flag("use-drill-file-origin", o.posDrillOrigin);
      return { command: "pos", params: p };
    case "ipc2581":
      value("version", o.ipcVersion);
      value("units", o.fabUnits);
      flag("compress", o.ipcCompress);
      return { command: "ipc2581", params: p };
    case "odb":
      value("compression", o.odbCompression);
      value("units", o.fabUnits);
      return { command: "odb", params: p };
    case "plot": {
      const f = o.plotFormat;
      value("layers", o.layers);
      flag("subtract-soldermask", o.clipSilkscreen);
      // (SVG plots the drawing sheet unless told not to; the others when told to)
      if (f === "svg") flag("exclude-drawing-sheet", !o.drawingSheet);
      else flag("include-border-title", o.drawingSheet);
      if (f !== "dxf") {
        flag("black-and-white", o.blackAndWhite);
        if (!o.blackAndWhite && o.theme) value("theme", o.theme);
      }
      if (f === "pdf") flag(o.plotMode === "one" ? "mode-multipage" : "mode-separate", true);
      else if (f !== "png") flag(o.plotMode === "one" ? "mode-single" : "mode-multi", true);
      return { command: f, params: p };
    }
    case "stats":
      value("format", o.statsFormat);
      value("units", o.reportUnits);
      return { command: "stats", params: p };
    case "stackup":
      value("format", o.stackupFormat);
      value("units", o.reportUnits);
      return { command: "stackup", params: p };
    case "footprint-report":
      value("units", o.reportUnits);
      return { command: "footprint-report", params: p };
    default:
      return { command: o.output, params: p };
  }
}

/** The commands whose files are of a design variant (kicad-cli's --variant). The others are the same for each. */
const OF_A_VARIANT = new Set(["gerbers", "pos", "bom", "ipc2581", "odb", "pdf", "svg", "dxf", "ps", "png"]);

/** fabRequest() for the design variant @a variant ("" the default). */
function variantRequest(o: FabOptions, variant: string) {
  const { command, params } = fabRequest(o);
  if (variant && OF_A_VARIANT.has(command)) params.push(["variant", variant]);
  return { command, params };
}

function load(): FabOptions {
  try {
    return { ...FAB_DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<FabOptions>) };
  } catch {
    return { ...FAB_DEFAULTS };
  }
}

function store(o: FabOptions) {
  try {
    localStorage.setItem(KEY, JSON.stringify(o));
  } catch {
    // (kept for this page only)
  }
}

/** The file a response names (Content-Disposition's filename*), else @a fallback. */
function fileName(res: Response, fallback: string) {
  const m = /filename\*=UTF-8''([^;]+)/i.exec(res.headers.get("Content-Disposition") ?? "");
  return m ? decodeURIComponent(m[1]) : fallback;
}

/** Run one export of the board @a doc on the server; throws what KiCad had to say when it failed. */
async function exportFrom(doc: string, o: FabOptions, variant: string): Promise<{ name: string; blob: Blob; seq: number }> {
  const { command, params } = variantRequest(o, variant);
  return made(await fetch(`/api/boards/${encodeURIComponent(doc)}/export/${command}?${new URLSearchParams(params)}`), `${command}.zip`);
}

/** The file that the server made (named @a fallback if it doesn't say); throws what KiCad had to say if there is none. */
async function made(res: Response, fallback: string) {
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; report?: { severity: string; text: string }[] };
    const errors = body.report?.filter((l) => l.severity === "error").map((l) => l.text.trim());
    throw new Error(errors?.length ? errors.join(" ") : body.error || `Export failed (HTTP ${res.status}).`);
  }
  return { name: fileName(res, fallback), blob: await res.blob(), seq: Number(res.headers.get("X-SharedCopper-Seq")) };
}

/** The fabrication files of a named version of the board @a doc, in a zip (server/src/fabrication.ts): kept since it got its
 *  name, or made now. */
export async function versionFabFiles(doc: string, seq: number, folder?: "gerbers") {
  return made(await fetch(`/api/boards/${encodeURIComponent(doc)}/history/${seq}/fabrication${folder ? `?folder=${folder}` : ""}`), `version ${seq}.zip`);
}

/** The board's Gerbers and drill files for the Gerber viewer: made with this browser's options, of the design variant
 *  @a variant ("" the default), or those of named version @a version. */
export async function boardFabFiles(doc: string, version: number | null, variant: string): Promise<{ name: string; file: File }[]> {
  if (version !== null) {
    const { name, blob } = await versionFabFiles(doc, version, "gerbers");
    return [{ name, file: new File([blob], name) }];
  }
  // (Maps and reports aren't layers)
  const o: FabOptions = { ...load(), drillMap: false, drillReport: false };
  const zips = await Promise.all((["gerbers", "drill"] as const).map((output) => exportFrom(doc, { ...o, output }, variant)));
  return zips.map(({ name, blob }) => ({ name, file: new File([blob], name) }));
}

export class FabOutputsDialog {
  options: FabOptions;
  /** The last download (tests read it). */
  last: { name: string; size: number; seq: number; type: string } | null = null;
  private readonly shell: DialogShell;
  private readonly status: HTMLDivElement;
  private readonly options_: HTMLDivElement;
  private readonly look: HTMLElement;
  private readonly variant: ExportVariant;

  constructor(
    private readonly deps: {
      /** The board document's id (/api/boards/<id>). */
      doc: string;
      session: CollabSession;
      themes: ThemeController;
      variants(): VariantsPanel | null;
      onMessage(text: string): void;
    },
  ) {
    this.options = load();
    this.variant = new ExportVariant(deps.variants);
    this.shell = new DialogShell("fab-outputs", "Fabrication Outputs", "Generate", () => this.generate(), "fab-outputs");
    this.shell.dialog.classList.add("fab-dialog");
    const outputs = new Segmented<FabOutput>("Output", OUTPUTS, this.options.output, (v) => {
      this.set("output", v);
      this.render();
    });
    outputs.el.classList.add("wrap", "fab-outputs");
    this.options_ = document.createElement("div");
    this.options_.className = "dlg-stack";
    this.status = document.createElement("div");
    this.status.className = "dlg-note";
    this.status.setAttribute("role", "status");
    const look = document.createElement("button");
    look.type = "button";
    look.id = "fab-look";
    look.textContent = "Open in Gerber Viewer";
    look.addEventListener("click", () => void this.openViewer());
    const about = document.createElement("span");
    about.className = "dlg-note";
    about.textContent = "Opens the Gerbers and drill files together in a new tab, made with these settings. Nothing is downloaded.";
    this.look = document.createElement("div");
    this.look.className = "fab-look";
    this.look.append(look, about);
    this.shell.body.append(fieldset("Output", outputs.el), this.options_, this.look, this.status);
    this.shell.cancel.before(addToJobsetButton(() => this.asJob(), this.status));
  }

  open(output?: FabOutput) {
    if (output && output !== this.options.output) {
      this.set("output", output);
      this.shell.body.querySelector<HTMLButtonElement>(`.fab-outputs [data-value="${output}"]`)?.click();
    }
    this.status.textContent = "";
    this.variant.reset();
    // (The color themes there are now)
    this.render();
    this.shell.open();
  }

  get shown() {
    return this.shell.dialog.open;
  }

  close() {
    this.shell.dialog.close("cancel");
  }

  /** The board's Gerbers and drill files, with these options, in the Gerber viewer. */
  private async openViewer() {
    // (With the last edits, as a download has)
    await this.deps.session.settled();
    if (!window.open(`/gerbers?board=${encodeURIComponent(this.deps.doc)}${this.variant.name ? `&variant=${encodeURIComponent(this.variant.name)}` : ""}`, "_blank")) this.shell.error.textContent = "Your browser blocked the new tab. Allow pop-ups for this site and try again.";
  }

  private set<K extends keyof FabOptions>(key: K, value: FabOptions[K]) {
    this.options = { ...this.options, [key]: value };
    store(this.options);
  }

  private render() {
    // (a Gerber placement file is one side's: kicad-cli refuses both)
    if (this.options.posFormat === "gerber" && this.options.posSide === "both") this.set("posSide", "front");
    const o = this.options;
    this.look.hidden = o.output !== "gerbers" && o.output !== "drill";
    const note = (text: string) => Object.assign(document.createElement("p"), { className: "dlg-note", textContent: text });
    const sw = (key: { [K in keyof FabOptions]: FabOptions[K] extends boolean ? K : never }[keyof FabOptions], label: string, rerender = false) => {
      const s = new Switch(label, o[key] as boolean, (on) => {
        this.set(key, on as never);
        if (rerender) this.render();
      });
      s.el.dataset.option = key;
      return s.el;
    };
    const seg = <K extends keyof FabOptions>(key: K, label: string, choices: [string, string][], rerender = false) => {
      const s = new Segmented(label, choices, String(o[key]), (v) => {
        this.set(key, v as FabOptions[K]);
        if (rerender) this.render();
      });
      s.el.dataset.option = key;
      return labelled(label, s.el);
    };
    const units = (key: "drillUnits" | "posUnits" | "fabUnits" | "reportUnits") => seg(key, "Units", [["mm", "Millimeters"], ["in", "Inches"]]);
    const groups: HTMLElement[] = [];
    switch (o.output) {
      case "gerbers":
        groups.push(fieldset("Options", sw("boardPlotParams", "Use board plot settings (layers and options)", true),
          ...(o.boardPlotParams ? [] : [sw("x2", "Use extended X2 format"), sw("netlistAttributes", "Include netlist attributes"),
            sw("protelExtensions", "Use Protel filename extensions"), sw("gerberDrillOrigin", "Use drill/place file origin"), sw("clipSilkscreen", CLIP)])));
        break;
      case "drill":
        groups.push(fieldset("Drill File Format", seg("drillFormat", "Format", [["excellon", "Excellon"], ["gerber", "Gerber X2"]], true),
          ...(o.drillFormat === "excellon" ? [units("drillUnits"), seg("zeros", "Zeros", [["decimal", "Decimal format"], ["suppressleading", "Suppress leading zeros"],
            ["suppresstrailing", "Suppress trailing zeros"], ["keep", "Keep zeros"]]), sw("mergePth", "PTH and NPTH in a single file")] : []),
          seg("drillOrigin", "Origin", [["absolute", "Absolute"], ["plot", "Drill/place file origin"]])));
        groups.push(fieldset("Map and Report", sw("drillMap", "Generate map", true),
          ...(o.drillMap ? [seg("mapFormat", "Map format", [["pdf", "PDF"], ["gerberx2", "Gerber X2"], ["ps", "PostScript"], ["dxf", "DXF"], ["svg", "SVG"]])] : []),
          sw("drillReport", "Generate report")));
        break;
      case "pos":
        groups.push(fieldset("Options", seg("posFormat", "Format", [["ascii", "ASCII"], ["csv", "CSV"], ["gerber", "Gerber"]], true),
          ...(o.posFormat === "gerber" ? [] : [units("posUnits")]),
          seg("posSide", "Sides", [["front", "Front"], ["back", "Back"], ...(o.posFormat === "gerber" ? [] : [["both", "Both"] as [string, string]])]),
          sw("smdOnly", "Include only SMD footprints"), sw("excludeTh", "Exclude all footprints with through hole pads"),
          sw("excludeDnp", "Exclude all footprints with the Do Not Populate flag set"), sw("posDrillOrigin", "Use drill/place file origin")));
        break;
      case "ipc2581":
        groups.push(fieldset("Options", seg("ipcVersion", "Version", [["B", "B"], ["C", "C"]]), units("fabUnits"), sw("ipcCompress", "Compress output")));
        break;
      case "odb":
        groups.push(fieldset("Options", units("fabUnits"), seg("odbCompression", "Compression", [["zip", "ZIP"], ["tgz", "TGZ"], ["none", "None"]])));
        break;
      case "plot": {
        const layers = document.createElement("input");
        layers.type = "text";
        layers.className = "fab-layers";
        layers.spellcheck = false;
        layers.autocomplete = "off";
        layers.value = o.layers;
        layers.addEventListener("change", () => this.set("layers", layers.value.trim()));
        const one = o.plotFormat === "pdf" ? "One file, one page per layer" : "All layers in one file";
        groups.push(fieldset("Options", seg("plotFormat", "Format", [["pdf", "PDF"], ["svg", "SVG"], ["dxf", "DXF"], ["ps", "PostScript"], ["png", "PNG"]], true),
          labelled("Layers", layers),
          ...(o.plotFormat === "png" ? [] : [seg("plotMode", "Output", [["separate", "One file per layer"], ["one", one]])]),
          sw("drawingSheet", "Plot drawing sheet"), sw("clipSilkscreen", CLIP), ...(o.plotFormat === "dxf" ? [] : [sw("blackAndWhite", "Black and white", true)]),
          ...(o.plotFormat === "dxf" || o.blackAndWhite ? [] : [labelled("Color theme", plotThemeSelect("pcb", this.deps.themes, o.theme, (theme) => this.set("theme", theme)))])));
        break;
      }
      case "stats":
        groups.push(fieldset("Options", seg("statsFormat", "Format", [["report", "Report"], ["json", "JSON"]]), units("reportUnits")));
        break;
      case "stackup":
        groups.push(fieldset("Options", seg("stackupFormat", "Format", [["csv", "CSV"], ["json", "JSON"]]), units("reportUnits")));
        break;
      case "footprint-report":
        groups.push(fieldset("Options", units("reportUnits")), note("Lists every footprint with its position, attributes, and pads."));
        break;
      case "footprint-associations":
        groups.push(note("Exports a .cmp file with each part's footprint, which Assign Footprints can import."));
        break;
      case "specctra":
        groups.push(note("Exports a .dsn file for an external autorouter. After routing, choose Import Specctra Session… in the ⋯ menu to import its .ses file."));
        break;
      default:
        groups.push(note("Uses KiCad's default options."));
    }
    const { command } = fabRequest(o);
    this.options_.replaceChildren(...(OF_A_VARIANT.has(command) ? this.variant.field(this.shell.dialog) : []), ...groups);
  }

  /** The options, without a color theme that has gone. */
  private wanted(): FabOptions {
    return { ...this.options, theme: plotTheme("pcb", this.deps.themes, this.options.theme) };
  }

  /** What Generate would make now, for a jobset. */
  private asJob(): ExportRequest | string {
    this.takeLayers();
    if (this.options.output === "footprint-report" || this.options.output === "footprint-associations") return "KiCad has no jobset job for this output.";
    const { command, params } = variantRequest(this.wanted(), this.variant.name);
    const refused = notInJobset(params.find(([name]) => name === "theme")?.[1] ?? "");
    if (refused) return refused;
    return { of: "board", command, params: new URLSearchParams(params).toString() };
  }

  /** The layers' entry commits on change; a click on a button comes first. */
  private takeLayers() {
    const layers = this.shell.body.querySelector<HTMLInputElement>(".fab-layers");
    if (layers && layers.value.trim() !== this.options.layers) this.set("layers", layers.value.trim());
  }

  /** Generate: kicad-cli's job on the server's board (this page's edits first), downloaded. */
  async generate(): Promise<boolean> {
    this.takeLayers();
    this.status.textContent = "Generating…";
    await this.deps.session.settled();
    let made: Awaited<ReturnType<typeof exportFrom>>;
    try {
      made = await exportFrom(this.deps.doc, this.wanted(), this.variant.name);
    } catch (e) {
      this.status.textContent = "";
      this.shell.error.textContent = (e as Error).message;
      return false;
    }
    const { name, blob, seq } = made;
    saveBlob(blob, name);
    this.last = { name, size: blob.size, seq, type: blob.type };
    this.status.textContent = `Downloaded ${name}`;
    this.deps.onMessage(`Downloaded ${name}`);
    return true;
  }
}
