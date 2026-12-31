// SPDX-License-Identifier: AGPL-3.0-or-later
//
// eeschema's Plot (DIALOG_PLOT_SCHEMATIC) and Export Netlist (DIALOG_EXPORT_NETLIST) as dock panels. Both run on
// the server as kicad-cli's jobs (`sch export pdf|svg|dxf|ps|png`, `sch export netlist`: core-harness/src/
// sch_exports.h) on the schematic as the server has it once this page's edits are in, and download the result
// (a file per sheet comes as a zip, as kicad-cli writes a folder). The options are this browser's (eeschema keeps
// them in its own settings).

import { addToJobsetButton } from "../jobsets/add";
import { Segmented, Switch } from "../collab/controls";
import type { CollabSession } from "../collab/session";
import { group, panelFrame } from "./update-panel";
import { reveal } from "../phone-panes";
import { notInJobset, plotTheme, plotThemeSelect } from "../plot-themes";
import type { ThemeController } from "../theme";

export interface ExportDeps {
  /** The project's API root (/api/projects/<id>). */
  api: string;
  schematic: CollabSession;
  /** The page number of the sheet shown (Plot Current Page). */
  currentPage: () => string | undefined;
  themes: ThemeController;
  onMessage(text: string): void;
}

type PlotFormat = "pdf" | "svg" | "dxf" | "ps" | "png";
type NetlistFormat = "kicadsexpr" | "kicadxml" | "orcadpcb2" | "allegro" | "pads" | "cadstar" | "spice" | "spicemodel";

const PLOT_KEY = "sharedcopper.schplot.options";
const NETLIST_KEY = "sharedcopper.schnetlist.format";

function button(label: string, run: () => void, className = "") {
  const b = Object.assign(document.createElement("button"), { type: "button", textContent: label, className });
  b.addEventListener("click", run);
  return b;
}

/** A control with its label above it (the Setup panel's rows). */
function labelled(label: string, control: HTMLElement) {
  const row = document.createElement("div");
  row.className = "setup-row";
  const id = `export-l-${++ids}`;
  row.append(Object.assign(document.createElement("span"), { id, className: "setup-label", textContent: label }), control);
  control.setAttribute("aria-labelledby", id);
  return row;
}

let ids = 0;

function load<T>(key: string, fallback: T): T {
  try {
    return { ...fallback, ...(JSON.parse(localStorage.getItem(key) ?? "{}") as T) };
  } catch {
    return fallback;
  }
}

function store(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // (kept for this page only)
  }
}

/** The file a response names (Content-Disposition's filename*), else @a fallback. */
function fileName(res: Response, fallback: string) {
  const cd = res.headers.get("Content-Disposition") ?? "";
  const m = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  return m ? decodeURIComponent(m[1]) : fallback;
}

/** Run a server export. Throws KiCad's report (or the error) when it fails. */
async function run(deps: ExportDeps, path: string, params: Record<string, string>) {
  // (the server exports the schematic as it has it: this page's edits first)
  await deps.schematic.settled();
  const res = await fetch(`${deps.api}/export/${path}?${new URLSearchParams(params)}`);
  if (res.ok) return res;
  const body = (await res.json().catch(() => ({}))) as { error?: string; report?: { text: string }[] };
  throw new Error(body.report?.map((l) => l.text.trim()).filter(Boolean).join(" ") || body.error || `Export failed (HTTP ${res.status}).`);
}

/** The sheet shown with its drawing sheet, as Plot makes a PNG of it. */
export async function sheetPng(deps: ExportDeps): Promise<Blob> {
  const pages = deps.currentPage();
  if (!pages) throw new Error("No sheet is shown.");
  const res = await run(deps, "plot", { format: "png", dpi: "300", pages });
  return new Blob([await res.arrayBuffer()], { type: "image/png" });
}

/** Run a server export and save what it answers. */
async function download(deps: ExportDeps, path: string, params: Record<string, string>, status: HTMLElement) {
  status.textContent = "Exporting…";
  let res: Response;
  try {
    res = await run(deps, path, params);
  } catch (e) {
    status.textContent = (e as Error).message;
    return null;
  }
  const name = fileName(res, `export-${path}`);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  status.textContent = `Downloaded ${name}`;
  deps.onMessage(`Downloaded ${name}`);
  return { name, size: blob.size, seq: Number(res.headers.get("X-SharedCopper-Seq")) };
}

interface PlotOptions {
  format: PlotFormat;
  drawingSheet: boolean;
  blackAndWhite: boolean;
  /** (plot-themes.ts) */
  theme: string;
  background: boolean;
  hopOver: boolean;
  pdfPopups: boolean;
  pdfLinks: boolean;
  pdfMetadata: boolean;
  dpi: number;
  antialias: boolean;
}

export class SchematicPlotPanel {
  options: PlotOptions;
  /** The last download (tests read it). */
  last: { name: string; size: number; seq: number } | null = null;
  private readonly body: HTMLDivElement;
  private readonly status: HTMLDivElement;

  constructor(
    private readonly deps: ExportDeps,
    private readonly host: HTMLElement,
  ) {
    this.options = load<PlotOptions>(PLOT_KEY, {
      format: "pdf",
      drawingSheet: true,
      blackAndWhite: false,
      theme: "",
      background: true,
      hopOver: false,
      pdfPopups: true,
      pdfLinks: true,
      pdfMetadata: true,
      dpi: 300,
      antialias: true,
    });
    const head = panelFrame(host, "sch-plot", "Plot", () => this.hide(), "plots");
    this.body = document.createElement("div");
    this.body.className = "setup-body";
    this.status = document.createElement("div");
    this.status.className = "dlg-note";
    this.status.setAttribute("role", "status");
    const actions = document.createElement("div");
    actions.className = "dlg-actions";
    actions.append(addToJobsetButton(() => {
      const params = this.params();
      return notInJobset(params.theme ?? "") ?? { of: "schematic", command: "plot", params: new URLSearchParams(params).toString() };
    }, this.status), button("Plot Current Page", () => void this.plot(true)), button("Plot All Pages", () => void this.plot(false), "primary-btn"));
    host.append(head, this.body, actions, this.status);
    host.hidden = true;
    this.render();
  }

  get shown() {
    return !this.host.hidden;
  }

  hide() {
    this.host.hidden = true;
  }

  show() {
    // (The color themes there are now)
    this.render();
    this.host.hidden = false;
    reveal(this.host);
  }

  toggle() {
    return this.shown ? this.hide() : this.show();
  }

  private set<K extends keyof PlotOptions>(key: K, value: PlotOptions[K]) {
    this.options = { ...this.options, [key]: value };
    store(PLOT_KEY, this.options);
  }

  private render() {
    const o = this.options;
    const sw = (key: "drawingSheet" | "background" | "hopOver" | "pdfPopups" | "pdfLinks" | "pdfMetadata" | "antialias", label: string) => {
      const s = new Switch(label, o[key], (on) => this.set(key, on));
      s.el.dataset.option = key;
      return s.el;
    };
    const format = new Segmented<PlotFormat>(
      "Output Format",
      [["pdf", "PDF"], ["svg", "SVG"], ["dxf", "DXF"], ["ps", "Postscript"], ["png", "PNG"]],
      o.format,
      (f) => {
        this.set("format", f);
        this.render();
      },
    );
    format.el.classList.add("wrap");
    const mode = new Segmented<"color" | "bw">("Output mode", [["color", "Color"], ["bw", "Black and White"]], o.blackAndWhite ? "bw" : "color", (m) => {
      this.set("blackAndWhite", m === "bw");
      this.render();
    });
    const groups = [
      group("Output Format", format.el),
      group("Options", sw("drawingSheet", "Plot drawing sheet"), labelled("Output mode:", mode.el),
        ...(o.format === "dxf" || o.blackAndWhite ? [] : [labelled("Color theme:", plotThemeSelect("schematic", this.deps.themes, o.theme, (theme) => this.set("theme", theme)))]), sw("hopOver", "Draw hop-overs"),
        ...(o.format === "dxf" ? [] : [sw("background", "Plot background color")])),
    ];
    if (o.format === "pdf")
      groups.push(group("PDF Options", sw("pdfPopups", "Generate property popups"), sw("pdfLinks", "Generate clickable links for hierarchical elements"),
        sw("pdfMetadata", "Generate metadata from AUTHOR & SUBJECT variables")));
    if (o.format === "png") {
      const dpi = new Segmented<"150" | "300" | "600">("DPI", [["150", "150"], ["300", "300"], ["600", "600"]], String(o.dpi) as "300", (d) => this.set("dpi", Number(d)));
      groups.push(group("PNG Options", labelled("DPI:", dpi.el), sw("antialias", "Anti-alias")));
    }
    this.body.replaceChildren(...groups);
  }

  /** kicad-cli's options from the panel's. */
  private params() {
    const o = this.options;
    const params: Record<string, string> = { format: o.format };
    if (!o.drawingSheet) params["exclude-drawing-sheet"] = "1";
    const theme = plotTheme("schematic", this.deps.themes, o.theme);
    if (o.blackAndWhite) params["black-and-white"] = "1";
    else if (theme && o.format !== "dxf") params.theme = theme;
    if (o.hopOver) params["draw-hop-over"] = "1";
    if (!o.background && o.format !== "dxf") params["no-background-color"] = "1";
    if (o.format === "pdf") {
      if (!o.pdfPopups) params["exclude-pdf-property-popups"] = "1";
      if (!o.pdfLinks) params["exclude-pdf-hierarchical-links"] = "1";
      if (!o.pdfMetadata) params["exclude-pdf-metadata"] = "1";
    }
    if (o.format === "png") {
      params.dpi = String(o.dpi);
      if (!o.antialias) params["no-antialias"] = "1";
    }
    return params;
  }

  /** Plot All Pages / Plot Current Page. */
  async plot(currentOnly: boolean) {
    const params = this.params();
    if (currentOnly) {
      const page = this.deps.currentPage();
      if (page) params.pages = page;
    }
    this.last = await download(this.deps, "plot", params, this.status);
    return this.last;
  }
}

export class SchematicNetlistPanel {
  format: NetlistFormat;
  last: { name: string; size: number; seq: number } | null = null;
  private readonly status: HTMLDivElement;

  constructor(
    private readonly deps: ExportDeps,
    private readonly host: HTMLElement,
  ) {
    this.format = load<{ format: NetlistFormat }>(NETLIST_KEY, { format: "kicadsexpr" }).format;
    const head = panelFrame(host, "sch-netlist", "Export Netlist", () => this.hide(), "plots");
    // DIALOG_EXPORT_NETLIST's pages, as kicad-cli names the formats
    const formats = new Segmented<NetlistFormat>(
      "Netlist format",
      [["kicadsexpr", "KiCad"], ["kicadxml", "KiCad XML"], ["orcadpcb2", "OrcadPCB2"], ["allegro", "Allegro"], ["pads", "PADS"], ["cadstar", "CadStar"], ["spice", "SPICE"], ["spicemodel", "SPICE Model"]],
      this.format,
      (f) => {
        this.format = f;
        store(NETLIST_KEY, { format: f });
      },
    );
    formats.el.classList.add("wrap");
    this.status = document.createElement("div");
    this.status.className = "dlg-note";
    this.status.setAttribute("role", "status");
    const actions = document.createElement("div");
    actions.className = "dlg-actions";
    actions.append(addToJobsetButton(() => ({ of: "schematic", command: "netlist", params: `format=${this.format}` }), this.status), button("Export Netlist", () => void this.export(), "primary-btn"));
    host.append(head, group("Format", formats.el), actions, this.status);
    host.hidden = true;
  }

  get shown() {
    return !this.host.hidden;
  }

  hide() {
    this.host.hidden = true;
  }

  show() {
    this.host.hidden = false;
    reveal(this.host);
  }

  toggle() {
    return this.shown ? this.hide() : this.show();
  }

  async export() {
    this.last = await download(this.deps, "netlist", { format: this.format }, this.status);
    return this.last;
  }
}
