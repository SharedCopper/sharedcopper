// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Small accessible form controls for the page's dialogs, in the overhaul's look: segmented controls
// (role="radiogroup", arrow keys), switches (role="switch"), and length / angle / count entries with
// their unit beside them. Lengths are shown in mm (the page has no unit setting yet) and accept a
// unit suffix (mm, µm/um, mil, in), as KiCad's UNIT_BINDER does; they are stored in nm.

import { iconSvg } from "../icons";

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
        // In a dialog Enter is its main button, as on a native radio button (Space chooses)
        const main = e.key === "Enter" && b.closest("form")?.querySelector<HTMLButtonElement>('button[type="submit"]');
        if (main) {
          e.preventDefault();
          if (!e.repeat) main.click();
          return;
        }
        const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        const enabled = this.options.filter(([o]) => !this.buttons.get(o)!.disabled);
        const i = enabled.findIndex(([o]) => o === this.value);
        const next = enabled[i < 0 ? (step > 0 ? 0 : enabled.length - 1) : (i + step + enabled.length) % enabled.length][0];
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
    this.sync();
  }

  private sync() {
    // (None chosen, as when several items differ: Tab still gets to the first)
    // (Nor can a disabled one be where Tab gets to)
    const at = this.buttons.get(this.value)?.disabled === false ? this.value : this.options.find(([v]) => !this.buttons.get(v)!.disabled)?.[0];
    for (const [v, b] of this.buttons) {
      b.setAttribute("aria-checked", String(v === this.value));
      b.tabIndex = v === at ? 0 : -1;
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

/** "number": a decimal in a unit of its own (opts.unit: eeschema's mils, %, or none). */
export type EntryKind = "length" | "angle" | "count" | "number";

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
  private readonly unitText: string;

  constructor(label: string, kind: EntryKind, value: number, opts: { reset?: { label: string; run(): void }; min?: number; unit?: string } = {}) {
    this.kindNow = kind;
    this.unitText = opts.unit ?? "";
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
      r.innerHTML = iconSvg("refresh");
      r.addEventListener("click", () => opts.reset!.run());
      box.append(r);
    }
    this.setKind(kind);
    this.setValue(value);
  }

  get kind() {
    return this.kindNow;
  }

  get label() {
    return this.labelEl.textContent ?? "";
  }

  setLabel(text: string) {
    this.labelEl.textContent = text;
  }

  setKind(kind: EntryKind) {
    this.kindNow = kind;
    this.unitEl.textContent = kind === "length" ? "mm" : kind === "angle" ? "°" : this.unitText;
    this.input.inputMode = kind === "count" ? "numeric" : "decimal";
  }

  /** nm for lengths, degrees for angles, a whole number for counts, a number in its unit. */
  setValue(v: number) {
    this.input.value = this.kindNow === "length" ? mmValue(v) : String(+v.toFixed(this.kindNow === "count" ? 0 : 4));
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

/**
 * A 0–100 % slider (role="slider"): drag or click on the track, arrows ±5 %, Page Up/Down ±20 %,
 * Home/End. Reports while dragging and once more when it is let go.
 */
export class Slider {
  readonly el: HTMLDivElement;
  private readonly thumb: HTMLDivElement;
  private readonly fill: HTMLDivElement;
  private value: number;

  constructor(
    label: string,
    value: number,
    private readonly onChange: (v: number, final: boolean) => void,
  ) {
    this.value = clamp01(value);
    this.el = document.createElement("div");
    this.el.className = "slider";
    const name = document.createElement("span");
    name.className = "slider-label";
    name.textContent = label;
    const track = document.createElement("div");
    track.className = "slider-track";
    this.fill = document.createElement("div");
    this.fill.className = "slider-fill";
    this.thumb = document.createElement("div");
    this.thumb.className = "slider-thumb";
    this.thumb.tabIndex = 0;
    this.thumb.setAttribute("role", "slider");
    this.thumb.setAttribute("aria-label", label);
    this.thumb.setAttribute("aria-valuemin", "0");
    this.thumb.setAttribute("aria-valuemax", "100");
    const out = document.createElement("span");
    out.className = "slider-value";
    out.setAttribute("aria-hidden", "true");
    track.append(this.fill, this.thumb);
    this.el.append(name, track, out);
    const fromPointer = (e: PointerEvent) => {
      const r = track.getBoundingClientRect();
      return clamp01((e.clientX - r.left) / Math.max(1, r.width));
    };
    track.addEventListener("pointerdown", (e) => {
      track.setPointerCapture(e.pointerId);
      this.thumb.focus();
      this.set(fromPointer(e), false);
      const move = (ev: PointerEvent) => this.set(fromPointer(ev), false);
      const up = (ev: PointerEvent) => {
        track.removeEventListener("pointermove", move);
        track.removeEventListener("pointerup", up);
        track.removeEventListener("pointercancel", up);
        this.set(fromPointer(ev), true);
      };
      track.addEventListener("pointermove", move);
      track.addEventListener("pointerup", up);
      track.addEventListener("pointercancel", up);
    });
    this.thumb.addEventListener("keydown", (e) => {
      const step: Record<string, number> = { ArrowRight: 0.05, ArrowUp: 0.05, ArrowLeft: -0.05, ArrowDown: -0.05, PageUp: 0.2, PageDown: -0.2 };
      let v: number | null = null;
      if (e.key in step) v = this.value + step[e.key];
      else if (e.key === "Home") v = 0;
      else if (e.key === "End") v = 1;
      if (v === null) return;
      e.preventDefault();
      this.set(v, true);
    });
    this.sync(out);
  }

  get(): number {
    return this.value;
  }

  /** Set it (from the user when @a report is true: onChange runs). */
  set(v: number, final: boolean, report = true) {
    const nv = Math.round(clamp01(v) * 100) / 100;
    const changed = nv !== this.value;
    this.value = nv;
    this.sync(this.el.querySelector(".slider-value")!);
    if (report && (changed || final)) this.onChange(nv, final);
  }

  private sync(out: Element) {
    const pct = Math.round(this.value * 100);
    this.thumb.setAttribute("aria-valuenow", String(pct));
    this.thumb.setAttribute("aria-valuetext", `${pct}%`);
    this.thumb.style.left = `${pct}%`;
    this.fill.style.width = `${pct}%`;
    out.textContent = `${pct}%`;
  }
}

function clamp01(v: number) {
  return Math.min(1, Math.max(0, Number.isFinite(v) ? v : 1));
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

/** A control with its label beside it. */
export function labelled(label: string, control: HTMLElement) {
  const id = uid("label");
  const l = Object.assign(document.createElement("span"), { id, className: "dlg-label", textContent: label });
  control.setAttribute("aria-labelledby", id);
  const r = row(l, control);
  r.classList.add("dlg-labelled");
  return r;
}
