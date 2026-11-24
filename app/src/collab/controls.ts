// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Small accessible form controls for the page's dialogs, in the overhaul's look: segmented controls
// (role="radiogroup", arrow keys), switches (role="switch"), and length / angle / count entries with
// their unit beside them. Lengths are shown in mm (the page has no unit setting yet) and accept a
// unit suffix (mm, µm/um, mil, in), as KiCad's UNIT_BINDER does; they are stored in nm.

let ids = 0;
const uid = (p: string) => `${p}-${++ids}`;

/** nm per unit for the suffixes a length entry accepts. */
const UNITS: Record<string, number> = { mm: 1e6, um: 1e3, "µm": 1e3, mil: 25_400, mils: 25_400, in: 25_400_000, '"': 25_400_000 };

/** A length entry in nm, or null if it is not a number (an optional unit suffix, default mm). */
export function parseLength(text: string): number | null {
  const m = /^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*(mm|um|µm|mils?|in|")?\s*$/i.exec(text.replace(",", "."));
  if (!m) return null;
  const v = Number(m[1]) * UNITS[(m[2] ?? "mm").toLowerCase()];
  return Number.isFinite(v) ? Math.round(v) : null;
}

/** nm as an mm number for an entry (up to 4 decimals, as pcbnew's mm entries). */
export const mmValue = (nm: number) => String(+(nm / 1e6).toFixed(4));

/** A plain number entry (degrees, counts), or null. */
export function parseNumber(text: string): number | null {
  const t = text.trim().replace(",", ".").replace(/°|deg$/i, "");
  if (!t) return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}

/** A length readout: the number and its unit in its own span (styled with the unit, not the number). */
export function lengthReadout(nm: number, digits = 4) {
  const span = document.createElement("span");
  span.className = "readout";
  span.append(document.createTextNode((nm / 1e6).toFixed(digits)), unitSpan("mm"));
  return span;
}

export function unitSpan(unit: string) {
  const u = document.createElement("span");
  u.className = "unit";
  u.textContent = unit;
  return u;
}

/** A segmented control (one of a few choices). */
export class Segmented<T extends string> {
  readonly el: HTMLDivElement;
  private value: T;
  private readonly buttons = new Map<T, HTMLButtonElement>();

  constructor(
    label: string,
    private readonly options: [T, string][],
    value: T,
    private readonly onChange: (v: T) => void = () => undefined,
  ) {
    this.value = value;
    this.el = document.createElement("div");
    this.el.className = "segmented";
    this.el.setAttribute("role", "radiogroup");
    this.el.setAttribute("aria-label", label);
    for (const [v, text] of options) {
      const b = document.createElement("button");
      b.type = "button";
      b.setAttribute("role", "radio");
      b.dataset.value = v;
      b.textContent = text;
      b.addEventListener("click", () => this.set(v, true));
      b.addEventListener("keydown", (e) => {
        const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        const enabled = this.options.filter(([o]) => !this.buttons.get(o)!.disabled);
        const i = enabled.findIndex(([o]) => o === this.value);
        const next = enabled[(i + step + enabled.length) % enabled.length][0];
        this.set(next, true);
        this.buttons.get(next)!.focus();
      });
      this.buttons.set(v, b);
      this.el.append(b);
    }
    this.sync();
  }

  get(): T {
    return this.value;
  }

  set(v: T, fromUser = false) {
    if (this.buttons.get(v)?.disabled) return;
    const changed = v !== this.value;
    this.value = v;
    this.sync();
    if (changed && fromUser) this.onChange(v);
  }

  /** Relabel an option (e.g. the anchor that depends on the selection). */
  label(v: T, text: string) {
    const b = this.buttons.get(v);
    if (b) b.textContent = text;
  }

  disable(v: T, disabled: boolean) {
    const b = this.buttons.get(v);
    if (b) b.disabled = disabled;
  }

  private sync() {
    for (const [v, b] of this.buttons) {
      const on = v === this.value;
      b.setAttribute("aria-checked", String(on));
      b.tabIndex = on ? 0 : -1;
    }
  }
}

/** An on/off switch with its label. */
export class Switch {
  readonly el: HTMLButtonElement;
  private on: boolean;

  constructor(label: string, on: boolean, private readonly onChange: (on: boolean) => void = () => undefined) {
    this.on = on;
    this.el = document.createElement("button");
    this.el.type = "button";
    this.el.className = "switch";
    this.el.setAttribute("role", "switch");
    const track = document.createElement("span");
    track.className = "switch-track";
    track.setAttribute("aria-hidden", "true");
    const text = document.createElement("span");
    text.textContent = label;
    this.el.append(track, text);
    this.el.addEventListener("click", () => this.set(!this.on, true));
    this.sync();
  }

  get(): boolean {
    return this.on;
  }

  set(on: boolean, fromUser = false) {
    const changed = on !== this.on;
    this.on = on;
    this.sync();
    if (changed && fromUser) this.onChange(on);
  }

  private sync() {
    this.el.setAttribute("aria-checked", String(this.on));
  }
}

export type EntryKind = "length" | "angle" | "count";

/**
 * A labelled entry (a text input with its unit), with an optional reset button (pcbnew's "Reset"
 * buttons beside the dialog's fields).
 */
export class Entry {
  readonly el: HTMLDivElement;
  readonly input: HTMLInputElement;
  private readonly labelEl: HTMLLabelElement;
  private readonly unitEl: HTMLSpanElement;
  private kindNow: EntryKind;

  constructor(label: string, kind: EntryKind, value: number, opts: { reset?: { label: string; run(): void }; min?: number } = {}) {
    this.kindNow = kind;
    this.el = document.createElement("div");
    this.el.className = "entry";
    const id = uid("entry");
    this.labelEl = document.createElement("label");
    this.labelEl.htmlFor = id;
    this.labelEl.textContent = label;
    this.input = document.createElement("input");
    this.input.id = id;
    this.input.type = "text";
    this.input.inputMode = kind === "count" ? "numeric" : "decimal";
    this.input.autocomplete = "off";
    this.input.spellcheck = false;
    this.unitEl = unitSpan("");
    const box = document.createElement("div");
    box.className = "entry-box";
    box.append(this.input, this.unitEl);
    this.el.append(this.labelEl, box);
    if (opts.reset) {
      const r = document.createElement("button");
      r.type = "button";
      r.className = "entry-reset";
      r.setAttribute("aria-label", opts.reset.label);
      r.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.3-3.4"/><path d="M13 2.8v2.7h-2.7"/></svg>`;
      r.addEventListener("click", () => opts.reset!.run());
      box.append(r);
    }
    this.setKind(kind);
    this.setValue(value);
  }

  get kind() {
    return this.kindNow;
  }

  setLabel(text: string) {
    this.labelEl.textContent = text;
  }

  setKind(kind: EntryKind) {
    this.kindNow = kind;
    this.unitEl.textContent = kind === "length" ? "mm" : kind === "angle" ? "°" : "";
    this.input.inputMode = kind === "count" ? "numeric" : "decimal";
  }

  /** nm for lengths, degrees for angles, a whole number for counts. */
  setValue(v: number) {
    this.input.value = this.kindNow === "length" ? mmValue(v) : String(+v.toFixed(this.kindNow === "angle" ? 4 : 0));
    this.input.removeAttribute("aria-invalid");
  }

  /** The value (nm / degrees / count), or null with the entry marked invalid. */
  value(): number | null {
    const v = this.kindNow === "length" ? parseLength(this.input.value) : parseNumber(this.input.value);
    const ok = v !== null && (this.kindNow !== "count" || Number.isInteger(v));
    if (ok) this.input.removeAttribute("aria-invalid");
    else this.input.setAttribute("aria-invalid", "true");
    return ok ? v : null;
  }

  set disabled(d: boolean) {
    this.input.disabled = d;
  }
}

/** A titled group of controls inside a dialog. */
export function fieldset(title: string, ...children: HTMLElement[]) {
  const f = document.createElement("fieldset");
  f.className = "dlg-group";
  const l = document.createElement("legend");
  l.textContent = title;
  f.append(l, ...children);
  return f;
}

/** A row of controls. */
export function row(...children: HTMLElement[]) {
  const r = document.createElement("div");
  r.className = "dlg-row";
  r.append(...children);
  return r;
}
