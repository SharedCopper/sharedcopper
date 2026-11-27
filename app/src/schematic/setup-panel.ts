// SPDX-License-Identifier: AGPL-3.0-or-later
//
// eeschema's Schematic Setup as a dock panel (DIALOG_SCHEMATIC_SETUP's General and Electrical Rules pages):
// Formatting, Annotation, Field Name Templates, Violation Severity, Compare Symbol with Library and Pin
// Conflicts Map, with KiCad's labels. Every page is the project's (a piece of the .kicad_pro,
// core-harness/src/sch_setup.h): its changes stay in the panel until Apply, which is one edit of the
// schematic's collaboration session carrying only the values this person changed, so two people changing
// different settings of one page both keep theirs. Someone else's change while a page has unapplied
// changes is taken in under them. (BOM Presets are the Symbol Fields Table's.)

import type { CoreClient } from "../client";
import { Entry, Segmented, Switch } from "../collab/controls";
import { PopupMenu } from "../collab/menu";
import type { CollabSession } from "../collab/session";
import type { EditResult, SchSetup, SchSetupPage } from "../protocol";
import { group, panelFrame } from "./update-panel";

export interface SetupDeps {
  core: CoreClient;
  schematic: CollabSession;
  onMessage(text: string): void;
}

type Json = unknown;
type State = Record<string, Json>;

const PAGES: [SchSetupPage, string][] = [
  ["sch-formatting", "Formatting"],
  ["annotation", "Annotation"],
  ["field-templates", "Field Name Templates"],
  ["erc-severities", "Violation Severity"],
  ["symbol-parity", "Compare Symbol with Library"],
  ["erc-pin-map", "Pin Conflicts Map"],
];

// ---- JSON pointers (RFC 6901), as the core takes them

const unescape = (t: string) => t.replace(/~1/g, "/").replace(/~0/g, "~");
const escape = (t: string) => t.replace(/~/g, "~0").replace(/\//g, "~1");
const tokens = (ptr: string) => (ptr ? ptr.split("/").slice(1).map(unescape) : []);

function getAt(root: Json, ptr: string): Json {
  let v: Json = root;
  for (const t of tokens(ptr)) {
    if (v === null || typeof v !== "object") return undefined;
    v = (v as Record<string, Json>)[t];
  }
  return v;
}

function setAt(root: Json, ptr: string, value: Json) {
  const ts = tokens(ptr);
  let v = root as Record<string, Json>;
  for (const t of ts.slice(0, -1)) {
    if (v[t] === null || typeof v[t] !== "object") v[t] = {};
    v = v[t] as Record<string, Json>;
  }
  v[ts[ts.length - 1]] = value;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const isObject = (v: Json): v is Record<string, Json> => v !== null && typeof v === "object" && !Array.isArray(v);

/** The pointers whose values differ (objects descended into; arrays and values whole), as the core's diff. */
function diff(a: Json, b: Json, at = "", out: string[] = []) {
  if (isObject(a) && isObject(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[k], b[k], `${at}/${escape(k)}`, out);
  } else if (JSON.stringify(a) !== JSON.stringify(b)) out.push(at);
  return out;
}

// ---- Small controls

let ids = 0;

function button(label: string, run: () => void, className = "") {
  const b = Object.assign(document.createElement("button"), { type: "button", textContent: label, className });
  b.addEventListener("click", run);
  return b;
}

function textEntry(label: string, value: string, onInput: (v: string) => void) {
  const row = document.createElement("div");
  row.className = "entry";
  const id = `setup-${++ids}`;
  const l = Object.assign(document.createElement("label"), { htmlFor: id, textContent: label });
  const input = Object.assign(document.createElement("input"), { id, type: "text", autocomplete: "off", spellcheck: false, value });
  input.addEventListener("keydown", (e) => e.stopPropagation());
  input.addEventListener("input", () => onInput(input.value));
  const box = document.createElement("div");
  box.className = "entry-box";
  box.append(input);
  row.append(l, box);
  return { row, input };
}

function note(text: string) {
  return Object.assign(document.createElement("div"), { className: "dlg-note", textContent: text });
}

/** A labelled control row (label above or beside the control, as the panel's width allows). */
function labelled(label: string, control: HTMLElement) {
  const row = document.createElement("div");
  row.className = "setup-row";
  const id = `setup-l-${++ids}`;
  row.append(Object.assign(document.createElement("span"), { id, className: "setup-label", textContent: label }), control);
  control.setAttribute("aria-labelledby", id);
  return row;
}

interface NumberSpec {
  ptr: string;
  label: string;
  unit: string;
  /** The value shown is the state's times this (a ratio as %). */
  scale?: number;
  integer?: boolean;
  min?: number;
  max?: number;
}

export class SchematicSetupPanel {
  /** Every page as the document has it, and this browser's unapplied changes (tests read them). */
  setup: SchSetup | null = null;
  base = {} as Record<SchSetupPage, State>;
  draft = {} as Record<SchSetupPage, State>;
  page: SchSetupPage = "sch-formatting";
  private readonly pager: Segmented<SchSetupPage>;
  private readonly body: HTMLDivElement;
  private readonly status: HTMLDivElement;
  private readonly confirm: HTMLDivElement;
  private readonly apply: HTMLButtonElement;
  private readonly revert: HTMLButtonElement;
  private readonly menu: PopupMenu;
  /** The number entries shown, checked before Apply. */
  private numbers: { spec: NumberSpec; entry: Entry }[] = [];

  constructor(
    private readonly deps: SetupDeps,
    private readonly host: HTMLElement,
    menuHost: HTMLElement,
  ) {
    this.menu = new PopupMenu(menuHost);
    const head = panelFrame(host, "sch-setup", "Schematic Setup", () => this.hide());
    this.pager = new Segmented<SchSetupPage>("Setup page", PAGES, this.page, (p) => {
      this.page = p;
      this.status.textContent = "";
      this.confirm.hidden = true;
      this.render();
    });
    this.pager.el.classList.add("wrap");
    this.body = document.createElement("div");
    this.body.className = "setup-body";
    this.confirm = document.createElement("div");
    this.confirm.className = "dlg-note setup-confirm";
    this.confirm.hidden = true;
    this.status = document.createElement("div");
    this.status.className = "dlg-note";
    this.status.setAttribute("role", "status");
    const actions = document.createElement("div");
    actions.className = "dlg-actions";
    this.revert = button("Revert", () => this.revertPage());
    this.apply = button("Apply", () => void this.applyPage(), "primary-btn");
    actions.append(button("Reset to Defaults", () => this.resetPage()), this.revert, this.apply);
    host.append(head, this.pager.el, this.body, this.confirm, actions, this.status);
    host.hidden = true;
  }

  get shown() {
    return !this.host.hidden;
  }

  hide() {
    this.host.hidden = true;
  }

  async show(page?: SchSetupPage) {
    this.host.hidden = false;
    if (page) {
      this.page = page;
      this.pager.set(page);
    }
    await this.refresh();
    this.host.scrollIntoView({ block: "nearest" });
  }

  toggle() {
    return this.shown ? this.hide() : this.show();
  }

  /** Whether a page has changes not yet applied. */
  dirty(page: SchSetupPage = this.page) {
    return diff(this.base[page], this.draft[page]).length > 0;
  }

  /** Read every page again (someone's edit may have changed one); unapplied changes stay on top. */
  async refresh() {
    if (!this.shown && this.setup) return;
    const setup = await this.deps.core.request("kicadweb.schsetup.v1.Get", {});
    if (!setup.ok) {
      this.status.textContent = setup.error ?? "Could not read the schematic setup.";
      return;
    }
    let taken = false;
    for (const [p] of PAGES) {
      const now = setup.pages[p] as State;
      const mine = this.base[p] ? diff(this.base[p], this.draft[p]) : [];
      // (a value that now is what this browser has unapplied is its own Apply arriving, not someone else's)
      if (mine.length && diff(this.base[p], now).some((ptr) => JSON.stringify(getAt(now, ptr)) !== JSON.stringify(getAt(this.draft[p], ptr)))) taken = true;
      const draft = clone(now);
      for (const ptr of mine) setAt(draft, ptr, clone(getAt(this.draft[p], ptr)));
      this.base[p] = clone(now);
      this.draft[p] = draft;
    }
    this.setup = setup;
    if (taken) this.status.textContent = "Someone else changed these settings. Your unapplied changes are kept.";
    this.render();
  }

  /** Set a value of the page shown (as its control does); tests drive the panel through the controls. */
  set(ptr: string, value: Json) {
    setAt(this.draft[this.page], ptr, value);
    this.sync();
  }

  get(ptr: string, page: SchSetupPage = this.page) {
    return getAt(this.draft[page], ptr);
  }

  private sync() {
    // (an entry that does not read as a number keeps Apply on, so Apply can say what is wrong with it)
    const changed = this.dirty() || this.numbers.some(({ spec, entry }) => this.readNumber(spec, entry, false) !== null);
    this.apply.disabled = !changed;
    this.revert.disabled = !changed;
  }

  private revertPage() {
    this.draft[this.page] = clone(this.base[this.page]);
    this.status.textContent = "";
    this.render();
  }

  private resetPage() {
    if (!this.setup) return;
    // PAGED_DIALOG's Reset to Defaults: the page's controls take KiCad's defaults; Apply sets them
    this.draft[this.page] = clone(this.setup.defaults[this.page] as State);
    this.status.textContent = "Defaults shown. Apply to use them.";
    this.render();
  }

  async applyPage(keepWhiteSpace?: boolean) {
    const page = this.page;
    for (const { spec, entry } of this.numbers) {
      const problem = this.readNumber(spec, entry);
      if (problem) {
        this.status.textContent = problem;
        entry.input.focus();
        return { ok: false, ops: [], error: problem } as EditResult;
      }
    }
    if (page === "field-templates") {
      const fields = (this.get("/schematic/drawing/field_names") as { name: string }[]).filter((f) => f.name !== "");
      const padded = fields.find((f) => f.name.trim() !== f.name);
      if (padded && keepWhiteSpace === undefined) {
        this.askWhiteSpace(padded.name);
        return { ok: false, ops: [], error: "white space" } as EditResult;
      }
      this.set("/schematic/drawing/field_names", keepWhiteSpace === false ? fields.map((f) => ({ ...f, name: f.name.trim() })) : fields);
    }
    const changes: Record<string, Json> = {};
    for (const ptr of diff(this.base[page], this.draft[page])) changes[ptr] = getAt(this.draft[page], ptr);
    if (!Object.keys(changes).length) return { ok: true, ops: [] } as EditResult;
    let res: EditResult & { invalid?: string } = { ok: false, ops: [] };
    const r = await this.deps.schematic.edit(async () => {
      res = await this.deps.core.request("kicadweb.schsetup.v1.Set", { kiid: page, changes });
      return res;
    });
    if (!r.ok) {
      const label = res.invalid ? this.body.querySelector<HTMLElement>(`[data-ptr="${res.invalid}"]`)?.dataset.label : undefined;
      this.status.textContent = res.error?.endsWith(": out of range") && label ? `${label} is out of range.` : (r.error ?? "The settings could not be changed.");
      return r;
    }
    this.status.textContent = "";
    this.deps.onMessage(`${PAGES.find(([p]) => p === page)![1]} settings applied.`);
    this.base[page] = clone(this.draft[page]);
    await this.refresh();
    return r;
  }

  /** PANEL_TEMPLATE_FIELDNAMES' question about a name with white space around it (inline). */
  private askWhiteSpace(name: string) {
    this.confirm.replaceChildren(
      Object.assign(document.createElement("strong"), { textContent: `The field name '${name}' contains trailing and/or leading white space.` }),
      Object.assign(document.createElement("span"), {
        textContent:
          "This may result in what appears to be duplicate field names but are actually unique names differing only by white space characters. Removing the white space characters will have no effect on existing symbol field names.",
      }),
    );
    const actions = document.createElement("div");
    actions.className = "dlg-actions";
    actions.append(
      button("Keep White Space", () => {
        this.confirm.hidden = true;
        void this.applyPage(true);
      }),
      button("Remove White Space", () => {
        this.confirm.hidden = true;
        void this.applyPage(false);
      }, "primary-btn"),
    );
    this.confirm.append(actions);
    this.confirm.hidden = false;
    (actions.lastElementChild as HTMLElement).focus();
  }

  /** A number entry's value into the draft, or what is wrong with it (UNIT_BINDER's messages). */
  private readNumber(spec: NumberSpec, entry: Entry, write = true): string | null {
    const v = entry.value();
    const unit = spec.unit === "%" ? "%" : spec.unit ? ` ${spec.unit}` : "";
    if (v === null || (spec.integer && !Number.isInteger(v))) return `${spec.label} must be a${spec.integer ? " whole" : ""} number.`;
    if (spec.min !== undefined && v < spec.min) return `${spec.label} must be at least ${spec.min}${unit}.`;
    if (spec.max !== undefined && v > spec.max) return `${spec.label} must be less than ${spec.max}${unit}.`;
    const value = spec.scale ? +(v / spec.scale).toFixed(10) : v;
    if (write && getAt(this.draft[this.page], spec.ptr) !== value) setAt(this.draft[this.page], spec.ptr, value);
    return null;
  }

  // ---- The pages

  private render() {
    this.numbers = [];
    this.pager.set(this.page);
    const fill: Record<SchSetupPage, () => HTMLElement[]> = {
      "sch-formatting": () => this.formatting(),
      annotation: () => this.annotation(),
      "field-templates": () => this.fieldTemplates(),
      "erc-severities": () => this.severities(),
      "symbol-parity": () => this.symbolParity(),
      "erc-pin-map": () => this.pinMap(),
    };
    this.body.replaceChildren(...(this.setup ? fill[this.page]() : []));
    this.body.dataset.page = this.page;
    this.sync();
  }

  private number(spec: NumberSpec) {
    const now = Number(this.get(spec.ptr) ?? 0) * (spec.scale ?? 1);
    const entry = new Entry(spec.label, spec.integer ? "count" : "number", now, { unit: spec.unit });
    entry.el.dataset.ptr = spec.ptr;
    entry.el.dataset.label = spec.label;
    entry.input.addEventListener("keydown", (e) => e.stopPropagation());
    entry.input.addEventListener("input", () => {
      this.readNumber(spec, entry);
      this.sync();
    });
    this.numbers.push({ spec, entry });
    return entry.el;
  }

  private toggle_(ptr: string, label: string) {
    const s = new Switch(label, this.get(ptr) === true, (on) => this.set(ptr, on));
    s.el.dataset.ptr = ptr;
    return s.el;
  }

  private choice<T extends string>(ptr: string, label: string, options: [T, string][], toValue: (t: T) => Json, fromValue: (v: Json) => T) {
    const seg = new Segmented<T>(label, options, fromValue(this.get(ptr)), (t) => this.set(ptr, toValue(t)));
    seg.el.classList.add("wrap");
    seg.el.dataset.ptr = ptr;
    return seg;
  }

  private text(ptr: string, label: string) {
    const t = textEntry(label, String(this.get(ptr) ?? ""), (v) => this.set(ptr, v));
    t.row.dataset.ptr = ptr;
    return t.row;
  }

  /** A choice of many (the operating-point ranges): a menu button. */
  private menuChoice(ptr: string, label: string, options: [string, string][]) {
    const current = () => options.find(([v]) => v === this.get(ptr))?.[1] ?? String(this.get(ptr));
    const b = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn", textContent: current() });
    b.dataset.ptr = ptr;
    b.setAttribute("aria-haspopup", "menu");
    b.setAttribute("aria-label", `${label}: ${current()}`);
    b.addEventListener("click", () => {
      const r = b.getBoundingClientRect();
      this.menu.open({
        at: { x: r.left, y: r.bottom },
        label,
        items: options.map(([id, text]) => ({ id, label: text })),
        returnFocus: b,
        onChoose: (id) => {
          this.set(ptr, id);
          b.textContent = current();
          b.setAttribute("aria-label", `${label}: ${current()}`);
        },
      });
    });
    return labelled(label, b);
  }

  private formatting() {
    const mils = (ptr: string, label: string, min: number, max: number): NumberSpec => ({ ptr, label, unit: "mils", min, max });
    const pct = (ptr: string, label: string, max?: number): NumberSpec => ({ ptr, label, unit: "%", scale: 100, min: max === undefined ? undefined : 0, max });
    const sizes = (names: string[]) => names.map((n, i) => [String(i), n] as [string, string]);
    const iref = this.get("/drawing/intersheets_ref_show") === true;
    const range = (unit: string) =>
      [["~" + unit, "Auto"], ...["f", "p", "n", "u", "m", "", "K", "M", "G", "T", "P"].map((p) => [p + unit, p + unit] as [string, string])] as [string, string][];
    const short = this.choice("/drawing/intersheets_ref_short", "Format", [["standard", "Standard (1,2,3)"], ["short", "Abbreviated (1..3)"]],
      (t) => t === "short", (v) => (v === true ? "short" : "standard"));
    const irefGroup = [this.toggle_("/drawing/intersheets_ref_own_page", "Show own page reference"), labelled("Format", short.el),
      this.text("/drawing/intersheets_ref_prefix", "Prefix"), this.text("/drawing/intersheets_ref_suffix", "Suffix")];
    for (const el of irefGroup) {
      el.classList.toggle("setup-off", !iref);
      el.inert = !iref;
    }
    return [
      group("Text",
        this.number(mils("/drawing/default_text_size", "Default text size", 5, 1000)),
        this.number(pct("/drawing/overbar_offset_ratio", "Overbar offset ratio")),
        this.number(pct("/drawing/text_offset_ratio", "Label offset ratio", 200)),
        note("Percentage of the text size to offset labels above (or below) a wire, bus, or pin"),
        this.number(pct("/drawing/label_size_ratio", "Global label margin ratio", 200)),
        note("Percentage of the text size to use as space around a global label")),
      group("Symbols",
        this.number(mils("/drawing/default_line_thickness", "Default line width", 5, 1000)),
        this.number(mils("/drawing/pin_symbol_size", "Pin symbol size", 0, 1000)),
        this.toggle_("/drawing/show_dnp_markers", "Show 'Do not populate' markers"),
        note("Draw a cross over symbols marked 'Do not populate'")),
      group("Connections",
        labelled("Junction dot size", this.choice("/drawing/junction_size_choice", "Junction dot size",
          sizes(["None", "Smallest", "Small", "Default", "Large", "Largest"]), Number, (v) => String(v)).el),
        labelled("Hop-over size", this.choice("/drawing/hop_over_size_choice", "Hop-over size",
          sizes(["None", "Smallest", "Small", "Medium", "Large", "Largest"]), Number, (v) => String(v)).el),
        this.number(mils("/connection_grid_size", "Connection grid", 25, 10000))),
      group("Inter-sheet References", this.refsSwitch(), ...irefGroup),
      group("Dashed Lines",
        this.number({ ptr: "/drawing/dashed_lines_dash_length_ratio", label: "Dash length", unit: "" }),
        this.number({ ptr: "/drawing/dashed_lines_gap_length_ratio", label: "Gap length", unit: "" }),
        note("Dash and dot lengths are ratios of the line width.")),
      group("Operating-point Overlay",
        this.number({ ptr: "/drawing/operating_point_overlay_v_precision", label: "Significant digits (voltages)", unit: "", integer: true, min: 0 }),
        this.menuChoice("/drawing/operating_point_overlay_v_range", "Range (voltages)", range("V")),
        this.number({ ptr: "/drawing/operating_point_overlay_i_precision", label: "Significant digits (currents)", unit: "", integer: true, min: 0 }),
        this.menuChoice("/drawing/operating_point_overlay_i_range", "Range (currents)", range("A"))),
    ];
  }

  /** "Show inter-sheet references": the format, prefix and suffix are off without it (onCheckBoxIref()). */
  private refsSwitch() {
    const ptr = "/drawing/intersheets_ref_show";
    const s = new Switch("Show inter-sheet references", this.get(ptr) === true, (on) => {
      this.set(ptr, on);
      this.render();
      this.body.querySelector<HTMLElement>(`[data-ptr="${ptr}"]`)?.focus();
    });
    s.el.dataset.ptr = ptr;
    return s.el;
  }

  private annotation() {
    // PANEL_EESCHEMA_ANNOTATION_OPTIONS' unit notation: [separator, first id]
    const notations: [string, string, number, number][] = [
      ["A", "A", 0, 65], [".A", ".A", 46, 65], ["-A", "-A", 45, 65], ["_A", "_A", 95, 65],
      [".1", ".1", 46, 49], ["-1", "-1", 45, 49], ["_1", "_1", 95, 49],
    ];
    const sep = Number(this.get("/subpart_id_separator") ?? 0), first = Number(this.get("/subpart_first_id") ?? 65);
    // (loadEEschemaSettings(): a numbered notation without a separator shows as ".1")
    const nowNotation = notations.find(([, , s, f]) => s === sep && (f === 65) === (first >= 65))?.[0] ?? (first >= 65 ? "A" : ".1");
    const units = new Segmented("Symbol unit notation", notations.map(([v, l]) => [v, l] as [string, string]), nowNotation, (v) => {
      const [, , s, f] = notations.find(([n]) => n === v)!;
      this.set("/subpart_id_separator", s);
      this.set("/subpart_first_id", f);
    });
    units.el.classList.add("wrap");
    units.el.dataset.ptr = "/subpart_id_separator";
    const method = this.choice("/annotation/method", "Numbering",
      [["0", "Use first free number after:"], ["1", "First free after sheet number X 100"], ["2", "First free after sheet number X 1000"]],
      Number, (v) => String(v ?? 0));
    const start = this.number({ ptr: "/annotate_start_num", label: "First number after", unit: "", integer: true, min: 0 });
    return [
      group("Units", labelled("Symbol unit notation", units.el)),
      group("Order", this.choice("/annotation/sort_order", "Order",
        [["0", "Sort symbols by X position"], ["1", "Sort symbols by Y position"]], Number, (v) => String(v ?? 0)).el),
      group("Numbering", method.el, start, this.toggle_("/reuse_designators", "Allow reference reuse")),
      group("Reused Sheets",
        this.choice("/annotation/reused_sheet_suffixes", "Reused Sheets",
          [["separate", "Number each sheet instance separately (R1, R2 ...)"], ["suffix", "Number each file once and add the sheet's reference suffix (R1_M1, R1_M2 ...)"]],
          (t) => t === "suffix", (v) => (v === true ? "suffix" : "separate")).el,
        note("Repeated instances of one sheet file need distinct full reference suffixes. Set Reference Suffix in Sheet Properties."),
        this.toggle_("/annotation/increment_pasted_suffix", "Give pasted sheets the next free reference suffix"),
        note("A pasted sheet whose suffix is already in use continues its series, so _M1 becomes _M4 when _M3 is in use")),
    ];
  }

  private fieldTemplates() {
    const ptr = "/schematic/drawing/field_names";
    const fields = (this.get(ptr) as { name: string; visible: boolean; url: boolean }[]) ?? [];
    const list = document.createElement("ul");
    list.className = "setup-fields";
    list.setAttribute("aria-label", "Field Name Templates");
    const write = (next: typeof fields, rerender = true) => {
      this.set(ptr, next);
      if (rerender) this.render();
    };
    fields.forEach((f, i) => {
      const li = document.createElement("li");
      li.dataset.field = String(i);
      const name = textEntry("Name", f.name, (v) => write(fields.map((g, j) => (j === i ? { ...g, name: v } : g)), false));
      const visible = new Switch("Visible", f.visible, (on) => write(fields.map((g, j) => (j === i ? { ...g, visible: on } : g)), false));
      const url = new Switch("URL", f.url, (on) => write(fields.map((g, j) => (j === i ? { ...g, url: on } : g)), false));
      const acts = document.createElement("div");
      acts.className = "props-actions";
      const up = button("Move up", () => write(fields.map((g, j) => (j === i - 1 ? fields[i] : j === i ? fields[i - 1] : g))));
      const down = button("Move down", () => write(fields.map((g, j) => (j === i + 1 ? fields[i] : j === i ? fields[i + 1] : g))));
      up.disabled = i === 0;
      down.disabled = i === fields.length - 1;
      acts.append(up, down, button("Delete", () => write(fields.filter((_, j) => j !== i))));
      li.append(name.row, visible.el, url.el, acts);
      list.append(li);
    });
    if (!fields.length) list.append(Object.assign(document.createElement("li"), { className: "dlg-note", textContent: "No field name templates." }));
    const add = button("Add Field", () => {
      // PANEL_TEMPLATE_FIELDNAMES' add: "Untitled Field", then "Untitled Field 2", ...
      let name = "Untitled Field";
      for (let n = 2; fields.some((f) => f.name === name); n++) name = `Untitled Field ${n}`;
      write([...fields, { name, visible: false, url: false }]);
      this.body.querySelector<HTMLInputElement>(`li[data-field="${fields.length}"] input`)?.focus();
    });
    const actions = document.createElement("div");
    actions.className = "props-actions";
    actions.append(add);
    return [group("Project Field Name Templates", list, actions)];
  }

  private severities() {
    const rows: HTMLElement[] = [];
    let current: HTMLElement[] = [];
    let heading = "";
    const flush = () => {
      if (current.length) rows.push(group(heading || "Violations", ...current));
      current = [];
    };
    for (const s of this.setup!.severities) {
      if (s.heading) {
        flush();
        heading = s.title;
        continue;
      }
      const ptr = `/rule_severities/${escape(s.key)}`;
      // The pin conflicts map's row: "From Pin Conflicts Map" or "Ignore" (PANEL_SETUP_SEVERITIES)
      const options: [string, string][] = s.pinMap ? [["error", "From Pin Conflicts Map"], ["ignore", "Ignore"]] : [["error", "Error"], ["warning", "Warning"], ["ignore", "Ignore"]];
      const now = String(this.get(ptr) ?? "error");
      const seg = this.choice(ptr, s.title, options, (t) => t, () => (s.pinMap && now === "warning" ? "error" : now));
      if (s.pinMap) {
        flush();
        heading = "";
      }
      current.push(labelled(s.title, seg.el));
    }
    flush();
    return rows;
  }

  private symbolParity() {
    const t = (key: string, label: string) => this.toggle_(`/compare_symbols/${key}`, label);
    return [
      group("Fields", t("missing_fields", "Check for missing fields"), t("extra_fields", "Check for extra fields"),
        t("field_texts", "Compare non-reference field text"), t("field_visibilities", "Compare field visibilities"),
        t("field_styles", "Compare field text sizes and styles"), t("field_positions", "Compare field positions")),
      group("Pins", t("pin_name_number_visibilities", "Compare pin name/number visibilities"),
        t("pin_alt_function_definitions", "Compare alternate pin functions")),
      group("Attributes", t("exclude_from_board_flags", "Compare exclude from board flags"), t("dnp_flags", "Compare do not populate flags"),
        t("exclude_from_bom_flags", "Compare exclude from bill of materials flags"),
        t("exclude_from_position_file_flags", "Compare exclude from position file flags")),
    ];
  }

  private pinMap() {
    // PANEL_SETUP_PINMAP: the lower triangle; a click cycles no error -> warning -> error and sets both
    // halves of the symmetric map. Rows and columns are numbered; the legend names the pin types.
    const names = this.setup!.pinTypes;
    const map = this.get("/pin_map") as number[][];
    const level = ["No error or warning", "Generate warning", "Generate error"];
    const table = document.createElement("table");
    table.className = "pinmap";
    const head = table.createTHead().insertRow();
    head.append(document.createElement("th"));
    names.forEach((n, c) => {
      const th = Object.assign(document.createElement("th"), { scope: "col", textContent: String(c + 1) });
      th.setAttribute("aria-label", n);
      head.append(th);
    });
    const tbody = table.createTBody();
    names.forEach((rowName, r) => {
      const tr = tbody.insertRow();
      const th = Object.assign(document.createElement("th"), { scope: "row", textContent: String(r + 1) });
      th.setAttribute("aria-label", rowName);
      tr.append(th);
      names.forEach((colName, c) => {
        const td = tr.insertCell();
        if (c > r) return;
        const v = map[r][c];
        const b = Object.assign(document.createElement("button"), { type: "button", className: `pinmap-cell lvl-${v}` });
        b.dataset.ptr = `/pin_map/${r}/${c}`;
        b.textContent = v === 2 ? "E" : v === 1 ? "W" : "";
        b.setAttribute("aria-label", `${rowName} to ${colName}: ${level[v]}`);
        b.addEventListener("click", () => {
          const next = clone(map);
          next[r][c] = (v + 1) % 3;
          next[c][r] = next[r][c];
          this.set("/pin_map", next);
          this.render();
          this.body.querySelector<HTMLButtonElement>(`[data-ptr="/pin_map/${r}/${c}"]`)?.focus();
        });
        td.append(b);
      });
    });
    const legend = document.createElement("ol");
    legend.className = "pinmap-legend";
    for (const n of names) legend.append(Object.assign(document.createElement("li"), { textContent: n }));
    return [group("Pin Conflicts Map", table, note("E: error, W: warning, blank: no error or warning. Select a cell to change it."), legend)];
  }
}
