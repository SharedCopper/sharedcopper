// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's setup dialogs (eeschema's Schematic Setup, pcbnew's Board Setup) as dock panels: PAGED_DIALOG's pages as
// chips, each page's settings as KiCad stores them (a project item of the document: core-harness/src/sch_setup.h,
// project_pieces.h). A page's changes stay in the panel until Apply, which is one edit carrying only the values this
// person changed (JSON pointers into the page's state), so two people changing different settings of one page both
// keep theirs. Someone else's change while a page has unapplied changes is taken in under them. Revert and Reset to
// Defaults as PAGED_DIALOG's.
//
// The pages both editors have (Net Classes with each editor's columns, Text Variables) are here; the panels
// (schematic/setup-panel.ts, collab/board-setup.ts) add their own pages and send the changes to their documents.

import { Entry, Segmented, Switch } from "../collab/controls";
import { PopupMenu } from "../collab/menu";
import type { HelpTopic } from "../help";
import type { EditResult, SeverityRow } from "../protocol";
import { group, panelFrame } from "../schematic/update-panel";
import { reveal } from "../phone-panes";

export type Json = unknown;
export type State = Record<string, Json>;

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
export const NO_COLOR = "rgba(0, 0, 0, 0.000)";

// ---- JSON pointers (RFC 6901), as the core takes them

const unescape = (t: string) => t.replace(/~1/g, "/").replace(/~0/g, "~");
export const escape = (t: string) => t.replace(/~/g, "~0").replace(/\//g, "~1");
const tokens = (ptr: string) => (ptr ? ptr.split("/").slice(1).map(unescape) : []);

export function getAt(root: Json, ptr: string): Json {
  let v: Json = root;
  for (const t of tokens(ptr)) {
    if (v === null || typeof v !== "object") return undefined;
    v = (v as Record<string, Json>)[t];
  }
  return v;
}

export function setAt(root: Json, ptr: string, value: Json) {
  const ts = tokens(ptr);
  let v = root as Record<string, Json>;
  for (const t of ts.slice(0, -1)) {
    if (v[t] === null || typeof v[t] !== "object") v[t] = {};
    v = v[t] as Record<string, Json>;
  }
  v[ts[ts.length - 1]] = value;
}

export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** @a obj with @a key set to @a value, or without it when the value is undefined (an unset cell). */
export function withKey<T extends Record<string, Json>>(obj: T, key: string, value: Json): T {
  const next = { ...obj } as Record<string, Json>;
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next as T;
}
const isObject = (v: Json): v is Record<string, Json> => v !== null && typeof v === "object" && !Array.isArray(v);

/** The pointers whose values differ (objects descended into; arrays and values whole), as the core's diff. */
export function diff(a: Json, b: Json, at = "", out: string[] = []) {
  if (isObject(a) && isObject(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[k], b[k], `${at}/${escape(k)}`, out);
  } else if (JSON.stringify(a) !== JSON.stringify(b)) out.push(at);
  return out;
}

// ---- Small controls

let ids = 0;

export function button(label: string, run: () => void, className = "") {
  const b = Object.assign(document.createElement("button"), { type: "button", textContent: label, className });
  b.addEventListener("click", run);
  return b;
}

export function textEntry(label: string, value: string, onInput: (v: string) => void) {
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

/** A file's size as KiCad's list shows it. */
function bytes(n: number) {
  return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KiB` : `${(n / 1024 / 1024).toFixed(1)} MiB`;
}

export function note(text: string) {
  return Object.assign(document.createElement("div"), { className: "dlg-note", textContent: text });
}

/** A labelled control row (label above or beside the control, as the panel's width allows). */
export function labelled(label: string, control: HTMLElement) {
  const row = document.createElement("div");
  row.className = "setup-row";
  const id = `setup-l-${++ids}`;
  row.append(Object.assign(document.createElement("span"), { id, className: "setup-label", textContent: label }), control);
  control.setAttribute("aria-labelledby", id);
  return row;
}

export interface NumberSpec {
  ptr: string;
  label: string;
  unit: string;
  /** The value shown is the state's times this (a ratio as %). */
  scale?: number;
  integer?: boolean;
  /** The state keeps a whole number (nm shown as mm). */
  stateInteger?: boolean;
  min?: number;
  max?: number;
}

/** A net class column (PANEL_SETUP_NETCLASSES' grid): a length the class may leave unset (the Default's are
 *  required), a colour (the Default's is the layer's: read only), or the schematic's line style. */
export interface NetClassColumn {
  key: string;
  label: string;
  /** "choice": one of the names the panel gives (the board's Tuning Profile). */
  kind: "length" | "color" | "lineStyle" | "choice";
  /** A "choice" column's names ("" for none). */
  choices?: () => string[];
  /** A length's unit as the state holds it ("mils": the schematic's, "mm": the board's). */
  unit?: "mils" | "mm";
}

/** PANEL_SETUP_NETCLASSES' line styles (g_lineStyleNames): "<Not defined>" leaves it unset. */
const LINE_STYLES = ["Solid", "Dashed", "Dotted", "Dash-Dot", "Dash-Dot-Dot"];

interface NetClass {
  name: string;
  priority: number;
  [key: string]: Json;
}

/** The page's settings and KiCad's defaults (Reset to Defaults; a page without them has it off). */
export interface SetupData<P extends string> {
  pages: Record<P, State>;
  defaults: Partial<Record<P, State>>;
}

/** What sending a page's changes did: "applied", the first document took them (the panel reads again). */
export type SendResult = EditResult & { invalid?: string; applied?: boolean };

export abstract class SetupPanel<P extends string> {
  /** Every page as the document has it, and this browser's unapplied changes (tests read them). */
  base = {} as Record<P, State>;
  draft = {} as Record<P, State>;
  defaults: Partial<Record<P, State>> = {};
  page: P;
  protected loaded = false;
  protected readonly pager: Segmented<P>;
  protected readonly body: HTMLDivElement;
  protected readonly status: HTMLDivElement;
  protected readonly confirm: HTMLDivElement;
  private readonly apply: HTMLButtonElement;
  private readonly revert: HTMLButtonElement;
  private readonly reset: HTMLButtonElement;
  protected readonly menu: PopupMenu;
  /** Entries whose text is not yet a valid value (a colour, a number): what is wrong. */
  protected invalid = new Map<string, string>();
  /** The number entries shown, checked before Apply. */
  private numbers: { spec: NumberSpec; entry: Entry }[] = [];

  constructor(
    protected readonly host: HTMLElement,
    menuHost: HTMLElement,
    id: string,
    title: string,
    protected readonly pages: [P, string][],
    protected readonly onMessage: (text: string) => void,
    help: HelpTopic,
  ) {
    this.page = pages[0][0];
    this.menu = new PopupMenu(menuHost);
    const head = panelFrame(host, id, title, () => this.hide(), help);
    this.pager = new Segmented<P>("Setup page", pages, this.page, (p) => {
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
    this.reset = button("Reset to Defaults", () => this.resetPage());
    actions.append(this.reset, this.revert, this.apply);
    host.append(head, ...this.tools(), this.pager.el, this.body, this.confirm, actions, this.status);
    host.hidden = true;
  }

  /** What stands above the pages: for all of them. */
  protected tools(): HTMLElement[] {
    return [];
  }

  /** Every page as the document has it now, or what went wrong. */
  protected abstract load(): Promise<SetupData<P> | { error: string }>;
  /** The page's controls. */
  protected abstract fill(page: P): HTMLElement[];
  /** Send @a changes (JSON pointer -> value; null removes a key) of @a page to the document(s). */
  protected abstract send(page: P, changes: Record<string, Json>): Promise<SendResult>;
  /** Embedded Files' requests: add a file (base64; one edit of the document), read one's bytes. */
  protected abstract embedOne(name: string, data: string): Promise<EditResult>;
  protected abstract embeddedData(name: string): Promise<{ ok: boolean; error?: string; data?: string }>;

  /** Before Apply: a page's own checks and questions (a result stops Apply with it). */
  protected prepareApply(_page: P, _option?: boolean): EditResult | null {
    return null;
  }

  get shown() {
    return !this.host.hidden;
  }

  hide() {
    this.host.hidden = true;
  }

  async show(page?: P) {
    this.host.hidden = false;
    if (page) {
      this.page = page;
      this.pager.set(page);
    }
    await this.refresh();
    reveal(this.host);
  }

  toggle() {
    return this.shown ? this.hide() : this.show();
  }

  /** Whether a page has changes not yet applied. */
  dirty(page: P = this.page) {
    return diff(this.base[page], this.draft[page]).length > 0;
  }

  /** Read every page again (someone's edit may have changed one); unapplied changes stay on top. */
  async refresh() {
    if (!this.shown && this.loaded) return;
    const data = await this.load();
    if ("error" in data) {
      this.status.textContent = data.error;
      return;
    }
    let taken = false;
    for (const [p] of this.pages) {
      const now = data.pages[p];
      const mine = this.base[p] ? diff(this.base[p], this.draft[p]) : [];
      // (a value that now is what this browser has unapplied is its own Apply arriving, not someone else's)
      if (mine.length && diff(this.base[p], now).some((ptr) => JSON.stringify(getAt(now, ptr)) !== JSON.stringify(getAt(this.draft[p], ptr)))) taken = true;
      const draft = clone(now);
      for (const ptr of mine) setAt(draft, ptr, clone(getAt(this.draft[p], ptr)));
      this.base[p] = clone(now);
      this.draft[p] = draft;
    }
    this.defaults = data.defaults;
    this.loaded = true;
    if (taken) this.status.textContent = "Someone else updated these settings. Your unapplied changes were kept.";
    this.render();
  }

  /** Set a value of the page shown (as its control does); tests drive the panel through the controls. */
  set(ptr: string, value: Json) {
    setAt(this.draft[this.page], ptr, value);
    this.sync();
  }

  get(ptr: string, page: P = this.page) {
    return getAt(this.draft[page], ptr);
  }

  protected sync() {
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
    if (!this.defaults[this.page]) return;
    // PAGED_DIALOG's Reset to Defaults: the page's controls take KiCad's defaults; Apply sets them
    this.draft[this.page] = clone(this.defaults[this.page] as State);
    this.status.textContent = "Defaults shown. Select Apply to save them.";
    this.render();
  }

  async applyPage(option?: boolean): Promise<EditResult> {
    const page = this.page;
    for (const { spec, entry } of this.numbers) {
      const problem = this.readNumber(spec, entry);
      if (problem) {
        this.status.textContent = problem;
        entry.input.focus();
        return { ok: false, ops: [], error: problem };
      }
    }
    const stop = this.prepareApply(page, option);
    if (stop) return stop;
    const problem = this.checkPage(page);
    if (problem) {
      this.status.textContent = problem;
      return { ok: false, ops: [], error: problem };
    }
    // (a value gone, as a deleted class or variable, is sent as null: the core removes that key)
    const changes: Record<string, Json> = {};
    const sent = clone(this.draft[page]);
    for (const ptr of diff(this.base[page], sent)) changes[ptr] = getAt(sent, ptr) ?? null;
    if (!Object.keys(changes).length) return { ok: true, ops: [] };
    const res = await this.send(page, changes);
    if (!res.ok) {
      const label = res.invalid ? this.body.querySelector<HTMLElement>(`[data-ptr="${res.invalid}"]`)?.dataset.label : undefined;
      this.status.textContent = res.error?.endsWith(": out of range") && label ? `${label} is out of range.` : (res.error ?? "Could not apply settings.");
      if (res.applied) await this.refresh();
      return res;
    }
    this.status.textContent = "";
    this.onMessage(`Applied changes to ${this.pages.find(([p]) => p === page)![1]}.`);
    // (what was typed while this was under way is still to be applied)
    this.base[page] = sent;
    await this.refresh();
    return res;
  }

  /** A number entry's value into the draft, or what is wrong with it (UNIT_BINDER's messages). */
  private readNumber(spec: NumberSpec, entry: Entry, write = true): string | null {
    const v = entry.value();
    const unit = spec.unit === "%" ? "%" : spec.unit ? ` ${spec.unit}` : "";
    if (v === null || (spec.integer && !Number.isInteger(v))) return `${spec.label} must be a${spec.integer ? " whole" : ""} number.`;
    if (spec.min !== undefined && v < spec.min) return `${spec.label} must be at least ${spec.min}${unit}.`;
    if (spec.max !== undefined && v > spec.max) return `${spec.label} must be less than ${spec.max}${unit}.`;
    const scaled = spec.scale ? +(v / spec.scale).toFixed(10) : v;
    const value = spec.stateInteger ? Math.round(scaled) : scaled;
    // (an entry still showing the state's value, rounded as it shows it, changes nothing)
    const now = Number(getAt(this.draft[this.page], spec.ptr) ?? 0) * (spec.scale ?? 1);
    if (write && v !== +now.toFixed(spec.integer ? 0 : 4)) setAt(this.draft[this.page], spec.ptr, value);
    return null;
  }

  /** The control in use in the page, to go on in after the page is drawn again: its focus, its text as typed ("1." reads
   *  as 1), and the cursor. */
  private inUse(): () => void {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement) || !this.body.contains(el) || this.body.dataset.page !== this.page) return () => {};
    const key = (e: HTMLElement) => {
      const label = e.getAttribute("aria-label") ?? e.closest(".entry")?.querySelector("label")?.textContent ?? e.textContent;
      return JSON.stringify([{ ...e.closest("li")?.dataset }, e.closest<HTMLElement>("[data-ptr]")?.dataset.ptr, e.tagName, label]);
    };
    const alike = () => [...this.body.querySelectorAll<HTMLElement>(el.tagName)];
    const [was, count] = [key(el), alike().length];
    const typed = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? { text: el.value, from: el.selectionStart, to: el.selectionEnd, top: el.scrollTop } : null;
    return () => {
      const now = alike().find((e) => key(e) === was);
      if (!now || document.activeElement === now) return;
      now.focus({ preventScroll: true });
      if (!typed || !(now instanceof HTMLInputElement || now instanceof HTMLTextAreaElement)) return;
      const same = typed.text.trim() !== "" && Number(typed.text.replace(",", ".")) === Number(now.value);
      if (now.value !== typed.text && (same || (Number.isNaN(Number(typed.text)) && alike().length === count))) {
        now.value = typed.text;
        now.dispatchEvent(new Event("input"));
      }
      now.setSelectionRange(typed.from, typed.to);
      now.scrollTop = typed.top;
    };
  }

  protected render() {
    const goOn = this.inUse();
    this.numbers = [];
    this.invalid.clear();
    this.pager.set(this.page);
    this.body.replaceChildren(...(this.loaded ? this.fill(this.page) : []));
    this.body.dataset.page = this.page;
    this.reset.disabled = !this.defaults[this.page];
    this.sync();
    goOn();
  }

  /** What the page's entries still hold that is not a value (the first), as KiCad's grids refuse a cell. */
  private checkPage(page: P): string | null {
    if (page !== this.page) return null;
    const first = this.invalid.values().next();
    return first.done ? null : first.value;
  }

  // ---- Controls bound to the draft

  /** A text entry whose text becomes a value (or is refused with @a problem's message). */
  protected parsed(label: string, text: string, key: string, read: (t: string) => { value?: Json; problem?: string }, write: (v: Json) => void) {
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

  /** A length that may be left empty (unset), as the net class grid's optional cells: in @a unit ("mils", "mm"),
   *  required for the Default class. */
  protected optionalLength(label: string, unit: string, value: number | undefined, key: string, required: boolean, write: (v: number | undefined) => void) {
    const t = this.parsed(`${label} (${unit})`, value === undefined ? "" : String(value), key, (text) => {
      const s = text.trim().replace(",", ".");
      if (s === "") return required ? { problem: `${label} is required for the Default net class.` } : { value: undefined };
      const n = Number(s);
      return Number.isFinite(n) && n >= 0 ? { value: n } : { problem: `${label} must be a number.` };
    }, (v) => write(v as number | undefined));
    t.input.inputMode = "decimal";
    return t.row;
  }

  /** A colour entry with its swatch (KiCad's colour cell; empty: the default colour). */
  protected colorEntry(label: string, value: string | undefined, key: string, empty: string | null, write: (v: string | undefined) => void) {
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
    return t;
  }

  /** A row's actions (Move Up, Move Down, Delete …). */
  protected actions(...buttons: HTMLButtonElement[]) {
    const acts = document.createElement("div");
    acts.className = "props-actions";
    acts.append(...buttons);
    return acts;
  }

  /** A fresh name for an added row: @a base, then "@a base 2", ... (PANEL_TEMPLATE_FIELDNAMES' add). */
  protected static freshName(base: string, taken: (n: string) => boolean, sep = " ") {
    let name = base;
    for (let n = 2; taken(name); n++) name = `${base}${sep}${n}`;
    return name;
  }

  /** A choice of many as a menu button (as the operating-point ranges), for a value outside the draft's pointers. */
  protected menuButton(label: string, options: [string, string][], now: string, onChoose: (id: string) => void) {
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

  protected number(spec: NumberSpec) {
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

  protected toggle_(ptr: string, label: string) {
    const s = new Switch(label, this.get(ptr) === true, (on) => this.set(ptr, on));
    s.el.dataset.ptr = ptr;
    return s.el;
  }

  protected choice<T extends string>(ptr: string, label: string, options: [T, string][], toValue: (t: T) => Json, fromValue: (v: Json) => T) {
    const seg = new Segmented<T>(label, options, fromValue(this.get(ptr)), (t) => this.set(ptr, toValue(t)));
    seg.el.classList.add("wrap");
    seg.el.dataset.ptr = ptr;
    return seg;
  }

  protected text(ptr: string, label: string) {
    const t = textEntry(label, String(this.get(ptr) ?? ""), (v) => this.set(ptr, v));
    t.row.dataset.ptr = ptr;
    return t.row;
  }

  /** A choice of many (the operating-point ranges): a menu button. */
  protected menuChoice(ptr: string, label: string, options: [string, string][]) {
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

  // ---- The pages both editors have

  /** PANEL_EMBEDDED_FILES: the files kept in the @a document, Add (at once: it uploads), Download, Remove (on
   *  Apply), and "Embed fonts". */
  protected embeddedPage(document_: "schematic" | "board") {
    const files = () => (this.get("/files") ?? {}) as Record<string, { type: string; size: number }>;
    const list = document.createElement("ul");
    list.className = "setup-fields";
    list.setAttribute("aria-label", "Embedded Files");
    for (const [name, f] of Object.entries(files())) {
      const li = document.createElement("li");
      li.dataset.file = name;
      const download = button("Download", () => void this.downloadFile(name));
      download.setAttribute("aria-label", `Download ${name}`);
      const remove = button("Remove", () => {
        const next = { ...files() };
        delete next[name];
        this.set("/files", next);
        this.render();
      });
      remove.setAttribute("aria-label", `Remove ${name}`);
      li.append(
        Object.assign(document.createElement("strong"), { textContent: name }),
        Object.assign(document.createElement("div"), { className: "dlg-note", textContent: `${f.type}, ${bytes(f.size ?? 0)}` }),
        this.actions(download, remove),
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
        note(`Added files are saved to the ${document_} immediately. Removals and the "Embed fonts" setting take effect when you select Apply.`)),
      group("Fonts", this.toggle_("/embedded_fonts", "Embed fonts")),
    ];
  }

  /** Add files (one edit each), as PANEL_EMBEDDED_FILES::AddEmbeddedFile(). */
  async embed(files: { name: string; data: Uint8Array }[] | File[]): Promise<EditResult> {
    for (const f of files) {
      const data = f instanceof File ? new Uint8Array(await f.arrayBuffer()) : f.data;
      let s = "";
      for (let i = 0; i < data.length; i += 0x8000) s += String.fromCharCode(...data.subarray(i, i + 0x8000));
      const r = await this.embedOne(f.name, btoa(s));
      if (!r.ok) {
        this.status.textContent = r.error ?? `Failed to add file '${f.name}'.`;
        return r;
      }
      this.onMessage(`Embedded '${f.name}'.`);
    }
    await this.refresh();
    return { ok: true, ops: [] };
  }

  /** The file's bytes, downloaded under its name. */
  private async downloadFile(name: string) {
    const r = await this.embeddedData(name);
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

  /** PANEL_SETUP_SEVERITIES: @a rows under their headings, each error, warning or ignore (the pointers are
   *  "/rule_severities/<key>"). ERC's pin conflicts map row is "From Pin Conflicts Map" or "Ignore". */
  protected severityPage(rows: SeverityRow[]) {
    const out: HTMLElement[] = [];
    let current: HTMLElement[] = [];
    let heading = "";
    const flush = () => {
      if (current.length) out.push(group(heading || "Violations", ...current));
      current = [];
    };
    for (const s of rows) {
      if (s.heading) {
        flush();
        heading = s.title;
        continue;
      }
      const ptr = `/rule_severities/${escape(s.key)}`;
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
    return out;
  }

  /** PANEL_SETUP_NETCLASSES with @a columns (eeschema's or pcbnew's): rows in priority order, the Default last;
   *  the other editor's columns are kept as they are. Then the net class assignments (netclass_patterns). */
  protected netClassesPage(columns: NetClassColumn[], classesNote: string) {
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
      const cells = columns.map((col) => {
        const value = nc[col.key];
        if (col.kind === "length")
          return this.optionalLength(col.label, col.unit!, value as number | undefined, `nc-${i}-${col.key}`, isDefault, (v) => update((c) => withKey(c, col.key, v)));
        if (col.kind === "color") {
          // (the Default's colour is the layer's: read only, as KiCad's grid)
          const t = this.colorEntry(col.label, value as string | undefined, `nc-${i}-${col.key}`, NO_COLOR, (v) => update((c) => ({ ...c, [col.key]: v ?? NO_COLOR })));
          t.input.disabled = isDefault;
          return t.row;
        }
        if (col.kind === "choice") {
          const now = String(value ?? "");
          const options: [string, string][] = [["", "<Not defined>"], ...col.choices!().map((c) => [c, c] as [string, string])];
          const row = this.menuButton(col.label, options, now, (id) => update((c) => ({ ...c, [col.key]: id })));
          return row;
        }
        const style = value === undefined ? "none" : String(value);
        const styles: [string, string][] = [["none", "<Not defined>"], ...LINE_STYLES.map((s, j) => [String(j), s] as [string, string])];
        const row = this.menuButton(col.label, styles, style, (id) => update((c) => withKey(c, col.key, id === "none" ? undefined : Number(id))));
        row.querySelector("button")!.disabled = isDefault;
        return row;
      });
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
      li.append(name.row, ...cells, this.actions(up, down, del));
      list.append(li);
    });
    const add = button("Add Net Class", () => {
      const all = classes();
      const name = SetupPanel.freshName("Untitled Net Class", (n) => Object.keys(all).some((k) => k.toLowerCase() === n.toLowerCase()));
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
    return [
      group("Netclasses", list, this.actions(add), note(classesNote)),
      group("Netclass assignments", plist, this.actions(addPattern), note("Nets whose names match a pattern (wildcards * and ?) take its net class.")),
    ];
  }

  /** PANEL_TEXT_VARIABLES: a variable's name and its text; ${NAME} in any text shows the text. */
  protected textVariablesPage(extraNote: string) {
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
      const name = SetupPanel.freshName("VARIABLE", (n) => n in vars(), "_");
      write({ ...vars(), [name]: "" });
      this.body.querySelector<HTMLInputElement>(`li[data-variable="${CSS.escape(name)}"] input`)?.focus();
    });
    return [group("Text Variables", list, this.actions(add), note(`Use \${NAME} in text or fields to insert its value.${extraNote}`))];
  }
}
