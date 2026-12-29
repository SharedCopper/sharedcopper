// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Set Net Color... (APPEARANCE_CONTROLS' net menu; DIALOG_COLOR_PICKER): a color for a net or a net class,
// from a palette of KiCad's standard colors or as text (#rrggbb, rgb(), rgba()). The colors are the project's, so
// the caller sends the choice as one change to the shared net settings. The same picker, without Clear color or the
// note, is the reference image's Remove Background color (image-dialog.ts).

import type { HelpTopic } from "../help";
import { kicadColor } from "../setup/panel";
import { DialogShell } from "./dialog-shell";

/** KiCad's standard colors (EDA_COLOR_T's legacy palette, as DIALOG_COLOR_PICKER offers them), dark and light. */
const PALETTE: [string, string][] = [
  ["rgb(0, 0, 132)", "Dark blue"],
  ["rgb(0, 132, 0)", "Dark green"],
  ["rgb(0, 132, 132)", "Dark cyan"],
  ["rgb(132, 0, 0)", "Dark red"],
  ["rgb(132, 0, 132)", "Dark magenta"],
  ["rgb(132, 132, 0)", "Dark brown"],
  ["rgb(0, 0, 194)", "Blue"],
  ["rgb(0, 194, 0)", "Green"],
  ["rgb(0, 194, 194)", "Cyan"],
  ["rgb(194, 0, 0)", "Red"],
  ["rgb(194, 0, 194)", "Magenta"],
  ["rgb(194, 194, 0)", "Brown"],
  ["rgb(72, 72, 255)", "Light blue"],
  ["rgb(72, 255, 72)", "Light green"],
  ["rgb(72, 255, 255)", "Light cyan"],
  ["rgb(255, 72, 72)", "Light red"],
  ["rgb(255, 72, 255)", "Light magenta"],
  ["rgb(255, 255, 72)", "Yellow"],
  ["rgb(255, 153, 0)", "Orange"],
  ["rgb(255, 255, 255)", "White"],
];

/** Where the picker is used: its dialog id, help topic, note, and whether it offers Clear color. */
export interface ColorPickerOptions {
  id: string;
  help?: HelpTopic;
  note?: string;
  clearable: boolean;
  /** What Clear color says instead. */
  clear?: string;
}

const NET_COLORS: ColorPickerOptions = {
  id: "net-color",
  help: "net-colors",
  note: "Saved to the project for everyone. Choose where colors appear under Display > Net colors.",
  clearable: true,
};

/** A color as the core takes it ("#rrggbb", alpha dropped), from kicadColor()'s rgb()/rgba(). */
export function hexColor(color: string): string {
  const [r, g, b] = (color.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number);
  return "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
}

export class NetColorDialog {
  private readonly shell: DialogShell;
  private readonly palette = document.createElement("div");
  private readonly text = Object.assign(document.createElement("input"), { type: "text", autocomplete: "off", spellcheck: false });
  private readonly preview = document.createElement("span");
  private readonly clear = document.createElement("button");
  private apply: (color: string | null) => Promise<string | null> = async () => null;

  constructor(private readonly opts: ColorPickerOptions = NET_COLORS) {
    this.shell = new DialogShell(opts.id, "Set Net Color", "OK", () => this.submit(), opts.help);
    this.palette.className = "net-color-palette";
    this.palette.setAttribute("role", "radiogroup");
    this.palette.setAttribute("aria-label", "Color palette");
    for (const [color, name] of PALETTE) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "net-color-chip";
      b.setAttribute("role", "radio");
      b.setAttribute("aria-label", name);
      b.dataset.color = color;
      b.style.background = color;
      b.addEventListener("click", () => this.choose(color));
      b.addEventListener("keydown", (e) => {
        // (Up and Down move a row of the grid)
        const across = getComputedStyle(this.palette).gridTemplateColumns.split(" ").length;
        const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : e.key === "ArrowDown" ? across : e.key === "ArrowUp" ? -across : 0;
        if (!step) return;
        e.preventDefault();
        const chips = [...this.palette.children] as HTMLElement[];
        const next = chips[(chips.indexOf(b) + step + chips.length) % chips.length];
        this.choose(next.dataset.color!);
        next.focus();
      });
      this.palette.append(b);
    }
    const label = document.createElement("label");
    label.className = "net-color-text";
    label.append("Color", this.text, this.preview);
    this.text.placeholder = "#rrggbb or rgb(r, g, b)";
    this.text.setAttribute("aria-describedby", this.shell.error.id = `${opts.id}-error`);
    this.preview.className = "net-color-preview";
    this.preview.setAttribute("aria-hidden", "true");
    this.text.addEventListener("input", () => this.sync());
    this.clear.type = "button";
    this.clear.textContent = opts.clear ?? "Clear color";
    this.clear.addEventListener("click", () => void this.send(null));
    this.shell.body.append(this.palette, label, this.clear);
    if (opts.note) this.shell.body.append(Object.assign(document.createElement("p"), { className: "dlg-note", textContent: opts.note }));
  }

  /** Opens with @a title, starting from @a color; @a apply sends the color, or null to clear it (an error, or null). There
   *  is one to clear unless @a set says no. */
  open(title: string, color: string | undefined, apply: (color: string | null) => Promise<string | null>, set = !!color) {
    this.apply = apply;
    this.shell.dialog.querySelector("h3")!.textContent = title;
    this.text.value = color ?? PALETTE[0][0];
    this.clear.hidden = !set || !this.opts.clearable;
    this.sync();
    this.shell.open();
    // (a color of the palette, else the text of a custom one)
    ((this.palette.querySelector('[aria-checked="true"]') as HTMLElement | null) ?? this.text).focus();
  }

  /** Clear color: sent at once, the dialog closed. */
  private async send(color: string | null) {
    const error = await this.apply(color);
    if (error) this.shell.error.textContent = error;
    else this.shell.dialog.close("ok");
  }

  private choose(color: string) {
    this.text.value = color;
    this.sync();
  }

  private sync() {
    const color = kicadColor(this.text.value);
    this.preview.style.background = color ?? "transparent";
    let found = false;
    for (const b of this.palette.children as HTMLCollectionOf<HTMLElement>) {
      const on: boolean = !found && b.dataset.color === color;
      found ||= on;
      b.setAttribute("aria-checked", String(on));
      b.tabIndex = on ? 0 : -1;
    }
    if (!found) (this.palette.firstElementChild as HTMLElement).tabIndex = 0;
    this.shell.error.textContent = "";
    this.text.removeAttribute("aria-invalid");
  }

  private async submit() {
    const color = kicadColor(this.text.value);
    if (!color) {
      this.shell.error.textContent = "Enter a color as #rrggbb, rgb(r, g, b), or rgba(r, g, b, a).";
      this.text.setAttribute("aria-invalid", "true");
      this.text.focus();
      return false;
    }
    const error = await this.apply(color);
    if (error) {
      this.shell.error.textContent = error;
      return false;
    }
    return true;
  }
}
