// SPDX-License-Identifier: AGPL-3.0-or-later
//
// eeschema's Schematic Setup as a dock panel (DIALOG_SCHEMATIC_SETUP's pages): Formatting, Annotation, Field
// Name Templates, Violation Severity, Compare Symbol with Library, Pin Conflicts Map, Net Classes, Bus Alias
// Definitions, Net Chains, Text Variables and Embedded Files, with KiCad's labels. Every page is the
// project's (a piece of the .kicad_pro or of the root sheet file, core-harness/src/sch_setup.h): its changes
// stay in the panel until Apply, which is one edit of the schematic's collaboration session carrying only
// the values this person changed, so two people changing different settings of one page both keep theirs.
// The net classes and text variables are the board's too (core-harness/src/project_pieces.h): Apply sends
// the same change to the board's session when the project has a board. Someone else's change while a page
// has unapplied changes is taken in under them. (BOM Presets are the Symbol Fields Table's.)

import type { CoreClient } from "../client";
import { Entry, Segmented, Switch } from "../collab/controls";
import { PopupMenu } from "../collab/menu";
import type { CollabSession } from "../collab/session";
import type { EditResult, SchSetup, SchSetupPage, SharedSetupPage } from "../protocol";
import { group, panelFrame } from "./update-panel";

export interface SetupDeps {
  core: CoreClient;
  schematic: CollabSession;
  /** The project's board session, if it has a board: the net classes and text variables are its too. */
  board: CollabSession | null;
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
  ["net-settings", "Net Classes"],
  ["bus-aliases", "Bus Alias Definitions"],
  ["net-chains", "Net Chains"],
  ["text-variables", "Text Variables"],
  ["embedded-files", "Embedded Files"],
];

/** The pages whose settings the board shares. */
const SHARED: SharedSetupPage[] = ["net-settings", "text-variables"];

interface NetClass {
  name: string;
  priority: number;
  schematic_color?: string;
  wire_width?: number;
  bus_width?: number;
  line_style?: number;
  [key: string]: Json;
}

/** PANEL_SETUP_NETCLASSES' line styles (g_lineStyleNames): "<Not defined>" leaves it unset. */
const LINE_STYLES = ["Solid", "Dashed", "Dotted", "Dash-Dot", "Dash-Dot-Dot"];

/** SCH_NETCHAIN::IsValidName(): no quotes, parentheses or spaces. */
const validChainName = (n: string) => n !== "" && !/["'() ]/.test(n);

/** A colour as KiCad writes it (COLOR4D::ToCSSString(): "rgb(r, g, b)" when opaque, else "rgba(r, g, b, a)"
 *  with the alpha in 255ths to three decimals), from CSS rgb()/rgba() or #rrggbb[aa]; null if neither. */
export function kicadColor(text: string): string | null {
  const t = text.trim();
  let rgb: number[];
  let alpha: number;
  let m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/i.exec(t);
  if (m) {
    rgb = [m[1], m[2], m[3]].map((h) => parseInt(h, 16));
    alpha = m[4] ? parseInt(m[4], 16) : 255;
  } else {
    m = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(t);
    if (!m || (m[4] !== undefined && +m[4] > 1)) return null;
    rgb = [+m[1], +m[2], +m[3]];
    alpha = m[4] === undefined ? 255 : Math.round(+m[4] * 255);
  }
  if (rgb.some((v) => v > 255)) return null;
  return alpha === 255 ? `rgb(${rgb.join(", ")})` : `rgba(${rgb.join(", ")}, ${(alpha / 255).toFixed(3)})`;
}

/** KiCad's "transparent" (a net class drawn in the default colour). */
const NO_COLOR = "rgba(0, 0, 0, 0.000)";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function bytes(n: number) {
  return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KiB` : `${(n / 1024 / 1024).toFixed(1)} MiB`;
}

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

/** A page's state as the panel edits it: the Net Chains page also holds the chains' classes (net settings). */
function pageState(setup: SchSetup, page: SchSetupPage): State {
  if (page !== "net-chains") return setup.pages[page] as State;
  return { chains: setup.pages["net-chains"].chains ?? {}, net_chain_classes: setup.pages["net-settings"].net_chain_classes ?? {} };
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** @a obj with @a key set to @a value, or without it when the value is undefined (an unset cell). */
function withKey<T extends Record<string, Json>>(obj: T, key: string, value: Json): T {
  const next = { ...obj } as Record<string, Json>;
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next as T;
}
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
  private readonly reset: HTMLButtonElement;
  private readonly menu: PopupMenu;
  /** Entries of the new pages whose text is not yet a valid value (a colour, a number): what is wrong. */
  private invalid = new Map<string, string>();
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
    this.pager.el.classList.add("wrap", "setup-pager");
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
    this.reset = button("Reset to Defaults", () => this.resetPage());
    actions.append(this.reset, this.revert, this.apply);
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
      this.status.textContent = setup.error ?? "Could not load Schematic Setup.";
      return;
    }
    let taken = false;
    for (const [p] of PAGES) {
      const now = pageState(setup, p);
      const mine = this.base[p] ? diff(this.base[p], this.draft[p]) : [];
      // (a value that now is what this browser has unapplied is its own Apply arriving, not someone else's)
      if (mine.length && diff(this.base[p], now).some((ptr) => JSON.stringify(getAt(now, ptr)) !== JSON.stringify(getAt(this.draft[p], ptr)))) taken = true;
      const draft = clone(now);
      for (const ptr of mine) setAt(draft, ptr, clone(getAt(this.draft[p], ptr)));
      this.base[p] = clone(now);
      this.draft[p] = draft;
    }
    this.setup = setup;
    if (taken) this.status.textContent = "Someone else updated these settings. Your unapplied changes were kept.";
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
    const changed = this.dirty() || this.invalid.size > 0 || this.numbers.some(({ spec, entry }) => this.readNumber(spec, entry, false) !== null);
    this.apply.disabled = !changed;
    this.revert.disabled = !changed;
  }

  private revertPage() {
    this.draft[this.page] = clone(this.base[this.page]);
    this.status.textContent = "";
    this.render();
  }

  private resetPage() {
    if (!this.setup?.defaults[this.page]) return;
    // PAGED_DIALOG's Reset to Defaults: the page's controls take KiCad's defaults; Apply sets them
    this.draft[this.page] = clone(this.setup.defaults[this.page] as State);
    this.status.textContent = "Defaults shown. Select Apply to save them.";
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
    const problem = this.checkPage(page);
    if (problem) {
      this.status.textContent = problem;
      return { ok: false, ops: [], error: problem } as EditResult;
    }
    // (a value gone, as a deleted class or variable, is sent as null: the core removes that key)
    const changes: Record<string, Json> = {};
    for (const ptr of diff(this.base[page], this.draft[page])) changes[ptr] = getAt(this.draft[page], ptr) ?? null;
    if (!Object.keys(changes).length) return { ok: true, ops: [] } as EditResult;
    // The Net Chains page sets the chains, then their classes (the net settings' net_chain_classes)
    const requests: { kiid: SchSetupPage; changes: Record<string, Json> }[] = [];
    if (page === "net-chains") {
      const of = (prefix: string) => Object.fromEntries(Object.entries(changes).filter(([p]) => p === prefix || p.startsWith(`${prefix}/`)));
      for (const [kiid, prefix] of [["net-chains", "/chains"], ["net-settings", "/net_chain_classes"]] as const)
        if (Object.keys(of(prefix)).length) requests.push({ kiid, changes: of(prefix) });
    } else requests.push({ kiid: page, changes });
    let res: EditResult & { invalid?: string } = { ok: false, ops: [] };
    const r = await this.deps.schematic.edit(async () => {
      const ops: EditResult["ops"] = [];
      for (const req of requests) {
        res = await this.deps.core.request("kicadweb.schsetup.v1.Set", req);
        // (the chains' classes after the chains: the chains' own op stands if their classes are refused)
        if (!res.ok) return ops.length ? { ok: true, ops } : res;
        ops.push(...res.ops);
      }
      return { ok: true, ops };
    });
    if (!r.ok || !res.ok) {
      const label = res.invalid ? this.body.querySelector<HTMLElement>(`[data-ptr="${res.invalid}"]`)?.dataset.label : undefined;
      this.status.textContent = res.error?.endsWith(": out of range") && label ? `${label} is out of range.` : (res.error ?? r.error ?? "Could not apply settings.");
      if (r.ok) await this.refresh();
      return r.ok ? res : r;
    }
    // The board's copy of the project takes the same change (as KiCad's one project file)
    const board = this.deps.board;
    const shared = requests.filter((q) => (SHARED as SchSetupPage[]).includes(q.kiid));
    for (const req of board ? shared : []) {
      const b = await board!.edit(() => this.deps.core.request("kicadweb.schsetup.v1.BoardSet", { kiid: req.kiid as SharedSetupPage, changes: req.changes }));
      if (!b.ok) {
        this.status.textContent = `Saved to the schematic, but updating the board failed: ${b.error ?? "unknown error"}`;
        return b;
      }
    }
    this.status.textContent = "";
    this.deps.onMessage(`Applied changes to ${PAGES.find(([p]) => p === page)![1]}.`);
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
    this.invalid.clear();
    this.pager.set(this.page);
    const fill: Record<SchSetupPage, () => HTMLElement[]> = {
      "sch-formatting": () => this.formatting(),
      annotation: () => this.annotation(),
      "field-templates": () => this.fieldTemplates(),
      "erc-severities": () => this.severities(),
      "symbol-parity": () => this.symbolParity(),
      "erc-pin-map": () => this.pinMap(),
      "net-settings": () => this.netClasses(),
      "bus-aliases": () => this.busAliases(),
      "net-chains": () => this.netChains(),
      "text-variables": () => this.textVariables(),
      "embedded-files": () => this.embeddedFiles(),
    };
    this.body.replaceChildren(...(this.setup ? fill[this.page]() : []));
    this.body.dataset.page = this.page;
    this.reset.disabled = !this.setup?.defaults[this.page];
    this.sync();
  }

  /** What the page's entries still hold that is not a value (the first), as KiCad's grids refuse a cell. */
  private checkPage(page: SchSetupPage): string | null {
    if (page !== this.page) return null;
    const first = this.invalid.values().next();
    return first.done ? null : first.value;
  }

  /** A text entry whose text becomes a value (or is refused with @a problem's message). */
  private parsed(label: string, text: string, key: string, read: (t: string) => { value?: Json; problem?: string }, write: (v: Json) => void) {
    const t = textEntry(label, text, (v) => {
      const r = read(v);
      if (r.problem) this.invalid.set(key, r.problem);
      else {
        this.invalid.delete(key);
        write(r.value);
      }
      this.sync();
    });
    t.row.dataset.label = label;
    return t;
  }

  /** A number in mils that may be left empty (unset), as the net class grid's optional cells. */
  private optionalMils(label: string, value: number | undefined, key: string, required: boolean, write: (v: number | undefined) => void) {
    const t = this.parsed(`${label} (mils)`, value === undefined ? "" : String(value), key, (text) => {
      const s = text.trim();
      if (s === "") return required ? { problem: `${label} is required for the Default net class.` } : { value: undefined };
      const n = Number(s);
      return Number.isFinite(n) && n >= 0 ? { value: n } : { problem: `${label} must be a number.` };
    }, (v) => write(v as number | undefined));
    t.input.inputMode = "decimal";
    return t.row;
  }

  /** A colour entry with its swatch (KiCad's colour cell; empty: the default colour). */
  private colorEntry(label: string, value: string | undefined, key: string, empty: string | null, write: (v: string | undefined) => void) {
    const swatch = Object.assign(document.createElement("span"), { className: "setup-swatch" });
    swatch.setAttribute("aria-hidden", "true");
    const show = (c: string | undefined) => (swatch.style.background = c && c !== NO_COLOR ? c : "");
    show(value);
    const t = this.parsed(label, value && value !== NO_COLOR ? value : "", key, (text) => {
      if (text.trim() === "") return { value: empty ?? undefined };
      const c = kicadColor(text);
      return c ? { value: c } : { problem: `${label} must be #rrggbb or rgb(r, g, b).` };
    }, (v) => {
      show(v as string | undefined);
      write(v as string | undefined);
    });
    t.row.querySelector(".entry-box")!.prepend(swatch);
    return t.row;
  }

  /** A row's actions (Move Up, Move Down, Delete …). */
  private actions(...buttons: HTMLButtonElement[]) {
    const acts = document.createElement("div");
    acts.className = "props-actions";
    acts.append(...buttons);
    return acts;
  }

  /** A fresh name for an added row: @a base, then "@a base 2", ... (PANEL_TEMPLATE_FIELDNAMES' add). */
  private static freshName(base: string, taken: (n: string) => boolean, sep = " ") {
    let name = base;
    for (let n = 2; taken(name); n++) name = `${base}${sep}${n}`;
    return name;
  }

  /** A choice of many as a menu button (as the operating-point ranges), for a value outside the draft's pointers. */
  private menuButton(label: string, options: [string, string][], now: string, onChoose: (id: string) => void) {
    const text = () => options.find(([v]) => v === now)?.[1] ?? now;
    const b = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn", textContent: text() });
    b.setAttribute("aria-haspopup", "menu");
    b.setAttribute("aria-label", `${label}: ${text()}`);
    b.addEventListener("click", () => {
      const r = b.getBoundingClientRect();
      this.menu.open({
        at: { x: r.left, y: r.bottom },
        label,
        items: options.map(([id, t]) => ({ id, label: t })),
        returnFocus: b,
        onChoose: (id) => {
          now = id;
          b.textContent = text();
          b.setAttribute("aria-label", `${label}: ${text()}`);
          onChoose(id);
        },
      });
    });
    return labelled(label, b);
  }

  // ---- Project: Net Classes, Bus Alias Definitions, Net Chains, Text Variables

  private netClasses() {
    // PANEL_SETUP_NETCLASSES in eeschema: the name and the schematic columns (wire and bus thickness, colour,
    // line style); the board's columns are kept as they are. Rows in priority order, the Default last.
    const classes = () => (this.get("/classes") ?? {}) as Record<string, NetClass>;
    const ordered = Object.values(classes()).sort(
      (a, b) => Number(a.name === "Default") - Number(b.name === "Default") || a.priority - b.priority || a.name.localeCompare(b.name),
    );
    const others = ordered.filter((c) => c.name !== "Default");
    const writeClasses = (next: Record<string, NetClass>, rerender = true) => {
      this.set("/classes", next);
      if (rerender) this.render();
    };
    const list = document.createElement("ul");
    list.className = "setup-fields";
    list.setAttribute("aria-label", "Net Classes");
    ordered.forEach((nc, i) => {
      let key = nc.name; // (a rename re-keys the class: every control of the row follows it)
      const isDefault = key === "Default";
      const li = document.createElement("li");
      li.dataset.netclass = key;
      const update = (fn: (c: NetClass) => NetClass, rerender = false) => {
        const all = classes();
        writeClasses({ ...all, [key]: fn(all[key]) }, rerender);
      };
      const name = this.parsed("Name", key, `nc-${i}-name`, (text) => {
        const t = text.trim();
        if (t === "") return { problem: "Netclass must have a name." };
        if (Object.keys(classes()).some((n) => n !== key && n.toLowerCase() === t.toLowerCase())) return { problem: "Netclass name already in use." };
        return { value: t };
      }, (v) => {
        const next = v as string;
        if (next === key) return;
        const all = classes();
        const renamed: Record<string, NetClass> = {};
        for (const [n, c] of Object.entries(all)) renamed[n === key ? next : n] = n === key ? { ...c, name: next } : c;
        // (the assignments to it follow the rename, as OnNetclassGridCellChanging() does)
        const patterns = ((this.get("/netclass_patterns") ?? []) as { pattern: string; netclass: string }[]).map((p) => (p.netclass === key ? { ...p, netclass: next } : p));
        this.set("/netclass_patterns", patterns);
        key = next;
        li.dataset.netclass = key;
        writeClasses(renamed, false);
      });
      name.input.disabled = isDefault;
      const style = nc.line_style === undefined ? "none" : String(nc.line_style);
      const styles: [string, string][] = [["none", "<Not defined>"], ...LINE_STYLES.map((s, j) => [String(j), s] as [string, string])];
      const up = button("Move Up", () => {
        const prev = others[i - 1];
        const all = classes();
        writeClasses({ ...all, [key]: { ...all[key], priority: prev.priority }, [prev.name]: { ...all[prev.name], priority: all[key].priority } });
      });
      const down = button("Move Down", () => {
        const nextRow = others[i + 1];
        const all = classes();
        writeClasses({ ...all, [key]: { ...all[key], priority: nextRow.priority }, [nextRow.name]: { ...all[nextRow.name], priority: all[key].priority } });
      });
      up.disabled = isDefault || i === 0;
      down.disabled = isDefault || i === others.length - 1;
      const del = button("Delete", () => {
        const all = { ...classes() };
        delete all[key];
        writeClasses(all);
      });
      del.disabled = isDefault;
      li.append(
        name.row,
        this.optionalMils("Wire thickness", nc.wire_width, `nc-${i}-wire`, isDefault, (v) => update((c) => withKey(c, "wire_width", v))),
        this.optionalMils("Bus thickness", nc.bus_width, `nc-${i}-bus`, isDefault, (v) => update((c) => withKey(c, "bus_width", v))),
        this.colorEntry("Color", nc.schematic_color, `nc-${i}-color`, NO_COLOR, (v) => update((c) => ({ ...c, schematic_color: v ?? NO_COLOR }))),
        this.menuButton("Line style", styles, style, (id) => update((c) => withKey(c, "line_style", id === "none" ? undefined : Number(id)))),
        this.actions(up, down, del),
      );
      list.append(li);
    });
    const add = button("Add Net Class", () => {
      const all = classes();
      const name = SchematicSetupPanel.freshName("Untitled Net Class", (n) => Object.keys(all).some((k) => k.toLowerCase() === n.toLowerCase()));
      // OnAddNetclassClick(): a new class with nothing set (it takes the Default's values), above the Default
      writeClasses({ ...all, [name]: { name, priority: others.length, schematic_color: NO_COLOR, pcb_color: NO_COLOR, tuning_profile: "" } });
      this.body.querySelector<HTMLInputElement>(`li[data-netclass="${CSS.escape(name)}"] input`)?.focus();
    });

    // Net class assignments (netclass_patterns): a pattern and the class its nets take
    const patterns = (this.get("/netclass_patterns") ?? []) as { pattern: string; netclass: string }[];
    const writePatterns = (next: typeof patterns, rerender = true) => {
      this.set("/netclass_patterns", next);
      if (rerender) this.render();
    };
    const names = ordered.map((c) => [c.name, c.name] as [string, string]);
    const plist = document.createElement("ul");
    plist.className = "setup-fields";
    plist.setAttribute("aria-label", "Netclass assignments");
    patterns.forEach((p, i) => {
      const li = document.createElement("li");
      li.dataset.pattern = String(i);
      const current = () => (this.get("/netclass_patterns") as typeof patterns) ?? [];
      const pat = textEntry("Pattern", p.pattern, (v) => writePatterns(current().map((q, j) => (j === i ? { ...q, pattern: v } : q)), false));
      li.append(
        pat.row,
        this.menuButton("Net class", names, p.netclass, (id) => writePatterns(current().map((q, j) => (j === i ? { ...q, netclass: id } : q)), false)),
        this.actions(button("Delete", () => writePatterns(current().filter((_, j) => j !== i)))),
      );
      plist.append(li);
    });
    if (!patterns.length) plist.append(Object.assign(document.createElement("li"), { className: "dlg-note", textContent: "No netclass assignments." }));
    const addPattern = button("Add Assignment", () => {
      writePatterns([...patterns, { pattern: "", netclass: "Default" }]);
      this.body.querySelector<HTMLInputElement>(`li[data-pattern="${patterns.length}"] input`)?.focus();
    });
    const board = this.deps.board ? " Changes here also update the board's net classes." : "";
    return [
      group("Netclasses", list, this.actions(add), note(`Wire and bus thickness are in mils; leave blank to inherit from Default.${board}`)),
      group("Netclass assignments", plist, this.actions(addPattern), note("Nets whose names match a pattern (wildcards * and ?) take its net class.")),
    ];
  }

  private busAliases() {
    // PANEL_SETUP_BUSES: an alias's name and its members (nets or other aliases)
    const ptr = "/schematic/bus_aliases";
    const aliases = () => ((this.get(ptr) ?? {}) as Record<string, string[]>);
    const write = (next: Record<string, string[]>, rerender = true) => {
      this.set(ptr, next);
      if (rerender) this.render();
    };
    const list = document.createElement("ul");
    list.className = "setup-fields";
    list.setAttribute("aria-label", "Bus Alias Definitions");
    Object.entries(aliases()).forEach(([name0, members], i) => {
      let key = name0;
      const li = document.createElement("li");
      li.dataset.alias = key;
      const name = this.parsed("Alias", key, `alias-${i}-name`, (text) => {
        const t = text.trim();
        if (t === "") return { problem: "Alias name cannot be empty." };
        if (t !== key && t in aliases()) return { problem: `Alias name '${t}' already in use.` };
        return { value: t };
      }, (v) => {
        const next = v as string;
        if (next === key) return;
        const renamed: Record<string, string[]> = {};
        for (const [n, m] of Object.entries(aliases())) renamed[n === key ? next : n] = m;
        key = next;
        li.dataset.alias = key;
        write(renamed, false);
      });
      const mem = this.parsed("Members", members.join(" "), `alias-${i}-members`, (text) => {
        const list = text.split(/[\s,]+/).filter((m) => m !== "");
        return list.length ? { value: list } : { problem: "Member net/alias name cannot be empty." };
      }, (v) => write({ ...aliases(), [key]: v as string[] }, false));
      li.append(name.row, mem.row, this.actions(button("Delete", () => {
        const next = { ...aliases() };
        delete next[key];
        write(next);
      })));
      list.append(li);
    });
    if (!Object.keys(aliases()).length) list.append(Object.assign(document.createElement("li"), { className: "dlg-note", textContent: "No bus aliases." }));
    const add = button("Add Alias", () => {
      const name = SchematicSetupPanel.freshName("ALIAS", (n) => n in aliases(), "_");
      write({ ...aliases(), [name]: [`${name}0`] });
      this.body.querySelector<HTMLInputElement>(`li[data-alias="${CSS.escape(name)}"] input`)?.focus();
    });
    return [group("Bus Alias Definitions", list, this.actions(add), note("Members are net or alias names, separated by spaces: an alias DATA with D0 D1 D2 makes {DATA} a bus of those nets."))];
  }

  private netChains() {
    // PANEL_SETUP_NET_CHAINS: each committed chain's name, member nets, chain class, net class override and
    // colour; deleting a chain. (Net chains are made with Create Net Chain, which is not in the page yet.)
    const chains = () => (this.get("/chains") ?? {}) as Record<string, { net_class?: string; color?: string; [k: string]: Json }>;
    const classesOf = () => (this.get("/net_chain_classes") ?? {}) as Record<string, string>;
    const netClassNames = Object.keys((this.setup!.pages["net-settings"].classes ?? {}) as Record<string, unknown>);
    const counts = this.setup!.chainNets;
    const list = document.createElement("ul");
    list.className = "setup-fields";
    list.setAttribute("aria-label", "Net Chains");
    Object.entries(chains()).forEach(([name0, c], i) => {
      let key = name0;
      const li = document.createElement("li");
      li.dataset.chain = key;
      const set = (fn: (x: typeof c) => typeof c) => this.set("/chains", { ...chains(), [key]: fn(chains()[key]) });
      const name = this.parsed("Name", key, `chain-${i}-name`, (text) => {
        const t = text.trim();
        if (t === "") return { problem: `Net chain on row ${i + 1} cannot have an empty name.` };
        if (!validChainName(t)) return { problem: `Net chain name '${t}' contains invalid characters.` };
        if (t !== key && t in chains()) return { problem: `Duplicate net chain name '${t}' on row ${i + 1}.` };
        return { value: t };
      }, (v) => {
        const next = v as string;
        if (next === key) return;
        // (RenameCommittedNetChain(): the chain and its class assignment move to the new name)
        const renamed: Record<string, typeof c> = {};
        for (const [n, x] of Object.entries(chains())) renamed[n === key ? next : n] = x;
        const cls = { ...classesOf() };
        if (key in cls) {
          cls[next] = cls[key];
          delete cls[key];
        }
        this.set("/net_chain_classes", cls);
        key = next;
        li.dataset.chain = key;
        this.set("/chains", renamed);
      });
      const chainClass = textEntry("Chain class", classesOf()[key] ?? "", (v) => {
        const cls = { ...classesOf() };
        if (v.trim() === "") delete cls[key];
        else cls[key] = v.trim();
        this.set("/net_chain_classes", cls);
      });
      const members = Object.assign(document.createElement("div"), { className: "dlg-note", textContent: plural(counts[key] ?? (c.nets as string[] | undefined)?.length ?? 0, "net") });
      li.append(
        name.row,
        members,
        chainClass.row,
        this.menuButton("Net class", [["", "<None>"], ...netClassNames.map((n) => [n, n] as [string, string])], c.net_class ?? "", (id) =>
          set((x) => withKey(x, "net_class", id === "" ? undefined : id))),
        this.colorEntry("Color", c.color, `chain-${i}-color`, null, (v) => set((x) => withKey(x, "color", v))),
        this.actions(button("Delete", () => {
          const next = { ...chains() };
          delete next[key];
          const cls = { ...classesOf() };
          delete cls[key];
          this.set("/net_chain_classes", cls);
          this.set("/chains", next);
          this.render();
        })),
      );
      list.append(li);
    });
    const n = Object.keys(chains()).length;
    if (!n) list.append(Object.assign(document.createElement("li"), { className: "dlg-note", textContent: "No net chains. Create net chains in desktop KiCad." }));
    return [group(`${n} net ${n === 1 ? "chain" : "chains"}`, list, note("A chain class groups chains for the board's design rules; the net class applies to every net in the chain."))];
  }

  private textVariables() {
    // PANEL_TEXT_VARIABLES: a variable's name and its text; ${NAME} in any text shows the text
    const ptr = "/text_variables";
    const vars = () => (this.get(ptr) ?? {}) as Record<string, string>;
    const write = (next: Record<string, string>, rerender = true) => {
      this.set(ptr, next);
      if (rerender) this.render();
    };
    const list = document.createElement("ul");
    list.className = "setup-fields";
    list.setAttribute("aria-label", "Text Variables");
    Object.entries(vars()).forEach(([name0, value], i) => {
      let key = name0;
      const li = document.createElement("li");
      li.dataset.variable = key;
      const name = this.parsed("Variable Name", key, `var-${i}-name`, (text) => {
        if (text === "") return { problem: "Variable name cannot be empty." };
        if (text !== key && text in vars()) return { problem: `Variable name '${text}' already in use.` };
        return { value: text };
      }, (v) => {
        const next = v as string;
        if (next === key) return;
        const renamed: Record<string, string> = {};
        for (const [n, x] of Object.entries(vars())) renamed[n === key ? next : n] = x;
        key = next;
        li.dataset.variable = key;
        write(renamed, false);
      });
      const text = textEntry("Text Substitution", value, (v) => write({ ...vars(), [key]: v }, false));
      li.append(name.row, text.row, this.actions(button("Delete", () => {
        const next = { ...vars() };
        delete next[key];
        write(next);
      })));
      list.append(li);
    });
    if (!Object.keys(vars()).length) list.append(Object.assign(document.createElement("li"), { className: "dlg-note", textContent: "No text variables." }));
    const add = button("Add Variable", () => {
      const name = SchematicSetupPanel.freshName("VARIABLE", (n) => n in vars(), "_");
      write({ ...vars(), [name]: "" });
      this.body.querySelector<HTMLInputElement>(`li[data-variable="${CSS.escape(name)}"] input`)?.focus();
    });
    const board = this.deps.board ? " The board uses the same variables." : "";
    return [group("Text Variables", list, this.actions(add), note(`Use \${NAME} in text or fields to insert its value.${board}`))];
  }

  // ---- Schematic Data: Embedded Files

  private embeddedFiles() {
    // PANEL_EMBEDDED_FILES: the files kept in the schematic, Add (at once: it uploads), Export, Remove (on
    // Apply), and "Embed fonts"
    const files = () => (this.get("/files") ?? {}) as Record<string, { type: string; size: number }>;
    const list = document.createElement("ul");
    list.className = "setup-fields";
    list.setAttribute("aria-label", "Embedded Files");
    for (const [name, f] of Object.entries(files())) {
      const li = document.createElement("li");
      li.dataset.file = name;
      li.append(
        Object.assign(document.createElement("strong"), { textContent: name }),
        Object.assign(document.createElement("div"), { className: "dlg-note", textContent: `${f.type}, ${bytes(f.size)}` }),
        this.actions(
          button("Download", () => void this.downloadFile(name)),
          button("Remove", () => {
            const next = { ...files() };
            delete next[name];
            this.set("/files", next);
            this.render();
          }),
        ),
      );
      list.append(li);
    }
    if (!Object.keys(files()).length) list.append(Object.assign(document.createElement("li"), { className: "dlg-note", textContent: "No embedded files." }));
    const picker = Object.assign(document.createElement("input"), { type: "file", hidden: true, multiple: true });
    picker.setAttribute("aria-hidden", "true");
    picker.addEventListener("change", () => void this.embed([...(picker.files ?? [])]));
    const add = button("Add File…", () => picker.click());
    return [
      group("Embedded Files", list, this.actions(add), picker,
        note("Added files are saved in the schematic immediately. Removals and Embed fonts take effect when you select Apply.")),
      group("Fonts", this.toggle_("/embedded_fonts", "Embed fonts")),
    ];
  }

  /** Add files to the schematic (one edit each), as PANEL_EMBEDDED_FILES::AddEmbeddedFile(). */
  async embed(files: { name: string; data: Uint8Array }[] | File[]) {
    for (const f of files) {
      const data = f instanceof File ? new Uint8Array(await f.arrayBuffer()) : f.data;
      let s = "";
      for (let i = 0; i < data.length; i += 0x8000) s += String.fromCharCode(...data.subarray(i, i + 0x8000));
      const r = await this.deps.schematic.edit(() => this.deps.core.request("kicadweb.schsetup.v1.EmbedFile", { name: f.name, data: btoa(s) }));
      if (!r.ok) {
        this.status.textContent = r.error ?? `Failed to add file '${f.name}'.`;
        return r;
      }
      this.deps.onMessage(`Embedded '${f.name}'.`);
    }
    await this.refresh();
    return { ok: true, ops: [] } as EditResult;
  }

  /** Export: the file's bytes, downloaded under its name. */
  private async downloadFile(name: string) {
    const r = await this.deps.core.request("kicadweb.schsetup.v1.EmbeddedFile", { name });
    if (!r.ok || r.data === undefined) {
      this.status.textContent = r.error ?? `Failed to open file '${name}'.`;
      return;
    }
    const bin = atob(r.data);
    const data = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([data]));
    const a = Object.assign(document.createElement("a"), { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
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
    const start = this.number({ ptr: "/annotate_start_num", label: "Start after", unit: "", integer: true, min: 0 });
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
      const up = button("Move Up", () => write(fields.map((g, j) => (j === i - 1 ? fields[i] : j === i ? fields[i - 1] : g))));
      const down = button("Move Down", () => write(fields.map((g, j) => (j === i + 1 ? fields[i] : j === i ? fields[i + 1] : g))));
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
        b.setAttribute("aria-label", `${rowName} and ${colName}: ${level[v]}`);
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
    return [group("Pin Conflicts Map", table, note("E: error; W: warning; blank: no conflict. Select a cell to change it."), legend)];
  }
}
