// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Board Setup as a panel beside the board (DIALOG_BOARD_SETUP's pages, KiCad's labels): Net Classes
// (pcbnew's columns), Text Variables, Board Editor Layers, Physical Stackup, Board Finish and Drill Chart (Board
// Stackup), Defaults and Formatting (Text & Graphics), Constraints, Solder Mask/Paste, Pre-defined Sizes, Microvia
// Stacks, Zones, Teardrops, Length-tuning Patterns, Tuning Profiles, Component Classes, Custom Rules and Violation
// Severity (Design Rules), and Embedded Files (Board Data). Each page is a piece
// of the board's project file (core-harness/src/board_setup.h) or board file (board_file_setup.h); lengths in mm, as
// the files hold them: Apply is one edit of the board's collaboration session (setup/panel.ts). Fewer layers remove
// what is on them, after asking. Net Classes and Text Variables are the schematic's too (project_pieces.h): in a
// project the same change then goes to the schematic's session, as KiCad's two editors read one project file.

import type { CoreClient } from "../client";
import type { BoardPagesResult, BoardSetupChoices, BoardSetupPage, SeverityRow, SharedSetupPage } from "../protocol";
import { SHARED_WHAT } from "../schematic/setup-panel";
import { group } from "../schematic/update-panel";
import { button, escape, labelled, note, SetupPanel, type Json, type NetClassColumn, type NumberSpec, type SendResult, type SetupData, type State } from "../setup/panel";
import { CONDITION_TYPES, conditionKey, newProfile, type ClassAssignment, type TuningProfile, type ViaStackPreset } from "./board-setup-rules";
import { adjustDielectrics, boardThickness, copperOrder, stackupOrder, type StackupItem, type StackupLayers } from "./board-setup-stackup";
import { Segmented, Switch } from "./controls";
import type { CollabSession } from "./session";

export interface BoardSetupDeps {
  core: CoreClient;
  board: CollabSession;
  onMessage(text: string): void;
  /** Import Settings from Another Board (import-settings-dialog.ts). */
  importSettings(): void;
}

const PAGES: [BoardSetupPage, string][] = [
  ["net-settings", "Net Classes"],
  ["text-variables", "Text Variables"],
  ["board-layers", "Board Editor Layers"],
  ["board-stackup", "Physical Stackup"],
  ["board-finish", "Board Finish"],
  ["board-drill-chart", "Drill Chart"],
  ["board-defaults", "Defaults"],
  ["board-formatting", "Formatting"],
  ["board-constraints", "Constraints"],
  ["board-mask-paste", "Solder Mask/Paste"],
  ["board-sizes", "Pre-defined Sizes"],
  ["board-via-stacks", "Microvia Stacks"],
  ["board-zones", "Zones"],
  ["board-teardrops", "Teardrops"],
  ["board-tuning", "Length-tuning Patterns"],
  ["board-tuning-profiles", "Tuning Profiles"],
  ["board-component-classes", "Component Classes"],
  ["design-rules", "Custom Rules"],
  ["board-severities", "Violation Severity"],
  ["board-embedded-files", "Embedded Files"],
];

const SHARED: BoardSetupPage[] = ["net-settings", "text-variables"];

/** The pages whose changes can remove items (fewer layers): Apply asks first. */
const LAYER_PAGES: BoardSetupPage[] = ["board-layers", "board-stackup"];

/** Board Editor Layers' copper types and user layer types. */
const COPPER_TYPES: [string, string][] = [["signal", "Signal"], ["power", "Power plane"], ["mixed", "Mixed"], ["jumper", "Jumper"]];
const USER_TYPES: [string, string][] = [["auxiliary", "Auxiliary"], ["front", "Off-board, front"], ["back", "Off-board, back"]];
/** PANEL_SETUP_LAYERS' technical layers, in its order, and those always on. */
const TECH_LAYERS = [
  "F.CrtYd", "F.Fab", "F.Adhes", "F.Paste", "F.SilkS", "F.Mask", "B.Mask", "B.SilkS", "B.Paste", "B.Adhes", "B.Fab", "B.CrtYd",
  "Edge.Cuts", "Margin", "Eco1.User", "Eco2.User", "Cmts.User", "Dwgs.User",
];
const MANDATORY = ["F.CrtYd", "B.CrtYd", "Edge.Cuts", "Margin"];

/** PANEL_SETUP_DRILL_CHART's grouping keys (DrillGroupKeyToken()) and mark styles. */
const DRILL_KEYS: [string, string][] = [
  ["size", "Hole size"], ["slot", "Slot shape"], ["plating", "Plating"], ["span", "Layer span"], ["operation", "Drill operation"],
  ["hole_function", "Hole function"], ["protection", "IPC-4761 protection"], ["post_machining", "Post-machining"],
];
const DRILL_MARKS: [string, string][] = [["shapes", "Curated shapes"], ["letters", "Letters"], ["shapes_then_letters", "Curated shapes, then letters"], ["size_text", "Hole size text"]];

/** PANEL_SETUP_BOARD_FINISH's via protection, in its order. */
const VIA_PROTECTION: [string, string][] = [
  ["fill_vias", "Fill vias"], ["cap_vias", "Cap filled vias"], ["plug_vias_front", "Plug vias, front"], ["plug_vias_back", "Plug vias, back"],
  ["tent_vias_front", "Tent vias, front"], ["tent_vias_back", "Tent vias, back"], ["cover_vias_front", "Cover vias, front"], ["cover_vias_back", "Cover vias, back"],
];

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

/** "A", "A and B", "A, B, and C". */
const listed = (names: string[]) => new Intl.ListFormat("en", { type: "conjunction" }).format(names);

/** Pieces of the project that other parts of the page edit. */
type NoPage = "board-layer-pairs" | "board-layer-presets" | "board-viewports";

export class BoardSetupPanel extends SetupPanel<BoardSetupPage> {
  /** The project's schematic session, once the project page has opened it (null: a board alone). */
  private schematic: CollabSession | null = null;
  /** Violation Severity's rows, and the board-file pages' choices. */
  severities: SeverityRow[] = [];
  choices: BoardSetupChoices | null = null;
  /** The layer removal this browser was asked about and confirmed (its changes as JSON). */
  private confirmedRemoval = "";

  constructor(
    private readonly deps: BoardSetupDeps,
    host: HTMLElement,
    menuHost: HTMLElement,
  ) {
    super(host, menuHost, "board-setup", "Board Setup", PAGES, (t) => deps.onMessage(t), "board-setup");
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

  protected tools() {
    return [button("Import from Another Board…", () => this.deps.importSettings(), "setup-import")];
  }

  /** Changes to several pages as one edit, the shared pages' to the schematic's copy too, undone together. */
  setPages(pages: { kiid: BoardSetupPage; changes: Record<string, Json> }[]): Promise<BoardPagesResult> {
    return this.deps.board.editBoth("the imported settings", "Import settings", () => this.deps.core.request("sharedcopper.boardsetup.v1.SetPages", { pages, follow: SHARED }));
  }

  protected async load(): Promise<SetupData<BoardSetupPage> | { error: string }> {
    const r = await this.deps.core.request("sharedcopper.boardsetup.v1.Get", {});
    if (!r.ok) return { error: r.error ?? "Could not load Board Setup." };
    this.severities = r.severities ?? [];
    this.choices = r.choices ?? null;
    return { pages: r.pages as Record<BoardSetupPage, State>, defaults: r.defaults as Partial<Record<BoardSetupPage, State>> };
  }

  /** A change to a page from outside the panel (the Net Inspector's colors): sent as the panel sends its own, the
   *  shared pages to the schematic's copy too. */
  change(page: BoardSetupPage, changes: Record<string, Json>) {
    return this.send(page, changes);
  }

  protected async send(page: BoardSetupPage, changes: Record<string, Json>): Promise<SendResult> {
    if (LAYER_PAGES.includes(page)) {
      const asked = await this.confirmRemovals(page, changes);
      if (asked) return { ok: false, ops: [], error: asked };
    }
    const { board, core } = this.deps;
    let res: SendResult = { ok: false, ops: [] };
    const set = async () => (res = await core.request("sharedcopper.boardsetup.v1.Set", { kiid: page, changes }));
    // What both editors set is the schematic's copy of the project's too: one edit of both, undone together
    const r: SendResult = !SHARED.includes(page)
      ? await board.edit(set)
      : await board.editBoth(SHARED_WHAT[page as SharedSetupPage], "Board Setup", async () => {
          const r = await set();
          if (!r.ok || !this.schematic) return r;
          const s = await core.request("sharedcopper.schsetup.v1.Set", { kiid: page as SharedSetupPage, changes });
          return s.ok ? { ...r, schOps: s.ops } : { ...r, schError: s.error ?? "unknown error" };
        });
    return r.ok ? r : { ...r, invalid: res.invalid };
  }

  /** Embedded Files: one edit of the board each (setup/panel.ts embed()). */
  protected embedOne(name: string, data: string) {
    return this.deps.board.edit(() => this.deps.core.request("sharedcopper.boardsetup.v1.EmbedFile", { name, data }));
  }

  protected embeddedData(name: string) {
    return this.deps.core.request("sharedcopper.boardsetup.v1.EmbeddedFile", { name });
  }

  /** PANEL_SETUP_LAYERS::TransferDataFromWindow()'s question before items on removed layers are deleted:
   *  asks in the panel ("Delete Items and Apply" applies), or null when there is nothing to ask. */
  private async confirmRemovals(page: BoardSetupPage, changes: Record<string, Json>): Promise<string | null> {
    const key = JSON.stringify([page, changes]);
    if (this.confirmedRemoval === key) {
      this.confirmedRemoval = "";
      return null;
    }
    const r = await this.deps.core.request("sharedcopper.boardsetup.v1.Removals", { kiid: page, changes });
    if (!r.ok || (!r.items && !r.footprintLayers.length)) return null;
    const parts = [
      r.items ? `Board items will be deleted: ${r.layers.map((l) => `${l.layer} (${l.items})`).join(", ")}.` : "",
      r.footprintLayers.length ? `Footprints keep their items on ${listed(r.footprintLayers)}, but those items will be hidden.` : "",
    ].filter(Boolean);
    const cancel = () => {
      this.confirm.hidden = true;
      this.status.textContent = "Not applied.";
    };
    this.confirm.replaceChildren(
      Object.assign(document.createElement("div"), { textContent: parts.join(" ") }),
      this.actions(
        button("Cancel", cancel),
        button(r.items ? "Delete Items and Apply" : "Apply Anyway", () => {
          this.confirm.hidden = true;
          this.confirmedRemoval = key;
          void this.applyPage();
        }, "primary-btn"),
      ),
    );
    this.confirm.hidden = false;
    return "Confirm to apply.";
  }

  protected fill(page: BoardSetupPage): HTMLElement[] {
    const sch = !!this.schematic;
    // (the layer pair presets have no page: Set Layer Pair edits them, layer-pairs.ts; nor have the Layers panel's saved
    // presets and viewports, saved-views.ts)
    const fill: Record<Exclude<BoardSetupPage, NoPage>, () => HTMLElement[]> = {
      "net-settings": () =>
        this.netClassesPage(
          [
            ...BOARD_COLUMNS,
            { key: "tuning_profile", label: "Tuning Profile", kind: "choice", choices: () => Object.keys((this.base["board-tuning-profiles"]?.profiles ?? {}) as State) },
          ],
          `Sizes are in mm. Leave fields blank on non-Default classes to inherit from Default.${sch ? " Changes here also update the schematic's net classes." : ""}`,
        ),
      "text-variables": () => this.textVariablesPage(sch ? " Changes here also update the schematic's text variables." : ""),
      "board-layers": () => this.layersPage(),
      "board-stackup": () => this.stackupPage(),
      "board-finish": () => this.finishPage(),
      "board-drill-chart": () => this.drillPage(),
      "board-mask-paste": () => this.maskPage(),
      "board-via-stacks": () => this.viaStacksPage(),
      "board-tuning-profiles": () => this.profilesPage(),
      "board-component-classes": () => this.classesPage(),
      "board-embedded-files": () => this.embeddedPage("board"),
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
    return page === "board-layer-pairs" || page === "board-layer-presets" || page === "board-viewports" ? [] : fill[page]();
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
      void this.deps.core.request("sharedcopper.boardsetup.v1.CheckRules", { rules: editor.value }).then((r) => {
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

  // ---- Board Stackup

  /** A switch for a boolean setting. */
  private onOff(ptr: string, label: string, after?: () => void) {
    return this.flag(ptr, label, (v) => v === true, (on) => on, after);
  }

  private group_(title: string, ...children: HTMLElement[]) {
    const box = group(title, ...children);
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", title);
    return box;
  }

  /** A button that opens a menu of @a options. */
  private addButton(label: string, options: [string, string][], onChoose: (id: string) => void) {
    const b = button(label, () => {
      const r = b.getBoundingClientRect();
      this.menu.open({ at: { x: r.left, y: r.bottom }, label, items: options.map(([id, t]) => ({ id, label: t })), returnFocus: b, onChoose });
    });
    b.setAttribute("aria-haspopup", "menu");
    b.disabled = !options.length;
    return b;
  }

  private strings(ptr: string, label: string, options: [string, string][], after?: () => void) {
    const seg = new Segmented<string>(label, options, String(this.get(ptr)), (id) => {
      this.set(ptr, id);
      after?.();
    });
    seg.el.classList.add("wrap");
    seg.el.dataset.ptr = ptr;
    return labelled(label, seg.el);
  }

  /** A name entry of a layer row, labelled "<layer> name". */
  private layerName(ptr: string, layer: string, off = false) {
    const row = this.text(ptr, `${layer} name`);
    const input = row.querySelector("input")!;
    input.disabled = off;
    return row;
  }

  /** PANEL_SETUP_LAYERS. */
  private layersPage() {
    const at = (group: string, layer: string) => `/${group}/${layer}`;
    const copper = copperOrder(Object.keys((this.get("/copper") ?? {}) as State));
    const coppers = copper.map((layer) =>
      this.group_(layer, this.layerName(`${at("copper", layer)}/name`, layer), this.strings(`${at("copper", layer)}/type`, `${layer} type`, COPPER_TYPES)),
    );
    const tech = TECH_LAYERS.map((layer) => {
      const ptr = at("tech", layer);
      const on = this.get(`${ptr}/enabled`) === true;
      const enabled = this.onOff(`${ptr}/enabled`, layer, () => this.render());
      enabled.disabled = MANDATORY.includes(layer);
      return this.group_(layer, enabled, this.layerName(`${ptr}/name`, layer, !on));
    });
    const user = (this.get("/user") ?? {}) as Record<string, { name: string; type: string }>;
    const order = (this.choices?.userLayers ?? []).map((l) => l.layer);
    const users = Object.keys(user)
      .sort((a, b) => order.indexOf(a) - order.indexOf(b))
      .map((layer) =>
        this.group_(
          layer,
          this.layerName(`${at("user", layer)}/name`, layer),
          this.strings(`${at("user", layer)}/type`, `${layer} type`, USER_TYPES),
          this.actions(button("Delete", () => {
            const next = { ...((this.get("/user") ?? {}) as State) };
            delete next[layer];
            this.set("/user", next);
            this.render();
          })),
        ),
      );
    const free = (this.choices?.userLayers ?? []).filter((l) => !user[l.layer]);
    const add = this.addButton("Add User-defined Layer", free.map((l) => [l.layer, l.name] as [string, string]), (layer) => {
      this.set("/user", { ...((this.get("/user") ?? {}) as State), [layer]: { name: free.find((l) => l.layer === layer)!.name, type: "auxiliary" } });
      this.render();
    });
    return [
      group("Copper Layers", ...coppers),
      note("Change the number of copper layers on the Physical Stackup page."),
      group("Technical Layers", ...tech),
      group("User-defined Layers", ...users, this.actions(add)),
    ];
  }

  private stackupLayers() {
    return (this.get("/layers") ?? {}) as StackupLayers;
  }

  /** PANEL_SETUP_BOARD_STACKUP: the copper layer count, impedance control, then the stackup top to bottom. */
  private stackupPage() {
    const layers = this.stackupLayers();
    const count = Number(this.get("/copper_layers"));
    const counts = Array.from({ length: 16 }, (_, i) => [String(2 * i + 2), String(2 * i + 2)] as [string, string]);
    const out: HTMLElement[] = [
      this.menuButton("Copper layers", counts, String(count), (n) => void this.setCopperCount(Number(n))),
      this.onOff("/impedance_controlled", "Impedance controlled"),
    ];
    for (const key of stackupOrder(layers)) out.push(this.stackupItem(key, layers[key]));
    const total = Object.assign(document.createElement("div"), { className: "dlg-note", textContent: `Board thickness from stackup: ${boardThickness(layers)} mm` });
    total.dataset.thickness = "";
    let target = String(boardThickness(layers));
    const wanted = this.parsed("Target board thickness (mm)", target, "stackup-target", (text) => ({ value: text }), (v) => (target = String(v)));
    const adjust = button("Adjust Unlocked Dielectric Layers", () => {
      const mm = Number(target.trim().replace(",", "."));
      const r = Number.isFinite(mm) && mm >= 0 ? adjustDielectrics(this.stackupLayers(), mm) : { problem: "Target board thickness must be a number." };
      if (r.problem) this.status.textContent = r.problem;
      else {
        this.set("/layers", r.layers as Json);
        this.render();
      }
    });
    const report = document.createElement("textarea");
    Object.assign(report, { className: "rules-editor", rows: 12, wrap: "off", readOnly: true, hidden: true });
    report.setAttribute("aria-label", "Stackup report");
    const show = button("Show Stackup Report", () => {
      void this.deps.core.request("sharedcopper.boardsetup.v1.Stackup", { state: { layers: this.stackupLayers() }, copper_layers: count }).then((r) => {
        report.value = r.report ?? r.error ?? "";
        report.hidden = false;
      });
    });
    out.push(total, group("Dielectric Thickness", wanted.row, this.actions(adjust)), this.actions(show), report);
    return out;
  }

  private async setCopperCount(count: number) {
    const state = { layers: this.stackupLayers(), copper_layers: count };
    const r = await this.deps.core.request("sharedcopper.boardsetup.v1.Stackup", { state, copper_layers: count });
    if (!r.ok || !r.layers) {
      this.status.textContent = r.error ?? "Could not build the stackup.";
      return;
    }
    this.set("/copper_layers", count);
    this.set("/layers", r.layers as Json);
    this.render();
  }

  /** One stackup layer's settings (a dielectric's sublayers each with their own). */
  private stackupItem(key: string, item: StackupItem) {
    const at = `/layers/${key}`;
    const rows: HTMLElement[] = [];
    const material = item.type === "silkscreen" || item.type === "soldermask" || item.type === "dielectric" ? item.type : null;
    const thickness = (ptr: string, label: string) => this.number({ ptr: `${ptr}/thickness`, label, unit: "mm", min: 0 });
    if (item.type === "copper") rows.push(thickness(at, `${key} thickness`));
    if (item.type === "soldermask") rows.push(thickness(at, `${key} thickness`));
    if (material && material !== "dielectric") rows.push(...this.materialRows(at, key, material));
    if (item.type === "soldermask") rows.push(...this.lossRows(at, key));
    if (item.type === "dielectric") {
      rows.push(this.strings(`${at}/kind`, `${key} type`, [["core", "Core"], ["prepreg", "PrePreg"]]));
      const sublayers = item.sublayers ?? [];
      sublayers.forEach((_, i) => {
        const sub = `${at}/sublayers/${i}`;
        const name = sublayers.length > 1 ? `${key} (${i + 1}/${sublayers.length})` : key;
        const parts = [
          thickness(sub, `${name} thickness`),
          this.onOff(`${sub}/locked`, `${name} thickness locked`),
          ...this.materialRows(sub, name, "dielectric"),
          ...this.lossRows(sub, name),
          this.number({ ptr: `${sub}/spec_frequency`, label: `${name} specified frequency`, unit: "GHz", scale: 1e-9, min: 0 }),
          this.strings(`${sub}/model`, `${name} model`, [["constant", "Constant"], ["djordjevic_sarkar", "Djordjevic-Sarkar"]]),
        ];
        rows.push(...parts);
        if (sublayers.length > 1)
          rows.push(this.actions(button(`Remove Sublayer ${i + 1} from ${key}`, () => this.setSublayers(at, sublayers.filter((_, j) => j !== i)))));
      });
      rows.push(this.actions(button(`Add Sublayer to ${key}`, () => {
        const last = sublayers[sublayers.length - 1];
        this.setSublayers(at, [...sublayers, { ...last, locked: false }]);
      })));
    }
    const title = item.type === "dielectric" ? key : `${key} (${item.type === "solderpaste" ? "solder paste" : item.type === "soldermask" ? "solder mask" : item.type === "silkscreen" ? "silk screen" : "copper"})`;
    return this.group_(title, ...rows);
  }

  private setSublayers(at: string, sublayers: unknown) {
    this.set(`${at}/sublayers`, sublayers as Json);
    this.render();
  }

  /** Material (KiCad's list: choosing one sets its loss values) and colour. */
  private materialRows(at: string, name: string, type: "silkscreen" | "soldermask" | "dielectric") {
    const materials = this.choices?.materials[type] ?? [];
    const colors = this.choices?.colors[type] ?? [];
    const pick = this.addButton(`${name} material presets`, materials.map((m) => [m.name, m.name] as [string, string]), (chosen) => {
      const m = materials.find((x) => x.name === chosen)!;
      this.set(`${at}/material`, m.name);
      if (type !== "silkscreen") {
        this.set(`${at}/epsilon_r`, m.epsilon_r);
        this.set(`${at}/loss_tangent`, m.loss_tangent);
      }
      this.render();
    });
    const now = String(this.get(`${at}/color`) ?? "Not specified");
    const custom = now.startsWith("#");
    const options: [string, string][] = [...colors.map((c) => [c.name, c.name] as [string, string]), ["custom", "User defined"]];
    const out = [
      this.text(`${at}/material`, `${name} material`),
      this.actions(pick),
      this.menuButton(`${name} color`, options, custom ? "custom" : now, (chosen) => {
        this.set(`${at}/color`, chosen === "custom" ? "#808080FF" : chosen);
        this.render();
      }),
    ];
    if (custom) {
      const t = this.parsed(`${name} color hex (#rrggbb or #rrggbbaa)`, now, `${at}-color`, (text) => {
        const s = text.trim();
        return /^#([0-9a-f]{6}|[0-9a-f]{8})$/i.test(s) ? { value: s.toUpperCase() } : { problem: `${name}: color must be #rrggbb or #rrggbbaa.` };
      }, (v) => this.set(`${at}/color`, v as string));
      out.push(t.row);
    }
    return out;
  }

  private lossRows(at: string, name: string) {
    return [
      this.number({ ptr: `${at}/epsilon_r`, label: `${name} Epsilon R`, unit: "", min: 0 }),
      this.number({ ptr: `${at}/loss_tangent`, label: `${name} loss tangent`, unit: "", min: 0 }),
    ];
  }

  /** PANEL_SETUP_BOARD_FINISH. */
  private finishPage() {
    const finishes = this.choices?.finishes ?? [];
    const now = String(this.get("/finish_type"));
    const userDefined = finishes[finishes.length - 1] ?? "User defined";
    const listed = finishes.slice(0, -1).includes(now);
    const options = finishes.map((f) => [f, f] as [string, string]);
    const rows: HTMLElement[] = [
      this.menuButton("Copper finish", options, listed ? now : userDefined, (f) => {
        this.set("/finish_type", f);
        this.render();
      }),
    ];
    if (!listed) rows.push(this.text("/finish_type", "Finish name"));
    const filled = this.get("/fill_vias") === true;
    const allowed: Record<string, boolean> = {
      cap_vias: filled,
      plug_vias_front: !filled,
      plug_vias_back: !filled,
      cover_vias_front: filled || this.get("/tent_vias_front") === true || this.get("/plug_vias_front") === true,
      cover_vias_back: filled || this.get("/tent_vias_back") === true || this.get("/plug_vias_back") === true,
    };
    const vias = VIA_PROTECTION.map(([key, label]) => {
      const el = this.onOff(`/${key}`, label, () => this.clearDisallowed());
      el.disabled = allowed[key] === false;
      return el;
    });
    return [
      group("Board Finish", ...rows),
      group(
        "Edge Connector",
        this.strings("/edge_connector", "Edge card connectors", [["none", "None"], ["yes", "Yes"], ["bevelled", "Yes, bevelled"]]),
        this.onOff("/edge_plating", "Plated board edge"),
      ),
      group("Via Protection", note('Applies to vias with protection set to "From rules".'), ...vias),
    ];
  }

  /** A choice the person has just ruled out is cleared (VIA_PROTECTION_RULES; a stored one is only greyed). */
  private clearDisallowed() {
    const filled = this.get("/fill_vias") === true;
    const off = (key: string) => {
      if (this.get(`/${key}`) === true) this.set(`/${key}`, false);
    };
    if (!filled) off("cap_vias");
    if (filled) {
      off("plug_vias_front");
      off("plug_vias_back");
    }
    for (const side of ["front", "back"])
      if (!filled && this.get(`/tent_vias_${side}`) !== true && this.get(`/plug_vias_${side}`) !== true) off(`cover_vias_${side}`);
    this.render();
  }

  /** PANEL_SETUP_DRILL_CHART. */
  private drillPage() {
    const grouped = () => (this.get("/group_by") ?? []) as string[];
    const keys = DRILL_KEYS.map(([key, label]) => {
      const s = new Switch(label, grouped().includes(key), (on) => {
        const now = new Set(grouped());
        if (on) now.add(key);
        else now.delete(key);
        this.set("/group_by", DRILL_KEYS.map(([k]) => k).filter((k) => now.has(k)));
      });
      return s.el;
    });
    const box = this.group_("Group holes by", ...keys);
    box.dataset.ptr = "/group_by";
    return [
      box,
      group(
        "Symbols",
        this.strings("/mark_policy", "Default marks", DRILL_MARKS),
        this.mm("/symbol_size", "Symbol size", 0),
        this.mm("/symbol_width", "Symbol line width", 0),
        this.onOff("/freeze_assignments", "Keep existing symbol assignments when holes change"),
      ),
      note("Drill charts and maps on the board use these settings."),
    ];
  }

  /** PANEL_SETUP_MASK_AND_PASTE. */
  private maskPage() {
    return [
      group(
        "Solder Mask",
        this.mm("/solder_mask_expansion", "Solder mask expansion"),
        this.mm("/solder_mask_min_width", "Solder mask minimum web width", 0),
        this.mm("/solder_mask_to_copper_clearance", "Solder mask to copper clearance", 0),
        this.onOff("/allow_soldermask_bridges_in_footprints", "Allow bridged solder mask apertures between pads within footprints"),
      ),
      group(
        "Solder Paste",
        this.mm("/solder_paste_margin", "Solder paste clearance"),
        this.number({ ptr: "/solder_paste_margin_ratio", label: "Solder paste relative clearance", unit: "%", scale: 100, min: -100, max: 100 }),
      ),
      note("Footprint and pad overrides take precedence for mask expansion and paste clearances."),
    ];
  }

  // ---- Microvia stacks, tuning profiles, component classes

  /** The board's copper layers, front to back, as menu options ("F.Cu" shown with the board's name). */
  private copperOptions(): [string, string][] {
    const copper = (this.base["board-layers"]?.copper ?? {}) as Record<string, { name: string }>;
    return copperOrder(Object.keys(copper)).map((k) => [k, copper[k].name]);
  }

  /** "<base> 1", "<base> 2", ...: the first not taken. */
  private static numbered(base: string, taken: (name: string) => boolean) {
    let n = 1;
    while (taken(`${base} ${n}`)) n++;
    return `${base} ${n}`;
  }

  /** A layer choice at @a ptr; @a none names "no layer" (any value that is not one of the board's). */
  private layerChoice(ptr: string, label: string, none?: string) {
    const options = this.copperOptions();
    const now = String(this.get(ptr) ?? "");
    const all: [string, string][] = none ? [["", none], ...options] : options;
    const shown = none && !options.some(([k]) => k === now) ? "" : now;
    const row = this.menuButton(label, all, shown, (id) => this.set(ptr, id));
    row.querySelector("button")!.dataset.ptr = ptr;
    return row;
  }

  private named(ptr: string, label: string, scale: number, unit: string, options: { min?: number; integer?: boolean } = {}) {
    return this.number({ ptr, label, unit, scale, stateInteger: options.integer, min: options.min });
  }

  /** PANEL_SETUP_VIA_STACKS (DIALOG_MICROVIA_STACK's fields inline). */
  private viaStacksPage() {
    const presets = () => (this.get("/via_stack_presets") ?? []) as ViaStackPreset[];
    const write = (next: ViaStackPreset[]) => {
      this.set("/via_stack_presets", next as unknown as Json);
      this.render();
    };
    const rows = presets().map((preset, i) => {
      const at = `/via_stack_presets/${i}`;
      const name = preset.name || `Preset ${i + 1}`;
      const box = this.group_(
        name,
        this.text(`${at}/name`, `${name} name`),
        this.strings_(`${at}/staggered`, `${name} type`, [["false", "Stacked"], ["true", "Staggered"]], (v) => v === "true", () => this.render()),
        this.layerChoice(`${at}/start_layer`, `${name} start layer`),
        this.layerChoice(`${at}/end_layer`, `${name} end layer`),
        this.onOff(`${at}/use_netclass`, `${name}: use netclass values`, () => this.render()),
        this.disabled(this.mm(`${at}/via_size`, `${name} via diameter`, 0), preset.use_netclass),
        this.disabled(this.mm(`${at}/via_drill`, `${name} via hole`, 0), preset.use_netclass),
        this.onOff(`${at}/filled`, `${name}: copper-filled`),
        this.onOff(`${at}/capped`, `${name}: capped`),
        this.disabled(this.mm(`${at}/pitch`, `${name} pitch`, 0), !preset.staggered),
        this.actions(button(`Delete ${name}`, () => write(presets().filter((_, j) => j !== i)))),
      );
      return box;
    });
    const add = button("Add Preset", () => {
      const copper = this.copperOptions().map(([k]) => k);
      const taken = (n: string) => presets().some((p) => p.name.toLowerCase() === n.toLowerCase());
      write([
        ...presets(),
        { name: BoardSetupPanel.numbered("Preset", taken), start_layer: copper[0], end_layer: copper[1], staggered: false, via_size: 0, via_drill: 0, use_netclass: true, filled: true, capped: false, pitch: 0 },
      ]);
    });
    const empty = rows.length ? [] : [note("No microvia stack presets.")];
    return [...rows, ...empty, this.actions(add), note("Place Microvia Stacks places these. Stacks already placed keep their settings.")];
  }

  /** A segmented choice whose value is not a string (a boolean, an enum). */
  private strings_(ptr: string, label: string, options: [string, string][], value: (id: string) => Json, after?: () => void) {
    const seg = new Segmented<string>(label, options, String(this.get(ptr)), (id) => {
      this.set(ptr, value(id));
      after?.();
    });
    seg.el.classList.add("wrap");
    seg.el.dataset.ptr = ptr;
    return labelled(label, seg.el);
  }

  /** PANEL_SETUP_TUNING_PROFILES. */
  private profilesPage() {
    const profiles = () => (this.get("/profiles") ?? {}) as Record<string, TuningProfile>;
    const write = (next: Record<string, TuningProfile>) => {
      this.set("/profiles", next as unknown as Json);
      this.render();
    };
    const names = Object.keys(profiles()).sort((a, b) => profiles()[a].order - profiles()[b].order);
    const rows = names.map((name, i) => this.profile(name, i, profiles, write));
    const add = button("Add Profile", () => {
      const order = Math.max(-1, ...Object.values(profiles()).map((p) => p.order)) + 1;
      const fresh = BoardSetupPanel.numbered("Profile", (n) => n in profiles());
      write({ ...profiles(), [fresh]: newProfile(order) });
    });
    const empty = rows.length ? [] : [note("No tuning profiles.")];
    return [...rows, ...empty, this.actions(add), note("Assign a profile to a net class on the Net Classes page. KiCad's width and delay calculators are not available here yet.")];
  }

  private profile(name: string, index: number, profiles: () => Record<string, TuningProfile>, write: (next: Record<string, TuningProfile>) => void) {
    const at = `/profiles/${escape(name)}`;
    const p = profiles()[name];
    const rename = this.parsed(`${name} name`, name, `profile-${index}-name`, (text) => {
      const t = text.trim();
      if (!t) return { problem: "Tuning profile must have a name" };
      if (t !== name && t in profiles()) return { problem: "Tuning profile name already in use" };
      return { value: t };
    }, () => undefined);
    // (renaming re-keys the profile: on leaving the field, so typing doesn't re-render under the cursor)
    rename.input.addEventListener("change", () => {
      const next = rename.input.value.trim();
      if (!next || next === name || next in profiles()) return;
      const all = { ...profiles() };
      all[next] = all[name];
      delete all[name];
      write(all);
    });
    const list = <T extends Record<string, unknown>>(key: "layer_entries" | "via_overrides", title: string, add: string, blank: () => T, fields: (row: string, label: string) => HTMLElement[]) => {
      const rows = (this.get(`${at}/${key}`) ?? []) as T[];
      const parts = rows.map((_, j) => {
        const label = `${name} ${title.toLowerCase()} ${j + 1}`;
        return this.group_(label, ...fields(`${at}/${key}/${j}`, label), this.actions(button(`Delete ${label}`, () => {
          this.set(`${at}/${key}`, rows.filter((_, k) => k !== j) as unknown as Json);
          this.render();
        })));
      });
      return [...parts, this.actions(button(`${add} to ${name}`, () => {
        this.set(`${at}/${key}`, [...rows, blank()] as unknown as Json);
        this.render();
      }))];
    };
    const copper = this.copperOptions().map(([k]) => k);
    const nm = (ptr: string, label: string) => this.named(ptr, label, 1e-6, "mm", { min: 0, integer: true });
    return this.group_(
      name,
      rename.row,
      this.strings_(`${at}/type`, `${name} type`, [["0", "Single"], ["1", "Differential"]], Number, () => this.render()),
      this.named(`${at}/target_impedance`, `${name} target impedance`, 1, "ohms", { min: 0 }),
      this.named(`${at}/frequency`, `${name} frequency`, 1e-9, "GHz", { min: 0 }),
      this.onOff(`${at}/model_solder_mask`, `${name}: model solder mask`),
      this.onOff(`${at}/enable_time_domain_tuning`, `${name}: enable time domain tuning`),
      this.named(`${at}/via_prop_delay`, `${name} via global unit delay`, 1e-5, "ps/cm", { min: 0, integer: true }),
      this.named(`${at}/net_chain_bridge_prop_delay`, `${name} net chain bridge global unit delay`, 1e-5, "ps/cm", { min: 0, integer: true }),
      ...list(
        "layer_entries",
        "Track Propagation",
        "Add Track Propagation",
        () => ({ signal_layer: copper.find((l) => !p.layer_entries.some((e) => e.signal_layer === l)) ?? copper[0], top_reference_layer: "", bottom_reference_layer: "", width: 0, diff_pair_gap: 0, delay: 0 }),
        (row, label) => [
          this.layerChoice(`${row}/signal_layer`, `${label} signal layer`),
          this.layerChoice(`${row}/top_reference_layer`, `${label} top reference`, "<None>"),
          this.layerChoice(`${row}/bottom_reference_layer`, `${label} bottom reference`, "<None>"),
          nm(`${row}/width`, `${label} track width`),
          ...(p.type === 1 ? [nm(`${row}/diff_pair_gap`, `${label} diff pair gap`)] : []),
          this.named(`${row}/delay`, `${label} unit delay`, 1e-5, "ps/cm", { min: 0, integer: true }),
        ],
      ),
      ...list(
        "via_overrides",
        "Via Delay Override",
        "Add Via Delay Override",
        () => ({ signal_layer_from: copper[0], signal_layer_to: copper[copper.length - 1], via_layer_from: copper[0], via_layer_to: copper[copper.length - 1], delay: 0 }),
        (row, label) => [
          this.layerChoice(`${row}/signal_layer_from`, `${label} signal layer from`),
          this.layerChoice(`${row}/signal_layer_to`, `${label} signal layer to`),
          this.layerChoice(`${row}/via_layer_from`, `${label} via layer from`),
          this.layerChoice(`${row}/via_layer_to`, `${label} via layer to`),
          this.named(`${row}/delay`, `${label} delay`, 1e-6, "ps", { min: 0, integer: true }),
        ],
      ),
      this.actions(button(`Delete ${name}`, () => {
        const all = { ...profiles() };
        delete all[name];
        write(all);
      })),
    );
  }

  /** PANEL_ASSIGN_COMPONENT_CLASSES. */
  private classesPage() {
    const assignments = () => (this.get("/assignments") ?? []) as ClassAssignment[];
    const write = (next: ClassAssignment[]) => {
      this.set("/assignments", next as unknown as Json);
      this.render();
    };
    const rows = assignments().map((a, i) => {
      const at = `/assignments/${i}`;
      const title = `Assignment ${i + 1}`;
      const conditions = Object.keys(a.conditions ?? {});
      const parts = conditions.map((key) => {
        const type = key.split("-")[0];
        const label = `${title} ${CONDITION_TYPES.find(([t]) => t === type)?.[1].toLowerCase() ?? type}`;
        const ptr = `${at}/conditions/${key}`;
        const remove = button(`Delete ${label} condition${key.includes("-") ? ` ${Number(key.split("-")[1]) + 1}` : ""}`, () => {
          const next = { ...((this.get(`${at}/conditions`) ?? {}) as Record<string, Json>) };
          delete next[key];
          this.set(`${at}/conditions`, next);
          this.render();
        });
        const fields =
          type === "SIDE"
            ? [this.choiceMenu(`${ptr}/primary`, label, ["Any", "Front", "Back"])]
            : type === "ROTATION"
              ? [this.choiceMenu(`${ptr}/primary`, label, ["Any", "0", "90", "180", "-90"], (v) => (v === "Any" ? v : `${v}°`))]
              : type === "FOOTPRINT_FIELD"
                ? [this.text(`${ptr}/primary`, `${title} footprint field`), this.text(`${ptr}/secondary`, `${title} field value`)]
                : [this.text(`${ptr}/primary`, type === "REFERENCE" ? `${label} (comma-separated)` : label)];
        return [...fields, this.actions(remove)];
      });
      const add = this.addButton(`Add Condition to ${title}`, CONDITION_TYPES.map(([t, , label]) => [t, label] as [string, string]), (type) => {
        const now = (this.get(`${at}/conditions`) ?? {}) as Record<string, Json>;
        const blank = type === "SIDE" || type === "ROTATION" ? { primary: "Any" } : type === "FOOTPRINT_FIELD" ? { primary: "", secondary: "" } : { primary: "" };
        this.set(`${at}/conditions`, { ...now, [conditionKey(now, type)]: blank });
        this.render();
      });
      return this.group_(
        title,
        this.text(`${at}/component_class`, `${title} component class`),
        this.strings(`${at}/conditions_operator`, `${title} match`, [["ALL", "Match all"], ["ANY", "Match any"]]),
        ...parts.flat(),
        this.actions(add),
        this.actions(button(`Delete ${title}`, () => write(assignments().filter((_, j) => j !== i)))),
      );
    });
    const add = button("Add Custom Assignment", () => write([...assignments(), { component_class: "", conditions_operator: "ALL", conditions: {} }]));
    return [
      this.onOff("/sheet_component_classes/enabled", "Assign component class per sheet"),
      group("Custom Assignments", ...rows, ...(rows.length ? [] : [note("No custom assignments.")]), this.actions(add)),
    ];
  }

  private choiceMenu(ptr: string, label: string, values: string[], shown: (v: string) => string = (v) => v) {
    const row = this.menuButton(label, values.map((v) => [v, shown(v)] as [string, string]), String(this.get(ptr) ?? values[0]), (v) => this.set(ptr, v));
    row.querySelector("button")!.dataset.ptr = ptr;
    return row;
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

  /** PANEL_SETUP_FORMATTING: the dashed line ratios (the board file's) and the footprint defaults. */
  private formattingPage() {
    const t = (key: string, label: string) => this.toggle_(`/defaults/${key}`, label);
    const ratio = (key: string, label: string) => this.number({ ptr: `/plot/${key}`, label, unit: "× line width", min: 0 });
    return [
      group("Dashed Lines", ratio("dashed_line_dash_ratio", "Dash length"), ratio("dashed_line_gap_ratio", "Gap length")),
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
      this.hatchOffsets(),
      note("New zones start with these settings."),
    ];
  }

  /** PANEL_SETUP_ZONE_HATCH_OFFSETS: where each copper layer's hatched zone fills start (blank: no offset). */
  private hatchOffsets() {
    const copper = copperOrder(Object.keys((this.base["board-layers"]?.copper ?? {}) as State));
    const offsets = () => (this.get("/zone_layer_offsets") ?? {}) as Record<string, { x: number; y: number }>;
    const rows = copper.flatMap((layer) =>
      (["x", "y"] as const).map((axis) => {
        const value = offsets()[layer]?.[axis];
        const label = `${layer} ${axis.toUpperCase()} offset`;
        const t = this.parsed(`${label} (mm)`, value === undefined ? "" : String(value), `hatch-${layer}-${axis}`, (text) => {
          const s = text.trim().replace(",", ".");
          if (s === "") return { value: undefined };
          const n = Number(s);
          return Number.isFinite(n) ? { value: n } : { problem: `${label} must be a number.` };
        }, (v) => {
          const next = { ...offsets() };
          const other = next[layer] ?? { x: 0, y: 0 };
          const now = { ...other, [axis]: v === undefined ? 0 : (v as number) };
          if (v === undefined && !now.x && !now.y) delete next[layer];
          else next[layer] = now;
          this.set("/zone_layer_offsets", next);
        });
        t.input.inputMode = "decimal";
        return t.row;
      }),
    );
    const box = group("Hatched Fill Offsets", note("Leave blank for no offset."), ...rows);
    box.dataset.ptr = "/zone_layer_offsets";
    return box;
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
