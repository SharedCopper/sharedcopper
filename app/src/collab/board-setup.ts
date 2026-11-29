// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Board Setup as a panel beside the board (DIALOG_BOARD_SETUP's pages, KiCad's labels): Net Classes
// (pcbnew's columns), Text Variables, Defaults and Formatting (Text & Graphics), and Constraints, Pre-defined Sizes,
// Zones, Teardrops, Length-tuning Patterns, Custom Rules and Violation Severity (Design Rules). Each page is a piece of the board's
// project file (core-harness/src/board_setup.h; lengths in mm, as the file holds them): Apply is one edit of the
// board's collaboration session (setup/panel.ts). Net Classes and Text Variables are the schematic's too
// (project_pieces.h): in a project the same change then goes to the schematic's session, as KiCad's two editors
// read one project file.

import type { CoreClient } from "../client";
import type { BoardSetupPage, SeverityRow, SharedSetupPage } from "../protocol";
import { group } from "../schematic/update-panel";
import { button, labelled, note, SetupPanel, type Json, type NetClassColumn, type NumberSpec, type SendResult, type SetupData, type State } from "../setup/panel";
import { Segmented, Switch } from "./controls";
import type { CollabSession } from "./session";

export interface BoardSetupDeps {
  core: CoreClient;
  board: CollabSession;
  onMessage(text: string): void;
}

const PAGES: [BoardSetupPage, string][] = [
  ["net-settings", "Net Classes"],
  ["text-variables", "Text Variables"],
  ["board-defaults", "Defaults"],
  ["board-formatting", "Formatting"],
  ["board-constraints", "Constraints"],
  ["board-sizes", "Pre-defined Sizes"],
  ["board-zones", "Zones"],
  ["board-teardrops", "Teardrops"],
  ["board-tuning", "Length-tuning Patterns"],
  ["design-rules", "Custom Rules"],
  ["board-severities", "Violation Severity"],
];

const SHARED: BoardSetupPage[] = ["net-settings", "text-variables"];

/** PANEL_SETUP_NETCLASSES' pcbnew columns (sizes in mm, as the project file holds them). */
const BOARD_COLUMNS: NetClassColumn[] = [
  { key: "clearance", label: "Clearance", kind: "length", unit: "mm" },
  { key: "track_width", label: "Track Width", kind: "length", unit: "mm" },
  { key: "via_diameter", label: "Via Size", kind: "length", unit: "mm" },
  { key: "via_drill", label: "Via Hole", kind: "length", unit: "mm" },
  { key: "microvia_diameter", label: "uVia Size", kind: "length", unit: "mm" },
  { key: "microvia_drill", label: "uVia Hole", kind: "length", unit: "mm" },
  { key: "diff_pair_width", label: "DP Width", kind: "length", unit: "mm" },
  { key: "diff_pair_gap", label: "DP Gap", kind: "length", unit: "mm" },
  { key: "pcb_color", label: "PCB Color", kind: "color" },
];

/** PANEL_SETUP_TRACKS_AND_VIAS' three grids: each list keeps "use netclass" (zeros) first, not shown. */
const SIZE_LISTS = [
  { key: "track_widths", title: "Tracks", row: "Track width", columns: [["", "Width"]], add: "Add Track Width" },
  { key: "via_dimensions", title: "Vias", row: "Via size", columns: [["diameter", "Diameter"], ["drill", "Hole"]], add: "Add Via Size" },
  { key: "diff_pair_dimensions", title: "Differential Pairs", row: "Differential pair", columns: [["width", "Width"], ["gap", "Gap"], ["via_gap", "Via Gap"]], add: "Add Differential Pair" },
] as const;

/** PANEL_SETUP_TEXT_AND_GRAPHICS' rows: the parameters' prefix and whether the layers have text defaults. */
const LAYER_CLASSES = [
  { prefix: "silk", label: "Silk Layers", text: true },
  { prefix: "copper", label: "Copper Layers", text: true },
  { prefix: "board_outline", label: "Edge Cuts", text: false },
  { prefix: "courtyard", label: "Courtyards", text: false },
  { prefix: "fab", label: "Fab Layers", text: true },
  { prefix: "other", label: "Other Layers", text: true },
];

/** PANEL_SETUP_CONSTRAINTS' lengths: group, then ("rules.<key>", label). */
const CONSTRAINTS: [string, [string, string][]][] = [
  ["Copper", [
    ["min_clearance", "Minimum clearance"],
    ["min_track_width", "Minimum track width"],
    ["min_connection", "Minimum connection width"],
    ["min_via_annular_width", "Minimum annular width"],
    ["min_via_diameter", "Minimum via diameter"],
    ["min_hole_clearance", "Copper to hole clearance"],
    ["min_copper_edge_clearance", "Copper to edge clearance"],
    ["min_groove_width", "Minimum groove for creepage"],
  ]],
  ["Holes", [
    ["min_through_hole_diameter", "Minimum drill size"],
    ["min_hole_to_hole", "Hole to hole clearance"],
  ]],
  ["uVias", [
    ["min_microvia_diameter", "Minimum uVia diameter"],
    ["min_microvia_drill", "Minimum uVia hole"],
  ]],
  ["Silk", [
    ["min_silk_clearance", "Minimum item clearance"],
    ["min_text_height", "Minimum text height"],
    ["min_silk_line_width", "Minimum line width"],
  ]],
];

const TEARDROP_SHAPES = [
  { key: "td_round_shape", title: "Default Properties for Round Shapes", of: "d", zones: true, span: "Allow teardrop to span two track segments" },
  { key: "td_rect_shape", title: "Default Properties for Rectangular Shapes", of: "w", zones: true, span: "Allow teardrop to span track segments" },
  { key: "td_track_end", title: "Properties for Track-to-Track Teardrops", of: "w", zones: false, span: "Allow teardrop to span track segments" },
];

const TUNING_KINDS = [
  { key: "single_track_defaults", title: "Default Properties for Single Track Tuning", name: "Single track" },
  { key: "diff_pair_defaults", title: "Default Properties for Differential Pairs", name: "Differential pair" },
  { key: "diff_pair_skew_defaults", title: "Default Properties for Differential Pair Skews", name: "Differential pair skew" },
];

export class BoardSetupPanel extends SetupPanel<BoardSetupPage> {
  /** The project's schematic session, once the project page has opened it (null: a board alone). */
  private schematic: CollabSession | null = null;
  /** Violation Severity's rows. */
  severities: SeverityRow[] = [];

  constructor(
    private readonly deps: BoardSetupDeps,
    host: HTMLElement,
    menuHost: HTMLElement,
  ) {
    super(host, menuHost, "board-setup", "Board Setup", PAGES, (t) => deps.onMessage(t));
    // (someone's Board or Schematic Setup change: the open page follows, unapplied changes kept on top)
    let seen = deps.board.serverSeq;
    deps.board.onChange(() => {
      if (deps.board.serverSeq === seen) return;
      seen = deps.board.serverSeq;
      // (hidden, it reads again when opened)
      if (this.shown) void this.refresh();
    });
  }

  /** The board belongs to a project: its Apply updates the schematic's copy of the project file too. */
  setSchematic(session: CollabSession) {
    this.schematic = session;
    if (this.shown) this.render();
  }

  protected async load(): Promise<SetupData<BoardSetupPage> | { error: string }> {
    const r = await this.deps.core.request("kicadweb.boardsetup.v1.Get", {});
    if (!r.ok) return { error: r.error ?? "Could not load Board Setup." };
    this.severities = r.severities ?? [];
    return { pages: r.pages as Record<BoardSetupPage, State>, defaults: r.defaults as Partial<Record<BoardSetupPage, State>> };
  }

  protected async send(page: BoardSetupPage, changes: Record<string, Json>): Promise<SendResult> {
    let res: SendResult = { ok: false, ops: [] };
    const r = await this.deps.board.edit(async () => (res = await this.deps.core.request("kicadweb.boardsetup.v1.Set", { kiid: page, changes })));
    if (!r.ok) return { ...r, invalid: res.invalid };
    // The schematic's copy of the project takes the same change to what both editors set
    const sch = this.schematic;
    if (sch && SHARED.includes(page)) {
      const s = await sch.edit(() => this.deps.core.request("kicadweb.schsetup.v1.Set", { kiid: page as SharedSetupPage, changes }));
      if (!s.ok) return { ok: false, ops: [], error: `Applied to the board, but updating the schematic failed: ${s.error ?? "unknown error"}`, applied: true };
    }
    return r;
  }

  protected fill(page: BoardSetupPage): HTMLElement[] {
    const sch = !!this.schematic;
    const fill: Record<BoardSetupPage, () => HTMLElement[]> = {
      "net-settings": () =>
        this.netClassesPage(
          BOARD_COLUMNS,
          `Sizes are in mm. Leave fields blank on non-Default classes to inherit from Default.${sch ? " Changes here also update the schematic's net classes." : ""}`,
        ),
      "text-variables": () => this.textVariablesPage(sch ? " Changes here also update the schematic's text variables." : ""),
      "board-defaults": () => this.defaultsPage(),
      "board-formatting": () => this.formattingPage(),
      "board-constraints": () => this.constraintsPage(),
      "board-sizes": () => this.sizesPage(),
      "board-zones": () => this.zonesPage(),
      "board-teardrops": () => this.teardropsPage(),
      "board-tuning": () => this.tuningPage(),
      "design-rules": () => this.rulesPage(),
      "board-severities": () => this.severityPage(this.severities),
    };
    return fill[page]();
  }

  // ---- Controls

  private mm(ptr: string, label: string, min?: number, max?: number) {
    return this.number({ ptr, label, unit: "mm", min, max });
  }

  /** A switch whose two positions are values of their own (a 0/1, a negation). */
  private flag(ptr: string, label: string, isOn: (v: Json) => boolean, value: (on: boolean) => Json, after?: () => void) {
    const s = new Switch(label, isOn(this.get(ptr)), (on) => {
      this.set(ptr, value(on));
      after?.();
    });
    s.el.dataset.ptr = ptr;
    return s.el;
  }

  /** A segmented choice over a numeric setting (KiCad's enums). */
  private pick(ptr: string, label: string, options: [number, string][], after?: () => void) {
    const seg = new Segmented<string>(label, options.map(([v, t]) => [String(v), t]), String(this.get(ptr)), (id) => {
      this.set(ptr, Number(id));
      after?.();
    });
    seg.el.classList.add("wrap");
    seg.el.dataset.ptr = ptr;
    return labelled(label, seg.el);
  }

  private disabled<E extends HTMLElement>(el: E, off: boolean): E {
    if (off) for (const c of el.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button")) c.disabled = true;
    return el;
  }

  /** PANEL_SETUP_RULES: the board's .kicad_dru as text, with KiCad's syntax check. Apply saves it as typed
   *  (as KiCad does: DRC reports a rules file it can't read). */
  private rulesPage() {
    const ptr = "/sharedcopper/design_rules";
    const editor = Object.assign(document.createElement("textarea"), {
      className: "rules-editor",
      rows: 16,
      wrap: "off",
      spellcheck: false,
      value: String(this.get(ptr) ?? ""),
      placeholder: "(version 1)",
    });
    editor.dataset.ptr = ptr;
    editor.dataset.label = "Custom Rules";
    editor.setAttribute("aria-label", "Custom design rules");
    editor.addEventListener("keydown", (e) => e.stopPropagation());
    editor.addEventListener("input", () => this.set(ptr, editor.value));
    const results = document.createElement("ul");
    results.className = "rules-messages";
    results.setAttribute("aria-label", "Rule check results");
    results.setAttribute("aria-live", "polite");
    const check = button("Check Rule Syntax", () => {
      void this.deps.core.request("kicadweb.boardsetup.v1.CheckRules", { rules: editor.value }).then((r) => {
        const items = r.messages.map((m) => {
          const li = document.createElement("li");
          li.className = m.severity;
          const where = m.line ? ` (line ${m.line}, column ${m.column})` : "";
          // A message with a line takes the cursor there, as KiCad's links do
          if (m.line) li.append(button(`${m.text}${where}`, () => goTo(m.line!, m.column ?? 1), "link-btn"));
          else li.textContent = m.text;
          return li;
        });
        if (!items.length) items.push(Object.assign(document.createElement("li"), { className: "info", textContent: "No errors found." }));
        results.replaceChildren(...items);
      });
    });
    const goTo = (line: number, column: number) => {
      const lines = editor.value.split("\n");
      const at = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0) + column - 1;
      editor.focus();
      editor.setSelectionRange(at, at);
    };
    return [group("Design Rules", editor, this.actions(check), results), note("Uses KiCad custom rule syntax. Saved with the board and included as .kicad_dru in downloads.")];
  }

  // ---- Text & Graphics

  /** PANEL_SETUP_DEFAULTS: the layer classes' line widths and text, then the dimension defaults. */
  private defaultsPage() {
    const at = (key: string) => `/defaults/${key}`;
    const out: HTMLElement[] = [];
    for (const c of LAYER_CLASSES) {
      // KiCad's column names under the row's name; a refusal names both
      const cell = (key: string, column: string) => {
        const el = this.mm(at(`${c.prefix}_${key}`), column);
        el.dataset.label = `${c.label}: ${column.toLowerCase()}`;
        return el;
      };
      const rows: HTMLElement[] = [cell("line_width", "Line Thickness")];
      if (c.text)
        rows.push(
          cell("text_size_h", "Text Width"),
          cell("text_size_v", "Text Height"),
          cell("text_thickness", "Text Thickness"),
          this.flag(at(`${c.prefix}_text_italic`), "Italic", (v) => v === true, (on) => on),
          this.flag(at(`${c.prefix}_text_upright`), "Keep Upright", (v) => v === true, (on) => on),
        );
      const box = group(c.label, ...rows);
      box.setAttribute("role", "group");
      box.setAttribute("aria-label", c.label);
      out.push(box);
    }
    const precision = this.get(at("dimension_precision"));
    // (stored in nm, shown in mm)
    const nm = (key: string, label: string): NumberSpec => ({ ptr: at(key), label, unit: "mm", scale: 1e-6, stateInteger: true, min: 0 });
    out.push(
      group(
        "Default Properties for New Dimension Objects",
        this.pick(at("dimension_units"), "Units", [[0, "Inches"], [1, "Mils"], [2, "Millimeters"], [3, "Automatic"]]),
        this.pick(at("dimensions/units_format"), "Units format", [[0, "1234"], [1, "1234 mm"], [2, "1234 (mm)"]]),
        this.menuButton(
          "Precision",
          ["0", "0.0", "0.00", "0.000", "0.0000", "0.00000"].map((t, i) => [String(i), t] as [string, string]),
          String(precision),
          (id) => this.set(at("dimension_precision"), Number(id)),
        ),
        this.flag(at("dimensions/suppress_zeroes"), "Suppress trailing zeroes", (v) => v === true, (on) => on),
        this.pick(at("dimensions/text_position"), "Text position", [[0, "Outside"], [1, "Inline"]]),
        this.flag(at("dimensions/keep_text_aligned"), "Keep text aligned", (v) => v === true, (on) => on),
        this.number(nm("dimensions/arrow_length", "Arrow length")),
        this.number(nm("dimensions/extension_offset", "Extension line offset")),
      ),
      note("New text, graphics, and dimensions use these settings."),
    );
    return out;
  }

  /** PANEL_SETUP_FORMATTING's footprint defaults (the dashed line ratios are the board file's: not here yet). */
  private formattingPage() {
    const t = (key: string, label: string) => this.toggle_(`/defaults/${key}`, label);
    return [
      group(
        "When Adding Footprints to Board",
        t("apply_defaults_to_fp_fields", "Apply board defaults to footprint fields"),
        t("apply_defaults_to_fp_text", "Apply board defaults to footprint text"),
        t("apply_defaults_to_fp_shapes", "Apply board defaults to non-copper footprint shapes"),
        t("apply_defaults_to_fp_dimensions", "Apply board defaults to footprint dimensions"),
        t("apply_defaults_to_fp_barcodes", "Apply board defaults to footprint barcodes"),
      ),
    ];
  }

  // ---- Design Rules

  /** PANEL_SETUP_CONSTRAINTS: KiCad's groups and labels. */
  private constraintsPage() {
    const groups = CONSTRAINTS.map(([title, rows]) => group(title, ...rows.map(([key, label]) => this.mm(`/rules/${key}`, label))));
    const flag = (ptr: string, label: string) => this.flag(ptr, label, (v) => v === true, (on) => on);
    return [
      ...groups,
      group("Arc/Circle Approximations", this.mm("/rules/max_error", "Maximum allowed deviation")),
      group(
        "Zone Fill Strategy",
        flag("/zones_allow_external_fillets", "Allow fillets/chamfers outside zone outline"),
        this.number({ ptr: "/rules/min_resolved_spokes", label: "Minimum thermal relief spoke count", unit: "", integer: true, min: 0, max: 99 }),
      ),
      group("Length Tuning", flag("/rules/use_height_for_length_calcs", "Include stackup height in track length calculations")),
      note("Custom rules can only reduce these minimums."),
    ];
  }

  private sizesPage() {
    const out: HTMLElement[] = SIZE_LISTS.map((list) => {
      const ptr = `/${list.key}`;
      const rows = () => (this.get(ptr) ?? []) as (number | Record<string, number>)[];
      const ul = document.createElement("ul");
      ul.className = "setup-fields";
      ul.setAttribute("aria-label", list.title);
      rows().forEach((row, i) => {
        if (i === 0) return;
        const li = document.createElement("li");
        li.dataset.size = `${list.key}-${i}`;
        const cells = list.columns.map(([key, label]) => {
          const value = key ? (row as Record<string, number>)[key] : (row as number);
          return this.optionalSize(label, value, `${list.key}-${i}-${key}`, `${list.row} ${i}`, (v) => {
            const next = [...rows()];
            next[i] = key ? { ...(next[i] as Record<string, number>), [key]: v } : v;
            this.set(ptr, next);
          });
        });
        li.append(...cells, this.actions(button("Delete", () => {
          this.set(ptr, rows().filter((_, j) => j !== i));
          this.render();
        })));
        ul.append(li);
      });
      if (rows().length <= 1) ul.append(Object.assign(document.createElement("li"), { className: "dlg-note", textContent: "Net class sizes only." }));
      const add = button(list.add, () => {
        const now = rows();
        const blank = list.columns[0][0] ? Object.fromEntries(list.columns.map(([k]) => [k, 0])) : 0;
        const next = [...(now.length ? now : [blank]), blank];
        this.set(ptr, next);
        this.render();
        this.body.querySelector<HTMLInputElement>(`li[data-size="${list.key}-${next.length - 1}"] input`)?.focus();
      });
      const box = group(list.title, ul, this.actions(add));
      box.dataset.ptr = ptr;
      box.dataset.label = list.title;
      return box;
    });
    out.push(note("Sizes are in mm. The router offers these in addition to net class sizes. Apply sorts each list and drops rows missing a width or via size."));
    return out;
  }

  /** A size cell of a Pre-defined Sizes row: blank is 0, as an empty grid cell. */
  private optionalSize(label: string, value: number, key: string, row: string, write: (v: number) => void) {
    const t = this.parsed(`${label} (mm)`, value ? String(value) : "", key, (text) => {
      const s = text.trim().replace(",", ".");
      if (s === "") return { value: 0 };
      const n = Number(s);
      const what = label === "Width" && row.startsWith("Track") ? row : `${row}: ${label.toLowerCase()}`;
      return Number.isFinite(n) && n >= 0 ? { value: n } : { problem: `${what} must be a number.` };
    }, (v) => write(v as number));
    t.input.inputMode = "decimal";
    t.input.setAttribute("aria-label", `${row} ${label.toLowerCase()} (mm)`);
    return t.row;
  }

  /** PANEL_SETUP_ZONES (PANEL_ZONE_PROPERTIES): the settings a new zone starts with. */
  private zonesPage() {
    const at = (key: string) => `/defaults/zones/${key}`;
    const redraw = () => this.render();
    const smoothing = Number(this.get(at("corner_smoothing")));
    const islands = Number(this.get(at("remove_islands")));
    const hatched = Number(this.get(at("fill_mode"))) === 1;
    return [
      group(
        "Clearances & Pad Connections",
        this.mm(at("min_clearance"), "Clearance", 0),
        this.mm(at("min_thickness"), "Minimum width", 0),
        this.pick(at("pad_connection"), "Pad connections", [[2, "Solid"], [1, "Thermal reliefs"], [3, "Reliefs for PTH"], [0, "None"]]),
        this.mm(at("thermal_relief_gap"), "Thermal relief gap", 0),
        this.mm(at("thermal_relief_spoke_width"), "Thermal spoke width", 0),
      ),
      group(
        "Display Overrides",
        this.pick(at("border_display_style"), "Outline display", [[0, "Line"], [2, "Hatched"], [1, "Fully hatched"]]),
        this.mm(at("border_hatch_pitch"), "Outline hatch pitch", 0),
      ),
      group(
        "Shape",
        this.pick(at("corner_smoothing"), "Corner smoothing", [[0, "None"], [1, "Chamfer"], [2, "Fillet"]], redraw),
        this.disabled(this.mm(at("corner_radius"), "Radius", 0), smoothing === 0),
        this.pick(at("remove_islands"), "Remove islands", [[0, "Always"], [1, "Never"], [2, "Below area limit"]], redraw),
        this.disabled(this.number({ ptr: at("min_island_area"), label: "Area limit", unit: "mm²", min: 0 }), islands !== 2),
      ),
      group(
        "Hatched Fill",
        this.flag(at("fill_mode"), "Hatched fill", (v) => v === 1, (on) => (on ? 1 : 0), redraw),
        this.disabled(this.number({ ptr: at("hatch_orientation"), label: "Orientation", unit: "°" }), !hatched),
        this.disabled(this.mm(at("hatch_thickness"), "Hatch width", 0), !hatched),
        this.disabled(this.mm(at("hatch_gap"), "Hatch gap", 0), !hatched),
        this.disabled(this.number({ ptr: at("hatch_smoothing_level"), label: "Smoothing effort", unit: "", integer: true, min: 0, max: 3 }), !hatched),
        this.disabled(this.number({ ptr: at("hatch_smoothing_value"), label: "Smoothing amount", unit: "", min: 0, max: 1 }), !hatched),
      ),
      note("New zones start with these settings."),
    ];
  }

  /** PANEL_SETUP_TEARDROPS: each shape's sizes (the ratios as percentages). */
  private teardropsPage() {
    return TEARDROP_SHAPES.map((shape) => {
      const at = (key: string) => `/teardrop_parameters/${shape.key}/${key}`;
      const percent = (key: string, label: string) => this.number({ ptr: at(key), label, unit: `% of ${shape.of}`, scale: 100, min: 0, max: 100 });
      return group(
        shape.title,
        percent("td_length_ratio", "Best length (L)"),
        this.mm(at("td_maxlen"), "Maximum length (L)", 0),
        percent("td_height_ratio", "Best width (W)"),
        this.mm(at("td_maxheight"), "Maximum width (W)", 0),
        ...(shape.zones ? [this.flag(at("td_on_pad_in_zone"), "Prefer zone connection", (v) => v === false, (on) => !on)] : []),
        percent("td_width_to_size_filter_ratio", "Track width limit"),
        this.flag(at("td_allow_use_two_tracks"), shape.span, (v) => v === true, (on) => on),
        this.flag(at("td_curve_segcount"), "Curved edges", (v) => Number(v) > 0, (on) => (on ? 1 : 0)),
      );
    });
  }

  /** PANEL_SETUP_TUNING_PATTERNS. */
  private tuningPage() {
    return TUNING_KINDS.map((kind) => {
      const at = (key: string) => `/tuning_pattern_settings/${kind.key}/${key}`;
      const box = group(
        kind.title,
        this.mm(at("min_amplitude"), "Minimum amplitude (A)", 0),
        this.mm(at("max_amplitude"), "Maximum amplitude (A)", 0),
        this.mm(at("spacing"), "Spacing (s)", 0),
        this.pick(at("corner_style"), "Corner style", [[0, "Chamfer"], [1, "Fillet"]]),
        this.number({ ptr: at("corner_radius_percentage"), label: "Radius (r)", unit: "%", integer: true, min: 0, max: 100 }),
        this.flag(at("single_sided"), "Single-sided", (v) => v === true, (on) => on),
      );
      box.setAttribute("aria-label", kind.name);
      return box;
    });
  }
}
