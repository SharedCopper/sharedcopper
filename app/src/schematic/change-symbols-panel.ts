// SPDX-License-Identifier: AGPL-3.0-or-later
//
// eeschema's Update Symbols from Library and Change Symbols dialog (DIALOG_CHANGE_SYMBOLS) as a dock
// panel: which symbols (all, the selection, by reference, value or library identifier, KiCad's
// wildcards), the symbol to change to, which fields to update and the dialog's options, with its
// labels and its defaults for each mode. The change itself is KiCad's code in the core
// (core-harness/src/sch_symbol_edits.h): library symbols come from the project's own libraries, the
// user's, then the official ones, which the page fetches first; it is one edit of the schematic's collaboration
// session (one undo step), and KiCad's report lines are listed under it. A third action edits the library links of all
// symbols at once (symbol-links.ts).

import type { CoreClient } from "../client";
import { Segmented, Switch } from "../collab/controls";
import type { CollabSession } from "../collab/session";
import type { ChangeSymbolsInfo, ChangeSymbolsOptions, ChangeSymbolsRequest, ReportLine, SchSymbolPick } from "../protocol";
import type { SymbolLibrary } from "./symbol-chooser";
import { SymbolLinks } from "./symbol-links";
import { ReportView, group, panelFrame } from "./update-panel";
import { reveal } from "../phone-panes";

export interface ChangeSymbolsDeps {
  core: CoreClient;
  schematic: CollabSession;
  /** The chooser's symbol libraries. */
  library: SymbolLibrary;
  /** eeschema's symbol chooser (for the new symbol). */
  chooseSymbol(): Promise<SchSymbolPick | null>;
  /** The symbol selected now, if one is (the dialog's symbol). */
  selectedSymbol(): string | null;
  onMessage(text: string): void;
}

type Mode = ChangeSymbolsRequest["mode"] | "links";
type Match = ChangeSymbolsRequest["match"];

// The dialog's option checkboxes, in its order, with its labels for each mode
const OPTIONS: [keyof ChangeSymbolsOptions, string, string][] = [
  ["removeExtraFields", "Remove fields if not in library symbol", "Remove fields if not in new symbol"],
  ["resetEmptyFields", "Reset fields if empty in library symbol", "Reset fields if empty in new symbol"],
  ["resetFieldText", "Update/reset field text", "Update field text"],
  ["resetFieldVisibilities", "Update/reset field visibilities", "Update field visibilities"],
  ["resetFieldEffects", "Update/reset field text sizes and styles", "Update field sizes and styles"],
  ["resetFieldPositions", "Update/reset field positions", "Update field positions"],
  ["resetAttributes", "Update/reset symbol attributes", "Update symbol attributes"],
  ["resetPinTextVisibility", "Update/reset pin name/number visibilities", "Update pin name/number visibilities"],
  ["resetAlternatePin", "Reset alternate pin functions", "Reset alternate pin functions"],
  ["resetPinMapOverrides", "Update/reset pin map overrides", "Update/reset pin map overrides"],
  ["resetCustomPower", "Reset custom power symbols", "Reset custom power symbols"],
];

// The dialog's match choices, labelled for each mode
const MATCHES: [Match, string, string][] = [
  ["all", "Update all symbols in schematic", "Change all symbols in schematic"],
  ["selected", "Update selected symbol(s)", "Change selected symbol(s)"],
  ["reference", "Update symbols matching reference designator:", "Change symbols matching reference designator:"],
  ["value", "Update symbols matching value:", "Change symbols matching value:"],
  ["libId", "Update symbols matching library identifier:", "Change symbols matching library identifier:"],
];

let ids = 0;

function entry(label: string, placeholder: string) {
  const row = document.createElement("div");
  row.className = "entry";
  const id = `chsym-${++ids}`;
  const l = Object.assign(document.createElement("label"), { htmlFor: id, textContent: label });
  const input = Object.assign(document.createElement("input"), { id, type: "text", autocomplete: "off", spellcheck: false, placeholder });
  input.addEventListener("keydown", (e) => e.stopPropagation());
  const box = document.createElement("div");
  box.className = "entry-box";
  box.append(input);
  row.append(l, box);
  return { row, input };
}

export class ChangeSymbolsPanel {
  readonly title: HTMLHeadingElement;
  private mode: Mode = "update";
  private info: ChangeSymbolsInfo | null = null;
  private readonly modeSwitch: Segmented<Mode>;
  private readonly match: Segmented<Match>;
  readonly reference: HTMLInputElement;
  readonly value: HTMLInputElement;
  readonly matchId: HTMLInputElement;
  readonly newId: HTMLInputElement;
  private readonly refEntry: HTMLElement;
  private readonly valEntry: HTMLElement;
  private readonly libEntry: HTMLElement;
  private readonly newRow: HTMLElement;
  /** What only Update and Change Symbols have. */
  private readonly groups: HTMLElement[];
  readonly links: SymbolLinks;
  private readonly fieldsGroup: HTMLElement;
  private readonly fields: HTMLDivElement;
  private readonly fieldSwitches = new Map<string, Switch>();
  private readonly options = new Map<keyof ChangeSymbolsOptions, Switch>();
  private readonly matches: HTMLDivElement;
  private readonly status: HTMLDivElement;
  private readonly report = new ReportView("Change Symbols report");
  readonly applyButton: HTMLButtonElement;
  /** The symbol the panel was opened on (KiCad's dialog's symbol). */
  private symbol: string | null = null;
  /** The last run's report (tests read it); emptied as a run starts, so a wait for a report sees this run's. */
  lastReport: ReportLine[] = [];

  constructor(
    private readonly deps: ChangeSymbolsDeps,
    private readonly host: HTMLElement,
  ) {
    const head = panelFrame(host, "sch-change-symbols", "Update Symbols from Library", () => this.hide(), "change-symbols");
    this.title = head.querySelector("h3")!;

    this.modeSwitch = new Segmented<Mode>("Action", [
      ["update", "Update from Library"],
      ["change", "Change Symbols"],
      ["links", "Edit Library Links"],
    ], "update", (m) => void this.setMode(m));
    this.modeSwitch.el.classList.add("wrap");

    this.match = new Segmented<Match>("Symbols", MATCHES.map(([m, label]) => [m, label]), "all", () => void this.refreshInfo(false));
    this.match.el.classList.add("wrap", "stack");

    const ref = entry("Reference designator", "e.g. R1, U*");
    const val = entry("Value", "e.g. 10k");
    const lib = entry("Library identifier", "library:symbol");
    const nid = entry("New library identifier:", "library:symbol");
    this.reference = ref.input;
    this.value = val.input;
    this.matchId = lib.input;
    this.newId = nid.input;
    this.refEntry = ref.row;
    this.valEntry = val.row;
    this.libEntry = lib.row;
    for (const i of [this.reference, this.value, this.matchId, this.newId]) i.addEventListener("change", () => void this.refreshInfo(false));
    const choose = Object.assign(document.createElement("button"), { type: "button", textContent: "Choose…" });
    choose.addEventListener("click", () => void this.chooseNew());
    this.newRow = nid.row;
    this.newRow.append(choose);

    this.matches = document.createElement("div");
    this.matches.className = "dlg-note";
    this.matches.setAttribute("aria-live", "polite");

    this.fields = document.createElement("div");
    this.fields.className = "chsym-fields";
    const fieldActions = document.createElement("div");
    fieldActions.className = "props-actions";
    for (const [label, on] of [["Select All", true], ["Select None", false]] as const) {
      const b = Object.assign(document.createElement("button"), { type: "button", textContent: label });
      b.addEventListener("click", () => {
        for (const s of this.fieldSwitches.values()) s.set(on);
      });
      fieldActions.append(b);
    }

    const opts = document.createElement("div");
    for (const [key] of OPTIONS) {
      const sw = new Switch("", false);
      sw.el.dataset.option = key;
      this.options.set(key, sw);
      opts.append(sw.el);
    }
    const optActions = document.createElement("div");
    optActions.className = "props-actions";
    for (const [label, on] of [["Check All Update Options", true], ["Uncheck All Update Options", false]] as const) {
      const b = Object.assign(document.createElement("button"), { type: "button", textContent: label });
      b.addEventListener("click", () => {
        for (const s of this.options.values()) s.set(on);
      });
      optActions.append(b);
    }

    const actions = document.createElement("div");
    actions.className = "dlg-actions";
    this.applyButton = Object.assign(document.createElement("button"), { type: "button", className: "primary-btn", textContent: "Update" });
    this.applyButton.addEventListener("click", () => void this.apply());
    actions.append(this.applyButton);

    this.status = document.createElement("div");
    this.status.className = "dlg-note";
    this.status.setAttribute("role", "status");

    this.fieldsGroup = group("Update/Reset Fields", this.fields, fieldActions);
    this.groups = [group("Symbols", this.match.el, ref.row, val.row, lib.row, this.matches), group("New Symbol", this.newRow), this.fieldsGroup, group("Update Options", opts, optActions)];
    this.links = new SymbolLinks(
      {
        core: deps.core,
        schematic: deps.schematic,
        library: deps.library,
        chooseSymbol: deps.chooseSymbol,
        say: (text) => (this.status.textContent = text),
        report: (lines) => this.showReport(lines),
      },
      () => {
        if (this.mode === "links") this.applyButton.disabled = !this.links.changes().length;
      },
    );
    host.append(
      head,
      group("Action", this.modeSwitch.el),
      ...this.groups,
      this.links.el,
      actions,
      this.status,
      this.report.el,
    );
    host.hidden = true;
  }

  get shown() {
    return !this.host.hidden;
  }

  hide() {
    this.host.hidden = true;
  }

  toggle() {
    return this.shown ? this.hide() : this.show("update");
  }

  /**
   * Open it as eeschema opens the dialog: on the selected symbol if there is one (its reference,
   * value and library identifier filled in, the selection matched), else on every symbol (Update)
   * or by reference (Change).
   */
  async show(mode: Mode) {
    this.symbol = this.deps.selectedSymbol();
    this.reference.value = this.value.value = this.matchId.value = "";
    this.match.disable("all", false);
    this.match.disable("selected", false);
    this.match.set(this.symbol ? "selected" : mode === "update" ? "all" : "reference");
    this.host.hidden = false;
    this.report.set("", []);
    this.status.textContent = "";
    await this.setMode(mode);
    reveal(this.host);
    this.applyButton.focus();
  }

  private async setMode(mode: Mode) {
    this.mode = mode;
    this.modeSwitch.set(mode);
    this.status.textContent = "";
    const links = mode === "links";
    for (const g of this.groups) g.hidden = links;
    this.links.el.hidden = !links;
    this.applyButton.disabled = links;
    if (links) {
      this.title.textContent = "Edit Symbol Library Links";
      this.applyButton.textContent = "Apply";
      this.report.set("", []);
      return this.links.refresh();
    }
    const change = mode === "change";
    this.title.textContent = change ? "Change Symbols" : "Update Symbols from Library";
    this.applyButton.textContent = change ? "Change" : "Update";
    // The dialog has no "all" in Change mode, and "selected" only when opened on a symbol
    if (change && this.match.get() === "all") this.match.set(this.symbol ? "selected" : "reference");
    if (!this.symbol && this.match.get() === "selected") this.match.set(change ? "reference" : "all");
    this.match.disable("all", change);
    this.match.disable("selected", !this.symbol);
    for (const [m, updateLabel, changeLabel] of MATCHES) this.match.label(m, change ? changeLabel : updateLabel);
    this.fieldsGroup.querySelector(".props-group")!.textContent = change ? "Update Fields" : "Update/Reset Fields";
    this.newRow.hidden = !change;
    for (const [key, updateLabel, changeLabel] of OPTIONS) {
      const label = this.options.get(key)!.el.querySelector("span:last-child")!;
      label.textContent = change ? changeLabel : updateLabel;
    }
    await this.refreshInfo(true);
  }

  private request(): ChangeSymbolsRequest {
    const r: ChangeSymbolsRequest = { mode: this.mode === "change" ? "change" : "update", match: this.match.get() };
    if (this.symbol) r.kiid = this.symbol;
    if (r.match === "reference") r.reference = this.reference.value;
    if (r.match === "value") r.value = this.value.value;
    if (r.match === "libId") r.matchId = this.matchId.value;
    if (this.mode === "change") r.newId = this.newId.value;
    return r;
  }

  /** The dialog's state for the choices: its defaults (on opening or a mode change), the matches and
   *  the field list; the official libraries the symbols need are fetched first. */
  private async refreshInfo(resetOptions: boolean) {
    const m = this.match.get();
    this.refEntry.hidden = m !== "reference";
    this.valEntry.hidden = m !== "value";
    this.libEntry.hidden = m !== "libId";
    await this.deps.library.libraries.ready();
    let info = await this.deps.core.request("sharedcopper.schchange.v1.Info", this.request());
    if (!info.ok) {
      this.status.textContent = info.error ?? "";
      return;
    }
    const missing = info.libraries.filter((l) => l.official && !l.available);
    if (missing.length) {
      // (a library the release does not have stays missing: KiCad reports its symbols as not found)
      await Promise.all(missing.map((l) => this.deps.library.fetch(l.official!).catch(() => undefined)));
      info = await this.deps.core.request("sharedcopper.schchange.v1.Info", this.request());
    }
    const first = !this.info || resetOptions;
    this.info = info;
    if (info.symbol && this.symbol && first) {
      this.reference.value ||= info.symbol.reference;
      this.value.value ||= info.symbol.value;
      this.matchId.value ||= info.symbol.libId;
    }
    if (first) for (const [key, sw] of this.options) sw.set(info.options[key]);
    // The field list: mandatory fields first, then the matches' and their library symbols' fields;
    // a field keeps its check across refreshes (updateFieldsList())
    const was = new Map([...this.fieldSwitches].map(([n, s]) => [n, s.get()]));
    this.fieldSwitches.clear();
    this.fields.replaceChildren(
      ...info.fields.map((f) => {
        const sw = new Switch(f.name, first ? f.checked : (was.get(f.name) ?? f.checked));
        sw.el.dataset.field = f.name;
        this.fieldSwitches.set(f.name, sw);
        return sw.el;
      }),
    );
    const n = info.matches.length;
    const refs = info.matches.flatMap((x) => x.references);
    this.matches.textContent = n
      ? `${n} symbol${n === 1 ? "" : "s"}: ${refs.slice(0, 12).join(", ")}${refs.length > 12 ? ", …" : ""}`
      : "No symbols match.";
  }

  private showReport(lines: ReportLine[]) {
    this.lastReport = lines;
    this.report.set(lines.length ? "Messages" : "", lines);
  }

  private async chooseNew() {
    const pick = await this.deps.chooseSymbol();
    if (!pick) return;
    this.newId.value = `${pick.lib}:${pick.name}`;
    await this.refreshInfo(false);
  }

  /** The dialog's Update / Change button: one edit; KiCad's report under it. */
  async apply() {
    this.lastReport = [];
    if (this.mode === "links") return this.links.apply();
    if (this.mode === "change" && !this.newId.value.includes(":")) {
      this.status.textContent = "Enter a library identifier (library:symbol) or choose a symbol.";
      this.newId.focus();
      return null;
    }
    await this.refreshInfo(false);
    const request: ChangeSymbolsRequest = {
      ...this.request(),
      fields: [...this.fieldSwitches].filter(([, s]) => s.get()).map(([n]) => n),
      options: Object.fromEntries([...this.options].map(([k, s]) => [k, s.get()])),
    };
    this.status.textContent = this.mode === "change" ? "Changing symbols…" : "Updating symbols…";
    let report: ReportLine[] = [];
    let processed = 0;
    const r = await this.deps.schematic.edit(async () => {
      const res = await this.deps.core.request("sharedcopper.schchange.v1.Apply", request);
      report = res.messages ?? [];
      processed = res.processed ?? 0;
      return res;
    });
    this.showReport(report);
    const verb = this.mode === "change" ? "changed" : "updated";
    this.status.textContent = !r.ok
      ? `Could not ${this.mode === "change" ? "change" : "update"} symbols: ${r.error ?? "refused"}`
      : `${processed} symbol${processed === 1 ? "" : "s"} ${verb}.`;
    if (!r.ok && r.error) this.deps.onMessage(r.error);
    await this.refreshInfo(false);
    return r;
  }
}
