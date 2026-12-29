// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The number entries of a dialog with pages: each writes its value into the dialog's copy of what it edits as it is
// typed, and says what is wrong with it when the dialog is saved.

import { Entry } from "./controls";

export type Invalid<Page extends string> = { page: Page; text: string; input: HTMLInputElement };

export interface ValueOptions {
  /** It may be empty: what applies then. */
  optional?: string;
  unit?: string;
  /** What the up and down arrow keys add, and with Shift. */
  step?: [coarse: number, fine: number];
}

export class Values<Page extends string> {
  private readonly checks: (() => Invalid<Page> | null)[] = [];

  /** @a onInput: a value was changed, to one that is right. */
  constructor(private readonly onInput: (page: Page) => void = () => {}) {}

  /** @a set gets the value when it is right, and null for an empty optional one (its placeholder says what applies). */
  entry(page: Page, label: string, kind: "length" | "angle" | "number", value: number | null, set: (v: number | null) => void, opts: ValueOptions = {}) {
    const e = new Entry(label, kind, value ?? 0, opts.unit ? { unit: opts.unit } : {});
    if (value === null) e.input.value = "";
    if (opts.optional) e.input.placeholder = opts.optional;
    const was = e.input.value;
    const blank = () => opts.optional !== undefined && !e.input.value.trim();
    const check = () => {
      // (What wasn't typed in keeps its digits)
      if (!e.input.isConnected) return null;
      if (e.input.value === was) return set(value), null;
      const v = blank() ? null : e.value();
      if (v === null && !blank()) return { page, text: `${label}: enter ${kind === "length" ? "a length, such as 0.5 mm or 20 mil" : kind === "angle" ? "an angle in degrees" : "a number"}.`, input: e.input };
      set(v);
      return null;
    };
    this.checks.push(check);
    e.input.addEventListener("change", check);
    e.input.addEventListener("input", () => {
      // (Half a number isn't wrong yet)
      if (check()) e.input.removeAttribute("aria-invalid");
      else this.onInput(page);
    });
    const { step } = opts;
    if (step) {
      e.input.addEventListener("keydown", (k) => {
        const by = k.key === "ArrowUp" ? 1 : k.key === "ArrowDown" ? -1 : 0;
        const now = by && !k.altKey && !k.ctrlKey && !k.metaKey ? e.value() : null;
        if (now === null) return;
        k.preventDefault();
        const next = now + by * step[k.shiftKey ? 1 : 0];
        e.setValue(kind === "angle" ? turned(next) : next);
        e.input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    return e;
  }

  /** The first one that isn't right. */
  invalid() {
    for (const check of this.checks) {
      const wrong = check();
      if (wrong) return wrong;
    }
    return null;
  }
}

/** An angle as one from -180 (not itself) to 180 degrees. */
export const turned = (angle: number) => {
  const a = ((angle % 360) + 360) % 360;
  return a > 180 ? a - 360 : a;
};
